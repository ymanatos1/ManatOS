import {
  createUiSurfaceResponseTrace,
  uiSurfaceResponseEnvelope,
  requestAuthenticatedSysBOList,
  requestAuthenticatedProviderDefinitions,
  requestAuthenticatedSharedFavoredLists,
  fetchAuthenticatedProviderDefinitions,
  requestAuthenticatedSysBOEntry,
  requestAuthenticatedRelatedCollection,
  requestAuthenticatedOrganization,
  requestAuthenticatedSysBOEntryDraft,
  requestAuthenticatedSysBOEntrySave,
  requestAuthenticatedSysBOEntryAction,
  requestAuthenticatedSysBOReferenceChoice,
  requestAuthenticatedSysBOReferences,
  requestAuthenticatedExpressionFunction,
  requestAuthenticatedSysBOPicture,
  requestAuthenticatedSysBOPictureItem,
  imageResourcePlatform,
  uiPictureResourceFailure,
  UiSysBOResourceFailure,
} from '@manatos/shared-ui/node';
import { createHash, timingSafeEqual } from 'node:crypto';

import express, { Router, type Request, type RequestHandler, type Response } from 'express';

import {
  AUTH_RATE_LIMITS,
  RECORD_SAVING_MAX_BYTES,
  InMemoryRateLimiter,
  EXTERNAL_PROVIDER_KEYS,
  type RateLimitDecision,
} from '@manatos/shared/modern';

import {
  AuthActionTokens,
  AuthApiFailure,
  AuthWorkflows,
  TabAuthCookies,
  requestAuthTab,
  createEmailAuthTab,
  ProviderCredentialTests,
  createProtectedRecordSavingAuthority,
  resolveUiEmailOrigin,
  checkUiRequestOrigin,
  uiAuthCookieOptions,
  resolveUiOAuthOrigin,
} from '@manatos/shared-ui/node';

import { Ejs1AuthApi } from './auth-api.js';
import { createEjs1OAuthRouter } from './oauth-router.js';
import { createEjs1AdministrationRouter } from './administration-router.js';
import type { Ejs1Config } from './config.js';

const authCookies = new TabAuthCookies('manatos_ejs1_auth');

function sameToken(actual: string, expected: string): boolean {
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);

  return left.length === right.length && timingSafeEqual(left, right);
}

function fail(
  res: Response,
  status: number,
  code: string,
  message: string,
  execution?: 'rejected-before-dispatch' | 'rejected' | 'unknown',
  deletionConfirmation?: import('@manatos/shared/modern').RecordSavingDeletionConfirmation,
): void {
  res.status(status).json(
    uiSurfaceResponseEnvelope(res.locals, {
      success: false,
      error: {
        code,
        message,
        ...(execution ? { execution } : {}),
        ...(deletionConfirmation ? { deletionConfirmation } : {}),
      },
    }),
  );
}

/** A browser tab must never receive projections belonging to a different account. */
function resourceOwnerMatches(
  req: Request,
  res: Response,
  userId: string | null,
  code = 'ENTRY_OWNER_CHANGED',
): boolean {
  const expectedUserId = req.get('x-manatos-expected-user-id');
  if (!expectedUserId || expectedUserId === userId) return true;
  fail(
    res,
    403,
    code,
    'The authenticated session could not be verified. Please sign in again.',
    'rejected-before-dispatch',
  );
  return false;
}

/** EJS1-specific HTTP adapter over the reusable Auth service. */
export function createEjs1AuthRouter(
  config: Ejs1Config,
  registerPublicOAuth?: (router: Router) => void,
): Router {
  const router = Router();
  const saveJson = express.json({ limit: RECORD_SAVING_MAX_BYTES, strict: true });
  const parseSaveJson: RequestHandler = (req, res, next) => {
    saveJson(req, res, (error?: unknown) => {
      if (!error) return next();
      const tooLarge = (error as { type?: string }).type === 'entity.too.large';
      fail(
        res,
        tooLarge ? 413 : 400,
        tooLarge ? 'REQUEST_ENTITY_TOO_LARGE' : 'VALIDATION_ERROR',
        tooLarge ? 'Record Saving payload exceeds limit.' : 'Invalid Record Saving JSON.',
        'rejected-before-dispatch',
      );
    });
  };
  const api = new Ejs1AuthApi(
    config.apiBaseUrl,
    config.authDelegationSecret,
    config.internalApiKey,
  );
  const workflows = new AuthWorkflows(api);
  const credentialTests = new ProviderCredentialTests();
  const tabScope = (req: Request) =>
    requestAuthTab(req, req.path === '/photo' || /^\/resources\/pictures?\//.test(req.path));
  const cookieValue = (req: Request) => authCookies.read(req, workflows.sessions, tabScope(req));
  const cookieName = (req: Request) => authCookies.name(tabScope(req)!);
  const verificationTokens = new AuthActionTokens();
  const emailOriginFor = (req: Request) =>
    resolveUiEmailOrigin(req, config.uiPort, config.publicBaseUrl);
  // Mount the SAME OAuth router at the old internal path (availability compatibility)
  // and the new public path. Both share one challenge store and Auth sessions.
  const oauthRouter = createEjs1OAuthRouter(config, api, workflows, credentialTests);
  router.use('/oauth', oauthRouter);
  registerPublicOAuth?.(oauthRouter);

  /**
   * EJS1's own limiter, independent of the API's counters.
   *
   * The UI host can identify the browser's client IP, whereas
   * server-to-server API requests originate from the UI host.
   *
   * This instance persists across requests, not across restarts.
   */
  const loginLimits = new InMemoryRateLimiter();

  const clientIp = (req: Request) => req.ip ?? req.socket.remoteAddress ?? 'unknown';

  const ipKey = (req: Request) => `ejs1:login:ip:${clientIp(req)}`;

  /**
   * Normalize and hash the identity before storing a counter key.
   * No user name, email address or password is stored in clear text.
   */
  const failureKey = (req: Request, identity: string) => {
    const digest = createHash('sha256').update(identity.trim().toLowerCase()).digest('hex');

    return `ejs1:login:failed:${clientIp(req)}:${digest}`;
  };

  /**
   * Use the existing NG1 Auth response structure.
   * Only denied requests receive HTTP 429 and Retry-After.
   */
  function rejectLimit(res: Response, decision: RateLimitDecision): void {
    res.set('Retry-After', String(decision.retryAfterSeconds));

    fail(
      res,
      429,
      'AUTH_RATE_LIMITED',
      'Too many authentication attempts. Please try again later.',
    );
  }

  // Administrative requests use the same authenticated session and CSRF lifecycle.
  router.use(
    '/admin',
    createEjs1AdministrationRouter(
      config,
      async (req) => {
        const cookie = cookieValue(req);
        const restored = await workflows.restore(cookie, true);
        const session = cookie ? workflows.sessions.read(cookie) : null;
        return restored.status === 'authenticated' && session?.apiAccessToken
          ? { accessToken: session.apiAccessToken, csrfToken: session.csrfToken }
          : null;
      },
      sameToken,
    ),
  );

  const cookieSettings = (req: Request) =>
    uiAuthCookieOptions(req, config.nodeEnv === 'production');
  const clear = (req: Request, res: Response) =>
    res.clearCookie(cookieName(req), cookieSettings(req));

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.path !== '/verify-email' && !tabScope(req)) {
      fail(res, 400, 'AUTH_TAB_REQUIRED', 'Authentication tab is unavailable. Reload the page.');
      return;
    }
    next();
  });

  /** Credential tests are trusted, session-bound, and NEVER persist a proposed pair. */
  async function adminTestSession(req: Request): Promise<{
    sessionId: string;
    accessToken: string;
    csrfToken: string;
  } | null> {
    const cookie = cookieValue(req);
    const restored = await workflows.restore(cookie, true);
    const session = cookie ? workflows.sessions.read(cookie) : null;
    if (
      restored.status !== 'authenticated' ||
      restored.user.role !== 'Admin' ||
      !session?.apiAccessToken
    )
      return null;
    return {
      sessionId: session.id,
      accessToken: session.apiAccessToken,
      csrfToken: session.csrfToken,
    };
  }

  router.post(
    '/credential-tests',
    express.json({ limit: '8kb', strict: true }),
    async (req, res) => {
      try {
        if (!checkUiRequestOrigin(req))
          return fail(res, 403, 'ORIGIN_REQUIRED', 'Request origin is not allowed.');
        const session = await adminTestSession(req);
        if (!session) return fail(res, 403, 'ADMIN_REQUIRED', 'Administrator session required.');
        if (!sameToken(req.get('x-manatos-csrf') ?? '', session.csrfToken))
          return fail(res, 403, 'CSRF_INVALID', 'Your session has changed. Please retry.');
        if (!resolveUiOAuthOrigin(req, config) || !config.internalApiKey)
          return fail(res, 503, 'OAUTH_NOT_CONFIGURED', 'Credential testing unavailable.');
        const provider = String(req.body?.provider ?? '')
          .trim()
          .toLowerCase();
        const recordId = String(req.body?.recordId ?? '').trim();
        if (
          !EXTERNAL_PROVIDER_KEYS.includes(provider as (typeof EXTERNAL_PROVIDER_KEYS)[number]) ||
          (recordId && !/^[0-9a-f-]{36}$/i.test(recordId))
        )
          return fail(res, 400, 'INVALID_PROVIDER', 'Invalid credential test target.');
        const platformId = req.get('x-manatos-platform-id') || undefined;
        const definitions = await fetchAuthenticatedProviderDefinitions(
          config.apiBaseUrl,
          session.accessToken,
          undefined,
          platformId,
        );
        const definition = definitions.providers.find((item) => item.provider === provider);
        if (!definition)
          return fail(res, 400, 'INVALID_PROVIDER', 'Unsupported authentication provider.');
        const stored = req.body?.useStoredCredentials === true;
        if (stored && !recordId)
          return fail(res, 400, 'MISSING_RECORD', 'A saved provider record is required.');
        const pair = stored
          ? await api.storedCredentialMaterial(session.accessToken, recordId, platformId)
          : { clientId: req.body?.clientId, clientSecret: req.body?.clientSecret };
        if (
          stored &&
          (!('secretUpdatedAt' in pair) ||
            typeof pair.secretUpdatedAt !== 'string' ||
            !pair.secretUpdatedAt)
        )
          return fail(
            res,
            503,
            'CREDENTIAL_TEST_UNAVAILABLE',
            'Stored credential version unavailable.',
          );
        if (stored && 'provider' in pair && pair.provider !== provider)
          return fail(
            res,
            400,
            'PROVIDER_MISMATCH',
            'The stored credentials belong to another provider.',
          );
        // Tenant is a nonsecret Entry configuration field. It changes the Microsoft
        // OAuth endpoint, but never permits a caller-supplied URL or host.
        const tenant = stored && 'tenant' in pair ? pair.tenant : req.body?.tenant;
        if (
          provider === 'microsoft' &&
          tenant != null &&
          (typeof tenant !== 'string' ||
            !/^(?:common|organizations|consumers|[a-zA-Z0-9-]{1,80})$/.test(tenant))
        )
          return fail(res, 400, 'INVALID_TENANT', 'Invalid Microsoft tenant.');
        if (
          typeof pair.clientId !== 'string' ||
          pair.clientId.trim().length > 500 ||
          typeof pair.clientSecret !== 'string' ||
          !pair.clientSecret ||
          pair.clientSecret.length > 2000
        )
          return fail(res, 400, 'INVALID_CREDENTIALS', 'Enter a complete credential pair.');
        const test = credentialTests.begin({
          sessionId: session.sessionId,
          recordId,
          provider,
          clientId: pair.clientId,
          clientSecret: pair.clientSecret,
          scope: definition.scope,
          ...(stored && 'secretUpdatedAt' in pair && typeof pair.secretUpdatedAt === 'string'
            ? { storedSecretUpdatedAt: pair.secretUpdatedAt }
            : {}),
          ...(provider === 'microsoft' ? { tenant: tenant || definition.tenant || 'common' } : {}),
        });
        res.json({
          success: true,
          data: {
            testId: test.testId,
            redirectUrl: `/auth/oauth/${encodeURIComponent(provider)}/credential-test?testId=${encodeURIComponent(test.testId)}`,
          },
        });
      } catch (error) {
        if (error instanceof AuthApiFailure) fail(res, error.status, error.code, error.userMessage);
        else if (error instanceof UiSysBOResourceFailure)
          fail(
            res,
            error.status,
            error.code ?? 'CREDENTIAL_TEST_UNAVAILABLE',
            'Credential test unavailable.',
          );
        else fail(res, 503, 'CREDENTIAL_TEST_UNAVAILABLE', 'Credential test unavailable.');
      }
    },
  );

  router.get('/credential-tests/:testId', async (req, res) => {
    try {
      const session = await adminTestSession(req);
      if (!session) return fail(res, 403, 'ADMIN_REQUIRED', 'Administrator session required.');
      const status = credentialTests.status(session.sessionId, String(req.params.testId));
      if (!status) return fail(res, 404, 'TEST_NOT_FOUND', 'Credential test expired.');
      res.json({ success: true, data: status });
    } catch {
      fail(res, 503, 'CREDENTIAL_TEST_UNAVAILABLE', 'Credential test unavailable.');
    }
  });

  router.post('/credential-tests/:testId/cancel', async (req, res) => {
    try {
      if (!checkUiRequestOrigin(req))
        return fail(res, 403, 'ORIGIN_REQUIRED', 'Request origin is not allowed.');
      const session = await adminTestSession(req);
      if (!session) return fail(res, 403, 'ADMIN_REQUIRED', 'Administrator session required.');
      if (!sameToken(req.get('x-manatos-csrf') ?? '', session.csrfToken))
        return fail(res, 403, 'CSRF_INVALID', 'Your session has changed. Please retry.');
      credentialTests.cancel(session.sessionId, String(req.params.testId));
      res.json({ success: true, data: { cancelled: true } });
    } catch {
      fail(res, 503, 'CREDENTIAL_TEST_UNAVAILABLE', 'Credential test unavailable.');
    }
  });

  /** Initialize or reuse an anonymous session for CSRF protection. */
  router.get('/csrf', (req, res) => {
    const existing = cookieValue(req);
    let session = existing ? workflows.sessions.read(existing) : null;
    if (!session) {
      const tabId = requestAuthTab(req)!;
      if (!authCookies.canIssue(req, workflows.sessions, tabId)) {
        fail(
          res,
          429,
          'AUTH_TAB_LIMIT',
          'Too many active ManatOS tabs. Sign out of an unused tab.',
        );
        return;
      }
      const issued = workflows.sessions.createAnonymous(undefined, tabId);
      session = workflows.sessions.read(issued.cookieValue);
      res.cookie(cookieName(req), issued.cookieValue, {
        ...cookieSettings(req),
        maxAge: Math.max(1, issued.expiresAt - Date.now()),
      });
    }
    // Old browser-wide cookies are never selected. Retire both historical paths.
    res.clearCookie(authCookies.prefix, cookieSettings(req));
    res.clearCookie(authCookies.prefix, { ...cookieSettings(req), path: '/_manatos/auth' });
    res.json({
      success: true,
      data: { csrfToken: session!.csrfToken },
    });
  });

  /** Read session state without triggering Sign In. */
  router.get('/session', async (req, res) => {
    const cookie = cookieValue(req);

    try {
      const result = await workflows.restore(cookie, req.query.view === 'session');

      // A late verification response must not clear a newly rotated cookie.
      // Invalid credentials are already rejected by the server-side session store.
      res.json({
        success: true,
        data:
          result.status === 'authenticated'
            ? {
                ...result,
                clientFeatures: {
                  allowAdminEmailVerification: config.allowAdminEmailVerification !== false,
                },
              }
            : result,
      });
    } catch (error) {
      if (error instanceof AuthApiFailure) {
        fail(res, error.status >= 500 ? 503 : error.status, error.code, error.userMessage);
      } else {
        fail(res, 503, 'API_UNAVAILABLE', 'Unable to check the current session.');
      }
    }
  });

  /** Existing API-owned provider help, through the same authenticated UI resource boundary. */
  router.get('/resources/provider-definitions', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const observe = createUiSurfaceResponseTrace(res.locals);
    try {
      const cookie = cookieValue(req);
      const restored = await workflows.restore(cookie, true);
      const session = cookie ? workflows.sessions.read(cookie) : null;
      if (restored.status !== 'authenticated' || !session?.apiAccessToken) {
        fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
        return;
      }
      observe.diagnosticsAllowed = restored.user.role === 'Admin';
      const data = await requestAuthenticatedProviderDefinitions(
        config.apiBaseUrl,
        session.apiAccessToken,
        observe,
        req.get('x-manatos-platform-id') || undefined,
      );
      res.json(uiSurfaceResponseEnvelope(res.locals, { success: true, data }));
    } catch (error) {
      if (error instanceof UiSysBOResourceFailure)
        fail(
          res,
          error.status,
          error.code === 'API_UNAVAILABLE' ? error.code : 'RESOURCE_UNAVAILABLE',
          error.message,
        );
      else if (error instanceof AuthApiFailure)
        fail(res, error.status >= 500 ? 503 : error.status, error.code, error.userMessage);
      else fail(res, 503, 'RESOURCE_UNAVAILABLE', 'Provider help unavailable.');
    }
  });

  /** Company-scoped presets use the same verified UI session and CSRF boundary. */
  router.post(
    '/resources/shared-favored-lists',
    express.json({ limit: '64kb', strict: true }),
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const observe = createUiSurfaceResponseTrace(res.locals);
      try {
        const data = await requestAuthenticatedSharedFavoredLists(
          config.apiBaseUrl,
          workflows,
          {
            cookie: cookieValue(req),
            originAllowed: checkUiRequestOrigin(req),
            csrf: req.get('x-manatos-csrf') ?? '',
            expectedUserId: req.get('x-manatos-expected-user-id'),
            platformId: req.get('x-manatos-platform-id'),
            body: req.body,
          },
          observe,
        );
        res.json(uiSurfaceResponseEnvelope(res.locals, { success: true, data }));
      } catch (error) {
        if (error instanceof UiSysBOResourceFailure)
          fail(
            res,
            error.status,
            error.code ?? 'RESOURCE_UNAVAILABLE',
            error.message,
            error.execution,
          );
        else if (error instanceof AuthApiFailure)
          fail(
            res,
            error.status >= 500 ? 503 : error.status,
            error.code,
            error.userMessage,
            'rejected-before-dispatch',
          );
        else fail(res, 503, 'RESOURCE_UNAVAILABLE', 'Shared Favored Lists unavailable.');
      }
    },
  );

  /** General Surface resource endpoint. Auth session and bearer token stay on this UI server. */
  router.get('/resources/list/:entityKey', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const observe = createUiSurfaceResponseTrace(res.locals);
    try {
      const cookie = cookieValue(req);
      const restored = await workflows.restore(cookie, true);
      const session = cookie ? workflows.sessions.read(cookie) : null;
      if (restored.status !== 'authenticated' || !session?.apiAccessToken) {
        fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
        return;
      }
      observe.diagnosticsAllowed = restored.user.role === 'Admin';
      const preferSaved = req.query['preferSavedPageSize'] === 'true';
      const previous = cookie ? workflows.sessions.pageSize(cookie) : null;
      const query =
        preferSaved && previous !== null ? { ...req.query, pageSize: String(previous) } : req.query;
      if (!resourceOwnerMatches(req, res, session.userId)) return;
      const data = await requestAuthenticatedSysBOList(
        config.apiBaseUrl,
        session.apiAccessToken,
        String(req.params.entityKey),
        query,
        observe,
        req.get('x-manatos-platform-id') || undefined,
      );
      // EJS0-compatible endurance: only an explicitly selected Rows size is saved.
      if (
        cookie &&
        req.query['rememberPageSize'] === 'true' &&
        String(data.paging.pageSize) === String(req.query['pageSize'] ?? '')
      )
        workflows.sessions.rememberPageSize(cookie, data.paging.pageSize);
      res.json(uiSurfaceResponseEnvelope(res.locals, { success: true, data }));
    } catch (error) {
      if (error instanceof UiSysBOResourceFailure)
        fail(
          res,
          error.status,
          error.code === 'API_UNAVAILABLE' ? error.code : 'RESOURCE_UNAVAILABLE',
          error.message,
        );
      else if (error instanceof AuthApiFailure)
        fail(res, error.status >= 500 ? 503 : error.status, error.code, error.userMessage);
      else fail(res, 503, 'RESOURCE_UNAVAILABLE', 'List resource unavailable.');
    }
  });

  /** Same-origin picture rendition. API bearer tokens never enter browser URLs. */
  router.get('/resources/picture/:entityKey/:recordId/:field', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const cookie = cookieValue(req);
      const restored = await workflows.restorePictureSession(cookie);
      const session = cookie ? workflows.sessions.read(cookie) : null;
      if (restored.status !== 'authenticated' || !session?.apiAccessToken) {
        fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
        return;
      }
      const resource = await requestAuthenticatedSysBOPicture(
        config.apiBaseUrl,
        session.apiAccessToken,
        String(req.params.entityKey),
        String(req.params.recordId),
        String(req.params.field),
        String(req.query.variant ?? 'original'),
        imageResourcePlatform(req.get('x-manatos-platform-id'), req.query.platformId),
      );
      res.type(resource.contentType);
      res.set('Cache-Control', 'private, max-age=300');
      res.set('X-ManatOS-Image-Variant', resource.actualVariant);
      res.send(resource.bytes);
    } catch (error) {
      const failure = uiPictureResourceFailure(error);
      if (failure.retryAfterSeconds) res.set('Retry-After', String(failure.retryAfterSeconds));
      fail(res, failure.status, failure.code, failure.message);
    }
  });

  /** Authorized picture-collection item, using the existing authenticated API resource contract. */
  router.get('/resources/pictures/:entityKey/:recordId/:field/:pictureId', async (req, res) => {
    res.set('Cache-Control', 'private, max-age=300');
    try {
      const cookie = cookieValue(req);
      const restored = await workflows.restorePictureSession(cookie);
      const session = cookie ? workflows.sessions.read(cookie) : null;
      if (restored.status !== 'authenticated' || !session?.apiAccessToken) {
        fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
        return;
      }
      const resource = await requestAuthenticatedSysBOPictureItem(
        config.apiBaseUrl,
        session.apiAccessToken,
        String(req.params.entityKey),
        String(req.params.recordId),
        String(req.params.field),
        String(req.params.pictureId),
        imageResourcePlatform(req.get('x-manatos-platform-id'), req.query.platformId),
      );
      res.type(resource.contentType);
      res.send(resource.bytes);
    } catch (error) {
      const failure = uiPictureResourceFailure(error);
      if (failure.retryAfterSeconds) res.set('Retry-After', String(failure.retryAfterSeconds));
      fail(res, failure.status, failure.code, failure.message);
    }
  });

  /** Authenticated Entry creation uses the same session, CSRF and API policy as other commands. */
  router.get('/resources/entry-draft/:entityKey', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const observe = createUiSurfaceResponseTrace(res.locals);
    try {
      const cookie = cookieValue(req);
      const restored = await workflows.restore(cookie, true);
      const session = cookie ? workflows.sessions.read(cookie) : null;
      if (restored.status !== 'authenticated' || !session?.apiAccessToken) {
        fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
        return;
      }
      observe.diagnosticsAllowed = restored.user.role === 'Admin';
      if (!resourceOwnerMatches(req, res, session.userId)) return;
      const data = await requestAuthenticatedSysBOEntryDraft(
        config.apiBaseUrl,
        session.apiAccessToken,
        String(req.params.entityKey),
        observe,
        req.get('x-manatos-platform-id') || undefined,
      );
      res.json(uiSurfaceResponseEnvelope(res.locals, { success: true, data }));
    } catch (error) {
      if (error instanceof UiSysBOResourceFailure)
        fail(
          res,
          error.status,
          error.code === 'API_UNAVAILABLE' ? error.code : 'RESOURCE_UNAVAILABLE',
          error.message,
        );
      else if (error instanceof AuthApiFailure)
        fail(res, error.status >= 500 ? 503 : error.status, error.code, error.userMessage);
      else fail(res, 503, 'RESOURCE_UNAVAILABLE', 'Draft unavailable.');
    }
  });
  router.post('/resources/entry-save/:entityKey', parseSaveJson, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!checkUiRequestOrigin(req)) {
      fail(
        res,
        403,
        'ORIGIN_REQUIRED',
        'Request origin is not allowed.',
        'rejected-before-dispatch',
      );
      return;
    }
    const cookie = cookieValue(req);
    const session = cookie ? workflows.sessions.read(cookie) : null;
    if (!session) {
      fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
      return;
    }
    if (!sameToken(req.get('x-manatos-csrf') ?? '', session.csrfToken)) {
      fail(
        res,
        403,
        'CSRF_INVALID',
        'Your session has changed. Please retry.',
        'rejected-before-dispatch',
      );
      return;
    }
    const observe = createUiSurfaceResponseTrace(res.locals);
    try {
      const restored = await workflows.restore(cookie, true);
      const active = cookie ? workflows.sessions.read(cookie) : null;
      if (restored.status !== 'authenticated' || !active?.apiAccessToken) {
        fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
        return;
      }
      observe.diagnosticsAllowed = restored.user.role === 'Admin';
      if (!resourceOwnerMatches(req, res, active.userId, 'SAVE_OWNER_CHANGED')) return;
      const data = await requestAuthenticatedSysBOEntrySave(
        config.apiBaseUrl,
        active.apiAccessToken,
        String(req.params.entityKey),
        req.body,
        observe,
        req.get('x-manatos-platform-id') || undefined,
        createProtectedRecordSavingAuthority(credentialTests, active.id, config.internalApiKey),
        emailOriginFor(req) ?? '',
      );
      res.json(uiSurfaceResponseEnvelope(res.locals, { success: true, data }));
    } catch (error) {
      if (error instanceof UiSysBOResourceFailure)
        fail(
          res,
          error.status,
          error.code ?? 'SAVE_FAILED',
          error.message,
          error.execution,
          error.deletionConfirmation,
        );
      else if (error instanceof AuthApiFailure)
        fail(
          res,
          error.status >= 500 ? 503 : error.status,
          error.code,
          error.userMessage,
          'rejected-before-dispatch',
        );
      else
        fail(
          res,
          503,
          'SAVE_FAILED',
          'Save outcome uncertain. Check the server record before retrying.',
        );
    }
  });

  /** Generic Entry command/Delete resource, using the existing authenticated host boundary. */
  router.post(
    '/resources/entry-action/:entityKey/:recordId',
    express.json({ limit: '4kb', strict: true }),
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!checkUiRequestOrigin(req)) {
        fail(
          res,
          403,
          'ORIGIN_REQUIRED',
          'Request origin is not allowed.',
          'rejected-before-dispatch',
        );
        return;
      }
      const cookie = cookieValue(req);
      const session = cookie ? workflows.sessions.read(cookie) : null;
      if (!session) {
        fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
        return;
      }
      if (!sameToken(req.get('x-manatos-csrf') ?? '', session.csrfToken)) {
        fail(
          res,
          403,
          'CSRF_INVALID',
          'Your session has changed. Please retry.',
          'rejected-before-dispatch',
        );
        return;
      }
      const observe = createUiSurfaceResponseTrace(res.locals);
      try {
        const restored = await workflows.restore(cookie, true);
        const active = cookie ? workflows.sessions.read(cookie) : null;
        if (
          restored.status !== 'authenticated' ||
          !active?.apiAccessToken ||
          active.id !== session.id
        ) {
          fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
          return;
        }
        observe.diagnosticsAllowed = restored.user.role === 'Admin';
        if (!active.userId || !req.get('x-manatos-expected-user-id')) {
          fail(
            res,
            403,
            'ENTRY_OWNER_CHANGED',
            'Entry action owner is required.',
            'rejected-before-dispatch',
          );
          return;
        }
        if (!resourceOwnerMatches(req, res, active.userId)) return;
        const data = await requestAuthenticatedSysBOEntryAction(
          config.apiBaseUrl,
          active.apiAccessToken,
          String(req.params.entityKey),
          String(req.params.recordId),
          req.body,
          {
            userId: active.userId,
            role: restored.user.role,
            allowAdminEmailVerification: config.allowAdminEmailVerification !== false,
            isCurrent: () => !!cookie && workflows.sessions.read(cookie)?.id === active.id,
          },
          observe,
          req.get('x-manatos-platform-id') || undefined,
        );
        res.json(uiSurfaceResponseEnvelope(res.locals, { success: true, data }));
      } catch (error) {
        if (error instanceof UiSysBOResourceFailure)
          fail(
            res,
            error.status,
            error.code ?? 'ENTRY_ACTION_FAILED',
            error.message,
            error.execution,
          );
        else if (error instanceof AuthApiFailure)
          fail(
            res,
            error.status >= 500 ? 503 : error.status,
            error.code,
            error.userMessage,
            'rejected-before-dispatch',
          );
        else fail(res, 503, 'ENTRY_ACTION_FAILED', 'Entry action outcome unavailable.', 'unknown');
      }
    },
  );

  /** Per-GUID reference eligibility; no browser-provided permission flags are trusted. */
  router.post(
    '/resources/reference-choice',
    express.json({ limit: '4kb', strict: true }),
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!checkUiRequestOrigin(req)) {
        fail(res, 403, 'ORIGIN_REQUIRED', 'Request origin is not allowed.');
        return;
      }
      const cookie = cookieValue(req);
      const session = cookie ? workflows.sessions.read(cookie) : null;
      if (!session || !sameToken(req.get('x-manatos-csrf') ?? '', session.csrfToken)) {
        fail(res, 403, 'CSRF_INVALID', 'Your session has changed. Please retry.');
        return;
      }
      const observe = createUiSurfaceResponseTrace(res.locals);
      try {
        const restored = await workflows.restore(cookie, true);
        const active = cookie ? workflows.sessions.read(cookie) : null;
        if (restored.status !== 'authenticated' || !active?.apiAccessToken) {
          fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
          return;
        }
        observe.diagnosticsAllowed = restored.user.role === 'Admin';
        if (!resourceOwnerMatches(req, res, active.userId)) return;
        const data = await requestAuthenticatedSysBOReferenceChoice(
          config.apiBaseUrl,
          active.apiAccessToken,
          req.body,
          observe,
          req.get('x-manatos-platform-id') || undefined,
        );
        res.json(uiSurfaceResponseEnvelope(res.locals, { success: true, data }));
      } catch (error) {
        if (error instanceof UiSysBOResourceFailure)
          fail(res, error.status, 'REFERENCE_UNAVAILABLE', error.message);
        else if (error instanceof AuthApiFailure)
          fail(res, error.status >= 500 ? 503 : error.status, error.code, error.userMessage);
        else fail(res, 503, 'REFERENCE_UNAVAILABLE', 'Reference unavailable.');
      }
    },
  );

  /** Authenticated read of a metadata-declared Organization. */
  router.get('/resources/organization/:entityKey/:recordId/:tabId', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const observe = createUiSurfaceResponseTrace(res.locals);
    try {
      const cookie = cookieValue(req);
      const restored = await workflows.restore(cookie, true);
      const session = cookie ? workflows.sessions.read(cookie) : null;
      if (restored.status !== 'authenticated' || !session?.apiAccessToken) {
        fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
        return;
      }
      observe.diagnosticsAllowed = restored.user.role === 'Admin';
      if (!resourceOwnerMatches(req, res, session.userId)) return;
      const data = await requestAuthenticatedOrganization(
        config.apiBaseUrl,
        session.apiAccessToken,
        String(req.params.entityKey),
        String(req.params.recordId),
        String(req.params.tabId),
        typeof req.query.view === 'string' ? req.query.view : '',
        observe,
        req.get('x-manatos-platform-id') || undefined,
      );
      res.json(uiSurfaceResponseEnvelope(res.locals, { success: true, data }));
    } catch (error) {
      if (error instanceof UiSysBOResourceFailure)
        fail(
          res,
          error.status,
          error.code === 'API_UNAVAILABLE' ? error.code : 'RESOURCE_UNAVAILABLE',
          error.message,
        );
      else if (error instanceof AuthApiFailure)
        fail(res, error.status >= 500 ? 503 : error.status, error.code, error.userMessage);
      else fail(res, 503, 'RESOURCE_UNAVAILABLE', 'Organization unavailable.');
    }
  });

  /** Authenticated continuation for one metadata-declared related collection. */
  router.get('/resources/related/:entityKey/:recordId/:collectionKey', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const observe = createUiSurfaceResponseTrace(res.locals);
    try {
      const cookie = cookieValue(req);
      const restored = await workflows.restore(cookie, true);
      const session = cookie ? workflows.sessions.read(cookie) : null;
      if (restored.status !== 'authenticated' || !session?.apiAccessToken) {
        fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
        return;
      }
      observe.diagnosticsAllowed = restored.user.role === 'Admin';
      if (!resourceOwnerMatches(req, res, session.userId)) return;
      const data = await requestAuthenticatedRelatedCollection(
        config.apiBaseUrl,
        session.apiAccessToken,
        String(req.params.entityKey),
        String(req.params.recordId),
        String(req.params.collectionKey),
        observe,
        req.get('x-manatos-platform-id') || undefined,
      );
      res.json(uiSurfaceResponseEnvelope(res.locals, { success: true, data }));
    } catch (error) {
      if (error instanceof UiSysBOResourceFailure)
        fail(
          res,
          error.status,
          error.code === 'API_UNAVAILABLE' ? error.code : 'RESOURCE_UNAVAILABLE',
          error.message,
        );
      else if (error instanceof AuthApiFailure)
        fail(res, error.status >= 500 ? 503 : error.status, error.code, error.userMessage);
      else fail(res, 503, 'RESOURCE_UNAVAILABLE', 'Related collection unavailable.');
    }
  });

  /** Entry uses the same secure, authenticated UI host resource boundary as List. */
  router.get('/resources/entry/:entityKey/:recordId', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const observe = createUiSurfaceResponseTrace(res.locals);
    try {
      const cookie = cookieValue(req);
      const restored = await workflows.restore(cookie, true);
      const session = cookie ? workflows.sessions.read(cookie) : null;
      if (restored.status !== 'authenticated' || !session?.apiAccessToken) {
        fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
        return;
      }
      observe.diagnosticsAllowed = restored.user.role === 'Admin';
      if (!resourceOwnerMatches(req, res, session.userId)) return;
      const data = await requestAuthenticatedSysBOEntry(
        config.apiBaseUrl,
        session.apiAccessToken,
        String(req.params.entityKey),
        String(req.params.recordId),
        observe,
        typeof req.query.includeRelated === 'string' && req.query.includeRelated
          ? req.query.includeRelated === 'all'
            ? 'all'
            : req.query.includeRelated.split(',').filter(Boolean)
          : undefined,
        req.get('x-manatos-platform-id') || undefined,
      );
      res.json(uiSurfaceResponseEnvelope(res.locals, { success: true, data }));
    } catch (error) {
      if (error instanceof UiSysBOResourceFailure)
        fail(
          res,
          error.status,
          error.code === 'API_UNAVAILABLE' ? error.code : 'RESOURCE_UNAVAILABLE',
          error.message,
        );
      else if (error instanceof AuthApiFailure)
        fail(res, error.status >= 500 ? 503 : error.status, error.code, error.userMessage);
      else fail(res, 503, 'RESOURCE_UNAVAILABLE', 'Entry resource unavailable.');
    }
  });

  /** Read-only calculation delegation: same session, CSRF and API authorization boundary. */
  router.post(
    '/resources/expression-function',
    express.json({ limit: '4kb', strict: true }),
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!checkUiRequestOrigin(req)) {
        fail(res, 403, 'ORIGIN_REQUIRED', 'Request origin is not allowed.');
        return;
      }
      const cookie = cookieValue(req);
      const session = cookie ? workflows.sessions.read(cookie) : null;
      if (!session || !sameToken(req.get('x-manatos-csrf') ?? '', session.csrfToken)) {
        fail(res, 403, 'CSRF_INVALID', 'Your session has changed. Please retry.');
        return;
      }
      const observe = createUiSurfaceResponseTrace(res.locals);
      try {
        const restored = await workflows.restore(cookie, true);
        const active = cookie ? workflows.sessions.read(cookie) : null;
        if (restored.status !== 'authenticated' || !active?.apiAccessToken) {
          fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
          return;
        }
        observe.diagnosticsAllowed = restored.user.role === 'Admin';
        const data = await requestAuthenticatedExpressionFunction(
          config.apiBaseUrl,
          active.apiAccessToken,
          req.body,
          observe,
          req.get('x-manatos-platform-id') || undefined,
        );
        res.json(uiSurfaceResponseEnvelope(res.locals, { success: true, data }));
      } catch (error) {
        if (error instanceof UiSysBOResourceFailure)
          fail(
            res,
            error.status,
            error.code === 'API_UNAVAILABLE' ? error.code : 'RESOURCE_UNAVAILABLE',
            error.message,
          );
        else if (error instanceof AuthApiFailure)
          fail(res, error.status >= 500 ? 503 : error.status, error.code, error.userMessage);
        else fail(res, 503, 'RESOURCE_UNAVAILABLE', 'Expression capability unavailable.');
      }
    },
  );

  /** Read-only batched related entries; credentials never leave the UI host. */
  router.post(
    '/resources/references',
    express.json({ limit: '24kb', strict: true }),
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const observe = createUiSurfaceResponseTrace(res.locals);

      try {
        const cookie = cookieValue(req);
        const restored = await workflows.restore(cookie, true);
        const session = cookie ? workflows.sessions.read(cookie) : null;
        if (restored.status !== 'authenticated' || !session?.apiAccessToken) {
          fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
          return;
        }
        observe.diagnosticsAllowed = restored.user.role === 'Admin';
        if (!resourceOwnerMatches(req, res, session.userId)) return;
        const data = await requestAuthenticatedSysBOReferences(
          config.apiBaseUrl,
          session.apiAccessToken,
          req.body,
          observe,
          req.get('x-manatos-platform-id') || undefined,
        );
        res.json(uiSurfaceResponseEnvelope(res.locals, { success: true, data }));
      } catch (error) {
        if (error instanceof UiSysBOResourceFailure)
          fail(
            res,
            error.status,
            error.code === 'API_UNAVAILABLE' ? error.code : 'RESOURCE_UNAVAILABLE',
            error.message,
          );
        else if (error instanceof AuthApiFailure)
          fail(res, error.status >= 500 ? 503 : error.status, error.code, error.userMessage);
        else fail(res, 503, 'RESOURCE_UNAVAILABLE', 'Related records unavailable.');
      }
    },
  );

  /** Same-origin profile image, scoped to the session's own user. */
  router.get('/photo', async (req, res) => {
    try {
      const cookie = cookieValue(req);
      const restored = await workflows.restorePictureSession(cookie);
      const session = cookie ? workflows.sessions.read(cookie) : null;
      if (restored.status !== 'authenticated' || !session?.apiAccessToken) {
        res.sendStatus(401);
        return;
      }
      const picture = await api.userPhoto(
        session.apiAccessToken,
        restored.user.id,
        imageResourcePlatform(req.get('x-manatos-platform-id'), req.query.platformId),
      );
      if (!picture) {
        res.sendStatus(404);
        return;
      }
      res.set('Cache-Control', 'private, no-store');
      res.type(picture.contentType).send(picture.bytes);
    } catch (error) {
      const failure = uiPictureResourceFailure(error);
      if (failure.retryAfterSeconds) res.set('Retry-After', String(failure.retryAfterSeconds));
      res.sendStatus(failure.status);
    }
  });

  /** Protect state-changing Auth operations. */
  const requireCsrf: RequestHandler = (req, res, next) => {
    if (!checkUiRequestOrigin(req)) {
      fail(res, 403, 'ORIGIN_REQUIRED', 'Request origin is not allowed.');
      return;
    }

    const session = workflows.sessions.read(cookieValue(req) ?? '');

    if (!session || !sameToken(req.get('x-manatos-csrf') ?? '', session.csrfToken)) {
      fail(res, 403, 'CSRF_INVALID', 'Your session has changed. Please retry.');
      return;
    }

    next();
  };

  router.post(
    '/signin',
    requireCsrf,
    express.json({ limit: '8kb', strict: true }),

    /**
     * Count every accepted CSRF-validated Sign In request.
     *
     * This is a separate UI-host limit. The public API remains
     * authoritative for requests made directly to the API.
     */
    (req, res, next) => {
      const decision = loginLimits.record(ipKey(req), AUTH_RATE_LIMITS.loginByIp);

      if (!decision.allowed) {
        rejectLimit(res, decision);
        return;
      }

      next();
    },

    async (req, res) => {
      const identity = typeof req.body?.identity === 'string' ? req.body.identity.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!identity || !password || identity.length > 320 || password.length > 4096) {
        fail(res, 400, 'INVALID_CREDENTIALS', 'Enter your user name/email and password.');
        return;
      }

      /**
       * An identity blocked by repeated bad passwords must not
       * reach another API credential-verification attempt.
       */
      const key = failureKey(req, identity);

      /**
       * Reserve a slot BEFORE awaiting the remote API.
       *
       * Multiple browser tabs and windows share these server-side counters.
       * Parallel requests cannot bypass the five-failure allowance.
       */
      const reservation = loginLimits.reserve(key, AUTH_RATE_LIMITS.loginFailures);

      if (!reservation.decision.allowed) {
        rejectLimit(res, reservation.decision);
        return;
      }

      try {
        const result = await workflows.signIn(
          cookieValue(req),
          identity,
          password,
          clientIp(req),
          requestAuthTab(req),
        );

        reservation.finish('release');

        // Successful Sign In clears completed failures.
        loginLimits.clear(key);

        res.cookie(cookieName(req), result.issued.cookieValue, {
          ...cookieSettings(req),
          maxAge: Math.max(1, result.issued.expiresAt - Date.now()),
        });

        res.json({
          success: true,
          data: {
            user: result.user,
            csrfToken: result.csrfToken,
          },
        });
      } catch (error) {
        /**
         * Complete the reservation on every failure path.
         *
         * 401 INVALID_CREDENTIALS: commit a failed attempt.
         * API timeout, unavailable server, 429 or other errors: release it.
         */
        reservation.finish(
          error instanceof AuthApiFailure &&
            error.status === 401 &&
            error.code === 'INVALID_CREDENTIALS'
            ? 'failure'
            : 'release',
        );

        if (error instanceof AuthApiFailure) {
          /**
           * If the public API is already rate-limiting this request,
           * forward its Retry-After value to the browser.
           */
          if (error.status === 429 && error.retryAfterSeconds) {
            res.set('Retry-After', String(error.retryAfterSeconds));
          }

          fail(res, error.status >= 500 ? 503 : error.status, error.code, error.userMessage);
        } else {
          fail(res, 503, 'AUTH_UNAVAILABLE', 'Unable to complete Sign In.');
        }
      }
    },
  );

  /** Email registration follows EJS0: create Guest, send one-use verification link, no session yet. */
  router.post(
    '/register/email',
    requireCsrf,
    express.json({ limit: '8kb', strict: true }),
    async (req, res) => {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const confirmation = typeof req.body?.confirmation === 'string' ? req.body.confirmation : '';
      if (
        name.length < 2 ||
        name.length > 128 ||
        email.length > 320 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        password.length < 9 ||
        password.length > 4096 ||
        !/[A-Za-z]/.test(password) ||
        !/[0-9]/.test(password) ||
        !/[^A-Za-z0-9]/.test(password) ||
        password !== confirmation
      ) {
        fail(res, 400, 'INVALID_REGISTRATION', 'Check the registration fields and try again.');
        return;
      }
      const emailOrigin = emailOriginFor(req);
      if (!emailOrigin || !config.internalApiKey) {
        fail(
          res,
          503,
          'REGISTRATION_NOT_CONFIGURED',
          'Email registration is not configured. Contact your ManatOS administrator.',
        );
        return;
      }
      const decision = loginLimits.record(
        'ejs1:register:ip:' + clientIp(req),
        AUTH_RATE_LIMITS.registration,
      );
      if (!decision.allowed) {
        rejectLimit(res, decision);
        return;
      }
      try {
        const user = await api.registerGuest(name, email, password, clientIp(req));
        let emailSent = true;
        try {
          if (typeof user.email !== 'string' || !user.email)
            throw new Error('Missing registered email.');
          const token = verificationTokens.issue(user.id, 'verify-email', user.email);
          await api.sendRegistrationEmail(
            user.id,
            emailOrigin + '/_manatos/auth/verify-email?token=' + encodeURIComponent(token),
            user.email,
          );
        } catch {
          // Account creation succeeded: never encourage duplicate creation on SMTP failure.
          emailSent = false;
        }
        res.status(201).json({ success: true, data: { created: true, emailSent } });
      } catch (error) {
        if (error instanceof AuthApiFailure) {
          if (error.status === 429 && error.retryAfterSeconds)
            res.set('Retry-After', String(error.retryAfterSeconds));
          fail(res, error.status >= 500 ? 503 : error.status, error.code, error.userMessage);
        } else
          fail(res, 503, 'REGISTRATION_UNAVAILABLE', 'Registration is temporarily unavailable.');
      }
    },
  );

  /** Single-use emailed verification: mark authoritative API account, then establish normal UI session. */
  router.get('/verify-email', async (req, res) => {
    res.set('Referrer-Policy', 'no-referrer');
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    const verified = verificationTokens.reserve(token, 'verify-email');
    if (verified.status === 'already-verified') {
      res.redirect(303, '/?emailVerified=already');
      return;
    }
    if (verified.status !== 'valid') {
      res.redirect(303, '/?emailVerified=invalid');
      return;
    }
    let committed = false;
    try {
      if (!verified.email) throw new Error('Missing verification address.');
      const account = await api.markEmailVerified(verified.userId, verified.email);
      verified.finish(true);
      committed = true;
      if (account.id !== verified.userId || account.email !== verified.email)
        throw new Error('Verification identity mismatch.');
      if (!authCookies.canIssue(req, workflows.sessions)) {
        res.redirect(303, '/?emailVerified=verified');
        return;
      }
      const login = await api.trustedSession(verified.userId);
      if (login.user.id !== verified.userId || login.user.email !== verified.email)
        throw new Error('Account identity mismatch.');
      const handoff = createEmailAuthTab();
      const issued = workflows.establishExternal(null, login, null, handoff.tabId);
      res.cookie(authCookies.name(handoff.tabId), issued.cookieValue, {
        ...cookieSettings(req),
        maxAge: Math.max(1, issued.expiresAt - Date.now()),
      });
      res.set(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'nonce-" +
          handoff.nonce +
          "'; base-uri 'none'; frame-ancestors 'none'",
      );
      res.type('html').send(handoff.html);
    } catch (error) {
      // A stale delivery address is a definitive rejection. Transient errors
      // release the reservation. A session failure cannot undo verification.
      const invalid = error instanceof AuthApiFailure && error.code === 'INVALID_CREDENTIALS';
      verified.finish(invalid);
      res.redirect(
        303,
        committed
          ? '/?emailVerified=already'
          : invalid
            ? '/?emailVerified=invalid'
            : '/?emailVerified=failed',
      );
    }
  });

  /** Recovery is anonymous, CSRF-bound, and its tokens remain API-authoritative. */
  router.post(
    '/password-recovery/request',
    requireCsrf,
    express.json({ limit: '8kb', strict: true }),
    async (req, res) => {
      const identity = typeof req.body?.identity === 'string' ? req.body.identity.trim() : '';
      if (!identity || identity.length > 320) {
        fail(res, 400, 'INVALID_RECOVERY_REQUEST', 'Enter your email address or user name.');
        return;
      }
      const emailOrigin = emailOriginFor(req);
      if (!emailOrigin || !config.internalApiKey) {
        fail(
          res,
          503,
          'RECOVERY_NOT_CONFIGURED',
          'Password recovery is not configured. Contact your ManatOS administrator.',
        );
        return;
      }
      const decision = loginLimits.record(
        'ejs1:recover:ip:' + clientIp(req),
        AUTH_RATE_LIMITS.registration,
      );
      if (!decision.allowed) {
        rejectLimit(res, decision);
        return;
      }
      // The API deliberately hides account existence and per-account delivery results.
      // Host authentication and transport failures are independent of account existence.
      try {
        await api.requestPasswordRecovery(identity, emailOrigin);
      } catch (error) {
        if (error instanceof AuthApiFailure && (error.status === 401 || error.status === 403)) {
          fail(
            res,
            503,
            'RECOVERY_NOT_CONFIGURED',
            'Password recovery is not configured. Contact your ManatOS administrator.',
          );
        } else if (error instanceof AuthApiFailure && error.status === 429) {
          if (error.retryAfterSeconds) res.set('Retry-After', String(error.retryAfterSeconds));
          fail(res, 429, error.code, error.userMessage);
        } else {
          fail(res, 503, 'RECOVERY_UNAVAILABLE', 'Recovery service is unavailable.');
        }
        return;
      }
      res.json({ success: true, data: { requested: true } });
    },
  );

  router.post(
    '/password-recovery/inspect',
    requireCsrf,
    express.json({ limit: '8kb', strict: true }),
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      try {
        const token = typeof req.body?.token === 'string' ? req.body.token : '';
        const result = await api.inspectPasswordRecovery(token);
        res.json({ success: true, data: result });
      } catch {
        fail(res, 503, 'RECOVERY_UNAVAILABLE', 'Recovery service is unavailable.');
      }
    },
  );

  router.post(
    '/password-recovery/complete',
    requireCsrf,
    express.json({ limit: '8kb', strict: true }),
    async (req, res) => {
      const token = typeof req.body?.token === 'string' ? req.body.token : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!token || !password || password.length > 4096) {
        fail(res, 400, 'INVALID_RECOVERY_REQUEST', 'Enter the new password.');
        return;
      }
      const decision = loginLimits.record(
        'ejs1:recover-complete:' + clientIp(req),
        AUTH_RATE_LIMITS.loginByIp,
      );
      if (!decision.allowed) {
        rejectLimit(res, decision);
        return;
      }
      try {
        await api.completePasswordRecovery(token, password);
        res.json({ success: true, data: { changed: true } });
      } catch (error) {
        if (error instanceof AuthApiFailure) {
          fail(res, error.status >= 500 ? 503 : error.status, error.code, error.userMessage);
        } else fail(res, 503, 'RECOVERY_UNAVAILABLE', 'Recovery service is unavailable.');
      }
    },
  );

  /** CSRF-checked authenticated password change via the UI host's own API token. */
  router.post(
    '/password/change',
    requireCsrf,
    express.json({ limit: '8kb', strict: true }),
    async (req, res) => {
      const currentPassword =
        typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : undefined;
      const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
      if (!newPassword || newPassword.length > 4096 || (currentPassword?.length ?? 0) > 4096) {
        fail(res, 400, 'INVALID_PASSWORD', 'Enter a valid new password.');
        return;
      }
      const cookie = cookieValue(req);
      const session = cookie ? workflows.sessions.read(cookie) : null;
      if (!cookie || !session?.apiAccessToken) {
        fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
        return;
      }
      const decision = loginLimits.record(
        'ejs1:password:change:' + clientIp(req),
        AUTH_RATE_LIMITS.loginByIp,
      );
      if (!decision.allowed) {
        rejectLimit(res, decision);
        return;
      }
      try {
        const restored = await workflows.restore(cookie, true);
        if (restored.status !== 'authenticated') {
          fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
          return;
        }
        // Restoration may refresh the server-side session; use its current token.
        const activeSession = workflows.sessions.read(cookie);
        if (!activeSession?.apiAccessToken) {
          fail(res, 401, 'SESSION_EXPIRED', 'Please sign in again.', 'rejected-before-dispatch');
          return;
        }
        await api.changePassword(activeSession.apiAccessToken, currentPassword, newPassword);
        res.json({ success: true, data: { changed: true } });
      } catch (error) {
        if (error instanceof AuthApiFailure) {
          if (error.status === 429 && error.retryAfterSeconds)
            res.set('Retry-After', String(error.retryAfterSeconds));
          fail(res, error.status >= 500 ? 503 : error.status, error.code, error.userMessage);
        } else {
          fail(res, 503, 'AUTH_UNAVAILABLE', 'Could not change the password.');
        }
      }
    },
  );

  router.post('/signout', requireCsrf, async (req, res) => {
    // Revoke transient credential-test secrets along with the owning UI session.
    const cookie = cookieValue(req);
    const sessionId = cookie ? workflows.sessions.read(cookie)?.id : null;
    try {
      await workflows.signOut(cookie);
    } finally {
      if (sessionId) credentialTests.revokeSession(sessionId);
      clear(req, res);
    }

    res.json({
      success: true,
      data: { status: 'anonymous' },
    });
  });

  return router;
}
