import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SysBOUserRole } from '@manatos/shared/modern';
import { AuthorizationService } from '../../dist/auth/authorization-service.js';
import { resolvePanoptesOrganizationScope } from '../../dist/auth/platforms/panoptes-organization-scope.js';
import { InMemoryDataStore } from '../../dist/storage/in-memory-data-store.js';
import { JsonFilePersistence } from '../../dist/storage/json-file-persistence.js';
import { SYSTEM_AUDIT_ACTOR } from '../../dist/audit/audit-service.js';

test('P2: real datastore scope cannot see implicit or explicit uncommitted changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'panoptes-scope-'));
  try {
    const store = new InMemoryDataStore(new JsonFilePersistence(join(dir, 'database.json')));
    await store.initialize();
    const actor = SYSTEM_AUDIT_ACTOR;
    const createUser = (name) =>
      store.sysUsers.create(
        { name, email: `${name}@example.test`, role: SysBOUserRole.Superuser, enabled: true },
        actor,
      );
    const company = (name, parentId = null) =>
      store.sysPrincipals.create(
        { name, principalType: 'Company', parentId, enabled: true },
        actor,
      );
    const person = (name, parentId, userId) =>
      store.sysPrincipals.create(
        { name, principalType: 'Person', parentId, userId, enabled: true },
        actor,
      );
    const { user, phoenix, a, bUser, linkedPerson } = await store.executeTransaction(async () => {
      const user = await createUser('spiros');
      const bUser = await createUser('b-user');
      const phoenix = await company('PHOENIX');
      const pentagon = await company('PENTAGON');
      const a = await company('Subsidiary A', pentagon.id);
      const b = await company('Subsidiary B', pentagon.id);
      const linkedPerson = await person('Spiros', phoenix.id, user.id);
      await person('Person B', b.id, bUser.id);
      return { user, phoenix, a, bUser, linkedPerson };
    });
    const scope = () => resolvePanoptesOrganizationScope(store, user.id);
    const authorization = new AuthorizationService(store);
    const subject = { userId: user.id, userName: user.name, role: user.role };
    const defaults = authorization.sessionPermissions(subject);
    const initialRevision = defaults.platformRecordScopeRevisions.panoptes;
    const revision = () =>
      authorization.refreshSessionPermissions(subject, defaults).platformRecordScopeRevisions
        .panoptes;
    assert.match(initialRevision, /^[0-9a-f]{64}$/);
    const reparent = () => store.sysPrincipals.update(linkedPerson.id, { parentId: a.id }, actor);
    assert.equal(scope().companyId, phoenix.id);
    assert.equal(revision(), initialRevision);
    await assert.rejects(
      store.executeTransaction(async () => {
        await reparent();
        assert.equal(scope().companyId, phoenix.id);
        assert.equal(revision(), initialRevision);
        throw new Error('rollback');
      }),
      /rollback/,
    );
    assert.equal(scope().companyId, phoenix.id);
    assert.equal(revision(), initialRevision);
    const owner = 'scope-owner';
    const stage = async () => {
      const tx = await store.beginTransaction(owner);
      await store.runInExplicitTransaction(tx, owner, () =>
        store.executeTransaction(async () => {
          await reparent();
          assert.equal(scope().companyId, phoenix.id);
          assert.equal(revision(), initialRevision);
        }),
      );
      assert.equal(scope().companyId, phoenix.id);
      assert.equal(revision(), initialRevision);
      return tx;
    };
    assert.deepEqual((await store.rollbackTransaction(await stage(), owner)).failures, []);
    assert.equal(scope().companyId, phoenix.id);
    assert.equal(revision(), initialRevision);
    assert.deepEqual((await store.commitTransaction(await stage(), owner)).failures, []);
    assert.equal(scope().companyId, a.id);
    assert.notEqual(revision(), initialRevision);
    assert.equal(scope().containsUser(bUser.id), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
