import { readAssistantContent } from '../services/assistantContent.js';
import { z } from 'zod';
import { Router, Request, Response } from 'express';
import { getPool } from '../db/init.js';
import { createLogger } from '../utils/logger.js';
import { authenticateToken } from '../middleware/auth.js';
import { v4 as uuidv4 } from 'uuid';
import crypto from 'crypto';

const router = Router({ mergeParams: true });
export const publicSharingRoutes = Router();
const logger = createLogger('sharing');

// Create a shared link for a notebook
router.post('/shared-links', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { expiresInDays, role = 'viewer' } = req.body;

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

      // Generate secure token
      const token = crypto.randomBytes(32).toString('hex');
      const expiresAt = expiresInDays ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000) : null;

      const linkId = uuidv4();
      const result = await client.query(
        `INSERT INTO shared_links (id, notebook_id, created_by_id, token, expires_at, role)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, notebook_id, token, expires_at, role, created_at`,
        [linkId, notebookId, userId, token, expiresAt, role]
      );

      // Log the sharing action
      await client.query(
        'INSERT INTO audit_logs (user_id, action, entity_type, entity_id) VALUES ($1, $2, $3, $4)',
        [userId, 'create_shared_link', 'shared_links', linkId]
      );

      res.status(201).json({
        ...result.rows[0],
        url: `/shared/${token}`,
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to create shared link', { error: error.message });
    res.status(500).json({ error: 'Failed to create shared link' });
  }
});

// Get shared link info and access notebook (authenticated)
router.get('/shared/:token', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { token } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Get shared link
      const linkResult = await client.query(
        `SELECT sl.*, n.name as notebook_name, n.description, u.email as creator_email
         FROM shared_links sl
         JOIN notebooks n ON sl.notebook_id = n.id
         JOIN users u ON sl.created_by_id = u.id
         WHERE sl.token = $1 AND n.deleted_at IS NULL`,
        [token]
      );

      if (linkResult.rows.length === 0) {
        res.status(404).json({ error: 'Shared link not found' });
        return;
      }

      const link = linkResult.rows[0];

      // Check if expired
      if (link.expires_at && new Date(link.expires_at) < new Date()) {
        res.status(404).json({ error: 'Shared link has expired' });
        return;
      }

      // Get notebook access info
      const notebookAccessResult = await client.query(
        'SELECT role FROM notebook_permissions WHERE notebook_id = $1 AND user_id = $2 AND revoked_at IS NULL',
        [link.notebook_id, userId]
      );

      const hasAccess = notebookAccessResult.rows.length > 0;

      res.json({
        notebook: {
          id: link.notebook_id,
          name: link.notebook_name,
          description: link.description,
        },
        sharedBy: link.creator_email,
        role: link.role,
        accessCount: link.access_count,
        hasAccess,
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to access shared link', { error: error.message });
    res.status(500).json({ error: 'Failed to access shared link' });
  }
});

// Public access to shared link (no auth required) - for conversation sharing
async function getPublicNotebook(req: Request, res: Response) {
  try {
    const { token } = req.params;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Get shared link
      const linkResult = await client.query(
        `SELECT sl.*, n.name as notebook_name, n.description, u.email as creator_email
         FROM shared_links sl
         JOIN notebooks n ON sl.notebook_id = n.id
         JOIN users u ON sl.created_by_id = u.id
         WHERE sl.token = $1 AND n.deleted_at IS NULL`,
        [token]
      );

      if (linkResult.rows.length === 0) {
        res.status(404).json({ error: 'Shared link not found' });
        return;
      }

      const link = linkResult.rows[0];

      // Check if expired
      if (link.expires_at && new Date(link.expires_at) < new Date()) {
        res.status(404).json({ error: 'Shared link has expired' });
        return;
      }

      // Increment access count
      await client.query(
        'UPDATE shared_links SET access_count = access_count + 1 WHERE id = $1',
        [link.id]
      );

      res.json({
        notebook: {
          id: link.notebook_id,
          name: link.notebook_name,
          description: link.description,
        },
        sharedBy: link.creator_email,
        role: link.role,
        accessCount: link.access_count + 1,
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to access public shared link', { error: error.message });
    res.status(500).json({ error: 'Failed to access shared link' });
  }
}
router.get('/public/shared/:token', getPublicNotebook);
publicSharingRoutes.get('/shared/:token', getPublicNotebook);

// List shared links for a notebook
router.get('/shared-links', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;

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

      const result = await client.query(
        `SELECT id, token, expires_at, access_count, created_at, created_by_id
         FROM shared_links
         WHERE notebook_id = $1
         ORDER BY created_at DESC`,
        [notebookId]
      );

      res.json(result.rows);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to list shared links', { error: error.message });
    res.status(500).json({ error: 'Failed to list shared links' });
  }
});

// Revoke a shared link
router.delete('/shared-links/:linkId', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, linkId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      const result = await client.query(
        `DELETE FROM shared_links AS share
         USING notebooks AS notebook
         WHERE share.id = $1 AND share.notebook_id = $2
           AND notebook.id = share.notebook_id AND notebook.owner_id = $3
           AND notebook.deleted_at IS NULL`,
        [linkId, notebookId, userId]
      );
      if (!result.rowCount) {
        res.status(404).json({ error: 'Share not found' });
        return;
      }

      // Log the action
      await client.query(
        'INSERT INTO audit_logs (user_id, action, entity_type, entity_id) VALUES ($1, $2, $3, $4)',
        [userId, 'revoke_shared_link', 'shared_links', linkId]
      );

      res.json({ success: true });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to revoke shared link', { error: error.message });
    res.status(500).json({ error: 'Failed to revoke shared link' });
  }
});

// Grant access to a user
router.post('/permissions', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { userId: targetUserId, role } = req.body;

    if (!targetUserId || !role) {
      res.status(400).json({ error: 'Target user ID and role are required' });
      return;
    }

    const validRoles = ['viewer', 'editor'];
    if (!validRoles.includes(role)) {
      res.status(400).json({ error: 'Invalid role. Must be viewer or editor' });
      return;
    }

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify ownership
      const notebookResult = await client.query(
        'SELECT id FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL',
        [notebookId, userId]
      );

      if (notebookResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      // Verify target user exists
      const userResult = await client.query(
        'SELECT id, email FROM users WHERE id = $1',
        [targetUserId]
      );

      if (userResult.rows.length === 0) {
        res.status(404).json({ error: 'Target user not found' });
        return;
      }

      const permId = uuidv4();
      const result = await client.query(
        `INSERT INTO notebook_permissions (id, notebook_id, user_id, role)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (notebook_id, user_id)
         DO UPDATE SET role = $4, revoked_at = NULL
         RETURNING id, notebook_id, user_id, role, created_at`,
        [permId, notebookId, targetUserId, role]
      );

      // Log the action
      await client.query(
        'INSERT INTO audit_logs (user_id, action, entity_type, entity_id) VALUES ($1, $2, $3, $4)',
        [userId, 'grant_permission', 'notebook_permissions', permId]
      );

      res.status(201).json({
        ...result.rows[0],
        user: { id: userResult.rows[0].id, email: userResult.rows[0].email },
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to grant permission', { error: error.message });
    res.status(500).json({ error: 'Failed to grant permission' });
  }
});

// List permissions for a notebook
router.get('/permissions', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify ownership
      const notebookResult = await client.query(
        'SELECT id FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL',
        [notebookId, userId]
      );

      if (notebookResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      const result = await client.query(
        `SELECT np.id, np.user_id, np.role, np.created_at, u.email as user_email
         FROM notebook_permissions np
         JOIN users u ON np.user_id = u.id
         WHERE np.notebook_id = $1 AND np.revoked_at IS NULL
         ORDER BY np.created_at DESC`,
        [notebookId]
      );

      res.json(result.rows);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to list permissions', { error: error.message });
    res.status(500).json({ error: 'Failed to list permissions' });
  }
});

// Revoke user access
router.delete('/permissions/:permissionId', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, permissionId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify ownership and get permission
      const permResult = await client.query(
        `SELECT np.id, np.user_id
         FROM notebook_permissions np
         JOIN notebooks n ON np.notebook_id = n.id
         WHERE np.id = $1 AND n.id = $2 AND n.owner_id = $3`,
        [permissionId, notebookId, userId]
      );

      if (permResult.rows.length === 0) {
        res.status(404).json({ error: 'Permission not found' });
        return;
      }

      await client.query(
        'UPDATE notebook_permissions SET revoked_at = NOW() WHERE id = $1',
        [permissionId]
      );

      // Log the action
      await client.query(
        'INSERT INTO audit_logs (user_id, action, entity_type, entity_id) VALUES ($1, $2, $3, $4)',
        [userId, 'revoke_permission', 'notebook_permissions', permissionId]
      );

      res.json({ success: true });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to revoke permission', { error: error.message });
    res.status(500).json({ error: 'Failed to revoke permission' });
  }
});

// Create a shareable link for a conversation
router.post('/conversation-shares', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const input = z.object({
      conversationId: z.string().uuid(),
      expiresInDays: z.number().int().min(1).max(365).optional(),
    }).safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: 'Select a conversation and a valid link expiry.' });
      return;
    }
    const { conversationId, expiresInDays } = input.data;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify conversation ownership
      const convoCheck = await client.query(
        `SELECT c.id FROM conversations c
         JOIN notebooks n ON c.notebook_id = n.id
         WHERE c.id = $1 AND c.notebook_id = $2 AND n.owner_id = $3 AND n.deleted_at IS NULL`,
        [conversationId, notebookId, userId]
      );

      if (convoCheck.rows.length === 0) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }

      // Generate secure token
      const token = crypto.randomBytes(32).toString('hex');
      const expiresAt = expiresInDays ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000) : null;

      const shareId = uuidv4();
      const result = await client.query(
        `INSERT INTO conversation_shares (id, conversation_id, notebook_id, created_by_id, token, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, conversation_id, token, expires_at, created_at`,
        [shareId, conversationId, notebookId, userId, token, expiresAt]
      );

      // Log the sharing action
      await client.query(
        'INSERT INTO audit_logs (user_id, action, entity_type, entity_id) VALUES ($1, $2, $3, $4)',
        [userId, 'create_conversation_share', 'conversation_shares', shareId]
      );

      res.status(201).json({
        ...result.rows[0],
        url: `/share/conversation/${token}`,
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to create conversation share', { error: error.message });
    res.status(500).json({ error: 'Failed to create conversation share' });
  }
});

// Get public conversation share (no auth required)
async function getPublicConversation(req: Request, res: Response) {
  try {
    const { token } = req.params;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Get conversation share
      const shareResult = await client.query(
        `SELECT cs.*, c.title as conversation_title, n.name as notebook_name, u.email as creator_email
         FROM conversation_shares cs
         JOIN conversations c ON cs.conversation_id = c.id
         JOIN notebooks n ON cs.notebook_id = n.id
         JOIN users u ON cs.created_by_id = u.id
         WHERE cs.token = $1 AND n.deleted_at IS NULL`,
        [token]
      );

      if (shareResult.rows.length === 0) {
        res.status(404).json({ error: 'Shared conversation not found' });
        return;
      }

      const share = shareResult.rows[0];

      // Check if expired
      if (share.expires_at && new Date(share.expires_at) < new Date()) {
        res.status(404).json({ error: 'Shared conversation has expired' });
        return;
      }

      // Get messages
      const messagesResult = await client.query(
        `SELECT id, role, content, citations, created_at
         FROM messages
         WHERE conversation_id = $1
         ORDER BY created_at ASC`,
        [share.conversation_id]
      );

      // Increment access count
      await client.query(
        'UPDATE conversation_shares SET access_count = access_count + 1 WHERE id = $1',
        [share.id]
      );

      res.json({
        conversation: {
          id: share.conversation_id,
          title: share.conversation_title,
          notebookId: share.notebook_id,
          notebookName: share.notebook_name,
        },
        messages: messagesResult.rows.map(message => message.role === 'assistant'
          ? { ...message, content: readAssistantContent(message.content) } : message),
        sharedBy: share.creator_email,
        accessCount: share.access_count + 1,
        sharedAt: share.created_at,
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to access public conversation share', { error: error.message });
    res.status(500).json({ error: 'Failed to access shared conversation' });
  }
}
router.get('/public/conversation/:token', getPublicConversation);
publicSharingRoutes.get('/conversation/:token', getPublicConversation);

// List conversation shares for a notebook
router.get('/conversation-shares', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;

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

      const result = await client.query(
        `SELECT cs.id, cs.token, cs.conversation_id, cs.expires_at, cs.access_count, cs.created_at,
                c.title as conversation_title
         FROM conversation_shares cs
         JOIN conversations c ON cs.conversation_id = c.id
         WHERE cs.notebook_id = $1
         ORDER BY cs.created_at DESC`,
        [notebookId]
      );

      res.json(result.rows);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to list conversation shares', { error: error.message });
    res.status(500).json({ error: 'Failed to list conversation shares' });
  }
});

// Revoke a conversation share
router.delete('/conversation-shares/:shareId', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, shareId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      const result = await client.query(
        `DELETE FROM conversation_shares AS share
         USING notebooks AS notebook
         WHERE share.id = $1 AND share.notebook_id = $2
           AND notebook.id = share.notebook_id AND notebook.owner_id = $3
           AND notebook.deleted_at IS NULL`,
        [shareId, notebookId, userId]
      );
      if (!result.rowCount) {
        res.status(404).json({ error: 'Share not found' });
        return;
      }

      // Log the action
      await client.query(
        'INSERT INTO audit_logs (user_id, action, entity_type, entity_id) VALUES ($1, $2, $3, $4)',
        [userId, 'revoke_conversation_share', 'conversation_shares', shareId]
      );

      res.json({ success: true });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to revoke conversation share', { error: error.message });
    res.status(500).json({ error: 'Failed to revoke conversation share' });
  }
});

export default router;
