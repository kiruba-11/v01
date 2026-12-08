import { Router, Request, Response, type CookieOptions } from 'express';
import { getPool } from '../db/init.js';
import { createLogger } from '../utils/logger.js';
import bcrypt from 'bcryptjs';
import { createAuthSession, rotateAuthSession, revokeAuthSession, REFRESH_COOKIE } from '../services/authSessions.js';
import { z } from 'zod';

const router = Router();
const logger = createLogger('auth');

function cookieOptions(req: Request): CookieOptions {
  return { httpOnly: true, sameSite: 'strict', secure: req.secure || process.env.NODE_ENV === 'production', path: '/api' };
}

function sendSession(req: Request, res: Response, { user, token, refresh, expiresAt }: NonNullable<Awaited<ReturnType<typeof rotateAuthSession>>>) {
  res.cookie(REFRESH_COOKIE, refresh, { ...cookieOptions(req), expires: expiresAt });
  res.json({ user, token });
}

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const fetchSite = req.get('Sec-Fetch-Site');
  if (req.method === 'POST' && (fetchSite === 'cross-site' ||
    (fetchSite === 'same-site' && !req.is('application/json') && req.get('X-SourcePilot-Session') !== '1'))) {
    res.status(403).json({ error: 'Cross-site authentication request denied' });
    return;
  }
  next();
});

function allowCookieRequest(req: Request, res: Response): boolean {
  if (req.get('X-SourcePilot-Session') === '1') return true;
  res.status(403).json({ error: 'Session request header required' });
  return false;
}

router.post('/refresh', async (req, res) => {
  if (!allowCookieRequest(req, res)) return;
  try {
    const session = await rotateAuthSession(req.cookies?.[REFRESH_COOKIE]);
    if (session) { sendSession(req, res, session); return; }
    res.clearCookie(REFRESH_COOKIE, cookieOptions(req));
    res.status(401).json({ error: 'Your session has expired. Please sign in again.', code: 'SESSION_EXPIRED' });
  } catch (error) {
    logger.error('Session refresh failed', { error: error instanceof Error ? error.message : String(error) });
    res.status(503).json({ error: 'Session refresh is temporarily unavailable' });
  }
});

router.post('/logout', async (req, res) => {
  if (!allowCookieRequest(req, res)) return;
  try {
    await revokeAuthSession(req.cookies?.[REFRESH_COOKIE]);
    res.clearCookie(REFRESH_COOKIE, cookieOptions(req)).sendStatus(204);
  } catch (error) {
    logger.error('Session logout failed', { error: error instanceof Error ? error.message : String(error) });
    res.status(503).json({ error: 'Session logout is temporarily unavailable' });
  }
});

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

router.post('/register', async (req: Request, res: Response) => {
  try {
    const data = registerSchema.parse(req.body);
    const pool = getPool();
    const client = await pool.connect();

    try {
      // Check if user exists
      const existing = await client.query('SELECT id FROM users WHERE email = $1', [data.email]);
      if (existing.rows.length > 0) {
        res.status(400).json({ error: 'User already exists' });
        return;
      }

      // Hash password
      const passwordHash = await bcrypt.hash(data.password, 12);

      await client.query('BEGIN');
      try {
        const result = await client.query<{ id: string; email: string; name: string | null }>(
          'INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3) RETURNING id, email, name',
          [data.email, passwordHash, data.name || '']
        );
        const session = await createAuthSession(client, result.rows[0]);
        await client.query('COMMIT');
        sendSession(req, res, session);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Registration error', { error: error.message });
    res.status(400).json({ error: error.message || 'Registration failed' });
  }
});

router.post('/login', async (req: Request, res: Response) => {
  try {
    const data = loginSchema.parse(req.body);
    const pool = getPool();
    const client = await pool.connect();

    try {
      // Find user
      const result = await client.query<{ id: string; password_hash: string; email: string; name: string | null }>('SELECT id, password_hash, email, name FROM users WHERE email = $1 AND deleted_at IS NULL', [data.email]);
      if (result.rows.length === 0) {
        res.status(401).json({ error: 'Invalid credentials' });
        return;
      }

      const user = result.rows[0];

      // Verify password
      const passwordMatch = await bcrypt.compare(data.password, user.password_hash);
      if (!passwordMatch) {
        res.status(401).json({ error: 'Invalid credentials' });
        return;
      }

      sendSession(req, res, await createAuthSession(client, { id: user.id, email: user.email, name: user.name }));
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Login error', { error: error.message });
    res.status(400).json({ error: error.message || 'Login failed' });
  }
});

export default router;
