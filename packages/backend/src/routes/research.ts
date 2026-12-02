import { Router, Request, Response } from 'express';
import { getPool } from '../db/init.js';
import { createLogger } from '../utils/logger.js';
import { authenticateToken } from '../middleware/auth.js';
import { v4 as uuidv4 } from 'uuid';
import { enqueueJob } from '../services/jobQueue.js';
import {
  searchWeb,
  planResearch,
  evaluateSources,
  synthesizeResearch,
  runDeepResearch,
  importResearchToNotebook,
  ResearchReport
} from '../services/research.js';

const router = Router({ mergeParams: true });
const logger = createLogger('research');

// Create a research job (enhanced with options)
router.post('/jobs', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const {
      query,
      depth = 'deep',
      providers = ['searxng', 'bing'],
      maxSources = 20,
      recencyDays,
      importToNotebook = true,
    } = req.body;

    if (!query || typeof query !== 'string') {
      res.status(400).json({ error: 'Research query is required' });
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

      const jobId = uuidv4();
      await client.query(
        `INSERT INTO research_jobs (id, notebook_id, user_id, query, status, results)
         VALUES ($1, $2, $3, $4, 'pending', $5)
         RETURNING id, notebook_id, user_id, query, status, created_at, updated_at`,
        [jobId, notebookId, userId, query, JSON.stringify({
          depth,
          providers,
          maxSources,
          recencyDays,
          importToNotebook
        })]
      );

      // Enqueue deep research job
      await enqueueJob({
        sourceId: jobId,
        notebookId,
        userId,
        action: 'deep_research',
        mimeType: 'application/json',
      }, 10); // High priority

      res.status(201).json({ jobId, status: 'pending', query });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to create research job', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to create research job' });
  }
});

// Quick search (single query, immediate results)
router.post('/search', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { query, provider = 'searxng', maxResults = 10, recencyDays } = req.body;

    if (!query || typeof query !== 'string') {
      res.status(400).json({ error: 'Search query is required' });
      return;
    }

    // Verify notebook access
    const pool = getPool();
    const client = await pool.connect();

    try {
      const accessResult = await client.query(
        'SELECT id FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL',
        [notebookId, userId]
      );

      if (accessResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      const results = await searchWeb(query, { provider, maxResults, recencyDays });
      res.json({ query, provider, results, count: results.length });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Search failed', { error: error.message });
    res.status(500).json({ error: error.message || 'Search failed' });
  }
});

// Plan research (break down question)
router.post('/plan', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { query, depth = 'deep' } = req.body;

    if (!query || typeof query !== 'string') {
      res.status(400).json({ error: 'Query is required' });
      return;
    }

    const plan = await planResearch(query, depth);
    res.json(plan);
  } catch (error: any) {
    logger.error('Research planning failed', { error: error.message });
    res.status(500).json({ error: error.message || 'Planning failed' });
  }
});

// Evaluate source credibility
router.post('/evaluate', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { urls, query } = req.body;

    if (!Array.isArray(urls) || urls.length === 0 || !query) {
      res.status(400).json({ error: 'URLs array and query are required' });
      return;
    }

    const evaluations = await evaluateSources(urls, query);
    res.json({ query, evaluations });
  } catch (error: any) {
    logger.error('Source evaluation failed', { error: error.message });
    res.status(500).json({ error: error.message || 'Evaluation failed' });
  }
});

// Synthesize research from provided sources
router.post('/synthesize', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const { query, searchResults, sourceEvaluations, depth = 'deep' } = req.body;

    if (!query || !Array.isArray(searchResults)) {
      res.status(400).json({ error: 'Query and searchResults are required' });
      return;
    }

    const report = await synthesizeResearch(query, searchResults, sourceEvaluations || [], depth);

    // Optionally import to notebook
    if (notebookId) {
      const userId = (req as any).userId;
      const sourceIds = await importResearchToNotebook(notebookId, userId, report, query);
      report.sources.forEach((s, i) => { s.id = sourceIds[i] || s.id; });
    }

    res.json(report);
  } catch (error: any) {
    logger.error('Synthesis failed', { error: error.message });
    res.status(500).json({ error: error.message || 'Synthesis failed' });
  }
});

// Run full deep research pipeline
router.post('/deep', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const {
      query,
      depth = 'deep',
      providers = ['searxng', 'bing'],
      maxSources = 20,
      recencyDays,
      importToNotebook = true,
    } = req.body;

    if (!query || typeof query !== 'string') {
      res.status(400).json({ error: 'Research query is required' });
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

      const jobId = uuidv4();
      await client.query(
        `INSERT INTO research_jobs (id, notebook_id, user_id, query, status, results)
         VALUES ($1, $2, $3, $4, 'pending', $5)
         RETURNING id`,
        [jobId, notebookId, userId, query, JSON.stringify({ depth, providers, maxSources, recencyDays, importToNotebook })]
      );

      // Enqueue deep research job
      await enqueueJob({
        sourceId: jobId,
        notebookId,
        userId,
        action: 'deep_research',
        mimeType: 'application/json',
      }, 10);

      res.status(201).json({ jobId, status: 'pending', query });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to start deep research', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to start deep research' });
  }
});

// Get research job status
router.get('/jobs/:jobId', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, jobId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      const jobResult = await client.query(
        `SELECT rj.id, rj.notebook_id, rj.user_id, rj.query, rj.status, rj.results, rj.error, rj.created_at, rj.updated_at
         FROM research_jobs rj
         JOIN notebooks n ON rj.notebook_id = n.id
         WHERE rj.id = $1 AND rj.notebook_id = $2 AND n.owner_id = $3`,
        [jobId, notebookId, userId]
      );

      if (jobResult.rows.length === 0) {
        res.status(404).json({ error: 'Research job not found' });
        return;
      }

      res.json(jobResult.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get research job', { error: error.message });
    res.status(500).json({ error: 'Failed to get research job' });
  }
});

// List research jobs for a notebook
router.get('/jobs', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { status } = req.query;

    const pool = getPool();
    const client = await pool.connect();

    try {
      const notebookResult = await client.query(
        'SELECT id FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL',
        [notebookId, userId]
      );

      if (notebookResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      let query = `
        SELECT id, notebook_id, user_id, query, status, error, created_at, updated_at
        FROM research_jobs
        WHERE notebook_id = $1
      `;
      const params: any[] = [notebookId];

      if (status && typeof status === 'string') {
        query += ' AND status = $2';
        params.push(status);
      }

      query += ' ORDER BY created_at DESC';

      const result = await client.query(query, params);
      res.json(result.rows);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to list research jobs', { error: error.message });
    res.status(500).json({ error: 'Failed to list research jobs' });
  }
});

// Delete a research job
router.delete('/jobs/:jobId', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, jobId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      const result = await client.query(
        `DELETE FROM research_jobs
         WHERE id = $1 AND notebook_id = $2 AND user_id = $3`,
        [jobId, notebookId, userId]
      );

      if (result.rowCount === 0) {
        res.status(404).json({ error: 'Research job not found' });
        return;
      }

      res.json({ success: true });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to delete research job', { error: error.message });
    res.status(500).json({ error: 'Failed to delete research job' });
  }
});

// Import completed research to notebook
router.post('/jobs/:jobId/import', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, jobId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      const jobResult = await client.query(
        `SELECT rj.query, rj.results
         FROM research_jobs rj
         JOIN notebooks n ON rj.notebook_id = n.id
         WHERE rj.id = $1 AND rj.notebook_id = $2 AND n.owner_id = $3`,
        [jobId, notebookId, userId]
      );

      if (jobResult.rows.length === 0) {
        res.status(404).json({ error: 'Research job not found' });
        return;
      }

      const job = jobResult.rows[0];
      const report = job.results as ResearchReport;
      const query = job.query;

      const sourceIds = await importResearchToNotebook(notebookId, userId, report, query);

      res.json({ sourceIds, imported: sourceIds.length });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to import research', { error: error.message });
    res.status(500).json({ error: error.message || 'Import failed' });
  }
});

export default router;