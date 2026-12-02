import { Router, Request, Response } from 'express';
import { getPool } from '../db/init.js';
import { createLogger } from '../utils/logger.js';
import { authenticateToken } from '../middleware/auth.js';
import { v4 as uuidv4 } from 'uuid';

const router = Router({ mergeParams: true });
const logger = createLogger('notes');

// Create a new note
router.post('/', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { title, content, tags = [] } = req.body;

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

      const noteId = uuidv4();
      const result = await client.query(
        `INSERT INTO notes (id, notebook_id, title, content, tags)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, notebook_id, title, content, tags, created_at, updated_at`,
        [noteId, notebookId, title, content, tags]
      );

      res.status(201).json(result.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to create note', { error: error.message });
    res.status(500).json({ error: 'Failed to create note' });
  }
});

// List notes in a notebook
router.get('/', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { search, tag, limit = 50, offset = 0 } = req.query;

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

      let query = `
        SELECT id, notebook_id, title, content, tags, created_at, updated_at
        FROM notes
        WHERE notebook_id = $1 AND deleted_at IS NULL
      `;
      const params: any[] = [notebookId];
      let paramIndex = 2;

      if (search && typeof search === 'string') {
        query += ` AND content ILIKE $${paramIndex}`;
        params.push(`%${search}%`);
        paramIndex++;
      }

      if (tag && typeof tag === 'string') {
        query += ` AND tags @> $${paramIndex}`;
        params.push([tag]);
      }

      query += ' ORDER BY updated_at DESC';

      if (limit) {
        query += ` LIMIT $${paramIndex}`;
        params.push(Number(limit));
        paramIndex++;
      }

      if (offset) {
        query += ` OFFSET $${paramIndex}`;
        params.push(Number(offset));
      }

      const result = await client.query(query, params);
      res.json(result.rows);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to list notes', { error: error.message });
    res.status(500).json({ error: 'Failed to list notes' });
  }
});

// Get a specific note
router.get('/:noteId', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, noteId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      const result = await client.query(
        `SELECT id, notebook_id, title, content, tags, created_at, updated_at
         FROM notes
         WHERE id = $1 AND notebook_id = $2 AND deleted_at IS NULL`,
        [noteId, notebookId]
      );

      if (result.rows.length === 0) {
        res.status(404).json({ error: 'Note not found' });
        return;
      }

      res.json(result.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get note', { error: error.message });
    res.status(500).json({ error: 'Failed to get note' });
  }
});

// Update a note
router.patch('/:noteId', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, noteId } = req.params;
    const userId = (req as any).userId;
    const { title, content, tags } = req.body;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify ownership
      const noteResult = await client.query(
        `SELECT id FROM notes WHERE id = $1 AND notebook_id = $2 AND deleted_at IS NULL`,
        [noteId, notebookId]
      );

      if (noteResult.rows.length === 0) {
        res.status(404).json({ error: 'Note not found' });
        return;
      }

      const updates: any[] = [];
      const values: any[] = [noteId, notebookId];
      let paramIndex = 3;

      if (title !== undefined) {
        updates.push(`title = $${paramIndex}`);
        values.push(title);
        paramIndex++;
      }

      if (content !== undefined) {
        updates.push(`content = $${paramIndex}`);
        values.push(content);
        paramIndex++;
      }

      if (tags !== undefined) {
        updates.push(`tags = $${paramIndex}`);
        values.push(tags);
        paramIndex++;
      }

      if (updates.length === 0) {
        res.status(400).json({ error: 'No updates provided' });
        return;
      }

      values.push(noteId);
      updates.push('updated_at = NOW()');

      const result = await client.query(
        `UPDATE notes SET ${updates.join(', ')} WHERE id = $${paramIndex} AND notebook_id = $${paramIndex - updates.length + 1} AND deleted_at IS NULL
         RETURNING id, notebook_id, title, content, tags, created_at, updated_at`,
        values
      );

      res.json(result.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to update note', { error: error.message });
    res.status(500).json({ error: 'Failed to update note' });
  }
});

// Delete a note
router.delete('/:noteId', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, noteId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      const result = await client.query(
        'UPDATE notes SET deleted_at = NOW() WHERE id = $1 AND notebook_id = $2 AND deleted_at IS NULL',
        [noteId, notebookId]
      );

      if (result.rowCount === 0) {
        res.status(404).json({ error: 'Note not found' });
        return;
      }

      // Log the deletion
      await client.query(
        'INSERT INTO audit_logs (user_id, action, entity_type, entity_id) VALUES ($1, $2, $3, $4)',
        [userId, 'delete_note', 'notes', noteId]
      );

      res.json({ success: true });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to delete note', { error: error.message });
    res.status(500).json({ error: 'Failed to delete note' });
  }
});

export default router;