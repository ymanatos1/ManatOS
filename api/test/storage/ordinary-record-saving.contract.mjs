import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { SysBOUserRole } from '@manatos/shared/modern';
import { accessTokenStore } from '../../dist/auth/access-token-store.js';
import { AuthorizationService } from '../../dist/auth/authorization-service.js';
import { SysBOUserService } from '../../dist/services/sysbo/user-service.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InMemoryDataStore } from '../../dist/storage/in-memory-data-store.js';
import { JsonFilePersistence } from '../../dist/storage/json-file-persistence.js';
import { SysBOPrincipalService } from '../../dist/services/sysbo/principal-service.js';
import { sanitize } from '../../dist/services/sysbo/public-record.js';
import { apiContextRuntime } from '../../dist/context/api-context-runtime.js';

const run = (platform, operation) =>
  apiContextRuntime.runRequest(
    platform ?? 'common',
    { method: 'POST', path: '/test' },
    async () => {
      try {
        apiContextRuntime.setPlatform(platform);
        return await operation();
      } finally {
        apiContextRuntime.endRequest();
      }
    },
  );

const actor = { userId: randomUUID(), userName: 'Test', source: 'user' };
const create = (record = {}) => ({
  recordId: null,
  revision: null,
  submissionId: randomUUID(),
  record: { name: 'Test company', principalType: 'Company', enabled: false, ...record },
});
const update = (saved, record) => ({
  recordId: saved.id,
  revision: saved.__recordRevision,
  submissionId: randomUUID(),
  record,
});

async function fixture(operation) {
  const dir = await mkdtemp(join(tmpdir(), 'ordinary-save-'));
  try {
    const db = new JsonFilePersistence(join(dir, 'database.json'));
    const open = async () => {
      const store = new InMemoryDataStore(db);
      await store.initialize();
      const service = new SysBOPrincipalService(store);
      const save = (payload, platform = 'panoptes', authorizeRead = async () => {}) =>
        run(platform, () =>
          service.saveIndependentRecord(payload, actor, {
            authorizeRead,
            persist: (current, values) => service.persistSavingBase(current, values, actor),
          }),
        );
      return { store, save };
    };
    await operation(await open(), open, db);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('ordinary Save separates extension storage and survives restart with its submission receipt', async () => {
  await fixture(async ({ store, save }, open, db) => {
    const payload = create({ companyRole: 'Contractor' });
    const saved = await save(payload);
    assert.equal(saved.companyRole, 'Contractor');
    assert.equal(saved.enabled, false);
    assert.equal(Object.hasOwn(await store.sysPrincipals.getById(saved.id), 'companyRole'), false);
    assert.equal(store.extensionRecord('principals_panoptes', saved.id).companyRole, 'Contractor');
    assert.equal((await save(payload)).id, saved.id);
    const loaded = await db.load();
    assert.equal(loaded.recordSavingReceipts.get(payload.submissionId).recordId, saved.id);
    const restarted = await open();
    assert.equal((await restarted.save(payload)).id, saved.id);
    assert.equal(restarted.store.sysPrincipals.values().length, 1);
    await assert.rejects(
      restarted.save({ ...payload, record: { ...payload.record, name: 'Different' } }),
    );
  });
});

test('ordinary Save rejects stale revisions and permits explicit clearing of a nullable extension', async () => {
  await fixture(async ({ store, save }) => {
    const initial = await save(create({ companyRole: 'Contractor' }));
    const changed = await save(update(initial, { companyRole: null, enabled: true }));
    assert.equal(changed.companyRole, null);
    assert.equal(changed.enabled, true);
    assert.notEqual(changed.__recordRevision, initial.__recordRevision);
    await assert.rejects(save(update(initial, { enabled: false })));
    assert.equal((await store.sysPrincipals.getById(initial.id)).enabled, true);
    assert.equal(store.extensionRecord('principals_panoptes', initial.id).companyRole, null);
  });
});

test('ordinary Save rejects invalid or unavailable Fields and rolls back a failed final read authorization', async () => {
  await fixture(async ({ store, save }, _open, db) => {
    await assert.rejects(save(create({ companyRole: 'NotARole' })));
    await assert.rejects(save(create({ companyRole: 'Contractor' }), 'protocrm'));
    const payload = create({ companyRole: 'Contractor' });
    await assert.rejects(
      save(payload, 'panoptes', async () => {
        throw new Error('Rejected');
      }),
      /Rejected/,
    );
    assert.equal(store.sysPrincipals.values().length, 0);
    assert.equal(store.recordSavingReceipt(payload.submissionId), undefined);
    assert.equal((await db.load()).recordSavingReceipts.size, 0);
    assert.deepEqual(Object.keys((await db.load()).extensions), []);
  });
});

const png1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const png2 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+M8AAAICAQB7CYF4AAAAAElFTkSuQmCC';
const png3 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC';
const picture = (dataBase64) => ({ contentType: 'image/png', dataBase64 });
const bytes = (dataBase64) => Buffer.from(dataBase64, 'base64');
async function files(db) {
  const { readdir } = await import('node:fs/promises');
  return (
    await readdir(db.pictureRootDirectory(), { recursive: true, withFileTypes: true }).catch(
      (error) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      },
    )
  ).filter((item) => item.isFile()).length;
}

test('A4 scalar picture Create, exact replay, replacement, clear and rollback share one record transaction', async () => {
  await fixture(async ({ store, save }, open, db) => {
    const payload = create({ photo: picture(png1) });
    const initial = await save(payload);
    assert.deepEqual(
      await store.readPicture('sys-principals', initial.id, 'photo', initial.photo),
      bytes(png1),
    );
    assert.equal(await files(db), 1);
    assert.deepEqual((await (await open()).save(payload)).photo, initial.photo);
    assert.equal(await files(db), 1);
    const replacement = update(initial, { photo: picture(png2) });
    let reads = 0;
    await assert.rejects(
      save(replacement, 'panoptes', async () => {
        if (++reads > 1) throw new Error('Rejected after resource write');
      }),
      /Rejected after resource write/,
    );
    assert.equal(await files(db), 1);
    assert.deepEqual((await store.sysPrincipals.getById(initial.id)).photo, initial.photo);
    assert.equal(store.recordSavingReceipt(replacement.submissionId), undefined);
    const replaced = await save(replacement);
    assert.notEqual(replaced.photo.revision, initial.photo.revision);
    assert.equal(
      await store.readPicture('sys-principals', initial.id, 'photo', initial.photo),
      null,
    );
    assert.deepEqual(
      await store.readPicture('sys-principals', initial.id, 'photo', replaced.photo),
      bytes(png2),
    );
    assert.equal(await files(db), 1);
    const cleared = await save(update(replaced, { photo: null }));
    assert.equal(cleared.photo, null);
    assert.equal(await files(db), 0);
    await assert.rejects(
      save(create({ photo: picture(png1) }), 'panoptes', async () => {
        throw new Error('Rejected new record');
      }),
    );
    assert.equal(await files(db), 0);
    assert.equal(store.sysPrincipals.values().length, 1);
  });
});

test('A4 ordered pictures retain identity and bytes, reject foreign or duplicate identities, remove only superseded resources', async () => {
  const { sysBOApplicationsMetadata } = await import('@manatos/shared/modern');
  const { GenericSysBOService } = await import('../../dist/services/sysbo/generic-service.js');
  await fixture(async ({ store }, _open, db) => {
    const service = new GenericSysBOService(
      store,
      store.sysApplications,
      sysBOApplicationsMetadata,
    );
    const save = (payload) =>
      run('protocrm', () =>
        service.saveIndependentRecord(payload, actor, {
          authorizeRead: async () => {},
          persist: (current, values) => service.persistSavingBase(current, values, actor),
        }),
      );
    const initial = await save({
      ...create(),
      record: {
        name: 'Test application',
        fullName: 'Test application',
        pictures: [picture(png1), picture(png2)],
      },
    });
    const [first, second] = initial.pictures;
    assert.equal(await files(db), 2);
    await assert.rejects(save(update(initial, { pictures: [{ id: randomUUID() }] })));
    await assert.rejects(save(update(initial, { pictures: [{ id: first.id }, { id: first.id }] })));
    assert.equal(await files(db), 2);
    const reordered = await save(
      update(initial, { pictures: [{ id: second.id }, picture(png3), { id: first.id }] }),
    );
    assert.deepEqual(reordered.pictures[0], second);
    assert.deepEqual(reordered.pictures[2], first);
    assert.deepEqual(
      (await service.readPictureItem(initial.id, 'pictures', first.id)).bytes,
      bytes(png1),
    );
    assert.deepEqual(
      (await service.readPictureItem(initial.id, 'pictures', second.id)).bytes,
      bytes(png2),
    );
    assert.equal(await files(db), 3);
    const removed = await save(update(reordered, { pictures: [{ id: first.id }] }));
    assert.deepEqual(removed.pictures, [first]);
    assert.equal(await files(db), 1);
    const cleared = await save(update(removed, { pictures: [] }));
    assert.deepEqual(cleared.pictures, []);
    assert.equal(await files(db), 0);
  });
});

test('A4 protected operation requires trusted authority and saves verified credentials atomically without exposing plaintext', async () => {
  const { SysBOExtAuthProviderService } =
    await import('../../dist/services/sysbo/external-auth-provider-service.js');
  const { SecretsEncryptionService } =
    await import('../../dist/security/secrets-encryption-service.js');
  const { PROVIDER_CREDENTIAL_SAVING_OPERATION } = await import('@manatos/shared/modern');
  await fixture(async ({ store }) => {
    const encryption = new SecretsEncryptionService('test', Buffer.alloc(32, 1).toString('base64'));
    const service = new SysBOExtAuthProviderService(store, encryption);
    const save = (payload, trusted = true, read = async () => {}) =>
      run('protocrm', () =>
        service.saveIndependentRecord(payload, actor, {
          authorizeRead: read,
          persist: (current, values) =>
            service.persistSavingBase(
              current,
              values,
              actor,
              service.createProvider.bind(service),
              service.updateProvider.bind(service),
            ),
          ...(trusted
            ? {
                authorizeOperation: (key, operation) => {
                  assert.equal(key, service.metadata.key);
                  assert.equal(operation, PROVIDER_CREDENTIAL_SAVING_OPERATION);
                },
              }
            : {}),
        }),
      );
    const secret = ' opaque secret with spaces ';
    const operations = (input) => ({ [PROVIDER_CREDENTIAL_SAVING_OPERATION]: input });
    const replace = {
      action: 'replace',
      provider: 'google',
      clientId: 'test-client',
      clientSecret: secret,
      proofId: randomUUID(),
    };
    const payload = {
      ...create(),
      record: { provider: 'google', enabled: true },
      operations: operations(replace),
    };
    await assert.rejects(save(payload, false), { code: 'FORBIDDEN' });
    assert.equal(store.sysExtAuthProviders.values().length, 0);
    await assert.rejects(
      save(payload, true, async () => {
        throw new Error('Rejected after credential write');
      }),
      /Rejected after credential write/,
    );
    assert.equal(store.sysExtAuthProviders.values().length, 0);
    assert.equal(store.recordSavingReceipt(payload.submissionId), undefined);
    const saved = await save(payload);
    const stored = await store.sysExtAuthProviders.getById(saved.id);
    assert.equal(encryption.decrypt(stored.clientSecretEncrypted), secret);
    assert.equal(saved.credentialsVerified, true);
    assert.equal(saved.hasClientSecret, true);
    assert.equal(Object.hasOwn(saved, 'clientSecretEncrypted'), false);
    assert.equal(JSON.stringify(saved).includes(secret), false);
    assert.equal((await save(payload)).id, saved.id);
    const verify = {
      action: 'verify',
      provider: 'google',
      clientId: 'test-client',
      secretUpdatedAt: stored.secretUpdatedAt,
      proofId: randomUUID(),
    };
    await assert.rejects(
      save({
        ...update(saved, {}),
        operations: operations({ ...verify, secretUpdatedAt: 'old-version' }),
      }),
    );
    const verified = await save({ ...update(saved, {}), operations: operations(verify) });
    assert.equal(verified.credentialsVerified, true);
    assert.equal(
      (await store.sysExtAuthProviders.getById(saved.id)).clientSecretEncrypted,
      stored.clientSecretEncrypted,
    );
    await assert.rejects(save(update(verified, { clientId: 'cannot-bypass' })));
    await assert.rejects(save({ ...update(verified, {}), operations: { unknown: {} } }));
    const removed = await save({
      ...update(verified, {}),
      operations: operations({ action: 'remove' }),
    });
    assert.equal(removed.enabled, false);
    assert.equal(removed.hasClientSecret, false);
    assert.equal(removed.credentialsVerified, false);
    assert.equal((await store.sysExtAuthProviders.getById(saved.id)).clientSecretEncrypted, null);
    const unverified = await save({
      ...update(removed, { enabled: true }),
      operations: operations({
        action: 'store',
        provider: 'google',
        clientId: 'unverified',
        clientSecret: secret,
      }),
    });
    assert.equal(unverified.enabled, true);
    assert.equal(unverified.hasClientSecret, true);
    assert.equal(unverified.credentialsVerified, false);
    assert.equal(unverified.credentialsVerifiedAt, null);
    assert.equal(
      encryption.decrypt((await store.sysExtAuthProviders.getById(saved.id)).clientSecretEncrypted),
      secret,
    );
  });
});

test('A4a rejects falsely labelled or truncated pictures without writing records or resources', async () => {
  await fixture(async ({ store, save }, _open, db) => {
    for (const photo of [
      picture('AQID'),
      picture(bytes(png1).subarray(0, 32).toString('base64')),
      { contentType: 'image/jpeg', dataBase64: png1 },
    ]) {
      const payload = create({ photo });
      await assert.rejects(save(payload), { code: 'VALIDATION_ERROR' });
      assert.equal(store.recordSavingReceipt(payload.submissionId), undefined);
      assert.equal(store.sysPrincipals.values().length, 0);
      assert.equal(await files(db), 0);
    }
  });
});

test('A4a accepts each supported real image encoding and rejects mismatched declarations', async () => {
  await fixture(async ({ store, save }, _open, db) => {
    const valid = [
      picture(png1),
      {
        contentType: 'image/jpeg',
        dataBase64:
          '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJQCkKf/2Q==',
      },
      {
        contentType: 'image/gif',
        dataBase64: 'R0lGODdhAgACAIEAACKRyAAAAAAAAAAAACwAAAAAAgACAAAIBgABCAQQEAA7',
      },
      {
        contentType: 'image/webp',
        dataBase64:
          'UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoCAAIAAUAmJaACdLoB+AADsAD+4Ll/84ljqd3dn/9ZX8yv5lf8PAAA',
      },
    ];
    let saved = await save(create());
    for (const photo of valid) {
      saved = await save(update(saved, { photo }));
      assert.equal(saved.photo.contentType, photo.contentType);
      assert.deepEqual(
        await store.readPicture('sys-principals', saved.id, 'photo', saved.photo),
        bytes(photo.dataBase64),
      );
      assert.equal(await files(db), 1);
      const mismatched = {
        ...photo,
        contentType: photo.contentType === 'image/png' ? 'image/gif' : 'image/png',
      };
      await assert.rejects(save(update(saved, { photo: mismatched })), {
        code: 'VALIDATION_ERROR',
      });
      assert.equal(await files(db), 1);
    }
  });
});

test('A4a.2 legacy picture writes share the resource journal', async () => {
  const { sysBOApplicationsMetadata } = await import('@manatos/shared/modern');
  const { GenericSysBOService } = await import('../../dist/services/sysbo/generic-service.js');
  await fixture(async ({ store, save }, _open, db) => {
    const principal = await save(create({ photo: picture(png1) }));
    const service = new SysBOPrincipalService(store);
    const previous = principal.photo;
    const originalWrite = store.writePicture.bind(store);
    store.writePicture = async (...args) => {
      await originalWrite(...args);
      throw new Error('Failure after partial physical write');
    };
    try {
      await assert.rejects(
        service.writePicture(principal.id, 'photo', 'image/png', bytes(png2), actor),
        /partial physical write/,
      );
      assert.equal(await files(db), 1);
      await assert.rejects(
        store.executeJournaledTransaction(actor.userId, () =>
          service.writePicture(principal.id, 'photo', 'image/png', bytes(png2), actor),
        ),
        /partial physical write/,
      );
      assert.equal(await files(db), 1);
      assert.deepEqual((await service.get(principal.id)).photo, previous);
    } finally {
      store.writePicture = originalWrite;
    }
    const originalDelete = store.deletePicture.bind(store);
    store.deletePicture = async () => {
      throw new Error('Superseded resource cleanup failed');
    };
    try {
      await assert.rejects(
        service.writePicture(principal.id, 'photo', 'image/png', bytes(png2), actor),
        /cleanup failed/,
      );
      const current = (await service.get(principal.id)).photo;
      assert.notEqual(current.revision, previous.revision);
      assert.deepEqual(
        await store.readPicture('sys-principals', principal.id, 'photo', current),
        bytes(png2),
      );
    } finally {
      store.deletePicture = originalDelete;
    }
    const applications = new GenericSysBOService(
      store,
      store.sysApplications,
      sysBOApplicationsMetadata,
    );
    const app = await applications.create({ name: 'Legacy', fullName: 'Legacy' }, actor);
    const initial = await applications.replacePictureItems(
      app.id,
      'pictures',
      [{ contentType: 'image/png', bytes: bytes(png1) }],
      actor,
    );
    const retained = initial.pictures[0];
    await assert.rejects(
      store.executeJournaledTransaction(actor.userId, async () => {
        await applications.replacePictureItems(
          app.id,
          'pictures',
          [{ contentType: 'image/png', bytes: bytes(png2) }],
          actor,
        );
        throw new Error('Rollback');
      }),
      /Rollback/,
    );
    assert.deepEqual((await applications.get(app.id)).pictures, [retained]);
    const committed = await store.executeJournaledTransaction(actor.userId, () =>
      applications.replacePictureItems(
        app.id,
        'pictures',
        [{ contentType: 'image/png', bytes: bytes(png2) }],
        actor,
      ),
    );
    assert.equal(
      await store.readPictureItem('sys-applications', app.id, 'pictures', retained),
      null,
    );
    assert.deepEqual(
      await store.readPictureItem('sys-applications', app.id, 'pictures', committed.pictures[0]),
      bytes(png2),
    );
    await assert.rejects(
      store.executeJournaledTransaction(actor.userId, async () => {
        await applications.delete(app.id, actor);
        throw new Error('Rollback deletion');
      }),
      /Rollback deletion/,
    );
    assert.deepEqual((await applications.get(app.id)).pictures, committed.pictures);
    assert.deepEqual(
      await store.readPictureItem('sys-applications', app.id, 'pictures', committed.pictures[0]),
      bytes(png2),
    );
    await store.executeJournaledTransaction(actor.userId, () => applications.delete(app.id, actor));
    assert.equal(await applications.get(app.id), null);
    assert.equal(
      await store.readPictureItem('sys-applications', app.id, 'pictures', committed.pictures[0]),
      null,
    );
  });
});

test('A4a.3 resource/extension-only and unchanged ordinary inputs avoid redundant base writes', async () => {
  await fixture(async ({ store, save }) => {
    const initial = await save(create({ companyRole: 'Contractor' }));
    let writes = 0;
    const originalUpdate = store.sysPrincipals.update.bind(store.sysPrincipals);
    store.sysPrincipals.update = async (...args) => {
      writes++;
      return originalUpdate(...args);
    };
    const extension = await save(update(initial, { companyRole: 'GuardSupplier' }));
    assert.equal(extension.companyRole, 'GuardSupplier');
    assert.equal(writes, 0);
    const unchanged = await save(update(extension, { enabled: false }));
    assert.equal(writes, 0);
    assert.equal(unchanged.__recordRevision, extension.__recordRevision);
    const pictured = await save(update(unchanged, { photo: picture(png1) }));
    assert.equal(writes, 1, 'Only the actual descriptor write is necessary.');
    assert.ok(pictured.photo);
    const edited = await save(update(pictured, { enabled: true }));
    assert.equal(writes, 2);
    assert.equal(edited.enabled, true);
  });
});

test('A4b.3 prepared provider Create preserves trusted defaults without rerunning legacy defaults', async () => {
  const { SysBOExtAuthProviderService } =
    await import('../../dist/services/sysbo/external-auth-provider-service.js');
  const { SecretsEncryptionService } =
    await import('../../dist/security/secrets-encryption-service.js');
  await fixture(async ({ store }) => {
    const encryption = new SecretsEncryptionService('test', Buffer.alloc(32, 1).toString('base64'));
    const service = new SysBOExtAuthProviderService(store, encryption);
    const original = service.applyCreateDefaults.bind(service);
    service.applyCreateDefaults = () => assert.fail('Unexpected second default evaluation');
    const payload = { ...create(), record: { provider: 'google' } };
    const saved = await run('protocrm', () =>
      service.saveIndependentRecord(payload, actor, {
        authorizeRead: async () => {},
        persist: (current, values) =>
          service.persistSavingBase(
            current,
            values,
            actor,
            service.createProvider.bind(service),
            service.updateProvider.bind(service),
          ),
      }),
    );
    assert.equal(saved.enabled, true);
    assert.equal(saved.provider, 'google');
    assert.equal(typeof saved.callbackPath, 'string');
    assert.ok(saved.callbackPath.length > 0);
    assert.equal(saved.credentialsVerified, false);
    service.applyCreateDefaults = original;
  });
});

test('A4d.3 immediate Save confirmation reuses its final projected record', async () => {
  await fixture(async ({ store }) => {
    const service = new SysBOPrincipalService(store);
    const get = service.get.bind(service);
    let reads = 0;
    service.get = async (id) => {
      reads++;
      return get(id);
    };
    const save = (payload) =>
      run('panoptes', () =>
        service.saveIndependentRecord(payload, actor, { authorizeRead: async () => {} }),
      );
    const saved = await save(create({ companyRole: 'Contractor' }));
    assert.equal(reads, 1);
    reads = 0;
    const changed = await save(update(saved, { companyRole: 'EndCustomer' }));
    assert.equal(changed.companyRole, 'EndCustomer');
    assert.equal(reads, 2);
  });
});

test('A5b resolving an absent receipt durably closes the identity against delayed writes', async () => {
  await fixture(async ({ store, save }, open) => {
    const payload = create();
    const recovery = { submissionId: payload.submissionId, recover: true };
    await assert.rejects(save({ ...recovery, record: {} }));
    assert.equal(store.recordSavingReceipt(payload.submissionId), undefined);
    await assert.rejects(save(recovery), { code: 'RECORD_SAVE_NOT_COMMITTED' });
    assert.deepEqual(Object.keys(store.recordSavingReceipt(payload.submissionId)).sort(), [
      'cancelled',
      'scope',
    ]);
    await assert.rejects(save(payload), { code: 'RECORD_SAVE_NOT_COMMITTED' });
    const restarted = await open();
    await assert.rejects(restarted.save(payload), { code: 'RECORD_SAVE_NOT_COMMITTED' });
    await assert.rejects(restarted.save(recovery), { code: 'RECORD_SAVE_NOT_COMMITTED' });
    assert.equal(restarted.store.sysPrincipals.values().length, 0);
    const saved = await restarted.save({ ...payload, submissionId: randomUUID() });
    assert.ok(saved.id);
    assert.equal(restarted.store.sysPrincipals.values().length, 1);
  });
});

test('A5b receipt recovery is scoped, authorized, and distinguishes later record changes', async () => {
  const { ForbiddenAppError } = await import('@manatos/shared/modern');
  await fixture(async ({ store, save }, open) => {
    const payload = create();
    const saved = await save(payload);
    const recovery = { submissionId: payload.submissionId, recover: true };
    assert.deepEqual(await save(recovery), saved);
    await assert.rejects(save(recovery, 'protocrm'), { code: 'RECORD_SAVE_OUTCOME_UNRESOLVED' });
    await assert.rejects(
      save(recovery, 'panoptes', async () => {
        throw new ForbiddenAppError();
      }),
      { code: 'RECORD_SAVE_COMMITTED_UNAVAILABLE' },
    );
    const changed = await save(update(saved, { name: 'Later change' }));
    const restarted = await open();
    assert.deepEqual(await restarted.save(recovery), {
      ...changed,
      __recordSavingReplayChanged: true,
    });
    assert.deepEqual(await restarted.save(payload), {
      ...changed,
      __recordSavingReplayChanged: true,
    });
    assert.equal(store.sysPrincipals.values().length, 1);
  });
});

test('A5b competing write and receipt resolution cannot both close and commit the same identity', async () => {
  await fixture(async ({ store, save }, open) => {
    for (const recoveryFirst of [true, false]) {
      const payload = create({ name: `Race ${recoveryFirst}` });
      const recover = () => save({ submissionId: payload.submissionId, recover: true });
      const write = () => save(payload);
      const [first, second] = await Promise.allSettled(
        recoveryFirst ? [recover(), write()] : [write(), recover()],
      );
      const receipt = store.recordSavingReceipt(payload.submissionId);
      assert.ok(receipt);
      if (receipt.cancelled) {
        assert.equal(first.status, 'rejected');
        assert.equal(second.status, 'rejected');
        assert.equal(first.reason.code, 'RECORD_SAVE_NOT_COMMITTED');
        assert.equal(second.reason.code, 'RECORD_SAVE_NOT_COMMITTED');
      } else {
        assert.equal(first.status, 'fulfilled');
        assert.equal(second.status, 'fulfilled');
        assert.equal(first.value.id, second.value.id);
        assert.equal(first.value.id, receipt.recordId);
      }
      assert.equal(
        (await open()).store.recordSavingReceipt(payload.submissionId).cancelled,
        receipt.cancelled,
      );
    }
  });
});

test('role changes revoke all affected sessions at the real transaction boundary only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'committed-role-'));
  const actor = { source: 'system', userName: 'Test' };
  const userIds = [];
  try {
    const store = new InMemoryDataStore(new JsonFilePersistence(join(dir, 'database.json')));
    await store.initialize();
    const users = new SysBOUserService(store);
    const create = (name) =>
      store.executeTransaction(() =>
        store.sysUsers.create(
          {
            name,
            email: `${name}@example.test`,
            role: SysBOUserRole.Admin,
            enabled: true,
            emailVerified: true,
            passwordHash: null,
            passwordChangedAt: null,
          },
          actor,
        ),
      );
    const target = await create('target');
    const other = await create('other');
    userIds.push(target.id, other.id);
    const token = (user) => users.issueSession(user, 10, {}, 'password').token;
    const a = token(target);
    const b = token(target);
    const unrelated = token(other);
    const updateRole = (role) => store.sysUsers.update(target.id, { role }, actor);
    await store.executeTransaction(() => updateRole(SysBOUserRole.Admin));
    await assert.rejects(
      store.executeTransaction(async () => {
        await updateRole(SysBOUserRole.User);
        assert.equal(store.committedUser(target.id).role, SysBOUserRole.Admin);
        assert.ok(accessTokenStore.validate(a));
        throw new Error('Abort role edit');
      }),
      /Abort role edit/,
    );
    assert.ok(accessTokenStore.validate(a));
    const owner = 'test-owner';
    const stage = async (id, role) => {
      store.acquireExplicitTransactionOperation(id, owner);
      try {
        await store.runInExplicitTransaction(id, owner, () =>
          store.executeTransaction(() => updateRole(role)),
        );
      } finally {
        store.releaseExplicitTransactionOperation(id, owner);
      }
    };
    const aborted = await store.beginTransaction(owner);
    await stage(aborted, SysBOUserRole.User);
    assert.equal(store.committedUser(target.id).role, SysBOUserRole.Admin);
    assert.equal((await store.sysUsers.getById(target.id)).role, SysBOUserRole.Admin);
    const staged = await store.runInExplicitTransaction(aborted, owner, () =>
      store.sysUsers.getById(target.id),
    );
    assert.equal(staged.role, SysBOUserRole.User);
    assert.throws(() => token(staged));
    assert.ok(accessTokenStore.validate(b));
    assert.deepEqual((await store.rollbackTransaction(aborted, owner)).failures, []);
    assert.ok(accessTokenStore.validate(b));
    const noNetChange = await store.beginTransaction(owner);
    await stage(noNetChange, SysBOUserRole.Superuser);
    await stage(noNetChange, SysBOUserRole.Admin);
    assert.deepEqual((await store.commitTransaction(noNetChange, owner)).failures, []);
    const committed = await store.beginTransaction(owner);
    await stage(committed, SysBOUserRole.User);
    assert.equal(store.committedUser(target.id).role, SysBOUserRole.Admin);
    const pending = token(store.committedUser(target.id));
    assert.deepEqual((await store.commitTransaction(committed, owner)).failures, []);
    assert.equal(store.committedUser(target.id).role, SysBOUserRole.User);
    for (const old of [a, b, pending]) assert.equal(accessTokenStore.validate(old), null);
    assert.ok(accessTokenStore.validate(unrelated));
    const current = token(store.committedUser(target.id));
    assert.equal(accessTokenStore.validate(current).role, SysBOUserRole.User);
    assert.throws(() => token(target), 'old role cannot issue a new session');
    await store.executeJournaledTransaction(owner, () => updateRole(SysBOUserRole.Admin));
    assert.equal(accessTokenStore.validate(current), null);
    assert.equal(accessTokenStore.validate(a), null, 'restoring the role must not revive a token');
    const restored = token(store.committedUser(target.id));
    await store.executeTransaction(() => updateRole(SysBOUserRole.Superuser));
    assert.equal(accessTokenStore.validate(restored), null);
    assert.ok(accessTokenStore.validate(unrelated));
  } finally {
    for (const id of userIds) accessTokenStore.revokeAllForUser(id);
    await rm(dir, { recursive: true, force: true });
  }
});

test('R4 session authority is immutable until commit, including identity and platform changes', async () => {
  await fixture(async ({ store }) => {
    const users = new SysBOUserService(store);
    const createUser = (name) =>
      store.executeTransaction(() =>
        store.sysUsers.create(
          {
            name,
            email: name + '@example.test',
            role: SysBOUserRole.User,
            enabled: true,
            emailVerified: true,
            passwordHash: 'test-hash',
            passwordChangedAt: null,
          },
          actor,
        ),
      );
    const original = await createUser('session-target');
    const other = await createUser('session-other');
    const issue = (user) => users.issueSession(user, 10, {}, 'password');
    const issueCurrent = () => issue(store.committedUser(original.id));
    const update = (changes) => store.sysUsers.update(original.id, changes, actor);
    // platformId is an immutable technical Field for ordinary CRUD; simulate a
    // trusted assignment in the same canonical storage transaction boundary.
    const assignPlatform = (platformId) => {
      const rows = store.collectionForObjectKey('sys-users');
      rows.set(original.id, { ...rows.get(original.id), platformId });
    };
    const unrelated = issue(other);
    try {
      const first = issueCurrent();
      const second = issueCurrent();
      assert.deepEqual(Object.keys(first.permissions.platforms), [
        'common',
        'protocrm',
        'panoptes',
      ]);
      assert.strictEqual(accessTokenStore.validate(first.token).permissions, first.permissions);
      await store.executeTransaction(() => update({ description: 'Non-authority edit' }));
      assert.ok(accessTokenStore.validate(first.token));
      await assert.rejects(
        store.executeTransaction(async () => {
          assignPlatform('panoptes');
          await update({ name: 'Pending Name', enabled: false });
          assert.ok(accessTokenStore.validate(first.token));
          const pending = await store.sysUsers.getById(original.id);
          assert.throws(() => issue(pending));
          assert.equal(store.committedUser(original.id).name, original.name);
          throw new Error('Rollback authority changes');
        }),
        /Rollback authority changes/,
      );
      assert.ok(accessTokenStore.validate(first.token));
      await store.executeTransaction(async () => assignPlatform('panoptes'));
      for (const token of [first.token, second.token])
        assert.equal(accessTokenStore.validate(token), null);
      assert.throws(() => issue(original));
      const assigned = issueCurrent();
      assert.deepEqual(Object.keys(assigned.permissions.platforms), ['common', 'panoptes']);
      // A cached collection grant must never turn record-level scope into an
      // unconditional grant, nor require a session rebuild on relationship edits.
      const authorization = new AuthorizationService(store);
      const subject = accessTokenStore.validate(assigned.token);
      const assertOrganizationScope = async (expected) => {
        const user = store.committedUser(original.id);
        const rows = await authorization.userPlatformPermissions(subject, user.id);
        assert.deepEqual(
          rows.map((row) => row.id),
          ['common', 'panoptes'],
        );
        assert.ok(rows.every((row) => row.principalsAndLicenses === expected));
        assert.strictEqual(
          accessTokenStore.validate(assigned.token).permissions,
          assigned.permissions,
        );
      };
      await assertOrganizationScope('scoped');
      const principal = await store.executeTransaction(() =>
        store.sysPrincipals.create(
          { name: 'Session organization', principalType: 'Company', enabled: true },
          actor,
        ),
      );
      assert.equal(await authorization.can('read', subject, 'sys-principals', principal), false);
      const person = await store.executeTransaction(() =>
        store.sysPrincipals.create(
          {
            name: 'Session person',
            principalType: 'Person',
            rootId: principal.id,
            userId: original.id,
            enabled: true,
          },
          actor,
        ),
      );
      assert.equal(await authorization.can('read', subject, 'sys-principals', principal), true);
      await assertOrganizationScope('scoped');
      await store.executeTransaction(() =>
        store.sysPrincipals.update(person.id, { userId: null }, actor),
      );
      assert.equal(await authorization.can('read', subject, 'sys-principals', principal), false);
      await assertOrganizationScope('scoped');
      const oldName = store.committedUser(original.id);
      await store.executeTransaction(() => update({ name: 'Changed Name' }));
      assert.equal(accessTokenStore.validate(assigned.token), null);
      assert.throws(() => issue(oldName));
      const renamed = issueCurrent();
      await store.executeTransaction(() => update({ email: 'changed@example.test' }));
      assert.equal(accessTokenStore.validate(renamed.token), null);
      const changedEmail = issueCurrent();
      await store.executeTransaction(() => update({ emailVerified: false }));
      assert.equal(accessTokenStore.validate(changedEmail.token), null);
      assert.throws(issueCurrent);
      await store.executeTransaction(() => update({ emailVerified: true }));
      const verified = issueCurrent();
      const oldPassword = store.committedUser(original.id);
      await store.executeTransaction(() => update({ passwordHash: 'new-hash' }));
      assert.throws(() => issue(oldPassword), 'stale password verification cannot issue a token');
      assert.ok(
        accessTokenStore.validate(verified.token),
        'existing password-change policy is retained',
      );
      await store.executeTransaction(() => update({ enabled: false }));
      assert.equal(accessTokenStore.validate(verified.token), null);
      assert.throws(issueCurrent);
      await store.executeTransaction(() => update({ enabled: true }));
      const restored = issueCurrent();
      await store.executeTransaction(() => store.sysUsers.delete(original.id, actor));
      assert.equal(accessTokenStore.validate(restored.token), null);
      assert.equal(store.committedUser(original.id), null);
      assert.ok(accessTokenStore.validate(unrelated.token));
    } finally {
      accessTokenStore.revokeAllForUser(original.id);
      accessTokenStore.revokeAllForUser(other.id);
    }
  });
});

test('R5 recovery password mutation rechecks the account after hashing, inside its write transaction', async () => {
  await fixture(async ({ store }) => {
    const users = new SysBOUserService(store);
    const password = 'Test-Password1!';
    const recoveryEmail = 'recovery@example.test';
    const target = await store.executeTransaction(() =>
      store.sysUsers.create(
        {
          name: 'Recovery User',
          email: recoveryEmail,
          role: SysBOUserRole.User,
          enabled: true,
          emailVerified: true,
          passwordHash: null,
          passwordChangedAt: null,
        },
        actor,
      ),
    );
    // Control the async hashing boundary; actual password hashing is not under test here.
    let releaseHash;
    let hashingStarted;
    const started = new Promise((resolve) => (hashingStarted = resolve));
    const release = new Promise((resolve) => (releaseHash = resolve));
    users.hashPassword = async () => {
      hashingStarted();
      await release;
      return 'test-hash';
    };
    const pending = users.setPassword(target.id, password, actor, {
      passwordHash: target.passwordHash,
      recoveryEmail,
    });
    await started;
    await store.executeTransaction(() =>
      store.sysUsers.update(target.id, { email: 'changed@example.test' }, actor),
    );
    releaseHash();
    await assert.rejects(pending, { code: 'INVALID_CREDENTIALS' });
    const current = await store.sysUsers.getById(target.id);
    assert.equal(current.email, 'changed@example.test');
    assert.equal(current.passwordHash, null);
    const saved = await users.setPassword(target.id, password, actor, {
      passwordHash: current.passwordHash,
      recoveryEmail: current.email,
    });
    assert.equal(saved.passwordHash, 'test-hash');
    assert.equal((await store.sysUsers.getById(target.id)).passwordHash, 'test-hash');
  });
});

test('Common ordinary Save persists null creation origin and preserves it across platform edits', async () => {
  await fixture(async ({ store, save }, open, db) => {
    const payload = create();
    const saved = await save(payload, null);
    assert.equal(saved.platformId, null);
    assert.equal((await store.sysPrincipals.getById(saved.id)).platformId, null);
    assert.equal(Object.hasOwn(saved, 'companyRole'), false);
    assert.equal((await save(payload, null)).id, saved.id);
    await assert.rejects(save(create({ companyRole: 'Contractor' }), null));
    const panoptes = await run('panoptes', async () => {
      const service = new SysBOPrincipalService(store);
      const current = await service.get(saved.id);
      assert.equal(current.createdById, actor.userId);
      const record = sanitize(current, service.metadata);
      assert.equal(Object.hasOwn(record, 'createdById'), false);
      return { ...record, __recordRevision: service.savingRevision(record) };
    });
    const changed = await save(update(panoptes, { companyRole: 'Contractor' }), 'panoptes');
    assert.equal(changed.platformId, null);
    assert.equal((await (await open()).store.sysPrincipals.getById(saved.id)).platformId, null);
    assert.equal(
      (await db.load()).recordSavingReceipts.get(payload.submissionId).recordId,
      saved.id,
    );
  });
});

test('Account inverse Reference is restored from committed rows only', async () => {
  await fixture(async ({ store }) => {
    const users = new SysBOUserService(store);
    const user = await store.executeTransaction(() =>
      store.sysUsers.create(
        {
          name: 'account-inverse',
          email: 'account-inverse@example.test',
          role: SysBOUserRole.User,
          enabled: true,
          emailVerified: true,
          passwordHash: 'test-hash',
        },
        actor,
      ),
    );
    const principal = await store.executeTransaction(() =>
      store.sysPrincipals.create(
        {
          name: 'Account Person',
          principalType: 'Person',
          enabled: true,
          userId: null,
        },
        actor,
      ),
    );
    const read = () => run(null, () => users.getCommittedUser(user.id));
    const lightweight = () => run(null, () => users.getCommittedUser(user.id, false));
    const link = (userId) => store.sysPrincipals.update(principal.id, { userId }, actor);
    assert.equal((await read()).principalId, null);
    assert.equal((await lightweight()).principalId ?? null, null);
    await store.executeTransaction(async () => {
      await link(user.id);
      assert.equal((await read()).principalId, null, 'implicit uncommitted link is invisible');
    });
    assert.equal((await read()).principalId, principal.id);
    assert.equal(
      (await lightweight()).principalId ?? null,
      null,
      'verification skips inverse lookup',
    );
    await assert.rejects(
      store.executeTransaction(async () => {
        await link(null);
        assert.equal(
          (await read()).principalId,
          principal.id,
          'implicit uncommitted unlink is invisible',
        );
        throw new Error('rollback');
      }),
      /rollback/,
    );
    assert.equal((await read()).principalId, principal.id);
    const owner = randomUUID();
    const transaction = await store.beginTransaction(owner);
    await store.runInExplicitTransaction(transaction, owner, () =>
      store.executeTransaction(() => link(null)),
    );
    assert.equal(
      (await read()).principalId,
      principal.id,
      'explicit uncommitted unlink is invisible',
    );
    assert.deepEqual((await store.rollbackTransaction(transaction, owner)).failures, []);
    assert.equal((await read()).principalId, principal.id);
    const commit = await store.beginTransaction(owner);
    await store.runInExplicitTransaction(commit, owner, () =>
      store.executeTransaction(() => link(null)),
    );
    assert.equal((await read()).principalId, principal.id);
    assert.deepEqual((await store.commitTransaction(commit, owner)).failures, []);
    assert.equal((await read()).principalId, null);
  });
});

test('organizational authorization uses committed relationships and one lookup per list', async () => {
  await fixture(async ({ store }) => {
    const user = await store.executeTransaction(() =>
      store.sysUsers.create(
        {
          name: 'Scoped',
          email: 'scoped-list@example.test',
          role: SysBOUserRole.User,
          enabled: true,
        },
        actor,
      ),
    );
    const subject = { userId: user.id, userName: user.name, role: user.role };
    const auth = new AuthorizationService(store);
    const principal = (name, values = {}) =>
      store.executeTransaction(() =>
        store.sysPrincipals.create(
          { name, enabled: true, principalType: 'Company', ...values },
          actor,
        ),
      );
    const own = await principal('Own company');
    const other = await principal('Other company');
    const person = await principal('Linked person', {
      principalType: 'Person',
      rootId: own.id,
      parentId: own.id,
      userId: subject.userId,
    });
    const license = await store.executeTransaction(() =>
      store.sysLicenses.create(
        {
          name: 'Owned license',
          principalId: own.id,
          licensedPlatformId: 'protocrm',
          status: 'Active',
          quantity: 1,
          enabled: true,
        },
        actor,
      ),
    );
    const otherLicense = await store.executeTransaction(() =>
      store.sysLicenses.create(
        {
          name: 'Other license',
          principalId: other.id,
          licensedPlatformId: 'protocrm',
          status: 'Active',
          quantity: 1,
          enabled: true,
        },
        actor,
      ),
    );
    const read = (key, record) => auth.can('read', subject, key, record);
    assert.equal(await read('sys-principals', own), true);
    assert.equal(await read('sys-principals', other), false);
    assert.equal(await read('sys-licenses', license), true);
    assert.equal(await read('sys-licenses', otherLicense), false);
    const cachedSubject = { ...subject, permissions: auth.sessionPermissions(subject) };
    let lookups = 0;
    const original = store.committedAuthorizationRows.bind(store);
    store.committedAuthorizationRows = (key) => {
      if (key === 'sys-principals') lookups++;
      return original(key);
    };
    let resolutions = 0;
    const allowed = AuthorizationService.allowedPlatformIds;
    AuthorizationService.allowedPlatformIds = function (current) {
      resolutions++;
      return allowed.call(this, current);
    };
    try {
      const rows = Array.from({ length: 100 }, (_, i) => (i % 2 ? own : other));
      assert.deepEqual(
        await auth.filterListItems(cachedSubject, 'sys-principals', rows),
        rows.filter((item) => item === own),
      );
      assert.equal(lookups, 1);
      assert.equal(resolutions, 1);
      lookups = 0;
      resolutions = 0;
      const relatedRead = auth.readPredicate(cachedSubject, 'sys-principals');
      assert.deepEqual(
        rows.filter(relatedRead),
        rows.filter((item) => item === own),
      );
      assert.equal(lookups, 1);
      assert.equal(resolutions, 1);
      lookups = 0;
      resolutions = 0;
      assert.deepEqual(
        await auth.filterListItems(cachedSubject, 'sys-licenses', [license, otherLicense, license]),
        [license, license],
      );
      assert.equal(lookups, 1);
      assert.equal(resolutions, 1);
    } finally {
      AuthorizationService.allowedPlatformIds = allowed;
    }
    await assert.rejects(
      store.executeTransaction(async () => {
        await store.sysPrincipals.update(
          person.id,
          { rootId: other.id, parentId: other.id },
          actor,
        );
        assert.equal(
          await read('sys-principals', other),
          false,
          'uncommitted organizational move cannot grant access',
        );
        assert.equal(await read('sys-principals', own), true);
        await store.sysLicenses.update(otherLicense.id, { principalId: own.id }, actor);
        assert.equal(
          await read('sys-licenses', await store.sysLicenses.getById(otherLicense.id)),
          false,
          'uncommitted target relationship cannot grant access',
        );
        await store.sysLicenses.update(license.id, { principalId: other.id }, actor);
        const live = await store.sysLicenses.getById(license.id);
        assert.equal(
          await read('sys-licenses', live),
          true,
          'uncommitted license link cannot change scope',
        );
        throw new Error('rollback');
      }),
      /rollback/,
    );
    assert.equal(await read('sys-principals', own), true);
    const owner = randomUUID();
    const tx = await store.beginTransaction(owner);
    await store.runInExplicitTransaction(tx, owner, () =>
      store.executeTransaction(async () => {
        await store.sysPrincipals.update(
          person.id,
          { rootId: other.id, parentId: other.id },
          actor,
        );
      }),
    );
    assert.equal(await read('sys-principals', own), true);
    assert.equal(await read('sys-principals', other), false);
    assert.deepEqual((await store.commitTransaction(tx, owner)).failures, []);
    assert.equal(await read('sys-principals', own), false);
    assert.equal(await read('sys-principals', other), true);
    assert.equal(await read('sys-licenses', license), false);
    await store.executeTransaction(() =>
      store.sysLicenses.update(license.id, { principalId: other.id }, actor),
    );
    assert.equal(
      await read('sys-licenses', license),
      true,
      'committed license link is observed even if caller record is stale',
    );
  });
});

test('Authentication response and permission summary use committed User Fields and authority', async () => {
  await fixture(async ({ store }) => {
    const users = new SysBOUserService(store);
    const authorization = new AuthorizationService(store);
    const user = await store.executeTransaction(() =>
      store.sysUsers.create(
        {
          name: 'Committed user',
          email: 'committed@example.test',
          role: SysBOUserRole.User,
          enabled: true,
          emailVerified: true,
          passwordHash: 'secret-hash',
          description: 'Committed description',
        },
        actor,
      ),
    );
    const inspector = { userId: 'admin', userName: 'Admin', role: SysBOUserRole.Admin };
    const assertCommitted = async (description, administration) => {
      const lookup = await users.lookupByIdentity('committed@example.test');
      assert.equal(lookup.description, description);
      const rows = await authorization.userPlatformPermissions(inspector, user.id);
      assert.equal(rows.length, 3);
      assert.ok(rows.every((row) => row.administration === administration));
    };
    const verifySessionResponse = (source, description) => {
      const issued = users.issueSession(source, 10, {}, 'password');
      assert.equal(issued.user.description, description);
      assert.equal(issued.user.role, issued.permissions.userRole);
      assert.strictEqual(issued.user.permissions, issued.permissions);
      assert.equal(Object.hasOwn(issued.user, 'passwordHash'), false);
    };
    try {
      await assert.rejects(
        store.executeTransaction(async () => {
          const live = await store.sysUsers.update(user.id, { description: 'Pending' }, actor);
          assert.equal(live.description, 'Pending');
          verifySessionResponse(live, 'Committed description');
          await store.sysUsers.update(user.id, { role: SysBOUserRole.Admin }, actor);
          await assertCommitted('Committed description', 'none');
          throw new Error('rollback');
        }),
        /rollback/,
      );
      await assertCommitted('Committed description', 'none');
      const owner = randomUUID();
      const tx = await store.beginTransaction(owner);
      await store.runInExplicitTransaction(tx, owner, () =>
        store.executeTransaction(async () => {
          const live = await store.sysUsers.update(
            user.id,
            { description: 'New description' },
            actor,
          );
          verifySessionResponse(live, 'Committed description');
          await store.sysUsers.update(user.id, { role: SysBOUserRole.Admin }, actor);
        }),
      );
      await assertCommitted('Committed description', 'none');
      assert.deepEqual((await store.commitTransaction(tx, owner)).failures, []);
      await assertCommitted('New description', 'full');
      verifySessionResponse(store.committedUser(user.id), 'New description');
    } finally {
      accessTokenStore.revokeAllForUser(user.id);
    }
  });
});

test('email-bound password setup verifies the current delivery address and preserves provenance atomically', async () => {
  await fixture(async ({ store }) => {
    const users = new SysBOUserService(store);
    const password = 'Test-Password1!';
    const email = 'setup@example.test';
    const account = await store.executeTransaction(() =>
      store.sysUsers.create(
        {
          name: 'Setup User',
          email,
          role: SysBOUserRole.User,
          enabled: true,
          emailVerified: false,
          emailVerifiedAt: null,
          emailVerificationSource: null,
          passwordHash: null,
          passwordChangedAt: null,
        },
        actor,
      ),
    );
    users.hashPassword = async () => 'test-hash';
    // Trusted ordinary password setup without email-token proof must not verify an address.
    const ordinary = await users.setPassword(account.id, password, actor);
    assert.equal(ordinary.emailVerified, false);
    assert.equal(ordinary.emailVerifiedAt, null);
    assert.equal(ordinary.emailVerificationSource, null);
    const changed = await users.setPassword(account.id, password, actor, {
      passwordHash: 'test-hash',
      recoveryEmail: email,
    });
    assert.equal(changed.emailVerified, true);
    assert.equal(changed.emailVerifiedAt, changed.passwordChangedAt);
    assert.equal(changed.emailVerificationSource, 'internal');
    assert.equal((await store.sysUsers.getById(account.id)).emailVerified, true);
    const providerDate = '2025-01-01T00:00:00.000Z';
    await store.executeTransaction(() =>
      store.sysUsers.update(
        account.id,
        { emailVerified: true, emailVerifiedAt: providerDate, emailVerificationSource: 'google' },
        actor,
      ),
    );
    const verified = await users.setPassword(account.id, password, actor, {
      passwordHash: 'test-hash',
      recoveryEmail: email,
    });
    assert.equal(verified.emailVerifiedAt, providerDate);
    assert.equal(verified.emailVerificationSource, 'google');
    await store.executeTransaction(() =>
      store.sysUsers.update(
        account.id,
        { emailVerified: false, emailVerifiedAt: null, emailVerificationSource: null },
        actor,
      ),
    );
    const before = await store.sysUsers.getById(account.id);
    const update = users.update.bind(users);
    users.update = async (...args) => {
      await update(...args);
      throw new Error('abort account write');
    };
    await assert.rejects(
      users.setPassword(account.id, password, actor, {
        passwordHash: 'test-hash',
        recoveryEmail: email,
      }),
      /abort account write/,
    );
    assert.deepEqual(await store.sysUsers.getById(account.id), before);
  });
});

test('F1 committed Create receipt preserves pending and settled notification without repeating delivery', async () => {
  await fixture(async ({ store, save }, open) => {
    const service = new SysBOPrincipalService(store);
    let entered;
    const started = new Promise((resolve) => (entered = resolve));
    let finish;
    const delivered = new Promise((resolve) => (finish = resolve));
    let notifications = 0;
    const payload = create();
    const recovery = { submissionId: payload.submissionId, recover: true };
    const original = run('panoptes', () =>
      service.saveIndependentRecord(payload, actor, {
        authorizeRead: async () => {},
        persist: (current, values) => service.persistSavingBase(current, values, actor),
        committedCreate: {
          pendingNotice: 'Delivery pending',
          notify: async () => {
            notifications++;
            entered();
            return delivered;
          },
        },
      }),
    );
    try {
      await Promise.race([started, original]);
      assert.equal((await save(recovery)).__recordSavingNotice, 'Delivery pending');
    } finally {
      finish('Delivery failed');
    }
    const result = await original;
    assert.equal(result.__recordSavingNotice, 'Delivery failed');
    assert.equal((await save(payload)).__recordSavingNotice, 'Delivery failed');
    assert.equal((await (await open()).save(recovery)).__recordSavingNotice, 'Delivery failed');
    assert.equal(notifications, 1);
  });
});

test('F6 password writes enforce the original credential revision inside the transaction', async () => {
  await fixture(async ({ store }) => {
    const users = new SysBOUserService(store);
    const password = 'Test-Password1!';
    const email = 'revision@example.test';
    const account = await store.executeTransaction(() =>
      store.sysUsers.create(
        {
          name: 'Revision User',
          email,
          role: SysBOUserRole.User,
          enabled: true,
          emailVerified: false,
          passwordHash: null,
          passwordChangedAt: null,
        },
        actor,
      ),
    );
    let entered;
    const started = new Promise((resolve) => (entered = resolve));
    let release;
    const finish = new Promise((resolve) => (release = resolve));
    users.hashPassword = async () => {
      entered();
      await finish;
      return 'stale-recovery-hash';
    };
    const pending = users.setPassword(account.id, password, actor, {
      passwordHash: null,
      recoveryEmail: email,
    });
    await started;
    users.hashPassword = async () => 'authenticated-hash';
    const changed = await users.changePassword(account.id, undefined, password, actor);
    assert.equal(changed.passwordHash, 'authenticated-hash');
    release();
    await assert.rejects(pending, { code: 'INVALID_CREDENTIALS' });
    const current = store.committedUser(account.id);
    assert.equal(current.passwordHash, 'authenticated-hash');
    assert.equal(current.emailVerified, false);
    users.hashPassword = async () => 'fresh-recovery-hash';
    const recovered = await users.setPassword(account.id, password, actor, {
      passwordHash: current.passwordHash,
      recoveryEmail: email,
    });
    assert.equal(recovered.passwordHash, 'fresh-recovery-hash');
    assert.equal(recovered.emailVerified, true);
  });
});

test('F6 first-password setup cannot overwrite a recovery that commits during hashing', async () => {
  await fixture(async ({ store }) => {
    const users = new SysBOUserService(store);
    const password = 'Test-Password1!';
    const email = 'revision-race@example.test';
    const account = await store.executeTransaction(() =>
      store.sysUsers.create(
        {
          name: 'Revision Race User',
          email,
          role: SysBOUserRole.User,
          enabled: true,
          emailVerified: false,
          passwordHash: null,
          passwordChangedAt: null,
        },
        actor,
      ),
    );
    let entered;
    const started = new Promise((resolve) => (entered = resolve));
    let release;
    const finish = new Promise((resolve) => (release = resolve));
    users.hashPassword = async () => {
      entered();
      await finish;
      return 'stale-authenticated-hash';
    };
    const pending = users.changePassword(account.id, undefined, password, actor);
    await started;
    users.hashPassword = async () => 'recovery-hash';
    const recovered = await users.setPassword(account.id, password, actor, {
      passwordHash: null,
      recoveryEmail: email,
    });
    assert.equal(recovered.emailVerified, true);
    release();
    await assert.rejects(pending, { code: 'INVALID_CREDENTIALS' });
    assert.equal(store.committedUser(account.id).passwordHash, 'recovery-hash');
  });
});
