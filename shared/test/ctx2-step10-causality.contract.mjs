/** Permanent Step10 original-event attribution contract. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { ContextTreeRuntime } from '../dist/context/context-tree-runtime.js';
import { observeCtx2DerivedNode } from '../dist/context2/ctx2-propagation.js';

const fixture = () => {
  const ctx = new Ctx2();
  const scope = ctx.getRoot().addChild('scope');
  const A = scope.addChild('A', 1),
    B = scope.addChild('B', 0),
    C = scope.addChild('C', 0);
  return { ctx, scope, A, B, C };
};
const eventOf = (events, path) => events.find((e) => e.path === path);

test('Step10: first mutation owns its originRevision; A -> B -> C retains original cause', () => {
  const { ctx, A, B, C } = fixture(),
    events = [];
  ctx.subscribe((e) => {
    if (e.action === 'set') events.push(e);
  });
  const b = observeCtx2DerivedNode(ctx, B, 'A', () => B.setValue(B.getValue() + 1));
  const c = observeCtx2DerivedNode(ctx, C, 'B', () => C.setValue(C.getValue() + 1));
  A.setValue(2);
  const first = eventOf(events, A.getPath());
  assert.equal(events.length, 3);
  assert.equal(first.originRevision, first.revision);
  assert.equal(first.originPath, null);
  assert.deepEqual(
    events.map((e) => e.originPath),
    [A.getPath(), A.getPath(), null],
  );
  assert.deepEqual(
    events.map((e) => e.originRevision),
    [first.revision, first.revision, first.revision],
  );
  assert.deepEqual(
    events.map((e) => e.revision),
    [first.revision + 2, first.revision + 1, first.revision],
  ); // reentrant callback order
  b.dispose();
  c.dispose();
  assert.ok(events.every((e) => Object.isFrozen(e)));
});

test('Step10: independent writes to same node create distinct root events', () => {
  const { ctx, A, B } = fixture(),
    pairs = [];
  const observer = observeCtx2DerivedNode(ctx, B, 'A', () => B.setValue(B.getValue() + 1));
  ctx.subscribe((e) => {
    if (e.action === 'set' && e.path === B.getPath())
      pairs.push([e.originPath, e.originRevision, e.revision]);
  });
  A.setValue(2);
  A.setValue(3);
  assert.equal(pairs.length, 2);
  assert.deepEqual(
    pairs.map((p) => p[0]),
    [A.getPath(), A.getPath()],
  );
  assert.notEqual(pairs[0][1], pairs[1][1]);
  assert.ok(pairs.every(([, , rev], i) => rev > pairs[i][1]));
  observer.dispose();
});

test('Step10: independent explicitly consolidated changes share root revision without pretending one origin path', () => {
  const { ctx, scope, A, B } = fixture(),
    events = [];
  ctx.subscribe((e) => events.push(e));
  ctx.mutate('consolidated', () => ctx.setMembers(scope, { A: 3, B: 7 }));
  const event = events.at(-1);
  assert.equal(event.originPath, null);
  assert.equal(event.originRevision, event.revision);
  assert.deepEqual(event.paths, [A.getPath(), B.getPath()]);
});

test('Step10: withOriginPath restores selected explicitly consolidated input and its original event revision', () => {
  const { ctx, scope, A, C } = fixture(),
    seen = [];
  ctx.subscribe((e) => {
    if (e.action === 'set' || e.action === 'batch') seen.push(e);
  });
  ctx.subscribe((e) => {
    if (
      (e.action === 'set' || e.action === 'batch') &&
      e.paths.length === 2 &&
      e.originPath === null
    ) {
      ctx.withOriginPath(A.getPath(), () => C.setValue(9), e.originRevision);
    }
  });
  ctx.mutate('consolidated', () => ctx.setMembers(scope, { A: 2, B: 3 }));
  const batch = seen.find((e) => e.paths.length === 2),
    derived = eventOf(seen, C.getPath());
  assert.equal(derived.originPath, A.getPath());
  assert.equal(derived.originRevision, batch.revision);
  assert.equal(ctx.getRevision(), derived.revision);
});

test('Step10: ambiguous batch listener must explicitly select the initiating member', () => {
  const { ctx, scope, A, C } = fixture(),
    seen = [];
  ctx.subscribe((e) => {
    if (e.action === 'set' || e.action === 'batch') seen.push(e);
  });
  let ambiguous = false;
  ctx.subscribe((e) => {
    if (
      (e.action === 'set' || e.action === 'batch') &&
      e.paths.length === 2 &&
      e.originPath === null
    ) {
      assert.throws(() => C.setValue(8), /Ambiguous CTX2 batch cause/);
      ambiguous = true;
      ctx.withEventCause(e, A.getPath(), () => C.setValue(8));
    }
  });
  ctx.mutate('consolidated', () => ctx.setMembers(scope, { A: 2, B: 3 }));
  assert.equal(ambiguous, true);
  const derived = eventOf(seen, C.getPath());
  assert.equal(derived.originPath, A.getPath());
  assert.equal(derived.originRevision, derived.revision - 1);
});

test('Step10: nested explicit scope cannot reroot already active origin', () => {
  const { ctx, A, B, C } = fixture(),
    seen = [];
  ctx.subscribe((e) => {
    if (e.action === 'set') seen.push(e);
  });
  A.subscribe('change', (e) =>
    ctx.withCausalContext(
      { originPath: e.paths[0], originRevision: e.revision, calculationLineage: [C.getPath()] },
      () => ctx.withOriginPath(B.getPath(), () => C.setValue(3), e.revision),
    ),
  );
  A.setValue(2);
  const root = eventOf(seen, A.getPath()),
    derived = eventOf(seen, C.getPath());
  assert.equal(derived.originPath, A.getPath());
  assert.equal(derived.originRevision, root.revision);
});

test('Step10: explicit captured originRevision crosses await, restores source after continuation', async () => {
  const { ctx, A, B, C } = fixture(),
    seen = [];
  ctx.subscribe((e) => {
    if (e.action === 'set') seen.push(e);
  });
  let saved;
  A.subscribe('change', (e) => {
    saved = e;
  });
  A.setValue(2);
  await Promise.resolve();
  ctx.withOriginPath(saved.paths[0], () => B.setValue(6), saved.revision);
  ctx.withOriginPath(saved.paths[0], () => C.setValue(7), saved.revision);
  assert.equal(eventOf(seen, B.getPath()).originRevision, saved.revision);
  assert.equal(eventOf(seen, C.getPath()).originRevision, saved.revision);
  B.setValue(8);
  assert.equal(seen.at(-1).originRevision, seen.at(-1).revision);
});

test('Step10: asynchronous subscriptions automatically restore event origin revision', async () => {
  const { ctx, A, B, C } = fixture(),
    events = [];
  B.subscribe(
    'change',
    (e) => {
      events.push(e);
      ctx.withCausalContext(
        {
          originPath: e.originPath,
          originRevision: e.originRevision,
          calculationLineage: [...e.calculationLineage, C.getPath()],
        },
        () => C.setValue(17),
      );
    },
    { async: true },
  );
  const binding = observeCtx2DerivedNode(ctx, B, 'A', () => B.setValue(15));
  A.setValue(2);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(events.length, 1);
  assert.equal(events[0].originPath, A.getPath());
  const derived = [];
  C.subscribe('change', (e) => derived.push(e));
  A.setValue(3);
  await Promise.resolve();
  await Promise.resolve();
  // B=15 is now equal and emits no event, so no new C publication.
  assert.equal(derived.length, 0);
  binding.dispose();
});

test('Step10: consolidated publication retains originating event revision and no-op is silent', () => {
  const { ctx, A, B, C } = fixture(),
    events = [];
  ctx.subscribe((e) => events.push(e));
  const before = ctx.getRevision();
  const binding = observeCtx2DerivedNode(ctx, B, 'A', () =>
    ctx.mutate('consolidated', () => {
      B.setValue(4);
      C.setValue(5);
    }),
  );
  A.setValue(2);
  assert.equal(ctx.getRevision(), before + 2);
  const root = events.find((e) => e.path === A.getPath());
  const derived = events.find((e) => e.action === 'batch');
  assert.ok(root && derived);
  assert.equal(derived.originPath, A.getPath());
  assert.equal(derived.originRevision, root.revision);
  const stable = ctx.getRevision();
  A.setValue(2);
  assert.equal(ctx.getRevision(), stable);
  binding.dispose();
});

test('Step10: invalid manually supplied revision is rejected without mutation or origin leakage', () => {
  const { ctx, A, B } = fixture(),
    before = ctx.getRevision();
  assert.throws(
    () => ctx.withOriginPath(A.getPath(), () => B.setValue(3), before + 1),
    /revision/i,
  );
  assert.throws(() => ctx.withOriginPath(A.getPath(), () => B.setValue(3), -1), /revision/i);
  assert.equal(B.getValue(), 0);
  assert.equal(ctx.getRevision(), before);
  const events = [];
  B.subscribe('change', (e) => events.push(e));
  B.setValue(4);
  assert.equal(events[0].originPath, null);
  assert.equal(events[0].originRevision, events[0].revision);
});

test('Step10: real legacy CTX and CTX2 agree on original path in causal cascades; CTX2 adds immutable event identity', () => {
  const legacy = new ContextTreeRuntime({ scope: { A: 1, B: 0, C: 0 } });
  const { ctx, A, B, C } = fixture();
  const old = [],
    current = [];
  legacy.subscribe((e) => old.push(e));
  ctx.subscribe((e) => current.push(e));
  legacy.subscribe((e) => {
    if (e.paths.includes('ctx.scope.A')) legacy.set('ctx.scope.B', 2);
  });
  legacy.subscribe((e) => {
    if (e.paths.includes('ctx.scope.B')) legacy.set('ctx.scope.C', 3);
  });
  const b = observeCtx2DerivedNode(ctx, B, 'A', () => B.setValue(2));
  const c = observeCtx2DerivedNode(ctx, C, 'B', () => C.setValue(3));
  legacy.set('ctx.scope.A', 2);
  A.setValue(2);
  const sortedOld = old.filter((e) => e.kind === 'set').sort((x, y) => x.revision - y.revision);
  const sortedNew = current
    .filter((e) => e.action === 'set')
    .sort((x, y) => x.revision - y.revision);
  assert.deepEqual(
    sortedOld.slice(1).map((e) => e.originPath),
    sortedNew.slice(1).map((e) => e.originPath),
  );
  assert.equal(sortedOld[0].originPath, A.getPath());
  assert.equal(sortedNew[0].originPath, null); // Intentional root-event difference.
  assert.deepEqual(
    sortedOld.map((e) => e.paths),
    sortedNew.map((e) => e.paths),
  );
  assert.ok(sortedNew.every((e) => e.originRevision === sortedNew[0].revision));
  b.dispose();
  c.dispose();
});
