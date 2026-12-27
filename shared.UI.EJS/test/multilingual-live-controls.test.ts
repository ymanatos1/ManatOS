// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  uiEntryFooterActions,
  uiEntryTabs,
  type Ctx2UiEntryPageRuntime,
  type UiEntryTab,
  type UiListPageLevel,
} from '@manatos/shared-ui';
import type { MetadataLanguage } from '@manatos/shared/modern';
import { EntryContextualHelp } from '../src/components/entry/EntryContextualHelp.js';
import { updateListAdd } from '../src/components/list/header/ListAdd.js';
import { updateListFilterFieldPresentation } from '../src/components/list/header/ListFilterField.js';
import { updateListPagination } from '../src/components/list/pagination/ListPagination.js';
import { updateEntryTabs } from '../src/components/entry/EntryTabs.js';
import {
  renderSurfaceActions,
  updateEntryFooterActions,
} from '../src/components/surfaces/SurfaceActions.js';
import { updateEntryElementaryLabels } from '../src/components/entry/EntrySections.js';
import {
  reconcileChoiceItems,
  updateNativeSelectChoices,
  updateChoiceLabel,
  revealChoiceLabels,
} from '../src/components/common/ChoicePresentation.js';
import { reconcileListCell } from '../src/components/list/ListCell.js';
import { PicturesField } from '../src/components/entry/fields/types/PicturesField.js';
import type { UiEntryFieldPresentation } from '@manatos/shared-ui';
import type { UiEntryLayoutItem } from '@manatos/shared-ui';

describe('EJS1 language-only reconciliation', () => {
  it('localizes contextual help without refetching or changing API-owned content', async () => {
    let language: MetadataLanguage = 'EN';
    const tabs = (locale = language) =>
      uiEntryTabs('sys-ext-auth-providers', locale).filter((tab) => tab.id === 'secrets');
    const item = tabs()[0]!.layout.find(
      (part) => part.kind === 'component' && part.component.key === 'contextual-help',
    )!;
    const root = document.createElement('div');
    root.innerHTML = `<section data-entry-tab-index="0">
      <div data-entry-component-key="contextual-help" data-entry-layout-id="${item.layoutId}">
        <details><summary data-entry-help-title></summary><div data-entry-help-content></div></details>
      </div></section>`;
    const panel = root.querySelector<HTMLElement>('section')!;
    const details = root.querySelector('details')!;
    const record = { provider: 'Google' };
    let requests = 0;
    let complete!: (catalogue: { providers: Record<string, unknown>[] }) => void;
    const pending = new Promise<{ providers: Record<string, unknown>[] }>((resolve) => {
      complete = resolve;
    });
    const runtime = {
      level: { data: { current: record } },
      presentationExpressionContext: { evaluateExpression: () => record.provider },
      loadProviderDefinitions: () => {
        requests++;
        return pending;
      },
    } as unknown as Ctx2UiEntryPageRuntime;
    const component = new EntryContextualHelp(
      runtime,
      tabs,
      () => language,
      () => true,
    );
    try {
      component.mount(root);
      expect(root.textContent).toContain('Loading guidance…');
      details.open = true;
      language = 'EL';
      component.update(true);
      expect(root.textContent).toContain('Φόρτωση οδηγιών…');
      complete({
        providers: [
          {
            provider: 'Google',
            secretsHelp: { title: 'Provider instructions', warning: '<literal warning>' },
          },
        ],
      });
      await pending;
      expect(root.querySelector('strong')?.textContent).toBe('Σημαντικό:');
      expect(root.textContent).toContain('<literal warning>');
      expect(root.querySelector('summary')?.textContent).toBe('Provider instructions');
      panel.hidden = true;
      language = 'EN';
      component.update(true);
      expect(root.querySelector('strong')?.textContent).toBe('Σημαντικό:');
      panel.hidden = false;
      component.update(true);
      expect(root.querySelector('strong')?.textContent).toBe('Important:');
      expect(root.querySelector('details')).toBe(details);
      expect(details.open).toBe(true);
      record.provider = 'Unavailable';
      component.update();
      expect(root.textContent).toContain('Help is unavailable.');
      language = 'EL';
      component.update(true);
      expect(root.textContent).toContain('Δεν υπάρχουν διαθέσιμες οδηγίες.');
      expect(requests).toBe(1);
    } finally {
      component.dispose();
    }
  });

  it('preserves mounted Add and Filter controls, their listeners and typed input state', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <button data-list-add title="Create new entry"><i></i> Add new</button>
      <div data-list-filter-panel>
        <label data-list-layout="ListFilterField" data-list-filter-field="name">
          <span data-list-filter-caption>Name</span><input data-list-filter-name="name" value="draft" />
        </label>
      </div>`;
    const add = root.querySelector<HTMLButtonElement>('[data-list-add]')!;
    const input = root.querySelector<HTMLInputElement>('[data-list-filter-name]')!;
    let clicks = 0;
    add.addEventListener('click', () => clicks++);
    document.body.append(root);
    input.focus();
    input.value = 'editing';
    updateListAdd(root, 'EL');
    const panel = root.querySelector<HTMLElement>('[data-list-filter-panel]')!;
    updateListFilterFieldPresentation(
      panel,
      { field: 'name', caption: 'Όνομα', type: 'email', options: [] },
      'sys-users',
      { data: { filters: { name: 'canonical' } } } as unknown as UiListPageLevel,
      'EL',
    );
    expect(root.querySelector('[data-list-add]')).toBe(add);
    expect(add.textContent).toContain('Νέα εγγραφή');
    expect(root.querySelector('[data-list-filter-name]')).toBe(input);
    expect(input.value).toBe('editing');
    expect(document.activeElement).toBe(input);
    expect(panel.querySelector('[data-list-filter-field]')?.textContent).toContain('Όνομα');
    add.click();
    expect(clicks).toBe(1);
    root.remove();
  });

  it('translates pagination accessibility without replacing the select or buttons', () => {
    const root = document.createElement('div');
    root.innerHTML = `<footer data-list-layout="ListPagination">
      <span data-list-page-indicator></span><nav data-list-pagination-nav>
        <button data-list-page-action="first"></button>
        <button data-list-page-action="previous"></button>
        <button data-list-page-action="next"></button>
        <button data-list-page-action="last"></button>
      </nav><label>Rows<select data-list-rows-per-page>
        <option value="2">2</option><option value="5">5</option>
      </select></label>
    </footer>`;
    const select = root.querySelector<HTMLSelectElement>('select')!;
    select.dataset['options'] = '2,5';
    const next = root.querySelector<HTMLButtonElement>('[data-list-page-action="next"]')!;
    const level = {
      state: {
        list: {
          total: 12,
          totalPages: 6,
          page: 2,
          pageSize: 2,
          pageSizeOptions: [2, 5],
          loading: false,
        },
      },
    } as unknown as UiListPageLevel;
    updateListPagination(root, level, 'EL');
    expect(root.querySelector('select')).toBe(select);
    expect(root.querySelector('[data-list-page-action="next"]')).toBe(next);
    expect(select.getAttribute('aria-label')).toBe('Γραμμές ανά σελίδα');
    expect(next.getAttribute('aria-label')).toBe('Επόμενη σελίδα');
    expect(root.querySelector('[data-list-page-indicator]')?.textContent).toBe('Σελίδα 2 από 6');
  });

  it('refreshes tab text and footer policy labels while retaining the tab and exit controls', () => {
    const context = {
      mode: 'edit' as const,
      record: { id: 'other' },
      permissions: { update: true },
    };
    const root = document.createElement('div');
    root.innerHTML = `<button role="tab" data-entry-tab="general"><i></i> General</button>
      <section data-entry-tab-index="0"></section>
      ${renderSurfaceActions('entry', 'popup', 'sys-users', 'EN', uiEntryFooterActions('sys-users', 'EN', context))}`;
    const tab = root.querySelector<HTMLButtonElement>('[data-entry-tab]')!;
    const close = root.querySelector<HTMLElement>('[data-surface-action="cancel"]');
    updateEntryTabs(root, [{ id: 'general', label: 'Γενικά' }] as UiEntryTab[], 'general');
    updateEntryFooterActions(
      root,
      uiEntryFooterActions('sys-users', 'EL', context),
      'EL',
      () => {},
    );
    expect(root.querySelector('[data-entry-tab]')).toBe(tab);
    expect(tab.textContent).toContain('Γενικά');
    expect(root.querySelector('[data-surface-action="cancel"]')).toBe(close);
    expect(root.querySelector('[data-surface-action="save-close"]')?.textContent).toContain(
      'Αποθήκευση',
    );
    expect(root.querySelector('[data-surface-action="save"]')?.textContent).toContain(
      'Αποθήκευση και παραμονή',
    );
  });

  it('relocalizes unfinished components and inline actions without replacing their DOM', () => {
    const root = document.createElement('div');
    root.innerHTML = `<section data-entry-tab-index="0">
      <div data-entry-layout-id="help" data-entry-component-key="text-panel">
        <span>Provider help</span><small>Under construction</small>
      </div>
      <div data-entry-layout-id="inline">
        <div data-entry-layout-id="set-password">
          <button data-entry-action="setPassword">Set Password</button>
        </div>
      </div>
      <input value="draft" />
    </section>`;
    const items = [
      {
        kind: 'component',
        layoutId: 'help',
        label: 'Βοήθεια παρόχου',
        component: { key: 'text-panel' },
      },
      {
        kind: 'inline',
        layoutId: 'inline',
        content: [
          {
            kind: 'action',
            layoutId: 'set-password',
            action: 'setPassword',
            label: 'Ορισμός κωδικού',
            enabled: true,
          },
        ],
      },
    ] as unknown as readonly UiEntryLayoutItem[];
    const status = root.querySelector<HTMLElement>('[data-entry-component-key]')!;
    const button = root.querySelector<HTMLButtonElement>('[data-entry-action]')!;
    const input = root.querySelector<HTMLInputElement>('input')!;
    let clicks = 0;
    button.addEventListener('click', () => clicks++);
    document.body.append(root);
    input.focus();
    updateEntryElementaryLabels(root, items, 'EL');
    expect(root.querySelector('[data-entry-component-key]')).toBe(status);
    expect(root.querySelector('[data-entry-action]')).toBe(button);
    expect(status.querySelector('span')?.textContent).toBe('Βοήθεια παρόχου');
    expect(status.querySelector('small')?.textContent).toBe('Υπό κατασκευή');
    expect(button.textContent).toBe('Ορισμός κωδικού');
    expect(button.disabled).toBe(false);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('draft');
    button.click();
    expect(clicks).toBe(1);
    root.remove();
  });
});

describe('P5 native localization identity', () => {
  it('retains closed View labels but immediately retires a revoked option', () => {
    const menu = document.createElement('div');
    const update = (items: readonly { key: string; label: string }[], visible: boolean) =>
      reconcileChoiceItems(
        menu,
        items,
        (item) => item.key,
        (item, previous) => {
          const button = previous ?? document.createElement('button');
          let label = button.querySelector('span');
          if (!label) {
            label = document.createElement('span');
            label.textContent = item.label;
            button.append(label);
          }
          updateChoiceLabel(label, item.label, visible);
          return button;
        },
      );
    update(
      [
        { key: 'a', label: 'Alpha' },
        { key: 'b', label: 'Beta' },
      ],
      false,
    );
    const alpha = menu.firstElementChild!;
    update([{ key: 'a', label: 'Άλφα' }], false);
    expect(menu.children).toHaveLength(1);
    expect(menu.firstElementChild).toBe(alpha);
    expect(alpha.textContent).toBe('Alpha');
    revealChoiceLabels(menu);
    expect(alpha.textContent).toBe('Άλφα');
  });

  it('retains choice controls when labels and localized ordering change', () => {
    const select = document.createElement('select');
    updateNativeSelectChoices(select, [
      { value: 'a', label: 'Alpha' },
      { value: 'b', label: 'Beta' },
    ]);
    const alpha = select.options[0];
    const beta = select.options[1];
    updateNativeSelectChoices(select, [
      { value: 'b', label: 'Βήτα', disabled: true },
      { value: 'a', label: 'Άλφα' },
    ]);
    expect(select.options[0]).toBe(beta);
    expect(select.options[1]).toBe(alpha);
    expect(alpha.textContent).toBe('Άλφα');
    expect(beta.disabled).toBe(true);
    updateNativeSelectChoices(select, [{ value: 'a', label: 'Άλφα' }]);
    expect(Array.from(select.options)).toEqual([alpha]);
  });

  it('relocalizes picture collection captions without replacing a thumbnail or pending preview', () => {
    const host = document.createElement('div');
    host.setAttribute('data-entry-page-host', '');
    host.setAttribute('data-entry-record-id', 'principal');
    const root = document.createElement('div');
    root.innerHTML = `<div data-entry-control><div data-pictures-items></div><button data-picture-choose></button><span data-picture-loading></span><span data-pictures-count></span><span data-pictures-help></span></div>`;
    host.append(root);
    const component = new PicturesField(root);
    const field = {
      field: 'pictures',
      entityKey: 'sys-principals',
      language: 'EN',
      label: 'Pictures',
      readOnly: false,
      value: [{ id: 'pending:1', pending: true }],
    } as unknown as UiEntryFieldPresentation;
    component.update(field);
    const image = root.querySelector<HTMLImageElement>('img')!;
    const remove = root.querySelector<HTMLButtonElement>('[data-picture-action="remove"]')!;
    image.src = 'data:image/png;base64,preview';
    component.update({ ...field, language: 'EL', label: 'Φωτογραφίες' });
    expect(root.querySelector('img')).toBe(image);
    expect(image.getAttribute('src')).toBe('data:image/png;base64,preview');
    expect(image.alt).toBe('Φωτογραφίες');
    expect(root.querySelector('[data-picture-action="remove"]')).toBe(remove);
    expect(remove.title).toBe('Διαγραφή εικόνας');
    expect(root.querySelector('[data-pictures-count]')?.textContent).toBe('1 φωτογραφία.');
    expect(root.querySelector('[data-pictures-help]')?.textContent).toContain(
      'Προσθέστε φωτογραφίες',
    );
  });

  it('relocalizes List cell descriptions without replacing photos or action controls', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<div title="English"><img src="/photo" alt="English"><button>English</button></div>';
    const cell = root.firstElementChild as HTMLElement;
    const photo = cell.querySelector('img');
    const action = cell.querySelector('button');
    const template = document.createElement('template');
    template.innerHTML =
      '<div title="Greek"><img src="/photo" alt="Greek"><button>Greek</button></div>';
    reconcileListCell(cell, template.content.firstElementChild as HTMLElement);
    expect(root.firstElementChild).toBe(cell);
    expect(cell.querySelector('img')).toBe(photo);
    expect(photo?.getAttribute('alt')).toBe('Greek');
    expect(cell.querySelector('button')).toBe(action);
    expect(action?.textContent).toBe('Greek');
    template.innerHTML = '<div title="Greek"><img src="/other-photo" alt="Greek"></div>';
    reconcileListCell(cell, template.content.firstElementChild as HTMLElement);
    expect(root.firstElementChild).not.toBe(cell);
    expect(root.querySelector('button')).toBeNull();
  });
});
