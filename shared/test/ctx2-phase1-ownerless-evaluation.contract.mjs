/** Phase 1: detached record work is explicitly evaluated, never given a fake CTX2 root. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateExpression,
  evaluateExpressionAsync,
  recordEvalEnvironment,
  implicitCtxEvalEnvironment,
  canonicalEnumItems,
  normalizeMetadataFieldValues,
  prepareSysBOCreateDefaults,
} from '../dist/index.js';
import { sysBOLicensesMetadata } from '../dist/metadata/bo/manatos/licensing/bo-licenses.js';
import { sysBOEmailAddressesMetadata } from '../dist/metadata/bo/manatos/contacts/bo-email-addresses.js';

const caller = { source: 'test', purpose: 'phase1 ownerless evaluator behavior' };
const legacy = (expression, root, scope, options = {}) =>
  evaluateExpression(expression, root, scope, caller, {
    ...options,
    environment: implicitCtxEvalEnvironment,
  });
const record = (expression, root, scope, options = {}) =>
  evaluateExpression(expression, root, scope, caller, {
    ...options,
    environment: recordEvalEnvironment,
  });

test('canonical enum calculations preserve original trait semantics without an owned CTX', () => {
  const items = canonicalEnumItems('SysBOPrincipalType');
  assert.ok(items.length >= 4);
  for (const item of items) {
    assert.equal(item.canBeOrganizationRoot, item.isContainer);
    assert.equal(item.canStandAloneOrganization, !item.isContainer);
  }
});

test('detached record evaluation matches old behavior for missing, shadowed and Field values', () => {
  const variants = [
    ['EmailAddress(value)', { value: '  USER@EXAMPLE.COM ' }, { value: '  USER@EXAMPLE.COM ' }],
    ['isContainer', { isContainer: true }, { isContainer: true }],
    ['!isContainer', { isContainer: false }, { isContainer: false }],
    [
      'fields.nickname.options.edit',
      { fields: { nickname: { options: { edit: true } } } },
      { fields: { nickname: { options: { edit: true } } } },
    ],
    [
      'actual ?? backup',
      { actual: null, backup: 'fallback' },
      { actual: null, backup: 'fallback' },
    ],
    ['value', { value: undefined, missing: 'x' }, { value: undefined, missing: 'x' }],
    ['missing', { value: 2 }, { value: 2 }],
    ['role.value', { role: { value: 'Guest' } }, { role: { value: 'Guest' } }],
  ];
  for (const [expression, root, scope] of variants) {
    const read = (evaluate) => {
      try {
        return { ok: true, value: evaluate(expression, root, scope) };
      } catch (e) {
        return { ok: false, name: e.name, message: e.message };
      }
    };
    assert.deepEqual(read(record), read(legacy), expression);
  }
});

test('create-default ownerless synthetic root remains read-only and does not allocate a CTX2 node', () => {
  const input = { quantity: 7, validFrom: '2024-01-01' };
  const copy = JSON.stringify(input);
  const draft = prepareSysBOCreateDefaults(sysBOLicensesMetadata, input);
  assert.equal(JSON.stringify(input), copy);
  assert.equal(draft.quantity, 7);
  assert.equal(draft.validFrom, '2024-01-01');
  assert.equal(draft.enabled, true);
  assert.equal(draft.status, 'Active');
  const root = { enums: { SomeEnum: { values: { active: { value: 'yes' } } } } };
  const scope = { status: 'active' };
  for (const expr of ['enums.SomeEnum.values.active.value', 'status', 'missing']) {
    const read = (fn) => {
      try {
        return { value: fn(expr, root, scope) };
      } catch (e) {
        return { error: e.message };
      }
    };
    assert.deepEqual(read(legacy), read(record), expr);
  }
});

test('metadata normalization and failures use the original canonical implementation', () => {
  const result = normalizeMetadataFieldValues(sysBOEmailAddressesMetadata, {
    address: '  USER@EXAMPLE.COM ',
  });
  assert.equal(result.address, 'user@example.com');
  assert.equal(
    record(
      'EmailAddress(value)',
      { value: '  USER@EXAMPLE.COM ' },
      { value: '  USER@EXAMPLE.COM ' },
    ),
    'user@example.com',
  );
});

test('async ownerless lexical calculations preserve sync/async and error parity', async () => {
  const scope = { fields: { quantity: 3 }, mode: 'create' };
  const expressions = ['fields.quantity + 1', "mode === 'create'", 'missing'];
  for (const expression of expressions) {
    const old = () =>
      evaluateExpressionAsync(
        expression,
        { owner: 'test', root: scope, scope, capabilities: ['pure'] },
        caller,
        { relativeScopeOnly: true, environment: implicitCtxEvalEnvironment },
      );
    const next = () =>
      evaluateExpressionAsync(
        expression,
        { owner: 'test', root: scope, scope, capabilities: ['pure'] },
        caller,
        { relativeScopeOnly: true, environment: recordEvalEnvironment },
      );
    const settle = (fn) =>
      fn().then(
        (value) => ({ ok: true, value }),
        (error) => ({ ok: false, name: error.name, message: error.message }),
      );
    assert.deepEqual(await settle(next), await settle(old), expression);
  }
});
