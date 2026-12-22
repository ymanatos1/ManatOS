import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  sysBOUsersMetadata,
  SysBOUserRole,
  allManatOSEntityDeclarations,
  allManatOSRelationshipDefinitions,
  allManatOSSubsystemMetadata,
  relationshipCandidateMatches,
} from '@manatos/shared/modern';
import { InMemoryDataStore } from '../../dist/storage/in-memory-data-store.js';
import { JsonFilePersistence } from '../../dist/storage/json-file-persistence.js';
import { SysBOPrincipalService } from '../../dist/services/sysbo/principal-service.js';
import { GenericSysBOService } from '../../dist/services/sysbo/generic-service.js';
import { apiContextRuntime } from '../../dist/context/api-context-runtime.js';
import { recordSavingRevision } from '../../dist/services/sysbo/record-saving.js';
import { assertSavingReferencePolicies } from '../../dist/services/sysbo/reference-policy.js';
import { sanitize } from '../../dist/services/sysbo/public-record.js';
import {
  collectAuthorizedRelatedCandidates,
  relatedCollectionBinding,
  resolveRelatedCollections,
} from '../../dist/services/sysbo/related-collection-resolution.js';
import { AuthorizationService } from '../../dist/auth/authorization-service.js';
import { SYSTEM_AUDIT_ACTOR } from '../../dist/audit/audit-service.js';

const run = (platform, operation) =>
  apiContextRuntime.runRequest(platform, { method: 'POST', path: '/test' }, async () => {
    try {
      apiContextRuntime.setPlatform(platform);
      return await operation();
    } finally {
      apiContextRuntime.endRequest();
    }
  });
const create = (record) => ({ recordId: null, revision: null, submissionId: randomUUID(), record });
const update = (saved, record) => ({
  recordId: saved.id,
  revision: saved.__recordRevision,
  submissionId: randomUUID(),
  record,
});

async function fixture(operation, platform = 'protocrm') {
  const dir = await mkdtemp(join(tmpdir(), 'relational-save-'));
  try {
    const store = new InMemoryDataStore(new JsonFilePersistence(join(dir, 'database.json')));
    await store.initialize();
    const users = new GenericSysBOService(store, store.sysUsers, sysBOUsersMetadata);
    const principals = new SysBOPrincipalService(store);
    const admin = await users.create(
      { name: 'admin', email: 'admin@example.test', role: SysBOUserRole.Admin, enabled: true },
      SYSTEM_AUDIT_ACTOR,
    );
    const actor = { userId: admin.id, userName: admin.name, source: 'user' };
    await run(platform, async () => {
      const services = new Map(
        Object.values(allManatOSEntityDeclarations).map((definition) => [
          definition.key,
          new GenericSysBOService(
            store,
            store.repositoryForObjectKey(definition.key),
            definition.metadata,
          ),
        ]),
      );
      services.set(principals.metadata.key, principals);
      services.set(users.metadata.key, users);
      const authorization = new AuthorizationService(store);
      const subject = { ...actor, role: SysBOUserRole.Admin };
      const save = (
        service,
        payload,
        authorizeSource = async () => {},
        authorizeCollection = async () => {},
        persistRelated,
        authorizeOperation,
        authorizeOwnerMutation,
      ) =>
        service.saveIndependentRecord(payload, actor, {
          authorizeRead: async () => {},
          persist: (current, values) => service.persistSavingBase(current, values, actor),
          inverseWriter: async (sourceKey, id, changes) => {
            assert.equal(sourceKey, principals.metadata.key);
            await authorizeSource(id, changes);
            const current = await principals.get(id);
            assert.ok(current);
            const write = await principals.persistRelatedRecord(current, {}, changes, actor, {
              authorizeRead: (record) =>
                authorization.assertCan('read', subject, sourceKey, record),
              authorizeReference: (key, record) =>
                authorization.assertCan('read', subject, key, record),
            });
            await write.confirm();
          },
          authorizeReference: (key, record) =>
            authorization.assertCan('read', subject, key, record),
          collectionAccess: {
            services,
            authorizeOwnerMutation: (metadata) => {
              authorization.assertOwnerSupportingMutation(subject, metadata);
              authorizeOwnerMutation?.(metadata);
            },
            ...(persistRelated ? { persist: persistRelated } : {}),
            authorize: async (action, key, record) => {
              await authorization.assertCan(action, subject, key, record);
              await authorizeCollection(action, key, record);
            },
          },
          ...(authorizeOperation ? { authorizeOperation } : {}),
        });
      const person = (name, record = {}) =>
        save(
          principals,
          create({
            name: `${name} Person`,
            firstName: name,
            lastName: 'Person',
            principalType: 'Person',
            enabled: true,
            ...record,
          }),
        );
      const user = (name, record = {}) =>
        save(
          users,
          create({
            name,
            email: `${name}@example.test`,
            role: SysBOUserRole.User,
            enabled: true,
            ...record,
          }),
        );
      await operation({
        store,
        users,
        principals,
        save,
        person,
        user,
        services,
        authorization,
        subject,
      });
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('inverse creation, replacement, clearing and forward projection use one physical relationship', async () => {
  await fixture(async ({ store, users, principals, save, person, user }) => {
    const first = await person('First');
    const second = await person('Second');
    const account = await user('linked', { principalId: first.id });
    assert.equal(account.principalId, first.id);
    assert.equal((await store.sysPrincipals.getById(first.id)).userId, account.id);
    assert.equal(Object.hasOwn(await store.sysUsers.getById(account.id), 'principalId'), false);
    const replaced = await save(users, update(account, { principalId: second.id }));
    assert.equal(replaced.principalId, second.id);
    assert.equal((await principals.get(first.id)).userId, null);
    assert.equal((await principals.get(second.id)).userId, account.id);
    const cleared = await save(users, update(replaced, { principalId: null }));
    assert.equal(cleared.principalId, null);
    assert.equal((await principals.get(second.id)).userId, null);
    // A forward change is reflected on the inverse projection and revision.
    const latest = await principals.get(second.id);
    await save(
      principals,
      update(
        {
          id: latest.id,
          __recordRevision: recordSavingRevision(
            principals.metadata.key,
            'protocrm',
            sanitize(latest, principals.metadata),
          ),
        },
        { userId: account.id },
      ),
    );
    assert.equal((await users.get(account.id)).principalId, second.id);
    await assert.rejects(save(users, update(cleared, { principalId: null })), {
      code: 'RECORD_SAVE_REVISION_CONFLICT',
    });
  });
});

test('inverse replacement rejects an ineligible or already-owned record and rolls back an unauthorized second write', async () => {
  await fixture(async ({ store, users, principals, save, person, user }) => {
    const first = await person('First');
    const second = await person('Second');
    const third = await person('Third');
    const company = await save(
      principals,
      create({ name: 'Company', principalType: 'Company', enabled: true }),
    );
    const account = await user('first', { principalId: first.id });
    const other = await user('other', { principalId: second.id });
    await assert.rejects(save(users, update(account, { principalId: second.id })), {
      code: 'INVERSE_REFERENCE_INELIGIBLE',
    });
    await assert.rejects(save(users, update(account, { principalId: company.id })), {
      code: 'INVERSE_REFERENCE_INELIGIBLE',
    });
    await assert.rejects(save(users, update(account, { principalId: randomUUID() })));
    const payload = update(account, { principalId: third.id, description: 'not persisted' });
    await assert.rejects(
      save(users, payload, async (id) => {
        if (id === third.id) throw new Error('Denied');
      }),
      /Denied/,
    );
    assert.equal((await users.get(account.id)).principalId, first.id);
    assert.notEqual((await users.get(account.id)).description, 'not persisted');
    assert.equal((await users.get(other.id)).principalId, second.id);
    assert.equal((await principals.get(third.id)).userId ?? null, null);
    assert.equal(store.recordSavingReceipt(payload.submissionId), undefined);
  });
});

test('desired contact membership is persisted, shared canonical targets survive unlink, revision protects related state', async () => {
  await fixture(async ({ store, principals, save, person }) => {
    const first = await person('First');
    const second = await person('Second');
    const intent = {
      emailAddresses: { rows: [{ address: 'Example@Example.test' }] },
      telephoneNumbers: { rows: [{ countryCode: '+30', number: '2101234567' }] },
      addresses: { rows: [{ addressLine1: 'Example street', city: 'Athens', country: 'Greece' }] },
    };
    const saved = await save(principals, { ...update(first, {}), relatedCollections: intent });
    const emails = store.collectionForObjectKey('sys-email-addresses');
    const links = store.collectionForObjectKey('sys-principal-email-addresses');
    assert.equal(emails.size, 1);
    assert.equal(links.size, 1);
    const email = [...emails.values()][0];
    assert.equal(email.address, 'example@example.test');
    assert.equal(store.collectionForObjectKey('sys-telephone-numbers').size, 1);
    assert.equal(store.collectionForObjectKey('sys-addresses').size, 1);
    assert.equal(
      [...store.collectionForObjectKey('sys-addresses').values()][0].formattedAddress,
      'Example street, Athens, Greece',
    );
    await save(principals, {
      ...update(second, {}),
      relatedCollections: { emailAddresses: { rows: [{ id: email.id }] } },
    });
    assert.equal(emails.size, 1);
    assert.equal(links.size, 2);
    const cleared = await save(principals, {
      ...update(saved, {}),
      relatedCollections: { emailAddresses: { rows: [] } },
    });
    assert.equal(links.size, 1);
    assert.equal(emails.size, 1);
    assert.notEqual(saved.__recordRevision, cleared.__recordRevision);
    await assert.rejects(save(principals, { ...update(saved, {}), relatedCollections: intent }), {
      code: 'RECORD_SAVE_REVISION_CONFLICT',
    });
    await assert.rejects(
      save(principals, { ...update(cleared, {}), relatedCollections: { licenses: { rows: [] } } }),
      /not writable/,
    );
    await assert.rejects(
      save(principals, {
        ...update(cleared, {}),
        relatedCollections: {
          emailAddresses: {
            rows: [{ address: 'new@example.test' }, { address: 'new@example.test' }],
          },
        },
      }),
      /Duplicate/,
    );
    assert.equal(store.collectionForObjectKey('sys-email-addresses').size, 1);
    const denied = {
      ...update(cleared, { description: 'not persisted' }),
      relatedCollections: { emailAddresses: { rows: [{ id: email.id }] } },
    };
    await assert.rejects(
      save(principals, denied, undefined, (action, key) => {
        if (action === 'read' && key === 'sys-email-addresses')
          throw new Error('Denied related target');
      }),
      /Denied related target/,
    );
    assert.equal(store.recordSavingReceipt(denied.submissionId), undefined);
    assert.notEqual((await principals.get(first.id)).description, 'not persisted');
  });
});

test('Panoptes ordinary forward relationships enforce the effective candidate expressions', async () => {
  await fixture(async ({ store, save, person, principals, services }) => {
    const company = await save(
      principals,
      create({ name: 'Employer', principalType: 'Company', enabled: true }),
    );
    const worker = await person('Guard');
    const guards = services.get('sys-guards');
    const invalid = create({
      name: 'Guard',
      principalId: company.id,
      employerCompanyId: worker.id,
    });
    await assert.rejects(save(guards, invalid), /eligible/);
    assert.equal(store.collectionForObjectKey('sys-guards').size, 0);
    const saved = await save(
      guards,
      create({ name: 'Guard', principalId: worker.id, employerCompanyId: company.id }),
    );
    assert.equal(saved.principalId, worker.id);
    assert.equal(saved.employerCompanyId, company.id);
    await assert.rejects(save(guards, update(saved, { employerCompanyId: worker.id })), /eligible/);
    assert.equal((await guards.get(saved.id)).employerCompanyId, company.id);
  }, 'panoptes');
});

test('P01 Project company roles and association locks apply through generic Saving', async () => {
  await fixture(async ({ store, save, principals, services, user, person, authorization }) => {
    const projects = services.get('sys-projects');
    const company = (name, companyRole) =>
      save(principals, create({ name, principalType: 'Company', enabled: true, companyRole }));
    const contractor = await company('Contractor', 'Contractor');
    const customer = await company('Customer', 'EndCustomer');
    const supplier = await company('Supplier', 'GuardSupplier');
    const project = await save(
      projects,
      create({
        name: 'Project',
        contractorCompanyId: contractor.id,
        customerCompanyId: customer.id,
        assignedToCompanyId: supplier.id,
        instructions: 'Report to the site supervisor.',
      }),
    );
    assert.equal(project.assignedToCompanyId, supplier.id);
    assert.equal((await projects.get(project.id)).instructions, 'Report to the site supervisor.');
    const locked = await principals.get(customer.id);
    assert.equal(locked.companyRoleLocked, true);
    await assert.rejects(save(principals, update(locked, { companyRole: 'Contractor' })));
    await assert.rejects(save(principals, update(locked, { parentId: contractor.id })));
    await assert.rejects(save(projects, update(project, { assignedToCompanyId: contractor.id })));
    assert.equal((await projects.get(project.id)).assignedToCompanyId, supplier.id);
    const superuser = await user('contractor-superuser', { role: SysBOUserRole.Superuser });
    await person('ContractorSuperuser', { userId: superuser.id, parentId: contractor.id });
    const actor = {
      userId: superuser.id,
      userName: superuser.name,
      role: SysBOUserRole.Superuser,
      source: 'user',
    };
    const auth = { ...actor, permissions: authorization.sessionPermissions(actor) };
    apiContextRuntime.setUser(auth);
    const independent = await principals.saveIndependentRecord(
      create({
        name: 'Independent Customer',
        principalType: 'Company',
        companyRole: 'EndCustomer',
        enabled: true,
        parentId: null,
      }),
      actor,
      {
        authorizeRead: (record) => authorization.assertCan('read', auth, 'sys-principals', record),
        authorizeWrite: () => authorization.assertCan('create', auth, 'sys-principals'),
        persist: (current, values) => principals.persistSavingBase(current, values, actor),
        authorizeReference: (key, record) => authorization.assertCan('read', auth, key, record),
      },
    );
    assert.equal(independent.companyRole, 'EndCustomer');
    assert.equal(independent.parentId ?? null, null);
    const stored = store.collectionForObjectKey('sys-principals').get(independent.id);
    assert.equal(stored.createdById, actor.userId);
    assert.equal(await authorization.can('read', auth, 'sys-principals', stored), true);
  }, 'panoptes');
});

test('synthetic write policy on existing Panoptes one-to-many declaration enables generic child creation, modification and deletion', async () => {
  await fixture(async ({ store, save, principals, services }) => {
    const projects = services.get('sys-projects');
    const locations = services.get('sys-project-locations');
    const company = await save(
      principals,
      create({
        name: 'Contractor',
        principalType: 'Company',
        enabled: true,
        companyRole: 'Contractor',
      }),
    );
    const project = await save(
      projects,
      create({ name: 'Project', contractorCompanyId: company.id }),
    );
    const other = await save(
      projects,
      create({ name: 'Other project', contractorCompanyId: company.id }),
    );
    await assert.rejects(
      save(projects, { ...update(project, {}), relatedCollections: { locations: { rows: [] } } }),
      /not writable/,
    );
    // Test only: opt in through effective CTX2 metadata. The real related List stays informational.
    const policies = apiContextRuntime
      .getContext()
      .getNode('$entities', apiContextRuntime.currentLevel())
      .getChild('sysProjectLocations')
      .getChild('metadata')
      .getChild('relationships')
      .getChild('project')
      .getChild('policies');
    const policy = policies.addChild('collectionWrite', { kind: 'children', remove: 'delete' });
    try {
      const saved = await save(projects, {
        ...update(project, {}),
        relatedCollections: { locations: { rows: [{ name: 'Site', city: 'Athens' }] } },
      });
      const collection = store.collectionForObjectKey('sys-project-locations');
      assert.equal(collection.size, 1);
      const child = [...collection.values()][0];
      assert.equal(child.projectId, project.id);
      await assert.rejects(
        save(projects, {
          ...update(other, {}),
          relatedCollections: { locations: { rows: [{ id: child.id }] } },
        }),
        /another owner/,
      );
      const changed = await save(projects, {
        ...update(saved, {}),
        relatedCollections: { locations: { rows: [{ id: child.id, city: 'Patras' }] } },
      });
      assert.equal((await locations.get(child.id)).city, 'Patras');
      await save(projects, {
        ...update(changed, {}),
        relatedCollections: { locations: { rows: [] } },
      });
      assert.equal(collection.size, 0);
    } finally {
      policy.delete();
    }
  }, 'panoptes');
});

// Test-only declarations exercise composition without making real informational Lists editable.
function entityNode(name) {
  return apiContextRuntime
    .getContext()
    .getNode('$entities', apiContextRuntime.currentLevel())
    .getChild(name);
}
function addTestCollection(
  ownerName,
  key,
  entityKey,
  relationshipKey,
  filterField,
  currentField = 'id',
) {
  return entityNode(ownerName)
    .getChild('ui-metadata')
    .getChild('record')
    .getChild('relatedCollections')
    .addChild(key, {
      label: key,
      entityKey,
      source: { kind: 'entity-query', relationshipKey, filterField, currentField, pageSize: 100 },
    });
}

test('A3a child extension create, update and clear reuse ordinary Saving; projected revision detects extension-only changes', async () => {
  await fixture(async ({ store, save, principals }) => {
    const parent = await save(
      principals,
      create({ name: 'Parent company', principalType: 'Company', enabled: true }),
    );
    const policy = entityNode('sysPrincipals')
      .getChild('metadata')
      .getChild('relationships')
      .getChild('parent')
      .getChild('policies')
      .addChild('collectionWrite', { kind: 'children', remove: 'unlink' });
    const collection = addTestCollection(
      'sysPrincipals',
      'testChildren',
      'sys-principals',
      'parent',
      'parentId',
    );
    try {
      const saveChildren = (root, rows) =>
        save(principals, { ...update(root, {}), relatedCollections: { testChildren: { rows } } });
      const saved = await saveChildren(parent, [
        {
          name: 'Child company',
          principalType: 'Company',
          enabled: true,
          companyRole: 'Contractor',
        },
      ]);
      const child = store.sysPrincipals.values().find((row) => row.parentId === parent.id);
      assert.equal(Object.hasOwn(child, 'companyRole'), false);
      assert.equal(
        store.extensionRecord('principals_panoptes', child.id).companyRole,
        'Contractor',
      );
      const previousUpdate = store.sysPrincipals.update;
      let baseWrites = 0;
      store.sysPrincipals.update = async (...args) => {
        baseWrites++;
        return previousUpdate.apply(store.sysPrincipals, args);
      };
      const unchanged = await saveChildren(saved, [
        { id: child.id, name: child.name, enabled: true, companyRole: 'Contractor' },
      ]);
      assert.equal(baseWrites, 0);
      assert.equal(unchanged.__recordRevision, saved.__recordRevision);
      store.sysPrincipals.update = previousUpdate;
      const cleared = await saveChildren(unchanged, [{ id: child.id, companyRole: null }]);
      assert.equal((await principals.get(child.id)).companyRole, null);
      assert.notEqual(cleared.__recordRevision, saved.__recordRevision);
      const rootBefore = await store.sysPrincipals.getById(parent.id);
      const childBefore = await store.sysPrincipals.getById(child.id);
      // Direct extension-only write: no base record timestamp or field changes.
      await store.executeTransaction(async () =>
        store.writeExtensionRecord('principals_panoptes', child.id, {
          companyRole: 'GuardSupplier',
        }),
      );
      assert.deepEqual(await store.sysPrincipals.getById(child.id), childBefore);
      assert.deepEqual(await store.sysPrincipals.getById(parent.id), rootBefore);
      await assert.rejects(saveChildren(cleared, [{ id: child.id, companyRole: 'EndCustomer' }]), {
        code: 'RECORD_SAVE_REVISION_CONFLICT',
      });
      const refreshed = {
        ...cleared,
        __recordRevision: principals.savingRevision(
          sanitize(await principals.get(parent.id), principals.metadata),
        ),
      };
      const bad = {
        ...update(refreshed, { description: 'must roll back' }),
        relatedCollections: {
          testChildren: { rows: [{ id: child.id, companyRole: 'NoSuchRole' }] },
        },
      };
      await assert.rejects(save(principals, bad));
      assert.equal(
        store.extensionRecord('principals_panoptes', child.id).companyRole,
        'GuardSupplier',
      );
      assert.equal(store.recordSavingReceipt(bad.submissionId), undefined);
      assert.deepEqual(await store.sysPrincipals.getById(parent.id), rootBefore);
      const image = {
        contentType: 'image/png',
        dataBase64:
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
      };
      const pictured = await saveChildren(refreshed, [{ id: child.id, photo: image }]);
      const descriptor = (await principals.get(child.id)).photo;
      assert.deepEqual(
        (await principals.readPicture(child.id, 'photo')).bytes,
        Buffer.from(image.dataBase64, 'base64'),
      );
      const clearedPicture = await saveChildren(pictured, [{ id: child.id, photo: null }]);
      assert.equal((await principals.get(child.id)).photo, null);
      assert.equal(
        await store.readPicture(principals.metadata.key, child.id, 'photo', descriptor),
        null,
      );
      await saveChildren(clearedPicture, []);
      assert.equal((await principals.get(child.id)).parentId, null);
      assert.equal((await principals.get(child.id)).companyRole, 'GuardSupplier');
    } finally {
      collection.delete();
      policy.delete();
    }
  }, 'panoptes');
});

test('A3a inverse Reference within an editable child shares the inverse writer, transaction and aggregate revision', async () => {
  await fixture(async ({ store, save, person, principals, users }) => {
    const owner = await save(
      principals,
      create({ name: 'Child owner', principalType: 'Company', enabled: true }),
    );
    const first = await person('Inverse first');
    const second = await person('Inverse second');
    // Synthetic many-to-one binding over compatible existing string endpoints.
    // The real User.principalId inverse remains unchanged; no production metadata is modified.
    const relationship = {
      fields: ['description'],
      references: { objectKey: 'sys-principals', fields: ['name'] },
      cardinality: 'many-to-one',
      policies: { collectionWrite: { kind: 'children', remove: 'unlink' } },
    };
    const definition = {
      key: 'testOwner',
      sourceObjectKey: 'sys-users',
      targetObjectKey: 'sys-principals',
      source: users.metadata,
      target: principals.metadata,
      relationship,
      inverseCardinality: 'one-to-many',
    };
    const metadata = entityNode('sysUsers').getChild('metadata');
    const relations = metadata.getChild('relationships');
    const relationshipNode = relations
      ? relations.addChild('testOwner', relationship)
      : metadata.addChild('relationships', { testOwner: relationship });
    allManatOSRelationshipDefinitions.push(definition);
    const collection = addTestCollection(
      'sysPrincipals',
      'testUsers',
      'sys-users',
      'testOwner',
      'description',
      'name',
    );
    try {
      let childCreateCalls = 0;
      const persistRelated = async (key, current, values, actor) => {
        assert.equal(key, users.metadata.key);
        assert.equal(Object.hasOwn(values, 'principalId'), false);
        assert.equal(values.description, owner.name);
        if (current) return users.update(current.id, values, actor);
        childCreateCalls++;
        return users.create(values, actor);
      };
      const intent = {
        ...update(owner, {}),
        relatedCollections: {
          testUsers: {
            rows: [
              {
                name: 'nesteduser',
                email: 'nested@example.test',
                role: SysBOUserRole.User,
                enabled: true,
                principalId: first.id,
              },
            ],
          },
        },
      };
      const saved = await save(principals, intent, undefined, undefined, persistRelated);
      assert.equal(childCreateCalls, 1);
      const child = store.sysUsers.values().find((row) => row.description === owner.name);
      assert.ok(child);
      assert.equal((await users.get(child.id)).principalId, first.id);
      assert.equal((await principals.get(first.id)).userId, child.id);
      assert.equal(Object.hasOwn(child, 'principalId'), false);
      assert.equal(
        (await save(principals, intent, undefined, undefined, persistRelated)).id,
        owner.id,
      );
      assert.equal(childCreateCalls, 1);
      assert.equal(
        store.sysUsers.values().filter((row) => row.description === owner.name).length,
        1,
      );
      const replace = {
        ...update(saved, {}),
        relatedCollections: { testUsers: { rows: [{ id: child.id, principalId: second.id }] } },
      };
      await assert.rejects(
        save(principals, replace, async (id) => {
          if (id === second.id) throw new Error('Denied nested inverse');
        }),
        /Denied nested inverse/,
      );
      assert.equal((await users.get(child.id)).principalId, first.id);
      assert.equal(store.recordSavingReceipt(replace.submissionId), undefined);
      const replaced = await save(principals, replace);
      assert.equal((await users.get(child.id)).principalId, second.id);
      assert.equal((await principals.get(first.id)).userId, null);
      assert.notEqual(replaced.__recordRevision, saved.__recordRevision);
      const rawChild = await store.sysUsers.getById(child.id);
      // Change only the physical inverse owner, without modifying the child row.
      await principals.update(second.id, { userId: null }, SYSTEM_AUDIT_ACTOR);
      assert.deepEqual(await store.sysUsers.getById(child.id), rawChild);
      await assert.rejects(
        save(principals, {
          ...update(replaced, {}),
          relatedCollections: { testUsers: { rows: [{ id: child.id, principalId: first.id }] } },
        }),
        { code: 'RECORD_SAVE_REVISION_CONFLICT' },
      );
      const refreshed = {
        ...replaced,
        __recordRevision: principals.savingRevision(
          sanitize(await principals.get(owner.id), principals.metadata),
        ),
      };
      const linked = await save(principals, {
        ...update(refreshed, {}),
        relatedCollections: { testUsers: { rows: [{ id: child.id, principalId: first.id }] } },
      });
      const parentPolicy = entityNode('sysPrincipals')
        .getChild('metadata')
        .getChild('relationships')
        .getChild('parent')
        .getChild('policies')
        .addChild('collectionWrite', { kind: 'children', remove: 'unlink', allowAttach: true });
      const otherCollection = addTestCollection(
        'sysPrincipals',
        'testChildren',
        'sys-principals',
        'parent',
        'parentId',
      );
      try {
        const conflicting = {
          ...update(linked, {}),
          relatedCollections: {
            testChildren: { rows: [{ id: first.id, userId: child.id }] },
            testUsers: { rows: [{ id: child.id, principalId: second.id }] },
          },
        };
        await assert.rejects(save(principals, conflicting), /could not preserve a submitted Field/);
        assert.equal((await users.get(child.id)).principalId, first.id);
        assert.equal((await principals.get(first.id)).parentId ?? null, null);
        assert.equal(store.recordSavingReceipt(conflicting.submissionId), undefined);
      } finally {
        otherCollection.delete();
        parentPolicy.delete();
      }
      await save(principals, {
        ...update(linked, {}),
        relatedCollections: { testUsers: { rows: [{ id: child.id, principalId: null }] } },
      });
      assert.equal((await users.get(child.id)).principalId, null);
      assert.equal((await principals.get(first.id)).userId, null);
    } finally {
      collection.delete();
      relationshipNode.delete();
      allManatOSRelationshipDefinitions.splice(
        allManatOSRelationshipDefinitions.indexOf(definition),
        1,
      );
    }
  });
});

function optInChildDeletion() {
  const policy = entityNode('sysPrincipals')
    .getChild('metadata')
    .getChild('relationships')
    .getChild('parent')
    .getChild('policies')
    .addChild('collectionWrite', { kind: 'children', remove: 'delete' });
  const collection = addTestCollection(
    'sysPrincipals',
    'testChildren',
    'sys-principals',
    'parent',
    'parentId',
  );
  return () => {
    collection.delete();
    policy.delete();
  };
}
function refreshedRecord(service, record) {
  return service.get(record.id).then((current) => ({
    id: record.id,
    __recordRevision: service.savingRevision(sanitize(current, service.metadata)),
  }));
}
async function deletionConfirmation(operation) {
  let confirmation;
  await assert.rejects(operation, (error) => {
    assert.equal(error.code, 'RECORD_SAVE_DELETE_CONFIRMATION_REQUIRED');
    confirmation = error.confirmation;
    assert.match(confirmation.token, /^[a-f0-9]{64}$/);
    assert.ok(confirmation.impacts.length);
    return true;
  });
  return confirmation;
}

test('A3b child deletion: confirmation, authorized set-null, audited cascade, shared contact survival, extension cleanup and replay', async () => {
  await fixture(async ({ store, save, principals, services }) => {
    const parent = await save(
      principals,
      create({
        name: 'Owner',
        principalType: 'Company',
        enabled: true,
        companyRole: 'EndCustomer',
      }),
    );
    const cleanup = optInChildDeletion();
    try {
      const child = await save(
        principals,
        create({
          name: 'Owned child',
          principalType: 'Company',
          enabled: true,
          parentId: parent.id,
          companyRole: 'Contractor',
        }),
      );
      const grandchild = await save(
        principals,
        create({
          name: 'Surviving descendant',
          principalType: 'Company',
          enabled: true,
          parentId: child.id,
          companyRole: 'GuardSupplier',
        }),
      );
      await save(principals, {
        ...update(await refreshedRecord(principals, child), {}),
        relatedCollections: { emailAddresses: { rows: [{ address: 'retained@example.test' }] } },
      });
      const links = store.collectionForObjectKey('sys-principal-email-addresses');
      const emailId = [...links.values()][0].emailAddressId;
      const linkId = [...links.keys()][0];
      const payload = {
        ...update(await refreshedRecord(principals, parent), { description: 'parent intent' }),
        relatedCollections: { testChildren: { rows: [] } },
      };
      const originalParent = await store.sysPrincipals.getById(parent.id);
      const originalGrandchild = await store.sysPrincipals.getById(grandchild.id);
      const assertUnchanged = async () => {
        assert.deepEqual(await store.sysPrincipals.getById(parent.id), originalParent);
        assert.deepEqual(await store.sysPrincipals.getById(grandchild.id), originalGrandchild);
        assert.ok(await store.sysPrincipals.getById(child.id));
        assert.equal(
          store.extensionRecord('principals_panoptes', child.id).companyRole,
          'Contractor',
        );
        assert.ok(links.has(linkId));
        assert.equal(store.recordSavingReceipt(payload.submissionId), undefined);
      };
      await assert.rejects(
        save(principals, payload, undefined, (action, key) => {
          if (action === 'delete' && key === 'sys-principal-email-addresses')
            throw new Error('Denied cascade');
        }),
        /Denied cascade/,
      );
      await assertUnchanged();
      await assert.rejects(
        save(principals, payload, undefined, (action, key, row) => {
          if (action === 'update' && row?.id === grandchild.id) throw new Error('Denied set-null');
        }),
        /Denied set-null/,
      );
      await assertUnchanged();
      const confirmation = await deletionConfirmation(save(principals, payload));
      assert.deepEqual(confirmation.impacts, [
        { objectKey: 'sys-principals', relationship: 'parent', action: 'set-null', count: 1 },
      ]);
      await assertUnchanged();
      // A new dependency outside the directly loaded collection invalidates the old acknowledgement.
      const second = await save(
        principals,
        create({
          name: 'Second descendant',
          principalType: 'Company',
          enabled: true,
          parentId: child.id,
        }),
      );
      const next = await deletionConfirmation(
        save(principals, { ...payload, deletionConfirmation: confirmation.token }),
      );
      assert.notEqual(next.token, confirmation.token);
      assert.equal(next.impacts[0].count, 2);
      await assertUnchanged();
      const confirmed = { ...payload, deletionConfirmation: next.token };
      // Fail after actual deletion and extension cleanup: the outer transaction restores everything.
      const refresh = principals.refreshSavingCalculations;
      principals.refreshSavingCalculations = async function (recordId) {
        if (!(await store.sysPrincipals.getById(child.id))) {
          assert.equal(store.extensionRecord('principals_panoptes', child.id), null);
          assert.equal(
            store.collectionForObjectKey('sys-principal-email-addresses').has(linkId),
            false,
          );
          assert.equal(links.has(linkId), true, 'committed link remains visible until commit');
          throw new Error('Late failure');
        }
        return refresh.call(this, recordId);
      };
      try {
        await assert.rejects(save(principals, confirmed), /Late failure/);
      } finally {
        principals.refreshSavingCalculations = refresh;
      }
      await assertUnchanged();
      const calls = [];
      const linkService = services.get('sys-principal-email-addresses');
      const originalDelete = linkService.deleteSavingRecord;
      linkService.deleteSavingRecord = async function (id, actor) {
        calls.push(id);
        return originalDelete.call(this, id, actor);
      };
      try {
        const saved = await save(principals, confirmed);
        assert.equal(saved.description, 'parent intent');
        assert.equal(await store.sysPrincipals.getById(child.id), null);
        assert.equal(store.extensionRecord('principals_panoptes', child.id), null);
        assert.equal(
          store.extensionRecord('principals_panoptes', parent.id).companyRole,
          'EndCustomer',
        );
        assert.equal(
          store.extensionRecord('principals_panoptes', grandchild.id).companyRole,
          'GuardSupplier',
        );
        assert.equal((await principals.get(grandchild.id)).parentId, null);
        assert.equal((await principals.get(grandchild.id)).rootId, null);
        assert.equal((await principals.get(second.id)).parentId, null);
        assert.equal(links.has(linkId), false);
        assert.ok(store.collectionForObjectKey('sys-email-addresses').has(emailId));
        assert.deepEqual(calls, [linkId]);
        assert.equal((await save(principals, confirmed)).id, parent.id);
        const sameIntent = { ...confirmed };
        delete sameIntent.deletionConfirmation;
        assert.equal((await save(principals, sameIntent)).id, parent.id);
        assert.deepEqual(calls, [linkId]);
      } finally {
        linkService.deleteSavingRecord = originalDelete;
      }
    } finally {
      cleanup();
    }
  }, 'panoptes');
});

test('A4 restrict preserves dependents and authorized deletion cleans nested resources', async () => {
  await fixture(async ({ store, save, principals, person, services }) => {
    const parent = await save(
      principals,
      create({ name: 'Owner', principalType: 'Company', enabled: true }),
    );
    const cleanup = optInChildDeletion();
    try {
      const child = await person('Dependent', { parentId: parent.id });
      const employer = await save(
        principals,
        create({ name: 'Employer', principalType: 'Company', enabled: true }),
      );
      const guards = services.get('sys-guards');
      const guard = await save(
        guards,
        create({ name: 'Guard', principalId: child.id, employerCompanyId: employer.id }),
      );
      const payload = {
        ...update(await refreshedRecord(principals, parent), { description: 'must not persist' }),
        relatedCollections: { testChildren: { rows: [] } },
      };
      await assert.rejects(save(principals, payload), {
        code: 'DELETE_RESTRICTED_BY_RELATIONSHIP',
      });
      assert.ok(await guards.get(guard.id));
      assert.ok(await principals.get(child.id));
      assert.equal(store.recordSavingReceipt(payload.submissionId), undefined);
      await guards.delete(guard.id, SYSTEM_AUDIT_ACTOR);
      // A4 uses the same durable resource journal for authorized related deletion.
      const bytes = Buffer.from('retained picture bytes');
      await principals.writePicture(child.id, 'photo', 'image/png', bytes, SYSTEM_AUDIT_ACTOR);
      const withPhoto = {
        ...update(await refreshedRecord(principals, parent), {}),
        relatedCollections: { testChildren: { rows: [] } },
      };
      const previous = (await principals.readPicture(child.id, 'photo')).picture;
      await save(principals, withPhoto);
      assert.equal(await store.readPicture('sys-principals', child.id, 'photo', previous), null);
      assert.equal(await principals.get(child.id), null);
      assert.ok(store.recordSavingReceipt(withPhoto.submissionId));
    } finally {
      cleanup();
    }
  }, 'panoptes');
});

function testDeleteRelationship(source, target, key, field, action, confirmation = 'silent') {
  const relationship = {
    fields: [field],
    references: { objectKey: target.metadata.key, fields: ['name'] },
    cardinality: 'many-to-one',
    policies: { delete: { action, confirmation } },
  };
  const definition = {
    key,
    sourceObjectKey: source.metadata.key,
    targetObjectKey: target.metadata.key,
    source: source.metadata,
    target: target.metadata,
    relationship,
    inverseCardinality: 'one-to-many',
  };
  const metadata = entityNode(source.metadata.name).getChild('metadata');
  const relations = metadata.getChild('relationships');
  const node = relations
    ? relations.addChild(key, relationship)
    : metadata.addChild('relationships', { [key]: relationship });
  allManatOSRelationshipDefinitions.push(definition);
  return () => {
    node.delete();
    allManatOSRelationshipDefinitions.splice(
      allManatOSRelationshipDefinitions.indexOf(definition),
      1,
    );
  };
}

test('A3b metadata retain, unlink and transitive effects compose without deleting retained records', async () => {
  await fixture(async ({ store, save, principals, users, person, user }) => {
    const owner = await save(
      principals,
      create({ name: 'Owner', principalType: 'Company', enabled: true }),
    );
    const child = await person('Child', { parentId: owner.id });
    const retained = await person('Retained', { description: child.name });
    const account = await user('linkedaccount', { description: child.name });
    const identity = await person('Identity', { userId: account.id });
    const cleanupCollection = optInChildDeletion();
    const cleanupRetain = testDeleteRelationship(
      principals,
      principals,
      'testRetain',
      'description',
      'retain',
      'confirm',
    );
    const cleanupUnlink = testDeleteRelationship(
      users,
      principals,
      'testUnlink',
      'description',
      'unlink',
    );
    try {
      const payload = {
        ...update(await refreshedRecord(principals, owner), {}),
        relatedCollections: { testChildren: { rows: [] } },
      };
      const confirmation = await deletionConfirmation(save(principals, payload));
      assert.ok(
        confirmation.impacts.some(
          (impact) => impact.action === 'retain' && impact.relationship === 'testRetain',
        ),
      );
      assert.ok(
        confirmation.impacts.some(
          (impact) => impact.action === 'set-null' && impact.relationship === 'user',
        ),
      );
      await save(principals, { ...payload, deletionConfirmation: confirmation.token });
      assert.equal(await principals.get(child.id), null);
      assert.equal(await users.get(account.id), null);
      assert.equal((await principals.get(identity.id)).userId, null);
      assert.equal((await principals.get(retained.id)).description, child.name);
      assert.ok(store.recordSavingReceipt(payload.submissionId));
    } finally {
      cleanupUnlink();
      cleanupRetain();
      cleanupCollection();
    }
  });
});

test('A3b recursive cascade closure deduplicates cycles and refuses deletion of the owning Entry', async () => {
  await fixture(async ({ store, save, principals, person }) => {
    const owner = await save(
      principals,
      create({ name: 'Owner', principalType: 'Company', enabled: true }),
    );
    const child = await person('Child', { parentId: owner.id });
    const dependent = await person('Other', { description: child.name });
    await save(principals, update(child, { description: dependent.name }));
    const cleanupCollection = optInChildDeletion();
    const cleanupRelation = testDeleteRelationship(
      principals,
      principals,
      'testCascade',
      'description',
      'cascade',
    );
    try {
      // A transitive consequence must not remove the independent Save owner.
      await principals.update(owner.id, { description: dependent.name }, SYSTEM_AUDIT_ACTOR);
      const rejected = {
        ...update(await refreshedRecord(principals, owner), {}),
        relatedCollections: { testChildren: { rows: [] } },
      };
      await assert.rejects(save(principals, rejected), /owning record/);
      assert.ok(await principals.get(child.id));
      assert.ok(await principals.get(dependent.id));
      assert.equal(store.recordSavingReceipt(rejected.submissionId), undefined);
      await principals.update(owner.id, { description: null }, SYSTEM_AUDIT_ACTOR);
      const payload = {
        ...update(await refreshedRecord(principals, owner), {}),
        relatedCollections: { testChildren: { rows: [] } },
      };
      await save(principals, payload);
      assert.equal(await principals.get(child.id), null);
      assert.equal(await principals.get(dependent.id), null);
      assert.ok(await principals.get(owner.id));
    } finally {
      cleanupRelation();
      cleanupCollection();
    }
  });
});

test('A3b inactive-platform dependencies restrict deletion; inactive extension rows are removed only with their base identity', async () => {
  await fixture(async ({ store, save, principals, person }) => {
    const owner = await save(
      principals,
      create({ name: 'Owner', principalType: 'Company', enabled: true }),
    );
    const child = await person('Child', { parentId: owner.id });
    const cleanup = optInChildDeletion();
    try {
      // Represent existing cross-platform data in the shared physical datastore.
      const guards = store.repositoryForObjectKey('sys-guards');
      const guard = await store.executeTransaction(async () => {
        store.writeExtensionRecord('principals_panoptes', owner.id, { companyRole: 'EndCustomer' });
        store.writeExtensionRecord('principals_panoptes', child.id, { companyRole: 'Contractor' });
        return guards.create(
          { name: 'Existing Panoptes record', principalId: child.id, employerCompanyId: owner.id },
          SYSTEM_AUDIT_ACTOR,
        );
      });
      const payload = {
        ...update(await refreshedRecord(principals, owner), {}),
        relatedCollections: { testChildren: { rows: [] } },
      };
      await assert.rejects(save(principals, payload), {
        code: 'DELETE_RESTRICTED_BY_RELATIONSHIP',
      });
      assert.ok(await guards.getById(guard.id));
      assert.ok(store.extensionRecord('principals_panoptes', child.id));
      await store.executeTransaction(() => guards.delete(guard.id, SYSTEM_AUDIT_ACTOR));
      await save(principals, payload);
      assert.equal(await principals.get(child.id), null);
      assert.equal(store.extensionRecord('principals_panoptes', child.id), null);
      assert.equal(
        store.extensionRecord('principals_panoptes', owner.id).companyRole,
        'EndCustomer',
      );
    } finally {
      cleanup();
    }
  });
});

test('A4 protected child operations share the parent transaction and require their own trusted authority', async () => {
  const { SysBOExtAuthProviderService } =
    await import('../../dist/services/sysbo/external-auth-provider-service.js');
  const { SecretsEncryptionService } =
    await import('../../dist/security/secrets-encryption-service.js');
  const { RECORD_SAVING_CHILD_OPERATIONS, PROVIDER_CREDENTIAL_SAVING_OPERATION } =
    await import('@manatos/shared/modern');
  await fixture(async ({ store, save, principals, services }) => {
    const encryption = new SecretsEncryptionService('test', Buffer.alloc(32, 2).toString('base64'));
    const providers = new SysBOExtAuthProviderService(store, encryption);
    services.set(providers.metadata.key, providers);
    const owner = await save(
      principals,
      create({ name: 'common', principalType: 'Company', enabled: true }),
    );
    // Test-only string endpoint; exercise the real domain service under a child binding.
    const relationship = {
      fields: ['tenant'],
      references: { objectKey: 'sys-principals', fields: ['name'] },
      cardinality: 'many-to-one',
      policies: { collectionWrite: { kind: 'children', remove: 'delete' } },
    };
    const definition = {
      key: 'testOwner',
      sourceObjectKey: providers.metadata.key,
      targetObjectKey: principals.metadata.key,
      source: providers.metadata,
      target: principals.metadata,
      relationship,
      inverseCardinality: 'one-to-many',
    };
    const metadata = entityNode('sysExtAuthProviders').getChild('metadata');
    const relations = metadata.getChild('relationships');
    const relationshipNode = relations
      ? relations.addChild('testOwner', relationship)
      : metadata.addChild('relationships', { testOwner: relationship });
    allManatOSRelationshipDefinitions.push(definition);
    const collection = addTestCollection(
      'sysPrincipals',
      'testProviders',
      providers.metadata.key,
      'testOwner',
      'tenant',
      'name',
    );
    try {
      const intent = {
        ...update(owner, {}),
        relatedCollections: {
          testProviders: {
            rows: [
              {
                provider: 'microsoft',
                enabled: true,
                [RECORD_SAVING_CHILD_OPERATIONS]: {
                  [PROVIDER_CREDENTIAL_SAVING_OPERATION]: {
                    action: 'store',
                    provider: 'microsoft',
                    tenant: 'common',
                    clientId: 'client',
                    clientSecret: 'nested-secret',
                  },
                },
              },
            ],
          },
        },
      };
      const persist = (key, current, values, actor) => {
        assert.equal(key, providers.metadata.key);
        return current
          ? providers.updateProvider(current.id, values, actor)
          : providers.createProvider(values, actor);
      };
      await assert.rejects(save(principals, intent, undefined, undefined, persist), {
        code: 'FORBIDDEN',
      });
      assert.equal(store.sysExtAuthProviders.values().length, 0);
      assert.equal(store.recordSavingReceipt(intent.submissionId), undefined);
      const saved = await save(
        principals,
        intent,
        undefined,
        undefined,
        persist,
        (key, operation) => {
          assert.equal(key, providers.metadata.key);
          assert.equal(operation, PROVIDER_CREDENTIAL_SAVING_OPERATION);
        },
      );
      const child = store.sysExtAuthProviders.values()[0];
      assert.equal(child.tenant, 'common');
      assert.equal(child.credentialsVerified, false);
      assert.equal(encryption.decrypt(child.clientSecretEncrypted), 'nested-secret');
      assert.notEqual(saved.__recordRevision, owner.__recordRevision);
    } finally {
      collection.delete();
      relationshipNode.delete();
      allManatOSRelationshipDefinitions.splice(
        allManatOSRelationshipDefinitions.indexOf(definition),
        1,
      );
    }
  });
});

test('A4a effective platform defaults are applied before physical storage is split, without overriding explicit values', async () => {
  await fixture(async ({ store, save, principals }) => {
    const fields = entityNode('sysPrincipals').getChild('metadata').getChild('fieldDefinition');
    const roleDefault = fields.getChild('companyRole').addChild('createDefaultValue', {
      expression: "FindCtx($enums.CompanyRole.values, 'value', 'Contractor', 'value')",
    });
    const enabledDefault = fields.getChild('enabled').getChild('createDefaultValue');
    const previous = enabledDefault.getValue();
    enabledDefault.setValue(false);
    try {
      const saved = await save(
        principals,
        create({ name: 'Default company', principalType: 'Company' }),
      );
      assert.equal(saved.enabled, false);
      assert.equal(saved.companyRole, 'Contractor');
      assert.equal(
        store.extensionRecord('principals_panoptes', saved.id).companyRole,
        'Contractor',
      );
      assert.equal(
        Object.hasOwn(await store.sysPrincipals.getById(saved.id), 'companyRole'),
        false,
      );
      const explicit = await save(
        principals,
        create({
          name: 'Explicit company',
          principalType: 'Company',
          enabled: true,
          companyRole: null,
        }),
      );
      assert.equal(explicit.enabled, true);
      assert.equal(explicit.companyRole, null);
    } finally {
      roleDefault.delete();
      enabledDefault.setValue(previous);
    }
  }, 'panoptes');
});

test('A4a forward eligibility reads projected platform extension values', async () => {
  await fixture(async ({ store, save, person, principals, services }) => {
    const guard = services.get('sys-guards');
    const selection = entityNode('sysGuards')
      .getChild('metadata')
      .getChild('relationships')
      .getChild('employer')
      .getChild('selection')
      .getChild('filterExpression');
    const previous = selection.getValue();
    selection.setValue("principalType === 'Company' && companyRole === 'Contractor'");
    try {
      const company = await save(
        principals,
        create({ name: 'Eligible company', principalType: 'Company', companyRole: 'Contractor' }),
      );
      const other = await save(
        principals,
        create({
          name: 'Ineligible company',
          principalType: 'Company',
          companyRole: 'EndCustomer',
        }),
      );
      const worker = await person('Projected worker');
      const saved = await save(
        guard,
        create({ name: 'Projected guard', principalId: worker.id, employerCompanyId: company.id }),
      );
      assert.equal(saved.employerCompanyId, company.id);
      await assert.rejects(save(guard, update(saved, { employerCompanyId: other.id })), /eligible/);
      assert.equal((await guard.get(saved.id)).employerCompanyId, company.id);
      assert.equal(store.collectionForObjectKey('sys-guards').size, 1);
    } finally {
      selection.setValue(previous);
    }
  }, 'panoptes');
});

test('A4a required inverse Reference is checked after relationship persistence, including omission and rollback', async () => {
  await fixture(async ({ store, save, person, user, users }) => {
    const field = entityNode('sysUsers')
      .getChild('metadata')
      .getChild('fieldDefinition')
      .getChild('principalId');
    const existing = field.getChild('required');
    const required = existing ?? field.addChild('required', true);
    const previous = required.getValue();
    required.setValue(true);
    try {
      const count = store.sysUsers.values().length;
      await assert.rejects(user('missing-required-principal'), { code: 'VALIDATION_ERROR' });
      assert.equal(store.sysUsers.values().length, count);
      const principal = await person('Required principal');
      const saved = await user('required-principal', { principalId: principal.id });
      assert.equal(saved.principalId, principal.id);
      await assert.rejects(save(users, update(saved, { principalId: null })), {
        code: 'VALIDATION_ERROR',
      });
      assert.equal((await users.get(saved.id)).principalId, principal.id);
    } finally {
      if (existing) required.setValue(previous);
      else required.delete();
    }
  });
});

test('A4a.2 legacy and independent Saving share contact natural identities', async () => {
  await fixture(async ({ store, principals, save, person }) => {
    const legacy = await principals.create(
      {
        name: 'Legacy',
        principalType: 'Person',
        enabled: true,
        relatedChanges: {
          emailAddresses: { current: ['Example@Example.test'] },
          telephoneNumbers: { current: [{ countryCode: '+30', number: '210 123 4567' }] },
          addresses: {
            current: [{ addressLine1: 'Example  Street', city: 'Athens', country: 'Greece' }],
          },
        },
      },
      SYSTEM_AUDIT_ACTOR,
    );
    const modern = await person('Modern');
    await save(principals, {
      ...update(modern, {}),
      relatedCollections: {
        emailAddresses: { rows: [{ address: 'example@example.test' }] },
        telephoneNumbers: { rows: [{ countryCode: '+30', number: '2101234567' }] },
        addresses: {
          rows: [{ addressLine1: 'example street', city: 'athens', country: 'greece' }],
        },
      },
    });
    for (const [targetKey, linkKey] of [
      ['sys-email-addresses', 'sys-principal-email-addresses'],
      ['sys-telephone-numbers', 'sys-principal-telephone-numbers'],
      ['sys-addresses', 'sys-principal-addresses'],
    ]) {
      assert.equal(store.collectionForObjectKey(targetKey).size, 1, targetKey);
      assert.equal(store.collectionForObjectKey(linkKey).size, 2, linkKey);
      assert.deepEqual(
        new Set([...store.collectionForObjectKey(linkKey).values()].map((row) => row.principalId)),
        new Set([legacy.id, modern.id]),
      );
    }
  });
});

// Synthetic declarations are confined to each test. No production Entity's
// field set or relationship topology is changed by the implementation.
function addTestPrincipalExtensionFields(definitions) {
  const declared =
    allManatOSSubsystemMetadata.surveillance.entityExtensions['sys-principals'].fieldDefinition;
  const runtime = entityNode('sysPrincipals').getChild('metadata').getChild('fieldDefinition');
  const nodes = [];
  for (const [key, definition] of Object.entries(definitions)) {
    assert.equal(Object.hasOwn(declared, key), false);
    const field = { key, label: key, order: 80, nullable: true, ...definition };
    declared[key] = field;
    nodes.push(runtime.addChild(key, field));
  }
  return () => {
    for (const node of nodes) node.delete();
    for (const key of Object.keys(definitions)) delete declared[key];
  };
}

test('A4b.1 inverse Reference resolves both physical extension endpoints before deriving its value', async () => {
  await fixture(async ({ store, save, principals }) => {
    const removeFields = addTestPrincipalExtensionFields({
      testCode: { type: 'string', unique: true },
      testLink: { type: 'string' },
      testInverse: {
        type: 'reference',
        persistent: false,
        inverseRelationship: { objectKey: 'sys-principals', relationship: 'testLink' },
      },
    });
    const relation = entityNode('sysPrincipals')
      .getChild('metadata')
      .getChild('relationships')
      .addChild('testLink', {
        fields: ['testLink'],
        references: { objectKey: 'sys-principals', fields: ['testCode'] },
        cardinality: 'one-to-one',
      });
    try {
      const target = await save(
        principals,
        create({
          name: 'Extension target',
          principalType: 'Company',
          testCode: 'target',
        }),
      );
      const source = await save(
        principals,
        create({
          name: 'Extension source',
          principalType: 'Company',
          testCode: 'source',
        }),
      );
      assert.equal(target.testInverse, null);
      const linked = await save(principals, update(target, { testInverse: source.id }));
      assert.equal(linked.testInverse, source.id);
      assert.equal((await principals.get(target.id)).testInverse, source.id);
      assert.equal((await principals.get(source.id)).testLink, 'target');
      const physical = store.extensionRecord('principals_panoptes', source.id);
      assert.equal(physical.testLink, 'target');
      assert.equal(Object.hasOwn(physical, 'testInverse'), false);
      assert.equal(Object.hasOwn(await store.sysPrincipals.getById(source.id), 'testLink'), false);
      const cleared = await save(principals, update(linked, { testInverse: null }));
      assert.equal(cleared.testInverse, null);
      assert.equal(store.extensionRecord('principals_panoptes', source.id).testLink, null);
    } finally {
      relation.delete();
      removeFields();
    }
  }, 'panoptes');
});

test('A4b.1 an extension inverse without storage is saved through the physical owner', async () => {
  await fixture(async ({ store, save, user, users, person }) => {
    const extensions = allManatOSSubsystemMetadata.surveillance.entityExtensions;
    assert.equal(Object.hasOwn(extensions, 'sys-users'), false);
    const field = {
      key: 'testPrincipalId',
      label: 'Test inverse',
      order: 80,
      type: 'reference',
      persistent: false,
      nullable: true,
      inverseRelationship: { objectKey: 'sys-principals', relationship: 'user' },
    };
    extensions['sys-users'] = { fieldDefinition: { testPrincipalId: field } };
    const node = entityNode('sysUsers')
      .getChild('metadata')
      .getChild('fieldDefinition')
      .addChild(field.key, field);
    try {
      const principal = await person('Extension inverse');
      const account = await user('extension-inverse', { testPrincipalId: principal.id });
      assert.equal(account.testPrincipalId, principal.id);
      assert.equal(account.principalId, principal.id);
      assert.equal((await store.sysPrincipals.getById(principal.id)).userId, account.id);
      assert.equal(Object.hasOwn(await store.sysUsers.getById(account.id), field.key), false);
      const cleared = await save(users, update(account, { testPrincipalId: null }));
      assert.equal(cleared.testPrincipalId, null);
      assert.equal(cleared.principalId, null);
    } finally {
      node.delete();
      delete extensions['sys-users'];
    }
  }, 'panoptes');
});

test('A4b.1 extension-backed child membership is consistent across Create, Loading, revisions and unlink', async () => {
  await fixture(async ({ store, save, principals }) => {
    const removeFields = addTestPrincipalExtensionFields({
      testCode: { type: 'string', unique: true },
      testParentCode: { type: 'string' },
    });
    const relation = entityNode('sysPrincipals')
      .getChild('metadata')
      .getChild('relationships')
      .getChild('parent');
    const field = relation.getChild('fields').getChild(0);
    const target = relation.getChild('references').getChild('fields').getChild(0);
    const policy = relation.getChild('policies').addChild('collectionWrite', {
      kind: 'children',
      remove: 'unlink',
    });
    const collection = addTestCollection(
      'sysPrincipals',
      'testExtensionChildren',
      'sys-principals',
      'parent',
      'testParentCode',
      'testCode',
    );
    const confirmation = relation.getChild('policies').getChild('delete').getChild('confirmation');
    const beforeConfirmation = confirmation.getValue();
    confirmation.setValue('silent');
    const beforeField = field.getValue();
    const beforeTarget = target.getValue();
    field.setValue('testParentCode');
    target.setValue('testCode');
    try {
      const saved = await save(principals, {
        ...create({ name: 'Extension parent', principalType: 'Company', testCode: 'owner' }),
        relatedCollections: {
          testExtensionChildren: {
            rows: [
              {
                name: 'Extension child',
                principalType: 'Company',
                testCode: 'child',
              },
            ],
          },
        },
      });
      const child = [...store.collectionForObjectKey('sys-principals').values()].find(
        (row) => row.name === 'Extension child',
      );
      assert.ok(child);
      assert.equal(Object.hasOwn(child, 'testParentCode'), false);
      assert.equal(store.extensionRecord('principals_panoptes', child.id).testParentCode, 'owner');
      const owner = await principals.get(saved.id);
      const ui = apiContextRuntime.entityUIMetadata(principals.metadata.key);
      const declaration = ui.record.relatedCollections.testExtensionChildren;
      const binding = relatedCollectionBinding(principals.metadata.key, declaration);
      assert.deepEqual(binding.relationship.fields, ['testParentCode']);
      assert.deepEqual(binding.relationship.references.fields, ['testCode']);
      const matches = (row) => relationshipCandidateMatches(binding, 'inverse', owner, row);
      assert.deepEqual(
        [...principals.matchingRelated(matches, binding.relationship.fields)],
        [...principals.matchingRelated(matches)],
      );
      assert.deepEqual(
        [...principals.matchingRelated(matches, binding.relationship.fields)].map((row) => row.id),
        [child.id],
      );
      assert.deepEqual(
        (
          await principals.selectAuthorizedRelated(
            matches,
            async (rows) => rows,
            binding.relationship.fields,
          )
        ).map((row) => row.id),
        [child.id],
      );
      // A membership-only extension update must invalidate the old aggregate revision.
      await store.executeTransaction(() => {
        store.writeExtensionRecord('principals_panoptes', child.id, { testParentCode: null });
      });
      await assert.rejects(
        save(principals, {
          ...update(saved, {}),
          relatedCollections: { testExtensionChildren: { rows: [] } },
        }),
        { code: 'RECORD_SAVE_REVISION_CONFLICT' },
      );
      await store.executeTransaction(() => {
        store.writeExtensionRecord('principals_panoptes', child.id, { testParentCode: 'owner' });
      });
      const cleared = await save(principals, {
        ...update(saved, {}),
        relatedCollections: { testExtensionChildren: { rows: [] } },
      });
      assert.equal(store.extensionRecord('principals_panoptes', child.id).testParentCode, null);
      assert.ok(await principals.get(child.id));
      assert.notEqual(cleared.__recordRevision, saved.__recordRevision);
      // Deletion planning must also match extension-backed dependent endpoints.
      policy.setValue({ kind: 'children', remove: 'delete' });
      const root = await save(principals, {
        ...update(cleared, {}),
        relatedCollections: {
          testExtensionChildren: {
            rows: [
              {
                name: 'Extension deleted child',
                principalType: 'Company',
                testCode: 'delete-child',
              },
            ],
          },
        },
      });
      const deleted = [...store.collectionForObjectKey('sys-principals').values()].find(
        (row) => row.name === 'Extension deleted child',
      );
      const dependent = await save(
        principals,
        create({
          name: 'Extension dependent',
          principalType: 'Company',
          testCode: 'dependent',
          testParentCode: 'delete-child',
        }),
      );
      const deletion = {
        ...update(root, {}),
        relatedCollections: { testExtensionChildren: { rows: [] } },
      };
      await assert.rejects(
        save(principals, deletion, undefined, async (action, key, record) => {
          if (action === 'update' && key === principals.metadata.key && record?.id === dependent.id)
            throw new Error('Denied dependent');
        }),
        /Denied dependent/,
      );
      assert.ok(await principals.get(deleted.id));
      assert.equal((await principals.get(dependent.id)).testParentCode, 'delete-child');
      await save(principals, deletion);
      assert.equal(await principals.get(deleted.id), null);
      assert.equal(store.extensionRecord('principals_panoptes', deleted.id), null);
      assert.equal((await principals.get(dependent.id)).testParentCode, null);
    } finally {
      collection.delete();
      policy.delete();
      field.setValue(beforeField);
      target.setValue(beforeTarget);
      confirmation.setValue(beforeConfirmation);
      removeFields();
    }
  }, 'panoptes');
});

test('A4b.1 junction Loading and Saving resolve the declared target through an extension key', async () => {
  await fixture(async ({ store, save, person, principals, services, authorization, subject }) => {
    const removeFields = addTestPrincipalExtensionFields({
      testBridgeKey: { type: 'guid', unique: true },
    });
    const guard = services.get('sys-guards');
    const metadata = entityNode('sysGuards').getChild('metadata');
    const relationships = metadata.getChild('relationships');
    const target = relationships
      .getChild('employer')
      .getChild('references')
      .getChild('fields')
      .getChild(0);
    const policy = relationships
      .getChild('principal')
      .getChild('policies')
      .addChild('collectionWrite', {
        kind: 'junction',
        targetRelationship: 'employer',
        linkKeyField: 'name',
      });
    const namePolicy = metadata
      .getChild('fieldDefinition')
      .getChild('name')
      .addChild('readOnly', true);
    const collection = addTestCollection(
      'sysPrincipals',
      'testEmployers',
      'sys-guards',
      'principal',
      'principalId',
    );
    collection.setValue({ ...collection.getValue(), relatedEntityKey: 'sys-principals' });
    const oldTarget = target.getValue();
    target.setValue('testBridgeKey');
    try {
      const owner = await person('Junction owner');
      const company = await save(
        principals,
        create({
          name: 'Junction company',
          principalType: 'Company',
        }),
      );
      // The effective GUID differs from the physical base ID. Neither base CRUD
      // nor the HTTP boundary may validate this as a reference to the base ID.
      const bridgeKey = randomUUID();
      await save(principals, update(company, { testBridgeKey: bridgeKey }));
      const saved = await save(principals, {
        ...update(owner, {}),
        relatedCollections: { testEmployers: { rows: [{ id: company.id }] } },
      });
      const link = [...store.collectionForObjectKey('sys-guards').values()][0];
      assert.equal(link.principalId, owner.id);
      assert.equal(link.employerCompanyId, bridgeKey);
      await assert.rejects(
        save(
          guard,
          update(
            {
              id: link.id,
              __recordRevision: recordSavingRevision(
                guard.metadata.key,
                'panoptes',
                sanitize(await guard.get(link.id), guard.metadata),
              ),
            },
            { employerCompanyId: company.id },
          ),
        ),
      );
      assert.equal((await guard.get(link.id)).employerCompanyId, bridgeKey);
      const readTarget = (key, id) => services.get(key).get(id);
      let bridgeChecks = 0;
      const readBridgeTarget = async (key, fields, _subject, canRead) => {
        assert.equal(typeof canRead, 'function');
        const rows = await services.get(key).selectAuthorizedRelated(
          (row) => Object.entries(fields).every(([field, value]) => Object.is(row[field], value)),
          (items) =>
            items.filter((item) => {
              bridgeChecks++;
              return canRead(item);
            }),
        );
        return rows.length === 1 ? rows[0] : null;
      };
      const readers = new Map([
        [
          'sys-guards',
          (query) =>
            collectAuthorizedRelatedCandidates(
              query,
              guard.matchingRelated((row) =>
                relationshipCandidateMatches(query.binding, 'inverse', query.owner, row),
              ),
            ),
        ],
      ]);
      const result = await resolveRelatedCollections(
        principals.metadata.key,
        await principals.get(owner.id),
        apiContextRuntime.entityUIMetadata(principals.metadata.key),
        'testEmployers',
        readers,
        subject,
        undefined,
        authorization,
        readTarget,
        readBridgeTarget,
      );
      assert.ok(bridgeChecks > 0);
      assert.equal(result.testEmployers.complete, true, result.testEmployers.error);
      assert.deepEqual(
        result.testEmployers.rows.map((row) => row.id),
        [company.id],
      );
      assert.equal(result.testEmployers.rows[0].__relationshipId, link.id);
      await save(principals, {
        ...update(saved, {}),
        relatedCollections: { testEmployers: { rows: [] } },
      });
      assert.equal(await guard.get(link.id), null);
      assert.ok(await principals.get(company.id));
    } finally {
      collection.delete();
      namePolicy.delete();
      policy.delete();
      target.setValue(oldTarget);
      removeFields();
    }
  }, 'panoptes');
});

test('A4b.2 editable child Save and Loading return only authorized canonical picture descriptors', async () => {
  await fixture(async ({ store, save, principals, services, authorization, subject }) => {
    const removeFields = addTestPrincipalExtensionFields({
      testPictures: { type: 'pictures' },
      testPrivatePictures: { type: 'pictures', sensitive: true },
    });
    const policy = entityNode('sysPrincipals')
      .getChild('metadata')
      .getChild('relationships')
      .getChild('parent')
      .getChild('policies')
      .addChild('collectionWrite', { kind: 'children', remove: 'unlink' });
    const collection = addTestCollection(
      'sysPrincipals',
      'testChildren',
      'sys-principals',
      'parent',
      'parentId',
    );
    const image = {
      contentType: 'image/png',
      dataBase64:
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
    };
    try {
      const owner = await save(principals, create({ name: 'Owner', principalType: 'Company' }));
      let deniedId;
      const readers = new Map([
        [
          principals.metadata.key,
          (query) =>
            collectAuthorizedRelatedCandidates(
              {
                ...query,
                present: async (row) =>
                  row.id !== deniedId &&
                  (await authorization.can('read', subject, principals.metadata.key, row))
                    ? query.present(row)
                    : null,
              },
              principals.matchingRelated((row) =>
                relationshipCandidateMatches(query.binding, 'inverse', query.owner, row),
              ),
            ),
        ],
      ]);
      const load = (record, keys = ['testChildren']) =>
        resolveRelatedCollections(
          principals.metadata.key,
          record,
          apiContextRuntime.entityUIMetadata(principals.metadata.key),
          keys.join(','),
          readers,
          subject,
        );
      const actor = { userId: subject.userId, userName: subject.userName, source: 'user' };
      const saveChildren = (root, rows) =>
        principals.saveIndependentRecord(
          { ...update(root, {}), relatedCollections: { testChildren: { rows } } },
          actor,
          {
            authorizeRead: (record) =>
              authorization.assertCan('read', subject, principals.metadata.key, record),
            persist: (current, values) => principals.persistSavingBase(current, values, actor),
            collectionAccess: {
              services,
              authorizeOwnerMutation: (metadata) =>
                authorization.assertOwnerSupportingMutation(subject, metadata),
              authorize: (action, key, record) =>
                authorization.assertCan(action, subject, key, record),
            },
            readRelatedCollections: load,
          },
        );
      const initial = await saveChildren(owner, [
        {
          name: 'Child',
          principalType: 'Company',
          photo: image,
          testPictures: [{ ...image }, { ...image }],
        },
      ]);
      const child = initial.relatedCollections.testChildren.rows[0];
      const actual = await principals.get(child.id);
      assert.deepEqual(child.photo, actual.photo);
      assert.deepEqual(child.testPictures, actual.testPictures);
      assert.equal(Object.hasOwn(child.photo, 'dataBase64'), false);
      assert.deepEqual((await load(await principals.get(owner.id))).testChildren.rows[0], child);
      deniedId = child.id;
      assert.deepEqual((await load(await principals.get(owner.id))).testChildren.rows, []);
      deniedId = undefined;
      const [first, second] = child.testPictures;
      const changed = await saveChildren(initial, [
        { id: child.id, photo: null, testPictures: [{ id: second.id }, { id: first.id }] },
      ]);
      const projected = changed.relatedCollections.testChildren.rows[0];
      assert.equal(projected.photo, null);
      assert.deepEqual(projected.testPictures, [second, first]);
      const cleared = await saveChildren(changed, [{ id: child.id, testPictures: [] }]);
      assert.deepEqual(cleared.relatedCollections.testChildren.rows[0].testPictures, []);
      // Even if private storage contains a resource descriptor, it must not be projected.
      await store.executeTransaction(() => {
        store.writeExtensionRecord('principals_panoptes', child.id, {
          testPrivatePictures: [first],
          testPictures: [{ ...second, dataBase64: 'private' }],
        });
      });
      const visible = (await load(await principals.get(owner.id))).testChildren.rows[0];
      assert.equal(Object.hasOwn(visible, 'testPrivatePictures'), false);
      assert.deepEqual(visible.testPictures, [second]);
      policy.delete();
      const informational = (await load(await principals.get(owner.id))).testChildren.rows[0];
      assert.equal(Object.hasOwn(informational, 'photo'), false);
      assert.equal(Object.hasOwn(informational, 'testPictures'), false);
      assert.equal(Object.hasOwn(informational, 'testPrivatePictures'), false);
    } finally {
      collection.delete();
      if (policy.getParent()) policy.delete();
      removeFields();
    }
  }, 'panoptes');
});

test('A4b.3 an omitted effective default is not restored by legacy base Create', async () => {
  await fixture(async ({ store, save, services }) => {
    const applications = services.get('sys-applications');
    const field = entityNode('sysApplications')
      .getChild('metadata')
      .getChild('fieldDefinition')
      .getChild('version');
    const declaration = field.getChild('createDefaultValue');
    const original = declaration.getValue();
    declaration.delete();
    try {
      const created = await save(
        applications,
        create({ name: 'No default', fullName: 'No effective version default' }),
      );
      assert.equal(created.version, undefined);
      assert.equal(
        Object.hasOwn(await store.sysApplications.getById(created.id), 'version'),
        false,
      );
      const explicit = await save(
        applications,
        create({ name: 'Explicit version', fullName: 'Explicit version', version: '2.1.0' }),
      );
      assert.equal(explicit.version, '2.1.0');
      const legacy = await applications.create(
        { name: 'Legacy version', fullName: 'Legacy version' },
        SYSTEM_AUDIT_ACTOR,
      );
      assert.equal(legacy.version, original);
    } finally {
      field.addChild('createDefaultValue', original);
    }
  });
});

test('A4b.3 Save normalizes ordinary values once with effective metadata, not base CRUD metadata', async () => {
  await fixture(async ({ store, save, principals, users }) => {
    const normalizers = ['sysPrincipals', 'sysUsers'].map((name) =>
      entityNode(name)
        .getChild('metadata')
        .getChild('fieldDefinition')
        .getChild('firstName')
        .getChild('normalize')
        .getChild('expression'),
    );
    const originals = normalizers.map((node) => node.getValue());
    try {
      for (const node of normalizers) node.setValue("Concatenate([value, 'x'], '')");
      const principal = await save(
        principals,
        create({ name: 'Normalized person', principalType: 'Person', firstName: 'alpha' }),
      );
      assert.equal(principal.firstName, 'alphax');
      const updatedPrincipal = await save(principals, update(principal, { firstName: 'beta' }));
      assert.equal(updatedPrincipal.firstName, 'betax');
      assert.equal((await store.sysPrincipals.getById(principal.id)).firstName, 'betax');
      const user = await save(
        users,
        create({
          name: 'normalizeduser',
          email: 'normalized@example.test',
          role: SysBOUserRole.User,
          firstName: 'gamma',
        }),
      );
      assert.equal(user.firstName, 'gammax');
      const updatedUser = await save(users, update(user, { firstName: 'delta' }));
      assert.equal(updatedUser.firstName, 'deltax');
      assert.equal((await store.sysUsers.getById(user.id)).firstName, 'deltax');
    } finally {
      normalizers.forEach((node, index) => node.setValue(originals[index]));
    }
  });
});

test('A4c.1 effective unique Fields share repository comparison and roll back failed Save', async () => {
  await fixture(async ({ store, save, principals }) => {
    const removeFields = addTestPrincipalExtensionFields({
      testUniqueCode: { type: 'string', unique: true },
    });
    const company = (name, code) =>
      create({ name, principalType: 'Company', testUniqueCode: code });
    try {
      const first = await save(principals, company('Unique first', 'Alpha'));
      const second = await save(principals, company('Unique second', 'Beta'));
      const duplicateCreate = company('Unique duplicate', '  aLPHA  ');
      await assert.rejects(save(principals, duplicateCreate), { code: 'DUPLICATE_BO_VALUE' });
      assert.equal(store.recordSavingReceipt(duplicateCreate.submissionId), undefined);
      assert.equal(store.sysPrincipals.values().length, 2);
      const duplicateUpdate = update(second, { name: 'Must roll back', testUniqueCode: 'ALPHA' });
      await assert.rejects(save(principals, duplicateUpdate), { code: 'DUPLICATE_BO_VALUE' });
      assert.equal(store.recordSavingReceipt(duplicateUpdate.submissionId), undefined);
      assert.equal((await principals.get(second.id)).name, 'Unique second');
      assert.equal(store.extensionRecord('principals_panoptes', second.id).testUniqueCode, 'Beta');
      const same = await save(principals, update(first, { testUniqueCode: 'alpha' }));
      assert.equal(same.testUniqueCode, 'alpha');
      const cleared = await save(principals, update(same, { testUniqueCode: null }));
      assert.equal(cleared.testUniqueCode, null);
      await save(principals, company('Another nullable unique', null));
      await save(principals, company('Reused unique code', 'Alpha'));
      // A corrupted historical duplicate must not be hidden by finding the
      // updated row first (the current row is excluded before comparison).
      await store.executeTransaction(() => {
        store.writeExtensionRecord('principals_panoptes', second.id, { testUniqueCode: 'alpha' });
      });
      const conflicting = await principals.get(second.id);
      const revision = principals.savingRevision(sanitize(conflicting, principals.metadata));
      await assert.rejects(
        save(
          principals,
          update({ ...conflicting, __recordRevision: revision }, { enabled: false }),
        ),
        { code: 'DUPLICATE_BO_VALUE' },
      );
    } finally {
      removeFields();
    }
  }, 'panoptes');
});

test('A4c.1 changed referenced extension keys are rejected until dependent rows are unlinked', async () => {
  await fixture(async ({ store, save, principals }) => {
    const removeFields = addTestPrincipalExtensionFields({
      testCode: { type: 'string', unique: true },
      testParentCode: { type: 'string' },
    });
    // New effective relationship, not an override of a static relationship.
    const relation = entityNode('sysPrincipals')
      .getChild('metadata')
      .getChild('relationships')
      .addChild('testParentCode', {
        fields: ['testParentCode'],
        references: { objectKey: 'sys-principals', fields: ['testCode'] },
        cardinality: 'many-to-one',
        policies: { delete: { action: 'set-null' } },
      });
    try {
      const parent = await save(
        principals,
        create({
          name: 'Referenced parent',
          principalType: 'Company',
          testCode: 'parent',
        }),
      );
      const child = await save(
        principals,
        create({
          name: 'Referenced child',
          principalType: 'Company',
          testParentCode: 'parent',
        }),
      );
      const unchanged = await save(principals, update(parent, { enabled: false }));
      for (const testCode of ['different', null, 'PARENT']) {
        const payload = update(unchanged, { name: 'Must roll back', testCode });
        await assert.rejects(save(principals, payload), {
          code: 'RECORD_SAVE_REFERENCED_ENDPOINT_CONFLICT',
        });
        assert.equal(store.recordSavingReceipt(payload.submissionId), undefined);
        assert.equal((await principals.get(parent.id)).name, 'Referenced parent');
        assert.equal(store.extensionRecord('principals_panoptes', parent.id).testCode, 'parent');
        assert.equal((await principals.get(child.id)).testParentCode, 'parent');
      }
      await save(principals, update(child, { testParentCode: null }));
      const renamed = await save(principals, update(unchanged, { testCode: 'different' }));
      assert.equal(renamed.testCode, 'different');
    } finally {
      relation.delete();
      removeFields();
    }
  }, 'panoptes');
});

test('A4c.1 referenced composite endpoints use the whole canonical tuple', async () => {
  await fixture(async ({ store, save, principals }) => {
    const removeFields = addTestPrincipalExtensionFields({
      testRegion: { type: 'string' },
      testCode: { type: 'string' },
      testParentRegion: { type: 'string' },
      testParentCode: { type: 'string' },
    });
    const relation = entityNode('sysPrincipals')
      .getChild('metadata')
      .getChild('relationships')
      .addChild('testCompositeParent', {
        fields: ['testParentRegion', 'testParentCode'],
        references: { objectKey: 'sys-principals', fields: ['testRegion', 'testCode'] },
        cardinality: 'many-to-one',
      });
    try {
      const parent = await save(
        principals,
        create({
          name: 'Composite parent',
          principalType: 'Company',
          testRegion: 'north',
          testCode: '1',
        }),
      );
      const unrelated = await save(
        principals,
        create({
          name: 'Unrelated tuple',
          principalType: 'Company',
          testRegion: 'south',
          testCode: '1',
        }),
      );
      await save(
        principals,
        create({
          name: 'Composite child',
          principalType: 'Company',
          testParentRegion: 'north',
          testParentCode: '1',
        }),
      );
      await assert.rejects(save(principals, update(parent, { testRegion: 'east' })), {
        code: 'RECORD_SAVE_REFERENCED_ENDPOINT_CONFLICT',
      });
      const changed = await save(principals, update(unrelated, { testCode: '2' }));
      assert.equal(changed.testCode, '2');
      assert.equal(store.extensionRecord('principals_panoptes', parent.id).testRegion, 'north');
    } finally {
      relation.delete();
      removeFields();
    }
  }, 'panoptes');
});

test('A4c.1 duplicate effective child keys roll back the entire independent aggregate', async () => {
  await fixture(async ({ store, save, principals }) => {
    const removeFields = addTestPrincipalExtensionFields({
      testUniqueCode: { type: 'string', unique: true },
    });
    const policy = entityNode('sysPrincipals')
      .getChild('metadata')
      .getChild('relationships')
      .getChild('parent')
      .getChild('policies')
      .addChild('collectionWrite', {
        kind: 'children',
        remove: 'unlink',
      });
    const collection = addTestCollection(
      'sysPrincipals',
      'testUniqueChildren',
      'sys-principals',
      'parent',
      'parentId',
    );
    try {
      const payload = {
        ...create({ name: 'Unique owner', principalType: 'Company' }),
        relatedCollections: {
          testUniqueChildren: {
            rows: [
              { name: 'Unique child one', principalType: 'Company', testUniqueCode: 'shared' },
              { name: 'Unique child two', principalType: 'Company', testUniqueCode: 'SHARED' },
            ],
          },
        },
      };
      await assert.rejects(save(principals, payload), { code: 'DUPLICATE_BO_VALUE' });
      assert.equal(store.sysPrincipals.values().length, 0);
      assert.equal(store.recordSavingReceipt(payload.submissionId), undefined);
      const committed = await save(principals, {
        ...payload,
        relatedCollections: {
          testUniqueChildren: {
            rows: [
              { name: 'Unique child one', principalType: 'Company', testUniqueCode: 'shared' },
              { name: 'Unique child two', principalType: 'Company', testUniqueCode: 'different' },
            ],
          },
        },
      });
      assert.ok(committed.id);
      assert.equal(store.sysPrincipals.values().length, 3);
    } finally {
      collection.delete();
      policy.delete();
      removeFields();
    }
  }, 'panoptes');
});

test('A4c.2 managed junction identity confirmation compares canonical normalized values', async () => {
  await fixture(async ({ store, save, person, principals }) => {
    const field = entityNode('sysPrincipalEmailAddresses')
      .getChild('metadata')
      .getChild('fieldDefinition')
      .getChild('name');
    const normalization = field.addChild('normalize', {
      expression: "Concatenate([value, 'x'], '')",
    });
    try {
      const owner = await person('Normalized link');
      const saved = await save(principals, {
        ...update(owner, {}),
        relatedCollections: { emailAddresses: { rows: [{ address: 'example@example.test' }] } },
      });
      const email = [...store.collectionForObjectKey('sys-email-addresses').values()][0];
      const link = [...store.collectionForObjectKey('sys-principal-email-addresses').values()][0];
      assert.equal(link.name, `${owner.id}:${email.id}x`);
      await save(principals, {
        ...update(saved, {}),
        relatedCollections: { emailAddresses: { rows: [{ id: email.id }] } },
      });
      assert.equal(store.collectionForObjectKey('sys-principal-email-addresses').size, 1);
    } finally {
      normalization.delete();
    }
  });
});

test('A4c.2 junction target identity and persistence reuse the same normalized input', async () => {
  await fixture(async ({ store, save, person, principals }) => {
    const fields = entityNode('sysAddresses').getChild('metadata').getChild('fieldDefinition');
    const normalization = fields
      .getChild('addressLine1')
      .getChild('normalize')
      .getChild('expression');
    const previousNormalization = normalization.getValue();
    normalization.setValue("Concatenate([value, 'x'], '')");
    const keyNormalization = fields.getChild('name').addChild('normalize', {
      expression: "Concatenate([value, 'key'], '')",
    });
    try {
      const first = await person('First normalized address');
      const second = await person('Second normalized address');
      const row = { addressLine1: 'Street', city: 'Athens', country: 'Greece' };
      const saved = await save(principals, {
        ...update(first, {}),
        relatedCollections: { addresses: { rows: [row] } },
      });
      await save(principals, {
        ...update(second, {}),
        relatedCollections: { addresses: { rows: [row] } },
      });
      const addresses = store.collectionForObjectKey('sys-addresses');
      assert.equal(addresses.size, 1);
      const original = [...addresses.values()][0];
      assert.equal(original.addressLine1, 'Streetx');
      assert.ok(original.name.endsWith('key'));
      assert.equal(store.collectionForObjectKey('sys-principal-addresses').size, 2);
      await save(principals, {
        ...update(saved, {}),
        relatedCollections: {
          addresses: { rows: [{ id: original.id, city: 'Patras', addressLine1: 'Streetx' }] },
        },
      });
      assert.equal(addresses.size, 2);
      const replacement = [...addresses.values()].find((address) => address.city === 'Patras');
      assert.equal(replacement.addressLine1, 'Streetx');
      assert.equal(addresses.get(original.id).city, 'Athens');
      assert.equal(store.collectionForObjectKey('sys-principal-addresses').size, 2);
    } finally {
      keyNormalization.delete();
      normalization.setValue(previousNormalization);
    }
  });
});

test('A4c.2 reference authorization cannot be acquired through the proposed write itself', async () => {
  await fixture(async ({ store, save, principals, person, user, authorization }) => {
    const first = await save(
      principals,
      create({ name: 'First organization', principalType: 'Company' }),
    );
    const second = await save(
      principals,
      create({ name: 'Second organization', principalType: 'Company' }),
    );
    const account = await user('scope-test');
    const member = await person('Scope member', { parentId: first.id, userId: account.id });
    const subject = { userId: account.id, userName: account.name, role: SysBOUserRole.User };
    const actor = { userId: account.id, userName: account.name, source: 'user' };
    // Make this an authorized source update, without granting target access.
    await principals.update(member.id, { description: 'Owned record' }, actor);
    const current = await principals.get(member.id);
    assert.equal(
      await authorization.can('update', subject, principals.metadata.key, current),
      true,
    );
    assert.equal(await authorization.can('read', subject, principals.metadata.key, current), true);
    assert.equal(await authorization.can('read', subject, principals.metadata.key, second), false);
    const payload = update(
      {
        id: current.id,
        __recordRevision: recordSavingRevision(
          principals.metadata.key,
          'protocrm',
          sanitize(current, principals.metadata),
        ),
      },
      { parentId: second.id },
    );
    await assert.rejects(
      principals.saveIndependentRecord(payload, actor, {
        authorizeRead: (record) =>
          authorization.assertCan('read', subject, principals.metadata.key, record),
        authorizeReference: (key, record) => authorization.assertCan('read', subject, key, record),
        authorizeWrite: (before) =>
          authorization.assertCan('update', subject, principals.metadata.key, before),
        persist: (before, values) => principals.persistSavingBase(before, values, actor),
      }),
      { code: 'FORBIDDEN' },
    );
    assert.equal((await principals.get(member.id)).parentId, first.id);
    assert.equal(store.recordSavingReceipt(payload.submissionId), undefined);
    await assert.rejects(
      principals.saveIndependentRecord(payload, actor, {
        authorizeRead: (record) =>
          authorization.assertCan('read', subject, principals.metadata.key, record),
        authorizeWrite: async () => {
          throw new Error('Denied source mutation');
        },
        authorizeReference: async () => assert.fail('Target lookup preceded source authorization'),
        persist: async () => assert.fail('Unauthorized source mutation'),
      }),
      /Denied source mutation/,
    );
  });
});

test('A4c.3 stored endpoint scans expand inverse References only for matching rows', async () => {
  await fixture(async ({ store, users, person, user }) => {
    const owner = await person('Matching owner');
    const account = await user('matching-endpoint', { principalId: owner.id });
    await user('unrelated-endpoint');
    await user('another-endpoint');
    const total = store.collectionForObjectKey('sys-users').size;
    const collectionForObjectKey = store.collectionForObjectKey.bind(store);
    let inverseLookups = 0;
    store.collectionForObjectKey = (key) => {
      if (key === 'sys-principals') inverseLookups++;
      return collectionForObjectKey(key);
    };
    try {
      const matches = (row) => row.id === account.id && row.email === account.email;
      const expected = [...users.matchingRelated(matches)];
      const fullLookups = inverseLookups;
      assert.equal(expected.length, 1);
      assert.equal(expected[0].principalId, owner.id);
      assert.ok(fullLookups >= total);
      inverseLookups = 0;
      const actual = [...users.matchingRelated(matches, ['id', 'email'])];
      assert.deepEqual(actual, expected);
      assert.equal(inverseLookups * total, fullLookups);
      inverseLookups = 0;
      // An inverse endpoint must be projected before matching, even with other stored keys.
      assert.deepEqual(
        [
          ...users.matchingRelated(
            (row) => row.id === account.id && row.principalId === owner.id,
            ['id', 'principalId'],
          ),
        ],
        expected,
      );
      assert.equal(inverseLookups, fullLookups);
      inverseLookups = 0;
      const selected = await users.selectAuthorizedRelated(
        matches,
        async (rows) => {
          assert.equal(rows.length, total);
          assert.ok(rows.every((row) => !Object.hasOwn(row, 'principalId')));
          return rows;
        },
        ['id', 'email'],
      );
      assert.deepEqual(selected, expected);
      assert.equal(inverseLookups * total, fullLookups);
      inverseLookups = 0;
      // Authorization still excludes the matching raw row before projection.
      const denied = await users.selectAuthorizedRelated(
        matches,
        async (rows) => rows.filter((row) => row.id !== account.id),
        ['id', 'email'],
      );
      assert.deepEqual(denied, []);
      assert.equal(inverseLookups, 0);

      // A matching row still fails closed when its inverse endpoint is ambiguous.
      const principals = collectionForObjectKey('sys-principals');
      const duplicateId = randomUUID();
      principals.set(duplicateId, { ...principals.get(owner.id), id: duplicateId });
      try {
        assert.throws(() => [...users.matchingRelated(matches, ['id', 'email'])], {
          code: 'INVERSE_REFERENCE_CARDINALITY',
        });
      } finally {
        principals.delete(duplicateId);
      }
    } finally {
      store.collectionForObjectKey = collectionForObjectKey;
    }
  });
});

test('A4d.1 effective persisted calculation override uses runtime expression', async () => {
  await fixture(async ({ store, save, principals }) => {
    const expression = entityNode('sysPrincipals')
      .getChild('metadata')
      .getChild('fieldDefinition')
      .getChild('name')
      .getChild('calculation')
      .getChild('expression');
    const previous = expression.getValue();
    expression.setValue("'Runtime computed name'");
    try {
      const created = await save(
        principals,
        create({ name: 'Submitted name', principalType: 'Company' }),
      );
      assert.equal(created.name, 'Runtime computed name');
      assert.equal((await store.sysPrincipals.getById(created.id)).name, created.name);
      assert.equal((await principals.get(created.id)).name, created.name);
    } finally {
      expression.setValue(previous);
    }
  }, 'panoptes');
});

test('A4d.1 persisted extension calculations use effective inputs and storage', async () => {
  await fixture(async ({ store, save, principals }) => {
    const removeFields = addTestPrincipalExtensionFields({
      testInput: { type: 'string' },
      testComputed: {
        type: 'string',
        readOnly: true,
        calculation: {
          expression: "testInput == null ? null : Concatenate([testInput, 'computed'], ':')",
          persisted: true,
        },
      },
      testChained: {
        type: 'string',
        readOnly: true,
        calculation: {
          expression: "testComputed == null ? null : Concatenate([testComputed, 'next'], ':')",
          persisted: true,
        },
      },
    });
    try {
      const legacy = await principals.create(
        { name: 'Legacy extension absent', principalType: 'Company' },
        SYSTEM_AUDIT_ACTOR,
      );
      assert.equal((await principals.get(legacy.id)).testComputed, null);
      assert.equal(store.extensionRecord('principals_panoptes', legacy.id), null);
      const created = await save(
        principals,
        create({ name: 'Computed extension', principalType: 'Company', testInput: 'initial' }),
      );
      assert.equal(created.testComputed, 'initial:computed');
      assert.equal(created.testChained, 'initial:computed:next');
      assert.equal(
        store.extensionRecord('principals_panoptes', created.id).testComputed,
        created.testComputed,
      );
      assert.equal(
        store.extensionRecord('principals_panoptes', created.id).testChained,
        created.testChained,
      );
      assert.equal(
        Object.hasOwn(await store.sysPrincipals.getById(created.id), 'testComputed'),
        false,
      );
      assert.equal(store.extensionRecord('principals_panoptes', legacy.id), null);
      const updated = await save(principals, update(created, { testInput: 'next' }));
      assert.equal(updated.testComputed, 'next:computed');
      assert.equal(updated.testChained, 'next:computed:next');
      assert.equal((await principals.get(updated.id)).testChained, updated.testChained);
      const cleared = await save(principals, update(updated, { testInput: null }));
      assert.equal(cleared.testComputed, null);
      assert.equal(cleared.testChained, null);
      assert.equal(store.extensionRecord('principals_panoptes', cleared.id).testComputed, null);
    } finally {
      removeFields();
    }
  }, 'panoptes');
});

test('A4d.1 base calculations use extension values and enforce final unique names', async () => {
  await fixture(async ({ store, save, principals }) => {
    const removeFields = addTestPrincipalExtensionFields({ testInput: { type: 'string' } });
    const expression = entityNode('sysPrincipals')
      .getChild('metadata')
      .getChild('fieldDefinition')
      .getChild('name')
      .getChild('calculation')
      .getChild('expression');
    const previous = expression.getValue();
    expression.setValue("testInput == null ? name : Concatenate([testInput, 'name'], ':')");
    try {
      const first = await save(
        principals,
        create({ name: 'First draft', principalType: 'Company', testInput: 'one' }),
      );
      const second = await save(
        principals,
        create({ name: first.name, principalType: 'Company', testInput: 'two' }),
      );
      assert.equal(first.name, 'one:name');
      assert.equal(second.name, 'two:name');
      const conflict = update(second, { testInput: 'one' });
      await assert.rejects(save(principals, conflict), { code: 'DUPLICATE_BO_VALUE' });
      assert.equal(store.recordSavingReceipt(conflict.submissionId), undefined);
      assert.equal((await store.sysPrincipals.getById(second.id)).name, second.name);
      assert.equal(store.extensionRecord('principals_panoptes', second.id).testInput, 'two');
    } finally {
      expression.setValue(previous);
      removeFields();
    }
  }, 'panoptes');
});

test('A4d.1 persisted calculations traverse effective extension data and refresh dependents', async () => {
  await fixture(async ({ store, save, principals }) => {
    const removeFields = addTestPrincipalExtensionFields({
      testInput: { type: 'string' },
      testInherited: {
        type: 'string',
        readOnly: true,
        calculation: {
          expression:
            "parentId == null ? testInput : TraverseEntity(parentId, 'sys-principals', 'parentId', 'testInput')",
          persisted: true,
        },
      },
    });
    try {
      const parent = await save(
        principals,
        create({ name: 'Calculated parent', principalType: 'Company', testInput: 'initial' }),
      );
      const child = await save(
        principals,
        create({ name: 'Calculated child', principalType: 'Company', parentId: parent.id }),
      );
      assert.equal(child.testInherited, 'initial');
      await save(principals, update(parent, { testInput: 'changed' }));
      assert.equal(store.extensionRecord('principals_panoptes', child.id).testInherited, 'changed');
      assert.equal((await principals.get(child.id)).testInherited, 'changed');
    } finally {
      removeFields();
    }
  }, 'panoptes');
});

test('A4d.1 calculated extension failures roll back both storage owners and receipts', async () => {
  await fixture(async ({ store, save, principals }) => {
    const removeFields = addTestPrincipalExtensionFields({
      testInput: { type: 'string' },
      testComputed: {
        type: 'string',
        readOnly: true,
        unique: true,
        calculation: {
          expression: "testInput == 'invalid' ? 42 : testInput",
          persisted: true,
        },
      },
    });
    try {
      const first = await save(
        principals,
        create({ name: 'First calculated unique', principalType: 'Company', testInput: 'one' }),
      );
      const second = await save(
        principals,
        create({ name: 'Second calculated unique', principalType: 'Company', testInput: 'two' }),
      );
      const original = structuredClone(await store.sysPrincipals.getById(second.id));
      const extension = structuredClone(store.extensionRecord('principals_panoptes', second.id));
      const duplicate = update(second, { description: 'Uncommitted', testInput: 'one' });
      await assert.rejects(save(principals, duplicate), { code: 'DUPLICATE_BO_VALUE' });
      const invalid = update(second, { description: 'Uncommitted', testInput: 'invalid' });
      await assert.rejects(save(principals, invalid), { code: 'VALIDATION_ERROR' });
      for (const payload of [duplicate, invalid])
        assert.equal(store.recordSavingReceipt(payload.submissionId), undefined);
      assert.deepEqual(await store.sysPrincipals.getById(second.id), original);
      assert.deepEqual(store.extensionRecord('principals_panoptes', second.id), extension);
      assert.equal((await principals.get(first.id)).testComputed, 'one');
    } finally {
      removeFields();
    }
  }, 'panoptes');
});

test('A4d.2 unchanged ordinary child Fields retain canonical values while changed Fields normalize', async () => {
  await fixture(async ({ store, save, principals }) => {
    const removeFields = addTestPrincipalExtensionFields({
      testText: { type: 'string', normalize: { expression: "Concatenate([value, 'x'], '')" } },
    });
    const policy = entityNode('sysPrincipals')
      .getChild('metadata')
      .getChild('relationships')
      .getChild('parent')
      .getChild('policies')
      .addChild('collectionWrite', { kind: 'children', remove: 'unlink' });
    const collection = addTestCollection(
      'sysPrincipals',
      'testChildren',
      'sys-principals',
      'parent',
      'parentId',
    );
    try {
      const owner = await save(
        principals,
        create({ name: 'Normalization owner', principalType: 'Company' }),
      );
      const children = (record, rows) =>
        save(principals, {
          ...update(record, {}),
          relatedCollections: { testChildren: { rows } },
        });
      const initial = await children(owner, [
        { name: 'Normalization child', principalType: 'Company', testText: 'a' },
      ]);
      const child = [...store.sysPrincipals.values()].find((row) => row.parentId === owner.id);
      assert.ok(child);
      assert.equal((await principals.get(child.id)).testText, 'ax');
      const modified = await children(initial, [
        { id: child.id, description: 'Other Field changed', testText: 'ax' },
      ]);
      assert.equal((await principals.get(child.id)).testText, 'ax');
      assert.equal((await principals.get(child.id)).description, 'Other Field changed');
      const changed = await children(modified, [{ id: child.id, testText: 'b' }]);
      assert.equal((await principals.get(child.id)).testText, 'bx');
      const unchanged = await children(changed, [{ id: child.id, testText: 'bx' }]);
      assert.equal(store.extensionRecord('principals_panoptes', child.id).testText, 'bx');
      await assert.rejects(children(unchanged, [{ id: child.id, testText: 42 }]), {
        code: 'VALIDATION_ERROR',
      });
      const cleared = await children(unchanged, [{ id: child.id, testText: null }]);
      assert.equal((await principals.get(child.id)).testText, null);
      assert.ok(cleared.__recordRevision);
    } finally {
      collection.delete();
      policy.delete();
      removeFields();
    }
  }, 'panoptes');
});

test('A4d.2 picture resource readers deny sensitive effective Fields before binary access', async () => {
  await fixture(async ({ store, save, principals }) => {
    const removeFields = addTestPrincipalExtensionFields({
      testPhoto: { type: 'picture' },
      testPictures: { type: 'pictures' },
    });
    const fields = entityNode('sysPrincipals').getChild('metadata').getChild('fieldDefinition');
    // Use the physical Field shape used by the runtime catalogue and sanitizer.
    for (const key of ['testPhoto', 'testPictures']) {
      const node = fields.getChild(key);
      const declaration = node.getValue();
      node.setValue(undefined);
      for (const [name, value] of Object.entries(declaration)) node.addChild(name, value);
    }
    const image = {
      contentType: 'image/png',
      dataBase64:
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
    };
    const bytes = Buffer.from(image.dataBase64, 'base64');
    const sensitivity = [];
    try {
      const created = await save(
        principals,
        create({
          name: 'Picture owner',
          principalType: 'Company',
          photo: { ...image },
          testPhoto: { ...image },
          testPictures: [{ ...image }],
        }),
      );
      const pictureId = created.testPictures[0].id;
      assert.deepEqual((await principals.readPicture(created.id, 'photo')).bytes, bytes);
      assert.deepEqual((await principals.readPicture(created.id, 'testPhoto')).bytes, bytes);
      assert.deepEqual(
        (await principals.readPictureItem(created.id, 'testPictures', pictureId)).bytes,
        bytes,
      );
      assert.equal(
        await principals.readPictureItem(created.id, 'testPictures', randomUUID()),
        null,
      );
      for (const key of ['photo', 'testPhoto', 'testPictures']) {
        const field = fields.getChild(key);
        assert.equal(field.getChild('sensitive'), null);
        sensitivity.push(field.addChild('sensitive', true));
      }
      const visible = sanitize(await principals.get(created.id), principals.metadata);
      for (const key of ['photo', 'testPhoto', 'testPictures'])
        assert.equal(Object.hasOwn(visible, key), false);
      let reads = 0;
      const scalarRead = store.readPicture.bind(store);
      const itemRead = store.readPictureItem.bind(store);
      store.readPicture = (...args) => {
        reads++;
        return scalarRead(...args);
      };
      store.readPictureItem = (...args) => {
        reads++;
        return itemRead(...args);
      };
      const outcomes = await Promise.allSettled([
        principals.readPicture(created.id, 'photo'),
        principals.readPicture(created.id, 'testPhoto'),
        principals.readPictureItem(created.id, 'testPictures', pictureId),
      ]);
      assert.deepEqual(
        outcomes.map((result) =>
          result.status === 'rejected' ? result.reason.code : result.status,
        ),
        ['FORBIDDEN', 'FORBIDDEN', 'FORBIDDEN'],
      );
      assert.equal(reads, 0);
      await assert.rejects(principals.readPicture(created.id, 'name'), {
        code: 'VALIDATION_ERROR',
      });
      await assert.rejects(principals.readPictureItem(created.id, 'photo', pictureId), {
        code: 'VALIDATION_ERROR',
      });
    } finally {
      for (const node of sensitivity) node.delete();
      removeFields();
    }
  }, 'panoptes');
});

test('required sensitive pictures are validated internally without disclosing their descriptors', async () => {
  await fixture(async ({ store, save, principals }) => {
    const removeFields = addTestPrincipalExtensionFields({
      testPhoto: { type: 'picture' },
      testPictures: { type: 'pictures' },
    });
    const fields = entityNode('sysPrincipals').getChild('metadata').getChild('fieldDefinition');
    for (const key of ['testPhoto', 'testPictures']) {
      const node = fields.getChild(key);
      const declaration = node.getValue();
      node.setValue(undefined);
      for (const [name, value] of Object.entries(declaration)) node.addChild(name, value);
    }
    const image = {
      contentType: 'image/png',
      dataBase64:
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
    };
    try {
      const populated = await save(
        principals,
        create({
          name: 'Populated pictures',
          principalType: 'Company',
          photo: { ...image },
          testPhoto: { ...image },
          testPictures: [{ ...image }],
        }),
      );
      const empty = await save(
        principals,
        create({ name: 'Missing pictures', principalType: 'Company' }),
      );
      for (const key of ['photo', 'testPhoto', 'testPictures']) {
        const field = fields.getChild(key);
        const required = field.getChild('required');
        const previousRequired = required?.getValue();
        const requiredNode = required ?? field.addChild('required', true);
        requiredNode.setValue(true);
        const sensitive = field.addChild('sensitive', true);
        try {
          const before = (await principals.get(populated.id))[key];
          const payload = update(await refreshedRecord(principals, populated), {
            name: `Updated ${key}`,
          });
          const saved = await save(principals, payload);
          assert.equal(saved.name, `Updated ${key}`);
          assert.equal(Object.hasOwn(saved, key), false);
          assert.equal(Object.hasOwn(await save(principals, payload), key), false);
          assert.deepEqual((await principals.get(populated.id))[key], before);
          const missing = update(await refreshedRecord(principals, empty), {
            name: `Rejected ${key}`,
          });
          await assert.rejects(save(principals, missing), {
            code: 'VALIDATION_ERROR',
            message: 'A required picture is missing.',
          });
          assert.equal((await principals.get(empty.id)).name, empty.name);
          assert.equal(store.recordSavingReceipt(missing.submissionId), undefined);
          await assert.rejects(
            save(principals, update(await refreshedRecord(principals, populated), { [key]: null })),
            { code: 'VALIDATION_ERROR' },
          );
          assert.deepEqual((await principals.get(populated.id))[key], before);
        } finally {
          sensitive.delete();
          if (required) required.setValue(previousRequired);
          else requiredNode.delete();
        }
      }
    } finally {
      removeFields();
    }
  }, 'panoptes');
});

test('A4d.3 cardinality and unique-through scans skip unrelated inverse projections', async () => {
  await fixture(async ({ store, user, person }) => {
    const target = await person('Cardinality target');
    const account = await user('cardinality-source');
    const other = await user('cardinality-other');
    await user('cardinality-unrelated');
    const users = store.collectionForObjectKey('sys-users');
    const actual = users.get(account.id);
    const record = { ...actual, name: target.id };
    const metadata = apiContextRuntime.entityMetadata('sys-users');
    const relation = {
      fields: ['name'],
      references: { objectKey: 'sys-principals', fields: ['id'] },
    };
    const cardinality = { ...relation, cardinality: 'one-to-one' };
    const unique = {
      ...relation,
      cardinality: 'many-to-one',
      selection: { uniqueThrough: { objectKey: 'sys-users', field: 'name' } },
    };
    const collectionForObjectKey = store.collectionForObjectKey.bind(store);
    let principalLookups = 0;
    store.collectionForObjectKey = (key) => {
      if (key === 'sys-principals') principalLookups++;
      return collectionForObjectKey(key);
    };
    try {
      for (const relationship of [cardinality, unique]) {
        const source = { ...metadata, relationships: { test: relationship } };
        principalLookups = 0;
        await assertSavingReferencePolicies(store, source, record, actual, { name: record.name });
        // Only the actual target lookup; no inverse expansion of unrelated users.
        assert.equal(principalLookups, 1);
        const original = users.get(other.id);
        users.set(other.id, { ...original, name: target.id });
        try {
          await assert.rejects(
            assertSavingReferencePolicies(store, source, record, actual, { name: record.name }),
            /Record Saving Reference is not eligible/,
          );
        } finally {
          users.set(other.id, original);
        }
      }
      // A semantic uniqueness endpoint must still expand inverse References,
      // while excluding the current physical source before projection.
      const linked = await user('cardinality-linked', { principalId: target.id });
      const semantic = {
        ...metadata,
        relationships: {
          test: {
            ...relation,
            cardinality: 'many-to-one',
            selection: { uniqueThrough: { objectKey: 'sys-users', field: 'principalId' } },
          },
        },
      };
      await assert.rejects(
        assertSavingReferencePolicies(store, semantic, record, actual, { name: record.name }),
        /Record Saving Reference is not eligible/,
      );
      const linkedRow = users.get(linked.id);
      await assertSavingReferencePolicies(
        store,
        semantic,
        { ...linkedRow, name: target.id },
        linkedRow,
        { name: target.id },
      );
    } finally {
      store.collectionForObjectKey = collectionForObjectKey;
    }
  });
});

test('A4d.3 junction preparation retains required and normalized-value validation', async () => {
  await fixture(async ({ store, save, person, principals }) => {
    const owner = await person('Validated address owner');
    const rows = store.collectionForObjectKey('sys-addresses');
    const links = store.collectionForObjectKey('sys-principal-addresses');
    const saveAddress = (row) =>
      save(principals, {
        ...update(owner, {}),
        relatedCollections: { addresses: { rows: [row] } },
      });
    await assert.rejects(saveAddress({ city: 'Athens', country: 'Greece' }), {
      code: 'VALIDATION_ERROR',
    });
    await assert.rejects(saveAddress({ addressLine1: 123, city: 'Athens', country: 'Greece' }), {
      code: 'VALIDATION_ERROR',
    });
    const field = entityNode('sysAddresses')
      .getChild('metadata')
      .getChild('fieldDefinition')
      .getChild('addressLine1');
    const normalization = field.getChild('normalize').getChild('expression');
    const previousNormalization = normalization.getValue();
    normalization.setValue('123');
    try {
      await assert.rejects(
        saveAddress({ addressLine1: 'Street', city: 'Athens', country: 'Greece' }),
        { code: 'VALIDATION_ERROR' },
      );
      assert.equal(rows.size, 0);
      assert.equal(links.size, 0);
    } finally {
      normalization.setValue(previousNormalization);
    }
    for (const requiredField of ['addressLine1', 'city', 'country']) {
      await assert.rejects(
        saveAddress({
          addressLine1: 'Street',
          city: 'Athens',
          country: 'Greece',
          [requiredField]: ' \t ',
        }),
        {
          code: 'VALIDATION_ERROR',
        },
      );
    }
    assert.equal(rows.size, 0);
    assert.equal(links.size, 0);
    await saveAddress({ addressLine1: '  Street  ', city: ' Athens ', country: ' Greece ' });
    const address = [...rows.values()][0];
    assert.equal(address.addressLine1, 'Street');
    assert.equal(address.city, 'Athens');
    assert.equal(address.country, 'Greece');
    assert.equal(rows.size, 1);
    assert.equal(links.size, 1);
  });
});

test('User Saving normalizes a Greek telephone and commits the photo through the account service', async () => {
  const { SysBOUserService } = await import('../../dist/services/sysbo/user-service.js');
  for (const platform of ['protocrm', 'panoptes']) {
    await fixture(async ({ store, subject, authorization }) => {
      const service = new SysBOUserService(store);
      const actor = { userId: subject.userId, userName: subject.userName, source: 'user' };
      const photo = {
        contentType: 'image/png',
        dataBase64:
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
      };
      const payload = create({
        name: 'new-account',
        email: 'new-account@example.test',
        firstName: 'New',
        lastName: 'Account',
        role: SysBOUserRole.User,
        enabled: true,
        telephoneNumber: '6948006566',
        photo,
      });
      const save = (submission) =>
        service.saveIndependentRecord(submission, actor, {
          authorizeRead: (record) => authorization.assertCan('read', subject, 'sys-users', record),
          authorizeWrite: () => authorization.assertCan('create', subject, 'sys-users'),
          persist: (current, values) =>
            service.persistSavingBase(current, values, actor, (input, owner, prepared) =>
              service.createUser(input, owner, prepared),
            ),
        });
      const invalid = create({ ...payload.record, telephoneNumber: '+30invalid6948006566' });
      const initialCount = store.sysUsers.values().length;
      await assert.rejects(save(invalid), /telephoneNumber/);
      assert.equal(store.sysUsers.values().length, initialCount);
      assert.equal(store.recordSavingReceipt(invalid.submissionId), undefined);
      const result = await save(payload);
      assert.equal(result.telephoneNumber, '+306948006566');
      assert.equal(result.firstName, 'New');
      assert.equal(result.lastName, 'Account');
      assert.equal(result.hasPassword, false);
      assert.equal(Object.hasOwn(result, 'passwordHash'), false);
      assert.deepEqual(
        (await service.readPicture(result.id, 'photo')).bytes,
        Buffer.from(photo.dataBase64, 'base64'),
      );
      assert.equal((await save(payload)).id, result.id);
      assert.equal(store.sysUsers.values().length, initialCount + 1);
    }, platform);
  }
});

test('Owner-mediated collection authority is rechecked for concrete supporting mutations', async () => {
  await fixture(async ({ store, principals, save, person }) => {
    const owner = await person('Owner');
    const payload = {
      ...update(owner, {}),
      relatedCollections: { emailAddresses: { rows: [{ address: 'denied@example.test' }] } },
    };
    const checked = [];
    await assert.rejects(
      save(principals, payload, undefined, undefined, undefined, undefined, (metadata) => {
        checked.push(metadata.key);
        if (metadata.key === 'sys-principal-email-addresses')
          throw new Error('Supporting mutation denied.');
      }),
      /Supporting mutation denied/,
    );
    assert.deepEqual(checked, ['sys-email-addresses', 'sys-principal-email-addresses']);
    assert.equal(store.collectionForObjectKey('sys-email-addresses').size, 0);
    assert.equal(store.collectionForObjectKey('sys-principal-email-addresses').size, 0);
    assert.equal(store.recordSavingReceipt(payload.submissionId), undefined);
  });
});

test('PERM-04 authorized master membership changes preserve direct denials and shared values', async () => {
  await fixture(
    async ({ store, principals, services, authorization, subject, user, person, save }) => {
      const ordinary = await user('contact-owner');
      const actor = { userId: ordinary.id, userName: ordinary.name, source: 'user' };
      const auth = {
        ...actor,
        role: SysBOUserRole.User,
        permissions: authorization.sessionPermissions({ ...actor, role: SysBOUserRole.User }),
      };
      // Seed a legitimately owned existing record; its current role has no direct Create authority.
      const owner = await principals.create(
        {
          name: 'Owned Person',
          firstName: 'Owned',
          lastName: 'Person',
          principalType: 'Person',
          enabled: true,
        },
        actor,
      );
      const foreign = await person('Foreign');
      const foreignSaved = await save(principals, {
        ...update(foreign, {}),
        relatedCollections: { emailAddresses: { rows: [{ address: 'shared@example.test' }] } },
      });
      const emails = store.collectionForObjectKey('sys-email-addresses');
      const links = store.collectionForObjectKey('sys-principal-email-addresses');
      const shared = [...emails.values()][0];
      const ownerSnapshot = async (id) => {
        const record = await principals.get(id);
        return {
          ...record,
          __recordRevision: principals.savingRevision(sanitize(record, principals.metadata)),
        };
      };
      const saveAs = (who, payload) => {
        const actor = { userId: who.userId, userName: who.userName, source: 'user' };
        return principals.saveIndependentRecord(payload, actor, {
          authorizeRead: (record) => authorization.assertCan('read', who, 'sys-principals', record),
          authorizeWrite: (current, values) =>
            current
              ? authorization.assertCanUpdate(who, 'sys-principals', current, values)
              : authorization.assertCan('create', who, 'sys-principals'),
          persist: (current, values) => principals.persistSavingBase(current, values, actor),
          authorizeReference: (key, record) => authorization.assertCan('read', who, key, record),
          collectionAccess: {
            services,
            authorizeOwnerMutation: (metadata) =>
              authorization.assertOwnerSupportingMutation(who, metadata),
            authorize: (action, key, record, changes) =>
              action === 'update' && record && changes
                ? authorization.assertCanUpdate(who, key, record, changes)
                : authorization.assertCan(action, who, key, record),
          },
        });
      };
      const collection = (rows) => ({ emailAddresses: { rows } });
      assert.equal(await authorization.can('create', auth, 'sys-email-addresses'), false);
      assert.equal(await authorization.can('create', auth, 'sys-principal-email-addresses'), false);
      const baseline = await ownerSnapshot(owner.id);
      const added = await saveAs(auth, {
        ...update(baseline, {}),
        relatedCollections: {
          ...collection([{ id: shared.id }]),
          telephoneNumbers: { rows: [{ countryCode: '+30', number: '2101234567' }] },
          addresses: {
            rows: [{ addressLine1: 'Example street', city: 'Athens', country: 'Greece' }],
          },
        },
      });
      assert.equal(emails.size, 1);
      assert.equal(links.size, 2);
      assert.equal(store.collectionForObjectKey('sys-telephone-numbers').size, 1);
      assert.equal(store.collectionForObjectKey('sys-addresses').size, 1);
      const changed = await saveAs(auth, {
        ...update(added, {}),
        relatedCollections: collection([{ id: shared.id, address: 'replacement@example.test' }]),
      });
      assert.equal(emails.size, 2);
      assert.equal(emails.get(shared.id).address, 'shared@example.test');
      assert.equal(
        [...links.values()].find((link) => link.principalId === foreign.id).emailAddressId,
        shared.id,
      );
      assert.equal([...links.values()].filter((link) => link.principalId === owner.id).length, 1);
      const replacement = [...emails.values()].find((row) => row.id !== shared.id);
      const duplicate = {
        ...update(changed, {}),
        relatedCollections: collection([{ id: replacement.id }, { id: replacement.id }]),
      };
      await assert.rejects(saveAs(auth, duplicate), /Duplicate junction association/);
      assert.equal(store.recordSavingReceipt(duplicate.submissionId), undefined);
      await assert.rejects(
        saveAs(auth, { ...update(added, {}), relatedCollections: collection([]) }),
        { code: 'RECORD_SAVE_REVISION_CONFLICT' },
      );
      await assert.rejects(
        saveAs(auth, { ...update(foreignSaved, {}), relatedCollections: collection([]) }),
        { code: 'FORBIDDEN' },
      );
      const deniedCreate = {
        ...create({ name: 'Denied', principalType: 'Company' }),
        relatedCollections: collection([{ address: 'denied@example.test' }]),
      };
      await assert.rejects(saveAs(auth, deniedCreate), { code: 'FORBIDDEN' });
      assert.equal(store.recordSavingReceipt(deniedCreate.submissionId), undefined);
      await saveAs(auth, { ...update(changed, {}), relatedCollections: collection([]) });
      assert.equal(links.size, 1);
      assert.equal(emails.size, 2);
      // Initial membership on an authorized master Create still works.
      const initial = await saveAs(subject, {
        ...create({ name: 'Initial contacts', principalType: 'Company' }),
        relatedCollections: collection([{ id: shared.id }]),
      });
      assert.equal(
        [...links.values()].find((link) => link.principalId === initial.id).emailAddressId,
        shared.id,
      );
      // Preserve the existing Panoptes supporting-mutation guard even when
      // the same user has an independently authorized master Update.
      apiContextRuntime.setPlatform('panoptes');
      const superuser = await user('contact-superuser', { role: SysBOUserRole.Superuser });
      const organization = await save(
        principals,
        create({
          name: 'Contact organization',
          principalType: 'Company',
        }),
      );
      await person('Superuser', {
        userId: superuser.id,
        parentId: organization.id,
      });
      const candidate = await person('Candidate', {
        parentId: organization.id,
      });
      const superActor = {
        userId: superuser.id,
        userName: superuser.name,
        role: SysBOUserRole.Superuser,
        source: 'user',
      };
      const superAuth = {
        ...superActor,
        permissions: authorization.sessionPermissions(superActor),
      };
      apiContextRuntime.setUser(superAuth);
      apiContextRuntime.setPlatform('panoptes');
      const before = await ownerSnapshot(candidate.id);
      assert.equal(await authorization.can('update', superAuth, 'sys-principals', before), true);
      const blocked = {
        ...update(before, {}),
        relatedCollections: collection([{ address: 'panoptes-denied@example.test' }]),
      };
      await assert.rejects(saveAs(superAuth, blocked), { code: 'FORBIDDEN' });
      assert.equal(store.recordSavingReceipt(blocked.submissionId), undefined);
      await assert.rejects(
        principals.update(
          candidate.id,
          { relatedChanges: { emailAddresses: { current: ['legacy-denied@example.test'] } } },
          superActor,
        ),
        { code: 'FORBIDDEN' },
      );
      assert.equal(emails.size, 2);
      assert.equal(links.size, 2);
    },
  );
});
