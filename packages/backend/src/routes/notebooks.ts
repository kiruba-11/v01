import { Router, Request, Response } from 'express';
import { getPool } from '../db/init.js';
import { createLogger } from '../utils/logger.js';
import { authenticateToken } from '../middleware/auth.js';
import { z } from 'zod';
import { v4 as uuidv4 } from 'uuid';

const router = Router();
const logger = createLogger('notebooks');

const createNotebookSchema = z.object({
  name: z.string().trim().min(1).max(255),
  description: z.string().trim().max(4000).optional(),
});

router.get('/', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const pool = getPool();
    const client = await pool.connect();

    try {
      const result = await client.query(
        `SELECT n.id, n.name, n.description, n.created_at, n.updated_at, n.owner_id = $1 AS can_manage,
         GREATEST(n.updated_at,
           (SELECT MAX(s.updated_at) FROM sources s WHERE s.notebook_id = n.id AND s.deleted_at IS NULL),
           (SELECT MAX(c.updated_at) FROM conversations c WHERE c.notebook_id = n.id AND n.owner_id = $1)
         ) AS last_activity,
         (SELECT COUNT(*)::int FROM sources s WHERE s.notebook_id = n.id AND s.deleted_at IS NULL) AS source_count
         FROM notebooks n WHERE n.deleted_at IS NULL
         AND (n.owner_id = $1 OR EXISTS (
           SELECT 1 FROM notebook_permissions p
           WHERE p.notebook_id = n.id AND p.user_id = $1 AND p.revoked_at IS NULL
         )) ORDER BY last_activity DESC`,
        [userId]
      );

      res.json(result.rows);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to list notebooks', { error: error.message });
    res.status(500).json({ error: 'Failed to list notebooks' });
  }
});

router.post('/', authenticateToken, async (req: Request, res: Response) => {
  try {
    logger.info('Create notebook request received', { body: req.body, userId: (req as any).userId });
    const data = createNotebookSchema.parse(req.body);
    const userId = (req as any).userId;
    const pool = getPool();
    const client = await pool.connect();

    try {
      const notebookId = uuidv4();
      const result = await client.query(
        'INSERT INTO notebooks (id, owner_id, name, description) VALUES ($1, $2, $3, $4) RETURNING id, name, description, created_at, updated_at',
        [notebookId, userId, data.name, data.description || '']
      );

      logger.info('Notebook created successfully', { notebookId });
      res.status(201).json(result.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to create notebook - error details:', { error: error.message, stack: error.stack, body: req.body });
    res.status(400).json({ error: error.message || 'Failed to create notebook' });
  }
});

router.get('/trash', authenticateToken, async (req: Request, res: Response) => {
  try {
    const result = await getPool().query(
      `SELECT id, name, description, created_at, updated_at, deleted_at, TRUE AS can_manage
       FROM notebooks WHERE owner_id = $1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC`,
      [(req as any).userId]
    );
    res.json(result.rows);
  } catch (error) {
    logger.error('Failed to list trashed notebooks', { error });
    res.status(500).json({ error: 'Failed to load Trash.' });
  }
});

router.patch('/:id/trash', authenticateToken, async (req: Request, res: Response) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const action = z.object({ trashed: z.boolean() }).safeParse(req.body);
  if (!id.success || !action.success) {
    res.status(400).json({ error: 'Invalid notebook or trash action.' });
    return;
  }
  try {
    const result = await getPool().query(
      `UPDATE notebooks SET deleted_at = CASE WHEN $3 THEN COALESCE(deleted_at, NOW()) ELSE NULL END
       WHERE id = $1 AND owner_id = $2 RETURNING id`,
      [id.data, (req as any).userId, action.data.trashed]
    );
    if (!result.rowCount) {
      res.status(404).json({ error: 'Notebook not found.' });
      return;
    }
    res.sendStatus(204);
  } catch (error) {
    logger.error('Failed to update notebook Trash state', { error });
    res.status(500).json({ error: 'Could not update the notebook.' });
  }
});

router.get('/:id', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const userId = (req as any).userId;
    const pool = getPool();
    const client = await pool.connect();

    try {
      const result = await client.query(
        `SELECT n.id, n.name, n.description, n.created_at, n.updated_at, n.owner_id = $2 AS can_manage
         FROM notebooks n WHERE n.id = $1 AND n.deleted_at IS NULL
         AND (n.owner_id = $2 OR EXISTS (
           SELECT 1 FROM notebook_permissions p
           WHERE p.notebook_id = n.id AND p.user_id = $2 AND p.revoked_at IS NULL
         ))`,
        [id, userId]
      );

      if (result.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      res.json(result.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get notebook', { error: error.message });
    res.status(500).json({ error: 'Failed to get notebook' });
  }
});

export default router;
