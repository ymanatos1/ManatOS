/** Real JSON persistence: full storage dates, canonical runtime Field dates. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonFilePersistence } from '../../dist/storage/json-file-persistence.js';
import { emptyDatabaseState } from '../../dist/storage/types.js';
import { allManatOSStoredObjectDeclarations } from '../../../shared/dist/modern.js';

test('JSON writer stores full dates while runtime and reload expose Field dates', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'manatos-date-storage-'));
  const path = join(dir, 'store.json');
  try {
    const persistence = new JsonFilePersistence(path);
    const state = emptyDatabaseState();
    const id = 'example-license';
    state.sysLicenses.set(id, {
      id,
      name: 'License',
      principalId: 'sample-principal',
      licensedPlatformId: 'protocrm',
      platformId: 'protocrm',
      validFrom: '2026-08-31',
      validUntil: '2026-10-01',
      validityDuration: { years: 0, months: 1, days: 1 },
      createdAt: '2026-08-01T16:15:00.000Z',
    });
    await persistence.save(state);
    const serialized = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(serialized.sysLicenses[id].validFrom, '2026-08-31T00:00:00.000Z');
    assert.equal(serialized.sysLicenses[id].validUntil, '2026-10-01T00:00:00.000Z');
    assert.equal(serialized.sysLicenses[id].createdAt, '2026-08-01T16:15:00.000Z');
    assert.equal(state.sysLicenses.get(id).validFrom, '2026-08-31');
    const restored = await persistence.load();
    assert.equal(restored.sysLicenses.get(id).validFrom, '2026-08-31');
    assert.equal(restored.sysLicenses.get(id).validUntil, '2026-10-01');
    assert.deepEqual(
      restored.sysLicenses.get(id).validityDuration,
      state.sysLicenses.get(id).validityDuration,
    );
    await persistence.save(restored);
    const again = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(again.sysLicenses[id].validFrom, '2026-08-31T00:00:00.000Z');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('historical full and date-only JSON values load into one Field format', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'manatos-date-history-'));
  const path = join(dir, 'store.json');
  try {
    await writeFile(
      path,
      JSON.stringify({
        sysLicenses: {
          sample: {
            validFrom: '2026-01-01T00:00',
            validUntil: '2026-12-31',
            platformId: 'protocrm',
          },
        },
      }),
    );
    const persistence = new JsonFilePersistence(path);
    const restored = await persistence.load();
    assert.equal(restored.sysLicenses.get('sample').validFrom, '2026-01-01');
    assert.equal(restored.sysLicenses.get('sample').licensedPlatformId, 'protocrm');
    assert.equal(restored.sysLicenses.get('sample').platformId, 'protocrm');
    const migratedOnDisk = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(migratedOnDisk.sysLicenses.sample.licensedPlatformId, 'protocrm');
    assert.equal(restored.sysLicenses.get('sample').validUntil, '2026-12-31');
    await persistence.save(restored);
    const again = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(again.sysLicenses.sample.validFrom, '2026-01-01T00:00:00.000Z');
    assert.equal(again.sysLicenses.sample.validUntil, '2026-12-31T00:00:00.000Z');
    assert.equal(again.sysLicenses.sample.licensedPlatformId, 'protocrm');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('metadata-backed converter covers every canonical persisted collection', () => {
  const names = Object.values(allManatOSStoredObjectDeclarations)
    .map(({ name }) => name)
    .sort();
  const state = emptyDatabaseState();
  // Extension tables and internal Save receipts are technical persistence,
  // not canonical BO collections subject to Entity Field date conversion.
  const { extensions, recordSavingReceipts, ...canonicalCollections } = state;
  assert.deepEqual(names, Object.keys(canonicalCollections).sort());
  assert.deepEqual(Object.keys(extensions), []);
  assert.ok(recordSavingReceipts instanceof Map);
  assert.equal(recordSavingReceipts.size, 0);
});
