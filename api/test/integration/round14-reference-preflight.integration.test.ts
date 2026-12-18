import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  sysBOLicensesMetadata,
  SysBOUserRole,
  type SysBOEntity,
  type SysBOMetadata,
} from '@manatos/shared/modern';
import { createSysBORouter } from '../../src/http/routes/sysbo-router.js';
import type { AuthorizationService } from '../../src/auth/authorization-service.js';
import type { GenericSysBOService } from '../../src/services/sysbo/generic-service.js';

const principalId = '12345678-1234-1234-1234-123456789012';
const secondPrincipalId = '87654321-4321-4321-4321-210987654321';
const recordId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const subject = {
  tokenId: 'test-token',
  userId: 'admin',
  userName: 'Admin',
  role: SysBOUserRole.Admin,
  platformId: null,
  authenticationMethod: 'password' as const,
  createdAt: 0,
  lastSeenAt: 0,
  expiresAt: 1,
};

function createReferenceTestRouter() {
  const metadata = {
    ...sysBOLicensesMetadata,
    relationships: {
      composite: {
        fields: ['licenseKey', 'principalId'],
        references: { objectKey: 'sys-applications', fields: ['name', 'principalId'] },
        cardinality: 'many-to-one',
      },
    },
  } as unknown as SysBOMetadata<SysBOEntity>;

  const existing = {
    id: recordId,
    name: 'License One',
    licenseKey: 'Application One',
    principalId,
  };
  const examined: Record<string, unknown>[] = [];
  const service = {
    metadata,
    prepareCreateDraft: () => ({}),
    get: async () => ({ ...existing }),
    create: async (data: Record<string, unknown>) => ({ id: recordId, name: 'New', ...data }),
    update: async (_id: string, data: Record<string, unknown>) => ({ ...existing, ...data }),
    commitAggregate: async ({ entries }: { entries: Record<string, unknown>[] }) => ({
      items: entries,
      idMap: {},
    }),
  } as unknown as GenericSysBOService<SysBOEntity>;
  const authorization = {
    assertCan: async () => {},
    assertCanUpdate: async () => {},
  } as unknown as AuthorizationService;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = subject;
    next();
  });
  app.use(
    '/api/v1/SysLicenses',
    createSysBORouter(
      service,
      metadata,
      authorization,
      undefined,
      undefined,
      async () => {
        throw new Error('Single-ID lookup must not be used for a composite reference');
      },
      undefined,
      undefined,
      async (entityKey, fields) => {
        expect(entityKey).toBe('sys-applications');
        examined.push({ ...fields });
        if (fields.name !== 'Application One' || fields.principalId !== secondPrincipalId)
          return null;
        return { id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', ...fields };
      },
    ),
  );
  app.use(
    (error: Error, _req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (res.headersSent) {
        next(error);
        return;
      }
      res.status(404).json({ message: error.message });
    },
  );
  return { app, examined };
}

describe('Round 1–4 HTTP reference preflight', () => {
  it('uses the complete composite key for Create and for partial Update', async () => {
    const { app, examined } = createReferenceTestRouter();
    const created = await request(app)
      .post('/api/v1/SysLicenses')
      .send({ name: 'New', licenseKey: 'Application One', principalId: secondPrincipalId });
    expect(created.status).toBe(201);

    const updated = await request(app)
      .patch(`/api/v1/SysLicenses/${recordId}`)
      .send({ principalId: secondPrincipalId });
    expect(updated.status).toBe(200);
    expect(examined).toEqual([
      { name: 'Application One', principalId: secondPrincipalId },
      { name: 'Application One', principalId: secondPrincipalId },
    ]);
  });

  it('rejects unavailable targets before Update without using an ID lookup', async () => {
    const { app, examined } = createReferenceTestRouter();
    const missing = await request(app)
      .patch(`/api/v1/SysLicenses/${recordId}`)
      .send({ principalId });
    expect(missing.status).toBe(404);
    expect(examined).toEqual([{ name: 'Application One', principalId }]);
  });

  it('checks aggregate rows with composite keys and defers draft references', async () => {
    const { app, examined } = createReferenceTestRouter();
    const committed = await request(app)
      .post('/api/v1/SysLicenses/$aggregate-commit')
      .send({
        entriesOriginal: [],
        entries: [
          { id: 'draft:one', licenseKey: 'Application One', principalId: secondPrincipalId },
          { id: 'draft:two', licenseKey: 'Application One', principalId: 'draft:one' },
        ],
      });
    expect(committed.status).toBe(200);
    expect(examined).toEqual([{ name: 'Application One', principalId: secondPrincipalId }]);
  });
});
