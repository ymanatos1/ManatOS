/** Permanent Step10 ordinary-subscriber causal chain contract. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { observeCtx2DerivedNode } from '../dist/context2/ctx2-propagation.js';

function f() {
  const ctx = new Ctx2(),
    s = ctx.getRoot().addChild('s');
  for (const k of ['A', 'B', 'C', 'D', 'E', 'X', 'Y', 'U', 'V']) s.addChild(k, 0);
  return { ctx, s, n: (k) => s.getChild(k), v: (k) => s.getChild(k).getValue() };
}
const changed = (e) => e.action === 'set' || e.action === 'batch';

test('ordinary A→B→A detects return to original before the second write', () => {
  const t = f(),
    events = [];
  t.ctx.subscribe((e) => {
    if (changed(e)) events.push(e);
  });
  t.n('A').subscribe('change', () => t.n('B').setValue(t.v('A') + 1));
  t.n('B').subscribe('change', () => t.n('A').setValue(999));
  t.n('A').setValue(5);
  assert.deepEqual([t.v('A'), t.v('B')], [5, 6]);
  assert.equal(events.length, 2);
  const [a, b] = events.sort((x, y) => x.revision - y.revision);
  assert.deepEqual(a.causalChain, [{ path: t.n('A').getPath(), revision: a.revision }]);
  assert.deepEqual(b.causalChain, [
    { path: t.n('A').getPath(), revision: a.revision },
    { path: t.n('B').getPath() },
  ]);
  assert.ok(Object.isFrozen(b.causalChain));
  assert.ok(b.causalChain.every(Object.isFrozen));
});

test('ordinary A→B→C→B detects non-root cycle without maximum counts', () => {
  const t = f(),
    events = [];
  t.ctx.subscribe((e) => {
    if (changed(e)) events.push(e);
  });
  t.n('A').subscribe('change', () => t.n('B').setValue(t.v('B') + 1));
  t.n('B').subscribe('change', () => t.n('C').setValue(t.v('C') + 1));
  t.n('C').subscribe('change', () => t.n('B').setValue(t.v('B') + 10));
  t.n('A').setValue(1);
  assert.deepEqual([t.v('B'), t.v('C')], [1, 1]);
  assert.equal(events.length, 3);
  const ordered = events.sort((a, b) => a.revision - b.revision);
  assert.deepEqual(
    ordered[2].causalChain.map((x) => x.path),
    ['A', 'B', 'C'].map((x) => t.n(x).getPath()),
  );
});

test('mixed ordinary and declared calculations share one exact branch and avoid a cycle', () => {
  const t = f(),
    seen = [];
  t.ctx.subscribe((e) => {
    if (changed(e)) seen.push(e);
  });
  t.n('A').subscribe('change', () => t.n('B').setValue(t.v('A') + 1));
  const c = observeCtx2DerivedNode(t.ctx, t.n('C'), 'B', () => t.n('C').setValue(t.v('B') + 1));
  t.n('C').subscribe('change', () => t.n('D').setValue(t.v('C') + 1));
  t.n('D').subscribe('change', () => t.n('B').setValue(999));
  t.n('A').setValue(2);
  assert.deepEqual([t.v('B'), t.v('C'), t.v('D')], [3, 4, 5]);
  const ordered = seen.sort((a, b) => a.revision - b.revision);
  assert.deepEqual(
    ordered.at(-1).causalChain.map((x) => x.path),
    ['A', 'B', 'C', 'D'].map((x) => t.n(x).getPath()),
  );
  c.dispose();
});

test('ordinary diamond forks independently, and only repeated nodes within each branch are suppressed', () => {
  const t = f(),
    d = [];
  t.n('A').subscribe('change', () => t.n('B').setValue(t.v('A') + 1));
  t.n('A').subscribe('change', () => t.n('C').setValue(t.v('A') + 2));
  t.n('B').subscribe('change', () => t.n('D').setValue(t.v('B') + t.v('C')));
  t.n('C').subscribe('change', () => t.n('D').setValue(t.v('B') + t.v('C')));
  t.n('D').subscribe('change', (e) => d.push(e.causalChain.map((x) => x.path)));
  t.n('A').setValue(5);
  assert.equal(t.v('D'), 13);
  assert.equal(d.length, 2);
  assert.deepEqual(
    d.map((p) => p.slice(0, -1)),
    [
      ['A', 'B'],
      ['A', 'C'],
    ].map((xs) => xs.map((k) => t.n(k).getPath())),
  );
});

test('intentional independent scope breaks the cascade; its own subscribers form a separate chain', () => {
  const t = f(),
    seen = [];
  t.ctx.subscribe((e) => {
    if (changed(e)) seen.push(e);
  });
  t.n('A').subscribe('change', () => t.ctx.withoutCausalContext(() => t.n('U').setValue(3)));
  t.n('U').subscribe('change', () => t.n('V').setValue(4));
  t.n('A').setValue(1);
  const a = seen.find((e) => e.path === t.n('A').getPath());
  const u = seen.find((e) => e.path === t.n('U').getPath());
  const v = seen.find((e) => e.path === t.n('V').getPath());
  assert.equal(u.originPath, null);
  assert.deepEqual(v.causalChain, [
    { path: t.n('U').getPath(), revision: u.revision },
    { path: t.n('V').getPath() },
  ]);
  assert.notEqual(v.originRevision, a.revision);
});

test('ambiguous explicitly consolidated inputs require selection; selected paths produce separate root identities', () => {
  const t = f(),
    seen = [],
    errs = [];
  t.ctx.subscribe((e) => {
    if (changed(e)) seen.push(e);
  });
  t.s.subscribe('change', (e) => {
    if (e.action !== 'batch' || e.paths.length !== 2) return;
    try {
      t.n('Y').setValue(200);
    } catch (error) {
      errs.push(String(error));
    }
    t.ctx.withEventCause(e, t.n('A').getPath(), () => t.n('B').setValue(t.v('A') * 2));
    t.ctx.withEventCause(e, t.n('X').getPath(), () => t.n('C').setValue(t.v('X') * 3));
  });
  t.ctx.mutate('consolidated', () => t.ctx.setMembers(t.s, { A: 2, X: 3 }));
  assert.equal(t.v('Y'), 0);
  assert.equal(errs.length, 1);
  assert.match(errs[0], /ambiguous|select/i);
  const batch = seen.find((e) => e.paths.length === 2);
  const b = seen.find((e) => e.path === t.n('B').getPath());
  const c = seen.find((e) => e.path === t.n('C').getPath());
  assert.deepEqual(b.causalChain, [
    { path: t.n('A').getPath(), revision: batch.revision },
    { path: t.n('B').getPath() },
  ]);
  assert.deepEqual(c.causalChain, [
    { path: t.n('X').getPath(), revision: batch.revision },
    { path: t.n('C').getPath() },
  ]);
});

test('deferred subscribers preserve causal chain during callback and restore after completion', async () => {
  const t = f(),
    events = [];
  t.ctx.subscribe((e) => {
    if (changed(e)) events.push(e);
  });
  t.n('A').subscribe('change', () => t.n('B').setValue(11), { async: true });
  t.n('B').subscribe('change', () => t.n('C').setValue(12), { async: true });
  t.n('A').setValue(4);
  assert.equal(t.v('B'), 0);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual([t.v('B'), t.v('C')], [11, 12]);
  const sorted = events.sort((a, b) => a.revision - b.revision);
  assert.deepEqual(
    sorted.at(-1).causalChain.map((x) => x.path),
    ['A', 'B', 'C'].map((k) => t.n(k).getPath()),
  );
  t.n('D').setValue(10);
  assert.equal(events.at(-1).originPath, null);
});

test('seeded 3-4 deep ordinary cascades with independent interleaved mutations', async () => {
  for (const seed of [13, 55, 144]) {
    const t = f(),
      events = [];
    t.ctx.subscribe((e) => {
      if (changed(e)) events.push(e);
    });
    for (const [a, b] of [
      ['A', 'B'],
      ['B', 'C'],
      ['C', 'D'],
      ['D', 'E'],
    ]) {
      t.n(a).subscribe('change', () => t.n(b).setValue(t.v(a) + 1));
    }
    t.n('B').subscribe('change', () => t.n('A').setValue(-42));
    t.n('E').subscribe('change', () => t.n('B').setValue(-43));
    t.n('X').subscribe('change', () => t.n('Y').setValue(t.v('X') + 2));
    let state = seed;
    const rand = () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return state >>> 0;
    };
    await Promise.all(
      Array.from({ length: 1250 }, (_, i) =>
        Promise.resolve().then(() => {
          const a = i + 1,
            x = rand() % 5000;
          t.n('A').setValue(a);
          t.n('X').setValue(x);
          assert.deepEqual([t.v('B'), t.v('C'), t.v('D'), t.v('E')], [a + 1, a + 2, a + 3, a + 4]);
          assert.equal(t.v('Y'), x + 2);
        }),
      ),
    );
    const ends = events.filter((e) => e.path === t.n('E').getPath());
    assert.equal(ends.length, 1250);
    for (const e of ends) {
      assert.deepEqual(
        e.causalChain.map((x) => x.path),
        ['A', 'B', 'C', 'D', 'E'].map((k) => t.n(k).getPath()),
      );
      assert.ok(Object.isFrozen(e.causalChain));
    }
  }
});

test('derived multi-output publication forks the actual changed member before subsequent calculated output', () => {
  const t = f(),
    reported = [],
    causes = [];
  t.ctx.subscribe((e) => {
    if (changed(e)) reported.push(e);
  });
  const first = observeCtx2DerivedNode(t.ctx, t.n('B'), 'A', () => {
    t.ctx.mutate('consolidated', () => t.ctx.setMembers(t.s, { C: 12, D: 13 }));
  });
  const next = observeCtx2DerivedNode(t.ctx, t.n('E'), 'C', (cause) => {
    causes.push(cause);
    t.n('E').setValue(t.v('C') + 1);
  });
  t.n('A').setValue(1);
  assert.equal(t.v('E'), 13);
  const E = reported.find((e) => e.path === t.n('E').getPath());
  assert.deepEqual(
    E.causalChain.map((s) => s.path),
    ['A', 'B', 'C', 'E'].map((k) => t.n(k).getPath()),
  );
  assert.deepEqual(
    causes[0].causalChain.map((s) => s.path),
    E.causalChain.map((s) => s.path),
  );
  const batch = reported.find((e) => e.paths.length === 2);
  assert.deepEqual(
    batch.causalChain.map((s) => s.path),
    ['A', 'B'].map((k) => t.n(k).getPath()),
  );
  first.dispose();
  next.dispose();
});

test('nested subscriber errors restore causal context; next independent change starts a fresh sequence', () => {
  const t = f(),
    events = [];
  t.ctx.subscribe((e) => {
    if (changed(e)) events.push(e);
  });
  t.n('A').subscribe('change', () => {
    t.n('B').setValue(6);
    throw Error('callback failure');
  });
  t.n('B').subscribe('change', () => t.n('C').setValue(7));
  t.n('A').setValue(5);
  assert.equal(t.v('C'), 7);
  t.n('D').setValue(9);
  const d = events.find((e) => e.path === t.n('D').getPath());
  assert.deepEqual(d.causalChain, [{ path: t.n('D').getPath(), revision: d.revision }]);
  assert.equal(d.originPath, null);
});

test('sequential members suppress cyclic source but publish independent sibling', () => {
  const t = f(),
    seen = [];
  t.ctx.subscribe((e) => {
    if (changed(e)) seen.push(e);
  });
  t.n('A').subscribe('change', () => t.ctx.setMembers(t.s, { A: 99, B: 4 }));
  t.n('A').setValue(3);
  assert.deepEqual([t.v('A'), t.v('B')], [3, 4]);
  assert.equal(seen.length, 2);
});

test('ambiguous events cannot be rerooted by legacy convenience onto unrelated paths', () => {
  const t = f(),
    events = [];
  t.ctx.subscribe((e) => {
    if (changed(e)) events.push(e);
  });
  t.s.subscribe('change', (e) => {
    if (e.paths.length !== 2) return;
    assert.throws(
      () => t.ctx.withOriginPath(t.n('Y').getPath(), () => t.n('B').setValue(10), e.revision),
      /changed path/,
    );
    t.ctx.withOriginPath(t.n('A').getPath(), () => t.n('B').setValue(11), e.revision);
  });
  t.ctx.mutate('consolidated', () => t.ctx.setMembers(t.s, { A: 1, X: 1 }));
  assert.equal(t.v('B'), 11);
  const a = events.find((e) => e.paths.length === 2);
  const b = events.find((e) => e.path === t.n('B').getPath());
  assert.deepEqual(b.causalChain, [
    { path: t.n('A').getPath(), revision: a.revision },
    { path: t.n('B').getPath() },
  ]);
});

test('explicitly consolidated A+X event automatically selects A for its exact node subscriber', () => {
  const t = f(),
    events = [];
  t.ctx.subscribe((e) => {
    if (changed(e)) events.push(e);
  });
  t.n('A').subscribe('change', () => t.n('B').setValue(13));
  t.ctx.mutate('consolidated', () => t.ctx.setMembers(t.s, { A: 2, X: 3 }));
  assert.equal(t.v('B'), 13);
  const atomic = events.find((e) => e.paths.length === 2);
  const b = events.find((e) => e.path === t.n('B').getPath());
  assert.deepEqual(b.causalChain, [
    { path: t.n('A').getPath(), revision: atomic.revision },
    { path: t.n('B').getPath() },
  ]);
});

test('two distinct exact subscribers automatically fork independent explicitly consolidated input causes', () => {
  const t = f(),
    events = [];
  t.ctx.subscribe((e) => {
    if (changed(e)) events.push(e);
  });
  t.n('A').subscribe('change', () => t.n('B').setValue(7));
  t.n('X').subscribe('change', () => t.n('C').setValue(9));
  t.ctx.mutate('consolidated', () => t.ctx.setMembers(t.s, { A: 2, X: 3 }));
  assert.deepEqual([t.v('B'), t.v('C')], [7, 9]);
  const atomic = events.find((e) => e.paths.length === 2);
  assert.deepEqual(events.find((e) => e.path === t.n('B').getPath()).causalChain, [
    { path: t.n('A').getPath(), revision: atomic.revision },
    { path: t.n('B').getPath() },
  ]);
  assert.deepEqual(events.find((e) => e.path === t.n('C').getPath()).causalChain, [
    { path: t.n('X').getPath(), revision: atomic.revision },
    { path: t.n('C').getPath() },
  ]);
});

test('one deduplicated callback reached through A and X remains ambiguous until explicit selection', () => {
  const t = f(),
    seen = [],
    errors = [];
  const cb = (e) => {
    seen.push(e);
    try {
      t.n('B').setValue(33);
    } catch (error) {
      errors.push(String(error));
    }
    t.ctx.withEventCause(e, t.n('X').getPath(), () => t.n('C').setValue(44));
  };
  t.n('A').subscribe('change', cb);
  t.n('X').subscribe('change', cb);
  t.ctx.mutate('consolidated', () => t.ctx.setMembers(t.s, { A: 2, X: 3 }));
  assert.equal(seen.length, 1);
  assert.equal(t.v('B'), 0);
  assert.equal(t.v('C'), 44);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /ambiguous/i);
});

test('deferred exact A callback keeps its automatically selected explicitly consolidated source across microtask delivery', async () => {
  const t = f(),
    events = [];
  t.ctx.subscribe((e) => {
    if (changed(e)) events.push(e);
  });
  t.n('A').subscribe('change', () => t.n('B').setValue(18), { async: true });
  t.ctx.mutate('consolidated', () => t.ctx.setMembers(t.s, { A: 2, X: 3 }));
  assert.equal(t.v('B'), 0);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(t.v('B'), 18);
  const atomic = events.find((e) => e.paths.length === 2);
  assert.deepEqual(events.find((e) => e.path === t.n('B').getPath()).causalChain, [
    { path: t.n('A').getPath(), revision: atomic.revision },
    { path: t.n('B').getPath() },
  ]);
});

test('ordinary exact child subscription forks prior derived A→B multi-output publication', () => {
  const t = f(),
    events = [];
  t.ctx.subscribe((e) => {
    if (changed(e)) events.push(e);
  });
  t.n('A').subscribe('change', () => t.n('B').setValue(4));
  t.n('B').subscribe('change', () => t.ctx.setMembers(t.s, { C: 5, D: 6 }));
  t.n('C').subscribe('change', () => t.n('E').setValue(7));
  t.n('A').setValue(1);
  assert.equal(t.v('E'), 7);
  const e = events.find((ev) => ev.path === t.n('E').getPath());
  assert.deepEqual(
    e.causalChain.map((step) => step.path),
    ['A', 'B', 'C', 'E'].map((k) => t.n(k).getPath()),
  );
});
