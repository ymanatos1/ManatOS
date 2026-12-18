import { describe, expect, it } from 'vitest';
import {
  PROTOCRM_PLATFORM_ID,
  SysBOLicenseStatus,
  SysBOPrincipalType,
  isCanonicalDateFieldValue,
  sysBOLicensesMetadata,
} from '@manatos/shared/modern';
import { SYSTEM_AUDIT_ACTOR } from '../../src/audit/audit-service.js';
import { createTestApi } from '../support/test-helpers.js';
import { GenericSysBOService } from '../../src/services/sysbo/generic-service.js';

/** Date is a generic metadata Field type; both License dates use the same canonical rule. */
describe('canonical Date Field validation at the generic API write boundary', () => {
  it('applies Create defaults in YYYY-MM-DD, and rejects invalid Create/Update Date values', async () => {
    const { services, store } = await createTestApi();
    const principal = await services.principals.create(
      {
        name: 'Date buyer',
        principalType: SysBOPrincipalType.Company,
        parentId: null,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    const input = {
      name: 'Canonical license',
      principalId: principal.id,
      licensedPlatformId: PROTOCRM_PLATFORM_ID,
      status: SysBOLicenseStatus.Active,
      quantity: 1,
      enabled: true,
    };
    const created = await services.licenses.create(input, SYSTEM_AUDIT_ACTOR);
    expect(isCanonicalDateFieldValue(created.validFrom)).toBe(true);
    expect(created.validFrom).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    for (const key of ['validFrom', 'validUntil'] as const) {
      await expect(
        services.licenses.update(created.id, { [key]: '2026-02-30' }, SYSTEM_AUDIT_ACTOR),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    }
    expect((await store.sysLicenses.getById(created.id))?.validFrom).toBe(created.validFrom);
    await expect(
      services.licenses.create(
        { ...input, name: 'Invalid license', validFrom: '2026-02-30' },
        SYSTEM_AUDIT_ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(store.sysLicenses.values()).toHaveLength(1);
  });

  it('rejects invalid Date values in aggregate drafts without persisting them', async () => {
    const { services, store } = await createTestApi();
    const principal = await services.principals.create(
      {
        name: 'Aggregate buyer',
        principalType: SysBOPrincipalType.Company,
        parentId: null,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    await expect(
      services.licenses.commitAggregate(
        {
          entries: [
            {
              id: 'draft:bad-date',
              name: 'Invalid date',
              enabled: true,
              principalId: principal.id,
              licensedPlatformId: PROTOCRM_PLATFORM_ID,
              validFrom: '2024-02-30',
            },
          ],
          entriesOriginal: [],
        },
        SYSTEM_AUDIT_ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(store.sysLicenses.values()).toHaveLength(0);
  });

  it('validates a metadata default after aggregate draft initialization', async () => {
    const { store } = await createTestApi();
    const service = new GenericSysBOService(store, store.sysLicenses, {
      ...sysBOLicensesMetadata,
      fieldDefinition: {
        ...sysBOLicensesMetadata.fieldDefinition,
        validFrom: {
          ...sysBOLicensesMetadata.fieldDefinition.validFrom,
          createDefaultValue: '2026-02-30',
        },
      },
    });
    await expect(
      service.commitAggregate(
        {
          entries: [{ id: 'draft:invalid-default', name: 'Invalid default', enabled: true }],
          entriesOriginal: [],
        },
        SYSTEM_AUDIT_ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(store.sysLicenses.values()).toHaveLength(0);
  });
});
