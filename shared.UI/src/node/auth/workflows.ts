import {
  BrowserAuthSessions,
  type BrowserAuthSession,
  type IssuedBrowserSession,
} from './browser-sessions.js';
import type { UiAuthenticationMethod } from '@manatos/shared/modern';

/** Public user data supplied by the API. Never includes credentials. */
export type AuthPublicUser = Readonly<{
  id: string;
  name: string;
  [property: string]: unknown;
}>;

/** The existing API remains the authentication authority. */
export interface AuthApiPort {
  login(
    identity: string,
    password: string,
    clientIp: string,
  ): Promise<{
    accessToken: string;
    expiresAt: string;
    user: AuthPublicUser;
  }>;

  currentUser(accessToken: string, identityOnly?: boolean): Promise<AuthPublicUser>;
  logout(accessToken: string): Promise<void>;
}

/**
 * Authentication failure returned by the existing API.
 *
 * Preserve the API's status and safe error information.
 *
 * retryAfterSeconds is populated only when the API returns a
 * throttling response. UI hosts can then forward Retry-After
 * instead of presenting a generic authentication failure.
 */
export class AuthApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly userMessage: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(userMessage);
    this.name = 'AuthApiFailure';
  }
}

export type AuthSessionSnapshot =
  | Readonly<{ status: 'anonymous' }>
  | Readonly<{
      status: 'authenticated';
      user: AuthPublicUser;
      authMethod: UiAuthenticationMethod | null;
      expiresAt: number;
    }>;

/**
 * Server-side authentication workflows.
 *
 * Browser sessions hold API tokens securely on the UI server.
 * Expiration does not automatically open a Sign In popup.
 */
export class AuthWorkflows {
  // Share only overlapping picture preflight reads, never a settled result or
  // the verification required by a business operation or session recovery.
  private readonly pictureIdentityChecks = new WeakMap<
    BrowserAuthSession,
    Promise<AuthPublicUser>
  >();

  constructor(
    private readonly api: AuthApiPort,
    readonly sessions: BrowserAuthSessions = new BrowserAuthSessions(),
  ) {}

  async signIn(
    previousCookie: string | null,
    identity: string,
    password: string,
    clientIp: string,
    tabId: string | null = null,
  ): Promise<{
    issued: IssuedBrowserSession;
    user: AuthPublicUser;
    csrfToken: string;
  }> {
    const previous = previousCookie ? this.sessions.read(previousCookie) : null;
    if (tabId !== null && previous?.tabId !== tabId)
      throw new AuthApiFailure(401, 'SESSION_EXPIRED', 'Please sign in again.');

    const login = await this.api.login(identity, password, clientIp);
    if (tabId !== null && (!previousCookie || this.sessions.read(previousCookie) !== previous)) {
      // Another operation retired this tab's original session while Sign In was pending.
      await this.api.logout(login.accessToken).catch(() => {});
      throw new AuthApiFailure(401, 'SESSION_EXPIRED', 'Please sign in again.');
    }
    const apiExpiresAt = Date.parse(login.expiresAt);

    if (!Number.isFinite(apiExpiresAt) || apiExpiresAt <= Date.now()) {
      throw new AuthApiFailure(
        502,
        'INVALID_API_SESSION',
        'The authentication server returned an invalid session.',
      );
    }

    const issued = this.sessions.establish(
      previousCookie,
      login.user.id,
      login.accessToken,
      apiExpiresAt,
      undefined,
      'password',
      tabId,
    );

    const session = this.sessions.read(issued.cookieValue);

    if (!session) {
      throw new Error('Failed to establish the browser session.');
    }

    return { issued, user: login.user, csrfToken: session.csrfToken };
  }

  /**
   * Establish the SAME browser session as local Sign In after a trusted API
   * session was issued for an explicitly linked external provider subject.
   */
  establishExternal(
    previousCookie: string | null,
    login: { accessToken: string; expiresAt: string; user: AuthPublicUser },
    method: UiAuthenticationMethod | null = null,
    tabId: string | null = null,
  ): IssuedBrowserSession {
    const expiresAt = Date.parse(login.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      throw new AuthApiFailure(502, 'INVALID_API_SESSION', 'Invalid API session expiry.');
    }
    return this.sessions.establish(
      previousCookie,
      login.user.id,
      login.accessToken,
      expiresAt,
      undefined,
      method,
      tabId,
    );
  }

  /** Validate a session only when requested. */
  restore(cookie: string | null, identityOnly = false): Promise<AuthSessionSnapshot> {
    return this.restoreSession(cookie, identityOnly ? 'identity' : 'account');
  }

  /** Each picture still goes through its own authoritative API resource check. */
  restorePictureSession(cookie: string | null): Promise<AuthSessionSnapshot> {
    return this.restoreSession(cookie, 'picture');
  }

  private async restoreSession(
    cookie: string | null,
    view: 'account' | 'identity' | 'picture',
  ): Promise<AuthSessionSnapshot> {
    const session = cookie ? this.sessions.read(cookie) : null;

    if (!cookie || !session?.apiAccessToken) {
      return { status: 'anonymous' };
    }

    try {
      let request: Promise<AuthPublicUser>;
      if (view === 'picture') {
        const pending = this.pictureIdentityChecks.get(session);
        if (pending) {
          request = pending;
        } else {
          request = this.api.currentUser(session.apiAccessToken, true).finally(() => {
            this.pictureIdentityChecks.delete(session);
          });
          this.pictureIdentityChecks.set(session, request);
        }
      } else {
        request = this.api.currentUser(session.apiAccessToken, view === 'identity');
      }
      const user = await request;

      // A cookie may expire, be rotated, or be revoked while the API read is
      // pending. Validate the original session for every waiting request.
      if (this.sessions.read(cookie) !== session) return { status: 'anonymous' };

      // A malformed API identity is an uncertain verification, not evidence
      // of a different owner. Do not revoke a valid cookie on that basis.
      if (typeof user?.id !== 'string' || !user.id || typeof user.name !== 'string')
        throw new AuthApiFailure(502, 'INVALID_API_RESPONSE', 'Invalid authentication response.');

      if (user.id !== session.userId) {
        this.sessions.revoke(cookie);
        return { status: 'anonymous' };
      }

      return {
        status: 'authenticated',
        user,
        authMethod: session.authMethod,
        expiresAt: session.expiresAt,
      };
    } catch (error) {
      if (error instanceof AuthApiFailure && error.status === 401) {
        this.sessions.revoke(cookie);
        return { status: 'anonymous' };
      }

      // Connectivity errors and 403 must not silently log out the user.
      throw error;
    }
  }

  /** Remove local authentication even if the API is temporarily unavailable. */
  async signOut(cookie: string | null): Promise<void> {
    const session = cookie ? this.sessions.read(cookie) : null;

    if (cookie) this.sessions.revoke(cookie);

    if (session?.apiAccessToken) {
      try {
        await this.api.logout(session.apiAccessToken);
      } catch {
        // Local session is already revoked; remote token expires independently.
      }
    }
  }
}
