import { describe, expect, it } from 'vitest';
import { SysBOPrincipalType, SysBOUserRole, sysBOPrincipalsMetadata } from '@manatos/shared';
import { SYSTEM_AUDIT_ACTOR } from '../../src/audit/audit-service.js';
import { GenericSysBOService } from '../../src/services/sysbo/generic-service.js';
import { createTestApi } from '../support/test-helpers.js';

const absent = '11111111-1111-4111-8111-111111111111';

describe('transactional reference integrity', () => {
  it('rejects invalid source predicates and missing targets in generic writes', async () => {
    const { store } = await createTestApi();
    const generic = new GenericSysBOService(store, store.sysPrincipals, sysBOPrincipalsMetadata);
    await expect(
      generic.create(
        { name: 'Missing parent', principalType: SysBOPrincipalType.Person, parentId: absent },
        SYSTEM_AUDIT_ACTOR,
      ),
    ).rejects.toThrow();
    const person = await generic.create(
      { name: 'Person', principalType: SysBOPrincipalType.Person },
      SYSTEM_AUDIT_ACTOR,
    );
    const owner = await generic.create(
      { name: 'Owner', principalType: SysBOPrincipalType.Company },
      SYSTEM_AUDIT_ACTOR,
    );
    await expect(
      generic.update(owner.id, { parentId: absent }, SYSTEM_AUDIT_ACTOR),
    ).rejects.toThrow();
    expect((await generic.get(owner.id))?.parentId).not.toBe(absent);
    expect((await generic.get(person.id))?.id).toBe(person.id);
  });

  it('serializes conflicting assignments and leaves one durable owner', async () => {
    const { store, services } = await createTestApi();
    const generic = new GenericSysBOService(store, store.sysPrincipals, sysBOPrincipalsMetadata);
    const user = await services.users.createUser(
      { name: 'UniqueTarget', email: 'unique-target@example.test', role: SysBOUserRole.User },
      SYSTEM_AUDIT_ACTOR,
    );
    const outcome = await Promise.allSettled([
      generic.create(
        { name: 'Owner one', principalType: SysBOPrincipalType.Person, userId: user.id },
        SYSTEM_AUDIT_ACTOR,
      ),
      generic.create(
        { name: 'Owner two', principalType: SysBOPrincipalType.Person, userId: user.id },
        SYSTEM_AUDIT_ACTOR,
      ),
    ]);
    expect(outcome.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(outcome.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect([...store.sysPrincipals.values()].filter((row) => row.userId === user.id)).toHaveLength(
      1,
    );
  });

  it('rejects invalid relationships during aggregate commit without partial writes', async () => {
    const { store } = await createTestApi();
    const generic = new GenericSysBOService(store, store.sysPrincipals, sysBOPrincipalsMetadata);
    await expect(
      generic.commitAggregate(
        {
          entriesOriginal: [],
          entries: [
            {
              id: 'draft:first',
              name: 'Invalid',
              principalType: SysBOPrincipalType.Person,
              parentId: absent,
            },
          ],
        },
        SYSTEM_AUDIT_ACTOR,
      ),
    ).rejects.toThrow();
    expect([...store.sysPrincipals.values()]).toHaveLength(0);
  });
});
