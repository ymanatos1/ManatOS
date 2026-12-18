import type { RequestHandler } from 'express';

import { logger } from '../../logging/logger.js';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import { API_RUN_ID } from '../../context/api-run-id.js';

/**
 * Central request/response logging.
 *
 * The request-context middleware must run before this middleware so each log
 * entry carries the same x-request-id returned to the caller.
 */
export const requestLoggingMiddleware: RequestHandler = (req, res, next) => {
  const startedAt = performance.now();
  const internalId = apiContextRuntime.currentInternalRequestId();

  logger.info('HTTP request started', {
    apiRunId: API_RUN_ID,
    internalId,
    method: req.method,
    path: req.originalUrl.split('?')[0] ?? req.path,
    ipAddress: req.ip,
  });

  res.on('finish', () => {
    logger.info('HTTP request completed', {
      apiRunId: API_RUN_ID,
      internalId,
      method: req.method,
      path: req.originalUrl.split('?')[0] ?? req.path,
      statusCode: res.statusCode,
      durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
    });
  });

  next();
};
