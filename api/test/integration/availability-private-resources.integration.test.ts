import { rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import request from 'supertest';
import { expect, it } from 'vitest';
import { apiPathFor } from '@manatos/shared/modern';
import { bearer, createTestApi, loginAdmin, seedAdmin } from '../support/test-helpers.js';

it('does not admit private Availability resources through CRUD, Save, or workspace Commit', async () => {
  const { app, store, services, databasePath } = await createTestApi();
  try {
    await seedAdmin(services.users);
    const token = await loginAdmin(app);
    for (const entityKey of ['sys-availabilities', 'sys-availability-exceptions']) {
      const prefix = '/api/v1/' + apiPathFor(entityKey);
      const get = await request(app).get(prefix).set('Authorization', bearer(token));
      expect(get.status).toBe(404);
      const create = await request(app)
        .post(prefix)
        .set('Authorization', bearer(token))
        .send({ name: 'Unowned' });
      expect(create.status).toBe(404);
      const save = await request(app)
        .post(prefix + '/$save')
        .set('Authorization', bearer(token))
        .send({});
      expect(save.status).toBe(404);
      const commit = await request(app)
        .post('/api/v1/workspace/$commit')
        .set('Authorization', bearer(token))
        .send({
          commitPlan: {
            version: 1,
            operations: [
              {
                operationId: 'private-create',
                entityKey,
                identity: 'workspace-private',
                identityKind: 'workspace',
                kind: 'create',
                current: { name: 'Unowned' },
                changedFields: ['name'],
              },
            ],
            executionOrder: ['private-create'],
          },
        });
      expect(commit.status).toBe(400);
      expect(store.collectionForObjectKey(entityKey)?.size).toBe(0);
    }
  } finally {
    await rm(dirname(databasePath), { recursive: true, force: true });
  }
});
