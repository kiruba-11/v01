import { createLogger } from '../utils/logger.js';
import { getPool } from '../db/init.js';
import { v4 as uuidv4 } from 'uuid';

const logger = createLogger('collaboration');

export interface Comment {
  id: string;
  entityType: 'note' | 'source' | 'artifact' | 'conversation' | 'message';
  entityId: string;
  userId: string;
  parentId?: string; // For threaded replies
  content: string;
  mentions: string[]; // User IDs mentioned
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
}

export interface ActivityEvent {
  id: string;
  notebookId: string;
  userId: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata: Record<string, any>;
  createdAt: string;
}

export interface PresenceData {
  userId: string;
  notebookId: string;
  entityType?: string;
  entityId?: string;
  cursorPosition?: { line: number; column: number };
  selection?: { start: number; end: number };
  lastActive: string;
  status: 'active' | 'idle' | 'away';
}

/**
 * Add a comment to any entity
 */
export async function addComment(
  entityType: Comment['entityType'],
  entityId: string,
  userId: string,
  content: string,
  parentId?: string,
  mentions: string[] = []
): Promise<Comment> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    const commentId = uuidv4();
    const now = new Date().toISOString();

    const result = await client.query(
      `INSERT INTO comments (id, entity_type, entity_id, user_id, parent_id, content, mentions, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [commentId, entityType, entityId, userId, parentId || null, content, mentions, now, now]
    );

    // Log activity - need notebookId, which we don't have here
    // The calling function should log activity

    return result.rows[0];
  } finally {
    client.release();
  }
}

/**
 * Get comments for an entity (threaded)
 */
export async function getComments(
  entityType: Comment['entityType'],
  entityId: string
): Promise<Comment[]> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    const result = await client.query(
      `SELECT c.*, u.email as user_email, u.name as user_name
       FROM comments c
       JOIN users u ON c.user_id = u.id
       WHERE c.entity_type = $1 AND c.entity_id = $2 AND c.deleted_at IS NULL
       ORDER BY c.created_at ASC`,
      [entityType, entityId]
    );

    // Build thread structure
    const commentsMap = new Map<string, Comment & { replies: Comment[] }>();
    const rootComments: Comment[] = [];

    for (const row of result.rows) {
      const comment: Comment = {
        id: row.id,
        entityType: row.entity_type,
        entityId: row.entity_id,
        userId: row.user_id,
        parentId: row.parent_id,
        content: row.content,
        mentions: row.mentions,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        deletedAt: row.deleted_at,
      };

      commentsMap.set(comment.id, { ...comment, replies: [] });

      if (comment.parentId) {
        const parent = commentsMap.get(comment.parentId);
        if (parent) {
          parent.replies.push(comment);
        }
      } else {
        rootComments.push(comment);
      }
    }

    return rootComments;
  } finally {
    client.release();
  }
}

/**
 * Update a comment
 */
export async function updateComment(
  commentId: string,
  userId: string,
  content: string
): Promise<Comment | null> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    const result = await client.query(
      `UPDATE comments
       SET content = $1, updated_at = NOW()
       WHERE id = $2 AND user_id = $3 AND deleted_at IS NULL
       RETURNING *`,
      [content, commentId, userId]
    );

    return result.rows[0] || null;
  } finally {
    client.release();
  }
}

/**
 * Delete a comment (soft delete)
 */
export async function deleteComment(
  commentId: string,
  userId: string
): Promise<boolean> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    const result = await client.query(
      `UPDATE comments
       SET deleted_at = NOW()
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [commentId, userId]
    );

    return result.rows.length > 0;
  } finally {
    client.release();
  }
}

/**
 * Log an activity event
 */
export async function logActivity(
  notebookId: string,
  userId: string,
  action: string,
  entityType: string,
  entityId: string,
  metadata: Record<string, any> = {}
): Promise<void> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    const activityId = uuidv4();
    await client.query(
      `INSERT INTO activity_events (id, notebook_id, user_id, action, entity_type, entity_id, metadata, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())`,
      [activityId, notebookId, userId, action, entityType, entityId, JSON.stringify(metadata)]
    );
  } catch (error: any) {
    logger.warn('Failed to log activity', { error: error.message });
  } finally {
    client.release();
  }
}

/**
 * Get activity feed for a notebook
 */
export async function getActivityFeed(
  notebookId: string,
  options: {
    userId?: string;
    limit?: number;
    offset?: number;
    since?: string;
  } = {}
): Promise<ActivityEvent[]> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    let query = `
      SELECT ae.*, u.email as user_email, u.name as user_name
      FROM activity_events ae
      JOIN users u ON ae.user_id = u.id
      WHERE ae.notebook_id = $1
    `;
    const params: any[] = [notebookId];
    let paramIndex = 2;

    if (options.userId) {
      query += ` AND ae.user_id = $${paramIndex}`;
      params.push(options.userId);
      paramIndex++;
    }

    if (options.since) {
      query += ` AND ae.created_at >= $${paramIndex}`;
      params.push(options.since);
      paramIndex++;
    }

    query += ` ORDER BY ae.created_at DESC`;

    if (options.limit) {
      query += ` LIMIT $${paramIndex}`;
      params.push(options.limit);
      paramIndex++;
    }

    if (options.offset) {
      query += ` OFFSET $${paramIndex}`;
      params.push(options.offset);
    }

    const result = await client.query(query, params);
    return result.rows;
  } finally {
    client.release();
  }
}

/**
 * Update user presence
 */
export async function updatePresence(
  userId: string,
  notebookId: string,
  data: Partial<PresenceData>
): Promise<void> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    const now = new Date().toISOString();

    // Upsert presence
    await client.query(
      `INSERT INTO user_presence (user_id, notebook_id, entity_type, entity_id, cursor_position, selection, last_active, status, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (user_id, notebook_id, entity_type, entity_id) DO UPDATE SET
         cursor_position = $5,
         selection = $6,
         last_active = $7,
         status = $8,
         updated_at = $9`,
      [
        userId,
        notebookId,
        data.entityType || null,
        data.entityId || null,
        data.cursorPosition ? JSON.stringify(data.cursorPosition) : null,
        data.selection ? JSON.stringify(data.selection) : null,
        now,
        data.status || 'active',
        now,
      ]
    );

    // Clean up stale presence (older than 5 minutes)
    await client.query(
      `DELETE FROM user_presence
       WHERE notebook_id = $1 AND last_active < NOW() - INTERVAL '5 minutes'`,
      [notebookId]
    );
  } finally {
    client.release();
  }
}

/**
 * Get active users in a notebook
 */
export async function getActiveUsers(notebookId: string): Promise<PresenceData[]> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    const result = await client.query(
      `SELECT up.*, u.email, u.name
       FROM user_presence up
       JOIN users u ON up.user_id = u.id
       WHERE up.notebook_id = $1 AND up.last_active > NOW() - INTERVAL '5 minutes'
       ORDER BY up.last_active DESC`,
      [notebookId]
    );

    return result.rows.map(row => ({
      userId: row.user_id,
      notebookId: row.notebook_id,
      entityType: row.entity_type,
      entityId: row.entity_id,
      cursorPosition: row.cursor_position ? JSON.parse(row.cursor_position) : undefined,
      selection: row.selection ? JSON.parse(row.selection) : undefined,
      lastActive: row.last_active,
      status: row.status,
    }));
  } finally {
    client.release();
  }
}

/**
 * Get users editing a specific entity
 */
export async function getEntityCollaborators(
  notebookId: string,
  entityType: string,
  entityId: string
): Promise<PresenceData[]> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    const result = await client.query(
      `SELECT up.*, u.email, u.name
       FROM user_presence up
       JOIN users u ON up.user_id = u.id
       WHERE up.notebook_id = $1 AND up.entity_type = $2 AND up.entity_id = $3
       AND up.last_active > NOW() - INTERVAL '2 minutes'`,
      [notebookId, entityType, entityId]
    );

    return result.rows.map(row => ({
      userId: row.user_id,
      notebookId: row.notebook_id,
      entityType: row.entity_type,
      entityId: row.entity_id,
      cursorPosition: row.cursor_position ? JSON.parse(row.cursor_position) : undefined,
      selection: row.selection ? JSON.parse(row.selection) : undefined,
      lastActive: row.last_active,
      status: row.status,
    }));
  } finally {
    client.release();
  }
}

/**
 * Create a team workspace
 */
export async function createTeam(
  ownerId: string,
  name: string,
  description?: string
): Promise<{ id: string; name: string }> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    const teamId = uuidv4();
    await client.query(
      `INSERT INTO teams (id, name, description, owner_id, created_at)
       VALUES ($1, $2, $3, $4, NOW())
       RETURNING id, name`,
      [teamId, name, description || null, ownerId]
    );

    // Add owner as admin
    await client.query(
      `INSERT INTO team_members (id, team_id, user_id, role, joined_at)
       VALUES ($1, $2, $3, 'admin', NOW())`,
      [uuidv4(), teamId, ownerId]
    );

    return { id: teamId, name };
  } finally {
    client.release();
  }
}

/**
 * Invite user to team
 */
export async function inviteToTeam(
  teamId: string,
  inviterId: string,
  email: string,
  role: 'member' | 'admin' = 'member'
): Promise<void> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    // Find user by email
    const userResult = await client.query(
      `SELECT id FROM users WHERE email = $1`,
      [email]
    );

    if (userResult.rows.length === 0) {
      throw new Error('User not found');
    }

    const userId = userResult.rows[0].id;

    // Check if already a member
    const existing = await client.query(
      `SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2`,
      [teamId, userId]
    );

    if (existing.rows.length > 0) {
      throw new Error('User already a member');
    }

    await client.query(
      `INSERT INTO team_members (id, team_id, user_id, role, joined_at)
       VALUES ($1, $2, $3, $4, NOW())`,
      [uuidv4(), teamId, userId, role]
    );

    // Log activity
    await logActivity(teamId, inviterId, 'team_member_invited', 'team', teamId, { invitedUserId: userId, role });
  } finally {
    client.release();
  }
}

/**
 * Get team notebooks
 */
export async function getTeamNotebooks(teamId: string): Promise<any[]> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    const result = await client.query(
      `SELECT n.*, u.name as owner_name, u.email as owner_email
       FROM notebooks n
       JOIN users u ON n.owner_id = u.id
       JOIN team_notebooks tn ON n.id = tn.notebook_id
       WHERE tn.team_id = $1 AND n.deleted_at IS NULL
       ORDER BY n.updated_at DESC`,
      [teamId]
    );

    return result.rows;
  } finally {
    client.release();
  }
}

/**
 * Add notebook to team
 */
export async function addNotebookToTeam(
  teamId: string,
  notebookId: string,
  addedBy: string
): Promise<void> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    await client.query(
      `INSERT INTO team_notebooks (id, team_id, notebook_id, added_by, added_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (team_id, notebook_id) DO NOTHING`,
      [uuidv4(), teamId, notebookId, addedBy]
    );

    await logActivity(notebookId, addedBy, 'notebook_added_to_team', 'notebook', notebookId, { teamId });
  } finally {
    client.release();
  }
}

export default {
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
};