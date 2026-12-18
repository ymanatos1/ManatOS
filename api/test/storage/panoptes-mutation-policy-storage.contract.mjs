import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ForbiddenAppError, createRuntimeUserPermissions } from '@manatos/shared/modern';
import { apiContextRuntime } from '../../dist/context/api-context-runtime.js';
import { InMemoryDataStore } from '../../dist/storage/in-memory-data-store.js';
import { JsonFilePersistence } from '../../dist/storage/json-file-persistence.js';
import { authenticatedAuditActor, SYSTEM_AUDIT_ACTOR } from '../../dist/audit/audit-service.js';

// Exercise the actual transaction boundary, not just the pure final-state rule.
test('P5: invalid proposed states roll back implicit and explicit datastore writes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'panoptes-mutation-'));
  try {
    const path = join(dir, 'database.json');
    const store = new InMemoryDataStore(new JsonFilePersistence(path));
    await store.initialize();
    const system = SYSTEM_AUDIT_ACTOR;
    const { user, company, foreign, candidate } = await store.executeTransaction(async () => {
      const user = await store.sysUsers.create(
        {
          name: 'Spiros',
          email: 'spiros@example.test',
          role: 'Superuser',
          enabled: true,
        },
        system,
      );
      const company = await store.sysPrincipals.create(
        {
          name: 'PHOENIX',
          principalType: 'Company',
          parentId: null,
          rootId: null,
          enabled: true,
        },
        system,
      );
      const foreign = await store.sysPrincipals.create(
        {
          name: 'PENTAGON',
          principalType: 'Company',
          parentId: null,
          rootId: null,
          enabled: true,
        },
        system,
      );
      await store.sysPrincipals.create(
        {
          name: 'Spiros Person',
          principalType: 'Person',
          parentId: company.id,
          rootId: company.id,
          userId: user.id,
          enabled: true,
        },
        system,
      );
      const candidate = await store.sysPrincipals.create(
        {
          name: 'Candidate',
          principalType: 'Person',
          parentId: company.id,
          rootId: company.id,
          userId: null,
          enabled: true,
        },
        system,
      );
      return { user, company, foreign, candidate };
    });
    const actor = authenticatedAuditActor(user.id, user.name);
    await apiContextRuntime.runRequest(
      'p5-storage',
      { method: 'POST', path: '/test' },
      async () => {
        try {
          apiContextRuntime.setUser({
            userId: user.id,
            userName: user.name,
            role: user.role,
            permissions: createRuntimeUserPermissions(user.role, {
              panoptes: { platformAccess: true },
            }),
          });
          apiContextRuntime.setPlatform('panoptes');
          const badWrite = () =>
            store.executeTransaction(() =>
              store.sysPrincipals.update(foreign.id, { name: 'Unauthorized' }, actor),
            );
          await assert.rejects(badWrite(), ForbiddenAppError);
          assert.equal((await store.sysPrincipals.getById(foreign.id)).name, 'PENTAGON');
          const tx = await store.beginTransaction(user.id);
          await store.runInExplicitTransaction(tx, user.id, async () => {
            await assert.rejects(badWrite(), ForbiddenAppError);
            assert.equal((await store.sysPrincipals.getById(foreign.id)).name, 'PENTAGON');
          });
          assert.deepEqual((await store.rollbackTransaction(tx, user.id)).failures, []);
          const created = await store.executeTransaction(async () => {
            const next = await store.sysUsers.create(
              {
                name: 'Ordinary',
                email: 'ordinary@example.test',
                role: 'User',
                enabled: true,
                emailVerified: false,
              },
              actor,
            );
            assert.equal(
              store.permitsPendingPlatformRecord(user.id, 'sys-users', next.id, 'confirmation'),
              true,
            );
            assert.equal(
              store.permitsPendingPlatformRecord(user.id, 'sys-users', next.id, 'reference'),
              true,
            );
            assert.equal(
              store.permitsPendingPlatformRecord('another-user', 'sys-users', next.id, 'reference'),
              false,
            );
            assert.equal(
              store.permitsPlatformIdentityAssignment(user.id, candidate.id, next.id),
              true,
            );
            assert.equal(
              store.permitsPlatformIdentityAssignment('another-user', candidate.id, next.id),
              false,
            );
            assert.equal(
              store.permitsPlatformIdentityAssignment(user.id, foreign.id, next.id),
              false,
            );
            assert.equal(store.committedUser(next.id), null);
            return next;
          });
          assert.equal(store.committedUser(created.id).role, 'User');
          assert.equal(
            store.permitsPendingPlatformRecord(user.id, 'sys-users', created.id, 'confirmation'),
            false,
          );
          assert.equal(store.committedUser(created.id).createdById, user.id);
          assert.equal((await store.sysPrincipals.getById(candidate.id)).userId ?? null, null);
          await assert.rejects(
            store.executeTransaction(() =>
              store.sysUsers.update(created.id, { description: 'No association' }, actor),
            ),
            ForbiddenAppError,
          );
          await store.executeTransaction(async () => {
            assert.equal(
              store.permitsPlatformIdentityAssignment(user.id, candidate.id, created.id),
              true,
            );
            await store.sysPrincipals.update(candidate.id, { userId: created.id }, actor);
          });
          assert.equal((await store.sysPrincipals.getById(candidate.id)).userId, created.id);
          await assert.rejects(
            store.executeTransaction(async () => {
              await store.sysUsers.update(created.id, { role: 'Admin' }, actor);
              await store.sysPrincipals.update(
                candidate.id,
                { parentId: foreign.id, rootId: foreign.id },
                actor,
              );
            }),
            ForbiddenAppError,
          );
          // Deleting an owned pending User succeeds, but a linked User cannot
          // be removed without handling its relationship in the same transaction.
          const pending = await store.executeTransaction(() =>
            store.sysUsers.create(
              {
                name: 'Pending deletion',
                email: 'delete-me@example.test',
                role: 'User',
                enabled: true,
                emailVerified: false,
              },
              actor,
            ),
          );
          await store.executeTransaction(() => store.sysUsers.delete(pending.id, actor));
          assert.equal(store.committedUser(pending.id), null);
          await assert.rejects(
            store.executeTransaction(() => store.sysUsers.delete(created.id, actor)),
            ForbiddenAppError,
          );
          assert.equal((await store.sysPrincipals.getById(candidate.id)).userId, created.id);
          assert.equal(store.committedUser(created.id).role, 'User');
          assert.equal((await store.sysPrincipals.getById(candidate.id)).parentId, company.id);
        } finally {
          apiContextRuntime.endRequest();
        }
      },
    );
    const recovered = new InMemoryDataStore(new JsonFilePersistence(path));
    await recovered.initialize();
    assert.equal((await recovered.sysPrincipals.getById(foreign.id)).name, 'PENTAGON');
    assert.equal((await recovered.sysPrincipals.getById(candidate.id)).parentId, company.id);
    const linked = await recovered.sysPrincipals.getById(candidate.id);
    assert.equal(recovered.committedUser(linked.userId).role, 'User');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
