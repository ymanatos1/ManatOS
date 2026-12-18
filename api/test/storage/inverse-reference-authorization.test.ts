import { describe, expect, it } from 'vitest';
import { SysBOPrincipalType, SysBOUserRole } from '@manatos/shared';
import { SYSTEM_AUDIT_ACTOR } from '../../src/audit/audit-service.js';
import { createTestApi } from '../support/test-helpers.js';

describe('User inverse Principal mutation authorization', () => {
  it('rejects non-admin self-service association and leaves both records unchanged', async () => {
    const { services } = await createTestApi();
    const user = await services.users.createUser(
      { name: 'SelfService', email: 'selfservice@example.test', role: SysBOUserRole.User },
      SYSTEM_AUDIT_ACTOR,
    );
    const principal = await services.principals.create(
      { name: 'Person', principalType: SysBOPrincipalType.Person, enabled: true },
      SYSTEM_AUDIT_ACTOR,
    );
    const beforePrincipal = await services.principals.get(principal.id);
    const beforeUser = await services.users.get(user.id);
    const actor = { userId: user.id, userName: user.name, source: 'user' as const };
    await expect(
      services.users.update(user.id, { principalId: principal.id }, actor),
    ).rejects.toThrow();
    expect((await services.principals.get(principal.id))?.userId).toBe(beforePrincipal?.userId);
    expect((await services.users.get(user.id))?.principalId).toBe(beforeUser?.principalId);
  });

  it('does not accept an inverse identity assignment supplied during self-registration', async () => {
    const { services } = await createTestApi();
    const person = await services.principals.create(
      { name: 'Registration Candidate', principalType: SysBOPrincipalType.Person, enabled: true },
      SYSTEM_AUDIT_ACTOR,
    );
    const attemptedInput = {
      name: 'GuestRegistration',
      email: 'guest-registration@example.test',
      principalId: person.id,
    };
    // The public input type excludes this Field; verify the service also ignores
    // an unexpected property supplied by an untyped runtime caller.
    const guest = await services.users.registerGuest(attemptedInput);
    expect(guest.role).toBe(SysBOUserRole.Guest);
    expect(guest.principalId ?? null).toBeNull();
    expect((await services.principals.get(person.id))?.userId ?? null).toBeNull();
  });

  it('atomically links, relinks, clears and rolls back conflicting inverse assignments', async () => {
    const { services } = await createTestApi();
    const user = await services.users.createUser(
      { name: 'RelinkingUser', email: 'relinking-user@example.test' },
      SYSTEM_AUDIT_ACTOR,
    );
    const otherUser = await services.users.createUser(
      { name: 'ExistingOwner', email: 'existing-owner@example.test' },
      SYSTEM_AUDIT_ACTOR,
    );
    const person = async (name: string) =>
      services.principals.create(
        { name, principalType: SysBOPrincipalType.Person, enabled: true },
        SYSTEM_AUDIT_ACTOR,
      );
    const first = await person('First Person');
    const second = await person('Second Person');
    const occupied = await person('Already Linked');
    await services.users.update(otherUser.id, { principalId: occupied.id }, SYSTEM_AUDIT_ACTOR);

    await services.users.update(user.id, { principalId: first.id }, SYSTEM_AUDIT_ACTOR);
    expect((await services.principals.get(first.id))?.userId).toBe(user.id);
    expect((await services.users.get(user.id))?.principalId).toBe(first.id);

    await services.users.update(user.id, { principalId: second.id }, SYSTEM_AUDIT_ACTOR);
    expect((await services.principals.get(first.id))?.userId).toBeNull();
    expect((await services.principals.get(second.id))?.userId).toBe(user.id);

    await expect(
      services.users.update(user.id, { principalId: occupied.id }, SYSTEM_AUDIT_ACTOR),
    ).rejects.toThrow();
    // The enclosing datastore transaction must not unlink Second Person on failure.
    expect((await services.principals.get(second.id))?.userId).toBe(user.id);
    expect((await services.principals.get(occupied.id))?.userId).toBe(otherUser.id);
    expect((await services.users.get(user.id))?.principalId).toBe(second.id);

    await services.users.update(user.id, { principalId: null }, SYSTEM_AUDIT_ACTOR);
    expect((await services.principals.get(second.id))?.userId).toBeNull();
    expect((await services.users.get(user.id))?.principalId).toBeNull();
  });
});
