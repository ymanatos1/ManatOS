import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  allManatOSObjectDeclarations,
  allManatOSEntityDeclarations,
  MANATOS_COMPANY,
  resolvePlatform,
  effectiveEntityKeys,
  createEntitiesContext,
  apiPathFor,
  SysBOUserRole,
  relationshipCandidateMatches,
} from '@manatos/shared/modern';
import { Ctx2UiRoot } from '../../shared.UI/dist/runtime/ctx2-ui-root.js';
import { uiListResolvedColumns, uiListAvailableViews } from '../../shared.UI/dist/components/list/ListMetadata.js';
import { uiEntryUIViewOptions } from '../../shared.UI/dist/components/entry/EntryViews.js';
import { uiEntryRelatedCollection } from '../../shared.UI/dist/components/entry/EntrySections.js';
import { resolveUiPageRoute } from '../../shared.UI/dist/pages/page.js';
import { JsonFilePersistence } from '../../api/dist/storage/json-file-persistence.js';
import { InMemoryDataStore } from '../../api/dist/storage/in-memory-data-store.js';
import { GenericSysBOService } from '../../api/dist/services/sysbo/generic-service.js';
import { AuthorizationService } from '../../api/dist/auth/authorization-service.js';
import { apiContextRuntime } from '../../api/dist/context/api-context-runtime.js';
import { resolveEntityReferences } from '../../api/dist/services/sysbo/reference-resolution.js';
import { collectAuthorizedRelatedCandidates, relatedCollectionBinding, resolveRelatedCollections, validateRelatedCollectionReaders } from '../../api/dist/services/sysbo/related-collection-resolution.js';
import { buildOpenApiSpec } from '../../api/dist/openapi.js';

const entityKey = 'sys-round5-proof-items';
const resource = '/api/v1/SysRound5ProofItems';
const metadata = allManatOSEntityDeclarations[entityKey]?.metadata;
const admin = { userId: 'proof-admin', userName: 'Round5 Admin', role: SysBOUserRole.Admin };
const superuser = { userId: 'proof-superuser', userName: 'Round5 Superuser', role: SysBOUserRole.Superuser };
const user = { userId: 'proof-user', userName: 'Round5 User', role: SysBOUserRole.User };
const actor = { userName: admin.userName, source: 'system' };
const options = { clientKind: 'round5-proof', clientVersion: '1.0', runtimeMode: 'test' };
const platform = (key) => resolvePlatform(MANATOS_COMPANY, key);

async function selected(platformId, execute) {
  return apiContextRuntime.runRequest(platformId, { method: 'TEST', path: '/round5' }, async () => {
    const owner = apiContextRuntime.currentOwnership();
    try {
      apiContextRuntime.setPlatform(platformId);
      return await execute();
    } finally {
      apiContextRuntime.endRequest(owner);
    }
  });
}

const query = { page: 1, pageSize: 50, filters: {}, direction: 'asc' };
const withStore = async (execute) => {
  const dir = await mkdtemp(join(tmpdir(), 'manatos-round5-proof-'));
  try {
    const path = join(dir, 'database.json');
    const persistence = new JsonFilePersistence(path);
    const store = new InMemoryDataStore(persistence);
    await store.initialize();
    return await execute({ store, persistence, path });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

// Deliberate precondition: this file runs only in the isolated fixture build.
// A missing fixture is a test failure, not a skipped test or false green result.
test('metadata-only fixture enters the one canonical subsystem inventory', () => {
  assert.ok(metadata, 'test Entity must be injected into applications subsystem metadata');
  assert.equal(allManatOSObjectDeclarations[entityKey]?.kind, 'entity');
  assert.equal(metadata.subsystem, 'applications');
  assert.equal(apiPathFor(entityKey), 'SysRound5ProofItems');
  assert.deepEqual(metadata.relationships.parent.references, { objectKey: entityKey, fields: ['id'] });
});

test('platform selection composes Entity and UI exclusively for protoCRM', () => {
  const proto = platform('protocrm');
  const panoptes = platform('panoptes');
  assert.equal(effectiveEntityKeys(MANATOS_COMPANY, proto).has(entityKey), true);
  assert.equal(effectiveEntityKeys(MANATOS_COMPANY, panoptes).has(entityKey), false);
  assert.equal(effectiveEntityKeys(MANATOS_COMPANY, null).has(entityKey), false);
  assert.ok(createEntitiesContext(MANATOS_COMPANY, proto).sysRound5ProofItems);
  assert.equal(createEntitiesContext(MANATOS_COMPANY, panoptes).sysRound5ProofItems, undefined);
});

test('NG1 and EJS1 shared native UI readers derive List, views, Entry and related metadata', () => {
  const root = new Ctx2UiRoot(options);
  root.selectPlatform(platform('protocrm'));
  assert.equal(root.entityMetadata(entityKey)?.key, entityKey);
  assert.equal(root.entityUIMetadata(entityKey)?.key, entityKey);
  assert.deepEqual(uiListResolvedColumns(entityKey, 'compact', 'EN', root).map((x) => x.field), ['name', 'enabled']);
  assert.deepEqual(uiListAvailableViews(entityKey, 'EN', root).map((x) => x.key), ['main', 'compact']);
  assert.ok(uiEntryUIViewOptions(entityKey, 'main', 'edit', 'EN', root).some((x) => x.key === 'main' && x.available));
  assert.equal(uiEntryRelatedCollection(entityKey, 'children', 'main', root)?.entityKey, entityKey);
  assert.equal(resolveUiPageRoute(`/bo/${entityKey}`, MANATOS_COMPANY, 'EN', root)?.kind, 'list');
  assert.equal(resolveUiPageRoute(`/bo/${entityKey}/new`, MANATOS_COMPANY, 'EN', root)?.kind, 'entry');
  root.selectPlatform(platform('panoptes'));
  assert.equal(root.entityMetadata(entityKey), null);
  assert.deepEqual(uiListResolvedColumns(entityKey, 'main', 'EN', root), []);
  assert.deepEqual(uiEntryUIViewOptions(entityKey, 'main', 'view', 'EN', root), []);
  assert.equal(resolveUiPageRoute(`/bo/${entityKey}`, MANATOS_COMPANY, 'EN', root), null);
});

test('generic repository and CRUD create/update/read/list/delete without a per-Entity service', async () => {
  await withStore(async ({ store }) => selected('protocrm', async () => {
    const repo = store.repositoryForObjectKey(entityKey);
    assert.ok(repo, 'metadata-only repository');
    assert.equal(repo, store.repositoryForObjectKey(entityKey), 'one repository identity');
    const service = new GenericSysBOService(store, repo, metadata);
    const created = await service.create({ name: 'Proof A', details: 'From metadata' }, actor);
    assert.match(created.id, /^[0-9a-f-]{36}$/i);
    assert.equal((await service.get(created.id)).details, 'From metadata');
    await service.update(created.id, { details: 'Updated' }, actor);
    const listed = await service.list(query);
    assert.equal(listed.total, 1);
    assert.equal(listed.items[0].details, 'Updated');
    await service.delete(created.id, actor);
    assert.equal(await service.get(created.id), null);
  }));
});

test('ordinary records survive JSON restart; old collection names remain present', async () => {
  await withStore(async ({ store, persistence, path }) => {
    let id;
    await selected('protocrm', async () => {
      const service = new GenericSysBOService(store, store.repositoryForObjectKey(entityKey), metadata);
      id = (await service.create({ name: 'Durable' }, actor)).id;
    });
    const disk = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(disk.sysRound5ProofItems[id].name, 'Durable');
    assert.ok(disk.sysUsers);
    assert.ok(disk.sysPrincipals);
    const restarted = new InMemoryDataStore(persistence);
    await restarted.initialize();
    assert.equal(restarted.collectionForObjectKey(entityKey).get(id).name, 'Durable');
  });
});

test('generic implicit transaction commits and failed multi-operation transaction rolls back atomically', async () => {
  await withStore(async ({ store, persistence }) => selected('protocrm', async () => {
    const repo = store.repositoryForObjectKey(entityKey);
    const service = new GenericSysBOService(store, repo, metadata);
    await store.executeTransaction(async () => {
      await service.create({ name: 'Committed A' }, actor);
      await service.create({ name: 'Committed B' }, actor);
    });
    assert.equal((await service.list(query)).total, 2);
    await assert.rejects(store.executeTransaction(async () => {
      await service.create({ name: 'Rolled back C' }, actor);
      await service.create({ name: 'Rolled back D' }, actor);
      throw Error('intentional rollback');
    }), /intentional rollback/);
    assert.equal(store.repositoryForObjectKey(entityKey), repo);
    assert.equal((await service.list(query)).total, 2);
    const restarted = new InMemoryDataStore(persistence);
    await restarted.initialize();
    assert.equal(restarted.collectionForObjectKey(entityKey).size, 2);
  }));
});

test('relationships, inverse related collections, and authorized reference expansion work from metadata', async () => {
  await withStore(async ({ store }) => selected('protocrm', async () => {
    const service = new GenericSysBOService(store, store.repositoryForObjectKey(entityKey), metadata);
    const parent = await service.create({ name: 'Parent' }, actor);
    const child = await service.create({ name: 'Child', parentId: parent.id }, actor);
    const authorization = new AuthorizationService(store);
    const ui = apiContextRuntime.entityUIMetadata(entityKey);
    const readers = new Map([[entityKey, async (input) => collectAuthorizedRelatedCandidates(input,
      service.matchingRelatedRaw((record) => relationshipCandidateMatches(input.binding, 'inverse', input.owner, record)))]]);
    validateRelatedCollectionReaders(ui, readers);
    const bound = relatedCollectionBinding(entityKey, ui.record.relatedCollections.children);
    assert.equal(bound.sourceObjectKey, entityKey);
    const collections = await resolveRelatedCollections(entityKey, parent, ui, 'children', readers, admin);
    assert.equal(collections.children.error, null);
    assert.deepEqual(collections.children.rows.map((row) => row.name), ['Child']);
    const references = await resolveEntityReferences(entityKey, [child], admin, authorization,
      async (key, id) => key === entityKey ? store.collectionForObjectKey(key).get(id) ?? null : null);
    assert.deepEqual(references[entityKey]?.map((row) => row.id), [parent.id]);
    await assert.rejects(service.delete(parent.id, actor), (error) => error?.code === 'DELETE_RESTRICTED_BY_RELATIONSHIP');
    assert.ok(await service.get(parent.id), 'restricted deletion retains owner');
  }));
});

test('new Entity obeys existing authorization and cross-platform guard for all roles', async () => {
  const auth = new AuthorizationService({});
  await selected('protocrm', async () => {
    assert.equal(await auth.can('create', admin, entityKey), true);
    assert.equal(await auth.can('read', superuser, entityKey), true);
    assert.equal(await auth.can('create', superuser, entityKey), false);
    assert.equal(await auth.can('read', user, entityKey), false);
  });
  await selected('panoptes', async () => {
    for (const action of ['read', 'create', 'update', 'delete'])
      assert.equal(await auth.can(action, admin, entityKey), false);
  });
});

test('OpenAPI derives ordinary resource paths and preserves specialized endpoints', () => {
  const paths = buildOpenApiSpec().paths;
  assert.ok(paths[resource]);
  assert.ok(paths[`${resource}/{id}`]);
  assert.ok(paths[`${resource}/$metadata`]);
  assert.ok(paths['/api/v1/SysUsers/{id}/verify-email']);
  assert.ok(paths['/api/v1/SysConfigurations']);
  assert.ok(paths['/api/v1/SysExtAuthProviders/definitions']);
});

test('real generic CRUD route handlers enforce authorization and selected-platform membership', async () => {
  const { createSysBORouter } = await import('../../api/dist/http/routes/sysbo-router.js');
  await withStore(async ({ store }) => {
    const service = new GenericSysBOService(store, store.repositoryForObjectKey(entityKey), metadata);
    const auth = new AuthorizationService(store);
    const router = createSysBORouter(service, metadata, auth);
    const findHandler = (method, path) => {
      // Actual Express routers expose `stack`; the isolated proof environment
      // can also expose an unnetworked registration shim with the same handlers.
      const route = router._proofRoutes?.find((x) => x.method === method && x.path === path);
      if (route) return route.handlers.at(-1);
      const layer = router.stack?.find((x) => x.route?.path === path && x.route.methods[method]);
      return layer?.route?.stack.at(-1)?.handle;
    };
    const create = findHandler('post', '/');
    const read = findHandler('get', '/:id');
    const update = findHandler('patch', '/:id');
    const remove = findHandler('delete', '/:id');
    for (const handler of [create, read, update, remove])
      assert.equal(typeof handler, 'function', 'canonical generic CRUD route registered');
    const dispatch = (handler, subject, body = {}, params = {}) => {
      const response = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.payload = payload; return this; },
      };
      return Promise.resolve(handler({ auth: subject, body, params, query: {} }, response))
        .then(() => response);
    };
    await selected('protocrm', async () => {
      await assert.rejects(dispatch(create, user, { name: 'Unauthorized' }), /not authorized/i);
      const created = await dispatch(create, admin, { name: 'Router item' });
      assert.equal(created.statusCode, 201);
      const id = created.payload.data.id;
      assert.equal((await dispatch(read, admin, {}, { id })).payload.data.name, 'Router item');
      assert.equal((await dispatch(update, admin, { details: 'Via router' }, { id })).payload.data.details, 'Via router');
      await dispatch(remove, admin, {}, { id });
      assert.equal(await service.get(id), null);
    });
    await selected('panoptes', async () => {
      await assert.rejects(dispatch(create, admin, { name: 'Wrong platform' }), /not authorized/i);
    });
  });
});

test('generic explicit transaction commit and rollback preserve durable collection identity', async () => {
  await withStore(async ({ store, persistence }) => selected('protocrm', async () => {
    const repo = store.repositoryForObjectKey(entityKey);
    const service = new GenericSysBOService(store, repo, metadata);
    const owner = 'round5-proof-owner';
    const toCommit = await store.beginTransaction(owner);
    await store.runInExplicitTransaction(toCommit, owner, () => service.create({ name: 'Explicit committed' }, actor));
    assert.deepEqual((await store.commitTransaction(toCommit, owner)).failures, []);
    const toRollback = await store.beginTransaction(owner);
    await store.runInExplicitTransaction(toRollback, owner, () => service.create({ name: 'Explicit rolled back' }, actor));
    assert.equal((await service.list(query)).total, 2);
    assert.deepEqual((await store.rollbackTransaction(toRollback, owner)).failures, []);
    assert.equal(store.repositoryForObjectKey(entityKey), repo);
    assert.equal((await service.list(query)).total, 1);
    const restarted = new InMemoryDataStore(persistence);
    await restarted.initialize();
    const names = [...restarted.collectionForObjectKey(entityKey).values()].map((item) => item.name);
    assert.deepEqual(names, ['Explicit committed']);
  }));
});


test('legacy JSON snapshots without the new collection initialize it empty without changing old records', async () => {
  await withStore(async ({ store, persistence, path }) => {
    const userId = '123e4567-e89b-42d3-a456-426614174000';
    await writeFile(path, JSON.stringify({ sysUsers: { [userId]: { name: 'Old user', enabled: true } }, sysPrincipals: {} }));
    const restarted = new InMemoryDataStore(persistence);
    await restarted.initialize();
    assert.equal(restarted.collectionForObjectKey(entityKey).size, 0);
    assert.equal(restarted.collectionForObjectKey('sys-users').get(userId).name, 'Old user');
  });
});
