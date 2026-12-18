import test from 'node:test';
import assert from 'node:assert/strict';
import { SysBOUserRole, sysBOLicensesMetadata } from '@manatos/shared/modern';
import { AuthorizationService } from '../dist/auth/authorization-service.js';
import { apiContextRuntime } from '../dist/context/api-context-runtime.js';
import { assertReadableReferenceTargets } from '../dist/services/sysbo/reference-policy.js';

const ownRoot = { id: 'own-root', rootId: 'own-root', name: 'Own company' };
const ownPerson = { id: 'own-person', rootId: 'own-root', userId: 'user-id', name: 'Own person' };
const outsider = { id: 'other-root', rootId: 'other-root', name: 'Other company' };
const subject = { userId: 'user-id', userName: 'Test User', role: SysBOUserRole.User };
const store = {
  committedAuthorizationRows(key) {
    assert.equal(key, 'sys-principals');
    return new Map([ownRoot, ownPerson, outsider].map((item) => [item.id, item]));
  },
};
const auth = new AuthorizationService(store);
async function selected(platform, operation) {
  return apiContextRuntime.runRequest(
    platform,
    { method: 'POST', path: '/workspace/$commit' },
    async () => {
      const owner = apiContextRuntime.currentOwnership();
      try {
        apiContextRuntime.setPlatform(platform);
        return await operation();
      } finally {
        apiContextRuntime.endRequest(owner);
      }
    },
  );
}
const targetReader = async (key, fields) => {
  assert.equal(key, 'sys-principals');
  return [ownRoot, ownPerson, outsider].find((item) => item.id === fields.id) ?? null;
};

test('Workspace target authorization rejects an unreadable Principal on a permitted License write', async () => {
  await selected('protocrm', async () => {
    const license = { id: 'license', createdBy: subject.userName };
    // Creator authority is assigned by immutable User ID, never display name.
    assert.equal(await auth.can('update', subject, 'sys-licenses', license), false);
    assert.equal(
      await auth.can('update', subject, 'sys-licenses', {
        ...license,
        createdById: subject.userId,
      }),
      true,
    );
    await assert.rejects(
      assertReadableReferenceTargets(
        sysBOLicensesMetadata,
        subject,
        auth,
        { principalId: outsider.id },
        { principalId: outsider.id },
        { principalId: ownRoot.id },
        targetReader,
      ),
      /not authorized/i,
    );
  });
});

test('Workspace target authorization allows a readable Principal and leaves unrelated updates alone', async () => {
  await selected('protocrm', async () => {
    await assertReadableReferenceTargets(
      sysBOLicensesMetadata,
      subject,
      auth,
      { principalId: ownPerson.id },
      { principalId: ownPerson.id },
      { principalId: ownRoot.id },
      targetReader,
    );
    await assertReadableReferenceTargets(
      sysBOLicensesMetadata,
      subject,
      auth,
      { name: 'Renamed' },
      { principalId: outsider.id, name: 'Renamed' },
      { principalId: outsider.id, name: 'Original' },
      async () => {
        throw new Error('Unchanged reference should not be read');
      },
    );
  });
});

test('Workspace target authorization supports non-ID and composite metadata declarations', async () => {
  const metadata = {
    key: 'sys-licenses',
    relationships: {
      composite: {
        fields: ['licenseKey', 'principalId'],
        references: { objectKey: 'sys-principals', fields: ['name', 'id'] },
        cardinality: 'many-to-one',
      },
    },
  };
  await selected('protocrm', async () => {
    let targetCalls = 0;
    await assertReadableReferenceTargets(
      metadata,
      subject,
      auth,
      { principalId: ownRoot.id },
      { licenseKey: 'Own company', principalId: ownRoot.id },
      { licenseKey: 'Own company', principalId: outsider.id },
      async (key, fields) => {
        targetCalls++;
        assert.equal(key, 'sys-principals');
        assert.deepEqual(fields, { name: 'Own company', id: ownRoot.id });
        return ownRoot;
      },
    );
    assert.equal(targetCalls, 1);
  });
});

test('Workspace target authorization rejects references to an Entity absent from selected runtime', async () => {
  const metadata = {
    key: 'sys-licenses',
    relationships: {
      application: {
        fields: ['applicationId'],
        references: { objectKey: 'sys-applications', fields: ['id'] },
        cardinality: 'many-to-one',
      },
    },
  };
  await selected('panoptes', async () => {
    await assert.rejects(
      assertReadableReferenceTargets(
        metadata,
        { ...subject, role: SysBOUserRole.Admin },
        auth,
        { applicationId: 'some-id' },
        { applicationId: 'some-id' },
        undefined,
        async () => ({ id: 'some-id' }),
      ),
      /not authorized/i,
    );
  });
});
