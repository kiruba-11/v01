/**
 * Error Rate Tracking Middleware
 *
 * Tracks failure rates, error distribution, and retry rates for monitoring
 */

import { Request, Response, NextFunction } from 'express';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('error-tracking');

// Error tracking storage (in production, use Redis or a metrics system)
interface ErrorMetrics {
  totalRequests: number;
  failedRequests: number;
  errorsByType: Record<string, number>;
  errorsByRoute: Record<string, number>;
  errorsByStatusCode: Record<number, number>;
  retries: number;
  lastErrors: Array<{
    timestamp: string;
    route: string;
    method: string;
    statusCode: number;
    error: string;
    stack?: string;
  }>;
}

const metrics: ErrorMetrics = {
  totalRequests: 0,
  failedRequests: 0,
  errorsByType: {},
  errorsByRoute: {},
  errorsByStatusCode: {},
  retries: 0,
  lastErrors: [],
};

// Maximum stored errors
const MAX_STORED_ERRORS = 1000;

/**
 * Categorize error type
 */
function categorizeError(error: Error): string {
  const message = error.message.toLowerCase();

  if (message.includes('timeout') || message.includes('timed out')) return 'timeout';
  if (message.includes('connection') || message.includes('econnrefused')) return 'connection';
  if (message.includes('unauthorized') || message.includes('401') || message.includes('403')) return 'auth';
  if (message.includes('not found') || message.includes('404')) return 'not_found';
  if (message.includes('validation') || message.includes('invalid') || message.includes('zod')) return 'validation';
  if (message.includes('database') || message.includes('postgres') || message.includes('pg ')) return 'database';
  if (message.includes('redis') || message.includes('queue')) return 'queue';
  if (message.includes('ai') || message.includes('llm') || message.includes('embedding') || message.includes('provider')) return 'ai_provider';
  if (message.includes('rate limit') || message.includes('429')) return 'rate_limit';
  if (message.includes('out of memory') || message.includes('heap')) return 'memory';
  if (message.includes('cancelled') || message.includes('aborted')) return 'cancelled';

  return 'unknown';
}

/**
 * Error tracking middleware
 */
export function errorTrackingMiddleware(req: Request, res: Response, next: NextFunction) {
  const startTime = Date.now();
  const route = req.route?.path || req.path;
  const method = req.method;

  metrics.totalRequests++;

  // Track response
  const originalSend = res.send;
  res.send = function (body?: any): Response {
    const duration = Date.now() - startTime;
    const statusCode = res.statusCode;

    // Log slow requests
    if (duration > 5000) {
      logger.warn('Slow request detected', {
        route,
        method,
        duration,
        statusCode,
      });
    }

    // Track errors (4xx and 5xx)
    if (statusCode >= 400) {
      metrics.failedRequests++;

      const errorType = statusCode >= 500 ? 'server_error' : 'client_error';
      metrics.errorsByType[errorType] = (metrics.errorsByType[errorType] || 0) + 1;
      metrics.errorsByRoute[route] = (metrics.errorsByRoute[route] || 0) + 1;
      metrics.errorsByStatusCode[statusCode] = (metrics.errorsByStatusCode[statusCode] || 0) + 1;

      // Store error details
      const errorDetail = {
        timestamp: new Date().toISOString(),
        route,
        method,
        statusCode,
        error: body?.error || body?.message || `HTTP ${statusCode}`,
        duration,
      };

      metrics.lastErrors.unshift(errorDetail);
      if (metrics.lastErrors.length > MAX_STORED_ERRORS) {
        metrics.lastErrors.pop();
      }
    }

    // Add timing header
    res.setHeader('X-Response-Time', `${duration}ms`);

    return originalSend.call(this, body);
  };

  next();
}

/**
 * Error handler for unhandled exceptions
 */
export function errorHandler(err: Error, req: Request, res: Response, next: NextFunction) {
  const route = req.route?.path || req.path;
  const method = req.method;

  const errorType = categorizeError(err);
  metrics.errorsByType[errorType] = (metrics.errorsByType[errorType] || 0) + 1;
  metrics.errorsByRoute[route] = (metrics.errorsByRoute[route] || 0) + 1;

  const errorDetail = {
    timestamp: new Date().toISOString(),
    route,
    method,
    statusCode: 500,
    error: err.message,
    stack: err.stack,
  };

  metrics.lastErrors.unshift(errorDetail);
  if (metrics.lastErrors.length > MAX_STORED_ERRORS) {
    metrics.lastErrors.pop();
  }

  logger.error('Unhandled error', {
    route,
    method,
    errorType,
    message: err.message,
    stack: err.stack,
  });

  // Don't send stack trace in production
  const isDevelopment = process.env.NODE_ENV === 'development';
  res.status(500).json({
    error: 'Internal server error',
    ...(isDevelopment && { message: err.message, stack: err.stack }),
  });
}

/**
 * Track retry attempts
 */
export function trackRetry(operation: string, attempt: number, maxAttempts: number): void {
  metrics.retries++;

  logger.info('Operation retry', {
    operation,
    attempt,
    maxAttempts,
  });
}

/**
 * Get error metrics
 */
export function getErrorMetrics(): ErrorMetrics & {
  failureRate: number;
  errorDistribution: Record<string, number>;
  topErrorRoutes: Array<{ route: string; count: number }>;
  topErrorTypes: Array<{ type: string; count: number }>;
} {
  const failureRate = metrics.totalRequests > 0
    ? (metrics.failedRequests / metrics.totalRequests) * 100
    : 0;

  // Top error routes
  const topErrorRoutes = Object.entries(metrics.errorsByRoute)
    .map(([route, count]) => ({ route, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  // Top error types
  const topErrorTypes = Object.entries(metrics.errorsByType)
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  return {
    ...metrics,
    failureRate: Math.round(failureRate * 100) / 100,
    errorDistribution: metrics.errorsByStatusCode,
    topErrorRoutes,
    topErrorTypes,
  };
}

/**
 * Reset error metrics (useful for testing)
 */
export function resetErrorMetrics(): void {
  metrics.totalRequests = 0;
  metrics.failedRequests = 0;
  metrics.errorsByType = {};
  metrics.errorsByRoute = {};
  metrics.errorsByStatusCode = {};
  metrics.retries = 0;
  metrics.lastErrors = [];
}

/**
 * Get recent errors
 */
export function getRecentErrors(limit: number = 50): ErrorMetrics['lastErrors'] {
  return metrics.lastErrors.slice(0, limit);
}

/**
 * Middleware to track specific route errors
 */
export function trackRouteErrors(routeName: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const originalSend = res.send;
    res.send = function (body?: any): Response {
      if (res.statusCode >= 400) {
        metrics.errorsByRoute[routeName] = (metrics.errorsByRoute[routeName] || 0) + 1;
      }
      return originalSend.call(this, body);
    };
    next();
  };
}

/**
 * Health check endpoint for error metrics
 */
export function errorMetricsEndpoint(req: Request, res: Response) {
  const metrics = getErrorMetrics();
  res.json({
    timestamp: new Date().toISOString(),
    ...metrics,
  });
}