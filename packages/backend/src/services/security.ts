import { createLogger } from '../utils/logger.js';
import { getPool } from '../db/init.js';
import { v4 as uuidv4 } from 'uuid';
import crypto from 'crypto';

const logger = createLogger('security');

export interface SecurityEvent {
  id: string;
  userId?: string;
  ip: string;
  userAgent: string;
  eventType: 'login_success' | 'login_failed' | 'password_change' | 'api_key_created' | 'api_key_revoked' | 'permission_changed' | 'suspicious_activity' | 'rate_limit_exceeded' | 'unauthorized_access';
  severity: 'low' | 'medium' | 'high' | 'critical';
  details: Record<string, any>;
  createdAt: string;
}

/**
 * Log a security event
 */
export async function logSecurityEvent(
  eventType: SecurityEvent['eventType'],
  options: {
    userId?: string;
    ip: string;
    userAgent: string;
    severity?: SecurityEvent['severity'];
    details?: Record<string, any>;
  }
): Promise<void> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    const eventId = uuidv4();
    await client.query(
      `INSERT INTO security_events (id, user_id, ip, user_agent, event_type, severity, details, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())`,
      [
        eventId,
        options.userId || null,
        options.ip,
        options.userAgent,
        eventType,
        options.severity || 'medium',
        JSON.stringify(options.details || {}),
      ]
    );

    // Also log to audit log
    await client.query(
      `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, changes, created_at)
       VALUES ($1, $2, $3, $4, $5, NOW())`,
      [
        options.userId || null,
        `security_${eventType}`,
        'security_event',
        eventId,
        JSON.stringify({ ...options.details, ip: options.ip, severity: options.severity }),
      ]
    );
  } catch (error: any) {
    logger.error('Failed to log security event', { error: error.message });
  } finally {
    client.release();
  }
}

/**
 * Get security events for audit
 */
export async function getSecurityEvents(options: {
  userId?: string;
  eventType?: string;
  severity?: string;
  startDate?: string;
  endDate?: string;
  limit?: number;
  offset?: number;
} = {}): Promise<SecurityEvent[]> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    let query = `
      SELECT se.*, u.email as user_email
      FROM security_events se
      LEFT JOIN users u ON se.user_id = u.id
      WHERE 1=1
    `;
    const params: any[] = [];
    let paramIndex = 1;

    if (options.userId) {
      query += ` AND se.user_id = $${paramIndex}`;
      params.push(options.userId);
      paramIndex++;
    }

    if (options.eventType) {
      query += ` AND se.event_type = $${paramIndex}`;
      params.push(options.eventType);
      paramIndex++;
    }

    if (options.severity) {
      query += ` AND se.severity = $${paramIndex}`;
      params.push(options.severity);
      paramIndex++;
    }

    if (options.startDate) {
      query += ` AND se.created_at >= $${paramIndex}`;
      params.push(options.startDate);
      paramIndex++;
    }

    if (options.endDate) {
      query += ` AND se.created_at <= $${paramIndex}`;
      params.push(options.endDate);
      paramIndex++;
    }

    query += ` ORDER BY se.created_at DESC`;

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
 * Validate API key format
 */
export function validateApiKeyFormat(key: string, provider: string): boolean {
  const patterns: Record<string, RegExp> = {
    openai: /^sk-[a-zA-Z0-9]{48}$/,
    anthropic: /^sk-ant-[a-zA-Z0-9_-]{95}$/,
    google: /^[a-zA-Z0-9_-]{39}$/,
    elevenlabs: /^[a-zA-Z0-9]{32}$/,
    replicate: /^r8_[a-zA-Z0-9]{38}$/,
    fal: /^[a-zA-Z0-9]{32}:[a-zA-Z0-9]{32}$/,
    bing: /^[a-zA-Z0-9]{32}$/,
    searxng: /^.+$/,
  };

  const pattern = patterns[provider];
  if (!pattern) return true; // Unknown provider, allow

  return pattern.test(key);
}

/**
 * Sanitize input to prevent XSS
 */
export function sanitizeInput(input: string): string {
  return input
    .replace(/&/g, '&')
    .replace(/</g, '<')
    .replace(/>/g, '>')
    .replace(/"/g, '"')
    .replace(/'/g, "'")
    .replace(/\//g, '&#x2F;');
}

/**
 * Generate secure random token
 */
export function generateSecureToken(length: number = 32): string {
  return crypto.randomBytes(length).toString('hex');
}

/**
 * Hash password with bcrypt (using existing bcrypt)
 */
export async function hashPassword(password: string): Promise<string> {
  const bcrypt = await import('bcryptjs');
  return bcrypt.hash(password, 12);
}

/**
 * Verify password
 */
export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const bcrypt = await import('bcryptjs');
  return bcrypt.compare(password, hash);
}

/**
 * Check if IP is in allowlist
 */
export function isIpAllowed(ip: string, allowlist: string[]): boolean {
  if (allowlist.length === 0) return true;

  // Check exact match
  if (allowlist.includes(ip)) return true;

  // Check CIDR ranges
  for (const range of allowlist) {
    if (range.includes('/')) {
      const [rangeIp, bits] = range.split('/');
      const mask = parseInt(bits, 10);
      const ipParts = ip.split('.').map(Number);
      const rangeParts = rangeIp.split('.').map(Number);

      const ipNum = (ipParts[0] << 24) | (ipParts[1] << 16) | (ipParts[2] << 8) | ipParts[3];
      const rangeNum = (rangeParts[0] << 24) | (rangeParts[1] << 16) | (rangeParts[2] << 8) | rangeParts[3];
      const maskNum = ~((1 << (32 - mask)) - 1);

      if ((ipNum & maskNum) === (rangeNum & maskNum)) return true;
    }
  }

  return false;
}

/**
 * Create CSRF token
 */
export function createCsrfToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * Verify CSRF token
 */
export function verifyCsrfToken(token: string, sessionToken: string): boolean {
  return crypto.timingSafeEqual(
    Buffer.from(token),
    Buffer.from(sessionToken)
  );
}

/**
 * Rate limit key generator
 */
export function generateRateLimitKey(ip: string, userId?: string, endpoint?: string): string {
  const parts = [ip];
  if (userId) parts.push(userId);
  if (endpoint) parts.push(endpoint);
  return parts.join(':');
}

/**
 * Password strength checker
 */
export function checkPasswordStrength(password: string): {
  score: number; // 0-4
  feedback: string[];
  requirements: {
    length: boolean;
    uppercase: boolean;
    lowercase: boolean;
    number: boolean;
    special: boolean;
  };
} {
  const requirements = {
    length: password.length >= 12,
    uppercase: /[A-Z]/.test(password),
    lowercase: /[a-z]/.test(password),
    number: /\d/.test(password),
    special: /[!@#$%^&*(),.?":{}|<>]/.test(password),
  };

  const metRequirements = Object.values(requirements).filter(Boolean).length;
  let score = 0;
  const feedback: string[] = [];

  if (!requirements.length) {
    feedback.push('Password must be at least 12 characters');
  } else {
    score++;
  }
  if (!requirements.uppercase) {
    feedback.push('Add uppercase letters');
  } else {
    score++;
  }
  if (!requirements.lowercase) {
    feedback.push('Add lowercase letters');
  } else {
    score++;
  }
  if (!requirements.number) {
    feedback.push('Add numbers');
  } else {
    score++;
  }
  if (!requirements.special) {
    feedback.push('Add special characters');
  } else {
    score++;
  }

  return { score, feedback, requirements };
}

/**
 * Encrypt sensitive data (for storing API keys)
 */
export function encryptSensitiveData(data: string, key: string): string {
  const algorithm = 'aes-256-gcm';
  const iv = crypto.randomBytes(12);
  const cipherKey = crypto.scryptSync(key, 'salt', 32);
  const cipher = crypto.createCipheriv(algorithm, cipherKey, iv);

  let encrypted = cipher.update(data, 'utf8', 'hex');
  encrypted += cipher.final('hex');

  const authTag = cipher.getAuthTag();

  return iv.toString('hex') + ':' + authTag.toString('hex') + ':' + encrypted;
}

/**
 * Decrypt sensitive data
 */
export function decryptSensitiveData(encryptedData: string, key: string): string {
  const algorithm = 'aes-256-gcm';
  const [ivHex, authTagHex, encrypted] = encryptedData.split(':');

  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  const cipherKey = crypto.scryptSync(key, 'salt', 32);

  const decipher = crypto.createDecipheriv(algorithm, cipherKey, iv);
  decipher.setAuthTag(authTag);

  let decrypted = decipher.update(encrypted, 'hex', 'utf8');
  decrypted += decipher.final('utf8');

  return decrypted;
}