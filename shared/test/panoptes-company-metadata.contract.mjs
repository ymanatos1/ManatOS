import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MANATOS_COMPANY,
  createRuntimeSemanticContext,
  createRuntimeUserPermissions,
  effectiveEntityKeys,
  createEnumsContext,
  resolveMetadataText,
  panoptesDelegatedPrincipalTypes,
  panoptesDelegatedParentTypes,
  panoptesIdentityFieldRestriction,
  entryPolicyValueMatches,
  entryPolicyReferenceMatches,
} from '../dist/modern.js';
import { Ctx2Host } from '../dist/context2/index.js';

const platform = (id) => MANATOS_COMPANY.platforms.find((p) => p.id === id);
const roles = ['EndCustomer', 'Contractor', 'GuardSupplier', 'GuardSupplierAffiliate'];

test('Principal Type presentation order is independent of the Person Create default', () => {
  for (const id of ['protocrm', 'panoptes']) {
    const runtime = createRuntimeSemanticContext(MANATOS_COMPANY, platform(id));
    const types = Object.values(runtime.enums.SysBOPrincipalType.values);
    assert.deepEqual(
      types.map((item) => item.value),
      ['Company', 'Group', 'Person', 'System'],
    );
    assert.deepEqual(
      types.map((item) => item.icon),
      ['building', 'people', 'person', 'gear'],
    );
    assert.equal(
      runtime.entities.sysPrincipals.metadata.fieldDefinition.principalType.createDefaultValue,
      'Person',
    );
  }
});

test('Panoptes composes exactly the four declared CompanyRole values', () => {
  const runtime = createRuntimeSemanticContext(MANATOS_COMPANY, platform('panoptes'));
  const role = runtime.enums.CompanyRole;
  assert.ok(role);
  assert.deepEqual(Object.keys(role.values), roles);
  assert.equal(runtime.enums.SysBOPrincipalType.values.Company.canHaveParent, true);
  assert.deepEqual(runtime.enums.SysBOPrincipalType.values.Company.allowedParentTypes, ['Company']);
  assert.equal(runtime.entities.sysPrincipals.metadata.fieldDefinition.companyRole.type, 'enum');
  assert.equal(runtime.entities.sysPrincipals.metadata.fieldDefinition.companyRole.nullable, true);
});

test('Panoptes Company role captions localize without mutating metadata', () => {
  const runtime = createRuntimeSemanticContext(MANATOS_COMPANY, platform('panoptes'));
  const fieldLabel = runtime.entities.sysPrincipals.metadata.fieldDefinition.companyRole.label;
  const enumLabel = runtime.enums.CompanyRole.label;
  assert.equal(resolveMetadataText(fieldLabel, 'EN'), 'Company role');
  assert.equal(resolveMetadataText(fieldLabel, 'EL'), 'Ρόλος εταιρείας');
  assert.equal(resolveMetadataText(enumLabel, 'EN'), 'Company role');
  assert.equal(resolveMetadataText(enumLabel, 'EL'), 'Ρόλος εταιρείας');
  assert.equal(
    runtime.entities.sysPrincipals.metadata.fieldDefinition.companyRole.label,
    fieldLabel,
  );
  assert.equal(runtime.enums.CompanyRole.label, enumLabel);
});

test('protoCRM retains canonical Company hierarchy and has no Panoptes fields', () => {
  const runtime = createRuntimeSemanticContext(MANATOS_COMPANY, platform('protocrm'));
  assert.equal(runtime.enums.CompanyRole, undefined);
  assert.equal(runtime.enums.SysBOPrincipalType.values.Company.canHaveParent, false);
  assert.equal(runtime.entities.sysPrincipals.metadata.fieldDefinition.companyRole, undefined);
});

test('composing Panoptes cannot mutate canonical or previously composed protoCRM runtime', () => {
  const before = createEnumsContext(MANATOS_COMPANY, platform('protocrm'));
  createRuntimeSemanticContext(MANATOS_COMPANY, platform('panoptes'));
  const after = createEnumsContext(MANATOS_COMPANY, platform('protocrm'));
  assert.deepEqual(after, before);
});

test('physical UI $runtime projects Panoptes fields and enum traits without a new registry', () => {
  const host = new Ctx2Host();
  host.initializeUiRoot({
    clientKind: 'test',
    clientVersion: '1',
    currentPlatform: platform('panoptes'),
  });
  const ctx = host.getContext();
  assert.equal(
    ctx.getNode('$enums.SysBOPrincipalType.values.Company.canHaveParent').getValue(),
    true,
  );
  assert.deepEqual(
    ctx.getNode('$enums.SysBOPrincipalType.values.Company.allowedParentTypes').getValue(),
    ['Company'],
  );
  assert.equal(
    ctx.getNode('$entities.sysPrincipals.metadata.fieldDefinition.companyRole.type').getValue(),
    'enum',
  );
  assert.ok(ctx.getNode('$enums.CompanyRole.values.GuardSupplierAffiliate'));
});

test('API root has no process-wide runtime and no platform metadata before a request', () => {
  const host = new Ctx2Host();
  host.initializeApiRoot({ clientKind: 'api', clientVersion: '1' });
  const ctx = host.getContext();
  assert.equal(ctx.getNode('ctx.runtime'), null);
  assert.equal(ctx.getNode('$runtime'), null);
  assert.equal(ctx.getNode('$enums'), null);
  assert.equal(ctx.getNode('$entities'), null);
});

test('every effective protoCRM and Panoptes enum member has a canonical icon', () => {
  const host = new Ctx2Host();
  for (const id of ['protocrm', 'panoptes']) {
    const selected = platform(id);
    const enums = createEnumsContext(MANATOS_COMPANY, selected);
    for (const [name, definition] of Object.entries(enums)) {
      for (const [key, member] of Object.entries(definition.values)) {
        assert.match(member.icon ?? '', /^[a-z0-9]+(?:-[a-z0-9]+)*$/, `${id}.${name}.${key}`);
      }
    }
  }
  host.initializeUiRoot({
    clientKind: 'test',
    clientVersion: '1',
    currentPlatform: platform('panoptes'),
  });
  const ctx = host.getContext();
  const expected = {
    GuardSchedulingGrantStatus: { Granted: 'check-circle-fill', Revoked: 'x-circle-fill' },
    GuardShiftAssignmentStatus: {
      Planned: 'calendar-week',
      Cancelled: 'x-circle-fill',
      Completed: 'check-circle-fill',
    },
    GuardShiftExceptionType: {
      Cancelled: 'x-circle-fill',
      Rescheduled: 'arrow-repeat',
      Replacement: 'arrow-left-right',
    },
    CompanyRole: {
      EndCustomer: 'person-check',
      Contractor: 'briefcase',
      GuardSupplier: 'shield-check',
      GuardSupplierAffiliate: 'diagram-3',
    },
  };
  const crm = createEnumsContext(MANATOS_COMPANY, platform('protocrm'));
  for (const [name, members] of Object.entries(expected)) {
    assert.equal(crm[name], undefined, name);
    for (const [key, icon] of Object.entries(members)) {
      assert.equal(ctx.getNode(`$enums.${name}.values.${key}.icon`)?.getValue(), icon);
    }
  }
});

test('canonical permission scopes partition effective entities by ownership without duplicate Common grants', () => {
  const rights = { read: true, create: false, update: false, delete: false };
  const keys = new Set([
    ...effectiveEntityKeys(MANATOS_COMPANY, platform('protocrm')),
    ...effectiveEntityKeys(MANATOS_COMPANY, platform('panoptes')),
  ]);
  const permissions = createRuntimeUserPermissions(
    'User',
    { protocrm: { platformAccess: true }, panoptes: { platformAccess: true } },
    Object.fromEntries([...keys].map((key) => [key, rights])),
  );
  const { common, protocrm, panoptes } = permissions.platforms;
  assert.deepEqual(Object.keys(permissions.platforms), ['common', 'protocrm', 'panoptes']);
  assert.deepEqual(common.capabilities, {});
  assert.deepEqual(common.entities['sys-users'], rights);
  assert.deepEqual(common.entities['sys-principals'], rights);
  assert.deepEqual(protocrm.entities['sys-applications'], rights);
  assert.deepEqual(panoptes.entities['sys-guards'], rights);
  const projected = [common, protocrm, panoptes].flatMap((scope) => Object.keys(scope.entities));
  assert.equal(projected.length, keys.size);
  assert.deepEqual(new Set(projected), keys);
  rights.read = false;
  assert.equal(common.entities['sys-users'].read, true);
  assert.equal(Object.isFrozen(common.entities['sys-users']), true);
  assert.equal(Object.isFrozen(permissions.platforms), true);
});

test('permission projection is fail-closed for absent scopes and unknown or non-entity grants', () => {
  const permissions = createRuntimeUserPermissions(
    'Guest',
    { panoptes: { platformAccess: false } },
    {
      'sys-users': { read: true },
      'sys-guards': { read: true },
      'sys-applications': { read: true },
      'external-identities': { read: true },
      'unknown-key': { read: true },
    },
  );
  assert.deepEqual(permissions.platforms.common.entities, {
    'sys-users': { read: true, create: false, update: false, delete: false },
  });
  assert.deepEqual(permissions.platforms.panoptes.entities, {});
  assert.equal(permissions.platforms.protocrm, undefined);
  assert.deepEqual(createRuntimeUserPermissions('Guest').platforms, {
    common: { capabilities: {}, entities: {} },
  });
  assert.throws(() => createRuntimeUserPermissions('User', { common: {} }), /scope/);
});

test('C4: delegated Principal hierarchy is consistent with effective Panoptes enum metadata', () => {
  const types = createEnumsContext(MANATOS_COMPANY, platform('panoptes')).SysBOPrincipalType.values;
  assert.deepEqual(panoptesDelegatedPrincipalTypes, ['Person', 'Company', 'Group']);
  for (const type of panoptesDelegatedPrincipalTypes) {
    assert.equal(types[type].canHaveParent, true);
    const expected = Object.values(types)
      .filter(
        (parent) =>
          panoptesDelegatedPrincipalTypes.includes(parent.value) &&
          parent.isContainer === true &&
          (!types[type].allowedParentTypes ||
            types[type].allowedParentTypes.includes(parent.value)),
      )
      .map((parent) => parent.value)
      .sort();
    assert.deepEqual([...panoptesDelegatedParentTypes(type)].sort(), expected);
  }
  assert.deepEqual(panoptesDelegatedParentTypes('System'), []);
  assert.deepEqual(panoptesDelegatedParentTypes('invalid'), []);
});

test('Contextual Panoptes Field rules are operation-local and preserve canonical metadata', () => {
  const runtime = createRuntimeSemanticContext(MANATOS_COMPANY, platform('panoptes'));
  const fields = runtime.entities.sysPrincipals.metadata.fieldDefinition;
  const subject = { userId: 'operator', role: 'Superuser' };
  const person = { principalType: 'Person' };
  const company = { principalType: 'Company' };
  const parent = (who, mode, record) =>
    panoptesIdentityFieldRestriction(who, 'sys-principals', 'parentId', mode, record);
  assert.equal(fields.parentId.required, undefined);
  assert.equal(parent(subject, 'create', person).required, true);
  assert.equal(entryPolicyValueMatches(parent(subject, 'create', person), undefined), false);
  assert.equal(entryPolicyValueMatches(parent(subject, 'create', person), null), false);
  assert.equal(
    entryPolicyReferenceMatches(parent(subject, 'create', company).reference, {
      principalType: 'Group',
    }),
    false,
  );
  assert.equal(
    entryPolicyReferenceMatches(parent(subject, 'create', person).reference, {
      principalType: 'Group',
    }),
    true,
  );
  assert.equal(parent({ ...subject, role: 'Admin' }, 'create', person), undefined);
  assert.equal(parent(subject, 'view', person), undefined);
  assert.equal(fields.parentId.required, undefined);
  assert.equal(entryPolicyValueMatches({ required: false, allowedValues: ['User'] }, null), true);
  assert.equal(entryPolicyValueMatches({ required: false, allowedValues: [] }, 'User'), false);
});

test('P01 Project roles and independent End Customer Field restrictions are declarative', () => {
  const runtime = createRuntimeSemanticContext(MANATOS_COMPANY, platform('panoptes'));
  const metadata = runtime.entities.sysProjects.metadata;
  for (const [relationship, field, role] of [
    ['contractor', 'contractorCompanyId', 'Contractor'],
    ['customer', 'customerCompanyId', 'EndCustomer'],
    ['assignedTo', 'assignedToCompanyId', 'GuardSupplier'],
  ]) {
    const selection = metadata.relationships[relationship].selection;
    assert.equal(metadata.relationships[relationship].fields[0], field);
    assert.equal(
      selection.filterExpression,
      `principalType === 'Company' && companyRole === '${role}'`,
    );
    assert.deepEqual(selection.createRelated.fixedValues.principalType, { value: 'Company' });
    assert.deepEqual(selection.createRelated.fixedValues.companyRole, { value: role });
  }
  assert.equal(metadata.fieldDefinition.assignedToCompanyId.required, undefined);
  for (const role of ['Admin', 'Superuser', 'User']) {
    const subject = { role, userId: 'actor' };
    const record = {
      principalType: 'Company',
      companyRole: 'EndCustomer',
      companyRoleLocked: true,
    };
    assert.deepEqual(
      panoptesIdentityFieldRestriction(subject, 'sys-principals', 'parentId', 'create', record),
      { editable: false, required: false, readOnlyValue: null },
    );
    assert.equal(
      panoptesIdentityFieldRestriction(subject, 'sys-principals', 'companyRole', 'edit', record)
        .editable,
      false,
    );
  }
});
