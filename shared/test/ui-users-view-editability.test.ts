import { describe, expect, it } from 'vitest';
import { sysBOUsersUIMetadata } from '../src/metadata/ui/manatos/auth/ui-users.js';
import { resolveSysBOUIView } from '../src/metadata/ui/view-resolution.js';

describe('SysUser inverse Principal editability belongs only to the full view', () => {
  it('retains Admin authorization in main without leaking it into read-only quickView', () => {
    const main = resolveSysBOUIView(sysBOUsersUIMetadata);
    const quick = resolveSysBOUIView(sysBOUsersUIMetadata, 'quickView');
    expect(main.metadata.record.fieldOverrides.principalId?.editable).toEqual({
      expression: "$user.permissions.userRole === 'Admin'",
    });
    expect(quick.metadata.record.readOnly).toBe(true);
    expect(quick.metadata.record.fieldOverrides.principalId).toBeUndefined();
    expect(sysBOUsersUIMetadata.record.fieldOverrides.principalId).toBeUndefined();
  });
});
