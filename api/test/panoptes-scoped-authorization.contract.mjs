import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  allowAll,
  anyRecordRule,
  collectionAdmission,
  creatorRecordRule,
  deniedRule,
  denyAll,
  lastUpdaterRule,
  organizationReadRule,
  readRuleExplanations,
  selfRule,
  userDeletionRule,
} from '../dist/auth/authorization-rule.js';
import { AuthorizationService } from '../dist/auth/authorization-service.js';
import {
  describeOwnerCollection,
  ownerCollectionRule,
} from '../dist/auth/owner-collection-policy.js';
import { RelationshipIntegrityService } from '../dist/services/relationships/integrity-service.js';
import {
  panoptesPolicy,
  preparePanoptesScopedEligibility,
} from '../dist/auth/platforms/panoptes-policy.js';
import {
  ConflictError,
  sysBOUsersMetadata,
  allSysBOUIMetadata,
  effectiveUserPermissions,
  isPermissionExplanations,
  panoptesIdentityFieldRestriction,
  panoptesIdentityFieldExplanations,
  isPermissionExplanationNote,
  ownerCollectionPaths,
  resolveRelatedCollectionWriteBinding,
} from '@manatos/shared/modern';
import { InMemoryRepository } from '../dist/storage/in-memory-repository.js';
import { authenticatedAuditActor, SYSTEM_AUDIT_ACTOR } from '../dist/audit/audit-service.js';
import { sanitize } from '../dist/services/sysbo/public-record.js';
import { JsonFilePersistence } from '../dist/storage/json-file-persistence.js';
import { emptyDatabaseState } from '../dist/storage/types.js';
import { apiContextRuntime } from '../dist/context/api-context-runtime.js';

const principal = (id, principalType, parentId, userId = null, rootId = 'pentagon') => ({
  id,
  principalType,
  parentId,
  userId,
  rootId,
});
const user = (id, role = 'User') => ({ id, name: id, role, enabled: true });
const rows = (...records) => new Map(records.map((record) => [record.id, record]));
const subject = (id, role = 'Superuser', platformId = null) => ({
  userId: id,
  userName: id,
  role,
  platformId,
});
const run = (platform, operation) =>
  apiContextRuntime.runRequest(platform ?? 'common', { method: 'GET', path: '/test' }, async () => {
    try {
      apiContextRuntime.setPlatform(platform);
      return await operation();
    } finally {
      apiContextRuntime.endRequest();
    }
  });

function fixture() {
  const principals = rows(
    principal('phoenix', 'Company', null),
    principal('spiros', 'Person', 'phoenix', 's'),
    principal('phoenix-ordinary', 'Person', 'phoenix', 'ordinary'),
    principal('phoenix-other-superuser', 'Person', 'phoenix', 'other-superuser'),
    principal('phoenix-admin', 'Person', 'phoenix', 'admin'),
    principal('phoenix-group', 'Group', 'phoenix'),
    principal('phoenix-subsidiary', 'Company', 'phoenix'),
    principal('phoenix-unlinked', 'Person', 'phoenix-group'),
    principal('phoenix-system', 'System', 'phoenix'),
    principal('pentagon', 'Company', null),
    principal('pentagonos', 'Person', 'pentagon', 'p'),
    principal('a', 'Company', 'pentagon'),
    principal('b', 'Company', 'pentagon'),
    principal('a-superuser', 'Person', 'a', 'a-super'),
    principal('a-ordinary', 'Person', 'a', 'a-user'),
    principal('b-ordinary', 'Person', 'b', 'b-user'),
  );
  const users = rows(
    user('s', 'Superuser'),
    user('p', 'Superuser'),
    user('a-super', 'Superuser'),
    user('ordinary'),
    user('other-superuser', 'Superuser'),
    user('admin', 'Admin'),
    user('a-user'),
    user('b-user'),
    user('unlinked', 'Superuser'),
  );
  let scopeReads = 0;
  const store = {
    beginCommittedRead: () => () => {},
    committedAuthorizationRows(key) {
      if (key === 'sys-users') return users;
      if (key !== 'sys-principals') return null;
      scopeReads++;
      return principals;
    },
    committedUser: (id) => users.get(id) ?? null,
  };
  return { principals, users, store, scopeReads: () => scopeReads };
}

const permitted = (decision, action, entityKey, record, defaultAllowed = false) =>
  decision({
    action,
    entityKey,
    baseline: defaultAllowed ? allowAll : denyAll,
    creator: denyAll,
  })?.allows(record);

test('P3: actual Users and Principals reads are scoped identically in direct and list authorization', async () => {
  const { principals, users, store, scopeReads } = fixture();
  const authorization = new AuthorizationService(store);
  const cases = [
    [
      's',
      ['s', 'ordinary', 'other-superuser', 'admin'],
      [
        'phoenix',
        'spiros',
        'phoenix-ordinary',
        'phoenix-other-superuser',
        'phoenix-admin',
        'phoenix-group',
        'phoenix-subsidiary',
        'phoenix-unlinked',
      ],
    ],
    [
      'p',
      ['p', 'a-super', 'a-user', 'b-user'],
      ['pentagon', 'pentagonos', 'a', 'b', 'a-superuser', 'a-ordinary', 'b-ordinary'],
    ],
    ['a-super', ['a-super', 'a-user'], ['pentagon', 'a', 'a-superuser', 'a-ordinary']],
    ['unlinked', ['unlinked'], []],
  ];
  for (const [id, expectedUsers, expectedPrincipals] of cases) {
    const actor = subject(id);
    const visiblePrincipals = [...principals.values()]
      .filter(
        (record) => record.principalType === 'Company' || expectedPrincipals.includes(record.id),
      )
      .map((record) => record.id);
    await run('panoptes', async () => {
      for (const [key, records, expected] of [
        ['sys-users', users, expectedUsers],
        ['sys-principals', principals, visiblePrincipals],
      ]) {
        assert.equal(await authorization.can('read', actor, key), true);
        const before = scopeReads();
        const list = await authorization.filterListItems(actor, key, [...records.values()]);
        assert.equal(scopeReads() - before, 1, 'one committed hierarchy read per List');
        assert.deepEqual(
          list.map(({ id }) => id),
          expected,
        );
        for (const record of records.values()) {
          assert.equal(
            await authorization.can('read', actor, key, record),
            expected.includes(record.id),
          );
        }
      }
    });
  }
});

test('P3: proposed write eligibility is scoped and elevated identities remain protected', () => {
  const { principals, users, store } = fixture();
  const decide = preparePanoptesScopedEligibility(subject('s'), store);
  for (const key of ['sys-users', 'sys-principals']) {
    assert.equal(permitted(decide, 'create', key), true);
    assert.equal(permitted(decide, 'update', key), false);
    for (const row of (key === 'sys-users' ? users : principals).values())
      assert.equal(permitted(decide, 'delete', key, row), false);
  }
  for (const row of users.values()) {
    assert.equal(
      permitted(decide, 'update', 'sys-users', row, true),
      ['s', 'ordinary'].includes(row.id),
    );
  }
  for (const row of principals.values()) {
    assert.equal(
      permitted(decide, 'update', 'sys-principals', row, true),
      ['phoenix-ordinary', 'phoenix-group', 'phoenix-subsidiary', 'phoenix-unlinked'].includes(
        row.id,
      ),
    );
  }
  assert.equal(
    permitted(decide, 'update', 'sys-users', { id: 'other-superuser', role: 'User' }),
    false,
  );
  assert.equal(
    permitted(decide, 'update', 'sys-principals', { id: 'phoenix-admin', userId: null }),
    false,
  );
  assert.equal(permitted(decide, 'create', 'sys-licenses'), undefined);
  assert.equal(
    permitted(preparePanoptesScopedEligibility(subject('unlinked'), store), 'create', 'sys-users'),
    false,
  );
});

test('Production delegated writes respect committed scope even with forged cached collection grants', async () => {
  const { principals, users, store } = fixture();
  const authorization = new AuthorizationService(store);
  const actor = subject('s');
  const permissions = authorization.sessionPermissions(actor);
  assert.deepEqual(permissions.platformEntityOverrides, {
    protocrm: { 'sys-favored-lists': { read: true, create: true } },
    panoptes: {
      'sys-favored-lists': { read: true, create: true },
      'sys-users': { create: true },
      'sys-principals': { create: true },
      'sys-projects': { create: false },
      'sys-project-locations': { create: false },
      'sys-posts': { create: false },
      'sys-guards': { read: false, create: false },
    },
  });
  const forged = {
    ...actor,
    permissions: {
      ...permissions,
      platforms: {
        ...permissions.platforms,
        common: {
          ...permissions.platforms.common,
          entities: {
            ...permissions.platforms.common.entities,
            'sys-users': { read: true, create: true, update: true, delete: true },
            'sys-principals': { read: true, create: true, update: true, delete: true },
          },
        },
      },
    },
  };
  await run('panoptes', async () => {
    for (const key of ['sys-users', 'sys-principals']) {
      for (const identity of [actor, { ...actor, permissions }, forged]) {
        assert.equal(await authorization.can('create', identity, key), true);
        for (const row of (key === 'sys-users' ? users : principals).values()) {
          assert.equal(
            await authorization.can('update', identity, key, row),
            key === 'sys-users'
              ? ['s', 'ordinary'].includes(row.id)
              : [
                  'phoenix-ordinary',
                  'phoenix-group',
                  'phoenix-subsidiary',
                  'phoenix-unlinked',
                ].includes(row.id),
          );
          assert.equal(await authorization.can('delete', identity, key, row), false);
        }
      }
    }
    // The same production policy grants a second Superuser in this Company,
    // and recognizes an omitted parentId on an existing root Principal.
    const root = { ...principals.get('phoenix') };
    delete root.parentId;
    principals.set(root.id, root);
    const second = subject('other-superuser');
    for (const key of ['sys-users', 'sys-principals']) {
      assert.equal(await authorization.can('create', second, key), true);
      assert.equal(await authorization.can('create', forged, key), true);
    }
    assert.equal(
      await authorization.can('update', second, 'sys-users', users.get('ordinary')),
      true,
    );
    assert.equal(
      await authorization.can('update', second, 'sys-principals', principals.get('pentagon')),
      false,
    );
    // Stale or forged collection permissions never survive the loss of authority.
    principals.delete('spiros');
    for (const key of ['sys-users', 'sys-principals']) {
      assert.equal(await authorization.can('create', forged, key), false);
      const row = key === 'sys-users' ? users.get('ordinary') : principals.get('phoenix-group');
      assert.equal(await authorization.can('update', forged, key, row), false);
    }
    assert.deepEqual(
      authorization.refreshSessionPermissions(actor, permissions).platformEntityOverrides,
      {
        protocrm: { 'sys-favored-lists': { read: true, create: true } },
        panoptes: {
          'sys-favored-lists': { read: true, create: true },
          'sys-projects': { create: false },
          'sys-project-locations': { create: false },
          'sys-posts': { create: false },
          'sys-guards': { read: false, create: false },
        },
      },
    );
    assert.equal(await authorization.can('update', forged, 'sys-users', users.get('s')), true);
  });
  await run('protocrm', async () => {
    assert.equal(await authorization.can('create', { ...actor, permissions }, 'sys-users'), false);
    assert.equal(
      await authorization.can('create', { ...actor, permissions }, 'sys-principals'),
      false,
    );
  });
});

test('P3: active-platform isolation, Admin bypass, and existing ordinary User policy', async () => {
  const { principals, users, store } = fixture();
  const authorization = new AuthorizationService(store);
  const actor = subject('s');
  const authenticated = { ...actor, permissions: authorization.sessionPermissions(actor) };
  const other = users.get('ordinary');
  await Promise.all([
    run('panoptes', async () => {
      assert.equal(await authorization.can('read', authenticated, 'sys-users', other), true);
    }),
    run('protocrm', async () => {
      assert.equal(await authorization.can('read', authenticated, 'sys-users', other), false);
    }),
    run(null, async () => {
      assert.equal(await authorization.can('read', authenticated, 'sys-users', other), false);
    }),
  ]);
  await run('panoptes', async () => {
    assert.equal(
      await authorization.can('read', subject('s', 'Superuser', 'protocrm'), 'sys-users', other),
      false,
    );
    assert.equal(
      await authorization.can('read', subject('ordinary', 'User'), 'sys-users', users.get('s')),
      false,
    );
    const admin = subject('admin', 'Admin');
    assert.equal(await authorization.can('create', admin, 'sys-users'), true);
    assert.equal(
      await authorization.can('update', admin, 'sys-principals', principals.get('pentagon')),
      true,
    );
    assert.equal(await authorization.can('delete', admin, 'sys-users', users.get('s')), true);
    assert.equal(await authorization.can('delete', admin, 'sys-users', users.get('admin')), false);
    assert.equal(await authorization.can('read', authenticated, 'sys-guards'), false);
  });
  await run('panoptes', async () => {
    assert.equal(await authorization.can('read', authenticated, 'sys-users', other), true);
    apiContextRuntime.setPlatform('protocrm');
    assert.equal(await authorization.can('read', authenticated, 'sys-users', other), false);
    apiContextRuntime.setPlatform('panoptes');
    assert.equal(await authorization.can('read', authenticated, 'sys-users', other), true);
  });
});

test('P3: fresh committed organizational facts override stale session facts; duplicate links fail closed', async () => {
  const { principals, users, store } = fixture();
  const authorization = new AuthorizationService(store);
  const actor = subject('s');
  const authenticated = { ...actor, permissions: authorization.sessionPermissions(actor) };
  await run('panoptes', async () => {
    assert.equal(
      await authorization.can('read', authenticated, 'sys-users', users.get('ordinary')),
      true,
    );
    principals.set('spiros', { ...principals.get('spiros'), parentId: 'a' });
    assert.equal(
      await authorization.can('read', authenticated, 'sys-users', users.get('ordinary')),
      false,
    );
    assert.equal(
      await authorization.can('read', authenticated, 'sys-users', users.get('a-user')),
      true,
    );
    assert.equal(
      await authorization.can('read', authenticated, 'sys-users', users.get('b-user')),
      false,
    );
    principals.set('duplicate', principal('duplicate', 'Person', 'b', 's'));
    assert.equal(
      await authorization.can('read', authenticated, 'sys-users', users.get('a-user')),
      false,
    );
    assert.equal(await authorization.can('read', authenticated, 'sys-users', users.get('s')), true);
    assert.equal(
      await authorization.can('update', authenticated, 'sys-users', users.get('s')),
      true,
    );
  });
});

test('C4: explicit multi-platform entitlement, not creation platform, selects delegation', async () => {
  const { users, store } = fixture();
  const authorization = new AuthorizationService(store);
  users.set('s', { ...users.get('s'), platformId: 'protocrm' });
  const actor = subject('s', 'Superuser', 'protocrm');
  const permissions = authorization.sessionPermissions(subject('s'));
  const authenticated = { ...actor, permissions };
  const other = users.get('ordinary');
  await run('panoptes', async () => {
    assert.equal(await authorization.can('read', actor, 'sys-users', other), false);
    assert.equal(await authorization.can('read', authenticated, 'sys-users', other), true);
    assert.equal(
      await authorization.can('create', authenticated, 'sys-users'),
      true,
      'delegation follows active platform entitlement',
    );
  });
  await run('protocrm', async () => {
    assert.equal(await authorization.can('read', authenticated, 'sys-users', other), false);
  });
});

test('D2: record-scope revision changes with authority facts, not ordinary edits or unrelated records', async () => {
  const { principals, users, store } = fixture();
  const authorization = new AuthorizationService(store);
  const actor = subject('s');
  const initial = authorization.sessionPermissions(actor);
  const revision = (permissions) => permissions.platformRecordScopeRevisions?.panoptes;
  const refresh = () => authorization.refreshSessionPermissions(actor, initial);
  assert.match(revision(initial), /^[0-9a-f]{64}$/);
  assert.deepEqual(initial.platformEntityOverrides, {
    protocrm: { 'sys-favored-lists': { read: true, create: true } },
    panoptes: {
      'sys-favored-lists': { read: true, create: true },
      'sys-users': { create: true },
      'sys-principals': { create: true },
      'sys-projects': { create: false },
      'sys-project-locations': { create: false },
      'sys-posts': { create: false },
      'sys-guards': { read: false, create: false },
    },
  });
  assert.equal(revision(refresh()), revision(initial));
  principals.set('b-ordinary', { ...principals.get('b-ordinary'), name: 'Outside' });
  principals.set('phoenix-ordinary', { ...principals.get('phoenix-ordinary'), name: 'Renamed' });
  users.set('ordinary', { ...users.get('ordinary'), name: 'Renamed' });
  assert.equal(revision(refresh()), revision(initial));
  // Map iteration order has no authority meaning.
  const row = principals.get('phoenix-ordinary');
  principals.delete(row.id);
  principals.set(row.id, row);
  assert.equal(revision(refresh()), revision(initial));
  users.set('ordinary', { ...users.get('ordinary'), role: 'Superuser' });
  assert.notEqual(revision(refresh()), revision(initial));
  users.set('ordinary', { ...users.get('ordinary'), role: 'User' });
  const moved = principals.get('spiros');
  principals.set('spiros', { ...moved, parentId: 'a' });
  const changed = refresh();
  assert.notEqual(revision(changed), revision(initial));
  assert.deepEqual(changed.platforms, initial.platforms);
  assert.deepEqual(changed.platformEntityOverrides, initial.platformEntityOverrides);
  assert.equal(revision(refresh()), revision(changed), 'the original snapshot is not mutated');
  principals.set('spiros', moved);
  assert.equal(revision(refresh()), revision(initial));
  principals.set('duplicate', principal('duplicate', 'Person', 'b', 'ordinary'));
  assert.notEqual(
    revision(refresh()),
    revision(initial),
    'ambiguous link outside scope changes authority',
  );
  principals.delete('duplicate');
  assert.equal(revision(refresh()), revision(initial));
  principals.delete('spiros');
  assert.notEqual(revision(refresh()), revision(initial));
  principals.set('spiros', moved);
  assert.equal(revision(refresh()), revision(initial));
  for (const other of [subject('s', 'Superuser', 'protocrm'), subject('admin', 'Admin')]) {
    assert.equal(authorization.sessionPermissions(other).platformRecordScopeRevisions, undefined);
  }
  assert.match(
    revision(authorization.sessionPermissions(subject('ordinary', 'User'))),
    /^[0-9a-f]{64}$/,
  );
  await run('panoptes', async () => {
    apiContextRuntime.setUser({ ...actor, permissions: initial });
    const node = apiContextRuntime
      .getContext()
      .getNode('$user.permissions', apiContextRuntime.currentLevel());
    assert.equal(
      node.getChild('platformRecordScopeRevisions'),
      null,
      'revision is not an effective grant',
    );
  });
});

test('contextual reference previews enforce the same Field rules as Entry, without widening authority', async () => {
  const { store, principals, users } = fixture();
  const authorization = new AuthorizationService(store);
  const actor = subject('s');
  const company = { principalType: 'Company', parentId: 'phoenix' };
  const person = { ...company, principalType: 'Person' };
  const parent = (who, mode, original, source, candidate) =>
    authorization.platformReferenceChoiceAllowed(
      who,
      'sys-principals',
      'parentId',
      mode,
      original,
      source,
      candidate,
    );
  const identity = (who, entity, field, mode, original, source, candidate) =>
    authorization.platformReferenceChoiceAllowed(
      who,
      entity,
      field,
      mode,
      original,
      source,
      candidate,
    );
  await run('panoptes', async () => {
    assert.equal(parent(actor, 'create', company, company, principals.get('phoenix')), true);
    assert.equal(parent(actor, 'create', company, company, principals.get('phoenix-group')), false);
    assert.equal(parent(actor, 'create', person, person, principals.get('phoenix-group')), true);
    assert.equal(parent(actor, 'create', person, person, principals.get('spiros')), false);
    const system = { ...person, principalType: 'System' };
    assert.equal(parent(actor, 'create', person, system, principals.get('phoenix')), false);
    assert.equal(parent(actor, 'edit', company, person, principals.get('phoenix-group')), false);
    const ordinary = { role: 'User' };
    assert.equal(
      identity(
        actor,
        'sys-users',
        'principalId',
        'create',
        ordinary,
        ordinary,
        principals.get('phoenix-unlinked'),
      ),
      false,
    );
    assert.equal(
      identity(
        actor,
        'sys-users',
        'principalId',
        'create',
        ordinary,
        ordinary,
        principals.get('phoenix'),
      ),
      false,
    );
    assert.equal(
      identity(
        actor,
        'sys-users',
        'principalId',
        'create',
        ordinary,
        { role: 'Admin' },
        principals.get('phoenix-unlinked'),
      ),
      false,
    );
    assert.equal(
      identity(
        actor,
        'sys-users',
        'principalId',
        'edit',
        users.get('s'),
        users.get('s'),
        principals.get('phoenix-unlinked'),
      ),
      false,
    );
    assert.equal(
      identity(actor, 'sys-principals', 'userId', 'create', person, person, users.get('ordinary')),
      true,
    );
    assert.equal(
      identity(actor, 'sys-principals', 'userId', 'create', person, person, users.get('admin')),
      false,
    );
    assert.equal(
      identity(
        actor,
        'sys-principals',
        'userId',
        'create',
        company,
        company,
        users.get('ordinary'),
      ),
      false,
    );
    // Visible foreign Companies remain ineligible as delegated parents.
    assert.equal(await authorization.can('create', actor, 'sys-users'), true);
    assert.equal(
      await authorization.can('read', actor, 'sys-principals', principals.get('pentagon')),
      true,
    );
    assert.equal(parent(actor, 'create', company, company, principals.get('pentagon')), false);
    assert.equal(
      parent(
        subject('admin', 'Admin'),
        'create',
        company,
        company,
        principals.get('phoenix-group'),
      ),
      true,
    );
    assert.equal(
      parent(
        subject('ordinary', 'User'),
        'create',
        company,
        company,
        principals.get('phoenix-group'),
      ),
      true,
    );
    assert.equal(
      parent(
        subject('s', 'Superuser', 'protocrm'),
        'create',
        company,
        company,
        principals.get('phoenix-group'),
      ),
      true,
    );
  });
  await run('protocrm', () => {
    assert.equal(parent(actor, 'create', company, company, principals.get('phoenix-group')), true);
  });
});

test('Account reports the same resolved operation scopes for every context, independent of the inspector', async () => {
  const { principals, users, store } = fixture();
  const authorization = new AuthorizationService(store);
  const actor = subject('a-super');
  const inspector = subject('admin', 'Admin');
  const defaults = authorization.sessionPermissions(actor);
  const report = async () => {
    const rows = await authorization.userPlatformPermissions(inspector, actor.userId);
    const fresh = authorization.refreshSessionPermissions(actor, defaults);
    for (const row of rows) {
      assert.deepEqual(
        Object.fromEntries(
          row.entities.map(
            ({ id, entityName, __fieldExplanations, __ownerCollectionPermissions, ...scopes }) => {
              assert.deepEqual(
                __ownerCollectionPermissions,
                fresh.ownerCollectionPermissions?.[row.id]?.[id],
              );
              assert.ok(__fieldExplanations.read.length);
              assert.ok(entityName);
              return [id, scopes];
            },
          ),
        ),
        fresh.entityOperationScopes[row.id],
      );
    }
    return rows;
  };
  await run('panoptes', async () => {
    const rows = await report();
    const common = rows.find((row) => row.id === 'common');
    const panoptes = rows.find((row) => row.id === 'panoptes');
    const grants = (row, key) => row.entities.find((entity) => entity.id === key);
    assert.equal(grants(common, 'sys-users').create, 'none');
    for (const key of ['sys-users', 'sys-principals']) {
      assert.equal(grants(panoptes, key).create, 'scoped');
      assert.equal(grants(panoptes, key).update, 'scoped');
      assert.equal(await authorization.can('update', actor, key), false);
    }
    assert.equal(
      await authorization.can('read', actor, 'sys-principals', principals.get('pentagon')),
      true,
    );
    assert.equal(
      await authorization.can('update', actor, 'sys-principals', principals.get('pentagon')),
      false,
    );
    assert.equal(
      await authorization.can('read', actor, 'sys-principals', principals.get('b')),
      true,
    );
    principals.set('a-superuser', { ...principals.get('a-superuser'), parentId: 'missing' });
    const changed = (await report()).find((row) => row.id === 'panoptes');
    assert.equal(grants(changed, 'sys-principals').read, 'scoped');
    assert.equal(grants(changed, 'sys-principals').update, 'none');
    assert.equal(grants(changed, 'sys-users').update, 'scoped'); // Account self-service remains.
    assert.equal(grants(changed, 'sys-users').create, 'none');
    assert.equal(await authorization.can('update', actor, 'sys-users', users.get('a-super')), true);
    assert.equal(
      await authorization.can('read', actor, 'sys-principals', principals.get('a')),
      true,
    );
  });
  await run('protocrm', async () => {
    assert.equal(
      (await report())
        .find((row) => row.id === 'common')
        .entities.find((entity) => entity.id === 'sys-users').create,
      'none',
    );
  });
});

test('O02: ordinary User reads all Companies and scoped other Principals, without lateral or elevated User access', async () => {
  const { principals, users, store } = fixture();
  principals.set('nested', principal('nested', 'Company', 'a'));
  principals.set('nested-person', principal('nested-person', 'Person', 'nested', 'nested-user'));
  users.set('nested-user', user('nested-user'));
  const authorization = new AuthorizationService(store);
  await run('panoptes', async () => {
    for (const [id, visible] of [
      ['a-user', ['pentagon', 'a', 'a-superuser', 'a-ordinary', 'nested', 'nested-person']],
      ['nested-user', ['pentagon', 'a', 'nested', 'nested-person']],
    ]) {
      const actor = subject(id, 'User');
      const visiblePrincipals = [...principals.values()]
        .filter((record) => record.principalType === 'Company' || visible.includes(record.id))
        .map((record) => record.id);
      const permissions = authorization.sessionPermissions(actor);
      const authenticated = { ...actor, permissions };
      assert.equal(permissions.entityOperationScopes.panoptes['sys-principals'].read, 'scoped');
      assert.equal(permissions.entityOperationScopes.panoptes['sys-users'].create, 'none');
      assert.deepEqual(
        (
          await authorization.filterListItems(authenticated, 'sys-principals', [
            ...principals.values(),
          ])
        ).map(({ id }) => id),
        visiblePrincipals,
      );
      assert.deepEqual(
        (await authorization.filterListItems(authenticated, 'sys-users', [...users.values()])).map(
          ({ id }) => id,
        ),
        [id],
      );
      for (const row of principals.values()) {
        assert.equal(
          await authorization.can('read', authenticated, 'sys-principals', row),
          visiblePrincipals.includes(row.id),
        );
        assert.equal(
          await authorization.can('update', authenticated, 'sys-principals', row),
          false,
        );
      }
      assert.equal(
        await authorization.can('update', authenticated, 'sys-users', users.get(id)),
        true,
      );
    }
  });
});

test('Save enforces contextual forward and inverse Reference eligibility on final records', async (t) => {
  const { principals, users, store } = fixture();
  store.collectionForObjectKey = (key) =>
    key === 'sys-principals' ? principals : key === 'sys-users' ? users : null;
  store.extensionRecord = () => undefined;
  const { assertSavingReferencePolicies } =
    await import('../dist/services/sysbo/reference-policy.js');
  const authorization = new AuthorizationService(store);
  const actor = subject('s');
  const admin = subject('admin', 'Admin');
  const asUser = (user) =>
    apiContextRuntime.setUser({ ...user, permissions: authorization.sessionPermissions(user) });
  const originalRule = panoptesPolicy.fieldRestriction;
  t.mock.method(panoptesPolicy, 'fieldRestriction', (actor, storage, entity, key, mode, record) => {
    // Synthetic scenario exercises the existing production policy dispatch,
    // without modifying the canonical metadata or actual Panoptes rules.
    if (actor.role === 'Superuser' && record.name === 'Restricted') {
      if (entity === 'sys-principals' && key === 'parentId')
        return { reference: { field: 'principalType', values: ['Group'] } };
      if (entity === 'sys-users' && key === 'principalId')
        return { reference: { field: 'principalType', values: ['Company'] } };
    }
    return originalRule(actor, storage, entity, key, mode, record);
  });
  for (const [platform, user] of [
    ['panoptes', actor],
    ['panoptes', admin],
    ['protocrm', actor],
  ]) {
    await run(platform, async () => {
      asUser(user);
      const metadata = apiContextRuntime.entityMetadata('sys-principals');
      const row = principals.get('phoenix-ordinary');
      const changed = { ...row, name: 'Restricted' };
      await assertSavingReferencePolicies(store, metadata, row, row, { name: 'Edited' });
      const userMetadata = apiContextRuntime.entityMetadata('sys-users');
      const account = { ...users.get('ordinary'), principalId: row.id };
      await assertSavingReferencePolicies(store, userMetadata, account, account, {});
      const saves = [
        () => assertSavingReferencePolicies(store, metadata, changed, row, { name: changed.name }),
        () =>
          assertSavingReferencePolicies(
            store,
            userMetadata,
            { ...account, name: changed.name },
            account,
            { name: changed.name },
          ),
      ];
      for (const save of saves) {
        if (platform === 'panoptes' && user.role === 'Superuser')
          await assert.rejects(save(), /Record Saving Reference is not eligible/);
        else await save();
      }
    });
  }
});

test('Inverse unlink uses the proposed owner record and contextual requiredness, not canonical requiredness alone', async (t) => {
  const { principals, users, store } = fixture();
  store.collectionForObjectKey = (key) =>
    key === 'sys-principals' ? principals : key === 'sys-users' ? users : null;
  store.extensionRecord = () => undefined;
  const { saveInverseReferences } =
    await import('../dist/services/sysbo/inverse-reference-saving.js');
  const authorization = new AuthorizationService(store);
  const originalRule = panoptesPolicy.fieldRestriction;
  let required;
  let canonicalRequired = true;
  let nullable = true;
  const originalMetadata = apiContextRuntime.entityMetadata.bind(apiContextRuntime);
  t.mock.method(apiContextRuntime, 'entityMetadata', (key) => {
    const metadata = originalMetadata(key);
    if (key !== 'sys-principals') return metadata;
    return {
      ...metadata,
      fieldDefinition: {
        ...metadata.fieldDefinition,
        userId: { ...metadata.fieldDefinition.userId, required: canonicalRequired, nullable },
      },
    };
  });
  t.mock.method(panoptesPolicy, 'fieldRestriction', (actor, storage, entity, key, mode, record) => {
    if (
      entity === 'sys-principals' &&
      key === 'userId' &&
      mode === 'edit' &&
      required !== undefined
    ) {
      assert.equal(record.id, 'phoenix-ordinary');
      assert.equal(record.userId, null);
      return { required };
    }
    return originalRule(actor, storage, entity, key, mode, record);
  });
  const actor = subject('s');
  const admin = subject('admin', 'Admin');
  for (const scenario of [
    { platform: 'panoptes', user: actor, rule: false, allowed: true },
    { platform: 'panoptes', user: actor, rule: true, canonical: false, allowed: false },
    { platform: 'panoptes', user: actor, rule: false, nullable: false, allowed: false },
    { platform: 'panoptes', user: actor, rule: undefined, allowed: false },
    { platform: 'panoptes', user: admin, rule: false, allowed: false },
    { platform: 'protocrm', user: actor, rule: false, allowed: false },
    { platform: 'protocrm', user: actor, rule: false, canonical: false, allowed: true },
  ]) {
    required = scenario.rule;
    canonicalRequired = scenario.canonical ?? true;
    nullable = scenario.nullable ?? true;
    principals.set('phoenix-ordinary', {
      ...principals.get('phoenix-ordinary'),
      userId: 'ordinary',
    });
    let writes = 0;
    await run(scenario.platform, async () => {
      apiContextRuntime.setUser({
        ...scenario.user,
        permissions: authorization.sessionPermissions(scenario.user),
      });
      const metadata = apiContextRuntime.entityMetadata('sys-users');
      const unlink = () =>
        saveInverseReferences(
          store,
          metadata.key,
          metadata.fieldDefinition,
          users.get('ordinary'),
          { principalId: null },
          async (key, id, changes) => {
            assert.equal(key, 'sys-principals');
            assert.equal(id, 'phoenix-ordinary');
            assert.deepEqual(changes, { userId: null });
            writes++;
            principals.set(id, { ...principals.get(id), ...changes });
          },
        );
      if (scenario.allowed) await unlink();
      else await assert.rejects(unlink(), /Inverse Reference cannot be unlinked/);
    });
    assert.equal(writes, scenario.allowed ? 1 : 0);
    assert.equal(principals.get('phoenix-ordinary').userId, scenario.allowed ? null : 'ordinary');
  }
});

test('Related collection unlink uses the same contextual requiredness on the proposed child', async (t) => {
  const { principals, users, store } = fixture();
  store.collectionForObjectKey = (key) =>
    key === 'sys-principals' ? principals : key === 'sys-users' ? users : null;
  store.extensionRecord = () => undefined;
  const { createSavingEffects, stageRelatedCollectionWrites, finalizeSavingEffects } =
    await import('../dist/services/sysbo/related-collection-saving.js');
  const authorization = new AuthorizationService(store);
  const actor = subject('s');
  let required;
  let canonicalRequired = true;
  const originalMetadata = apiContextRuntime.entityMetadata.bind(apiContextRuntime);
  const originalRule = panoptesPolicy.fieldRestriction;
  t.mock.method(apiContextRuntime, 'entityMetadata', (key) => {
    const metadata = originalMetadata(key);
    if (key !== 'sys-principals') return metadata;
    return {
      ...metadata,
      fieldDefinition: {
        ...metadata.fieldDefinition,
        parentId: { ...metadata.fieldDefinition.parentId, required: canonicalRequired },
      },
      relationships: {
        ...metadata.relationships,
        parent: {
          ...metadata.relationships.parent,
          policies: {
            ...metadata.relationships.parent.policies,
            collectionWrite: { kind: 'children', remove: 'unlink' },
          },
        },
      },
    };
  });
  t.mock.method(panoptesPolicy, 'fieldRestriction', (actor, storage, entity, key, mode, record) => {
    if (entity === 'sys-principals' && key === 'parentId' && mode === 'edit') {
      assert.equal(record.id, 'phoenix-unlinked');
      assert.equal(record.parentId, null);
      return { required };
    }
    return originalRule(actor, storage, entity, key, mode, record);
  });
  for (const scenario of [
    { platform: 'panoptes', rule: false, allowed: true },
    { platform: 'panoptes', rule: true, canonical: false, allowed: false },
    { platform: 'protocrm', rule: false, allowed: false },
  ]) {
    required = scenario.rule;
    canonicalRequired = scenario.canonical ?? true;
    principals.set('phoenix-unlinked', {
      ...principals.get('phoenix-unlinked'),
      parentId: 'phoenix-group',
    });
    let writes = 0;
    await run(scenario.platform, async () => {
      apiContextRuntime.setUser({ ...actor, permissions: authorization.sessionPermissions(actor) });
      const entityNode = apiContextRuntime
        .getContext()
        .getNode('$entities', apiContextRuntime.currentLevel())
        .getChild('sysPrincipals');
      const collection = entityNode
        .getChild('ui-metadata')
        .getChild('record')
        .getChild('relatedCollections')
        .addChild('testChildren', {
          label: 'Test children',
          entityKey: 'sys-principals',
          source: {
            kind: 'entity-query',
            relationshipKey: 'parent',
            filterField: 'parentId',
            currentField: 'id',
            pageSize: 100,
          },
        });
      const service = {
        get: async (id) => principals.get(id),
        persistRelatedRecord: async (current, values, changes) => {
          assert.equal(current.id, 'phoenix-unlinked');
          assert.deepEqual(values, {});
          assert.deepEqual(changes, { parentId: null });
          writes++;
          const saved = { ...current, ...changes };
          principals.set(current.id, saved);
          return { saved, confirm: async () => saved };
        },
      };
      try {
        const unlink = async () => {
          const ownerKey = 'sys-principals';
          const owner = principals.get('phoenix-group');
          const actor = { userId: 's', source: 'user' };
          const access = {
            services: new Map([[ownerKey, service]]),
            authorize: async () => {},
          };
          const effects = createSavingEffects();
          await stageRelatedCollectionWrites(
            store,
            ownerKey,
            owner,
            { testChildren: { rows: [] } },
            actor,
            access,
            effects,
          );
          await finalizeSavingEffects(store, ownerKey, owner, actor, access, {}, effects);
        };
        if (scenario.allowed) await unlink();
        else await assert.rejects(unlink(), /Related record cannot be unlinked/);
      } finally {
        collection.delete();
      }
    });
    assert.equal(writes, scenario.allowed ? 1 : 0);
    assert.equal(
      principals.get('phoenix-unlinked').parentId,
      scenario.allowed ? null : 'phoenix-group',
    );
  }
});

test('creator authorization uses immutable identity, including a pending Panoptes User', async () => {
  const { store, users } = fixture();
  const authorization = new AuthorizationService(store);
  const repository = new InMemoryRepository(users, sysBOUsersMetadata);
  const creator = authenticatedAuditActor('s', 'Original username');
  const actor = { ...subject('s', 'Superuser', 'panoptes'), userName: 'Renamed' };
  await run('panoptes', async () => {
    const created = await repository.create(
      { name: 'New unassociated User', role: 'User', enabled: true, createdById: 'p' },
      creator,
      (candidate) => ({ ...candidate, platformId: 'panoptes' }),
    );
    assert.equal(created.createdById, 's');
    assert.equal(created.createdBy, 'Original username');
    const updated = await repository.update(
      created.id,
      { createdById: 'p', createdBy: 'Forged creator' },
      authenticatedAuditActor('p', 'Other actor'),
    );
    assert.equal(updated.createdById, 's');
    assert.equal(updated.createdBy, 'Original username');
    assert.equal(updated.updatedBy, 'Other actor');
    assert.equal(Object.hasOwn(sanitize(updated, sysBOUsersMetadata), 'createdById'), false);
    const legacy = { ...user('legacy'), platformId: 'panoptes', createdBy: actor.userName };
    const foreign = {
      ...user('foreign'),
      platformId: 'panoptes',
      createdById: 'p',
      updatedBy: actor.userName,
    };
    const inaccessible = { ...updated, platformId: 'protocrm' };
    for (const [row, expected] of [
      [updated, true],
      [legacy, false],
      [foreign, false],
      [inaccessible, false],
    ]) {
      assert.equal(await authorization.can('read', actor, 'sys-users', row), expected);
      assert.deepEqual(
        await authorization.filterListItems(actor, 'sys-users', [row]),
        expected ? [row] : [],
      );
    }
    assert.equal(await authorization.can('read', subject('p'), 'sys-users', updated), false);
    assert.equal(await authorization.can('update', actor, 'sys-users', updated), true);
    assert.equal(await authorization.can('update', subject('p'), 'sys-users', updated), false);
    assert.equal(await authorization.can('delete', actor, 'sys-users', updated), true);
    assert.equal(await authorization.can('delete', subject('p'), 'sys-users', updated), false);
    const listed = await repository.list(
      { page: 1, pageSize: 10, direction: 'asc', filters: { name: 'New unassociated' } },
      (items) => authorization.filterListItems(actor, 'sys-users', items),
    );
    assert.deepEqual(
      listed.items.map((row) => row.id),
      [created.id],
    );
    const filtered = await repository.list(
      { page: 1, pageSize: 10, direction: 'asc', filters: { name: 'No match' } },
      (items) => authorization.filterListItems(actor, 'sys-users', items),
    );
    assert.equal(filtered.total, 0);
    const system = await repository.create(
      { name: 'System generated', role: 'User', enabled: true, createdById: 's' },
      SYSTEM_AUDIT_ACTOR,
    );
    assert.equal(system.createdById, null);
  });
});

test('creator visibility is generic but preserves denied collection and platform access', async () => {
  const { store } = fixture();
  const authorization = new AuthorizationService(store);
  const ordinary = subject('ordinary', 'User', 'protocrm');
  const own = { ...user('new'), platformId: 'protocrm', createdById: 'ordinary' };
  await run('protocrm', async () => {
    const actor = { ...ordinary, permissions: authorization.sessionPermissions(ordinary) };
    for (const [key, expected] of [
      ['sys-users', true],
      ['sys-principals', true],
      ['sys-licenses', true],
      ['sys-applications', false],
      ['sys-ext-auth-providers', false],
      ['sys-configurations', false],
      ['sys-guards', false],
    ]) {
      assert.equal(await authorization.can('read', actor, key, own), expected, key);
      assert.deepEqual(
        await authorization.filterListItems(actor, key, [own]),
        expected ? [own] : [],
        key,
      );
    }
    const guest = subject('ordinary', 'Guest', 'protocrm');
    assert.equal(await authorization.can('read', guest, 'sys-users', own), false);
    const missing = { ...actor, permissions: { ...actor.permissions, platforms: {} } };
    assert.equal(await authorization.can('read', missing, 'sys-users', own), false);
    assert.equal(
      await authorization.can('read', actor, 'sys-users', { ...own, platformId: 'panoptes' }),
      false,
    );
  });
});

test('creator identity survives JSON persistence without guessing historical ownership', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'creator-visibility-'));
  try {
    const persistence = new JsonFilePersistence(join(directory, 'database.json'));
    const state = emptyDatabaseState();
    const repository = new InMemoryRepository(state.sysUsers, sysBOUsersMetadata);
    const id = '12345678-1234-4234-8234-123456789012';
    const created = await repository.create(
      { name: 'New User', email: 'new@example.test', role: 'User', enabled: true },
      authenticatedAuditActor(id, 'Creator'),
    );
    state.sysUsers.set('legacy', { ...user('legacy'), createdBy: 'Creator' });
    await persistence.save(state);
    const loaded = await persistence.load();
    assert.equal(loaded.sysUsers.get(created.id).createdById, id);
    assert.equal(loaded.sysUsers.get(created.id).createdBy, 'Creator');
    assert.equal(Object.hasOwn(loaded.sysUsers.get('legacy'), 'createdById'), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('Panoptes initial association authorizes only an owned unassociated ordinary User', async () => {
  const { store, users, principals } = fixture();
  const authorization = new AuthorizationService(store);
  const actor = subject('s');
  const base = { ...user('pending'), platformId: 'panoptes', createdById: 's' };
  await run('panoptes', async () => {
    for (const [row, eligible] of [
      [base, true],
      [{ ...base, createdById: 'p', createdBy: 's' }, false],
      [{ ...base, createdById: undefined, createdBy: 's' }, false],
      [{ ...base, role: 'Superuser' }, false],
      [{ ...base, platformId: 'protocrm' }, false],
    ]) {
      users.set(row.id, row);
      assert.equal(await authorization.can('update', actor, 'sys-users', row), eligible);
      assert.equal(authorization.allowsPlatformIdentityEndpoint(actor, 'sys-users', row), eligible);
      assert.equal(await authorization.can('delete', actor, 'sys-users', row), eligible);
    }
    users.set(base.id, base);
    principals.set('foreign-link', principal('foreign-link', 'Person', 'pentagon', base.id));
    assert.equal(await authorization.can('read', actor, 'sys-users', base), false);
    assert.deepEqual(await authorization.filterListItems(actor, 'sys-users', [base]), []);
    assert.equal(await authorization.can('update', actor, 'sys-users', base), false);
    assert.equal(await authorization.can('delete', actor, 'sys-users', base), false);
    principals.set('ambiguous-link', principal('ambiguous-link', 'Person', 'phoenix', base.id));
    assert.equal(await authorization.can('read', actor, 'sys-users', base), false);
    assert.equal(await authorization.can('update', actor, 'sys-users', base), false);
    principals.delete('foreign-link');
    principals.delete('ambiguous-link');
    assert.equal(await authorization.can('read', actor, 'sys-users', base), true);
    assert.equal(await authorization.can('update', actor, 'sys-users', base), true);
    assert.equal(await authorization.can('update', subject('p'), 'sys-users', base), false);
  });
  await run('protocrm', async () => {
    assert.equal(authorization.allowsPlatformIdentityEndpoint(actor, 'sys-users', base), false);
  });
});

test('Creator visibility preserves read without overriding delegated mutation boundaries or initial association', async () => {
  const { store, users, principals } = fixture();
  const authorization = new AuthorizationService(store);
  const actor = subject('s', 'Superuser', 'panoptes');
  const authenticated = { ...actor, permissions: authorization.sessionPermissions(actor) };
  const pending = { ...user('pending'), platformId: 'panoptes', createdById: 's' };
  const foreignPrincipal = {
    ...principals.get('b-ordinary'),
    createdById: 's',
    platformId: 'panoptes',
  };
  principals.set(foreignPrincipal.id, foreignPrincipal);
  users.set(pending.id, pending);

  await run('panoptes', async () => {
    const expectRead = async (key, row, expected, subject = authenticated) => {
      assert.equal(await authorization.can('read', subject, key, row), expected);
      assert.deepEqual(
        await authorization.filterListItems(subject, key, [row]),
        expected ? [row] : [],
      );
    };
    await expectRead('sys-users', pending, true);
    assert.equal(await authorization.can('update', authenticated, 'sys-users', pending), true);
    assert.equal(await authorization.can('delete', authenticated, 'sys-users', pending), true);
    await expectRead('sys-principals', foreignPrincipal, true);
    assert.equal(
      await authorization.can('update', authenticated, 'sys-principals', foreignPrincipal),
      false,
    );
    assert.equal(
      await authorization.can('delete', authenticated, 'sys-principals', foreignPrincipal),
      false,
    );
    // No special record decision for Licenses: ordinary creator visibility still applies.
    await expectRead('sys-licenses', { ...pending, id: 'own-license' }, true);

    // The pending-account exception must not bypass a denied collection grant.
    const permissions = authenticated.permissions;
    const common = permissions.platforms.common;
    const deniedCollection = {
      ...authenticated,
      permissions: {
        ...permissions,
        platforms: {
          ...permissions.platforms,
          common: {
            ...common,
            entities: {
              ...common.entities,
              'sys-users': { ...common.entities['sys-users'], read: false },
            },
          },
        },
      },
    };
    await expectRead('sys-users', pending, false, deniedCollection);
    assert.equal(await authorization.can('update', deniedCollection, 'sys-users', pending), false);
    assert.equal(await authorization.can('delete', deniedCollection, 'sys-users', pending), false);

    const elevated = { ...pending, role: 'Superuser' };
    users.set(pending.id, elevated);
    await expectRead('sys-users', elevated, false);
    users.set(pending.id, pending);

    // A lost organizational scope revokes the special access, even to own records.
    principals.delete('spiros');
    await expectRead('sys-users', pending, false);
    assert.equal(await authorization.can('update', authenticated, 'sys-users', pending), false);
    assert.equal(await authorization.can('delete', authenticated, 'sys-users', pending), false);
  });
});

test('Universal creator mutations are independent of current ordinary role grants and username', async () => {
  const { store } = fixture();
  const authorization = new AuthorizationService(store);
  for (const role of ['User', 'Superuser']) {
    for (const platform of [null, 'protocrm', 'panoptes']) {
      const actor = subject('ordinary', role, platform);
      // Common and protoCRM have no special Panoptes identity scope.
      await run(platform === 'panoptes' ? null : platform, async () => {
        const authenticated = { ...actor, permissions: authorization.sessionPermissions(actor) };
        const own = {
          ...user('created'),
          platformId: platform,
          createdById: actor.userId,
          createdBy: 'Previous username',
          updatedBy: 'Another updater',
        };
        for (const key of ['sys-users', 'sys-principals', 'sys-licenses']) {
          assert.equal(await authorization.can('create', authenticated, key), false);
          assert.deepEqual(await authorization.capabilities(authenticated, key, own), {
            read: true,
            create: false,
            update: true,
            delete: true,
          });
          for (const foreign of [
            { ...own, createdById: 'other', createdBy: actor.userName },
            { ...own, createdById: undefined, createdBy: actor.userName },
          ]) {
            assert.equal(await authorization.can('update', authenticated, key, foreign), false);
            assert.equal(await authorization.can('delete', authenticated, key, foreign), false);
          }
        }
        assert.equal(
          await authorization.can('delete', authenticated, 'sys-users', {
            ...own,
            id: actor.userId,
          }),
          false,
        );
        assert.equal(
          await authorization.can('update', authenticated, 'sys-configurations', own),
          false,
        );
        assert.equal(
          await authorization.can('delete', authenticated, 'sys-ext-auth-providers', own),
          false,
        );
        if (platform !== null) {
          const foreign = { ...own, platformId: platform === 'panoptes' ? 'protocrm' : 'panoptes' };
          assert.equal(
            await authorization.can('update', authenticated, 'sys-users', foreign),
            false,
          );
          assert.equal(
            await authorization.can('delete', authenticated, 'sys-users', foreign),
            false,
          );
        }
        // Existing last-updater fallback is independent and is not extended to User deletion.
        const lastUpdated = { ...own, createdById: 'other', updatedBy: actor.userName };
        assert.equal(
          await authorization.can('update', authenticated, 'sys-principals', lastUpdated),
          role === 'User',
        );
        assert.equal(
          await authorization.can('delete', authenticated, 'sys-users', lastUpdated),
          false,
        );
      });
    }
  }
});

test('Creator deletion checks the metadata-driven dependent mutation, not just the root', async () => {
  const { store, users, principals } = fixture();
  const actor = subject('ordinary', 'User', 'protocrm');
  const root = {
    ...user('owned'),
    createdById: actor.userId,
    platformId: 'protocrm',
    updatedBy: 'other',
  };
  users.set(root.id, root);
  const related = {
    ...principal('dependent', 'Person', null, root.id),
    platformId: 'protocrm',
    createdById: 'other',
    createdBy: 'other',
    updatedBy: 'other',
  };
  principals.clear();
  principals.set(related.id, related);
  const integrity = new RelationshipIntegrityService({
    ...store,
    collectionForObjectKey: (key) =>
      key === 'sys-users' ? users : key === 'sys-principals' ? principals : null,
    deleteRecordExtensions: () => {},
  });
  const authorization = new AuthorizationService(store);
  await run('protocrm', async () => {
    assert.equal(await authorization.can('delete', actor, 'sys-users', root), true);
    const authorize = authorization.creatorDeletionEffects(actor, 'sys-users', root);
    assert.equal(typeof authorize, 'function');
    await assert.rejects(() => integrity.applyDeletePolicies('sys-users', root.id, authorize));
    assert.equal(related.userId, root.id);
    related.createdById = actor.userId;
    await integrity.applyDeletePolicies('sys-users', root.id, authorize);
    assert.equal(related.userId, null);
  });
});

test('Ordinary deletion authority is unchanged by creator ownership', async () => {
  const { store, principals } = fixture();
  const authorization = new AuthorizationService(store);
  const integrity = new RelationshipIntegrityService({
    ...store,
    collectionForObjectKey: (key) => (key === 'sys-principals' ? principals : null),
    deleteRecordExtensions: () => {},
  });
  await run('protocrm', async () => {
    for (const [role, owned, ordinary, requiresChecks] of [
      ['User', true, true, false],
      ['User', false, true, false],
      ['User', true, false, true],
      ['Superuser', true, true, true],
      ['Admin', true, false, false],
    ]) {
      const actor = subject('ordinary', role, 'protocrm');
      const root = {
        ...principal('root', 'Company', null, null, null),
        platformId: 'protocrm',
        createdById: owned ? actor.userId : 'other',
        createdBy: 'previous name',
        updatedBy: ordinary ? actor.userName : 'other',
      };
      const child = {
        ...principal('child', 'Person', root.id, null, null),
        platformId: 'protocrm',
        createdById: 'other',
        createdBy: 'other',
        updatedBy: 'other',
      };
      principals.clear();
      principals.set(root.id, root);
      principals.set(child.id, child);
      assert.equal(await authorization.can('delete', actor, 'sys-principals', root), true);
      const authorize = authorization.creatorDeletionEffects(actor, 'sys-principals', root);
      assert.equal(typeof authorize === 'function', requiresChecks, `${role}/${owned}/${ordinary}`);
      if (requiresChecks) {
        await assert.rejects(() =>
          integrity.applyDeletePolicies('sys-principals', root.id, authorize),
        );
        assert.equal(child.parentId, root.id);
      } else {
        await integrity.applyDeletePolicies('sys-principals', root.id, authorize);
        assert.equal(child.parentId, null);
      }
    }
  });
});

test('Panoptes creator-only deletion retains dependent authorization checks', async () => {
  const { store, users } = fixture();
  const authorization = new AuthorizationService(store);
  const actor = subject('s', 'Superuser', 'panoptes');
  const pending = {
    ...user('pending'),
    platformId: 'panoptes',
    createdById: actor.userId,
    createdBy: actor.userName,
    updatedBy: actor.userName,
  };
  users.set(pending.id, pending);
  await run('panoptes', async () => {
    assert.equal(await authorization.can('delete', actor, 'sys-users', pending), true);
    assert.equal(
      typeof authorization.creatorDeletionEffects(actor, 'sys-users', pending),
      'function',
    );
  });
});

test('Universal creator Update never permits changing a User role', async () => {
  const { store } = fixture();
  const authorization = new AuthorizationService(store);
  await run('protocrm', async () => {
    const actor = subject('ordinary', 'User', 'protocrm');
    const record = { ...user('owned'), createdById: actor.userId, platformId: 'protocrm' };
    await authorization.assertCanUpdate(actor, 'sys-users', record, { description: 'Edited' });
    await authorization.assertCanUpdate(actor, 'sys-users', record, { role: 'User' });
    await assert.rejects(
      authorization.assertCanUpdate(actor, 'sys-users', record, { role: 'Admin' }),
      /Only an Admin may change a user role/,
    );
  });
});

test('resolved permission projections reuse only the same committed revision and identity', () => {
  const { principals, store } = fixture();
  let revision = 1;
  Object.defineProperty(store, 'authorizationRevision', { get: () => revision });
  const authorization = new AuthorizationService(store);
  const actor = subject('a-super');
  const original = authorization.sessionPermissions(actor);
  const first = authorization.refreshSessionPermissions(actor, original, 'request');
  assert.strictEqual(authorization.refreshSessionPermissions(actor, original, 'request'), first);
  assert.equal(first.entityOperationScopes.panoptes['sys-principals'].create, 'scoped');
  const report = authorization.refreshSessionPermissions(actor, original, 'session');
  assert.notStrictEqual(report, first);
  assert.ok(report.platformRecordScopeRevisions.panoptes);
  assert.strictEqual(authorization.refreshSessionPermissions(actor, original, 'request'), first);
  principals.delete('a-superuser');
  revision++;
  const refreshed = authorization.refreshSessionPermissions(actor, original, 'request');
  assert.notStrictEqual(refreshed, first);
  assert.equal(refreshed.entityOperationScopes.panoptes['sys-principals'].create, 'none');
  assert.equal(refreshed.entityOperationScopes.panoptes['sys-users'].update, 'scoped');
  assert.equal(first.entityOperationScopes.panoptes['sys-principals'].create, 'scoped');
});

test('Full and None reports agree with actual record enforcement across contexts, and Scoped survives nested API projection', async () => {
  const { principals, users, store } = fixture();
  const authorization = new AuthorizationService(store);
  for (const [id, role] of [
    ['admin', 'Admin'],
    ['a-super', 'Superuser'],
    ['a-user', 'User'],
    ['unlinked', 'Superuser'],
  ]) {
    const actor = subject(id, role);
    const permissions = authorization.sessionPermissions(actor);
    const authenticated = { ...actor, permissions };
    for (const [context, scopes] of Object.entries(permissions.entityOperationScopes)) {
      await run(context === 'common' ? null : context, async () => {
        for (const [key, operations] of Object.entries(scopes)) {
          const records =
            key === 'sys-users'
              ? [...users.values()]
              : key === 'sys-principals'
                ? [...principals.values()]
                : [{ id: 'foreign', updatedBy: 'other' }];
          for (const [action, scope] of Object.entries(operations)) {
            if (action === 'create') {
              assert.equal(
                await authorization.can(action, authenticated, key),
                scope !== 'none',
                `${id}:${context}:${key}:${action}`,
              );
            } else if (scope !== 'scoped') {
              for (const record of records)
                assert.equal(
                  await authorization.can(action, authenticated, key, record),
                  scope === 'full',
                  `${id}:${context}:${key}:${action}:${record.id}`,
                );
            }
          }
        }
      });
    }
  }
  const { collectAuthorizedRelatedCandidates, resolveRelatedCollections } =
    await import('../dist/services/sysbo/related-collection-resolution.js');
  await run('protocrm', async () => {
    const inspector = subject('admin', 'Admin');
    const target = users.get('a-super');
    const readers = new Map([
      [
        'user-platform-permissions',
        async (query) =>
          collectAuthorizedRelatedCandidates(
            query,
            await authorization.userPlatformPermissions(query.subject, query.owner.id),
          ),
      ],
    ]);
    const result = await resolveRelatedCollections(
      'sys-users',
      target,
      allSysBOUIMetadata['sys-users'],
      'platformPermissions',
      readers,
      inspector,
    );
    const collection = result.platformPermissions;
    assert.equal(collection.complete, true);
    const row = collection.rows.find((row) => row.id === 'panoptes');
    const grants = row.entities.find((entity) => entity.id === 'sys-principals');
    assert.equal(grants.read, 'scoped');
    assert.equal(grants.create, 'scoped');
    assert.equal(grants.update, 'scoped');
    assert.equal(grants.delete, 'scoped');
    assert.equal(Object.keys(grants).length, 8);
    assert.equal(grants.__ownerCollectionPermissions.length, 3);
    assert.ok(grants.__ownerCollectionPermissions.every((path) => path.edit.scope === 'none'));
    assert.equal(grants.__fieldExplanations.create[0].code, 'panoptesPrincipalCreate');
    assert.equal(row.__fieldExplanations.execution[0].code, 'platformExecution');
    assert.equal(row.__fieldExplanations.administration[0].code, 'administrationReadOnly');
    const common = collection.rows.find((row) => row.id === 'common');
    assert.equal(common.entities.find((entity) => entity.id === 'sys-principals').create, 'none');
  });
});

test('Owner-mediated collection admission uses actual platform policy and complete membership', async () => {
  const { principals, store } = fixture();
  const authorization = new AuthorizationService(store);
  const {
    collectAuthorizedRelatedCandidates,
    resolveRelatedCollections,
    resolveDraftRelatedCollections,
  } = await import('../dist/services/sysbo/related-collection-resolution.js');
  const ui = allSysBOUIMetadata['sys-principals'];
  const owner = principals.get('phoenix-ordinary');
  const link = { id: 'link', principalId: owner.id, emailAddressId: 'email' };
  const email = { id: 'email', address: 'contact@example.test', name: 'contact@example.test' };
  const read = async (
    actor,
    candidates,
    hiddenSource = false,
    hiddenTarget = false,
    currentOwner = owner,
  ) => {
    const readers = new Map([
      [
        'sys-principal-email-addresses',
        (query) =>
          collectAuthorizedRelatedCandidates(
            {
              ...query,
              present: hiddenSource ? async () => null : query.present,
            },
            candidates,
          ),
      ],
    ]);
    const result = await resolveRelatedCollections(
      'sys-principals',
      currentOwner,
      ui,
      'emailAddresses',
      readers,
      actor,
      undefined,
      authorization,
      undefined,
      async () => (hiddenTarget ? null : email),
    );
    return result.emailAddresses;
  };
  await run('panoptes', async () => {
    const admin = subject('admin', 'Admin');
    const delegated = subject('s');
    assert.equal(await authorization.can('update', delegated, 'sys-principals', owner), true);
    assert.equal((await read(admin, [])).writeAllowed, true);
    assert.equal((await read(admin, [link])).writeAllowed, true);
    for (const [hiddenSource, hiddenTarget] of [
      [true, false],
      [false, true],
    ]) {
      const denied = await read(admin, [link], hiddenSource, hiddenTarget);
      assert.equal(denied.complete, true);
      assert.equal(denied.total, 0);
      assert.deepEqual(denied.rows, []);
      assert.equal(denied.writeAllowed, false);
      assert.equal(Object.hasOwn(denied, 'allMembersVisible'), false);
    }
    assert.equal((await read(delegated, [])).writeAllowed, false);
    const adminDraft = await resolveDraftRelatedCollections(
      'sys-principals',
      ui,
      admin,
      authorization,
    );
    const delegatedDraft = await resolveDraftRelatedCollections(
      'sys-principals',
      ui,
      delegated,
      authorization,
    );
    for (const key of ['emailAddresses', 'telephoneNumbers', 'addresses']) {
      assert.equal(adminDraft[key].writeAllowed, true);
      assert.equal(delegatedDraft[key].writeAllowed, false);
      assert.deepEqual(adminDraft[key].rows, []);
    }
  });
  await run('protocrm', async () => {
    const admin = subject('admin', 'Admin');
    assert.equal((await read(admin, [link])).writeAllowed, true);
    const creator = { ...owner, createdById: 's' };
    principals.set(owner.id, creator);
    assert.equal(await authorization.can('update', subject('s'), 'sys-principals', creator), true);
    assert.equal((await read(subject('s'), [link], false, false, creator)).writeAllowed, true);
    const drafts = await resolveDraftRelatedCollections(
      'sys-principals',
      ui,
      subject('s'),
      authorization,
    );
    assert.equal(drafts.emailAddresses.writeAllowed, false, 'baseline Create remains denied');
  });
});

test('P2 explanations identify the resolved Company and reuse the operation-local scope', () => {
  const { principals, store, scopeReads } = fixture();
  principals.get('a').name = 'Pentagonaki';
  const actor = subject('a-super');
  const before = scopeReads();
  const decide = preparePanoptesScopedEligibility(actor, store);
  for (const entityKey of ['sys-users', 'sys-principals']) {
    const rule = decide({ action: 'create', entityKey, baseline: denyAll, creator: denyAll });
    const field = entityKey === 'sys-users' ? 'role' : 'principalType';
    assert.equal(rule.scope, 'scoped');
    assert.equal(rule.allows(), true);
    assert.equal(rule.explanations[0].organizationName, 'Pentagonaki');
    assert.deepEqual(
      rule.explanations[0].allowedValues,
      panoptesIdentityFieldRestriction(actor, entityKey, field, 'create', {}).allowedValues,
    );
    assert.ok(Object.isFrozen(rule.explanations));
    assert.ok(Object.isFrozen(rule.explanations[0].allowedValues));
  }
  const read = decide({
    action: 'read',
    entityKey: 'sys-principals',
    baseline: allowAll,
    creator: denyAll,
  });
  assert.equal(read.allows(principals.get('pentagon')), true);
  assert.equal(read.allows(principals.get('b')), true);
  assert.equal(read.allows(principals.get('b-ordinary')), false);
  assert.deepEqual(read.explanations, [
    { code: 'panoptesPrincipalRead', organizationName: 'Pentagonaki', alternativePath: [0] },
    { code: 'panoptesCompanyRead', alternativePath: [1] },
  ]);
  assert.equal(scopeReads() - before, 1);
});

test('P2 explanation projections follow target identity, context, promotion and committed scope changes', async () => {
  const { principals, users, store } = fixture();
  principals.get('phoenix').name = 'PHOENIX';
  principals.get('pentagon').name = 'PENTAGON';
  principals.get('a').name = 'Pentagonaki';
  let revision = 1;
  Object.defineProperty(store, 'authorizationRevision', { get: () => revision });
  const authorization = new AuthorizationService(store);
  const admin = subject('admin', 'Admin');
  const spiros = subject('s');
  const actor = subject('a-super');
  const reasons = (permissions, context, key, action) =>
    permissions.entityOperationExplanations[context][key][action];
  const initial = authorization.sessionPermissions(actor);
  assert.equal(reasons(initial, 'common', 'sys-users', 'create')[0].code, 'roleCreateDenied');
  const create = reasons(initial, 'panoptes', 'sys-users', 'create');
  assert.deepEqual(create[0], {
    code: 'panoptesUserCreate',
    organizationName: 'Pentagonaki',
    allowedValues: ['User'],
    enumKey: 'SysBOUserRole',
  });
  assert.ok(
    create.some((fact) => fact.code === 'fieldOptional' && fact.field.fieldKey === 'principalId'),
  );
  assert.ok(create.some((fact) => fact.code === 'proposedStateChecked'));
  assert.equal(
    reasons(authorization.sessionPermissions(spiros), 'panoptes', 'sys-users', 'create')[0]
      .organizationName,
    'PHOENIX',
  );
  assert.deepEqual(
    reasons(authorization.sessionPermissions(admin), 'common', 'sys-users', 'delete'),
    [{ code: 'allExceptSelf' }, { code: 'recordScopeChecked' }, { code: 'dataIntegrityChecked' }],
  );
  assert.deepEqual(
    effectiveUserPermissions(initial, 'panoptes').entityOperationExplanations,
    initial.entityOperationExplanations,
  );
  for (const [context, scopes] of Object.entries(initial.entityOperationScopes)) {
    assert.deepEqual(
      Object.keys(initial.entityOperationExplanations[context]),
      Object.keys(scopes),
    );
    for (const [key, operations] of Object.entries(scopes))
      for (const action of Object.keys(operations)) {
        const details = reasons(initial, context, key, action);
        assert.ok(isPermissionExplanations(details));
        assert.ok(details.every((reason) => reason.code !== 'scoped'));
      }
  }
  await run('panoptes', async () => {
    const rows = (inspector, target) => authorization.userPlatformPermissions(inspector, target);
    const createReason = (report) =>
      report
        .find((row) => row.id === 'panoptes')
        .entities.find((entity) => entity.id === 'sys-users').__fieldExplanations.create[0];
    assert.equal(createReason(await rows(admin, actor.userId)).organizationName, 'Pentagonaki');
    assert.equal(createReason(await rows(actor, actor.userId)).organizationName, 'Pentagonaki');
    // Other non-admin inspectors do not receive the target Company's name merely
    // by having authority to inspect its User. The rule and allowed values remain.
    assert.deepEqual(createReason(await rows(subject('p'), actor.userId)), {
      code: 'panoptesUserCreate',
      allowedValues: ['User'],
      enumKey: 'SysBOUserRole',
    });
    assert.equal(
      await authorization.can('update', actor, 'sys-principals', principals.get('a')),
      false,
    );
    assert.equal(
      await authorization.can('read', actor, 'sys-principals', principals.get('pentagon')),
      true,
    );
    assert.equal(
      await authorization.can('read', actor, 'sys-principals', principals.get('b')),
      true,
    );
    const ordinary = subject('a-user', 'User');
    assert.equal(
      reasons(authorization.sessionPermissions(ordinary), 'panoptes', 'sys-users', 'create')[0]
        .code,
      'roleCreateDenied',
    );
    users.set('a-user', { ...users.get('a-user'), role: 'Superuser' });
    revision++;
    const promoted = authorization.sessionPermissions(subject('a-user'));
    assert.equal(
      reasons(promoted, 'panoptes', 'sys-users', 'create')[0].organizationName,
      'Pentagonaki',
    );
    principals.get('a').name = 'Renamed company';
    revision++;
    const refreshed = authorization.refreshSessionPermissions(actor, initial);
    assert.equal(
      reasons(refreshed, 'panoptes', 'sys-users', 'create')[0].organizationName,
      'Renamed company',
    );
    assert.equal(
      reasons(initial, 'panoptes', 'sys-users', 'create')[0].organizationName,
      'Pentagonaki',
    );
    principals.delete('a-superuser');
    revision++;
    const invalid = authorization.refreshSessionPermissions(actor, initial);
    assert.equal(invalid.entityOperationScopes.panoptes['sys-users'].create, 'none');
    assert.deepEqual(reasons(invalid, 'panoptes', 'sys-users', 'create'), [
      { code: 'panoptesOrganizationUnavailable' },
    ]);
    const invalidUpdate = reasons(invalid, 'panoptes', 'sys-users', 'update');
    assert.deepEqual(invalidUpdate.slice(0, 2), [
      { code: 'panoptesOrganizationUnavailable' },
      { code: 'selfUpdate' },
    ]);
    assert.ok(
      !invalidUpdate.some(
        (fact) => fact.field?.condition?.kind === 'delegatedUser' && fact.field.condition.matches,
      ),
    );
    assert.ok(!invalidUpdate.some((fact) => fact.code === 'protectedAuthenticationFields'));
  });
});

// PERM-01: preserve the observable baseline before restructuring rule semantics.
test('PERM-01 account-only report, collection admission and concrete self authority remain distinct', async () => {
  const { users, store } = fixture();
  const authorization = new AuthorizationService(store);
  const account = { ...user('account-only'), platformId: 'unknown' };
  users.set(account.id, account);
  const actor = subject(account.id, account.role, account.platformId);
  const authenticated = { ...actor, permissions: authorization.sessionPermissions(actor) };
  const admin = subject('admin', 'Admin');
  await run(null, async () => {
    assert.deepEqual(AuthorizationService.allowedPlatformIds(authenticated), []);
    const report = await authorization.userPlatformPermissions(authenticated, account.id);
    assert.deepEqual(report, await authorization.userPlatformPermissions(admin, account.id));
    assert.deepEqual(
      report.map((row) => row.id),
      ['common'],
    );
    const [common] = report;
    assert.deepEqual(
      [common.execution, common.inspection, common.modification],
      [null, null, null],
    );
    const row = common.entities.find((entry) => entry.id === 'sys-users');
    assert.deepEqual(
      [row.read, row.create, row.update, row.delete],
      ['scoped', 'none', 'scoped', 'none'],
    );
    assert.deepEqual(await authorization.capabilities(authenticated, 'sys-users'), {
      read: true,
      create: false,
      update: false,
      delete: false,
    });
    assert.deepEqual(await authorization.capabilities(authenticated, 'sys-users', account), {
      read: true,
      create: false,
      update: true,
      delete: false,
    });
    assert.deepEqual(
      await authorization.filterListItems(authenticated, 'sys-users', [...users.values()]),
      [account],
    );
    assert.equal(
      await authorization.can('update', authenticated, 'sys-users', users.get('s')),
      false,
    );
    await assert.rejects(
      authorization.assertCanUpdate(authenticated, 'sys-users', account, { role: 'Admin' }),
      /Only an Admin may change a user role/,
    );
    for (const entity of common.entities.filter((entry) => entry.id !== 'sys-users')) {
      for (const action of ['read', 'create', 'update', 'delete']) {
        assert.equal(entity[action], 'none', `${entity.id}:${action}`);
        assert.equal(await authorization.can(action, authenticated, entity.id), false);
      }
    }
    await assert.rejects(
      authorization.userPlatformPermissions(authenticated, 's'),
      /not authorized/,
    );
    users.set(account.id, { ...account, enabled: false });
    assert.deepEqual(await authorization.userPlatformPermissions(admin, account.id), []);
    assert.deepEqual(await authorization.userPlatformPermissions(admin, 'missing'), []);
  });
});

test('PERM-01 all three internal contact bindings distinguish direct Create from owner-mediated admission', async () => {
  const { principals, store } = fixture();
  const authorization = new AuthorizationService(store);
  const { declaredRelatedCollections } =
    await import('../dist/services/sysbo/related-collection-resolution.js');
  const ui = allSysBOUIMetadata['sys-principals'];
  const collections = declaredRelatedCollections(ui);
  const owner = { ...principals.get('phoenix-ordinary'), createdById: 's' };
  principals.set(owner.id, owner);
  const ordinaryOwner = { ...principals.get('phoenix-unlinked'), updatedBy: 'ordinary' };
  principals.set(ordinaryOwner.id, ordinaryOwner);
  const ordinary = subject('ordinary', 'User');
  const delegated = subject('s');
  const admin = subject('admin', 'Admin');
  const contexts = [
    { platform: null, create: false, write: true },
    { platform: 'protocrm', create: false, write: true },
    { platform: 'panoptes', create: true, write: false },
  ];
  const permissions = authorization.sessionPermissions(delegated);
  const actor = { ...delegated, permissions };
  const ordinaryActor = { ...ordinary, permissions: authorization.sessionPermissions(ordinary) };
  for (const { platform, create, write } of contexts) {
    await run(platform, async () => {
      const scopes = permissions.entityOperationScopes[platform ?? 'common'];
      assert.equal(await authorization.can('update', actor, 'sys-principals', owner), true);
      assert.equal(await authorization.can('create', actor, 'sys-principals'), create);
      assert.equal(
        await authorization.can('update', ordinaryActor, 'sys-principals', ordinaryOwner),
        true,
      );
      for (const [collection, target, source] of [
        ['emailAddresses', 'sys-email-addresses', 'sys-principal-email-addresses'],
        ['telephoneNumbers', 'sys-telephone-numbers', 'sys-principal-telephone-numbers'],
        ['addresses', 'sys-addresses', 'sys-principal-addresses'],
      ]) {
        const binding = resolveRelatedCollectionWriteBinding(
          'sys-principals',
          collections.get(collection),
          (key) => apiContextRuntime.entityMetadata(key),
        );
        assert.ok(binding, collection);
        assert.equal(binding.policy.authority, 'owner');
        assert.equal(binding.source.key, source);
        assert.equal(binding.target.key, target);
        for (const metadata of [binding.source, binding.target]) {
          assert.equal(metadata.exposure, 'internal');
          assert.equal(scopes[metadata.key].read, 'full');
          assert.equal(scopes[metadata.key].create, 'none');
          assert.equal(scopes[metadata.key].update, 'scoped');
          const foreign = { id: 'foreign-contact', updatedBy: 'other' };
          assert.equal(await authorization.can('read', actor, metadata.key, foreign), true);
          assert.equal(await authorization.can('create', actor, metadata.key), false);
          assert.equal(await authorization.can('update', actor, metadata.key, foreign), false);
          assert.equal(
            await authorization.can('update', actor, metadata.key, {
              ...foreign,
              createdById: actor.userId,
            }),
            true,
          );
          assert.equal(
            await authorization.can('update', ordinaryActor, metadata.key, {
              ...foreign,
              updatedBy: ordinary.userName,
            }),
            true,
          );
          if (write) authorization.assertOwnerSupportingMutation(actor, metadata);
          else assert.throws(() => authorization.assertOwnerSupportingMutation(actor, metadata));
        }
        assert.equal(
          await authorization.canWriteOwnerCollection(actor, 'sys-principals', binding, owner),
          write,
        );
        assert.equal(
          await authorization.canWriteOwnerCollection(actor, 'sys-principals', binding),
          false,
        );
        assert.equal(
          await authorization.canWriteOwnerCollection(
            ordinaryActor,
            'sys-principals',
            binding,
            ordinaryOwner,
          ),
          true,
        );
        assert.equal(
          await authorization.canWriteOwnerCollection(
            actor,
            'sys-principals',
            binding,
            principals.get('pentagon'),
          ),
          false,
        );
        assert.equal(
          await authorization.canWriteOwnerCollection(admin, 'sys-principals', binding),
          true,
        );
        assert.equal(
          await authorization.canWriteOwnerCollection(admin, 'sys-principals', binding, owner),
          true,
        );
        assert.equal(
          await authorization.canWriteOwnerCollection(admin, 'sys-users', binding, owner),
          false,
        );
      }
    });
  }
});

// PERM-02: executable core conditions carry their own immutable public semantics.
test('PERM-02 core alternatives retain identity, creator restrictions and collection admission', () => {
  let platformChecks = 0;
  let collectionChecks = 0;
  let readable = true;
  const creator = creatorRecordRule(
    'actor',
    (platformId) => {
      platformChecks++;
      return platformId === 'panoptes';
    },
    () => {
      collectionChecks++;
      return readable;
    },
  );
  const own = selfRule('actor', 'read');
  const combined = anyRecordRule(own, creator);
  assert.equal(combined.scope, 'scoped');
  assert.deepEqual(combined.explanations, [
    { code: 'selfRead', alternativePath: [0] },
    { code: 'creator', alternativePath: [1] },
  ]);
  assert.ok(combined.explanations.every((fact) => Object.isFrozen(fact.alternativePath)));
  assert.ok(isPermissionExplanations(combined.explanations));
  assert.ok(Object.isFrozen(combined));
  assert.ok(Object.isFrozen(combined.explanations));
  assert.ok(combined.explanations.every(Object.isFrozen));
  assert.equal(combined.allows(), true);
  assert.equal(combined.allows({ id: 'actor' }), true);
  assert.equal(combined.allows({ id: 'foreign', createdById: 'other' }), false);
  assert.equal(platformChecks, 0);
  assert.equal(collectionChecks, 0);
  const owned = { id: 'created', createdById: 'actor', platformId: 'panoptes' };
  assert.equal(combined.allows({ ...owned, platformId: 'protocrm' }), false);
  assert.equal(collectionChecks, 0);
  assert.equal(combined.allows(owned), true);
  assert.equal(platformChecks, 2);
  assert.equal(collectionChecks, 1);
  readable = false;
  assert.equal(combined.allows(owned), false);
  assert.equal(combined.allows({ id: 'actor' }), true);
  const restricted = collectionAdmission(combined, false);
  assert.equal(restricted.allows(), false);
  assert.equal(restricted.allows({ id: 'actor' }), true);
  assert.deepEqual(readRuleExplanations(restricted), [
    ...combined.explanations,
    { code: 'collectionReadDenied' },
  ]);
  assert.deepEqual(combined.explanations, [
    { code: 'selfRead', alternativePath: [0] },
    { code: 'creator', alternativePath: [1] },
  ]);
  assert.ok(combined.explanations.every((fact) => Object.isFrozen(fact.alternativePath)));
  assert.ok(isPermissionExplanations(combined.explanations));
  // An admitted empty collection must never be promoted to a record grant.
  const empty = collectionAdmission(denyAll, true);
  const emptyUnion = anyRecordRule(empty, denyAll);
  assert.equal(emptyUnion.scope, 'none');
  assert.equal(emptyUnion.allows(), true);
  assert.equal(emptyUnion.allows({ id: 'actor' }), false);
  assert.deepEqual(readRuleExplanations(emptyUnion), [{ code: 'none' }]);
  const unrestricted = anyRecordRule(collectionAdmission(allowAll, false), empty);
  assert.equal(unrestricted.scope, 'full');
  assert.equal(unrestricted.allows(), true);
  assert.equal(unrestricted.allows(owned), true);
  assert.deepEqual(unrestricted.explanations, [{ code: 'full' }]);
  const denied = deniedRule('collectionGrantDenied');
  assert.equal(denied.scope, 'none');
  assert.equal(denied.allows(), false);
  assert.equal(denied.allows(owned), false);
});

test('PERM-02 self-delete exclusion and legacy last-updater retain their actual conditions', () => {
  const creator = creatorRecordRule(
    'actor',
    () => true,
    () => true,
  );
  const own = { id: 'actor', createdById: 'actor' };
  const created = { id: 'created', createdById: 'actor' };
  const foreign = { id: 'foreign', createdById: 'other' };
  const adminDelete = userDeletionRule('actor');
  assert.deepEqual(adminDelete.explanations, [{ code: 'allExceptSelf' }]);
  assert.equal(adminDelete.allows(own), false);
  assert.equal(adminDelete.allows(foreign), true);
  const creatorDelete = userDeletionRule('actor', creator);
  assert.deepEqual(creatorDelete.explanations, [{ code: 'creator' }, { code: 'selfDeleteDenied' }]);
  assert.equal(creatorDelete.allows(own), false);
  assert.equal(creatorDelete.allows(created), true);
  assert.equal(creatorDelete.allows(foreign), false);
  assert.equal(creatorDelete.allows(), false);
  assert.equal(userDeletionRule('actor', denyAll), denyAll);
  const updater = lastUpdaterRule(' Alice ');
  assert.deepEqual(updater.explanations, [{ code: 'lastUpdater' }]);
  assert.equal(updater.allows({ ...foreign, updatedBy: 'ALICE' }), true);
  assert.equal(updater.allows(created), false);
  assert.equal(lastUpdaterRule('  ').allows({ updatedBy: '' }), false);
  const account = selfRule('actor', 'update', true);
  assert.deepEqual(account.explanations, [{ code: 'accountOnly' }, { code: 'selfUpdate' }]);
  assert.equal(account.allows(own), true);
  assert.equal(account.allows(foreign), false);
  assert.equal(account.allows(), false);
});

test('PERM-02 organization rule keeps lazy committed facts and the creator fast path', () => {
  const principals = rows(
    { id: 'company', rootId: 'company' },
    { id: 'person', rootId: 'company', userId: 'actor' },
    { id: 'other', rootId: 'other' },
  );
  const licenses = rows(
    { id: 'allowed', principalId: 'person' },
    { id: 'foreign', principalId: 'other' },
  );
  let reads = 0;
  const store = {
    committedAuthorizationRows(key) {
      reads++;
      return key === 'sys-principals' ? principals : licenses;
    },
  };
  const creator = creatorRecordRule(
    'actor',
    () => true,
    () => true,
  );
  const rule = organizationReadRule('actor', 'sys-licenses', store, creator);
  assert.deepEqual(rule.explanations, [
    { code: 'organizationRead', alternativePath: [0] },
    { code: 'creator', alternativePath: [1] },
  ]);
  assert.equal(rule.scope, 'scoped');
  assert.equal(rule.allows(), true);
  assert.equal(rule.allows({ id: 'created', createdById: 'actor' }), true);
  assert.equal(reads, 0);
  assert.equal(rule.allows(licenses.get('allowed')), true);
  assert.equal(rule.allows(licenses.get('foreign')), false);
  assert.equal(rule.allows({ id: 'unknown' }), false);
  assert.equal(reads, 2);
});

test('PERM-03: session revision includes owned pending User authority outside the hierarchy', async () => {
  const { principals, users, store } = fixture();
  let revision = 1;
  Object.defineProperty(store, 'authorizationRevision', { get: () => revision });
  const authorization = new AuthorizationService(store);
  const actor = subject('s');
  const initial = authorization.sessionPermissions(actor);
  const current = () => authorization.refreshSessionPermissions(actor, initial);
  const scopeRevision = () => current().platformRecordScopeRevisions.panoptes;
  const original = scopeRevision();
  const pending = { ...user('pending'), platformId: 'panoptes', createdById: actor.userId };
  users.set(pending.id, pending);
  revision++;
  const owned = scopeRevision();
  assert.notEqual(owned, original);
  await run('panoptes', async () => {
    const allowed = async (expected) => {
      const authenticated = { ...actor, permissions: current() };
      for (const action of ['read', 'update', 'delete'])
        assert.equal(
          await authorization.can(action, authenticated, 'sys-users', pending),
          expected,
        );
    };
    await allowed(true);
    users.set('unrelated', { ...pending, id: 'unrelated', createdById: 'other' });
    users.set(pending.id, { ...pending, name: 'Renamed' });
    revision++;
    assert.equal(scopeRevision(), owned);
    principals.set('pending-link', principal('pending-link', 'Person', 'b', pending.id));
    revision++;
    assert.equal(scopeRevision(), original);
    await allowed(false);
    principals.delete('pending-link');
    revision++;
    assert.equal(scopeRevision(), owned);
    await allowed(true);
    users.set(pending.id, { ...pending, role: 'Superuser' });
    revision++;
    assert.equal(scopeRevision(), original);
    await allowed(false);
    users.set(pending.id, { ...pending, platformId: 'protocrm' });
    revision++;
    assert.equal(scopeRevision(), original);
    await allowed(false);
  });
  assert.equal(initial.platformRecordScopeRevisions.panoptes, original);
});

test('PERM-03: an asynchronous permission report cannot publish across a committed change', async () => {
  const { principals, users, store } = fixture();
  let revision = 1;
  Object.defineProperty(store, 'authorizationRevision', { get: () => revision });
  store.beginCommittedRead = () => {
    const captured = revision;
    return () => {
      if (captured !== revision)
        throw new ConflictError(
          'RECORD_LOAD_REVISION_CONFLICT',
          'Committed data changed.',
          'Reload and try again.',
        );
    };
  };
  const authorization = new AuthorizationService(store);
  const actor = subject('s');
  const admin = subject('admin', 'Admin');
  await run('panoptes', async () => {
    const reading = authorization.userPlatformPermissions(admin, actor.userId);
    users.set(actor.userId, { ...users.get(actor.userId), enabled: false });
    revision++;
    await assert.rejects(reading, { code: 'RECORD_LOAD_REVISION_CONFLICT' });
    assert.deepEqual(await authorization.userPlatformPermissions(admin, actor.userId), []);
    users.set(actor.userId, { ...users.get(actor.userId), enabled: true });
    revision++;
    const authenticated = { ...actor, permissions: authorization.sessionPermissions(actor) };
    const selfReading = authorization.userPlatformPermissions(authenticated, actor.userId);
    principals.delete('spiros');
    revision++;
    await assert.rejects(selfReading, { code: 'RECORD_LOAD_REVISION_CONFLICT' });
    const report = await authorization.userPlatformPermissions(authenticated, actor.userId);
    const panoptes = report.find((row) => row.id === 'panoptes');
    assert.equal(panoptes.entities.find((entity) => entity.id === 'sys-users').create, 'none');
  });
});

test('PERM-03: a prepared platform revision reuses the already resolved organization', () => {
  const { store, scopeReads } = fixture();
  const actor = subject('s');
  let resolutions = 0;
  const decide = preparePanoptesScopedEligibility(actor, store, () => {
    resolutions++;
    return null;
  });
  const before = scopeReads();
  const rule = decide({
    action: 'create',
    entityKey: 'sys-users',
    baseline: denyAll,
    creator: denyAll,
  });
  assert.equal(rule.scope, 'none');
  assert.equal(resolutions, 1);
  assert.match(decide.recordScopeRevision(), /^[0-9a-f]{64}$/);
  assert.equal(resolutions, 1);
  assert.equal(scopeReads() - before, 1);
});

test('PERM-04 owner-mediated access paths are derived from actual context rules, not direct CRUD', async () => {
  const { principals, users, store } = fixture();
  principals.get('phoenix').name = 'PHOENIX';
  const owned = { ...principals.get('phoenix-unlinked'), createdById: 's', updatedBy: 'ordinary' };
  principals.set(owned.id, owned);
  const unreadable = {
    ...principals.get('pentagon'),
    id: 'foreign-root',
    rootId: 'foreign-root',
    updatedBy: 'ordinary',
  };
  principals.set(unreadable.id, unreadable);
  const authorization = new AuthorizationService(store);
  const { declaredRelatedCollections, isOwnerCollectionPermissions } =
    await import('@manatos/shared/modern');
  const declarations = declaredRelatedCollections(allSysBOUIMetadata['sys-principals']);
  const admin = subject('admin', 'Admin');
  for (const actor of [admin, subject('s'), subject('ordinary', 'User'), subject('unlinked')]) {
    const permissions = authorization.sessionPermissions(actor);
    const authenticated = { ...actor, permissions };
    const report = await authorization.userPlatformPermissions(admin, actor.userId);
    for (const row of report) {
      const paths = row.entities.find(
        (entity) => entity.id === 'sys-principals',
      ).__ownerCollectionPermissions;
      assert.ok(isOwnerCollectionPermissions(paths));
      assert.deepEqual(paths, permissions.ownerCollectionPermissions[row.id]['sys-principals']);
      assert.ok(Object.isFrozen(paths));
      assert.deepEqual(
        paths.map((path) => path.collectionKey),
        ['emailAddresses', 'telephoneNumbers', 'addresses'],
      );
      await run(row.id === 'common' ? null : row.id, async () => {
        for (const path of paths) {
          const binding = resolveRelatedCollectionWriteBinding(
            'sys-principals',
            declarations.get(path.collectionKey),
            (key) => apiContextRuntime.entityMetadata(key),
          );
          assert.equal(binding.source.key, path.sourceEntityKey);
          assert.equal(binding.target.key, path.targetEntityKey);
          assert.equal(path.resolveOrCreate, !!binding.policy.resolveOrCreate);
          assert.equal(
            path.initial.scope !== 'none',
            await authorization.canWriteOwnerCollection(authenticated, 'sys-principals', binding),
          );
          for (const owner of principals.values()) {
            const edit = await authorization.canWriteOwnerCollection(
              authenticated,
              'sys-principals',
              binding,
              owner,
            );
            if (path.edit.scope !== 'scoped') assert.equal(edit, path.edit.scope === 'full');
            if (edit) {
              assert.equal(
                await authorization.can('read', authenticated, 'sys-principals', owner),
                true,
              );
              assert.equal(
                await authorization.can('update', authenticated, 'sys-principals', owner),
                true,
              );
            }
          }
          if (actor.role === 'Superuser') {
            assert.equal(
              await authorization.can('create', authenticated, path.targetEntityKey),
              false,
            );
            assert.equal(path.initial.scope, 'none');
            if (row.id === 'panoptes') {
              assert.equal(path.edit.scope, 'none');
              assert.ok(
                path.edit.explanations.some(
                  (reason) => reason.code === 'ownerCollectionSupportingDenied',
                ),
              );
            }
          }
        }
      });
    }
  }
  await run(null, async () => {
    const ordinary = subject('ordinary', 'User');
    const binding = resolveRelatedCollectionWriteBinding(
      'sys-principals',
      declarations.get('emailAddresses'),
      (key) => apiContextRuntime.entityMetadata(key),
    );
    assert.equal(await authorization.can('update', ordinary, 'sys-principals', unreadable), true);
    assert.equal(await authorization.can('read', ordinary, 'sys-principals', unreadable), false);
    assert.equal(
      await authorization.canWriteOwnerCollection(ordinary, 'sys-principals', binding, unreadable),
      false,
    );
  });
  await run(null, async () => {
    const restricted = structuredClone(authorization.sessionPermissions(admin));
    restricted.platforms.common.entities['sys-email-addresses'].read = false;
    const refreshed = authorization.refreshSessionPermissions(admin, restricted);
    const path = refreshed.ownerCollectionPermissions.common['sys-principals'].find(
      (item) => item.collectionKey === 'emailAddresses',
    );
    const who = { ...admin, permissions: refreshed };
    const binding = resolveRelatedCollectionWriteBinding(
      'sys-principals',
      declarations.get(path.collectionKey),
      (key) => apiContextRuntime.entityMetadata(key),
    );
    assert.equal(path.read.scope, 'full');
    assert.equal(path.edit.scope, 'none');
    assert.ok(
      path.edit.explanations.some(
        (reason) => reason.code === 'ownerCollectionSupportingListDenied',
      ),
    );
    assert.equal(await authorization.can('read', who, path.targetEntityKey, { id: 'known' }), true);
    assert.equal(
      await authorization.canWriteOwnerCollection(who, 'sys-principals', binding, owned),
      false,
    );
  });
  // Missing support grants cannot inherit a previously published path.
  const actor = subject('s');
  const stale = structuredClone(authorization.sessionPermissions(actor));
  delete stale.platforms.common.entities['sys-principals'];
  const refreshed = authorization.refreshSessionPermissions(actor, stale);
  assert.deepEqual(refreshed.ownerCollectionPermissions, {});
  const valid =
    authorization.sessionPermissions(actor).ownerCollectionPermissions.common['sys-principals'];
  assert.equal(isOwnerCollectionPermissions([...valid, valid[0]]), false);
  assert.equal(isOwnerCollectionPermissions([{ ...valid[0], privateFacts: {} }]), false);
  assert.equal(
    isOwnerCollectionPermissions([
      { ...valid[0], edit: { scope: 'always', explanations: [{ code: 'full' }] } },
    ]),
    false,
  );
  // Inspecting a readable User does not grant their organization labels.
  await run('panoptes', async () => {
    const target = users.get('ordinary');
    const rows = await authorization.userPlatformPermissions(actor, target.id);
    for (const row of rows) {
      for (const path of row.entities.find((entity) => entity.id === 'sys-principals')
        .__ownerCollectionPermissions) {
        for (const decision of [path.read, path.initial, path.edit]) {
          assert.ok(
            decision.explanations.every((reason) => !Object.hasOwn(reason, 'organizationName')),
          );
        }
      }
    }
  });
});

test('PERM-05 contextual Field facts match actual record-dependent restrictions', () => {
  const actor = subject('a-super');
  const applies = (fact, record) => {
    const condition = fact.field?.condition;
    if (!condition) return true;
    const matched =
      condition.kind === 'delegatedUser'
        ? record.id !== actor.userId && record.role === 'User'
        : condition.values.includes(record.principalType);
    return (
      matched === condition.matches &&
      (condition.kind !== 'principalType' ||
        !condition.companyRole ||
        condition.companyRole.values.includes(record.companyRole) === condition.companyRole.matches)
    );
  };
  for (const entityKey of ['sys-users', 'sys-principals']) {
    for (const mode of ['create', 'edit', 'view']) {
      const facts = panoptesIdentityFieldExplanations(actor, entityKey, mode);
      for (const id of [actor.userId, 'other']) {
        for (const role of ['Admin', 'Superuser', 'User', undefined]) {
          for (const principalType of ['Company', 'Group', 'Person', 'System', undefined]) {
            const record = { id, role, principalType };
            for (const fieldKey of [
              'platformId',
              'role',
              'principalId',
              'principalType',
              'parentId',
              'rootId',
              'userId',
            ]) {
              const restriction = panoptesIdentityFieldRestriction(
                actor,
                entityKey,
                fieldKey,
                mode,
                record,
              );
              const active = facts.filter(
                (fact) => fact.field.fieldKey === fieldKey && applies(fact, record),
              );
              assert.equal(
                active.some((fact) => fact.code === 'fieldLocked'),
                restriction?.editable === false,
              );
              assert.equal(
                active.some((fact) => fact.code === 'fieldRequired'),
                restriction?.required === true,
              );
              assert.equal(
                active.some((fact) => fact.code === 'fieldOptional'),
                restriction?.required === false,
              );
              assert.deepEqual(
                active.find((fact) => fact.code === 'fieldAllowedValues')?.allowedValues,
                restriction?.allowedValues,
              );
              assert.deepEqual(
                active.find((fact) => fact.code === 'fieldReferenceValues')?.allowedValues,
                restriction?.editable === false ? undefined : restriction?.reference?.values,
              );
            }
          }
        }
      }
      if (facts.length) assert.ok(isPermissionExplanations(facts));
      assert.deepEqual(
        panoptesIdentityFieldExplanations(subject('a-user', 'User'), entityKey, mode),
        [],
      );
    }
  }
});

test('PERM-05 operation notes describe applicable phases, not additional grants', async () => {
  const { store } = fixture();
  const authorization = new AuthorizationService(store);
  const actor = subject('a-super');
  const permissions = authorization.sessionPermissions(actor);
  const common = permissions.entityOperationExplanations.common;
  const panoptes = permissions.entityOperationExplanations.panoptes;
  assert.deepEqual(common['sys-users'].create, [{ code: 'roleCreateDenied' }]);
  assert.ok(
    common['sys-users'].update.some(
      (fact) => fact.code === 'fieldLocked' && fact.field.fieldKey === 'role',
    ),
  );
  assert.ok(!common['sys-users'].update.some((fact) => fact.code === 'proposedStateChecked'));
  assert.ok(panoptes['sys-users'].update.some((fact) => fact.code === 'proposedStateChecked'));
  assert.ok(panoptes['sys-principals'].create.some((fact) => fact.code === 'panoptesParentScope'));
  assert.ok(
    panoptes['sys-principals'].delete.some((fact) => fact.code === 'creatorRelatedChanges'),
  );
  const admin = authorization.sessionPermissions(subject('admin', 'Admin'));
  assert.ok(
    !admin.entityOperationExplanations.common['sys-principals'].delete.some(
      (fact) => fact.code === 'creatorRelatedChanges',
    ),
  );
  assert.ok(
    !admin.entityOperationExplanations.common['sys-principals'].read.some((fact) =>
      isPermissionExplanationNote(fact.code),
    ),
  );
  for (const facts of Object.values(panoptes['sys-principals'])) {
    assert.ok(isPermissionExplanations(facts));
    for (const fact of facts) {
      assert.ok(Object.isFrozen(fact));
      if (fact.field) {
        assert.ok(Object.isFrozen(fact.field));
        if (fact.field.condition) assert.ok(Object.isFrozen(fact.field.condition));
      }
    }
  }
});

test('PERM-06: complete report validation rejects inconsistent, private and cross-context facts', async () => {
  const { store, users, principals } = fixture();
  principals.get('a').name = 'Pentagonaki';
  const authorization = new AuthorizationService(store);
  const { isPermissionReportRows } = await import('@manatos/shared/modern');
  await run('panoptes', async () => {
    const inspector = subject('admin', 'Admin');
    const target = users.get('a-super');
    const report = await authorization.userPlatformPermissions(inspector, target.id);
    assert.ok(isPermissionReportRows(report, target.id));
    assert.equal(isPermissionReportRows(report, 'wrong-owner'), false);
    const publicRows = report.map((reportRow) => {
      const row = { ...reportRow };
      delete row.userId;
      delete row.platformOrder;
      return row;
    });
    assert.ok(isPermissionReportRows(publicRows));
    const mutate = (change) => {
      const invalid = structuredClone(publicRows);
      change(
        invalid,
        invalid.find((row) => row.id === 'panoptes'),
      );
      assert.equal(isPermissionReportRows(invalid), false);
    };
    mutate((rows) => rows.push(rows[0]));
    mutate((rows) =>
      rows.splice(
        rows.findIndex((row) => row.id === 'common'),
        1,
      ),
    );
    mutate((_rows, row) => {
      row.administration = 'full';
    });
    mutate((_rows, row) => {
      row.__fieldExplanations.administration = [{ code: 'administrationFull' }];
    });
    mutate((_rows, row) => {
      row.entities.find((entity) => entity.id === 'sys-principals').__fieldExplanations.create = [
        { code: 'full' },
      ];
    });
    mutate((_rows, row) => {
      delete row.entities[0].__fieldExplanations.read;
    });
    mutate((_rows, row) => {
      row.entities[0].__fieldExplanations.read = [{ code: 'recordScopeChecked' }];
    });
    mutate((_rows, row) => {
      row.entities[0].__fieldExplanations.read = [{ code: 'full', organizationName: 'private' }];
    });
    mutate((_rows, row) => {
      row.entities[0].__fieldExplanations.read = [
        { code: 'fieldLocked', field: { entityKey: 'sys-users', fieldKey: 'passwordHash' } },
      ];
    });
    mutate((_rows, row) => {
      row.entities[0].__fieldExplanations.read = [
        {
          code: 'fieldAllowedValues',
          field: { entityKey: 'sys-users', fieldKey: 'role' },
          enumKey: 'SysBOUserRole',
          allowedValues: ['Invalid'],
        },
      ];
    });
    mutate((_rows, row) => {
      row.entities[0].privateFact = 'hidden';
    });
    mutate((_rows, row) => {
      row.entities.push(row.entities[0]);
    });
    mutate((_rows, row) => {
      row.entities.find(
        (entity) => entity.id === 'sys-principals',
      ).__ownerCollectionPermissions[0].sourceEntityKey = 'missing';
    });
    mutate((rows, row) => {
      row.id = 'missing';
    });
    const redacted = await authorization.userPlatformPermissions(subject('p'), target.id);
    assert.ok(isPermissionReportRows(redacted, target.id));
    assert.equal(JSON.stringify(redacted).includes('organizationName'), false);
    const create = redacted
      .find((row) => row.id === 'panoptes')
      .entities.find((entity) => entity.id === 'sys-users').__fieldExplanations.create;
    assert.ok(create.some((fact) => fact.code === 'scopeDetailsWithheld'));
  });
});

test('PERM-06: administrative summaries use both actual entity scopes and missing data is unavailable', async () => {
  const { store } = fixture();
  const authorization = new AuthorizationService(store);
  const admin = subject('admin', 'Admin');
  const { isPermissionReportRows } = await import('@manatos/shared/modern');
  await run('panoptes', async () => {
    const defaults = structuredClone(authorization.sessionPermissions(admin));
    defaults.platforms.common.entities['sys-ext-auth-providers'].create = false;
    const restricted = { ...admin, permissions: defaults };
    const report = await authorization.userPlatformPermissions(restricted, admin.userId);
    assert.ok(isPermissionReportRows(report, admin.userId));
    for (const row of report) {
      assert.equal(row.administration, 'scoped');
      assert.equal(row.__fieldExplanations.administration[0].code, 'administrationScoped');
      assert.equal(
        row.entities.find((entity) => entity.id === 'sys-ext-auth-providers').create,
        'none',
      );
    }
    assert.equal(await authorization.can('create', restricted, 'sys-ext-auth-providers'), false);
    const missing = structuredClone(defaults);
    delete missing.platforms.common.entities['sys-principals'];
    delete missing.platforms.common.entities['sys-configurations'];
    const incomplete = await authorization.userPlatformPermissions(
      { ...admin, permissions: missing },
      admin.userId,
    );
    assert.ok(isPermissionReportRows(incomplete, admin.userId));
    for (const row of incomplete) {
      assert.equal(row.administration, null);
      assert.equal(row.principalsAndLicenses, null);
      assert.equal(row.__fieldExplanations.administration, undefined);
      assert.equal(row.__fieldExplanations.principalsAndLicenses, undefined);
    }
  });
});

test('PERM-10 intrinsic alternatives preserve nested logical branches and exclusions', () => {
  const creator = creatorRecordRule(
    'actor',
    () => true,
    () => true,
  );
  const own = selfRule('actor', 'read');
  const updater = lastUpdaterRule('Actor');
  const combined = anyRecordRule(anyRecordRule(own, creator), updater);
  assert.deepEqual(
    combined.explanations.map((fact) => fact.alternativePath),
    [[0, 0], [0, 1], [1]],
  );
  assert.ok(isPermissionExplanations(combined.explanations));
  assert.equal(combined.allows({ id: 'actor' }), true);
  assert.equal(combined.allows({ id: 'foreign', updatedBy: 'Actor' }), true);
  assert.equal(combined.allows({ id: 'foreign', createdById: 'other' }), false);
  const restricted = userDeletionRule('actor', anyRecordRule(creator, updater));
  assert.equal(restricted.allows({ id: 'actor', createdById: 'actor' }), false);
  assert.deepEqual(restricted.explanations.at(-1), { code: 'selfDeleteDenied' });
  assert.ok(isPermissionExplanations(restricted.explanations));
  assert.equal(isPermissionExplanations([{ code: 'creator', alternativePath: [0] }]), false);
  assert.equal(
    isPermissionExplanations([
      { code: 'creator', alternativePath: [0] },
      { code: 'recordScopeChecked', alternativePath: [1] },
    ]),
    false,
  );
});

test('PERM-10 saved target report preserves delegated and self paths without leaking organization details', async () => {
  const { principals, store } = fixture();
  principals.get('phoenix').name = 'PHOENIX';
  const authorization = new AuthorizationService(store);
  const actor = subject('s');
  const permission = authorization.sessionPermissions(actor).entityOperationExplanations;
  const common = permission.common['sys-users'].read;
  assert.ok(common.some((fact) => fact.code === 'creator' && fact.alternativePath?.length));
  assert.ok(common.some((fact) => fact.code === 'selfRead' && fact.alternativePath?.length));
  const panoptes = permission.panoptes['sys-users'].read;
  assert.ok(
    panoptes.some((fact) => fact.code === 'panoptesUserRead' && fact.alternativePath?.length),
  );
  assert.ok(panoptes.some((fact) => fact.code === 'selfRead' && fact.alternativePath?.length));
  assert.ok(!panoptes.some((fact) => fact.code === 'creator'));
  assert.ok(isPermissionExplanations(panoptes));
  await run('panoptes', async () => {
    const report = await authorization.userPlatformPermissions(actor, actor.userId);
    const row = report
      .find((item) => item.id === 'panoptes')
      .entities.find((item) => item.id === 'sys-users');
    assert.deepEqual(row.__fieldExplanations.read, panoptes);
  });
});

test('PERM-11 inherited explanations report the actual intersection, not a Full master grant', () => {
  const path = ownerCollectionPaths.get('sys-principals')[0];
  const full = { read: allowAll, create: allowAll, update: allowAll };
  const allowed = { read: allowAll, mutationAllowed: true };
  const scoped = { read: selfRule('owner', 'read'), mutationAllowed: true };
  const supporting = [allowed, scoped];
  const projected = describeOwnerCollection(path, full, supporting);
  for (const decision of [projected.read, projected.initial, projected.edit]) {
    assert.equal(decision.scope, 'scoped');
    assert.ok(
      decision.explanations.some(({ code }) => code === 'ownerCollectionSupportingReadScoped'),
    );
    assert.ok(decision.explanations.every(({ code }) => code !== 'full'));
    assert.ok(isPermissionExplanations(decision.explanations));
  }
  assert.equal(ownerCollectionRule('initial', full, supporting).allows(), true);
  const scopedMaster = { ...full, read: selfRule('owner', 'read') };
  const edit = ownerCollectionRule('edit', scopedMaster, [allowed, allowed]);
  assert.equal(edit.scope, 'scoped');
  assert.equal(edit.allows({ id: 'owner' }), true);
  assert.equal(edit.allows({ id: 'foreign' }), false);
  assert.ok(edit.explanations.some(({ code }) => code === 'ownerCollectionMasterReadScoped'));
  const denied = ownerCollectionRule('edit', { ...full, read: denyAll }, [allowed, allowed]);
  assert.equal(denied.scope, 'none');
  assert.equal(denied.allows({ id: 'owner' }), false);
  assert.ok(denied.explanations.some(({ code }) => code === 'ownerCollectionMasterReadDenied'));
  const guarded = ownerCollectionRule('edit', full, [
    allowed,
    { ...allowed, mutationAllowed: false },
  ]);
  assert.equal(guarded.scope, 'none');
  assert.ok(guarded.explanations.some(({ code }) => code === 'ownerCollectionSupportingDenied'));
  assert.ok(guarded.explanations.every(({ code }) => code !== 'full'));
});

test('PERM-12 an admitted List without organization retains Company and scoped creator visibility', async () => {
  const { principals, store } = fixture();
  principals.delete('a-superuser');
  const authorization = new AuthorizationService(store);
  const actor = subject('a-super');
  const permissions = authorization.sessionPermissions(actor);
  const key = 'sys-principals';
  assert.equal(permissions.entityOperationScopes.panoptes[key].read, 'scoped');
  const facts = permissions.entityOperationExplanations.panoptes[key].read;
  assert.ok(facts.some(({ code }) => code === 'panoptesOrganizationUnavailable'));
  assert.ok(facts.some(({ code }) => code === 'creator'));
  assert.ok(facts.some(({ code }) => code === 'panoptesCompanyRead'));
  assert.ok(isPermissionExplanations(facts));
  await run('panoptes', async () => {
    assert.equal(await authorization.can('read', actor, key), true);
    assert.equal(await authorization.can('read', actor, key, principals.get('a')), true);
    assert.equal(await authorization.can('read', actor, key, principals.get('a-ordinary')), false);
    const report = await authorization.userPlatformPermissions(actor, actor.userId);
    const row = report
      .find((item) => item.id === 'panoptes')
      .entities.find((entity) => entity.id === key);
    assert.equal(row.read, 'scoped');
    assert.deepEqual(row.__fieldExplanations.read, facts);
  });
});

test('PERM-12 allowed-value explanations must match the canonical Field or related target Enum', () => {
  const role = {
    code: 'fieldAllowedValues',
    field: { entityKey: 'sys-users', fieldKey: 'role' },
    enumKey: 'SysBOUserRole',
    allowedValues: ['User'],
  };
  const parent = {
    code: 'fieldReferenceValues',
    field: { entityKey: 'sys-principals', fieldKey: 'parentId' },
    enumKey: 'SysBOPrincipalType',
    allowedValues: ['Company'],
  };
  const inverse = {
    ...parent,
    field: { entityKey: 'sys-users', fieldKey: 'principalId' },
    allowedValues: ['Person'],
  };
  for (const fact of [role, parent, inverse]) assert.ok(isPermissionExplanations([fact]));
  assert.equal(
    isPermissionExplanations([
      { ...role, enumKey: 'SysBOPrincipalType', allowedValues: ['Company'] },
    ]),
    false,
  );
  assert.equal(isPermissionExplanations([{ ...role, code: 'fieldReferenceValues' }]), false);
  assert.equal(
    isPermissionExplanations([{ ...parent, enumKey: 'SysBOUserRole', allowedValues: ['User'] }]),
    false,
  );
  assert.equal(
    isPermissionExplanations([{ ...inverse, enumKey: 'SysBOUserRole', allowedValues: ['User'] }]),
    false,
  );
});

test('P01 all Companies are readable independently of Project sharing without granting foreign mutation', async () => {
  const { principals, store } = fixture();
  const companyRoles = new Map([
    ['phoenix', 'Contractor'],
    ['pentagon', 'GuardSupplier'],
    ['customer', 'EndCustomer'],
    ['unrelated', 'EndCustomer'],
    ['owned', 'EndCustomer'],
  ]);
  for (const id of ['customer', 'unrelated', 'owned'])
    principals.set(id, {
      ...principal(id, 'Company', null, null, null),
      platformId: 'panoptes',
      ...(id === 'owned' ? { createdById: 's' } : {}),
    });
  const projects = rows({
    id: 'project',
    contractorCompanyId: 'phoenix',
    customerCompanyId: 'customer',
    assignedToCompanyId: 'pentagon',
  });
  const committedRows = store.committedAuthorizationRows;
  store.committedAuthorizationRows = (key) =>
    key === 'sys-projects' ? projects : committedRows(key);
  store.committedExtensionRecord = (collection, id) =>
    collection === 'principals_panoptes' ? { companyRole: companyRoles.get(id) } : null;
  const auth = new AuthorizationService(store);
  await run('panoptes', async () => {
    for (const actor of [subject('s'), subject('ordinary', 'User'), subject('p')]) {
      assert.equal(
        await auth.can('read', actor, 'sys-principals', principals.get('customer')),
        true,
      );
      assert.equal(
        await auth.can('read', actor, 'sys-principals', principals.get('unrelated')),
        true,
      );
      assert.equal(
        await auth.can('update', actor, 'sys-principals', principals.get('customer')),
        false,
      );
      assert.equal(
        await auth.can('delete', actor, 'sys-principals', principals.get('customer')),
        false,
      );
    }
    assert.equal(
      await auth.can('read', subject('s'), 'sys-principals', principals.get('owned')),
      true,
    );
    assert.equal(
      await auth.can('read', subject('p'), 'sys-principals', principals.get('owned')),
      true,
    );
    const contractorPermissions = auth.sessionPermissions(subject('s'));
    const contractorCreate =
      contractorPermissions.entityOperationExplanations.panoptes['sys-principals'].create;
    const supplierCreate = auth.sessionPermissions(subject('p')).entityOperationExplanations
      .panoptes['sys-principals'].create;
    assert.ok(
      contractorCreate.some((fact) => fact.code === 'panoptesIndependentEndCustomerCreate'),
    );
    assert.ok(
      supplierCreate.some((fact) => fact.code === 'panoptesIndependentEndCustomerCreateDenied'),
    );
    for (const facts of [contractorCreate, supplierCreate]) {
      assert.ok(isPermissionExplanations(facts));
      assert.ok(
        !facts.some(
          (fact) =>
            fact.field?.fieldKey === 'parentId' &&
            fact.field?.condition?.companyRole?.matches === true,
        ),
      );
    }
    assert.equal(
      contractorPermissions.platforms.panoptes.capabilities.independentEndCustomerCreate,
      undefined,
    );
    assert.equal(
      effectiveUserPermissions(contractorPermissions, 'panoptes').platforms.panoptes.capabilities
        .independentEndCustomerCreate,
      true,
    );
    assert.equal(
      effectiveUserPermissions(contractorPermissions, 'protocrm').platforms.panoptes.capabilities
        .independentEndCustomerCreate,
      undefined,
    );
    assert.equal(
      effectiveUserPermissions(auth.sessionPermissions(subject('p')), 'panoptes').platforms.panoptes
        .capabilities.independentEndCustomerCreate,
      false,
    );
    companyRoles.set('phoenix', 'GuardSupplier');
    const refreshed = auth.refreshSessionPermissions(subject('s'), contractorPermissions);
    assert.strictEqual(refreshed.platforms, contractorPermissions.platforms);
    assert.equal(
      effectiveUserPermissions(refreshed, 'panoptes').platforms.panoptes.capabilities
        .independentEndCustomerCreate,
      false,
    );
    companyRoles.set('phoenix', 'Contractor');
    projects.clear();
    assert.equal(
      await auth.can('read', subject('p'), 'sys-principals', principals.get('customer')),
      true,
    );
    assert.equal(
      await auth.can('read', subject('s'), 'sys-principals', principals.get('owned')),
      true,
    );
  });
});
