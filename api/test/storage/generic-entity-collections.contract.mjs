import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  allManatOSObjectDeclarations,
  allManatOSStoredObjectDeclarations,
  allManatOSEntityDeclarations,
  apiPathFor,
} from '../../../shared/dist/modern.js';
import { JsonFilePersistence } from '../../dist/storage/json-file-persistence.js';
import { InMemoryDataStore } from '../../dist/storage/in-memory-data-store.js';
import { GenericSysBOService } from '../../dist/services/sysbo/generic-service.js';
import { emptyDatabaseState } from '../../dist/storage/types.js';

test('all canonical objects have one JSON collection and only Entities have repositories', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'manatos-generic-collections-'));
  try {
    const persistence = new JsonFilePersistence(join(dir, 'database.json'));
    const empty = emptyDatabaseState();
    const objectKeys = Object.keys(allManatOSStoredObjectDeclarations);
    const { extensions, recordSavingReceipts, ...canonicalCollections } = empty;
    assert.equal(Object.keys(canonicalCollections).length, objectKeys.length);
    assert.deepEqual(Object.keys(extensions), []);
    assert.ok(recordSavingReceipts instanceof Map);
    assert.equal(recordSavingReceipts.size, 0);
    for (const [key, declaration] of Object.entries(allManatOSStoredObjectDeclarations)) {
      assert.ok(empty[declaration.name] instanceof Map, key);
    }
    await persistence.save(empty);
    const disk = JSON.parse(await readFile(join(dir, 'database.json'), 'utf8'));
    assert.deepEqual(
      Object.keys(disk).sort(),
      Object.values(allManatOSStoredObjectDeclarations)
        .map(({ name }) => name)
        .sort(),
    );
    const store = new InMemoryDataStore(persistence);
    await store.initialize();
    assert.equal(store.collectionForObjectKey('recordSavingReceipts'), null);
    for (const key of Object.keys(allManatOSObjectDeclarations)) {
      if (!Object.hasOwn(allManatOSStoredObjectDeclarations, key))
        assert.equal(store.collectionForObjectKey(key), null, key);
    }
    assert.equal(store.repositoryForObjectKey('recordSavingReceipts'), null);
    for (const [key, declaration] of Object.entries(allManatOSStoredObjectDeclarations)) {
      assert.ok(store.collectionForObjectKey(key) instanceof Map);
      assert.equal(store.repositoryForObjectKey(key) !== null, declaration.kind === 'entity');
      if (declaration.kind === 'entity') {
        assert.equal(store.repositoryForObjectKey(key), store[declaration.name]);
      }
    }
    assert.equal(
      Object.keys(allManatOSEntityDeclarations).length,
      Object.values(allManatOSObjectDeclarations).filter(({ kind }) => kind === 'entity').length,
    );
    for (const declaration of Object.values(allManatOSEntityDeclarations)) {
      if (declaration.key === 'sys-configurations') continue; // Dedicated admin resource.
      assert.equal(
        `${declaration.name[0].toUpperCase()}${declaration.name.slice(1)}`,
        apiPathFor(declaration.key),
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('metadata-defined collections retain legacy JSON compatibility and rollback Map identity', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'manatos-generic-rollback-'));
  try {
    const path = join(dir, 'database.json');
    // Existing JSON snapshots may omit whole collections and extension tables.
    await writeFile(path, JSON.stringify({ sysGuards: { one: { name: 'Existing' } } }));
    const persistence = new JsonFilePersistence(path);
    const store = new InMemoryDataStore(persistence);
    await store.initialize();
    const collection = store.collectionForObjectKey('sys-guards');
    const repository = store.repositoryForObjectKey('sys-guards');
    assert.equal(collection.get('one').id, 'one');
    await assert.rejects(
      store.executeTransaction(async () => {
        store.collectionForObjectKey('sys-guards').set('two', { id: 'two', name: 'Uncommitted' });
        throw new Error('transaction rejected');
      }),
      /transaction rejected/,
    );
    assert.equal(store.collectionForObjectKey('sys-guards'), collection);
    assert.equal(store.repositoryForObjectKey('sys-guards'), repository);
    assert.equal(collection.has('two'), false);
    assert.equal(collection.get('one').name, 'Existing');
    await store.executeTransaction(async () => {
      store.collectionForObjectKey('sys-guards').set('three', { id: 'three', name: 'Durable' });
    });
    const restarted = new InMemoryDataStore(persistence);
    await restarted.initialize();
    assert.equal(restarted.collectionForObjectKey('sys-guards').get('three').name, 'Durable');
    const explicit = await store.beginTransaction('round3-owner');
    await store.runInExplicitTransaction(explicit, 'round3-owner', () =>
      store.executeTransaction(async () => {
        store
          .collectionForObjectKey('sys-guards')
          .set('four', { id: 'four', name: 'Explicit rollback' });
      }),
    );
    assert.equal(collection.has('four'), false);
    assert.equal(
      store.runInExplicitTransaction(explicit, 'round3-owner', () =>
        store.collectionForObjectKey('sys-guards').has('four'),
      ),
      true,
    );
    const rolledBack = await store.rollbackTransaction(explicit, 'round3-owner');
    assert.deepEqual(rolledBack.failures, []);
    assert.equal(collection.has('four'), false);
    assert.equal(store.collectionForObjectKey('sys-guards'), collection);
    assert.equal(store.repositoryForObjectKey('sys-guards'), repository);
    const onDisk = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(onDisk.sysGuards.three.id, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('one canonical ordinary Entity repository supports CRUD and durable restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'manatos-generic-crud-'));
  try {
    const persistence = new JsonFilePersistence(join(dir, 'database.json'));
    const store = new InMemoryDataStore(persistence);
    await store.initialize();
    const definition = allManatOSEntityDeclarations['sys-guards'];
    const service = new GenericSysBOService(
      store,
      store.repositoryForObjectKey(definition.key),
      definition.metadata,
    );
    const actor = { userName: 'Round 3', source: 'system' };
    // Generic CRUD now exercises the canonical Guard references as well as identity fields.
    const personId = '11111111-1111-4111-8111-111111111111';
    const companyId = '22222222-2222-4222-8222-222222222222';
    store.collectionForObjectKey('sys-principals').set(personId, {
      id: personId,
      name: 'Guard person',
      principalType: 'Person',
    });
    store.collectionForObjectKey('sys-principals').set(companyId, {
      id: companyId,
      name: 'Guard employer',
      principalType: 'Company',
    });
    const created = await service.create(
      {
        name: 'Guard A',
        principalId: personId,
        employerCompanyId: companyId,
      },
      actor,
    );
    assert.equal(created.principalId, personId);
    assert.equal(created.employerCompanyId, companyId);
    assert.equal((await service.get(created.id)).name, 'Guard A');
    await service.update(created.id, { name: 'Guard B' }, actor);
    const restarted = new InMemoryDataStore(persistence);
    await restarted.initialize();
    assert.equal(restarted.collectionForObjectKey(definition.key).get(created.id).name, 'Guard B');
    await service.delete(created.id, actor);
    assert.equal(await service.get(created.id), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
