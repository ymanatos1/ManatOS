import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RECORD_SAVING_PATH,
  RECORD_SAVING_REVISION,
  allManatOSObjectMetadata,
  allSysBOMetadata,
  allSysBOUIMetadata,
  resolveRelatedCollectionWriteBinding,
  relatedRecordIdentity,
  MANATOS_COMPANY,
  createRuntimeSemanticContext,
  assertRecordSavingFields,
  convertMetadataStorageFields,
  isRecordSavingField,
  isCanonicalGuidFieldValue,
  isCanonicalDateTimeFieldValue,
  isCanonicalDurationFieldValue,
  isCanonicalVersionFieldValue,
  fieldTextLengthIssues,
  normalizeMetadataFieldValues,
  parseRecordSavingPayload,
  prepareRecordSavingPayload,
} from '../dist/modern.js';

const recordId = '93b1f382-24a4-4c14-887a-5977ce28e440';
const submissionId = '56804a9c-0f47-4e84-b0ee-8c76e30327be';
const create = (record = {}) => ({ recordId: null, revision: null, submissionId, record });
const update = (record = {}) => ({ recordId, revision: 'opaque-revision', submissionId, record });
const invalid = (payload) =>
  assert.throws(() => parseRecordSavingPayload(payload), { code: 'VALIDATION_ERROR' });
const definition = (key, type, extra = {}) => ({ key, type, label: key, order: 0, ...extra });

const fields = {
  identifier: definition('identifier', 'guid'),
  title: definition('title', 'string'),
  email: definition('email', 'email', { normalize: { expression: 'EmailAddress(value)' } }),
  telephone: definition('telephone', 'telephone'),
  enabled: definition('enabled', 'boolean'),
  count: definition('count', 'number'),
  date: definition('date', 'date'),
  time: definition('time', 'datetime'),
  duration: definition('duration', 'duration'),
  version: definition('version', 'version'),
  category: definition('category', 'enum'),
  reference: definition('reference', 'reference'),
  picture: definition('picture', 'picture', { applicationManaged: true }),
  pictures: definition('pictures', 'pictures', { applicationManaged: true }),
  text: definition('text', 'richText'),
};

test('canonical endpoint and Loading revision have separate transport identity', () => {
  assert.equal(RECORD_SAVING_PATH, '/$save');
  assert.equal(RECORD_SAVING_REVISION, '__recordRevision');
  assert.deepEqual(parseRecordSavingPayload(create()), create());
  assert.deepEqual(parseRecordSavingPayload(update()), update());
});

test('all 15 Field types cross the envelope without presentation or storage coercion', () => {
  const record = {
    identifier: recordId,
    title: '',
    email: 'person@example.test',
    telephone: '+302100000000',
    enabled: false,
    count: 0,
    date: '2024-02-29',
    time: '2026-10-25T02:30:01.123+03:00',
    duration: { years: 0, months: 2, days: 1 },
    version: '1.2.3',
    category: 'A',
    reference: null,
    picture: { contentType: 'image/png', dataBase64: 'AQID' },
    pictures: [{ id: recordId }, { contentType: 'image/webp', dataBase64: 'BAUG' }],
    text: '# Details\n\nText with **formatting**.',
  };
  assert.equal(Object.keys(fields).length, 15);
  const prepared = prepareRecordSavingPayload(fields, update(record));
  assert.deepEqual(prepared.record, record);
  assert.equal(Object.hasOwn(prepared.record, 'missing'), false);
  const storage = structuredClone(prepared.record);
  convertMetadataStorageFields({ fieldDefinition: fields }, storage, 'to-storage');
  assert.equal(storage.date, '2024-02-29T00:00:00.000Z');
  assert.equal(storage.time, record.time);
  assert.deepEqual(storage.duration, record.duration);
  assert.equal(prepared.record.date, '2024-02-29');
});

test('omission, clear, empty membership and resource-only/protected-only intents are distinct', () => {
  const payload = {
    ...update({ reference: null, pictures: [] }),
    relatedCollections: { members: { rows: [] }, associations: { rows: [{ id: recordId }] } },
    operations: { declaredCapability: { token: 'example-input' } },
  };
  const snapshot = prepareRecordSavingPayload(fields, payload, {
    declaredCapability: { roles: ['Admin'] },
  });
  assert.deepEqual(snapshot, payload);
  assert.equal(Object.hasOwn(snapshot.record, 'title'), false);
  assert.equal(Object.hasOwn(snapshot.relatedCollections, 'unloaded'), false);
  assert.deepEqual(snapshot.relatedCollections.members.rows, []);
  assert.deepEqual(prepareRecordSavingPayload(fields, { ...update(), operations: {} }).record, {});
});

test('prepared submission is deeply detached and immutable', () => {
  const payload = {
    ...update({ duration: { years: 1, months: 2, days: 3 } }),
    relatedCollections: { members: { rows: [{ id: recordId, title: 'before' }] } },
    operations: { declaredCapability: { input: ['first'] } },
  };
  const prepared = prepareRecordSavingPayload(fields, payload, {
    declaredCapability: { roles: ['Admin'] },
  });
  payload.record.duration.days = 9;
  payload.relatedCollections.members.rows[0].title = 'after';
  payload.operations.declaredCapability.input.push('second');
  assert.equal(prepared.record.duration.days, 3);
  assert.equal(prepared.relatedCollections.members.rows[0].title, 'before');
  assert.deepEqual(prepared.operations.declaredCapability.input, ['first']);
  assert.throws(() => (prepared.record.duration.days = 9), TypeError);
  assert.throws(() => prepared.relatedCollections.members.rows.push({}), TypeError);
  assert.throws(() => prepared.operations.declaredCapability.input.push('second'), TypeError);
});

test('reject malformed identity, missing revision, extra transport/management members', () => {
  for (const payload of [
    null,
    [],
    {},
    { ...create(), recordId: 'new' },
    { ...create(), recordId },
    { ...create(), revision: 'opaque' },
    { ...update(), revision: '' },
    { ...update(), revision: '  ' },
    { ...update(), submissionId: 'untrusted' },
    { ...update(), entityKey: 'other' },
    { ...update(), platformId: 'other' },
    { ...update(), permissions: {} },
    { ...update(), transactionId: 'workspace' },
    { ...update(), record: [] },
    { ...update(), record: null },
    { ...update(), relatedCollections: [] },
    { ...update(), relatedCollections: { members: [] } },
    { ...update(), relatedCollections: { members: { rows: [], total: 0 } } },
    { ...update(), relatedCollections: { members: { rows: [null] } } },
    { ...update(), operations: { declaredCapability: 'method' } },
  ])
    invalid(payload);
});

test('reject non-JSON values and unsafe nested keys without reflecting values', () => {
  for (const record of [
    { title: undefined },
    { count: Infinity },
    { count: NaN },
    { time: new Date() },
    { text: () => 1 },
    { count: 1n },
    { pictures: Array(1) },
    JSON.parse('{"text":{"__proto__":{"polluted":true}}}'),
    JSON.parse('{"text":{"constructor":{}}}'),
    JSON.parse('{"text":{"prototype":{}}}'),
  ])
    invalid(update(record));
  const cyclic = {};
  cyclic.self = cyclic;
  invalid(update({ text: cyclic }));
  const accessor = {};
  Object.defineProperty(accessor, 'value', {
    enumerable: true,
    get() {
      throw new Error('executed');
    },
  });
  invalid(update({ text: accessor }));
  assert.equal({}.polluted, undefined);
});

test('metadata admits both Reference directions and canonical writable calculations', () => {
  const users = allManatOSObjectMetadata['sys-users'].fieldDefinition;
  const principals = allManatOSObjectMetadata['sys-principals'].fieldDefinition;
  assert.equal(isRecordSavingField(users.principalId), true);
  assert.equal(isRecordSavingField(principals.userId), true);
  assert.equal(isRecordSavingField(principals.name), true);
  assert.equal(isRecordSavingField(principals.rootId), false);
  assert.equal(isRecordSavingField(users.email), true);
  assert.equal(isRecordSavingField(users.photo), true);
  assert.equal(isRecordSavingField(users.passwordHash), false);
  assertRecordSavingFields(users, { principalId: null, email: 'person@example.test' });
  assertRecordSavingFields(principals, { userId: recordId, name: 'Company' });
});

test('the same rule accepts synthetic extension Fields and rejects projections/system values', () => {
  const effective = {
    ...fields,
    newPlatformField: definition('newPlatformField', 'enum'),
    generated: definition('generated', 'guid', { generated: true }),
    readonly: definition('readonly', 'string', { readOnly: true }),
    managed: definition('managed', 'string', { applicationManaged: true }),
    derived: definition('derived', 'string', { persistent: false }),
    secret: definition('secret', 'string', { sensitive: true }),
    inverse: definition('inverse', 'reference', {
      persistent: false,
      inverseRelationship: { objectKey: 'synthetic', relationship: 'owner' },
    }),
  };
  assertRecordSavingFields(effective, { newPlatformField: 'A', inverse: null });
  for (const key of [
    'references',
    'relatedCollections',
    'imageVariants',
    '__recordRevision',
    'permissions',
    'generated',
    'readonly',
    'managed',
    'derived',
    'secret',
    'toString',
  ]) {
    assert.throws(() => assertRecordSavingFields(effective, { [key]: 'value' }), {
      code: 'VALIDATION_ERROR',
    });
  }
  assert.throws(() => assertRecordSavingFields(fields, { newPlatformField: 'A' }), {
    code: 'VALIDATION_ERROR',
  });
});

test('real effective runtime metadata admits Panoptes extension only on Panoptes', () => {
  const platform = (id) => MANATOS_COMPANY.platforms.find((item) => item.id === id);
  const panoptes = createRuntimeSemanticContext(MANATOS_COMPANY, platform('panoptes'));
  const proto = createRuntimeSemanticContext(MANATOS_COMPANY, platform('protocrm'));
  const payload = update({ companyRole: 'Contractor' });
  assert.deepEqual(
    prepareRecordSavingPayload(panoptes.entities.sysPrincipals.metadata.fieldDefinition, payload),
    payload,
  );
  assert.throws(
    () =>
      prepareRecordSavingPayload(proto.entities.sysPrincipals.metadata.fieldDefinition, payload),
    { code: 'VALIDATION_ERROR' },
  );
});

test('A2 defaults apply only to omitted values, never explicit null, false, zero or empty text', async () => {
  const { prepareSysBOCreateDefaults } = await import('../dist/metadata/bo/create-defaults.js');
  const metadata = {
    name: 'Test',
    fieldDefinition: {
      value: definition('value', 'string', { createDefaultValue: 'default' }),
    },
  };
  assert.equal(prepareSysBOCreateDefaults(metadata).value, 'default');
  for (const value of [null, false, 0, ''])
    assert.equal(prepareSysBOCreateDefaults(metadata, { value }).value, value);
});

test('A3b deletion acknowledgement is an opaque token bound to a collection intent', () => {
  const token = 'ab'.repeat(32);
  const payload = {
    ...update(),
    relatedCollections: { members: { rows: [] } },
    deletionConfirmation: token,
  };
  assert.equal(prepareRecordSavingPayload(fields, payload).deletionConfirmation, token);
  for (const invalid of [true, '', 'not-a-token', 'AB'.repeat(32), 'a'.repeat(65)]) {
    assert.throws(() => parseRecordSavingPayload({ ...payload, deletionConfirmation: invalid }), {
      code: 'VALIDATION_ERROR',
    });
  }
  assert.throws(() => parseRecordSavingPayload({ ...update(), deletionConfirmation: token }), {
    code: 'VALIDATION_ERROR',
  });
  assert.throws(() => parseRecordSavingPayload({ ...payload, relatedCollections: {} }), {
    code: 'VALIDATION_ERROR',
  });
});

test('A4 resources and protected operations must match canonical metadata, not client-selected storage instructions', async () => {
  const {
    assertAvailableRecordSaving,
    assertRecordSavingPictureValue,
    RECORD_SAVING_CHILD_OPERATIONS,
  } = await import('../dist/modern.js');
  assert.doesNotThrow(() =>
    assertAvailableRecordSaving(
      fields,
      update({
        picture: { contentType: 'image/png', dataBase64: 'AQID' },
        pictures: [{ id: recordId }],
      }),
    ),
  );
  for (const value of [
    { revision: recordId, contentType: 'image/png', size: 3 },
    { contentType: 'text/html', dataBase64: 'AQID' },
    { contentType: 'image/png', dataBase64: 'bad' },
    { contentType: 'image/png', dataBase64: '' },
  ])
    assert.throws(() => assertRecordSavingPictureValue(fields.picture, value));
  assert.throws(() =>
    assertRecordSavingPictureValue(fields.pictures, [{ id: recordId }, { id: recordId }]),
  );
  const payload = { ...update(), operations: { capability: { proofId: 'proof' } } };
  assert.throws(() => assertAvailableRecordSaving(fields, payload));
  assert.throws(() => prepareRecordSavingPayload(fields, payload));
  assert.deepEqual(
    prepareRecordSavingPayload(fields, payload, { capability: { roles: ['Admin'] } }),
    payload,
  );
  assert.doesNotThrow(() =>
    assertAvailableRecordSaving(fields, payload, { capability: { roles: ['Admin'] } }),
  );
  invalid({
    ...update(),
    relatedCollections: {
      children: { rows: [{ [RECORD_SAVING_CHILD_OPERATIONS]: { capability: 'not-an-input' } }] },
    },
  });
});

test('A4a canonical ordinary Field predicates preserve typed values and reject malformed equivalents', () => {
  assert.equal(isCanonicalGuidFieldValue(recordId), true);
  assert.equal(isCanonicalGuidFieldValue('not-a-guid'), false);
  assert.equal(isCanonicalDateTimeFieldValue('2026-10-25T02:30:01.123+03:00'), true);
  assert.equal(isCanonicalDateTimeFieldValue('2026-10-25T02:30'), false);
  assert.equal(isCanonicalDateTimeFieldValue('2026-02-29T00:00:00Z'), false);
  assert.equal(isCanonicalDurationFieldValue({ years: 0, months: 2, days: 1 }), true);
  assert.equal(isCanonicalDurationFieldValue({ years: 0, months: 2, days: 1, extra: true }), false);
  assert.equal(isCanonicalDurationFieldValue({ years: 0, months: -1, days: 0 }), false);
  assert.equal(isCanonicalVersionFieldValue('1.2.3'), true);
  assert.equal(isCanonicalVersionFieldValue('1.2'), false);
  assert.deepEqual(fieldTextLengthIssues({ minLength: 2, maxLength: 4 }, 'x'), [
    'Minimum 2 characters',
  ]);
  assert.deepEqual(fieldTextLengthIssues({ minLength: 2, maxLength: 4 }, 'abcde'), [
    'Maximum 4 characters',
  ]);
  assert.deepEqual(fieldTextLengthIssues({ minLength: 2, maxLength: 4 }, ''), []);
});

test('picture payload admission leaves requiredness to the authorized Save operation', () => {
  const required = {
    ...fields,
    picture: { ...fields.picture, required: true, nullable: true },
    pictures: { ...fields.pictures, required: true },
  };
  const payload = update({ picture: null, pictures: [] });
  assert.deepEqual(prepareRecordSavingPayload(required, payload), payload);
  assert.throws(() =>
    prepareRecordSavingPayload(
      { ...required, picture: { ...required.picture, nullable: false } },
      payload,
    ),
  );
  assert.throws(() => prepareRecordSavingPayload(required, update({ pictures: null })));
  assert.throws(() =>
    prepareRecordSavingPayload(
      required,
      update({ pictures: [{ id: recordId }, { id: recordId }] }),
    ),
  );
  assert.equal(required.picture.required, true);
  assert.equal(required.pictures.required, true);
});

test('canonical normalizers trim their text inputs before evaluation, never unrelated or sensitive Fields', () => {
  const spec = {
    fieldDefinition: {
      firstName: definition('firstName', 'string', {
        normalize: { expression: 'Capitalize(value)' },
      }),
      lastName: definition('lastName', 'string', {
        normalize: { expression: 'Capitalize(value)' },
      }),
      email: fields.email,
      telephone: fields.telephone,
      title: fields.title,
      secret: definition('secret', 'string', {
        sensitive: true,
        normalize: { expression: 'value' },
      }),
      optional: definition('optional', 'string', {
        normalize: { expression: 'Capitalize(value)' },
      }),
    },
  };
  const values = {
    firstName: '  yiannis  ',
    lastName: '\tπαπα δόπουλος  ',
    email: '  user@example.test  ',
    telephone: '  +302101234567  ',
    title: '  Unnormalized  ',
    secret: '  Keep spaces  ',
    optional: '  ',
  };
  const expected = {
    firstName: 'Yiannis',
    lastName: 'Παπα δόπουλος',
    email: 'user@example.test',
    telephone: '+302101234567',
    title: values.title,
    secret: values.secret,
    optional: '',
  };
  assert.deepEqual(normalizeMetadataFieldValues(spec, values), expected);
  assert.deepEqual(normalizeMetadataFieldValues(spec, expected), expected);
  assert.deepEqual(normalizeMetadataFieldValues(spec, { firstName: null }), { firstName: null });
  assert.equal(values.firstName, '  yiannis  ');
});

test('related collection binding and natural identity follow canonical metadata only', () => {
  const collections = allSysBOUIMetadata['sys-principals'].record.relatedCollections;
  const metadataFor = (key) => allSysBOMetadata[key];
  const resolve = (key) => {
    const collection = collections[key];
    return resolveRelatedCollectionWriteBinding('sys-principals', collection, metadataFor);
  };
  const email = resolve('emailAddresses');
  const phone = resolve('telephoneNumbers');
  const address = resolve('addresses');
  assert.equal(email.target.key, 'sys-email-addresses');
  assert.equal(phone.target.key, 'sys-telephone-numbers');
  assert.equal(address.target.key, 'sys-addresses');
  assert.deepEqual(email.policy.resolveOrCreate.inputFields, ['address']);
  assert.equal(
    relatedRecordIdentity(email.policy.resolveOrCreate, { address: ' TEST@example.com ' }),
    'test@example.com',
  );
  assert.equal(
    relatedRecordIdentity(phone.policy.resolveOrCreate, {
      countryCode: '+30',
      number: '2101234567',
    }),
    '+302101234567',
  );
  const a = { addressLine1: '  Test  Street ', city: ' Athens ', country: 'Greece' };
  const b = { addressLine1: 'test street', city: 'athens', country: 'greece' };
  assert.equal(
    relatedRecordIdentity(address.policy.resolveOrCreate, a),
    relatedRecordIdentity(address.policy.resolveOrCreate, b),
  );
  assert.notEqual(
    relatedRecordIdentity(address.policy.resolveOrCreate, a),
    relatedRecordIdentity(address.policy.resolveOrCreate, { ...b, city: 'Patras' }),
  );
  assert.equal(resolve('licenses'), null);
  const legacy = {
    ...collections.emailAddresses,
    source: { ...collections.emailAddresses.source, relationshipKey: undefined },
  };
  assert.deepEqual(
    resolveRelatedCollectionWriteBinding('sys-principals', legacy, metadataFor),
    email,
  );
  assert.throws(
    () =>
      resolveRelatedCollectionWriteBinding(
        'sys-principals',
        { ...legacy, source: { ...legacy.source, filterField: 'invalid' } },
        metadataFor,
      ),
    { code: 'VALIDATION_ERROR' },
  );
  assert.throws(
    () =>
      resolveRelatedCollectionWriteBinding('sys-users', collections.emailAddresses, metadataFor),
    { code: 'VALIDATION_ERROR' },
  );
  assert.throws(
    () =>
      resolveRelatedCollectionWriteBinding(
        'sys-principals',
        { ...collections.emailAddresses, relatedEntityKey: 'sys-users' },
        metadataFor,
      ),
    { code: 'VALIDATION_ERROR' },
  );
  const runtimeCatalogue = (key) =>
    key === email.target.key ? { ...email.target, exposure: 'standard' } : metadataFor(key);
  assert.throws(
    () =>
      resolveRelatedCollectionWriteBinding(
        'sys-principals',
        collections.emailAddresses,
        runtimeCatalogue,
      ),
    { code: 'VALIDATION_ERROR' },
  );
});

test('R3 canonical Address input metadata trims required and optional text without altering other Fields', () => {
  const metadata = allSysBOMetadata['sys-addresses'];
  const fields = [
    'recipientOrAttention',
    'organization',
    'addressLine1',
    'addressLine2',
    'addressLine3',
    'poBox',
    'postalCode',
    'city',
    'stateOrProvince',
    'country',
  ];
  const input = Object.fromEntries(fields.map((field) => [field, '  example  ']));
  const output = normalizeMetadataFieldValues(metadata, {
    ...input,
    formattedAddress: '  preserved  ',
  });
  for (const field of fields) assert.equal(output[field], 'example', field);
  assert.equal(output.formattedAddress, '  preserved  ');
  assert.deepEqual(
    normalizeMetadataFieldValues(metadata, { addressLine1: ' \t ', city: '  ', country: '  ' }),
    { addressLine1: '', city: '', country: '' },
  );
  assert.equal(
    normalizeMetadataFieldValues(metadata, { city: 123 }).city,
    123,
    'normalization must not coerce invalid types',
  );
});
