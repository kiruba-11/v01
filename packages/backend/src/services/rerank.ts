import { createLogger } from '../utils/logger.js';
import { callChatCompletion } from './ai/index.js';
import type { ChatMessage } from './ai/types.js';

const logger = createLogger('rerank');

export interface RerankOptions {
  topK?: number;
  threshold?: number;
  model?: string;
  temperature?: number;
  useCrossEncoder?: boolean;
}

export interface RerankResult {
  chunkIndex: number;
  relevanceScore: number;
  confidence: number;
}

export interface RerankedChunk {
  chunk: any;
  rerankScore: number;
  confidence: number;
}

/**
 * Advanced LLM-based reranking with improved prompts and calibration
 * Supports both pointwise and pairwise comparison approaches
 */
export async function rerankChunksAdvanced(
  query: string,
  chunks: any[],
  options: RerankOptions = {}
): Promise<RerankedChunk[]> {
  const {
    topK = 10,
    threshold = 0.3,
    temperature = 0.1,
    useCrossEncoder = false,
  } = options;

  if (chunks.length === 0 || chunks.length <= topK) {
    return chunks.map((chunk, idx) => ({
      chunk,
      rerankScore: 1.0 - idx * 0.05,
      confidence: 0.8,
    }));
  }

  try {
    // Use improved reranking prompt with better instructions
    const chunksText = chunks.map((chunk, idx) =>
      `[Chunk ${idx + 1}]\nSource: ${chunk.file_name || 'Unknown'}\nContent: ${chunk.content.slice(0, 800)}`
    ).join('\n\n---\n\n');

    const rerankPrompt = `You are an expert relevance evaluator for a RAG system. Given a user query and a list of retrieved text chunks, evaluate the relevance of each chunk to the query.

EVALUATION CRITERIA:
1. Direct Answer Relevance: Does the chunk directly answer or contain information to answer the query?
2. Contextual Relevance: Does the chunk provide relevant background, definitions, or supporting context?
3. Information Density: How much query-relevant information does the chunk contain per token?
4. Authority & Specificity: Does the chunk come from an authoritative source with specific details?
5. Temporal Relevance: Is the information current/relevant to the query's timeframe?

SCORING SCALE (0-10):
- 9-10: Directly answers the query with specific, authoritative information
- 7-8: Highly relevant, contains most information needed to answer
- 5-6: Moderately relevant, provides useful context or partial answer
- 3-4: Marginally relevant, tangentially related or very general
- 1-2: Barely relevant, only shares keywords
- 0: Not relevant at all

CONFIDENCE (0-1): How confident are you in this relevance score? High confidence for clear matches, lower for ambiguous cases.

Query: "${query}"

Chunks to evaluate:
${chunksText}

Return ONLY a valid JSON array of objects with:
- "chunkIndex" (1-based index of the chunk)
- "relevanceScore" (0-10, use decimals for precision)
- "confidence" (0-1)

Example: [{"chunkIndex": 1, "relevanceScore": 9.2, "confidence": 0.95}, {"chunkIndex": 2, "relevanceScore": 4.5, "confidence": 0.7}]

Order by relevanceScore descending.`;

    const messages = [
      { role: 'system' as const, content: 'You are a precise relevance evaluator for RAG systems. Return only valid JSON array.' },
      { role: 'user' as const, content: rerankPrompt },
    ];

    const response = await callChatCompletion(messages, { temperature, maxTokens: 2000 });

    let reranked: RerankResult[] = [];
    try {
      reranked = JSON.parse(response);
    } catch (parseErr) {
      logger.warn('Failed to parse reranking response, using original order', { error: parseErr });
      return chunks.slice(0, topK).map((chunk, idx) => ({
        chunk,
        rerankScore: 1.0 - idx * 0.05,
        confidence: 0.5,
      }));
    }

    // Validate and filter by threshold
    const scoredChunks = chunks.map((chunk, idx) => {
      const rerank = reranked.find(r => r.chunkIndex === idx + 1);
      const relevanceScore = rerank ? rerank.relevanceScore / 10 : 0; // Normalize to 0-1
      const confidence = rerank ? rerank.confidence : 0.3;

      // Apply threshold filtering
      if (relevanceScore < threshold) {
        return null;
      }

      return {
        chunk,
        rerankScore: relevanceScore,
        confidence,
      };
    }).filter((item): item is RerankedChunk => item !== null);

    // Sort by rerank score descending, then by confidence descending
    scoredChunks.sort((a, b) => {
      if (Math.abs(b.rerankScore - a.rerankScore) > 0.01) {
        return b.rerankScore - a.rerankScore;
      }
      return b.confidence - a.confidence;
    });

    return scoredChunks.slice(0, topK);
  } catch (error: any) {
    logger.warn('Advanced reranking failed, using original order', { error: error.message });
    return chunks.slice(0, topK).map((chunk, idx) => ({
      chunk,
      rerankScore: 1.0 - idx * 0.05,
      confidence: 0.3,
    }));
  }
}

/**
 * Pairwise comparison reranking for higher accuracy (more LLM calls but better results)
 */
export async function rerankChunksPairwise(
  query: string,
  chunks: any[],
  options: RerankOptions = {}
): Promise<RerankedChunk[]> {
  const { topK = 10, temperature = 0.1 } = options;

  if (chunks.length <= 1) {
    return chunks.map((chunk, idx) => ({
      chunk,
      rerankScore: 1.0 - idx * 0.05,
      confidence: 0.8,
    }));
  }

  try {
    // Use tournament-style pairwise comparison
    const scores = new Map<number, number>();
    const comparisons = new Map<string, number>();

    // Compare each pair
    for (let i = 0; i < chunks.length; i++) {
      for (let j = i + 1; j < chunks.length; j++) {
        const prompt = `Compare the relevance of two chunks to the query. Which chunk is MORE relevant?

Query: "${query}"

Chunk A (index ${i + 1}):
Source: ${chunks[i].file_name || 'Unknown'}
Content: ${chunks[i].content.slice(0, 600)}

Chunk B (index ${j + 1}):
Source: ${chunks[j].file_name || 'Unknown'}
Content: ${chunks[j].content.slice(0, 600)}

Return ONLY a JSON object: {"winner": "A" or "B", "confidence": 0-1}`;

        const messages = [
          { role: 'system' as const, content: 'Compare relevance of two chunks. Return only valid JSON.' },
          { role: 'user' as const, content: prompt },
        ];

        try {
          const response = await callChatCompletion(messages, { temperature, maxTokens: 100 });
          const result = JSON.parse(response);
          const winner = result.winner === 'A' ? i : j;
          const confidence = result.confidence || 0.7;

          scores.set(winner, (scores.get(winner) || 0) + confidence);
          comparisons.set(`${i}-${j}`, winner === i ? 1 : -1);
        } catch (e) {
          logger.debug('Pairwise comparison failed', { i, j, error: e });
        }
      }
    }

    // Sort by pairwise win score
    const scoredChunks = chunks.map((chunk, idx) => ({
      chunk,
      rerankScore: (scores.get(idx) || 0) / Math.max(1, chunks.length - 1),
      confidence: 0.7,
    }));

    scoredChunks.sort((a, b) => b.rerankScore - a.rerankScore);

    return scoredChunks.slice(0, topK);
  } catch (error: any) {
    logger.warn('Pairwise reranking failed', { error: error.message });
    return chunks.slice(0, topK).map((chunk, idx) => ({
      chunk,
      rerankScore: 1.0 - idx * 0.05,
      confidence: 0.3,
    }));
  }
}

/**
 * Calibrate relevance scores using a validation approach
 * Maps raw scores to calibrated probabilities
 */
export function calibrateRelevanceScores(
  chunks: RerankedChunk[],
  calibrationData?: { score: number; isRelevant: boolean }[]
): RerankedChunk[] {
  // Simple isotonic regression or Platt scaling could be applied here
  // For now, apply a sigmoid calibration to spread scores
  return chunks.map(item => ({
    ...item,
    rerankScore: 1 / (1 + Math.exp(-10 * (item.rerankScore - 0.5))),
  }));
}

/**
 * Filter chunks by relevance threshold with adaptive thresholding
 */
export function filterByRelevanceThreshold(
  chunks: RerankedChunk[],
  threshold: number = 0.3,
  minChunks: number = 3
): RerankedChunk[] {
  const filtered = chunks.filter(c => c.rerankScore >= threshold);

  // If too few chunks pass threshold, lower it adaptively
  if (filtered.length < minChunks && chunks.length >= minChunks) {
    const sorted = [...chunks].sort((a, b) => b.rerankScore - a.rerankScore);
    return sorted.slice(0, minChunks);
  }

  return filtered;
}