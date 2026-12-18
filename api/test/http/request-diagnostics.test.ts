import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import {
  MANATOS_API_DIAGNOSTICS_HEADER,
  MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER,
  MANATOS_API_DIAGNOSTICS_ENVELOPE_VERSION,
  SysBOUserRole,
} from '@manatos/shared';
import { AuthorizationService } from '../../src/auth/authorization-service.js';
import type { InMemoryDataStore } from '../../src/storage/in-memory-data-store.js';
import { accessTokenStore } from '../../src/auth/access-token-store.js';
import { requireAuthenticatedSession } from '../../src/auth/auth-middleware.js';

import { requestContextMiddleware } from '../../src/http/middleware/request-context.js';
import { requestDiagnosticsMiddleware } from '../../src/http/middleware/request-diagnostics.js';
import { logger } from '../../src/logging/logger.js';
import { apiRequestDiagnostics } from '../../src/debug/request-diagnostics.js';

const authorization = new AuthorizationService({
  beginCommittedRead: () => () => {},
} as InMemoryDataStore);

const { token } = accessTokenStore.create(
  {
    id: 'diagnostics-admin',
    name: 'Diagnostics Admin',
    role: SysBOUserRole.Admin,
    permissions: authorization.sessionPermissions({
      userId: 'diagnostics-admin',
      userName: 'Diagnostics Admin',
      role: SysBOUserRole.Admin,
    }),
  },
  60,
);

function diagnosticsApp(status = 200) {
  const app = express();
  app.locals.authorization = authorization;
  app.use(requestContextMiddleware);
  app.use(requestDiagnosticsMiddleware);
  app.get('/diagnostics', requireAuthenticatedSession, (_req, res) => {
    logger.info('diagnostics test log', { visible: 'yes', password: 'must-not-leak' });
    if (status === 429) res.setHeader('Retry-After', '7');
    res.setHeader('x-manatos-transaction-id', 'diagnostics-transaction');
    res.status(status).json({ success: status < 400, data: { value: 7 } });
  });
  return app;
}

describe('request diagnostics middleware', () => {
  it('keeps the normal response shape when diagnostics are disabled', async () => {
    const response = await request(diagnosticsApp())
      .get('/diagnostics')
      .set('authorization', `Bearer ${token}`)
      .set('x-request-id', 'diagnostics-disabled')
      .set(MANATOS_API_DIAGNOSTICS_HEADER, 'false')
      .expect(200);

    expect(response.body).toEqual({ success: true, data: { value: 7 } });
    expect(response.headers[MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER]).toBeUndefined();
  });

  it('returns sanitized diagnostics with the original response when requested', async () => {
    const response = await request(diagnosticsApp())
      .get('/diagnostics')
      .set('authorization', `Bearer ${token}`)
      .set('x-request-id', 'diagnostics-enabled')
      .set(MANATOS_API_DIAGNOSTICS_HEADER, 'true')
      .expect(200);

    expect(response.headers[MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER]).toBe(
      MANATOS_API_DIAGNOSTICS_ENVELOPE_VERSION,
    );
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.body.response).toEqual({ success: true, data: { value: 7 } });
    expect(response.body.$manatosDiagnostics.requestId).toBe('diagnostics-enabled');
    expect(response.body.$manatosDiagnostics.apiContext?.ctx).toBeDefined();
    expect(response.body.$manatosDiagnostics.logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requestId: 'diagnostics-enabled',
          message: 'diagnostics test log',
          visible: 'yes',
          password: '[REDACTED]',
        }),
      ]),
    );
  });

  it('supports the compressed diagnostics mode on the same original response', async () => {
    const response = await request(diagnosticsApp())
      .get('/diagnostics')
      .set('authorization', `Bearer ${token}`)
      .set('x-request-id', 'diagnostics-compressed')
      .set(MANATOS_API_DIAGNOSTICS_HEADER, 'compressed')
      .expect(200);

    expect(response.headers['content-encoding']).toBe('gzip');
    expect(response.headers[MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER]).toBe(
      MANATOS_API_DIAGNOSTICS_ENVELOPE_VERSION,
    );
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.body.response).toEqual({ success: true, data: { value: 7 } });
    expect(response.body.$manatosDiagnostics.requestId).toBe('diagnostics-compressed');
  });
});

describe('Q3 optional diagnostics response failure isolation', () => {
  for (const mode of ['true', 'compressed']) {
    it.each([201, 401, 403, 429])(
      `preserves the ordinary HTTP %i response after ${mode} diagnostic serialization fails`,
      async (status) => {
        const app = diagnosticsApp(status);
        const send = (diagnostics: string) =>
          request(app)
            .get('/diagnostics')
            .set('authorization', `Bearer ${token}`)
            .set('x-request-id', 'q3-http-fallback')
            .set(MANATOS_API_DIAGNOSTICS_HEADER, diagnostics)
            .expect(status);
        const ordinary = await send('false');
        const complete = apiRequestDiagnostics.complete.bind(apiRequestDiagnostics);
        const injected = vi
          .spyOn(apiRequestDiagnostics, 'complete')
          .mockImplementation((...args) => ({
            ...complete(...args),
            apiContext: {
              path: '/broken',
              ctx: {
                toJSON() {
                  throw new Error('injected diagnostic serialization failure');
                },
              },
            },
          }));
        try {
          const fallback = await send(mode);
          expect(injected).toHaveBeenCalledTimes(1);
          expect(fallback.body).toEqual(ordinary.body);
          expect(fallback.text).toBe(ordinary.text);
          for (const name of [
            'content-type',
            'content-length',
            'content-encoding',
            'etag',
            'retry-after',
            'x-request-id',
            'x-manatos-transaction-id',
          ]) {
            expect(fallback.headers[name]).toBe(ordinary.headers[name]);
          }
        } finally {
          injected.mockRestore();
        }
      },
    );
  }

  it('preserves ordinary Express JSON configuration for uncompressed diagnostics', async () => {
    const app = diagnosticsApp();
    app.set('json replacer', (key: string, value: unknown) => (key === 'value' ? '<&>' : value));
    app.set('json spaces', 2);
    app.set('json escape', true);
    const result = await request(app)
      .get('/diagnostics')
      .set('authorization', `Bearer ${token}`)
      .set(MANATOS_API_DIAGNOSTICS_HEADER, 'true')
      .expect(200);
    expect(result.body.response).toEqual({ success: true, data: { value: '<&>' } });
    expect(result.text).toContain('\\u003c\\u0026\\u003e');
    expect(result.text).toContain('\n  "response"');
  });
});

describe('request diagnostics concurrent ownership', () => {
  it('does not cross-associate logs when two real HTTP requests are released in a controlled order', async () => {
    function gate() {
      let release = () => {};
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { promise, release: () => release() };
    }
    const entered = { A: gate(), B: gate() };
    const proceed = { A: gate(), B: gate() };
    const app = express();
    app.locals.authorization = authorization;
    app.use(requestContextMiddleware);
    app.use(requestDiagnosticsMiddleware);
    app.get('/concurrent', requireAuthenticatedSession, async (req, res) => {
      const marker = req.query['marker'] === 'A' ? 'A' : 'B';
      entered[marker].release();
      await proceed[marker].promise;
      logger.info('concurrent diagnostic marker', { marker, password: `${marker}-secret` });
      res.json({ marker });
    });

    // Attaching a continuation starts each Supertest request immediately.
    const pendingA = request(app)
      .get('/concurrent')
      .query({ marker: 'A' })
      .set('authorization', `Bearer ${token}`)
      .set('x-request-id', 'intentionally-repeated')
      .set(MANATOS_API_DIAGNOSTICS_HEADER, 'true')
      .then((response) => response);
    const pendingB = request(app)
      .get('/concurrent')
      .query({ marker: 'B' })
      .set('authorization', `Bearer ${token}`)
      .set('x-request-id', 'intentionally-repeated')
      .set(MANATOS_API_DIAGNOSTICS_HEADER, 'true')
      .then((response) => response);
    try {
      await Promise.race([
        Promise.all([entered.A.promise, entered.B.promise]),
        pendingA.then(() => {
          throw new Error('A responded before entering the concurrency gate');
        }),
        pendingB.then(() => {
          throw new Error('B responded before entering the concurrency gate');
        }),
      ]);
      proceed.B.release();
      const b = await pendingB;
      expect(b.status).toBe(200);
      // A is still in its request handler when B has already completed.
      proceed.A.release();
      const a = await pendingA;
      expect(a.status).toBe(200);
      for (const [response, own, other] of [
        [a, 'A', 'B'],
        [b, 'B', 'A'],
      ] as const) {
        const diagnostics = response.body.$manatosDiagnostics;
        expect(diagnostics.requestId).toBe('intentionally-repeated');
        expect(response.body.response.marker).toBe(own);
        expect(diagnostics.logs).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ marker: own, password: '[REDACTED]' }),
          ]),
        );
        expect(diagnostics.logs.some((entry: { marker?: string }) => entry.marker === other)).toBe(
          false,
        );
        expect(JSON.stringify(diagnostics)).not.toContain(`${own}-secret`);
      }
    } finally {
      proceed.A.release();
      proceed.B.release();
      await Promise.allSettled([pendingA, pendingB]);
    }
  });
});
