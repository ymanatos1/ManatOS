import type { ErrorRequestHandler } from 'express';

import {
  AppError,
  ConflictError,
  RecordSavingDeletionConfirmationRequired,
} from '@manatos/shared/modern';
import { operationContext } from '@manatos/shared/node';

import { config } from '../../config.js';
import { runtimeString } from '../../runtime-configuration.js';
import { logger } from '../../logging/logger.js';

/**
 * Maps application-level error codes to their HTTP representation.
 *
 * AppError itself deliberately remains HTTP-neutral.
 *
 * This mapping therefore belongs here, at the HTTP transport boundary.
 */
const httpStatusByErrorCode: Record<string, number> = {
  VALIDATION_ERROR: 400,
  REQUEST_ENTITY_TOO_LARGE: 413,

  INVALID_CREDENTIALS: 401,
  AUTH_RATE_LIMITED: 429,
  AUTHENTICATION_REQUIRED: 401,
  INVALID_ACCESS_TOKEN: 401,
  NATIVE_OAUTH_INVALID_REQUEST: 400,
  NATIVE_OAUTH_PROVIDER_UNAVAILABLE: 503,
  NATIVE_OAUTH_NOT_FOUND: 404,
  NATIVE_OAUTH_EXPIRED: 410,
  NATIVE_OAUTH_CANCELLED: 410,
  NATIVE_OAUTH_REDEEMED: 409,
  NATIVE_OAUTH_FAILED: 403,
  NATIVE_OAUTH_BUSY: 503,

  FORBIDDEN: 403,
  EMAIL_NOT_VERIFIED: 403,
  ADMIN_EMAIL_VERIFICATION_DISABLED: 403,

  NOT_FOUND: 404,

  DUPLICATE_BO_VALUE: 409,
  DELETE_RESTRICTED_BY_RELATIONSHIP: 409,
  RECORD_SAVE_REVISION_CONFLICT: 409,
  RECORD_SAVE_SUBMISSION_CONFLICT: 409,
  INVERSE_REFERENCE_INELIGIBLE: 409,
  RECORD_SAVE_DELETE_CONFIRMATION_REQUIRED: 409,
  EXT_AUTH_PROVIDER_EXISTS: 409,

  SELF_PARENT_NOT_ALLOWED: 409,
  EXTERNAL_IDENTITY_EXISTS: 409,

  STORAGE_ERROR: 503,
  EMAIL_DELIVERY_FAILED: 503,
};

/**
 * Central Express API error handler.
 *
 * Every API error is normalized into the same JSON envelope.
 *
 * Diagnostic information returned to the caller depends on:
 *
 *   API_ERROR_DETAIL_LEVEL
 *
 * Expected modes:
 *
 *   normal
 *     User-safe error information only.
 *
 *   operations
 *     User-safe information plus semantic operation trace.
 *
 *   full
 *     Full development diagnostics including developer message,
 *     JavaScript stack and semantic operation trace.
 */
export const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
  /**
   * Delegate to Express when a response has already started. Attempting to
   * write our JSON envelope at that point could corrupt the response stream.
   * This also preserves the standard Express error-handler contract.
   */
  if (res.headersSent) {
    next(error);

    return;
  }
  /**
   * Convert unexpected/native exceptions into our standard AppError.
   */
  const bodyParserError =
    error && typeof error === 'object' ? (error as { type?: unknown; message?: unknown }) : null;

  const appError =
    error instanceof AppError
      ? error
      : bodyParserError?.type === 'entity.too.large'
        ? new AppError(
            'REQUEST_ENTITY_TOO_LARGE',
            typeof bodyParserError.message === 'string'
              ? bodyParserError.message
              : 'request entity too large',
            'Request entity too large.',
            false,
            { cause: error },
          )
        : new AppError(
            'UNEXPECTED_ERROR',

            error instanceof Error ? error.message : String(error),

            'An unexpected server error occurred.',

            true,

            {
              cause: error,
            },
          );

  /*
   * Every API failure, including parser/middleware/native failures, receives
   * the request-wide semantic trace. AppErrors that already carry a richer
   * trace keep it unchanged.
   */
  operationContext.attachCurrentTrace(appError);

  const detailLevel = runtimeString(
    'API_ERROR_DETAIL_LEVEL',
    config.API_ERROR_DETAIL_LEVEL,
  ) as typeof config.API_ERROR_DETAIL_LEVEL;

  const httpStatus =
    httpStatusByErrorCode[appError.code] ?? (appError instanceof ConflictError ? 409 : 500);

  const logFields = {
    method: req.method,
    path: req.originalUrl.split('?')[0] ?? req.path,
    statusCode: httpStatus,
    errorCode: appError.code,
    retryable: appError.retryable,
    developerMessage: appError.message,
    ...(appError.operationTrace?.[0]?.id ? { operationId: appError.operationTrace[0].id } : {}),
  };

  // Expected client/business/security rejections are warnings. Operational
  // server/infrastructure failures remain errors. The full operationTrace is
  // still returned in API responses according to API_ERROR_DETAIL_LEVEL.
  if (httpStatus >= 500) logger.error('API request failed', logFields);
  else logger.warn('API request rejected', logFields);

  res.status(httpStatus).json({
    success: false,

    /**
     * Global user-facing failure message.
     *
     * This mirrors error.message and is deliberately distinct from the
     * success-only command property named message.
     */
    errorCode: appError.code,

    errorMessage: appError.userMessage,

    error: {
      code: appError.code,

      /**
       * Kept inside error as well so the error object remains
       * independently meaningful and existing clients are not broken.
       */
      message: appError.userMessage,

      retryable: appError.retryable,
      ...(appError instanceof RecordSavingDeletionConfirmationRequired
        ? { deletionConfirmation: appError.confirmation }
        : {}),

      ...(detailLevel === 'full'
        ? {
            developerMessage: appError.message,

            stack: appError.stack,
          }
        : {}),

      ...(detailLevel === 'operations' || detailLevel === 'full'
        ? {
            operationTrace: appError.operationTrace,
          }
        : {}),
    },
  });
};
