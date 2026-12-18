import { describe, expect, it } from 'vitest';
import request from 'supertest';

import { MANATOS_API_DIAGNOSTICS_HEADER } from '@manatos/shared';

import { SYSTEM_AUDIT_ACTOR } from '../../src/audit/audit-service.js';
import { apiContextRuntime } from '../../src/context/api-context-runtime.js';
import { bearer, createTestApi, loginAdmin, seedAdmin } from '../support/test-helpers.js';

/** Actual Express/auth/authorization test using createTestApi's isolated
 * in-memory store and temporary persistence. Not a simulated middleware test.
 * The duplicate client correlation header must never become a security scope. */
describe('API CTX2 request-owned authentication and concurrent HTTP isolation', () => {
  it('preserves two authenticated users and their different authorization decisions under one correlation ID', async () => {
    const context = await createTestApi();
    await seedAdmin(context.services.users);
    const adminToken = await loginAdmin(context.app);

    const registration = await request(context.app).post('/api/v1/auth/register').send({
      name: 'Ctx2IsolationGuest',
      email: 'ctx2-isolation-guest@example.test',
      password: 'GuestStrong!123',
    });
    expect(registration.status).toBe(201);
    const guestId = registration.body.data.id as string;
    await context.services.users.setEmailVerified(guestId, SYSTEM_AUDIT_ACTOR);

    const signedIn = await request(context.app)
      .post('/api/v1/auth/login')
      .send({ identity: 'Ctx2IsolationGuest', password: 'GuestStrong!123' });
    expect(signedIn.status).toBe(200);
    const guestToken = signedIn.body.data.accessToken as string;
    expect(guestToken).toBeTruthy();
    expect(guestToken).not.toBe(adminToken);

    const correlation = 'same-untrusted-client-request-id';
    const [admin, guest] = await Promise.all([
      request(context.app)
        .get('/api/v1/SysApplications')
        .set('Authorization', bearer(adminToken))
        .set('x-request-id', correlation)
        .set(MANATOS_API_DIAGNOSTICS_HEADER, 'true'),
      request(context.app)
        .get('/api/v1/SysApplications')
        .set('Authorization', bearer(guestToken))
        .set('x-request-id', correlation)
        .set(MANATOS_API_DIAGNOSTICS_HEADER, 'true'),
    ]);

    expect(admin.status).toBe(200);
    expect(guest.status).toBe(403);
    expect(admin.headers['x-request-id']).toBe(correlation);
    expect(guest.headers['x-request-id']).toBe(correlation);
    expect(admin.body.$manatosDiagnostics.requestId).toBe(correlation);
    expect(admin.body.$manatosDiagnostics.apiContext?.ctx?.user?.fields?.name?.value).toBe('Admin');
    expect(guest.body.$manatosDiagnostics).toBeUndefined();
    expect(admin.body.response.success).toBe(true);
    expect(guest.body.success).toBe(false);

    // Neither the API context snapshot nor its diagnostic envelope may reveal
    // an authentication bearer token or the guest's original password.
    const diagnostics = JSON.stringify(admin.body.$manatosDiagnostics);
    expect(diagnostics).not.toContain(adminToken);
    expect(diagnostics).not.toContain(guestToken);
    expect(diagnostics).not.toContain('GuestStrong!123');
    expect(apiContextRuntime.tree().getChild('api')?.getChildren()).toHaveLength(0);
  });
});
