/** CTX2 approved sequential value-update contract: one event/variable/cascade. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { observeCtx2DerivedNode } from '../dist/context2/ctx2-propagation.js';

function fixture() {
  const ctx = new Ctx2(),
    scope = ctx.getRoot().addChild('scope');
  const a = scope.addChild('A', 1),
    x = scope.addChild('X', 2),
    b = scope.addChild('B', 3);
  return { ctx, scope, a, x, b };
}

function byRevision(events) {
  return [...events].sort((a, b) => a.revision - b.revision);
}

test('setMembers: A drives B with old X, then X drives B again with new X', () => {
  const { ctx, scope, a, x, b } = fixture(),
    values = [],
    events = [];
  ctx.subscribe((e) => {
    if (e.action === 'set') events.push(e);
  });
  const observer = observeCtx2DerivedNode(ctx, b, 'A + X', (cause) => {
    values.push([a.getValue(), x.getValue(), cause.originPath, cause.originRevision]);
    b.setValue(a.getValue() + x.getValue());
  });
  const before = ctx.getRevision();
  assert.equal(ctx.setMembers(scope, { A: 3, X: 4 }), true);
  assert.deepEqual(
    values.map((v) => v.slice(0, 2)),
    [
      [3, 2],
      [3, 4],
    ],
  );
  assert.equal(b.getValue(), 7);
  const ordered = byRevision(events);
  assert.deepEqual(
    ordered.map((e) => e.path),
    [a.getPath(), b.getPath(), x.getPath(), b.getPath()],
  );
  assert.deepEqual(
    ordered.map((e) => e.action),
    ['set', 'set', 'set', 'set'],
  );
  assert.equal(ordered[0].revision, before + 1);
  assert.equal(ordered[0].originPath, null);
  assert.equal(ordered[2].originPath, null);
  assert.deepEqual(ordered[1].causalChain, [
    { path: a.getPath(), revision: ordered[0].revision },
    { path: b.getPath() },
  ]);
  assert.deepEqual(ordered[3].causalChain, [
    { path: x.getPath(), revision: ordered[2].revision },
    { path: b.getPath() },
  ]);
  assert.deepEqual(
    values.map((v) => v[2]),
    [a.getPath(), x.getPath()],
  );
  observer.dispose();
});

test('setMembers: independent initiating events produce four-deep branches', () => {
  const { ctx, scope, a, x, b } = fixture();
  const c = scope.addChild('C', 0),
    d = scope.addChild('D', 0),
    e = scope.addChild('E', 0);
  const events = [];
  ctx.subscribe((ev) => {
    if (ev.action === 'set') events.push(ev);
  });
  a.subscribe('change', () => b.setValue(a.getValue() * 10));
  x.subscribe('change', () => b.setValue(x.getValue() * 100));
  b.subscribe('change', () => c.setValue(b.getValue() + 1));
  c.subscribe('change', () => d.setValue(c.getValue() + 1));
  d.subscribe('change', () => e.setValue(d.getValue() + 1));
  ctx.setMembers(scope, { A: 3, X: 4 });
  assert.deepEqual(
    [b, c, d, e].map((n) => n.getValue()),
    [400, 401, 402, 403],
  );
  const ordered = byRevision(events);
  assert.deepEqual(
    ordered.map((ev) => ev.path),
    ['A', 'B', 'C', 'D', 'E', 'X', 'B', 'C', 'D', 'E'].map((name) =>
      scope.getChild(name).getPath(),
    ),
  );
  assert.deepEqual(
    ordered[4].causalChain.map((n) => n.path),
    ['A', 'B', 'C', 'D', 'E'].map((n) => scope.getChild(n).getPath()),
  );
  assert.deepEqual(
    ordered[9].causalChain.map((n) => n.path),
    ['X', 'B', 'C', 'D', 'E'].map((n) => scope.getChild(n).getPath()),
  );
});

test('setMembers: preserves validation before first write', () => {
  const { ctx, scope, a } = fixture();
  const oldRevision = ctx.getRevision();
  assert.throws(() => ctx.setMembers(scope, { A: 3, missing: 22 }), /does not exist/);
  assert.equal(a.getValue(), 1);
  assert.equal(ctx.getRevision(), oldRevision);
});

test('setMembers: each requested value uses its value at its own turn', () => {
  const { ctx, scope, a, x } = fixture(),
    values = [];
  x.subscribe('change', () => values.push(x.getValue()));
  a.subscribe('change', () => x.setValue(99));
  assert.equal(ctx.setMembers(scope, { A: 3, X: 2 }), true);
  assert.deepEqual(values, [99, 2]);
  assert.equal(x.getValue(), 2);
});

test('setMembers: deleted pending node fails without undoing earlier commits', () => {
  const { ctx, scope, a, x } = fixture(),
    seen = [];
  ctx.subscribe((e) => {
    if (e.action === 'set') seen.push(e.path);
  });
  a.subscribe('change', () => x.delete());
  assert.throws(() => ctx.setMembers(scope, { A: 3, X: 4 }), /deleted|tree/);
  assert.equal(a.getValue(), 3);
  assert.equal(scope.getChild('X'), null);
  assert.ok(seen.includes(a.getPath()));
});

test('setMembers: ordinary callbacks inherit cause and stop A-B-A cycle', () => {
  const { ctx, scope, a, x, b } = fixture(),
    events = [];
  ctx.subscribe((e) => {
    if (e.action === 'set') events.push(e);
  });
  a.subscribe('change', () => b.setValue(5));
  b.subscribe('change', () => a.setValue(999));
  ctx.setMembers(scope, { A: 3, X: 4 });
  assert.deepEqual(
    [a, x, b].map((n) => n.getValue()),
    [3, 4, 5],
  );
  assert.deepEqual(
    byRevision(events).map((e) => e.path),
    [a, b, x].map((n) => n.getPath()),
  );
});

test('setMembers: replaying unchanged values yields no event or revision', () => {
  const { ctx, scope } = fixture();
  const before = ctx.getRevision();
  let count = 0;
  ctx.subscribe(() => count++);
  assert.equal(ctx.setMembers(scope, { A: 1, X: 2 }), false);
  assert.equal(ctx.getRevision(), before);
  assert.equal(count, 0);
});

test('setMembers: only one real member change gives one ordinary event', () => {
  const { ctx, scope } = fixture(),
    events = [];
  ctx.subscribe((e) => {
    if (e.action === 'set') events.push(e);
  });
  const before = ctx.getRevision();
  assert.equal(ctx.setMembers(scope, { A: 1, X: 4 }), true);
  assert.equal(ctx.getRevision(), before + 1);
  assert.deepEqual(
    events.map((e) => e.paths),
    [['ctx.scope.X']],
  );
});

test('setMembers: Map distinguishes numeric and numeric-string child paths and order', () => {
  const ctx = new Ctx2(),
    p = ctx.getRoot().addChild('p');
  p.addChild(0, 0);
  p.addChild('0', 0);
  const events = [];
  ctx.subscribe((e) => {
    if (e.action === 'set') events.push(e);
  });
  ctx.setMembers(
    p,
    new Map([
      [0, 1],
      ['0', 2],
    ]),
  );
  assert.deepEqual(
    events.map((e) => e.path),
    ['ctx.p[0]', 'ctx.p["0"]'],
  );
  assert.equal(events[0].originPath, null);
  assert.equal(events[1].originPath, null);
  assert.notEqual(events[0].originRevision, events[1].originRevision);
});

test('explicit consolidated publication remains possible and separate from ordinary setMembers', () => {
  const { ctx, scope, a, x } = fixture(),
    events = [];
  const states = [];
  a.subscribe('change', () => states.push([a.getValue(), x.getValue()]));
  ctx.subscribe((e) => {
    if (e.action === 'batch') events.push(e);
  });
  const before = ctx.getRevision();
  ctx.mutate('consolidated', () => ctx.setMembers(scope, { A: 3, X: 4 }));
  assert.deepEqual(states, [[3, 4]]);
  assert.equal(ctx.getRevision(), before + 1);
  assert.deepEqual(events[0].paths, [a.getPath(), x.getPath()]);
});

test('stress: 1000 sequential A/X pairs propagate separate causal chains three outputs deep', () => {
  const { ctx, scope, a, x, b } = fixture(),
    c = scope.addChild('C', 0),
    d = scope.addChild('D', 0);
  const causes = [];
  const h1 = observeCtx2DerivedNode(ctx, b, 'A + X', (cause) => {
    causes.push([cause.originPath, cause.originRevision]);
    b.setValue(a.getValue() + x.getValue());
  });
  const h2 = observeCtx2DerivedNode(ctx, c, 'B', () => c.setValue(b.getValue() * 2));
  const h3 = observeCtx2DerivedNode(ctx, d, 'C', () => d.setValue(c.getValue() + 7));
  for (let i = 0; i < 1000; i++) {
    const newA = 3 + i,
      newX = 5 + i * 2;
    const before = ctx.getRevision();
    ctx.setMembers(scope, { A: newA, X: newX });
    assert.equal(b.getValue(), newA + newX);
    assert.equal(c.getValue(), 2 * (newA + newX));
    assert.equal(d.getValue(), 2 * (newA + newX) + 7);
    assert.deepEqual(
      causes.slice(-2).map((row) => row[0]),
      [a.getPath(), x.getPath()],
    );
    assert.ok(causes[causes.length - 2][1] > before);
    assert.ok(causes[causes.length - 1][1] > causes[causes.length - 2][1]);
  }
  assert.equal(causes.length, 2000);
  h1.dispose();
  h2.dispose();
  h3.dispose();
});
