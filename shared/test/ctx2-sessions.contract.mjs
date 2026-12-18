/** Permanent session contracts. Sessions consolidate delivery, not rollback. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { Ctx2Host } from '../dist/context2/ctx2-host.js';
import { ContextTreeRuntime } from '../dist/context/context-tree-runtime.js';

const fixture = () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const a = root.addChild('A', 1, 'number', 'field');
  const b = root.addChild('B', 2);
  const events = [];
  ctx.subscribe((e) => events.push(e));
  return { ctx, root, a, b, events };
};
const tick = () => new Promise((resolve) => queueMicrotask(resolve));

test('session: individual preserves exact ordinary delivery and revisions', () => {
  const { ctx, a, b, root, events } = fixture();
  const revision = ctx.getRevision();
  const result = ctx.mutate('individual', () => {
    a.setValue(3);
    assert.equal(events.length, 1);
    assert.equal(b.getValue(), 2);
    root.addChild('C', 4);
    b.delete();
    return 17;
  });
  assert.equal(result, 17);
  assert.deepEqual(
    events.map((e) => e.action),
    ['set', 'add', 'deleting', 'deleted'],
  );
  assert.equal(ctx.getRevision(), revision + 4);
});

test('session: mixed add/set event is frozen, ordered, exact, and committed before delivery', () => {
  const { ctx, a, b, root, events } = fixture();
  const rev = ctx.getRevision();
  let snapshot;
  root.subscribe('batch', (e) => {
    snapshot = [a.getValue(), b.getValue(), root.getChild('C').getValue(), e];
  });
  ctx.mutate('consolidated', () => {
    a.setValue(3);
    b.setValue(4);
    root.addChild('C', 5);
    a.setValue(6);
    assert.equal(events.length, 0);
  });
  assert.equal(events.length, 1);
  const e = events[0];
  assert.deepEqual(e, {
    action: 'batch',
    path: 'ctx',
    revision: rev + 1,
    originPath: null,
    originRevision: rev + 1,
    causalChain: null,
    calculationLineage: [],
    paths: ['ctx.A', 'ctx.B', 'ctx.C'],
    changes: [
      { action: 'set', path: 'ctx.A' },
      { action: 'set', path: 'ctx.B' },
      { action: 'add', path: 'ctx.C' },
      { action: 'set', path: 'ctx.A' },
    ],
  });
  assert.deepEqual(snapshot.slice(0, 3), [6, 4, 5]);
  assert.strictEqual(snapshot[3], e);
  assert.ok(
    Object.isFrozen(e) &&
      Object.isFrozen(e.paths) &&
      Object.isFrozen(e.changes) &&
      Object.isFrozen(e.changes[0]),
  );
});

test('session: typed and path subscriptions match each source operation, not other paths', () => {
  const { ctx, a, b, root } = fixture();
  const seen = [];
  const callback = (e) => seen.push(['once', e.action]);
  a.subscribe('change', callback);
  root.subscribe('add', callback);
  root.subscribe('batch', callback);
  a.subscribe('add', () => seen.push('wrong'));
  ctx.subscribe('ctx.C', 'change', () => seen.push('wrong'));
  ctx.subscribe('ctx.C', 'add', (e) => seen.push(['add', e.action]));
  b.subscribe('deleting', () => seen.push('wrong'));
  ctx.mutate('consolidated', () => {
    a.setValue(9);
    root.addChild('C');
  });
  assert.deepEqual(seen, [
    ['once', 'batch'],
    ['add', 'batch'],
  ]);
});

test('session: no-op and empty sessions leave revision unchanged', () => {
  const { ctx, a, events } = fixture();
  const rev = ctx.getRevision();
  ctx.mutate('consolidated', () => {
    a.setValue(1);
    ctx.mutate('consolidated', () => {});
  });
  assert.equal(ctx.getRevision(), rev);
  assert.equal(events.length, 0);
});

test('session: nested node and tree scopes join; conflicting mode rejected before work', () => {
  const { ctx, a, b, events } = fixture();
  let called = false;
  ctx.mutate('consolidated', () => {
    a.mutate('consolidated', () => a.setValue(3));
    assert.throws(
      () =>
        ctx.mutate('individual', () => {
          called = true;
        }),
      /Conflicting/,
    );
    b.setValue(4);
    assert.equal(events.length, 0);
  });
  assert.equal(called, false);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].paths, ['ctx.A', 'ctx.B']);
});

test('session: failed body publishes committed prefix, resets mode, no rollback', () => {
  const { ctx, a, b, events } = fixture();
  assert.throws(
    () =>
      ctx.mutate('consolidated', () => {
        a.setValue(3);
        throw Error('failure');
      }),
    /failure/,
  );
  assert.equal(a.getValue(), 3);
  assert.equal(events[0].action, 'batch');
  assert.equal(ctx.getNotificationMode(), 'individual');
  b.setValue(4);
  assert.equal(events[1].action, 'set');
});

test('session: async function rejected before execution, thenable return rejected and committed prefix flushed', () => {
  const { ctx, a, events } = fixture();
  let invoked = false;
  assert.throws(
    () =>
      ctx.mutate('consolidated', async () => {
        invoked = true;
      }),
    /synchronous/,
  );
  assert.equal(invoked, false);
  assert.throws(
    () =>
      ctx.mutate('consolidated', () => {
        a.setValue(3);
        return { then() {} };
      }),
    /synchronous/,
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].action, 'batch');
});

test('session: setMembers joins outer batch, maintains atomic value update', () => {
  const { ctx, a, b, root, events } = fixture();
  ctx.mutate('consolidated', () => {
    ctx.setMembers(root, { A: 3, B: 4 });
    assert.equal(events.length, 0);
    assert.equal(a.getValue(), 3);
    assert.equal(b.getValue(), 4);
  });
  assert.deepEqual(events[0].changes, [
    { action: 'set', path: 'ctx.A' },
    { action: 'set', path: 'ctx.B' },
  ]);
});

test('session: delete is a boundary, pre-delete node remains readable, callbacks outside scope', () => {
  const { ctx, a, b, root, events } = fixture();
  const child = b.addChild('child', 7);
  events.length = 0;
  let observed;
  b.subscribe('deleting', (e) => {
    if (e.path === 'ctx.B') {
      observed = [
        b.getValue(),
        child.getValue(),
        root.getChild('B') === b,
        ctx.getNotificationMode(),
      ];
    }
  });
  ctx.mutate('consolidated', () => {
    a.setValue(3);
    b.delete();
    root.addChild('C', 4);
  });
  assert.deepEqual(
    events.map((e) => e.action),
    ['batch', 'deleting', 'deleting', 'deleted', 'deleted', 'batch'],
  );
  assert.deepEqual(observed, [2, 7, true, 'individual']);
  assert.equal(root.getChild('B'), null);
  assert.deepEqual(
    events.map((e) => e.paths),
    [['ctx.A'], ['ctx.B'], ['ctx.B.child'], ['ctx.B.child'], ['ctx.B'], ['ctx.C']],
  );
});

test('deletion: overlapping ancestor request is rejected, original subtree deleted once', () => {
  const { root, events } = fixture();
  const p = root.addChild('P');
  const c = p.addChild('C');
  const d = c.addChild('D');
  events.length = 0;
  let rejected;
  c.subscribe('deleting', () => {
    rejected = p.delete();
  });
  assert.equal(c.delete(), true);
  assert.equal(rejected, false);
  assert.strictEqual(root.getChild('P'), p);
  assert.equal(c.getChildren().length, 0);
  assert.equal(d.getParent(), null);
  assert.deepEqual(
    events.map((e) => e.path),
    ['ctx.P.C', 'ctx.P.C.D', 'ctx.P.C.D', 'ctx.P.C'],
  );
  assert.equal(p.delete(), true);
});

test('deletion boundary: flushing earlier batch cannot delete the protected ancestor or target', () => {
  const { ctx, a, root, events } = fixture();
  const p = root.addChild('P');
  const c = p.addChild('C');
  events.length = 0;
  let results;
  root.subscribe('batch', () => {
    results = [p.delete(), c.delete()];
  });
  ctx.mutate('consolidated', () => {
    a.setValue(3);
    c.delete();
  });
  assert.deepEqual(results, [false, false]);
  assert.deepEqual(
    events.map((e) => e.action),
    ['batch', 'deleting', 'deleted'],
  );
  assert.strictEqual(root.getChild('P'), p);
});

test('session: reentrant callback inherits the source; nested batch preserves a shared causal prefix', () => {
  const { ctx, a, b, root, events } = fixture();
  a.subscribe('change', () => {
    assert.equal(ctx.getNotificationMode(), 'individual');
    ctx.mutate('consolidated', () => {
      b.setValue(9);
      root.addChild('C', 7);
    });
  });
  ctx.mutate('consolidated', () => a.setValue(3));
  // Reentrant sync delivery can reach a later listener out of revision order.
  const ordered = [...events].sort((a, b) => a.revision - b.revision);
  assert.deepEqual(
    ordered.map((e) => e.paths),
    [['ctx.A'], ['ctx.B', 'ctx.C']],
  );
  assert.equal(ordered[1].originPath, a.getPath()); // Generic callback joins A's cascade.
  assert.equal(ordered[1].revision, ordered[0].revision + 1);
});

test('session: explicit cascade origin survives batch and async delivery; return to origin blocked', async () => {
  const { ctx, a, b, root, events } = fixture();
  const c = root.addChild('C', 0);
  events.length = 0;
  b.subscribe(
    'change',
    (e) =>
      ctx.withCausalContext(
        {
          originPath: e.originPath,
          originRevision: e.originRevision,
          calculationLineage: [...e.calculationLineage, 'ctx.B', 'ctx.C'],
        },
        () => {
          a.setValue(999);
          c.setValue(4);
        },
      ),
    { async: true },
  );
  ctx.withOriginPath('ctx.A', () =>
    ctx.mutate('consolidated', () => {
      b.setValue(8);
      root.addChild('D', 1);
    }),
  );
  await tick();
  assert.equal(a.getValue(), 1);
  assert.equal(c.getValue(), 4);
  assert.deepEqual(
    events.map((e) => e.originPath),
    ['ctx.A', 'ctx.A'],
  );
});

test('session: independent explicit origins cannot be introduced inside consolidated scope', () => {
  const { ctx, a, events } = fixture();
  ctx.mutate('consolidated', () => {
    assert.throws(() => ctx.withOriginPath('ctx.B', () => a.setValue(3)), /before a consolidated/);
    a.setValue(4);
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].originPath, null);
});

test('session: async batch subscription preserves revision order, deduplicates, cancels', async () => {
  const { ctx, a, b, root } = fixture();
  const received = [];
  const fn = (e) => received.push(e.revision);
  const off = a.subscribe('change', fn, { async: true });
  root.subscribe('batch', fn, { async: true });
  const cancelled = [];
  const stop = root.subscribe('batch', (e) => cancelled.push(e), { async: true });
  ctx.mutate('consolidated', () => {
    a.setValue(3);
    b.setValue(4);
  });
  off();
  stop();
  ctx.mutate('consolidated', () => a.setValue(5));
  await tick();
  assert.equal(received.length, 2);
  assert.equal(received[1], received[0] + 1);
  assert.deepEqual(cancelled, []);
});

test('populate: node/tree/host use same generic implementation; no host required', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const events = [];
  ctx.subscribe((e) => events.push(e));
  const source = { nested: { A: 1 }, arr: [2, 3] };
  assert.strictEqual(ctx.populate(source, false, 'consolidated'), root);
  assert.equal(events.length, 1);
  assert.equal(events[0].action, 'batch');
  assert.strictEqual(root.getValue(), source);
  const n = root.getNode('nested.A');
  n.setValue(9);
  assert.equal(source.nested.A, 1);
  root.getChild('nested').populate({ A: 4, B: 5 }, false, 'consolidated');
  assert.strictEqual(root.getNode('nested.A'), n);
  assert.equal(n.getValue(), 4);
  const host = new Ctx2Host(ctx);
  host.populate(root.getChild('nested'), { A: 6 }, false, 'consolidated');
  assert.equal(n.getValue(), 6);
});

test('populate: replace retains target, publishes delete boundaries and final recreated additions', () => {
  const { root, events } = fixture();
  const p = root.addChild('P', undefined, null, 'field');
  const old = p.addChild('x', 1);
  events.length = 0;
  p.populate({ x: 2, y: 3 }, true, 'consolidated');
  assert.equal(p.getKind(), 'field');
  assert.notStrictEqual(p.getChild('x'), old);
  assert.equal(old.getParent(), null);
  assert.deepEqual(
    events.map((e) => e.action),
    ['batch', 'deleting', 'deleted', 'batch'],
  );
  assert.deepEqual(events[3].changes, [
    { action: 'add', path: 'ctx.P.x' },
    { action: 'add', path: 'ctx.P.y' },
  ]);
});

test('populate: omitted mode inherits outer consolidated session; cyclic source emits no event', () => {
  const { ctx, a, events } = fixture();
  const bad = {};
  bad.self = bad;
  ctx.mutate('consolidated', () => {
    assert.throws(() => a.populate(bad, true), /Cyclic/);
    a.populate({ x: 1 });
    assert.equal(events.length, 0);
  });
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].paths, ['ctx.A', 'ctx.A.x']);
});

test('populate: replacing a subtree from a descendant delete callback is rejected before change', () => {
  const { root } = fixture();
  const p = root.addChild('P', 1);
  const c = p.addChild('C', 2);
  let rejected = false;
  c.subscribe('deleting', () => {
    assert.throws(() => p.populate({ x: 3 }, true, 'consolidated'), /deleting subtree/);
    rejected = true;
  });
  c.delete();
  assert.equal(rejected, true);
  assert.equal(p.getValue(), 1);
  assert.equal(p.getChild('x'), null);
});

test('legacy parity: consolidated value group exposes all values and one revision, exact paths', () => {
  const legacy = new ContextTreeRuntime({ A: 1, B: 2 });
  const { ctx, a, b, events } = fixture();
  let oldEvent;
  let oldValues;
  legacy.subscribe((e) => {
    oldEvent = e;
    oldValues = [legacy.get('ctx.A'), legacy.get('ctx.B')];
  });
  const rev = ctx.getRevision();
  const oldRev = legacy.revision;
  legacy.setMembers('ctx', { A: 3, B: 4 });
  ctx.mutate('consolidated', () => {
    a.setValue(3);
    b.setValue(4);
  });
  assert.deepEqual([a.getValue(), b.getValue()], oldValues);
  assert.deepEqual(events[0].paths, oldEvent.paths);
  assert.equal(ctx.getRevision(), rev + 1);
  assert.equal(legacy.revision, oldRev + 1);
});

test('legacy parity: grouped explicit origin and changed paths match legacy atomic update', () => {
  const legacy = new ContextTreeRuntime({ A: 1, B: 2, source: 0 });
  const { ctx, a, b, root, events } = fixture();
  root.addChild('source', 0);
  events.length = 0;
  let old;
  legacy.subscribe((e) => (old = e));
  legacy.withOriginPath('ctx.source', () => legacy.setMembers('ctx', { A: 3, B: 4 }));
  ctx.withOriginPath('ctx.source', () =>
    ctx.mutate('consolidated', () => {
      a.setValue(3);
      b.setValue(4);
    }),
  );
  assert.deepEqual(events[0].paths, old.paths);
  assert.equal(events[0].originPath, old.originPath);
});

test('session: different trees choose modes independently; batch-only listeners ignore individual events', () => {
  const { ctx, a, root, events } = fixture();
  const other = fixture();
  const batches = [];
  root.subscribe('batch', (e) => batches.push(e));
  ctx.mutate('consolidated', () => {
    a.setValue(3);
    other.a.setValue(5);
    assert.equal(other.events[0].action, 'set');
    assert.equal(events.length, 0);
  });
  ctx.setMembers(root, { A: 7 });
  assert.equal(batches.length, 1);
  assert.equal(events[1].action, 'set');
});

test('session: host root and nested UI construction can publish one fully built surface event', () => {
  const host = new Ctx2Host();
  const ctx = host.getContext();
  const seen = [];
  ctx.subscribe((e) =>
    seen.push({
      event: e,
      level: ctx.getNode('ctx.ui.level'),
      ready: !!ctx.getNode('ctx.ui.level.data'),
    }),
  );
  ctx.mutate('consolidated', () => {
    host.initializeUiRoot({ clientKind: 'ctx2-test', clientVersion: '0.1.0', runtimeMode: 'test' });
    host.createUiLevel({ host: 'page', kind: 'entry' });
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].event.action, 'batch');
  assert.equal(seen[0].ready, true);
  assert.strictEqual(seen[0].level.getNode('#'), seen[0].level);
  assert.ok(seen[0].event.paths.includes('ctx.ui.level.data'));
});

test('session: path async delivery keeps order across delete boundary; retired node registration is cancelled', async () => {
  const { ctx, a, root } = fixture();
  const deliveries = [];
  const identity = [];
  ctx.subscribe('ctx.A', 'change', (e) => deliveries.push(e), { async: true });
  ctx.subscribe('ctx.A', 'deleting', (e) => deliveries.push(e), { async: true });
  a.subscribe('change', (e) => identity.push(e), { async: true });
  ctx.mutate('consolidated', () => {
    a.setValue(3);
    a.delete();
    root.addChild('A', 4);
  });
  await tick();
  assert.equal(identity.length, 0);
  assert.deepEqual(
    deliveries.map((e) => e.action),
    ['batch', 'deleting'],
  );
  assert.equal(deliveries[1].revision, deliveries[0].revision + 1);
  assert.equal(root.getChild('A').getValue(), 4);
});
