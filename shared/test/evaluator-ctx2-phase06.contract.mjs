/**
 * Phase06: one canonical CTX2 evaluator/dependency/root contract.
 * No contextual result subscription and no legacy object conversion.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Ctx2,
  Ctx2Host,
  ctx2EvalEnvironment,
  analyzeCtx2ExpressionDependencies as analyze,
  observeCtx2ExpressionDependencies as observe,
  observeCtx2DerivedNode as derived,
  observeCtx2AsyncDerivedNode as asyncDerived,
} from '../dist/context2/index.js';
import { compileExpression, evaluateExpression, evaluateExpressionAsync } from '../dist/index.js';
import { MANATOS_COMPANY, createRuntimeSemanticContext } from '../dist/modern.js';
const caller = { source: 'test', purpose: 'Phase06 semantic parity' };
const options = { environment: ctx2EvalEnvironment };
const fixture = () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot(),
    host = new Ctx2Host(ctx);
  return { ctx, root, host };
};
const sync = (root, scope, expr, additional = {}) =>
  evaluateExpression(expr, root, scope, caller, { ...options, ...additional });
const asyncValue = (root, scope, expr, additional = {}) =>
  evaluateExpressionAsync(expr, { owner: 'phase06', root, scope, capabilities: ['ctx'] }, caller, {
    ...options,
    ...additional,
  });
const path = (scope, field) => `${scope.getPath()}.${field}`;

test('Phase06 #flow and #flowstep are separate, parser/evaluator and Step9 agree', async () => {
  const { ctx, root, host } = fixture();
  host.initializeUiRoot({ clientKind: 'test', clientVersion: '1' });
  const level = host.createUiLevel({ host: 'page', kind: 'entry' });
  const scope = level.getChild('data').addChild('screen');
  const flow = host.createFlow('login', 'f1');
  flow.getChild('control').getChild('status').setValue('RUNNING');
  const step = host.createFlowStep('validate');
  step.getChild('data').addChild('status', 'STEP');
  const selected = ctx.getNode('ctx.flow.control.currentStep');
  selected.setValue({ kind: 'pointer', value: step.getPath() });
  for (const [expr, expected, dependency] of [
    ['#flow.control.status', 'RUNNING', 'ctx.flow.control.status'],
    ['#flowstep.data.status', 'STEP', `${step.getPath()}.data.status`],
  ]) {
    assert.equal(compileExpression(expr).source, expr);
    assert.equal(sync(root, scope, expr), expected);
    assert.equal(await asyncValue(root, scope, expr), expected);
    const plan = analyze(ctx, scope, expr);
    assert.equal(plan.diagnostics.length, 0, expr);
    assert.ok(
      plan.dependencies.includes(dependency),
      `${expr} ${JSON.stringify(plan.dependencies)}`,
    );
  }
  selected.setValue(null);
  assert.equal(sync(root, scope, '#flowstep?.data.status'), null);
  assert.equal(analyze(ctx, scope, '#flowstep?.data.status').diagnostics.length, 0);
  assert.equal(sync(root, scope, '#flow.control.status'), 'RUNNING');
});

test('Phase06 explicit ctx always refers to CTX2 root, never a lexical shadow', async () => {
  const { ctx, root } = fixture();
  root.addChild('price', 25);
  const scope = root.addChild('scope');
  scope.addChild('price', 3);
  scope.addChild('ctx').addChild('price', 999);
  const expr = 'ctx.price + price';
  assert.equal(sync(root, scope, expr), 28);
  assert.equal(await asyncValue(root, scope, expr), 28);
  const plan = analyze(ctx, scope, expr);
  assert.equal(plan.diagnostics.length, 0);
  assert.deepEqual(plan.dependencies, ['ctx.price', path(scope, 'price')]);
  assert.ok(plan.watches.some((w) => w.path === 'ctx.price' && w.eventType === 'change'));
  assert.ok(!plan.dependencies.some((p) => p.includes('.ctx.price')));
  const missing = analyze(ctx, scope, 'ctx.missing?.child');
  assert.equal(missing.diagnostics.length, 0);
  assert.ok(missing.watches.some((w) => w.path === 'ctx.missing' && w.eventType === 'add'));
  const literal = analyze(ctx, scope, 'ctx');
  assert.equal(literal.diagnostics.length, 0);
  assert.deepEqual(literal.dependencies, ['ctx']);
});

test('Phase06 relativeScopeOnly analysis watches local presence, never ancestors', async () => {
  const { ctx, root } = fixture();
  root.addChild('Ancestor', 7);
  const scope = root.addChild('scope');
  scope.addChild('Present', 2);
  const expr = 'Ancestor';
  assert.equal(sync(root, scope, expr), 7);
  assert.throws(() => sync(root, scope, expr, { relativeScopeOnly: true }), /not found/);
  await assert.rejects(asyncValue(root, scope, expr, { relativeScopeOnly: true }), /not found/);
  const permissive = analyze(ctx, scope, expr);
  assert.deepEqual(permissive.dependencies, ['ctx.Ancestor']);
  const restricted = analyze(ctx, scope, expr, { relativeScopeOnly: true });
  assert.deepEqual(restricted.dependencies, []);
  assert.ok(
    restricted.watches.some((w) => w.path === path(scope, 'Ancestor') && w.eventType === 'add'),
  );
  assert.ok(!restricted.dependencies.includes('ctx.Ancestor'));
  assert.ok(!restricted.watches.some((w) => w.path === 'ctx.Ancestor'));
  const exact = analyze(ctx, scope, 'Present', { relativeScopeOnly: true });
  assert.deepEqual(exact.dependencies, [path(scope, 'Present')]);
  const absolute = analyze(ctx, scope, 'ctx.Ancestor + $.Ancestor', { relativeScopeOnly: true });
  assert.deepEqual(absolute.dependencies, ['ctx.Ancestor']);
});

test('Phase06 relativeScopeOnly propagates through observation and Step10', () => {
  const { ctx, root } = fixture();
  const ancestor = root.addChild('Value', 5);
  const scope = root.addChild('scope');
  const output = scope.addChild('Output', 0);
  const seen = [];
  const obs = observe(ctx, output, 'Value', () => seen.push('argument'), {
    scope,
    relativeScopeOnly: true,
  });
  assert.ok(
    obs.getPlan().watches.some((w) => w.path === path(scope, 'Value') && w.eventType === 'add'),
  );
  ancestor.setValue(6);
  assert.equal(seen.length, 0, 'ancestor must not be watched');
  const local = scope.addChild('Value', 10);
  assert.equal(seen.length, 1, 'local creation watched');
  local.setValue(11);
  assert.equal(seen.length, 2, 'local value watched');
  obs.dispose();
  const calc = derived(
    ctx,
    output,
    'Value',
    () => output.setValue(sync(root, scope, 'Value', { relativeScopeOnly: true })),
    { scope, relativeScopeOnly: true },
  );
  ancestor.setValue(8);
  assert.equal(output.getValue(), 0, 'ancestor remains excluded from derived expression');
  local.setValue(20);
  assert.equal(output.getValue(), 20);
  calc.dispose();
});

test('Phase06 UI owns one canonical runtime Enum/entity catalogue without duplicates', () => {
  const { ctx, root, host } = fixture();
  host.initializeUiRoot({ clientKind: 'ui', clientVersion: '0.1', runtimeMode: 'test' });
  assert.ok(root.getChild('runtime'));
  assert.ok(ctx.getNode('ctx.runtime.enums')?.getChildren().length > 0);
  assert.ok(ctx.getNode('ctx.runtime.entities')?.getChildren().length > 0);
  assert.strictEqual(ctx.getNode('$enums'), ctx.getNode('ctx.runtime.enums'));
  assert.strictEqual(ctx.getNode('$entities'), ctx.getNode('ctx.runtime.entities'));
  assert.strictEqual(ctx.getNode('$runtime.enums'), ctx.getNode('$enums'));
  assert.equal(ctx.getNode('ctx.enums'), null, 'no duplicate raw Enum catalogue');
  assert.equal(ctx.getNode('ctx.entities'), null, 'no duplicate raw Entity catalogue');
  assert.ok(root.getChild('flow'));
  const first = ctx.getNode('$enums').getFirstChild();
  assert.strictEqual(ctx.getNode(`$enums.${first.getName()}`), first);
});

test('Phase06 API aliases select reusable physical platform runtimes per request', async () => {
  const { ctx, root, host } = fixture();
  host.initializeApiRoot({ clientKind: 'api', clientVersion: '0.1', runtimeMode: 'test' });
  const api = root.getChild('api');
  assert.ok(api);
  assert.equal(root.getChild('runtime'), null, 'API must not create one process-wide runtime');
  assert.equal(ctx.getNode('$runtime'), null, 'API root has no request-owned runtime alias');

  const attachRuntime = (platformId) => {
    const platform = MANATOS_COMPANY.platforms.find((entry) => entry.id === platformId);
    assert.ok(platform, `missing platform ${platformId}`);
    const semantic = createRuntimeSemanticContext(MANATOS_COMPANY, platform);
    const value = {
      subsystems: semantic.subsystems,
      entities: semantic.entities,
      enums: semantic.enums,
    };
    const runtime = root.addChild(`runtime_${platformId}`, value, null, 'runtime-context');
    runtime.populate(value, false);
    return runtime;
  };
  const panoptes = attachRuntime('panoptes');
  const protocrm = attachRuntime('protocrm');
  const request = (name, platformId) => {
    const node = api.addChild(name);
    node.addChild('control').addChild('kind', 'request');
    node.addChild('platformId', platformId);
    return node;
  };
  const a = request('request-a', 'panoptes');
  const b = request('request-b', 'protocrm');
  for (const [requestNode, runtime] of [
    [a, panoptes],
    [b, protocrm],
  ]) {
    assert.strictEqual(ctx.getNode('$runtime', requestNode), runtime);
    assert.strictEqual(ctx.getNode('$entities', requestNode), runtime.getChild('entities'));
    assert.strictEqual(ctx.getNode('$enums', requestNode), runtime.getChild('enums'));
    assert.strictEqual(ctx.getNode('$runtime.enums', requestNode), runtime.getChild('enums'));
    assert.equal(ctx.getNode('ctx.enums'), null, 'no duplicate raw Enum catalogue');
    assert.equal(ctx.getNode('ctx.entities'), null, 'no duplicate raw Entity catalogue');
    const expected = requestNode === a;
    const expr = '$enums.SysBOPrincipalType.values.Company.canHaveParent';
    assert.equal(sync(root, requestNode, expr), expected);
    assert.equal(await asyncValue(root, requestNode, expr), expected);
    assert.equal(
      sync(root, requestNode, '$runtime.enums.SysBOPrincipalType.values.Company.canHaveParent'),
      expected,
    );
    assert.equal(
      sync(
        root,
        requestNode,
        '$entities.sysPrincipals.metadata.fieldDefinition.principalType.type',
      ),
      'enum',
    );
  }
  assert.equal(
    sync(root, a, '$entities.sysPrincipals.metadata.fieldDefinition.companyRole.type'),
    'enum',
  );
  assert.equal(
    ctx
      .getNode('$enums', a)
      ?.getNode('SysBOPrincipalType.values.Company.canHaveParent')
      ?.getValue(),
    true,
  );
  assert.equal(
    ctx
      .getNode('$enums', b)
      ?.getNode('SysBOPrincipalType.values.Company.canHaveParent')
      ?.getValue(),
    false,
  );
  assert.strictEqual(ctx.getNode('$runtime', a), panoptes, 'same platform retains node identity');
  a.delete();
  assert.strictEqual(
    ctx.getNode('$runtime', b),
    protocrm,
    'request cleanup leaves other platform runtime intact',
  );
  assert.equal(ctx.getNode('$runtime'), null);
});

test('Phase06 argument-only dependency contract does not subscribe to contextual function results', () => {
  const { ctx, root } = fixture();
  const customers = root.addChild('customers');
  const a = customers.addChild(0);
  a.addChild('name', 'John');
  const b = customers.addChild(1);
  b.addChild('name', 'Mary');
  const derivedOutput = root.addChild('calculated', '');
  const seen = [];
  const o = observe(ctx, derivedOutput, 'FirstCtx(customers)', () => seen.push(1), { scope: root });
  assert.deepEqual(o.getPlan().dependencies, ['ctx.customers']);
  assert.ok(!o.getPlan().watches.some((w) => w.includeDescendants));
  const ref = sync(root, root, 'FirstCtx(customers)');
  assert.strictEqual(ref, a);
  a.getChild('name').setValue('Jonathan');
  assert.equal(seen.length, 0);
  customers.setValue('new own value');
  assert.equal(seen.length, 1);
  o.dispose();
});

test('Phase06 async derived observation also honors relativeScopeOnly, with stale suppression', async () => {
  const { ctx, root } = fixture();
  const ancestor = root.addChild('Value', 3);
  const scope = root.addChild('scope');
  const input = scope.addChild('Value', 4);
  const output = scope.addChild('Output', 0);
  const pending = [];
  const obs = asyncDerived(
    ctx,
    output,
    'Value',
    () => new Promise((resolve) => pending.push(resolve)),
    { scope, relativeScopeOnly: true },
  );
  ancestor.setValue(5);
  assert.equal(pending.length, 0, 'ancestor is not in the input plan');
  input.setValue(6);
  assert.equal(pending.length, 1);
  input.setValue(7);
  assert.equal(pending.length, 2);
  pending[0](99);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(output.getValue(), 0, 'obsolete result rejected');
  pending[1](17);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(output.getValue(), 17);
  obs.dispose();
});

test('Phase06 #flow unavailable selection observes only declared flow subtree and becomes valid on activation', async () => {
  const { ctx, root, host } = fixture();
  host.initializeUiRoot({ clientKind: 'test', clientVersion: '1' });
  const level = host.createUiLevel({ host: 'page', kind: 'entry' }),
    scope = level.getChild('data');
  const expr = '#flow?.control.status';
  assert.equal(sync(root, scope, expr), null);
  assert.equal(await asyncValue(root, scope, expr), null);
  const plan = analyze(ctx, scope, expr);
  assert.equal(plan.diagnostics.length, 0);
  assert.ok(plan.watches.some((w) => w.path === 'ctx.flow' && w.includeDescendants));
  const seen = [];
  const obs = observe(ctx, scope, expr, () => seen.push(true));
  host.createFlow('login', 'f1');
  assert.ok(seen.length > 0);
  assert.equal(sync(root, scope, expr), 'running');
  obs.dispose();
});
