// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import {
  bindRelatedIntents,
  disposeEntryRelatedCollections,
} from '../src/components/entry/EntryRelatedCollection.js';
import { EjsTransientMenus } from '../src/runtime/transient-menu.js';

const mounts: HTMLElement[] = [];
function mount(key: string) {
  const root = document.createElement('section');
  root.dataset['entryRelated'] = key;
  root.innerHTML = `
    <header class="manatos-entry-related-header">
      <strong>${key}</strong>
      <button class="manatos-entry-related-refresh" data-entry-related-refresh="${key}">Refresh</button>
      <div class="manatos-entry-related-views">
        <button data-entry-related-view-trigger="${key}" aria-expanded="false">View</button>
        <div class="manatos-entry-related-view-menu" hidden>
          <button data-entry-related-view-option="compact">Compact</button>
        </div>
      </div>
    </header>`;
  document.body.append(root);
  const trigger = root.querySelector<HTMLButtonElement>('[data-entry-related-view-trigger]')!;
  trigger.getBoundingClientRect = () =>
    ({
      top: 25,
      bottom: 59,
      left: 60,
      right: 210,
      width: 150,
      height: 34,
    }) as DOMRect;
  bindRelatedIntents(root);
  mounts.push(root);
  return { root, trigger };
}

afterEach(() => {
  for (const root of mounts) {
    disposeEntryRelatedCollections(root);
    root.remove();
  }
  mounts.length = 0;
});

describe('EJS1 related View menu lifecycle', () => {
  it('positions Refresh immediately before rightmost View and keeps semantic selection in Entry', () => {
    const { root, trigger } = mount('licenses');
    const header = root.querySelector('header')!;
    expect([...header.children].slice(-2).map((node) => node.className)).toEqual([
      'manatos-entry-related-refresh',
      'manatos-entry-related-views',
    ]);
    const intents: unknown[] = [];
    root.addEventListener('manatos:entry-child-intent', (event) => {
      intents.push((event as CustomEvent).detail);
    });
    trigger.click();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const menu = EjsTransientMenus.forDocument(document).panelFor(
      root,
      '.manatos-entry-related-view-menu',
    )!;
    expect(menu.parentElement).toBe(document.body);
    menu.querySelector<HTMLButtonElement>('button')!.click();
    expect(intents).toEqual([{ kind: 'related-view', key: 'licenses', view: 'compact' }]);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(menu.hidden).toBe(true);
    expect(menu.parentElement).toBe(root.querySelector('.manatos-entry-related-views'));
  });

  it('dismisses outside, Escape, and old View when opening another menu, without stealing clicks', () => {
    const first = mount('licenses');
    const second = mount('external-identities');
    const overlays = EjsTransientMenus.forDocument(document);
    first.trigger.click();
    expect(first.trigger.getAttribute('aria-expanded')).toBe('true');
    second.trigger.click();
    expect(first.trigger.getAttribute('aria-expanded')).toBe('false');
    expect(second.trigger.getAttribute('aria-expanded')).toBe('true');
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(second.trigger.getAttribute('aria-expanded')).toBe('false');
    first.trigger.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(first.trigger.getAttribute('aria-expanded')).toBe('false');
    expect(
      overlays.isOpen(overlays.panelFor(first.root, '.manatos-entry-related-view-menu')!),
    ).toBe(false);
    second.trigger.click();
    disposeEntryRelatedCollections(second.root);
    expect(second.trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.body.querySelector('[data-manatos-transient-overlay]')).toBeNull();
  });

  it('widens illustrated enum menus without widening ordinary enum menus', () => {
    const { root, trigger } = mount('licenses');
    const overlays = EjsTransientMenus.forDocument(document);
    const menu = document.createElement('div');
    menu.className = 'manatos-enum-menu';
    root.append(menu);
    overlays.open(menu, trigger, root, () => {});
    const ordinaryWidth = Number.parseFloat(menu.style.width);
    expect(ordinaryWidth).toBeGreaterThan(0);
    expect(ordinaryWidth).toBeLessThanOrEqual(window.innerWidth);
    overlays.close();
    const image = document.createElement('img');
    image.className = 'manatos-field-option-image';
    menu.append(image);
    overlays.open(menu, trigger, root, () => {});
    const illustratedWidth = Number.parseFloat(menu.style.width);
    expect(illustratedWidth).toBeGreaterThanOrEqual(ordinaryWidth);
    expect(illustratedWidth).toBeLessThanOrEqual(window.innerWidth);
    overlays.close();
  });

  it('aligns the split Save menu to the trailing edge without changing View placement', () => {
    const { root, trigger } = mount('licenses');
    const overlays = EjsTransientMenus.forDocument(document);
    trigger.getBoundingClientRect = () =>
      ({ top: 30, bottom: 64, left: 380, right: 400, width: 20, height: 34 }) as DOMRect;
    const menu = document.createElement('div');
    menu.className = 'manatos-uis-view-menu manatos-entry-save-menu';
    menu.hidden = true;
    root.append(menu);
    overlays.open(menu, trigger, root, () => {});
    expect(menu.parentElement).toBe(document.body);
    expect(Number.parseFloat(menu.style.left) + Number.parseFloat(menu.style.width)).toBe(400);
    overlays.close();
    expect(menu.hidden).toBe(true);
    expect(menu.parentElement).toBe(root);

    menu.className = 'manatos-uis-view-menu';
    overlays.open(menu, trigger, root, () => {});
    expect(menu.style.left).toBe('380px');
    overlays.close();
  });
});
