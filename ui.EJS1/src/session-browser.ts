import {
  UiBrowserAuthClient,
  UiBrowserAuthError,
  loadUiPlatformAuthorization,
  verifyUiReSignIn,
  recoverUiRetainedSession,
  uiTransportSessionSuspension,
  type UiBrowserSessionStatus,
  type Ctx2ApplicationState,
} from '@manatos/shared-ui';
import type { RuntimeUserIdentity, UiAuthenticationMethod } from '@manatos/shared/modern';

export type Ejs1SessionStatus = UiBrowserSessionStatus;

export interface Ejs1SessionNotice {
  readonly severity: 'warning' | 'danger';
  readonly message: string;
  readonly retry: boolean;
  /** Optional display translations for externally supplied callback notices. */
  readonly localizedMessage?: readonly [english: string, greek: string];
}

/** The Flow and session manager share one auth client to serialize cookie mutations. */
export class Ejs1TrackedBrowserAuthClient extends UiBrowserAuthClient {
  private pendingSignIn: Promise<RuntimeUserIdentity> | null = null;

  get signInInFlight(): boolean {
    return this.pendingSignIn !== null;
  }

  override async signIn(
    identity: string,
    password: string,
    signal?: AbortSignal,
  ): Promise<RuntimeUserIdentity> {
    const request = super.signIn(identity, password, signal);
    this.pendingSignIn = request;
    try {
      return await request;
    } finally {
      if (this.pendingSignIn === request) this.pendingSignIn = null;
    }
  }

  async settlePendingSignIn(): Promise<void> {
    if (!this.pendingSignIn) return;
    try {
      await this.pendingSignIn;
    } catch {
      // A failed sign-in still needs a subsequent host logout attempt.
    }
  }
}

/**
 * Trusted host-session boundary, equivalent to NG1's application-level lifecycle.
 * Cookies and CSRF credentials stay in the host/auth client, never CTX or storage.
 * A session whose validity cannot be established has NO active capabilities.
 */
export class Ejs1BrowserSession {
  private generation = 0;
  private user: RuntimeUserIdentity | null = null;
  private restoring: Promise<void> | null = null;
  private signingOut: Promise<void> | null = null;
  private retryTimer: ReturnType<typeof setInterval> | null = null;
  private outage = false;
  private outageReSignInRequired = false;
  private pendingLogout = false;
  private pendingFreshSignIn = false;
  private sessionStatus: Ejs1SessionStatus = 'restoring';
  private authNotice: Ejs1SessionNotice | null = null;
  /** Incremented only when a host session has been confirmed authenticated. */
  private acceptedSessionRevision = 0;

  constructor(
    private readonly state: Ctx2ApplicationState,
    private readonly changed: (
      user: RuntimeUserIdentity | null,
      pending: boolean,
      notice: Ejs1SessionNotice | null,
      retireDiagnostics?: boolean,
    ) => void,
    private readonly auth: Ejs1TrackedBrowserAuthClient = new Ejs1TrackedBrowserAuthClient(),
    private readonly connectivityVerified: () => boolean = () => true,
  ) {
    state.configureAccountRefresh(
      () => this.auth.session(),
      () => this.interrupt(),
      () => {
        this.acceptedSessionRevision++;
        this.refreshPresentation();
      },
    );
  }

  get logoutPending(): boolean {
    return this.pendingLogout;
  }

  get authenticated(): boolean {
    return this.sessionStatus === 'authenticated' && this.user !== null;
  }

  /** A navigation verification belongs to one authentication lifecycle. */
  get verificationGeneration(): number {
    return this.generation;
  }

  /** Header photos must refresh after session restoration even for the same user. */
  get photoRevision(): number {
    return this.acceptedSessionRevision;
  }

  get status(): Ejs1SessionStatus {
    return this.sessionStatus;
  }

  get preservesWorkspace(): boolean {
    return (
      this.user !== null &&
      (this.sessionStatus === 'restoring' ||
        this.sessionStatus === 'interrupted' ||
        this.sessionStatus === 'unverified')
    );
  }

  get reSignInIdentity(): {
    user: RuntimeUserIdentity;
    method: UiAuthenticationMethod | null;
  } | null {
    return this.sessionStatus === 'interrupted' && this.user
      ? { user: this.user, method: this.state.authenticationMethod }
      : null;
  }

  /** Confirmed expiry suspends only the existing owner's access, not its CTX2 tree. */
  interrupt(): void {
    if (this.sessionStatus === 'interrupted' || !this.user || this.outage || this.pendingLogout)
      return;
    ++this.generation;
    this.sessionStatus = 'interrupted';
    this.authNotice = null;
    this.stopRecovery();
    this.refreshPresentation(true);
  }

  /** Commit the original workspace only after trusted same-user/session/grant verification. */
  async verifyReSignIn(
    checkedSession?: Awaited<ReturnType<UiBrowserAuthClient['session']>>,
    isCurrent: () => boolean = () => true,
    expectedStatus: 'interrupted' | 'unverified' | 'restoring' = 'interrupted',
  ): Promise<void> {
    const owner = this.user;
    if (!owner || this.sessionStatus !== expectedStatus || !this.connectivityVerified())
      throw new Error('No interrupted workspace ready for verification.');
    if (expectedStatus === 'interrupted') ++this.generation;
    await verifyUiReSignIn({
      expectedStatus,
      auth: this.auth,
      state: this.state,
      owner,
      method: this.state.authenticationMethod,
      lifecycle: () => ({
        generation: this.generation,
        status: this.sessionStatus,
        logoutPending: this.pendingLogout,
        connectivityVerified:
          (expectedStatus === 'unverified' || !this.outage) && this.connectivityVerified(),
      }),
      isCurrent,
      commit: (authorization) => {
        this.state.applyPlatformAuthorization(authorization);
        const { user } = authorization.session;
        this.user = { id: user.id, name: user.name, role: user.role };
        this.outage = false;
        this.outageReSignInRequired = false;
        this.sessionStatus = 'authenticated';
        ++this.acceptedSessionRevision;
        this.authNotice = null;
        this.stopRecovery();
        this.refreshPresentation();
      },
      checkedSession,
    });
  }

  get notice(): Ejs1SessionNotice | null {
    return this.authNotice;
  }

  get identity(): RuntimeUserIdentity | null {
    return this.authenticated ? this.user : null;
  }

  refreshPresentation(retireDiagnostics = false): void {
    this.state.setUserSession(
      this.sessionStatus === 'authenticated'
        ? 'active'
        : this.sessionStatus === 'interrupted'
          ? 'expired'
          : 'unverified',
    );
    this.changed(
      this.identity,
      this.sessionStatus === 'restoring',
      this.authNotice,
      retireDiagnostics,
    );
  }

  dismissNotice(): void {
    this.authNotice = null;
    this.refreshPresentation();
  }

  /** OAuth failures use the same notice lifecycle as session errors in NG1. */
  presentNotice(notice: Ejs1SessionNotice): void {
    if (this.authenticated || this.outage) return;
    this.authNotice = notice;
    this.refreshPresentation();
  }

  /** Uncertain connectivity or session verification suspends the same retained owner. */
  blockForTransportFailure(error?: unknown): void {
    const suspension = uiTransportSessionSuspension(
      this.sessionStatus,
      this.outage,
      this.pendingLogout,
    );
    if (!suspension) return;
    ++this.generation;
    if (suspension === 'invalidate') return;
    this.sessionStatus = 'unverified';
    this.authNotice =
      error === undefined
        ? {
            severity: 'warning',
            message: 'Session verification is temporarily unavailable. Reconnecting…',
            retry: true,
          }
        : this.failureNotice(error);
    // Preserve the suspended owner; uncertain verification is not Logout.
    this.refreshPresentation();
    this.startRecovery();
  }

  /** Suspend the live owner; a prolonged transport failure is not Sign Out. */
  blockForOutage(): void {
    this.outageReSignInRequired ||= this.sessionStatus === 'interrupted';
    this.outage = true;
    ++this.generation;
    this.stopRecovery();
    this.sessionStatus = 'unverified';
    this.authNotice = null;
    this.refreshPresentation();
  }

  /** Recover a fresh same-owner session, or retain it for explicit ReSignIn. */
  async resumeWorkspaceAfterOutage(): Promise<boolean> {
    if (!this.user || this.pendingLogout) return false;
    if (!this.outage && this.sessionStatus !== 'interrupted')
      throw new Error('No suspended outage workspace.');
    const generation = this.generation;
    await this.auth.settlePendingSignIn();
    if (this.restoring) await this.restoring;
    if (generation !== this.generation || !this.connectivityVerified())
      throw new Error('Outage recovery was superseded.');
    if (!this.user || this.pendingLogout) return false;
    const isCurrent = () =>
      generation === this.generation &&
      (this.outage || this.sessionStatus === 'interrupted') &&
      !this.pendingLogout &&
      this.connectivityVerified();
    await recoverUiRetainedSession(
      () => this.verifyReSignIn(undefined, isCurrent, 'unverified'),
      isCurrent,
      () => {
        this.outageReSignInRequired = true;
        this.outage = false;
        this.sessionStatus = 'interrupted';
        this.authNotice = null;
        this.refreshPresentation(true);
      },
      this.outageReSignInRequired,
    );
    return true;
  }

  /** Called only after verified connectivity AND a confirmed host logout. */
  unblockAfterRecovery(): void {
    this.outage = false;
    this.outageReSignInRequired = false;
    this.pendingLogout = false;
    this.user = null;
    this.sessionStatus = 'anonymous';
    this.authNotice = null;
    this.stopRecovery();
    this.refreshPresentation();
  }

  async revokeAfterOutage(): Promise<void> {
    const generation = this.generation;
    await this.auth.settlePendingSignIn();
    const signingOut = this.signingOut;
    if (signingOut) await signingOut;
    if (!this.outage || this.user || generation !== this.generation || !this.connectivityVerified())
      throw new Error('Outage recovery was superseded.');
    if (signingOut && !this.pendingLogout && this.sessionStatus === 'anonymous') return;
    await this.auth.signOut();
    if (generation !== this.generation || !this.connectivityVerified())
      throw new Error('Outage recovery was superseded.');
  }

  /** Consume a callback redirect only after the new session is verified. */
  consumeFreshSignIn(): boolean {
    if (!this.authenticated || !this.pendingFreshSignIn) return false;
    this.pendingFreshSignIn = false;
    return true;
  }

  restore(freshSignIn = false): Promise<void> {
    if (freshSignIn && !this.user && !this.pendingLogout) this.pendingFreshSignIn = true;
    if (this.outage) return Promise.resolve();
    if (this.pendingLogout) return this.signOut();
    if (!this.connectivityVerified() || this.sessionStatus === 'interrupted')
      return Promise.resolve();
    if (this.restoring) return this.restoring;
    if (this.auth.signInInFlight) return Promise.resolve();
    const generation = ++this.generation;
    this.sessionStatus = 'restoring';
    // NG1 retains the CTX user/preference owner until the host confirms or
    // rejects the session. The restoring status still blocks privileged UI,
    // debugger access and authenticated operations throughout the check.
    this.refreshPresentation();
    const operation = (async () => {
      try {
        const session = await this.auth.session();
        if (generation !== this.generation || this.outage) return;
        if (session.status === 'authenticated') {
          if (this.user) {
            const isCurrent = () =>
              generation === this.generation &&
              !this.outage &&
              !this.pendingLogout &&
              this.connectivityVerified();
            await recoverUiRetainedSession(
              () => this.verifyReSignIn(session, isCurrent, 'restoring'),
              isCurrent,
              () => this.interrupt(),
            );
          } else {
            await this.accept(
              session.user,
              generation,
              session.authMethod,
              session,
              !this.pendingFreshSignIn,
            );
          }
        } else if (this.user) this.interrupt();
        else this.clear('anonymous');
      } catch (error) {
        if (generation !== this.generation || this.outage) return;
        if (this.user) {
          // An uncertain session check is not Sign Out or confirmed expiry.
          // Retain the physical owner, keep access blocked, and check again.
          if (this.sessionStatus !== 'interrupted') this.sessionStatus = 'unverified';
          this.authNotice = this.failureNotice(error);
          this.refreshPresentation();
          if (this.sessionStatus === 'unverified') this.startRecovery();
        } else {
          this.clear('unverified', this.failureNotice(error));
          this.startRecovery();
        }
      }
    })();
    this.restoring = operation;
    void operation.finally(() => {
      if (this.restoring === operation) this.restoring = null;
    });
    return operation;
  }

  async signedIn(
    user: RuntimeUserIdentity,
    method: UiAuthenticationMethod | null = 'password',
  ): Promise<void> {
    if (this.outage || this.pendingLogout || this.sessionStatus === 'interrupted') {
      throw new Error('Sign In is unavailable until the session is verified.');
    }
    this.pendingFreshSignIn = false;
    const generation = ++this.generation;
    await this.accept(user, generation, method);
  }

  signOut(): Promise<void> {
    if (this.signingOut) return this.signingOut;
    ++this.generation;
    this.pendingLogout = true;
    this.pendingFreshSignIn = false;
    this.clear('signing-out', {
      severity: 'warning',
      message: 'Signing out…',
      retry: false,
    });
    const operation = (async () => {
      try {
        // NG1 awaits the outstanding sign-in before revoking the host cookie.
        await this.auth.settlePendingSignIn();
        await this.auth.signOut();
        this.pendingLogout = false;
        this.clear('anonymous');
      } catch {
        // The response may have been interrupted after the host revoked the cookie.
        try {
          const session = await this.auth.verifySession();
          if (session.status === 'anonymous') {
            this.pendingLogout = false;
            this.clear('anonymous');
            return;
          }
        } catch {
          // No verified answer from the trusted host: keep the local session blocked.
        }
        this.clear('unverified', {
          severity: 'danger',
          message:
            'Sign Out could not be confirmed. The local session is blocked; retry to finish signing out.',
          retry: true,
        });
        this.startRecovery();
      }
    })();
    this.signingOut = operation;
    void operation.finally(() => {
      if (this.signingOut === operation) this.signingOut = null;
    });
    return operation;
  }

  retry(): void {
    if (this.outage) return;
    if (this.pendingLogout) void this.signOut();
    else void this.restore();
  }

  destroy(): void {
    ++this.generation;
    this.stopRecovery();
  }

  private async accept(
    user: RuntimeUserIdentity,
    generation: number,
    method: UiAuthenticationMethod | null,
    checkedSession?: Awaited<ReturnType<UiBrowserAuthClient['session']>>,
    preservePlatform = checkedSession !== undefined,
  ): Promise<void> {
    const platformId = this.state.currentPlatformId;
    const authorizationGeneration = this.state.nativeRoot.authorizationGeneration;
    const authorization = await loadUiPlatformAuthorization(
      this.auth,
      user,
      method,
      preservePlatform ? platformId : undefined,
      checkedSession,
    );
    if (
      generation !== this.generation ||
      this.outage ||
      this.pendingLogout ||
      this.state.currentPlatformId !== platformId ||
      this.state.nativeRoot.authorizationGeneration !== authorizationGeneration
    )
      throw new Error('The authentication session has changed.');
    if (!this.connectivityVerified()) {
      this.sessionStatus = 'unverified';
      this.refreshPresentation();
      this.startRecovery();
      throw new Error('Connectivity must be verified before accepting the session.');
    }
    this.state.applyPlatformAuthorization(authorization);
    const identity = authorization.session.user;
    this.user = { id: identity.id, name: identity.name, role: identity.role };
    this.sessionStatus = 'authenticated';
    ++this.acceptedSessionRevision;
    this.authNotice = null;
    this.stopRecovery();
    this.refreshPresentation();
  }

  private failureNotice(error: unknown): Ejs1SessionNotice {
    if (error instanceof UiBrowserAuthError) {
      if (error.code === 'UI_HOST_UNAVAILABLE')
        return {
          severity: 'warning',
          message: 'The UI session service is unavailable. Reconnecting…',
          retry: true,
        };
      if (error.code === 'API_UNAVAILABLE')
        return {
          severity: 'warning',
          message: 'The API authentication service is unavailable. Reconnecting…',
          retry: true,
        };
      if (error.status >= 500)
        return {
          severity: 'warning',
          message: 'Session verification is temporarily unavailable. Reconnecting…',
          retry: true,
        };
    }
    return {
      severity: 'danger',
      message: 'Session verification failed unexpectedly. Retry to continue.',
      retry: true,
    };
  }

  private clear(status: Ejs1SessionStatus, notice: Ejs1SessionNotice | null = null): void {
    this.user = null;
    this.sessionStatus = status;
    this.authNotice = notice;
    this.state.setRuntimeUser(null);
    if (status === 'anonymous') {
      this.pendingFreshSignIn = false;
      this.stopRecovery();
    }
    this.refreshPresentation();
  }

  private startRecovery(): void {
    if (!this.retryTimer && !this.outage) this.retryTimer = setInterval(() => this.retry(), 10_000);
  }

  private stopRecovery(): void {
    if (this.retryTimer !== null) clearInterval(this.retryTimer);
    this.retryTimer = null;
  }
}
