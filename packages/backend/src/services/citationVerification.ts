import { createLogger } from '../utils/logger.js';
import { callChatCompletion } from './ai/index.js';
import type { ChatMessage } from './ai/types.js';

const logger = createLogger('citation-verification');

export interface CitationVerificationResult {
  isSupported: boolean;
  confidence: number;
  explanation: string;
  exactSpan?: string;
  spanStart?: number;
  spanEnd?: number;
}

export interface VerifiedCitation {
  sourceId: string;
  fileName: string;
  snippet: string;
  location?: any;
  verification: CitationVerificationResult;
  citationConfidence: number;
}

/**
 * Verify that a claim is supported by the cited source
 */
export async function verifyCitation(
  claim: string,
  citation: { snippet: string; content?: string; fileName: string },
  options: { temperature?: number } = {}
): Promise<CitationVerificationResult> {
  const { temperature = 0.1 } = options;

  // Use the full content if available, otherwise use snippet
  const sourceText = citation.content || citation.snippet;

  const prompt = `You are a citation verification expert. Given a CLAIM made by an AI and a SOURCE TEXT that was cited, determine if the claim is accurately supported by the source.

EVALUATION CRITERIA:
1. EXACT SUPPORT: The source explicitly states or directly implies the claim
2. PARTIAL SUPPORT: The source contains related information but doesn't fully support the claim
3. NO SUPPORT: The source does not contain the information claimed, or contradicts it
4. HALLUCINATION: The claim introduces information not present in the source

CLAIM: "${claim}"

SOURCE TEXT (from "${citation.fileName}"):
${sourceText}

Return ONLY a valid JSON object with:
- "isSupported": true if the claim is fully or partially supported, false otherwise
- "confidence": 0-1 confidence in your assessment
- "explanation": Brief explanation of why the claim is/isn't supported
- "exactSpan": The exact text span from the source that supports the claim (if supported)
- "spanStart": Character offset of supporting span start (if found)
- "spanEnd": Character offset of supporting span end (if found)

Example: {"isSupported": true, "confidence": 0.92, "explanation": "Source explicitly states the annual revenue figure", "exactSpan": "annual revenue of $2.3B", "spanStart": 145, "spanEnd": 167}`;

  const messages = [
    { role: 'system' as const, content: 'You verify citations for accuracy. Return only valid JSON.' },
    { role: 'user' as const, content: prompt },
  ];

  try {
    const response = await callChatCompletion(messages, { temperature, maxTokens: 500 });
    const result = JSON.parse(response);

    // Validate response structure
    if (typeof result.isSupported !== 'boolean' || typeof result.confidence !== 'number') {
      throw new Error('Invalid verification response structure');
    }

    return {
      isSupported: result.isSupported,
      confidence: Math.max(0, Math.min(1, result.confidence)),
      explanation: result.explanation || 'No explanation provided',
      exactSpan: result.exactSpan,
      spanStart: result.spanStart,
      spanEnd: result.spanEnd,
    };
  } catch (error: any) {
    logger.warn('Citation verification failed', { error: error.message, claim: claim.slice(0, 100) });
    return {
      isSupported: false,
      confidence: 0,
      explanation: `Verification failed: ${error.message}`,
    };
  }
}

/**
 * Extract claims from an answer for verification
 */
export async function extractClaimsForVerification(
  answer: string,
  citations: { sourceId: string; fileName: string; snippet: string; content?: string }[],
  options: { temperature?: number } = {}
): Promise<Array<{ claim: string; citationIndex: number }>> {
  const { temperature = 0.2 } = options;

  const citationContext = citations.map((c, idx) =>
    `[${idx}] ${c.fileName}: ${c.content || c.snippet}`
  ).join('\n\n');

  const prompt = `Extract specific, verifiable factual claims from the AI answer that are attributed to the cited sources.

ANSWER:
${answer}

CITED SOURCES:
${citationContext}

Return ONLY a valid JSON array of objects with:
- "claim": A specific factual claim from the answer (one sentence or phrase)
- "citationIndex": The index of the citation that supports this claim (0-based)

Only extract claims that are explicitly supported by or attributed to the sources. Do not extract general knowledge or opinions.

Example: [{"claim": "The system uses PostgreSQL with pgvector for embeddings", "citationIndex": 0}, {"claim": "Node.js Express routes requests to microservices", "citationIndex": 1}]`;

  const messages = [
    { role: 'system' as const, content: 'Extract verifiable claims from answers. Return only valid JSON array.' },
    { role: 'user' as const, content: prompt },
  ];

  try {
    const response = await callChatCompletion(messages, { temperature, maxTokens: 1000 });
    const claims = JSON.parse(response);

    if (!Array.isArray(claims)) return [];

    return claims.filter(c =>
      typeof c.claim === 'string' &&
      typeof c.citationIndex === 'number' &&
      c.citationIndex >= 0 &&
      c.citationIndex < citations.length
    );
  } catch (error: any) {
    logger.warn('Claim extraction failed', { error: error.message });
    return [];
  }
}

/**
 * Verify all citations in an answer
 */
export async function verifyAllCitations(
  answer: string,
  citations: { sourceId: string; fileName: string; snippet: string; content?: string }[],
  options: { temperature?: number; verifyAll?: boolean } = {}
): Promise<VerifiedCitation[]> {
  const { temperature = 0.1, verifyAll = true } = options;

  // Extract claims from the answer
  const claims = await extractClaimsForVerification(answer, citations, { temperature });

  if (claims.length === 0 && !verifyAll) {
    // If no claims extracted, verify each citation snippet generally
    return citations.map((citation, idx) => ({
      ...citation,
      verification: {
        isSupported: true,
        confidence: 0.5,
        explanation: 'No specific claims extracted for verification',
      },
      citationConfidence: 0.5,
    }));
  }

  const verifiedCitations: VerifiedCitation[] = [];

  for (const citation of citations) {
    // Find claims attributed to this citation
    const relevantClaims = claims.filter(c => c.citationIndex === citations.indexOf(citation));

    if (relevantClaims.length === 0) {
      // General verification of the snippet
      const verification = await verifyCitation(
        citation.snippet,
        citation,
        { temperature }
      );
      verifiedCitations.push({
        ...citation,
        verification,
        citationConfidence: verification.confidence,
      });
    } else {
      // Verify each claim
      const verifications = await Promise.all(
        relevantClaims.map(claim =>
          verifyCitation(claim.claim, citation, { temperature })
        )
      );

      const avgConfidence = verifications.reduce((sum, v) => sum + v.confidence, 0) / verifications.length;
      const allSupported = verifications.every(v => v.isSupported);

      verifiedCitations.push({
        ...citation,
        verification: {
          isSupported: allSupported,
          confidence: avgConfidence,
          explanation: verifications.map(v => v.explanation).join('; '),
          exactSpan: verifications.find(v => v.exactSpan)?.exactSpan,
        },
        citationConfidence: avgConfidence,
      });
    }
  }

  return verifiedCitations;
}

/**
 * Calculate overall answer confidence based on citation verification
 */
export function calculateAnswerConfidence(
  verifiedCitations: VerifiedCitation[]
): { overall: number; hasUnsupportedClaims: number; unsupportedCount: number } {
  if (verifiedCitations.length === 0) {
    return { overall: 0, hasUnsupportedClaims: 0, unsupportedCount: 0 };
  }

  const supported = verifiedCitations.filter(c => c.verification.isSupported);
  const unsupported = verifiedCitations.filter(c => !c.verification.isSupported);

  const overall = supported.reduce((sum, c) => sum + c.verification.confidence, 0) / verifiedCitations.length;

  return {
    overall: Math.max(0, Math.min(1, overall)),
    hasUnsupportedClaims: unsupported.length > 0 ? 1 : 0,
    unsupportedCount: unsupported.length,
  };
}

/**
 * Add uncertainty markers to an answer based on citation verification
 */
export function addUncertaintyMarkers(
  answer: string,
  verifiedCitations: VerifiedCitation[]
): string {
  const confidence = calculateAnswerConfidence(verifiedCitations);

  if (confidence.overall >= 0.8 && confidence.unsupportedCount === 0) {
    return answer; // High confidence, no markers needed
  }

  let markers = '\n\n---\n**Confidence Assessment:**\n';

  if (confidence.overall < 0.5) {
    markers += '⚠️ **Low confidence** - This answer has limited support from the cited sources.\n';
  } else if (confidence.overall < 0.8) {
    markers += '⚠️ **Moderate confidence** - This answer is partially supported by the cited sources.\n';
  }

  if (confidence.unsupportedCount > 0) {
    markers += `⚠️ **${confidence.unsupportedCount} claim(s) lack sufficient source support** - Please verify independently.\n`;
  }

  markers += `\n*Confidence score: ${Math.round(confidence.overall * 100)}%*`;

  return answer + markers;
}

/**
 * Deduplicate citations that reference the same source content
 */
export function deduplicateCitations(
  citations: VerifiedCitation[],
  similarityThreshold: number = 0.9
): VerifiedCitation[] {
  const unique: VerifiedCitation[] = [];
  const seen = new Set<string>();

  for (const citation of citations) {
    // Create a fingerprint of the citation content
    const fingerprint = `${citation.sourceId}:${citation.snippet.slice(0, 100).toLowerCase().replace(/\s+/g, ' ')}`;

    if (!seen.has(fingerprint)) {
      seen.add(fingerprint);
      unique.push(citation);
    } else {
      // Merge with existing citation if this one has higher confidence
      const existingIdx = unique.findIndex(u =>
        u.sourceId === citation.sourceId &&
        u.snippet.slice(0, 100).toLowerCase().replace(/\s+/g, ' ') === citation.snippet.slice(0, 100).toLowerCase().replace(/\s+/g, ' ')
      );

      if (existingIdx >= 0 && citation.citationConfidence > unique[existingIdx].citationConfidence) {
        unique[existingIdx] = citation;
      }
    }
  }

  return unique;
}