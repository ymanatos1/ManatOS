import { createHash, randomUUID } from 'node:crypto';
import { PROVIDER_CREDENTIAL_SAVING_OPERATION } from '@manatos/shared/modern';
import type { ProtectedRecordSavingAuthority } from '../resources/sysbo-list.js';

/** One short-lived, session-bound provider credential test. Never serialized to the browser. */
export interface ProviderCredentialTest {
  readonly testId: string;
  readonly sessionId: string;
  readonly recordId: string;
  readonly provider: string;
  readonly clientId: string;
  readonly scope: readonly string[];
  readonly tenant?: string;
  readonly createdAt: number;
  readonly pairDigest: string;
  readonly storedSecretUpdatedAt?: string;
  clientSecret: string;
  status: 'pending' | 'verified' | 'failed';
  message: string;
  verifiedAt?: string;
}

export interface ProviderCredentialTestStatus {
  readonly testId: string;
  readonly status: 'pending' | 'verified' | 'failed';
  readonly message: string;
  readonly verifiedAt?: string;
  readonly verificationProofId?: string;
}

const LIFETIME = 10 * 60_000;

/** Server memory only; no database changes, browser secrets, or credential persistence. */
export class ProviderCredentialTests {
  private readonly tests = new Map<string, ProviderCredentialTest>();

  constructor(private readonly now: () => number = Date.now) {}

  begin(input: {
    sessionId: string;
    recordId?: string;
    provider: string;
    clientId: string;
    clientSecret: string;
    scope: readonly string[];
    tenant?: string;
    storedSecretUpdatedAt?: string;
  }): ProviderCredentialTest {
    this.prune();
    // A new test invalidates an older test for this session; do not retain old secrets.
    for (const [id, test] of this.tests) {
      if (test.sessionId !== input.sessionId) continue;
      test.clientSecret = '';
      this.tests.delete(id);
    }
    const clientId = input.clientId.trim();
    // Secrets are opaque: never trim or coerce them between testing and future Save.
    if (!input.sessionId || !clientId || !input.clientSecret || input.clientSecret.length > 2000)
      throw new Error('A complete Client ID and Client secret pair is required.');
    const test: ProviderCredentialTest = {
      testId: randomUUID(),
      sessionId: input.sessionId,
      recordId: input.recordId ?? '',
      provider: input.provider,
      clientId,
      clientSecret: input.clientSecret,
      scope: [...input.scope],
      ...(input.tenant ? { tenant: input.tenant } : {}),
      createdAt: this.now(),
      ...(input.storedSecretUpdatedAt
        ? { storedSecretUpdatedAt: input.storedSecretUpdatedAt }
        : {}),
      pairDigest: createHash('sha256')
        .update(
          JSON.stringify([input.provider, input.recordId ?? '', clientId, input.clientSecret]),
        )
        .digest('hex'),
      status: 'pending',
      message: 'Waiting for the provider credential test to finish.',
    };
    this.tests.set(test.testId, test);
    return test;
  }

  get(sessionId: string, testId: string): ProviderCredentialTest | null {
    this.prune();
    const test = this.tests.get(testId);
    return test?.sessionId === sessionId ? test : null;
  }

  finish(sessionId: string, testId: string, verified: boolean): boolean {
    const test = this.get(sessionId, testId);
    if (!test || test.status !== 'pending') return false;
    test.status = verified ? 'verified' : 'failed';
    test.message = verified
      ? 'Credentials tested successfully. Save will commit this verified pair.'
      : 'The provider did not accept the proposed credentials. Nothing was saved.';
    if (verified) test.verifiedAt = new Date(this.now()).toISOString();
    // After OAuth exchange the server retains only the proof digest and status.
    test.clientSecret = '';
    return true;
  }

  status(sessionId: string, testId: string): ProviderCredentialTestStatus | null {
    const test = this.get(sessionId, testId);
    if (!test) return null;
    return {
      testId,
      status: test.status,
      message: test.message,
      ...(test.verifiedAt ? { verifiedAt: test.verifiedAt } : {}),
      ...(test.status === 'verified' ? { verificationProofId: test.testId } : {}),
    };
  }

  /** Validate and resolve the exact verified inputs at the trusted host boundary.
   * A browser assertion of verification is never sufficient. */
  authorizeSavingOperation(
    sessionId: string,
    operation: string,
    recordId: string | null,
    input: Readonly<Record<string, unknown>>,
  ): Readonly<Record<string, unknown>> {
    const reject = (): never => {
      throw new Error('Invalid or expired protected credential proof.');
    };
    if (operation !== PROVIDER_CREDENTIAL_SAVING_OPERATION) return reject();
    if (input.action === 'remove' && recordId && Object.keys(input).length === 1)
      return { action: 'remove' };
    if (input.action === 'replace' && (input.proofId === undefined || input.proofId === null)) {
      if (
        typeof input.provider !== 'string' ||
        typeof input.clientId !== 'string' ||
        !input.clientId.trim() ||
        input.clientId.trim().length > 500 ||
        typeof input.clientSecret !== 'string' ||
        !input.clientSecret.length ||
        input.clientSecret.length > 2000 ||
        !Object.keys(input).every((key) =>
          ['action', 'proofId', 'provider', 'clientId', 'clientSecret', 'tenant'].includes(key),
        ) ||
        (input.tenant !== undefined && typeof input.tenant !== 'string')
      )
        return reject();
      return {
        action: 'store',
        provider: input.provider,
        clientId: input.clientId.trim(),
        clientSecret: input.clientSecret,
        ...(typeof input.tenant === 'string' ? { tenant: input.tenant } : {}),
      };
    }
    const test = typeof input.proofId === 'string' ? this.get(sessionId, input.proofId) : null;
    if (!test || test.status !== 'verified' || test.recordId !== (recordId ?? '')) return reject();
    const common = {
      proofId: test.testId,
      provider: test.provider,
      clientId: test.clientId,
      ...(test.tenant ? { tenant: test.tenant } : {}),
    };
    if (
      input.action === 'verify' &&
      recordId &&
      test.storedSecretUpdatedAt &&
      Object.keys(input).every((key) => ['action', 'proofId'].includes(key))
    )
      return { action: 'verify', ...common, secretUpdatedAt: test.storedSecretUpdatedAt };
    if (
      input.action !== 'replace' ||
      test.storedSecretUpdatedAt ||
      typeof input.clientId !== 'string' ||
      typeof input.clientSecret !== 'string' ||
      input.clientSecret.length > 2000 ||
      input.provider !== test.provider ||
      (input.tenant ?? undefined) !== test.tenant ||
      !Object.keys(input).every((key) =>
        ['action', 'proofId', 'provider', 'clientId', 'clientSecret', 'tenant'].includes(key),
      )
    )
      return reject();
    const digest = createHash('sha256')
      .update(
        JSON.stringify([test.provider, test.recordId, input.clientId.trim(), input.clientSecret]),
      )
      .digest('hex');
    if (digest !== test.pairDigest) return reject();
    return { action: 'replace', ...common, clientSecret: input.clientSecret };
  }

  cancel(sessionId: string, testId: string): void {
    const test = this.get(sessionId, testId);
    if (test) {
      test.clientSecret = '';
      this.tests.delete(testId);
    }
  }

  revokeSession(sessionId: string): void {
    for (const [id, test] of this.tests) {
      if (test.sessionId !== sessionId) continue;
      test.clientSecret = '';
      this.tests.delete(id);
    }
  }

  private prune(): void {
    for (const [id, test] of this.tests) {
      if (test.createdAt + LIFETIME <= this.now()) {
        test.clientSecret = '';
        this.tests.delete(id);
      }
    }
  }
}

/** Both hosts use the same trusted capability dispatch. Metadata admission is
 * independent of this server-only registry of available proof handlers. */
export function createProtectedRecordSavingAuthority(
  credentialTests: ProviderCredentialTests,
  sessionId: string,
  internalApiKey: string | undefined,
): ProtectedRecordSavingAuthority {
  const handlers: Readonly<Record<string, ProtectedRecordSavingAuthority['authorize']>> = {
    [PROVIDER_CREDENTIAL_SAVING_OPERATION]: (operation, recordId, input) =>
      credentialTests.authorizeSavingOperation(sessionId, operation, recordId, input),
  };
  return {
    ...(internalApiKey === undefined ? {} : { internalApiKey }),
    authorize: (operation, recordId, input) => {
      if (!Object.hasOwn(handlers, operation))
        throw new Error('Protected Record Saving authority is unavailable.');
      return handlers[operation]!(operation, recordId, input);
    },
  };
}
