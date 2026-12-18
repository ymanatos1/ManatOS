import type { RequestHandler } from 'express';

import {
  AuthenticationRequiredError,
  ForbiddenAppError,
  InvalidAccessTokenError,
  SysBOUserRole,
  MANATOS_COMPANY,
  COMMON_PLATFORM_SELECTION,
  isAuthorizedPlatformSelection,
} from '@manatos/shared/modern';

import { operationMiddleware } from '../http/middleware/operation-middleware.js';

import { accessTokenStore } from './access-token-store.js';
import { AuthorizationService } from './authorization-service.js';
import { apiContextRuntime } from '../context/api-context-runtime.js';

/**
 * Require a valid API Bearer session.
 */
function authenticationMiddleware(sessionOnly: boolean): RequestHandler {
  const core: RequestHandler = (req, _res, next) => {
    const authorization = req.header('authorization');

    /*
     * No credentials were supplied.
     */
    if (!authorization) {
      next(new AuthenticationRequiredError());

      return;
    }

    /*
     * An Authorization header exists, but it is not a valid Bearer header.
     */
    const match = authorization.match(/^Bearer\s+(.+)$/i);

    if (!match) {
      next(new InvalidAccessTokenError());

      return;
    }

    const token = match[1]?.trim();

    if (!token) {
      next(new InvalidAccessTokenError());

      return;
    }

    const session = accessTokenStore.validate(token);

    if (!session) {
      next(new InvalidAccessTokenError());

      return;
    }

    // The token retains immutable defaults. Refresh only platform policy deltas
    // from committed facts for this request, without modifying the token store.
    const authorizationService = req.app.locals.authorization;
    if (!authorizationService) throw new Error('API authorization service is not configured');
    // Capture before the authenticated projection. Read handlers check this
    // same revision at publication, including any intervening middleware awaits.
    req.assertCommittedRead = authorizationService.beginCommittedRead();
    const auth = {
      ...session,
      permissions: authorizationService.refreshSessionPermissions(
        session,
        session.permissions,
        sessionOnly ? 'session' : 'request',
      ),
    };
    req.auth = auth;
    apiContextRuntime.setUser({
      userId: auth.userId,
      userName: auth.userName,
      role: auth.role,
      permissions: auth.permissions,
      authenticationMethod: auth.authenticationMethod,
    });

    req.accessToken = token;

    // Explicit Common selection is distinct from a missing legacy-client header.
    const requested = req.header('x-manatos-platform-id');
    const authorized = AuthorizationService.allowedPlatformIds(auth);
    const fallback = authorized[0] ?? MANATOS_COMPANY.defaultPlatformId;
    const common =
      requested === COMMON_PLATFORM_SELECTION && isAuthorizedPlatformSelection(authorized, null);
    const allowed = requested !== undefined && isAuthorizedPlatformSelection(authorized, requested);
    const legacyAccountDefault = authorized.length === 0 && requested === fallback;
    if (!sessionOnly && requested && !common && !allowed && !legacyAccountDefault) {
      next(new ForbiddenAppError('Platform access denied.'));
      return;
    }
    apiContextRuntime.setPlatform(common ? null : allowed ? requested! : fallback);
    next();
  };
  return operationMiddleware('Authenticate API session', core, 'Authenticating request');
}

export const requireAuthenticated = authenticationMiddleware(false);

/** Authentication and capability discovery must not depend on a stale UI platform selector. */
export const requireAuthenticatedSession = authenticationMiddleware(true);

/**
 * Restrict an authenticated endpoint to specified roles.
 */
export function requireRole(...roles: SysBOUserRole[]): RequestHandler {
  const middleware: RequestHandler = (req, _res, next) => {
    if (!req.auth || !roles.includes(req.auth.role)) {
      next(new ForbiddenAppError());

      return;
    }

    next();
  };

  return operationMiddleware('Authorize API role', middleware, 'Authorizing request');
}

/**
 * Convenience middleware for administrator-only operations.
 */
export const requireAdmin = requireRole(SysBOUserRole.Admin);
