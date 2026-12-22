import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { RECORD_SAVING_PATH, RECORD_SAVING_REVISION } from '@manatos/shared/modern';
import { bearer, createTestApi, loginAdmin, seedAdmin } from '../support/test-helpers.js';

// Release acceptance: exercise the production policy through the real HTTP
// routes, services and datastore. Do not mock delegated authorization.
describe('Panoptes delegated Users and Principals', () => {
  it('preserves isolation across CRUD, independent Save and Workspace Commit', async () => {
    const { app, store, services } = await createTestApi();
    await seedAdmin(services.users);
    const adminToken = await loginAdmin(app);
    const headers = (token: string) => ({
      authorization: bearer(token),
      'x-manatos-platform-id': 'panoptes',
    });
    const admin = headers(adminToken);
    const users = '/api/v1/SysUsers';
    const principals = '/api/v1/SysPrincipals';
    const seed = async (path: string, values: object): Promise<string> => {
      const response = await request(app).post(path).set(admin).send(values);
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      return String(response.body.data.id);
    };
    const company = (name: string, parentId: string | null = null) =>
      seed(principals, { name, principalType: 'Company', parentId, enabled: true });
    const person = (firstName: string, parentId: string, userId: string | null = null) =>
      seed(principals, {
        name: `${firstName} Person`,
        firstName,
        lastName: 'Person',
        principalType: 'Person',
        parentId,
        userId,
        enabled: true,
      });
    const phoenix = await company('PHOENIX');
    const subsidiary = await company('PHOENIX Subsidiary', phoenix);
    const group = await seed(principals, {
      name: 'PHOENIX Group',
      principalType: 'Group',
      parentId: phoenix,
      enabled: true,
    });
    const pentagon = await company('PENTAGON');
    const password = 'Panoptes-Test-Password-42!';
    const operator = async (name: string, parentId: string) => {
      const id = await seed(users, {
        name,
        email: `${name.toLowerCase()}@example.test`,
        role: 'Superuser',
        password,
        emailVerified: true,
        enabled: true,
      });
      await person(name, parentId, id);
      const login = await request(app)
        .post('/api/v1/auth/login')
        .send({ identity: name, password });
      expect(login.status, JSON.stringify(login.body)).toBe(200);
      return { id, headers: headers(String(login.body.data.accessToken)) };
    };
    const spiros = await operator('Spiros', phoenix);
    const pentagonos = await operator('Pentagonos', pentagon);
    const subsidiaryOperator = await operator('SubsidiaryOperator', subsidiary);
    const directPerson = await person('Direct', phoenix);
    const savingPerson = await person('Saving', subsidiary);
    const workspacePerson = await person('Workspace', subsidiary);
    const foreignPerson = await person('Foreign', pentagon);
    const escalationPerson = await person('Escalation', phoenix);
    const choice = (candidateId: string, sourceId = 'new') =>
      request(app)
        .post(`${users}/$reference-choice`)
        .set(spiros.headers)
        .send({ field: 'principalId', sourceId, candidateId });
    const capabilities = () => request(app).get(`${users}/$capabilities`).set(spiros.headers);

    // Pause a genuine authorized List after retrieval, then publish an Admin
    // change before the HTTP response. No stale result or partial catalogue
    // may be sent, even when all candidate checks have already completed.
    const racingPerson = await person('Racing', phoenix);
    let notifyRetrieved!: () => void;
    let resumeList!: () => void;
    const retrieved = new Promise<void>((resolve) => {
      notifyRetrieved = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      resumeList = resolve;
    });
    const list = services.principals.list.bind(services.principals);
    const pausedList = vi.spyOn(services.principals, 'list').mockImplementation(async (...args) => {
      const result = await list(...args);
      notifyRetrieved();
      await resume;
      return result;
    });
    const pendingList = request(app)
      .get(principals)
      .set(spiros.headers)
      .then((response) => response);
    try {
      await Promise.race([
        retrieved,
        pendingList.then((response) => {
          throw new Error(`List completed before pause: ${response.status}`);
        }),
      ]);
      const moved = await request(app)
        .patch(`${principals}/${racingPerson}`)
        .set(admin)
        .send({ parentId: pentagon });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      resumeList();
      const stale = await pendingList;
      expect(stale.status).toBe(409);
      expect(stale.body.errorCode).toBe('RECORD_LOAD_REVISION_CONFLICT');
      expect(stale.body.data).toBeUndefined();
    } finally {
      resumeList();
      await pendingList;
      pausedList.mockRestore();
    }
    const freshList = await request(app).get(principals).set(spiros.headers);
    expect(freshList.status).toBe(200);
    expect(freshList.body.data.items.some((row: { id: string }) => row.id === racingPerson)).toBe(
      false,
    );

    expect((await capabilities()).body.data.capabilities.create).toBe(true);
    const userDraft = await request(app).get(`${users}/$draft`).set(spiros.headers);
    expect(userDraft.status, JSON.stringify(userDraft.body)).toBe(200);
    expect(userDraft.body.data.record).toMatchObject({
      role: 'User',
      platformId: 'panoptes',
      emailVerified: false,
      hasPassword: false,
    });
    const principalDraft = await request(app)
      .get(`${principals}/$draft`)
      .set(subsidiaryOperator.headers);
    expect(principalDraft.status, JSON.stringify(principalDraft.body)).toBe(200);
    expect(principalDraft.body.data.record).toMatchObject({
      parentId: subsidiary,
      platformId: 'panoptes',
    });
    expect((await choice(directPerson)).status).toBe(403);
    expect(
      (await request(app).get(`${principals}/${directPerson}`).set(spiros.headers)).status,
    ).toBe(200);
    expect(
      (await request(app).get(`${principals}/${foreignPerson}`).set(spiros.headers)).status,
    ).toBe(403);
    const externalCompany = await request(app).get(`${principals}/${pentagon}`).set(spiros.headers);
    expect(externalCompany.status).toBe(200);
    const externalCapabilities = await request(app)
      .get(`${principals}/${pentagon}/$capabilities`)
      .set(spiros.headers);
    expect(externalCapabilities.status).toBe(200);
    expect(externalCapabilities.body.data.capabilities).toMatchObject({
      read: true,
      update: false,
      delete: false,
    });
    expect((await request(app).get(`${users}/${spiros.id}`).set(pentagonos.headers)).status).toBe(
      403,
    );

    expect((await choice(foreignPerson)).status).toBe(403);
    expect(
      (await request(app).get(`${principals}/$capabilities`).set(spiros.headers)).body.data
        .capabilities.create,
    ).toBe(true);
    // These operators were created under Panoptes and have no protoCRM entitlement.
    expect(store.committedUser(spiros.id)?.platformId).toBe('panoptes');
    for (const resource of [users, principals]) {
      const outside = await request(app)
        .get(`${resource}/$capabilities`)
        .set({ ...spiros.headers, 'x-manatos-platform-id': 'protocrm' });
      expect(outside.status).toBe(403);
    }
    const parentChoice = (principalType: string, candidateId: string, sourceId = 'new') =>
      request(app)
        .post(`${principals}/$reference-choice`)
        .set(spiros.headers)
        .send({ field: 'parentId', sourceId, candidateId, sourceDraft: { principalType } });
    expect((await parentChoice('Person', group)).status).toBe(200);
    expect((await parentChoice('Company', group)).status).toBe(403);
    expect((await parentChoice('System', phoenix)).status).toBe(403);
    expect((await parentChoice('Person', pentagon)).status).toBe(403);
    expect((await parentChoice('Company', phoenix, directPerson)).status).toBe(403);
    expect(
      (
        await request(app)
          .post(`${users}/$reference-choice`)
          .set(spiros.headers)
          .send({
            field: 'principalId',
            sourceId: 'new',
            candidateId: directPerson,
            sourceDraft: { role: 'Admin' },
          })
      ).status,
    ).toBe(403);
    const createUser = (name: string, role = 'User') => ({
      name,
      email: `${name.toLowerCase()}@example.test`,
      role,
      enabled: true,
    });
    const usersBeforeDirect = store.sysUsers.values().length;
    const premature = await request(app)
      .post(users)
      .set(spiros.headers)
      .send({ ...createUser('Premature'), principalId: directPerson });
    expect(premature.status).toBe(403);
    expect(store.sysUsers.values().length).toBe(usersBeforeDirect);
    const direct = await request(app)
      .post(users)
      .set(spiros.headers)
      .send(createUser('DirectUser'));
    expect(direct.status, JSON.stringify(direct.body)).toBe(201);
    const directId = String(direct.body.data.id);
    expect(direct.body.data.principalId ?? null).toBeNull();
    expect(store.committedUser(directId)?.createdById).toBe(spiros.id);
    expect((await store.sysPrincipals.getById(directPerson))?.userId ?? null).toBeNull();
    expect(store.committedUser(directId)?.role).toBe('User');
    expect(store.committedUser(directId)?.platformId).toBe('panoptes');
    expect((await request(app).get(`${users}/${directId}`).set(pentagonos.headers)).status).toBe(
      403,
    );

    const creatorList = await request(app).get(users).set(spiros.headers);
    expect(creatorList.status).toBe(200);
    expect(creatorList.body.data.items.some((row: { id: string }) => row.id === directId)).toBe(
      true,
    );
    expect((await request(app).get(`${users}/${directId}`).set(spiros.headers)).status).toBe(200);
    expect((await choice(directPerson, directId)).status).toBe(200);
    expect((await choice(foreignPerson, directId)).status).toBe(403);
    const assign = (id: string, principalId: string, authHeaders = spiros.headers) =>
      request(app).patch(`${users}/${id}`).set(authHeaders).send({ principalId });
    expect((await assign(directId, savingPerson, subsidiaryOperator.headers)).status).toBe(403);
    const foreignAssignment = await assign(directId, foreignPerson);
    expect(foreignAssignment.status).toBeGreaterThanOrEqual(400);
    expect(foreignAssignment.status).toBeLessThan(500);
    const incompleteUpdate = await request(app)
      .patch(`${users}/${directId}`)
      .set(spiros.headers)
      .send({ description: 'Cannot update without association' });
    expect(incompleteUpdate.status).toBe(403);
    const assigned = await assign(directId, directPerson);
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
    expect((await store.sysPrincipals.getById(directPerson))?.userId).toBe(directId);

    const payload = {
      recordId: null,
      revision: null,
      submissionId: randomUUID(),
      record: createUser('SavingUser'),
    };
    const save = (body: object) =>
      request(app).post(`${users}${RECORD_SAVING_PATH}`).set(spiros.headers).send(body);
    const usersBeforeSave = store.sysUsers.values().length;
    for (const invalid of [{ role: 'Admin' }, { principalId: savingPerson }]) {
      const denied = await save({
        ...payload,
        submissionId: randomUUID(),
        record: { ...payload.record, ...invalid },
      });
      expect(denied.status, JSON.stringify(denied.body)).toBe(403);
    }
    expect(store.sysUsers.values().length).toBe(usersBeforeSave);
    expect((await store.sysPrincipals.getById(savingPerson))?.userId ?? null).toBeNull();
    const saved = await save(payload);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const savedId = String(saved.body.data.id);
    expect(saved.body.data[RECORD_SAVING_REVISION]).toEqual(expect.any(String));
    expect(saved.body.data.principalId ?? null).toBeNull();
    expect((await store.sysPrincipals.getById(savingPerson))?.userId ?? null).toBeNull();
    expect((await save(payload)).body.data.id).toBe(savedId);
    const savedAssociation = await save({
      recordId: savedId,
      revision: saved.body.data[RECORD_SAVING_REVISION],
      submissionId: randomUUID(),
      record: { principalId: savingPerson },
    });
    expect(savedAssociation.status, JSON.stringify(savedAssociation.body)).toBe(200);
    expect(savedAssociation.body.data.principalId).toBe(savingPerson);
    expect((await store.sysPrincipals.getById(savingPerson))?.userId).toBe(savedId);

    const operation = {
      operationId: 'create-user',
      entityKey: 'sys-users',
      identity: 'draft:user',
      identityKind: 'workspace',
      kind: 'create',
      current: createUser('WorkspaceUser'),
      changedFields: [],
    };
    const committed = await request(app)
      .post('/api/v1/workspace/$commit')
      .set(spiros.headers)
      .send({
        commitPlan: { version: 1, operations: [operation], executionOrder: ['create-user'] },
      });
    expect(committed.status, JSON.stringify(committed.body)).toBe(200);
    const workspaceId = String(committed.body.data.idMap['sys-users:draft:user']);
    expect(store.committedUser(workspaceId)?.createdById).toBe(spiros.id);
    expect((await store.sysPrincipals.getById(workspacePerson))?.userId ?? null).toBeNull();
    expect((await assign(workspaceId, workspacePerson)).status).toBe(200);
    expect((await store.sysPrincipals.getById(workspacePerson))?.userId).toBe(workspaceId);

    const updated = await request(app)
      .patch(`${users}/${directId}`)
      .set(spiros.headers)
      .send({ description: 'Authorized update' });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(store.committedUser(directId)?.description).toBe('Authorized update');
    const createdPrincipal = await request(app)
      .post(`${principals}${RECORD_SAVING_PATH}`)
      .set(subsidiaryOperator.headers)
      .send({
        recordId: null,
        revision: null,
        submissionId: randomUUID(),
        record: { name: 'Delegated Group', principalType: 'Group', enabled: true },
      });
    expect(createdPrincipal.status, JSON.stringify(createdPrincipal.body)).toBe(200);
    expect(createdPrincipal.body.data).toMatchObject({
      parentId: subsidiary,
      rootId: phoenix,
      principalType: 'Group',
    });
    const newCompany = await request(app).post(principals).set(spiros.headers).send({
      name: 'Delegated Company',
      principalType: 'Company',
      parentId: subsidiary,
      enabled: true,
    });
    expect(newCompany.status, JSON.stringify(newCompany.body)).toBe(201);
    expect(newCompany.body.data).toMatchObject({
      principalType: 'Company',
      parentId: subsidiary,
      rootId: phoenix,
      platformId: 'panoptes',
    });
    const newPerson = await request(app).post(principals).set(spiros.headers).send({
      name: 'Delegated Person',
      firstName: 'Delegated',
      lastName: 'Person',
      principalType: 'Person',
      parentId: group,
      enabled: true,
    });
    expect(newPerson.status, JSON.stringify(newPerson.body)).toBe(201);
    expect(newPerson.body.data).toMatchObject({
      principalType: 'Person',
      parentId: group,
      rootId: phoenix,
      platformId: 'panoptes',
    });
    const originalPrincipals = store.sysPrincipals.values().length;
    for (const parentId of [null, pentagon, group]) {
      const rejected = await request(app).post(principals).set(spiros.headers).send({
        name: 'Forbidden Company',
        principalType: 'Company',
        parentId,
        enabled: true,
      });
      expect(rejected.status).toBeGreaterThanOrEqual(400);
      expect(rejected.status).toBeLessThan(500);
    }
    expect(store.sysPrincipals.values().length).toBe(originalPrincipals);
    const moved = await request(app)
      .patch(`${principals}/${directPerson}`)
      .set(spiros.headers)
      .send({ parentId: subsidiary });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect((await store.sysPrincipals.getById(directPerson))?.parentId).toBe(subsidiary);

    // Denials must leave the original records and related identities intact.
    const originalUsers = store.sysUsers.values().length;
    const rejected = await request(app)
      .post(users)
      .set(spiros.headers)
      .send(createUser('Escalation', 'Admin'));
    expect(rejected.status).toBeGreaterThanOrEqual(400);
    expect(rejected.status).toBeLessThan(500);
    const foreign = await request(app)
      .post(users)
      .set(spiros.headers)
      .send({ ...createUser('ForeignUser'), principalId: foreignPerson });
    expect(foreign.status).toBeGreaterThanOrEqual(400);
    expect(foreign.status).toBeLessThan(500);
    const orphan = await request(app)
      .post(users)
      .set(spiros.headers)
      .send({ ...createUser('Orphan'), principalId: null });
    expect(orphan.status, JSON.stringify(orphan.body)).toBe(201);
    expect(orphan.body.data.principalId ?? null).toBeNull();
    expect(store.sysUsers.values().length).toBe(originalUsers + 1);
    expect((await store.sysPrincipals.getById(foreignPerson))?.userId ?? null).toBeNull();
    expect((await store.sysPrincipals.getById(escalationPerson))?.userId ?? null).toBeNull();
    expect(
      (await request(app).patch(`${users}/${directId}`).set(spiros.headers).send({ role: 'Admin' }))
        .status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .patch(`${principals}/${directPerson}`)
          .set(spiros.headers)
          .send({ parentId: pentagon })
      ).status,
    ).toBeGreaterThanOrEqual(400);
    expect((await store.sysPrincipals.getById(directPerson))?.parentId).toBe(subsidiary);
    expect((await request(app).delete(`${users}/${directId}`).set(pentagonos.headers)).status).toBe(
      403,
    );
    expect((await request(app).delete(`${users}/${directId}`).set(spiros.headers)).status).toBe(
      200,
    );
    expect(store.committedUser(directId)).toBeNull();
    expect((await store.sysPrincipals.getById(directPerson))?.userId ?? null).toBeNull();
    expect(
      (await request(app).delete(`${principals}/${directPerson}`).set(spiros.headers)).status,
    ).toBe(403); // This Person was created by Admin, not Spiros.
    const ownedPrincipal = await request(app)
      .post(principals)
      .set(spiros.headers)
      .send({ name: 'Owned Group', principalType: 'Group', parentId: phoenix, enabled: true });
    expect(ownedPrincipal.status, JSON.stringify(ownedPrincipal.body)).toBe(201);
    const ownedId = String(ownedPrincipal.body.data.id);
    expect((await request(app).delete(`${principals}/${ownedId}`).set(spiros.headers)).status).toBe(
      200,
    );
    expect(await store.sysPrincipals.getById(ownedId)).toBeNull();

    expect((await capabilities()).body.data.capabilities.create).toBe(true);
  });
});
