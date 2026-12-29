import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import request from 'supertest';
import { expect, it } from 'vitest';
import {
  apiPathFor,
  RECORD_SAVING_PATH,
  RECORD_SAVING_REVISION,
  SysBOUserRole,
  type OwnedRecordProjection,
  type OwnedRecordSavingIntent,
  type RecordSavingPayload,
  type RecordSavingResult,
} from '@manatos/shared/modern';
import { SYSTEM_AUDIT_ACTOR } from '../../src/audit/audit-service.js';
import type {
  AuthorizationService,
  AuthorizationSubject,
} from '../../src/auth/authorization-service.js';
import { apiContextRuntime } from '../../src/context/api-context-runtime.js';
import { SysBOAvailabilityService } from '../../src/services/sysbo/availability-service.js';
import { bearer, createTestApi, loginAdmin, seedAdmin } from '../support/test-helpers.js';

const GUARDS = 'sys-guards';
const GRANTS = 'sys-guard-scheduling-availabilities';
const SCHEDULES = 'sys-availabilities';
const EXCEPTIONS = 'sys-availability-exceptions';
const monday = '2027-01-04';
const localInstant = (time: string) => new Date(`${monday}T${time}:00`).toISOString();
const normal = {
  weekdays: 'YYYYYnn',
  startTime: 480,
  endTime: 960,
  validFrom: null,
  validUntil: null,
};
const exception = (from: string, until: string, available = false) => ({
  validFrom: localInstant(from),
  validUntil: localInstant(until),
  available,
});
const owned = (
  record: Readonly<Record<string, unknown>> = normal,
  rows?: readonly Readonly<Record<string, unknown>>[],
): OwnedRecordSavingIntent => ({
  record,
  ...(rows === undefined ? {} : { relatedCollections: { exceptions: { rows } } }),
});
type Loaded = RecordSavingResult & { ownedRecords?: Record<string, OwnedRecordProjection> };
const create = (
  record: RecordSavingPayload['record'],
  availability?: OwnedRecordSavingIntent | null,
): RecordSavingPayload => ({
  recordId: null,
  revision: null,
  submissionId: randomUUID(),
  record,
  ...(availability === undefined ? {} : { ownedRecords: { availability } }),
});
const update = (
  record: Loaded,
  changes: RecordSavingPayload['record'] = {},
  availability?: OwnedRecordSavingIntent | null,
): RecordSavingPayload => ({
  ...create(changes, availability),
  recordId: record.id,
  revision: record[RECORD_SAVING_REVISION],
});
const path = (key: string) => `/api/v1/${apiPathFor(key)}`;
function ready(root: Loaded) {
  const projection = root.ownedRecords?.availability;
  if (!projection || projection.status !== 'ready')
    throw new Error('Expected an admitted Availability projection.');
  return projection;
}
function scheduleId(root: Loaded): string {
  const id = ready(root).record?.id;
  if (typeof id !== 'string') throw new Error('Expected a persisted Availability identity.');
  return id;
}
function children(root: Loaded) {
  const projection = ready(root).relatedCollections.exceptions;
  expect(projection?.complete).toBe(true);
  expect(projection?.total).toBe(projection?.rows.length);
  return projection!.rows;
}
function childId(root: Loaded, from: string): string {
  const row = children(root).find((row) => row.validFrom === localInstant(from));
  if (typeof row?.id !== 'string') throw new Error(`Missing exception starting at ${from}.`);
  return row.id;
}

type TestApi = Awaited<ReturnType<typeof createTestApi>>;
function apiFixture(context: TestApi, token: string) {
  const headers = (accessToken = token) => ({
    Authorization: bearer(accessToken),
    'x-manatos-platform-id': 'panoptes',
  });
  const send = (key: string, payload: object, accessToken = token) =>
    request(context.app)
      .post(path(key) + RECORD_SAVING_PATH)
      .set(headers(accessToken))
      .send(payload);
  const read = (key: string, id: string, accessToken = token) =>
    request(context.app)
      .get(`${path(key)}/${id}`)
      .set(headers(accessToken))
      .query({ includeOwned: true });
  const save = async (key: string, payload: RecordSavingPayload) => {
    let response = await send(key, payload);
    // Use the ordinary root acknowledgement only if the existing deletion policy requires it.
    if (response.body.errorCode === 'RECORD_SAVE_DELETE_CONFIRMATION_REQUIRED') {
      const acknowledgement = response.body.error?.deletionConfirmation?.token;
      expect(acknowledgement).toMatch(/^[a-f0-9]{64}$/);
      response = await send(key, { ...payload, deletionConfirmation: acknowledgement });
    }
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return response.body.data as Loaded;
  };
  const load = async (key: string, id: string) => {
    const response = await read(key, id);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return response.body.data as Loaded;
  };
  const company = (name: string, companyRole = 'GuardSupplier') =>
    save('sys-principals', create({ name, principalType: 'Company', enabled: true, companyRole }));
  const guard = (
    name: string,
    employerCompanyId: string,
    availability?: OwnedRecordSavingIntent,
    enabled = true,
  ) => save(GUARDS, create({ name, enabled, employerCompanyId }, availability));
  const physical = (key: string, id: string) => context.store.collectionForObjectKey(key)?.get(id);
  const snapshot = () =>
    structuredClone(
      [GUARDS, GRANTS, SCHEDULES, EXCEPTIONS].map((key) =>
        [...context.store.collectionForObjectKey(key)!.entries()].sort(([a], [b]) =>
          a.localeCompare(b),
        ),
      ),
    );
  return { ...context, headers, send, read, save, load, company, guard, physical, snapshot };
}
type Fixture = ReturnType<typeof apiFixture>;
async function withFixture(operation: (f: Fixture) => Promise<void>) {
  const context = await createTestApi();
  try {
    await seedAdmin(context.services.users);
    await operation(apiFixture(context, await loginAdmin(context.app)));
  } finally {
    await rm(dirname(context.databasePath), { recursive: true, force: true });
  }
}

/** A real Panoptes company-linked subject, not a bypassed authorization stub. */
async function companyUser(f: Fixture, companyId: string) {
  const password = 'ScopeUser!1234';
  const user = await f.services.users.createUser(
    {
      name: 'Scope user',
      email: 'scope-user@example.test',
      password,
      role: SysBOUserRole.Superuser,
      emailVerified: true,
      enabled: true,
    },
    SYSTEM_AUDIT_ACTOR,
  );
  const person = await f.save(
    'sys-principals',
    create({
      name: 'Scope Person',
      firstName: 'Scope',
      lastName: 'Person',
      principalType: 'Person',
      parentId: companyId,
      enabled: true,
    }),
  );
  await f.services.principals.update(person.id, { userId: user.id }, SYSTEM_AUDIT_ACTOR);
  const login = await request(f.app)
    .post('/api/v1/auth/login')
    .send({ identity: user.name, password });
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  const token = login.body.data.accessToken as string;
  const subject: AuthorizationSubject = {
    userId: user.id,
    userName: user.name,
    role: user.role,
    platformId: user.platformId,
  };
  return { token, subject };
}

it('saves private Availability and exception membership through both real Panoptes owners', async () => {
  await withFixture(async (f) => {
    const employer = await f.company('Employer');
    const scheduler = await f.company('Scheduler', 'Contractor');
    const draft = await request(f.app)
      .get(path(GUARDS) + '/$draft')
      .set(f.headers())
      .query({ includeOwned: true });
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    expect(draft.body.data.ownedRecords.availability).toMatchObject({
      status: 'ready',
      writeAllowed: true,
      record: null,
    });
    expect(f.store.sysAvailabilities.values()).toHaveLength(0);
    const initial = await f.guard(
      'Guard',
      employer.id,
      owned(normal, [exception('08:00', '09:00'), exception('10:00', '11:00')]),
    );
    const id = scheduleId(initial);
    const kept = childId(initial, '08:00');
    const removed = childId(initial, '10:00');
    expect(initial.availabilityId).toBeUndefined();
    expect(f.physical(GUARDS, initial.id)?.availabilityId).toBe(id);
    expect(f.physical(EXCEPTIONS, kept)?.availabilityId).toBe(id);
    const grant = await f.save(
      GRANTS,
      create(
        {
          name: 'Grant',
          enabled: true,
          guardId: initial.id,
          schedulerCompanyId: scheduler.id,
          validFrom: localInstant('00:00'),
          status: 'Granted',
        },
        owned(normal, [exception('12:00', '13:00')]),
      ),
    );
    const grantSchedule = scheduleId(grant);
    const grantException = childId(grant, '12:00');
    expect(grantSchedule).not.toBe(id);
    expect(f.physical(GRANTS, grant.id)?.availabilityId).toBe(grantSchedule);
    const edited = await f.save(
      GUARDS,
      update(
        await f.load(GUARDS, initial.id),
        {},
        owned({ endTime: 1020 }, [
          { id: kept, ...exception('08:00', '09:30') },
          exception('14:00', '15:00', true),
        ]),
      ),
    );
    const added = childId(edited, '14:00');
    expect(scheduleId(edited)).toBe(id);
    expect(childId(edited, '08:00')).toBe(kept);
    expect(f.physical(EXCEPTIONS, kept)?.validUntil).toBe(localInstant('09:30'));
    expect(f.physical(EXCEPTIONS, removed)).toBeUndefined();
    expect(f.physical(EXCEPTIONS, added)?.availabilityId).toBe(id);
    const unchangedMembers = await f.save(GUARDS, update(edited, {}, owned({ startTime: 510 })));
    expect(
      children(unchangedMembers)
        .map((row) => row.id)
        .sort(),
    ).toEqual([added, kept].sort());
    const cleared = await f.save(GUARDS, update(unchangedMembers, {}, null));
    expect(ready(cleared).record).toBeNull();
    expect(f.physical(GUARDS, initial.id)?.availabilityId).toBeNull();
    expect(f.physical(SCHEDULES, id)).toBeUndefined();
    expect(f.physical(EXCEPTIONS, kept)).toBeUndefined();
    expect(f.physical(EXCEPTIONS, added)).toBeUndefined();
    expect(scheduleId(await f.load(GRANTS, grant.id))).toBe(grantSchedule);
    const deletedGrant = await request(f.app)
      .delete(`${path(GRANTS)}/${grant.id}`)
      .set(f.headers());
    expect(deletedGrant.status, JSON.stringify(deletedGrant.body)).toBe(200);
    expect(f.physical(GRANTS, grant.id)).toBeUndefined();
    expect(f.physical(SCHEDULES, grantSchedule)).toBeUndefined();
    expect(f.physical(EXCEPTIONS, grantException)).toBeUndefined();
    expect(f.physical(GUARDS, initial.id)).toBeDefined();
  });
}, 30_000);

it('rejects invalid final membership atomically and detects a stale aggregate revision', async () => {
  await withFixture(async (f) => {
    const employer = await f.company('Employer');
    const saved = await f.guard(
      'Guard',
      employer.id,
      owned(normal, [exception('08:00', '09:00'), exception('12:00', '13:00')]),
    );
    const first = childId(saved, '08:00');
    const before = f.snapshot();
    // This final state edits the root/schedule, deletes a member, and inserts an incompatible override.
    const invalid = update(
      saved,
      { name: 'Must roll back' },
      owned({ endTime: 1020 }, [
        { id: first, ...exception('08:00', '11:00') },
        exception('10:00', '11:00', true),
      ]),
    );
    const response = await f.send(GUARDS, invalid);
    expect(response.body.errorCode ?? response.body.error?.code).toBe('VALIDATION_ERROR');
    expect(f.snapshot()).toEqual(before);
    expect(f.store.recordSavingReceipt(invalid.submissionId)).toBeUndefined();
    const current = await f.save(
      GUARDS,
      update(
        saved,
        {},
        owned({}, [{ id: first }, { id: childId(saved, '12:00'), ...exception('12:00', '14:00') }]),
      ),
    );
    expect(current[RECORD_SAVING_REVISION]).not.toBe(saved[RECORD_SAVING_REVISION]);
    const after = f.snapshot();
    const stale = await f.send(GUARDS, update(saved, {}, owned({ endTime: 1200 })));
    expect(stale.status).toBe(409);
    expect(stale.body.errorCode ?? stale.body.error?.code).toBe('RECORD_SAVE_REVISION_CONFLICT');
    expect(f.snapshot()).toEqual(after);
  });
}, 30_000);

it('requires the admitted owner path for reading and modifying private records', async () => {
  await withFixture(async (f) => {
    const company = await f.company('Own employer');
    const foreign = await f.company('Foreign employer');
    const ownGuard = await f.guard('Own guard', company.id, owned(normal, []));
    const foreignGuard = await f.guard(
      'Foreign guard',
      foreign.id,
      owned(normal, [exception('08:00', '09:00')]),
    );
    const scope = await companyUser(f, company.id);
    const allowed = await f.read(GUARDS, ownGuard.id, scope.token);
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
    expect(allowed.body.data.ownedRecords.availability.status).toBe('ready');
    const denied = await f.read(GUARDS, foreignGuard.id, scope.token);
    expect([403, 404]).toContain(denied.status);
    expect(denied.body.data?.ownedRecords).toBeUndefined();
    const before = f.snapshot();
    const deniedWrite = await f.send(GUARDS, update(foreignGuard, {}, null), scope.token);
    expect([403, 404]).toContain(deniedWrite.status);
    // Even an Admin cannot attach another owner's child or assign the private FK as a normal Field.
    const foreignChild = childId(foreignGuard, '08:00');
    const manipulated = await f.send(
      GUARDS,
      update(ownGuard, {}, owned({}, [{ id: foreignChild }])),
    );
    expect(manipulated.status).toBe(400);
    const direct = await f.send(
      GUARDS,
      update(ownGuard, { availabilityId: scheduleId(foreignGuard) }),
    );
    expect(direct.status).toBe(400);
    expect(f.snapshot()).toEqual(before);
  });
}, 30_000);

it('recovers and replays one committed owning Save without duplicating any member', async () => {
  await withFixture(async (f) => {
    const employer = await f.company('Employer');
    const payload = create(
      { name: 'Guard', enabled: true, employerCompanyId: employer.id },
      owned(normal, [exception('08:00', '09:00')]),
    );
    // Treat the first response as lost by the caller; recover using just the submission ID.
    const first = await f.send(GUARDS, payload);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const before = f.snapshot();
    const recovered = await f.send(GUARDS, { submissionId: payload.submissionId, recover: true });
    expect(recovered.status, JSON.stringify(recovered.body)).toBe(200);
    expect(recovered.body.data).toEqual(first.body.data);
    const replay = await f.send(GUARDS, payload);
    expect(replay.status).toBe(200);
    expect(replay.body.data).toEqual(recovered.body.data);
    expect(f.snapshot()).toEqual(before);
    expect(f.store.sysGuards.values()).toHaveLength(1);
    expect(f.store.sysAvailabilities.values()).toHaveLength(1);
    expect(f.store.sysAvailabilityExceptions.values()).toHaveLength(1);
  });
}, 30_000);

it('filters actual owner records by date and instant, preserving the subject’s authorized scope', async () => {
  await withFixture(async (f) => {
    const company = await f.company('Own employer');
    const foreign = await f.company('Foreign employer');
    const open = await f.guard('Open', company.id, owned(normal));
    const partial = await f.guard(
      'Partial',
      company.id,
      owned(normal, [exception('08:00', '12:00')]),
    );
    await f.guard('Blocked', company.id, owned(normal, [exception('08:00', '16:00')]));
    const foreignOpen = await f.guard('Foreign open', foreign.id, owned(normal));
    await f.guard('Unscheduled', company.id);
    await f.guard('Disabled', company.id, owned(normal), false);
    const restricted = await companyUser(f, company.id);
    const admin = f.store.sysUsers.values().find(({ role }) => role === SysBOUserRole.Admin)!;
    const authorization = f.app.locals.authorization as AuthorizationService;
    const service = new SysBOAvailabilityService(f.store);
    const candidates = f.store.sysGuards.values();
    await apiContextRuntime.runRequest('panoptes', { method: 'GET', path: '/test' }, async () => {
      try {
        apiContextRuntime.setPlatform('panoptes');
        const filter = async (
          subject: AuthorizationSubject,
          query: Parameters<typeof service.filterAvailableOwners>[3],
        ) =>
          (
            await service.filterAvailableOwners(GUARDS, 'availability', candidates, query, {
              authorization,
              subject,
            })
          )
            .map(({ id }) => id)
            .sort();
        const adminSubject = { userId: admin.id, userName: admin.name, role: admin.role };
        expect(await filter(adminSubject, { kind: 'date', date: monday })).toEqual(
          [open.id, partial.id, foreignOpen.id].sort(),
        );
        expect(await filter(restricted.subject, { kind: 'date', date: monday })).toEqual(
          [open.id, partial.id].sort(),
        );
        expect(
          await filter(restricted.subject, {
            kind: 'instant',
            instant: Date.parse(localInstant('10:00')),
          }),
        ).toEqual([open.id]);
        expect(
          await filter(restricted.subject, {
            kind: 'instant',
            instant: Date.parse(localInstant('14:00')),
          }),
        ).toEqual([open.id, partial.id].sort());
      } finally {
        apiContextRuntime.endRequest();
      }
    });
  });
}, 30_000);
