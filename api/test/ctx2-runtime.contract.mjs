/** Native API CTX2 boundary tests, requiring only compiled API runtime and shared. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiContextRuntime, createApiRootContext } from '../dist/context/api-context-runtime.js';
import { evaluateExpression, recordEvalEnvironment } from '../../shared/dist/index.js';
import { createRuntimeUserPermissions } from '@manatos/shared/modern';

const create = () => new ApiContextRuntime();
const user = (name) => ({ userId: name, userName: name, role: 'Admin' });
const request = (api, callId, fn) => api.runRequest(callId, { method: 'POST', path: '/test' }, fn);

test('API root native physical tree canonical aliases and no global user', () => {
  const api = create(),
    root = api.tree();
  assert.deepEqual(
    root.getChildren().map((n) => n.getName()),
    ['system', 'company', 'api'],
  );
  assert.equal(root.getNode('ctx.runtime.user'), null);
  assert.equal(root.getNode('ctx.enums'), null);
  assert.equal(root.getNode('ctx.entities'), null);
  assert.equal(root.getNode('$enums'), null);
  assert.equal(root.getNode('$entities'), null);
  assert.equal(api.getContext().getNode('$user'), null);
  assert.strictEqual(api.getHost().getContext(), api.getContext());
  assert.ok(createApiRootContext().getRoot().getChild('api'));
});

test('external correlation ID never determines physical request ID', async () => {
  const api = create();
  const ids = await Promise.all(
    ['Alice', 'Bob'].map((name) =>
      request(api, 'duplicate-client-correlation', async () => {
        const owner = api.currentOwnership();
        assert(owner);
        assert.equal(api.currentCorrelationId(), 'duplicate-client-correlation');
        assert.match(owner.internalId, /^[a-f\d-]{36}$/i);
        assert.notEqual(owner.internalId, 'duplicate-client-correlation');
        assert.equal(
          api.tree().getChild('api').getChild(`level-${owner.internalId}`),
          owner.requestNode,
        );
        assert.strictEqual(owner.requestNode.getNode('#api'), owner.requestNode);
        assert.equal(owner.requestNode.getChild('id').getValue(), owner.internalId);
        api.setUser(user(name));
        await Promise.resolve();
        assert.equal(
          api.evaluateExpression('$user.fields.name.value', owner.requestNode, {
            source: 'api-test',
          }),
          name,
        );
        assert.equal(api.currentInternalRequestId(), owner.internalId);
        assert.equal(api.currentRequestSnapshot().context.user.fields.name.value, name);
        assert(api.endRequest(owner));
        assert.equal(api.currentPath(), null);
        return owner.internalId;
      }),
    ),
  );
  assert.notEqual(ids[0], ids[1]);
  assert.equal(api.tree().getChild('api').getChildren().length, 0);
});

test('nested storage/calculation remain actual descendants, #api is always HTTP request', async () => {
  const api = create();
  await request(api, 'correlation', async () => {
    const owner = api.currentOwnership();
    api.setUser(user('Admin'));
    const observed = await api.runLevel(
      { name: 'STORAGE', data: { marker: 'storage' } },
      async (storage) => {
        assert.strictEqual(storage.getParent(), owner.requestNode);
        assert.equal(storage.getChild('control').getChild('kind').getValue(), 'operation');
        return api.runLevel(
          { name: 'CALCULATION', resources: { empty: {}, list: [] } },
          async (calc) => {
            assert.strictEqual(calc.getParent(), storage);
            assert.strictEqual(calc.getNode('#api'), owner.requestNode);
            assert.strictEqual(calc.getNode('$user'), owner.requestNode.getChild('user'));
            assert.equal(
              api.evaluateExpression(
                "#api.id === $user.fields.id.value && data.marker === 'storage'",
                calc,
                { source: 'api-test' },
              ),
              false,
            );
            assert.equal(
              api.evaluateExpression(
                "$user.fields.name.value === 'Admin' && data.marker === 'storage'",
                calc,
                { source: 'api-test' },
              ),
              true,
            );
            assert.equal(calc.getNode('resources.empty').getValue() instanceof Object, true);
            assert.deepEqual(calc.getNode('resources.list').getValue(), []);
            assert.equal(api.currentPath(), calc.getPath());
            await Promise.resolve();
            assert.equal(api.currentPath(), calc.getPath());
            return [storage.getPath(), calc.getPath()];
          },
        );
      },
    );
    assert.ok(observed[1].startsWith(observed[0] + '['));
    assert.equal(
      owner.requestNode.getChildren().filter((n) => String(n.getName()).startsWith('level-'))
        .length,
      0,
    );
    assert(api.endRequest(owner));
  });
});

test('explicit evaluation from foreign request scope cannot bypass API ALS', async () => {
  const api = create();
  let aNode;
  await Promise.all([
    request(api, 'shared', async () => {
      const owner = api.currentOwnership();
      aNode = owner.requestNode;
      api.setUser(user('Alice'));
      await new Promise((resolve) => setTimeout(resolve, 8));
      assert.equal(
        api.evaluateExpression('$user.fields.name.value', aNode, { source: 'api-test' }),
        'Alice',
      );
      api.endRequest(owner);
    }),
    request(api, 'shared', async () => {
      const owner = api.currentOwnership();
      api.setUser(user('Bob'));
      await new Promise((resolve) => setTimeout(resolve, 12));
      assert.throws(
        () => api.evaluateExpression('$user.fields.name.value', aNode, { source: 'api-test' }),
        /owned by the current request/,
      );
      assert.equal(
        api.evaluateExpression('$user.fields.name.value', owner.requestNode, {
          source: 'api-test',
        }),
        'Bob',
      );
      api.endRequest(owner);
    }),
  ]);
});

test('closing A while asynchronous operation awaits does not affect B or a late output', async () => {
  const api = create();
  let wake, started;
  const pending = new Promise((resolve) => (wake = resolve));
  const reached = new Promise((resolve) => (started = resolve));
  const a = request(api, 'same-header', async () => {
    const owner = api.currentOwnership();
    api.setUser(user('Alice'));
    const task = api.runLevel({ name: 'STORAGE' }, async (node) => {
      started({ owner, node });
      await pending;
      assert.equal(api.currentPath(), null);
      assert.throws(
        () => api.evaluateExpression('$user', node, { source: 'test' }),
        /owned by the current request/,
      );
    });
    await task;
    return owner;
  });
  const { owner: aOwner, node } = await reached;
  const b = request(api, 'same-header', async () => {
    const owner = api.currentOwnership();
    api.setUser(user('Bob'));
    assert.strictEqual(owner.requestNode.getNode('$user'), owner.requestNode.getChild('user'));
    assert(api.endRequest(owner));
    return owner;
  });
  assert(api.endRequest(aOwner));
  wake();
  await a;
  await b;
  assert.equal(node.getParent(), null);
  assert.equal(api.tree().getChild('api').getChildren().length, 0);
});

test('duplicate or stale cleanup cannot delete another request branch', async () => {
  const api = create();
  let first, second;
  await Promise.all([
    request(api, 'duplicate', async () => {
      first = api.currentOwnership();
      await Promise.resolve();
      assert(api.endRequest(first));
    }),
    request(api, 'duplicate', async () => {
      second = api.currentOwnership();
      await Promise.resolve();
      assert(api.endRequest(second));
    }),
  ]);
  assert.notEqual(first.internalId, second.internalId);
  assert.equal(api.endRequest(first), false);
  assert.equal(api.endRequest(second), false);
  assert.equal(api.tree().getChild('api').getChildren().length, 0);
});

test('native request snapshots capture physical child values and nested content, not a raw mirror', async () => {
  const captures = [];
  const api = new ApiContextRuntime(createApiRootContext(), {
    prepareRequest(target) {
      return (context) => captures.push({ ...target, context });
    },
    prepareLevel(target) {
      return (context) => captures.push({ ...target, context });
    },
  });
  await request(api, 'private-correlation', async () => {
    const owner = api.currentOwnership();
    api.setUser(user('Admin'));
    const run = api.runLevel(
      {
        name: 'S',
        data: { container: { x: 7, empty: {} }, list: [{ n: 1 }] },
        diagnosticGroup: 'storage',
      },
      async (node) => {
        const physical = node.getNode('data.container.x');
        assert.equal(physical.getValue(), 7);
        return api.runLevel({ name: 'C', data: { secret: 'do-not-serialize' } }, async () => 'ok');
      },
    );
    assert.equal(await run, 'ok');
    const snap = api.currentRequestSnapshot();
    assert.equal(snap.context.user.fields.name.value, 'Admin');
    assert.equal(snap.callId, 'private-correlation');
    assert.equal(snap.internalId, owner.internalId);
    assert(api.endRequest(owner));
  });
  assert.equal(captures.length, 3);
  assert.equal(captures[0].context.data.secret, '[REDACTED]'); // native CTX never stores the secret
  assert.equal(captures[0].context.id !== undefined, true);
  assert.equal(captures.at(-1).context.user.fields.name.value, 'Admin');
  assert.equal(api.tree().getChild('api').getChildren().length, 0);
});

test('record evaluator stays distinct from CTX2 API and no request is fabricated', () => {
  const api = create();
  assert.equal(api.currentPath(), null);
  assert.equal(
    evaluateExpression(
      'amount * 3',
      { amount: 7 },
      { amount: 7 },
      { source: 'api-test' },
      { environment: recordEvalEnvironment },
    ),
    21,
  );
  assert.equal(api.tree().getNode('#api'), null);
});

test('API request rejection disposes its owned subtree without an orphan', async () => {
  const api = create();
  await assert.rejects(
    request(api, 'rejected', async () => {
      api.setUser(user('Admin'));
      await Promise.resolve();
      throw new Error('reject request');
    }),
    /reject request/,
  );
  assert.equal(api.tree().getChild('api').getChildren().length, 0);
});

test('inspectable native API nodes never store secret values supplied as diagnostic data', async () => {
  const api = create();
  await request(api, 'secret-test', async () => {
    const owner = api.currentOwnership();
    await api.runLevel(
      {
        name: 'STORAGE',
        resources: { connection: { password: 'raw-private', accessToken: 'raw-token' } },
        data: { clientSecret: 'raw-client' },
      },
      async (node) => {
        assert.equal(node.getNode('resources.connection.password').getValue(), '[REDACTED]');
        assert.equal(node.getNode('resources.connection.accessToken').getValue(), '[REDACTED]');
        assert.equal(node.getNode('data.clientSecret').getValue(), '[REDACTED]');
        assert.ok(!JSON.stringify(api.currentRequestSnapshot().context).includes('raw-private'));
        assert.ok(!JSON.stringify(api.currentRequestSnapshot().context).includes('raw-token'));
      },
    );
    api.endRequest(owner);
  });
});

/** Controlled gates make async interleavings observable without clock sleeps. */
function controlledGate() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release: () => release() };
}

/** Reject immediately if a worker fails or completes before reaching its gate. */
async function waitForGates(gates, tasks) {
  await Promise.race([
    Promise.all(gates),
    ...tasks.map((task) =>
      task.then(
        () => {
          throw new Error('worker finished before the synchronization barrier');
        },
        (error) => {
          throw error;
        },
      ),
    ),
  ]);
}

for (const finishFirst of ['Alice', 'Bob']) {
  test(`two concurrent nested requests with duplicate headers remain isolated when ${finishFirst} finishes first`, async () => {
    const api = create();
    const names = ['Alice', 'Bob'];
    const gates = Object.fromEntries(names.map((name) => [name, controlledGate()]));
    const entered = Object.fromEntries(names.map((name) => [name, controlledGate()]));
    const owners = new Map();
    const finished = new Set();
    const tasks = Object.fromEntries(
      names.map((name) => [
        name,
        request(api, 'duplicate-correlation', async () => {
          const owner = api.currentOwnership();
          owners.set(name, owner);
          try {
            api.setUser(user(name));
            await api.runLevel({ name: 'STORAGE', data: { marker: name } }, async (storage) =>
              api.runLevel({ name: 'CALCULATION' }, async (calculation) => {
                assert.strictEqual(calculation.getParent(), storage);
                assert.strictEqual(storage.getParent(), owner.requestNode);
                assert.strictEqual(calculation.getNode('#api'), owner.requestNode);
                assert.strictEqual(
                  calculation.getNode('$user'),
                  owner.requestNode.getChild('user'),
                );
                assert.equal(
                  api.evaluateExpression('$user.fields.name.value', calculation, {
                    source: 'test',
                  }),
                  name,
                );
                assert.equal(
                  api.evaluateExpression('data.marker', calculation, { source: 'test' }),
                  name,
                );
                entered[name].release();
                await gates[name].promise;
                assert.equal(api.currentInternalRequestId(), owner.internalId);
                assert.strictEqual(api.currentLevel(), calculation);
                assert.strictEqual(calculation.getNode('#api'), owner.requestNode);
                assert.equal(
                  api.evaluateExpression('$user.fields.name.value', calculation, {
                    source: 'test',
                  }),
                  name,
                );
                assert.equal(
                  api.evaluateExpression('data.marker', calculation, { source: 'test' }),
                  name,
                );
              }),
            );
          } finally {
            assert.equal(api.endRequest(owner), true);
            finished.add(name);
          }
        }),
      ]),
    );
    try {
      await waitForGates(
        names.map((name) => entered[name].promise),
        Object.values(tasks),
      );
      assert.notEqual(owners.get('Alice').internalId, owners.get('Bob').internalId);
      assert.notStrictEqual(owners.get('Alice').requestNode, owners.get('Bob').requestNode);
      assert.equal(api.tree().getChild('api').getChildren().length, 2);
      const other = finishFirst === 'Alice' ? 'Bob' : 'Alice';
      gates[finishFirst].release();
      await tasks[finishFirst];
      assert.deepEqual([...finished], [finishFirst]);
      assert.equal(api.tree().getChild('api').getChildren().length, 1);
      assert.strictEqual(
        api
          .tree()
          .getChild('api')
          .getChild(`level-${owners.get(other).internalId}`),
        owners.get(other).requestNode,
      );
      gates[other].release();
      await tasks[other];
      assert.equal(api.tree().getChild('api').getChildren().length, 0);
    } finally {
      for (const name of names) gates[name].release();
      await Promise.allSettled(Object.values(tasks));
    }
  });
}

test('sibling STORAGE operations within one request preserve separate async lexical scopes', async () => {
  const api = create();
  await request(api, 'same-request', async () => {
    const owner = api.currentOwnership();
    const entered = { left: controlledGate(), right: controlledGate() };
    const resume = { left: controlledGate(), right: controlledGate() };
    const nodes = new Map();
    const task = (name) =>
      api.runLevel({ name: 'STORAGE', data: { marker: name } }, async (node) => {
        nodes.set(name, node);
        assert.strictEqual(node.getNode('#api'), owner.requestNode);
        entered[name].release();
        await resume[name].promise;
        assert.strictEqual(api.currentLevel(), node);
        assert.equal(api.evaluateExpression('data.marker', node, { source: 'test' }), name);
        assert.strictEqual(node.getNode('#api'), owner.requestNode);
        return name;
      });
    const left = task('left');
    const right = task('right');
    try {
      await waitForGates([entered.left.promise, entered.right.promise], [left, right]);
      assert.notStrictEqual(nodes.get('left'), nodes.get('right'));
      assert.strictEqual(nodes.get('left').getParent(), owner.requestNode);
      assert.strictEqual(nodes.get('right').getParent(), owner.requestNode);
      resume.right.release();
      assert.equal(await right, 'right');
      assert.strictEqual(nodes.get('left').getParent(), owner.requestNode);
      resume.left.release();
      assert.equal(await left, 'left');
      assert.equal(
        owner.requestNode.getChildren().filter((n) => String(n.getName()).startsWith('level-'))
          .length,
        0,
      );
    } finally {
      resume.left.release();
      resume.right.release();
      await Promise.allSettled([left, right]);
      api.endRequest(owner);
    }
  });
});

test('stale owner from a finished request cannot close a new request with identical correlation', async () => {
  const api = create();
  const old = await request(api, 'reused', async () => {
    const owner = api.currentOwnership();
    assert.equal(api.endRequest(owner), true);
    return owner;
  });
  await request(api, 'reused', async () => {
    const replacement = api.currentOwnership();
    try {
      assert.notEqual(replacement.internalId, old.internalId);
      assert.notStrictEqual(replacement.requestNode, old.requestNode);
      assert.equal(api.endRequest(old), false);
      assert.strictEqual(
        api.tree().getChild('api').getChild(`level-${replacement.internalId}`),
        replacement.requestNode,
      );
    } finally {
      api.endRequest(replacement);
    }
  });
  assert.equal(api.tree().getChild('api').getChildren().length, 0);
});

test('one rejecting nested request does not delete its concurrent sibling request', async () => {
  const api = create();
  const entered = controlledGate();
  const allowFailure = controlledGate();
  const healthy = controlledGate();
  const sibling = request(api, 'same-header', async () => {
    const owner = api.currentOwnership();
    try {
      api.setUser(user('Bob'));
      entered.release();
      await healthy.promise;
      assert.strictEqual(owner.requestNode.getNode('#api'), owner.requestNode);
      assert.equal(
        api.evaluateExpression('$user.fields.name.value', owner.requestNode, { source: 'test' }),
        'Bob',
      );
    } finally {
      api.endRequest(owner);
    }
  });
  try {
    await waitForGates([entered.promise], [sibling]);
    const failing = request(api, 'same-header', async () => {
      await api.runLevel({ name: 'STORAGE' }, async () => {
        await allowFailure.promise;
        throw new Error('expected-operation-error');
      });
    });
    allowFailure.release();
    await assert.rejects(failing, /expected-operation-error/);
    assert.equal(api.tree().getChild('api').getChildren().length, 1);
    healthy.release();
    await sibling;
    assert.equal(api.tree().getChild('api').getChildren().length, 0);
  } finally {
    allowFailure.release();
    healthy.release();
    await Promise.allSettled([sibling]);
  }
});

test('API accepts the same canonical permission projection as modern UI, scoped to each request', async () => {
  const api = create();
  const permissions = createRuntimeUserPermissions(
    'Admin',
    { protocrm: { platformAccess: true }, panoptes: { platformAccess: true } },
    { 'sys-users': { read: true }, 'sys-guards': { read: true, create: true } },
  );
  const inspect = (name, projection) =>
    request(api, name, async () => {
      try {
        api.setUser({ ...user(name), ...(projection ? { permissions: projection } : {}) });
        const node = api.currentLevel().getNode('$user.permissions');
        await Promise.resolve();
        assert.equal(node.getValue(), undefined);
        assert.deepEqual(
          JSON.parse(JSON.stringify(node.snapshotValue())),
          projection ?? createRuntimeUserPermissions('Admin'),
        );
        assert.deepEqual(
          JSON.parse(JSON.stringify(api.currentRequestSnapshot().context.user.permissions)),
          projection ?? createRuntimeUserPermissions('Admin'),
        );
        if (projection) {
          assert.equal(
            node.getNode('platforms.common.entities["sys-users"].read').getValue(),
            true,
          );
          assert.equal(
            node.getNode('platforms.panoptes.entities["sys-guards"].create').getValue(),
            true,
          );
          assert.equal(node.getNode('platforms.panoptes.entities["sys-users"]'), null);
        } else {
          assert.equal(node.getNode('platforms.panoptes'), null);
        }
      } finally {
        api.endRequest();
      }
    });
  await Promise.all([inspect('Alice', permissions), inspect('Bob')]);
  assert.equal(api.getContext().getNode('$user'), null);
});
