import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SysBOUserRole, allSysBOUIMetadata } from '@manatos/shared/modern';
import { AuthorizationService } from '../../dist/auth/authorization-service.js';
import { requireAuthenticated } from '../../dist/auth/auth-middleware.js';
import { accessTokenStore } from '../../dist/auth/access-token-store.js';
import { apiContextRuntime } from '../../dist/context/api-context-runtime.js';
import {
  collectAuthorizedRelatedCandidates,
  resolveRelatedCollections,
} from '../../dist/services/sysbo/related-collection-resolution.js';
import { SYSTEM_AUDIT_ACTOR } from '../../dist/audit/audit-service.js';
import { InMemoryDataStore } from '../../dist/storage/in-memory-data-store.js';
import { JsonFilePersistence } from '../../dist/storage/json-file-persistence.js';

const deferred = () => Promise.withResolvers();
const actor = SYSTEM_AUDIT_ACTOR;
const query = { page: 1, pageSize: 10, direction: 'asc', filters: {} };
const newPrincipal = (name) => ({ name, principalType: 'Person', enabled: true });

async function fixture(operation) {
  const dir = await mkdtemp(join(tmpdir(), 'committed-record-isolation-'));
  try {
    const path = join(dir, 'database.json');
    const persistence = new JsonFilePersistence(path);
    const store = new InMemoryDataStore(persistence);
    await store.initialize();
    const { initial, removed, user } = await store.executeTransaction(async () => {
      const initial = await store.sysPrincipals.create(
        { ...newPrincipal('Before'), principalType: 'Company' },
        actor,
      );
      const removed = await store.sysPrincipals.create(newPrincipal('Remove'), actor);
      const user = await store.sysUsers.create(
        { name: 'Owner', email: 'owner@example.test', role: 'User', enabled: true },
        actor,
      );
      return { initial, removed, user };
    });
    await operation({ store, persistence, initial, removed, user, path });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

for (const explicit of [false, true]) {
  for (const commit of [false, true]) {
    test(`D1: ${explicit ? 'explicit' : 'implicit'} ${commit ? 'commit' : 'rollback'} isolates all record readers`, async () => {
      await fixture(async ({ store, initial, removed, user, path }) => {
        const repository = store.sysPrincipals;
        const collection = store.collectionForObjectKey('sys-principals');
        const identities = store.externalIdentities();
        const staged = deferred();
        const release = deferred();
        const change = async () => {
          await repository.update(initial.id, { name: 'Staged' }, actor);
          await repository.delete(removed.id, actor);
          const created = await repository.create(newPrincipal('New'), actor);
          store.writeExtensionRecord('principals_panoptes', initial.id, {
            companyRole: 'Contractor',
          });
          store.registerRecordSavingReceipt('receipt', { scope: 'a'.repeat(64), cancelled: true });
          store.externalIdentities().set('new-identity', {
            id: 'new-identity',
            name: 'google:test-subject',
            userId: user.id,
            provider: 'google',
            providerSubject: 'test-subject',
            enabled: true,
          });
          await store.executeTransaction(async () => {
            assert.equal((await repository.getById(initial.id)).name, 'Staged');
          });
          assert.equal((await repository.findByUnique('name', 'Staged')).id, initial.id);
          assert.equal(await repository.getById(removed.id), null);
          assert.equal(
            store.extensionRecord('principals_panoptes', initial.id).companyRole,
            'Contractor',
          );
          assert.equal(store.recordSavingReceipt('receipt').cancelled, true);
          assert.equal(
            store.committedAuthorizationRows('sys-principals').get(initial.id).name,
            'Before',
          );
          staged.resolve(created.id);
          if (!explicit) {
            await release.promise;
            if (!commit) throw new Error('D1 rollback');
          }
        };
        const owner = 'owner';
        const tx = explicit ? await store.beginTransaction(owner) : null;
        // Observe the implicit operation while it is suspended, or an explicit
        // operation after its JSON step has persisted but before finalization.
        const pending = explicit
          ? store.runInExplicitTransaction(tx, owner, () => store.executeTransaction(change))
          : store.executeTransaction(change);
        const settled = pending.then(
          () => null,
          (error) => error,
        );
        try {
          const id = await Promise.race([
            staged.promise,
            settled.then((error) => {
              throw error ?? new Error('No stage');
            }),
          ]);
          if (explicit) assert.equal(await settled, null);
          assert.equal((await repository.getById(initial.id)).name, 'Before');
          assert.equal(await repository.getById(id), null);
          assert.equal((await repository.getById(removed.id)).name, 'Remove');
          assert.equal(await repository.findByUnique('name', 'Staged'), null);
          const names = (rows) => rows.map((row) => row.name).sort();
          const expected = ['Before', 'Remove'];
          assert.deepEqual(names(repository.values()), expected);
          assert.deepEqual(names((await repository.list(query)).items), expected);
          assert.deepEqual(names([...repository.matchingRelatedRecords(() => true)]), expected);
          assert.deepEqual(
            names(
              await repository.selectAuthorized(
                () => true,
                (rows) => rows,
              ),
            ),
            expected,
          );
          assert.equal(collection.get(initial.id).name, 'Before');
          assert.equal(collection.has(id), false);
          assert.equal(store.collectionForObjectKey('sys-principals'), collection);
          assert.equal(identities.has('new-identity'), false);
          assert.equal(store.externalIdentities().has('new-identity'), false);
          assert.equal(store.extensionRecord('principals_panoptes', initial.id), null);
          assert.equal(store.recordSavingReceipt('receipt'), undefined);
          if (explicit) {
            await store.runInExplicitTransaction(tx, owner, async () => {
              assert.equal((await repository.getById(initial.id)).name, 'Staged');
              assert.equal((await repository.getById(id)).name, 'New');
            });
            assert.throws(() =>
              store.runInExplicitTransaction(tx, 'other', () => repository.values()),
            );
          }
        } finally {
          release.resolve();
          const error = await settled;
          if (explicit) {
            const result = await (commit
              ? store.commitTransaction(tx, owner)
              : store.rollbackTransaction(tx, owner));
            assert.deepEqual(result.failures, []);
          } else if (commit) assert.equal(error, null);
          else assert.match(error.message, /D1 rollback/);
        }
        assert.equal(store.repositoryForObjectKey('sys-principals'), repository);
        assert.equal(store.collectionForObjectKey('sys-principals'), collection);
        assert.equal((await repository.getById(initial.id)).name, commit ? 'Staged' : 'Before');
        assert.equal(collection.has(removed.id), !commit);
        assert.equal(Boolean(store.extensionRecord('principals_panoptes', initial.id)), commit);
        assert.equal(Boolean(store.recordSavingReceipt('receipt')), commit);
        assert.equal(identities.has('new-identity'), commit);
        const restarted = new InMemoryDataStore(new JsonFilePersistence(path));
        await restarted.initialize();
        assert.equal(
          (await restarted.sysPrincipals.getById(initial.id)).name,
          commit ? 'Staged' : 'Before',
        );
      });
    });
  }
}

test('D1: failed durable finalization does not publish draft values', async () => {
  for (const explicit of [false, true]) {
    await fixture(async ({ store, persistence, initial }) => {
      const assertCurrent = store.beginCommittedRead();
      const update = () => store.sysPrincipals.update(initial.id, { name: 'Failed' }, actor);
      if (explicit) {
        const id = await store.beginTransaction('owner');
        await store.runInExplicitTransaction(id, 'owner', () => store.executeTransaction(update));
        persistence.clearRecoveryPending = async () => {
          throw new Error('marker failed');
        };
        assert.equal((await store.commitTransaction(id, 'owner')).failures.length, 1);
      } else {
        persistence.save = async () => {
          throw new Error('save failed');
        };
        await assert.rejects(store.executeTransaction(update), /save failed/);
      }
      assert.equal((await store.sysPrincipals.getById(initial.id)).name, 'Before');
      assert.equal(store.committedAuthorizationRows('sys-principals'), null);
      assert.throws(assertCurrent, { code: 'RECORD_LOAD_REVISION_CONFLICT' });
      await assert.rejects(store.executeTransaction(update), {
        code: 'TRANSACTION_RECOVERY_REQUIRED',
      });
    });
  }
});

test('D1: an expired implicit context cannot join a later transaction', async () => {
  await fixture(async ({ store, initial }) => {
    const release = deferred();
    let late;
    await store.executeTransaction(async () => {
      late = release.promise.then(async () => {
        await assert.rejects(store.sysPrincipals.getById(initial.id), /no longer active/);
        await assert.rejects(
          store.executeTransaction(async () => {
            throw new Error('stale operation entered');
          }),
          /no longer active/,
        );
      });
    });
    await store.executeTransaction(async () => {
      await store.sysPrincipals.update(initial.id, { name: 'Other draft' }, actor);
      release.resolve();
      await late;
    });
    assert.equal((await store.sysPrincipals.getById(initial.id)).name, 'Other draft');
  });
});

test('D1: failed explicit step preserves earlier staged edits without publishing them', async () => {
  await fixture(async ({ store, initial }) => {
    const id = await store.beginTransaction('owner');
    const run = (operation) => store.runInExplicitTransaction(id, 'owner', operation);
    await run(() =>
      store.executeTransaction(() =>
        store.sysPrincipals.update(initial.id, { name: 'Accepted step' }, actor),
      ),
    );
    await assert.rejects(
      run(() =>
        store.executeTransaction(async () => {
          await store.sysPrincipals.update(initial.id, { name: 'Rejected step' }, actor);
          throw new Error('step rejected');
        }),
      ),
      /step rejected/,
    );
    assert.equal((await store.sysPrincipals.getById(initial.id)).name, 'Before');
    assert.equal((await run(() => store.sysPrincipals.getById(initial.id))).name, 'Accepted step');
    assert.deepEqual((await store.commitTransaction(id, 'owner')).failures, []);
    assert.equal((await store.sysPrincipals.getById(initial.id)).name, 'Accepted step');
  });
});

const readConflict = { code: 'RECORD_LOAD_REVISION_CONFLICT' };

test('D3: read guards survive rollback and reject only newly published committed versions', async () => {
  await fixture(async ({ store, initial }) => {
    const update = (name) => store.sysPrincipals.update(initial.id, { name }, actor);
    const assertCurrent = store.beginCommittedRead();
    await assert.rejects(
      store.executeTransaction(async () => {
        await update('Aborted');
        assertCurrent();
        throw new Error('rollback');
      }),
      /rollback/,
    );
    assertCurrent();
    const owner = 'owner';
    const tx = await store.beginTransaction(owner);
    await store.runInExplicitTransaction(tx, owner, () =>
      store.executeTransaction(() => update('Draft')),
    );
    assertCurrent();
    await store.rollbackTransaction(tx, owner);
    assertCurrent();
    const committed = await store.beginTransaction(owner);
    await store.runInExplicitTransaction(committed, owner, () =>
      store.executeTransaction(() => update('Published')),
    );
    assertCurrent();
    await store.commitTransaction(committed, owner);
    assert.throws(assertCurrent, readConflict);
    const next = store.beginCommittedRead();
    await store.executeTransaction(() => update('Implicit'));
    assert.throws(next, readConflict);
    store.beginCommittedRead()();
  });
});

test('D3: a streamed related scan cannot authorize a newly committed record with an old scope', async () => {
  await fixture(async ({ store, initial, removed, user }) => {
    const foreign = await store.executeTransaction(async () => {
      await store.sysUsers.update(user.id, { role: SysBOUserRole.Superuser }, actor);
      await store.sysPrincipals.update(initial.id, { parentId: null }, actor);
      await store.sysPrincipals.create(
        {
          ...newPrincipal('Operator'),
          parentId: initial.id,
          userId: user.id,
        },
        actor,
      );
      await store.sysPrincipals.update(removed.id, { parentId: initial.id }, actor);
      return store.sysPrincipals.create(
        { ...newPrincipal('Foreign'), principalType: 'Company', parentId: null },
        actor,
      );
    });
    // The competing commit is outside the operator's request context.
    const move = deferred();
    const moved = move.promise.then(() =>
      store.executeTransaction(() =>
        store.sysPrincipals.update(
          removed.id,
          { parentId: foreign.id, name: 'New private value' },
          actor,
        ),
      ),
    );
    const auth = new AuthorizationService(store);
    const subject = { userId: user.id, userName: user.name, role: SysBOUserRole.Superuser };
    await apiContextRuntime.runRequest('panoptes', { method: 'GET', path: '/test' }, async () => {
      try {
        apiContextRuntime.setPlatform('panoptes');
        const predicate = auth.readPredicate(subject, 'sys-principals');
        const iterator = store.sysPrincipals.matchingRelatedRecords(() => true)[Symbol.iterator]();
        const first = iterator.next().value;
        assert.equal(first.id, initial.id);
        assert.equal(predicate(first), true); // force resolution of old scope
        async function* candidates() {
          yield first;
          move.resolve();
          await moved;
          const later = iterator.next().value;
          assert.equal(later.id, removed.id);
          assert.equal(later.name, 'New private value');
          assert.equal(await auth.can('read', subject, 'sys-principals', later), false);
          yield later;
        }
        await assert.rejects(
          collectAuthorizedRelatedCandidates(
            {
              sortField: 'name',
              sortType: 'string',
              direction: 'asc',
              present: async (record) => (predicate(record) ? { record } : null),
            },
            candidates(),
          ),
          readConflict,
        );
        const fresh = auth.readPredicate(subject, 'sys-principals');
        assert.equal(fresh(await store.sysPrincipals.getById(removed.id)), false);
      } finally {
        move.resolve();
        await moved;
        apiContextRuntime.endRequest();
      }
    });
  });
});

test('D3: a commit after the last related candidate invalidates the entire resolved result', async () => {
  await fixture(async ({ store, initial, user }) => {
    const auth = new AuthorizationService(store);
    const subject = { userId: user.id, userName: user.name, role: SysBOUserRole.Admin };
    const move = deferred();
    const moved = move.promise.then(() =>
      store.executeTransaction(() =>
        store.sysPrincipals.update(initial.id, { name: 'Published' }, actor),
      ),
    );
    await apiContextRuntime.runRequest('panoptes', { method: 'GET', path: '/test' }, async () => {
      try {
        apiContextRuntime.setPlatform('panoptes');
        const readers = new Map([
          [
            'user-platform-permissions',
            async (query) => {
              const rows = await auth.userPlatformPermissions(subject, user.id);
              const page = await collectAuthorizedRelatedCandidates(query, rows);
              move.resolve();
              await moved;
              return page;
            },
          ],
        ]);
        await assert.rejects(
          resolveRelatedCollections(
            'sys-users',
            user,
            allSysBOUIMetadata['sys-users'],
            'platformPermissions',
            readers,
            subject,
            undefined,
            auth,
          ),
          readConflict,
        );
      } finally {
        move.resolve();
        await moved;
        apiContextRuntime.endRequest();
      }
    });
  });
});

test('D3: authenticated request retains its original committed revision through middleware awaits', async () => {
  await fixture(async ({ store, initial, user }) => {
    const authorization = new AuthorizationService(store);
    const subject = { userId: user.id, userName: user.name, role: user.role };
    const { token } = accessTokenStore.create(
      { ...user, permissions: authorization.sessionPermissions(subject) },
      10,
    );
    const headers = { authorization: `Bearer ${token}`, 'x-manatos-platform-id': 'panoptes' };
    const req = {
      app: { locals: { authorization } },
      header: (name) => headers[name.toLowerCase()],
    };
    await apiContextRuntime.runRequest('panoptes', { method: 'GET', path: '/test' }, async () => {
      try {
        await new Promise((resolve, reject) => {
          requireAuthenticated(req, {}, (error) => (error ? reject(error) : resolve()));
        });
        req.assertCommittedRead();
        await store.executeTransaction(() =>
          store.sysPrincipals.update(initial.id, { name: 'Updated' }, actor),
        );
        assert.throws(req.assertCommittedRead, readConflict);
      } finally {
        apiContextRuntime.endRequest();
      }
    });
  });
});
