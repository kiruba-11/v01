import { createLogger } from '../utils/logger.js';
import { generateEmbedding as unifiedGenerateEmbedding } from './ai/index.js';

const logger = createLogger('embeddings');

/**
 * Generate embedding for a single text
 */
export async function generateEmbedding(text: string): Promise<number[]> {
  return unifiedGenerateEmbedding(text);
}

/**
 * Generate embeddings for multiple texts in batches
 */
export async function generateEmbeddingsBatch(
  texts: string[],
  batchSize: number = 10
): Promise<number[][]> {
  const embeddings: number[][] = [];

  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);
    const batchEmbeddings = await Promise.all(
      batch.map(text => generateEmbedding(text))
    );
    embeddings.push(...batchEmbeddings);

    // Small delay to avoid rate limits
    if (i + batchSize < texts.length) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }

  return embeddings;
}

/**
 * Check if embeddings are available (real vs pseudo)
 */
export function isRealEmbeddingProvider(): boolean {
  const config = require('./ai/config.js').resolveAIConfig('embedding');
  return config.baseUrl.includes('openai.com') ||
         config.baseUrl.includes('anthropic.com') ||
         config.baseUrl.includes('googleapis.com') ||
         config.baseUrl.includes('api.groq.com');
}

/**
 * Get embedding dimensions for current provider
 */
export function getEmbeddingDimensions(): number {
  return 1536; // Standard for most providers
}