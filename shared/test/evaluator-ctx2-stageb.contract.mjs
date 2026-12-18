/** Stage B's permanent live-CTX2 boundary regressions. No legacy CTX objects. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2, ctx2EvalEnvironment } from '../dist/context2/index.js';
import { evaluateExpression, evaluateExpressionAsync } from '../dist/index.js';

const caller = { source: 'ctx2-stageb-regression' };
const sync = (root, scope, expression, extra = {}) =>
  evaluateExpression(expression, root, scope, caller, {
    environment: ctx2EvalEnvironment,
    ...extra,
  });
const asyncEval = (root, scope, expression, extra = {}) =>
  evaluateExpressionAsync(
    expression,
    { owner: 'ctx2-stageb', root, scope, capabilities: [] },
    caller,
    { environment: ctx2EvalEnvironment, ...extra },
  );
async function both(root, scope, expression, expected, extra) {
  assert.deepStrictEqual(sync(root, scope, expression, extra), expected, `sync ${expression}`);
  assert.deepStrictEqual(
    await asyncEval(root, scope, expression, extra),
    expected,
    `async ${expression}`,
  );
}
async function rejectsBoth(root, scope, expression, expected, extra) {
  assert.throws(() => sync(root, scope, expression, extra), expected);
  await assert.rejects(asyncEval(root, scope, expression, extra), expected);
}

test('B: no fallback from missing structural child into a stale own record snapshot', async () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot();
  const parent = root.addChild('parent', { stale: { Amount: 17 } });
  const before = ctx.getRevision();
  await rejectsBoth(root, root, 'parent.stale.Amount', /variable not found: parent.stale.Amount/);
  assert.equal(ctx.getRevision(), before);
  const child = parent.addChild('stale');
  child.addChild('Amount', 23);
  await both(root, root, 'parent.stale.Amount', 23);
  child.getChild('Amount').setValue(31);
  await both(root, root, 'parent.stale.Amount', 31);
  assert.equal(parent.getValue().stale.Amount, 17);
});

test('B: atomic array and object values remain exact reference identity', async () => {
  const root = new Ctx2().getRoot();
  const object = { a: 1 },
    array = [1, 2];
  root.addChild('object', object);
  root.addChild('array', array);
  assert.strictEqual(sync(root, root, 'object'), object);
  assert.strictEqual(await asyncEval(root, root, 'object'), object);
  assert.strictEqual(sync(root, root, 'array'), array);
  assert.strictEqual(await asyncEval(root, root, 'array'), array);
  await rejectsBoth(root, root, 'object.a', /variable not found/);
  await rejectsBoth(root, root, 'array[0]', /variable not found/);
});

test('B: missing optional first member and existing structural parent are distinct', async () => {
  const root = new Ctx2().getRoot();
  await both(root, root, 'Absent?.child', null);
  const parent = root.addChild('Here');
  parent.addChild('child', 8);
  await both(root, root, 'Here?.child', 8);
  await rejectsBoth(root, root, 'Here.missing', /variable not found/);
  await both(root, root, 'Here.missing?.other', null);
});

test('B: CTX2 root aliases honor optional path spelling and exact root meaning', async () => {
  const root = new Ctx2().getRoot();
  const runtime = root.addChild('runtime');
  runtime.addChild('user').addChild('name', 'live');
  root.addChild('user').addChild('name', 'wrong-legacy-route');
  await both(root, root, '$user.name', 'live');
  await both(root, root, '$user?.name', 'live');
  await both(root, root, '$entities?.name', null);
  const system = root.addChild('system');
  system.addChild('ready', true);
  await both(root, root, '$system.ready', true);
  await both(root, root, '$.user.name', 'wrong-legacy-route');
});

test('B: optional null user leaf short-circuits, but live structural children still win', async () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const user = root.addChild('runtime').addChild('user', null);
  const before = ctx.getRevision();
  await both(root, root, '$user?.permissions.userRole', null);
  await both(root, root, '$user?.permissions.userRole !== null', false);
  await rejectsBoth(root, root, '$user.permissions.userRole', /variable not found/);
  assert.equal(ctx.getRevision(), before, 'evaluation never writes to CTX2');

  user.addChild('permissions').addChild('userRole', 'Admin');
  await both(root, root, '$user?.permissions.userRole', 'Admin');
  await both(root, root, '$user?.permissions.userRole === "Admin"', true);
  assert.equal(
    user.getValue(),
    null,
    'physical descendants must win over independent null own value',
  );
});

test('B: async optional user read detects a new child rather than returning stale null', async () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const user = root.addChild('runtime').addChild('user', null);
  const pending = asyncEval(root, root, '$user?.permissions.userRole');
  user.addChild('permissions').addChild('userRole', 'Admin');
  await assert.rejects(pending, /structural|read value|changed|rebound/i);
  await both(root, root, '$user?.permissions.userRole', 'Admin');
});

test('B: present undefined shadows ancestors and deleted/replaced child reads are live', async () => {
  const root = new Ctx2().getRoot();
  root.addChild('answer', 18);
  const scope = root.addChild('scope');
  const local = scope.addChild('answer', undefined);
  await both(root, scope, 'answer ?? 3', 3);
  await rejectsBoth(root, scope, 'answer.missing', /variable not found/);
  local.delete();
  await both(root, scope, 'answer', 18);
  const replacement = scope.addChild('answer', 27);
  await both(root, scope, 'answer', 27);
  replacement.setValue(38);
  await both(root, scope, 'answer', 38);
});

test('B: literal-only and lazy paths still enforce CTX2 ownership', async () => {
  const root = new Ctx2().getRoot();
  const foreign = new Ctx2().getRoot();
  await rejectsBoth(root, foreign, '1 + 2', /foreign|scope|owning|detached/);
  await rejectsBoth(root, foreign, 'true || unreachable', /foreign|scope|owning|detached/);
  await rejectsBoth(root.getChild('missing'), root, '1 + 2', /CTX2 evaluation requires/);
  await both(root, root, '1 + 2', 3);
});

test('B: provenance retains author ordinal and actual physical named child identity', () => {
  const root = new Ctx2().getRoot();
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
  // Resolve using the same compiled AST the evaluator receives; no duplicate parser.
  const ordinal = ctx2EvalEnvironment.resolveVariable(
    { kind: 'variable', path: 'rows[0].Amount', members: ['rows', 0, 'Amount'], absolute: false },
    root,
    root,
    {},
  );
  const stringKey = ctx2EvalEnvironment.resolveVariable(
    {
      kind: 'variable',
      path: 'rows["0"].Amount',
      members: ['rows', '0', 'Amount'],
      absolute: false,
    },
    root,
    root,
    {},
  );
  assert.deepEqual(ordinal.rootPath, ['rows', 0, 'Amount']);
  assert.deepEqual(ordinal.physicalRootPath, ['rows', 'A', 'Amount']);
  assert.deepEqual(stringKey.physicalRootPath, ['rows', '0', 'Amount']);
  assert.strictEqual(ordinal.owner, rows.getChild('A'));
  assert.strictEqual(stringKey.owner, rows.getChild('0'));
  assert.notStrictEqual(ordinal.value, stringKey.value);
});

test('B: async dynamic resolution refuses a scope deleted during an awaited key', async () => {
  const root = new Ctx2().getRoot();
  root.addChild('rows').addChild('A').addChild('Amount', 11);
  const scope = root.addChild('scope');
  const variable = {
    kind: 'variable',
    path: 'rows.(dynamic).Amount',
    members: [
      'rows',
      { kind: 'dynamic-path', source: 'dynamic', expression: { kind: 'literal', value: 1 } },
      'Amount',
    ],
    absolute: false,
  };
  await assert.rejects(
    ctx2EvalEnvironment.resolveVariableAsync(variable, root, scope, {
      evaluateDynamicPath: async () => {
        scope.delete();
        return 'A';
      },
    }),
    /foreign|detached|deleted|scope/,
  );
});

test('B: dynamic path errors, detached scopes and read-only contract in both drivers', async () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot();
  const rows = root.addChild('rows');
  rows.addChild('A').addChild('Amount', 5);
  root.addChild('key', 'A');
  root.addChild('invalidKey', null);
  const events = [],
    off = ctx.subscribe((event) => events.push(event));
  const before = ctx.getRevision();
  try {
    await both(root, root, 'rows.(key).Amount', 5);
    await rejectsBoth(root, root, 'rows.(invalidKey).Amount', /Dynamic CTX path segment/);
    const foreign = new Ctx2().getRoot();
    await rejectsBoth(root, foreign, '$.key', /foreign|scope|owning|detached/);
    const deleted = root.addChild('temporary');
    deleted.delete();
    const afterDelete = ctx.getRevision(),
      eventsAfterDelete = events.length;
    await rejectsBoth(root, deleted, '$.key', /foreign|scope|owning|detached|deleted/);
    assert.equal(ctx.getRevision(), afterDelete);
    assert.equal(events.length, eventsAfterDelete);
  } finally {
    off();
  }
  assert.ok(ctx.getRevision() >= before);
});
