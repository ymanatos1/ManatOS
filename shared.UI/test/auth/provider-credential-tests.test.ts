import { describe, expect, it } from 'vitest';

import { ProviderCredentialTests } from '../../src/node/auth/credential-tests.js';
import { OAuthStateStore } from '../../src/node/auth/oauth-state.js';

describe('private provider credential verification', () => {
  const pair = {
    sessionId: 'admin-session',
    provider: 'microsoft',
    recordId: 'record-1',
    clientId: 'client-1',
    clientSecret: 'opaque-secret',
    scope: ['openid', 'profile'],
    tenant: 'organizations',
  };

  it('keeps the proposed pair private, bound to its session, and transient', () => {
    let now = 1_000;
    const tests = new ProviderCredentialTests(() => now);
    const started = tests.begin(pair);
    expect(tests.get('other-session', started.testId)).toBeNull();
    expect(tests.status(pair.sessionId, started.testId)).toMatchObject({ status: 'pending' });
    expect(JSON.stringify(tests.status(pair.sessionId, started.testId))).not.toContain(
      'opaque-secret',
    );
    expect(started.tenant).toBe('organizations');

    expect(tests.finish(pair.sessionId, started.testId, true)).toBe(true);
    expect(started.clientSecret).toBe('');
    expect(tests.status(pair.sessionId, started.testId)).toMatchObject({
      status: 'verified',
      verificationProofId: started.testId,
    });
    expect(tests.finish(pair.sessionId, started.testId, false)).toBe(false);
    now += 10 * 60_000;
    expect(tests.get(pair.sessionId, started.testId)).toBeNull();
  });

  it('invalidates older tests, rejects incomplete pairs, and revokes failed tests', () => {
    const tests = new ProviderCredentialTests();
    const older = tests.begin(pair);
    const newer = tests.begin({ ...pair, clientSecret: 'revised' });
    expect(tests.get(pair.sessionId, older.testId)).toBeNull();
    expect(tests.finish(pair.sessionId, newer.testId, false)).toBe(true);
    expect(tests.status(pair.sessionId, newer.testId)?.status).toBe('failed');
    tests.cancel(pair.sessionId, newer.testId);
    expect(tests.get(pair.sessionId, newer.testId)).toBeNull();
    expect(() => tests.begin({ ...pair, clientSecret: '' })).toThrow();
    const after = tests.begin(pair);
    tests.revokeSession(pair.sessionId);
    expect(after.clientSecret).toBe('');
    expect(tests.status(pair.sessionId, after.testId)).toBeNull();
  });

  it('binds the OAuth callback to the exact credential test and consumes state once', () => {
    const states = new OAuthStateStore();
    const start = states.start('admin-session', 'google', 'credential-test', 'proof-1');
    expect(states.consume('other-session', 'google', start.state)).toBeNull();
    expect(states.consume('admin-session', 'microsoft', start.state)).toBeNull();
    expect(states.consume('admin-session', 'google', start.state)).toMatchObject({
      intent: 'credential-test',
      testId: 'proof-1',
    });
    expect(states.consume('admin-session', 'google', start.state)).toBeNull();
  });
});
