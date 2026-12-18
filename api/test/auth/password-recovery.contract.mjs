import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthenticationError } from '@manatos/shared/modern';
import {
  PasswordRecoveryService,
  PASSWORD_RECOVERY_TTL_MS,
} from '../../dist/auth/password-recovery.js';

const password = 'Test-Password1!';
const expectedIdentity = {
  accountName: 'Recovery User',
  username: 'recovery',
  email: 'recovery@example.test',
};

function fixture() {
  let now = 1000;
  let user = {
    id: 'test-user',
    name: expectedIdentity.username,
    firstName: 'Recovery',
    lastName: 'User',
    email: expectedIdentity.email,
    enabled: true,
    passwordHash: 'SECRET_HASH',
    role: 'Admin',
  };
  let token;
  let delivery;
  let reads = 0;
  let writes = 0;
  let notify = async () => {};
  let send = async () => {};
  let beforeWrite = async () => {};
  let afterWrite = async () => {};
  const recovery = new PasswordRecoveryService(
    {
      lookupByIdentity: async (identity) =>
        identity === user?.name || identity === user?.email ? user : null,
      getCommittedUser: () => {
        reads++;
        return user;
      },
      setPassword: async (id, value, _actor, expected) => {
        assert.equal(id, 'test-user');
        assert.equal(value, password);
        assert.equal(expected.recoveryEmail, expectedIdentity.email);
        await beforeWrite();
        if (
          !user?.enabled ||
          user.email !== expected.recoveryEmail ||
          user.passwordHash !== expected.passwordHash
        )
          throw new AuthenticationError();
        writes++;
        user = { ...user, passwordHash: `changed-hash-${writes}` };
        await afterWrite();
        return user;
      },
    },
    {
      sendPasswordResetEmail: async (account, url, invitation) => {
        delivery = { id: account.id, email: account.email, url, invitation };
        token = new URL(url).searchParams.get('token');
        await send(token);
      },
      sendPasswordChangedEmail: async (account, signInUrl) => notify(account, signInUrl),
    },
    () => now,
  );
  return {
    recovery,
    issue: async (identity = expectedIdentity.username, origin = 'https://ui.example.test') => {
      await recovery.request(identity, origin);
      return token;
    },
    get delivery() {
      return delivery;
    },
    get reads() {
      return reads;
    },
    get writes() {
      return writes;
    },
    advance: (delta) => {
      now += delta;
    },
    update: (patch) => {
      user = patch ? { ...user, ...patch } : null;
    },
    onNotify: (fn) => {
      notify = fn;
    },
    onSend: (fn) => {
      send = fn;
    },
    beforeWrite: (fn) => {
      beforeWrite = fn;
    },
    afterWrite: (fn) => {
      afterWrite = fn;
    },
  };
}

test('R3 inspection returns only the account identity for the actual token owner', async () => {
  const f = fixture();
  assert.equal(await f.issue('unknown'), undefined);
  const token = await f.issue(expectedIdentity.email);
  assert.deepEqual(await f.recovery.inspect(token), { valid: true, identity: expectedIdentity });
  f.update({ firstName: null, lastName: null });
  assert.deepEqual(await f.recovery.inspect(token), {
    valid: true,
    identity: { ...expectedIdentity, accountName: expectedIdentity.username },
  });
});

test('R3 malformed, forged, superseded and expired credentials reveal nothing', async () => {
  const f = fixture();
  const token = await f.issue();
  const [id, secret] = token.split('.');
  const forged = `${id}.${secret[0] === 'A' ? 'B' : 'A'}${secret.slice(1)}`;
  const reads = f.reads;
  for (const invalid of ['', forged, `${token}.`, `${token}..extra`, 'invalid']) {
    assert.deepEqual(await f.recovery.inspect(invalid), { valid: false });
  }
  assert.equal(f.reads, reads);
  const replacement = await f.issue();
  assert.deepEqual(await f.recovery.inspect(token), { valid: false });
  assert.equal((await f.recovery.inspect(replacement)).valid, true);
  f.advance(PASSWORD_RECOVERY_TTL_MS);
  assert.deepEqual(await f.recovery.inspect(replacement), { valid: false });
  assert.equal(await f.recovery.complete(replacement, password), false);
  assert.equal(await f.recovery.complete(replacement, 'bad'), false);
  assert.equal(f.writes, 0);
});

test('R3 deleted or disabled accounts and changed delivery addresses are not disclosed or reset', async () => {
  for (const patch of [null, { enabled: false }, { email: 'new@example.test' }]) {
    const f = fixture();
    const token = await f.issue();
    f.update(patch);
    assert.deepEqual(await f.recovery.inspect(token), { valid: false });
    assert.equal(await f.recovery.complete(token, password), false);
    assert.equal(f.writes, 0);
  }
});

test('R3 committed identity lookup never discloses an expired or replaced credential', async () => {
  for (const invalidate of ['expiry', 'replacement']) {
    const f = fixture();
    const token = await f.issue();
    assert.equal((await f.recovery.inspect(token)).valid, true);
    if (invalidate === 'expiry') f.advance(PASSWORD_RECOVERY_TTL_MS);
    else await f.issue();
    const reads = f.reads;
    assert.deepEqual(await f.recovery.inspect(token), { valid: false });
    assert.equal(f.reads, reads);
  }
});

test('R3 inspection does not consume the credential; concurrent completion succeeds only once', async () => {
  const f = fixture();
  const token = await f.issue();
  assert.equal((await f.recovery.inspect(token)).valid, true);
  assert.equal((await f.recovery.inspect(token)).valid, true);
  const results = await Promise.all([
    f.recovery.complete(token, password),
    f.recovery.complete(token, password),
  ]);
  assert.deepEqual(results.sort(), [false, true]);
  assert.equal(f.writes, 1);
  assert.deepEqual(await f.recovery.inspect(token), { valid: false });
});

test('R3 a notification failure cannot misreport an already committed password change', async () => {
  const f = fixture();
  const token = await f.issue();
  f.onNotify(async () => {
    throw new Error('SMTP failed');
  });
  assert.equal(await f.recovery.complete(token, password), true);
  assert.equal(f.writes, 1);
  assert.deepEqual(await f.recovery.inspect(token), { valid: false });
});

test('R5 a recovery credential that loses account authority at the write boundary is invalid', async () => {
  for (const patch of [null, { enabled: false }, { email: 'new@example.test' }]) {
    const f = fixture();
    const token = await f.issue();
    f.beforeWrite(async () => f.update(patch));
    assert.equal(await f.recovery.complete(token, password), false);
    assert.equal(f.writes, 0);
    assert.deepEqual(await f.recovery.inspect(token), { valid: false });
  }
});

test('password-change notification uses the original trusted UI origin', async () => {
  const f = fixture();
  const superseded = await f.issue(expectedIdentity.username, 'https://ng.example.test');
  const token = await f.issue(expectedIdentity.username, 'https://ejs.example.test');
  const notifications = [];
  f.onNotify(async (account, signInUrl) => notifications.push({ id: account.id, signInUrl }));
  assert.equal(await f.recovery.complete(superseded, password), false);
  assert.equal(await f.recovery.complete(token, password), true);
  assert.deepEqual(notifications, [{ id: 'test-user', signInUrl: 'https://ejs.example.test/' }]);
});

test('a failed transactional recovery releases its reservation without permitting concurrent use', async () => {
  const f = fixture();
  const token = await f.issue();
  let release;
  let entered;
  const started = new Promise((resolve) => (entered = resolve));
  f.beforeWrite(async () => {
    entered();
    await new Promise((resolve) => (release = resolve));
    throw new Error('transaction failed');
  });
  const first = f.recovery.complete(token, password);
  await started;
  assert.deepEqual(await f.recovery.inspect(token), { valid: false });
  assert.equal(await f.recovery.complete(token, password), false);
  release();
  await assert.rejects(first, /transaction failed/);
  assert.equal((await f.recovery.inspect(token)).valid, true);
  f.beforeWrite(async () => {});
  assert.equal(await f.recovery.complete(token, password), true);
  assert.equal(f.writes, 1);
  assert.equal(await f.recovery.complete(token, password), false);
});

test('a failed reserved recovery does not resurrect a superseded credential', async () => {
  const f = fixture();
  const token = await f.issue();
  let replacement;
  f.beforeWrite(async () => {
    replacement = await f.issue();
    throw new Error('transaction failed');
  });
  await assert.rejects(f.recovery.complete(token, password), /transaction failed/);
  assert.equal((await f.recovery.inspect(token)).valid, false);
  assert.equal((await f.recovery.inspect(replacement)).valid, true);
});

test('password policy rejection does not consume an otherwise valid recovery credential', async () => {
  const f = fixture();
  const token = await f.issue();
  await assert.rejects(f.recovery.complete(token, 'bad'), { code: 'VALIDATION_ERROR' });
  assert.equal((await f.recovery.inspect(token)).valid, true);
  assert.equal(f.writes, 0);
  assert.equal(await f.recovery.complete(token, password), true);
});

test('new-user invitation is limited to enabled passwordless accounts and uses its trusted UIS origin', async () => {
  const f = fixture();
  await f.recovery.invite('test-user', 'https://ng.example.test');
  assert.equal(f.delivery, undefined);
  f.update({ passwordHash: null, enabled: false });
  await f.recovery.invite('test-user', 'https://ng.example.test');
  assert.equal(f.delivery, undefined);
  f.update({ enabled: true });
  await assert.rejects(f.recovery.invite('test-user', 'http://localhost:3003'));
  assert.equal(f.delivery, undefined);
  await f.recovery.invite('test-user', 'https://ng.example.test');
  const { url, invitation, email } = f.delivery;
  assert.equal(invitation, true);
  assert.equal(email, expectedIdentity.email);
  const link = new URL(url);
  assert.equal(link.origin, 'https://ng.example.test');
  assert.equal(link.pathname, '/auth/password/reset');
  const token = link.searchParams.get('token');
  assert.equal((await f.recovery.inspect(token)).valid, true);
  let signIn;
  f.onNotify(async (_user, origin) => {
    signIn = origin;
  });
  assert.equal(await f.recovery.complete(token, password), true);
  assert.equal(signIn, 'https://ng.example.test/');
  assert.equal(await f.recovery.complete(token, password), false);
});

test('invitation and recovery reject local and unsupported origins before sending email', async () => {
  const f = fixture();
  f.update({ passwordHash: null });
  for (const origin of [
    '',
    'http://localhost:3003',
    'https://localhost:3003',
    'https://LOCALHOST.',
    'https://app.localhost',
    'https://127.0.0.2',
    'https://2130706433',
    'https://0.0.0.0',
    'https://[::1]',
    'https://[::]',
    'https://[::ffff:127.0.0.1]',
    'ftp://ui.example.test',
    'http://127.0.0.2',
    'http://0.0.0.0',
    'http://[::1]',
    'http://ui.example.test/path',
    'https://ui.example.test/path',
    'https://ui.example.test/?token=bad',
    'https://user:pass@ui.example.test',
  ]) {
    await assert.rejects(f.issue(expectedIdentity.username, origin), /Invalid trusted UI/);
    await assert.rejects(f.recovery.invite('test-user', origin), /Invalid trusted UI/);
    assert.equal(f.delivery, undefined, origin);
  }
});

test('HTTP and HTTPS invitation and recovery preserve the configured UIS origin', async () => {
  for (const origin of [
    'https://manatos.example-tailnet.ts.net:3003',
    'http://100.64.1.2:3002',
    'http://100.109.95.76:3002',
    'http://100.109.95.76:3003',
    'http://ui.example.test',
  ]) {
    const f = fixture();
    f.update({ passwordHash: null });
    await f.recovery.invite('test-user', origin);
    assert.equal(new URL(f.delivery.url).origin, origin);
    const invitation = new URL(f.delivery.url);
    assert.equal(invitation.pathname, '/auth/password/reset');
    assert.equal(f.delivery.invitation, true);
    let signIn;
    f.onNotify(async (_user, url) => {
      signIn = url;
    });
    assert.equal(await f.recovery.complete(invitation.searchParams.get('token'), password), true);
    assert.equal(signIn, `${origin}/`);
    const token = await f.issue(expectedIdentity.username, origin);
    assert.equal(new URL(f.delivery.url).origin, origin);
    assert.equal(await f.recovery.complete(token, password), true);
    assert.equal(signIn, `${origin}/`);
  }
});

function deferred() {
  let resolve;
  const promise = new Promise((ok) => {
    resolve = ok;
  });
  return { promise, resolve };
}

test('F2 out-of-order SMTP completion cannot replace a newer delivered recovery credential', async () => {
  const f = fixture();
  const deliveries = [];
  const entered = [deferred(), deferred()];
  const finished = [deferred(), deferred()];
  f.onSend(async (token) => {
    const index = deliveries.push(token) - 1;
    entered[index].resolve();
    await finished[index].promise;
  });
  const first = f.recovery.request(expectedIdentity.username, 'https://ui.example.test');
  await entered[0].promise;
  const second = f.recovery.request(expectedIdentity.username, 'https://ui.example.test');
  await entered[1].promise;
  finished[1].resolve();
  await second;
  assert.equal((await f.recovery.inspect(deliveries[1])).valid, true);
  finished[0].resolve();
  await first;
  assert.equal((await f.recovery.inspect(deliveries[0])).valid, false);
  assert.equal((await f.recovery.inspect(deliveries[1])).valid, true);
});

test('F2 failed replacement delivery preserves the earlier usable credential', async () => {
  const f = fixture();
  const original = await f.issue();
  f.onSend(async () => {
    throw new Error('SMTP failed');
  });
  await assert.rejects(f.issue(), /SMTP failed/);
  assert.equal((await f.recovery.inspect(original)).valid, true);
});

test('F2 successful password completion fences a delayed SMTP operation', async () => {
  const f = fixture();
  const original = await f.issue();
  const entered = deferred();
  const finished = deferred();
  let delayedToken;
  f.onSend(async (token) => {
    delayedToken = token;
    entered.resolve();
    await finished.promise;
  });
  const pending = f.issue();
  await entered.promise;
  assert.equal(await f.recovery.complete(original, password), true);
  finished.resolve();
  await pending;
  assert.equal((await f.recovery.inspect(delayedToken)).valid, false);
  f.onSend(async () => {});
  assert.equal((await f.recovery.inspect(await f.issue())).valid, true);
});

test('F2 distinct replacement credentials cannot concurrently change one password', async () => {
  const f = fixture();
  const original = await f.issue();
  const entered = deferred();
  const finish = deferred();
  f.beforeWrite(async () => {
    entered.resolve();
    await finish.promise;
  });
  const first = f.recovery.complete(original, password);
  await entered.promise;
  const replacement = await f.issue();
  assert.equal(await f.recovery.complete(replacement, password), false);
  finish.resolve();
  assert.equal(await first, true);
  assert.equal((await f.recovery.inspect(replacement)).valid, false);
  assert.equal(f.writes, 1);
});

test('F6 a password write invalidates prior recovery credentials, including first-password setup', async () => {
  for (const passwordHash of ['SECRET_HASH', null]) {
    const f = fixture();
    f.update({ passwordHash });
    const token = await f.issue();
    f.update({ passwordHash: 'new-salted-hash' });
    assert.deepEqual(await f.recovery.inspect(token), { valid: false });
    assert.equal(await f.recovery.complete(token, password), false);
    assert.equal(f.writes, 0);
    const fresh = await f.issue();
    assert.equal((await f.recovery.inspect(fresh)).valid, true);
    assert.equal(await f.recovery.complete(fresh, password), true);
    assert.equal(f.writes, 1);
  }
});

test('F6 password changes during recovery hashing fail at the transactional write boundary', async () => {
  const f = fixture();
  const token = await f.issue();
  f.beforeWrite(async () => f.update({ passwordHash: 'other-committed-hash' }));
  assert.equal(await f.recovery.complete(token, password), false);
  assert.equal(f.writes, 0);
  assert.deepEqual(await f.recovery.inspect(token), { valid: false });
});

test('F6 SMTP completion after a password write cannot publish a stale ticket or revoke a fresh one', async () => {
  for (const newer of [false, true]) {
    const f = fixture();
    const entered = deferred();
    const finished = deferred();
    let staleToken;
    f.onSend(async (token) => {
      staleToken = token;
      entered.resolve();
      await finished.promise;
    });
    const pending = f.issue();
    await entered.promise;
    f.update({ passwordHash: 'new-salted-hash' });
    f.onSend(async () => {});
    const fresh = newer ? await f.issue() : undefined;
    finished.resolve();
    await pending;
    assert.deepEqual(await f.recovery.inspect(staleToken), { valid: false });
    if (fresh) assert.equal((await f.recovery.inspect(fresh)).valid, true);
  }
});

test('F6 completion cleanup does not revoke a link issued for the newly committed password', async () => {
  const f = fixture();
  const original = await f.issue();
  let fresh;
  f.afterWrite(async () => {
    fresh = await f.issue();
  });
  assert.equal(await f.recovery.complete(original, password), true);
  assert.deepEqual(await f.recovery.inspect(original), { valid: false });
  assert.equal((await f.recovery.inspect(fresh)).valid, true);
});
