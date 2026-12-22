import { describe, expect, it } from 'vitest';
import request from 'supertest';

import {
  PANOPTES_PLATFORM_ID,
  PROTOCRM_PLATFORM_ID,
  SysBOPrincipalType,
  SysBOUserRole,
} from '@manatos/shared';
import { SYSTEM_AUDIT_ACTOR } from '../../src/audit/audit-service.js';

import {
  bearer,
  createTestApi,
  expectQuerySuccess,
  loginAdmin,
  seedAdmin,
} from '../support/test-helpers.js';

describe('SysBO authorization capability API', () => {
  it.each([
    [SysBOUserRole.Admin, true, true, true, true, true],
    [SysBOUserRole.Superuser, true, true, true, true, true],
    [SysBOUserRole.User, true, true, true, false, false],
    [SysBOUserRole.Guest, true, false, false, false, false],
  ] as const)(
    'projects one canonical entity collection-capability map for %s',
    async (role, users, principals, licenses, applications, externalAuth) => {
      const context = await createTestApi();
      let token: string;

      if (role === SysBOUserRole.Admin) {
        await seedAdmin(context.services.users);
        token = await loginAdmin(context.app);
      } else {
        const user = await context.services.users.createUser(
          {
            name: `Capability${role}`,
            email: `capability-${role.toLowerCase()}@example.test`,
            password: 'VeryStrong-Test-Password-42!',
            role,
            emailVerified: true,
            enabled: true,
          },
          SYSTEM_AUDIT_ACTOR,
        );
        const login = await request(context.app)
          .post('/api/v1/auth/login')
          .send({ identity: user.name, password: 'VeryStrong-Test-Password-42!' });
        expect(login.status).toBe(200);
        token = String(login.body?.data?.accessToken ?? '');
      }

      const response = await request(context.app)
        .get('/api/v1/authorization/entities/$capabilities')
        .set('authorization', bearer(token));

      expect(response.status).toBe(200);
      expectQuerySuccess(response.body);
      const entities = response.body.data.entities as Record<string, { read: boolean }>;
      expect(entities['sys-users']?.read).toBe(users);
      expect(entities['sys-principals']?.read).toBe(principals);
      expect(entities['sys-licenses']?.read).toBe(licenses);
      expect(entities['sys-applications']?.read).toBe(applications);
      expect(entities['sys-ext-auth-providers']?.read).toBe(externalAuth);
      expect(entities['sys-configurations']?.read).toBe(
        role === SysBOUserRole.Admin || role === SysBOUserRole.Superuser,
      );

      const metadataExpectations = [
        ['SysUsers', users],
        ['SysPrincipals', principals],
        ['SysLicenses', licenses],
        ['SysApplications', applications],
        ['SysExtAuthProviders', externalAuth],
      ] as const;
      for (const [path, readable] of metadataExpectations) {
        const metadata = await request(context.app)
          .get(`/api/v1/${path}/$metadata`)
          .set('authorization', bearer(token));
        expect(metadata.status).toBe(readable ? 200 : 403);
      }
    },
  );

  it('projects platform and entity capabilities together for UI page context', async () => {
    const context = await createTestApi();
    await seedAdmin(context.services.users);
    const token = await loginAdmin(context.app);

    const response = await request(context.app)
      .get(`/api/v1/authorization/context/${PROTOCRM_PLATFORM_ID}/$capabilities`)
      .set('authorization', bearer(token));

    expect(response.status).toBe(200);
    expectQuerySuccess(response.body);
    expect(response.body.data.platformId).toBe(PROTOCRM_PLATFORM_ID);
    expect(response.body.data.platformCapabilities.platformAccess).toBe(true);
    expect(response.body.data.entities['sys-users']?.read).toBe(true);
    expect(response.body.data.entities['sys-principals']?.read).toBe(true);
  });

  it('projects authorization context for the requested non-default platform', async () => {
    const context = await createTestApi();
    await seedAdmin(context.services.users);
    const token = await loginAdmin(context.app);

    const response = await request(context.app)
      .get(`/api/v1/authorization/context/${PANOPTES_PLATFORM_ID}/$capabilities`)
      .set('authorization', bearer(token));

    expect(response.status).toBe(200);
    expectQuerySuccess(response.body);
    expect(response.body.data.platformId).toBe(PANOPTES_PLATFORM_ID);
    expect(response.body.data.user.role).toBe(SysBOUserRole.Admin);
    expect(response.body.data.platformCapabilities.platformAccess).toBe(true);
    expect(response.body.data.entities['sys-users']?.read).toBe(true);
    expect(response.body.data.entities['sys-principals']?.read).toBe(true);
    expect(response.body.data.entities['sys-applications']).toBeUndefined();
  });

  it('scopes the compatibility entity-capability route when platformId is supplied', async () => {
    const context = await createTestApi();
    await seedAdmin(context.services.users);
    const token = await loginAdmin(context.app);

    const response = await request(context.app)
      .get(`/api/v1/authorization/entities/$capabilities?platformId=${PANOPTES_PLATFORM_ID}`)
      .set('authorization', bearer(token));

    expect(response.status).toBe(200);
    expectQuerySuccess(response.body);
    expect(response.body.data.platformId).toBe(PANOPTES_PLATFORM_ID);
    expect(response.body.data.entities['sys-users']?.read).toBe(true);
    expect(response.body.data.entities['sys-applications']).toBeUndefined();
  });

  it('rejects an unknown selected platform instead of silently falling back to the default', async () => {
    const context = await createTestApi();
    await seedAdmin(context.services.users);
    const token = await loginAdmin(context.app);

    const response = await request(context.app)
      .get('/api/v1/authorization/context/not-a-platform/$capabilities')
      .set('authorization', bearer(token));

    expect(response.status).toBe(404);
  });

  it('returns collection capabilities from the authoritative API policy', async () => {
    const context = await createTestApi();
    await seedAdmin(context.services.users);
    const token = await loginAdmin(context.app);

    const response = await request(context.app)
      .get('/api/v1/SysPrincipals/$capabilities')
      .set('authorization', bearer(token));

    expect(response.status).toBe(200);
    expectQuerySuccess(response.body);
    expect(response.body.data).toEqual({
      sysBOKey: 'sys-principals',
      scope: 'collection',
      capabilities: {
        read: true,
        create: true,
        update: false,
        delete: false,
      },
    });
  });

  it('uses the target record when projecting Admin self-delete capability', async () => {
    const context = await createTestApi();
    await seedAdmin(context.services.users);
    const token = await loginAdmin(context.app);

    const me = await request(context.app)
      .get('/api/v1/auth/me')
      .set('authorization', bearer(token));
    expect(me.status).toBe(200);
    const adminId = String(me.body?.data?.id ?? '');
    expect(adminId).not.toBe('');

    const response = await request(context.app)
      .get(`/api/v1/SysUsers/${adminId}/$capabilities`)
      .set('authorization', bearer(token));

    expect(response.status).toBe(200);
    expectQuerySuccess(response.body);
    expect(response.body.data.capabilities).toEqual({
      read: true,
      create: true,
      update: true,
      delete: false,
    });
  });

  it('lets an authenticated non-Admin discover that protected provider capabilities are false', async () => {
    const context = await createTestApi();
    await context.services.users.createUser(
      {
        name: 'CapabilityUser',
        email: 'capability-user@example.test',
        password: 'VeryStrong-Test-Password-42!',
        role: SysBOUserRole.User,
        emailVerified: true,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );

    const login = await request(context.app)
      .post('/api/v1/auth/login')
      .send({ identity: 'CapabilityUser', password: 'VeryStrong-Test-Password-42!' });
    expect(login.status).toBe(200);
    const token = String(login.body?.data?.accessToken ?? '');

    const response = await request(context.app)
      .get('/api/v1/SysExtAuthProviders/$capabilities')
      .set('authorization', bearer(token));

    expect(response.status).toBe(200);
    expectQuerySuccess(response.body);
    expect(response.body.data.capabilities).toEqual({
      read: false,
      create: false,
      update: false,
      delete: false,
    });
  });

  it('requires an authenticated API session', async () => {
    const context = await createTestApi();
    const response = await request(context.app).get('/api/v1/SysPrincipals/$capabilities');
    expect(response.status).toBe(401);
  });

  it('projects Admin platform access without exposing license policy inputs', async () => {
    const context = await createTestApi();
    await seedAdmin(context.services.users);
    const token = await loginAdmin(context.app);

    const response = await request(context.app)
      .get(`/api/v1/platforms/${PROTOCRM_PLATFORM_ID}/$capabilities`)
      .set('authorization', bearer(token));

    expect(response.status).toBe(200);
    expectQuerySuccess(response.body);
    expect(response.body.data).toEqual({
      platformId: PROTOCRM_PLATFORM_ID,
      capabilities: { platformAccess: true },
    });
    expect(response.body.data).not.toHaveProperty('licenses');
    expect(response.body.data).not.toHaveProperty('role');
  });

  it('projects Superuser platform execution access without exposing policy inputs', async () => {
    const context = await createTestApi();
    const superuser = await context.services.users.createUser(
      {
        name: 'PlatformCapabilitySuperuser',
        email: 'platform-capability-superuser@example.test',
        password: 'VeryStrong-Test-Password-42!',
        role: SysBOUserRole.Superuser,
        emailVerified: true,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );

    const login = await request(context.app)
      .post('/api/v1/auth/login')
      .send({ identity: superuser.name, password: 'VeryStrong-Test-Password-42!' });
    expect(login.status).toBe(200);
    const token = String(login.body?.data?.accessToken ?? '');

    const response = await request(context.app)
      .get(`/api/v1/platforms/${PROTOCRM_PLATFORM_ID}/$capabilities`)
      .set('authorization', bearer(token));

    expect(response.status).toBe(200);
    expect(response.body?.data).toEqual({
      platformId: PROTOCRM_PLATFORM_ID,
      capabilities: { platformAccess: true },
    });
  });

  it('grants platformless User platform access without requiring a License', async () => {
    const context = await createTestApi();
    const user = await context.services.users.createUser(
      {
        name: 'PlatformCapabilityUser',
        email: 'platform-capability-user@example.test',
        password: 'VeryStrong-Test-Password-42!',
        role: SysBOUserRole.User,
        emailVerified: true,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );

    const login = await request(context.app)
      .post('/api/v1/auth/login')
      .send({ identity: user.name, password: 'VeryStrong-Test-Password-42!' });
    expect(login.status).toBe(200);
    const token = String(login.body?.data?.accessToken ?? '');

    const response = await request(context.app)
      .get(`/api/v1/platforms/${PROTOCRM_PLATFORM_ID}/$capabilities`)
      .set('authorization', bearer(token));

    expect(response.status).toBe(200);
    expect(response.body?.data).toEqual({
      platformId: PROTOCRM_PLATFORM_ID,
      capabilities: { platformAccess: true },
    });
  });
  it.each([SysBOUserRole.Superuser, SysBOUserRole.User])(
    'enforces the actual creation platform and ordinary business CRUD for %s',
    async (role) => {
      const context = await createTestApi();
      await seedAdmin(context.services.users);
      const admin = await loginAdmin(context.app);
      const password = 'Platform-User-Test-42!';
      const created = await request(context.app)
        .post('/api/v1/SysUsers')
        .set('authorization', bearer(admin))
        .set('x-manatos-platform-id', PANOPTES_PLATFORM_ID)
        .send({
          name: 'Scoped',
          email: 'scoped@example.test',
          password,
          role,
          emailVerified: true,
          enabled: true,
        });
      expect(created.status).toBe(201);
      expect(created.body.data.platformId).toBe(PANOPTES_PLATFORM_ID);
      const userId = created.body.data.id as string;
      const login = await request(context.app)
        .post('/api/v1/auth/login')
        .send({ identity: 'Scoped', password });
      expect(login.status).toBe(200);
      const token = login.body.data.accessToken as string;
      const stale = {
        authorization: bearer(token),
        'x-manatos-platform-id': PROTOCRM_PLATFORM_ID,
      };
      const allowed = {
        authorization: bearer(token),
        'x-manatos-platform-id': PANOPTES_PLATFORM_ID,
      };
      const me = await request(context.app).get('/api/v1/auth/me').set(stale);
      expect(me.status).toBe(200);
      expect(me.body.data.allowedPlatformIds).toEqual([PANOPTES_PLATFORM_ID]);
      for (const platform of [PANOPTES_PLATFORM_ID, PROTOCRM_PLATFORM_ID]) {
        const capability = await request(context.app)
          .get(`/api/v1/platforms/${platform}/$capabilities`)
          .set(stale);
        expect(capability.status).toBe(200);
        expect(capability.body.data.capabilities.platformAccess).toBe(
          platform === PANOPTES_PLATFORM_ID,
        );
      }
      const projection = await request(context.app)
        .get(`/api/v1/authorization/context/${PANOPTES_PLATFORM_ID}/$capabilities`)
        .set(stale);
      expect(projection.status).toBe(200);
      expect(projection.body.data.entities['sys-guards']).toMatchObject({
        read: false,
        create: false,
      });
      const denied = await request(context.app)
        .get(`/api/v1/authorization/context/${PROTOCRM_PLATFORM_ID}/$capabilities`)
        .set(allowed);
      expect(denied.status).toBe(403);
      expect((await request(context.app).get('/api/v1/SysGuards').set(stale)).status).toBe(403);
      const list = await request(context.app)
        .get('/api/v1/SysGuards')
        .set('authorization', bearer(token));
      expect(list.status).toBe(403);

      const company = await context.store.sysPrincipals.create(
        {
          name: 'Own company',
          principalType: SysBOPrincipalType.Company,
          parentId: null,
          enabled: true,
        },
        SYSTEM_AUDIT_ACTOR,
      );
      await context.store.executeTransaction(async () => {
        context.store.writeExtensionRecord('principals_panoptes', company.id, {
          companyRole: 'GuardSupplier',
        });
      });
      const person = await context.store.sysPrincipals.create(
        {
          name: 'Own person',
          principalType: SysBOPrincipalType.Person,
          parentId: company.id,
          rootId: company.id,
          userId,
          enabled: true,
        },
        SYSTEM_AUDIT_ACTOR,
      );
      const guard = await request(context.app).post('/api/v1/SysGuards').set(allowed).send({
        name: 'Scoped Guard',
        principalId: person.id,
        employerCompanyId: company.id,
        enabled: true,
      });
      expect(guard.status).toBe(201);
      const path = `/api/v1/SysGuards/${guard.body.data.id}`;
      expect((await request(context.app).get(path).set(allowed)).status).toBe(200);
      const updated = await request(context.app)
        .patch(path)
        .set(allowed)
        .send({ description: 'Updated' });
      expect(updated.status).toBe(200);
      expect((await request(context.app).delete(path).set(stale)).status).toBe(403);
      expect((await request(context.app).delete(path).set(allowed)).status).toBe(200);
      const usersBefore = context.store.sysUsers.values().length;
      const delegatedUser = await request(context.app).post('/api/v1/SysUsers').set(allowed).send({
        name: 'DelegatedUser',
        email: 'delegated@example.test',
        enabled: true,
      });
      if (role === SysBOUserRole.Superuser) {
        expect(delegatedUser.status).toBe(201);
        expect(delegatedUser.body.data).toMatchObject({
          role: SysBOUserRole.User,
          platformId: PANOPTES_PLATFORM_ID,
        });
        expect(delegatedUser.body.data.principalId ?? null).toBeNull();
        expect(context.store.committedUser(delegatedUser.body.data.id)?.createdById).toBe(userId);
        expect(context.store.sysUsers.values().length).toBe(usersBefore + 1);
      } else {
        expect(delegatedUser.status).toBe(403);
        expect(context.store.sysUsers.values().length).toBe(usersBefore);
      }
    },
  );
});
