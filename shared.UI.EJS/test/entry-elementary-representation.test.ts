// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  createUiEntityInvocation,
  type UiEntryLevel,
  type UiEntityInvocation,
} from '@manatos/shared-ui';
import { EjsTransientMenus } from '../src/runtime/transient-menu.js';
import {
  disposeReadonlyFieldTools,
  updateEntryFormFields,
} from '../src/components/entry/fields/FormField.js';

const guid = '11111111-1111-4111-8111-111111111111';

function render(
  record: Record<string, unknown>,
  references: Record<string, readonly Record<string, unknown>[]> = {},
  presentation: Partial<UiEntityInvocation['presentation']> = {},
) {
  const root = document.createElement('div');
  root.innerHTML = `
    <div class="manatos-entry-layout-field">
      <div data-entry-readonly-field="name" data-entry-representation="entry-link">
        <div class="manatos-entry-readonly-label"></div>
        <div class="manatos-entry-readonly-value"></div>
      </div>
      <div data-entry-readonly-field="createdBy" data-entry-representation="summary">
        <div class="manatos-entry-readonly-label"></div>
        <div class="manatos-entry-readonly-value"></div>
      </div>
    </div>`;
  const level = {
    control: {
      host: 'page',
      kind: 'entry',
      entityName: 'SysUsers',
      instanceId: 'entry-test',
      invocation: createUiEntityInvocation({
        entityName: 'sysUsers',
        purpose: 'view',
        presentation: { layout: 'entry', view: 'main', ...presentation },
      }),
    },
    data: { current: record, references, referenceCatalogueStatus: {}, history: {} },
    state: { fields: {}, entry: { uiViewKey: 'main' } },
  } as unknown as UiEntryLevel;
  return { root, level };
}

describe('EJS1 elementary summary Field integration', () => {
  it('keeps read-only Field tools and value in one cell across refreshes', () => {
    const { root, level } = render({ id: guid, createdAt: '2026-08-31T01:15:55.801Z' });
    root.innerHTML = `<div class="manatos-entry-layout-field">
      <div data-entry-readonly-field="id" data-entry-representation="summary">
        <div class="manatos-entry-readonly-label"></div>
        <div class="manatos-entry-readonly-value">
          <span data-entry-field-tools-slot></span>
        </div>
      </div>
    </div>`;
    document.body.append(root);
    try {
      updateEntryFormFields(root, level, 'sys-users', 'EN');
      const field = root.querySelector<HTMLElement>('[data-entry-readonly-field="id"]')!;
      const value = field.querySelector<HTMLElement>('.manatos-entry-readonly-value')!;
      const slot = value.querySelector<HTMLElement>('[data-entry-field-tools-slot]')!;
      const toggle = slot.querySelector<HTMLButtonElement>('[data-entry-field-tools]')!;
      expect(field.children).toHaveLength(2); // Label and one value/tools cell.
      expect(value.firstElementChild).toBe(slot);
      expect(toggle).not.toBeNull();
      expect(value.querySelector('.manatos-audit-id-chip')?.textContent).toBe(guid);
      expect(slot.querySelector('[data-entry-field-action="inspect-ctx"]')).toBeNull();

      const actions: unknown[] = [];
      root.addEventListener('manatos:entry-field-tool', (event) =>
        actions.push((event as CustomEvent).detail),
      );
      // Closed menus defer rendering; opening mounts the same menu in the overlay.
      updateEntryFormFields(root, level, 'sys-users', 'EN', true);
      expect(slot.querySelector('[data-entry-field-action="copy"]')).toBeNull();
      toggle.getBoundingClientRect = () =>
        ({ top: 20, bottom: 40, left: 20, right: 40, width: 20, height: 20 }) as DOMRect;
      toggle.click();
      const menu = EjsTransientMenus.forDocument(document).panelFor(
        slot,
        '.manatos-field-tool-menu',
      )!;
      const copy = menu.querySelector<HTMLButtonElement>('[data-entry-field-action="copy"]')!;
      const inspect = menu.querySelector('[data-entry-field-action="inspect-ctx"]');
      expect(copy).not.toBeNull();
      expect(inspect).not.toBeNull();
      for (let update = 0; update < 3; update += 1) {
        updateEntryFormFields(root, level, 'sys-users', 'EN', true);
        expect(slot.querySelector('[data-entry-field-tools]')).toBe(toggle);
        expect(menu.querySelector('[data-entry-field-action="copy"]')).toBe(copy);
        expect(slot.querySelectorAll('[data-entry-field-tools]')).toHaveLength(1);
        expect(value.querySelectorAll('.manatos-audit-id-chip')).toHaveLength(1);
        expect(menu.querySelector('[data-entry-field-action="inspect-ctx"]')).toBe(inspect);
      }
      copy.click();
      expect(actions).toEqual([{ field: 'id', action: 'copy' }]);
    } finally {
      disposeReadonlyFieldTools(root);
      root.remove();
    }
  });
  it('suppresses read-only Field tools only when the surface explicitly disables them', () => {
    const { root, level } = render({ id: guid }, {}, { fieldToolsVisible: false });
    root.innerHTML = `<div data-entry-readonly-field="id" data-entry-representation="summary">
      <div class="manatos-entry-readonly-label"></div>
      <div class="manatos-entry-readonly-value">
        <span data-entry-field-tools-slot></span>
      </div>
    </div>`;
    document.body.append(root);
    try {
      updateEntryFormFields(root, level, 'sys-users', 'EN', true);
      expect(root.querySelector('.manatos-field-tools')).toBeNull();
      expect(root.querySelector('[data-entry-field-action]')).toBeNull();
      expect(root.querySelector('.manatos-audit-id-chip')?.textContent).toBe(guid);
      updateEntryFormFields(root, level, 'sys-users', 'EN', true);
      expect(root.querySelector('.manatos-field-tools')).toBeNull();
      expect(root.querySelector('[data-entry-field-action]')).toBeNull();
      expect(root.querySelector('.manatos-audit-id-chip')?.textContent).toBe(guid);
    } finally {
      disposeReadonlyFieldTools(root);
      root.remove();
    }
  });
  it('hides the complete layout slot and restores it when Field visibility changes', () => {
    const { root, level } = render({ id: guid, name: 'Example' });
    root.innerHTML = `<div class="manatos-entry-layout-field">
      <div data-entry-readonly-field="name" data-entry-representation="summary">
        <div class="manatos-entry-readonly-label"></div>
        <div class="manatos-entry-readonly-value"></div>
      </div></div>`;
    const state = level.state.fields as Record<string, unknown>;
    state['name'] = { visible: false, editable: false, dirty: false, valid: true, issues: [] };
    updateEntryFormFields(root, level, 'sys-users', 'EN');
    const slot = root.querySelector<HTMLElement>('.manatos-entry-layout-field')!;
    expect(slot.hidden).toBe(true);
    expect(slot.querySelector<HTMLElement>('[data-entry-readonly-field]')?.hidden).toBe(true);
    state['name'] = { visible: true, editable: false, dirty: false, valid: true, issues: [] };
    updateEntryFormFields(root, level, 'sys-users', 'EN');
    expect(slot.hidden).toBe(false);
  });

  it('omits the redundant portrait caption while retaining the Field identity', () => {
    const { root, level } = render({ id: guid, photo: null });
    root.innerHTML = `<div class="manatos-entry-layout-field">
      <div data-entry-readonly-field="photo" data-entry-representation="portrait">
        <div class="manatos-entry-readonly-label"></div>
        <div class="manatos-entry-readonly-value"></div>
      </div></div>`;
    updateEntryFormFields(root, level, 'sys-users', 'EN');
    const field = root.querySelector<HTMLElement>('[data-entry-readonly-field="photo"]')!;
    const label = field.querySelector<HTMLElement>('.manatos-entry-readonly-label')!;
    expect(field.hidden).toBe(false);
    expect(label.hidden).toBe(true);
    expect(label.textContent).toBe('');
    expect(field.dataset['entryReadonlyField']).toBe('photo');
  });

  it('renders an owning-record action only with host read authority', () => {
    const { root, level } = render({ id: guid, name: 'Example' });
    updateEntryFormFields(root, level, 'sys-users', 'EN', false, () => false);
    expect(
      root.querySelector('[data-entry-readonly-field="name"] .manatos-entry-readonly-label')
        ?.textContent,
    ).toBe('User name:');
    expect(root.querySelector('[data-entry-readonly-field="name"] button')).toBeNull();
    updateEntryFormFields(root, level, 'sys-users', 'EN', false, (key) => key === 'sys-users');
    const link = root.querySelector<HTMLAnchorElement>('[data-entry-readonly-field="name"] a');
    expect(link).not.toBeNull();
    expect(link?.getAttribute('href')).toBe(`/bo/sys-users/${guid}`);
    const events: unknown[] = [];
    root.addEventListener('manatos:reference-view', (event) =>
      events.push((event as CustomEvent).detail),
    );
    link!.click();
    expect(events).toEqual([{ entityKey: 'sys-users', id: guid }]);
  });

  it('lets authorized Account Entry links reach the page router, not the popup viewer', () => {
    const principalId = '22222222-2222-4222-8222-222222222222';
    const { root, level } = render(
      { id: guid, name: 'Example', principalId },
      { 'sys-principals': [{ id: principalId, name: 'Example Principal' }] },
      { entryLinkTarget: 'page' },
    );
    root.insertAdjacentHTML(
      'beforeend',
      `<div data-entry-readonly-field="principalId" data-entry-representation="entry-link">
        <div class="manatos-entry-readonly-label"></div>
        <div class="manatos-entry-readonly-value"></div>
      </div>`,
    );
    const grants = new Set(['sys-users', 'sys-principals']);
    const popupEvents: unknown[] = [];
    root.addEventListener('manatos:reference-view', (event) =>
      popupEvents.push((event as CustomEvent).detail),
    );
    updateEntryFormFields(root, level, 'sys-users', 'EN', false, (key) => grants.has(key));
    const user = root.querySelector<HTMLAnchorElement>('[data-entry-readonly-field="name"] a')!;
    const principal = root.querySelector<HTMLAnchorElement>(
      '[data-entry-readonly-field="principalId"] a',
    )!;
    expect(user.getAttribute('href')).toBe(`/bo/sys-users/${guid}`);
    expect(principal.getAttribute('href')).toBe(`/bo/sys-principals/${principalId}`);
    const click = (link: HTMLAnchorElement) => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      link.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(click(user)).toBe(false);
    expect(click(principal)).toBe(false);
    grants.delete('sys-principals');
    expect(click(principal)).toBe(true);
    expect(popupEvents).toEqual([]);
    updateEntryFormFields(root, level, 'sys-users', 'EN', false, (key) => grants.has(key));
    expect(root.querySelector('[data-entry-readonly-field="principalId"] a')).toBeNull();
  });

  it('uses only an authorized user reference to resolve actor names', () => {
    const { root, level } = render(
      { id: guid, createdBy: guid },
      {
        'sys-users': [{ id: guid, name: 'Author name' }],
        'sys-principals': [{ id: guid, name: 'Wrong name' }],
      },
    );
    updateEntryFormFields(root, level, 'sys-principals', 'EN', false, () => false);
    const label = () =>
      root.querySelector('[data-entry-readonly-field="createdBy"] .manatos-entry-readonly-value')
        ?.textContent ?? '';
    expect(label()).not.toContain('Author name');
    expect(label()).not.toContain('Wrong name');
    updateEntryFormFields(root, level, 'sys-principals', 'EN', false, (key) => key === 'sys-users');
    expect(label()).toContain('Author name');
  });
});
