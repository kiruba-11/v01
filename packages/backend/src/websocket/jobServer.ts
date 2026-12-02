import { WebSocketServer, WebSocket } from 'ws';
import { createLogger } from '../utils/logger.js';
import jwt from 'jsonwebtoken';
import { getJwtSecret } from '../utils/jwtSecret.js';
import { getPool } from '../db/init.js';

const logger = createLogger('websocket-jobs');

// Store active WebSocket connections per user
interface WSConnection {
  ws: WebSocket;
  userId: string;
  notebookIds: Set<string>;
}

const connections = new Map<string, WSConnection[]>();


/**
 * Extract user ID from JWT token in query string
 */
function extractUserIdFromToken(token: string): string | null {
  try {
    const decoded = jwt.verify(token, getJwtSecret());
    return typeof decoded === 'object' && typeof decoded.userId === 'string' ? decoded.userId : null;
  } catch (error) {
    logger.warn('Invalid WebSocket token', { error: (error as Error).message });
    return null;
  }
}

/**
 * Broadcast job status update to all connections watching the notebook
 */
export function broadcastJobUpdate(notebookId: string, jobUpdate: JobUpdateEvent): void {
  const message = JSON.stringify({
    type: 'job_update',
    payload: jobUpdate,
  });

  // Find all connections for this notebook
  for (const [userId, userConnections] of connections.entries()) {
    for (const conn of userConnections) {
      if (conn.notebookIds.has(notebookId) && conn.ws.readyState === WebSocket.OPEN) {
        conn.ws.send(message);
      }
    }
  }
}

/**
 * Broadcast source status update to all connections watching the notebook
 */
export function broadcastSourceUpdate(notebookId: string, sourceUpdate: SourceUpdateEvent): void {
  const message = JSON.stringify({
    type: 'source_update',
    payload: sourceUpdate,
  });

  for (const [userId, userConnections] of connections.entries()) {
    for (const conn of userConnections) {
      if (conn.notebookIds.has(notebookId) && conn.ws.readyState === WebSocket.OPEN) {
        conn.ws.send(message);
      }
    }
  }
}

async function getOwnedNotebookIds(userId: string, requested: unknown[]): Promise<string[]> {
  const ids = requested.slice(0, 100).filter((id): id is string =>
    typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
  );
  if (!ids.length) return [];
  const result = await getPool().query<{ id: string }>(
    'SELECT id FROM notebooks WHERE owner_id = $1 AND deleted_at IS NULL AND id = ANY($2::uuid[])',
    [userId, ids]
  );
  return result.rows.map(row => row.id);
}

/**
 * Initialize WebSocket server
 */
export function initializeWebSocketServer(server: any): void {
  const wss = new WebSocketServer({ server, path: '/ws/jobs', maxPayload: 16 * 1024 });

  logger.info('WebSocket server initialized on /ws/jobs');

  wss.on('connection', async (ws: WebSocket, req) => {
    ws.on('error', (error) => logger.warn('WebSocket error', { error: error.message }));
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      ws.close(1008, 'Invalid request URL');
      return;
    }
    const token = url.searchParams.get('token');
    const notebookIdParam = url.searchParams.get('notebookId');

    if (!token) {
      logger.warn('WebSocket connection rejected: no token provided');
      ws.close(4001, 'Authentication required');
      return;
    }

    const userId = extractUserIdFromToken(token);
    if (!userId) {
      logger.warn('WebSocket connection rejected: invalid token');
      ws.close(4001, 'Invalid token');
      return;
    }

    // Parse notebook IDs (can be comma-separated or single)
    const notebookIds = new Set<string>();
    try {
      for (const id of await getOwnedNotebookIds(userId, notebookIdParam?.split(',') ?? [])) {
        notebookIds.add(id);
      }
    } catch (error) {
      logger.error('WebSocket authorization failed', { userId, error });
      ws.close(1011, 'Could not verify notebook access');
      return;
    }
    if (ws.readyState !== WebSocket.OPEN) return;

    // Store connection
    const conn: WSConnection = { ws, userId, notebookIds };
    const userConns = connections.get(userId) || [];
    userConns.push(conn);
    connections.set(userId, userConns);

    logger.info('WebSocket client connected', { userId, notebookIds: Array.from(notebookIds) });

    // Send welcome message
    ws.send(JSON.stringify({
      type: 'connected',
      payload: { userId, notebookIds: Array.from(notebookIds) },
    }));

    // Handle incoming messages (e.g., subscribe to additional notebooks)
    ws.on('message', async (data) => {
      try {
        const message = JSON.parse(data.toString());

        if (message.type === 'subscribe') {
          // Subscribe to additional notebooks
          if (message.notebookIds && Array.isArray(message.notebookIds)) {
            const allowed = await getOwnedNotebookIds(userId, message.notebookIds);
            if (ws.readyState !== WebSocket.OPEN) return;
            for (const id of allowed) notebookIds.add(id);
            ws.send(JSON.stringify({
              type: 'subscribed',
              payload: { notebookIds: Array.from(notebookIds) },
            }));
          }
        } else if (message.type === 'unsubscribe') {
          // Unsubscribe from notebooks
          if (message.notebookIds && Array.isArray(message.notebookIds)) {
            message.notebookIds.forEach((id: string) => notebookIds.delete(id));
          }
        } else if (message.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong' }));
        }
      } catch (error) {
        logger.warn('Invalid WebSocket message', { error: (error as Error).message });
      }
    });

    // Handle disconnection
    ws.on('close', () => {
      const userConns = connections.get(userId);
      if (userConns) {
        const index = userConns.findIndex(c => c.ws === ws);
        if (index !== -1) {
          userConns.splice(index, 1);
        }
        if (userConns.length === 0) {
          connections.delete(userId);
        }
      }
      logger.info('WebSocket client disconnected', { userId });
    });


  });

  // Heartbeat to detect stale connections
  const heartbeatInterval = setInterval(() => {
    for (const [userId, userConns] of connections.entries()) {
      for (const conn of userConns) {
        if (conn.ws.readyState === WebSocket.OPEN) {
          conn.ws.ping();
        }
      }
    }
  }, 30000);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
  });
}

/**
 * Get connection count for monitoring
 */
export function getConnectionCount(): { total: number; byUser: Record<string, number> } {
  let total = 0;
  const byUser: Record<string, number> = {};

  for (const [userId, userConns] of connections.entries()) {
    byUser[userId] = userConns.length;
    total += userConns.length;
  }

  return { total, byUser };
}

export interface JobUpdateEvent {
  jobId: string;
  notebookId: string;
  sourceId?: string;
  type: string;
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'retrying' | 'cancelled';
  progress?: number;
  message?: string;
  error?: string;
  startedAt?: string;
  completedAt?: string;
  updatedAt?: string;
}

export interface SourceUpdateEvent {
  sourceId: string;
  notebookId: string;
  status: string;
  stage?: string;
  removedIds?: string[];
  progress?: number;
  fileName?: string;
  error?: string;
}