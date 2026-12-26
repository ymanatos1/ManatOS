import { uiAuthTabReady, uiAuthTabUrl } from './auth-tab.js';
import {
  fetchUiTransport,
  UI_BROWSER_REQUEST_TIMEOUT_MS,
  withUiRequestDeadline,
  UiTransportFailure,
  type UiTransportExchange,
} from '../api/transport-failure.js';
import { uiBrowserUuid } from './browser-uuid.js';
import { isUiSessionExpiration } from '../authorization/ui-authorization.js';
import {
  MANATOS_COMPANY,
  isExternalProviderKey,
  authorizedPlatformIds,
  resolveAuthorizedPlatformId,
  type RuntimeUserIdentity,
  type ManatOSUserPermissionsContext,
  type PasswordRecoveryInspection,
  type UiAuthenticationMethod,
} from '@manatos/shared/modern';
import { uiBrowserHostHeaders } from './ui-platform-request.js';
import type { Ctx2ApplicationState } from '../runtime/ctx2-application-state.js';

export type UiBrowserSessionStatus =
  'anonymous' | 'restoring' | 'authenticated' | 'interrupted' | 'unverified' | 'signing-out';

export type UiBrowserAuthSession =
  | Readonly<{ status: 'anonymous' }>
  | Readonly<{
      status: 'authenticated';
      user: RuntimeUserIdentity &
        Readonly<Record<string, unknown>> & { readonly permissions: ManatOSUserPermissionsContext };
      clientFeatures?: Readonly<Record<string, boolean>>;
      authMethod: UiAuthenticationMethod | null;
      expiresAt: number;
    }>;

export type UiBrowserSessionIdentity =
  | Extract<UiBrowserAuthSession, { status: 'anonymous' }>
  | (Omit<Extract<UiBrowserAuthSession, { status: 'authenticated' }>, 'user'> & {
      readonly user: RuntimeUserIdentity;
    });

export class UiBrowserAuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'UiBrowserAuthError';
  }
}

/**
 * Browser-side authentication protocol.
 *
 * API credentials and browser sessions belong to the UI server.
 * This client never reads cookies or stores authentication tokens.
 */
type AuthenticatedBrowserSession = Extract<UiBrowserAuthSession, { status: 'authenticated' }>;

function invalidAuthResponse(): UiBrowserAuthError {
  return new UiBrowserAuthError('INVALID_RESPONSE', 'Unexpected authentication response.', 502);
}

/** A malformed successful reply is not evidence that the owner's session expired. */
function assertBrowserSessionIdentity(
  session: unknown,
): asserts session is UiBrowserSessionIdentity {
  const value = session as
    | Partial<AuthenticatedBrowserSession>
    | Extract<UiBrowserSessionIdentity, { status: 'anonymous' }>
    | null;
  if (value?.status === 'anonymous') return;
  const user = value?.user;
  const method = value?.authMethod;
  if (
    value?.status !== 'authenticated' ||
    typeof user?.id !== 'string' ||
    !user.id ||
    typeof user.name !== 'string' ||
    typeof user.role !== 'string' ||
    !user.role ||
    !(
      method === null ||
      method === 'password' ||
      (typeof method === 'string' && isExternalProviderKey(method))
    ) ||
    !isUiSessionExpiration(value.expiresAt)
  )
    throw invalidAuthResponse();
}

function matchesBrowserSession<T extends UiBrowserSessionIdentity>(
  session: T,
  user: RuntimeUserIdentity,
  method: UiAuthenticationMethod | null,
): session is T & { readonly status: 'authenticated' } {
  assertBrowserSessionIdentity(session);
  return (
    session.status === 'authenticated' &&
    session.user.id === user.id &&
    session.authMethod === method
  );
}

/** Expiry is an absolute host timestamp, not a local grant or grace period. */
export function isUiBrowserSessionFresh(expiresAt: unknown): boolean {
  return isUiSessionExpiration(expiresAt) && expiresAt > Date.now();
}

export function assertUiBrowserSessionFresh(session: AuthenticatedBrowserSession): void {
  assertBrowserSessionIdentity(session);
  if (!isUiBrowserSessionFresh(session.expiresAt)) {
    throw new UiBrowserAuthError('SESSION_EXPIRED', 'The authentication session has expired.', 401);
  }
}

export interface UiPlatformAuthorization {
  readonly session: AuthenticatedBrowserSession;
  readonly platformId: string | null;
}

/** Resolve platform selection from API facts, never from a browser-side role matrix. */
export async function loadUiPlatformAuthorization(
  auth: Pick<UiBrowserAuthClient, 'session'>,
  user: RuntimeUserIdentity,
  method: UiAuthenticationMethod | null,
  preferredPlatformId: string | null | undefined,
  checkedSession?: UiBrowserAuthSession,
): Promise<UiPlatformAuthorization> {
  const session = checkedSession ?? (await auth.session());
  if (!matchesBrowserSession(session, user, method)) {
    throw new UiBrowserAuthError('SESSION_EXPIRED', 'The authentication session has changed.', 401);
  }
  assertUiBrowserSessionFresh(session);
  const permissions = session.user.permissions;
  if (permissions?.userRole !== session.user.role || !permissions.platforms?.common) {
    throw new Error('Invalid session permission projection.');
  }
  const allowed = authorizedPlatformIds(
    MANATOS_COMPANY,
    (id) => permissions.platforms[id]?.capabilities.platformAccess === true,
  );
  const platformId = resolveAuthorizedPlatformId(allowed, preferredPlatformId);
  return { session, platformId };
}

/** Verify and commit within the same continuation, without creating another session owner. */
export async function verifyUiReSignIn(options: {
  auth: Pick<UiBrowserAuthClient, 'session'>;
  state: Pick<Ctx2ApplicationState, 'currentPlatformId' | 'nativeRoot'>;
  owner: RuntimeUserIdentity;
  method: UiAuthenticationMethod | null;
  lifecycle: () => {
    generation: number;
    status: UiBrowserSessionStatus;
    logoutPending: boolean;
    connectivityVerified: boolean;
  };
  isCurrent: () => boolean;
  commit: (authorization: UiPlatformAuthorization) => void;
  checkedSession: UiBrowserAuthSession | undefined;
  /** Existing-session recovery is allowed only for a suspended, not expired, owner. */
  expectedStatus?: 'unverified' | 'interrupted' | 'restoring';
}): Promise<void> {
  const { auth, state, owner, method, lifecycle, isCurrent, commit, checkedSession } = options;
  const { generation } = lifecycle();
  const authorizationGeneration = state.nativeRoot.authorizationGeneration;
  const platformId = state.currentPlatformId;
  const assertCurrent = () => {
    const current = lifecycle();
    if (
      !isCurrent() ||
      current.generation !== generation ||
      current.status !== (options.expectedStatus ?? 'interrupted') ||
      current.logoutPending ||
      !current.connectivityVerified ||
      state.nativeRoot.authorizationGeneration !== authorizationGeneration ||
      state.currentPlatformId !== platformId
    )
      throw new Error('The interrupted session has changed.');
  };
  assertCurrent();
  const session = checkedSession ?? (await auth.session());
  assertCurrent();
  if (!matchesBrowserSession(session, owner, method))
    throw new UiBrowserAuthError(
      'SESSION_EXPIRED',
      'Sign in again with the original account and authentication method.',
      401,
    );
  const authorization = await loadUiPlatformAuthorization(auth, owner, method, platformId, session);
  assertCurrent();
  assertUiBrowserSessionFresh(authorization.session);
  commit(authorization);
}

function isConfirmedSessionExpiry(error: unknown): boolean {
  return (
    error instanceof UiBrowserAuthError && error.code === 'SESSION_EXPIRED' && error.status === 401
  );
}

/** Identity-only navigation checks share the retained-owner rules; hosts own publication. */
export async function verifyUiProtectedNavigationSession(
  auth: Pick<UiBrowserAuthClient, 'verifySession'>,
  owner: RuntimeUserIdentity,
  method: UiAuthenticationMethod | null,
): Promise<
  | { readonly status: 'verified' | 'interrupted' }
  | { readonly status: 'unverified'; readonly error: unknown }
> {
  try {
    const session = await auth.verifySession();
    return {
      status:
        matchesBrowserSession(session, owner, method) && isUiBrowserSessionFresh(session.expiresAt)
          ? 'verified'
          : 'interrupted',
    };
  } catch (error) {
    return isConfirmedSessionExpiry(error)
      ? { status: 'interrupted' }
      : { status: 'unverified', error };
  }
}

/** Decide recovery from trusted session evidence, without owning session or presentation state. */
export async function recoverUiRetainedSession(
  verify: () => Promise<void>,
  isCurrent: () => boolean,
  requireReSignIn: () => void,
  reauthenticationRequired = false,
): Promise<boolean> {
  if (!isCurrent()) throw new Error('The retained session has changed.');
  if (!reauthenticationRequired) {
    try {
      await verify();
      return true;
    } catch (error) {
      if (!isConfirmedSessionExpiry(error)) throw error;
    }
  }
  // An obsolete verification cannot demand reauthentication of a newer owner.
  if (!isCurrent()) throw new Error('The retained session has changed.');
  requireReSignIn();
  return false;
}

function browserAuthTransportError(error: UiTransportFailure): Error {
  return error.diagnostic.kind === 'aborted'
    ? error
    : new UiBrowserAuthError('UI_HOST_UNAVAILABLE', 'Cannot reach the sign-in service.', 503, {
        cause: error,
      });
}

export class UiBrowserAuthClient {
  private csrfToken: string | null = null;
  private externalSignIn: {
    provider: string;
    promise: Promise<AuthenticatedBrowserSession>;
  } | null = null;

  constructor(
    private readonly base = '/_manatos/auth',
    // Host auth requests use a 15-second upstream budget. Leave room for
    // its response while bounding every authentication exchange.
    private readonly timeoutMilliseconds = UI_BROWSER_REQUEST_TIMEOUT_MS,
  ) {}

  get externalSignInInFlight(): boolean {
    return this.externalSignIn !== null;
  }

  session(): Promise<UiBrowserAuthSession> {
    return this.readSession('session');
  }

  /** Routine checks must not reload the Account projection. */
  verifySession(): Promise<UiBrowserSessionIdentity> {
    return this.readSession('session?view=session');
  }

  private async readSession<T extends UiBrowserSessionIdentity>(path: string): Promise<T> {
    const session = await this.request<T>(path);
    assertBrowserSessionIdentity(session);
    return session;
  }

  /** True only when the UI host has its trusted OAuth callback/configuration boundary. */
  externalAvailability(signal?: AbortSignal): Promise<{ enabled: boolean }> {
    return this.request('oauth/availability', 'GET', undefined, undefined, signal);
  }

  async signIn(
    identity: string,
    password: string,
    signal?: AbortSignal,
  ): Promise<RuntimeUserIdentity> {
    // A previous authenticated cookie may have expired before ReSignIn.
    // Obtain the current host-bound token before sending credentials.
    this.csrfToken = null;
    const result = await this.postWithCsrf<{
      user: RuntimeUserIdentity;
      csrfToken: string;
    }>('signin', { identity, password }, signal);

    // Sign In rotates both the HttpOnly session cookie and CSRF token.
    this.csrfToken = result.csrfToken;
    const { id, name, role } = result.user;
    return { id, name, role };
  }

  register(
    name: string,
    email: string,
    password: string,
    confirmation: string,
    signal?: AbortSignal,
  ): Promise<{ created: boolean; emailSent: boolean }> {
    return this.postWithCsrf('register/email', { name, email, password, confirmation }, signal);
  }

  /** OAuth runs in the provider's window; the original UIS workspace stays mounted. */
  startExternalSignIn(
    provider: string,
    signal?: AbortSignal,
  ): Promise<AuthenticatedBrowserSession> {
    if (!['google', 'microsoft', 'github', 'facebook'].includes(provider)) {
      throw new UiBrowserAuthError('INVALID_PROVIDER', 'Unsupported external provider.', 400);
    }
    if (signal?.aborted) return Promise.reject(new Error('Authentication canceled.'));
    if (this.externalSignIn) {
      if (this.externalSignIn.provider === provider) return this.externalSignIn.promise;
      return Promise.reject(new Error('An external authentication is already in progress.'));
    }

    const attemptId = uiBrowserUuid();
    // Open synchronously from the user's click: browsers otherwise block the provider window.
    const providerWindow = window.open('about:blank', '_blank', 'popup=yes,width=560,height=680');
    if (!providerWindow) {
      return Promise.reject(new Error('Allow the external provider authentication window.'));
    }
    // The provider must not be able to navigate the original ManatOS window.
    try {
      providerWindow.opener = null;
    } catch {
      // The browser may already isolate the provider window.
    }

    const promise = new Promise<AuthenticatedBrowserSession>((resolve, reject) => {
      let settled = false;
      let checking = false;
      let channel: BroadcastChannel | null = null;
      let previouslyClosed = false;

      const cleanup = (): void => {
        clearTimeout(timeout);
        clearInterval(windowCheck);
        window.removeEventListener('message', onMessage);
        signal?.removeEventListener('abort', onAbort);
        channel?.close();
        try {
          providerWindow.close();
        } catch {
          // The provider can sever our window reference.
        }
      };
      const finish = (error?: Error, session?: AuthenticatedBrowserSession): void => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(error);
        else if (session) resolve(session);
      };
      const verify = async (): Promise<void> => {
        if (settled || checking) return;
        checking = true;
        try {
          const session = await this.session();
          if (settled) return;
          if (session.status === 'authenticated' && session.authMethod === provider) {
            finish(undefined, session);
          } else {
            finish(new Error('The provider did not establish the requested session.'));
          }
        } catch (error) {
          finish(
            error instanceof UiBrowserAuthError
              ? error
              : new UiBrowserAuthError(
                  'SESSION_VERIFICATION_FAILED',
                  'The renewed browser session could not be verified.',
                  503,
                ),
          );
        } finally {
          checking = false;
        }
      };
      const completed = (data: unknown): void => {
        if (!data || typeof data !== 'object') return;
        const message = data as { type?: unknown; attemptId?: unknown; result?: unknown };
        if (message.type !== 'manatos:oauth-completed' || message.attemptId !== attemptId) return;
        if (message.result === 'success') void verify();
        else finish(new Error('External authentication was canceled or unsuccessful.'));
      };
      const onMessage = (event: MessageEvent): void => {
        if (event.origin === window.location.origin && event.source === providerWindow) {
          completed(event.data);
        }
      };

      // Cross-origin isolation can sever opener; this same-origin channel still receives the callback.
      try {
        channel = new BroadcastChannel('manatos:oauth');
        channel.onmessage = (event: MessageEvent) => completed(event.data);
      } catch {
        // postMessage is the fallback when opener survives.
      }
      const cancelOnHost = (): void => {
        // The CSRF-protected UI host revokes this exact pending OAuth attempt.
        void this.postWithCsrf(
          'oauth/' +
            encodeURIComponent(provider) +
            '/cancel?attempt=' +
            encodeURIComponent(attemptId),
          {},
        ).catch(() => {});
      };
      const onAbort = (): void => {
        cancelOnHost();
        finish(new Error('Authentication canceled.'));
      };
      window.addEventListener('message', onMessage);
      signal?.addEventListener('abort', onAbort, { once: true });
      const timeout = setTimeout(() => {
        cancelOnHost();
        finish(new Error('External authentication timed out.'));
      }, 10 * 60_000);
      // A manually closed provider window has no callback. Allow a short interval
      // for a completed callback message to arrive before treating closure as Cancel.
      const windowCheck = setInterval(() => {
        if (settled || checking) return;
        if (!providerWindow.closed) {
          previouslyClosed = false;
          return;
        }
        if (!previouslyClosed) {
          previouslyClosed = true;
          return;
        }
        cancelOnHost();
        finish(new Error('External authentication window was closed.'));
      }, 500);
      // Initialize the specific tab via the same-origin, header-bearing request.
      // OAuth GET navigation cannot mint arbitrary anonymous cookie namespaces.
      void this.session()
        .then(() => {
          if (settled) return;
          this.csrfToken = null;
          return this.csrf(signal);
        })
        .then(() => {
          if (settled) return;
          providerWindow.location.replace(
            uiAuthTabUrl(
              this.base +
                '/oauth/' +
                encodeURIComponent(provider) +
                '/start?attempt=' +
                encodeURIComponent(attemptId),
            ),
          );
        })
        .catch(() => finish(new Error('Could not open the external authentication provider.')));
    });
    this.externalSignIn = { provider, promise };
    void promise.then(
      () => {
        if (this.externalSignIn?.promise === promise) this.externalSignIn = null;
      },
      () => {
        if (this.externalSignIn?.promise === promise) this.externalSignIn = null;
      },
    );
    return promise;
  }

  /** A transient Admin credential test. The pair never enters API traffic traces or CTX. */
  startProviderCredentialTest(input: {
    provider: string;
    recordId: string;
    useStoredCredentials: boolean;
    tenant?: string;
    clientId?: string;
    clientSecret?: string;
  }): Promise<{ testId: string; redirectUrl: string }> {
    return this.postWithCsrf('credential-tests', input);
  }

  providerCredentialTestStatus(testId: string): Promise<{
    testId: string;
    status: 'pending' | 'verified' | 'failed';
    message: string;
    verificationProofId?: string;
    verifiedAt?: string;
  }> {
    return this.request('credential-tests/' + encodeURIComponent(testId));
  }

  cancelProviderCredentialTest(testId: string): Promise<{ cancelled: boolean }> {
    return this.postWithCsrf('credential-tests/' + encodeURIComponent(testId) + '/cancel', {});
  }

  requestPasswordRecovery(identity: string, signal?: AbortSignal): Promise<{ requested: boolean }> {
    return this.postWithCsrf('password-recovery/request', { identity }, signal);
  }

  inspectPasswordRecovery(
    token: string,
    signal?: AbortSignal,
  ): Promise<PasswordRecoveryInspection> {
    return this.postWithCsrf('password-recovery/inspect', { token }, signal);
  }

  completePasswordRecovery(
    token: string,
    password: string,
    signal?: AbortSignal,
  ): Promise<{ changed: boolean }> {
    return this.postWithCsrf('password-recovery/complete', { token, password }, signal);
  }

  changePassword(
    currentPassword: string | undefined,
    newPassword: string,
    signal?: AbortSignal,
  ): Promise<{ changed: boolean }> {
    return this.postWithCsrf('password/change', { currentPassword, newPassword }, signal);
  }

  async signOut(): Promise<void> {
    const session = await this.postWithCsrf<UiBrowserSessionIdentity>('signout', {});
    if (session?.status !== 'anonymous') throw invalidAuthResponse();
    this.csrfToken = null;
  }

  /**
   * The current tab may have renewed its session.
   * Refresh CSRF once rather than requiring the user to retry manually.
   */
  private async postWithCsrf<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const csrf = await this.csrf(signal);

      try {
        return await this.request<T>(path, 'POST', body, csrf, signal);
      } catch (error) {
        if (
          !(error instanceof UiBrowserAuthError) ||
          error.code !== 'CSRF_INVALID' ||
          error.status !== 403 ||
          attempt > 0
        ) {
          throw error;
        }

        this.csrfToken = null;
      }
    }

    throw new UiBrowserAuthError('CSRF_INVALID', 'Your session has changed. Please retry.', 403);
  }

  private async csrf(signal?: AbortSignal): Promise<string> {
    if (this.csrfToken) return this.csrfToken;

    const result = await this.request<{ csrfToken: string }>(
      'csrf',
      'GET',
      undefined,
      undefined,
      signal,
    );
    if (typeof result?.csrfToken !== 'string' || !result.csrfToken) throw invalidAuthResponse();
    this.csrfToken = result.csrfToken;
    return result.csrfToken;
  }

  private async request<T>(
    path: string,
    method: 'GET' | 'POST' = 'GET',
    body?: unknown,
    csrf?: string,
    signal?: AbortSignal,
  ): Promise<T> {
    const operation = (requestSignal: AbortSignal) =>
      this.exchange<T>(path, method, body, csrf, requestSignal);
    try {
      return signal?.aborted
        ? await operation(signal)
        : await withUiRequestDeadline(signal, this.timeoutMilliseconds, operation);
    } catch (error) {
      throw error instanceof UiTransportFailure ? browserAuthTransportError(error) : error;
    }
  }

  private async exchange<T>(
    path: string,
    method: 'GET' | 'POST',
    body: unknown,
    csrf: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    await uiAuthTabReady();
    const exchange: UiTransportExchange = await fetchUiTransport(
      'browser-auth',
      `${this.base}/${path}`,
      {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        ...(signal ? { signal } : {}),
        headers: uiBrowserHostHeaders({
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(csrf ? { 'x-manatos-csrf': csrf } : {}),
        }),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    const { response } = exchange;

    let payload: {
      success?: boolean;
      data?: T;
      error?: { code?: string; message?: string };
    };

    try {
      payload = await exchange.read((value) => value.json());
      if (!payload || typeof payload !== 'object' || Array.isArray(payload))
        throw new Error('Invalid authentication response.');
    } catch (error) {
      if (error instanceof UiTransportFailure) throw error;
      // Angular's dev proxy returns an HTML/plain-text 502/504 when its
      // Node UI host is down. That is not a malformed API response.
      if ([502, 503, 504].includes(response.status)) {
        throw new UiBrowserAuthError(
          'UI_HOST_UNAVAILABLE',
          'The UI session service is unavailable.',
          503,
        );
      }
      throw invalidAuthResponse();
    }

    if (!response.ok || payload.success !== true || payload.data === undefined) {
      if (response.status === 403 && payload.error?.code === 'CSRF_INVALID') {
        this.csrfToken = null;
      }

      throw new UiBrowserAuthError(
        payload.error?.code ?? 'AUTH_FAILED',
        payload.error?.message ?? 'Authentication operation failed.',
        response.status,
      );
    }

    return payload.data;
  }
}
