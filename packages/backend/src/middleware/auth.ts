import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { getJwtSecret } from '../utils/jwtSecret.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('auth-middleware');

interface AuthError {
  code: 'AUTH_FAILURE' | 'NOT_FOUND';
  message: string;
  details?: any;
}

function sendAuthError(res: Response, error: AuthError, requestId?: string) {
  res.status(error.code === 'AUTH_FAILURE' ? 401 : 404).json({
    error: error.message,
    code: error.code,
    requestId,
    details: error.details,
  });
}

export function authenticateToken(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  const requestId = (req as any).requestId;

  if (!token) {
    res.status(401).json({
      error: 'Access token required',
      code: 'AUTH_FAILURE',
      requestId,
      details: { authError: 'missing_token' },
    });
    return;
  }

  try {
    const decoded = jwt.verify(token, getJwtSecret()) as any;
    (req as any).userId = decoded.userId;
    next();
  } catch (error) {
    logger.error('Token verification failed', { requestId, error });
    res.status(403).json({
      error: 'Invalid token',
      code: 'AUTH_FAILURE',
      requestId,
      details: { authError: 'invalid_token' },
    });
  }
}

/**
 * Optional authorization middleware - passes if no token provided but requires token for authenticated routes
 * Use this for routes that can work with or without authentication
 */
export function optionalAuth(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    // Allow request without authentication
    (req as any).userId = null;
    next();
    return;
  }

  try {
    const decoded = jwt.verify(token, getJwtSecret()) as any;
    (req as any).userId = decoded.userId;
    next();
  } catch (error) {
    logger.warn('Optional auth token invalid', { requestId: (req as any).requestId });
    (req as any).userId = null;
    next();
  }
}

/**
 * Verify user owns a specific notebook
 */
export async function verifyNotebookOwner(req: Request, res: Response, next: NextFunction) {
  const { notebookId } = req.params;
  const userId = (req as any).userId;
  const requestId = (req as any).requestId;

  if (!userId) {
    return res.status(401).json({
      error: 'Access token required',
      code: 'AUTH_FAILURE',
      requestId,
    });
  }

  const { getPool } = await import('../db/init.js');
  const pool = getPool();
  const client = await pool.connect();

  try {
    const result = await client.query(
      'SELECT id FROM notebooks WHERE id = $1 AND owner_id = $2',
      [notebookId, userId]
    );

    if (result.rows.length === 0) {
      res.status(404).json({
        error: 'Notebook not found or access denied',
        code: 'NOT_FOUND',
        requestId,
      });
      return;
    }

    next();
  } catch (error: any) {
    logger.error('Failed to verify notebook ownership', { requestId, error: error.message });
    res.status(500).json({
      error: 'Database error',
      code: 'INTERNAL_ERROR',
      requestId,
    });
  } finally {
    client.release();
  }
}