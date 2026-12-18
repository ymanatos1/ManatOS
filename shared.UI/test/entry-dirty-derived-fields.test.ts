import { describe, expect, it } from 'vitest';
import { deriveEntryFieldState } from '../src/components/entry/EntryEditState.js';

describe('Entry dirty-state baseline', () => {
  it('excludes calculated fields without suppressing editable-field changes', () => {
    const original = {
      firstName: 'Ada',
      lastName: 'Lovelace',
      fullName: 'Ada Lovelace',
      emailVerificationStatus: 'Not verified',
    };
    const current = {
      ...original,
      fullName: 'Derived name',
      emailVerificationStatus: 'Verified',
    };
    const derived = deriveEntryFieldState('sys-users', original, current, 'create', {
      create: true,
    });
    expect(derived.fields.fullName?.dirty).toBe(false);
    expect(derived.fields.emailVerificationStatus?.dirty).toBe(false);
    expect(derived.aggregate.dirty).toBe(false);
    const edited = deriveEntryFieldState(
      'sys-users',
      original,
      { ...current, firstName: 'Augusta' },
      'create',
      { create: true },
    );
    expect(edited.fields.firstName?.dirty).toBe(true);
    expect(edited.aggregate.dirty).toBe(true);
  });
});
