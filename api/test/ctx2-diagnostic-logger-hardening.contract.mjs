/** Permanent API/CTX2 noninterference and logger security regressions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ApiContextRuntime } from '../dist/context/api-context-runtime.js';
import { logger } from '../dist/logging/logger.js';

const run = (api, fn) =>
  api.runRequest('external-correlation', { method: 'POST', path: '/diagnostic' }, fn);
function eventsOf(action) {
  const entries = [];
  const cancel = logger.subscribe((entry) => entries.push(entry));
  try {
    action();
    return entries;
  } finally {
    cancel();
  }
}

function hostileProxy(trap) {
  return new Proxy(
    { value: 7 },
    {
      [trap]() {
        throw Error(`hostile ${trap}`);
      },
    },
  );
}

test('optional native CTX diagnostic values are best-effort: hostile proxies cannot veto business callback', async () => {
  const api = new ApiContextRuntime();
  const revoked = Proxy.revocable({ a: 1 }, {});
  revoked.revoke();
  const inputs = [
    hostileProxy('getPrototypeOf'),
    hostileProxy('ownKeys'),
    hostileProxy('getOwnPropertyDescriptor'),
    revoked.proxy,
  ];
  await run(api, async () => {
    const owner = api.currentOwnership();
    for (const input of inputs) {
      let executed = 0;
      const result = await api.runLevel(
        { name: 'STORAGE', resources: { good: 'kept', bad: input }, data: { ok: 42 } },
        (node) => {
          executed++;
          assert.equal(node.getNode('resources.good').getValue(), 'kept');
          assert.equal(node.getNode('data.ok').getValue(), 42);
          assert.match(String(node.getNode('resources.bad').getValue()), /Unavailable|Opaque/);
          return 'business-value';
        },
      );
      assert.equal(result, 'business-value');
      assert.equal(executed, 1);
      assert.equal(
        owner.requestNode.getChildren().filter((x) => String(x.getName()).startsWith('level-'))
          .length,
        0,
      );
    }
    api.endRequest(owner);
  });
  assert.equal(api.tree().getChild('api').getChildren().length, 0);
});

test('logger never evaluates hostile top-level, array-element, or Error diagnostic getters', () => {
  let getterCalls = 0;
  const fields = {};
  Object.defineProperty(fields, 'unsafe', {
    enumerable: true,
    get() {
      getterCalls++;
      throw Error('top-field');
    },
  });
  const array = ['safe'];
  Object.defineProperty(array, '0', {
    enumerable: true,
    configurable: true,
    get() {
      getterCalls++;
      throw Error('array-field');
    },
  });
  class HostileError extends Error {
    get response() {
      getterCalls++;
      throw Error('error-response');
    }
  }
  assert.doesNotThrow(() =>
    eventsOf(() => {
      logger.info('top-fields', fields);
      logger.warn('array', { array });
      logger.error('error', { error: new HostileError('safe-message') });
      logger.info('proxy', { bad: hostileProxy('ownKeys') });
    }),
  );
  assert.equal(getterCalls, 0);
});

test('canonical log metadata cannot be forged; all API sensitive key classes are redacted', () => {
  const e = eventsOf(() =>
    logger.info('true-message', {
      timestamp: 'forged',
      level: 'fatal',
      requestId: 'forged',
      message: 'forged',
      connectionString: 'conn-pass',
      privateKey: 'private-pass',
      credential: 'cred-pass',
      sessionId: 'session-pass',
      payload: { accessToken: 'token-pass', nested: [{ clientSecret: 'client-pass' }] },
      safeField: 'visible',
    }),
  ).at(-1);
  assert.equal(e.message, 'true-message');
  assert.equal(e.level, 'info');
  assert.notEqual(e.requestId, 'forged');
  assert.notEqual(e.timestamp, 'forged');
  assert.equal(e.safeField, 'visible');
  for (const k of ['connectionString', 'privateKey', 'credential', 'sessionId'])
    assert.equal(e[k], '[REDACTED]');
  assert.equal(e.payload.accessToken, '[REDACTED]');
  assert.equal(e.payload.nested[0].clientSecret, '[REDACTED]');
  assert.ok(!JSON.stringify(e).includes('pass'));
});

test('logger per-event work and output are bounded for shared-reference DAGs and large strings', () => {
  let node = { leaf: 'end' };
  for (let i = 0; i < 18; i++) node = { left: node, right: node };
  const [entry] = eventsOf(() =>
    logger.info('shared-dag', { graph: node, large: 'x'.repeat(200_000) }),
  );
  const json = JSON.stringify(entry);
  assert.ok(json.length < 60_000, `event too large: ${json.length}`);
  assert.ok(json.includes('Truncated') || json.includes('Reference') || json.includes('Circular'));
});

test('logger subscribers cannot mutate nested event content observed by later subscribers', () => {
  const seen = [];
  const first = logger.subscribe((entry) => {
    try {
      entry.payload.nested.status = 'spoofed';
    } catch {
      /* Frozen subscriber payloads reject strict-mode mutation. */
    }
    try {
      entry.payload.nested.list[0] = 'spoofed';
    } catch {
      /* Frozen subscriber payloads reject strict-mode mutation. */
    }
  });
  const second = logger.subscribe((entry) => seen.push(entry));
  try {
    logger.info('subscribers', { payload: { nested: { status: 'original', list: ['original'] } } });
  } finally {
    first();
    second();
  }
  assert.equal(seen.length, 1);
  assert.equal(seen[0].payload.nested.status, 'original');
  assert.equal(seen[0].payload.nested.list[0], 'original');
});

test('SQL Server logger does not overwrite primary event message or dump hidden driver objects', () => {
  const source = readFileSync(
    new URL(
      '../src/storage/adapters/relational/server-rdbms/target-operations.ts',
      import.meta.url,
    ),
    'utf8',
  );
  assert.match(source, /driverMessage\s*:/);
  assert.doesNotMatch(source, /showHidden:\s*true/);
  assert.doesNotMatch(source, /driverDiagnostic:\s*driverDiagnostic\(error\)/);
});

test('actual SQL Server driver-error path preserves event identity, safe codes and bounded message', async () => {
  const Module = (await import('node:module')).default;
  const originalLoad = Module._load;
  const events = [];
  const cancel = logger.subscribe((entry) => events.push(entry));
  class Pool {
    constructor() {}
    async connect() {
      const error = new Error('Unable to connect; password="critical phrase"; driver unavailable');
      error.code = 'ECONN';
      error.connectionString = 'Server=local;Password=raw-hidden';
      throw error;
    }
    async close() {}
  }
  try {
    Module._load = function (request, ...rest) {
      if (request === 'mssql') return { ConnectionPool: Pool };
      return originalLoad.call(this, request, ...rest);
    };
    const { serverRdbmsTargetOperations } =
      await import('../dist/storage/adapters/relational/server-rdbms/target-operations.js');
    const operations = serverRdbmsTargetOperations('rdbms-sql-server');
    assert.ok(operations);
    await assert.rejects(
      operations.withPool(
        {
          transport: 'tedious',
          authentication: 'sql',
          server: 'localhost',
          userName: 'test',
          password: 'password',
        },
        'master',
        () => Promise.resolve(123),
      ),
      /SQL Server operation failed/,
    );
    const failure = events.find(
      (entry) => entry.level === 'error' && entry.message === 'SQL Server target operation failed',
    );
    assert.ok(failure, 'the authoritative event title should survive SQL detail');
    assert.equal(failure.driverMetadata.code, 'ECONN');
    const serialized = JSON.stringify(failure);
    assert.ok(!serialized.includes('critical'));
    assert.ok(!serialized.includes('phrase'));
    assert.ok(!serialized.includes('raw-hidden'));
    assert.match(failure.driverMessage, /ECONN/);
  } finally {
    Module._load = originalLoad;
    cancel();
  }
});

test('huge optional object is bounded before inspecting its property descriptors', async () => {
  const api = new ApiContextRuntime();
  const original = Object.fromEntries(Array.from({ length: 1100 }, (_, i) => ['field' + i, i]));
  let visited = 0;
  const huge = new Proxy(original, {
    getOwnPropertyDescriptor(target, key) {
      visited++;
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
  await run(api, async () => {
    const owner = api.currentOwnership();
    const result = await api.runLevel(
      { name: 'STORAGE', resources: { huge, neighbor: 5 } },
      (level) => {
        assert.equal(level.getNode('resources.huge').getValue(), '[Truncated Object]');
        assert.equal(level.getNode('resources.neighbor').getValue(), 5);
        return 99;
      },
    );
    assert.equal(result, 99);
    api.endRequest(owner);
  });
  assert.ok(visited < 100);
});

test('logger retains standard Error class names and useful diagnostic message', () => {
  const [entry] = eventsOf(() =>
    logger.warn('error-details', { error: new TypeError('meaningful') }),
  );
  assert.equal(entry.error.name, 'TypeError');
  assert.equal(entry.error.message, 'meaningful');
});

test('mandatory native CTX structure failures still propagate instead of being misclassified as diagnostics', async () => {
  const api = new ApiContextRuntime();
  await run(api, async () => {
    const owner = api.currentOwnership();
    const original = owner.requestNode.addChild;
    let executed = false;
    try {
      owner.requestNode.addChild = () => {
        throw new Error('native structural invariant');
      };
      await assert.rejects(
        api.runLevel({ name: 'STORAGE', resources: { optional: 'harmless' } }, () => {
          executed = true;
        }),
        /native structural invariant/,
      );
      assert.equal(executed, false);
    } finally {
      owner.requestNode.addChild = original;
      api.endRequest(owner);
    }
  });
});

test('hostile top-level proxy and own Error accessor never throw or stop other log subscribers', () => {
  let getterCalls = 0;
  const error = new Error('safe');
  Object.defineProperty(error, 'response', {
    enumerable: true,
    get() {
      getterCalls++;
      throw Error('accessor must never execute');
    },
  });
  const seen = [];
  const stop1 = logger.subscribe(() => {
    throw Error('failed observer');
  });
  const stop2 = logger.subscribe((entry) => seen.push(entry));
  try {
    assert.doesNotThrow(() => logger.warn('error-no-getters', { error }));
    assert.doesNotThrow(() => logger.warn('bad-root', hostileProxy('ownKeys')));
    assert.equal(getterCalls, 0);
    assert.equal(seen.length, 2);
    assert.equal(seen[0].error.response, '[Accessor]');
  } finally {
    stop1();
    stop2();
  }
});

test('logger output budget also bounds hostile property names, not only values', () => {
  const hugeKey = 'k'.repeat(200_000);
  const [entry] = eventsOf(() => logger.info('bounded-keys', { [hugeKey]: 'safe' }));
  assert.ok(JSON.stringify(entry).length < 60_000);
});
