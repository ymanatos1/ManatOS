import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { EmailDeliveryError, RECORD_SAVING_NOTICE, SysBOUserRole } from '@manatos/shared/modern';
import { config } from '../../src/config.js';
import { SYSTEM_AUDIT_ACTOR } from '../../src/audit/audit-service.js';
import type { IEmailService } from '../../src/email/email-service.js';
import { bearer, createTestApi, loginAdmin, seedAdmin } from '../support/test-helpers.js';

describe('administrator-created User invitation', () => {
  it('sends only after commit, never repeats a receipt, and redeems through the existing recovery service', async () => {
    const { app, store, services } = await createTestApi();
    await seedAdmin(services.users);
    const access = await loginAdmin(app);
    const origin = 'http://100.64.1.2:3002';
    const deliveries: { id: string; url: string; invitation?: boolean }[] = [];
    let failedAttempts = 0;
    const mail: IEmailService = services.email;
    mail.sendPasswordResetEmail = async (user, url, invitation) => {
      expect(store.committedUser(user.id)?.email).toBe(user.email);
      if (user.name === 'MailFailure') {
        failedAttempts++;
        throw new EmailDeliveryError('SMTP failed');
      }
      deliveries.push({ id: user.id, url, ...(invitation === undefined ? {} : { invitation }) });
    };
    const payload = (name: string) => ({
      submissionId: randomUUID(),
      recordId: null,
      revision: null,
      record: {
        name,
        email: `${name.toLowerCase()}@example.test`,
        role: SysBOUserRole.User,
        enabled: true,
      },
    });
    const save = (body: ReturnType<typeof payload>, trusted = true, uiOrigin = origin) =>
      request(app)
        .post('/api/v1/SysUsers/$save')
        .set('Authorization', bearer(access))
        .set('x-manatos-ui-origin', uiOrigin)
        .set('x-internal-api-key', trusted ? config.INTERNAL_API_KEY : 'not-the-key')
        .send(body);
    const initial = payload('InvitedUser');
    const created = await save(initial);
    expect(created.status).toBe(200);
    expect(deliveries).toHaveLength(1);
    const sent = deliveries[0]!;
    expect(sent.id).toBe(created.body.data.id);
    expect(sent.invitation).toBe(true);
    const url = new URL(sent.url);
    expect(url.origin).toBe(origin);
    expect(url.pathname).toBe('/auth/password/reset');
    const replay = await save(initial);
    expect(replay.status).toBe(200);
    expect(replay.body.data.id).toBe(sent.id);
    expect(deliveries).toHaveLength(1);
    const complete = await request(app)
      .post('/api/v1/internal/auth/password-recovery/complete')
      .set('x-internal-api-key', config.INTERNAL_API_KEY)
      .send({ token: url.searchParams.get('token'), password: 'InvitePass1!' });
    expect(complete.status).toBe(200);
    expect(store.committedUser(sent.id)?.emailVerified).toBe(true);
    expect(store.committedUser(sent.id)?.passwordHash).toBeTruthy();
    const failedSubmission = payload('MailFailure');
    const failed = await save(failedSubmission);
    expect(failed.status).toBe(200);
    expect(failed.body.data[RECORD_SAVING_NOTICE]).toContain('SMTP');
    expect(store.committedUser(failed.body.data.id)).toBeTruthy();
    const recovered = await request(app)
      .post('/api/v1/SysUsers/$save')
      .set('Authorization', bearer(access))
      .send({ submissionId: failedSubmission.submissionId, recover: true });
    expect(recovered.status).toBe(200);
    expect(recovered.body.data[RECORD_SAVING_NOTICE]).toBe(failed.body.data[RECORD_SAVING_NOTICE]);
    expect((await save(failedSubmission)).body.data[RECORD_SAVING_NOTICE]).toBe(
      failed.body.data[RECORD_SAVING_NOTICE],
    );
    expect(failedAttempts).toBe(1);
    const untrusted = await save(payload('UntrustedOrigin'), false);
    expect(untrusted.status).toBe(200);
    expect(untrusted.body.data[RECORD_SAVING_NOTICE]).toContain('INTERNAL_API_KEY');
    const local = await save(payload('LocalOrigin'), true, 'http://localhost:3003');
    expect(local.status).toBe(200);
    expect(local.body.data[RECORD_SAVING_NOTICE]).toContain('UI_PUBLIC_BASE_URL');
    expect(store.committedUser(local.body.data.id)).toBeTruthy();
    expect(deliveries).toHaveLength(1);
  });

  it('rejects a modern registration with an invalid internal key before creating an account', async () => {
    const { app, services } = await createTestApi();
    const body = { name: 'ModernGuest', email: 'modern@example.test', password: 'InvitePass1!' };
    const register = (key?: string) => {
      const call = request(app).post('/api/v1/auth/register');
      if (key !== undefined) call.set('x-internal-api-key', key);
      return call.send(body);
    };
    expect((await register('incorrect-key')).status).toBe(403);
    expect(await services.users.lookupByIdentity(body.email)).toBeNull();
    expect((await register(config.INTERNAL_API_KEY)).status).toBe(201);
  });

  it('rejects verification for a replaced email and accepts the exact registered address', async () => {
    const { app, store, services } = await createTestApi();
    const user = await services.users.createUser(
      { name: 'VerificationUser', email: 'current@example.test', enabled: true },
      SYSTEM_AUDIT_ACTOR,
    );
    const verify = (expectedEmail: string) =>
      request(app)
        .put(`/api/v1/internal/SysUsers/${user.id}/email-verified`)
        .set('x-internal-api-key', config.INTERNAL_API_KEY)
        .send({ source: 'internal', expectedEmail });
    expect((await verify('old@example.test')).status).toBe(401);
    expect(store.committedUser(user.id)?.emailVerified).toBe(false);
    expect((await verify(user.email)).status).toBe(200);
    expect(store.committedUser(user.id)?.emailVerified).toBe(true);
  });
});
