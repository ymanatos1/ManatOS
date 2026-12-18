/** Same License scope checks for aggregate writes and normal CRUD. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SysBOLicenseService } from '../../dist/services/sysbo/license-service.js';

const principalId = 'test-principal';
const record = { principalId, licensedPlatformId: 'protocrm', applicationId: null };
const actor = { userName: 'Test', userId: 'test' };
const service = new SysBOLicenseService({
  sysLicenses: {},
  sysPrincipals: {
    async getById(id) {
      return id === principalId ? { id } : null;
    },
  },
  sysApplications: {
    async getById(id) {
      return id === 'test-application' ? { id } : null;
    },
  },
});

test('License aggregate validation uses the existing shared domain scope rules', async () => {
  await service.validateAggregateMutation(record, record, actor);
  await service.validateAggregateMutation(
    { ...record, applicationId: 'test-application' },
    record,
    actor,
  );
  await assert.rejects(
    service.validateAggregateMutation({ ...record, principalId: 'missing' }, record, actor),
  );
  await assert.rejects(
    service.validateAggregateMutation({ ...record, licensedPlatformId: 'unknown' }, record, actor),
  );
  await assert.rejects(
    service.validateAggregateMutation({ ...record, applicationId: 'missing' }, record, actor),
  );
});

test('Independent Save never skips domain validation on an empty base update', async () => {
  const invalid = { ...record, id: 'existing-license', principalId: 'missing' };
  const owner = new SysBOLicenseService({
    sysLicenses: {
      async getById() {
        return invalid;
      },
    },
    sysPrincipals: {
      async getById() {
        return null;
      },
    },
  });
  await assert.rejects(owner.persistSavingBase(invalid, {}, actor), { code: 'NOT_FOUND' });
});
