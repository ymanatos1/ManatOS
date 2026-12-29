import { describe, expect, it } from 'vitest';
import {
  initializeList,
  uiListHideEmptyToolbarActions,
  uiListOpeningSettled,
  type UiListPageLevel,
} from '../src/components/list/ListContentRuntime.js';

/** Successful emptiness must never be inferred from an initial zero-row snapshot. */
describe('R1 List toolbar state and recovery', () => {
  const state = (changes: Partial<UiListPageLevel['state']['list']> = {}, rows = 0) => {
    const initial = initializeList();
    return {
      ...initial,
      state: { ...initial.state, list: { ...initial.state.list, ...changes } },
      data: {
        ...initial.data,
        list: Array.from({ length: rows }, (_, i) => ({ id: String(i) })),
      },
    } as unknown as UiListPageLevel;
  };

  it('retains Refresh/View before loading and while loading, failing or stale', () => {
    expect(uiListHideEmptyToolbarActions(state())).toBe(false);
    expect(uiListHideEmptyToolbarActions(state({ loading: true, loadSucceeded: false }))).toBe(
      false,
    );
    expect(uiListHideEmptyToolbarActions(state({ loadSucceeded: true, loading: true }))).toBe(
      false,
    );
    expect(uiListHideEmptyToolbarActions(state({ loadSucceeded: true, error: 'offline' }))).toBe(
      false,
    );
    expect(uiListHideEmptyToolbarActions(state({ loadSucceeded: false, total: 0 }))).toBe(false);
  });

  it('hides only after an actual successful zero-result response', () => {
    expect(uiListHideEmptyToolbarActions(state({ loadSucceeded: true, total: 0 }))).toBe(true);
    expect(uiListHideEmptyToolbarActions(state({ loadSucceeded: true, total: 1 }))).toBe(false);
    expect(uiListHideEmptyToolbarActions(state({ loadSucceeded: true, total: 0 }, 1))).toBe(false);
  });

  it('settles opening when the first observed snapshot already has a result', () => {
    expect(uiListOpeningSettled(state())).toBe(false);
    expect(uiListOpeningSettled(state({ loading: true }))).toBe(false);
    expect(uiListOpeningSettled(state({ loadSucceeded: true, loading: false }))).toBe(true);
    expect(uiListOpeningSettled(state({ error: 'Access denied', loading: false }))).toBe(true);
  });
});
