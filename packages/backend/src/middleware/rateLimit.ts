import { Request, Response, NextFunction } from 'express';
import { createLogger } from '../utils/logger.js';
import { rateLimited, ApiError } from './errorHandler.js';

const logger = createLogger('rate-limit');

// In-memory store for rate limiting (use Redis in production)
// Structure: Map<userId, { count: number, resetTime: number }>
interface RateLimitEntry {
  count: number;
  resetTime: number;
}

const userRateLimits = new Map<string, RateLimitEntry>();

export interface RateLimitOptions {
  windowMs: number; // Time window in milliseconds
  max: number; // Maximum requests per window
  message?: string;
  skipSuccessfulRequests?: boolean;
}

const DEFAULT_OPTIONS: RateLimitOptions = {
  windowMs: 60 * 1000, // 1 minute default
  max: 20, // 20 requests per minute default
  message: 'Too many requests',
  skipSuccessfulRequests: false,
};

/**
 * Creates a rate limiter middleware for per-user rate limiting
 */
export function createUserRateLimiter(options: Partial<RateLimitOptions> = {}): (req: Request, res: Response, next: NextFunction) => void {
  const opts: RateLimitOptions = { ...DEFAULT_OPTIONS, ...options };

  return (req: Request, res: Response, next: NextFunction) => {
    const userId = (req as any).userId;
    const requestId = (req as any).requestId;

    // Skip rate limiting if no user is authenticated
    if (!userId) {
      next();
      return;
    }

    const now = Date.now();
    const entry = userRateLimits.get(userId);

    // Check if we need to reset the window
    if (entry && entry.resetTime <= now) {
      userRateLimits.set(userId, {
        count: 1,
        resetTime: now + opts.windowMs,
      });
    } else if (!entry) {
      userRateLimits.set(userId, {
        count: 1,
        resetTime: now + opts.windowMs,
      });
    } else {
      entry.count++;
    }

    const currentEntry = userRateLimits.get(userId)!;

    // Set rate limit headers
    const retryAfter = Math.ceil((currentEntry.resetTime - now) / 1000);
    res.setHeader('X-RateLimit-Limit', opts.max.toString());
    res.setHeader('X-RateLimit-Remaining', Math.max(0, opts.max - currentEntry.count).toString());
    res.setHeader('X-RateLimit-Reset', Math.floor(currentEntry.resetTime / 1000).toString());

    // Check if rate limit exceeded
    if (currentEntry.count > opts.max) {
      logger.warn('Rate limit exceeded for user', {
        requestId,
        userId,
        count: currentEntry.count,
        max: opts.max,
        windowMs: opts.windowMs,
      });

      const error: ApiError = rateLimited(opts.message || 'Too many requests', retryAfter);
      error.requestId = requestId;

      res.status(429).json({
        error: opts.message || 'Too many requests',
        code: 'RATE_LIMITED',
        requestId,
        details: {
          limit: opts.max,
          remaining: 0,
          retryAfter,
          reset: currentEntry.resetTime,
        },
      });
      return;
    }

    next();
  };
}

/**
 * Global rate limit using Redis (if available) or in-memory fallback
 */
export interface RedisRateLimiter {
  // This would be implemented with actual Redis
  // For now, we use in-memory store
}

/**
 * Chat-specific rate limiter (stricter limits for AI calls)
 */
export function chatRateLimiter(): (req: Request, res: Response, next: NextFunction) => void {
  return createUserRateLimiter({
    windowMs: 60 * 1000, // 1 minute
    max: 10, // 10 chat requests per minute
    message: 'Chat rate limit exceeded. Please wait before sending more messages.',
  });
}

/**
 * Reset rate limit for a user (useful for testing or admin actions)
 */
export function resetRateLimit(userId: string): void {
  userRateLimits.delete(userId);
}

/**
 * Get current rate limit info for a user
 */
export function getRateLimitInfo(userId: string): { count: number; remaining: number; resetTime: number } | null {
  const entry = userRateLimits.get(userId);
  if (!entry) {
    return null;
  }

  const now = Date.now();
  const remaining = Math.max(0, 20 - entry.count); // Default max

  return {
    count: entry.count,
    remaining,
    resetTime: entry.resetTime,
  };
}

/**
 * Clean up old rate limit entries (memory management)
 */
export function cleanupRateLimits(): void {
  const now = Date.now();
  for (const [userId, entry] of userRateLimits.entries()) {
    if (entry.resetTime < now - 60 * 60 * 1000) { // Remove entries older than 1 hour
      userRateLimits.delete(userId);
    }
  }
}

// Periodic cleanup (every 5 minutes)
setInterval(cleanupRateLimits, 5 * 60 * 1000);