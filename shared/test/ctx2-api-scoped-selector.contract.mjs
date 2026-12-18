/** API-only request-root selection, dynamic user aliases and bounded reactions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Ctx2,
  Ctx2Host,
  analyzeCtx2ExpressionDependencies as analyze,
  observeCtx2ExpressionDependencies as observe,
  ctx2EvalEnvironment,
} from '../dist/context2/index.js';
import { evaluateExpression, evaluateExpressionAsync } from '../dist/index.js';

const caller = { source: 'test', purpose: 'API scoped selector' };
const evalOptions = { environment: ctx2EvalEnvironment };
const create = () => {
  const ctx = new Ctx2();
  const host = new Ctx2Host(ctx);
  host.initializeApiRoot({ clientKind: 'api', clientVersion: '1', runtimeMode: 'test' });
  const root = ctx.getRoot(),
    api = root.getChild('api');
  const request = (id, name) => {
    const node = api.addChild(`level-${id}`);
    node.addChild('id', id);
    const control = node.addChild('control');
    control.addChild('kind', 'request');
    control.addChild('id', id);
    const user = node.addChild('user', null);
    if (name) {
      user.setValue({ fields: { name: { value: name } } });
      user.populate(user.getValue());
    }
    const storage = node.addChild(`level-storage-${id}`);
    storage.addChild('id', `storage-${id}`);
    const opControl = storage.addChild('control');
    opControl.addChild('kind', 'operation');
    const calculation = storage.addChild(`level-calc-${id}`);
    calculation.addChild('id', `calc-${id}`);
    const calcControl = calculation.addChild('control');
    calcControl.addChild('kind', 'operation');
    return { node, user, storage, calculation };
  };
  return { ctx, host, root, api, request };
};
const sync = (root, scope, expression) =>
  evaluateExpression(expression, root, scope, caller, evalOptions);
const asyncValue = (root, scope, expression) =>
  evaluateExpressionAsync(
    expression,
    { owner: 'api-test', root, scope, capabilities: ['ctx'] },
    caller,
    evalOptions,
  );

test('API root defers platform runtimes and has no global user, preserving UI user', () => {
  const { ctx, root, host } = create();
  assert.equal(root.getNode('ctx.runtime.user'), null);
  assert.equal(ctx.getNode('ctx.enums'), null);
  assert.equal(ctx.getNode('ctx.entities'), null);
  assert.equal(ctx.getNode('$enums'), null);
  assert.equal(ctx.getNode('$entities'), null);
  assert.deepEqual(
    ctx.getAliases().find((a) => a.name === '$user'),
    { name: '$user', path: '#api.user' },
  );
  assert.equal(ctx.getNode('$user'), null);
  assert.equal(root.getNode('#api'), null);
  assert.ok(host.getSelectors().some((s) => s.name === '#api'));
  const uiCtx = new Ctx2(),
    uiHost = new Ctx2Host(uiCtx);
  uiHost.initializeUiRoot({ clientKind: 'test', clientVersion: '1' });
  assert.strictEqual(uiCtx.getNode('$user'), uiCtx.getNode('ctx.runtime.user'));
  assert.deepEqual(
    uiCtx.getAliases().find((a) => a.name === '$user'),
    { name: '$user', path: 'ctx.runtime.user' },
  );
});

test('flat sibling HTTP requests and nested operations both select correct request root', () => {
  const { ctx, root, request } = create();
  const a = request('A', 'Alice'),
    b = request('B', 'Bob');
  for (const scope of [a.node, a.storage, a.calculation, a.user]) {
    assert.strictEqual(scope.getNode('#api'), a.node);
    assert.strictEqual(scope.getNode('$user'), a.user);
    assert.strictEqual(scope.getNode('#api.user'), a.user);
    assert.strictEqual(ctx.getNode('$user', scope), a.user);
    assert.strictEqual(ctx.getNode('#api', scope), a.node);
    assert.equal(sync(root, scope, '#api.id'), 'A');
    assert.equal(sync(root, scope, '$user.fields.name.value'), 'Alice');
  }
  assert.strictEqual(b.calculation.getNode('#api'), b.node);
  assert.strictEqual(b.calculation.getNode('$user'), b.user);
  assert.equal(sync(root, b.calculation, '$user.fields.name.value'), 'Bob');
  assert.equal(ctx.getNode('$user'), null);
  assert.equal(root.getNode('#api'), null);
  assert.equal(a.node.getParent(), b.node.getParent());
  assert.strictEqual(a.storage.getParent(), a.node);
  assert.strictEqual(a.calculation.getParent(), a.storage);
});

test('dependency plans bind to each request physical path, including #api and $user', () => {
  const { ctx, request } = create(),
    a = request('A', 'Alice'),
    b = request('B', 'Bob');
  for (const [scope, entry] of [
    [a.calculation, a],
    [b.calculation, b],
  ]) {
    for (const expression of [
      '$user.fields.name.value',
      '#api.user.fields.name.value',
      '#api.id',
    ]) {
      const plan = analyze(ctx, scope, expression);
      assert.equal(plan.diagnostics.length, 0, expression);
      assert.ok(
        plan.dependencies.every((p) => p.startsWith(entry.node.getPath())),
        JSON.stringify(plan.dependencies),
      );
    }
  }
  const aPlan = analyze(ctx, a.calculation, '$user.fields.name.value');
  assert.equal(aPlan.dependencies.length, 1);
  assert.ok(aPlan.dependencies[0].includes('level-A'));
  assert.ok(!aPlan.dependencies[0].includes('level-B'));
});

test('request-scoped physical watches observe own user only and retire on deletion', () => {
  const { ctx, request } = create(),
    a = request('A', 'Alice'),
    b = request('B', 'Bob');
  const changes = [];
  const watch = observe(ctx, a.calculation, '$user.fields.name.value', () => changes.push('A'));
  b.user.getNode('fields.name.value').setValue('Bobby');
  assert.deepEqual(changes, []);
  a.user.getNode('fields.name.value').setValue('Alicia');
  assert.deepEqual(changes, ['A']);
  a.node.delete();
  assert.equal(watch.isDisposed(), true);
  const count = changes.length;
  b.user.getNode('fields.name.value').setValue('Robert');
  assert.equal(changes.length, count);
});

test('API $user symbolic subscriptions/inspections must not be globally rebound', () => {
  const { ctx, request } = create(),
    a = request('A', 'Alice');
  assert.throws(
    () => ctx.subscribe('$user.fields.name.value', 'change', () => {}),
    /request-owned/,
  );
  assert.throws(() => ctx.subscriptionInfo('$user'), /request-owned/);
  const hits = [];
  const off = ctx.subscribe(a.user.getNode('fields.name.value'), 'change', () => hits.push(1));
  a.user.getNode('fields.name.value').setValue('Alicia');
  off();
  assert.deepEqual(hits, [1]);
});

test('concurrent async evaluations preserve identity across awaits', async () => {
  const { root, request } = create(),
    a = request('A', 'Alice'),
    b = request('B', 'Bob');
  const results = await Promise.all(
    Array.from({ length: 30 }, (_, i) => {
      const item = i % 2 ? a : b;
      return asyncValue(root, item.calculation, '$user.fields.name.value + #api.id');
    }),
  );
  for (let i = 0; i < results.length; i++) assert.equal(results[i], i % 2 ? 'AliceA' : 'BobB');
});

test('deleting a request during async evaluation cannot publish stale user', async () => {
  const { root, request } = create(),
    a = request('A', 'Alice'),
    b = request('B', 'Bob');
  let resolve;
  const gate = new Promise((r) => (resolve = r));
  // The async guard must inspect live physical scope and alias selections.
  const pending = evaluateExpressionAsync(
    "$user.fields.name.value + TraverseEntity('B', 'records', 'parent', 'id')",
    {
      owner: 'async',
      root,
      scope: a.calculation,
      capabilities: ['entityResolver'],
      entityResolver: { getById: () => gate },
    },
    caller,
    evalOptions,
  );
  a.node.delete();
  resolve({ id: '!', parent: null });
  await assert.rejects(pending, /deleted|detached|rebound|selection|live/i);
  assert.equal(sync(root, b.calculation, '$user.fields.name.value'), 'Bob');
});

test('non-request ctx.api child cannot become #api owner', () => {
  const { api } = create();
  const stray = api.addChild('arbitrary');
  stray.addChild('user', 'not request');
  assert.equal(stray.getNode('#api'), null);
  assert.equal(stray.getNode('$user'), null);
});
