// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { UiTransientMenuCoordinator } from '../src/runtime/surfaces/TransientMenu';

const template = readFileSync(
  resolve(process.cwd(), 'src/components/sys-bo/entry/EntryLayoutCollectionComponent.html'),
  'utf8',
);

/** Exercise the real coordinator used by the related View menu; no substitute Angular directive. */
function createRelatedMenu(coordinator: UiTransientMenuCoordinator) {
  const root = document.createElement('header');
  root.className = 'manatos-entry-related-header';
  const refresh = document.createElement('button');
  refresh.className = 'manatos-entry-related-refresh';
  const views = document.createElement('div');
  views.className = 'manatos-entry-related-views';
  const anchor = document.createElement('button');
  anchor.textContent = 'View';
  anchor.setAttribute('aria-expanded', 'false');
  anchor.getBoundingClientRect = () =>
    ({ top: 30, bottom: 64, left: 45, right: 195, width: 150, height: 34 }) as DOMRect;
  views.append(anchor);
  root.append(refresh, views);
  document.body.append(root);

  let release: ((restore?: boolean) => void) | null = null;
  let selected = 0;
  let open = false;
  const close = (): void => {
    open = false;
    anchor.setAttribute('aria-expanded', 'false');
    release?.(false);
    release = null;
  };
  const toggle = (): void => {
    if (open) {
      close();
      return;
    }
    const menu = document.createElement('div');
    menu.className = 'manatos-entry-related-view-menu manatos-uis-view-menu';
    const option = document.createElement('button');
    option.textContent = 'Default';
    option.addEventListener('click', () => {
      selected += 1;
      close();
    });
    menu.append(option);
    views.append(menu);
    open = true;
    anchor.setAttribute('aria-expanded', 'true');
    release = coordinator.mount(menu, anchor, close);
  };
  anchor.addEventListener('click', toggle);
  return { root, anchor, close, toggle, selected: () => selected };
}

afterEach(() => document.body.replaceChildren());

describe('NG1 related View menu parity', () => {
  it('keeps Refresh before View and closes on selection, outside pointer, and Escape', () => {
    expect(template.indexOf('manatos-entry-related-refresh')).toBeGreaterThan(-1);
    expect(template).toContain('[manatosTransientMenu]="viewsAnchor"');
    expect(template).toContain('[onTransientDismiss]="dismissViews"');
    expect(template.indexOf('manatos-entry-related-refresh')).toBeLessThan(
      template.indexOf('class="manatos-entry-related-views"'),
    );
    const menu = createRelatedMenu(new UiTransientMenuCoordinator());
    expect([...menu.root.children].map((child) => child.className)).toEqual([
      'manatos-entry-related-refresh',
      'manatos-entry-related-views',
    ]);
    menu.toggle();
    const option = document.body.querySelector<HTMLButtonElement>(
      '.manatos-entry-related-view-menu button',
    )!;
    expect(option).not.toBeNull();
    option.click();
    expect(menu.selected()).toBe(1);
    expect(menu.anchor.getAttribute('aria-expanded')).toBe('false');
    menu.toggle();
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(menu.anchor.getAttribute('aria-expanded')).toBe('false');
    menu.toggle();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(menu.anchor.getAttribute('aria-expanded')).toBe('false');
    expect(document.body.querySelector('.manatos-entry-related-view-menu')).toBeNull();
    menu.close();
  });

  it('closes the previous related View when another related View opens', () => {
    const coordinator = new UiTransientMenuCoordinator();
    const first = createRelatedMenu(coordinator);
    const second = createRelatedMenu(coordinator);
    first.toggle();
    expect(first.anchor.getAttribute('aria-expanded')).toBe('true');
    second.toggle();
    expect(first.anchor.getAttribute('aria-expanded')).toBe('false');
    expect(second.anchor.getAttribute('aria-expanded')).toBe('true');
    expect(document.body.querySelectorAll('[data-manatos-transient-overlay]')).toHaveLength(1);
    second.close();
    first.close();
    expect(document.body.querySelectorAll('[data-manatos-transient-overlay]')).toHaveLength(0);
  });

  it('widens illustrated enum menus without widening ordinary enum menus', () => {
    const coordinator = new UiTransientMenuCoordinator();
    const { root, anchor } = createRelatedMenu(coordinator);
    const menu = document.createElement('div');
    menu.className = 'manatos-enum-menu';
    root.append(menu);
    let release = coordinator.mount(menu, anchor, () => {});
    const ordinaryWidth = Number.parseFloat(menu.style.width);
    expect(ordinaryWidth).toBeGreaterThan(0);
    expect(ordinaryWidth).toBeLessThanOrEqual(window.innerWidth);
    release();
    const image = document.createElement('img');
    image.className = 'manatos-field-option-image';
    menu.append(image);
    release = coordinator.mount(menu, anchor, () => {});
    const illustratedWidth = Number.parseFloat(menu.style.width);
    expect(illustratedWidth).toBeGreaterThanOrEqual(ordinaryWidth);
    expect(illustratedWidth).toBeLessThanOrEqual(window.innerWidth);
    release();
  });

  it('aligns the split Save menu to the trailing edge without changing View placement', () => {
    const coordinator = new UiTransientMenuCoordinator();
    const { root, anchor } = createRelatedMenu(coordinator);
    anchor.getBoundingClientRect = () =>
      ({ top: 30, bottom: 64, left: 380, right: 400, width: 20, height: 34 }) as DOMRect;
    const menu = document.createElement('div');
    menu.className = 'manatos-uis-view-menu manatos-entry-save-menu';
    root.append(menu);
    let release: ((restore?: boolean) => void) | undefined;
    release = coordinator.mount(menu, anchor, () => release?.(false));
    expect(menu.parentElement).toBe(document.body);
    expect(Number.parseFloat(menu.style.left) + Number.parseFloat(menu.style.width)).toBe(400);
    coordinator.dismiss();
    expect(menu.isConnected).toBe(false);

    menu.className = 'manatos-uis-view-menu';
    root.append(menu);
    release = coordinator.mount(menu, anchor, () => release?.(false));
    expect(menu.style.left).toBe('380px');
    coordinator.dismiss();
  });
});
