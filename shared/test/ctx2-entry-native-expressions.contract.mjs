/** Calculated Field helper: actual CTX2 node inputs, not name-based policy exceptions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Ctx2,
  Ctx2Host,
  createCtx2EntryFields,
  mountCtx2EntryCalculatedFields,
  analyzeCtx2ExpressionDependencies,
} from '../dist/context2/index.js';
import { sysBOUsersMetadata } from '../dist/metadata/bo/manatos/auth/bo-users.js';

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
};
function fixture(
  expression,
  values = { firstName: 'Jane', hasPassword: true, role: 'User', localPasswordStatus: undefined },
) {
  const metadata = {
    fieldDefinition: {
      ...sysBOUsersMetadata.fieldDefinition,
      localPasswordStatus: {
        ...sysBOUsersMetadata.fieldDefinition.localPasswordStatus,
        calculation: { expression },
      },
    },
  };
  const context = new Ctx2(),
    host = new Ctx2Host(context);
  host.initializeUiRoot({ clientKind: 'test', clientVersion: '1' });
  const level = host.createUiLevel({ host: 'page', kind: 'entry' });
  const { original, current } = createCtx2EntryFields(context, level, metadata, {
    original: {},
    current: values,
  });
  return {
    context,
    level,
    current,
    original,
    metadata,
    state: level.getChild('state'),
    output: current.getChild('localPasswordStatus'),
  };
}

test('qualified native UI state mode/permissions change calculated output without a fabricated Entry policy scope', async () => {
  const t = fixture(
    "#state.mode === 'create' && #state.permissions.update === true ? 'allowed' : 'blocked'",
  );
  const mode = t.state.addChild('mode', 'edit', 'string', 'policy');
  const permissions = t.state.addChild('permissions');
  const update = permissions.addChild('update', false, 'boolean', 'policy');
  const bound = mountCtx2EntryCalculatedFields(t.context, t.level, t.metadata, [
    'localPasswordStatus',
  ]);
  assert.equal(t.output.getValue(), undefined, 'observer does not secretly evaluate upon mount');
  mode.setValue('create');
  await flush();
  assert.equal(t.output.getValue(), 'blocked');
  update.setValue(true);
  await flush();
  assert.equal(t.output.getValue(), 'allowed');
  mode.setValue('edit');
  await flush();
  assert.equal(t.output.getValue(), 'blocked');
  assert.equal(t.current.getValue(), undefined, 'no raw-record mirror created');
  assert.equal(bound.getErrors().size, 0);
  bound.dispose();
});

test('real sys-users localPasswordStatus bare mode works only when a native lexical mode node is explicitly supplied', async () => {
  const t = fixture(sysBOUsersMetadata.fieldDefinition.localPasswordStatus.calculation.expression);
  const bound = mountCtx2EntryCalculatedFields(t.context, t.level, sysBOUsersMetadata, [
    'localPasswordStatus',
  ]);
  // Bare 'mode' is NOT synthesized from Entry policy, nor resolved from sibling state.
  const plan = analyzeCtx2ExpressionDependencies(
    t.context,
    t.output,
    sysBOUsersMetadata.fieldDefinition.localPasswordStatus.calculation.expression,
    { scope: t.current, relativeScopeOnly: true },
  );
  assert.ok(plan.diagnostics.some((d) => d.variable === 'mode'));
  const mode = t.current.addChild('mode', 'edit', 'string', 'policy');
  await flush();
  assert.equal(t.output.getValue(), 'Configured');
  mode.setValue('create');
  await flush();
  assert.equal(t.output.getValue(), 'Not configured');
  mode.setValue('edit');
  await flush();
  assert.equal(t.output.getValue(), 'Configured');
  assert.equal(bound.getErrors().size, 0);
  bound.dispose();
});

test('real Enum-option and fields descendants are tracked by native identity, not rejected by spelling', async () => {
  const t = fixture(
    "role.option === 'Admin' && fields.role.options.edit === true ? 'allowed' : 'blocked'",
  );
  const role = t.current.getChild('role');
  const option = role.addChild('option', 'Guest', 'string', 'policy');
  const fields = t.current.addChild('fields');
  const edit = fields
    .addChild('role')
    .addChild('options')
    .addChild('edit', false, 'boolean', 'policy');
  const bound = mountCtx2EntryCalculatedFields(t.context, t.level, t.metadata, [
    'localPasswordStatus',
  ]);
  option.setValue('Admin');
  await flush();
  assert.equal(t.output.getValue(), 'blocked');
  edit.setValue(true);
  await flush();
  assert.equal(t.output.getValue(), 'allowed');
  option.setValue('Guest');
  await flush();
  assert.equal(t.output.getValue(), 'blocked');
  assert.equal(bound.getErrors().size, 0);
  bound.dispose();
});

test('unknown first lexical name is not whitelisted; native missing-node watchers rebind as nodes are created', async () => {
  const t = fixture("external.flag === true ? 'yes' : 'no'");
  const bound = mountCtx2EntryCalculatedFields(t.context, t.level, t.metadata, [
    'localPasswordStatus',
  ]);
  const plan = analyzeCtx2ExpressionDependencies(
    t.context,
    t.output,
    "external.flag === true ? 'yes' : 'no'",
    { scope: t.current, relativeScopeOnly: true },
  );
  assert.ok(plan.diagnostics.some((d) => d.variable === 'external.flag'));
  const external = t.current.addChild('external');
  external.addChild('flag', false);
  await flush();
  assert.equal(t.output.getValue(), 'no');
  external.getChild('flag').setValue(true);
  await flush();
  assert.equal(t.output.getValue(), 'yes');
  assert.equal(bound.getErrors().size, 0);
  bound.dispose();
});

test('sibling #state.mode cannot silently satisfy unresolved lexical mode', async () => {
  const t = fixture("mode === 'create' ? 'yes' : 'no'");
  t.state.addChild('mode', 'edit');
  const bound = mountCtx2EntryCalculatedFields(t.context, t.level, t.metadata, [
    'localPasswordStatus',
  ]);
  t.state.getChild('mode').setValue('create');
  await flush();
  assert.equal(t.output.getValue(), undefined);
  // No untracked, invented policy alias; resolving mode requires an actual lexical node.
  const mode = t.current.addChild('mode', 'edit');
  await flush();
  assert.equal(t.output.getValue(), 'no');
  mode.setValue('create');
  await flush();
  assert.equal(t.output.getValue(), 'yes');
  bound.dispose();
});
