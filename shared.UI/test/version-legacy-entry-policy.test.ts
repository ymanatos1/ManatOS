import { describe, expect, it } from 'vitest';
import { deriveEntryFieldState } from '../src/components/entry/EntryEditState.js';

const baseline = {
  name: 'Dikigoriko',
  fullName: 'Legal software',
  version: '0.2',
  description: 'original',
  enabled: true,
};

const derive = (current: typeof baseline, mode: 'edit' | 'create' = 'edit') =>
  deriveEntryFieldState('sys-applications', baseline, current, mode, {
    update: true,
    create: true,
  });

describe('EUI-0016 existing Version Field policy', () => {
  it('preserves an unchanged historic Version while editing an unrelated field', () => {
    const state = derive({ ...baseline, description: 'edited' });
    expect(state.fields.version.issues).toEqual([]);
    expect(state.fields.version.dirty).toBe(false);
    expect(state.fields.description.dirty).toBe(true);
    expect(state.aggregate.saveReady).toBe(true);
  });

  it('does not invent strict Version validation that EJS0 and the API never had', () => {
    const edited = derive({ ...baseline, version: '0.3' });
    expect(edited.fields.version.issues).toEqual([]);
    expect(edited.fields.version.dirty).toBe(true);
    expect(edited.aggregate.saveReady).toBe(true);
    const created = derive({ ...baseline }, 'create');
    expect(created.fields.version.issues).toEqual([]);
  });
});
