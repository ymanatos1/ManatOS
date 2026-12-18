/** Permanent Step10 asynchronous calculated-output semantics; real CTX2 nodes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import {
  observeCtx2AsyncDerivedNode,
  observeCtx2DerivedNode,
} from '../dist/context2/ctx2-propagation.js';

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
};
const fixture = () => {
  const ctx = new Ctx2(),
    scope = ctx.getRoot().addChild('scope');
  const nodes = {};
  for (const [key, value] of Object.entries({ A: 0, X: 0, B: 0, C: 0, D: 0, E: 0, Z: 0 }))
    nodes[key] = scope.addChild(key, value);
  return { ctx, scope, ...nodes };
};
const changed = (event) => event.action === 'set';

test('async B publishes only upon resolution under original immutable A -> B causal chain', async () => {
  const t = fixture(),
    d = deferred(),
    events = [],
    causes = [];
  t.ctx.subscribe((event) => {
    if (changed(event)) events.push(event);
  });
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', (cause) => {
    causes.push(cause);
    return d.promise;
  });
  t.A.setValue(5);
  assert.equal(t.B.getValue(), 0);
  assert.equal(observer.isPending(), true);
  d.resolve(15);
  await flush();
  assert.equal(t.B.getValue(), 15);
  assert.equal(observer.isPending(), false);
  assert.equal(causes.length, 1);
  assert.deepEqual(events[1].causalChain, [
    { path: t.A.getPath(), revision: events[0].revision },
    { path: t.B.getPath() },
  ]);
  assert.ok(Object.isFrozen(causes[0].causalChain));
  observer.dispose();
});

test('out-of-order completion cannot overwrite newer input value', async () => {
  const t = fixture(),
    pending = [];
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => {
    const d = deferred();
    pending.push(d);
    return d.promise;
  });
  t.A.setValue(1);
  t.A.setValue(2);
  assert.equal(pending.length, 2);
  pending[1].resolve(200);
  await flush();
  assert.equal(t.B.getValue(), 200);
  pending[0].resolve(100);
  await flush();
  assert.equal(t.B.getValue(), 200);
  observer.dispose();
});

test('invalidation is synchronous even before any awaiting evaluation settles', async () => {
  const t = fixture(),
    pending = [];
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => {
    const d = deferred();
    pending.push(d);
    return d.promise;
  });
  t.A.setValue(1);
  const old = pending[0];
  t.A.setValue(2);
  old.resolve(11);
  await flush();
  assert.equal(t.B.getValue(), 0);
  pending[1].resolve(22);
  await flush();
  assert.equal(t.B.getValue(), 22);
  observer.dispose();
});

test('deferred dependency observation option is rejected for async calculated outputs', () => {
  const t = fixture();
  assert.throws(
    () => observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => Promise.resolve(2), { async: true }),
    /synchron|deferred|async.*observation/i,
  );
});

test('direct output mutation supersedes in-flight async result', async () => {
  const t = fixture(),
    d = deferred();
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => d.promise);
  t.A.setValue(1);
  t.B.setValue(99);
  d.resolve(123);
  await flush();
  assert.equal(t.B.getValue(), 99);
  observer.dispose();
});

test('irrelevant input mutation does not suppress a valid async result', async () => {
  const t = fixture(),
    d = deferred();
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => d.promise);
  t.A.setValue(4);
  t.Z.setValue(11);
  d.resolve(40);
  await flush();
  assert.equal(t.B.getValue(), 40);
  observer.dispose();
});

test('disposing observer cancels publication from pending async result', async () => {
  const t = fixture(),
    d = deferred();
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => d.promise);
  t.A.setValue(1);
  observer.dispose();
  d.resolve(4);
  await flush();
  assert.equal(t.B.getValue(), 0);
  assert.equal(observer.isDisposed(), true);
});

test('owner deletion and same-path recreation cannot receive obsolete result', async () => {
  const t = fixture(),
    d = deferred();
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => d.promise);
  t.A.setValue(1);
  t.B.delete();
  const replacement = t.scope.addChild('B', 77);
  d.resolve(6);
  await flush();
  assert.equal(replacement.getValue(), 77);
  assert.equal(observer.isDisposed(), true);
});

test('separate lexical scope deletion cancels pending result', async () => {
  const t = fixture(),
    local = t.scope.addChild('inner'),
    d = deferred();
  local.addChild('A', 9);
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => d.promise, { scope: local });
  local.getChild('A').setValue(10);
  local.delete();
  d.resolve(999);
  await flush();
  assert.equal(t.B.getValue(), 0);
  assert.equal(observer.isDisposed(), true);
  assert.equal(
    t.ctx.subscriptionInfo(t.B.getPath()).filter((r) => r.label.startsWith('ctx2-async-output:'))
      .length,
    0,
    "deleted lexical scope must retire the async binding's output watch",
  );
});

test('current async rejection reports error and leaves result unchanged', async () => {
  const t = fixture(),
    d = deferred(),
    errors = [];
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => d.promise, {
    onError: (err) => errors.push(err.message),
  });
  t.A.setValue(1);
  d.reject(Error('async failed'));
  await flush();
  assert.equal(t.B.getValue(), 0);
  assert.deepEqual(errors, ['async failed']);
  assert.match(String(observer.getLastError()), /async failed/);
  assert.equal(observer.isPending(), false);
  observer.dispose();
});

test('obsolete async rejection does not poison a newer valid result', async () => {
  const t = fixture(),
    pending = [],
    errors = [];
  const observer = observeCtx2AsyncDerivedNode(
    t.ctx,
    t.B,
    'A',
    () => {
      const d = deferred();
      pending.push(d);
      return d.promise;
    },
    { onError: (e) => errors.push(e) },
  );
  t.A.setValue(1);
  t.A.setValue(2);
  pending[0].reject(Error('old invalidation'));
  await flush();
  pending[1].resolve(22);
  await flush();
  assert.equal(t.B.getValue(), 22);
  assert.deepEqual(errors, []);
  assert.equal(observer.getLastError(), null);
  observer.dispose();
});

test('async evaluation begins with no active cause; only controlled publication inherits source', async () => {
  const t = fixture(),
    seen = [];
  t.ctx.subscribe((e) => {
    if (changed(e)) seen.push(e);
  });
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => {
    // An unrelated synchronous side effect during evaluation must NOT inherit A.
    t.Z.setValue(7);
    return Promise.resolve(12);
  });
  t.A.setValue(1);
  await flush();
  assert.equal(t.B.getValue(), 12);
  const z = seen.find((e) => e.path === t.Z.getPath());
  const b = seen.find((e) => e.path === t.B.getPath());
  assert.equal(z.originPath, null);
  assert.equal(b.originPath, t.A.getPath());
  observer.dispose();
});

test('async calculated output can trigger 3-4 further ordinary and async event cascades', async () => {
  const t = fixture(),
    events = [];
  t.ctx.subscribe((e) => {
    if (changed(e)) events.push(e);
  });
  const b = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => Promise.resolve(t.A.getValue() + 1));
  const c = observeCtx2AsyncDerivedNode(t.ctx, t.C, 'B', () => Promise.resolve(t.B.getValue() + 1));
  const d = observeCtx2DerivedNode(t.ctx, t.D, 'C', () => t.D.setValue(t.C.getValue() + 1));
  t.D.subscribe('change', () => t.E.setValue(t.D.getValue() + 1));
  t.A.setValue(10);
  await flush();
  await flush();
  assert.deepEqual(
    [t.B, t.C, t.D, t.E].map((n) => n.getValue()),
    [11, 12, 13, 14],
  );
  const e = events.find((x) => x.path === t.E.getPath());
  const a = events.find((x) => x.path === t.A.getPath());
  assert.deepEqual(e.causalChain, [
    { path: t.A.getPath(), revision: a.revision },
    ...['B', 'C', 'D', 'E'].map((k) => ({ path: t[k].getPath() })),
  ]);
  b.dispose();
  c.dispose();
  d.dispose();
});

test('return to A and internal B-C-B cycles are stopped without evaluating repeated output', async () => {
  const t = fixture(),
    counts = { A: 0, B: 0, C: 0 };
  const a = observeCtx2AsyncDerivedNode(t.ctx, t.A, 'C', () => {
    counts.A++;
    return Promise.resolve(999);
  });
  const b = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A + C', () => {
    counts.B++;
    return Promise.resolve(t.A.getValue() + 1);
  });
  const c = observeCtx2AsyncDerivedNode(t.ctx, t.C, 'B', () => {
    counts.C++;
    return Promise.resolve(t.B.getValue() + 1);
  });
  t.A.setValue(2);
  await flush();
  await flush();
  assert.equal(t.A.getValue(), 2);
  assert.deepEqual(counts, { A: 0, B: 1, C: 1 });
  a.dispose();
  b.dispose();
  c.dispose();
});

test('same computed value does not emit a second output event', async () => {
  const t = fixture(),
    events = [];
  t.ctx.subscribe((e) => {
    if (changed(e) && e.path === t.B.getPath()) events.push(e);
  });
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => Promise.resolve(8));
  t.A.setValue(1);
  await flush();
  t.A.setValue(2);
  await flush();
  assert.equal(t.B.getValue(), 8);
  assert.equal(events.length, 1);
  observer.dispose();
});

test('independent async output bindings cannot invalidate each other', async () => {
  const t = fixture(),
    b = deferred(),
    c = deferred();
  const ob = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => b.promise);
  const oc = observeCtx2AsyncDerivedNode(t.ctx, t.C, 'X', () => c.promise);
  t.A.setValue(1);
  t.X.setValue(2);
  c.resolve(200);
  await flush();
  b.resolve(100);
  await flush();
  assert.deepEqual([t.B.getValue(), t.C.getValue()], [100, 200]);
  ob.dispose();
  oc.dispose();
});

test('deterministic high-volume overlapping async calculations use newest invalidation for each output', async () => {
  const t = fixture(),
    events = [];
  t.ctx.subscribe((e) => {
    if (changed(e) && e.path === t.B.getPath()) events.push(e);
  });
  const pending = [];
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => {
    const d = deferred();
    pending.push(d);
    return d.promise;
  });
  for (let i = 1; i <= 1600; i++) t.A.setValue(i);
  assert.equal(pending.length, 1600);
  for (let i = 1599; i >= 0; i--) pending[i].resolve(i + 1);
  await flush();
  assert.equal(t.B.getValue(), 1600);
  assert.equal(events.length, 1);
  assert.equal(events[0].causalChain[0].revision, events[0].originRevision);
  observer.dispose();
});

test('three seeded 4-deep async cascades with interleaved root sources settle to newest values', async () => {
  for (const seed of [9, 41, 117]) {
    const t = fixture();
    let state = seed;
    const rand = () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return state >>> 0;
    };
    const b = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', async () => {
      await Promise.resolve();
      return t.A.getValue() + 1;
    });
    const c = observeCtx2AsyncDerivedNode(t.ctx, t.C, 'B', async () => {
      await Promise.resolve();
      return t.B.getValue() + 1;
    });
    const d = observeCtx2DerivedNode(t.ctx, t.D, 'C', () => t.D.setValue(t.C.getValue() + 1));
    t.D.subscribe('change', () => t.E.setValue(t.D.getValue() + 1));
    for (let i = 0; i < 550; i++) {
      const v = rand() % 100000;
      t.A.setValue(v);
      t.X.setValue(rand() % 10000);
      if (i % 20 === 0) await flush();
    }
    await flush();
    await flush();
    assert.deepEqual(
      [t.B, t.C, t.D, t.E].map((n) => n.getValue()),
      [t.A.getValue() + 1, t.A.getValue() + 2, t.A.getValue() + 3, t.A.getValue() + 4],
    );
    b.dispose();
    c.dispose();
    d.dispose();
  }
});

test('reentrant event revision inversion must not make an older input supersede a newer one', async () => {
  const t = fixture(),
    pending = [],
    seen = [];
  t.A.subscribe('change', () => {
    if (t.A.getValue() === 1) t.ctx.withoutCausalContext(() => t.A.setValue(2));
  });
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', (cause) => {
    seen.push(cause.triggerRevision);
    const d = deferred();
    pending.push(d);
    return d.promise;
  });
  t.A.setValue(1);
  assert.equal(t.A.getValue(), 2);
  // Reentrant delivery may reach this observer as revision 102 then 101.
  assert.equal(seen[0], t.ctx.getRevision());
  assert.equal(pending.length, 1, 'older, later-delivered events must not start stale evaluations');
  pending[0].resolve(200);
  await flush();
  assert.equal(t.B.getValue(), 200);
  observer.dispose();
});

test('sequential setMembers invalidates async B for A then X without forcing stale intermediate publication', async () => {
  const t = fixture(),
    seen = [];
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A + X', (cause) => {
    seen.push([cause.originPath, t.A.getValue(), t.X.getValue()]);
    return Promise.resolve(t.A.getValue() + t.X.getValue());
  });
  t.ctx.setMembers(t.scope, { A: 3, X: 4 });
  assert.deepEqual(seen, [
    [t.A.getPath(), 3, 0],
    [t.X.getPath(), 3, 4],
  ]);
  await flush();
  assert.equal(t.B.getValue(), 7);
  observer.dispose();
});

test('lexical shadow creation invalidates in-flight async result, then new value wins', async () => {
  const t = fixture(),
    pending = [];
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => {
    const d = deferred();
    pending.push(d);
    return d.promise;
  });
  t.A.setValue(3);
  const local = t.B.addChild('A', 10); // now B.A shadows scope.A
  assert.equal(pending.length, 2);
  pending[0].resolve(3);
  pending[1].resolve(10);
  await flush();
  assert.equal(t.B.getValue(), 10);
  local.delete();
  observer.dispose();
});

test('named indexed rebind invalidates prior pending calculated result', async () => {
  const t = fixture(),
    rows = t.ctx.getRoot().addChild('rows'),
    pending = [];
  rows.populate(
    [
      { Id: 'A', Amount: 1 },
      { Id: 'B', Amount: 2 },
    ],
    false,
    'consolidated',
    'Id',
  );
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.C, '$.rows[0].Amount', () => {
    const d = deferred();
    pending.push(d);
    return d.promise;
  });
  rows.getChild('A').getChild('Amount').setValue(3);
  assert.equal(
    pending.length,
    1,
    'physical named child mutation must match its positional dependency',
  );
  rows.populate(
    [
      { Id: 'B', Amount: 2 },
      { Id: 'A', Amount: 3 },
    ],
    false,
    'consolidated',
    'Id',
  );
  assert.equal(pending.length, 2, 'positional rebinding must invalidate previous calculation');
  for (let i = 0; i < pending.length; i++) pending[i].resolve(i === pending.length - 1 ? 2 : 3);
  await flush();
  assert.equal(t.C.getValue(), 2);
  observer.dispose();
});

test('rejected computation does not leak its causal origin to a subsequent independent change', async () => {
  const t = fixture(),
    d = deferred(),
    events = [];
  t.ctx.subscribe((e) => {
    if (changed(e)) events.push(e);
  });
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => d.promise);
  t.A.setValue(3);
  d.reject(Error('failed'));
  await flush();
  t.Z.setValue(8);
  const z = events.find((e) => e.path === t.Z.getPath());
  assert.equal(z.originPath, null);
  assert.deepEqual(z.causalChain, [{ path: t.Z.getPath(), revision: z.revision }]);
  observer.dispose();
});

test('internal asynchronous cycle skips silently, settles, and preserves fresh actions', async () => {
  const t = fixture(),
    counts = { B: 0, C: 0 },
    errors = [],
    settled = [];
  const b = observeCtx2AsyncDerivedNode(
    t.ctx,
    t.B,
    'A + C',
    () => {
      counts.B++;
      return Promise.resolve(t.A.getValue() + 1);
    },
    {
      onError: (error) => errors.push(String(error)),
      onSettled: (cause) => settled.push(cause.originRevision),
    },
  );
  const c = observeCtx2AsyncDerivedNode(t.ctx, t.C, 'B', () => {
    counts.C++;
    return Promise.resolve(t.B.getValue() + 1);
  });
  t.A.setValue(1);
  await flush();
  await flush();
  assert.deepEqual(counts, { B: 1, C: 1 });
  assert.equal(b.isPending(), false);
  assert.equal(settled.length, 2, 'normal result and suppressed circular return both settle');
  assert.deepEqual(errors, []);
  assert.equal(b.getLastError(), null);
  t.A.setValue(2);
  await flush();
  await flush();
  assert.deepEqual(counts, { B: 2, C: 2 });
  assert.equal(settled.length, 4, 'new user action creates a new independent causal chain');
  assert.deepEqual(errors, []);
  assert.equal(b.getLastError(), null);
  b.dispose();
  c.dispose();
});

test('synchronous Step10 indexed dependency must recognize actual named physical value change', () => {
  const t = fixture(),
    rows = t.ctx.getRoot().addChild('rows'),
    causes = [];
  rows.populate(
    [
      { Id: 'A', Amount: 1 },
      { Id: 'B', Amount: 2 },
    ],
    false,
    'consolidated',
    'Id',
  );
  const o = observeCtx2DerivedNode(t.ctx, t.C, '$.rows[0].Amount', (cause) => {
    causes.push(cause.changedPath);
    t.C.setValue(rows.getChild(0).getChild('Amount').getValue());
  });
  rows.getChild('A').getChild('Amount').setValue(9);
  assert.equal(t.C.getValue(), 9);
  assert.deepEqual(causes, ['ctx.rows.A.Amount']);
  o.dispose();
});

test('indexed descendant deletion and recreation invalidate pending async work without stale publication', async () => {
  const t = fixture(),
    rows = t.ctx.getRoot().addChild('rows'),
    pending = [];
  rows.populate([{ Id: 'A', Amount: 1 }], false, 'consolidated', 'Id');
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.C, '$.rows[0].Amount', () => {
    const d = deferred();
    pending.push(d);
    return d.promise;
  });
  const amount = rows.getChild('A').getChild('Amount');
  amount.setValue(4);
  amount.delete();
  rows.getChild('A').addChild('Amount', 8);
  assert.ok(pending.length >= 2, 'recreation must invalidate the old calculation');
  for (let i = 0; i < pending.length; i++) pending[i].resolve(i === pending.length - 1 ? 8 : 4);
  await flush();
  assert.equal(t.C.getValue(), 8);
  observer.dispose();
});

test('Step10 settlement hook observes equal async result with no second output write', async () => {
  const t = fixture(),
    settled = [],
    changes = [];
  t.B.subscribe('change', () => changes.push(t.B.getValue()));
  let owner;
  owner = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => Promise.resolve(7), {
    onSettled: (cause) => settled.push([cause.originPath, owner.isPending(), t.B.getValue()]),
  });
  t.A.setValue(1);
  await flush();
  t.A.setValue(2);
  await flush();
  assert.deepEqual(changes, [7]);
  assert.deepEqual(settled, [
    [t.A.getPath(), false, 7],
    [t.A.getPath(), false, 7],
  ]);
  owner.dispose();
});

test('Step10 settlement hook ignores superseded and retired async completions, reports current failures', async () => {
  const t = fixture(),
    pending = [],
    settled = [];
  const owner = observeCtx2AsyncDerivedNode(
    t.ctx,
    t.B,
    'A',
    () => {
      const d = deferred();
      pending.push(d);
      return d.promise;
    },
    { onSettled: (cause) => settled.push(cause.changedPath) },
  );
  t.A.setValue(1);
  t.A.setValue(2);
  pending[0].resolve(10);
  await flush();
  assert.deepEqual(settled, []);
  pending[1].reject(Error('latest failed'));
  await flush();
  assert.deepEqual(settled, [t.A.getPath()]);
  assert.equal(owner.isPending(), false);
  t.A.setValue(3);
  owner.dispose();
  pending[2].resolve(30);
  await flush();
  assert.deepEqual(settled, [t.A.getPath()]);
});

test('Step15E3C4 optional cause admission suppresses ambiguity without creating a second calculation owner', async () => {
  const t = fixture(),
    ran = [],
    settled = [];
  const observer = observeCtx2AsyncDerivedNode(
    t.ctx,
    t.B,
    'A + X',
    (cause) => {
      ran.push(cause.changedPath);
      return Promise.resolve(t.A.getValue() + t.X.getValue());
    },
    {
      acceptCause: (cause) => cause.changedPath === t.X.getPath(),
      onSettled: (cause) => settled.push(cause.changedPath),
    },
  );
  t.A.setValue(1);
  await flush();
  assert.deepEqual(ran, []);
  assert.equal(observer.isPending(), false);
  t.X.setValue(5);
  await flush();
  assert.deepEqual(ran, [t.X.getPath()]);
  assert.equal(t.B.getValue(), 6);
  assert.deepEqual(settled, [t.A.getPath(), t.X.getPath()]);
  observer.dispose();
});

test('Step15E3C4 excluded newer cause invalidates older pending result without publishing it', async () => {
  const t = fixture(),
    pending = [],
    settled = [];
  const observer = observeCtx2AsyncDerivedNode(
    t.ctx,
    t.B,
    'A + X',
    () => {
      const d = deferred();
      pending.push(d);
      return d.promise;
    },
    {
      acceptCause: (cause) => cause.changedPath === t.X.getPath(),
      onSettled: (cause) => settled.push(cause.changedPath),
    },
  );
  t.X.setValue(3);
  assert.equal(observer.isPending(), true);
  t.A.setValue(4);
  assert.equal(observer.isPending(), false);
  pending[0].resolve(999);
  await flush();
  assert.equal(t.B.getValue(), 0);
  assert.deepEqual(settled, [t.A.getPath()]);
  observer.dispose();
});

test('Step15E3C4 an input-priority exception reports a live failure but can recover on the next event', async () => {
  const t = fixture(),
    errors = [];
  let rejectCause = true;
  const observer = observeCtx2AsyncDerivedNode(t.ctx, t.B, 'A', () => Promise.resolve(42), {
    acceptCause: () => {
      if (rejectCause) throw Error('Invalid consumer priority');
      return true;
    },
    onError: (e) => errors.push(e.message),
  });
  t.A.setValue(1);
  await flush();
  assert.equal(t.B.getValue(), 0);
  assert.equal(observer.isPending(), false);
  assert.match(String(observer.getLastError()), /Invalid consumer priority/);
  assert.deepEqual(errors, ['Invalid consumer priority']);
  rejectCause = false;
  t.A.setValue(2);
  await flush();
  assert.equal(t.B.getValue(), 42);
  assert.equal(observer.getLastError(), null);
  observer.dispose();
});
