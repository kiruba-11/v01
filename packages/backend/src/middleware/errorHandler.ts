import { Request, Response, NextFunction } from 'express';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('error-handler');

// Standardized error codes
export enum ErrorCode {
  VALIDATION_ERROR = 'VALIDATION_ERROR',
  AUTH_FAILURE = 'AUTH_FAILURE',
  NOT_FOUND = 'NOT_FOUND',
  RATE_LIMITED = 'RATE_LIMITED',
  INTERNAL_ERROR = 'INTERNAL_ERROR',
  INVALID_REQUEST = 'INVALID_REQUEST',
  RESOURCE_LIMITED = 'RESOURCE_LIMITED',
}

export interface ApiError extends Error {
  code: ErrorCode;
  status: number;
  details?: any;
  requestId?: string;
}

export function createApiError(
  code: ErrorCode,
  message: string,
  status: number = 500,
  details?: any
): ApiError {
  const error = new Error(message) as ApiError;
  error.code = code;
  error.status = status;
  error.details = details;
  error.requestId = undefined;
  return error;
}

export function notFound(message: string = 'Resource not found', details?: any): ApiError {
  return createApiError(ErrorCode.NOT_FOUND, message, 404, details);
}

export function validationError(message: string = 'Validation failed', details?: any): ApiError {
  return createApiError(ErrorCode.VALIDATION_ERROR, message, 400, details);
}

export function authFailure(message: string = 'Authentication failed', details?: any): ApiError {
  return createApiError(ErrorCode.AUTH_FAILURE, message, 401, details);
}

export function rateLimited(message: string = 'Too many requests', retryAfter?: number, details?: any): ApiError {
  const error = createApiError(ErrorCode.RATE_LIMITED, message, 429, details);
  if (retryAfter) {
    (error as any).retryAfter = retryAfter;
  }
  return error;
}

export function internalError(message: string = 'Internal server error', details?: any): ApiError {
  return createApiError(ErrorCode.INTERNAL_ERROR, message, 500, details);
}

/**
 * Error handling middleware
 * Produces standardized JSON error responses
 */
export function errorHandler(
  err: any,
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const requestId = (req as any).requestId;

  // Log error with full details
  logger.error('Error occurred', {
    requestId,
    method: req.method,
    url: req.url,
    error: err.message,
    stack: err.stack,
    name: err.name,
  });

  // Handle API errors (our standardized errors)
  if (err.code && err.status) {
    const response: any = {
      error: err.message,
      code: err.code,
    };

    if (requestId) {
      response.requestId = requestId;
    }

    if (err.details) {
      response.details = err.details;
    }

    if (err.code === ErrorCode.RATE_LIMITED && err.retryAfter) {
      res.setHeader('Retry-After', err.retryAfter.toString());
    }

    res.status(err.status).json(response);
    return;
  }

  // Handle standard HTTP errors
  if (err instanceof Error) {
    res.status(500).json({
      error: err.message || 'Internal server error',
      code: ErrorCode.INTERNAL_ERROR,
      requestId,
    });
    return;
  }

  // Handle unknown errors
  res.status(500).json({
    error: 'Internal server error',
    code: ErrorCode.INTERNAL_ERROR,
    requestId,
  });
}

/**
 * Async wrapper for route handlers
 * Automatically catches and forwards errors
 */
export function asyncHandler(fn: Function) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}