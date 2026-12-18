/**
 * Phase 01–04 CTX2-native evaluator acceptance contracts (Stage A bridge).
 *
 * The permanent shared scalar and Enum oracles are replayed directly against
 * live CTX2 nodes by Stage D. These focused tests verify integration edges
 * rather than duplicating the synthetic fixture/expected-value datasets.
 * The CTX2 bridge and typed Enum preparation are implemented (Stages B/C);
 * this module is included in the normal Stage C regression command.
 * No legacy raw-object projection, fake resolver, or CTX2 evaluation writes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as context2 from '../dist/context2/index.js';
import {
  compileExpression,
  evaluateExpression,
  evaluateExpressionAsync,
  recordEvalEnvironment,
} from '../dist/index.js';

const { Ctx2 } = context2;
const caller = { source: 'test', purpose: 'CTX2-native evaluator Stage A bridge contracts' };

// CTX2 evaluation requires the explicit native environment; do not route
// node values through the legacy implicit default or temporary records.
const options = () =>
  context2.ctx2EvalEnvironment ? { environment: context2.ctx2EvalEnvironment } : {};
const evaluateSync = (root, scope, expression, extra = {}) =>
  evaluateExpression(expression, root, scope, caller, { ...options(), ...extra });
const evaluateAsync = (root, scope, expression, extra = {}) =>
  evaluateExpressionAsync(
    expression,
    { owner: 'ctx2-native-test', root, scope, capabilities: [] },
    caller,
    { ...options(), ...extra },
  );
async function both(root, scope, expression, expected, extra = {}) {
  assert.deepStrictEqual(
    evaluateSync(root, scope, expression, extra),
    expected,
    `sync CTX2 ${expression}`,
  );
  assert.deepStrictEqual(
    await evaluateAsync(root, scope, expression, extra),
    expected,
    `async CTX2 ${expression}`,
  );
}
function fixture() {
  const ctx = new Ctx2();
  return { ctx, root: ctx.getRoot() };
}
function addPaths(root, entries) {
  for (const [name, value, type] of entries) root.addChild(name, value, type ?? null);
  return root;
}
function enumFixture() {
  const { ctx, root } = fixture();
  const runtime = root.addChild('runtime');
  const enums = runtime.addChild('enums');
  const statusEnum = enums.addChild('Status');
  const values = statusEnum.addChild('values');
  for (const [key, name, value] of [
    ['v1', 'Active', 1],
    ['v2', 'Inactive', 2],
    ['v3', 'Paused', 3],
  ])
    addPaths(values.addChild(key), [
      ['name', name],
      ['value', value],
    ]);
  const data = root.addChild('data');
  const scope = data.addChild('current');
  addPaths(scope, [
    ['status', 'Active', 'enum.Status'],
    ['other', 1],
  ]);
  return { ctx, root, scope, values };
}

test('Stage A contract: a single explicit CTX2 evaluation environment must be exported', () => {
  assert.ok(
    context2.ctx2EvalEnvironment,
    'Stage B must implement the explicit CTX2 environment; do not rely on legacy default',
  );
  assert.equal(typeof context2.ctx2EvalEnvironment.resolveVariable, 'function');
  assert.equal(typeof context2.ctx2EvalEnvironment.resolveVariableAsync, 'function');
});

test('CTX2 own child scalars use the existing scalar operator core, sync and async', async () => {
  const { root } = fixture();
  addPaths(root, [
    ['a', 3],
    ['b', 4],
    ['flag', false],
    ['n', null],
    ['blank', undefined],
  ]);
  for (const [source, expected] of [
    ['a + b', 7],
    ['a * b', 12],
    ['a < b', true],
    ['a IN [b,a]', true],
    ['flag ? a : b', 4],
    ['blank ?? b', 4],
    ['n ?? a', 3],
  ])
    await both(root, root, source, expected);
});

test('CTX2 present undefined shadows ancestor: missing differs from present undefined', async () => {
  const { root } = fixture();
  root.addChild('v', 19);
  const outer = root.addChild('outer');
  outer.addChild('v', 13);
  const inner = outer.addChild('inner');
  inner.addChild('v', undefined);
  await both(root, inner, 'v ?? 5', 5);
  await both(root, inner, 'v === null', false);
  inner.getChild('v').delete();
  await both(root, inner, 'v', 13);
});

test('CTX2 lexical ancestor search and relativeScopeOnly obey distinct rules', async () => {
  const { root } = fixture();
  root.addChild('top', 31);
  const nested = root.addChild('nested');
  nested.addChild('here', 6);
  await both(root, nested, 'top + here', 37);
  await both(root, nested, 'here', 6, { relativeScopeOnly: true });
  const diagnostic = /Expression variable not found: top/;
  assert.throws(() => evaluateSync(root, nested, 'top', { relativeScopeOnly: true }), diagnostic);
  await assert.rejects(evaluateAsync(root, nested, 'top', { relativeScopeOnly: true }), diagnostic);
});

test('CTX2 explicit root path ignores local shadowing without borrowing a raw snapshot', async () => {
  const { root } = fixture();
  root.addChild('price', 20);
  const local = root.addChild('local');
  local.addChild('price', 3);
  await both(root, local, 'price + $.price', 23);
  await both(root, local, '$.price', 20);
});

test('CTX2 live child update overrides parent own JS snapshot without mutating that snapshot', async () => {
  const { ctx, root } = fixture();
  const ownSnapshot = { detail: { amount: 1 } };
  const data = root.addChild('data', ownSnapshot);
  const detail = data.addChild('detail');
  const amount = detail.addChild('amount', 1);
  amount.setValue(9);
  assert.equal(ownSnapshot.detail.amount, 1, 'CTX2 parent own value is distinct');
  const before = ctx.getRevision();
  await both(root, root, 'data.detail.amount', 9);
  assert.equal(ctx.getRevision(), before, 'evaluation is read-only');
  assert.deepStrictEqual(ownSnapshot, { detail: { amount: 1 } });
});

test('CTX2 nested child navigation, indexed collection and dynamic member access', async () => {
  const { root } = fixture();
  const list = root.addChild('items');
  addPaths(list.addChild(0), [['code', 'A']]);
  addPaths(list.addChild(1), [['code', 'B']]);
  root.addChild('selected', 1);
  await both(root, root, 'items[0].code', 'A');
  await both(root, root, 'items[1].code', 'B');
  await both(root, root, 'items.(selected).code', 'B');
});

test('CTX2 one-node array values are atomic values, not implicit child nodes', async () => {
  const { root } = fixture();
  const ownArray = [1, 2, 3];
  root.addChild('needle', 2);
  const payload = root.addChild('payload', ownArray);
  assert.equal(payload.getChildren().length, 0);
  assert.strictEqual(payload.getValue(), ownArray);
  await both(root, root, 'needle IN payload', true);
  assert.strictEqual(evaluateSync(root, root, 'payload'), ownArray);
  assert.strictEqual(await evaluateAsync(root, root, 'payload'), ownArray);
});

test('CTX2 named ordinal and quoted numeric key select different physical nodes', async () => {
  const { root } = fixture();
  const rows = root.addChild('rows');
  rows.populate(
    [
      { Id: 'A', Amount: 7 },
      { Id: '0', Amount: 19 },
    ],
    false,
    undefined,
    'Id',
  );
  assert.equal(rows.getChild(0).getName(), 'A');
  assert.equal(rows.getChild('0').getName(), '0');
  await both(root, root, 'rows[0].Amount', 7);
  await both(root, root, 'rows["0"].Amount', 19);
});

test('CTX2 runtime aliases resolve real nodes, not legacy root shorthand', async () => {
  const { ctx, root } = enumFixture();
  const runtime = root.getChild('runtime');
  addPaths(runtime.addChild('user'), [['name', 'Ada']]);
  const entities = runtime.addChild('entities');
  addPaths(entities.addChild('Customers'), [['count', 8]]);
  assert.equal(ctx.getNode('$user.name').getValue(), 'Ada');
  assert.equal(ctx.getNode('$entities.Customers.count').getValue(), 8);
  assert.equal(ctx.getNode('$enums.Status.values.v1.value').getValue(), 1);
  await both(root, root, '$user.name', 'Ada');
  await both(root, root, '$entities.Customers.count', 8);
  await both(root, root, '$enums.Status.values.v1.value', 1);
});

test('CTX2 declared Enum Type keeps existing strict/loose and IN name/code semantics', async () => {
  const { root, scope } = enumFixture();
  for (const [expression, expected] of [
    ['status === 1', true],
    ['status == 1', true],
    ['status !== 1', false],
    ['status == "ACTIVE"', true],
    ['status IN [2,1,3]', true],
    ['other IN [status, 7]', true],
    ['status === "Unknown"', false],
    ['status === "1"', false],
  ])
    await both(root, scope, expression, expected);
});

test('CTX2 Enum catalogue edits are live and do not write or retype a Field', async () => {
  const { ctx, root, scope, values } = enumFixture();
  const status = scope.getChild('status');
  await both(root, scope, 'status === 1', true);
  values.getChild('v1').getChild('value').setValue(9);
  const before = ctx.getRevision();
  await both(root, scope, 'status === 1', false);
  await both(root, scope, 'status === 9', true);
  assert.equal(ctx.getRevision(), before);
  assert.equal(status.getType(), 'enum.Status');
});

test('CTX2 lazy evaluation never evaluates unreachable missing variables', async () => {
  const { root } = fixture();
  await both(root, root, 'true || missing', true);
  await both(root, root, 'false && missing', false);
  await both(root, root, 'true ? 42 : missing', 42);
});

test('CTX2 scope is authorized by node identity, even for absolute expressions', async () => {
  const { root } = fixture();
  root.addChild('a', 6);
  const foreign = new Ctx2().getRoot().addChild('scope', 1);
  const check = /foreign|belongs|owning|detached|deleted|scope|root/i;
  assert.throws(() => evaluateSync(root, foreign, '$.a'), check);
  await assert.rejects(evaluateAsync(root, foreign, '$.a'), check);
  const local = root.addChild('local');
  local.delete();
  assert.throws(() => evaluateSync(root, local, '$.a'), check);
  await assert.rejects(evaluateAsync(root, local, '$.a'), check);
});

test('CTX2 unknown-variable diagnostics and nonmutating reads preserve CTX2 revision', async () => {
  const { ctx, root } = fixture();
  addPaths(root, [
    ['a', 2],
    ['b', 3],
  ]);
  const changes = [];
  const off = ctx.subscribe((event) => changes.push(event));
  const before = ctx.getRevision();
  try {
    await both(root, root, 'a + b', 5);
    const missing = /Expression variable not found: missing/;
    assert.throws(() => evaluateSync(root, root, 'missing + 1'), missing);
    await assert.rejects(evaluateAsync(root, root, 'missing + 1'), missing);
    assert.equal(ctx.getRevision(), before, 'read-only evaluation must not publish');
    assert.equal(changes.length, 0, 'read-only evaluation must not send events');
  } finally {
    off();
  }
});

test('CTX2 asynchronous driver independently reads a live child without relying on sync', async () => {
  const { root } = fixture();
  addPaths(root, [
    ['a', 10],
    ['b', 3],
  ]);
  assert.equal(await evaluateAsync(root, root, 'a - b'), 7);
});

test('CTX2 asynchronous driver independently prepares typed Enum operands', async () => {
  const { root, scope } = enumFixture();
  assert.equal(await evaluateAsync(root, scope, 'status === 1'), true);
});

test('ordinary record evaluator remains explicit and unaffected by CTX2 tests', async () => {
  const record = { a: 3, b: 4 };
  const options = { environment: recordEvalEnvironment };
  assert.equal(evaluateExpression('a+b', record, record, caller, options), 7);
  assert.equal(
    await evaluateExpressionAsync(
      'a+b',
      {
        owner: 'record-regression',
        root: record,
        scope: record,
        capabilities: [],
      },
      caller,
      options,
    ),
    7,
  );
  assert.strictEqual(compileExpression('a+b'), compileExpression('a+b'));
});
