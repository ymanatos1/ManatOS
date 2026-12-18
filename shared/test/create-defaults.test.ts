import { describe, expect, it } from 'vitest';
import { prepareSysBOCreateDefaults } from '../src/metadata/bo/create-defaults.js';
import { sysBOLicensesMetadata } from '../src/metadata/bo/manatos/licensing/bo-licenses.js';

/** Create and authorized draft preparation must share one defaulting policy. */
describe('canonical SysBO create defaults', () => {
  it('prepares metadata defaults without allocating a persisted identity', () => {
    const result = prepareSysBOCreateDefaults(sysBOLicensesMetadata);
    expect(result.status).toBe('Active');
    expect(result.quantity).toBe(1);
    expect(result.enabled).toBe(true);
    expect(typeof result.validFrom).toBe('string');
    expect(result.id).toBeUndefined();
  });

  it('does not overwrite explicit draft values during Create', () => {
    const input = { status: 'Inactive', quantity: 3, validFrom: '2024-01-01' };
    const result = prepareSysBOCreateDefaults(sysBOLicensesMetadata, input);
    expect(result).toMatchObject(input);
    expect(result.enabled).toBe(true);
    expect(input).toEqual({ status: 'Inactive', quantity: 3, validFrom: '2024-01-01' });
  });
});
