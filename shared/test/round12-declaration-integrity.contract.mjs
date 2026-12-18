import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MANATOS_COMPANY,
  allManatOSObjectDeclarations,
  createCanonicalObjectDeclarations,
  createRuntimeSemanticContext,
  resolvePlatform,
  relatedCollectionSource,
  sysBOLicensesMetadata,
  sysBOExternalIdentityMetadata,
} from '../dist/modern.js';

const user = allManatOSObjectDeclarations['sys-users'];
const group = (metadata, uiMetadata = user.uiMetadata, kind = 'entity') => ({
  subsystem: { key: 'auth' },
  objects: [{ kind, metadata, uiMetadata }],
});

test('canonical catalogue rejects duplicates, wrong owner, bad identity and UI mismatch', () => {
  assert.throws(
    () => createCanonicalObjectDeclarations([group(user.metadata), group(user.metadata)]),
    /Duplicate canonical Entity declaration/,
  );
  assert.throws(
    () =>
      createCanonicalObjectDeclarations([
        group({ ...user.metadata, name: 'other' }),
        group(user.metadata),
      ]),
    /Duplicate canonical Entity declaration/,
  );
  assert.throws(
    () =>
      createCanonicalObjectDeclarations([
        group(user.metadata),
        group({ ...user.metadata, key: 'sys-other' }),
      ]),
    /Duplicate symbolic Entity name/,
  );
  assert.throws(
    () =>
      createCanonicalObjectDeclarations([
        { ...group(user.metadata), subsystem: { key: 'contacts' } },
      ]),
    /declared by contacts but owned by auth/,
  );
  assert.throws(
    () => createCanonicalObjectDeclarations([group({ ...user.metadata, key: 'X!!' })]),
    /Invalid canonical Entity key/,
  );
  assert.throws(
    () => createCanonicalObjectDeclarations([group({ ...user.metadata, name: 'bad-name' })]),
    /Invalid canonical Entity symbolic name/,
  );
  assert.throws(
    () =>
      createCanonicalObjectDeclarations([
        group(user.metadata, { ...user.uiMetadata, key: 'mismatch' }),
      ]),
    /UI metadata key mismatch/,
  );
  assert.throws(
    () =>
      createCanonicalObjectDeclarations([group(user.metadata, user.uiMetadata, 'not-an-entity')]),
    /Unknown canonical object kind/,
  );
});

test('effective runtime has exactly one UI presentation member per selected object', () => {
  for (const platform of [
    null,
    resolvePlatform(MANATOS_COMPANY, 'protocrm'),
    resolvePlatform(MANATOS_COMPANY, 'panoptes'),
  ]) {
    const semantic = createRuntimeSemanticContext(MANATOS_COMPANY, platform);
    for (const entity of Object.values(semantic.entities)) {
      assert.equal(Object.hasOwn(entity, 'uiMetadata'), false, entity.key);
      assert.ok(entity.metadata, entity.key);
      const declared = allManatOSObjectDeclarations[entity.key];
      assert.equal(Object.hasOwn(entity, 'ui-metadata'), !!declared.uiMetadata, entity.key);
    }
  }
});

test('related-collection helper preserves three-argument compatibility and explicit value-object kind', () => {
  const licenses = relatedCollectionSource(sysBOLicensesMetadata, 'principal', 15);
  assert.equal(licenses.kind, 'entity-query');
  assert.equal(licenses.pageSize, 15);
  const identities = relatedCollectionSource(
    sysBOExternalIdentityMetadata,
    'user',
    100,
    'value-object-query',
  );
  assert.equal(identities.kind, 'value-object-query');
  assert.equal(identities.relationshipKey, 'user');
});
