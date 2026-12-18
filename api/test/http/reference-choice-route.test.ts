import { describe, expect, it } from 'vitest';
import request from 'supertest';

import { SysBOPrincipalType, SysBOUserRole } from '@manatos/shared';
import { SYSTEM_AUDIT_ACTOR } from '../../src/audit/audit-service.js';
import { bearer, createTestApi, loginAdmin, seedAdmin } from '../support/test-helpers.js';

describe('authoritative SysBO reference choice', () => {
  it('checks uniqueness past the first 100 rows and excludes only the current owner', async () => {
    const context = await createTestApi();
    await seedAdmin(context.services.users);
    const token = await loginAdmin(context.app);
    const user = await context.services.users.createUser(
      {
        name: 'LateReferenceCandidate',
        email: 'late-reference-candidate@example.test',
        role: SysBOUserRole.User,
        emailVerified: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    for (let index = 0; index < 105; index++) {
      await context.services.principals.create(
        {
          name: `Unrelated Principal ${index}`,
          principalType: SysBOPrincipalType.Company,
          parentId: null,
          enabled: true,
        },
        SYSTEM_AUDIT_ACTOR,
      );
    }
    const owner = await context.services.principals.create(
      {
        name: 'Reference Owner',
        principalType: SysBOPrincipalType.Person,
        parentId: null,
        userId: null,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    const verify = (sourceId: string) =>
      request(context.app)
        .post('/api/v1/SysPrincipals/$reference-choice')
        .set('authorization', bearer(token))
        .send({ field: 'userId', sourceId, candidateId: user.id });

    const unlinked = await verify(owner.id);
    expect(unlinked.status).toBe(200);
    expect(unlinked.body.data).toMatchObject({
      id: user.id,
      __referenceFieldAvailability: { userId: true },
    });
    await context.services.principals.update(owner.id, { userId: user.id }, SYSTEM_AUDIT_ACTOR);
    expect((await verify(owner.id)).status).toBe(200);
    expect((await verify('new')).status).toBe(403);
    const second = await context.services.principals.create(
      {
        name: 'Another Person',
        principalType: SysBOPrincipalType.Person,
        parentId: null,
        userId: null,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    expect((await verify(second.id)).status).toBe(403);
  });

  it('evaluates direct applicability against the source draft, never the target', async () => {
    const context = await createTestApi();
    await seedAdmin(context.services.users);
    const token = await loginAdmin(context.app);
    const user = await context.services.users.createUser(
      { name: 'ChoiceTarget', email: 'choice-target@example.test', role: SysBOUserRole.User },
      SYSTEM_AUDIT_ACTOR,
    );
    const company = await context.services.principals.create(
      { name: 'Company', principalType: SysBOPrincipalType.Company, enabled: true },
      SYSTEM_AUDIT_ACTOR,
    );
    const verify = (sourceId: string, sourceDraft?: Record<string, unknown>) =>
      request(context.app)
        .post('/api/v1/SysPrincipals/$reference-choice')
        .set('authorization', bearer(token))
        .send({
          field: 'userId',
          sourceId,
          candidateId: user.id,
          ...(sourceDraft ? { sourceDraft } : {}),
        });
    expect((await verify(company.id)).status).toBe(403);
    expect((await verify(company.id, { principalType: 'Person' })).status).toBe(200);
    expect((await verify('new', { principalType: 'Person' })).status).toBe(200);
    expect((await verify(company.id, { id: user.id })).status).toBe(400);
    expect((await verify(company.id, { principalType: 'Other' })).status).toBe(403);
    expect((await context.services.principals.get(company.id))?.principalType).toBe('Company');
  });

  it('rejects unauthorized, malformed and inherently ineligible candidates', async () => {
    const context = await createTestApi();
    await seedAdmin(context.services.users);
    const token = await loginAdmin(context.app);
    const person = await context.services.principals.create(
      {
        name: 'Child Person',
        principalType: SysBOPrincipalType.Person,
        parentId: null,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    const body = { field: 'parentId', sourceId: person.id, candidateId: person.id };
    expect(
      (await request(context.app).post('/api/v1/SysPrincipals/$reference-choice').send(body))
        .status,
    ).toBe(401);
    const verify = (input: Record<string, unknown>) =>
      request(context.app)
        .post('/api/v1/SysPrincipals/$reference-choice')
        .set('authorization', bearer(token))
        .send(input);
    expect((await verify(body)).status).toBe(403); // self-reference
    expect((await verify({ ...body, sourceId: 'not-an-id' })).status).toBe(400);
    const other = await context.services.principals.create(
      {
        name: 'Other Person',
        principalType: SysBOPrincipalType.Person,
        parentId: null,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    expect((await verify({ ...body, candidateId: other.id })).status).toBe(403);
  });

  it('authorizes User inverse Principal selection without confusing owner and candidate IDs', async () => {
    const context = await createTestApi();
    await seedAdmin(context.services.users);
    const token = await loginAdmin(context.app);
    const user = await context.services.users.createUser(
      { name: 'InverseUserOne', email: 'inverse-user-one@example.test', role: SysBOUserRole.User },
      SYSTEM_AUDIT_ACTOR,
    );
    const secondUser = await context.services.users.createUser(
      { name: 'InverseUserTwo', email: 'inverse-user-two@example.test', role: SysBOUserRole.User },
      SYSTEM_AUDIT_ACTOR,
    );
    const person = await context.services.principals.create(
      { name: 'Available Person', principalType: SysBOPrincipalType.Person, enabled: true },
      SYSTEM_AUDIT_ACTOR,
    );
    const company = await context.services.principals.create(
      { name: 'Company', principalType: SysBOPrincipalType.Company, enabled: true },
      SYSTEM_AUDIT_ACTOR,
    );
    const selected = (sourceId: string, candidateId: string) =>
      request(context.app)
        .post('/api/v1/SysUsers/$reference-choice')
        .set('authorization', bearer(token))
        .send({ field: 'principalId', sourceId, candidateId });

    const allowed = await selected(user.id, person.id);
    expect(allowed.status).toBe(200);
    expect(allowed.body.data).toMatchObject({
      id: person.id,
      __referenceFieldAvailability: { principalId: true },
    });
    // Preview is read-only; the canonical Principal.userId does not change.
    expect((await context.services.principals.get(person.id))?.userId ?? null).toBeNull();
    expect((await selected(user.id, company.id)).status).toBe(403);
    // The modern create form has no inverse selector, and createUser does not
    // persist principalId; preview must not claim the field can be saved.
    expect((await selected('new', person.id)).status).toBe(403);

    await context.services.users.update(user.id, { principalId: person.id }, SYSTEM_AUDIT_ACTOR);
    expect((await selected(user.id, person.id)).status).toBe(200);
    expect((await selected(secondUser.id, person.id)).status).toBe(403);
    expect((await selected('new', person.id)).status).toBe(403);
  });

  it('requires Principal-update permission for inverse preview, even when User self-update is allowed', async () => {
    const context = await createTestApi();
    const user = await context.services.users.createUser(
      {
        name: 'InverseSelfService',
        email: 'inverse-self-service@example.test',
        role: SysBOUserRole.User,
        emailVerified: true,
        password: 'LegalPassword!123',
      },
      SYSTEM_AUDIT_ACTOR,
    );
    const principal = await context.services.principals.create(
      {
        name: 'Own Person',
        principalType: SysBOPrincipalType.Person,
        userId: user.id,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    const login = await request(context.app).post('/api/v1/auth/login').send({
      identity: user.name,
      password: 'LegalPassword!123',
    });
    expect(login.status).toBe(200);
    const token = login.body.data.accessToken as string;
    const preview = await request(context.app)
      .post('/api/v1/SysUsers/$reference-choice')
      .set('authorization', bearer(token))
      .send({ field: 'principalId', sourceId: user.id, candidateId: principal.id });
    expect(preview.status).toBe(403);
    expect((await context.services.principals.get(principal.id))?.userId).toBe(user.id);
  });
});
