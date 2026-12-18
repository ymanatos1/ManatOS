/**
 * Permanent CTX2 optional asynchronous subscription contract.
 * Run after `npm run build`: node --test test/ctx2-async.contract.mjs
 * Legacy comparisons assert only shared async semantics, not the intentionally
 * different deletion timing and callback-dedup contracts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { ContextTreeRuntime } from '../dist/context/context-tree-runtime.js';

const flush = () => new Promise((resolve) => queueMicrotask(resolve));
function fixture() {
  const ctx = new Ctx2();
  const parent = ctx.getRoot().addChild('parent');
  const a = parent.addChild('a', 1);
  const b = parent.addChild('b', 1);
  return { ctx, parent, a, b };
}

test('async: synchronous remains default and async callback runs in microtask', async () => {
  const { ctx, parent, a } = fixture();
  const seen = [];
  parent.subscribe('change', (e) => seen.push(`sync:${e.revision}`));
  parent.subscribe('change', (e) => seen.push(`async:${e.revision}`), { async: true });
  const expected = ctx.getRevision() + 1;
  a.setValue(2);
  assert.deepEqual(seen, [`sync:${expected}`]);
  await flush();
  assert.deepEqual(seen, [`sync:${expected}`, `async:${expected}`]);
});

test('async: multiple writes preserve FIFO and capture immutable events', async () => {
  const { ctx, a } = fixture();
  const received = [];
  ctx.subscribe('ctx.parent.a', 'change', (e) => received.push(e), { async: true });
  const base = ctx.getRevision();
  a.setValue(2);
  a.setValue(3);
  a.setValue(4);
  assert.deepEqual(received, []);
  await flush();
  assert.deepEqual(
    received.map((e) => e.revision),
    [base + 1, base + 2, base + 3],
  );
  assert.deepEqual(
    received.map((e) => e.paths),
    [['ctx.parent.a'], ['ctx.parent.a'], ['ctx.parent.a']],
  );
  assert.ok(received.every((e) => Object.isFrozen(e) && Object.isFrozen(e.paths)));
});

test('async: global observer also supports optional deferred delivery for all actions', async () => {
  const ctx = new Ctx2();
  const seen = [];
  ctx.subscribe((e) => seen.push(e.action), { async: true });
  const n = ctx.getRoot().addChild('n', 1);
  n.setValue(2);
  n.delete();
  assert.deepEqual(seen, []);
  await flush();
  assert.deepEqual(seen, ['add', 'set', 'deleting', 'deleted']);
});

test('async: node helper supports optional delivery without node properties', async () => {
  const { parent, a } = fixture();
  const seen = [];
  parent.subscribe('change', (e) => seen.push(e.path), { async: true });
  a.setValue('new');
  await flush();
  assert.deepEqual(seen, ['ctx.parent.a']);
});

test('async: synchronous reentrant publications enqueue before nested event', async () => {
  const { parent, a, b } = fixture();
  const seen = [];
  parent.subscribe('change', (e) => seen.push(e.paths[0]), { async: true });
  a.subscribe('change', () => b.setValue(2));
  const base = a.getValue();
  a.setValue(base + 1);
  await flush();
  assert.deepEqual(seen, ['ctx.parent.a', 'ctx.parent.b']);
});

test('async: new events enqueued during drain are processed FIFO', async () => {
  const { ctx, parent, a, b } = fixture();
  const seen = [];
  parent.subscribe(
    'change',
    (e) => {
      seen.push(e.revision);
      if (seen.length === 1) b.setValue(3); // A -> B is allowed; A -> A is blocked.
    },
    { async: true },
  );
  const first = ctx.getRevision() + 1;
  a.setValue(2);
  await flush();
  assert.deepEqual(seen, [first, first + 1]);
});

test('async: unsubscribe before delivery cancels queued event; closure idempotent', async () => {
  const { a } = fixture();
  const seen = [];
  const off = a.subscribe('change', (e) => seen.push(e.path), { async: true });
  a.setValue(2);
  off();
  off();
  await flush();
  assert.deepEqual(seen, []);
});

test('async: unsubscribing during drain cancels remaining queued callbacks', async () => {
  const { a } = fixture();
  const seen = [];
  let off;
  off = a.subscribe(
    'change',
    (e) => {
      seen.push(e.revision);
      off();
    },
    { async: true },
  );
  a.setValue(2);
  a.setValue(3);
  await flush();
  assert.equal(seen.length, 1);
});

test('async: deleted node retires identity registration and cancels pending events', async () => {
  const { a } = fixture();
  const seen = [];
  a.subscribe('change', (e) => seen.push(e.action), { async: true });
  a.subscribe('deleting', (e) => seen.push(e.action), { async: true });
  a.setValue(2);
  a.delete();
  await flush();
  assert.deepEqual(seen, []);
});

test('async: path registration survives deletion and recreation, including delete event', async () => {
  const { ctx, parent, a } = fixture();
  const changes = [],
    deletes = [];
  ctx.subscribe('ctx.parent.a', 'change', (e) => changes.push([e.action, e.revision]), {
    async: true,
  });
  ctx.subscribe('ctx.parent.a', 'deleting', (e) => deletes.push([e.action, e.revision]), {
    async: true,
  });
  a.setValue(2);
  a.delete();
  parent.addChild('a', 10).setValue(11);
  await flush();
  // The tree FIFO preserves commit order across different event types.
  assert.deepEqual(
    changes.map((x) => x[0]),
    ['set', 'set'],
  );
  assert.deepEqual(
    deletes.map((x) => x[0]),
    ['deleting'],
  );
  assert.ok(changes[0][1] < deletes[0][1] && deletes[0][1] < changes[1][1]);
});

test('async: same callback registered both modes delivers synchronously exactly once', async () => {
  for (const asyncFirst of [false, true]) {
    const { ctx, a } = fixture();
    const seen = [];
    const listener = (e) => seen.push(e.revision);
    if (asyncFirst) {
      ctx.subscribe('ctx.parent.a', 'change', listener, { async: true });
      a.subscribe('change', listener);
    } else {
      a.subscribe('change', listener);
      ctx.subscribe('ctx.parent.a', 'change', listener, { async: true });
    }
    a.setValue(2);
    assert.equal(seen.length, 1);
    await flush();
    assert.equal(seen.length, 1);
  }
});

test('async: duplicate async registrations of same callback deliver once per event', async () => {
  const { ctx, a } = fixture();
  const seen = [];
  const cb = (e) => seen.push(e.revision);
  const off1 = a.subscribe('change', cb, { async: true });
  ctx.subscribe('ctx.parent.a', 'change', cb, { async: true });
  a.setValue(2);
  await flush();
  assert.equal(seen.length, 1);
  off1();
  a.setValue(3);
  await flush();
  assert.equal(seen.length, 2);
});

test('async: subscriber failure is isolated, does not halt FIFO or peers', async () => {
  const { a } = fixture();
  const seen = [];
  a.subscribe(
    'change',
    () => {
      throw new Error('bad');
    },
    { async: true },
  );
  a.subscribe('change', (e) => seen.push(e.revision), { async: true });
  a.setValue(2);
  a.setValue(3);
  await flush();
  assert.equal(seen.length, 2);
});

test('async: capture original origin through deferred subscriber and nested writes', async () => {
  const { ctx, a, b } = fixture();
  const seen = [];
  ctx.subscribe(
    'ctx.parent.a',
    'change',
    (e) => {
      seen.push(['a', e.originPath ?? e.paths[0]]);
      ctx.withCausalContext(
        { originPath: e.paths[0], originRevision: e.revision, calculationLineage: [b.getPath()] },
        () => b.setValue(2),
      );
    },
    { async: true },
  );
  ctx.subscribe(
    'ctx.parent.b',
    'change',
    (e) => {
      seen.push(['b', e.originPath]);
      ctx.withCausalContext(
        {
          originPath: e.originPath,
          originRevision: e.originRevision,
          calculationLineage: e.calculationLineage,
        },
        () => a.setValue(999),
      ); // Core write guard.
    },
    { async: true },
  );
  a.setValue(2);
  await flush();
  assert.deepEqual(seen, [
    ['a', 'ctx.parent.a'],
    ['b', 'ctx.parent.a'],
  ]);
  assert.equal(a.getValue(), 2);
  assert.equal(ctx.getRevision(), 5);
  // Deferred origin cannot leak to future independent operations.
  a.setValue(3);
  assert.equal(a.getValue(), 3);
});

test('async: empty-origin explicitly consolidated batch retains null for deferred callback', async () => {
  const { ctx, parent, a, b } = fixture();
  const events = [];
  parent.subscribe('change', (e) => events.push(e), { async: true });
  const ok = ctx.mutate('consolidated', () => ctx.setMembers(parent, { a: 2, b: 3 }));
  assert.equal(ok, true);
  assert.deepEqual(events, []);
  await flush();
  assert.equal(events.length, 1);
  assert.equal(events[0].originPath, null);
  assert.deepEqual(events[0].paths, ['ctx.parent.a', 'ctx.parent.b']);
  assert.equal(a.getValue(), 2);
  assert.equal(b.getValue(), 3);
});

test('async: canonical $ aliases filter and deliver after recreation', async () => {
  const ctx = new Ctx2();
  const runtime = ctx.getRoot().addChild('runtime');
  const user = runtime.addChild('user');
  const name = user.addChild('name', 'a');
  const seen = [];
  ctx.subscribe('$user.name', 'change', (e) => seen.push(e.path), { async: true });
  name.setValue('b');
  await flush();
  assert.deepEqual(seen, ['ctx.runtime.user.name']);
});

// Cross-engine checks: same observable behavior; no attempted parity for
// CTX2 node-instance subscriptions, deletion timing, or callback dedup.
test('legacy parity: async is deferred and events remain in committed FIFO order', async () => {
  const newer = new Ctx2();
  const n = newer.getRoot().addChild('n', 1);
  const older = new ContextTreeRuntime({ n: 1 });
  const nseen = [],
    oseen = [];
  newer.subscribe('ctx.n', 'change', (e) => nseen.push([e.path, e.revision]), { async: true });
  older.subscribe((e) => oseen.push([e.path, e.revision]), { path: 'ctx.n', async: true });
  n.setValue(2);
  older.set('ctx.n', 2);
  n.setValue(3);
  older.set('ctx.n', 3);
  assert.deepEqual(nseen, []);
  assert.deepEqual(oseen, []);
  await flush();
  assert.deepEqual(
    nseen.map((x) => x[0]),
    oseen.map((x) => x[0]),
  );
  assert.equal(nseen[1][1] - nseen[0][1], 1);
  assert.equal(oseen[1][1] - oseen[0][1], 1);
});

test('legacy parity: cancelling deferred subscription prevents delivery', async () => {
  const newer = new Ctx2();
  const n = newer.getRoot().addChild('n', 1);
  const older = new ContextTreeRuntime({ n: 1 });
  const nseen = [],
    oseen = [];
  const offN = newer.subscribe('ctx.n', 'change', (e) => nseen.push(e.path), { async: true });
  const offO = older.subscribe((e) => oseen.push(e.path), { path: 'ctx.n', async: true });
  n.setValue(2);
  older.set('ctx.n', 2);
  offN();
  offO();
  await flush();
  assert.deepEqual(nseen, oseen);
  assert.deepEqual(nseen, []);
});

test('legacy comparison: async generic subscribers inherit the delivered causal path', async () => {
  const newer = new Ctx2();
  const parent = newer.getRoot().addChild('parent');
  const a = parent.addChild('a', 1);
  const b = parent.addChild('b', 1);
  const older = new ContextTreeRuntime({ parent: { a: 1, b: 1 } });
  const nseen = [],
    oseen = [];
  newer.subscribe('ctx.parent.a', 'change', () => b.setValue(2), { async: true });
  newer.subscribe('ctx.parent.b', 'change', (e) => nseen.push(e.originPath), { async: true });
  older.subscribe(() => older.set('ctx.parent.b', 2), { path: 'ctx.parent.a', async: true });
  older.subscribe((e) => oseen.push(e.originPath), { path: 'ctx.parent.b', async: true });
  a.setValue(2);
  older.set('ctx.parent.a', 2);
  await flush();
  assert.deepEqual(nseen, ['ctx.parent.a']); // Ordinary subscriber now joins the A cascade.
  assert.deepEqual(oseen, ['ctx.parent.a']); // Legacy follows the same causal root here.
  assert.equal(b.getValue(), older.get('ctx.parent.b'));
});
