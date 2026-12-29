import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SysBOUserRole,
  resolveMetadataText,
  allManatOSObjectDeclarations,
  allSysBOUIMetadata,
  MANATOS_COMPANY,
  effectiveEntityKeys,
  effectiveObjectKeys,
  objectSubsystemOwner,
  sysBOPrincipalsMetadata,
  sysBOLicensesMetadata,
} from '@manatos/shared/modern';
import { InMemoryRepository } from '../dist/storage/in-memory-repository.js';
import { SysBOPrincipalService } from '../dist/services/sysbo/principal-service.js';
import { apiContextRuntime } from '../dist/context/api-context-runtime.js';
import { GenericSysBOService } from '../dist/services/sysbo/generic-service.js';
import { JsonFilePersistence } from '../dist/storage/json-file-persistence.js';
import { emptyDatabaseState } from '../dist/storage/types.js';
import { requireAuthenticated, requireAuthenticatedSession } from '../dist/auth/auth-middleware.js';
import { allowAll, denyAll } from '../dist/auth/authorization-rule.js';
import { scopedRule } from '../dist/auth/authorization-rule-internal.js';
import { AuthorizationService } from '../dist/auth/authorization-service.js';
import { resolvePlatformAuthorizationPolicy } from '../dist/auth/platform-policy.js';
import { panoptesPolicy } from '../dist/auth/platforms/panoptes-policy.js';
import {
  collectAuthorizedRelatedCandidates,
  resolveRelatedCollections,
} from '../dist/services/sysbo/related-collection-resolution.js';
import { accessTokenStore } from '../dist/auth/access-token-store.js';
import { projectPublicAccount } from '../dist/services/sysbo/public-record.js';

const run = (platformId, operation) =>
  apiContextRuntime.runRequest(
    platformId ?? 'common',
    { method: 'GET', path: '/test' },
    async () => {
      try {
        apiContextRuntime.setPlatform(platformId);
        return await operation();
      } finally {
        apiContextRuntime.endRequest();
      }
    },
  );

const current = () => {
  const scope = apiContextRuntime.currentLevel();
  const ctx = apiContextRuntime.getContext();
  return {
    runtime: ctx.getNode('$runtime', scope),
    enums: ctx.getNode('$enums', scope),
    entities: ctx.getNode('$entities', scope),
  };
};

test('concurrent API requests isolate three contextual aliases and reuse one runtime per platform', async () => {
  const inspect = async (id) =>
    run(id, async () => {
      const nodes = current();
      await Promise.resolve();
      assert.strictEqual(current().runtime, nodes.runtime);
      assert.strictEqual(current().enums, nodes.enums);
      assert.strictEqual(current().entities, nodes.entities);
      const company = nodes.enums
        .getChild('SysBOPrincipalType')
        .getChild('values')
        .getChild('Company');
      return {
        runtime: nodes.runtime,
        parentable: company.getChild('canHaveParent').getValue(),
        role: nodes.enums.getChild('CompanyRole') !== null,
        roleField:
          nodes.entities
            .getChild('sysPrincipals')
            .getChild('metadata')
            .getChild('fieldDefinition')
            .getChild('companyRole') !== null,
      };
    });
  const [a, b, c, common, again] = await Promise.all([
    inspect('panoptes'),
    inspect('protocrm'),
    inspect('panoptes'),
    inspect(null),
    inspect(null),
  ]);
  assert.strictEqual(a.runtime, c.runtime);
  assert.notStrictEqual(a.runtime, b.runtime);
  assert.deepEqual([a.parentable, a.role, a.roleField], [true, true, true]);
  assert.deepEqual([b.parentable, b.role, b.roleField], [false, false, false]);
  assert.deepEqual([common.parentable, common.role, common.roleField], [false, false, false]);
  assert.strictEqual(common.runtime, again.runtime);
  assert.notStrictEqual(common.runtime, b.runtime);
  await run(null, () => {
    assert.equal(apiContextRuntime.currentPlatformId(), null);
    assert.equal(apiContextRuntime.hasSelectedRuntime(), true);
    assert.equal(apiContextRuntime.entityIsEffective('sys-users'), true);
    assert.equal(apiContextRuntime.entityIsEffective('sys-guards'), false);
    assert.equal(apiContextRuntime.entityIsEffective('sys-applications'), false);
    assert.ok(apiContextRuntime.defaultEvaluationRoot().entities);
  });
});

test('generic API extension read composes a nullable Field only for the selected platform', async () => {
  const id = '12345678-1234-1234-1234-123456789012';
  const rows = new Map();
  const storage = {
    extensionRecord: (collection, key) =>
      collection === 'principals_panoptes' ? (rows.get(key) ?? null) : null,
  };
  const service = new GenericSysBOService(storage, null, sysBOPrincipalsMetadata);
  const item = { id, principalType: 'Company', name: 'Test Company' };
  const absent = await run('panoptes', () => service.projectRuntimeFields(item));
  assert.equal(absent.companyRole, null);
  assert.equal(Object.hasOwn(item, 'companyRole'), false);
  const isolated = await run('protocrm', () => service.projectRuntimeFields(item));
  assert.equal(Object.hasOwn(isolated, 'companyRole'), false);
  rows.set(id, { id, companyRole: 'GuardSupplierAffiliate' });
  const populated = await run('panoptes', () => service.projectRuntimeFields(item));
  assert.equal(populated.companyRole, 'GuardSupplierAffiliate');
  rows.set(id, { id, companyRole: 'InvalidRole' });
  await assert.rejects(
    run('panoptes', () => service.projectRuntimeFields(item)),
    /Invalid stored extension enum value/,
  );
});

test('JSON storage preserves optional extension records, with no row required', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'panoptes-extensions-'));
  try {
    const db = new JsonFilePersistence(join(dir, 'database.json'));
    await db.save(emptyDatabaseState());
    const initial = await db.load();
    assert.deepEqual(Object.keys(initial.extensions), []);
    const id = '12345678-1234-1234-1234-123456789012';
    initial.extensions.principals_panoptes = new Map([[id, { id, companyRole: 'Contractor' }]]);
    await db.save(initial);
    const saved = await db.load();
    assert.equal(saved.extensions.principals_panoptes.get(id).companyRole, 'Contractor');
    await db.save(saved);
    const again = await db.load();
    assert.equal(again.extensions.principals_panoptes.get(id).companyRole, 'Contractor');
    await writeFile(
      join(dir, 'database.json'),
      JSON.stringify({
        extensions: { principals_panoptes: { [id]: 'corrupted' } },
      }),
    );
    await assert.rejects(db.load(), /Failed to load/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Principal API hierarchy uses request enums and preserves unrelated links', async () => {
  const ids = [
    '11111111-1111-1111-1111-111111111111',
    '22222222-2222-2222-2222-222222222222',
    '33333333-3333-3333-3333-333333333333',
  ];
  const records = new Map(
    ids.map((id, index) => [
      id,
      {
        id,
        name: `Company ${index}`,
        principalType: index === 2 ? 'Group' : 'Company',
        enabled: true,
        parentId: null,
        userId: null,
      },
    ]),
  );
  const repository = new InMemoryRepository(records, sysBOPrincipalsMetadata);
  const store = {
    sysPrincipals: repository,
    sysUsers: { getById: async () => null },
    executeTransaction: async (operation) => operation(),
    collectionForObjectKey: (key) => (key === 'sys-principals' ? records : null),
    extensionRecord: () => null,
  };
  const service = new SysBOPrincipalService(store);
  service.materializePersistedCalculatedFields = async (item) => item;
  service.refreshPersistedCalculatedCollection = async () => {};
  const actor = { source: 'system', userName: 'Test' };
  const edit = (platform, id, changes) => run(platform, () => service.update(id, changes, actor));
  const child = await edit('panoptes', ids[1], { parentId: ids[0] });
  assert.equal(child.parentId, ids[0]);
  const unchanged = await edit('protocrm', ids[1], { description: 'Unrelated change' });
  assert.equal(unchanged.parentId, ids[0]);
  await assert.rejects(
    edit('panoptes', ids[1], { parentId: ids[2] }),
    (error) => error.code === 'PRINCIPAL_PARENT_NOT_CONTAINER',
  );
  await assert.rejects(
    edit('panoptes', ids[0], { parentId: ids[1] }),
    (error) => error.code === 'PRINCIPAL_PARENT_CYCLE',
  );
  await assert.rejects(
    edit('protocrm', ids[0], { parentId: ids[1] }),
    (error) =>
      error.code === 'PRINCIPAL_PARENT_CYCLE' || error.code === 'PRINCIPAL_PARENT_NOT_CONTAINER',
  );
  assert.equal(records.get(ids[1]).parentId, ids[0]);
  const originals = [...records.values()].map((record) => ({ ...record }));
  const entries = originals.map((record) =>
    record.id === ids[1] ? { ...record, description: 'Aggregate edit' } : record,
  );
  const aggregate = await run('protocrm', () =>
    service.commitAggregate(
      {
        entries,
        entriesOriginal: originals,
      },
      actor,
    ),
  );
  assert.equal(aggregate.items.find((item) => item.id === ids[1]).parentId, ids[0]);
});

test('creation origin is server-owned and independent of License entitlement', async () => {
  const records = new Map();
  const repository = new InMemoryRepository(records, sysBOLicensesMetadata);
  const actor = { userName: 'System', source: 'system' };
  const created = await run('panoptes', () =>
    repository.create(
      {
        name: 'License from Panoptes',
        enabled: true,
        principalId: 'principal',
        licensedPlatformId: 'protocrm',
        status: 'Active',
        quantity: 1,
        platformId: 'forged', // Runtime input cannot replace the authoritative context.
      },
      actor,
    ),
  );
  assert.equal(created.platformId, 'panoptes');
  assert.equal(created.licensedPlatformId, 'protocrm');
  const updated = await run('protocrm', () =>
    repository.update(
      created.id,
      { name: 'Renamed', platformId: 'forged', licensedPlatformId: 'panoptes' },
      actor,
    ),
  );
  assert.equal(updated.platformId, 'panoptes');
  assert.equal(updated.licensedPlatformId, 'panoptes');
  const maintenance = await repository.create(
    {
      name: 'Platformless seed',
      enabled: true,
      principalId: 'principal',
      licensedPlatformId: 'protocrm',
      status: 'Active',
      quantity: 1,
    },
    actor,
  );
  assert.equal(maintenance.platformId, null);
});

const committedUsers = new Map();
const authorization = new AuthorizationService({
  beginCommittedRead: () => () => {},
  committedAuthorizationRows: () => new Map(),
  committedUser: (id) => committedUsers.get(id) ?? null,
});
const origins = [null, '', '  ', 'protocrm', 'panoptes', 'unknown'];
const roles = [
  SysBOUserRole.Admin,
  SysBOUserRole.Superuser,
  SysBOUserRole.User,
  SysBOUserRole.Guest,
];

// Expected values are independent of the production authorization predicate.
const expectedPlatforms = (role, origin) => {
  if (role === SysBOUserRole.Guest) return [];
  if (role === SysBOUserRole.Admin || origin === null || origin === '' || origin === '  ')
    return ['protocrm', 'panoptes'];
  if (origin === 'unknown') return [];
  return [origin];
};

for (const role of roles) {
  for (const origin of origins) {
    test(`R1 platform policy: ${role} / ${JSON.stringify(origin)}`, async () => {
      const allowed = expectedPlatforms(role, origin);
      const input = { userId: 'test-user', userName: 'Test', role, platformId: origin };
      const permissions = authorization.sessionPermissions(input);
      const { token } = accessTokenStore.create(
        { id: input.userId, name: input.userName, role, platformId: origin, permissions },
        10,
      );
      try {
        const subject = accessTokenStore.validate(token);
        assert.equal(subject.platformId, origin);
        assert.strictEqual(subject.permissions, permissions);
        assert.strictEqual(accessTokenStore.validate(token).permissions, permissions);
        assert.ok(Object.isFrozen(permissions.platforms));
        assert.deepEqual(Object.keys(permissions.platforms), ['common', ...allowed]);
        assert.deepEqual(AuthorizationService.allowedPlatformIds(subject), allowed);
        const common = permissions.platforms.common;
        assert.ok(common.entities['sys-users'].read);
        assert.ok(!common.entities['sys-guards']);
        assert.ok(Object.isFrozen(common.entities['sys-users']));
        // Internal supporting entities participate in related collection reads,
        // even though they have no public CRUD routes.
        for (const key of effectiveObjectKeys(MANATOS_COMPANY, null)) {
          if (allManatOSObjectDeclarations[key]?.kind !== 'entity') continue;
          assert.ok(common.entities[key], key);
          await run(null, async () => {
            assert.equal(
              await authorization.can('read', subject, key),
              await authorization.can('read', input, key),
              key,
            );
          });
        }
        for (const [scopeId, scope] of Object.entries(permissions.platforms)) {
          for (const [key, grants] of Object.entries(scope.entities)) {
            const owner = objectSubsystemOwner(key);
            assert.equal(scopeId, owner.kind === 'platform' ? owner.platformId : 'common');
            assert.deepEqual(grants, await authorization.capabilities(input, key));
          }
        }
        for (const platform of MANATOS_COMPANY.platforms.filter((entry) =>
          allowed.includes(entry.id),
        )) {
          for (const key of effectiveEntityKeys(MANATOS_COMPANY, platform)) {
            const owner = objectSubsystemOwner(key);
            const scope = owner.kind === 'platform' ? owner.platformId : 'common';
            assert.ok(permissions.platforms[scope].entities[key], key);
          }
        }
        for (const platform of ['protocrm', 'panoptes', 'unknown']) {
          assert.deepEqual(await authorization.platformCapabilities(subject, platform), {
            platformAccess: allowed.includes(platform),
          });
        }
        const authenticate = (requested, middleware) =>
          apiContextRuntime.runRequest('r1-test', { method: 'GET', path: '/test' }, async () => {
            try {
              const headers = { authorization: `Bearer ${token}` };
              if (requested !== null) headers['x-manatos-platform-id'] = requested;
              const req = {
                app: { locals: { authorization } },
                header: (name) => headers[name.toLowerCase()],
              };
              return await new Promise((resolve) => {
                middleware(req, {}, (error) => {
                  const node = apiContextRuntime
                    .getContext()
                    .getNode('$user.permissions', apiContextRuntime.currentLevel());
                  assert.equal(node.getChild('userRole').getValue(), role);
                  assert.deepEqual(
                    node
                      .getChild('platforms')
                      .getChildren()
                      .map((child) => child.getName()),
                    ['common', ...allowed],
                  );
                  resolve({ error, platformId: apiContextRuntime.currentPlatformId() });
                });
              });
            } finally {
              apiContextRuntime.endRequest();
            }
          });
        const fallback = allowed[0] ?? 'protocrm';
        for (const requested of [null, 'protocrm', 'panoptes', 'unknown', 'common']) {
          const normal = await authenticate(requested, requireAuthenticated);
          const session = await authenticate(requested, requireAuthenticatedSession);
          const common = requested === 'common' && allowed.length !== 1;
          const accepted =
            requested === null ||
            common ||
            allowed.includes(requested) ||
            (allowed.length === 0 && requested === 'protocrm');
          assert.equal(normal.error?.code, accepted ? undefined : 'FORBIDDEN');
          assert.equal(normal.platformId, accepted && !common ? (requested ?? fallback) : null);
          assert.equal(session.error, undefined);
          assert.equal(
            session.platformId,
            common ? null : allowed.includes(requested) ? requested : fallback,
          );
        }
        await run('panoptes', async () => {
          const canAccessGuards = role === SysBOUserRole.Admin && allowed.includes('panoptes');
          for (const action of ['read', 'create', 'update', 'delete']) {
            assert.equal(
              await authorization.can(action, subject, 'sys-guards', { id: 'guard' }),
              canAccessGuards,
            );
            assert.equal(await authorization.can(action, subject, 'sys-applications'), false);
          }
          assert.deepEqual(await authorization.capabilities(subject, 'sys-guards', { id: 'g' }), {
            read: canAccessGuards,
            create: canAccessGuards,
            update: canAccessGuards,
            delete: canAccessGuards,
          });
          assert.equal(
            await authorization.can('update', subject, 'sys-configurations'),
            role === SysBOUserRole.Admin,
          );
        });
        await run('protocrm', async () => {
          assert.equal(await authorization.can('read', subject, 'sys-guards'), false);
          assert.equal(
            await authorization.can('read', subject, 'sys-applications'),
            allowed.includes('protocrm') &&
              (role === SysBOUserRole.Admin || role === SysBOUserRole.Superuser),
          );
          assert.equal(
            await authorization.can('update', subject, 'sys-applications'),
            role === SysBOUserRole.Admin,
          );
          assert.equal(
            await authorization.can('update', subject, 'sys-users', { id: subject.userId }),
            true,
          );
        });
      } finally {
        accessTokenStore.revoke(token);
      }
    });
  }
}

for (const [role, origin] of [
  [SysBOUserRole.Guest, null],
  [SysBOUserRole.Guest, 'panoptes'],
  [SysBOUserRole.User, 'unknown'],
  [SysBOUserRole.Superuser, 'unknown'],
]) {
  test(`Account-only policy denies all other Entities: ${role} / ${origin}`, async () => {
    const subject = { userId: 'self', userName: 'Test', role, platformId: origin };
    const own = { id: 'self', createdBy: 'Test', updatedBy: 'Test' };
    const other = { ...own, id: 'other' };
    const check = async () => {
      for (const [key, declaration] of Object.entries(allManatOSObjectDeclarations)) {
        if (declaration.kind !== 'entity' || key === 'sys-users') continue;
        for (const record of [undefined, own, other]) {
          for (const action of ['read', 'create', 'update', 'delete']) {
            assert.equal(await authorization.can(action, subject, key, record), false, key);
          }
        }
        assert.deepEqual(await authorization.capabilities(subject, key, own), {
          read: false,
          create: false,
          update: false,
          delete: false,
        });
        assert.deepEqual(await authorization.filterListItems(subject, key, [own, other]), []);
      }
      assert.deepEqual(await authorization.capabilities(subject, 'sys-users', own), {
        read: true,
        create: false,
        update: true,
        delete: false,
      });
      assert.deepEqual(await authorization.capabilities(subject, 'sys-users', other), {
        read: false,
        create: false,
        update: false,
        delete: false,
      });
      assert.equal(await authorization.can('read', subject, 'sys-users'), true);
      assert.equal(await authorization.can('update', subject, 'sys-users'), false);
      assert.deepEqual(await authorization.filterListItems(subject, 'sys-users', [own, other]), [
        own,
      ]);
    };
    await check();
    await run('protocrm', check);
  });
}

test('an absent session collection grant fails closed, without changing record policy', async () => {
  const subject = { userId: 'target', userName: 'Target', role: SysBOUserRole.Admin };
  const permissions = authorization.sessionPermissions(subject);
  const withoutUsers = {
    ...permissions,
    platforms: {
      ...permissions.platforms,
      common: { ...permissions.platforms.common, entities: {} },
    },
  };
  await run(null, async () => {
    assert.equal(await authorization.can('read', subject, 'sys-users'), true);
    assert.equal(await authorization.can('create', subject, 'sys-users'), true);
    const incomplete = { ...subject, permissions: withoutUsers };
    assert.equal(await authorization.can('read', incomplete, 'sys-users'), false);
    assert.equal(await authorization.can('create', incomplete, 'sys-users'), false);
    assert.equal(
      await authorization.can('read', incomplete, 'sys-users', { id: subject.userId }),
      true,
    );
  });
});

test('Favored Lists report reflects the same platform-scoped grants and Admin moderation', async () => {
  const key = 'sys-favored-lists';
  const admin = { userId: 'fav-admin', userName: 'Admin', role: SysBOUserRole.Admin };
  const user = { userId: 'fav-user', userName: 'User', role: SysBOUserRole.User };
  for (const subject of [admin, user]) {
    committedUsers.set(subject.userId, {
      id: subject.userId,
      name: subject.userName,
      role: subject.role,
      platformId: null,
      enabled: true,
    });
    const report = await authorization.userPlatformPermissions(admin, subject.userId);
    const authenticated = { ...subject, permissions: authorization.sessionPermissions(subject) };
    for (const context of report) {
      assert.equal(context.entities.filter((row) => row.id === key).length, 1);
      assert.ok(
        context.entities.every(
          (row) =>
            ![
              'sys-favored-list-folder-trees',
              'sys-availabilities',
              'sys-availability-exceptions',
            ].includes(row.id),
        ),
      );
      const row = context.entities.find((record) => record.id === key);
      const platformId = context.id === 'common' ? null : context.id;
      const codes = row.__fieldExplanations;
      assert.equal(
        codes.create.some(({ code }) => code === 'favoredListProjectPublish'),
        platformId === 'panoptes',
      );
      assert.equal(
        codes.read.some(({ code }) => code === 'favoredListProjectUse'),
        platformId === 'panoptes',
      );
      if (subject === user)
        assert.equal(
          codes.read.some(({ code }) => code === 'favoredListCompany'),
          platformId === 'panoptes',
        );
      await run(platformId, async () => {
        const access = authorization.favoredListAccess(authenticated);
        for (const action of ['read', 'create', 'update', 'delete'])
          assert.equal(row[action], access.rules[action].scope);
        assert.equal(access.rules.create.allows(), platformId !== null);
        assert.equal(access.canInspectAll, subject === admin);
        const own = {
          id: 'list',
          createdById: subject.userId,
          platformId,
          entityKey: 'sys-principals',
          visibility: 'Private',
        };
        assert.equal(access.rules.update.allows(own), platformId !== null);
        const foreign = { ...own, createdById: 'another-user', platformId: 'panoptes' };
        assert.equal(access.rules.update.allows(foreign), false);
        assert.equal(access.rules.read.allows(foreign), subject === admin);
        assert.equal(access.rules.delete.allows(foreign), false);
        assert.equal(
          access.rules.delete.allows({ ...foreign, visibility: 'Project' }),
          subject === admin,
        );
        assert.equal(
          access.rules.delete.allows({ ...foreign, platformId: 'protocrm', visibility: 'Project' }),
          false,
        );
      });
    }
    committedUsers.delete(subject.userId);
  }
});

test('permission rows describe the saved target, not the inspecting operator', async () => {
  const inspector = { userId: 'admin', userName: 'Admin', role: SysBOUserRole.Admin };
  for (const role of roles) {
    for (const platformId of origins) {
      const target = { id: 'target', name: 'Target', role, platformId, enabled: true };
      committedUsers.set(target.id, target);
      const rows = await authorization.userPlatformPermissions(inspector, target.id);
      assert.deepEqual(
        rows.map((row) => row.id),
        ['common', ...expectedPlatforms(role, platformId)],
      );
      const subject = { userId: target.id, userName: target.name, role, platformId };
      const permissions = authorization.sessionPermissions(subject);
      for (const row of rows) {
        assert.deepEqual(
          Object.fromEntries(
            row.entities.map(
              ({
                id,
                entityName,
                __fieldExplanations,
                __ownerCollectionPermissions,
                ...grants
              }) => {
                assert.deepEqual(
                  __ownerCollectionPermissions,
                  permissions.ownerCollectionPermissions?.[row.id]?.[id],
                );
                assert.ok(__fieldExplanations.read.length);
                assert.ok(typeof entityName === 'string' && entityName);
                for (const language of ['EN', 'EL'])
                  assert.ok(!resolveMetadataText(entityName, language).startsWith('@'));
                return [id, grants];
              },
            ),
          ),
          permissions.entityOperationScopes[row.id],
        );
        assert.equal(row.userId, target.id);
        const expected = row.id === 'common' ? null : true;
        assert.equal(row.execution, expected);
        assert.equal(row.inspection, expected);
        assert.equal(row.modification, expected);
        if (row.id !== 'common')
          assert.equal(
            row.execution,
            (await authorization.platformCapabilities(subject, row.id)).platformAccess,
          );
        if (row.id === 'panoptes') {
          await run(row.id, async () => {
            assert.equal(
              row.inspection,
              await authorization.can('read', subject, 'sys-guard-shift-exceptions'),
            );
            for (const action of ['create', 'update', 'delete']) {
              assert.equal(
                row.modification,
                await authorization.can(action, subject, 'sys-guard-shift-exceptions'),
              );
            }
          });
        }
        assert.equal(
          row.administration === 'full',
          await authorization.can('update', subject, 'sys-configurations'),
        );
        assert.equal(
          row.administration !== 'none',
          await authorization.can('read', subject, 'sys-configurations'),
        );
        assert.equal(
          row.administration,
          role === SysBOUserRole.Admin
            ? 'full'
            : role === SysBOUserRole.Superuser && expectedPlatforms(role, platformId).length
              ? 'read-only'
              : 'none',
        );
        assert.equal(
          row.principalsAndLicenses,
          role === SysBOUserRole.Admin
            ? 'all'
            : expectedPlatforms(role, platformId).length
              ? 'scoped'
              : 'none',
        );
      }
      committedUsers.set(target.id, { ...target, enabled: false });
      assert.deepEqual(await authorization.userPlatformPermissions(inspector, target.id), []);
    }
  }
  const target = {
    id: 'target',
    name: 'Target',
    role: SysBOUserRole.User,
    platformId: null,
    enabled: true,
  };
  committedUsers.set(target.id, target);
  await assert.rejects(
    authorization.userPlatformPermissions(
      { userId: 'other', userName: 'Other', role: SysBOUserRole.User },
      target.id,
    ),
  );
  assert.equal(
    (
      await authorization.userPlatformPermissions(
        { userId: 'target', userName: 'Target', role: SysBOUserRole.User },
        target.id,
      )
    ).length,
    3,
  );
});

test('self permissions rows report resolved operation scopes', async () => {
  const user = {
    id: 'target',
    name: 'Target',
    role: SysBOUserRole.User,
    enabled: true,
    platformId: 'panoptes',
  };
  committedUsers.set(user.id, user);
  const subject = {
    userId: user.id,
    userName: user.name,
    role: user.role,
    platformId: user.platformId,
  };
  const permissions = authorization.sessionPermissions(subject);
  const restricted = {
    ...permissions,
    platforms: {
      ...permissions.platforms,
      panoptes: {
        ...permissions.platforms.panoptes,
        entities: {
          ...permissions.platforms.panoptes.entities,
          'sys-guards': { read: true, create: false, update: false, delete: false },
        },
      },
    },
  };
  const rows = await authorization.userPlatformPermissions(
    { ...subject, permissions: restricted },
    user.id,
  );
  assert.deepEqual(
    rows.map((row) => row.id),
    ['common', 'panoptes'],
  );
  const { id, entityName, __fieldExplanations, ...grants } = rows[1].entities.find(
    (entity) => entity.id === 'sys-guards',
  );
  assert.deepEqual(grants, { read: 'none', create: 'none', update: 'none', delete: 'none' });
  assert.equal(__fieldExplanations.create[0].code, 'collectionGrantDenied');
  assert.equal(id, 'sys-guards');
  assert.ok(entityName);
});

test('Permissions collection preserves platform registry order without exposing its internal sort key', async () => {
  const inspector = { userId: 'admin', userName: 'Admin', role: SysBOUserRole.Admin };
  const target = { id: 'target', name: 'Target', role: SysBOUserRole.Admin, enabled: true };
  committedUsers.set(target.id, target);
  const expected = MANATOS_COMPANY.platforms.filter((platform) => platform.enabled);
  for (const platform of expected) {
    await run(platform.id, async () => {
      const readers = new Map([
        [
          'user-platform-permissions',
          async (query) => {
            assert.equal(query.sortField, 'platformOrder');
            assert.equal(query.sortType, 'number');
            const rows = await authorization.userPlatformPermissions(query.subject, query.owner.id);
            // Deliberately reverse input: the actual reader must sort by registry order.
            return collectAuthorizedRelatedCandidates(query, [...rows].reverse());
          },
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
      assert.deepEqual(
        collection.rows.map((row) => row.id),
        ['common', ...expected.map((item) => item.id)],
      );
      assert.deepEqual(
        collection.rows.map((row) => row.platformName),
        ['@CM.PermissionCommon', ...expected.map((item) => item.shortName)],
      );
      assert.ok(collection.rows.every((row) => !Object.hasOwn(row, 'platformOrder')));
      const permissions = authorization.sessionPermissions(inspector);
      for (const row of collection.rows) {
        const rowPlatform = MANATOS_COMPANY.platforms.find((item) => item.id === row.id) ?? null;
        const entityIds = row.entities.map(({ id }) => id);
        assert.deepEqual(
          entityIds,
          [...effectiveObjectKeys(MANATOS_COMPANY, rowPlatform)].filter((key) =>
            Object.hasOwn(permissions.entityOperationScopes[row.id], key),
          ),
        );
        assert.deepEqual(
          Object.fromEntries(
            row.entities.map(
              ({
                id,
                entityName,
                __fieldExplanations,
                __ownerCollectionPermissions,
                ...grants
              }) => {
                assert.deepEqual(
                  __ownerCollectionPermissions,
                  permissions.ownerCollectionPermissions?.[row.id]?.[id],
                );
                assert.ok(__fieldExplanations.read.length);
                assert.ok(typeof entityName === 'string' && entityName);
                return [id, grants];
              },
            ),
          ),
          permissions.entityOperationScopes[row.id],
        );
        assert.ok(
          row.entities.every(
            (entity) =>
              Object.keys(entity).length === (entity.__ownerCollectionPermissions ? 8 : 7),
          ),
        );
      }
    });
  }
});

test('authenticated Account projection uses canonical public User Fields in every runtime', async () => {
  const user = {
    id: 'public-account',
    name: 'Account',
    role: SysBOUserRole.User,
    enabled: true,
    email: 'account@example.test',
    emailVerified: true,
    passwordHash: 'never expose',
    firstName: 'Ada',
    lastName: 'Lovelace',
    principalId: 'linked-principal',
    photo: { id: 'photo-id', width: 100 },
    unknownInternalProperty: 'never expose',
  };
  for (const platform of [null, 'protocrm', 'panoptes']) {
    const result = await run(platform, () => projectPublicAccount(user));
    assert.equal(result.id, user.id);
    assert.equal(result.fullName, 'Ada Lovelace');
    assert.equal(result.emailVerificationStatus, 'Verified');
    assert.equal(result.localPasswordStatus, 'Configured');
    assert.equal(result.hasPassword, true);
    assert.equal(result.principalId, user.principalId);
    assert.deepEqual(result.photo, user.photo);
    assert.equal(Object.hasOwn(result, 'passwordHash'), false);
    assert.equal(Object.hasOwn(result, 'unknownInternalProperty'), false);
    assert.equal(Object.hasOwn(result, 'mode'), false);
  }
});

test('P1: only an authorized active Panoptes User or Superuser selects the extension', () => {
  for (const role of roles) {
    for (const platform of [null, 'protocrm', 'panoptes', 'unknown']) {
      for (const allowed of [true, false]) {
        const subject = { userId: 'p1', userName: 'P1', role };
        const expected =
          allowed && platform === 'panoptes' && ['User', 'Superuser'].includes(role)
            ? panoptesPolicy
            : null;
        assert.strictEqual(
          resolvePlatformAuthorizationPolicy(subject, platform, allowed),
          expected,
        );
        assert.deepEqual(
          authorization.sessionPermissions(subject).platformEntityOverrides,
          ['User', 'Superuser'].includes(role)
            ? {
                protocrm: { 'sys-favored-lists': { read: true, create: true } },
                panoptes: {
                  'sys-favored-lists': { read: true, create: true },
                  'sys-projects': { create: false },
                  'sys-project-locations': { create: false },
                  'sys-posts': { create: false },
                  'sys-guards': { read: false, create: false },
                },
              }
            : role === 'Admin'
              ? {
                  protocrm: { 'sys-favored-lists': { create: true } },
                  panoptes: { 'sys-favored-lists': { create: true } },
                }
              : undefined,
        );
      }
    }
  }
});

test('P1: one policy dispatch serves projections, CRUD and List record filtering without leakage', async (t) => {
  const subject = {
    userId: 'p1-superuser',
    userName: 'P1',
    role: SysBOUserRole.Superuser,
    platformId: null,
  };
  const permitted = { id: 'p1-other' };
  const own = { id: subject.userId };
  const before = authorization.sessionPermissions(subject);
  assert.equal(before.platforms.common.entities['sys-users'].create, false);
  // Synthetic rules are test-only and independent of Panoptes organizational eligibility.
  const extension = t.mock.method(
    panoptesPolicy,
    'prepare',
    () =>
      ({ action, entityKey, baseline }) => {
        if (entityKey === 'sys-users') {
          if (action === 'create') return allowAll;
          return scopedRule(
            (record) =>
              record.id === permitted.id ||
              (!(record.id === own.id && action === 'read') && baseline.allows(record)),
            action === 'read' && baseline.allows(),
            [{ code: 'scoped' }],
          );
        }
        if (entityKey === 'sys-guards' && action === 'create') return denyAll;
        return undefined;
      },
  );
  const permissions = authorization.sessionPermissions(subject);
  const authenticated = { ...subject, permissions };
  assert.deepEqual(permissions.platforms, before.platforms);
  assert.deepEqual(permissions.platformEntityOverrides, {
    protocrm: { 'sys-favored-lists': { read: true, create: true } },
    panoptes: {
      'sys-favored-lists': { read: true, create: true },
      'sys-users': { create: true },
      'sys-guards': { create: false },
    },
  });
  assert.ok(Object.isFrozen(permissions.platformEntityOverrides.panoptes['sys-users']));
  const verify = async (platform, expected) => {
    await run(platform, async () => {
      apiContextRuntime.setUser(authenticated);
      const permissionNode = apiContextRuntime
        .getContext()
        .getNode('$user.permissions', apiContextRuntime.currentLevel());
      assert.equal(
        permissionNode.getNode('platforms.common.entities["sys-users"].create').getValue(),
        expected,
      );
      assert.equal(permissionNode.getChild('platformEntityOverrides'), null);
      assert.equal(await authorization.can('create', authenticated, 'sys-users'), expected);
      for (const action of ['read', 'update', 'delete']) {
        assert.equal(
          await authorization.can(action, authenticated, 'sys-users', permitted),
          expected,
        );
      }
      assert.deepEqual(
        await authorization.filterListItems(authenticated, 'sys-users', [own, permitted]),
        expected ? [permitted] : [own],
      );
      assert.equal((await authorization.capabilities(authenticated, 'sys-users')).create, expected);
      assert.equal(await authorization.can('create', authenticated, 'sys-applications'), false);
      if (expected)
        assert.equal(await authorization.can('create', authenticated, 'sys-guards'), false);
    });
  };
  await Promise.all([verify('panoptes', true), verify('protocrm', false), verify(null, false)]);
  await run('panoptes', async () => {
    apiContextRuntime.setUser(authenticated);
    const node = apiContextRuntime
      .getContext()
      .getNode('$user.permissions', apiContextRuntime.currentLevel());
    const create = () => node.getNode('platforms.common.entities["sys-users"].create').getValue();
    assert.equal(create(), true);
    apiContextRuntime.setPlatform('protocrm');
    assert.equal(create(), false);
    apiContextRuntime.setPlatform('panoptes');
    assert.equal(create(), true);
    apiContextRuntime.setPlatform(null);
    assert.equal(create(), false);
    apiContextRuntime.setUser(null);
    apiContextRuntime.setPlatform('panoptes');
    assert.equal(
      apiContextRuntime.getContext().getNode('$user.permissions', apiContextRuntime.currentLevel()),
      null,
    );
  });
  // Authentication publishes the original session before selecting its runtime.
  const { token } = accessTokenStore.create(
    { id: subject.userId, name: subject.userName, role: subject.role, permissions },
    10,
  );
  try {
    await apiContextRuntime.runRequest('p1-auth', { method: 'GET', path: '/test' }, async () => {
      try {
        const headers = { authorization: 'Bearer ' + token, 'x-manatos-platform-id': 'panoptes' };
        const req = {
          app: { locals: { authorization } },
          header: (name) => headers[name.toLowerCase()],
        };
        await new Promise((resolve, reject) => {
          requireAuthenticated(req, {}, (error) => (error ? reject(error) : resolve()));
        });
        // A CRUD request receives freshly composed grants, not session-only scope stamps.
        assert.deepEqual(req.auth.permissions, {
          userRole: permissions.userRole,
          platforms: permissions.platforms,
          entityOperationScopes: permissions.entityOperationScopes,
          entityOperationExplanations: permissions.entityOperationExplanations,
          ownerCollectionPermissions: permissions.ownerCollectionPermissions,
          platformEntityOverrides: permissions.platformEntityOverrides,
        });
        assert.equal(req.auth.permissions.platformRecordScopeRevisions, undefined);
        assert.strictEqual(req.auth.permissions.platforms, permissions.platforms);
        assert.equal(apiContextRuntime.currentPlatformId(), 'panoptes');
        const node = apiContextRuntime
          .getContext()
          .getNode('$user.permissions', apiContextRuntime.currentLevel());
        assert.equal(
          node.getNode('platforms.common.entities["sys-users"].create').getValue(),
          true,
        );
      } finally {
        apiContextRuntime.endRequest();
      }
    });
  } finally {
    accessTokenStore.revokeAllForUser(subject.userId);
  }
  assert.deepEqual(permissions.platforms, before.platforms);
  extension.mock.restore();
  // A stale projected UI grant is not authority for executing a request.
  await run('panoptes', async () => {
    assert.equal(await authorization.can('create', authenticated, 'sys-users'), false);
    assert.equal(await authorization.can('read', authenticated, 'sys-users', permitted), false);
  });
});

test('C1: each authenticated request refreshes extension deltas from committed facts', async () => {
  const actor = { id: 'c1-user', name: 'C1', role: SysBOUserRole.Superuser, enabled: true };
  const subject = { userId: actor.id, userName: actor.name, role: actor.role };
  const company = { id: 'c1-company', principalType: 'Company', parentId: null };
  const person = {
    id: 'c1-person',
    principalType: 'Person',
    parentId: company.id,
    userId: actor.id,
  };
  const principals = new Map([
    [company.id, company],
    [person.id, person],
  ]);
  const service = new AuthorizationService({
    beginCommittedRead: () => () => {},
    committedUser: (id) => (id === actor.id ? actor : null),
    committedAuthorizationRows: () => principals,
  });
  const original = service.sessionPermissions(subject);
  assert.equal(original.platformEntityOverrides.panoptes['sys-users'].create, true);
  assert.equal(original.platforms.common.entities['sys-users'].create, false);
  const { token } = accessTokenStore.create({ ...actor, permissions: original }, 10);
  const request = (platform, expected, sessionOnly = false) =>
    run(platform, async () => {
      const headers = { authorization: `Bearer ${token}`, 'x-manatos-platform-id': platform };
      const req = {
        app: { locals: { authorization: service } },
        header: (name) => headers[name.toLowerCase()],
      };
      await new Promise((resolve, reject) => {
        const middleware = sessionOnly ? requireAuthenticatedSession : requireAuthenticated;
        middleware(req, {}, (error) => (error ? reject(error) : resolve()));
      });
      assert.strictEqual(req.auth.permissions.platforms, original.platforms);
      const node = apiContextRuntime
        .getContext()
        .getNode('$user.permissions', apiContextRuntime.currentLevel());
      assert.equal(
        node.getNode('platforms.common.entities["sys-users"].create').getValue(),
        expected,
      );
      assert.equal(await service.can('create', req.auth, 'sys-users'), expected);
      const rows = await service.userPlatformPermissions(
        { ...subject, permissions: original },
        actor.id,
      );
      assert.equal(rows[0].entities.find((entity) => entity.id === 'sys-users').create, 'none');
      assert.equal(
        rows.find((row) => row.id === platform).entities.find((entity) => entity.id === 'sys-users')
          .create,
        expected ? 'scoped' : 'none',
      );
      return req.auth.permissions;
    });
  try {
    const ordinary = await request('panoptes', true);
    assert.equal(ordinary.platformRecordScopeRevisions, undefined);
    assert.deepEqual(await request('panoptes', true, true), original);
    await request('protocrm', false);
    principals.delete(person.id);
    const removed = await request('panoptes', false, true);
    assert.notEqual(
      removed.platformRecordScopeRevisions.panoptes,
      original.platformRecordScopeRevisions.panoptes,
    );
    assert.deepEqual(removed.platformEntityOverrides, {
      protocrm: { 'sys-favored-lists': { read: true, create: true } },
      panoptes: {
        'sys-favored-lists': { read: true, create: true },
        'sys-projects': { create: false },
        'sys-project-locations': { create: false },
        'sys-posts': { create: false },
        'sys-guards': { read: false, create: false },
      },
    });
    assert.strictEqual(accessTokenStore.validate(token).permissions, original);
    principals.set(person.id, person);
    const restored = await request('panoptes', true, true);
    assert.deepEqual(restored, original);
    await request('protocrm', false);
    await request('panoptes', true);
    assert.equal(original.platforms.common.entities['sys-users'].create, false);
    assert.equal(original.platformEntityOverrides.panoptes['sys-users'].create, true);
  } finally {
    accessTokenStore.revokeAllForUser(actor.id);
  }
});
