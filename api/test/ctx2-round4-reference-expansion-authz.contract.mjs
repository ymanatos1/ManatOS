import test from 'node:test';
import assert from 'node:assert/strict';
import { SysBOUserRole, sysBOLicensesMetadata } from '@manatos/shared/modern';
import { AuthorizationService } from '../dist/auth/authorization-service.js';
import { apiContextRuntime } from '../dist/context/api-context-runtime.js';
import { resolveEntityReferences } from '../dist/services/sysbo/reference-resolution.js';

const admin = { userId: 'ref-admin', userName: 'Ref Admin', role: SysBOUserRole.Admin };
const authorization = new AuthorizationService({});
const targetId = '12345678-1234-1234-1234-123456789012';

async function selected(platformId, operation) {
  return apiContextRuntime.runRequest(
    platformId,
    { method: 'GET', path: '/references' },
    async () => {
      const owner = apiContextRuntime.currentOwnership();
      try {
        apiContextRuntime.setPlatform(platformId);
        return await operation();
      } finally {
        apiContextRuntime.endRequest(owner);
      }
    },
  );
}

test('expired request authorization is fail-closed, including Admin collection filtering', async () => {
  await selected('protocrm', async () => {
    assert.equal(await authorization.can('read', admin, 'sys-applications'), true);
    const owner = apiContextRuntime.currentOwnership();
    assert.equal(apiContextRuntime.endRequest(owner), true);
    assert.equal(apiContextRuntime.hasRequestExecutionScope(), true);
    assert.equal(apiContextRuntime.currentLevel(), null);
    for (const action of ['read', 'create', 'update', 'delete']) {
      assert.equal(await authorization.can(action, admin, 'sys-applications'), false);
    }
    assert.deepEqual(
      await authorization.filterListItems(admin, 'sys-applications', [{ id: targetId }]),
      [],
    );
    assert.equal((await authorization.capabilities(admin, 'sys-applications')).read, false);
  });
  // Trusted background work without a request retains the existing role policy.
  assert.equal(apiContextRuntime.hasRequestExecutionScope(), false);
  assert.equal(await authorization.can('read', admin, 'sys-applications'), true);
});

test('reference expansion uses the canonical non-ID provider relationship', async () => {
  await selected('protocrm', async () => {
    const calls = [];
    const records = await resolveEntityReferences(
      'external-identities',
      [{ provider: 'Google' }, { provider: 'Google' }],
      admin,
      authorization,
      async () => {
        throw new Error('Non-ID relationship must not use the GUID reader');
      },
      async (entityKey, fields, subject) => {
        calls.push({ entityKey, fields, subject });
        return {
          id: targetId,
          provider: 'Google',
          name: 'Google Provider',
          clientSecretEncrypted: 'not-public',
        };
      },
    );
    assert.equal(calls.length, 1, 'repeated non-ID targets must be deduplicated');
    assert.equal(calls[0].entityKey, 'sys-ext-auth-providers');
    assert.deepEqual(calls[0].fields, { provider: 'Google' });
    assert.equal(calls[0].subject, admin);
    assert.equal(records['sys-ext-auth-providers']?.length, 1);
    assert.equal(records['sys-ext-auth-providers'][0].provider, 'Google');
    assert.equal('clientSecretEncrypted' in records['sys-ext-auth-providers'][0], false);
  });
});

test('reference expansion never projects an unreadable target', async () => {
  await selected('protocrm', async () => {
    const user = { userId: 'own-user', userName: 'Ordinary User', role: SysBOUserRole.User };
    const references = await resolveEntityReferences(
      'sys-principals',
      [{ principalType: 'Person', userId: targetId }],
      user,
      authorization,
      async (entityKey, id) => ({ id, name: 'Another User' }),
    );
    assert.deepEqual(references['sys-users'], []);
  });
});

test('reference expansion resolves composite keys without guessing a target ID', async () => {
  await selected('protocrm', async () => {
    // Synthetic metadata-only relationship: no registration or target service edits.
    const metadata = {
      ...sysBOLicensesMetadata,
      relationships: {
        composite: {
          fields: ['licenseKey', 'principalId'],
          references: { objectKey: 'sys-applications', fields: ['name', 'principalId'] },
          cardinality: 'many-to-one',
        },
      },
    };
    const original = apiContextRuntime.entityMetadata;
    apiContextRuntime.entityMetadata = (key) =>
      key === 'sys-licenses' ? metadata : original.call(apiContextRuntime, key);
    try {
      let calls = 0;
      const references = await resolveEntityReferences(
        'sys-licenses',
        [
          { licenseKey: 'Key A', principalId: 'Company A' },
          { licenseKey: 'Key A', principalId: 'Company A' },
        ],
        admin,
        authorization,
        async () => {
          throw new Error('Composite relationship must not use the GUID reader');
        },
        async (key, fields) => {
          calls++;
          assert.equal(key, 'sys-applications');
          assert.deepEqual(fields, { name: 'Key A', principalId: 'Company A' });
          return { id: targetId, name: 'Key A', principalId: 'Company A' };
        },
      );
      assert.equal(calls, 1);
      assert.equal(references['sys-applications']?.length, 1);
      assert.equal(references['sys-applications'][0].name, 'Key A');
    } finally {
      apiContextRuntime.entityMetadata = original;
    }
  });
});

test('non-ID reference expansion excludes targets from the other platform', async () => {
  await selected('panoptes', async () => {
    let reads = 0;
    const references = await resolveEntityReferences(
      'external-identities',
      [{ provider: 'Google' }],
      admin,
      authorization,
      async () => {
        reads++;
        return null;
      },
      async () => {
        reads++;
        return null;
      },
    );
    // Auth is available on Panoptes too, so the provider target is available.
    assert.equal(reads, 1);
    assert.deepEqual(references['sys-ext-auth-providers'], []);
  });
  await selected('panoptes', async () => {
    const original = apiContextRuntime.entityMetadata;
    apiContextRuntime.entityMetadata = (key) =>
      key === 'sys-licenses'
        ? {
            ...sysBOLicensesMetadata,
            relationships: {
              applicationByName: {
                fields: ['licenseKey'],
                references: { objectKey: 'sys-applications', fields: ['name'] },
                cardinality: 'many-to-one',
              },
            },
          }
        : original.call(apiContextRuntime, key);
    try {
      let reads = 0;
      const refs = await resolveEntityReferences(
        'sys-licenses',
        [{ licenseKey: 'App A' }],
        admin,
        authorization,
        async () => {
          reads++;
          return null;
        },
        async () => {
          reads++;
          return null;
        },
      );
      assert.equal(reads, 0);
      assert.equal(refs['sys-applications'], undefined);
    } finally {
      apiContextRuntime.entityMetadata = original;
    }
  });
});
