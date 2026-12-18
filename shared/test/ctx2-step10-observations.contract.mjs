/** Permanent Step10 dependency-event-driven binding tests (no evaluator). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { ContextTreeRuntime } from '../dist/context/context-tree-runtime.js';
import { observeCtx2DerivedNode } from '../dist/context2/ctx2-propagation.js';

const fixture = () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot(),
    scope = root.addChild('scope');
  const A = scope.addChild('A', 1),
    D = scope.addChild('D', 5),
    B = scope.addChild('B', 0),
    C = scope.addChild('C', 0);
  return { ctx, root, scope, A, D, B, C };
};

test('Step10: A event recalculates B, changed B event recalculates C, no duplicate evaluation', () => {
  const { ctx, A, B, C } = fixture(),
    work = [],
    events = [];
  ctx.subscribe((e) => {
    if (e.action === 'set') events.push(e);
  });
  const b = observeCtx2DerivedNode(ctx, B, 'A', (cause) => {
    work.push(['B', cause]);
    B.setValue(A.getValue() * 2);
  });
  const c = observeCtx2DerivedNode(ctx, C, 'B', (cause) => {
    work.push(['C', cause]);
    C.setValue(B.getValue() + 1);
  });
  const rev = ctx.getRevision();
  A.setValue(3);
  assert.deepEqual([A.getValue(), B.getValue(), C.getValue()], [3, 6, 7]);
  assert.equal(ctx.getRevision(), rev + 3);
  assert.deepEqual(
    work.map(([name]) => name),
    ['B', 'C'],
  );
  assert.deepEqual(
    work.map(([, cause]) => cause.originPath),
    [A.getPath(), A.getPath()],
  );
  assert.deepEqual(
    work.map(([, cause]) => cause.originRevision),
    [rev + 1, rev + 1],
  );
  assert.ok(work.every(([, cause]) => Object.isFrozen(cause)));
  b.dispose();
  c.dispose();
});

test('Step10: return to original variable skips evaluating it BEFORE callback', () => {
  const { ctx, A, B, C } = fixture();
  const counts = { A: 0, B: 0, C: 0 };
  const subscriptions = [
    observeCtx2DerivedNode(ctx, A, 'C', () => {
      counts.A++;
      A.setValue(999);
    }),
    observeCtx2DerivedNode(ctx, B, 'A', () => {
      counts.B++;
      B.setValue(A.getValue() + 1);
    }),
    observeCtx2DerivedNode(ctx, C, 'B', () => {
      counts.C++;
      C.setValue(B.getValue() + 1);
    }),
  ];
  A.setValue(2);
  assert.deepEqual(counts, { A: 0, B: 1, C: 1 });
  assert.equal(A.getValue(), 2);
  subscriptions.forEach((s) => s.dispose());
});

test('Step10: same-valued calculation produces no downstream event', () => {
  const { ctx, A, B, C } = fixture(),
    counts = { B: 0, C: 0 };
  const stopB = observeCtx2DerivedNode(ctx, B, 'A', () => {
    counts.B++;
    B.setValue(5);
  });
  const stopC = observeCtx2DerivedNode(ctx, C, 'B', () => {
    counts.C++;
    C.setValue(9);
  });
  A.setValue(2);
  A.setValue(3);
  assert.deepEqual(counts, { B: 2, C: 1 });
  stopB.dispose();
  stopC.dispose();
});

test('Step10: independent explicitly consolidated sources activate only their actual outputs', () => {
  const { ctx, scope, A, D, B, C } = fixture(),
    seen = [];
  const left = observeCtx2DerivedNode(ctx, B, 'A', (cause) => {
    seen.push(['B', cause.originPath, cause.originRevision]);
    B.setValue(A.getValue() + 10);
  });
  const right = observeCtx2DerivedNode(ctx, C, 'D', (cause) => {
    seen.push(['C', cause.originPath, cause.originRevision]);
    C.setValue(D.getValue() + 20);
  });
  const rev = ctx.getRevision();
  ctx.mutate('consolidated', () => ctx.setMembers(scope, { A: 3, D: 7 }));
  assert.deepEqual(seen, [
    ['B', A.getPath(), rev + 1],
    ['C', D.getPath(), rev + 1],
  ]);
  assert.deepEqual([B.getValue(), C.getValue()], [13, 27]);
  left.dispose();
  right.dispose();
});

test('Step10: one expression with two changed inputs receives two independent causes, not unrelated source', () => {
  const { ctx, scope, A, D, B } = fixture(),
    seen = [];
  scope.addChild('X', 1);
  const b = observeCtx2DerivedNode(ctx, B, 'A + D', (cause) => {
    seen.push(cause.originPath);
    B.setValue(A.getValue() + D.getValue());
  });
  ctx.setMembers(scope, { A: 2, D: 3, X: 9 });
  assert.deepEqual(seen, [A.getPath(), D.getPath()]);
  assert.equal(B.getValue(), 5);
  b.dispose();
});

test('Step10: initially absent dependency rebinds and triggers calculation at its creation', () => {
  const { ctx, root, B } = fixture(),
    seen = [];
  const observer = observeCtx2DerivedNode(ctx, B, '$.optional.Value', (cause) =>
    seen.push(cause.changedPath),
  );
  const optional = root.addChild('optional');
  assert.equal(seen.length, 1);
  optional.addChild('Value', 4);
  assert.equal(seen.length, 2);
  optional.getChild('Value').setValue(6);
  assert.equal(seen.length, 3);
  assert.deepEqual(seen, ['ctx.optional', 'ctx.optional.Value', 'ctx.optional.Value']);
  observer.dispose();
});

test('Step10: lexical shadow creation and removal are recalculation causes', () => {
  const { ctx, A, B } = fixture(),
    causes = [];
  const observer = observeCtx2DerivedNode(ctx, B, 'A', (cause) => causes.push(cause.changedPath));
  A.setValue(2);
  const shadow = B.addChild('A', 9);
  const shadowPath = shadow.getPath();
  shadow.setValue(10);
  A.setValue(12);
  shadow.delete();
  assert.deepEqual(causes, [A.getPath(), shadowPath, shadowPath, shadowPath]);
  observer.dispose();
});

test('Step10: named reordering changes indexed observer with collection as causal input', () => {
  const { ctx, root, B } = fixture(),
    rows = root.addChild('rows');
  rows.populate(
    [
      { Id: 'A', Amount: 4 },
      { Id: 'B', Amount: 6 },
    ],
    false,
    'consolidated',
    'Id',
  );
  const sources = [];
  const observer = observeCtx2DerivedNode(ctx, B, '$.rows[0].Amount', (cause) => {
    sources.push(cause.changedPath);
    const record = rows.getChildren()[0];
    B.setValue(record.getChild('Amount').getValue());
  });
  rows.populate(
    [
      { Id: 'B', Amount: 6 },
      { Id: 'A', Amount: 4 },
    ],
    false,
    'consolidated',
    'Id',
  );
  assert.equal(B.getValue(), 6);
  assert.deepEqual([...new Set(sources)], ['ctx.rows']);
  observer.dispose();
});

test('Step10: output deletion and disposer retire all dependency subscriptions', () => {
  const { ctx, A, B } = fixture();
  let count = 0;
  const binding = observeCtx2DerivedNode(ctx, B, 'A', () => count++);
  A.setValue(4);
  assert.equal(count, 1);
  B.delete();
  assert.equal(binding.isDisposed(), true);
  A.setValue(5);
  assert.equal(count, 1);
  assert.equal(ctx.subscriptionInfo().filter((r) => r.label?.includes('derived')).length, 0);
});

test('Step10: queued asynchronous observer is canceled when output is deleted before delivery', async () => {
  const { ctx, A, B } = fixture();
  let count = 0;
  const binding = observeCtx2DerivedNode(ctx, B, 'A', () => count++, { async: true });
  A.setValue(2);
  B.delete();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(count, 0);
  assert.equal(binding.isDisposed(), true);
});

test('Step10: calculation failures are observable and later events still succeed', () => {
  const { ctx, A, B } = fixture(),
    failures = [];
  let fail = true;
  const binding = observeCtx2DerivedNode(
    ctx,
    B,
    'A',
    () => {
      if (fail) throw Error('derived failure');
      B.setValue(A.getValue() + 1);
    },
    { onError: (error, cause) => failures.push([String(error), cause.originPath]) },
  );
  A.setValue(2);
  assert.equal(failures.length, 1);
  assert.match(failures[0][0], /derived failure/);
  assert.match(String(binding.getLastError()), /derived failure/);
  fail = false;
  A.setValue(3);
  assert.equal(B.getValue(), 4);
  assert.equal(binding.getLastError(), null);
  binding.dispose();
});

test('Step10: callback must be synchronous; returned promises report contract errors', () => {
  const { ctx, A, B } = fixture(),
    errors = [];
  const o = observeCtx2DerivedNode(ctx, B, 'A', () => Promise.resolve(1), {
    onError: (e) => errors.push(String(e)),
  });
  A.setValue(2);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /synchronous/);
  o.dispose();
});

test('Step10: consolidated mutations in a recalculation retain original event revision', () => {
  const { ctx, A, B, C } = fixture(),
    events = [];
  ctx.subscribe((e) => events.push(e));
  const b = observeCtx2DerivedNode(ctx, B, 'A', () => {
    ctx.mutate('consolidated', () => {
      B.setValue(A.getValue() + 1);
      C.setValue(A.getValue() + 2);
    });
  });
  const rev = ctx.getRevision();
  A.setValue(3);
  const batch = events.find((e) => e.action === 'batch');
  assert.ok(batch);
  assert.equal(batch.originPath, A.getPath());
  assert.equal(batch.originRevision, rev + 1);
  b.dispose();
});

test('Step10: deterministic 2,000 mixed mutations match real legacy event-driven calculated results', () => {
  const { ctx, scope, A, D, B, C } = fixture(),
    E = scope.addChild('E', 0);
  const legacy = new ContextTreeRuntime({ scope: { A: 1, D: 5, B: 0, C: 0, E: 0 } });
  const legacyEvents = [],
    freshEvents = [];
  legacy.subscribe((event) => legacyEvents.push(event));
  ctx.subscribe((event) => freshEvents.push(event));
  legacy.subscribe((event) => {
    for (const path of event.paths) {
      // This is the legacy UIS event-driven dependency model with explicit
      // immutable origin restoration per independently changed input.
      const root = event.originPath ?? path;
      if (path === 'ctx.scope.A')
        legacy.withOriginPath(root, () => legacy.set('ctx.scope.B', legacy.get('ctx.scope.A') * 2));
      if (path === 'ctx.scope.D')
        legacy.withOriginPath(root, () => legacy.set('ctx.scope.C', legacy.get('ctx.scope.D') * 3));
      if (path === 'ctx.scope.B' || path === 'ctx.scope.C')
        legacy.withOriginPath(root, () =>
          legacy.set('ctx.scope.E', legacy.get('ctx.scope.B') + legacy.get('ctx.scope.C')),
        );
    }
  });
  const binds = [
    observeCtx2DerivedNode(ctx, B, 'A', () => B.setValue(A.getValue() * 2)),
    observeCtx2DerivedNode(ctx, C, 'D', () => C.setValue(D.getValue() * 3)),
    observeCtx2DerivedNode(ctx, E, 'B + C', () => E.setValue(B.getValue() + C.getValue())),
  ];
  let x = 0x294ac9f1;
  const rand = () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x >>> 0;
  };
  for (let i = 0; i < 2000; i++) {
    const n = rand() % 41,
      m = rand() % 47;
    if (i % 7 === 0) {
      legacy.setMembers('ctx.scope', { A: n, D: m });
      ctx.setMembers(scope, { A: n, D: m });
    } else if (i % 3 === 0) {
      legacy.set('ctx.scope.D', m);
      D.setValue(m);
    } else {
      legacy.set('ctx.scope.A', n);
      A.setValue(n);
    }
    for (const name of ['A', 'D', 'B', 'C', 'E']) {
      const actual = scope.getChild(name).getValue();
      assert.equal(actual, legacy.get(`ctx.scope.${name}`), `operation ${i}, ${name}`);
    }
  }
  assert.ok(freshEvents.length > 2000);
  assert.ok(legacyEvents.length > 2000);
  binds.forEach((b) => b.dispose());
});

test('Step10: reentrant diamond graph keeps original root cause but can legitimately re-evaluate common output', () => {
  const { ctx, A, B, C } = fixture(),
    B2 = C,
    totals = [],
    origins = [];
  const sink = ctx.getRoot().addChild('sink', 0);
  const bindings = [
    observeCtx2DerivedNode(ctx, B, 'A', () => B.setValue(A.getValue() * 2)),
    observeCtx2DerivedNode(ctx, B2, 'A', () => B2.setValue(A.getValue() * 3)),
    observeCtx2DerivedNode(ctx, sink, '$.scope.B + $.scope.C', (cause) => {
      origins.push([cause.originPath, cause.originRevision]);
      sink.setValue(B.getValue() + B2.getValue());
      totals.push(sink.getValue());
    }),
  ];
  const rootRevision = ctx.getRevision() + 1;
  A.setValue(8);
  assert.equal(sink.getValue(), 40);
  assert.ok(origins.length >= 1);
  assert.ok(origins.every(([path, rev]) => path === A.getPath() && rev === rootRevision));
  bindings.forEach((x) => x.dispose());
});

test('Step10: numeric [0] and quoted ["0"] input addresses never cross-trigger', () => {
  const { ctx, root, B, C } = fixture(),
    box = root.addChild('values');
  const ordinal = box.addChild(0),
    quoted = box.addChild('0');
  const n = ordinal.addChild('Amount', 1),
    s = quoted.addChild('Amount', 2);
  const seen = [];
  const observers = [
    observeCtx2DerivedNode(ctx, B, '$.values[0].Amount', (cause) =>
      seen.push(['index', cause.changedPath]),
    ),
    observeCtx2DerivedNode(ctx, C, '$.values["0"].Amount', (cause) =>
      seen.push(['string', cause.changedPath]),
    ),
  ];
  n.setValue(9);
  s.setValue(10);
  assert.deepEqual(seen, [
    ['index', n.getPath()],
    ['string', s.getPath()],
  ]);
  observers.forEach((x) => x.dispose());
});

test('Step10: deferred Step9 observation still propagates the exact original event revision', async () => {
  const { ctx, A, B, C } = fixture(),
    events = [];
  ctx.subscribe((e) => {
    if (e.action === 'set') events.push(e);
  });
  const derived = [
    observeCtx2DerivedNode(ctx, B, 'A', () => B.setValue(A.getValue() * 2), { async: true }),
    observeCtx2DerivedNode(ctx, C, 'B', () => C.setValue(B.getValue() + 1)),
  ];
  const firstRevision = ctx.getRevision() + 1;
  A.setValue(9);
  assert.equal(B.getValue(), 0);
  assert.equal(C.getValue(), 0);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual([B.getValue(), C.getValue()], [18, 19]);
  const outputEvents = events.filter((e) => e.path === B.getPath() || e.path === C.getPath());
  assert.equal(outputEvents.length, 2);
  assert.ok(
    outputEvents.every((e) => e.originPath === A.getPath() && e.originRevision === firstRevision),
  );
  derived.forEach((x) => x.dispose());
});

test('Step10: reentrant named reorder does not misdiagnose an already superseded indexed value event', () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot(),
    scope = root.addChild('scope'),
    rows = root.addChild('rows');
  const a = { Id: 'A', Amount: 1 },
    b = { Id: 'B', Amount: 2 };
  rows.populate([a, b], false, 'individual', 'Id');
  const out = scope.addChild('Out', 0),
    aAmount = rows.getChild('A').getChild('Amount');
  const errors = [],
    sources = [];
  // This subscriber must execute first. It commits newer structure events
  // before the original physical A.Amount event reaches the indexed observer.
  aAmount.subscribe('change', () => rows.populate([b, a]));
  const observer = observeCtx2DerivedNode(
    ctx,
    out,
    '$rows[0].Amount',
    (cause) => {
      sources.push([cause.triggerRevision, cause.changedPath]);
      out.setValue(rows.getChild(0).getChild('Amount').getValue());
    },
    { onError: (error) => errors.push(String(error)) },
  );
  const originalRevision = ctx.getRevision() + 1;
  aAmount.setValue(9);
  assert.equal(out.getValue(), 2);
  assert.ok(sources.some(([, path]) => path === rows.getPath()));
  assert.ok(sources.every(([rev]) => rev > originalRevision));
  assert.deepEqual(errors, []);
  assert.equal(observer.getLastError(), null);
  observer.dispose();
});

test('Step10: a newer reentrant mutation never suppresses an older still-attributable individual event', () => {
  const { ctx, A, B, C } = fixture(),
    sources = [],
    errors = [];
  // A changes C reentrantly. Both events remain valid observed inputs of B.
  A.subscribe('change', () => C.setValue(8));
  const observer = observeCtx2DerivedNode(
    ctx,
    B,
    'A + C',
    (cause) => {
      sources.push([cause.triggerRevision, cause.changedPath]);
      B.setValue(A.getValue() + C.getValue());
    },
    { onError: (error) => errors.push(String(error)) },
  );
  A.setValue(4);
  assert.equal(B.getValue(), 12);
  assert.deepEqual(
    sources.map(([, path]) => path),
    [C.getPath(), A.getPath()],
  );
  assert.ok(sources[0][0] > sources[1][0]);
  assert.deepEqual(errors, []);
  assert.equal(observer.getLastError(), null);
  observer.dispose();
});
