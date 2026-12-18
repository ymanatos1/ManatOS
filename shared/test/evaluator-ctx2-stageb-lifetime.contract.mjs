/** Stage B re-audit: CTX2 root alias and structural read-lifetime correctness.
 * All races use explicit, awaited entityResolver operations; they require no
 * timers, subscriptions, or modification to legacy context behavior. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2, ctx2EvalEnvironment } from '../dist/context2/index.js';
import {
  evaluateExpression,
  evaluateExpressionAsync,
  recordEvalEnvironment,
} from '../dist/index.js';

const caller = { source: 'ctx2-stageb-lifetime' };
const sync = (root, scope, source) =>
  evaluateExpression(source, root, scope, caller, { environment: ctx2EvalEnvironment });
const asyncEval = (root, scope, source, execution = {}) =>
  evaluateExpressionAsync(
    source,
    { owner: 'ctx2-stageb', root, scope, capabilities: [], ...execution },
    caller,
    { environment: ctx2EvalEnvironment },
  );
const both = async (root, scope, expression, expected) => {
  assert.deepEqual(sync(root, scope, expression), expected);
  assert.deepEqual(await asyncEval(root, scope, expression), expected);
};
function delegate(root, scope, expression, getById) {
  return asyncEval(root, scope, expression, {
    capabilities: ['entityResolver'],
    entityResolver: { getById },
  });
}
function assertStale(promise) {
  return assert.rejects(promise, /CTX2.*(?:changed|deleted|detached|replaced|rebound|invalid)/i);
}
const fetchValue = "TraverseEntity('B', 'records', 'parent', 'id')";

// CTX2 owns `ctx`; ordinary records and transitional legacy CTX do not.
test('CTX2 ctx.* is a canonical root alias, including shadowing and sync/async', async () => {
  const root = new Ctx2().getRoot();
  root.addChild('a', 3);
  root.addChild('ctx').addChild('a', 99);
  const scope = root.addChild('scope');
  scope.addChild('a', 7);
  scope.addChild('ctx').addChild('a', 44);
  await both(root, scope, 'ctx.a', 3);
  await both(root, scope, 'ctx?.a', 3);
  await both(root, scope, 'ctx.scope.a', 7);
  await both(root, scope, 'a + ctx.a', 10);
  await both(root, scope, '$.a + ctx.a', 6);
});

test('ctx remains an ordinary record property under record and legacy environments', async () => {
  const root = { a: 3, ctx: { a: 17 } };
  assert.equal(
    evaluateExpression('ctx.a', root, root, caller, { environment: recordEvalEnvironment }),
    17,
  );
  assert.equal(
    await evaluateExpressionAsync(
      'ctx.a',
      { owner: 'record', root, scope: root, capabilities: [] },
      caller,
      { environment: recordEvalEnvironment },
    ),
    17,
  );
  assert.equal(evaluateExpression('ctx.a', root, root, caller), 17);
});

test('direct async CTX2 resolution rejects deleted or replaced dynamic-path nodes', async () => {
  for (const replace of [false, true]) {
    const root = new Ctx2().getRoot();
    const parent = root.addChild('rows');
    const leaf = parent.addChild('A', 8);
    const variable = {
      kind: 'variable',
      path: 'rows.(dynamic)',
      absolute: false,
      members: [
        'rows',
        { kind: 'dynamic-path', source: 'dynamic', expression: { kind: 'literal', value: 0 } },
      ],
    };
    await assertStale(
      ctx2EvalEnvironment.resolveVariableAsync(variable, root, root, {
        evaluateDynamicPath: async () => {
          // Reproduce a deletion scheduled after the lookup is allowed to run,
          // but before its async result and provenance are finalized.
          let delay = Promise.resolve();
          for (let i = 0; i < 2; i++) delay = delay.then(() => {});
          delay.then(() => {
            leaf.delete();
            if (replace) parent.addChild('A', 99);
          });
          return 'A';
        },
      }),
    );
  }
});

test('end-to-end async evaluation rejects a node deleted after its earlier read', async () => {
  const root = new Ctx2().getRoot();
  const earlier = root.addChild('a', 17);
  await assertStale(
    delegate(root, root, `a + ${fetchValue}`, async () => {
      earlier.delete();
      return { id: 'A', parent: null };
    }),
  );
});

test('end-to-end async evaluation rejects replacement at the same path', async () => {
  const root = new Ctx2().getRoot();
  const earlier = root.addChild('a', 17);
  await assertStale(
    delegate(root, root, `a + ${fetchValue}`, async () => {
      earlier.delete();
      root.addChild('a', 17);
      return { id: 'A', parent: null };
    }),
  );
});

test('end-to-end async evaluation rejects deleted scope without reading any variables', async () => {
  const root = new Ctx2().getRoot();
  const scope = root.addChild('scope');
  await assertStale(
    delegate(root, scope, fetchValue, async () => {
      scope.delete();
      return { id: 'A', parent: null };
    }),
  );
});

test('named ordinal rebound invalidates an async result even when old child remains attached', async () => {
  const root = new Ctx2().getRoot();
  const rows = root.addChild('rows');
  rows.populate(
    [
      { Id: 'A', Amount: 7 },
      { Id: 'B', Amount: 9 },
    ],
    false,
    undefined,
    'Id',
  );
  const old = rows.getChild('A');
  await assertStale(
    delegate(root, root, `rows[0].Amount + ${fetchValue}`, async () => {
      rows.populate(
        [
          { Id: 'B', Amount: 9 },
          { Id: 'A', Amount: 7 },
        ],
        false,
        undefined,
        'Id',
      );
      assert.equal(old.getParent(), rows);
      return { id: 'X', parent: null };
    }),
  );
});

test('optional missing member added later cannot yield a stale async result', async () => {
  const root = new Ctx2().getRoot();
  const parent = root.addChild('rows');
  await assertStale(
    delegate(root, root, `rows.absent?.value ?? ${fetchValue}`, async () => {
      parent.addChild('absent').addChild('value', 22);
      return { id: 'A', parent: null };
    }),
  );
});

test('unrelated CTX2 mutation does not cancel an otherwise valid async result', async () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot();
  root.addChild('a', 17);
  const revisionBefore = ctx.getRevision();
  const result = await delegate(root, root, `a + ${fetchValue}`, async () => {
    root.addChild('unrelated', 99);
    return { id: 'A', parent: null };
  });
  assert.equal(result, '17A');
  assert.ok(ctx.getRevision() > revisionBefore, 'only the caller mutation increments revision');
});

test('async ownership failures retain diagnostics, even before any AST node runs', async () => {
  const root = new Ctx2().getRoot();
  const foreign = new Ctx2().getRoot();
  const diagnostics = [];
  await assert.rejects(
    evaluateExpressionAsync(
      '3',
      { owner: 'ctx2-stageb', root, scope: foreign, capabilities: [] },
      caller,
      { environment: ctx2EvalEnvironment, diagnosticSink: (d) => diagnostics.push(d) },
    ),
    /foreign|detached/i,
  );
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].phase, 'evaluate');
});

test('concurrent CTX2 evaluations keep separate read histories', async () => {
  const root = new Ctx2().getRoot();
  const a = root.addChild('a', 4);
  root.addChild('b', 10);
  const bad = delegate(root, root, `a + ${fetchValue}`, async () => {
    a.delete();
    return { id: 'A', parent: null };
  });
  const good = delegate(root, root, `b + ${fetchValue}`, async () => ({ id: 'B', parent: null }));
  const results = await Promise.allSettled([bad, good]);
  assert.equal(results[0].status, 'rejected');
  assert.match(
    results[0].reason.message,
    /CTX2.*(?:deleted|detached|replaced|rebound|changed|invalid)/i,
  );
  assert.deepEqual(results[1], { status: 'fulfilled', value: '10B' });
});

test('a live value changed after its read cannot be returned by an async evaluation', async () => {
  const root = new Ctx2().getRoot();
  const a = root.addChild('a', 17);
  await assertStale(
    delegate(root, root, `a + ${fetchValue}`, async () => {
      a.setValue(18);
      return { id: 'A', parent: null };
    }),
  );
});
