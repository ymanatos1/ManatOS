// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import {
  Ctx2UiListRuntime,
  Ctx2UiRoot,
  createUiEntityInvocation,
  initializeList,
  uiListHideEmptyToolbarActions,
  type UiFieldBehavior,
  type UiListPageLevel,
  type UiListColumn,
} from '@manatos/shared-ui';
import { renderListCell } from '../src/components/list/ListCell.js';
import { updateListRows } from '../src/components/list/ListRow.js';
import { updateListOpening } from '../src/components/list/List.js';
import { mountListPageHostWithRuntime } from '../src/components/list/ListPresentationHost.js';
import { updateListFilter } from '../src/components/list/header/ListFilter.js';
import { updateListViews } from '../src/components/list/header/ListViews.js';
import {
  updateListColumnsRow,
  renderRelatedColumnsRow,
  updateRelatedColumnsRow,
} from '../src/components/list/columns/ListColumnsRow.js';
import { updateListSortIndicators } from '../src/components/list/columns/ListColumnHeader.js';
import { createPopupBodyRenderers } from '../src/components/common/popups/PopupBodyRenderers.js';
import type { UiPopupTabDefinition } from '@manatos/shared-ui';
import type { UiPopupRuntime } from '@manatos/shared-ui/legacy-oracle';

const templates = [
  'ListRow',
  'ListCell',
  'ListEmpty',
  'AuthNotice',
  'ListColumnsRow',
  'ListColumnHeader',
  'ListColumnHeaderPlain',
];
const columns: readonly UiListColumn[] = [{ field: 'name', caption: 'Name', sortable: true }];
const behavior = {
  isPrimaryField: true,
  formatText: (value: unknown) => String(value),
  formatSelectorHtml: (value: unknown) => String(value),
  formatHtml: (
    value: unknown,
    _language: unknown,
    _row: unknown,
    _references: unknown,
    link: boolean,
  ) => (link ? `<a href="/record">${String(value)}</a>` : String(value)),
} as unknown as UiFieldBehavior;

function level(
  records: ReadonlyArray<Readonly<Record<string, unknown>>>,
  selectionMode: UiListPageLevel['state']['list']['selectionMode'] = 'none',
  loading = false,
  error: string | null = null,
  loadSucceeded = false,
): UiListPageLevel {
  const initial = initializeList();
  return {
    ...initial,
    control: {
      host: selectionMode === 'none' ? 'page' : 'popup',
      kind: 'list',
      entityName: 'sysPrincipals',
      instanceId: 'list-test',
      invocation: createUiEntityInvocation({
        entityName: 'sysPrincipals',
        purpose: selectionMode === 'none' ? 'browse' : 'select',
        presentation: { layout: 'list', view: 'main' },
        behavior: { selection: selectionMode },
      }),
    },
    layout: {},
    state: {
      ...initial.state,
      list: {
        ...initial.state.list,
        selectionMode,
        loading,
        error,
        loadSucceeded,
        total: records.length,
      },
    },
    data: { ...initial.data, list: [...records] },
  } as unknown as UiListPageLevel;
}

beforeEach(() => {
  for (const name of templates) {
    const template = document.createElement('template');
    template.dataset['uisComponentTemplate'] = name;
    const segment = name === 'AuthNotice' ? 'auth' : 'list';
    template.innerHTML = readFileSync(
      resolve('src', 'components', segment, 'templates', `${name}.html`),
      'utf8',
    );
    document.body.append(template);
  }
});
afterEach(() => document.body.replaceChildren());

describe('EJS1 List concrete ownership', () => {
  it('reveals Favored Lists rows when the initial query completes before the host attaches', async () => {
    const root = new Ctx2UiRoot({
      clientKind: 'list-test',
      clientVersion: '1',
      runtimeMode: 'test',
    });
    const entityKey = 'sys-favored-lists';
    const record = {
      id: '00000000-0000-4000-8000-000000000001',
      name: 'Companies',
      platformId: 'protocrm',
      entityKey: 'sys-principals',
      visibility: 'Public',
    };
    const runtime = new Ctx2UiListRuntime(root, entityKey, {
      async request<T>(request: import('@manatos/shared-ui').UiSurfaceResourceRequest) {
        expect(request).toMatchObject({ kind: 'sysbo.list', entityKey });
        return {
          items: [record],
          paging: { total: 1, totalPages: 1, page: 1, pageSize: 10 },
        } as T;
      },
    });
    const scope = document.createElement('main');
    scope.innerHTML =
      '<section data-list-page-host><div data-list><div data-list-opening-overlay></div>' +
      '<div class="manatos-list-rows"></div></div></section>';
    document.body.append(scope);
    try {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(runtime.level.state.list.loadSucceeded).toBe(true);
      const mounted = mountListPageHostWithRuntime(scope, entityKey, 'EN', {}, () => runtime);
      try {
        expect(scope.querySelector('[data-list]')?.getAttribute('aria-busy')).toBe('false');
        expect(scope.querySelector('[data-list-opening-overlay]')?.hasAttribute('hidden')).toBe(
          true,
        );
        expect(scope.querySelector('.manatos-list-rows')?.textContent).toContain(record.name);
      } finally {
        mounted.destroy();
      }
    } finally {
      root.dispose();
    }
  });

  it('reuses standalone Header nodes across column order and caption changes', () => {
    const host = document.createElement('section');
    host.innerHTML = '<div data-list-table-heading></div><div class="manatos-list-rows"></div>';
    document.body.append(host);
    const first = [
      { field: 'name', caption: 'Name', sortable: true },
      { field: 'status', caption: 'Status', sortable: false },
    ];
    updateListColumnsRow(host, first, 'v1');
    const name = host.querySelector<HTMLElement>('[data-list-column-field="name"]')!;
    const status = host.querySelector<HTMLElement>('[data-list-column-field="status"]')!;
    name.focus();
    updateListColumnsRow(
      host,
      [
        { field: 'status', caption: 'Κατάσταση', sortable: false },
        { field: 'name', caption: 'Όνομα', sortable: true },
      ],
      'v2',
    );
    expect(host.querySelector('[data-list-column-field="name"]')).toBe(name);
    expect(host.querySelector('[data-list-column-field="status"]')).toBe(status);
    expect(name.dataset['listColumnIndex']).toBe('1');
    expect(status.dataset['listColumnIndex']).toBe('0');
    expect(name.textContent).toContain('Όνομα');
    expect(document.activeElement).toBe(name);
  });

  it('replaces only Headers whose sortable template changes, in either direction', () => {
    const host = document.createElement('section');
    host.innerHTML = '<div data-list-table-heading></div><div class="manatos-list-rows"></div>';
    document.body.append(host);
    const initial = [
      { field: 'name', caption: 'Name', sortable: true },
      { field: 'status', caption: 'Status', sortable: false },
      { field: 'code', caption: 'Code', sortable: true },
    ];
    updateListColumnsRow(host, initial, 'v1');
    const name = host.querySelector<HTMLElement>('[data-list-column-field="name"]')!;
    const status = host.querySelector<HTMLElement>('[data-list-column-field="status"]')!;
    const code = host.querySelector<HTMLElement>('[data-list-column-field="code"]')!;
    code.focus();

    updateListColumnsRow(
      host,
      [
        { field: 'status', caption: 'Status', sortable: true },
        { field: 'code', caption: 'Code', sortable: true },
        { field: 'name', caption: 'Name', sortable: false },
      ],
      'v2',
    );
    const nowStatus = host.querySelector<HTMLElement>('[data-list-column-field="status"]')!;
    const nowName = host.querySelector<HTMLElement>('[data-list-column-field="name"]')!;
    expect(nowStatus).not.toBe(status);
    expect(nowName).not.toBe(name);
    expect(nowStatus.dataset['listSortField']).toBe('status');
    expect(nowStatus.querySelector('[data-list-sort-icon]')).not.toBeNull();
    expect(nowStatus.tabIndex).toBe(0);
    expect(nowName.hasAttribute('data-list-sort-field')).toBe(false);
    expect(nowName.querySelector('[data-list-sort-icon]')).toBeNull();
    expect(nowName.hasAttribute('tabindex')).toBe(false);
    expect(host.querySelector('[data-list-column-field="code"]')).toBe(code);
    expect(document.activeElement).toBe(code);

    updateListColumnsRow(host, initial, 'v3');
    expect(host.querySelector('[data-list-column-field="status"]')).not.toBe(nowStatus);
    expect(host.querySelector('[data-list-column-field="name"]')).not.toBe(nowName);
    expect(host.querySelector('[data-list-column-field="code"]')).toBe(code);
    expect(document.activeElement).toBe(code);
  });

  it('hides standalone sort controls for 0–1 total records and restores them at 2', () => {
    const host = document.createElement('section');
    host.innerHTML = '<div data-list-table-heading></div><div class="manatos-list-rows"></div>';
    document.body.append(host);
    const cols = [
      { field: 'name', caption: 'Name', sortable: true },
      { field: 'status', caption: 'Status', sortable: false },
    ];
    updateListColumnsRow(host, cols, 'stable');
    const name = host.querySelector<HTMLElement>('[data-list-column-field="name"]')!;
    const icon = name.querySelector<HTMLElement>('[data-list-sort-icon]')!;
    const current = (total: number): UiListPageLevel => {
      const snapshot = { state: { list: { total, sort: 'name', direction: 'asc' } } };
      return snapshot as unknown as UiListPageLevel;
    };
    for (const total of [0, 1]) {
      updateListSortIndicators(host, current(total));
      expect(icon.hidden).toBe(true);
      expect(name.hasAttribute('data-list-sort-field')).toBe(false);
      expect(name.hasAttribute('tabindex')).toBe(false);
      expect(name.hasAttribute('aria-sort')).toBe(false);
    }
    updateListSortIndicators(host, current(2));
    expect(host.querySelector('[data-list-column-field="name"]')).toBe(name);
    expect(icon.hidden).toBe(false);
    expect(name.dataset['listSortField']).toBe('name');
    expect(name.getAttribute('aria-sort')).toBe('ascending');
    expect(name.tabIndex).toBe(0);
    expect(
      host.querySelector('[data-list-column-field="status"] [data-list-sort-icon]'),
    ).toBeNull();
    updateListSortIndicators(host, current(1));
    expect(icon.hidden).toBe(true);
  });

  it('updates related sorting visibility without replacing the Header on result-count changes', () => {
    const host = document.createElement('section');
    host.innerHTML = '<div data-list-table-heading></div>';
    document.body.append(host);
    const cols = [{ field: 'name', caption: 'Name', sortable: true }];
    renderRelatedColumnsRow(host, cols, 'name', 'asc', false, false);
    const name = host.querySelector<HTMLElement>('[data-list-column-field="name"]')!;
    const icon = name.querySelector<HTMLElement>('[data-list-sort-icon]')!;
    expect(icon.hidden).toBe(true);
    expect(name.hasAttribute('data-list-sort-field')).toBe(false);
    updateRelatedColumnsRow(host, cols, 'name', 'asc', false, true);
    expect(host.querySelector('[data-list-column-field="name"]')).toBe(name);
    expect(icon.hidden).toBe(false);
    expect(name.dataset['listSortField']).toBe('name');
    expect(name.getAttribute('aria-sort')).toBe('ascending');
    updateRelatedColumnsRow(host, cols, 'name', 'asc', false, false);
    expect(host.querySelector('[data-list-column-field="name"]')).toBe(name);
    expect(icon.hidden).toBe(true);
    expect(name.hasAttribute('data-list-sort-field')).toBe(false);
    expect(name.hasAttribute('tabindex')).toBe(false);
  });

  it('lets ListCell render selector labels without links or post-render DOM surgery', () => {
    const html = renderListCell(
      behavior,
      'name',
      'Chosen',
      0,
      'EN',
      { id: 'one', name: 'Chosen' },
      {},
      columns[0],
      true,
    );
    expect(html).toContain('manatos-list-selector-name');
    expect(html).toContain('Chosen');
    expect(html).not.toContain('<a');
    expect(html).not.toContain('href=');
    expect(
      renderListCell(
        behavior,
        'name',
        'Chosen',
        0,
        'EN',
        { id: 'one', name: 'Chosen' },
        {},
        columns[0],
      ),
    ).toContain('<a');
  });

  it('uses explicit selector formatting even when rich markup contains a link-like literal', () => {
    const calls: string[] = [];
    const rich = {
      isPrimaryField: true,
      formatSelectorHtml: () => {
        calls.push('selector');
        return '<span class="rich-label"><i class="bi bi-person"></i> &lt;a&gt;Name</span>';
      },
      formatHtml: () => {
        calls.push('normal');
        return '<a href="/record">Name</a>';
      },
    } as unknown as UiFieldBehavior;
    const html = renderListCell(rich, 'name', 'Name', 0, 'EN', { id: 'one' }, {}, columns[0], true);
    expect(calls).toEqual(['selector']);
    expect(html).toContain('class="rich-label"');
    expect(html).toContain('bi-person');
    expect(html).toContain('&lt;a&gt;Name');
    expect(html).not.toContain('href=');
  });

  it('preserves stable row and cell DOM across reorder and updates only changed cells', () => {
    const host = document.createElement('section');
    host.innerHTML = '<div class="manatos-list-rows"></div>';
    document.body.append(host);
    const first = level([
      { id: 'a', name: 'Alpha' },
      { id: 'b', name: 'Beta' },
    ]);
    updateListRows(host, first, columns, 'v1', 'EN', () => behavior);
    const container = host.querySelector<HTMLElement>('.manatos-list-rows')!;
    const a = container.children[0] as HTMLElement;
    const b = container.children[1] as HTMLElement;
    const stableCell = b.querySelector('[data-list-cell-index="0"]')!;
    const activeLink = a.querySelector('a')!;
    let linkActions = 0;
    activeLink.addEventListener('click', (event) => {
      event.preventDefault();
      linkActions++;
    });
    let clicks = 0;
    b.addEventListener('click', () => clicks++);
    updateListRows(
      host,
      level([
        { id: 'b', name: 'Beta' },
        { id: 'a', name: 'Updated' },
      ]),
      columns,
      'v1',
      'EN',
      () => behavior,
    );
    expect(container.children[0]).toBe(b);
    expect(container.children[1]).toBe(a);
    expect(b.querySelector('[data-list-cell-index="0"]')).toBe(stableCell);
    expect((container.children[0] as HTMLElement).dataset['listRowIndex']).toBe('0');
    expect(container.children[1].textContent).toContain('Updated');
    expect(a.querySelector('a')).toBe(activeLink);
    activeLink.click();
    expect(linkActions).toBe(1);
    b.click();
    expect(clicks).toBe(1);
  });

  it('switches selector presentation when selection mode changes without retaining stale links', () => {
    const host = document.createElement('section');
    host.innerHTML = '<div class="manatos-list-rows"></div>';
    document.body.append(host);
    const records = [{ id: 'a', name: 'Alpha' }];
    updateListRows(host, level(records), columns, 'v1', 'EN', () => behavior);
    expect(host.querySelector('a')).not.toBeNull();
    updateListRows(host, level(records, 'single'), columns, 'v1', 'EN', () => behavior);
    expect(host.querySelector('a')).toBeNull();
    expect(host.querySelector('strong.manatos-list-selector-name')).not.toBeNull();
  });
});

describe('EJS1 List toolbar parity with Related Entries (page and popup)', () => {
  it('keeps Refresh in the same header and applies loaded-empty visibility only to Views', () => {
    const host = document.createElement('section');
    host.innerHTML = `
      <header class="manatos-list-header">
        <div data-list-layout="ListFilter"><button class="manatos-list-btn" data-list-refresh></button></div>
        <div data-list-layout="ListViews"><button class="manatos-list-btn" data-list-toggle-views></button></div>
      </header>`;
    document.body.append(host);
    const refresh = host.querySelector<HTMLButtonElement>('[data-list-refresh]')!;
    const views = host.querySelector<HTMLButtonElement>('[data-list-toggle-views]')!;
    refresh.hidden = true; // Reconciliation restores header Refresh even from a hidden node.
    for (const surface of ['page', 'popup']) {
      for (const state of [
        { snapshot: level([], 'none', true), disabled: true, hidden: false },
        { snapshot: level([], 'none', false, null, true), disabled: false, hidden: true },
        {
          snapshot: level([{ id: 'one', name: 'One' }], 'none', false, null, true),
          disabled: false,
          hidden: false,
        },
        {
          snapshot: level([], 'none', false, 'Network failure', false),
          disabled: false,
          hidden: false,
        },
      ]) {
        updateListFilter(host, state.snapshot, 'sys-users', 'EN');
        updateListViews(
          host,
          'sys-users',
          'EN',
          'main',
          false,
          uiListHideEmptyToolbarActions(state.snapshot),
        );
        expect(refresh.hidden, `${surface} Refresh visibility`).toBe(false);
        expect(refresh.disabled, `${surface} Refresh availability`).toBe(state.disabled);
        expect(views.hidden, `${surface} Views visibility`).toBe(state.hidden);
        expect(host.querySelectorAll('[data-list-refresh]')).toHaveLength(1);
      }
    }
    const viewTemplate = readFileSync(
      resolve('src', 'components', 'list', 'templates', 'ListViews.html'),
      'utf8',
    );
    const relatedSource = readFileSync(
      resolve('src', 'components', 'entry', 'EntryRelatedCollection.ts'),
      'utf8',
    );
    expect(viewTemplate).toContain('class="manatos-list-btn"');
    expect(viewTemplate).toContain('class="bi bi-grid"');
    expect(relatedSource).toContain("triggerIcon.className = 'bi bi-grid'");
  });
});

describe('EJS1 error-to-empty visual recovery (Page and Popup Lists)', () => {
  it('clears the error and places a successful empty result below column headers', () => {
    const host = document.createElement('section');
    host.innerHTML =
      '<section data-list><div data-list-status hidden></div>' +
      '<div class="manatos-list-table" data-list-table>' +
      '<div data-list-table-heading>NAME</div>' +
      '<div class="manatos-list-rows"></div></div></section>';
    document.body.append(host);
    const failure = level([], 'none', false, 'Unknown entity.', false);
    updateListRows(host, failure, columns, 'v1', 'EN', () => behavior);
    updateListOpening(host, failure, 'EN');
    expect(host.querySelector('[data-list-status]')?.textContent).toBe('Unknown entity.');
    expect(host.querySelector('.manatos-list-empty')).toBeNull();
    const recovered = level([], 'none', false, null, true);
    updateListRows(host, recovered, columns, 'v1', 'EN', () => behavior);
    updateListOpening(host, recovered, 'EN');
    expect((host.querySelector('[data-list-status]') as HTMLElement).hidden).toBe(true);
    const heading = host.querySelector('[data-list-table-heading]')!;
    const empty = host.querySelector('.manatos-list-empty')!;
    expect(empty.textContent).toContain('No entries');
    expect(heading.nextElementSibling?.contains(empty)).toBe(true);
    expect(uiListHideEmptyToolbarActions(recovered)).toBe(true);
  });
});

describe('EJS1 List initial opening', () => {
  it('shows the empty message after an empty initial result completes', () => {
    const host = document.createElement('section');
    host.innerHTML = '<div class="manatos-list-rows"></div>';
    document.body.append(host);
    updateListRows(host, level([], 'none', true), columns, 'v1', 'EN', () => behavior);
    expect(host.querySelector('.manatos-list-empty')).toBeNull();
    // An unknown zero-row snapshot is not a successful empty result.
    updateListRows(host, level([]), columns, 'v1', 'EN', () => behavior);
    expect(host.querySelector('.manatos-list-empty')).toBeNull();
    // No row/reference/view change; only the canonical success flag changes.
    updateListRows(host, level([], 'none', false, null, true), columns, 'v1', 'EN', () => behavior);
    expect(host.querySelector('.manatos-list-empty')?.textContent).toBeTruthy();
    expect(host.querySelector('[data-list-empty-refresh]')).toBeNull();
  });

  it('does not advertise empty success when initialization failed', () => {
    const host = document.createElement('section');
    host.innerHTML = '<div class="manatos-list-rows"></div>';
    document.body.append(host);
    updateListRows(host, level([], 'none', true), columns, 'v1', 'EN', () => behavior);
    updateListRows(
      host,
      level([], 'none', false, 'Unavailable'),
      columns,
      'v1',
      'EN',
      () => behavior,
    );
    expect(host.querySelector('.manatos-list-empty')).toBeNull();
    updateListRows(host, level([], 'none', false, null, true), columns, 'v1', 'EN', () => behavior);
    expect(host.querySelector('.manatos-list-empty')).not.toBeNull();
  });
});

describe('EJS1 Auth popup child ownership', () => {
  it('updates Notice through the registered Auth presenter, preserving its node', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const tab = {
      id: 'signin',
      content: [{ id: 'notice', kind: 'notice' }],
    } as unknown as UiPopupTabDefinition;
    const state = {
      level: {
        state: { notice: 'First', noticeTone: 'info' },
        data: { resources: { runtime: {} } },
      },
      activeTab: tab,
    };
    const runtime = state as unknown as UiPopupRuntime;
    const presenter = createPopupBodyRenderers(
      () => 'EN',
      () => ({}),
    ).resolve('standard');
    presenter.mount({
      root,
      runtime,
      tab,
      inputs: new Map(),
      render: () => {},
      reconcile: () => {},
    });
    const notice = root.querySelector('[data-ejs-popup-notice]');
    expect(notice).not.toBeNull();
    presenter.update?.(root, runtime);
    expect(notice?.textContent).toBe('First');
    state.level.state.notice = 'Second';
    state.level.state.noticeTone = 'danger';
    presenter.update?.(root, runtime);
    expect(root.querySelector('[data-ejs-popup-notice]')).toBe(notice);
    expect(notice?.textContent).toBe('Second');
    expect(notice?.classList.contains('sign-in-notice-danger')).toBe(true);
    state.level.state.noticeTone = 'info';
    presenter.update?.(root, runtime);
    expect(notice?.classList.contains('sign-in-notice-danger')).toBe(false);
    expect(root.querySelector('.sign-in-body')).not.toBeNull();
  });
});

describe('standalone/related shared Cell identity', () => {
  it('replaces only the Cell whose column field changes at the same index', () => {
    const host = document.createElement('section');
    host.innerHTML = '<div class="manatos-list-rows"></div>';
    document.body.append(host);
    const records = [{ id: 'one', name: 'Same', alias: 'Same' }];
    const byField = (i: number) => (i < 2 ? behavior : undefined);
    const firstColumns: readonly UiListColumn[] = [
      { field: 'name', caption: 'Name', sortable: true },
      { field: 'name', caption: 'Name again', sortable: true },
    ];
    updateListRows(host, level(records), firstColumns, 'view1', 'EN', byField);
    const originalRow = host.querySelector('[data-list-row-index]')!;
    const firstCell = originalRow.querySelector('[data-list-cell-index="0"]')!;
    const secondCell = originalRow.querySelector('[data-list-cell-index="1"]')!;
    const secondColumns: readonly UiListColumn[] = [
      { field: 'name', caption: 'Name', sortable: true },
      { field: 'alias', caption: 'Alias', sortable: true },
    ];
    updateListRows(host, level(records), secondColumns, 'view2', 'EN', byField);
    const currentRow = host.querySelector('[data-list-row-index]')!;
    expect(currentRow).toBe(originalRow);
    expect(currentRow.querySelector('[data-list-cell-index="0"]')).toBe(firstCell);
    expect(currentRow.querySelector('[data-list-cell-index="1"]')).not.toBe(secondCell);
    expect(
      currentRow.querySelector('[data-list-cell-index="1"]')?.getAttribute('data-list-cell-field'),
    ).toBe('alias');
  });
});
