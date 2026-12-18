/**
 * CTX2 Step11: native evaluator composed with EXISTING Step9 argument analysis
 * and Step10 sync/async publications. This module intentionally adds NO
 * result tracking, scheduler, conversion or new production binding facade.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Ctx2,
  Ctx2Node,
  Ctx2Host,
  ctx2EvalEnvironment,
  observeCtx2DerivedNode,
  observeCtx2AsyncDerivedNode,
} from '../dist/context2/index.js';
import {
  compileExpression,
  evaluateCompiledExpression,
  evaluateCompiledExpressionAsync,
} from '../dist/index.js';
const caller = {
  source: 'test',
  purpose: 'CTX2 Step11 native evaluator and argument-only reactivity',
};
const options = { environment: ctx2EvalEnvironment };
const fixture = () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot();
  return { ctx, root };
};
const evalSync = (compiled, root, scope, other = {}) =>
  evaluateCompiledExpression(compiled, root, scope, caller, { ...options, ...other });
const evalAsync = (compiled, root, scope, other = {}) =>
  evaluateCompiledExpressionAsync(
    compiled,
    { owner: 'step11', root, scope, capabilities: ['ctx'] },
    caller,
    { ...options, ...other },
  );
const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

test('Step11 sync: same compiled AST, explicit CTX2 environment, exact input paths and published result', () => {
  const { ctx, root } = fixture();
  const data = root.addChild('data'),
    A = data.addChild('A', 2),
    B = data.addChild('B', 3),
    output = data.addChild('Total', 0);
  const compiled = compileExpression('A * B');
  const causes = [];
  const bind = observeCtx2DerivedNode(
    ctx,
    output,
    compiled,
    (cause) => {
      causes.push(cause);
      output.setValue(evalSync(compiled, root, data));
    },
    { scope: data },
  );
  assert.deepEqual(bind.getPlan().dependencies, [A.getPath(), B.getPath()]);
  assert.equal(output.getValue(), 0, 'Step10 does not perform an unrequested initial evaluation');
  A.setValue(4);
  assert.equal(output.getValue(), 12);
  B.setValue(5);
  assert.equal(output.getValue(), 20);
  assert.equal(causes.length, 2);
  assert.equal(causes[0].originPath, A.getPath());
  assert.equal(bind.getLastError(), null);
  bind.dispose();
  A.setValue(1);
  assert.equal(output.getValue(), 20);
});

test('Step11 contextual node: exact Ctx2Node ref, NO result descendant subscriptions or extra writes', () => {
  const { ctx, root } = fixture();
  const rows = root.addChild('customers');
  const john = rows.addChild(0),
    name = john.addChild('name', 'John');
  const mary = rows.addChild(1);
  mary.addChild('name', 'Mary');
  const output = root.addChild('selected');
  const compiled = compileExpression('FirstCtx(customers)');
  let calculations = 0;
  const bind = observeCtx2DerivedNode(
    ctx,
    output,
    compiled,
    () => {
      calculations++;
      output.setValue(evalSync(compiled, root, root));
    },
    { scope: root },
  );
  assert.deepEqual(bind.getPlan().dependencies, ['ctx.customers']);
  assert.ok(!bind.getPlan().watches.some((w) => w.includeDescendants));
  rows.setValue('argument change');
  assert.strictEqual(output.getValue(), john);
  assert.ok(output.getValue() instanceof Ctx2Node);
  assert.equal(calculations, 1);
  const rev = ctx.getRevision();
  name.setValue('Jonathan');
  assert.equal(calculations, 1);
  assert.strictEqual(output.getValue(), john);
  assert.equal(output.getValue().getChild('name').getValue(), 'Jonathan');
  assert.equal(ctx.getRevision(), rev + 1, 'only explicitly executed writes have events');
  rows.setValue('next argument');
  assert.equal(calculations, 2);
  assert.strictEqual(output.getValue(), john);
  bind.dispose();
});

test('Step11 FindCtx only observes argument variables, not returned row or scalar field reads', () => {
  const { ctx, root } = fixture();
  const rows = root.addChild('customers'),
    john = rows.addChild(0),
    mary = rows.addChild(1);
  john.addChild('id', 'A');
  const jname = john.addChild('name', 'John');
  mary.addChild('id', 'B');
  mary.addChild('name', 'Mary');
  const needle = root.addChild('needle', 'A'),
    out = root.addChild('selected'),
    compiled = compileExpression("FindCtx(customers,'id',needle)");
  let recalcs = 0;
  const bind = observeCtx2DerivedNode(
    ctx,
    out,
    compiled,
    () => {
      recalcs++;
      out.setValue(evalSync(compiled, root, root));
    },
    { scope: root },
  );
  assert.deepEqual(bind.getPlan().dependencies, ['ctx.customers', 'ctx.needle']);
  needle.setValue('B');
  assert.strictEqual(out.getValue(), mary);
  jname.setValue('Jonathan');
  assert.equal(recalcs, 1, 'matching row descendants are not subscribed');
  needle.setValue('A');
  assert.strictEqual(out.getValue(), john);
  assert.equal(recalcs, 2);
  bind.dispose();
});

test('Step11 UI-level functions observe declared implicit UI input rather than their results', () => {
  const { ctx, root } = fixture();
  const host = new Ctx2Host(ctx);
  host.initializeUiRoot({ clientKind: 'test', clientVersion: '1' });
  const page = host.createUiLevel({ host: 'page', kind: 'list' });
  const output = root.addChild('activeLevel'),
    compiled = compileExpression('CurrentUiLevel()');
  let recalcs = 0;
  const obs = observeCtx2DerivedNode(ctx, output, compiled, () => {
    recalcs++;
    output.setValue(evalSync(compiled, root, root));
  });
  assert.deepEqual(obs.getPlan().dependencies, ['ctx.ui.level']);
  assert.ok(obs.getPlan().watches.some((w) => w.path === 'ctx.ui.level' && w.includeDescendants));
  page.getChild('data').addChild('indicator', 1);
  assert.equal(recalcs, 1);
  assert.strictEqual(output.getValue(), page);
  const inner = host.createUiLevel({ host: 'popup', kind: 'entry' }, page);
  assert.ok(recalcs >= 2);
  assert.strictEqual(output.getValue(), inner);
  obs.dispose();
});

test('Step11 sync causal chain uses Step10 publication without duplicate executor', () => {
  const { ctx, root } = fixture();
  const input = root.addChild('Input', 1),
    mid = root.addChild('Mid', 0),
    last = root.addChild('Last', 0);
  const m = compileExpression('Input * 2'),
    l = compileExpression('Mid + 1');
  const first = observeCtx2DerivedNode(ctx, mid, m, () => mid.setValue(evalSync(m, root, root)));
  const second = observeCtx2DerivedNode(ctx, last, l, () => last.setValue(evalSync(l, root, root)));
  const writes = [];
  const stop = ctx.subscribe((e) => {
    if (e.action === 'set') writes.push(e);
  });
  input.setValue(4);
  assert.equal(mid.getValue(), 8);
  assert.equal(last.getValue(), 9);
  assert.equal(writes.length, 3);
  const outputEvent = writes.find((e) => e.path === last.getPath());
  assert.equal(outputEvent.originPath, input.getPath());
  assert.deepEqual(
    outputEvent.causalChain.map((e) => e.path),
    [input.getPath(), mid.getPath(), last.getPath()],
  );
  stop();
  first.dispose();
  second.dispose();
});

test('Step11 async same AST: Step10 supersedes older publications, unrelated values do not', async () => {
  const { ctx, root } = fixture();
  const input = root.addChild('Input', 1),
    unrelated = root.addChild('Unrelated', 0),
    output = root.addChild('Output', 0);
  const compiled = compileExpression('Input + 10'),
    gates = [];
  const bind = observeCtx2AsyncDerivedNode(ctx, output, compiled, async () => {
    const computed = await evalAsync(compiled, root, root);
    const gate = deferred();
    gates.push({ computed, gate });
    await gate.promise;
    return computed;
  });
  input.setValue(2);
  await tick();
  assert.equal(gates.length, 1);
  assert.equal(gates[0].computed, 12);
  unrelated.setValue(5);
  assert.equal(gates.length, 1);
  input.setValue(3);
  await tick();
  assert.equal(gates.length, 2);
  assert.equal(gates[1].computed, 13);
  gates[0].gate.resolve();
  await tick();
  assert.equal(output.getValue(), 0);
  gates[1].gate.resolve();
  await tick();
  assert.equal(output.getValue(), 13);
  assert.equal(bind.getLastError(), null);
  bind.dispose();
});

test('Step11 async direct output write supersedes pending evaluation without observing function results', async () => {
  const { ctx, root } = fixture();
  const input = root.addChild('A', 0),
    output = root.addChild('B', 0);
  const compiled = compileExpression('A + 1'),
    gate = deferred();
  const obs = observeCtx2AsyncDerivedNode(ctx, output, compiled, async () => {
    const value = await evalAsync(compiled, root, root);
    await gate.promise;
    return value;
  });
  input.setValue(4);
  await tick();
  output.setValue(90);
  gate.resolve();
  await tick();
  assert.equal(output.getValue(), 90);
  obs.dispose();
});

test('Step11 preserves Phase06 relativeScopeOnly and CTX2 root alias under reactive binding', () => {
  const { ctx, root } = fixture();
  const rootPrice = root.addChild('Price', 20),
    data = root.addChild('data');
  const local = data.addChild('Price', 3),
    output = data.addChild('Output', 0),
    compiled = compileExpression('ctx.Price + Price');
  let count = 0;
  const bind = observeCtx2DerivedNode(
    ctx,
    output,
    compiled,
    () => {
      count++;
      output.setValue(evalSync(compiled, root, data, { relativeScopeOnly: true }));
    },
    { scope: data, relativeScopeOnly: true },
  );
  assert.deepEqual(bind.getPlan().dependencies, ['ctx.Price', local.getPath()]);
  rootPrice.setValue(30);
  assert.equal(output.getValue(), 33);
  local.setValue(4);
  assert.equal(output.getValue(), 34);
  assert.equal(count, 2);
  bind.dispose();
});

test('Step11 errors, disposal, missing arguments and later creation use existing observer lifecycle', () => {
  const { ctx, root } = fixture();
  const output = root.addChild('Out', 0),
    missing = root.addChild('later');
  const compiled = compileExpression('later.value + 1');
  const errs = [];
  const bind = observeCtx2DerivedNode(
    ctx,
    output,
    compiled,
    () => output.setValue(evalSync(compiled, root, root)),
    { onError: (e) => errs.push(e) },
  );
  assert.ok(
    bind.getPlan().watches.some((w) => w.path === 'ctx.later.value' && w.eventType === 'add'),
  );
  assert.equal(errs.length, 0);
  const value = missing.addChild('value', 5);
  assert.equal(output.getValue(), 6);
  value.setValue(6);
  assert.equal(output.getValue(), 7);
  bind.dispose();
  value.setValue(8);
  assert.equal(output.getValue(), 7);
});

test('Step11 named argument collection reorder updates FirstCtx; row-field edits do not subscribe', () => {
  const { ctx, root } = fixture(),
    rows = root.addChild('rows');
  rows.populate(
    [
      { Id: 'A', name: 'John' },
      { Id: 'B', name: 'Mary' },
    ],
    false,
    undefined,
    'Id',
  );
  const output = root.addChild('FirstName', ''),
    compiled = compileExpression("FirstCtx(rows,'name')");
  let count = 0;
  const bind = observeCtx2DerivedNode(ctx, output, compiled, () => {
    count++;
    output.setValue(evalSync(compiled, root, root));
  });
  assert.deepEqual(bind.getPlan().dependencies, ['ctx.rows']);
  rows.getChild('A').getChild('name').setValue('Jonathan');
  assert.equal(count, 0);
  rows.setValue('invalidation');
  assert.equal(output.getValue(), 'Jonathan');
  assert.equal(count, 1);
  rows.populate([
    { Id: 'B', name: 'Mary' },
    { Id: 'A', name: 'Jonathan' },
  ]);
  assert.strictEqual(rows.getFirstChild(), rows.getChild('B'));
  assert.equal(output.getValue(), 'Mary');
  assert.ok(count >= 2);
  bind.dispose();
});

test('Step11 async contextual function preserves raw Ctx2Node identity with no result subscriptions', async () => {
  const { ctx, root } = fixture(),
    rows = root.addChild('rows'),
    first = rows.addChild(0);
  first.addChild('name', 'John');
  const output = root.addChild('Selected');
  const ast = compileExpression('FirstCtx(rows)');
  let count = 0;
  const observer = observeCtx2AsyncDerivedNode(ctx, output, ast, async () => {
    count++;
    return evalAsync(ast, root, root);
  });
  assert.deepEqual(observer.getPlan().dependencies, ['ctx.rows']);
  assert.ok(observer.getPlan().watches.every((w) => !w.includeDescendants));
  rows.setValue('first');
  await tick();
  assert.strictEqual(output.getValue(), first);
  assert.equal(count, 1);
  first.getChild('name').setValue('Jonathan');
  await tick();
  assert.equal(count, 1);
  assert.strictEqual(output.getValue(), first);
  assert.equal(output.getValue().getChild('name').getValue(), 'Jonathan');
  observer.dispose();
});

test('R2 structural Field values participate in native evaluation and actual descendant dependencies', async () => {
  const { ctx, root } = fixture();
  const data = root.addChild('data');
  const duration = data
    .addChild('duration', undefined, 'duration', 'field')
    .reconcile({ years: 0, months: 2, days: 0 });
  const output = data.addChild('until', '2026-03-01');
  const compiled = compileExpression("CalendarAddDuration('2026-01-01', duration)");
  assert.equal(evalSync(compiled, root, data), '2026-03-01');
  assert.equal(await evalAsync(compiled, root, data), '2026-03-01');
  const binding = observeCtx2AsyncDerivedNode(
    ctx,
    output,
    compiled,
    () => evalAsync(compiled, root, data),
    { scope: data },
  );
  try {
    duration.getChild('months').setValue(3);
    await tick();
    assert.equal(output.getValue(), '2026-04-01');
    assert.equal(duration.getValue(), undefined);
    assert.deepEqual(duration.snapshotValue(), { years: 0, months: 3, days: 0 });
    duration.reconcile({ years: 1, months: 0, days: 0 });
    await tick();
    assert.equal(output.getValue(), '2027-01-01');
    assert.equal(binding.getLastError(), null);
  } finally {
    binding.dispose();
  }
});
