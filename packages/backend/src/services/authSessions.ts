import { createHash, randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { PoolClient } from 'pg';
import { getPool } from '../db/init.js';
import { getJwtSecret } from '../utils/jwtSecret.js';

export const REFRESH_COOKIE = 'sourcepilot_refresh';
const sessionLifetime = 30 * 24 * 60 * 60 * 1000;
type User = { id: string; email: string; name: string | null };
type Session = { id: string; user_id: string; expires_at: Date; revoked_at: Date | null; token_hash: string };
type Credential = { id: string; secret: string };

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const newSecret = () => randomBytes(32).toString('base64url');

function parseCredential(value: unknown): Credential | undefined {
  if (typeof value !== 'string') return;
  const match = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!match || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(match[1])) return;
  return { id: match[1], secret: match[2] };
}

function issue(user: User, id: string, secret: string, expiresAt: Date) {
  return {
    user, token: jwt.sign({ userId: user.id }, getJwtSecret(), { expiresIn: '15m', jwtid: randomUUID() }),
    refresh: `${id}.${secret}`, expiresAt,
  };
}

export async function createAuthSession(client: PoolClient, user: User) {
  const id = randomUUID();
  const secret = newSecret();
  const result = issue(user, id, secret, new Date(Date.now() + sessionLifetime));
  await client.query('INSERT INTO auth_sessions (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)',
    [id, user.id, digest(secret), result.expiresAt]);
  return result;
}

async function withSession<T>(value: unknown, action: (client: PoolClient, session: Session, hash: string, current: boolean) => Promise<T>) {
  const credential = parseCredential(value);
  if (!credential) return;
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const session = (await client.query<Session>('SELECT * FROM auth_sessions WHERE id = $1 FOR UPDATE', [credential.id])).rows[0];
    let result: T | undefined;
    if (session && !session.revoked_at && session.expires_at.getTime() > Date.now()) {
      const hash = digest(credential.secret);
      const current = session.token_hash === hash;
      const used = !current && (await client.query('SELECT 1 FROM auth_used_refresh_tokens WHERE session_id = $1 AND token_hash = $2',
        [session.id, hash])).rowCount;
      if (current || used) result = await action(client, session, hash, current);
    }
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

async function revoke(client: PoolClient, id: string) {
  await client.query('UPDATE auth_sessions SET revoked_at = NOW() WHERE id = $1', [id]);
}

export function rotateAuthSession(value: unknown) {
  return withSession(value, async (client, session, hash, current) => {
    if (!current) {
      await revoke(client, session.id);
      return;
    }
    const user = (await client.query<User>('SELECT id, email, name FROM users WHERE id = $1 AND deleted_at IS NULL', [session.user_id])).rows[0];
    if (!user) {
      await revoke(client, session.id);
      return;
    }
    const secret = newSecret();
    const result = issue(user, session.id, secret, session.expires_at);
    await client.query('INSERT INTO auth_used_refresh_tokens (session_id, token_hash) VALUES ($1, $2)', [session.id, hash]);
    await client.query('UPDATE auth_sessions SET token_hash = $2 WHERE id = $1', [session.id, digest(secret)]);
    return result;
  });
}

export function revokeAuthSession(value: unknown) {
  return withSession(value, (client, session) => revoke(client, session.id));
}
