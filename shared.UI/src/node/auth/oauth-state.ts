import { createHash, randomBytes } from 'node:crypto';
import { credentialId, makeCredential, matchesCredential } from './credential.js';

export type OAuthIntent = 'signin' | 'link' | 'credential-test';

export interface OAuthStart {
  readonly state: string;
  readonly codeChallenge: string;
  readonly nonce: string;
}

export interface OAuthCompletion {
  readonly codeVerifier: string;
  readonly nonce: string;
  readonly intent: OAuthIntent;
  readonly testId?: string;
  readonly attemptId?: string;
}

type OAuthChallenge = OAuthCompletion & {
  hash: Buffer;
  sessionId: string;
  tabId?: string;
  provider: string;
  expiresAt: number;
};

/** Server-only, session-bound, single-use OAuth/OIDC state with PKCE. */
export class OAuthStateStore {
  private readonly pending = new Map<string, OAuthChallenge>();
  // Non-secret, short-lived cancellation fence for callbacks already exchanging a code.
  private readonly activeAttempts = new Map<
    string,
    {
      sessionId: string;
      provider: string;
      expiresAt: number;
      cancelled: boolean;
    }
  >();

  constructor(private readonly now: () => number = Date.now) {}

  start(
    sessionId: string,
    provider: string,
    intent: OAuthIntent = 'signin',
    testId?: string,
    attemptId?: string,
    tabId?: string,
  ): OAuthStart {
    if (!sessionId || !provider) {
      throw new Error('OAuth session and provider are required.');
    }

    this.prune();

    const credential = makeCredential();
    const codeVerifier = randomBytes(32).toString('base64url');
    const nonce = randomBytes(32).toString('base64url');

    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');

    this.pending.set(credential.id, {
      hash: credential.digest,
      sessionId,
      tabId,
      provider,
      expiresAt: this.now() + 10 * 60_000,
      codeVerifier,
      nonce,
      intent,
      ...(testId ? { testId } : {}),
      ...(attemptId ? { attemptId } : {}),
    });

    return {
      state: credential.value,
      codeChallenge,
      nonce,
    };
  }

  /** Resolve the cookie namespace from validated one-time state, not the callback URL. */
  callbackTab(provider: string, state: string): string | null {
    const id = credentialId(state);
    const challenge = id ? this.pending.get(id) : undefined;
    return challenge &&
      challenge.provider === provider &&
      challenge.expiresAt > this.now() &&
      matchesCredential(challenge.hash, state)
      ? (challenge.tabId ?? null)
      : null;
  }

  /** A mismatched callback cannot consume a valid challenge. */
  consume(sessionId: string, provider: string, state: string): OAuthCompletion | null {
    const id = credentialId(state);
    if (!id) return null;

    const challenge = this.pending.get(id);

    if (
      !challenge ||
      challenge.sessionId !== sessionId ||
      challenge.provider !== provider ||
      challenge.expiresAt <= this.now() ||
      !matchesCredential(challenge.hash, state)
    ) {
      return null;
    }

    this.pending.delete(id);
    if (challenge.attemptId) {
      this.activeAttempts.set(challenge.attemptId, {
        sessionId,
        provider,
        expiresAt: challenge.expiresAt,
        cancelled: false,
      });
    }

    return {
      codeVerifier: challenge.codeVerifier,
      nonce: challenge.nonce,
      intent: challenge.intent,
      ...(challenge.testId ? { testId: challenge.testId } : {}),
      ...(challenge.attemptId ? { attemptId: challenge.attemptId } : {}),
    };
  }

  cancelAttempt(sessionId: string, provider: string, attemptId: string): boolean {
    this.prune();
    for (const [id, challenge] of this.pending) {
      if (
        challenge.sessionId === sessionId &&
        challenge.provider === provider &&
        challenge.attemptId === attemptId
      ) {
        this.pending.delete(id);
        return true;
      }
    }
    const active = this.activeAttempts.get(attemptId);
    if (!active || active.sessionId !== sessionId || active.provider !== provider) return false;
    active.cancelled = true;
    return true;
  }

  wasCanceled(sessionId: string, provider: string, attemptId?: string): boolean {
    if (!attemptId) return false;
    const active = this.activeAttempts.get(attemptId);
    return (
      !!active && active.sessionId === sessionId && active.provider === provider && active.cancelled
    );
  }

  revokeSession(sessionId: string): void {
    for (const active of this.activeAttempts.values())
      if (active.sessionId === sessionId) active.cancelled = true;
    for (const [id, challenge] of this.pending) {
      if (challenge.sessionId === sessionId) {
        this.pending.delete(id);
      }
    }
  }

  prune(): void {
    for (const [id, active] of this.activeAttempts)
      if (active.expiresAt <= this.now()) this.activeAttempts.delete(id);
    for (const [id, challenge] of this.pending) {
      if (challenge.expiresAt <= this.now()) {
        this.pending.delete(id);
      }
    }
  }
}
