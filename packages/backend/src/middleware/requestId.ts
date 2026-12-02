import { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'crypto';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('request-id');

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction) {
  // Use existing request ID if provided (for tracing), otherwise generate new one
  const existingRequestId = req.headers['x-request-id'] as string | undefined;
  const requestId = existingRequestId || randomUUID();

  // Attach request ID to request and response
  (req as any).requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  // Add request ID to response headers
  const startTime = Date.now();
  res.setHeader('X-Response-Time', startTime.toString());

  // Log request start
  logger.info('Request started', {
    requestId,
    method: req.method,
    url: req.url,
    userAgent: req.get('user-agent'),
    clientIp: req.ip || req.socket.remoteAddress,
  });

  // Log response when finished
  res.on('finish', () => {
    const duration = Date.now() - startTime;
    logger.info('Request completed', {
      requestId,
      method: req.method,
      url: req.url,
      statusCode: res.statusCode,
      durationMs: duration,
    });
  });

  next();
}