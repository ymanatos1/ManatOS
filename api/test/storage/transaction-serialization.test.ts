import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sysBOApplicationsMetadata } from '@manatos/shared';
import { SYSTEM_AUDIT_ACTOR } from '../../src/audit/audit-service.js';
import { GenericSysBOService } from '../../src/services/sysbo/generic-service.js';
import { InMemoryDataStore } from '../../src/storage/in-memory-data-store.js';
import { JsonFilePersistence } from '../../src/storage/json-file-persistence.js';

async function fixture() {
  const folder = await mkdtemp(join(tmpdir(), 'manatos-tx-guard-'));
  const store = new InMemoryDataStore(new JsonFilePersistence(join(folder, 'database.json')));
  await store.initialize();
  return {
    store,
    applications: new GenericSysBOService(store, store.sysApplications, sysBOApplicationsMetadata),
  };
}

describe('in-process explicit transaction isolation', () => {
  it('prevents foreign writes/transactions until rollback and preserves committed records', async () => {
    const { store, applications } = await fixture();
    const original = await applications.create(
      { name: 'Before', fullName: 'Before', enabled: true },
      SYSTEM_AUDIT_ACTOR,
    );
    const id = await store.beginTransaction('owner');
    await store.runInExplicitTransaction(id, 'owner', () =>
      applications.update(original.id, { name: 'Temporary' }, SYSTEM_AUDIT_ACTOR),
    );
    await expect(
      applications.create(
        { name: 'Foreign', fullName: 'Foreign', enabled: true },
        SYSTEM_AUDIT_ACTOR,
      ),
    ).rejects.toThrow('active explicit transaction');
    await expect(store.beginTransaction('other')).rejects.toThrow('active explicit transaction');
    expect((await applications.get(original.id))?.name).toBe('Before');
    expect(
      (await store.runInExplicitTransaction(id, 'owner', () => applications.get(original.id)))
        ?.name,
    ).toBe('Temporary');
    const result = await store.rollbackTransaction(id, 'owner');
    expect(result.failures).toEqual([]);
    expect((await applications.get(original.id))?.name).toBe('Before');
    const saved = await applications.create(
      { name: 'After', fullName: 'After', enabled: true },
      SYSTEM_AUDIT_ACTOR,
    );
    expect((await applications.get(saved.id))?.name).toBe('After');
  });

  it('serializes parallel implicit writes without lost updates', async () => {
    const { store, applications } = await fixture();
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        applications.create(
          { name: `Item ${index}`, fullName: `Item ${index}`, enabled: true },
          SYSTEM_AUDIT_ACTOR,
        ),
      ),
    );
    expect(new Set(results.map((item) => item.id)).size).toBe(8);
    expect(store.sysApplications.values()).toHaveLength(8);
  });
});

describe('explicit transaction mutation coordination', () => {
  it('blocks flush and binary writes from another request, then permits them after rollback', async () => {
    const { store } = await fixture();
    const transactionId = await store.beginTransaction('owner');
    await expect(store.flush()).rejects.toThrow('active explicit transaction');
    await expect(store.save()).rejects.toThrow('active explicit transaction');
    await expect(
      store.writePicture('sys-users', 'entry', 'picture', 'image/png', Buffer.from([1]), 'rev'),
    ).rejects.toThrow('active explicit transaction');
    await store.rollbackTransaction(transactionId, 'owner');
    expect((await store.flush()).flushed).toBe(true);
  });
});

describe('failed recovery is terminal and fail-closed', () => {
  it('records an unsuccessful rollback and rejects subsequent writes, without replaying compensation', async () => {
    const { store, applications } = await fixture();
    const id = await store.beginTransaction('owner');
    let attempts = 0;
    store.runInExplicitTransaction(id, 'owner', () =>
      store.registerExplicitTransactionActions('failed compensation', {
        rollback: [
          {
            description: 'restore unavailable',
            execute: async () => {
              attempts += 1;
              throw new Error('picture backup missing');
            },
          },
        ],
      }),
    );
    const result = await store.rollbackTransaction(id, 'owner');
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.description).toBe('restore unavailable');
    expect((await store.rollbackTransaction(id, 'owner')).failures).toEqual(result.failures);
    expect(attempts).toBe(1);
    await expect(
      applications.create(
        { name: 'Blocked', fullName: 'Blocked', enabled: true },
        SYSTEM_AUDIT_ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'TRANSACTION_RECOVERY_REQUIRED' });
    await expect(store.beginTransaction('other')).rejects.toMatchObject({
      code: 'TRANSACTION_RECOVERY_REQUIRED',
    });
    await expect(store.flush()).rejects.toMatchObject({ code: 'TRANSACTION_RECOVERY_REQUIRED' });
  });
});

describe('durable JSON recovery guard', () => {
  it('rejects startup after an interrupted explicit transaction', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'manatos-restart-pending-'));
    const filePath = join(folder, 'database.json');
    const original = new InMemoryDataStore(new JsonFilePersistence(filePath));
    await original.initialize();
    await original.beginTransaction('owner');
    const restarted = new InMemoryDataStore(new JsonFilePersistence(filePath));
    await expect(restarted.initialize()).rejects.toThrow('Datastore recovery required');
  });

  it('allows startup after clean rollback and after clean commit', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'manatos-restart-clean-'));
    const filePath = join(folder, 'database.json');
    const store = new InMemoryDataStore(new JsonFilePersistence(filePath));
    await store.initialize();
    const rollbackId = await store.beginTransaction('owner');
    expect((await store.rollbackTransaction(rollbackId, 'owner')).failures).toEqual([]);
    const commitId = await store.beginTransaction('owner');
    expect((await store.commitTransaction(commitId, 'owner')).failures).toEqual([]);
    await expect(
      new InMemoryDataStore(new JsonFilePersistence(filePath)).initialize(),
    ).resolves.toBeUndefined();
  });

  it('blocks startup after a failed rollback, including after in-memory state is lost', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'manatos-restart-failed-'));
    const filePath = join(folder, 'database.json');
    const store = new InMemoryDataStore(new JsonFilePersistence(filePath));
    await store.initialize();
    const id = await store.beginTransaction('owner');
    store.runInExplicitTransaction(id, 'owner', () =>
      store.registerExplicitTransactionActions('unrecoverable mutation', {
        rollback: [
          {
            description: 'broken restore',
            execute: async () => {
              throw new Error('broken');
            },
          },
        ],
      }),
    );
    expect((await store.rollbackTransaction(id, 'owner')).failures).toHaveLength(1);
    await expect(
      new InMemoryDataStore(new JsonFilePersistence(filePath)).initialize(),
    ).rejects.toThrow('Datastore recovery required');
  });

  it('rejects direct flush/save inside an explicit transaction, including its owning context', async () => {
    const { store } = await fixture();
    const id = await store.beginTransaction('owner');
    await expect(store.runInExplicitTransaction(id, 'owner', () => store.save())).rejects.toThrow(
      'not supported',
    );
    await expect(store.runInExplicitTransaction(id, 'owner', () => store.flush())).rejects.toThrow(
      'not supported',
    );
    expect((await store.rollbackTransaction(id, 'owner')).failures).toEqual([]);
    await expect(store.save()).resolves.toBeUndefined();
  });

  it('clears the standalone save guard after success', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'manatos-restart-standalone-'));
    const filePath = join(folder, 'database.json');
    const store = new InMemoryDataStore(new JsonFilePersistence(filePath));
    await store.initialize();
    await store.save();
    await store.flush();
    await expect(
      new InMemoryDataStore(new JsonFilePersistence(filePath)).initialize(),
    ).resolves.toBeUndefined();
  });

  it('keeps the durable guard after a failed implicit JSON write', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'manatos-restart-implicit-'));
    const filePath = join(folder, 'database.json');
    const persistence = new JsonFilePersistence(filePath);
    const store = new InMemoryDataStore(persistence);
    await store.initialize();
    persistence.save = async () => {
      throw new Error('simulated disk failure');
    };
    await expect(store.executeTransaction(async () => undefined)).rejects.toThrow(
      'simulated disk failure',
    );
    await expect(
      new InMemoryDataStore(new JsonFilePersistence(filePath)).initialize(),
    ).rejects.toThrow('Datastore recovery required');
  });

  it('reports marker cleanup failure as terminal and retains restart protection', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'manatos-restart-cleanup-'));
    const filePath = join(folder, 'database.json');
    const persistence = new JsonFilePersistence(filePath);
    const store = new InMemoryDataStore(persistence);
    await store.initialize();
    const id = await store.beginTransaction('owner');
    persistence.clearRecoveryPending = async () => {
      throw new Error('simulated marker cleanup failure');
    };
    const result = await store.commitTransaction(id, 'owner');
    expect(result.failures[0]?.description).toBe('Clear durable transaction recovery marker');
    expect((await store.commitTransaction(id, 'owner')).failures).toEqual(result.failures);
    await expect(
      new InMemoryDataStore(new JsonFilePersistence(filePath)).initialize(),
    ).rejects.toThrow('Datastore recovery required');
  });
});
