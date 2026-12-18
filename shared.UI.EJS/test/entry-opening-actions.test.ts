// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { updateEntryOpeningActions } from '../src/components/entry/EntryPageHost.js';

afterEach(() => document.body.replaceChildren());

describe('EJS1 Entry opening action ownership', () => {
  const fixture = () => {
    const root = document.createElement('section');
    root.innerHTML =
      '<button data-entry-review-changes></button>' +
      '<button data-surface-action="save"></button>' +
      '<button data-surface-action="cancel"></button>';
    document.body.append(root);
    const save = root.querySelector<HTMLButtonElement>('[data-surface-action="save"]')!;
    const review = root.querySelector<HTMLButtonElement>('[data-entry-review-changes]')!;
    const cancel = root.querySelector<HTMLButtonElement>('[data-surface-action="cancel"]')!;
    return { root, save, review, cancel };
  };
  const entry = () => ({
    activeTab: 'General',
    uiViewKey: 'main',
    mode: 'edit' as const,
    caption: '',
    permissions: {},
    loading: false,
    saving: false,
    switching: false,
    dirty: true,
    valid: true,
    blocked: false,
    saveReady: true,
    error: null,
    recoveryFailed: false,
  });

  it('reenables Save immediately when Entry opening finishes', () => {
    const { root, save, review, cancel } = fixture();
    const state = entry();
    state.loading = true;
    updateEntryOpeningActions(root, state, true, true);
    expect(save.disabled).toBe(true);
    expect(review.disabled).toBe(true);
    expect(cancel.disabled).toBe(false);
    state.loading = false;
    updateEntryOpeningActions(root, state, true, false);
    expect(save.disabled).toBe(false);
    expect(review.disabled).toBe(false);
    expect(cancel.disabled).toBe(false);
  });

  it('uses canonical Save/dirty/saving eligibility on every presentation transition', () => {
    const { root, save, review } = fixture();
    const state = entry();
    state.saving = true;
    state.dirty = false;
    updateEntryOpeningActions(root, state, true, false);
    expect(save.disabled).toBe(true);
    expect(review.disabled).toBe(true);
    state.saving = false;
    state.saveReady = false;
    updateEntryOpeningActions(root, state, true, false);
    expect(save.disabled).toBe(true);
    state.saveReady = true;
    state.recoveryFailed = true;
    updateEntryOpeningActions(root, state, true, false);
    expect(save.disabled).toBe(true);
    state.recoveryFailed = false;
    state.dirty = true;
    updateEntryOpeningActions(root, state, false, false);
    expect(save.disabled).toBe(false);
    state.saveReady = false;
    updateEntryOpeningActions(root, state, false, false);
    expect(save.disabled).toBe(true);
  });

  it('rebinds eligibility to replacement action markup without restarting the activity', () => {
    const { root } = fixture();
    const state = entry();
    updateEntryOpeningActions(root, state, true, true);
    root.innerHTML =
      '<button data-entry-review-changes></button><button data-surface-action="save"></button>';
    updateEntryOpeningActions(root, state, true, false);
    expect(root.querySelector<HTMLButtonElement>('[data-surface-action="save"]')!.disabled).toBe(
      false,
    );
  });
});
