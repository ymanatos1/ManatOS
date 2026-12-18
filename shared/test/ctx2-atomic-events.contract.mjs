/**
 * Permanent CTX2 logical-mutation contract: revisions, complete affected paths,
 * immutable origin propagation, and atomic direct-child value updates.
 * The legacy comparisons assert only common semantics; CTX2 node values and
 * children remain independent by design.
 *
 * Run independently after shared build:
 *   node --test test/ctx2-atomic-events.contract.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { ContextTreeRuntime } from '../dist/context/context-tree-runtime.js';
import { observeCtx2DerivedNode } from '../dist/context2/ctx2-propagation.js';

function fixture() {
  const ctx = new Ctx2();
  const parent = ctx.getRoot().addChild('current');
  const a = parent.addChild('A', 1, 'number', 'field');
  const b = parent.addChild('B', 2, 'number', 'field');
  const c = parent.addChild('C', 3, 'number', 'field');
  return { ctx, parent, a, b, c };
}

test('revision: logical add/set/delete commits are monotonic, Object.is no-ops are silent', () => {
  const ctx = new Ctx2();
  const events = [];
  ctx.subscribe((event) => events.push(event));
  assert.equal(ctx.getRevision(), 0);
  const node = ctx.getRoot().addChild('A', NaN);
  assert.equal(ctx.getRevision(), 1);
  node.setValue(NaN);
  assert.equal(ctx.getRevision(), 1);
  node.setValue(2);
  assert.equal(ctx.getRevision(), 2);
  node.setValue(2);
  assert.equal(ctx.getRevision(), 2);
  node.delete();
  assert.equal(ctx.getRevision(), 4);
  assert.deepEqual(
    events.map((e) => e.revision),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    events.map((e) => e.action),
    ['add', 'set', 'deleting', 'deleted'],
  );
});

test('event: immutable revision, paths, origin and original payload remain available', () => {
  const { a } = fixture();
  let received;
  a.subscribe('change', (event) => {
    received = event;
  });
  a.setValue(4);
  assert.equal(received.path, 'ctx.current.A');
  assert.equal(received.action, 'set');
  assert.deepEqual(received.paths, ['ctx.current.A']);
  assert.equal(received.originPath, null); // No inherited cause for an independent event.
  assert.ok(Object.isFrozen(received));
  assert.ok(Object.isFrozen(received.paths));
  assert.throws(() => {
    received.revision = -1;
  }, TypeError);
  assert.throws(() => {
    received.paths.push('fake');
  }, TypeError);
});

test('event: revisions commit even with zero observers', () => {
  const ctx = new Ctx2();
  const value = ctx.getRoot().addChild('n', 1);
  value.setValue(2);
  value.delete();
  assert.equal(ctx.getRevision(), 4);
});

test('consolidated setMembers: values are all committed before first observer executes', () => {
  const { ctx, parent, a, b } = fixture();
  const callbacks = [];
  a.subscribe('change', (e) => callbacks.push([e, a.getValue(), b.getValue()]));
  b.subscribe('change', (e) => callbacks.push([e, a.getValue(), b.getValue()]));
  parent.subscribe('change', (e) => callbacks.push([e, a.getValue(), b.getValue()]));
  const initial = ctx.getRevision();
  assert.equal(
    ctx.mutate('consolidated', () => ctx.setMembers(parent, { A: 10, B: 20 })),
    true,
  );
  assert.equal(ctx.getRevision(), initial + 1);
  assert.deepEqual(
    callbacks.map((c) => c.slice(1)),
    [
      [10, 20],
      [10, 20],
      [10, 20],
    ],
  );
  assert.equal(callbacks[0][0], callbacks[1][0]);
  assert.equal(callbacks[0][0], callbacks[2][0]);
  assert.deepEqual(callbacks[0][0].paths, ['ctx.current.A', 'ctx.current.B']);
  assert.equal(callbacks[0][0].path, 'ctx');
  assert.equal(callbacks[0][0].originPath, null); // Multi-member batch needs explicit origin.
});

test('setMembers: ordinary object input updates only changed child VALUES', () => {
  const { ctx, parent, a, b, c } = fixture();
  const originalChildren = parent.getChildren();
  const seen = [];
  ctx.subscribe('ctx.current', 'change', (e) => seen.push(e));
  assert.equal(ctx.setMembers('ctx.current', { A: 1, B: 99 }), true);
  assert.equal(a.getValue(), 1);
  assert.equal(b.getValue(), 99);
  assert.equal(c.getValue(), 3);
  assert.deepEqual(seen[0].paths, ['ctx.current.B']);
  assert.deepEqual(parent.getChildren(), originalChildren);
  assert.equal(ctx.setMembers(parent, { B: 99 }), false);
  assert.equal(seen.length, 1);
});

test('setMembers: Map keys distinguish numbers and numeric strings', () => {
  const ctx = new Ctx2();
  const parent = ctx.getRoot().addChild('indexed', ['own array value']);
  const numeric = parent.addChild(0, 'numeric');
  const text = parent.addChild('0', 'string');
  const events = [];
  ctx.subscribe((e) => {
    if (e.action === 'set') events.push(e);
  });
  ctx.setMembers(
    parent,
    new Map([
      [0, 10],
      ['0', 20],
    ]),
  );
  assert.equal(numeric.getValue(), 10);
  assert.equal(text.getValue(), 20);
  assert.deepEqual(parent.getValue(), ['own array value']);
  assert.deepEqual(
    events.map((e) => e.paths),
    [['ctx.indexed[0]'], ['ctx.indexed["0"]']],
  );
});

test('setMembers: validation fails atomically for missing direct members', () => {
  const { ctx, parent, a, b } = fixture();
  const revision = ctx.getRevision();
  assert.throws(() => ctx.setMembers(parent, { A: 50, missing: 100 }), /does not exist/);
  assert.equal(a.getValue(), 1);
  assert.equal(b.getValue(), 2);
  assert.equal(ctx.getRevision(), revision);
});

test('setMembers: foreign and deleted parent nodes reject mutations', () => {
  const { ctx, parent } = fixture();
  const other = new Ctx2();
  const foreign = other.getRoot().addChild('foreign');
  assert.throws(() => ctx.setMembers(foreign, { A: 10 }), /another tree/);
  assert.equal(ctx.setMembers(parent, {}), false);
  parent.delete();
  assert.throws(() => ctx.setMembers(parent, { A: 10 }), /deleted|another tree/);
});

test('setMembers: shared callback is deduplicated per changed child event', () => {
  const { ctx, parent, a, b } = fixture();
  let calls = 0;
  const listener = () => calls++;
  a.subscribe('change', listener);
  b.subscribe('change', listener);
  parent.subscribe('change', listener);
  ctx.subscribe('ctx.current.A', 'change', listener);
  ctx.setMembers(parent, { A: 10, B: 20 });
  assert.equal(calls, 2);
});

test('withOriginPath: explicit origin canonicalizes $ aliases and restores after normal work', () => {
  const ctx = new Ctx2();
  const runtime = ctx.getRoot().addChild('runtime');
  const enums = runtime.addChild('enums');
  const status = enums.addChild('Status', 0);
  const output = ctx.getRoot().addChild('output', 0);
  const seen = [];
  ctx.subscribe((e) => {
    if (e.action === 'set') seen.push(e);
  });
  ctx.withOriginPath('$enums.Status', () => output.setValue(3));
  assert.equal(seen[0].originPath, status.getPath());
  output.setValue(4);
  assert.equal(seen[1].originPath, null);
});

test('origin: synchronous A->B->C->A cascade cannot republish or reevaluate original A', () => {
  const { ctx, a, b, c } = fixture();
  const received = [];
  ctx.subscribe((e) => {
    if (e.action === 'set') received.push(e);
  });
  const bCalc = observeCtx2DerivedNode(ctx, b, 'A', () => b.setValue(b.getValue() + 1));
  const cCalc = observeCtx2DerivedNode(ctx, c, 'B', () => c.setValue(c.getValue() + 1));
  const aCalc = observeCtx2DerivedNode(ctx, a, 'C', () => a.setValue(999));
  a.setValue(5);
  assert.equal(a.getValue(), 5);
  assert.equal(b.getValue(), 3);
  assert.equal(c.getValue(), 4);
  assert.deepEqual(
    received.map((e) => e.path),
    [c.getPath(), b.getPath(), a.getPath()],
  );
  assert.deepEqual(
    received.map((e) => e.originPath),
    [a.getPath(), a.getPath(), null],
  );
  bCalc.dispose();
  cCalc.dispose();
  aCalc.dispose();
  assert.deepEqual(
    received.map((e) => e.revision),
    [...received.map((e) => e.revision)].sort((x, y) => x - y).reverse(),
  );
});

test('origin: explicit origin is retained across nested withOriginPath calls', () => {
  const { ctx, a, b, c } = fixture();
  let mutation;
  c.subscribe('change', (e) => {
    mutation = e;
  });
  ctx.withOriginPath(a.getPath(), () => ctx.withOriginPath(b.getPath(), () => c.setValue(9)));
  assert.equal(mutation.originPath, a.getPath());
});

test('origin: a throw always restores previous origin and does not leak into later writes', () => {
  const { ctx, a, b } = fixture();
  const seen = [];
  b.subscribe('change', (e) => seen.push(e.originPath));
  assert.throws(
    () =>
      ctx.withOriginPath(a.getPath(), () => {
        throw new Error('boom');
      }),
    /boom/,
  );
  b.setValue(9);
  assert.deepEqual(seen, [null]);
});

test('sequential members: skip the origin return but continue with independent sibling', () => {
  const { ctx, parent, a, b } = fixture();
  const oldRevision = ctx.getRevision();
  ctx.withOriginPath(a.getPath(), () => {
    assert.equal(ctx.setMembers(parent, { A: 4, B: 5 }), true);
  });
  assert.equal(a.getValue(), 1);
  assert.equal(b.getValue(), 5);
  assert.equal(ctx.getRevision(), oldRevision + 1);
});

test('legacy parity: basic monotonic revisions and event paths for single value changes', () => {
  const legacy = new ContextTreeRuntime({ A: 1 });
  const ctx = new Ctx2();
  const a = ctx.getRoot().addChild('A', 1);
  const oldEvents = [];
  const newEvents = [];
  legacy.subscribe((e) => oldEvents.push(e));
  ctx.subscribe((e) => newEvents.push(e));
  const priorLegacy = legacy.revision;
  const priorCtx = ctx.getRevision();
  legacy.set('ctx.A', 2);
  a.setValue(2);
  legacy.set('ctx.A', 2);
  a.setValue(2);
  assert.equal(legacy.revision, priorLegacy + 1);
  assert.equal(ctx.getRevision(), priorCtx + 1);
  assert.equal(oldEvents.length, 1);
  assert.equal(newEvents.length, 1);
  assert.equal(oldEvents[0].kind, 'set');
  assert.deepEqual(oldEvents[0].paths, newEvents[0].paths);
  assert.equal(oldEvents[0].originPath, a.getPath());
  assert.equal(newEvents[0].originPath, null); // Legacy implicit origin versus explicit CTX2.
});

test('legacy parity: consolidated setMembers provides one revision and all affected member paths', () => {
  const legacy = new ContextTreeRuntime({ current: { A: 1, B: 2 } });
  const { ctx, parent } = fixture();
  const oldEvents = [];
  const newEvents = [];
  legacy.subscribe((e) => oldEvents.push(e));
  ctx.subscribe((e) => {
    if (e.action === 'batch') newEvents.push(e);
  });
  const legacyRevision = legacy.revision;
  const ctxRevision = ctx.getRevision();
  legacy.setMembers('ctx.current', { A: 11, B: 12 });
  ctx.mutate('consolidated', () => ctx.setMembers(parent, { A: 11, B: 12 }));
  assert.equal(legacy.revision, legacyRevision + 1);
  assert.equal(ctx.getRevision(), ctxRevision + 1);
  assert.deepEqual(newEvents[0].paths, oldEvents[0].paths);
  assert.equal(newEvents[0].path, 'ctx'); // consolidated event has global publication path
  assert.equal(newEvents[0].action, 'batch');
  assert.equal(oldEvents[0].kind, 'set');
});

test('legacy parity: explicit origin propagates through explicitly consolidated member updates', () => {
  const legacy = new ContextTreeRuntime({ current: { A: 1, B: 2 }, origin: 0 });
  const { ctx, parent } = fixture();
  const o = ctx.getRoot().addChild('origin', 0);
  let oldEvent;
  let newEvent;
  legacy.subscribe((e) => {
    oldEvent = e;
  });
  ctx.subscribe((e) => {
    if (e.action === 'batch') newEvent = e;
  });
  legacy.withOriginPath('ctx.origin', () => legacy.setMembers('ctx.current', { A: 5, B: 6 }));
  ctx.withOriginPath(o.getPath(), () =>
    ctx.mutate('consolidated', () => ctx.setMembers(parent, { A: 5, B: 6 })),
  );
  assert.equal(oldEvent.originPath, newEvent.originPath);
  assert.deepEqual(oldEvent.paths, newEvent.paths);
});

test('batch: parent being deleted rejects reentrant writes before changing a child', () => {
  const { ctx, parent, a } = fixture();
  let rejected = false;
  const seen = [];
  ctx.subscribe((e) => seen.push(e.action));
  parent.subscribe('deleting', () => {
    assert.throws(() => ctx.setMembers(parent, { A: 40 }), /deleted|being deleted/);
    rejected = true;
    assert.equal(a.getValue(), 1);
  });
  parent.delete();
  assert.equal(rejected, true);
  assert.ok(seen.every((action) => action === 'deleting' || action === 'deleted'));
});

test('batch: canonical alias parent paths update the same persistent nodes', () => {
  const ctx = new Ctx2();
  const runtime = ctx.getRoot().addChild('runtime');
  const enums = runtime.addChild('enums');
  const status = enums.addChild('Status', 10);
  const seen = [];
  ctx.subscribe('$enums.Status', 'change', (e) => seen.push(e));
  assert.equal(ctx.setMembers('$enums', { Status: 20 }), true);
  assert.equal(status.getValue(), 20);
  assert.deepEqual(seen[0].paths, [status.getPath()]);
});

test('legacy contrast: a legacy equal-value batch still commits while CTX2 skips it', () => {
  const legacy = new ContextTreeRuntime({ A: 1 });
  const ctx = new Ctx2();
  const a = ctx.getRoot().addChild('A', 1);
  const oldRevision = legacy.revision;
  const newRevision = ctx.getRevision();
  legacy.setMembers('ctx', { A: 1 });
  assert.equal(ctx.setMembers(ctx.getRoot(), { A: 1 }), false);
  assert.equal(legacy.revision, oldRevision + 1);
  assert.equal(ctx.getRevision(), newRevision);
  assert.equal(a.getValue(), 1);
});
