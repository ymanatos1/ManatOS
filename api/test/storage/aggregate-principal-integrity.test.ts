import { describe, expect, it } from 'vitest';
import { SysBOPrincipalType } from '@manatos/shared';
import { SYSTEM_AUDIT_ACTOR } from '../../src/audit/audit-service.js';
import { createTestApi } from '../support/test-helpers.js';

describe('Principal aggregate domain invariants', () => {
  it('rejects changing a container with children into a non-container atomically', async () => {
    const { services } = await createTestApi();
    const parent = await services.principals.create(
      { name: 'Organization', principalType: SysBOPrincipalType.Company, enabled: true },
      SYSTEM_AUDIT_ACTOR,
    );
    const child = await services.principals.create(
      {
        name: 'Person',
        principalType: SysBOPrincipalType.Person,
        parentId: parent.id,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    await expect(
      services.principals.commitAggregate(
        {
          entriesOriginal: [parent, child],
          entries: [{ ...parent, principalType: SysBOPrincipalType.Person }, child],
        },
        SYSTEM_AUDIT_ACTOR,
      ),
    ).rejects.toThrow('cannot contain members');
    expect((await services.principals.get(parent.id))?.principalType).toBe(
      SysBOPrincipalType.Company,
    );
    expect((await services.principals.get(child.id))?.parentId).toBe(parent.id);
  });
});

describe('Principal aggregate final-state validation', () => {
  it('accepts reparenting before a container type change regardless of row order', async () => {
    const { services } = await createTestApi();
    const parent = await services.principals.create(
      { name: 'Company Parent', principalType: SysBOPrincipalType.Company, enabled: true },
      SYSTEM_AUDIT_ACTOR,
    );
    const child = await services.principals.create(
      {
        name: 'Person Child',
        principalType: SysBOPrincipalType.Person,
        parentId: parent.id,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    await services.principals.commitAggregate(
      {
        entriesOriginal: [parent, child],
        entries: [
          { ...parent, principalType: SysBOPrincipalType.Person },
          { ...child, parentId: null },
        ],
      },
      SYSTEM_AUDIT_ACTOR,
    );
    expect((await services.principals.get(parent.id))?.principalType).toBe(
      SysBOPrincipalType.Person,
    );
    expect((await services.principals.get(child.id))?.parentId).toBeNull();
  });

  it('rejects an indirect identity unlink by a non-admin and leaves the record unchanged', async () => {
    const { services } = await createTestApi();
    const user = await services.users.createUser(
      { name: 'Identity', email: 'aggregate-identity@example.test' },
      SYSTEM_AUDIT_ACTOR,
    );
    const principal = await services.principals.create(
      {
        name: 'Linked Person',
        principalType: SysBOPrincipalType.Person,
        userId: user.id,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    await expect(
      services.principals.commitAggregate(
        {
          entriesOriginal: [principal],
          entries: [{ ...principal, principalType: SysBOPrincipalType.Company }],
        },
        { userId: user.id, userName: user.name, source: 'user' },
      ),
    ).rejects.toThrow('Only an Administrator');
    expect((await services.principals.get(principal.id))?.userId).toBe(user.id);
    expect((await services.principals.get(principal.id))?.principalType).toBe(
      SysBOPrincipalType.Person,
    );
  });
});

describe('Principal identity change semantics', () => {
  it('does not require Admin for a null-to-null normalized no-op', async () => {
    const { services } = await createTestApi();
    const person = await services.principals.create(
      { name: 'No Identity', principalType: SysBOPrincipalType.Person, enabled: true },
      SYSTEM_AUDIT_ACTOR,
    );
    const actor = { userId: 'non-admin', userName: 'Non Admin', source: 'user' as const };
    await services.principals.update(
      person.id,
      { principalType: SysBOPrincipalType.Company },
      actor,
    );
    expect((await services.principals.get(person.id))?.userId).toBeNull();
  });

  it('forbids an indirect unlink via ordinary update for a non-admin', async () => {
    const { services } = await createTestApi();
    const user = await services.users.createUser(
      { name: 'Linked User', email: 'ordinary-unlink@example.test' },
      SYSTEM_AUDIT_ACTOR,
    );
    const person = await services.principals.create(
      {
        name: 'Linked Person',
        principalType: SysBOPrincipalType.Person,
        enabled: true,
        userId: user.id,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    await expect(
      services.principals.update(
        person.id,
        { principalType: SysBOPrincipalType.Company },
        { userId: user.id, userName: user.name, source: 'user' },
      ),
    ).rejects.toThrow('Only an Administrator');
    expect((await services.principals.get(person.id))?.userId).toBe(user.id);
  });

  it('swaps two exclusive User links without depending on aggregate row order', async () => {
    const { services } = await createTestApi();
    const firstUser = await services.users.createUser(
      { name: 'First User', email: 'first-swap@example.test' },
      SYSTEM_AUDIT_ACTOR,
    );
    const secondUser = await services.users.createUser(
      { name: 'Second User', email: 'second-swap@example.test' },
      SYSTEM_AUDIT_ACTOR,
    );
    const first = await services.principals.create(
      {
        name: 'First Person',
        principalType: SysBOPrincipalType.Person,
        enabled: true,
        userId: firstUser.id,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    const second = await services.principals.create(
      {
        name: 'Second Person',
        principalType: SysBOPrincipalType.Person,
        enabled: true,
        userId: secondUser.id,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    await services.principals.commitAggregate(
      {
        entriesOriginal: [first, second],
        entries: [
          { ...second, userId: firstUser.id },
          { ...first, userId: secondUser.id },
        ],
      },
      SYSTEM_AUDIT_ACTOR,
    );
    expect((await services.principals.get(first.id))?.userId).toBe(secondUser.id);
    expect((await services.principals.get(second.id))?.userId).toBe(firstUser.id);
  });

  it('releases exclusive links before assigning them to another aggregate member', async () => {
    const { services } = await createTestApi();
    const user = await services.users.createUser(
      { name: 'Transfer Target', email: 'transfer-target@example.test' },
      SYSTEM_AUDIT_ACTOR,
    );
    const original = await services.principals.create(
      {
        name: 'Original',
        principalType: SysBOPrincipalType.Person,
        enabled: true,
        userId: user.id,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    const next = await services.principals.create(
      { name: 'Next', principalType: SysBOPrincipalType.Person, enabled: true },
      SYSTEM_AUDIT_ACTOR,
    );
    // Deliberately list the new owner first to prove row-order independence.
    await services.principals.commitAggregate(
      {
        entriesOriginal: [original, next],
        entries: [
          { ...next, userId: user.id },
          { ...original, userId: null },
        ],
      },
      SYSTEM_AUDIT_ACTOR,
    );
    expect((await services.principals.get(original.id))?.userId).toBeNull();
    expect((await services.principals.get(next.id))?.userId).toBe(user.id);
  });
});
