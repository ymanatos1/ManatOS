// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { UiListPageLevel } from '@manatos/shared-ui';
import { updateListOpening } from '../src/components/list/List.js';

const level = (loading: boolean, error: string | null = null): UiListPageLevel =>
  ({ state: { list: { loading, error } } }) as unknown as UiListPageLevel;

function fixture(): {
  host: HTMLElement;
  row: HTMLElement;
  status: HTMLElement;
  overlay: HTMLElement;
} {
  const host = document.createElement('div');
  host.innerHTML =
    '<section data-list><div data-list-status hidden></div>' +
    '<div data-list-opening-overlay hidden><span data-list-opening-label></span></div>' +
    '<div class="manatos-list-rows"><button id="existing-row">Existing</button></div></section>';
  document.body.append(host);
  return {
    host,
    row: host.querySelector<HTMLElement>('#existing-row')!,
    status: host.querySelector<HTMLElement>('[data-list-status]')!,
    overlay: host.querySelector<HTMLElement>('[data-list-opening-overlay]')!,
  };
}

afterEach(() => document.body.replaceChildren());

describe('EJS1 List opening is component-owned and presentation-only', () => {
  it('delays the spinner while covering unfinished content, without replacing rows', () => {
    const { host, row, overlay, status } = fixture();
    updateListOpening(host, level(true), 'EN', { visible: false, covering: true });
    expect(host.querySelector('[data-list]')?.classList.contains('manatos-list-opening')).toBe(
      true,
    );
    expect(host.querySelector('[data-list]')?.getAttribute('aria-busy')).toBe('true');
    expect(overlay.hidden).toBe(true);
    expect(status.hidden).toBe(true);
    updateListOpening(host, level(true), 'EN', { visible: true, covering: true });
    expect(overlay.hidden).toBe(false);
    expect(overlay.textContent).toContain('Loading');
    expect(host.querySelector('#existing-row')).toBe(row);
  });

  it('reveals completed content, preserves DOM identity and translates independently', () => {
    const { host, row, overlay, status } = fixture();
    updateListOpening(host, level(true), 'EL', { visible: true, covering: true });
    expect(overlay.textContent).toContain('Φόρτωση');
    updateListOpening(host, level(false), 'EN', { visible: false, covering: false });
    expect(overlay.hidden).toBe(true);
    expect(status.hidden).toBe(true);
    expect(host.querySelector('[data-list]')?.getAttribute('aria-busy')).toBe('false');
    expect(host.querySelector('#existing-row')).toBe(row);
  });

  it('immediately exposes errors and makes them accessible', () => {
    const { host, status, overlay } = fixture();
    updateListOpening(host, level(false, 'Access denied'), 'EN', {
      visible: false,
      covering: false,
    });
    expect(overlay.hidden).toBe(true);
    expect(status.hidden).toBe(false);
    expect(status.getAttribute('role')).toBe('alert');
    expect(status.textContent).toBe('Access denied');
    expect(host.querySelector('[data-list]')?.classList.contains('manatos-list-opening')).toBe(
      false,
    );
  });

  it('does not mistake a later List refresh for another initial opening', () => {
    const { host, status, overlay } = fixture();
    updateListOpening(host, level(true), 'EN', { visible: false, covering: false });
    expect(overlay.hidden).toBe(true);
    expect(status.hidden).toBe(false);
    expect(status.getAttribute('role')).toBe('status');
    expect(status.textContent).toContain('Loading');
    expect(host.querySelector('[data-list]')?.getAttribute('aria-busy')).toBe('true');
    expect(host.querySelector('[data-list]')?.hasAttribute('inert')).toBe(true);
    updateListOpening(
      host,
      level(true),
      'EN',
      { visible: false, covering: false },
      { visible: true, covering: true },
    );
    expect(overlay.hidden).toBe(false);
    expect(overlay.classList.contains('manatos-list-activity-overlay')).toBe(true);
    updateListOpening(
      host,
      level(false),
      'EN',
      { visible: false, covering: false },
      { visible: false, covering: false },
    );
    expect(overlay.hidden).toBe(true);
    expect(host.querySelector('[data-list]')?.hasAttribute('inert')).toBe(false);
  });
});
