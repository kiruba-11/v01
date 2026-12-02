import { getPool } from '../db/init.js';
import { createLogger } from '../utils/logger.js';
import { promises as fs } from 'fs';
import { broadcastSourceUpdate } from '../websocket/jobServer.js';

const logger = createLogger('source-lifecycle');

/**
 * Centralized source processing lifecycle management.
 * Ensures consistent status updates across all job handlers.
 */

export enum SourceStatus {
  PENDING = 'pending',
  PROCESSING = 'processing',
  COMPLETED = 'completed',
  FAILED = 'failed',
}

export interface SourceUpdateData {
  sourceId: string;
  extractionStatus?: SourceStatus;
  language?: string;
  detectedLanguage?: string;
  sourceStatus?: string;
  statusReason?: string;
  metadataJson?: string;
  fileName?: string;
  fileType?: string;
  fileSize?: number;
  error?: string;
  onlyIfActive?: boolean;
}

/**
 * Update source status in PostgreSQL with proper error handling
 */
export async function updateSourceStatus(data: SourceUpdateData): Promise<void> {
  const { sourceId, ...updates } = data;

  const pool = getPool();
  const client = await pool.connect();

  try {
    // Build dynamic update query
    const setClauses: string[] = [];
    const values: any[] = [];
    let paramIndex = 1;

    if (updates.extractionStatus) {
      setClauses.push(`extraction_status = $${paramIndex++}`);
      values.push(updates.extractionStatus);
    }
    if (updates.language) {
      setClauses.push(`language = $${paramIndex++}`);
      values.push(updates.language);
    }
    if (updates.detectedLanguage) {
      setClauses.push(`detected_language = $${paramIndex++}`);
      values.push(updates.detectedLanguage);
    }
    if (updates.sourceStatus) {
      setClauses.push(`source_status = $${paramIndex++}`);
      values.push(updates.sourceStatus);
    }
    if (updates.statusReason) {
      setClauses.push(`status_reason = $${paramIndex++}`);
      values.push(updates.statusReason);
    }
    if (updates.metadataJson) {
      setClauses.push(`metadata_json = $${paramIndex++}`);
      values.push(updates.metadataJson);
    }
    if (updates.fileName) {
      setClauses.push(`file_name = $${paramIndex++}`);
      values.push(updates.fileName);
    }
    if (updates.fileType) {
      setClauses.push(`file_type = $${paramIndex++}`);
      values.push(updates.fileType);
    }
    if (updates.fileSize !== undefined) {
      setClauses.push(`file_size = $${paramIndex++}`);
      values.push(updates.fileSize);
    }

    // Always update updated_at
    setClauses.push(`updated_at = NOW()`);

    if (setClauses.length > 1) { // More than just updated_at
      values.push(sourceId);

      const query = `
        UPDATE sources
        SET ${setClauses.join(', ')}
        WHERE id = $${paramIndex} AND deleted_at IS NULL
        ${updates.onlyIfActive ? "AND extraction_status IN ('pending', 'processing')" : ""}
        RETURNING notebook_id
      `;

      const result = await client.query(query, values);
      const notebookId = result.rows[0]?.notebook_id;
      logger.debug('Source status updated', { sourceId, extractionStatus: updates.extractionStatus });

      // Broadcast source update via WebSocket
      if (notebookId) {
        broadcastSourceUpdate(notebookId, {
          sourceId,
          notebookId,
          status: updates.extractionStatus || updates.sourceStatus || 'unknown',
          stage: updates.sourceStatus,
          fileName: updates.fileName,
          error: updates.error,
        });
      }
    }
  } catch (error: any) {
    logger.error('Failed to update source status', { sourceId, error: error.message });
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Mark source as processing (worker has started)
 */
export async function markSourceProcessing(sourceId: string): Promise<void> {
  await updateSourceStatus({
    sourceId,
    extractionStatus: SourceStatus.PROCESSING,
  });
}

/**
 * Mark source as completed successfully
 */
export async function markSourceCompleted(
  sourceId: string,
  data: {
    language: string;
    detectedLanguage: string;
    sourceStatus: string;
    statusReason: string;
    metadataJson?: string;
    fileName?: string;
    fileType?: string;
    fileSize?: number;
  }
): Promise<void> {
  await updateSourceStatus({
    sourceId,
    extractionStatus: SourceStatus.COMPLETED,
    ...data,
  });
}

/**
 * Mark source as failed with error message
 */
export async function markSourceFailed(
  sourceId: string,
  error: string,
  partialData?: Partial<{
    sourceStatus: string;
    statusReason: string;
  }>
): Promise<void> {
  await updateSourceStatus({
    sourceId,
    extractionStatus: SourceStatus.FAILED,
    sourceStatus: partialData?.sourceStatus || 'failed',
    statusReason: partialData?.statusReason || `Processing failed: ${error}`,
    error,
  });
}

/**
 * Initialize source with pending status (called after creation)
 */
export async function initializeSource(sourceId: string): Promise<void> {
  await updateSourceStatus({
    sourceId,
    extractionStatus: SourceStatus.PENDING,
    sourceStatus: 'pending',
    statusReason: 'Source created, awaiting processing',
  });
}

/**
 * Mark source as failed with error message (alias for markSourceFailed)
 */
export async function markFailed(
  sourceId: string,
  error: string,
  statusReason?: string
): Promise<void> {
  await markSourceFailed(sourceId, error, {
    statusReason: statusReason || `Processing failed: ${error}`
  });
}

/**
 * Clean up temporary file with error handling
 */
export async function cleanupTempFile(filePath?: string): Promise<void> {
  if (!filePath) return;

  try {
    await fs.unlink(filePath);
    logger.debug('Cleaned up temp file', { filePath });
  } catch (error: any) {
    if (error.code !== 'ENOENT') {
      logger.warn('Failed to cleanup temp file', { filePath, error: error.message });
    }
  }
}

/**
 * Generate embeddings for chunks and store them
 */
export async function storeChunksWithEmbeddings(
  client: any,
  sourceId: string,
  chunks: Array<{ content: string; location?: any }>
): Promise<number> {
  const { generateEmbedding } = await import('./embeddings.js');
  const { v4: uuidv4 } = await import('uuid');

  let storedCount = 0;

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    let embedding: number[] = [];

    try {
      embedding = await generateEmbedding(chunk.content);
    } catch (embErr) {
      logger.warn(`Embedding generation failed for chunk ${i}`, {
        sourceId,
        error: (embErr as any).message
      });
    }

    const vectorString = embedding.length > 0 ? `[${embedding.join(',')}]` : null;

    try {
      await client.query(
        `INSERT INTO source_chunks (id, source_id, chunk_index, content, location_metadata, embedding)
         VALUES ($1, $2, $3, $4, $5, $6::vector)`,
        [uuidv4(), sourceId, i, chunk.content, JSON.stringify(chunk.location || {}), vectorString]
      );
    } catch {
      // Fallback without vector cast
      await client.query(
        `INSERT INTO source_chunks (id, source_id, chunk_index, content, location_metadata)
         VALUES ($1, $2, $3, $4, $5)`,
        [uuidv4(), sourceId, i, chunk.content, JSON.stringify(chunk.location || {})]
      );
    }
    storedCount++;
  }

  return storedCount;
}
/**
 * Prepare vectors outside a DB transaction, then publish all passages and the
 * terminal state together. Other sources remain available during indexing.
 */
export async function indexUploadedSource(
  sourceId: string,
  chunks: Array<{ content: string; location?: unknown }>,
  details: { language: string; detectedLanguage: string; metadataJson: string },
) {
  if (!chunks.length) throw new Error('No readable text was found in this file.');
  const { embedSourceBatch } = await import('./ai/aiClient.js');
  const { timeSourceStage } = await import('./sourceTiming.js');
  const pool = getPool();

  const schema = await pool.query(
    "SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'source_chunks'::regclass AND attname = 'embedding' AND NOT attisdropped) AS enabled"
  );
  const vectorEnabled = schema.rows[0].enabled;
  const batchSize = 32;
  const embeddings = new Map<string, number[]>();
  if (vectorEnabled) {
    await updateSourceStatus({ sourceId, extractionStatus: SourceStatus.PROCESSING, sourceStatus: 'embedding', statusReason: 'Generating embeddings.', onlyIfActive: true });
    await timeSourceStage(sourceId, 'embedding', async () => {
      // Identical inputs within a source share their embedding.
      const uniqueTexts = [...new Set(chunks.map(chunk => chunk.content))];
      for (let offset = 0; offset < uniqueTexts.length; offset += batchSize) {
        const texts = uniqueTexts.slice(offset, offset + batchSize);
        const vectors = await embedSourceBatch(texts);
        texts.forEach((text, index) => embeddings.set(text, vectors[index]));
      }
    });
  }
  await updateSourceStatus({ sourceId, extractionStatus: SourceStatus.PROCESSING, sourceStatus: 'indexing', statusReason: 'Indexing for AI Research.', onlyIfActive: true });
  const notebookId = await timeSourceStage(sourceId, 'indexing', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const source = await client.query(
        'SELECT notebook_id, extraction_status FROM sources WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [sourceId]
      );
      if (!source.rows.length || source.rows[0].extraction_status === 'completed') {
        await client.query('ROLLBACK');
        return null;
      }

      // An interrupted legacy job may already have written passages. Soft delete
      // them to preserve any citations before publishing the complete index.
      await client.query('UPDATE source_chunks SET deleted_at = NOW() WHERE source_id = $1 AND deleted_at IS NULL', [sourceId]);
      for (let offset = 0; offset < chunks.length; offset += batchSize) {
        const group = chunks.slice(offset, offset + batchSize);
        const rows = group.map((chunk, index) => ({
          idx: offset + index,
          content: chunk.content,
          location: chunk.location ?? {},
          vector: vectorEnabled ? `[${embeddings.get(chunk.content)!.join(',')}]` : null,
        }));
        await client.query(
          `INSERT INTO source_chunks (source_id, chunk_index, content, location_metadata${vectorEnabled ? ', embedding' : ''})
           SELECT $1::uuid, idx, content, location${vectorEnabled ? ', vector::vector' : ''}
           FROM jsonb_to_recordset($2::jsonb) AS chunk(idx integer, content text, location jsonb, vector text)`,
          [sourceId, JSON.stringify(rows)]
        );
      }
      await client.query(
        `UPDATE sources SET extraction_status = 'completed', source_status = 'completed', status_reason = $2,
         language = $3, detected_language = $4, metadata_json = $5, updated_at = NOW() WHERE id = $1`,
        [sourceId, vectorEnabled ? 'File processed successfully.' : 'Ready for keyword retrieval.', details.language,
          details.detectedLanguage, details.metadataJson]
      );
      await client.query('COMMIT');
      return source.rows[0].notebook_id as string;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });
  if (notebookId) broadcastSourceUpdate(notebookId, { sourceId, notebookId, status: 'completed', stage: 'completed' });
  return Boolean(notebookId);
}
