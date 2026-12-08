import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { getJwtSecret } from '../utils/jwtSecret.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('auth-middleware');

type AuthRequest = Request & { userId?: string | null; requestId?: string };

function bearer(req: Request): string | undefined {
  return /^Bearer ([^\s]+)$/i.exec(req.get('authorization') ?? '')?.[1];
}

export function verifyAccessToken(token: string) {
  const decoded = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] });
  if (typeof decoded === 'string' || typeof decoded.userId !== 'string' || !decoded.userId || typeof decoded.exp !== 'number') {
    throw new jwt.JsonWebTokenError('Invalid access token claims');
  }
  return decoded as typeof decoded & { userId: string; exp: number };
}

export function authenticateToken(req: AuthRequest, res: Response, next: NextFunction) {
  const token = bearer(req);
  let authError = 'missing_token';
  let userId: string | undefined;
  if (token) {
    try {
      userId = verifyAccessToken(token).userId;
    } catch (error) {
      authError = error instanceof jwt.TokenExpiredError ? 'expired_token' : 'invalid_token';
      if (authError === 'invalid_token') logger.warn('Invalid access token', { requestId: req.requestId });
    }
    if (userId) { req.userId = userId; next(); return; }
  }
  res.status(401).set('WWW-Authenticate', 'Bearer').json({
    error: authError === 'expired_token' ? 'Access token expired' : token ? 'Invalid token' : 'Access token required',
    code: 'AUTH_FAILURE', requestId: req.requestId, details: { authError },
  });
}

export function optionalAuth(req: AuthRequest, _res: Response, next: NextFunction) {
  const token = bearer(req);
  req.userId = null;
  if (token) {
    try { req.userId = verifyAccessToken(token).userId; }
    catch { logger.warn('Optional auth token invalid', { requestId: req.requestId }); }
  }
  next();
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