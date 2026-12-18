import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { SysBOUserRole } from '@manatos/shared';
import { SYSTEM_AUDIT_ACTOR } from '../../src/audit/audit-service.js';
import { bearer, createTestApi, loginAdmin, seedAdmin } from '../support/test-helpers.js';

describe('Round 3–4 specialized routes and delete-impact confidentiality', () => {
  it('preserves both specialized API families and their original access boundaries', async () => {
    const { app, services } = await createTestApi();
    await seedAdmin(services.users);
    const adminToken = await loginAdmin(app);

    const configurations = await request(app)
      .get('/api/v1/SysConfigurations')
      .set('Authorization', bearer(adminToken));
    expect(configurations.status).toBe(200);
    expect(Array.isArray(configurations.body?.data?.items)).toBe(true);
    const secret = configurations.body.data.items.find(
      (entry: { name: string }) => entry.name === 'SMTP_PASSWORD',
    );
    expect(secret).toBeDefined();
    expect(secret).not.toHaveProperty('valueEncrypted');

    const storage = await request(app)
      .get('/api/v1/system-settings/storage')
      .set('Authorization', bearer(adminToken));
    expect(storage.status).toBe(200);
    expect(storage.body.success).toBe(true);

    for (const path of ['/api/v1/SysConfigurations', '/api/v1/system-settings/storage']) {
      const anonymous = await request(app).get(path);
      expect(anonymous.status).toBe(401);
    }
  });

  it('hides dependent record counts from a non-Admin permitted to delete the target', async () => {
    const { app, services, store } = await createTestApi();
    await seedAdmin(services.users);
    const adminToken = await loginAdmin(app);
    const user = await services.users.createUser(
      {
        name: 'ImpactOwner',
        email: 'impact-owner@example.test',
        password: 'ImpactOwner!123',
        role: SysBOUserRole.User,
        emailVerified: true,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    const signIn = await request(app)
      .post('/api/v1/auth/login')
      .send({ identity: user.name, password: 'ImpactOwner!123' });
    expect(signIn.status).toBe(200);
    const userToken = String(signIn.body.data.accessToken);

    const now = new Date().toISOString();
    const emailId = randomUUID();
    store.collectionForObjectKey('sys-email-addresses')!.set(emailId, {
      id: emailId,
      name: 'impact-owner@example.test',
      address: 'impact-owner@example.test',
      enabled: true,
      createdAt: now,
      updatedAt: now,
      createdBy: user.name,
      updatedBy: user.name,
    });
    const dependentId = randomUUID();
    store.collectionForObjectKey('sys-principal-email-addresses')!.set(dependentId, {
      id: dependentId,
      principalId: randomUUID(),
      emailAddressId: emailId,
      name: 'dependent',
    });

    const path = `/api/v1/SysEmailAddresses/${emailId}`;
    const adminPreview = await request(app)
      .get(`${path}/$delete-impact`)
      .set('Authorization', bearer(adminToken));
    expect(adminPreview.status).toBe(200);
    expect(adminPreview.body.data.impacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ objectKey: 'sys-principal-email-addresses', count: 1 }),
      ]),
    );

    const userPreview = await request(app)
      .get(`${path}/$delete-impact`)
      .set('Authorization', bearer(userToken));
    expect(userPreview.status).toBe(200);
    expect(userPreview.body.data.authorized).toBe(true);
    expect(userPreview.body.data.impacts).toEqual([]);

    const deniedDelete = await request(app).delete(path).set('Authorization', bearer(userToken));
    expect(deniedDelete.status).toBe(409);
    expect(deniedDelete.body.errorMessage).toBe('Deletion is restricted by related records.');
    expect(deniedDelete.body.errorMessage).not.toMatch(/1|Principal|EmailAddresses/);
    expect(store.collectionForObjectKey('sys-email-addresses')?.has(emailId)).toBe(true);
  });
});
