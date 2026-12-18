import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';

const tick = () => new Promise((resolve) => queueMicrotask(resolve));
const settle = () => new Promise((resolve) => setImmediate(resolve));
function named() {
  const ctx = new Ctx2(),
    rows = ctx.getRoot().addChild('rows');
  const a = { Id: 'A', V: 1 },
    b = { Id: 'B', V: 2 };
  rows.populate([a, b], false, undefined, 'Id');
  return { ctx, rows, a, b };
}
function pair() {
  const ctx = new Ctx2(),
    root = ctx.getRoot();
  return { ctx, root, a: root.addChild('a', 0), b: root.addChild('b', 0) };
}

test('rebinding: replacement registration cannot observe earlier structural mutation', () => {
  const { ctx, rows, a, b } = named();
  const path = 'ctx.rows[0].V';
  let old = 0,
    fresh = 0;
  const off = ctx.subscribe(path, 'change', () => old++);
  ctx.mutate('consolidated', () => {
    rows.populate([b, a]);
    off();
    ctx.subscribe(path, 'change', () => fresh++);
  });
  assert.equal(old, 0);
  assert.equal(fresh, 0);
  rows.populate([a, b]);
  assert.equal(fresh, 1);
});

test('rebinding: a late observer remains eligible for a later structural change in the same session', () => {
  const { ctx, rows, a, b } = named();
  const seen = [];
  let cancelled = 0;
  const path = 'ctx.rows[0].V';
  const off = ctx.subscribe(path, 'change', () => cancelled++);
  ctx.mutate('consolidated', () => {
    rows.populate([b, a]);
    off();
    ctx.subscribe(path, 'change', (e) => seen.push(e));
    rows.populate([a, b]);
  });
  assert.equal(cancelled, 0);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].action, 'batch');
  assert.equal(seen[0].changes.filter((e) => e.action === 'structure').length, 2);
});

test('rebinding: late actual-write observation remains supported for the same address', () => {
  const { ctx, rows, a, b } = named();
  const path = 'ctx.rows[0].V';
  const seen = [];
  const off = ctx.subscribe(path, 'change', () => {});
  ctx.mutate('consolidated', () => {
    rows.getChild('A').getChild('V').setValue(3);
    rows.populate([b, a]);
    off();
    ctx.subscribe(path, 'change', (e) => seen.push(e));
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].action, 'batch');
});

test('rebinding: cancelled deferred registration cannot transfer delivery to replacement', async () => {
  const { ctx, rows, a, b } = named();
  const path = 'ctx.rows[0].V';
  const seen = [];
  const off = ctx.subscribe(path, 'change', () => seen.push('old'), { async: true });
  ctx.mutate('consolidated', () => {
    rows.populate([b, a]);
    off();
    ctx.subscribe(path, 'change', () => seen.push('new'), { async: true });
  });
  await tick();
  assert.deepEqual(seen, []);
  rows.populate([a, b]);
  await tick();
  assert.deepEqual(seen, ['new']);
});

test('FIFO: shared callback across disjoint registrations receives explicitly consolidated overlap in commit order', async () => {
  const { ctx, root, a, b } = pair();
  const seen = [];
  const cb = (e) => seen.push(e.revision);
  a.subscribe('change', cb, { async: true });
  b.subscribe('change', cb, { async: true });
  const base = ctx.getRevision();
  a.setValue(1);
  b.setValue(1);
  ctx.mutate('consolidated', () => ctx.setMembers(root, { a: 2, b: 2 }));
  await tick();
  assert.deepEqual(seen, [base + 1, base + 2, base + 3]);
});

test('FIFO: unrelated callbacks also preserve revision order across registered targets', async () => {
  const { ctx, a, b } = pair();
  const seen = [];
  a.subscribe('change', (e) => seen.push(e.revision), { async: true });
  b.subscribe('change', (e) => seen.push(e.revision), { async: true });
  const base = ctx.getRevision();
  a.setValue(1);
  b.setValue(1);
  a.setValue(2);
  await tick();
  assert.deepEqual(seen, [base + 1, base + 2, base + 3]);
});

test('FIFO: reentrant synchronous commit and deferred commit append behind earlier deliveries', async () => {
  const { ctx, a, b } = pair();
  const seen = [];
  const base = ctx.getRevision();
  const cb = (e) => {
    seen.push(e.revision);
    if (e.revision === base + 1) b.setValue(2);
  };
  a.subscribe('change', cb, { async: true });
  b.subscribe('change', cb, { async: true });
  a.subscribe('change', () => b.setValue(1));
  a.setValue(1);
  await tick();
  assert.deepEqual(seen, [base + 1, base + 2, base + 3]);
});

test('FIFO: deletion cancels instance deliveries while persistent registration still delivers once', async () => {
  const { ctx, a } = pair();
  const seen = [];
  const cb = (e) => seen.push(e.action);
  a.subscribe('change', cb, { async: true });
  ctx.subscribe('ctx.a', 'change', cb, { async: true });
  a.subscribe('deleted', () => seen.push('retired'), { async: true });
  a.setValue(1);
  a.delete();
  await tick();
  assert.deepEqual(seen, ['set']);
});

test('promise rejection: sync and deferred invocations isolate failures and keep peers running', async () => {
  const { a } = pair();
  const seen = [];
  a.subscribe('change', async () => {
    throw new Error('sync invocation rejects');
  });
  a.subscribe(
    'change',
    async () => {
      throw new Error('deferred invocation rejects');
    },
    { async: true },
  );
  a.subscribe('change', () => ({
    then() {
      throw new Error('thenable rejects');
    },
  }));
  a.subscribe(
    'change',
    () => ({
      get then() {
        throw new Error('then getter rejects');
      },
    }),
    { async: true },
  );
  a.subscribe('change', (e) => seen.push(e.revision), { async: true });
  a.setValue(1);
  a.setValue(2);
  await settle();
  assert.equal(seen.length, 2);
  assert.equal(seen[1], seen[0] + 1);
  // node:test fails the test if any rejection is unhandled.
});

test('promise completion: delivery does not await subscriber and origin does not cross await', async () => {
  const { ctx, a, b } = pair();
  const seen = [];
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  a.subscribe(
    'change',
    async () => {
      await gate;
      b.setValue(4);
      seen.push('continued');
    },
    { async: true },
  );
  a.subscribe('change', () => seen.push('peer'), { async: true });
  b.subscribe('change', (e) => seen.push(e.originPath));
  a.setValue(1);
  await tick();
  assert.deepEqual(seen, ['peer']);
  release();
  await settle();
  assert.deepEqual(seen, ['peer', null, 'continued']);
  assert.equal(ctx.getRevision(), 4);
});
