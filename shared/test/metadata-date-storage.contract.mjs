/** Generic metadata Field <-> storage representation contract. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allManatOSObjectMetadata,
  convertMetadataStorageFields,
  isCanonicalDateFieldValue,
} from '../dist/modern.js';

const fields = {
  fieldDefinition: {
    due: { key: 'due', type: 'date', order: 1, dateFormat: 'yyyy-mm-dd' },
    timestamp: { key: 'timestamp', type: 'datetime', order: 2 },
    duration: { key: 'duration', type: 'duration', order: 3 },
    title: { key: 'title', type: 'string', order: 4 },
    count: { key: 'count', type: 'number', order: 5 },
  },
};

test('generic storage round-trip retains canonical Field date and other Field types', () => {
  const row = {
    due: '2024-02-29',
    timestamp: '2024-02-29T13:45:16.000Z',
    duration: { years: 0, months: 1, days: 3 },
    title: 'sample',
    count: 2,
  };
  const initial = structuredClone(row);
  convertMetadataStorageFields(fields, row, 'to-storage');
  assert.equal(row.due, '2024-02-29T00:00:00.000Z');
  assert.equal(row.timestamp, initial.timestamp);
  assert.deepEqual(row.duration, initial.duration);
  assert.equal(row.title, initial.title);
  convertMetadataStorageFields(fields, row, 'from-storage');
  assert.deepEqual(row, initial);
});

test('legacy full/partial DB date representations and absent values decode without shifting day', () => {
  for (const value of [
    '2026-01-01',
    '2026-01-01T00:00',
    '2026-01-01T00:00:00.000Z',
    '2026-01-01T23:30:00+02:00',
    '2026-01-01T12:45:00.321-05:00',
  ]) {
    const row = { due: value };
    convertMetadataStorageFields(fields, row, 'from-storage');
    assert.equal(row.due, '2026-01-01', value);
    assert.equal(isCanonicalDateFieldValue(row.due), true);
  }
  for (const value of [null, undefined]) {
    const row = { due: value };
    convertMetadataStorageFields(fields, row, 'to-storage');
    convertMetadataStorageFields(fields, row, 'from-storage');
    assert.equal(row.due, value);
  }
  assert.deepEqual(
    (() => {
      const row = {};
      convertMetadataStorageFields(fields, row, 'from-storage');
      return row;
    })(),
    {},
  );
});

test('invalid persisted dates remain visible for canonical validation; no silent repair', () => {
  for (const value of ['2026-02-30T00:00:00Z', 'garbage', 12]) {
    const row = { due: value };
    convertMetadataStorageFields(fields, row, 'from-storage');
    assert.equal(row.due, value);
  }
});

test('real License metadata uses the same mapper and default format', () => {
  const metadata = allManatOSObjectMetadata['sys-licenses'];
  const row = {
    validFrom: '2026-08-31',
    validUntil: '2026-10-01',
    validityDuration: { years: 0, months: 1, days: 1 },
  };
  const duration = structuredClone(row.validityDuration);
  convertMetadataStorageFields(metadata, row, 'to-storage');
  assert.equal(row.validFrom, '2026-08-31T00:00:00.000Z');
  assert.equal(row.validUntil, '2026-10-01T00:00:00.000Z');
  assert.deepEqual(row.validityDuration, duration);
  convertMetadataStorageFields(metadata, row, 'from-storage');
  assert.equal(row.validFrom, '2026-08-31');
  assert.equal(row.validUntil, '2026-10-01');
});
