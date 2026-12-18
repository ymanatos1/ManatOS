/** One Date Field contract, independent of License and UI implementations. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isCanonicalDateFieldValue,
  normalizeMetadataFieldValues,
  prepareSysBOCreateDefaults,
  allSysBOMetadata,
} from '../dist/modern.js';

const fields = {
  fieldDefinition: {
    birthday: { key: 'birthday', type: 'date', order: 1 },
    scheduledAt: { key: 'scheduledAt', type: 'datetime', order: 2 },
    description: { key: 'description', type: 'string', order: 3 },
  },
};

test('canonical Date Field accepts real Gregorian dates only, with a single wire format', () => {
  for (const value of ['0001-01-01', '2024-02-29', '2000-02-29', '2026-12-31', '9999-12-31']) {
    assert.equal(isCanonicalDateFieldValue(value), true, value);
    assert.deepEqual(normalizeMetadataFieldValues(fields, { birthday: value }), {
      birthday: value,
    });
  }
  for (const value of [
    '2026-02-30',
    '1900-02-29',
    '2024-04-31',
    '2026-13-01',
    '0000-01-01',
    '2024-1-01',
    '2024-01-1',
    '2024-01-01T00:00',
    '2024-01-01T12:34:56Z',
    '2024-01-01 ',
    '',
    42,
    {},
  ]) {
    assert.equal(isCanonicalDateFieldValue(value), false, String(value));
    assert.throws(
      () => normalizeMetadataFieldValues(fields, { birthday: value }),
      (error) => error.code === 'VALIDATION_ERROR',
      `invalid Date Field value ${String(value)}`,
    );
  }
  assert.deepEqual(normalizeMetadataFieldValues(fields, { birthday: null }), { birthday: null });
  assert.deepEqual(normalizeMetadataFieldValues(fields, { birthday: undefined }), {
    birthday: undefined,
  });
  assert.deepEqual(normalizeMetadataFieldValues(fields, {}), {});
});

test('same canonical Date rule is metadata-driven and does not change datetime or other Fields', () => {
  assert.deepEqual(
    normalizeMetadataFieldValues(fields, { scheduledAt: '2026-02-30T12:00', description: 'A' }),
    { scheduledAt: '2026-02-30T12:00', description: 'A' },
  );
  const defaulted = prepareSysBOCreateDefaults({
    name: 'AnyEntity',
    fieldDefinition: {
      birthday: {
        key: 'birthday',
        type: 'date',
        order: 1,
        createDefaultValue: { expression: 'CurrentDay()' },
      },
    },
  });
  assert.equal(isCanonicalDateFieldValue(defaulted.birthday), true);
  assert.equal(defaulted.birthday.length, 10);
  assert.equal(
    isCanonicalDateFieldValue(
      prepareSysBOCreateDefaults(allSysBOMetadata['sys-licenses']).validFrom,
    ),
    true,
  );
});
