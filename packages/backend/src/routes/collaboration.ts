import { Router, Request, Response } from 'express';
import { getPool } from '../db/init.js';
import { createLogger } from '../utils/logger.js';
import { authenticateToken } from '../middleware/auth.js';
import { v4 as uuidv4 } from 'uuid';
import {
  addComment,
  getComments,
  updateComment,
  deleteComment,
  logActivity,
  getActivityFeed,
  updatePresence,
  getActiveUsers,
  getEntityCollaborators,
  createTeam,
  inviteToTeam,
  getTeamNotebooks,
  addNotebookToTeam,
} from '../services/collaboration.js';

const router = Router({ mergeParams: true });
const logger = createLogger('collaboration');

// ==================== COMMENTS ====================

// Add comment to any entity
router.post('/comments', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { entityType, entityId, content, parentId, mentions = [] } = req.body;

    const validEntityTypes = ['note', 'source', 'artifact', 'conversation', 'message'];
    if (!validEntityTypes.includes(entityType)) {
      res.status(400).json({ error: 'Invalid entity type' });
      return;
    }

    if (!entityId || !content) {
      res.status(400).json({ error: 'entityId and content are required' });
      return;
    }

    // Verify notebook access
    const pool = getPool();
    const client = await pool.connect();

    try {
      const accessResult = await client.query(
        `SELECT 1 FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
        [notebookId, userId]
      );

      if (accessResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      // Verify entity exists in this notebook
      let entityCheck = '';
      switch (entityType) {
        case 'note':
          entityCheck = 'SELECT 1 FROM notes WHERE id = $1 AND notebook_id = $2 AND deleted_at IS NULL';
          break;
        case 'source':
          entityCheck = 'SELECT 1 FROM sources WHERE id = $1 AND notebook_id = $2 AND deleted_at IS NULL';
          break;
        case 'artifact':
          entityCheck = 'SELECT 1 FROM artifacts WHERE id = $1 AND notebook_id = $2 AND deleted_at IS NULL';
          break;
        case 'conversation':
          entityCheck = 'SELECT 1 FROM conversations WHERE id = $1 AND notebook_id = $2';
          break;
        case 'message':
          entityCheck = 'SELECT 1 FROM messages m JOIN conversations c ON m.conversation_id = c.id WHERE m.id = $1 AND c.notebook_id = $2';
          break;
      }

      if (entityCheck) {
        const entityResult = await client.query(entityCheck, [entityId, notebookId]);
        if (entityResult.rows.length === 0) {
          res.status(404).json({ error: `${entityType} not found in this notebook` });
          return;
        }
      }

      const comment = await addComment(entityType, entityId, userId, content, parentId, mentions);

      // Log activity
      await logActivity(notebookId, userId, 'comment_created', entityType, entityId, { commentId: comment.id });

      res.status(201).json(comment);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to add comment', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to add comment' });
  }
});

// Get comments for an entity
router.get('/comments', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { entityType, entityId } = req.query;

    if (!entityType || !entityId) {
      res.status(400).json({ error: 'entityType and entityId are required' });
      return;
    }

    // Verify notebook access
    const pool = getPool();
    const client = await pool.connect();

    try {
      const accessResult = await client.query(
        `SELECT 1 FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
        [notebookId, userId]
      );

      if (accessResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      const comments = await getComments(entityType as any, entityId as string);
      res.json(comments);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get comments', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to get comments' });
  }
});

// Update comment
router.patch('/comments/:commentId', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, commentId } = req.params;
    const userId = (req as any).userId;
    const { content } = req.body;

    if (!content) {
      res.status(400).json({ error: 'Content is required' });
      return;
    }

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify access
      const accessResult = await client.query(
        `SELECT 1 FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
        [notebookId, userId]
      );

      if (accessResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      const comment = await updateComment(commentId, userId, content);

      if (!comment) {
        res.status(404).json({ error: 'Comment not found or not authorized' });
        return;
      }

      // Log activity
      await logActivity(notebookId, userId, 'comment_updated', 'comment', commentId);

      res.json(comment);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to update comment', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to update comment' });
  }
});

// Delete comment
router.delete('/comments/:commentId', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, commentId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify access
      const accessResult = await client.query(
        `SELECT 1 FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
        [notebookId, userId]
      );

      if (accessResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      const deleted = await deleteComment(commentId, userId);

      if (!deleted) {
        res.status(404).json({ error: 'Comment not found or not authorized' });
        return;
      }

      // Log activity
      await logActivity(notebookId, userId, 'comment_deleted', 'comment', commentId);

      res.json({ success: true });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to delete comment', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to delete comment' });
  }
});

// ==================== ACTIVITY FEED ====================

// Get activity feed for notebook
router.get('/activity', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { limit = 50, offset = 0, since, userId: filterUserId } = req.query;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify access
      const accessResult = await client.query(
        `SELECT 1 FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
        [notebookId, userId]
      );

      if (accessResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      const activities = await getActivityFeed(notebookId, {
        limit: Number(limit),
        offset: Number(offset),
        since: since as string,
        userId: filterUserId as string,
      });

      res.json(activities);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get activity feed', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to get activity feed' });
  }
});

// ==================== PRESENCE (Real-time Collaboration) ====================

// Update user presence
router.post('/presence', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { entityType, entityId, cursorPosition, selection, status = 'active' } = req.body;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify access
      const accessResult = await client.query(
        `SELECT 1 FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
        [notebookId, userId]
      );

      if (accessResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      await updatePresence(userId, notebookId, { entityType, entityId, cursorPosition, selection, status });
      res.json({ success: true });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to update presence', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to update presence' });
  }
});

// Get active users in notebook
router.get('/presence', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify access
      const accessResult = await client.query(
        `SELECT 1 FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
        [notebookId, userId]
      );

      if (accessResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      const users = await getActiveUsers(notebookId);
      res.json(users);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get active users', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to get active users' });
  }
});

// Get users viewing a specific entity
router.get('/presence/:entityType/:entityId', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, entityType, entityId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify access
      const accessResult = await client.query(
        `SELECT 1 FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
        [notebookId, userId]
      );

      if (accessResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      const users = await getEntityCollaborators(notebookId, entityType, entityId);
      res.json(users);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get entity collaborators', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to get entity collaborators' });
  }
});

// ==================== TEAMS ====================

// Create a team
router.post('/teams', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const { name, description } = req.body;

    if (!name) {
      res.status(400).json({ error: 'Team name is required' });
      return;
    }

    const team = await createTeam(userId, name, description);
    res.status(201).json(team);
  } catch (error: any) {
    logger.error('Failed to create team', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to create team' });
  }
});

// Invite user to team
router.post('/teams/:teamId/invite', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { teamId } = req.params;
    const userId = (req as any).userId;
    const { email, role = 'member' } = req.body;

    if (!email) {
      res.status(400).json({ error: 'Email is required' });
      return;
    }

    await inviteToTeam(teamId, userId, email, role);
    res.json({ success: true });
  } catch (error: any) {
    logger.error('Failed to invite to team', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to invite to team' });
  }
});

// Get team notebooks
router.get('/teams/:teamId/notebooks', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { teamId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify user is team member
      const memberResult = await client.query(
        `SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2`,
        [teamId, userId]
      );

      if (memberResult.rows.length === 0) {
        res.status(403).json({ error: 'Not a team member' });
        return;
      }

      const notebooks = await getTeamNotebooks(teamId);
      res.json(notebooks);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get team notebooks', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to get team notebooks' });
  }
});

// Add notebook to team
router.post('/teams/:teamId/notebooks', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { teamId } = req.params;
    const userId = (req as any).userId;
    const { notebookId } = req.body;

    if (!notebookId) {
      res.status(400).json({ error: 'Notebook ID is required' });
      return;
    }

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify user is team member (admin)
      const memberResult = await client.query(
        `SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2 AND role = 'admin'`,
        [teamId, userId]
      );

      if (memberResult.rows.length === 0) {
        res.status(403).json({ error: 'Only team admins can add notebooks' });
        return;
      }

      // Verify notebook ownership
      const notebookResult = await client.query(
        `SELECT 1 FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
        [notebookId, userId]
      );

      if (notebookResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found or not owned by you' });
        return;
      }

      await addNotebookToTeam(teamId, notebookId, userId);
      res.json({ success: true });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to add notebook to team', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to add notebook to team' });
  }
});

export default router;