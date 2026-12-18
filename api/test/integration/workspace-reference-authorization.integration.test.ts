import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  PROTOCRM_PLATFORM_ID,
  SysBOLicenseStatus,
  SysBOPrincipalType,
  SysBOUserRole,
} from '@manatos/shared';
import { authenticatedAuditActor, SYSTEM_AUDIT_ACTOR } from '../../src/audit/audit-service.js';
import { bearer, createTestApi, loginAdmin, seedAdmin } from '../support/test-helpers.js';

describe('Existing Workspace Commit reference authorization', () => {
  it('uses the same target-read policy as ordinary CRUD and rolls back earlier writes', async () => {
    const { app, store, services } = await createTestApi();
    await seedAdmin(services.users);
    const user = await services.users.createUser(
      {
        name: 'WorkspaceLinkOwner',
        email: 'workspace-link-owner@example.test',
        password: 'WorkspaceLinkOwner!123',
        role: SysBOUserRole.User,
        emailVerified: true,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    const ownRoot = await store.sysPrincipals.create(
      {
        name: 'Own company',
        principalType: SysBOPrincipalType.Company,
        parentId: null,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    const ownPerson = await store.sysPrincipals.create(
      {
        name: 'Own person',
        principalType: SysBOPrincipalType.Person,
        parentId: ownRoot.id,
        rootId: ownRoot.id,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    await services.principals.update(ownPerson.id, { userId: user.id }, SYSTEM_AUDIT_ACTOR);
    const otherRoot = await store.sysPrincipals.create(
      {
        name: 'Other company',
        principalType: SysBOPrincipalType.Company,
        parentId: null,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    const license = await store.sysLicenses.create(
      {
        name: 'Owner license',
        principalId: ownRoot.id,
        licensedPlatformId: PROTOCRM_PLATFORM_ID,
        status: SysBOLicenseStatus.Active,
        quantity: 1,
        enabled: true,
      },
      authenticatedAuditActor(user.id, user.name),
    );
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ identity: user.name, password: 'WorkspaceLinkOwner!123' });
    expect(login.status).toBe(200);
    const token = String(login.body.data.accessToken);

    const ordinary = await request(app)
      .patch(`/api/v1/SysLicenses/${license.id}`)
      .set('Authorization', bearer(token))
      .send({ principalId: otherRoot.id });
    expect(ordinary.status).toBeGreaterThanOrEqual(400);
    expect((await services.licenses.get(license.id))?.principalId).toBe(ownRoot.id);

    const workspace = await request(app)
      .post('/api/v1/workspace/$commit')
      .set('Authorization', bearer(token))
      .send({
        commitPlan: {
          version: 1,
          operations: [
            {
              operationId: 'earlier-write',
              entityKey: 'sys-licenses',
              identity: license.id,
              identityKind: 'persistent',
              kind: 'update',
              current: { ...license, name: 'Must roll back' },
              changedFields: ['name'],
            },
            {
              operationId: 'denied-reference',
              entityKey: 'sys-licenses',
              identity: license.id,
              identityKind: 'persistent',
              kind: 'update',
              current: { ...license, principalId: otherRoot.id },
              changedFields: ['principalId'],
            },
          ],
          executionOrder: ['earlier-write', 'denied-reference'],
        },
        resources: {},
      });
    expect(workspace.status).toBeGreaterThanOrEqual(400);
    expect((await services.licenses.get(license.id))?.name).toBe(license.name);
    expect((await services.licenses.get(license.id))?.principalId).toBe(ownRoot.id);

    const allowed = await request(app)
      .post('/api/v1/workspace/$commit')
      .set('Authorization', bearer(token))
      .send({
        commitPlan: {
          version: 1,
          operations: [
            {
              operationId: 'allowed-reference',
              entityKey: 'sys-licenses',
              identity: license.id,
              identityKind: 'persistent',
              kind: 'update',
              current: { ...license, principalId: ownPerson.id },
              changedFields: ['principalId'],
            },
          ],
          executionOrder: ['allowed-reference'],
        },
        resources: {},
      });
    expect(allowed.status).toBe(200);
    expect((await services.licenses.get(license.id))?.principalId).toBe(ownPerson.id);
  });

  it('authorizes a workspace reference to a preceding create after resolving its persistent ID', async () => {
    const { app, store, services } = await createTestApi();
    await seedAdmin(services.users);
    const adminToken = await loginAdmin(app);
    const initial = await store.sysPrincipals.create(
      {
        name: 'Initial company',
        principalType: SysBOPrincipalType.Company,
        parentId: null,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    const license = await store.sysLicenses.create(
      {
        name: 'Workspace linked license',
        principalId: initial.id,
        licensedPlatformId: PROTOCRM_PLATFORM_ID,
        status: SysBOLicenseStatus.Active,
        quantity: 1,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    const response = await request(app)
      .post('/api/v1/workspace/$commit')
      .set('Authorization', bearer(adminToken))
      .send({
        commitPlan: {
          version: 1,
          operations: [
            {
              operationId: 'create-company',
              entityKey: 'sys-principals',
              identity: 'workspace-company',
              identityKind: 'workspace',
              kind: 'create',
              current: {
                name: 'Created company',
                principalType: SysBOPrincipalType.Company,
                enabled: true,
                parentId: null,
              },
              changedFields: ['name', 'principalType', 'enabled', 'parentId'],
            },
            {
              operationId: 'link-license',
              entityKey: 'sys-licenses',
              identity: license.id,
              identityKind: 'persistent',
              kind: 'update',
              current: { ...license, principalId: 'workspace-company' },
              changedFields: ['principalId'],
              references: [
                {
                  key: 'principalId',
                  entityKey: 'sys-principals',
                  identity: 'workspace-company',
                  identityKind: 'workspace',
                },
              ],
              dependsOn: ['create-company'],
            },
          ],
          executionOrder: ['create-company', 'link-license'],
        },
        resources: {},
      });
    expect(response.status).toBe(200);
    const createdId = response.body.data.idMap['sys-principals:workspace-company'];
    expect(typeof createdId).toBe('string');
    expect((await services.licenses.get(license.id))?.principalId).toBe(createdId);
  });
});
