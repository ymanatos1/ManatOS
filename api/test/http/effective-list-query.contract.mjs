import test from 'node:test';
import assert from 'node:assert/strict';
import { compileExpression, sysBOPrincipalsMetadata } from '@manatos/shared/modern';
import { apiContextRuntime } from '../../dist/context/api-context-runtime.js';
import { InMemoryRepository } from '../../dist/storage/in-memory-repository.js';
import { GenericSysBOService } from '../../dist/services/sysbo/generic-service.js';

const run = (platform, operation) =>
  apiContextRuntime.runRequest(platform ?? 'common', { method: 'GET', path: '/test' }, async () => {
    try {
      apiContextRuntime.setPlatform(platform);
      return await operation();
    } finally {
      apiContextRuntime.endRequest();
    }
  });

// Real generic query, CTX2 platform projection, and canonical Principal metadata.
// A storage fixture records extension access to prove authorization comes first.
test('effective List Fields participate before pagination without projecting unauthorized records', async () => {
  const ids = Array.from({ length: 5 }, (_, i) => '00000000-0000-4000-8000-00000000000' + (i + 1));
  const records = new Map(
    ids.map((id, i) => [
      id,
      {
        id,
        name: 'Company ' + i,
        principalType: 'Company',
        platformId: 'panoptes',
        parentId: null,
        userId: null,
        createdAt: String(i),
      },
    ]),
  );
  const roles = new Map([
    [ids[0], 'GuardSupplier'],
    [ids[1], 'Contractor'],
    [ids[3], 'Contractor'],
    [ids[4], 'InvalidRole'],
  ]);
  const seen = [];
  const storage = {
    collectionForObjectKey: (key) => (key === 'sys-principals' ? records : null),
    extensionRecord(collection, id) {
      assert.equal(collection, 'principals_panoptes');
      seen.push(id);
      return roles.has(id) ? { companyRole: roles.get(id) } : null;
    },
  };
  const repo = new InMemoryRepository(records, sysBOPrincipalsMetadata);
  const service = new GenericSysBOService(storage, repo, sysBOPrincipalsMetadata);
  const authorize = (items) => {
    assert.ok(items.every((item) => !Object.hasOwn(item, 'companyRole')));
    return items.filter((item) => item.id !== ids[4]);
  };
  const query = {
    page: 1,
    pageSize: 1,
    direction: 'asc',
    sort: 'name',
    filters: {},
    listExceptions: compileExpression("!(companyRole IN ['Contractor'])"),
  };
  await run('panoptes', async () => {
    const first = await service.list(query, authorize);
    assert.equal(first.total, 2);
    assert.equal(first.totalPages, 2);
    assert.deepEqual(
      first.items.map((row) => [row.id, row.companyRole]),
      [[ids[1], 'Contractor']],
    );
    const second = await service.list({ ...query, page: 2 }, authorize);
    assert.deepEqual(
      second.items.map((row) => row.id),
      [ids[3]],
    );
    const ordinary = await service.list(
      { page: 1, pageSize: 10, direction: 'asc', sort: 'companyRole', filters: {} },
      authorize,
    );
    assert.deepEqual(
      ordinary.items.map((row) => row.id),
      [ids[2], ids[1], ids[3], ids[0]],
    );
    assert.equal(ordinary.items[0].companyRole, null);
    const filtered = await service.list(
      { page: 1, pageSize: 1, direction: 'asc', filters: { companyRole: 'GuardSupplier' } },
      authorize,
    );
    assert.equal(filtered.total, 1);
    assert.equal(filtered.items[0].id, ids[0]);
    assert.ok(!seen.includes(ids[4]));
    assert.ok([...records.values()].every((record) => !Object.hasOwn(record, 'companyRole')));
  });
  const count = seen.length;
  for (const platform of ['protocrm', null]) {
    const result = await run(platform, () =>
      service.list({ page: 1, pageSize: 10, direction: 'asc', filters: {} }, authorize),
    );
    assert.equal(result.total, 4);
    assert.ok(result.items.every((record) => !Object.hasOwn(record, 'companyRole')));
  }
  assert.equal(seen.length, count);
});
