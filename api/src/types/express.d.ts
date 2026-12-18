import 'express-serve-static-core';

import type { AccessTokenContext } from '../auth/access-token-store.js';
import type { AuthorizationService } from '../auth/authorization-service.js';

declare module 'express-serve-static-core' {
  interface Locals {
    authorization?: AuthorizationService;
  }

  interface Request {
    /**
     * Authenticated user/session context resolved from the API Bearer token.
     */
    auth?: AccessTokenContext;
    /** Server-owned consistency guard for publishing authenticated reads. */
    assertCommittedRead?: () => void;

    /**
     * Raw Bearer token for operations such as logout.
     *
     * This exists only for the duration of the HTTP request and must never be
     * persisted or returned to callers.
     */
    accessToken?: string;
  }
}
