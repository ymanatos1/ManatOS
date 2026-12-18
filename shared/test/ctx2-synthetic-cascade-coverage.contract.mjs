/** Synthetic cross-feature CTX2 regression matrix: real nodes, Step9/Step10, and causal events.
 * Deliberately preserves existing branch-based event semantics (NOT a global visited set).
 * No browser, API, or production business data is required.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Ctx2,
  observeCtx2DerivedNode,
  observeCtx2AsyncDerivedNode,
  ctx2EvalEnvironment,
} from '../dist/context2/index.js';
import { compileExpression, evaluateCompiledExpression } from '../dist/index.js';

const caller = { source: 'synthetic-tests', purpose: 'causal dependency regression' };
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((r) => setImmediate(r));
};
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
function f(values = { A: 0, B: 0, C: 0, D: 0, X: 0, Y: 0 }) {
  const ctx = new Ctx2(),
    root = ctx.getRoot(),
    s = root.addChild('synthetic');
  for (const [key, value] of Object.entries(values)) s.addChild(key, value);
  return { ctx, root, s, n: (key) => s.getChild(key), v: (key) => s.getChild(key).getValue() };
}
const eventsOf = (t) => {
  const result = [];
  const off = t.ctx.subscribe((event) => {
    if (event.action === 'set' || event.action === 'batch') result.push(event);
  });
  return { result, off };
};
const sync = (t, target, expression, run, options = {}) =>
  observeCtx2DerivedNode(t.ctx, t.n(target), expression, run, { scope: t.s, ...options });
const asyncBind = (t, target, expression, run, options = {}) =>
  observeCtx2AsyncDerivedNode(t.ctx, t.n(target), expression, run, { scope: t.s, ...options });
const paths = (event) => event.causalChain.map((step) => step.path);

// Self-output references must be known dependencies but never re-evaluate their own publication.
test('synthetic 01: A -> A direct self-reference does not fire; later user edits remain independent', () => {
  const t = f(),
    seen = eventsOf(t);
  let calls = 0;
  const errors = [];
  const b = sync(t, 'A', 'A', () => calls++, { onError: (e) => errors.push(e) });
  for (const value of [3, 7, 11]) t.n('A').setValue(value);
  assert.equal(t.v('A'), 11);
  assert.equal(calls, 0);
  assert.deepEqual(errors, []);
  assert.equal(seen.result.length, 3);
  assert.ok(seen.result.every((e) => e.originPath === null));
  b.dispose();
  seen.off();
});

test('synthetic 02: nested Concatenate function arguments preserve own-field dependency and skip self-publication', () => {
  const t = f({ First: 'Ada', Last: 'L', Name: 'Prior' }),
    expr = "Concatenate([Concatenate([First,Last], ' '), Name], ' / ')";
  const compiled = compileExpression(expr),
    errors = [];
  let calls = 0;
  const changes = [];
  const off = t.n('Name').subscribe('change', () => changes.push(t.v('Name')));
  const b = sync(
    t,
    'Name',
    compiled,
    () => {
      calls++;
      t.n('Name').setValue(
        evaluateCompiledExpression(compiled, t.root, t.s, caller, {
          environment: ctx2EvalEnvironment,
        }),
      );
    },
    { onError: (e) => errors.push(String(e)) },
  );
  assert.deepEqual(
    b.getPlan().dependencies,
    ['First', 'Last', 'Name'].map((x) => t.n(x).getPath()),
  );
  t.n('First').setValue('Grace');
  assert.equal(t.v('Name'), 'Grace L / Prior');
  assert.equal(calls, 1);
  assert.deepEqual(changes, ['Grace L / Prior']);
  assert.deepEqual(errors, []);
  assert.equal(b.getLastError(), null);
  off();
  b.dispose();
});

test('synthetic 03: conditional self fallback does not recurse and resumes after mode switches', () => {
  const t = f({ Mode: 'Company', First: 'A', Last: 'B', Name: 'Original' });
  const expr = "Mode === 'Person' ? Concatenate([First, Last], ' ') : Name";
  const c = compileExpression(expr),
    errors = [];
  let calls = 0;
  const b = sync(
    t,
    'Name',
    c,
    () => {
      calls++;
      t.n('Name').setValue(
        evaluateCompiledExpression(c, t.root, t.s, caller, { environment: ctx2EvalEnvironment }),
      );
    },
    { onError: (e) => errors.push(String(e)) },
  );
  t.n('First').setValue('Jane');
  assert.equal(t.v('Name'), 'Original');
  t.n('Mode').setValue('Person');
  assert.equal(t.v('Name'), 'Jane B');
  t.n('Mode').setValue('Company');
  t.n('Last').setValue('Other');
  assert.equal(t.v('Name'), 'Jane B');
  t.n('Mode').setValue('Person');
  assert.equal(t.v('Name'), 'Jane Other');
  assert.equal(calls, 5);
  assert.deepEqual(errors, []);
  assert.equal(b.getLastError(), null);
  b.dispose();
});

test('synthetic 04: A -> B -> A skips return to initiating path and fresh B edit opens new cause', () => {
  const t = f(),
    errors = [];
  const causes = [];
  let Acount = 0,
    Bcount = 0;
  const a = sync(
    t,
    'A',
    'B',
    (cause) => {
      Acount++;
      t.n('A').setValue(t.v('B') + 1);
      causes.push(cause);
    },
    { onError: (e) => errors.push(e) },
  );
  const b = sync(
    t,
    'B',
    'A',
    (cause) => {
      Bcount++;
      t.n('B').setValue(t.v('A') + 1);
      causes.push(cause);
    },
    { onError: (e) => errors.push(e) },
  );
  t.n('A').setValue(5);
  assert.deepEqual([t.v('A'), t.v('B')], [5, 6]);
  assert.deepEqual([Acount, Bcount], [0, 1]);
  t.n('B').setValue(20);
  assert.deepEqual([t.v('A'), t.v('B')], [21, 20]);
  assert.deepEqual([Acount, Bcount], [1, 1]);
  assert.deepEqual(
    causes.map((c) => c.originPath),
    [t.n('A').getPath(), t.n('B').getPath()],
  );
  assert.deepEqual(errors, []);
  a.dispose();
  b.dispose();
});

test('synthetic 05: non-root A -> B -> C -> B prevents repeated evaluation without overwriting B', () => {
  const t = f(),
    errors = [];
  let Bcalls = 0,
    Ccalls = 0;
  const b = sync(
    t,
    'B',
    'A + C',
    () => {
      Bcalls++;
      t.n('B').setValue(t.v('A') + t.v('C') + 1);
    },
    { onError: (e) => errors.push(String(e)) },
  );
  const c = sync(t, 'C', 'B', () => {
    Ccalls++;
    t.n('C').setValue(t.v('B') + 1);
  });
  t.n('A').setValue(3);
  assert.deepEqual([t.v('B'), t.v('C')], [4, 5]);
  assert.deepEqual([Bcalls, Ccalls], [1, 1]);
  // A repeated calculated path is a skipped return, not a calculation error.
  assert.deepEqual(errors, []);
  assert.equal(b.getLastError(), null);
  b.dispose();
  c.dispose();
});

test('synthetic 06: deep A -> B -> C -> D -> B cannot execute a second B calculation', () => {
  const t = f(),
    errors = [];
  const counts = { B: 0, C: 0, D: 0 };
  const bs = [
    sync(
      t,
      'B',
      'A + D',
      () => {
        counts.B++;
        t.n('B').setValue(t.v('A') + 1);
      },
      { onError: (e) => errors.push(String(e)) },
    ),
    sync(t, 'C', 'B', () => {
      counts.C++;
      t.n('C').setValue(t.v('B') + 1);
    }),
    sync(t, 'D', 'C', () => {
      counts.D++;
      t.n('D').setValue(t.v('C') + 1);
    }),
  ];
  t.n('A').setValue(10);
  assert.deepEqual(counts, { B: 1, C: 1, D: 1 });
  assert.deepEqual([t.v('B'), t.v('C'), t.v('D')], [11, 12, 13]);
  assert.deepEqual(errors, []);
  assert.equal(bs[0].getLastError(), null);
  bs.forEach((x) => x.dispose());
});

test('synthetic 07: an independent sibling continues when another branch returns to A', () => {
  const t = f(),
    trace = [];
  const bs = [
    sync(t, 'B', 'A', () => {
      trace.push('B');
      t.n('B').setValue(t.v('A') + 1);
    }),
    sync(t, 'A', 'B', () => {
      trace.push('RETURN');
      t.n('A').setValue(999);
    }),
    sync(t, 'X', 'A', () => {
      trace.push('X');
      t.n('X').setValue(t.v('A') * 10);
    }),
    sync(t, 'Y', 'X', () => {
      trace.push('Y');
      t.n('Y').setValue(t.v('X') + 1);
    }),
  ];
  t.n('A').setValue(4);
  assert.deepEqual([t.v('A'), t.v('B'), t.v('X'), t.v('Y')], [4, 5, 40, 41]);
  assert.deepEqual(trace, ['B', 'X', 'Y']);
  bs.forEach((x) => x.dispose());
});

test('synthetic 08: synchronous diamond recalculates D twice on distinct valid branches', () => {
  const t = f(),
    dEvents = [],
    causes = [];
  const off = t.n('D').subscribe('change', (e) => dEvents.push([t.v('D'), paths(e)]));
  const bs = [
    sync(t, 'B', 'A', () => t.n('B').setValue(t.v('A') + 1)),
    sync(t, 'C', 'A', () => t.n('C').setValue(t.v('A') + 2)),
    sync(t, 'D', 'B + C', (cause) => {
      causes.push(cause);
      t.n('D').setValue(t.v('B') + t.v('C'));
    }),
  ];
  t.n('A').setValue(3);
  assert.deepEqual(
    dEvents.map((e) => e[0]),
    [4, 9],
  );
  assert.deepEqual(
    dEvents.map((e) => e[1].map((p) => p.split('.').at(-1))),
    [
      ['A', 'B', 'D'],
      ['A', 'C', 'D'],
    ],
  );
  assert.equal(causes.length, 2);
  assert.equal(new Set(causes.map((c) => c.originRevision)).size, 1);
  assert.equal(t.v('D'), 9);
  bs.forEach((x) => x.dispose());
  off();
});

test('synthetic 09: diamond output with self-dependency does not misclassify sibling branch as a cycle', () => {
  const t = f(),
    errors = [],
    dEvents = [];
  const bs = [
    sync(t, 'B', 'A', () => t.n('B').setValue(t.v('A') + 1)),
    sync(t, 'C', 'A', () => t.n('C').setValue(t.v('A') + 2)),
    sync(
      t,
      'D',
      'B + C + D',
      () => {
        dEvents.push(t.v('D'));
        t.n('D').setValue(t.v('B') + t.v('C') + t.v('D'));
      },
      { onError: (e) => errors.push(String(e)) },
    ),
  ];
  t.n('A').setValue(2);
  assert.deepEqual(dEvents, [0, 3]);
  assert.equal(t.v('D'), 10);
  assert.deepEqual(errors, []);
  bs.forEach((x) => x.dispose());
});

test('synthetic 10: separate A actions have different origin revisions despite reusing B and D', () => {
  const t = f(),
    rootEvents = [],
    recalcs = [];
  const off = t.ctx.subscribe((e) => {
    if (e.action === 'set' && e.originPath === null && e.path === t.n('A').getPath())
      rootEvents.push(e);
  });
  const bs = [
    sync(t, 'B', 'A', () => t.n('B').setValue(t.v('A') * 2)),
    sync(t, 'D', 'B', (cause) => {
      recalcs.push([cause.originPath, cause.originRevision]);
      t.n('D').setValue(t.v('B') + 1);
    }),
  ];
  t.n('A').setValue(1);
  t.n('A').setValue(2);
  t.n('A').setValue(3);
  assert.deepEqual([t.v('B'), t.v('D')], [6, 7]);
  assert.equal(recalcs.length, 3);
  assert.deepEqual(
    recalcs.map((x) => x[1]),
    rootEvents.map((x) => x.revision),
  );
  assert.ok(recalcs.every((x) => x[0] === t.n('A').getPath()));
  bs.forEach((x) => x.dispose());
  off();
});

test('synthetic 11: different physical paths with identical final fragments are not treated as repeats', () => {
  const t = f({ Display: '', Unrelated: 0 }),
    left = t.root.addChild('left'),
    right = t.root.addChild('right');
  const L = left.addChild('Name', 'a'),
    R = right.addChild('Name', 'b');
  const seen = [];
  const b = sync(t, 'Display', "Concatenate([$.left.Name, $.right.Name], '/')", (cause) => {
    seen.push(cause.changedPath);
    t.n('Display').setValue(L.getValue() + '/' + R.getValue());
  });
  L.setValue('x');
  R.setValue('y');
  assert.deepEqual(seen, [L.getPath(), R.getPath()]);
  assert.equal(t.v('Display'), 'x/y');
  b.dispose();
});

test('synthetic 12: nested pure function arrays observe all source paths but no unrelated Field', () => {
  const t = f({ First: 'a', Last: 'b', Prefix: 'p', Noise: 0, Output: '' });
  const expr = "Concatenate([Prefix, Concatenate([First, Last], '-')], ':')";
  const c = compileExpression(expr),
    runs = [];
  const b = sync(t, 'Output', c, (cause) => {
    runs.push(cause.changedPath);
    t.n('Output').setValue(
      evaluateCompiledExpression(c, t.root, t.s, caller, { environment: ctx2EvalEnvironment }),
    );
  });
  assert.deepEqual(
    b.getPlan().dependencies,
    ['Prefix', 'First', 'Last'].map((x) => t.n(x).getPath()),
  );
  t.n('Noise').setValue(5);
  assert.equal(runs.length, 0);
  t.n('Last').setValue('z');
  t.n('Prefix').setValue('q');
  assert.deepEqual(runs, [t.n('Last').getPath(), t.n('Prefix').getPath()]);
  assert.equal(t.v('Output'), 'q:a-z');
  b.dispose();
});

test('synthetic 13: true synchronous evaluation error is visible but next independent action recovers', () => {
  const t = f(),
    errors = [];
  let fail = true;
  const b = sync(
    t,
    'B',
    'A',
    () => {
      if (fail) throw Error('synthetic failed');
      t.n('B').setValue(t.v('A') * 3);
    },
    { onError: (e) => errors.push(String(e)) },
  );
  t.n('A').setValue(2);
  assert.match(String(b.getLastError()), /synthetic failed/);
  assert.equal(t.v('B'), 0);
  fail = false;
  t.n('A').setValue(3);
  assert.equal(t.v('B'), 9);
  assert.equal(b.getLastError(), null);
  assert.equal(errors.length, 1);
  b.dispose();
});

test('synthetic 14: ordinary subscriber and Step10 calculation share causal ancestry; feedback cannot overwrite prior B', () => {
  const t = f(),
    events = eventsOf(t),
    errors = [];
  const off = t.n('A').subscribe('change', () => t.n('B').setValue(t.v('A') + 1));
  const c = sync(t, 'C', 'B', () => t.n('C').setValue(t.v('B') + 1), {
    onError: (e) => errors.push(String(e)),
  });
  const back = t.n('C').subscribe('change', () => t.n('B').setValue(900));
  t.n('A').setValue(4);
  assert.deepEqual([t.v('A'), t.v('B'), t.v('C')], [4, 5, 6]);
  assert.deepEqual(
    events.result
      .map((e) => paths(e).map((x) => x.split('.').at(-1)))
      .sort((a, b) => a.length - b.length),
    [['A'], ['A', 'B'], ['A', 'B', 'C']],
  ); // Reentrant event delivery can notify child before parent.
  assert.deepEqual(errors, []);
  off();
  back();
  c.dispose();
  events.off();
});

test('synthetic 15: two asynchronous siblings settle in reverse order; diamond eventually uses both final values', async () => {
  const t = f(),
    b = deferred(),
    c = deferred(),
    changes = [];
  const off = t.n('D').subscribe('change', () => changes.push(t.v('D')));
  const bs = [
    asyncBind(t, 'B', 'A', () => b.promise),
    asyncBind(t, 'C', 'A', () => c.promise),
    sync(t, 'D', 'B + C', () => t.n('D').setValue(t.v('B') + t.v('C'))),
  ];
  t.n('A').setValue(9);
  assert.equal(bs[0].isPending(), true);
  assert.equal(bs[1].isPending(), true);
  c.resolve(30);
  await flush();
  assert.deepEqual([t.v('D'), bs[0].isPending(), bs[1].isPending()], [30, true, false]);
  b.resolve(20);
  await flush();
  assert.deepEqual([t.v('B'), t.v('C'), t.v('D')], [20, 30, 50]);
  assert.deepEqual(changes, [30, 50]);
  assert.ok(bs.every((x) => x.getLastError() === null));
  bs.forEach((x) => x.dispose());
  off();
});

test('synthetic 16: superseded async rejection does not poison new success or an independent sibling', async () => {
  const t = f(),
    jobs = [],
    errors = [];
  const b = asyncBind(
    t,
    'B',
    'A',
    () => {
      const d = deferred();
      jobs.push(d);
      return d.promise;
    },
    { onError: (e) => errors.push(String(e)) },
  );
  const c = asyncBind(t, 'C', 'A', () => Promise.resolve(t.v('A') + 100));
  t.n('A').setValue(1);
  t.n('A').setValue(2);
  await flush();
  assert.equal(t.v('C'), 102);
  assert.equal(b.isPending(), true);
  jobs[1].resolve(200);
  await flush();
  jobs[0].reject(Error('obsolete-failure'));
  await flush();
  assert.equal(t.v('B'), 200);
  assert.equal(b.getLastError(), null);
  assert.deepEqual(errors, []);
  assert.equal(b.isPending(), false);
  assert.equal(c.isPending(), false);
  b.dispose();
  c.dispose();
});

test('synthetic 17: newest async failure remains visible, then separate user edit clears it', async () => {
  const t = f(),
    jobs = [],
    errors = [];
  const b = asyncBind(
    t,
    'B',
    'A',
    () => {
      const d = deferred();
      jobs.push(d);
      return d.promise;
    },
    { onError: (e) => errors.push(String(e)) },
  );
  const c = asyncBind(t, 'C', 'A', () => Promise.resolve(t.v('A') + 100));
  t.n('A').setValue(1);
  jobs[0].reject(Error('current failure'));
  await flush();
  assert.equal(t.v('C'), 101, 'successful parallel output does not clear the failed output state');
  assert.equal(b.isPending(), false);
  assert.match(String(b.getLastError()), /current failure/);
  assert.equal(c.isPending(), false);
  assert.equal(c.getLastError(), null);
  t.n('A').setValue(2);
  assert.equal(b.isPending(), true);
  jobs[1].resolve(23);
  await flush();
  assert.equal(t.v('C'), 102);
  assert.equal(t.v('B'), 23);
  assert.equal(b.isPending(), false);
  assert.equal(b.getLastError(), null);
  assert.deepEqual(errors.filter((x) => x.includes('current failure')).length, 1);
  b.dispose();
  c.dispose();
});

test('synthetic 18: async self-output publication settles once with stable pending and no false cycle', async () => {
  const t = f({ Prefix: 'x', Name: 'before' }),
    recalcs = [],
    settled = [],
    errors = [];
  const compiled = compileExpression("Concatenate([Prefix, Name], ':')");
  const b = asyncBind(
    t,
    'Name',
    compiled,
    () => {
      recalcs.push(t.v('Prefix'));
      return Promise.resolve(
        evaluateCompiledExpression(compiled, t.root, t.s, caller, {
          environment: ctx2EvalEnvironment,
        }),
      );
    },
    {
      onError: (e) => errors.push(String(e)),
      onSettled: (cause) => settled.push(cause.originPath),
    },
  );
  t.n('Prefix').setValue('p');
  await flush();
  assert.equal(t.v('Name'), 'p:before');
  assert.deepEqual(recalcs, ['p']);
  assert.equal(b.isPending(), false);
  assert.deepEqual(settled, [t.n('Prefix').getPath()]);
  assert.deepEqual(errors, []);
  assert.equal(b.getLastError(), null);
  b.dispose();
});

test('synthetic 19: direct edit supersedes pending async calculation; an independent later action works', async () => {
  const t = f(),
    jobs = [];
  const b = asyncBind(t, 'B', 'A', () => {
    const d = deferred();
    jobs.push(d);
    return d.promise;
  });
  t.n('A').setValue(1);
  t.n('B').setValue(77);
  jobs[0].resolve(900);
  await flush();
  assert.equal(t.v('B'), 77);
  assert.equal(b.isPending(), false);
  t.n('A').setValue(2);
  jobs[1].resolve(22);
  await flush();
  assert.equal(t.v('B'), 22);
  b.dispose();
});

test('synthetic 20: async same-value result settles with no output change or stuck pending state', async () => {
  const t = f(),
    settled = [],
    changes = [];
  const off = t.n('B').subscribe('change', () => changes.push(t.v('B')));
  const b = asyncBind(t, 'B', 'A', () => Promise.resolve(0), {
    onSettled: (c) => settled.push(c.originRevision),
  });
  t.n('A').setValue(1);
  await flush();
  assert.equal(b.isPending(), false);
  assert.deepEqual(changes, []);
  assert.equal(settled.length, 1);
  assert.equal(b.getLastError(), null);
  off();
  b.dispose();
});
