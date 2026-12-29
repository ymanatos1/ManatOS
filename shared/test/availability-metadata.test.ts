import { describe, expect, it } from 'vitest';
import {
  allManatOSEntityDeclarations,
  assertRecordSavingFields,
  assertValidAvailabilityException,
  assertValidAvailabilityPattern,
  effectiveEntityKeys,
  effectiveObjectKeys,
  isCanonicalTimeFieldValue,
  isCanonicalWeekdaysFieldValue,
  MANATOS_COMPANY,
  normalizeMetadataFieldValues,
  prepareSysBOCreateDefaults,
  resolveMetadataText,
  sysBOAvailabilitiesMetadata,
  sysBOAvailabilityExceptionsMetadata,
} from '../src/modern.js';
import { MANATOS_COMPANY as legacyCompany } from '../src/index.js';

const schedule = sysBOAvailabilitiesMetadata;
const exception = sysBOAvailabilityExceptionsMetadata;
const pattern = {
  enabled: true,
  weekdays: 'YYYYYnn',
  startTime: 0,
  endTime: 1440,
  validFrom: null,
  validUntil: null,
};

describe('canonical Availability foundation', () => {
  it('accepts only canonical Monday-first masks and whole minutes', () => {
    for (const mask of ['YYYYYnn', 'nnnnnnn', 'YYYYYYY'])
      expect(isCanonicalWeekdaysFieldValue(mask)).toBe(true);
    for (const mask of ['yyyyynn', 'YYYYYNN', 'YYYYYY', 'YYYYYYY\n', ' YYYYYn', 127, null])
      expect(isCanonicalWeekdaysFieldValue(mask)).toBe(false);
    for (const time of [0, 1, 1439]) expect(isCanonicalTimeFieldValue(time)).toBe(true);
    for (const time of [-1, 1440, 1.5, '480', NaN, Infinity, null])
      expect(isCanonicalTimeFieldValue(time)).toBe(false);
    expect(isCanonicalTimeFieldValue(1440, true)).toBe(true);
    expect(isCanonicalTimeFieldValue(1441, true)).toBe(false);
  });

  it('uses the same field semantics during partial-record normalization', () => {
    const values = { weekdays: 'YYYYYnn', startTime: 0, endTime: 1440, validFrom: null };
    expect(normalizeMetadataFieldValues(schedule, values)).toEqual(values);
    for (const invalid of [
      { weekdays: 'yyyyynn' },
      { startTime: 1440 },
      { endTime: '480' },
      { endTime: 1441 },
    ])
      expect(() => normalizeMetadataFieldValues(schedule, invalid)).toThrow();
  });

  it('initializes only an explicitly created schedule and admits no technical values', () => {
    expect(prepareSysBOCreateDefaults(schedule)).toEqual({
      enabled: true,
      weekdays: 'YYYYYYY',
      startTime: 0,
      endTime: 1440,
      validFrom: null,
      validUntil: null,
    });
    expect(prepareSysBOCreateDefaults(exception)).toEqual({
      enabled: true,
      available: false,
      description: null,
    });
    for (const metadata of [schedule, exception]) {
      for (const values of [{ name: 'caller' }, { enabled: false }])
        expect(() => assertRecordSavingFields(metadata.fieldDefinition, values)).toThrow();
    }
    expect(() =>
      assertRecordSavingFields(exception.fieldDefinition, { availabilityId: 'caller' }),
    ).toThrow();
    expect(() =>
      assertRecordSavingFields(exception.fieldDefinition, { available: true }),
    ).not.toThrow();
  });

  it('validates row invariants without adding timezone policy', () => {
    expect(() => assertValidAvailabilityPattern(pattern)).not.toThrow();
    expect(() =>
      assertValidAvailabilityPattern({ ...pattern, startTime: 1320, endTime: 360 }),
    ).not.toThrow();
    expect(() => assertValidAvailabilityPattern({ ...pattern, weekdays: 'nnnnnnn' })).not.toThrow();
    expect(() =>
      assertValidAvailabilityPattern({
        ...pattern,
        validFrom: '2027-01-01',
        validUntil: '2027-01-01',
      }),
    ).not.toThrow();
    for (const invalid of [
      { enabled: false },
      { endTime: 0 },
      { startTime: 480, endTime: 480 },
      { validFrom: '2027-01-02', validUntil: '2027-01-01' },
      { validFrom: '2027-02-29' },
    ])
      expect(() => assertValidAvailabilityPattern({ ...pattern, ...invalid })).toThrow();
    const row = {
      enabled: true,
      available: false,
      validFrom: '2027-01-01T10:00:00+02:00',
      validUntil: '2027-01-01T09:00:00Z',
    };
    expect(() => assertValidAvailabilityException(row)).not.toThrow();
    expect(() =>
      assertValidAvailabilityException({ ...row, validUntil: '2027-01-01T08:00:00Z' }),
    ).toThrow();
    expect(() => assertValidAvailabilityException({ ...row, enabled: false })).toThrow();
  });

  it('registers private modern resources independently of the Panoptes subsystem', () => {
    const platform = MANATOS_COMPANY.platforms.find((p) => p.id === 'panoptes')!;
    const disabled = {
      ...MANATOS_COMPANY,
      subsystems: MANATOS_COMPANY.subsystems.map((s) =>
        s.key === 'availability' ? { ...s, selected: false } : s,
      ),
    };
    for (const metadata of [schedule, exception]) {
      const declaration = allManatOSEntityDeclarations[metadata.key]!;
      expect(declaration.apiResource).toBe('dedicated');
      expect(effectiveObjectKeys(MANATOS_COMPANY, null).has(metadata.key)).toBe(true);
      expect(effectiveObjectKeys(MANATOS_COMPANY, platform).has(metadata.key)).toBe(true);
      expect(effectiveEntityKeys(MANATOS_COMPANY, platform).has(metadata.key)).toBe(false);
      expect(effectiveObjectKeys(disabled, platform).has(metadata.key)).toBe(false);
      expect(effectiveObjectKeys(legacyCompany, platform).has(metadata.key)).toBe(false);
      for (const language of ['EN', 'EL'] as const) {
        expect(resolveMetadataText(metadata.label, language)).not.toBe(metadata.label);
        for (const field of Object.values(metadata.fieldDefinition))
          expect(resolveMetadataText(field.label, language)).not.toBe(field.label);
      }
    }
    for (const key of ['sys-guards', 'sys-guard-scheduling-availabilities']) {
      expect(effectiveObjectKeys(disabled, platform).has(key)).toBe(true);
    }
    expect(exception.relationships?.availability?.policies?.collectionWrite).toEqual({
      kind: 'children',
      authority: 'owner',
      remove: 'delete',
    });
  });
});
