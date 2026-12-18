import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiContextRuntime, createApiRootContext } from '../dist/context/api-context-runtime.js';
import { sanitizeDiagnosticValue } from '../dist/context/api-context-snapshot.js';

const caller = { source: 'api-security-test' };
const request = (api, id, fn) => api.runRequest(id, { method: 'POST', path: '/security' }, fn);
const subject = (name) => ({ userId: name, userName: name, role: 'Admin' });

test('API evaluator cannot read another concurrent request by absolute, alias or computed path', async () => {
  const api = new ApiContextRuntime();
  let releaseB, informB;
  const ready = new Promise((resolve) => (informB = resolve));
  const waiting = new Promise((resolve) => (releaseB = resolve));
  const b = request(api, 'same-external-id', async () => {
    const own = api.currentOwnership();
    api.setUser(subject('Bob'));
    api.setPlatform('protocrm');
    informB(own);
    await waiting;
    assert.equal(
      api.evaluateExpression(
        '$enums.SysBOPrincipalType.values.Company.canHaveParent',
        own.requestNode,
        caller,
      ),
      false,
    );
    api.endRequest(own);
  });
  const other = await ready;
  try {
    await request(api, 'same-external-id', async () => {
      const own = api.currentOwnership();
      api.setUser(subject('Alice'));
      api.setPlatform('panoptes');
      await api.runLevel(
        { name: 'storage', data: { foreign: `level-${other.internalId}` } },
        async (level) => {
          assert.strictEqual(level.getNode('#api'), own.requestNode);
          assert.equal(api.evaluateExpression('$user.fields.name.value', level, caller), 'Alice');
          assert.equal(
            api.evaluateExpression(
              '$enums.SysBOPrincipalType.values.Company.canHaveParent',
              level,
              caller,
            ),
            true,
          );
          assert.equal(
            api.evaluateExpression(
              '$runtime.enums.SysBOPrincipalType.values.Company.canHaveParent',
              level,
              caller,
            ),
            true,
          );
          assert.equal(
            api.evaluateExpression(
              '$entities.sysPrincipals.metadata.fieldDefinition.companyRole.type',
              level,
              caller,
            ),
            'enum',
          );
          assert.equal(
            await api.evaluateExpressionAsync(
              '$enums.SysBOPrincipalType.values.Company.canHaveParent',
              level,
              caller,
            ),
            true,
          );
          for (const expr of [
            `ctx.api["level-${other.internalId}"].user.fields.name.value`,
            `$api["level-${other.internalId}"].user.fields.name.value`,
            'ctx.api.(data.foreign).user.fields.name.value',
            'FirstCtx(ctx.api)',
            'ctx.api["level-nonexistent-guess"].user',
          ]) {
            assert.throws(
              () => api.evaluateExpression(expr, level, caller),
              /API CTX|outside the current request|request-scoped/,
              `untrusted expression ${expr}`,
            );
          }
          await Promise.resolve();
          assert.throws(
            () => api.evaluateExpression(`$api["level-${other.internalId}"].user`, level, caller),
            /API CTX/,
          );
        },
      );
      api.endRequest(own);
    });
  } finally {
    releaseB();
    await b;
  }
});

test('cyclic and opaque native input cannot retain raw credential-bearing objects', async () => {
  const api = new ApiContextRuntime();
  const object = { password: 'never-expose', token: 'private-token' };
  object.self = object;
  class Payload {
    password = 'class-password';
  }
  await request(api, 'secret', async () => {
    const own = api.currentOwnership();
    await api.runLevel(
      { name: 'storage', resources: { object, payload: new Payload(), fn: () => object } },
      async (node) => {
        const tree = node.getChild('resources');
        assert.equal(tree.getNode('object.password').getValue(), '[REDACTED]');
        assert.equal(tree.getNode('object.token').getValue(), '[REDACTED]');
        assert.equal(tree.getNode('object.self').getValue(), '[Circular]');
        assert.equal(tree.getNode('payload').getValue(), '[Opaque Object]');
        assert.equal(tree.getNode('fn').getValue(), '[Function]');
        assert.ok(!JSON.stringify(api.currentRequestSnapshot().context).includes('never-expose'));
        assert.ok(!JSON.stringify(api.currentRequestSnapshot().context).includes('class-password'));
      },
    );
    api.endRequest(own);
  });
});

test('decorated and sparse arrays preserve indexes, named properties and holes', async () => {
  const api = new ApiContextRuntime();
  const arr = new Array(4);
  arr[0] = 'first';
  arr.extra = 'named';
  arr.accessToken = 'sensitive';
  await request(api, 'array', async () => {
    const own = api.currentOwnership();
    await api.runLevel({ name: 'storage', data: { arr } }, async (node) => {
      const arrayNode = node.getNode('data.arr');
      assert.equal(arrayNode.getChild(0).getValue(), 'first');
      assert.equal(arrayNode.getChild('extra').getValue(), 'named');
      assert.equal(arrayNode.getChild('accessToken').getValue(), '[REDACTED]');
      const snapshot = api.currentRequestSnapshot().context;
      const snapshotArray = snapshot['level-' + node.getChild('id').getValue()].data.arr;
      assert.equal(snapshotArray.length, 4);
      assert.equal(3 in snapshotArray, false);
      assert.equal(snapshotArray.extra, 'named');
      assert.equal(snapshotArray.accessToken, '[REDACTED]');
      const encoded = sanitizeDiagnosticValue(snapshotArray);
      assert.equal(encoded.$properties.extra, 'named');
      assert.equal(encoded.$array.length, 4);
      assert.equal(encoded.$properties.accessToken, '[REDACTED]');
    });
    api.endRequest(own);
  });
});

test('diagnostic sanitizer terminates on circular arrays, mixed cycles and accessor objects', () => {
  const array = [];
  array.push(array);
  array.extra = { clientSecret: 'hidden' };
  const sanitized = sanitizeDiagnosticValue(array);
  assert.equal(sanitized.$array[0], '[Circular]');
  assert.equal(sanitized.$properties.extra.clientSecret, '[REDACTED]');
  assert.ok(JSON.stringify(sanitized).includes('extra'));
  const sparse = new Array(5);
  sparse[1] = 'present';
  assert.equal(sanitizeDiagnosticValue(sparse).length, 5);
  let called = false;
  const object = {};
  Object.defineProperty(object, 'lookup', {
    enumerable: true,
    get() {
      called = true;
      throw Error('getter called');
    },
  });
  assert.equal(sanitizeDiagnosticValue(object).lookup, '[Accessor]');
  assert.equal(called, false);
});

test('diagnostic projection failure never prevents request or nested-operation deletion', async () => {
  let delivered = 0;
  const capture = {
    prepareRequest: () => () => delivered++,
    prepareLevel: () => () => delivered++,
  };
  const api = new ApiContextRuntime(createApiRootContext(), capture);
  await request(api, 'projection', async () => {
    const own = api.currentOwnership();
    await api.runLevel({ name: 'STORAGE', diagnosticGroup: 'storage' }, async (node) => {
      node.getChildren = () => {
        throw Error('projection failed');
      };
    });
    assert.equal(
      own.requestNode.getChildren().filter((n) => String(n.getName()).startsWith('level-')).length,
      0,
    );
    own.requestNode.getChildren = () => {
      throw Error('request projection failed');
    };
    assert.equal(api.endRequest(own), true);
  });
  assert.equal(api.tree().getChild('api').getChildren().length, 0);
  assert.equal(delivered, 0);
});

test('API dependency observations reject foreign paths and global dynamic API watches', async () => {
  const api = new ApiContextRuntime();
  let release, ready;
  const untilDone = new Promise((resolve) => (release = resolve));
  const prepared = new Promise((resolve) => (ready = resolve));
  const b = request(api, 'duplicate', async () => {
    const own = api.currentOwnership();
    api.setUser(subject('Bob'));
    ready(own);
    await untilDone;
    api.endRequest(own);
  });
  const other = await prepared;
  try {
    await request(api, 'duplicate', async () => {
      const own = api.currentOwnership();
      api.setUser(subject('Alice'));
      api.setPlatform('panoptes');
      await api.runLevel(
        { name: 'calc', data: { foreign: `level-${other.internalId}` } },
        async (node) => {
          assert.throws(
            () =>
              api.observeExpressionDependencies(
                node,
                `ctx.api["level-${other.internalId}"].user.fields.name.value`,
                () => {},
              ),
            /watch denied/,
          );
          assert.throws(
            () =>
              api.observeExpressionDependencies(
                node,
                'ctx.api.(data.foreign).user.fields.name.value',
                () => {},
              ),
            /watch denied/,
          );
          const changes = [];
          const observer = api.observeExpressionDependencies(node, '$user.fields.name.value', (e) =>
            changes.push(e.path),
          );
          assert.ok(observer.getPlan().watches.length > 0);
          assert.ok(observer.getPlan().watches.every((w) => !w.path.includes(other.internalId)));
          own.requestNode.getNode('user.fields.name.value').setValue('Alice2');
          assert.ok(changes.length >= 1);
          observer.dispose();
          assert.equal(observer.isDisposed(), true);
        },
      );
      api.endRequest(own);
    });
  } finally {
    release();
    await b;
  }
});

test('API async evaluator invalidates its bound owner if request ends before completion', async () => {
  const api = new ApiContextRuntime();
  await request(api, 'async-owner', async () => {
    const owner = api.currentOwnership();
    const pending = api.evaluateExpressionAsync('1 + 2', owner.requestNode, caller);
    assert.equal(api.endRequest(owner), true);
    await assert.rejects(pending, /owner|deleted|detached|outside the current request/);
  });
});

test('diagnostic HTTP response falls back to original body when projection unexpectedly fails', async () => {
  const { apiContextRuntime } = await import('../dist/context/api-context-runtime.js');
  const { requestDiagnosticsMiddleware } =
    await import('../dist/http/middleware/request-diagnostics.js');
  const { EventEmitter } = await import('node:events');
  class Response extends EventEmitter {
    headers = { 'x-request-id': 'correlation' };
    body;
    getHeader(name) {
      return this.headers[name.toLowerCase()];
    }
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
      return this;
    }
    vary() {}
    json(value) {
      this.body = value;
      this.emit('finish');
      return this;
    }
    send(value) {
      this.body = value;
      this.emit('finish');
      return this;
    }
  }
  await apiContextRuntime.runRequest(
    'correlation',
    { method: 'GET', path: '/diagnostic' },
    async () => {
      const owner = apiContextRuntime.currentOwnership();
      const res = new Response();
      const req = { header: () => 'true', auth: { role: 'Admin' } };
      const previous = apiContextRuntime.currentRequestSnapshot;
      try {
        requestDiagnosticsMiddleware(req, res, () => {});
        apiContextRuntime.currentRequestSnapshot = () => {
          throw new Error('snapshot projection');
        };
        res.json({ ok: true });
        assert.deepEqual(res.body, { ok: true });
      } finally {
        apiContextRuntime.currentRequestSnapshot = previous;
        apiContextRuntime.endRequest(owner);
      }
    },
  );
});

test('logger sanitization handles circular diagnostic arrays without altering request behavior', async () => {
  const { logger } = await import('../dist/logging/logger.js');
  const events = [];
  const unsubscribe = logger.subscribe((entry) => events.push(entry));
  const values = [];
  values.push(values);
  try {
    assert.doesNotThrow(() => logger.info('circular-array', { payload: values }));
    const entry = events.at(-1);
    assert.equal(entry.payload[0], '[Circular]');
    assert.equal(JSON.stringify(entry).includes('private-secret'), false);
  } finally {
    unsubscribe();
  }
});

function gate() {
  let open;
  const promise = new Promise((resolve) => {
    open = resolve;
  });
  return { promise, open: () => open() };
}

async function waitForEntered(gates, tasks) {
  await Promise.race([
    Promise.all(gates),
    ...tasks.map((task) =>
      task.then(
        () => {
          throw new Error('worker completed before entering its synchronization gate');
        },
        (error) => {
          throw error;
        },
      ),
    ),
  ]);
}

test('two concurrent request-scoped observers deliver only owner events and retain callback ALS', async () => {
  const api = new ApiContextRuntime();
  const ready = { A: gate(), B: gate() };
  const finish = { A: gate(), B: gate() };
  const changes = { A: [], B: [] };
  const owners = new Map();
  const mutate = new Map();
  const tasks = Object.fromEntries(
    ['A', 'B'].map((name) => [
      name,
      request(api, 'same-correlation', async () => {
        const owner = api.currentOwnership();
        owners.set(name, owner);
        try {
          api.setUser(subject(name));
          await api.runLevel({ name: 'CALCULATION' }, async (node) => {
            const observer = api.observeExpressionDependencies(
              node,
              '$user.fields.name.value',
              (event) => {
                assert.equal(api.currentInternalRequestId(), owner.internalId);
                changes[name].push(event.path);
              },
            );
            try {
              mutate.set(name, (value) =>
                owner.requestNode.getNode('user.fields.name.value').setValue(value),
              );
              assert.ok(
                observer.getPlan().watches.every((w) => !w.path.includes('level-nonexistent')),
              );
              ready[name].open();
              await finish[name].promise;
            } finally {
              observer.dispose();
            }
          });
        } finally {
          api.endRequest(owner);
        }
      }),
    ]),
  );
  try {
    await waitForEntered([ready.A.promise, ready.B.promise], Object.values(tasks));
    assert.notEqual(owners.get('A').internalId, owners.get('B').internalId);
    mutate.get('A')('A-2');
    assert.ok(changes.A.length > 0, 'A must observe its own mutation');
    assert.equal(changes.B.length, 0, 'B must not observe A');
    mutate.get('B')('B-2');
    assert.ok(changes.B.length > 0, 'B must observe its own mutation');
    const aCount = changes.A.length;
    finish.A.open();
    await tasks.A;
    assert.equal(api.tree().getChild('api').getChildren().length, 1);
    mutate.get('B')('B-3');
    assert.equal(changes.A.length, aCount, 'A callback cannot rebind to live B');
    assert.equal(changes.B.length > 1, true);
    finish.B.open();
    await tasks.B;
    assert.equal(api.tree().getChild('api').getChildren().length, 0);
  } finally {
    finish.A.open();
    finish.B.open();
    await Promise.allSettled(Object.values(tasks));
  }
});

test('late nested A callback cannot acquire B context after A is removed during overlap', async () => {
  const api = new ApiContextRuntime();
  const aReady = gate(),
    bReady = gate();
  const lateA = gate(),
    finishB = gate();
  const owners = {};
  const a = request(api, 'duplicate', async () => {
    const owner = api.currentOwnership();
    owners.A = owner;
    api.setUser(subject('Alice'));
    api.setPlatform('panoptes');
    await api.runLevel({ name: 'CALCULATION' }, async (node) => {
      aReady.open();
      await lateA.promise;
      assert.throws(
        () => api.evaluateExpression('$user.fields.name.value', node, caller),
        /owned by the current request/,
      );
      assert.strictEqual(api.currentOwnership(), null);
    });
    assert.equal(api.endRequest(owner), false);
  });
  const b = request(api, 'duplicate', async () => {
    const owner = api.currentOwnership();
    owners.B = owner;
    try {
      api.setUser(subject('Bob'));
      bReady.open();
      await finishB.promise;
      assert.equal(
        api.evaluateExpression('$user.fields.name.value', owner.requestNode, caller),
        'Bob',
      );
    } finally {
      api.endRequest(owner);
    }
  });
  try {
    await waitForEntered([aReady.promise, bReady.promise], [a, b]);
    assert.notStrictEqual(owners.A.requestNode, owners.B.requestNode);
    assert.equal(api.endRequest(owners.A), true);
    assert.equal(api.tree().getChild('api').getChildren().length, 1);
    lateA.open();
    await a;
    assert.strictEqual(
      api.tree().getChild('api').getChild(`level-${owners.B.internalId}`),
      owners.B.requestNode,
    );
    finishB.open();
    await b;
    assert.equal(api.tree().getChild('api').getChildren().length, 0);
  } finally {
    lateA.open();
    finishB.open();
    await Promise.allSettled([a, b]);
  }
});
