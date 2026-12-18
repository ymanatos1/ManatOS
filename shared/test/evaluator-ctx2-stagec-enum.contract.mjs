/** Stage C permanent CTX2-native Enum integration contracts. The existing
 * 3,549 independently expected Enum oracle cases are retained and Stage D
 * reuses those SAME fixtures and expectations with live CTX2. These tests concentrate on native Type
 * provenance, live structural catalogue semantics, and no CTX2 side effects. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2, ctx2EvalEnvironment } from '../dist/context2/index.js';
import {
  evaluateExpression,
  evaluateExpressionAsync,
  recordEvalEnvironment,
} from '../dist/index.js';

const caller = { source: 'test', purpose: 'Stage C live typed Enum audit' };
const options = { environment: ctx2EvalEnvironment };
function run(root, scope, expression, extra = {}) {
  return evaluateExpression(expression, root, scope, caller, { ...options, ...extra });
}
function runAsync(root, scope, expression, extra = {}) {
  return evaluateExpressionAsync(
    expression,
    {
      root,
      scope,
      owner: 'stage-c-enum',
      capabilities: [],
    },
    caller,
    { ...options, ...extra },
  );
}
async function pair(root, scope, expression, expected) {
  assert.equal(run(root, scope, expression), expected, `sync ${expression}`);
  assert.equal(await runAsync(root, scope, expression), expected, `async ${expression}`);
}
function member(parent, name, value, type = null) {
  return parent.addChild(name, value, type);
}
function register(values, key, name, code) {
  const entry = values.addChild(key);
  member(entry, 'name', name);
  member(entry, 'value', code);
  return entry;
}
function fixture() {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const enums = root.addChild('runtime').addChild('enums');
  const status = enums.addChild('Status').addChild('values');
  register(status, 'one', 'Active', 1);
  register(status, 'two', 'Inactive', 2);
  register(status, 'three', 'Paused', 3);
  const scope = root.addChild('data').addChild('current');
  const field = member(scope, 'status', 'Active', 'enum.Status');
  member(scope, 'other', 1);
  return { ctx, root, scope, status, field, enums };
}

test('Stage C: native Type matches names and numeric codes, strict and loose, in BOTH drivers', async () => {
  const { root, scope } = fixture();
  for (const [source, result] of [
    ['status === 1', true],
    ['status == 1', true],
    ['status !== 1', false],
    ['status != 1', false],
    ['status === 2', false],
    ['status !== 2', true],
    ['status === "ACTIVE"', true],
    ['status == "active"', true],
    ['status !== "inactive"', true],
    ['1 === status', true],
    ['other IN [status]', true],
    ['status IN [2, 1, 3]', true],
    ['status IN [2, 3]', false],
    ['status IN ["active", 3]', true],
  ])
    await pair(root, scope, source, result);
});

test('Stage C: no numeric-string, null, undefined, Boolean, or object loose coercion', async () => {
  const { root, scope, field } = fixture();
  for (const value of ['1', null, undefined, false]) {
    field.setValue(value);
    await pair(root, scope, 'status == 1', false);
    await pair(root, scope, 'status === 1', false);
    await pair(root, scope, 'status != 1', true);
  }
  // Structured operands are invalid for the existing scalar-equality core;
  // do not redefine its error contract as a false comparison.
  field.setValue({ value: 1 });
  assert.throws(() => run(root, scope, 'status === 1'), /does not support arrays\/objects/);
  await assert.rejects(runAsync(root, scope, 'status === 1'), /does not support arrays\/objects/);
  field.setValue('1');
  await pair(root, scope, 'status == "1"', true);
  await pair(root, scope, 'status IN [1,2,3]', false);
});

test('Stage C: duplicate registered names/codes are pair-matched, not canonicalized', async () => {
  const { root, scope, status } = fixture();
  register(status, 'four', 'ACTIVE', 19);
  register(status, 'five', 'Alternative', 1);
  await pair(root, scope, 'status === 1', true);
  await pair(root, scope, 'status === 19', true);
  await pair(root, scope, 'status === 2', false);
  await pair(root, scope, 'status === "active"', true);
  await pair(root, scope, 'status === "Alternative"', false);
  const entry = status.getChild('one');
  entry.getChild('value').setValue(77);
  await pair(root, scope, 'status === 1', false);
  await pair(root, scope, 'status === 77', true);
  await pair(root, scope, 'status === 19', true);
});

test('Stage C: only the actually selected conditional/nullish branch carries its Type', async () => {
  const { root, scope, field } = fixture();
  member(scope, 'untypedName', 'Active');
  await pair(root, scope, '(true ? status : untypedName) === 1', true);
  await pair(root, scope, '(false ? status : untypedName) === 1', false);
  await pair(root, scope, '(status ?? untypedName) === 1', true);
  field.setValue(null);
  await pair(root, scope, '(status ?? untypedName) === 1', false);
});

test('Stage C: missing registered name falls back to the live entry key', async () => {
  const { root, scope, status, field } = fixture();
  const keyEntry = status.addChild('Queued');
  member(keyEntry, 'value', 42);
  field.setValue('queued');
  await pair(root, scope, 'status === 42', true);
  await pair(root, scope, 'status === 43', false);
});

test('Stage C: declared Type on LEFT takes precedence if both sides are typed differently', async () => {
  const { root, scope, enums } = fixture();
  const otherValues = enums.addChild('Alternate').addChild('values');
  register(otherValues, 'entry', 'Active', 9);
  const candidate = member(scope, 'candidate', 9, 'enum.Alternate');
  const status = scope.getChild('status');
  status.setValue('Active');
  // Status maps Active -> 1; Alternate maps Active -> 9.
  // Both sides named Type: left Type is authoritative per comparison.
  await pair(root, scope, 'status === candidate', false);
  await pair(root, scope, 'candidate === status', true);
  candidate.setValue('Active');
  status.setValue(1);
  await pair(root, scope, 'status === candidate', true);
  await pair(root, scope, 'candidate === status', false);
});

test('Stage C: live named-ordinal provenance uses the actual physical child Type', async () => {
  const { root, scope } = fixture();
  const rows = root.addChild('rows');
  rows.populate([{ Id: 'A' }, { Id: 'B' }], false, undefined, 'Id');
  member(rows.getChild('A'), 'status', 'Active', 'enum.Status');
  member(rows.getChild('B'), 'status', 'Inactive', 'enum.Status');
  await pair(root, scope, 'rows[0].status === 1', true);
  await pair(root, scope, 'rows[1].status === 2', true);
  await pair(root, scope, 'rows[0].status === 2', false);
  await pair(root, scope, 'rows["A"].status === 1', true);
});

test('Stage C: missing catalogue cannot trigger legacy root fallback or JS loose coercion', async () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const scope = root.addChild('data');
  member(scope, 'status', 'Active', 'enum.Status');
  member(scope, 'numeric', 1);
  root.addChild('enums', { Status: { values: { one: { name: 'Active', value: 1 } } } });
  await pair(root, scope, 'status == numeric', false);
  await pair(root, scope, 'status === numeric', false);
  await pair(root, scope, 'status === "ACTIVE"', true);
  member(root.addChild('runtime'), 'enums', {
    Status: { values: { one: { name: 'Active', value: 1 } } },
  });
  await pair(root, scope, 'status === numeric', false);
});

test('Stage C: native structural catalogue updates are live without editing declared Type', async () => {
  const { ctx, root, scope, status, field } = fixture();
  const changes = [];
  const stop = ctx.subscribe((event) => changes.push(event));
  try {
    await pair(root, scope, 'status === 1', true);
    // Deliberately retain an obsolete raw own-value snapshot. Live structural
    // child metadata must override that independent own JS value.
    status.setValue({ one: { name: 'Active', value: 1 } });
    status.getChild('one').getChild('value').setValue(8);
    const before = ctx.getRevision();
    const beforeCount = changes.length;
    await pair(root, scope, 'status === 1', false);
    await pair(root, scope, 'status === 8', true);
    await pair(root, scope, 'status IN [1, 8]', true);
    assert.equal(field.getType(), 'enum.Status');
    assert.equal(ctx.getRevision(), before);
    assert.equal(changes.length, beforeCount);
  } finally {
    stop();
  }
});

test('Stage C: a foreign provenance cannot borrow this root declaration', () => {
  const { root, scope } = fixture();
  const foreignRoot = new Ctx2().getRoot();
  const foreign = member(foreignRoot, 'status', 'Active', 'enum.Status');
  const request = {
    operation: '===',
    intent: { kind: 'equality' },
    root,
    scope,
    operands: [
      {
        value: foreign.getValue(),
        provenance: {
          kind: 'member',
          owner: foreignRoot,
          member: 'status',
          physicalRootPath: ['status'],
        },
      },
      { value: 1 },
    ],
  };
  assert.equal(ctx2EvalEnvironment.prepareOperands(request), null);
  assert.throws(
    () => ctx2EvalEnvironment.prepareOperands({ ...request, scope: foreignRoot }),
    /foreign|scope|tree/i,
  );
});

test('Stage C: record evaluator retains original ordinary JS equality semantics', async () => {
  const record = { status: '1', number: 1 };
  const ordinary = { environment: recordEvalEnvironment };
  assert.equal(evaluateExpression('status == number', record, record, caller, ordinary), true);
  assert.equal(
    await evaluateExpressionAsync(
      'status == number',
      {
        root: record,
        scope: record,
        owner: 'record-regression',
        capabilities: [],
      },
      caller,
      ordinary,
    ),
    true,
  );
});
