/** Permanent independent-vs-derived causal semantics and adversarial stress. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { observeCtx2DerivedNode } from '../dist/context2/ctx2-propagation.js';
import { ContextTreeRuntime } from '../dist/context/context-tree-runtime.js';

const fixture = () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const scope = root.addChild('scope');
  for (const name of ['A', 'X', 'B', 'C', 'D', 'E', 'U', 'V']) scope.addChild(name, 0);
  return { ctx, scope, at: (name) => scope.getChild(name) };
};
const value = (f, name) => Number(f.at(name).getValue());

// THE contract: independent events identify their source via revision+paths;
// they do not carry an inherited origin. A dependent calculation explicitly
// establishes a signature; only events it produces carry that signature.
test('explicit causality: an independent A event has no inherited origin and B/C inherit A only through calculation binding', () => {
  const f = fixture(),
    events = [];
  f.ctx.subscribe((event) => {
    if (event.action === 'set') events.push(event);
  });
  const b = observeCtx2DerivedNode(f.ctx, f.at('B'), 'A', () =>
    f.at('B').setValue(value(f, 'A') + 3),
  );
  const c = observeCtx2DerivedNode(f.ctx, f.at('C'), 'B', () =>
    f.at('C').setValue(value(f, 'B') + 5),
  );
  f.at('A').setValue(2);
  const [aEvent, bEvent, cEvent] = events.sort((a, b) => a.revision - b.revision);
  assert.equal(aEvent.originPath, null);
  assert.equal(aEvent.originRevision, aEvent.revision);
  assert.deepEqual(aEvent.calculationLineage, []);
  for (const event of [bEvent, cEvent]) {
    assert.equal(event.originPath, f.at('A').getPath());
    assert.equal(event.originRevision, aEvent.revision);
    assert.ok(Object.isFrozen(event.calculationLineage));
  }
  assert.deepEqual(bEvent.calculationLineage, [f.at('B').getPath()]);
  assert.deepEqual(cEvent.calculationLineage, [f.at('B').getPath(), f.at('C').getPath()]);
  b.dispose();
  c.dispose();
});

test('unified causality: ordinary subscriber writes inherit the event origin', () => {
  const f = fixture(),
    events = [];
  f.ctx.subscribe((e) => {
    if (e.action === 'set') events.push(e);
  });
  f.at('A').subscribe('change', () => f.at('U').setValue(6));
  const b = observeCtx2DerivedNode(f.ctx, f.at('B'), 'A', () => f.at('B').setValue(7));
  f.at('A').setValue(1);
  const a = events.find((e) => e.path === f.at('A').getPath());
  const u = events.find((e) => e.path === f.at('U').getPath());
  const derived = events.find((e) => e.path === f.at('B').getPath());
  assert.equal(u.originPath, f.at('A').getPath());
  assert.equal(u.originRevision, a.revision);
  assert.equal(derived.originPath, f.at('A').getPath());
  assert.equal(derived.originRevision, a.revision);
  b.dispose();
});

test('explicit causality: a 4-deep A → B → C → D → E calculation chain preserves one root signature and exact ancestry', () => {
  const f = fixture(),
    seen = [],
    handles = [];
  f.ctx.subscribe((e) => {
    if (e.action === 'set') seen.push(e);
  });
  const stages = [
    ['B', 'A', () => value(f, 'A') * 2],
    ['C', 'B', () => value(f, 'B') + 3],
    ['D', 'C', () => value(f, 'C') * 4],
    ['E', 'D', () => value(f, 'D') - 1],
  ];
  for (const [output, input, calculate] of stages)
    handles.push(
      observeCtx2DerivedNode(f.ctx, f.at(output), input, () => f.at(output).setValue(calculate())),
    );
  f.at('A').setValue(5);
  assert.equal(value(f, 'E'), (5 * 2 + 3) * 4 - 1);
  const ordered = seen.sort((a, b) => a.revision - b.revision);
  assert.equal(ordered.length, 5);
  assert.equal(ordered[0].originPath, null);
  for (let depth = 1; depth < 5; depth++) {
    assert.equal(ordered[depth].originPath, f.at('A').getPath());
    assert.equal(ordered[depth].originRevision, ordered[0].revision);
    assert.deepEqual(
      ordered[depth].calculationLineage,
      stages.slice(0, depth).map((x) => f.at(x[0]).getPath()),
    );
  }
  handles.forEach((h) => h.dispose());
});

test('explicit causality: A → B → C → B inner cycle is skipped silently before reevaluating B', () => {
  const f = fixture(),
    calculations = { B: 0, C: 0 },
    errors = [];
  const b = observeCtx2DerivedNode(
    f.ctx,
    f.at('B'),
    'A + C',
    () => {
      calculations.B++;
      f.at('B').setValue(value(f, 'A') + value(f, 'C') + 1);
    },
    { onError: (error, cause) => errors.push([String(error), cause.originPath]) },
  );
  const c = observeCtx2DerivedNode(f.ctx, f.at('C'), 'B', () => {
    calculations.C++;
    f.at('C').setValue(value(f, 'B') + 1);
  });
  f.at('A').setValue(3);
  assert.deepEqual(calculations, { B: 1, C: 1 });
  assert.deepEqual(errors, []);
  assert.equal(b.getLastError(), null);
  b.dispose();
  c.dispose();
});

test('explicit causality: A → B → C → D → A returns to A and SKIPS A evaluation', () => {
  const f = fixture(),
    counts = { A: 0, B: 0, C: 0, D: 0 },
    handles = [];
  for (const [out, input] of [
    ['B', 'A'],
    ['C', 'B'],
    ['D', 'C'],
    ['A', 'D'],
  ]) {
    handles.push(
      observeCtx2DerivedNode(f.ctx, f.at(out), input, () => {
        counts[out]++;
        f.at(out).setValue(value(f, input) + 1);
      }),
    );
  }
  f.at('A').setValue(8);
  assert.deepEqual(counts, { A: 0, B: 1, C: 1, D: 1 });
  assert.equal(value(f, 'A'), 8);
  handles.forEach((h) => h.dispose());
});

test('explicit causality: two independent explicitly consolidated inputs retain separate causes with the SAME event revision', () => {
  const f = fixture(),
    causeB = [],
    causeC = [],
    sinkCause = [];
  const handles = [
    observeCtx2DerivedNode(f.ctx, f.at('B'), 'A', (c) => {
      causeB.push(c);
      f.at('B').setValue(value(f, 'A') * 2);
    }),
    observeCtx2DerivedNode(f.ctx, f.at('C'), 'X', (c) => {
      causeC.push(c);
      f.at('C').setValue(value(f, 'X') + 2);
    }),
    observeCtx2DerivedNode(f.ctx, f.at('E'), 'B + C', (c) => {
      sinkCause.push(c);
      f.at('E').setValue(value(f, 'B') + value(f, 'C'));
    }),
  ];
  const initial = f.ctx.getRevision();
  f.ctx.mutate('consolidated', () => f.ctx.setMembers(f.scope, { A: 4, X: 7 }));
  assert.equal(value(f, 'E'), 17);
  assert.deepEqual(
    [causeB[0].originPath, causeC[0].originPath],
    [f.at('A').getPath(), f.at('X').getPath()],
  );
  assert.equal(causeB[0].originRevision, initial + 1);
  assert.equal(causeC[0].originRevision, initial + 1);
  assert.deepEqual(
    sinkCause.map((c) => c.originPath),
    [f.at('A').getPath(), f.at('X').getPath()],
  );
  handles.forEach((h) => h.dispose());
});

test('explicit causality: diamond A → B/C → D may recalculate D on each branch, unlike a cycle', () => {
  const f = fixture(),
    events = [],
    counts = { D: 0 };
  const handles = [
    observeCtx2DerivedNode(f.ctx, f.at('B'), 'A', () => f.at('B').setValue(value(f, 'A') + 1)),
    observeCtx2DerivedNode(f.ctx, f.at('C'), 'A', () => f.at('C').setValue(value(f, 'A') + 2)),
    observeCtx2DerivedNode(f.ctx, f.at('D'), 'B + C', (cause) => {
      counts.D++;
      events.push(cause);
      f.at('D').setValue(value(f, 'B') + value(f, 'C'));
    }),
  ];
  f.at('A').setValue(2);
  assert.equal(value(f, 'D'), 7);
  assert.equal(counts.D, 2);
  assert.deepEqual(
    events.map((c) => c.calculationLineage),
    [
      [f.at('B').getPath(), f.at('D').getPath()],
      [f.at('C').getPath(), f.at('D').getPath()],
    ],
  );
  handles.forEach((h) => h.dispose());
});

test('explicit causality: intentional unrelated mutation inside calculation starts its own sequence and scope is restored', () => {
  const f = fixture(),
    events = [],
    causes = [];
  f.ctx.subscribe((e) => {
    if (e.action === 'set') events.push(e);
  });
  const b = observeCtx2DerivedNode(f.ctx, f.at('B'), 'A', (cause) => {
    causes.push(cause);
    f.ctx.withoutCausalContext(() => f.at('U').setValue(value(f, 'A') + 10));
    f.at('B').setValue(value(f, 'A') * 3);
  });
  const v = observeCtx2DerivedNode(f.ctx, f.at('V'), 'U', (cause) => {
    causes.push(cause);
    f.at('V').setValue(value(f, 'U') + 1);
  });
  f.at('A').setValue(4);
  const initial = events.find((e) => e.path === f.at('A').getPath());
  const u = events.find((e) => e.path === f.at('U').getPath());
  const bEvent = events.find((e) => e.path === f.at('B').getPath());
  const vEvent = events.find((e) => e.path === f.at('V').getPath());
  assert.equal(u.originPath, null);
  assert.equal(u.originRevision, u.revision);
  assert.equal(vEvent.originPath, f.at('U').getPath());
  assert.equal(vEvent.originRevision, u.revision);
  assert.equal(bEvent.originPath, f.at('A').getPath());
  assert.equal(bEvent.originRevision, initial.revision);
  assert.deepEqual(
    causes.map((c) => c.originPath),
    [f.at('A').getPath(), f.at('U').getPath()],
  );
  b.dispose();
  v.dispose();
});

test('explicit causality: errors, invalid contexts, and mixed consolidated causes fail without leaking context', () => {
  const f = fixture(),
    seen = [];
  f.ctx.subscribe((e) => {
    if (e.action === 'set') seen.push(e);
  });
  f.at('A').setValue(2);
  const rev = f.ctx.getRevision();
  const good = {
    originPath: f.at('A').getPath(),
    originRevision: rev,
    calculationLineage: [f.at('B').getPath()],
  };
  assert.throws(
    () => f.ctx.withCausalContext({ ...good, originRevision: rev + 1 }, () => {}),
    /revision/,
  );
  assert.throws(
    () =>
      f.ctx.withCausalContext(
        { ...good, calculationLineage: [f.at('B').getPath(), f.at('B').getPath()] },
        () => {},
      ),
    /cycle/,
  );
  assert.throws(
    () => f.ctx.withCausalContext({ ...good, calculationLineage: [f.at('A').getPath()] }, () => {}),
    /cycle/,
  );
  assert.throws(
    () =>
      f.ctx.withCausalContext(good, () => {
        f.ctx.withCausalContext({ ...good, originPath: f.at('X').getPath() }, () => {});
      }),
    /change an active/,
  );
  assert.throws(
    () =>
      f.ctx.withCausalContext(good, () => {
        f.ctx.mutate('consolidated', () => f.ctx.withoutCausalContext(() => f.at('U').setValue(2)));
      }),
    /Cannot mix independent/,
  );
  assert.equal(value(f, 'U'), 0);
  assert.throws(
    () =>
      f.ctx.withCausalContext(good, () => {
        throw new Error('inner error');
      }),
    /inner error/,
  );
  f.at('U').setValue(7);
  assert.equal(seen.at(-1).originPath, null);
  assert.equal(seen.at(-1).originRevision, seen.at(-1).revision);
});

test('unified causality: ordinary two-subscriber feedback is suppressed like legacy CTX', () => {
  const f = fixture(),
    legacy = new ContextTreeRuntime({ scope: { A: 0, U: 0 } });
  f.at('A').subscribe('change', () => f.at('U').setValue(1));
  f.at('U').subscribe('change', () => f.at('A').setValue(2));
  legacy.subscribe((e) => {
    if (e.paths.includes('ctx.scope.A')) legacy.set('ctx.scope.U', 1);
  });
  legacy.subscribe((e) => {
    if (e.paths.includes('ctx.scope.U')) legacy.set('ctx.scope.A', 2);
  });
  f.at('A').setValue(1);
  legacy.set('ctx.scope.A', 1);
  assert.equal(value(f, 'A'), 1); // A→U→A suppressed by unified branch ancestry.
  assert.equal(legacy.get('ctx.scope.A'), 1); // Legacy also suppresses origin return.
  assert.equal(value(f, 'U'), legacy.get('ctx.scope.U'));
});

test('explicit causality: async observations capture and transport cause, not ambient callback context', async () => {
  const f = fixture(),
    events = [];
  f.ctx.subscribe((e) => {
    if (e.action === 'set') events.push(e);
  });
  const b = observeCtx2DerivedNode(
    f.ctx,
    f.at('B'),
    'A',
    () => f.at('B').setValue(value(f, 'A') + 1),
    { async: true },
  );
  const c = observeCtx2DerivedNode(
    f.ctx,
    f.at('C'),
    'B',
    () => f.at('C').setValue(value(f, 'B') + 1),
    { async: true },
  );
  f.at('A').setValue(9);
  assert.equal(value(f, 'B'), 0);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual([value(f, 'B'), value(f, 'C')], [10, 11]);
  const root = events.find((e) => e.path === f.at('A').getPath());
  const derived = events.filter((e) => [f.at('B').getPath(), f.at('C').getPath()].includes(e.path));
  assert.deepEqual(
    derived.map((e) => e.originRevision),
    [root.revision, root.revision],
  );
  assert.deepEqual(
    derived.map((e) => e.calculationLineage),
    [[f.at('B').getPath()], [f.at('B').getPath(), f.at('C').getPath()]],
  );
  b.dispose();
  c.dispose();
});

test('explicit causality: deterministic concurrent microtask stress of 4-deep cascades + unrelated parallel chain', async () => {
  const f = fixture(),
    seen = { A: 0, X: 0, E: 0, U: 0, V: 0 },
    roots = new Map();
  f.ctx.subscribe((e) => {
    if (e.action !== 'set') return;
    const name = e.path.split('.').at(-1);
    if (Object.hasOwn(seen, name)) seen[name]++;
    if (name === 'E') {
      assert.equal(e.originPath, f.at('A').getPath());
      assert.equal(e.calculationLineage.length, 4);
      assert.equal(new Set(e.calculationLineage).size, 4);
      roots.set(e.originRevision, (roots.get(e.originRevision) ?? 0) + 1);
    }
    if (name === 'V') {
      assert.equal(e.originPath, f.at('U').getPath());
      assert.deepEqual(e.calculationLineage, [f.at('V').getPath()]);
    }
    if (name === 'X' || name === 'U') assert.equal(e.originPath, null);
  });
  const handles = [
    observeCtx2DerivedNode(f.ctx, f.at('B'), 'A', () => f.at('B').setValue(value(f, 'A') * 2)),
    observeCtx2DerivedNode(f.ctx, f.at('C'), 'B', () => f.at('C').setValue(value(f, 'B') + 1)),
    observeCtx2DerivedNode(f.ctx, f.at('D'), 'C', () => f.at('D').setValue(value(f, 'C') * 3)),
    observeCtx2DerivedNode(f.ctx, f.at('E'), 'D', () => f.at('E').setValue(value(f, 'D') - 2)),
    observeCtx2DerivedNode(f.ctx, f.at('V'), 'U', () => f.at('V').setValue(value(f, 'U') + 1)),
  ];
  f.at('B').subscribe('change', () => f.at('U').setValue(value(f, 'U') + 1));
  const N = 5000;
  const tasks = Array.from({ length: N }, (_, i) =>
    Promise.resolve().then(() => {
      f.at('A').setValue(i + 1);
      f.at('X').setValue(10000 + i);
    }),
  );
  await Promise.all(tasks);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(value(f, 'A'), N);
  assert.equal(value(f, 'E'), (N * 2 + 1) * 3 - 2);
  assert.equal(value(f, 'U'), N);
  assert.equal(value(f, 'V'), N + 1);
  assert.equal(seen.A, N);
  assert.equal(seen.X, N);
  assert.equal(seen.E, N);
  assert.equal(seen.U, N);
  assert.equal(seen.V, N);
  assert.equal(roots.size, N);
  assert.ok(f.ctx.getRevision() > N * 7);
  handles.forEach((h) => h.dispose());
});

test('explicit causality: a consolidated session cannot publish mutations with mixed causal ancestry', () => {
  const f = fixture();
  f.at('A').setValue(1);
  const rev = f.ctx.getRevision();
  const base = {
    originPath: f.at('A').getPath(),
    originRevision: rev,
    calculationLineage: [f.at('B').getPath()],
  };
  const deeper = { ...base, calculationLineage: [f.at('B').getPath(), f.at('C').getPath()] };
  f.ctx.withCausalContext(base, () =>
    f.ctx.mutate('consolidated', () => {
      assert.throws(
        () => f.ctx.withCausalContext(deeper, () => f.at('C').setValue(3)),
        /mix different/,
      );
      assert.equal(value(f, 'C'), 0);
      f.ctx.withCausalContext(base, () => f.at('B').setValue(4)); // Identical scope is legal.
    }),
  );
  assert.equal(value(f, 'B'), 4);
  assert.equal(value(f, 'C'), 0);
});

test('explicit causality: explicit cause and independent scopes reject asynchronous returns without leaking', async () => {
  const f = fixture();
  f.at('A').setValue(1);
  const rev = f.ctx.getRevision();
  const cause = {
    originPath: f.at('A').getPath(),
    originRevision: rev,
    calculationLineage: [f.at('B').getPath()],
  };
  assert.throws(
    () => f.ctx.withCausalContext(cause, () => Promise.reject(Error('later'))),
    /synchronous/,
  );
  assert.throws(
    () => f.ctx.withoutCausalContext(() => Promise.reject(Error('later too'))),
    /synchronous/,
  );
  await Promise.resolve();
  await Promise.resolve();
  const events = [];
  f.at('U').subscribe('change', (e) => events.push(e));
  f.at('U').setValue(3);
  assert.equal(events.length, 1);
  assert.equal(events[0].originPath, null);
});

test('explicit causality: seeded mixed parallel atomic inputs, 4-deep propagation and no-op stability', async () => {
  for (const seed of [0x1234a, 0x9e3779b9, 0xabcdef01]) {
    const f = fixture(),
      events = [];
    const outputs = new Set(['B', 'C', 'D', 'E']);
    f.ctx.subscribe((e) => {
      if (e.action !== 'set' && e.action !== 'batch') return;
      events.push(e);
      if (e.originPath !== null) {
        assert.ok([f.at('A').getPath(), f.at('X').getPath()].includes(e.originPath));
        assert.ok(e.originRevision <= e.revision);
        assert.ok(e.calculationLineage.length <= 4);
        assert.equal(new Set(e.calculationLineage).size, e.calculationLineage.length);
        assert.ok(e.calculationLineage.every((p) => outputs.has(p.split('.').at(-1))));
      } else assert.equal(e.originRevision, e.revision);
    });
    const handles = [
      observeCtx2DerivedNode(f.ctx, f.at('B'), 'A', () => f.at('B').setValue(value(f, 'A') * 2)),
      observeCtx2DerivedNode(f.ctx, f.at('C'), 'B', () => f.at('C').setValue(value(f, 'B') + 1)),
      observeCtx2DerivedNode(f.ctx, f.at('D'), 'C + X', () =>
        f.at('D').setValue(value(f, 'C') + value(f, 'X')),
      ),
      observeCtx2DerivedNode(f.ctx, f.at('E'), 'D', () => f.at('E').setValue(value(f, 'D') * 2)),
    ];
    let rng = seed;
    const rand = () => {
      rng ^= rng << 13;
      rng ^= rng >>> 17;
      rng ^= rng << 5;
      return rng >>> 0;
    };
    let commits = 0;
    const N = 1800;
    const tasks = Array.from({ length: N }, (_, i) =>
      Promise.resolve().then(() => {
        const a = rand() % 103,
          x = rand() % 97;
        if (i % 5 === 0) {
          if (f.ctx.setMembers(f.scope, { A: a, X: x })) commits++;
        } else if (i % 3 === 0) {
          if (value(f, 'X') !== x) {
            f.at('X').setValue(x);
            commits++;
          }
        } else if (value(f, 'A') !== a) {
          f.at('A').setValue(a);
          commits++;
        }
        const A = value(f, 'A'),
          X = value(f, 'X');
        // Observe after EACH real mutation, before another microtask executes.
        if (commits > 0 && value(f, 'B') !== 0)
          assert.deepEqual(
            [value(f, 'B'), value(f, 'C'), value(f, 'D'), value(f, 'E')],
            [2 * A, 2 * A + 1, 2 * A + 1 + X, 2 * (2 * A + 1 + X)],
          );
      }),
    );
    await Promise.all(tasks);
    assert.ok(events.length > N);
    assert.ok(commits > 1000);
    const A = value(f, 'A'),
      X = value(f, 'X');
    assert.deepEqual(
      [value(f, 'B'), value(f, 'C'), value(f, 'D'), value(f, 'E')],
      [2 * A, 2 * A + 1, 2 * A + 1 + X, 2 * (2 * A + 1 + X)],
    );
    handles.forEach((h) => h.dispose());
  }
});
