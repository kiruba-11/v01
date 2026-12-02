import { Router, Request, Response } from 'express';
import { getPool } from '../db/init.js';
import { createLogger } from '../utils/logger.js';
import { authenticateToken } from '../middleware/auth.js';
import { v4 as uuidv4 } from 'uuid';
import { enqueueJob } from '../services/jobQueue.js';
import { extractYouTubeVideoId, extractWebArticle } from '../services/ingestion.js';
import { extractYouTubeSource } from '../services/ingestion.js';

const router = Router({ mergeParams: true });
const logger = createLogger('source-refresh');

// Refresh a source (re-extract content)
router.post('/:sourceId/refresh', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, sourceId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify access
      const sourceResult = await client.query(
        `SELECT s.*, n.owner_id
         FROM sources s
         JOIN notebooks n ON s.notebook_id = n.id
         WHERE s.id = $1 AND s.notebook_id = $2`,
        [sourceId, notebookId]
      );

      if (sourceResult.rows.length === 0) {
        res.status(404).json({ error: 'Source not found' });
        return;
      }

      const source = sourceResult.rows[0];

      if (source.owner_id !== userId) {
        res.status(403).json({ error: 'Not authorized' });
        return;
      }

      // Create refresh job
      const jobId = uuidv4();
      await client.query(
        `INSERT INTO source_refresh_jobs (id, source_id, user_id, status)
         VALUES ($1, $2, $3, 'pending')
         RETURNING id, source_id, status, created_at`,
        [jobId, sourceId, userId]
      );

      // Enqueue refresh job
      await enqueueJob({
        sourceId,
        notebookId,
        userId,
        action: 'refresh_source',
      });

      res.status(201).json({
        jobId,
        status: 'pending',
        message: 'Source refresh queued',
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to queue source refresh', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to queue source refresh' });
  }
});

// Get refresh job status
router.get('/refresh-jobs/:jobId', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, jobId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      const jobResult = await client.query(
        `SELECT srj.*, s.notebook_id
         FROM source_refresh_jobs srj
         JOIN sources s ON srj.source_id = s.id
         WHERE srj.id = $1 AND s.notebook_id = $2 AND srj.user_id = $3`,
        [jobId, notebookId, userId]
      );

      if (jobResult.rows.length === 0) {
        res.status(404).json({ error: 'Refresh job not found' });
        return;
      }

      res.json(jobResult.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get refresh job', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to get refresh job' });
  }
});

// List refresh jobs for a source
router.get('/:sourceId/refresh-jobs', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, sourceId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify access
      const sourceResult = await client.query(
        `SELECT id FROM sources WHERE id = $1 AND notebook_id = $2`,
        [sourceId, notebookId]
      );

      if (sourceResult.rows.length === 0) {
        res.status(404).json({ error: 'Source not found' });
        return;
      }

      const jobsResult = await client.query(
        `SELECT id, source_id, user_id, status, error, created_at, completed_at
         FROM source_refresh_jobs
         WHERE source_id = $1 AND user_id = $2
         ORDER BY created_at DESC`,
        [sourceId, userId]
      );

      res.json(jobsResult.rows);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to list refresh jobs', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to list refresh jobs' });
  }
});

// Enhanced notes endpoint - save from chat answer
router.post('/notes/from-message', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { messageId, title, content, tags = [] } = req.body;

    if (!messageId || !content) {
      res.status(400).json({ error: 'Message ID and content are required' });
      return;
    }

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify notebook ownership
      const notebookResult = await client.query(
        'SELECT id FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL',
        [notebookId, userId]
      );

      if (notebookResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      // Get message with citations
      const msgResult = await client.query(
        `SELECT m.*, c.id as convo_id
         FROM messages m
         JOIN conversations c ON m.conversation_id = c.id
         JOIN notebooks n ON c.notebook_id = n.id
         WHERE m.id = $1 AND c.notebook_id = $2 AND n.owner_id = $3`,
        [messageId, notebookId, userId]
      );

      if (msgResult.rows.length === 0) {
        res.status(404).json({ error: 'Message not found' });
        return;
      }

      // Get associated sources from citations
      const citationsResult = await client.query(
        `SELECT DISTINCT c.source_id
         FROM citations c
         WHERE c.message_id = $1`,
        [messageId]
      );

      const sourceIds = citationsResult.rows.map(r => r.source_id);

      const noteId = uuidv4();
      const result = await client.query(
        `INSERT INTO notes (id, notebook_id, title, content, tags, message_id, source_ids)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, notebook_id, title, content, tags, message_id, source_ids, created_at, updated_at`,
        [noteId, notebookId, title || 'Saved from chat', content, tags, messageId, sourceIds]
      );

      res.status(201).json(result.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to create note from message', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to create note from message' });
  }
});

// Get note with source references
router.get('/notes/:noteId/with-sources', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, noteId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      const noteResult = await client.query(
        `SELECT n.*, m.content as original_message
         FROM notes n
         LEFT JOIN messages m ON n.message_id = m.id
         WHERE n.id = $1 AND n.notebook_id = $2 AND n.deleted_at IS NULL`,
        [noteId, notebookId]
      );

      if (noteResult.rows.length === 0) {
        res.status(404).json({ error: 'Note not found' });
        return;
      }

      const note = noteResult.rows[0];

      // Get source references
      if (note.source_ids && note.source_ids.length > 0) {
        const sourcesResult = await client.query(
          `SELECT id, file_name, file_type, source_status, extraction_status
           FROM sources
           WHERE id = ANY($1)`,
          [note.source_ids]
        );
        note.source_references = sourcesResult.rows;
      }

      res.json(note);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get note with sources', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to get note with sources' });
  }
});

// Source inspection endpoint
router.post('/:sourceId/inspect', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, sourceId } = req.params;
    const userId = (req as any).userId;
    const { force = false } = req.body;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify access
      const sourceResult = await client.query(
        `SELECT s.*, n.owner_id
         FROM sources s
         JOIN notebooks n ON s.notebook_id = n.id
         WHERE s.id = $1 AND s.notebook_id = $2`,
        [sourceId, notebookId]
      );

      if (sourceResult.rows.length === 0) {
        res.status(404).json({ error: 'Source not found' });
        return;
      }

      const source = sourceResult.rows[0];

      if (source.owner_id !== userId) {
        res.status(403).json({ error: 'Not authorized' });
        return;
      }

      // Check if inspection exists and not forcing refresh
      if (!force) {
        const existingResult = await client.query(
          `SELECT * FROM source_inspections WHERE source_id = $1 AND user_id = $2`,
          [sourceId, userId]
        );

        if (existingResult.rows.length > 0) {
          res.json(existingResult.rows[0]);
          return;
        }
      }

      // Get source chunks for analysis
      const chunksResult = await client.query(
        `SELECT chunk_index, content, location_metadata
         FROM source_chunks
         WHERE source_id = $1 AND deleted_at IS NULL
         ORDER BY chunk_index ASC`,
        [sourceId]
      );

      // Analyze source structure
      const inspectionData = analyzeSource(source, chunksResult.rows);

      // Store inspection
      const inspectionId = uuidv4();
      await client.query(
        `INSERT INTO source_inspections (id, source_id, user_id, inspection_data)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (source_id, user_id) DO UPDATE SET inspection_data = $4, created_at = NOW()
         RETURNING id, source_id, inspection_data, created_at`,
        [inspectionId, sourceId, userId, JSON.stringify(inspectionData)]
      );

      res.json({
        id: inspectionId,
        source_id: sourceId,
        inspection_data: inspectionData,
        created_at: new Date().toISOString(),
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to inspect source', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to inspect source' });
  }
});

// Get source inspection
router.get('/:sourceId/inspect', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, sourceId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify access
      const sourceResult = await client.query(
        `SELECT s.id FROM sources s
         JOIN notebooks n ON s.notebook_id = n.id
         WHERE s.id = $1 AND s.notebook_id = $2 AND n.owner_id = $3`,
        [sourceId, notebookId, userId]
      );

      if (sourceResult.rows.length === 0) {
        res.status(404).json({ error: 'Source not found' });
        return;
      }

      const inspectionResult = await client.query(
        `SELECT * FROM source_inspections WHERE source_id = $1 AND user_id = $2`,
        [sourceId, userId]
      );

      if (inspectionResult.rows.length === 0) {
        res.status(404).json({ error: 'Inspection not found. Run POST /inspect first.' });
        return;
      }

      res.json(inspectionResult.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get source inspection', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to get source inspection' });
  }
});

// Global search across notebook
router.get('/search', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { q, type, limit = 20, offset = 0 } = req.query;

    if (!q || typeof q !== 'string') {
      res.status(400).json({ error: 'Query parameter "q" is required' });
      return;
    }

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify notebook ownership
      const notebookResult = await client.query(
        'SELECT id FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL',
        [notebookId, userId]
      );

      if (notebookResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      const results: any = {
        sources: [],
        notes: [],
        messages: [],
      };

      const searchTerm = `%${q}%`;

      // Search sources
      if (!type || type === 'all' || type === 'sources') {
        const sourcesResult = await client.query(
          `SELECT id, file_name, file_type, source_status, extraction_status, created_at
           FROM sources
           WHERE notebook_id = $1 AND deleted_at IS NULL
           AND (file_name ILIKE $2 OR metadata_json::text ILIKE $2)
           LIMIT $3 OFFSET $4`,
          [notebookId, searchTerm, limit, offset]
        );
        results.sources = sourcesResult.rows;
      }

      // Search notes
      if (!type || type === 'all' || type === 'notes') {
        const notesResult = await client.query(
          `SELECT id, title, content, tags, created_at, updated_at
           FROM notes
           WHERE notebook_id = $1 AND deleted_at IS NULL
           AND (title ILIKE $2 OR content ILIKE $2)
           LIMIT $3 OFFSET $4`,
          [notebookId, searchTerm, limit, offset]
        );
        results.notes = notesResult.rows;
      }

      // Search messages
      if (!type || type === 'all' || type === 'messages') {
        const messagesResult = await client.query(
          `SELECT m.id, m.conversation_id, m.role, m.content, m.created_at, c.title as conversation_title
           FROM messages m
           JOIN conversations c ON m.conversation_id = c.id
           WHERE c.notebook_id = $1 AND m.content ILIKE $2
           ORDER BY m.created_at DESC
           LIMIT $3 OFFSET $4`,
          [notebookId, searchTerm, limit, offset]
        );
        results.messages = messagesResult.rows;
      }

      res.json(results);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to search', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to search' });
  }
});

// Pin/unpin note
router.patch('/notes/:noteId/pin', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, noteId } = req.params;
    const userId = (req as any).userId;
    const { isPinned } = req.body;

    if (typeof isPinned !== 'boolean') {
      res.status(400).json({ error: 'isPinned must be a boolean' });
      return;
    }

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify ownership
      const noteResult = await client.query(
        `SELECT n.id FROM notes n
         JOIN notebooks nb ON n.notebook_id = nb.id
         WHERE n.id = $1 AND n.notebook_id = $2 AND nb.owner_id = $3 AND n.deleted_at IS NULL`,
        [noteId, notebookId, userId]
      );

      if (noteResult.rows.length === 0) {
        res.status(404).json({ error: 'Note not found' });
        return;
      }

      await client.query(
        'UPDATE notes SET is_pinned = $1, updated_at = NOW() WHERE id = $2',
        [isPinned, noteId]
      );

      res.json({ success: true, isPinned });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to pin/unpin note', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to pin/unpin note' });
  }
});

function analyzeSource(source: any, chunks: any[]): any {
  const fullText = chunks.map(c => c.content).join('\n\n');

  // Extract structure
  const headings = extractHeadings(fullText);
  const entities = extractEntities(fullText);
  const stats = {
    totalChunks: chunks.length,
    totalCharacters: fullText.length,
    totalWords: fullText.split(/\s+/).length,
    languages: detectLanguages(fullText),
  };

  // Detect document structure
  const structure = detectStructure(chunks);

  return {
    sourceId: source.id,
    fileName: source.file_name,
    fileType: source.file_type,
    fileSize: source.file_size,
    sourceStatus: source.source_status,
    extractionStatus: source.extraction_status,
    statistics: stats,
    headings,
    entities,
    structure,
    chunks: chunks.map(c => ({
      index: c.chunk_index,
      length: c.content.length,
      location: c.location_metadata,
    })),
    analyzedAt: new Date().toISOString(),
  };
}

function extractHeadings(text: string): string[] {
  const headingRegex = /^#{1,6}\s+(.+)$/gm;
  const headings: string[] = [];
  let match;
  while ((match = headingRegex.exec(text)) !== null) {
    headings.push(match[1].trim());
  }
  return headings;
}

function extractEntities(text: string): string[] {
  // Simple entity extraction - could be enhanced with NER
  const capitalizedWords = text.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\b/g) || [];
  const unique = [...new Set(capitalizedWords)];
  return unique.slice(0, 50);
}

function detectLanguages(text: string): string[] {
  // Simple language detection based on character sets
  const languages: string[] = ['en'];
  if (/[一-鿿]/.test(text)) languages.push('zh');
  if (/[぀-ゟ゠-ヿ]/.test(text)) languages.push('ja');
  if (/[가-힯]/.test(text)) languages.push('ko');
  if (/[Ѐ-ӿ]/.test(text)) languages.push('ru');
  if (/[؀-ۿ]/.test(text)) languages.push('ar');
  return languages;
}

function detectStructure(chunks: any[]): any {
  const hasTimestamps = chunks.some(c => c.location_metadata?.timestamp !== undefined);
  const hasPages = chunks.some(c => c.location_metadata?.page !== undefined);
  const hasSections = chunks.some(c => c.location_metadata?.section !== undefined);

  return {
    type: hasTimestamps ? 'video_transcript' : hasPages ? 'document' : 'text',
    hasTimestamps,
    hasPages,
    hasSections,
    pageCount: hasPages ? Math.max(...chunks.filter(c => c.location_metadata?.page).map(c => c.location_metadata.page)) : 0,
    durationSec: hasTimestamps ? Math.max(...chunks.filter(c => c.location_metadata?.timestamp).map(c => c.location_metadata.timestamp)) : 0,
  };
}

export default router;