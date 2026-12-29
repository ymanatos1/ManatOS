import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  sysBOAvailabilitiesMetadata,
  sysBOAvailabilityExceptionsMetadata,
  apiPathFor,
} from '@manatos/shared/modern';
import { assertOrdinarySavingValue } from '../../src/services/sysbo/record-saving.js';
import { buildOpenApiSpec } from '../../src/openapi.js';
import { sqliteTargetOperations } from '../../src/storage/adapters/relational/embedded-rdbms/sqlite/target-operations.js';
import { desiredRdbmsSchema } from '../../src/storage/adapters/relational/desired-schema.js';
import { JsonFilePersistence } from '../../src/storage/json-file-persistence.js';
import { InMemoryDataStore } from '../../src/storage/in-memory-data-store.js';
import { GenericSysBOService } from '../../src/services/sysbo/generic-service.js';
import { SYSTEM_AUDIT_ACTOR } from '../../src/audit/audit-service.js';

const schedule = sysBOAvailabilitiesMetadata;
const exception = sysBOAvailabilityExceptionsMetadata;

describe('Availability canonical persistence', () => {
  it('checks incoming Save values using the canonical field contract', () => {
    const fields = schedule.fieldDefinition;
    expect(() => assertOrdinarySavingValue(fields.weekdays!, 'YYYYYnn')).not.toThrow();
    expect(() => assertOrdinarySavingValue(fields.startTime!, 0)).not.toThrow();
    expect(() => assertOrdinarySavingValue(fields.endTime!, 1440)).not.toThrow();
    for (const [field, value] of [
      [fields.weekdays!, 'YYYYYNN'],
      [fields.weekdays!, null],
      [fields.startTime!, 1440],
      [fields.startTime!, 0.1],
      [fields.endTime!, '480'],
      [fields.endTime!, 1441],
    ] as const)
      expect(() => assertOrdinarySavingValue(field, value)).toThrow();
  });

  it('has a relational projection with integer times and real child relationship metadata', () => {
    const parent = desiredRdbmsSchema.find((table) => table.objectKey === schedule.key)!;
    const child = desiredRdbmsSchema.find((table) => table.objectKey === exception.key)!;
    expect(parent.columns.find((field) => field.name === 'weekdays')).toMatchObject({
      fieldType: 'weekdays',
      maxLength: 7,
      required: true,
    });
    expect(parent.columns.find((field) => field.name === 'startTime')).toMatchObject({
      fieldType: 'time',
      allowEndOfDay: false,
      required: true,
    });
    expect(parent.columns.find((field) => field.name === 'endTime')).toMatchObject({
      fieldType: 'time',
      allowEndOfDay: true,
      required: true,
    });
    expect(child.columns.find((field) => field.name === 'availabilityId')).toMatchObject({
      fieldType: 'reference',
      required: true,
      referencedObjectKey: schedule.key,
    });
  });

  it('provisions SQLite weekday and integer-minute columns through the existing schema preparer', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'availability-sqlite-'));
    const filePath = join(directory, 'database.sqlite');
    try {
      expect((await sqliteTargetOperations.prepareSchema({ filePath })).ready).toBe(true);
      const db = new DatabaseSync(filePath);
      try {
        const columns = db.prepare('PRAGMA table_info(m_sys_availabilities)').all();
        expect(columns.find((column) => column.name === 'weekdays')).toMatchObject({
          type: 'TEXT',
          notnull: 1,
        });
        expect(columns.find((column) => column.name === 'startTime')).toMatchObject({
          type: 'INTEGER',
          notnull: 1,
        });
        expect(columns.find((column) => column.name === 'endTime')).toMatchObject({
          type: 'INTEGER',
          notnull: 1,
        });
        expect(
          db
            .prepare('PRAGMA table_info(m_sys_availability_exceptions)')
            .all()
            .find((column) => column.name === 'availabilityId'),
        ).toMatchObject({ notnull: 1 });
      } finally {
        db.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('excludes both private resources from the standalone OpenAPI paths', () => {
    const spec = buildOpenApiSpec();
    for (const metadata of [schedule, exception]) {
      const prefix = '/api/v1/' + apiPathFor(metadata.key);
      expect(
        Object.keys(spec.paths).filter((path) => path === prefix || path.startsWith(prefix + '/')),
      ).toEqual([]);
    }
    expect(spec.components.schemas.sysAvailabilities.properties.startTime).toMatchObject({
      type: 'integer',
      minimum: 0,
      maximum: 1439,
    });
    expect(spec.components.schemas.sysAvailabilities.properties.endTime).toMatchObject({
      maximum: 1440,
    });
    expect(
      spec.components.schemas.sysAvailabilityExceptions.properties.availabilityId,
    ).toBeUndefined();
  });

  it('loads older snapshots without creating schedules, rejects malformed CRUD fields and round-trips canonical values', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'availability-foundation-'));
    const path = join(directory, 'database.json');
    try {
      await writeFile(path, JSON.stringify({}));
      const persistence = new JsonFilePersistence(path);
      const store = new InMemoryDataStore(persistence);
      await store.initialize();
      expect(store.collectionForObjectKey(schedule.key)?.size).toBe(0);
      expect(store.collectionForObjectKey(exception.key)?.size).toBe(0);
      const service = new GenericSysBOService(store, store.sysAvailabilities, schedule);
      const record = {
        name: 'availability:fixture',
        enabled: true,
        weekdays: 'YYYYYnn',
        startTime: 0,
        endTime: 1440,
        validFrom: '2027-01-01',
        validUntil: null,
      };
      // Trusted internal service fixture, not a public Availability create operation.
      await expect(
        service.create({ ...record, weekdays: 'YYYYYNN' }, SYSTEM_AUDIT_ACTOR),
      ).rejects.toThrow();
      const saved = await service.create(record, SYSTEM_AUDIT_ACTOR);
      await expect(
        service.update(saved.id, { startTime: 1440 }, SYSTEM_AUDIT_ACTOR),
      ).rejects.toThrow();
      const childService = new GenericSysBOService(
        store,
        store.sysAvailabilityExceptions,
        exception,
      );
      const child = await childService.create(
        {
          name: 'exception:fixture',
          enabled: true,
          availabilityId: saved.id,
          validFrom: '2027-01-02T10:00:00.000Z',
          validUntil: '2027-01-02T12:00:00.000Z',
          available: false,
          description: null,
        },
        SYSTEM_AUDIT_ACTOR,
      );
      const disk = JSON.parse(await readFile(path, 'utf8'));
      expect(disk.sysAvailabilities[saved.id]).toMatchObject({
        startTime: 0,
        endTime: 1440,
        weekdays: 'YYYYYnn',
      });
      const reloaded = new InMemoryDataStore(new JsonFilePersistence(path));
      await reloaded.initialize();
      expect(await reloaded.sysAvailabilities.getById(saved.id)).toMatchObject({
        ...record,
        name: saved.id,
      });
      expect(await reloaded.sysAvailabilityExceptions.getById(child.id)).toMatchObject({
        availabilityId: saved.id,
        available: false,
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
