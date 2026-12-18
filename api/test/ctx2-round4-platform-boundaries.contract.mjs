import test from 'node:test';
import assert from 'node:assert/strict';
import { SysBOUserRole, sysBOLicensesMetadata } from '@manatos/shared/modern';
import { buildOpenApiSpec } from '../dist/openapi.js';
import { resolveEntityReferences } from '../dist/services/sysbo/reference-resolution.js';
import { GenericSysBOService } from '../dist/services/sysbo/generic-service.js';
import { DataStoreEntityResolver } from '../dist/services/relationships/entity-resolver.js';
import { AuthorizationService } from '../dist/auth/authorization-service.js';
import { apiContextRuntime } from '../dist/context/api-context-runtime.js';

const admin = { userId: 'round4-admin', userName: 'Round4 Admin', role: SysBOUserRole.Admin };
const superuser = {
  userId: 'round4-super',
  userName: 'Round4 Superuser',
  role: SysBOUserRole.Superuser,
};
const user = { userId: 'round4-user', userName: 'Round4 User', role: SysBOUserRole.User };
const authorization = new AuthorizationService({});

function selected(platformId, operation) {
  return apiContextRuntime.runRequest(platformId, { method: 'GET', path: '/round4' }, async () => {
    try {
      apiContextRuntime.setPlatform(platformId);
      return await operation();
    } finally {
      apiContextRuntime.endRequest();
    }
  });
}

test('Admin cannot access an Entity outside the selected platform', async () => {
  await selected('protocrm', async () => {
    assert.equal(apiContextRuntime.entityIsEffective('sys-applications'), true);
    assert.equal(apiContextRuntime.entityIsEffective('sys-guards'), false);
    assert.equal(await authorization.can('read', admin, 'sys-guards'), false);
    assert.equal(await authorization.can('create', admin, 'sys-guards'), false);
    assert.equal((await authorization.capabilities(admin, 'sys-guards')).read, false);
    assert.equal(await authorization.can('read', admin, 'sys-applications'), true);
  });
  await selected('panoptes', async () => {
    assert.equal(apiContextRuntime.entityIsEffective('sys-guards'), true);
    assert.equal(apiContextRuntime.entityIsEffective('sys-applications'), false);
    assert.equal(await authorization.can('read', admin, 'sys-applications'), false);
    assert.equal(await authorization.can('delete', admin, 'sys-applications'), false);
    assert.equal(await authorization.can('read', admin, 'sys-guards'), true);
  });
});

test('Generic platform business Entities allow CRUD while Applications administration stays protected', async () => {
  await selected('panoptes', async () => {
    assert.equal(await authorization.can('read', superuser, 'sys-guards'), true);
    assert.equal(await authorization.can('update', superuser, 'sys-guards'), true);
    assert.equal(await authorization.can('read', user, 'sys-guards'), true);
  });
  await selected('protocrm', async () => {
    assert.equal(await authorization.can('read', superuser, 'sys-applications'), true);
    assert.equal(await authorization.can('create', superuser, 'sys-applications'), false);
    assert.equal(await authorization.can('read', user, 'sys-applications'), false);
  });
});

test('Concurrent requests retain independent membership decisions', async () => {
  const [proto, panoptes] = await Promise.all([
    selected('protocrm', async () => {
      await Promise.resolve();
      return authorization.can('read', admin, 'sys-posts');
    }),
    selected('panoptes', async () => {
      await Promise.resolve();
      return authorization.can('read', admin, 'sys-posts');
    }),
  ]);
  assert.deepEqual([proto, panoptes], [false, true]);
});

const referenceId = '12345678-1234-1234-1234-123456789012';

test('Cross-platform references never expand unavailable target Entities', async () => {
  const row = { applicationId: referenceId };
  const read = async (entityKey, id) => ({ id, name: 'Visible Application' });
  const proto = await selected('protocrm', () =>
    resolveEntityReferences('sys-licenses', [row], admin, authorization, read),
  );
  const panoptes = await selected('panoptes', () =>
    resolveEntityReferences('sys-licenses', [row], admin, authorization, read),
  );
  assert.equal(proto['sys-applications']?.length, 1);
  assert.equal(panoptes['sys-applications'], undefined);
});

test('Expression resolver denies Entities outside the selected runtime', async () => {
  const records = new Map([[referenceId, { id: referenceId, name: 'Allowed', secret: 'private' }]]);
  const store = { collectionForObjectKey: () => records };
  const proto = await selected('protocrm', () =>
    new DataStoreEntityResolver(store, authorization, admin).getById(
      'sys-applications',
      referenceId,
    ),
  );
  assert.equal(proto.name, 'Allowed');
  assert.equal('secret' in proto, false);
  await selected('panoptes', async () => {
    await assert.rejects(
      new DataStoreEntityResolver(store, authorization, admin).getById(
        'sys-applications',
        referenceId,
      ),
      /unknown or non-SysBO entity/,
    );
  });
});

test('OpenAPI derives all generic resource paths from the canonical routes', () => {
  const paths = buildOpenApiSpec().paths;
  for (const resource of [
    'SysUsers',
    'SysPrincipals',
    'SysEmailAddresses',
    'SysPrincipalEmailAddresses',
    'SysTelephoneNumbers',
    'SysPrincipalTelephoneNumbers',
    'SysAddresses',
    'SysPrincipalAddresses',
    'SysLicenses',
    'SysApplications',
    'SysGuards',
    'SysProjects',
    'SysPosts',
    'SysExtAuthProviders',
    'SysConfigurations',
  ]) {
    assert.ok(paths[`/api/v1/${resource}`], `Missing documented resource ${resource}`);
  }
  assert.equal(paths['/api/v1/SysUsers/{id}/verify-email']?.post?.tags?.[0], 'SysBO / Users');
});

test('Persisted relationship validation refuses cross-platform targets', async () => {
  const targets = new Map([[referenceId, { id: referenceId, name: 'Existing application' }]]);
  const store = { collectionForObjectKey: (key) => (key === 'sys-applications' ? targets : null) };
  const service = new GenericSysBOService(store, null, sysBOLicensesMetadata);
  const record = { applicationId: referenceId };
  await selected('protocrm', () => {
    service.validatePersistedReferences(record, record);
  });
  await selected('panoptes', async () => {
    assert.throws(
      () => service.validatePersistedReferences(record, record),
      /refers to a missing record/,
    );
  });
});

test('Persisted relationship validation matches non-ID and composite target keys', async () => {
  const targetRecords = new Map([
    [referenceId, { id: referenceId, name: 'Natural Key', principalId: 'company-a' }],
  ]);
  const store = {
    collectionForObjectKey: (key) => (key === 'sys-applications' ? targetRecords : null),
  };
  const service = new GenericSysBOService(store, null, {
    ...sysBOLicensesMetadata,
    relationships: {
      naturalKey: {
        fields: ['licenseKey'],
        references: { objectKey: 'sys-applications', fields: ['name'] },
        cardinality: 'many-to-one',
      },
      composite: {
        fields: ['platformId', 'principalId'],
        references: { objectKey: 'sys-applications', fields: ['name', 'principalId'] },
        cardinality: 'many-to-one',
      },
    },
  });
  const valid = { licenseKey: 'Natural Key', platformId: 'Natural Key', principalId: 'company-a' };
  await selected('protocrm', () => {
    assert.doesNotThrow(() => service.validatePersistedReferences(valid, valid));
    assert.throws(
      () =>
        service.validatePersistedReferences(
          { ...valid, licenseKey: 'Missing' },
          { licenseKey: 'Missing' },
        ),
      /refers to a missing record/,
    );
    assert.throws(
      () =>
        service.validatePersistedReferences(
          { ...valid, principalId: 'company-b' },
          { principalId: 'company-b' },
        ),
      /refers to a missing record/,
    );
    assert.throws(
      () =>
        service.validatePersistedReferences({ ...valid, principalId: null }, { principalId: null }),
      /does not apply/,
    );
  });
  await selected('panoptes', () => {
    assert.throws(
      () => service.validatePersistedReferences(valid, valid),
      /refers to a missing record/,
    );
  });
});

test('Platform capability facts cannot grant access to an unknown or disabled platform', async () => {
  assert.deepEqual(await authorization.platformCapabilities(admin, 'not-a-platform'), {
    platformAccess: false,
  });
  assert.deepEqual(await authorization.platformCapabilities(admin, 'protocrm'), {
    platformAccess: true,
  });
  assert.deepEqual(await authorization.platformCapabilities(user, 'protocrm'), {
    platformAccess: true,
  });
});
