/**
 * Permanent Step 9 differential acceptance against REAL legacy ContextTreeRuntime.
 *
 * Legacy UIS reactivity subscribes globally to ContextTreeRuntime mutations and
 * applies reactiveDependencyMatchesChange() to each mutation.paths member.
 * Reuse that actual production matching rule: do not clone its implementation.
 * This suite compares OBSERVABLE invalidation, not different notification kinds,
 * revision numbers, raw-object ownership, or calculated output (Steps 10–12).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ContextTreeRuntime } from '../dist/context/context-tree-runtime.js';
import { reactiveDependencyMatchesChange } from '../dist/policies/reactive-runtime-policy.js';
import { compileExpression } from '../dist/expressions/parser.js';
import { expressionVariables } from '../dist/expressions/variable-analysis.js';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { Ctx2Host } from '../dist/context2/ctx2-host.js';
import {
  analyzeCtx2ExpressionDependencies as analyze,
  observeCtx2ExpressionDependencies as observe,
} from '../dist/context2/ctx2-dependencies.js';

const initial = () => ({
  runtime: {
    user: { permissions: { role: 'Admin' } },
    entities: { Customers: { label: 'Customers' } },
    enums: { Status: { label: 'Active' } },
    settings: { threshold: 8 },
  },
  ui: {
    level: {
      control: { host: 'page', kind: 'entry' },
      state: { allowed: false },
      layout: {},
      data: { current: { Price: 10, Quantity: 2, selectedId: 'A' } },
    },
  },
  rows: { A: { Amount: 4 }, B: { Amount: 6 } },
  other: { score: 0 },
});

function paired() {
  const raw = initial();
  const legacy = new ContextTreeRuntime(raw);
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  root.populate({ runtime: initial().runtime, rows: initial().rows, other: initial().other });
  const host = new Ctx2Host(ctx);
  const level = host.createUiLevel({ host: 'page', kind: 'entry' });
  level.getChild('state').populate({ allowed: false });
  level.getChild('data').populate({ current: initial().ui.level.data.current });
  const scope = level.getNode('data.current');
  assert.ok(scope);
  return { legacy, ctx, root, host, level, scope, raw };
}

function pairObservation(f, expression, legacyPaths, options = {}) {
  const compiled = compileExpression(expression);
  const paths = legacyPaths.map((path) => f.legacy.canonicalPath(path));
  const oldEvents = [],
    newEvents = [];
  // This callback and matching policy are the real legacy CTX/UIS semantics.
  const oldStop = f.legacy.subscribe(
    (event) => {
      if (
        event.paths.some((changed) =>
          paths.some((path) => reactiveDependencyMatchesChange(path, changed)),
        )
      )
        oldEvents.push(event);
    },
    { label: `differential-legacy:${expression}`, async: options.async ?? false },
  );
  const next = observe(f.ctx, f.scope, compiled, (event) => newEvents.push(event), {
    label: `differential-ctx2:${expression}`,
    async: options.async ?? false,
  });
  assert.equal(
    next.getPlan().diagnostics.length,
    0,
    `${expression}: ${next
      .getPlan()
      .diagnostics.map((d) => d.message)
      .join('; ')}`,
  );
  const check = (description, doOld, doNext, { equalCounts = false, expected } = {}) => {
    oldEvents.length = 0;
    newEvents.length = 0;
    doOld();
    doNext();
    assert.equal(
      newEvents.length > 0,
      oldEvents.length > 0,
      `${expression}, ${description}: legacy ${oldEvents.length}, CTX2 ${newEvents.length}`,
    );
    if (equalCounts)
      assert.equal(
        newEvents.length,
        oldEvents.length,
        `${expression}, ${description}: event count`,
      );
    if (expected !== undefined) assert.equal(newEvents.length > 0, expected, description);
    return [oldEvents.length, newEvents.length];
  };
  return {
    check,
    oldEvents,
    newEvents,
    next,
    paths,
    dispose() {
      next.dispose();
      oldStop();
    },
  };
}

// Every predicate below compares identical scalar inputs, with no reliance on
// either engine's derived evaluator. Step 9 itself never executes expressions.
test('Step9 differential: same compiled AST and static UI dependency paths', () => {
  const f = paired();
  const expression = '#data.current.Price * #data.current.Quantity';
  const compiled = compileExpression(expression);
  assert.deepEqual(
    expressionVariables(compiled).map((v) => v.path),
    ['#data.current.Price', '#data.current.Quantity'],
  );
  const plan = analyze(f.ctx, f.scope, compiled);
  assert.deepEqual(plan.dependencies, [
    f.legacy.canonicalPath('ctx.ui.level.data.current.Price'),
    f.legacy.canonicalPath('ctx.ui.level.data.current.Quantity'),
  ]);
  assert.deepEqual(plan.diagnostics, []);
  const w = pairObservation(f, expression, plan.dependencies);
  try {
    w.check(
      'Price edit',
      () => f.legacy.set('ctx.ui.level.data.current.Price', 11),
      () => f.scope.getChild('Price').setValue(11),
      { equalCounts: true, expected: true },
    );
    w.check(
      'Quantity edit',
      () => f.legacy.set('ctx.ui.level.data.current.Quantity', 3),
      () => f.scope.getChild('Quantity').setValue(3),
      { equalCounts: true, expected: true },
    );
    w.check(
      'unrelated edit',
      () => f.legacy.set('ctx.other.score', 1),
      () => f.root.getNode('other.score').setValue(1),
      { equalCounts: true, expected: false },
    );
    w.check(
      'atomic 2-member commit',
      () => f.legacy.setMembers('ctx.ui.level.data.current', { Price: 20, Quantity: 5 }),
      () =>
        f.ctx.mutate('consolidated', () => f.ctx.setMembers(f.scope, { Price: 20, Quantity: 5 })),
      { equalCounts: true, expected: true },
    );
    w.check(
      'same-value scalar no-op',
      () => f.legacy.set('ctx.ui.level.data.current.Price', 20),
      () => f.scope.getChild('Price').setValue(20),
      { equalCounts: true, expected: false },
    );
  } finally {
    w.dispose();
  }
});

test('Step9 differential: runtime user/entities/enums aliases and unrelated changes', () => {
  for (const [expr, absolutePath, changes] of [
    ['$user.permissions.role', 'ctx.runtime.user.permissions.role', ['Viewer', 'Admin']],
    ['$entities.Customers.label', 'ctx.runtime.entities.Customers.label', ['Clients', 'Customers']],
    ['$enums.Status.label', 'ctx.runtime.enums.Status.label', ['Inactive', 'Active']],
  ]) {
    const f = paired();
    const canonical = f.legacy.canonicalPath(absolutePath);
    assert.deepEqual(analyze(f.ctx, f.scope, expr).dependencies, [canonical]);
    const w = pairObservation(f, expr, [canonical]);
    try {
      for (const value of changes)
        w.check(
          `set ${canonical}=${value}`,
          () => f.legacy.set(canonical, value),
          () => f.ctx.getNode(canonical).setValue(value),
          { equalCounts: true, expected: true },
        );
      w.check(
        'unrelated root path',
        () => f.legacy.set('ctx.other.score', 19),
        () => f.ctx.getNode('ctx.other.score').setValue(19),
        { expected: false },
      );
    } finally {
      w.dispose();
    }
  }
});

test('Step9 differential: missing absolute path creation, value edit, deletion and recreation', () => {
  const f = paired(),
    expr = '$.newBranch.Amount';
  const w = pairObservation(f, expr, ['ctx.newBranch.Amount']);
  try {
    assert.ok(
      w.next.getPlan().watches.some((x) => x.path === 'ctx.newBranch' && x.eventType === 'add'),
    );
    w.check(
      'create first absent ancestor',
      () => f.legacy.add('ctx', 'newBranch', {}),
      () => f.root.addChild('newBranch'),
      { expected: true },
    );
    w.check(
      'create referenced child',
      () => f.legacy.add('ctx.newBranch', 'Amount', 1),
      () => f.root.getChild('newBranch').addChild('Amount', 1),
      { expected: true },
    );
    w.check(
      'edit referenced child',
      () => f.legacy.set('ctx.newBranch.Amount', 3),
      () => f.root.getNode('newBranch.Amount').setValue(3),
      { expected: true },
    );
    w.check(
      'delete ancestor (one legacy event, CTX2 subtree lifecycle)',
      () => f.legacy.delete('ctx.newBranch'),
      () => f.root.getChild('newBranch').delete(),
      { expected: true },
    );
    w.check(
      'recreate after removal',
      () => f.legacy.add('ctx', 'newBranch', { Amount: 4 }),
      () => {
        const n = f.root.addChild('newBranch');
        n.addChild('Amount', 4);
      },
      { expected: true },
    );
    assert.equal(w.next.getPlan().diagnostics.length, 0);
  } finally {
    w.dispose();
  }
});

test('Step9 differential: conservative dynamic AST watches both selector and subtree', () => {
  const f = paired(),
    expr = '$.rows.(#data.current.selectedId).Amount';
  const oldPaths = ['ctx.rows', 'ctx.ui.level.data.current.selectedId'];
  const plan = analyze(f.ctx, f.scope, expr);
  assert.deepEqual(plan.dependencies, oldPaths);
  assert.ok(plan.watches.some((x) => x.path === 'ctx.rows' && x.includeDescendants));
  const w = pairObservation(f, expr, oldPaths);
  try {
    w.check(
      'selected key changes',
      () => f.legacy.set('ctx.ui.level.data.current.selectedId', 'B'),
      () => f.scope.getChild('selectedId').setValue('B'),
      { expected: true },
    );
    w.check(
      'selected row amount',
      () => f.legacy.set('ctx.rows.B.Amount', 10),
      () => f.ctx.getNode('ctx.rows.B.Amount').setValue(10),
      { expected: true },
    );
    w.check(
      'unselected row is conservative dependency',
      () => f.legacy.set('ctx.rows.A.Amount', 8),
      () => f.ctx.getNode('ctx.rows.A.Amount').setValue(8),
      { expected: true },
    );
    w.check(
      'other branch edit',
      () => f.legacy.set('ctx.other.score', 1),
      () => f.ctx.getNode('ctx.other.score').setValue(1),
      { expected: false },
    );
  } finally {
    w.dispose();
  }
});

test('Step9 differential: implicit declared CTX function root observes subtree inputs', () => {
  const f = paired();
  const expr = 'CurrentUiLevel()';
  const plan = analyze(f.ctx, f.scope, expr);
  assert.deepEqual(plan.dependencies, ['ctx.ui.level']);
  assert.ok(plan.watches.some((x) => x.path === 'ctx.ui.level' && x.includeDescendants));
  const w = pairObservation(f, expr, ['ctx.ui.level']);
  try {
    w.check(
      'level data child',
      () => f.legacy.set('ctx.ui.level.data.current.Price', 16),
      () => f.scope.getChild('Price').setValue(16),
      { expected: true },
    );
    w.check(
      'level control branch',
      () => f.legacy.add('ctx.ui.level.control', 'mode', 'view'),
      () => f.level.getChild('control').addChild('mode', 'view'),
      { expected: true },
    );
    w.check(
      'unrelated runtime branch',
      () => f.legacy.set('ctx.runtime.settings.threshold', 9),
      () => f.ctx.getNode('ctx.runtime.settings.threshold').setValue(9),
      { expected: false },
    );
  } finally {
    w.dispose();
  }
});

test('Step9 differential: deterministic 2000-step independent scalar mutation model', () => {
  const f = paired(),
    expr = '#data.current.Price + #data.current.Quantity + $runtime.settings.threshold';
  const paths = [
    'ctx.ui.level.data.current.Price',
    'ctx.ui.level.data.current.Quantity',
    'ctx.runtime.settings.threshold',
  ];
  const w = pairObservation(f, expr, paths);
  let seed = 0x7159c9a1,
    observed = 0;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  const allowed = [...paths, 'ctx.other.score'];
  const nodeMap = allowed.map((p) => f.ctx.getNode(p));
  try {
    for (let i = 0; i < 2000; i++) {
      const index = (random() >>> 16) % allowed.length,
        value = random() % 50_000;
      const [, ctx2Count] = w.check(
        `step ${i}, ${allowed[index]}`,
        () => f.legacy.set(allowed[index], value),
        () => nodeMap[index].setValue(value),
      );
      observed += ctx2Count;
      assert.equal(f.legacy.get(allowed[index]), nodeMap[index].getValue());
    }
    assert.ok(
      observed > 700 && observed < 2000,
      `expected a mix of affected and unaffected steps, got ${observed}`,
    );
  } finally {
    w.dispose();
  }
});

test('Step9 contrast: legacy raw-object parent replacement vs independent CTX2 node value', () => {
  const f = paired(),
    expr = '$.rows.A.Amount';
  const w = pairObservation(f, expr, ['ctx.rows.A.Amount']);
  try {
    w.oldEvents.length = 0;
    w.newEvents.length = 0;
    f.legacy.set('ctx.rows.A', { Amount: 99 });
    f.ctx.getNode('ctx.rows.A').setValue({ Amount: 99 });
    // A raw-object replacement changes legacy descendant contents; CTX2
    // setValue does NOT alter the child-node tree. This is intentional nonparity.
    assert.equal(w.oldEvents.length, 1);
    assert.equal(w.newEvents.length, 0);
    assert.equal(f.ctx.getNode('ctx.rows.A.Amount').getValue(), 4);
    assert.equal(f.legacy.get('ctx.rows.A.Amount'), 99);
  } finally {
    w.dispose();
  }
});

test('Step9 contrast: legacy equal-value setMembers emits, CTX2 skips no-op batch', () => {
  const f = paired(),
    w = pairObservation(f, '#data.current.Price', ['ctx.ui.level.data.current.Price']);
  try {
    w.oldEvents.length = 0;
    w.newEvents.length = 0;
    f.legacy.setMembers('ctx.ui.level.data.current', { Price: 10 });
    f.ctx.setMembers(f.scope, { Price: 10 });
    assert.equal(w.oldEvents.length, 1);
    assert.equal(w.newEvents.length, 0);
  } finally {
    w.dispose();
  }
});

test('Step9 contrast: legacy explicit unsubscribe vs CTX2 automatic owner-lifetime cleanup', () => {
  const f = paired(),
    owner = f.scope.addChild('Total', 0),
    seen = [];
  const oldSeen = [],
    legacyStop = f.legacy.subscribe(
      (e) => {
        if (
          e.paths.some((path) =>
            reactiveDependencyMatchesChange('ctx.ui.level.data.current.Price', path),
          )
        )
          oldSeen.push(e.path);
      },
      { label: 'Step9-differential-explicit-legacy' },
    );
  const next = observe(f.ctx, owner, 'Price', (e) => seen.push(e.path), {
    label: 'Step9-differential-owner',
  });
  assert.equal(next.getPlan().diagnostics.length, 0);
  f.legacy.set('ctx.ui.level.data.current.Price', 11);
  f.scope.getChild('Price').setValue(11);
  assert.equal(oldSeen.length, 1);
  assert.equal(seen.length, 1);
  owner.delete();
  assert.equal(next.isDisposed(), true);
  assert.ok(!f.ctx.subscriptionInfo().some((item) => item.label === 'Step9-differential-owner'));
  // Legacy CTX has no equivalent expression-owner node lifetime; adapter must unsubscribe.
  legacyStop();
  f.legacy.set('ctx.ui.level.data.current.Price', 12);
  f.scope.getChild('Price').setValue(12);
  assert.equal(oldSeen.length, 1);
  assert.equal(seen.length, 1);
});

test('Step9 contrast: unresolved lexical references are diagnosed, never whole-tree fallback', () => {
  const f = paired(),
    plan = analyze(f.ctx, f.scope, 'UnknownVariable');
  assert.equal(f.legacy.get('ctx.ui.level.data.current.UnknownVariable'), undefined);
  assert.equal(plan.dependencies.length, 0);
  assert.ok(plan.diagnostics.some((d) => d.variable === 'UnknownVariable'));
  assert.ok(!plan.watches.some((w) => w.path === 'ctx' && w.includeDescendants));
});

test('Step9 differential: positional index rebinds after legacy splice / CTX2 named-record deletion', () => {
  const f = paired(),
    rows = f.root.getChild('rows');
  // Legacy arrays are raw JS values. CTX2 named collections have stable
  // record identity plus a separate positional observation contract.
  f.legacy.setRootMembers({
    rows: [
      { Id: 'A', Amount: 4 },
      { Id: 'B', Amount: 6 },
    ],
  });
  rows.populate(
    [
      { Id: 'A', Amount: 4 },
      { Id: 'B', Amount: 6 },
    ],
    true,
    'consolidated',
    'Id',
  );
  const w = pairObservation(f, '$.rows[0].Amount', ['ctx.rows[0].Amount']);
  try {
    assert.equal(
      f.legacy.get('ctx.rows[0].Amount'),
      rows.getChild(0).getChild('Amount').getValue(),
    );
    w.check(
      'index 0 direct write',
      () => f.legacy.set('ctx.rows[0].Amount', 8),
      () => rows.getChild(0).getChild('Amount').setValue(8),
      { expected: true },
    );
    w.check(
      'remove ordinal zero',
      () => f.legacy.delete('ctx.rows[0]'),
      () => rows.getChild(0).delete(),
      { expected: true },
    );
    assert.equal(f.legacy.get('ctx.rows[0].Amount'), 6);
    assert.equal(rows.getChild(0).getChild('Amount').getValue(), 6);
    w.check(
      'write new ordinal zero',
      () => f.legacy.set('ctx.rows[0].Amount', 9),
      () => rows.getChild(0).getChild('Amount').setValue(9),
      { expected: true },
    );
  } finally {
    w.dispose();
  }
});

test('Step9 differential: async invalidations are deferred and ordered in both runtimes', async () => {
  const f = paired();
  const w = pairObservation(f, '#data.current.Price', ['ctx.ui.level.data.current.Price'], {
    async: true,
  });
  try {
    for (const value of [14, 15, 16]) {
      f.legacy.set('ctx.ui.level.data.current.Price', value);
      f.scope.getChild('Price').setValue(value);
    }
    assert.equal(w.oldEvents.length, 0);
    assert.equal(w.newEvents.length, 0);
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(
      w.oldEvents.map((e) => e.path),
      [
        'ctx.ui.level.data.current.Price',
        'ctx.ui.level.data.current.Price',
        'ctx.ui.level.data.current.Price',
      ],
    );
    assert.deepEqual(
      w.newEvents.map((e) => e.path),
      w.oldEvents.map((e) => e.path),
    );
    w.dispose();
    f.legacy.set('ctx.ui.level.data.current.Price', 17);
    f.scope.getChild('Price').setValue(17);
    await Promise.resolve();
    assert.equal(w.oldEvents.length, 3);
    assert.equal(w.newEvents.length, 3);
  } finally {
    w.dispose();
  }
});

test('Step9 contrast: named identity does not follow positional reordering', () => {
  const f = paired(),
    rows = f.root.getChild('rows');
  rows.populate(
    [
      { Id: 'A', Amount: 4 },
      { Id: 'B', Amount: 6 },
    ],
    true,
    'consolidated',
    'Id',
  );
  const named = [],
    indexed = [];
  const nameObservation = observe(f.ctx, f.scope, '$.rows.A.Amount', (e) => named.push(e));
  const indexObservation = observe(f.ctx, f.scope, '$.rows[0].Amount', (e) => indexed.push(e));
  try {
    const a = rows.getChild('A');
    rows.populate(
      [
        { Id: 'B', Amount: 6 },
        { Id: 'A', Amount: 4 },
      ],
      false,
      'consolidated',
      'Id',
    );
    assert.equal(rows.getChild('A'), a);
    assert.equal(named.length, 0);
    assert.ok(indexed.length >= 1);
    assert.equal(rows.getChild(0).getChild('Amount').getValue(), 6);
    a.getChild('Amount').setValue(11);
    assert.equal(named.length, 1);
    assert.equal(indexed.length >= 1, true);
  } finally {
    nameObservation.dispose();
    indexObservation.dispose();
  }
});

test('Step9 contrast: dynamic root is a documented CTX2 extension, not legacy parity', () => {
  const f = paired();
  const plan = analyze(f.ctx, f.scope, '$.(#data.current.selectedId).Amount');
  assert.ok(plan.dependencies.includes('ctx'));
  assert.ok(plan.watches.some((w) => w.path === 'ctx' && w.includeDescendants));
  // Legacy UIS has a different dynamic-root resolver contract. This test
  // checks only the deliberate CTX2 extension, not parity with legacy UIS or
  // permission for unresolved-variable whole-tree fallback.
  assert.ok(plan.dependencies.includes('ctx.ui.level.data.current.selectedId'));
  const unknown = analyze(f.ctx, f.scope, 'UnresolvableBareName');
  assert.ok(unknown.diagnostics.length);
  assert.ok(!unknown.watches.some((w) => w.path === 'ctx' && w.includeDescendants));
});
