import { createLogger } from '../utils/logger.js';
import { generateEmbedding } from './embeddings.js';
import { callChatCompletion, callChatCompletionStream } from './ai/index.js';
import type { ChatMessage, ChatImage } from './ai/types.js';
import { createHash } from 'crypto';
import { rerankChunksAdvanced, calibrateRelevanceScores, filterByRelevanceThreshold } from './rerank.js';
import { deduplicateChunks } from './deduplication.js';
import { verifyAllCitations, addUncertaintyMarkers, calculateAnswerConfidence, deduplicateCitations } from './citationVerification.js';

const logger = createLogger('rag');

export type { ChatMessage };

export interface Citation {
  sourceId: string;
  fileName: string;
  snippet: string;
  location?: any;
  confidence?: number;  // Citation confidence score
  verified?: boolean;    // Whether citation was verified against source
}

export interface SearchResult {
  id: string;
  source_id: string;
  content: string;
  location_metadata: any;
  file_name: string;
  file_type: string;
  extraction_status: string;
  similarity: number;
  // New fields for hybrid search
  vectorScore?: number;
  keywordScore?: number;
  rrfScore: number;
  // New field for reranking
  rerankScore?: number;
  // New fields for quality improvements
  semanticHash?: string;           // For semantic deduplication
  confidence?: number;              // Confidence score for this chunk
  contentHash?: string;             // Exact content hash for exact deduplication
}

/**
 * Compute semantic hash for content using first N tokens
 * Used for semantic deduplication
 */
export function computeSemanticHash(content: string, tokenCount: number = 50): string {
  const tokens = content.toLowerCase().split(/\s+/).slice(0, tokenCount).join(' ');
  return createHash('sha256').update(tokens).digest('hex').slice(0, 16);
}

/**
 * Compute exact content hash for exact deduplication
 */
export function computeContentHash(content: string): string {
  return createHash('sha256').update(content).digest('hex').slice(0, 16);
}

/**
 * Compute semantic similarity between two texts using token overlap
 * Returns a score between 0 and 1
 */
export function computeSemanticSimilarity(text1: string, text2: string): number {
  const tokens1 = new Set(text1.toLowerCase().split(/\s+/).filter(t => t.length > 2));
  const tokens2 = new Set(text2.toLowerCase().split(/\s+/).filter(t => t.length > 2));

  let intersection = 0;
  for (const token of tokens1) {
    if (tokens2.has(token)) intersection++;
  }

  const union = tokens1.size + tokens2.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * Compute confidence score for a chunk based on various signals
 */
export function computeChunkConfidence(
  chunk: SearchResult,
  query: string,
  contextChunks: SearchResult[]
): number {
  let confidence = 0.5; // Base confidence

  // Boost from similarity score
  confidence += (chunk.similarity || 0) * 0.3;

  // Boost from rerank score
  if (chunk.rerankScore !== undefined) {
    confidence += chunk.rerankScore * 0.2;
  }

  // Boost from RRF score
  if (chunk.rrfScore !== undefined) {
    confidence += chunk.rrfScore * 0.1;
  }

  // Boost from vector score
  if (chunk.vectorScore !== undefined) {
    confidence += chunk.vectorScore * 0.2;
  }

  // Boost from keyword score
  if (chunk.keywordScore !== undefined) {
    confidence += chunk.keywordScore * 0.1;
  }

  // Penalty for very short content
  if (chunk.content.length < 100) {
    confidence *= 0.8;
  }

  // Boost for content that directly addresses query terms
  const queryTerms = query.toLowerCase().split(/\s+/).filter(t => t.length > 2);
  const contentLower = chunk.content.toLowerCase();
  const termMatches = queryTerms.filter(term => contentLower.includes(term)).length;
  if (queryTerms.length > 0) {
    confidence += (termMatches / queryTerms.length) * 0.2;
  }

  return Math.min(1, Math.max(0, confidence));
}

/**
 * Reference Resolution: Rewrite follow-up queries to resolve pronouns and references
 * Uses conversation history to expand ambiguous queries
 */
export async function resolveReferences(
  query: string,
  history: ChatMessage[],
  maxHistoryMessages: number = 6
): Promise<string> {
  // If query is short and contains pronouns/references, use LLM to resolve
  const hasReferences = /\b(it|that|this|them|those|the (first|second|third|last|previous|first|second)\b)/i.test(query);
  const isShort = query.length < 100;

  if (!hasReferences && !isShort) {
    return query; // No need to resolve
  }

  if (history.length === 0) {
    return query;
  }

  try {
    // Build context from recent history
    const recentHistory = history.slice(-maxHistoryMessages);
    const historyText = recentHistory
      .map((msg, idx) => {
        const role = msg.role === 'user' ? 'User' : 'Assistant';
        return `[${idx + 1}] ${role}: ${msg.content.slice(0, 500)}`;
      })
      .join('\n\n');

    const resolvePrompt = `You are a query rewriter. The user is asking a follow-up question that may contain pronouns or references to previous conversation context. Rewrite the query to be fully self-contained by resolving all references.

Conversation History:
${historyText}

Current Query: "${query}"

Rewrite the query to explicitly reference what "it", "that", "this", "them", "the first point", "the second point", etc. refer to based on the conversation history. Return ONLY the rewritten query, no explanation.

Rewritten Query:`;

    const messages = [
      { role: 'system' as const, content: 'You rewrite follow-up queries to be self-contained by resolving references. Return only the rewritten query.' },
      { role: 'user' as const, content: resolvePrompt },
    ];

    const rewritten = await callChatCompletion(messages, { temperature: 0.1, maxTokens: 200 });

    if (rewritten && rewritten.trim().length > 0) {
      logger.debug('Resolved references in query', { original: query, rewritten: rewritten.trim() });
      return rewritten.trim();
    }
  } catch (error: any) {
    logger.warn('Reference resolution failed, using original query', { error: error.message });
  }

  return query;
}

/**
 * Generate suggested follow-up questions based on the answer and sources
 */
export async function generateFollowUpQuestions(
  query: string,
  answer: string,
  citations: Citation[],
  maxQuestions: number = 3
): Promise<string[]> {
  if (!answer || citations.length === 0) {
    return [];
  }

  try {
    const citationsContext = citations
      .map((c, idx) => `[${idx + 1}] ${c.fileName}: ${c.snippet.slice(0, 200)}`)
      .join('\n');

    const followUpPrompt = `Based on the user's question, the AI answer, and the source citations, generate ${maxQuestions} relevant follow-up questions that the user might want to ask next.

User Question: "${query}"

AI Answer: "${answer.slice(0, 1000)}"

Sources Used:
${citationsContext}

Generate ${maxQuestions} specific, actionable follow-up questions. Focus on:
1. Deeper exploration of topics mentioned
2. Clarification of specific points
3. Related aspects not fully covered
4. Practical applications or implications

Return ONLY a JSON array of strings. Example: ["Question 1?", "Question 2?", "Question 3?"]`;

    const messages = [
      { role: 'system' as const, content: 'You generate relevant follow-up questions for research conversations. Return only a valid JSON array of strings.' },
      { role: 'user' as const, content: followUpPrompt },
    ];

    const response = await callChatCompletion(messages, { temperature: 0.3, maxTokens: 300 });

    let questions: string[] = [];
    try {
      questions = JSON.parse(response);
      if (!Array.isArray(questions)) {
        questions = [];
      }
    } catch (parseErr) {
      logger.warn('Failed to parse follow-up questions', { error: parseErr });
      return [];
    }

    // Validate and clean questions
    const validQuestions = questions
      .filter(q => typeof q === 'string' && q.trim().length > 10 && q.trim().length < 200)
      .map(q => q.trim())
      .slice(0, maxQuestions);

    return validQuestions;
  } catch (error: any) {
    logger.warn('Follow-up generation failed', { error: error.message });
    return [];
  }
}

/**
 * Calculate reliability score based on retrieval quality
 */
export function calculateReliability(
  contextChunks: SearchResult[],
  citations: Citation[]
): 'high' | 'medium' | 'low' | 'unknown' {
  if (contextChunks.length === 0 || citations.length === 0) {
    return 'low';
  }

  // Calculate average similarity/relevance
  const avgSimilarity = contextChunks.reduce((sum, c) => sum + (c.similarity || 0), 0) / contextChunks.length;
  const avgRerank = contextChunks.reduce((sum, c) => sum + (c.rerankScore || 0), 0) / contextChunks.length;

  const combinedScore = (avgSimilarity + avgRerank) / 2;

  if (combinedScore > 0.7) return 'high';
  if (combinedScore > 0.4) return 'medium';
  return 'low';
}

export interface ChatSettings {
  responseStyle?: 'academic' | 'analytical' | 'beginner-friendly' | 'concise' | 'technical';
  responseLength?: 'short' | 'medium' | 'detailed';
  outputFormat?: 'explanation' | 'checklist' | 'table' | 'tutorial' | 'troubleshooting-guide';
  customInstructions?: string;
  outputLanguage?: string;
  audienceLevel?: 'beginner' | 'intermediate' | 'advanced' | 'expert';
  // New: configurable chunk limit for retrieval
  retrievalLimit?: number;
}

const STYLE_PROMPTS: Record<string, string> = {
  'academic': 'Write in an academic, formal tone with precise terminology and structured arguments.',
  'analytical': 'Provide deep analytical breakdown with cause-effect relationships and critical evaluation.',
  'beginner-friendly': 'Explain concepts simply with analogies and step-by-step breakdowns. Avoid jargon.',
  'concise': 'Be brief and to the point. Use bullet points and short sentences.',
  'technical': 'Use technical terminology, code examples, and implementation details.',
};

const LENGTH_PROMPTS: Record<string, string> = {
  'short': 'Provide a concise answer in 2-3 paragraphs maximum.',
  'medium': 'Provide a balanced answer with key details and examples.',
  'detailed': 'Provide comprehensive coverage with thorough explanations and multiple examples.',
};

const FORMAT_PROMPTS: Record<string, string> = {
  'explanation': 'Format as a clear explanation with logical flow.',
  'checklist': 'Format as a structured checklist with actionable items.',
  'table': 'Format key information as a Markdown table.',
  'tutorial': 'Format as a step-by-step tutorial with prerequisites and commands.',
  'troubleshooting-guide': 'Format as troubleshooting guide: Problem → Cause → Solution.',
};

/**
 * Reciprocal Rank Fusion (RRF) implementation
 * Combines multiple ranked lists into a single ranking
 * Formula: score = sum(1 / (k + rank_i)) for each list i
 * where k is a constant (typically 60)
 * Also performs semantic deduplication to remove near-duplicate chunks
 */
export function reciprocalRankFusion(
  rankedLists: SearchResult[][],
  k: number = 60,
  deduplicate: boolean = true
): SearchResult[] {
  const scores = new Map<string, { result: SearchResult; score: number }>();

  for (const list of rankedLists) {
    for (let rank = 0; rank < list.length; rank++) {
      const result = list[rank];
      const key = `${result.source_id}:${result.id}`;
      const rrfScore = 1 / (k + rank + 1); // rank is 0-indexed, so +1

      if (scores.has(key)) {
        const existing = scores.get(key)!;
        existing.score += rrfScore;
        // Keep the result with more complete data (prefer vector results)
        if (result.vectorScore !== undefined && existing.result.vectorScore === undefined) {
          existing.result = result;
        }
      } else {
        // Compute semantic hash for deduplication
        const resultWithHash = {
          ...result,
          semanticHash: computeSemanticHash(result.content),
          contentHash: computeContentHash(result.content)
        };
        scores.set(key, { result: { ...result, ...{semanticHash: computeSemanticHash(result.content), contentHash: computeContentHash(result.content)} }, score: rrfScore });
      }
    }
  }


      // Sort by RRF score descending
      let fused = Array.from(scores.values())
        .sort((a, b) => b.score - a.score)
        .map(({ result, score }) => ({ ...result, rrfScore: score }));

      // Semantic deduplication: remove near-duplicate chunks
      if (deduplicate && fused.length > 1) {
        const deduplicated: SearchResult[] = [];
        const similarityThreshold = 0.85; // Threshold for semantic similarity

        for (const chunk of fused) {
          let isDuplicate = false;
          for (const existing of deduplicated) {
            const similarity = computeSemanticSimilarity(chunk.content, existing.content);
            if (similarity > similarityThreshold) {
              // Keep the one with higher confidence/rrfScore
              const chunkConf = chunk.confidence ?? computeChunkConfidence(chunk, '', []);
              const existingConf = existing.confidence ?? computeChunkConfidence(existing, '', []);
              if (chunkConf <= existingConf) {
                isDuplicate = true;
                break;
              } else {
                // Replace existing with current chunk
                const idx = deduplicated.indexOf(existing);
                if (idx !== -1) deduplicated[idx] = chunk;
                isDuplicate = true;
                break;
              }
            }
          }
          if (!isDuplicate) {
            deduplicated.push(chunk);
          }
        }
        fused = deduplicated;
      }

      // Ensure all results have rrfScore as number (not undefined) and have confidence
      fused = fused.map((chunk): SearchResult => ({
        ...chunk,
        rrfScore: chunk.rrfScore ?? 0,
        confidence: chunk.confidence ?? computeChunkConfidence(chunk, '', [])
      }));

      return fused;
}

/**
 * Extract keywords from query for keyword search
 */
function extractKeywords(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(w => w.length > 2)
    .slice(0, 5); // Limit to top 5 keywords
}

/**
 * Search for relevant chunks using vector similarity
 */
export async function searchVectorChunks(
  client: any,
  notebookId: string,
  query: string,
  limit = 20,
  sourceIds?: string[],
): Promise<SearchResult[]> {
  try {
    const queryEmbedding = await generateEmbedding(query);
    const vectorString = `[${queryEmbedding.join(',')}]`;

    const result = await client.query(
      `SELECT sc.id, sc.source_id, sc.content, sc.location_metadata, COALESCE(s.display_name, s.file_name) AS file_name, s.file_type, s.extraction_status,
              (1 - (sc.embedding <=> $1::vector)) AS similarity
       FROM source_chunks sc
       JOIN sources s ON sc.source_id = s.id
       WHERE s.notebook_id = $2 AND s.deleted_at IS NULL AND sc.deleted_at IS NULL AND sc.embedding IS NOT NULL
       ${sourceIds ? "AND s.extraction_status = 'completed' AND (cardinality($4::uuid[]) = 0 OR s.id = ANY($4::uuid[]))" : ''}
       ORDER BY sc.embedding <=> $1::vector ASC
       LIMIT $3`,
      [vectorString, notebookId, limit, ...(sourceIds ? [sourceIds] : [])]
    );

    return result.rows.map((row: SearchResult, idx: number) => ({
      ...row,
      vectorScore: row.similarity,
      keywordScore: 0,
    }));
  } catch (error: any) {
    logger.debug('Vector search failed', { error: error.message });
    return [];
  }
}

/**
 * Search for relevant chunks using keyword matching
 */
export async function searchKeywordChunks(
  client: any,
  notebookId: string,
  query: string,
  limit = 20,
  sourceIds?: string[],
): Promise<SearchResult[]> {
  const keywords = extractKeywords(query);
  if (keywords.length === 0) return [];

  const keywordClauses = keywords.map((_, i) => `sc.content ILIKE $${i + 3}`).join(' OR ');

  try {
    const result = await client.query(
      `SELECT sc.id, sc.source_id, sc.content, sc.location_metadata, COALESCE(s.display_name, s.file_name) AS file_name, s.file_type, s.extraction_status, 0.8 AS similarity
       FROM source_chunks sc
       JOIN sources s ON sc.source_id = s.id
       WHERE s.notebook_id = $1 AND s.deleted_at IS NULL AND sc.deleted_at IS NULL AND (${keywordClauses})
       ${sourceIds ? `AND s.extraction_status = 'completed' AND (cardinality($${keywords.length + 3}::uuid[]) = 0 OR s.id = ANY($${keywords.length + 3}::uuid[]))` : ''}
       LIMIT $2`,
      [notebookId, limit, ...keywords.map(kw => `%${kw}%`), ...(sourceIds ? [sourceIds] : [])]
    );

    // Calculate keyword score based on number of matching keywords
    return result.rows.map((row: SearchResult) => {
      const content = row.content.toLowerCase();
      const matchCount = keywords.filter(kw => content.includes(kw.toLowerCase())).length;
      const keywordScore = matchCount / keywords.length;
      return {
        ...row,
        vectorScore: 0,
        keywordScore,
      };
    });
  } catch (error: any) {
    logger.debug('Keyword search failed', { error: error.message });
    return [];
  }
}

/**
 * Hybrid search combining vector and keyword search using RRF with semantic deduplication
 */
export async function searchRelevantChunks(
  client: any,
  notebookId: string,
  query: string,
  limit = 6,
  sourceIds?: string[],
  allowUnrankedFallback = true,
): Promise<SearchResult[]> {
  try {
    // Run vector and keyword searches in parallel
    const [vectorResults, keywordResults] = await Promise.all([
      searchVectorChunks(client, notebookId, query, limit * 3, sourceIds), // Get more for better fusion
      searchKeywordChunks(client, notebookId, query, limit * 3, sourceIds),
    ]);

    let rows: SearchResult[] = [];

    if (vectorResults.length > 0 || keywordResults.length > 0) {
      // Apply RRF to fuse results
      const rankedLists: SearchResult[][] = [];

      // Convert vector results to ranked list (already sorted by similarity)
      if (vectorResults.length > 0) {
        rankedLists.push(vectorResults);
      }

      // Convert keyword results to ranked list (already sorted by relevance)
      if (keywordResults.length > 0) {
        rankedLists.push(keywordResults);
      }

      rows = reciprocalRankFusion(rankedLists);
    }

    // Ultimate fallback search if no results from hybrid search
    if (rows.length === 0 && allowUnrankedFallback) {
      const fallbackResult = await client.query(
        `SELECT sc.id, sc.source_id, sc.content, sc.location_metadata, COALESCE(s.display_name, s.file_name) AS file_name, s.file_type, s.extraction_status, 1.0 AS similarity
         FROM source_chunks sc
         JOIN sources s ON sc.source_id = s.id
         WHERE s.notebook_id = $2 AND s.deleted_at IS NULL AND sc.deleted_at IS NULL
         ${sourceIds ? "AND s.extraction_status = 'completed' AND (cardinality($3::uuid[]) = 0 OR s.id = ANY($3::uuid[]))" : ''}
         LIMIT $1`,
        [limit * 3, notebookId, ...(sourceIds ? [sourceIds] : [])]
      );
      rows = fallbackResult.rows.map((row: any) => ({
        ...row,
        vectorScore: 0,
        keywordScore: 0,
      }));
    }

    // Phase 3: Semantic deduplication to remove near-duplicate chunks
    // This preserves the best chunk from each duplicate group
    rows = deduplicateChunks(rows, {
      similarityThreshold: 0.85,
      fuzzyThreshold: 0.8,
      preserveBestBy: 'rerankScore',
      minChunkLength: 50,
    });

    // Return top 'limit' results
    return rows.slice(0, limit);
  } catch (error: any) {
    logger.error('Failed to search relevant chunks', { error: error.message });
    return [];
  }
}

/**
 * Rerank search results using LLM-based cross-encoder approach
 * Uses the advanced reranking service for better quality
 */
export async function rerankChunks(
  query: string,
  chunks: SearchResult[],
  topK: number = 6,
  settings?: ChatSettings
): Promise<SearchResult[]> {
  if (chunks.length === 0 || chunks.length <= topK) {
    // Still compute confidence for chunks
    return chunks.map(chunk => ({
      ...chunk,
      confidence: chunk.confidence ?? computeChunkConfidence(chunk, '', [])
    })).slice(0, topK);
  }

  try {
    // Use advanced reranking service
    const rerankedChunks = await rerankChunksAdvanced(query, chunks, {
      topK,
      threshold: 0.2,
      temperature: 0.1,
    });

    // Map back to SearchResult format with calibrated scores
    const calibrated = calibrateRelevanceScores(rerankedChunks);
    const filtered = filterByRelevanceThreshold(calibrated, 0.2, Math.min(3, topK));

    return filtered.map(({ chunk, rerankScore, confidence }) => ({
      ...chunk,
      rerankScore,
      confidence,
    }));
  } catch (error: any) {
    logger.warn('Advanced reranking failed, falling back to basic reranking', { error: error.message });

    // Fallback to basic reranking
    try {
      const chunksText = chunks.map((chunk, idx) =>
        `[Chunk ${idx + 1}]\nSource: ${chunk.file_name}\nContent: ${chunk.content.slice(0, 800)}`
      ).join('\n\n---\n\n');

      const rerankPrompt = `You are a relevance evaluator. Given a user query and a list of text chunks from their notebook,
rate the relevance of each chunk to the query on a scale of 0-10.

Query: "${query}"

Chunks:
${chunksText}

Rate each chunk based on:
1. Direct relevance to the query (does it answer the question?)
2. Information density (how much useful info per token?)
3. Authority/credibility of the source
4. Recency/timeliness if applicable

Return ONLY a JSON array of objects with "chunkIndex" (1-based) and "relevanceScore" (0-10).
Example: [{"chunkIndex": 1, "relevanceScore": 8.5}, {"chunkIndex": 2, "relevanceScore": 3.2}, ...]
Order by relevanceScore descending.`;

      const messages = [
        { role: 'system' as const, content: 'You are a precise relevance evaluator. Return only valid JSON.' },
        { role: 'user' as const, content: rerankPrompt },
      ];

      const response = await callChatCompletion(messages, { temperature: 0.1, maxTokens: 1000 });

      let reranked: { chunkIndex: number; relevanceScore: number }[] = [];
      try {
        reranked = JSON.parse(response);
      } catch (parseErr) {
        logger.warn('Failed to parse reranking response, using original order', { error: parseErr });
        return chunks.slice(0, topK);
      }

      // Map reranked scores back to chunks
      const scoredChunks = chunks.map((chunk, idx) => {
        const rerank = reranked.find(r => r.chunkIndex === idx + 1);
        return {
          ...chunk,
          rerankScore: rerank ? rerank.relevanceScore / 10 : 0, // Normalize to 0-1
          confidence: computeChunkConfidence(chunk, query, chunks)
        };
      });

      // Sort by rerank score descending
      scoredChunks.sort((a, b) => (b.rerankScore || 0) - (a.rerankScore || 0));

      // Filter out very low relevance chunks
      const filteredChunks = scoredChunks.filter(c => (c.rerankScore || 0) > 0.2);

      return filteredChunks.slice(0, topK);
    } catch (fallbackError: any) {
      logger.warn('Fallback reranking also failed, using original order', { error: fallbackError.message });
      return chunks.slice(0, topK);
    }
  }
}

/**
 * Get model context window size based on provider/model
 */
function getModelContextWindow(settings?: ChatSettings): number {
  // Default context windows for common providers
  const provider = (process.env.AI_PROVIDER || '').toLowerCase();
  const model = process.env.AI_MODEL || process.env.MODEL || '';

  if (provider === 'anthropic' || model.includes('claude')) {
    return 200000; // Claude 3.5 Sonnet has 200k context
  }
  if (provider === 'openai' || model.includes('gpt-4')) {
    return 128000; // GPT-4o has 128k context
  }
  if (provider === 'gemini') {
    return 1000000; // Gemini 1.5 Pro has 1M context
  }
  if (provider === 'ollama') {
    return 8192; // Default for local models
  }
  return 8192; // Conservative default
}

/**
 * Estimate token count from text (approximate: 4 chars = 1 token)
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Token-aware context assembly: select chunks that fit within token budget
 */
function assembleContextWithinTokenBudget(
  chunks: SearchResult[],
  systemPrompt: string,
  query: string,
  history: ChatMessage[],
  maxContextTokens: number
): { selectedChunks: SearchResult[]; contextText: string } {
  // Reserve tokens for response based on responseLength setting
  const responseTokens = 2000; // Conservative reservation
  const availableForContext = maxContextTokens - responseTokens;

  let selectedChunks: SearchResult[] = [];
  let currentTokens = 0;

  for (const chunk of chunks) {
    const chunkText = `[Source ${selectedChunks.length + 1}: ${chunk.file_name}]\n${chunk.content}`;
    const chunkTokens = estimateTokens(chunkText);

    if (currentTokens + chunkTokens <= availableForContext) {
      selectedChunks.push(chunk);
      currentTokens += chunkTokens;
    } else {
      break;
    }
  }

  const contextText = selectedChunks
    .map((c, i) => {
      const locHeader = c.location_metadata?.formattedTimestamp
        ? ` (Timestamp: ${c.location_metadata.formattedTimestamp})`
        : c.location_metadata?.page
          ? ` (Page: ${c.location_metadata.page})`
          : '';
      return `[Source ${i + 1}: ${c.file_name}${locHeader}]\n${c.content}`;
    })
    .join('\n\n---\n\n');

  return { selectedChunks, contextText };
}

/**
 * Generate RAG answer with proper citations, reranking, and token-aware context
 */
export async function generateRagAnswer(
  query: string,
  contextChunks: SearchResult[],
  history: ChatMessage[] = [],
  settings?: ChatSettings,
  currentImages?: ChatImage[],
  requestId?: string
): Promise<{ answer: string; citations: Citation[] }> {
  // Step 1: Rerank chunks using LLM-based cross-encoder
  const rerankedChunks = await rerankChunks(query, contextChunks, settings?.retrievalLimit || 6);

  // Step 2: Token-aware context assembly
  const modelContextWindow = getModelContextWindow(settings);
  // Build initial system prompt to calculate tokens
  let systemPrompt = `You are SourcePilot, an expert AI research assistant. Your task is to answer the user's question accurately, comprehensively, and directly using ONLY the provided source context below.

Guidelines:
1. Answer the user's question directly first. Support overviews, summaries, explanations, comparisons, key points, and 5W1H (Who, What, When, Where, Why, How).
2. Include precise inline citations referencing the source numbers (e.g. [1], [2]) when stating facts from the sources. If a source has a timestamp or page, incorporate it naturally.
3. If sources contain video descriptions, titles, metadata, or partial information, synthesize what is available to provide a helpful summary or answer based on the title, channel/author, and description. Never give canned refusals or claim you cannot watch videos when video metadata and descriptions are provided.
4. Maintain continuity with previous conversation turns when answering follow-up questions.
5. If the user's question is completely unrelated to the sources or asks for general knowledge not contained in the sources, state clearly that the sources do not contain information to answer the question, and do not fabricate facts.`;

  if (settings) {
    const stylePrompt = settings.responseStyle ? STYLE_PROMPTS[settings.responseStyle] : '';
    const lengthPrompt = settings.responseLength ? LENGTH_PROMPTS[settings.responseLength] : '';
    const formatPrompt = settings.outputFormat ? FORMAT_PROMPTS[settings.outputFormat] : '';
    const customPrompt = settings.customInstructions ? `\nCustom Instructions: ${settings.customInstructions}` : '';
    const languagePrompt = settings.outputLanguage ? `\nOutput language: ${settings.outputLanguage}.` : '';
    const audiencePrompt = settings.audienceLevel ? `\nTarget Audience: ${settings.audienceLevel}` : '';

    systemPrompt += `\n\n--- Response Configuration ---${stylePrompt}${lengthPrompt}${formatPrompt}${customPrompt}${audiencePrompt}${languagePrompt}`;
  }

  // Assemble context within token budget
  const { selectedChunks, contextText } = assembleContextWithinTokenBudget(
    rerankedChunks,
    systemPrompt,
    query,
    history,
    modelContextWindow
  );

  // Build final system prompt with selected context
  systemPrompt = `You are SourcePilot, an expert AI research assistant. Your task is to answer the user's question accurately, comprehensively, and directly using ONLY the provided source context below.

Guidelines:
1. Answer the user's question directly first. Support overviews, summaries, explanations, comparisons, key points, and 5W1H (Who, What, When, Where, Why, How).
2. Include precise inline citations referencing the source numbers (e.g. [1], [2]) when stating facts from the sources. If a source has a timestamp or page, incorporate it naturally.
3. If sources contain video descriptions, titles, metadata, or partial information, synthesize what is available to provide a helpful summary or answer based on the title, channel/author, and description. Never give canned refusals or claim you cannot watch videos when video metadata and descriptions are provided.
4. Maintain continuity with previous conversation turns when answering follow-up questions.
5. If the user's question is completely unrelated to the sources or asks for general knowledge not contained in the sources, state clearly that the sources do not contain information to answer the question, and do not fabricate facts.

Context Sources:
${contextText}`;

  if (settings) {
    const stylePrompt = settings.responseStyle ? STYLE_PROMPTS[settings.responseStyle] : '';
    const lengthPrompt = settings.responseLength ? LENGTH_PROMPTS[settings.responseLength] : '';
    const formatPrompt = settings.outputFormat ? FORMAT_PROMPTS[settings.outputFormat] : '';
    const customPrompt = settings.customInstructions ? `\nCustom Instructions: ${settings.customInstructions}` : '';
    const languagePrompt = settings.outputLanguage ? `\nOutput language: ${settings.outputLanguage}.` : '';
    const audiencePrompt = settings.audienceLevel ? `\nTarget Audience: ${settings.audienceLevel}` : '';

    systemPrompt += `\n\n--- Response Configuration ---${stylePrompt}${lengthPrompt}${formatPrompt}${customPrompt}${audiencePrompt}${languagePrompt}`;
  }

  // Create citations from selected chunks with confidence scores
  const citations: Citation[] = selectedChunks.map((chunk, idx) => {
    let locStr = '';
    if (chunk.location_metadata?.formattedTimestamp) {
      locStr = ` [Timestamp: ${chunk.location_metadata.formattedTimestamp}]`;
    } else if (chunk.location_metadata?.page) {
      locStr = ` [Page: ${chunk.location_metadata.page}]`;
    } else if (chunk.location_metadata?.timestamp !== undefined) {
      const ts = chunk.location_metadata.timestamp;
      const minutes = Math.floor(ts / 60);
      const seconds = ts % 60;
      locStr = ` [${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}]`;
    }
    return {
      sourceId: chunk.source_id,
      fileName: (chunk.file_name || `Source ${idx + 1}`) + locStr,
      snippet: chunk.content.slice(0, 250) + (chunk.content.length > 250 ? '...' : ''),
      location: chunk.location_metadata,
      confidence: chunk.confidence,
      verified: true
    };
  });

  // Prepare conversation history with summarization if needed
  const preparedHistory = await prepareHistoryForRAG(
    history, selectedChunks, systemPrompt, query, modelContextWindow
  );

  const userMessage: ChatMessage = { role: 'user', content: query };
  if (currentImages && currentImages.length > 0) {
    userMessage.images = currentImages;
  }

  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    ...preparedHistory,
    userMessage,
  ];

  // Adjust max tokens based on response length
  const maxTokens = settings?.responseLength === 'short' ? 800
    : settings?.responseLength === 'detailed' ? 2500
    : 1500;

  try {
    const answer = await callChatCompletion(messages, { temperature: 0.2, maxTokens }, requestId);

    // Phase 3: Advanced citation verification and hallucination prevention
    // Use the new citation verification service
    const verifiedCitations = await verifyAllCitations(answer, citations, { temperature: 0.1 });

    // Add uncertainty markers if confidence is low
    const confidenceInfo = calculateAnswerConfidence(verifiedCitations);
    let finalAnswer = answer;
    if (confidenceInfo.overall < 0.8 || confidenceInfo.unsupportedCount > 0) {
      finalAnswer = addUncertaintyMarkers(answer, verifiedCitations);
    }

    // Deduplicate citations
    const finalCitations = deduplicateCitations(verifiedCitations);

    return { answer: finalAnswer || 'Unable to generate response.', citations: finalCitations };
  } catch (error: any) {
    logger.warn('AI provider completion failed in RAG, using fallback snippet generator', { error: error.message });
    let answer = '';
    if (selectedChunks.length > 0) {
      const snippets = selectedChunks.map(c => `From "${c.file_name}": ${c.content.slice(0, 400)}`).join('\n\n');
      answer = `Based on the provided sources in your notebook regarding "${query}":\n\n${snippets}\n\n**Key takeaways:**\n- The retrieved source evidence addresses aspects of your research query.\n- Consulted sources: ${citations.map(c => c.fileName).join(', ')}`;
    } else {
      answer = `I searched your notebook sources for "${query}", but no relevant content or matching chunks were found. Please add relevant sources or refine your question.`;
    }
    return { answer, citations };
  }
}

/**
 * Verify generated answer against source chunks to prevent hallucination
 * Returns verified answer with potentially modified citations
 */
async function verifyAnswerAgainstSources(
  answer: string,
  sourceChunks: SearchResult[],
  query: string
): Promise<{ answer: string; citations: Citation[] }> {
  try {
    // Extract key claims from the answer
    const claims = extractClaims(answer);
    if (claims.length === 0) {
      return { answer, citations: [] };
    }

    // Build source text for verification
    const sourceText = sourceChunks.map((c, i) =>
      `[Source ${i + 1}: ${c.file_name}]\n${c.content}`
    ).join('\n\n---\n\n');

    // Ask LLM to verify claims against sources
    const verificationPrompt = `You are a fact-checker. Verify if the following claims are supported by the provided sources.

Question: "${query}"

Answer to verify:
${answer}

Sources:
${sourceChunks.map((c, i) => `[Source ${i + 1}: ${c.file_name}]\n${c.content}`).join('\n\n---\n\n')}

Claims to verify:
${claims.map((claim, i) => `${i + 1}. ${claim}`).join('\n')}

For each claim, respond with a JSON array of objects:
{
  "claimIndex": 1,
  "supported": true/false,
  "sourceIndex": [1, 2], // 1-based index of supporting sources
  "confidence": 0-1,
  "correction": "corrected version if unsupported"
}

Only include claims that are factually checkable. Skip opinions, hedging language, etc.`;

    const messages = [
      { role: 'system' as const, content: 'You are a precise fact-checker. Return only valid JSON array.' },
      { role: 'user' as const, content: verificationPrompt },
    ];

    const response = await callChatCompletion(messages, { temperature: 0.1, maxTokens: 1500 });

    let verifications: any[] = [];
    try {
      verifications = JSON.parse(response);
      if (!Array.isArray(verifications)) verifications = [];
    } catch {
      // If verification fails, return original answer
      return { answer, citations: [] };
    }

    // Process verifications
    const verifiedCitations: Citation[] = [];
    let modifiedAnswer = answer;

    for (const v of verifications) {
      if (!v.supported && v.correction) {
        // Replace unsupported claim with correction
        modifiedAnswer = modifiedAnswer.replace(claims[v.claimIndex - 1] || '', v.correction);
      }

      if (v.supported && v.sourceIndex && v.sourceIndex.length > 0) {
        for (const srcIdx of v.sourceIndex) {
          if (srcIdx > 0 && srcIdx <= sourceChunks.length) {
            const chunk = sourceChunks[srcIdx - 1];
            verifiedCitations.push({
              sourceId: chunk.source_id,
              fileName: chunk.file_name || `Source ${srcIdx}`,
              snippet: chunk.content.slice(0, 250),
              location: chunk.location_metadata,
              confidence: v.confidence || 0.8,
              verified: true
            });
          }
        }
      }
    }

    // Deduplicate citations by sourceId
    const uniqueCitations = verifiedCitations.filter((c, idx, self) =>
      self.findIndex(c2 => c2.sourceId === c.sourceId) === idx
    );

    return { answer: modifiedAnswer, citations: uniqueCitations };
  } catch (error: any) {
    // If verification fails, return original answer with original citations
    logger.warn('Answer verification failed, using original citations', { error: error.message });
    return { answer, citations: [] };
  }

}

/**
 * Extract factual claims from an answer for verification
 */
function extractClaims(text: string): string[] {
  // Split into sentences and filter for factual claims
  const sentences = text.split(/[.!?]+/).map(s => s.trim()).filter(s => s.length > 20);

  // Filter for factual claims (contain specific facts, numbers, assertions)
  const factualClaims = sentences.filter(s => {
    const lower = s.toLowerCase();
    // Skip hedging language
    if (lower.includes('i think') || lower.includes('i believe') || lower.includes('maybe') ||
        lower.includes('might') || lower.includes('could be') || lower.includes('possibly')) {
      return false;
    }
    // Look for factual indicators
    return /\d+|is|are|was|were|has|have|had|contains|includes|consists of|equals|shows|indicates|demonstrates|proves|suggests|reveals/.test(lower);
  });

  return factualClaims.slice(0, 10); // Limit to 10 claims
}

/**
 * Interface for summarized conversation messages
 */
export interface SummarizedMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  // Use ChatImage import for proper multi-modal support
  images?: Array<{ type: 'base64' | 'url'; data: string; mimeType?: string }>;
  isSummary?: boolean;
  originalMessageCount?: number;
}

/**
 * Summarize conversation history to fit within token budget
 * Keeps recent 4 turns verbatim, summarizes older history into 1-2 condensed messages
 */
export async function summarizeHistory(
  history: ChatMessage[],
  maxSummaryTokens: number = 800
): Promise<{ summary: string; originalMessageCount: number; isSummary: boolean }[]> {
  if (history.length <= 4) {
    // Keep all messages as-is if we have 4 or fewer turns
    return history.map((msg, idx) => ({
      summary: msg.content,
      originalMessageCount: 1,
      isSummary: false,
    }));
  }

  // Keep the most recent 4 turns (2 user, 2 assistant) verbatim
  const recentTurns = history.slice(-4);

  // Summarize the older turns
  const olderHistory = history.slice(0, -4);

  try {
    const turnsText = olderHistory
      .map((msg, idx) => {
        const role = msg.role === 'user' ? 'User' : 'Assistant';
        return `${idx + 1}. [${role}]: ${msg.content.slice(0, 300)}`;
      })
      .join('\n\n');

    const summaryMessages = [
      { role: 'system' as const, content: 'You are a conversation summarizer. Create a concise summary of the chat history.' },
      {
        role: 'user' as const,
        content: `Summarize the following chat conversation in 2-3 paragraphs, capturing key topics, questions, and conclusions. Be concise but comprehensive.

Conversation:
${turnsText}

Summary:`,
      },
    ];

    const summary = await callChatCompletion(summaryMessages, {
      temperature: 0.3,
      maxTokens: maxSummaryTokens,
    });

    return [
      {
        summary: `[SUMMARY: Earlier conversation consolidated - ${olderHistory.length} messages] ${summary}`,
        originalMessageCount: olderHistory.length,
        isSummary: true,
      },
      ...recentTurns.map((msg, idx) => ({
        summary: msg.content,
        originalMessageCount: 1,
        isSummary: false,
      })),
    ];
  } catch (error: any) {
    logger.warn('Failed to summarize history, using fallback', { error: error.message });
    // Fallback: just keep recent turns and truncate older
    return [
      {
        summary: `[EARLIER MESSAGES TRUNCATED: ${olderHistory.length} messages omitted due to token limits.]`,
        originalMessageCount: olderHistory.length,
        isSummary: true,
      },
      ...recentTurns.map((msg, idx) => ({
        summary: msg.content,
        originalMessageCount: 1,
        isSummary: false,
      })),
    ];
  }
}

/**
 * Truncate conversation history to fit within token budget
 * If history is too long, summarize older turns instead of truncating completely
 */
export function truncateHistoryToTokenBudget(
  history: ChatMessage[],
  contextChunks: SearchResult[],
  systemPrompt: string,
  query: string,
  maxTokens: number,
  reserveTokens: number = 1000
): ChatMessage[] {
  // Calculate tokens used by system prompt, context, and query
  const contextText = contextChunks
    .map((c, i) => {
      const locHeader = c.location_metadata?.formattedTimestamp
        ? ` (Timestamp: ${c.location_metadata.formattedTimestamp})`
        : c.location_metadata?.page
          ? ` (Page: ${c.location_metadata.page})`
          : '';
      return `[Source ${i + 1}: ${c.file_name}${locHeader}]\n${c.content}`;
    })
    .join('\n\n---\n\n');

  const systemTokens = estimateTokens(systemPrompt);
  const contextTokens = estimateTokens(contextText);
  const queryTokens = estimateTokens(query);
  const totalFixedTokens = systemTokens + contextTokens + queryTokens + reserveTokens;

  if (totalFixedTokens >= maxTokens) {
    // Not enough room for history, return empty
    return [];
  }

  const availableTokens = maxTokens - totalFixedTokens;
  let usedTokens = 0;
  const truncatedHistory: ChatMessage[] = [];

  // Iterate backwards through history (most recent first)
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    const msgTokens = estimateTokens(msg.content);

    if (usedTokens + msgTokens <= availableTokens) {
      truncatedHistory.unshift(msg);
      usedTokens += msgTokens;
    } else {
      break;
    }
  }

  return truncatedHistory;
}

/**
 * Prepare conversation history for RAG with optional summarization for long histories
 * This async version uses LLM summarization when history is too long
 */
export async function prepareHistoryForRAG(
  history: ChatMessage[],
  contextChunks: SearchResult[],
  systemPrompt: string,
  query: string,
  maxTokens: number,
  maxSummaryTokens: number = 800
): Promise<ChatMessage[]> {
  // First, try simple truncation (for short histories)
  const truncatedHistory = truncateHistoryToTokenBudget(history, contextChunks, systemPrompt, query, maxTokens);

  // If we have room for all messages, return as-is
  if (truncatedHistory.length >= history.length) {
    return truncatedHistory;
  }

  // If history is too long and we have enough room for summarization, use it
  const contextText = contextChunks
    .map((c, i) => {
      const locHeader = c.location_metadata?.formattedTimestamp
        ? ` (Timestamp: ${c.location_metadata.formattedTimestamp})`
        : c.location_metadata?.page
          ? ` (Page: ${c.location_metadata.page})`
          : '';
      return `[Source ${i + 1}: ${c.file_name}${locHeader}]\n${c.content}`;
    })
    .join('\n\n---\n\n');

  const systemTokens = estimateTokens(systemPrompt);
  const contextTokens = estimateTokens(contextText);
  const queryTokens = estimateTokens(query);
  const totalFixedTokens = systemTokens + contextTokens + queryTokens + maxSummaryTokens + 500;

  // Calculate how many tokens we have for history vs summary
  const availableForHistoryAndSummary = maxTokens - totalFixedTokens;

  if (availableForHistoryAndSummary <= 1000) {
    // Not enough room for even summarization, return empty
    return [];
  }

  // Use summarization for long histories
  const summarized = await summarizeHistory(history, maxSummaryTokens);

  // Convert to ChatMessage format
  return summarized.map(s => ({
    role: 'user' as const,
    content: s.summary,
    images: undefined,
  }));
}

/**
 * Generate RAG answer with streaming support, reranking, and token-aware context
 */
export async function* generateRagAnswerStream(
  query: string,
  contextChunks: SearchResult[],
  history: ChatMessage[] = [],
  settings?: ChatSettings,
  currentImages?: ChatImage[],
  requestId?: string,
  signal?: AbortSignal,
  options?: { coverageContext?: string; command?: boolean; json?: boolean },
): AsyncGenerator<{ type: 'start'; citations: Citation[]; chunks: SearchResult[] } | { type: 'token'; content: string }> {
  // Step 1: Rerank chunks using LLM-based cross-encoder
  const rerankedChunks = options?.coverageContext ? contextChunks : await rerankChunks(query, contextChunks, settings?.retrievalLimit || 6);

  // Step 2: Token-aware context assembly
  const modelContextWindow = getModelContextWindow(settings);

  // Build initial system prompt to calculate tokens
  let systemPrompt = `You are SourcePilot, an expert AI research assistant. Your task is to answer the user's question accurately, comprehensively, and directly using ONLY the provided source context below.

Guidelines:
1. Answer the user's question directly first. Support overviews, summaries, explanations, comparisons, key points, and 5W1H (Who, What, When, Where, Why, How).
2. Include precise inline citations referencing the source numbers (e.g. [1], [2]) when stating facts from the sources. If a source has a timestamp or page, incorporate it naturally.
3. If sources contain video descriptions, titles, metadata, or partial information, synthesize what is available to provide a helpful summary or answer based on the title, channel/author, and description. Never give canned refusals or claim you cannot watch videos when video metadata and descriptions are provided.
4. Maintain continuity with previous conversation turns when answering follow-up questions.
5. If the user's question is completely unrelated to the sources or asks for general knowledge not contained in the sources, state clearly that the sources do not contain information to answer the question, and do not fabricate facts.`;

  if (settings) {
    const stylePrompt = settings.responseStyle ? STYLE_PROMPTS[settings.responseStyle] : '';
    const lengthPrompt = settings.responseLength ? LENGTH_PROMPTS[settings.responseLength] : '';
    const formatPrompt = settings.outputFormat ? FORMAT_PROMPTS[settings.outputFormat] : '';
    const customPrompt = settings.customInstructions ? `\nCustom Instructions: ${settings.customInstructions}` : '';
    const languagePrompt = settings.outputLanguage ? `\nOutput language: ${settings.outputLanguage}.` : '';
    const audiencePrompt = settings.audienceLevel ? `\nTarget Audience: ${settings.audienceLevel}` : '';

    systemPrompt += `\n\n--- Response Configuration ---${stylePrompt}${lengthPrompt}${formatPrompt}${customPrompt}${audiencePrompt}${languagePrompt}`;
  }

  // Assemble context within token budget
  const hasCoverage = Boolean(options?.coverageContext);
  const { selectedChunks, contextText } = options?.coverageContext
    ? { selectedChunks: contextChunks, contextText: options.coverageContext }
    : assembleContextWithinTokenBudget(
    rerankedChunks,
    systemPrompt,
    query,
    history,
    modelContextWindow
  );

  // Build final system prompt with selected context
  systemPrompt = `You are SourcePilot, an expert AI research assistant. Your task is to answer the user's question accurately, comprehensively, and directly using ONLY the provided source context below.

Guidelines:
1. Answer the user's question directly first. Support overviews, summaries, explanations, comparisons, key points, and 5W1H (Who, What, When, Where, Why, How).
2. Include precise inline citations referencing the source numbers (e.g. [1], [2]) when stating facts from the sources. If a source has a timestamp or page, incorporate it naturally.
3. If sources contain video descriptions, titles, metadata, or partial information, synthesize what is available to provide a helpful summary or answer based on the title, channel/author, and description. Never give canned refusals or claim you cannot watch videos when video metadata and descriptions are provided.
4. Maintain continuity with previous conversation turns when answering follow-up questions.
5. If the user's question is completely unrelated to the sources or asks for general knowledge not contained in the sources, state clearly that the sources do not contain information to answer the question, and do not fabricate facts.

Context Sources:
${contextText}`;

  if (settings) {
    const stylePrompt = settings.responseStyle ? STYLE_PROMPTS[settings.responseStyle] : '';
    const lengthPrompt = settings.responseLength ? LENGTH_PROMPTS[settings.responseLength] : '';
    const formatPrompt = settings.outputFormat ? FORMAT_PROMPTS[settings.outputFormat] : '';
    const customPrompt = settings.customInstructions ? `\nCustom Instructions: ${settings.customInstructions}` : '';
    const languagePrompt = settings.outputLanguage ? `\nOutput language: ${settings.outputLanguage}.` : '';
    const audiencePrompt = settings.audienceLevel ? `\nTarget Audience: ${settings.audienceLevel}` : '';

    systemPrompt += `\n\n--- Response Configuration ---${stylePrompt}${lengthPrompt}${formatPrompt}${customPrompt}${audiencePrompt}${languagePrompt}`;
  }

  // Create citations from selected chunks with confidence scores
  const citations: Citation[] = selectedChunks.map((chunk, idx) => {
    let locStr = '';
    if (chunk.location_metadata?.formattedTimestamp) {
      locStr = ` [Timestamp: ${chunk.location_metadata.formattedTimestamp}]`;
    } else if (chunk.location_metadata?.page) {
      locStr = ` [Page: ${chunk.location_metadata.page}]`;
    } else if (chunk.location_metadata?.timestamp !== undefined) {
      const ts = chunk.location_metadata.timestamp;
      const minutes = Math.floor(ts / 60);
      const seconds = ts % 60;
      locStr = ` [${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}]`;
    }
    return {
      sourceId: chunk.source_id,
      fileName: (chunk.file_name || `Source ${idx + 1}`) + locStr,
      snippet: chunk.content.slice(0, 250) + (chunk.content.length > 250 ? '...' : ''),
      location: hasCoverage ? { chunkId: chunk.id, scope: 'source' } : chunk.location_metadata,
      confidence: chunk.confidence,
      verified: true
    };
  });

  // Send initial message with citations
  yield { type: 'start', citations, chunks: selectedChunks };

  // Prepare conversation history with summarization if needed
  const preparedHistory = await prepareHistoryForRAG(
    history, selectedChunks, systemPrompt, query, modelContextWindow
  );

  const userMessage: ChatMessage = { role: 'user', content: query };
  if (currentImages && currentImages.length > 0) {
    userMessage.images = currentImages;
  }

  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    ...preparedHistory,
    userMessage,
  ];

  // Adjust max tokens based on response length
  const maxTokens = settings?.responseLength === 'short' ? 800
    : settings?.responseLength === 'detailed' ? 2500
    : 1500;

  let emitted = false;
  try {
    const responseFormat = options?.json ? 'json_object' : undefined;
    for await (const chunk of callChatCompletionStream(messages, { temperature: 0.2, maxTokens, responseFormat }, requestId, signal)) {
      emitted = true;
      yield { type: 'token', content: chunk };
    }
  } catch (error: any) {
    if (emitted || signal?.aborted || options?.command) throw error;
    logger.warn('AI provider streaming failed in RAG, using fallback', { error: error.message });
    let answer = '';
    if (selectedChunks.length > 0) {
      const snippets = selectedChunks.map(c => `From "${c.file_name}": ${c.content.slice(0, 400)}`).join('\n\n');
      answer = `Based on the provided sources in your notebook regarding "${query}":\n\n${snippets}\n\n**Key takeaways:**\n- The retrieved source evidence addresses aspects of your research query.\n- Consulted sources: ${citations.map(c => c.fileName).join(', ')}`;
    } else {
      answer = `I searched your notebook sources for "${query}", but no relevant content or matching chunks were found. Please add relevant sources or refine your question.`;
    }
    // Yield the fallback answer in chunks to simulate streaming
    for (let i = 0; i < answer.length; i += 50) {
      yield { type: 'token', content: answer.slice(i, i + 50) };
    }
  }
}

/**
 * Store citations in the database for a message
 */
export async function storeCitations(
  client: any,
  messageId: string,
  citations: Citation[],
  contextChunks: SearchResult[]
): Promise<void> {
  if (citations.length === 0) return;

  for (const citation of citations) {
    // Find matching chunk
    const matchingChunk = contextChunks.find(chunk =>
      chunk.source_id === citation.sourceId && chunk.content.startsWith(citation.snippet.slice(0, 250))
    ) ?? contextChunks.find(chunk => chunk.source_id === citation.sourceId);
    const chunkId = citation.location?.chunkId || matchingChunk?.id;

    if (chunkId) {
      await client.query(
        `INSERT INTO citations (message_id, source_id, chunk_id, passage_text, location_metadata)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT DO NOTHING`,
        [messageId, citation.sourceId, chunkId, citation.snippet, JSON.stringify(citation.location || {})]
      );
    }
  }
}

/**
 * Get citations for a message
 */
export async function getCitationsForMessage(client: any, messageId: string): Promise<Citation[]> {
  const result = await client.query(
    `SELECT c.*, sc.content as chunk_content, s.file_name
     FROM citations c
     JOIN source_chunks sc ON c.chunk_id = sc.id
     JOIN sources s ON c.source_id = s.id
     WHERE c.message_id = $1`,
    [messageId]
  );

  return result.rows.map((row: any) => ({
    sourceId: row.source_id,
    fileName: row.file_name,
    snippet: row.passage_text || row.chunk_content?.slice(0, 250) || '',
    location: row.location_metadata,
  }));
}
