import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { RECORD_SAVING_PATH, RECORD_SAVING_REVISION } from '@manatos/shared/modern';
import { bearer, createTestApi, loginAdmin, seedAdmin } from '../support/test-helpers.js';

describe('independent ordinary Record Saving', () => {
  it('authenticates, validates effective metadata, creates and replays one Record', async () => {
    const context = await createTestApi();
    await seedAdmin(context.services.users);
    const token = await loginAdmin(context.app);
    const resource = '/api/v1/SysPrincipals';
    const path = `${resource}${RECORD_SAVING_PATH}`;
    const payload = {
      recordId: null,
      revision: null,
      submissionId: randomUUID(),
      record: { name: 'A2 contract test', principalType: 'Company', enabled: false },
    };
    const send = (body: object, platform = 'protocrm') =>
      request(context.app)
        .post(path)
        .set('Authorization', bearer(token))
        .set('x-manatos-platform-id', platform)
        .send(body);
    expect((await request(context.app).post(path).send(payload)).status).toBe(401);
    expect((await send({ ...payload, revision: 'invalid' })).status).toBe(400);
    expect(
      (await send({ ...payload, record: { ...payload.record, id: randomUUID() } })).status,
    ).toBe(400);
    expect((await send(payload).set('x-manatos-transaction-id', randomUUID())).status).toBe(400);
    const valid = await send(payload);
    expect(valid.status).toBe(200);
    expect(valid.body.data).toMatchObject(payload.record);
    expect(valid.body.data[RECORD_SAVING_REVISION]).toEqual(expect.any(String));
    expect((await send(payload)).body.data.id).toBe(valid.body.data.id);
    expect(
      (await send({ ...payload, record: { ...payload.record, name: 'Different' } })).status,
    ).toBe(409);
    const extension = {
      ...payload,
      submissionId: randomUUID(),
      record: { ...payload.record, name: 'Panoptes A2', companyRole: 'Contractor' },
    };
    expect((await send(extension)).status).toBe(400);
    const panoptes = await send(extension, 'panoptes');
    expect(panoptes.status).toBe(200);
    expect(panoptes.body.data.companyRole).toBe('Contractor');
  });

  it('filters effective extension Fields before pagination and keeps them platform-local', async () => {
    const { app, services } = await createTestApi();
    await seedAdmin(services.users);
    const token = await loginAdmin(app);
    const resource = '/api/v1/SysPrincipals';
    const headers = { Authorization: bearer(token), 'x-manatos-platform-id': 'panoptes' };
    const seed = async (name: string, companyRole: string | null) => {
      const response = await request(app)
        .post(resource + RECORD_SAVING_PATH)
        .set(headers)
        .send({
          recordId: null,
          revision: null,
          submissionId: randomUUID(),
          record: { name, principalType: 'Company', enabled: true, companyRole },
        });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      return response.body.data.id;
    };
    await seed('A supplier', 'GuardSupplier');
    const first = await seed('B contractor', 'Contractor');
    await seed('C unassigned', null);
    const second = await seed('D contractor', 'Contractor');
    const listExceptions = "!(principalType IN ['Company']) || !(companyRole IN ['Contractor'])";
    for (const [page, id] of [
      [1, first],
      [2, second],
    ] as const) {
      const response = await request(app).get(resource).set(headers).query({
        page,
        pageSize: 1,
        sort: 'name',
        listExceptions,
      });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body.data.paging).toMatchObject({ page, total: 2, totalPages: 2 });
      expect(response.body.data.items).toMatchObject([{ id, companyRole: 'Contractor' }]);
    }
    const ordinary = await request(app).get(resource).set(headers).query({
      'filter.companyRole': 'GuardSupplier',
      sort: 'companyRole',
    });
    expect(ordinary.status, JSON.stringify(ordinary.body)).toBe(200);
    expect(ordinary.body.data.paging.total).toBe(1);
    expect(ordinary.body.data.items).toMatchObject([{ companyRole: 'GuardSupplier' }]);
    const unavailable = await request(app)
      .get(resource)
      .set({ ...headers, 'x-manatos-platform-id': 'protocrm' })
      .query({ listExceptions });
    expect(unavailable.status).toBe(400);
  });

  it('uses the loaded revision, rejects stale updates and unknown identities', async () => {
    const context = await createTestApi();
    await seedAdmin(context.services.users);
    const token = await loginAdmin(context.app);
    const resource = '/api/v1/SysPrincipals';
    const headers = { Authorization: bearer(token), 'x-manatos-platform-id': 'protocrm' };
    const created = await request(context.app)
      .post(resource)
      .set(headers)
      .send({ name: 'Existing A2 record', principalType: 'Company', enabled: true });
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    const loaded = await request(context.app).get(`${resource}/${id}`).set(headers);
    expect(loaded.status).toBe(200);
    const payload = {
      recordId: id,
      revision: loaded.body.data[RECORD_SAVING_REVISION],
      submissionId: randomUUID(),
      record: { name: 'Updated A2 record' },
    };
    const save = (body: object) =>
      request(context.app).post(`${resource}${RECORD_SAVING_PATH}`).set(headers).send(body);
    expect((await save({ ...payload, recordId: randomUUID() })).status).toBe(404);
    const saved = await save(payload);
    expect(saved.status).toBe(200);
    expect(saved.body.data.name).toBe(payload.record.name);
    expect((await save(payload)).body.data.id).toBe(id);
    expect(
      (await save({ ...payload, submissionId: randomUUID(), record: { name: 'Stale' } })).status,
    ).toBe(409);
    const after = await request(context.app).get(`${resource}/${id}`).set(headers);
    expect(after.body.data.name).toBe(payload.record.name);
    expect(after.body.data[RECORD_SAVING_REVISION]).toBe(saved.body.data[RECORD_SAVING_REVISION]);
  });
});
