/** AST/dependency-based native Entry calculation admission; immutable metadata restored after each probe. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { allSysBOMetadata } from '@manatos/shared/modern';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
const ID = '123e4567-e89b-42d3-a456-426614174000';
const create = () =>
  new Ctx2UiRoot({ clientKind: 'generic-calculations', clientVersion: '1', runtimeMode: 'test' });
const tick = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
};
async function loaded(page) {
  for (let i = 0; i < 70 && page.content.level.state.entry.loading; i++) await tick();
  assert.equal(
    page.content.level.state.entry.loading,
    false,
    page.content.level.state.entry.error ?? '',
  );
}
const license = () => ({
  id: ID,
  name: 'Licensed',
  validFrom: '2026-01-01',
  validUntil: '2027-01-01',
  validityDuration: { years: 1, months: 0, days: 0 },
  status: 'Active',
  quantity: 1,
  __surfaceCapabilities: { update: true },
});
const port = (row) => ({
  async request(q) {
    if (q.kind === 'sysbo.entry') return row;
    if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
    throw Error('Unexpected request ' + q.kind);
  },
});

// Metadata declarations are static in production. The temporary equivalent edit
// proves admission is based on the expression graph, not an expression copy.
test('License reciprocal metadata can be reformatted without losing active calculations or ordinary editing', async () => {
  const metadata = allSysBOMetadata['sys-licenses'].fieldDefinition;
  const duration = metadata.validityDuration.calculation,
    until = metadata.validUntil.calculation;
  const originalDuration = duration.expression,
    originalUntil = until.expression;
  let root;
  let page;
  try {
    duration.expression =
      'validUntil == null || validFrom == null ? null : CalendarDurationBetween(validFrom, validUntil)';
    until.expression =
      'validityDuration == null || validFrom == null ? null : CalendarAddDuration(validFrom, validityDuration)';
    root = create();
    page = new Ctx2UiEntryPageRuntime(root, 'sys-licenses', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: port(license()),
    });
    await loaded(page);
    assert.equal(page.content.level.state.fields.validUntil.editable, true);
    const dur = page.records.field('current', 'validityDuration');
    const end = page.records.field('current', 'validUntil');
    const from = page.records.field('current', 'validFrom');
    await page.content.setField('validUntil', '2026-07-01');
    await tick();
    assert.equal(end.getValue(), '2026-07-01');
    assert.deepEqual(dur.snapshotValue(), { years: 0, months: 6, days: 0 });
    from.setValue('2026-02-01');
    await tick();
    assert.equal(end.getValue(), '2026-07-01');
    assert.deepEqual(dur.snapshotValue(), { years: 0, months: 5, days: 0 });
    assert.equal(page.content.level.state.entry.error, null);
    assert.equal(page.content.level.state.entry.calcsPending, false);
  } finally {
    page?.dispose();
    root?.dispose();
    duration.expression = originalDuration;
    until.expression = originalUntil;
  }
});

test('Calculated Field may depend on another calculated Field through a function argument', async () => {
  const fields = allSysBOMetadata['sys-users'].fieldDefinition;
  const status = fields.emailVerificationStatus.calculation;
  const original = status.expression;
  let root;
  let page;
  try {
    status.expression =
      "Concatenate([fullName, emailVerified ? 'Verified' : 'Not verified'], ' / ')";
    root = create();
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: port({
        id: ID,
        name: 'U',
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'a@example.com',
        emailVerified: true,
        hasPassword: true,
        __surfaceCapabilities: { update: true },
      }),
    });
    await loaded(page);
    assert.equal(page.content.level.state.fields.firstName.editable, true);
    await page.content.setField('firstName', 'Grace');
    await tick();
    assert.equal(page.records.field('current', 'fullName').getValue(), 'Grace Lovelace');
    assert.equal(
      page.records.field('current', 'emailVerificationStatus').getValue(),
      'Grace Lovelace / Verified',
    );
    assert.equal(page.content.level.state.entry.error, null);
    assert.equal(page.content.level.state.entry.blocked, false);
    assert.equal(page.content.level.state.entry.calcsPending, false);
  } finally {
    page?.dispose();
    root?.dispose();
    status.expression = original;
  }
});

test('Delegated Principal root calculation is admitted by capability, not hard-coded formula text', async () => {
  const def = allSysBOMetadata['sys-principals'].fieldDefinition.rootId.calculation;
  const original = def.expression;
  const calls = [];
  let root;
  let page;
  try {
    def.expression =
      "(parentId == null) ? null : TraverseEntity(parentId, 'sys-principals', 'parentId', 'id')";
    root = create();
    page = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry')
            return {
              id: ID,
              name: 'Person',
              firstName: 'A',
              lastName: 'B',
              principalType: 'Person',
              parentId: 'p1',
              rootId: 'root-p1',
              __surfaceCapabilities: { update: true },
            };
          if (q.kind === 'sysbo.expression-function') {
            assert.equal(q.functionName, 'TraverseEntity');
            calls.push(q.args[0]);
            return { value: 'root-' + q.args[0] };
          }
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          throw Error('Unexpected request ' + q.kind);
        },
      },
    });
    await loaded(page);
    page.records.writeCurrent('parentId', 'p2');
    await tick();
    assert.equal(page.records.field('current', 'rootId').getValue(), 'root-p2');
    assert.ok(calls.includes('p2'));
    assert.equal(page.content.level.state.entry.error, null);
    assert.equal(page.content.level.state.entry.calcsPending, false);
  } finally {
    page?.dispose();
    root?.dispose();
    def.expression = original;
  }
});

test('R2 effective Field metadata completes evaluation facts but never record values', async () => {
  const { entryEvaluationScope, deriveEntryFieldState } =
    await import('../../dist/components/entry/EntryEditState.js');
  const { uiEntryProjectRecord } = await import('../../dist/components/entry/EntryMetadata.js');
  const { evaluateExpressionScoped, recordEvalEnvironment } =
    await import('@manatos/shared/modern');
  const schema = allSysBOMetadata['sys-users'].fieldDefinition;
  const record = Object.freeze({
    firstName: '',
    emailVerified: false,
    lastName: undefined,
    passwordHash: 'secret',
    synthetic: 0,
  });
  const scope = entryEvaluationScope(record, 'edit', { update: true }, {}, schema);
  assert.equal(scope.principalId, null);
  assert.equal(scope.fields.principalId.value, null);
  assert.equal(scope.firstName, '');
  assert.equal(scope.emailVerified, false);
  assert.equal(scope.synthetic, 0);
  assert.equal(scope.lastName, undefined);
  assert.equal(Object.hasOwn(scope, 'lastName'), true);
  assert.equal(Object.hasOwn(scope, 'passwordHash'), false);
  assert.equal(Object.hasOwn(scope.fields, 'passwordHash'), false);
  assert.equal(Object.hasOwn(scope, 'misspelled'), false);
  const evaluate = (source) =>
    evaluateExpressionScoped(
      source,
      scope,
      scope,
      { source: 'renderer', purpose: 'R2 scope contract' },
      { environment: recordEvalEnvironment, relativeScopeOnly: true },
    );
  assert.equal(evaluate('principalId == null && fields.principalId.value == null'), true);
  assert.throws(() => evaluate('misspelled == null'), /variable not found/i);
  assert.throws(() => evaluate('passwordHash == null'), /variable not found/i);
  assert.equal(Object.hasOwn(record, 'principalId'), false);
  assert.equal(record.passwordHash, 'secret');
  const missingRequired = deriveEntryFieldState('sys-principals', {}, {}, 'create', {
    create: true,
  });
  assert.equal(missingRequired.fields.principalType.valid, false);

  const principal = Object.freeze({
    principalType: 'Person',
    firstName: 'Spiros',
    lastName: 'Manatos',
  });
  const projected = await uiEntryProjectRecord('sys-principals', principal, undefined, {
    strict: true,
  });
  assert.equal(projected.rootId, null);
  assert.equal(projected.name, 'Spiros Manatos');
  assert.equal(Object.hasOwn(projected, 'parentId'), false);
  assert.equal(Object.hasOwn(principal, 'rootId'), false);

  const calculation = allSysBOMetadata['sys-principals'].fieldDefinition.rootId.calculation;
  const expression = calculation.expression;
  try {
    calculation.expression = 'fields.parentId.value';
    const projectedViaField = await uiEntryProjectRecord('sys-principals', principal, undefined, {
      strict: true,
      selectedTargets: ['rootId'],
    });
    assert.equal(projectedViaField.rootId, null);
    assert.equal(Object.hasOwn(projectedViaField, 'parentId'), false);
    calculation.expression = 'misspelledParentId';
    await assert.rejects(
      uiEntryProjectRecord('sys-principals', principal, undefined, {
        strict: true,
        selectedTargets: ['rootId'],
      }),
      /Unknown calculated Field input/,
    );
  } finally {
    calculation.expression = expression;
  }
});
