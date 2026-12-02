import { Router, Request, Response } from 'express';
import { getPool } from '../db/init.js';
import { createLogger } from '../utils/logger.js';
import { authenticateToken } from '../middleware/auth.js';
import multer from 'multer';
import { v4 as uuidv4 } from 'uuid';
import { createWriteStream, promises as fs } from 'fs';
import { pipeline } from 'node:stream/promises';
import path from 'path';
import { extractYouTubeVideoId } from '../services/ingestion.js';
import { scanFileContent } from '../services/fileScanner.js';
import { enqueueJob } from '../services/jobQueue.js';
import { initializeSource, markFailed } from '../services/sourceLifecycle.js';
import { logSourceTiming, timeSourceStage } from '../services/sourceTiming.js';
import { broadcastSourceUpdate } from '../websocket/jobServer.js';

const router = Router({ mergeParams: true });
const logger = createLogger('sources');

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const UPLOAD_FORMATS = [
  { label: 'PDF', extensions: ['pdf'], mimeType: 'application/pdf' },
  { label: 'DOCX', extensions: ['docx'], mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  { label: 'TXT', extensions: ['txt'], mimeType: 'text/plain' },
  { label: 'Markdown', extensions: ['md', 'markdown'], mimeType: 'text/markdown' },
  { label: 'CSV', extensions: ['csv'], mimeType: 'text/csv' },
  { label: 'XLSX', extensions: ['xlsx'], mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  { label: 'PNG', extensions: ['png'], mimeType: 'image/png' },
  { label: 'JPEG', extensions: ['jpg', 'jpeg'], mimeType: 'image/jpeg' },
  { label: 'WebP', extensions: ['webp'], mimeType: 'image/webp' },
];

router.get('/upload-options', authenticateToken, (_req, res) => {
  res.json({ maxBytes: MAX_UPLOAD_BYTES, formats: UPLOAD_FORMATS });
});

// Configure multer for file uploads
const upload = multer({
  storage: {
    _handleFile(req, file, callback) {
      const controller = new AbortController();
      const abort = () => controller.abort();
      req.once('aborted', abort);
      if (req.aborted) abort();
      const directory = path.join(process.cwd(), 'uploads');
      const temporaryFile = path.join(directory, uuidv4());

      async function write() {
        try {
          await fs.mkdir(directory, { recursive: true });
          controller.signal.throwIfAborted();
          const output = createWriteStream(temporaryFile, { flags: 'wx' });
          await pipeline(file.stream, output, { signal: controller.signal });
          return { path: temporaryFile, size: output.bytesWritten };
        } catch (error) {
          await fs.unlink(temporaryFile).catch(() => {});
          throw error;
        } finally {
          req.off('aborted', abort);
        }
      }

      void write().then(info => callback(null, info), callback);
    },
    _removeFile(_req, file, callback) {
      void fs.unlink(file.path).then(() => callback(null), callback);
    },
  },
  limits: { fileSize: MAX_UPLOAD_BYTES + 1, files: 1, fields: 1 },
  fileFilter: (_req, file, cb) => {
    const extension = path.extname(file.originalname).slice(1).toLowerCase();
    const format = UPLOAD_FORMATS.find(item => item.extensions.includes(extension));
    const allowed = UPLOAD_FORMATS.some(item => item.mimeType === file.mimetype);
    // Some clients report a supported file as generic binary or plain text.
    if (format && (file.mimetype === 'application/octet-stream' ||
      (file.mimetype === 'text/plain' && format.mimeType.startsWith('text/')) ||
      (file.mimetype === 'application/vnd.ms-excel' && extension === 'csv'))) {
      file.mimetype = format.mimeType;
      cb(null, true);
    } else if (allowed) {
      cb(null, true);
    } else {
      cb(new Error('Unsupported file format.'));
    }
  },
});

// List sources in a notebook
router.get('/', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify notebook ownership
      const notebookResult = await client.query(
        `SELECT n.id FROM notebooks n WHERE n.id = $1 AND n.deleted_at IS NULL
         AND (n.owner_id = $2 OR EXISTS (
           SELECT 1 FROM notebook_permissions p
           WHERE p.notebook_id = n.id AND p.user_id = $2 AND p.revoked_at IS NULL
         ))`,
        [notebookId, userId]
      );

      if (notebookResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      // List sources
      const result = await client.query(
        `SELECT id, file_name, display_name, file_type, file_size, extraction_status, language, detected_language, source_status, status_reason, metadata_json, created_at, updated_at
         FROM sources WHERE notebook_id = $1 AND deleted_at IS NULL
         ORDER BY created_at DESC`,
        [notebookId]
      );

      res.json(result.rows);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to list sources', { error: error.message });
    res.status(500).json({ error: 'Failed to list sources' });
  }
});

// Save to disk first, validate, then acknowledge as soon as the queue accepts the job.
router.post('/', authenticateToken, async (req: Request, res: Response) => {
  const { notebookId } = req.params;
  const userId = (req as any).userId;
  const sourceId = uuidv4();
  const startedAt = Date.now();
  let queued = false;
  let inserted = false;

  try {
    const pool = getPool();
    const owner = await pool.query(
      'SELECT id FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL',
      [notebookId, userId]
    );
    if (!owner.rowCount) {
      res.status(404).json({ error: 'Notebook not found' });
      return;
    }
    await timeSourceStage(sourceId, 'transfer', () => new Promise<void>((resolve, reject) => {
      const abort = () => reject(new Error('Upload interrupted'));
      req.once('aborted', abort);
      if (req.aborted) {
        req.off('aborted', abort);
        abort();
        return;
      }
      upload.single('file')(req, res, error => {
        req.off('aborted', abort);
        if (error) reject(error);
        else resolve();
      });
    }));
    const file = req.file;
    const requestedLanguage = req.body?.language || 'auto';
    if (!file) {
      res.status(400).json({ error: 'No file provided' });
      return;
    }

    const scanResult = await timeSourceStage(sourceId, 'file_scan', async () => {
      const buffer = await fs.readFile(file.path);
      return scanFileContent(buffer, file.mimetype, file.originalname);
    });
    if (!scanResult.safe) {
      res.status(400).json({ error: 'File failed validation', details: scanResult.threats });
      return;
    }

    const source = await timeSourceStage(sourceId, 'save_source', async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Serialize equivalent uploads within this notebook, including from multiple tabs.
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${notebookId}:${scanResult.fileHash}`]);
        const result = await client.query(
          `INSERT INTO sources (id, notebook_id, file_name, file_type, file_size, file_hash,
                                extraction_status, source_status, status_reason, language)
           SELECT $1::uuid, $2::uuid, $3, $4, $5::integer, $6::varchar, 'pending', 'pending', 'Awaiting processing.', $7
           WHERE EXISTS (SELECT 1 FROM notebooks WHERE id = $2 AND owner_id = $8 AND deleted_at IS NULL)
           AND NOT EXISTS (
             SELECT 1 FROM sources WHERE notebook_id = $2 AND file_hash = $6 AND deleted_at IS NULL
             AND extraction_status <> 'failed'
           )
           RETURNING id, file_name, file_type, file_size, extraction_status, source_status, language, created_at`,
          [sourceId, notebookId, file.originalname, file.mimetype, file.size, scanResult.fileHash, requestedLanguage, userId]
        );
        await client.query('COMMIT');
        return result.rows[0];
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    });

    if (!source) {
      res.status(409).json({ error: 'This file already exists in the notebook, or the notebook was removed.' });
      return;
    }
    inserted = true;

    await timeSourceStage(sourceId, 'enqueue', () => enqueueJob({
      sourceId, notebookId, userId, filePath: file.path, mimeType: file.mimetype, requestedLanguage,
      uploadStartedAt: startedAt, action: 'process_source', idempotencyKey: `process_source:${sourceId}`,
    }));
    queued = true;
    res.status(201).json({
      ...source,
      scanResult: { warnings: scanResult.warnings, recommendations: scanResult.recommendations },
    });
  } catch (error) {
    if (req.aborted) return;
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'File exceeds the 100 MB limit.' });
    } else if (error instanceof multer.MulterError || (error instanceof Error && error.message === 'Unsupported file format.')) {
      res.status(400).json({ error: 'Choose one of the supported file formats per request.' });
    } else {
      if (inserted) await markFailed(sourceId, 'Queue unavailable', 'Could not start processing. Upload the file again.').catch(() => {});
      logger.error('Failed to save or queue source', {
        sourceId,
        code: error && typeof error === 'object' && 'code' in error ? error.code : undefined,
      });
      res.status(500).json({ error: 'Could not save or queue this file. Try again.' });
    }
  } finally {
    logSourceTiming(sourceId, 'upload_acknowledgement', startedAt, queued);
    if (!queued && req.file?.path) await fs.unlink(req.file.path).catch(() => {});
  }
});

// Ingest URL source
router.post('/url', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { url, language: requestedLanguage = 'auto' } = req.body;

    if (!url || typeof url !== 'string') {
      res.status(400).json({ error: 'Valid URL is required' });
      return;
    }

    try {
      new URL(url);
    } catch {
      res.status(400).json({ error: 'Invalid URL format' });
      return;
    }

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify notebook ownership
      const notebookResult = await client.query(
        'SELECT owner_id FROM notebooks WHERE id = $1 AND deleted_at IS NULL',
        [notebookId]
      );

      if (notebookResult.rows.length === 0 || notebookResult.rows[0].owner_id !== userId) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      const sourceId = uuidv4();
      const videoId = extractYouTubeVideoId(url);
      const isYouTube = videoId !== null;
      const enableDeepRead = isYouTube && process.env.ENABLE_DEEP_READ === 'true';

      // For YouTube videos, use the new process_youtube job type for better handling
      const jobAction = isYouTube ? 'process_youtube' : 'process_url';

      const jobData: any = {
        sourceId,
        notebookId,
        userId,
        url,
        requestedLanguage,
        videoId: videoId || undefined,
        enableDeepRead,
        mimeType: isYouTube ? 'video/youtube' : 'text/html',
        action: jobAction,
        // Add idempotency key to prevent duplicate jobs
        idempotencyKey: `${jobAction}:${sourceId}:${notebookId}:${url}`,
      };

      const insertResult = await client.query(
        `INSERT INTO sources (id, notebook_id, file_name, file_type, file_size, file_hash, extraction_status, language)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7)
         RETURNING id, file_name, file_type, file_size, extraction_status, language, created_at`,
        [sourceId, notebookId, url, isYouTube ? 'video/youtube' : 'text/html', 0, uuidv4(), requestedLanguage]
      );

      const source = insertResult.rows[0];

      // Initialize source lifecycle
      await initializeSource(sourceId);

      // Enqueue URL processing job - BEFORE response
      // Single job handles both regular extraction and deep read routing
      try {
        await enqueueJob(jobData);
      } catch (enqueueError: any) {
        // If enqueue fails, mark source as failed and return error
        await markFailed(sourceId, enqueueError.message, 'Failed to queue URL processing job');
        res.status(500).json({ error: 'Failed to queue URL processing job' });
        return;
      }

      // Send response after successful enqueue
      res.status(201).json(source);

    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to ingest URL', { error: error.message });
    res.status(400).json({ error: error.message || 'Failed to ingest URL' });
  }
});

// Update source language
router.patch('/:sourceId/language', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, sourceId } = req.params;
    const userId = (req as any).userId;
    const { language } = req.body;

    if (!language || typeof language !== 'string') {
      res.status(400).json({ error: 'Valid language code is required' });
      return;
    }

    const pool = getPool();
    const client = await pool.connect();

    try {
      const sourceResult = await client.query(
        `SELECT s.id FROM sources s
         JOIN notebooks n ON s.notebook_id = n.id
         WHERE s.id = $1 AND s.notebook_id = $2 AND n.owner_id = $3 AND s.deleted_at IS NULL`,
        [sourceId, notebookId, userId]
      );

      if (sourceResult.rows.length === 0) {
        res.status(404).json({ error: 'Source not found' });
        return;
      }

      await client.query(
        'UPDATE sources SET language = $1, updated_at = NOW() WHERE id = $2',
        [language, sourceId]
      );

      res.json({ success: true, language });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to update source language', { error: error.message });
    res.status(500).json({ error: 'Failed to update source language' });
  }
});

// Get source details
router.get('/:sourceId', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, sourceId } = req.params;
    const userId = (req as any).userId;
    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify notebook ownership and source belongs to notebook
      const result = await client.query(
        `SELECT s.id, s.file_name, s.display_name, s.file_type, s.file_size, s.extraction_status, s.language, s.detected_language, s.source_status, s.status_reason, s.metadata_json, s.created_at, s.updated_at
         FROM sources s
         JOIN notebooks n ON s.notebook_id = n.id
         WHERE s.id = $1 AND s.notebook_id = $2 AND n.deleted_at IS NULL AND s.deleted_at IS NULL
         AND (n.owner_id = $3 OR EXISTS (
           SELECT 1 FROM notebook_permissions p
           WHERE p.notebook_id = n.id AND p.user_id = $3 AND p.revoked_at IS NULL
         ))`,
        [sourceId, notebookId, userId]
      );

      if (result.rows.length === 0) {
        res.status(404).json({ error: 'Source not found' });
        return;
      }

      const source = result.rows[0];
      if (req.query.statusOnly === 'true') {
        res.json({ extraction_status: source.extraction_status, status_reason: source.status_reason });
        return;
      }
      if (req.query.summaryOnly === 'true') {
        const count = await client.query(
          'SELECT COUNT(*)::int AS chunk_count FROM source_chunks WHERE source_id = $1 AND deleted_at IS NULL', [sourceId]
        );
        res.json({ ...source, chunk_count: count.rows[0].chunk_count });
        return;
      }
      const chunksResult = await client.query(
        `SELECT chunk_index, content, location_metadata FROM source_chunks WHERE source_id = $1 AND deleted_at IS NULL ORDER BY chunk_index ASC`,
        [sourceId]
      );

      res.json({
        ...source,
        chunks: chunksResult.rows,
        fullText: chunksResult.rows.map((c: any) => c.content).join('\n\n'),
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get source', { error: error.message });
    res.status(500).json({ error: 'Failed to get source' });
  }
});

const SOURCE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

router.patch('/:sourceId', authenticateToken, async (req: Request, res: Response) => {
  const { notebookId, sourceId } = req.params;
  const userId = (req as Request & { userId?: string }).userId;
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!SOURCE_ID.test(notebookId) || !SOURCE_ID.test(sourceId) ||
      !name || Array.from(name).length > 255 || /[\u0000-\u001f\u007f]/.test(name)) {
    res.status(400).json({ error: 'Enter a valid source name of 1–255 characters.' });
    return;
  }

  try {
    const result = await getPool().query<{ id: string; display_name: string }>(
      `UPDATE sources s SET display_name = $4, updated_at = NOW()
       FROM notebooks n
       WHERE s.id = $1 AND s.notebook_id = $2 AND s.deleted_at IS NULL
       AND n.id = s.notebook_id AND n.owner_id = $3 AND n.deleted_at IS NULL
       RETURNING s.id, s.display_name`,
      [sourceId, notebookId, userId, name]
    );
    const source = result.rows[0];
    if (!source) {
      res.status(404).json({ error: 'Source not found' });
      return;
    }
    broadcastSourceUpdate(notebookId, { sourceId, notebookId, status: 'renamed' });
    res.json(source);
  } catch {
    logger.error('Failed to rename source', { notebookId, sourceId });
    res.status(500).json({ error: 'Could not rename the source.' });
  }
});

async function removeNotebookSources(notebookId: string, userId: string, sourceIds: string[]) {
  // A source row belongs to a single notebook. Keep its content and citation
  // references intact while removing it and its chunks from active retrieval.
  const { rows } = await getPool().query<{ owns_notebook: boolean; removed_ids: string[] }>(
    `WITH owned AS (
       SELECT id FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL
     ), removed AS (
       UPDATE sources s SET deleted_at = NOW(), updated_at = NOW()
       FROM owned n WHERE s.notebook_id = n.id AND s.deleted_at IS NULL AND s.id = ANY($3::uuid[])
       RETURNING s.id
     ), hidden_chunks AS (
       UPDATE source_chunks c SET deleted_at = NOW()
       FROM removed r WHERE c.source_id = r.id AND c.deleted_at IS NULL
     )
     SELECT EXISTS(SELECT 1 FROM owned) AS owns_notebook,
       ARRAY(SELECT id FROM removed) AS removed_ids`,
    [notebookId, userId, sourceIds]
  );
  return rows[0];
}

async function handleRemoval(req: Request, res: Response, ids: unknown, single = false) {
  const { notebookId } = req.params;
  const userId = (req as Request & { userId: string }).userId;
  if (!SOURCE_ID.test(notebookId) || !Array.isArray(ids) || !ids.length ||
      !ids.every(id => typeof id === 'string' && SOURCE_ID.test(id))) {
    res.status(400).json({ error: 'Choose valid sources to remove.' });
    return;
  }

  try {
    const { owns_notebook: ownsNotebook, removed_ids: removedIds } = await removeNotebookSources(notebookId, userId, ids);
    if (!ownsNotebook || (single && !removedIds.length)) {
      res.status(404).json({ error: single ? 'Source not found' : 'Notebook not found' });
      return;
    }
    if (removedIds.length) {
      broadcastSourceUpdate(notebookId, { sourceId: removedIds[0], notebookId, status: 'removed', removedIds });
    }
    res.json({ success: true, deletedCount: removedIds.length, removedIds });
  } catch {
    logger.error('Failed to remove notebook sources', { notebookId });
    res.status(500).json({ error: 'Could not remove the selected sources.' });
  }
}

router.delete('/', authenticateToken, (req, res) => handleRemoval(req, res, req.body?.sourceIds));
router.delete('/:sourceId', authenticateToken, (req, res) => handleRemoval(req, res, [req.params.sourceId], true));

export default router;
