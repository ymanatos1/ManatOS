// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  disposeRelatedListLoading,
  updateRelatedListLoading,
} from '../src/components/list/EmbeddedList.js';

function mountedList(): { root: HTMLElement; overlay: HTMLElement; row: HTMLElement } {
  const root = document.createElement('section');
  root.className = 'manatos-list manatos-list-embedded';
  root.innerHTML =
    '<div data-list-opening-overlay hidden><span data-list-opening-label></span></div>' +
    '<div class="manatos-list-rows"><button>Existing row</button></div>';
  document.body.append(root);
  return {
    root,
    overlay: root.querySelector<HTMLElement>('[data-list-opening-overlay]')!,
    row: root.querySelector<HTMLElement>('.manatos-list-rows button')!,
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('List-owned delayed embedded loading presentation', () => {
  it('skips fast requests without replacing existing rows', () => {
    const { root, overlay, row } = mountedList();
    updateRelatedListLoading(root, true, 'EN');
    vi.advanceTimersByTime(199);
    expect(overlay.hidden).toBe(true);
    updateRelatedListLoading(root, false, 'EN');
    vi.advanceTimersByTime(500);
    expect(overlay.hidden).toBe(true);
    expect(root.querySelector('.manatos-list-rows button')).toBe(row);
    disposeRelatedListLoading(root);
  });

  it('shows after 200 ms and dismisses immediately when finished', () => {
    const { root, overlay } = mountedList();
    updateRelatedListLoading(root, true, 'EL');
    vi.advanceTimersByTime(200);
    expect(overlay.hidden).toBe(false);
    expect(overlay.textContent).toContain('Φόρτωση');
    updateRelatedListLoading(root, false, 'EL');
    expect(overlay.hidden).toBe(true);
    disposeRelatedListLoading(root);
  });

  it('restarts its delay after parent loading has suppressed it', () => {
    const { root, overlay } = mountedList();
    updateRelatedListLoading(root, true, 'EN');
    vi.advanceTimersByTime(130);
    updateRelatedListLoading(root, false, 'EN');
    vi.advanceTimersByTime(220);
    expect(overlay.hidden).toBe(true);
    updateRelatedListLoading(root, true, 'EN');
    vi.advanceTimersByTime(199);
    expect(overlay.hidden).toBe(true);
    vi.advanceTimersByTime(1);
    expect(overlay.hidden).toBe(false);
    disposeRelatedListLoading(root);
  });

  it('cancels pending timers on disposal and isolates siblings', () => {
    const first = mountedList();
    const second = mountedList();
    updateRelatedListLoading(first.root, true, 'EN');
    updateRelatedListLoading(second.root, true, 'EN');
    disposeRelatedListLoading(first.root);
    first.root.remove();
    vi.advanceTimersByTime(210);
    expect(first.overlay.hidden).toBe(true);
    expect(second.overlay.hidden).toBe(false);
    disposeRelatedListLoading(second.root);
  });
});
