/** API->CTX2 parity: expired HTTP ALS is not the same as true background work.
 * These cases reproduce the pre-migration storage/calculation execution contract.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { apiContextRuntime } from '../dist/context/api-context-runtime.js';
import { runStorageOperation } from '../dist/storage/execution-context.js';
import { materializePersistedCalculations } from '../dist/storage/persisted-calculation.js';

const request = (name, fn) =>
  apiContextRuntime.runRequest(name, { method: 'POST', path: '/parity' }, fn);
const adapter = 'in-memory-json';
const metadata = {
  key: 'ctx2-migration-parity',
  fieldDefinition: {
    value: { key: 'value', type: 'number' },
    computed: {
      key: 'computed',
      type: 'number',
      calculation: { expression: 'value + 1', persisted: true },
    },
  },
};
const resolver = {
  async getById() {
    return null;
  },
};
const calculate = () =>
  materializePersistedCalculations(metadata, { value: 3, computed: 0 }, resolver);
const deferred = () => {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

test('true background STORAGE remains supported without an HTTP execution scope', async () => {
  assert.equal(apiContextRuntime.currentPath(), null);
  let called = 0;
  assert.equal(
    await runStorageOperation(adapter, 'background', () => {
      called++;
      return 42;
    }),
    42,
  );
  assert.equal(called, 1);
  assert.equal(apiContextRuntime.currentPath(), null);
});

test('true background persisted calculations retain their existing record evaluator', async () => {
  assert.deepEqual(await calculate(), { value: 3, computed: 4 });
  assert.equal(apiContextRuntime.currentPath(), null);
});

test('live request STORAGE and CALCULATION retain request ancestry and results', async () => {
  await request('active-parity', async () => {
    const owner = apiContextRuntime.currentOwnership();
    assert(owner);
    try {
      assert.equal(
        await runStorageOperation(adapter, 'active', async () => {
          assert.ok(apiContextRuntime.currentPath()?.startsWith(owner.requestNode.getPath()));
          assert.equal(apiContextRuntime.currentLevel()?.getNode('#api'), owner.requestNode);
          assert.deepEqual(await calculate(), { value: 3, computed: 4 });
          return 17;
        }),
        17,
      );
      assert.equal(apiContextRuntime.currentPath(), owner.requestNode.getPath());
    } finally {
      apiContextRuntime.endRequest(owner);
    }
  });
  assert.equal(apiContextRuntime.tree().getChild('api').getChildren().length, 0);
});

test('expired HTTP execution must NOT run NEW STORAGE business code as background', async () => {
  let effects = 0;
  await request('expired-storage-parity', async () => {
    const owner = apiContextRuntime.currentOwnership();
    assert.equal(apiContextRuntime.endRequest(owner), true);
    await Promise.resolve();
    assert.equal(apiContextRuntime.currentPath(), null); // CTX2 owns no live physical node.
    await assert.rejects(
      runStorageOperation(adapter, 'post-response-new-work', () => {
        effects++;
        return 42;
      }),
      /Nested API CTX level requires an active API request/,
    );
  });
  assert.equal(effects, 0, 'expired HTTP work must not commit a new side effect');
});

test('expired HTTP execution must NOT materialize NEW persisted CALCULATION work as background', async () => {
  await request('expired-calculation-parity', async () => {
    const owner = apiContextRuntime.currentOwnership();
    assert.equal(apiContextRuntime.endRequest(owner), true);
    await Promise.resolve();
    assert.equal(apiContextRuntime.currentPath(), null);
    await assert.rejects(calculate(), /Nested API CTX level requires an active API request/);
  });
});

test('a disposed nested operation cannot restart STORAGE even while its HTTP root remains live', async () => {
  await request('expired-child-parity', async () => {
    const owner = apiContextRuntime.currentOwnership();
    const release = deferred();
    const observed = deferred();
    let effects = 0;
    try {
      await apiContextRuntime.runLevel({ name: 'completed-operation' }, async () => {
        // Inherit the nested operation's ALS now; resume only after its node is deleted.
        void (async () => {
          await release.promise;
          try {
            await runStorageOperation(adapter, 'too-late', () => {
              effects++;
              return 'bad';
            });
            observed.release('executed');
          } catch {
            observed.release('rejected');
          }
        })();
      });
      release.release();
      assert.equal(await observed.promise, 'rejected');
      assert.equal(effects, 0);
      assert.equal(apiContextRuntime.currentPath(), owner.requestNode.getPath());
    } finally {
      release.release();
      apiContextRuntime.endRequest(owner);
    }
  });
});

test('already-started STORAGE operation still completes after request disposal', async () => {
  const entered = deferred(),
    finish = deferred();
  let owner;
  const work = request('in-flight-parity', async () => {
    owner = apiContextRuntime.currentOwnership();
    return runStorageOperation(adapter, 'already-started', async () => {
      entered.release();
      await finish.promise;
      return 'completed';
    });
  });
  try {
    await entered.promise;
    assert.equal(apiContextRuntime.endRequest(owner), true);
  } finally {
    finish.release();
  }
  assert.equal(await work, 'completed');
  assert.equal(apiContextRuntime.tree().getChild('api').getChildren().length, 0);
});

test('expired A cannot start STORAGE while concurrent live B continues normally', async () => {
  const bEntered = deferred(),
    bFinish = deferred();
  let aOwner,
    bOwner,
    aEffects = 0;
  const a = request('same-header', async () => {
    aOwner = apiContextRuntime.currentOwnership();
    await bEntered.promise;
    assert.equal(apiContextRuntime.endRequest(aOwner), true);
    await Promise.resolve();
    await assert.rejects(
      runStorageOperation(adapter, 'expired-A', () => {
        aEffects++;
        return 'bad';
      }),
      /Nested API CTX level requires an active API request/,
    );
  });
  const b = request('same-header', async () => {
    bOwner = apiContextRuntime.currentOwnership();
    try {
      return await runStorageOperation(adapter, 'live-B', async () => {
        bEntered.release();
        await bFinish.promise;
        assert.equal(apiContextRuntime.currentLevel()?.getNode('#api'), bOwner.requestNode);
        return 'good';
      });
    } finally {
      apiContextRuntime.endRequest(bOwner);
    }
  });
  try {
    await a;
    assert.equal(aEffects, 0);
    assert.equal(apiContextRuntime.tree().getChild('api')?.getChildren().length, 1);
  } finally {
    bFinish.release();
  }
  assert.equal(await b, 'good');
  assert.equal(apiContextRuntime.tree().getChild('api').getChildren().length, 0);
});
