import { createLogger } from '../utils/logger.js';
import { generateEmbedding } from './embeddings.js';

const logger = createLogger('deduplication');

export interface DedupOptions {
  similarityThreshold?: number; // Cosine similarity threshold for semantic deduplication
  fuzzyThreshold?: number;      // Jaccard/Levenshtein threshold for near-duplicate
  preserveBestBy?: 'rerankScore' | 'vectorScore' | 'keywordScore' | 'first' | 'longest';
  minChunkLength?: number;      // Minimum chunk length to consider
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
 * Calculate Jaccard similarity between two strings
 */
export function jaccardSimilarity(str1: string, str2: string): number {
  const set1 = new Set(str1.toLowerCase().split(/\s+/).filter(w => w.length > 2));
  const set2 = new Set(str2.toLowerCase().split(/\w+/).filter(w => w.length > 2));

  if (set1.size === 0 && set2.size === 0) return 1;
  if (set1.size === 0 || set2.size === 0) return 0;

  const intersection = new Set([...set1].filter(x => set2.has(x)));
  const union = new Set([...set1, ...set2]);

  return intersection.size / union.size;
}

/**
 * Calculate cosine similarity between two embedding vectors
 */
export function cosineSimilarity(vec1: number[], vec2: number[]): number {
  if (vec1.length !== vec2.length) return 0;

  let dotProduct = 0;
  let norm1 = 0;
  let norm2 = 0;

  for (let i = 0; i < vec1.length; i++) {
    dotProduct += vec1[i] * vec2[i];
    norm1 += vec1[i] * vec1[i];
    norm2 += vec2[i] * vec2[i];
  }

  if (norm1 === 0 || norm2 === 0) return 0;
  return dotProduct / (Math.sqrt(norm1) * Math.sqrt(norm2));
}

/**
 * Simple Levenshtein distance (optimized for short strings)
 */
export function levenshteinSimilarity(str1: string, str2: string): number {
  // Quick length-based early exit
  const len1 = str1.length;
  const len2 = str2.length;

  if (Math.abs(len1 - len2) > Math.max(len1, len2) * 0.5) {
    return 0; // Too different in length
  }

  // Use shorter string as columns for memory efficiency
  const shorter = len1 < len2 ? str1 : str2;
  const longer = len1 < len2 ? str2 : str1;
  const m = shorter.length;
  const n = longer.length;

  if (m === 0) return 0;

  // Only keep two rows
  let prevRow = new Array(m + 1);
  const currRow = new Array(m + 1);

  for (let j = 0; j <= m; j++) {
    prevRow[j] = j;
  }

  for (let i = 1; i <= n; i++) {
    currRow[0] = i;
    for (let j = 1; j <= m; j++) {
      const cost = longer[i - 1] === shorter[j - 1] ? 0 : 1;
      currRow[j] = Math.min(
        prevRow[j] + 1,      // deletion
        currRow[j - 1] + 1,  // insertion
        prevRow[j - 1] + cost // substitution
      );
    }
    // Swap rows
    const temp = prevRow;
    prevRow = currRow;
    currRow[0] = 0; // Will be overwritten anyway
  }

  const distance = prevRow[m];
  const maxLen = Math.max(len1, len2);
  return 1 - distance / maxLen;
}

/**
 * Detect near-duplicates using multiple similarity measures
 */
export function detectNearDuplicates(
  chunks: any[],
  options: DedupOptions = {}
): Map<string, string[]> {
  const {
    similarityThreshold = 0.85,
    fuzzyThreshold = 0.8,
    minChunkLength = 50,
  } = options;

  const duplicateGroups = new Map<string, string[]>();
  const processed = new Set<string>();

  for (let i = 0; i < chunks.length; i++) {
    const chunkA = chunks[i];
    const keyA = `${chunkA.source_id}:${chunkA.id}`;

    if (processed.has(keyA)) continue;
    if (chunkA.content.length < minChunkLength) continue;

    const group: string[] = [keyA];

    for (let j = i + 1; j < chunks.length; j++) {
      const chunkB = chunks[j];
      const keyB = `${chunkB.source_id}:${chunkB.id}`;

      if (processed.has(keyB)) continue;
      if (chunkB.content.length < minChunkLength) continue;

      // Quick check: same source and very similar length
      if (chunkA.source_id === chunkB.source_id &&
          Math.abs(chunkA.content.length - chunkB.content.length) < 50) {
        // Likely overlapping chunks from same document
        group.push(keyB);
        processed.add(keyB);
        continue;
      }

      // Semantic similarity via embeddings (if available)
      if (chunkA.embedding && chunkB.embedding) {
        const sim = cosineSimilarity(chunkA.embedding, chunkB.embedding);
        if (sim >= similarityThreshold) {
          group.push(keyB);
          processed.add(keyB);
          continue;
        }
      }

      // Jaccard similarity for word overlap
      const jaccard = jaccardSimilarity(chunkA.content, chunkB.content);
      if (jaccard >= fuzzyThreshold) {
        group.push(keyB);
        processed.add(keyB);
        continue;
      }

      // Levenshtein for very similar text (expensive, use sparingly)
      // Only run if Jaccard is moderately high
      if (jaccard > 0.5) {
        const lev = levenshteinSimilarity(
          chunkA.content.slice(0, 500),
          chunkB.content.slice(0, 500)
        );
        if (lev >= fuzzyThreshold) {
          group.push(keyB);
          processed.add(keyB);
          continue;
        }
      }
    }

    if (group.length > 1) {
      duplicateGroups.set(keyA, group);
    }
    processed.add(keyA);
  }

  return duplicateGroups;
}

/**
 * Select the best chunk from a duplicate group
 */
export function selectBestChunk(
  chunks: any[],
  group: string[],
  preserveBestBy: DedupOptions['preserveBestBy'] = 'rerankScore'
): any {
  const groupChunks = chunks.filter(c => group.includes(`${c.source_id}:${c.id}`));

  if (groupChunks.length === 0) return null;
  if (groupChunks.length === 1) return groupChunks[0];

  switch (preserveBestBy) {
    case 'rerankScore':
      return groupChunks.reduce((best, current) =>
        (current.rerankScore || 0) > (best.rerankScore || 0) ? current : best
      );
    case 'vectorScore':
      return groupChunks.reduce((best, current) =>
        (current.vectorScore || 0) > (best.vectorScore || 0) ? current : best
      );
    case 'keywordScore':
      return groupChunks.reduce((best, current) =>
        (current.keywordScore || 0) > (best.keywordScore || 0) ? current : best
      );
    case 'longest':
      return groupChunks.reduce((best, current) =>
        current.content.length > best.content.length ? current : best
      );
    case 'first':
    default:
      return groupChunks[0];
  }
}

/**
 * Deduplicate chunks, preserving the best from each duplicate group
 */
export function deduplicateChunks(
  chunks: any[],
  options: DedupOptions = {}
): any[] {
  const {
    preserveBestBy = 'rerankScore',
  } = options;

  const duplicateGroups = detectNearDuplicates(chunks, options);
  const toRemove = new Set<string>();

  // Collect all chunks to remove (all but the best in each group)
  for (const [, group] of duplicateGroups) {
    const bestChunk = selectBestChunk(chunks, group, preserveBestBy);
    if (!bestChunk) continue;

    const bestKey = `${bestChunk.source_id}:${bestChunk.id}`;
    for (const key of group) {
      if (key !== bestKey) {
        toRemove.add(key);
      }
    }
  }

  // Filter out duplicates
  const deduplicated = chunks.filter(c => !toRemove.has(`${c.source_id}:${c.id}`));

  logger.info(`Deduplication: ${chunks.length} -> ${deduplicated.length} chunks (removed ${chunks.length - deduplicated.length} near-duplicates)`);

  return deduplicated;
}

/**
 * Generate embeddings for chunks that don't have them (for semantic deduplication)
 */
export async function generateEmbeddingsForDedup(
  chunks: any[],
  batchSize: number = 10
): Promise<any[]> {
  const chunksWithoutEmbedding = chunks.filter(c => !c.embedding && c.content.length > 100);

  if (chunksWithoutEmbedding.length === 0) {
    return chunks;
  }

  logger.info(`Generating embeddings for ${chunksWithoutEmbedding.length} chunks for deduplication`);

  // Generate embeddings in batches
  for (let i = 0; i < chunksWithoutEmbedding.length; i += batchSize) {
    const batch = chunksWithoutEmbedding.slice(i, i + batchSize);
    const texts = batch.map(c => c.content);

    try {
      // Use the embeddings service batch function
      const { generateEmbeddingsBatch } = await import('./embeddings.js');
      const embeddings = await generateEmbeddingsBatch(texts, batchSize);

      for (let j = 0; j < batch.length; j++) {
        batch[j].embedding = embeddings[j];
      }
    } catch (error: any) {
      logger.warn('Failed to generate embeddings for deduplication', { error: error.message });
    }

    // Small delay to avoid rate limits
    if (i + batchSize < chunksWithoutEmbedding.length) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }

  return chunks;
}