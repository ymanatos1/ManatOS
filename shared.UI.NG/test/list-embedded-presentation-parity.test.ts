// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { provideZonelessChangeDetection, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ExpandableListRow,
  List,
  ListColumnsRow,
  ListPagination,
  MultiViewExpandableList,
} from '@manatos/shared-ui-ng';

const columns = [
  { field: 'name', caption: 'Name', sortable: true },
  { field: 'status', caption: 'Status', sortable: false },
] as const;

async function create<T>(component: Type<T>) {
  await TestBed.configureTestingModule({
    imports: [component],
    providers: [provideZonelessChangeDetection()],
  }).compileComponents();
  return TestBed.createComponent(component);
}

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('NG1 / EJS1 List parity: child-owned Headers and Rows', () => {
  it('keeps one header Refresh and matches the Related Entries View icon', () => {
    const base = resolve('src', 'components', 'sys-bo');
    const filter = readFileSync(resolve(base, 'list', 'header', 'ListFilter.html'), 'utf8');
    const views = readFileSync(resolve(base, 'list', 'header', 'ListViews.html'), 'utf8');
    const list = readFileSync(resolve(base, 'list', 'List.html'), 'utf8');
    const related = readFileSync(
      resolve(base, 'entry', 'EntryLayoutCollectionComponent.html'),
      'utf8',
    );
    expect(filter).toContain('data-list-refresh');
    expect(filter).not.toMatch(/data-list-refresh\s*\n\s*\[hidden\]/);
    expect(list).toContain('<manatos-list-header />');
    expect(list).not.toContain('data-list-empty-refresh');
    expect(views).toContain('class="manatos-list-btn"');
    expect(views).toContain('class="bi bi-grid"');
    expect(related).toContain('class="bi bi-grid"');
  });

  it('P3 renders localized permission explanations through sanitized native List Cells', async () => {
    const fixture = await create(List);
    fixture.componentRef.setInput('embeddedEntityKey', 'user-entity-permissions');
    fixture.componentRef.setInput('embeddedColumns', [{ field: 'create', caption: 'Create' }]);
    const row = {
      id: 'sys-users',
      create: 'scoped',
      __fieldExplanations: {
        create: [
          {
            code: 'panoptesUserCreate',
            organizationName: 'PHOENIX & "Company"',
            allowedValues: ['User'],
          },
        ],
      },
    };
    fixture.componentRef.setInput('embeddedRows', [row]);
    fixture.componentRef.setInput('embeddedLanguage', 'EN');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const tooltip = () => root.querySelector('[data-list-cell-value] [title]');
    // Angular's sanitizer emits numeric entities, including non-ASCII characters.
    // Happy DOM can retain them literally in attributes; a browser decodes them.
    const tooltipText = () =>
      tooltip()
        ?.getAttribute('title')
        ?.replace(/&#(\d+);/g, (_, codePoint) => String.fromCodePoint(Number(codePoint)));
    expect(tooltipText()).toContain('PHOENIX & "Company"');
    expect(tooltipText()).toContain('Allowed User roles: User.');
    expect(root.querySelectorAll('.manatos-field-badge--warning')).toHaveLength(1);
    fixture.componentRef.setInput('embeddedLanguage', 'EL');
    fixture.detectChanges();
    expect(tooltipText()).toContain('Επιτρεπόμενοι ρόλοι χρηστών: Χρήστης.');
    expect(tooltipText()).toContain('PHOENIX & "Company"');
    fixture.componentRef.setInput('embeddedRows', [{ id: row.id, create: row.create }]);
    fixture.detectChanges();
    expect(tooltip()).toBeNull();
    fixture.destroy();
  });

  it('PERM-08 mounts a generic rich Cell lazily and updates its visible tooltip in place', async () => {
    const fixture = await create(List);
    const content = { title: 'Details', sections: [{ bullets: ['Literal <b> & Ελληνικά'] }] };
    const row = { id: 'a', enabled: true, __fieldTooltips: { enabled: content } };
    fixture.componentRef.setInput('embeddedEntityKey', 'sys-users');
    fixture.componentRef.setInput('embeddedColumns', [{ field: 'enabled', caption: 'Enabled' }]);
    fixture.componentRef.setInput('embeddedRows', [row]);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const anchor = root.querySelector<HTMLElement>('[data-list-cell-value]')!;
    anchor.style.visibility = 'visible';
    const rect = new DOMRect(10, 10, 80, 20);
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(rect);
    vi.spyOn(anchor, 'getClientRects').mockReturnValue([rect] as unknown as DOMRectList);
    expect(document.querySelector('.manatos-rich-tooltip')).toBeNull();
    expect(anchor.tabIndex).toBe(0);
    anchor.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
    const tooltip = document.querySelector<HTMLElement>('.manatos-rich-tooltip')!;
    expect(tooltip.textContent).toContain('Literal <b> & Ελληνικά');
    expect(tooltip.querySelector('b')).toBeNull();
    fixture.componentRef.setInput('embeddedLanguage', 'EL');
    fixture.componentRef.setInput('embeddedRows', [
      { ...row, __fieldTooltips: { enabled: { ...content, title: 'Λεπτομέρειες' } } },
    ]);
    fixture.detectChanges();
    expect(root.querySelector('[data-list-cell-value]')).toBe(anchor);
    expect(document.querySelector('.manatos-rich-tooltip')).toBe(tooltip);
    expect(tooltip.textContent).toContain('Λεπτομέρειες');
    fixture.componentRef.setInput('embeddedRows', [{ id: row.id, enabled: true }]);
    fixture.detectChanges();
    expect(document.querySelector('.manatos-rich-tooltip')).toBeNull();
    expect(anchor.hasAttribute('tabindex')).toBe(false);
    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('derives a single content-aware track layout for both Header and related Rows', async () => {
    const fixture = await create(List);
    fixture.componentRef.setInput('embeddedColumns', [
      { field: 'name', caption: 'Full name' },
      { field: 'enabled', caption: 'Enabled', representation: 'badge' },
    ]);
    fixture.componentRef.setInput('embeddedRows', [
      { id: 'a', name: 'A long descriptive related entity name', enabled: true },
    ]);
    fixture.detectChanges();
    const root = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('[data-list]')!;
    const initial = root.style.getPropertyValue('--manatos-list-column-tracks');
    expect(initial).toContain('minmax(');
    expect(initial.split('minmax(')).toHaveLength(3);
    fixture.componentRef.setInput('embeddedRows', [{ id: 'a', name: 'X', enabled: true }]);
    fixture.detectChanges();
    expect(root.style.getPropertyValue('--manatos-list-column-tracks')).not.toBe(initial);
    fixture.destroy();
  });

  it('reuses compatible Headers through reorder, caption changes, and a sortable transition', async () => {
    const fixture = await create(ListColumnsRow);
    fixture.componentRef.setInput('embeddedColumns', columns);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    document.body.append(root);
    const headers = root.querySelectorAll<HTMLElement>('manatos-list-column-header');
    const name = headers[0]!;
    const status = headers[1]!;
    // A passive Header is not keyboard-focusable. Focus the initially sortable Header.
    const focused = name.querySelector<HTMLElement>('[role="columnheader"]')!;
    focused.focus();
    expect(document.activeElement).toBe(focused);

    fixture.componentRef.setInput('embeddedColumns', [
      { field: 'status', caption: 'Current status', sortable: true },
      { field: 'name', caption: 'Full name', sortable: true },
    ]);
    fixture.detectChanges();
    const reordered = root.querySelectorAll<HTMLElement>('manatos-list-column-header');
    expect(reordered[0]).toBe(status);
    expect(reordered[1]).toBe(name);
    expect(document.activeElement).toBe(focused);
    expect(focused.textContent).toContain('Full name');
    expect(status.textContent).toContain('Current status');
    expect(status.querySelector('.manatos-list-sort-icon')).not.toBeNull();
    expect(name.querySelector('.manatos-list-sort-icon')).not.toBeNull();
    // A second metadata update removes sorting without replacing the Header owner.
    fixture.componentRef.setInput('embeddedColumns', [
      { field: 'status', caption: 'Current status', sortable: true },
      { field: 'name', caption: 'Full name', sortable: false },
    ]);
    fixture.detectChanges();
    expect(root.querySelectorAll('manatos-list-column-header')[1]).toBe(name);
    expect(name.querySelector('.manatos-list-sort-icon')).toBeNull();
    expect(name.querySelector('[role="columnheader"]')?.getAttribute('tabindex')).toBeNull();
    fixture.destroy();
  });

  it('keeps a focused, unchanged Header when a sibling changes sortability', async () => {
    const fixture = await create(ListColumnsRow);
    fixture.componentRef.setInput('embeddedColumns', columns);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    document.body.append(root);
    const stable = root.querySelectorAll<HTMLElement>('manatos-list-column-header')[1]!;
    const focusTarget = stable.querySelector<HTMLElement>('[role="columnheader"]')!;
    focusTarget.focus();
    fixture.componentRef.setInput('embeddedColumns', [
      { field: 'name', caption: 'Name', sortable: false },
      { field: 'status', caption: 'Status', sortable: false },
    ]);
    fixture.detectChanges();
    expect(root.querySelectorAll('manatos-list-column-header')[1]).toBe(stable);
    expect(document.activeElement).toBe(focusTarget);
    fixture.destroy();
  });

  it('preserves keyed related Row instances across reorder and updates their Cell contents', async () => {
    const fixture = await create(List);
    fixture.componentRef.setInput('embeddedRows', [
      { id: 'record-a', name: 'Alpha', email: 'alpha@example.org' },
      { id: 'record-b', name: 'Beta', email: 'beta@example.org' },
    ]);
    fixture.componentRef.setInput('embeddedColumns', [
      { field: 'name', caption: 'Name' },
      { field: 'email', caption: 'Email' },
    ]);
    fixture.componentRef.setInput('embeddedEntityKey', 'sys-users');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const before = root.querySelectorAll<HTMLElement>('manatos-list-row');
    const alpha = before[0]!;
    const beta = before[1]!;

    fixture.componentRef.setInput('embeddedRows', [
      { id: 'record-b', name: 'Beta revised', email: 'beta@example.org' },
      { id: 'record-a', name: 'Alpha', email: 'alpha@example.org' },
    ]);
    fixture.detectChanges();
    const after = root.querySelectorAll<HTMLElement>('manatos-list-row');
    expect(after[0]).toBe(beta);
    expect(after[1]).toBe(alpha);
    expect(after[0]?.textContent).toContain('Beta revised');
    expect(after[0]?.getAttribute('data-list-row-index')).toBe('0');
    fixture.destroy();
  });

  it('tracks separate relationships to the same record by relationship identity', async () => {
    const fixture = await create(List);
    fixture.componentRef.setInput('embeddedColumns', [{ field: 'name', caption: 'Name' }]);
    fixture.componentRef.setInput('embeddedEntityKey', 'sys-users');
    fixture.componentRef.setInput('embeddedRows', [
      { id: 'record', __relationshipId: 'relation-1', name: 'First' },
      { id: 'record', __relationshipId: 'relation-2', name: 'Second' },
    ]);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const first = root.querySelectorAll('manatos-list-row')[0]!;
    const second = root.querySelectorAll('manatos-list-row')[1]!;
    fixture.componentRef.setInput('embeddedRows', [
      { id: 'record', __relationshipId: 'relation-2', name: 'Second revised' },
      { id: 'record', __relationshipId: 'relation-1', name: 'First' },
    ]);
    fixture.detectChanges();
    const reordered = root.querySelectorAll('manatos-list-row');
    expect(reordered[0]).toBe(second);
    expect(reordered[1]).toBe(first);
    expect(reordered[0]?.textContent).toContain('Second revised');
    fixture.destroy();
  });

  it('preserves stable Cells when the declared columns change without adding a View action', async () => {
    const fixture = await create(List);
    fixture.componentRef.setInput('embeddedRows', [{ id: 'record-a', name: 'Alpha' }]);
    fixture.componentRef.setInput('embeddedColumns', [{ field: 'name', caption: 'Name' }]);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const original = root.querySelector('manatos-list-cell');
    fixture.componentRef.setInput('embeddedColumns', [
      { field: 'name', caption: 'Name' },
      { field: 'enabled', caption: 'Enabled' },
    ]);
    fixture.detectChanges();
    expect(root.querySelectorAll('manatos-list-cell')).toHaveLength(2);
    expect(root.querySelectorAll('manatos-list-cell')[0]).toBe(original);
    expect(root.querySelector('[data-entry-related-view-row]')).toBeNull();
    fixture.componentRef.setInput('embeddedColumns', [{ field: 'name', caption: 'Name' }]);
    fixture.detectChanges();
    expect(root.querySelectorAll('manatos-list-cell')).toHaveLength(1);
    expect(root.querySelector('manatos-list-cell')).toBe(original);
    fixture.destroy();
  });

  it('routes a referenced-record link separately from the owning-record link', async () => {
    const fixture = await create(List);
    const ownerId = '11111111-1111-4111-8111-111111111111';
    const referenceId = '22222222-2222-4222-8222-222222222222';
    const record = { id: ownerId, name: 'User', principalId: referenceId };
    fixture.componentRef.setInput('embeddedEntityKey', 'sys-users');
    fixture.componentRef.setInput('embeddedRows', [record]);
    fixture.componentRef.setInput('embeddedColumns', [
      { field: 'name', caption: 'Name' },
      { field: 'principalId', caption: 'Principal' },
    ]);
    fixture.componentRef.setInput('embeddedReferences', {
      'sys-principals': [{ id: referenceId, name: 'Organization' }],
    });
    const opened = vi.fn();
    fixture.componentInstance.embeddedRowOpen.subscribe(opened);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const referenced = root.querySelector<HTMLAnchorElement>(
      `a[href="/bo/sys-principals/${referenceId}"]`,
    )!;
    referenced.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(opened).not.toHaveBeenCalled();
    const own = root.querySelector<HTMLAnchorElement>('a[data-uis-entry-own-link]')!;
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    own.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened).toHaveBeenCalledWith(record);
    fixture.destroy();
  });

  it('changes embedded layout without remounting Rows, Cell controls or Pagination', async () => {
    const fixture = await create(List);
    fixture.componentRef.setInput('embeddedRows', [{ id: 'record-a', name: 'Alpha' }]);
    fixture.componentRef.setInput('embeddedColumns', [{ field: 'name', caption: 'Name' }]);
    fixture.componentRef.setInput('embeddedPaging', {
      page: 1,
      pageSize: 2,
      total: 4,
      totalPages: 2,
    });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const row = root.querySelector('manatos-list-row');
    const cell = root.querySelector('manatos-list-cell');
    const select = root.querySelector('select');
    fixture.componentRef.setInput('embeddedLayout', 'panel-list');
    fixture.detectChanges();
    expect(root.querySelector('.manatos-list-panel-layout')).not.toBeNull();
    expect(root.querySelector('manatos-list-row')).toBe(row);
    expect(root.querySelector('manatos-list-cell')).toBe(cell);
    expect(root.querySelector('select')).toBe(select);
    fixture.destroy();
  });
});

describe('NG1 / EJS1 List parity: Pagination ownership', () => {
  it('retains the select while updating language, page bounds, and page size', async () => {
    const fixture = await create(ListPagination);
    fixture.componentRef.setInput('embeddedPaging', {
      page: 1,
      pageSize: 2,
      total: 12,
      totalPages: 6,
    });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const select = root.querySelector<HTMLSelectElement>('[data-list-rows-per-page]')!;
    const previous = root.querySelector<HTMLButtonElement>('[data-list-page-action="previous"]')!;
    const next = root.querySelector<HTMLButtonElement>('[data-list-page-action="next"]')!;
    expect(previous.disabled).toBe(true);
    expect(next.disabled).toBe(false);
    expect(select.value).toBe('2');
    expect([...select.options].map((option) => option.value)).toContain('5');

    fixture.componentRef.setInput('embeddedLanguage', 'EL');
    fixture.componentRef.setInput('embeddedPaging', {
      page: 6,
      pageSize: 5,
      total: 12,
      totalPages: 6,
    });
    fixture.detectChanges();
    expect(root.querySelector('select')).toBe(select);
    expect(select.value).toBe('5');
    expect(select.getAttribute('aria-label')).toBe('Γραμμές ανά σελίδα');
    expect(root.querySelector('label')?.textContent).toContain('Γραμμές');
    expect(previous.disabled).toBe(false);
    expect(next.disabled).toBe(true);

    fixture.componentRef.setInput('embeddedLanguage', 'EN');
    fixture.detectChanges();
    expect(select.getAttribute('aria-label')).toBe('Rows per page');
    expect(root.querySelector('label')?.textContent).toContain('Rows');
    fixture.destroy();
  });

  it('emits native paging and page-size actions only while available', async () => {
    const fixture = await create(ListPagination);
    fixture.componentRef.setInput('embeddedPaging', {
      page: 2,
      pageSize: 5,
      total: 12,
      totalPages: 3,
    });
    const actions = vi.fn();
    fixture.componentInstance.embeddedPageAction.subscribe(actions);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const next = root.querySelector<HTMLButtonElement>('[data-list-page-action="next"]')!;
    const select = root.querySelector<HTMLSelectElement>('[data-list-rows-per-page]')!;
    next.click();
    select.value = '2';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(actions).toHaveBeenCalledWith({ action: 'next' });
    expect(actions).toHaveBeenCalledWith({ action: 'size', value: '2' });
    expect(actions).toHaveBeenCalledTimes(2);

    fixture.componentRef.setInput('embeddedLoading', true);
    fixture.detectChanges();
    expect(next.disabled).toBe(true);
    expect(select.disabled).toBe(true);
    next.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(actions).toHaveBeenCalledTimes(2);
    fixture.destroy();
  });

  it('hides the footer for fewer than two rows without losing its component', async () => {
    const fixture = await create(ListPagination);
    fixture.componentRef.setInput('embeddedPaging', {
      page: 1,
      pageSize: 2,
      total: 4,
      totalPages: 2,
    });
    fixture.detectChanges();
    const footer = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('footer')!;
    expect(footer.hidden).toBe(false);
    fixture.componentRef.setInput('embeddedPaging', {
      page: 1,
      pageSize: 2,
      total: 1,
      totalPages: 1,
    });
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('footer')).toBe(footer);
    expect(footer.hidden).toBe(true);
    fixture.destroy();
  });
});

describe('NG1 recursive expandable List rows', () => {
  it('renders group children on demand and preserves their expansion across input refresh', async () => {
    const fixture = await create(ExpandableListRow);
    const member = { id: 'email', entityName: 'Email', read: 'full' };
    const parent = { id: 'common', platformName: 'Common', entities: [member] };
    fixture.componentRef.setInput('row', parent);
    fixture.componentRef.setInput('index', 0);
    fixture.componentRef.setInput('columns', [{ field: 'platformName', caption: 'Platform' }]);
    fixture.componentRef.setInput('entityKey', 'user-platform-permissions');
    fixture.componentRef.setInput('language', 'EN');
    fixture.componentRef.setInput('definition', {
      sourceKey: 'entities',
      entityKey: 'user-entity-permissions',
      fields: { entityName: {}, read: {} },
      grouping: {
        keyField: 'id',
        labelField: 'entityName',
        groups: { contacts: { label: '@CM.PermissionContacts', members: ['email'] } },
      },
    });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const toggles = () => root.querySelectorAll<HTMLButtonElement>('.manatos-expandable-toggle');
    expect(toggles()).toHaveLength(1);
    toggles()[0]!.click();
    fixture.detectChanges();
    expect(toggles()).toHaveLength(2);
    const group = toggles()[1]!;
    expect(root.textContent).toContain('Contacts');
    expect(root.textContent).not.toContain('Email');
    expect(root.querySelector('.manatos-field-badge--success')).toBeNull();
    group.click();
    fixture.detectChanges();
    expect(root.textContent).toContain('Email');
    expect(root.querySelector('.manatos-field-badge--success')).not.toBeNull();
    fixture.componentRef.setInput('row', {
      ...parent,
      entities: [{ ...member, read: 'none' }],
    });
    fixture.detectChanges();
    expect(toggles()[1]).toBe(group);
    expect(group.getAttribute('aria-expanded')).toBe('true');
    expect(root.querySelector('.manatos-field-badge--success')).toBeNull();
    expect(root.querySelector('.manatos-field-badge--secondary')).not.toBeNull();
    fixture.componentRef.setInput('row', { ...parent, entities: [] });
    fixture.detectChanges();
    expect(toggles()).toHaveLength(0);
    expect(root.querySelector('.manatos-expandable-detail')).toBeNull();
    fixture.destroy();
  });
});

describe('PERM-07 nested sorting', () => {
  it('sorts the expanded child, preserves keyed rows and disables passive headers', async () => {
    const fixture = await create(ExpandableListRow);
    const definition = {
      sourceKey: 'entities',
      entityKey: 'user-entity-permissions',
      fields: { entityName: {} },
    };
    const parent = {
      id: 'common',
      platformName: 'Common',
      entities: [
        { id: 'z', entityName: 'Zulu' },
        { id: 'a', entityName: 'Alpha' },
      ],
    };
    fixture.componentRef.setInput('row', parent);
    fixture.componentRef.setInput('index', 0);
    fixture.componentRef.setInput('columns', [{ field: 'platformName', caption: 'Platform' }]);
    fixture.componentRef.setInput('entityKey', 'user-platform-permissions');
    fixture.componentRef.setInput('language', 'EN');
    fixture.componentRef.setInput('definition', definition);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('.manatos-expandable-toggle')!.click();
    fixture.detectChanges();
    const child = root.querySelector<HTMLElement>('.manatos-expandable-detail manatos-list')!;
    const rows = () => Array.from(child.querySelectorAll<HTMLElement>('manatos-list-row'));
    const zulu = rows()[0]!;
    const alpha = rows()[1]!;
    const header = child.querySelector<HTMLElement>('[data-list-sort-field="entityName"]')!;
    header.click();
    fixture.detectChanges();
    expect(rows()[0]).toBe(alpha);
    expect(rows()[1]).toBe(zulu);
    expect(header.getAttribute('aria-sort')).toBe('ascending');
    header.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    fixture.detectChanges();
    expect(rows()[0]).toBe(zulu);
    expect(rows()[1]).toBe(alpha);
    expect(header.getAttribute('aria-sort')).toBe('descending');
    fixture.componentRef.setInput('definition', { ...definition, sortable: false });
    fixture.detectChanges();
    expect(child.querySelector('[data-list-sort-field]')).toBeNull();
    expect(child.querySelector('.manatos-list-sort-icon')).toBeNull();
    expect(rows()[0]).toBe(zulu);
    expect(rows()[1]).toBe(alpha);
    expect(parent.entities.map((row) => row.id)).toEqual(['z', 'a']);
    fixture.destroy();
  });
});

describe('PERM-09 generic Multi-view Expandable Related Entries', () => {
  it('uses one native List and preserves compatible expansion and selector identity', async () => {
    const fixture = await create(MultiViewExpandableList);
    const fields = { fullName: { label: 'Name' } };
    fixture.componentRef.setInput('collection', {
      label: 'Catalogue',
      entityKey: 'sys-users',
      sortable: false,
      fields,
      nestedRows: { entityKey: 'sys-users', sourceKey: 'members', fields },
      multiView: {
        label: '@CM.RelatedRowsExpand',
        defaultMode: 'groups',
        modes: {
          groups: { label: 'Groups', projection: 'source', view: 'default' },
          members: {
            label: 'Members',
            projection: 'children',
            sourceKey: 'members',
            view: 'default',
          },
        },
      },
    });
    fixture.componentRef.setInput('rows', [
      { id: 'same', fullName: 'Group', members: [{ id: 'same', fullName: 'Member' }] },
    ]);
    fixture.componentRef.setInput('ownerKey', 'fixture');
    fixture.componentRef.setInput('language', 'EN');
    fixture.detectChanges();
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const list = root.querySelector('manatos-list')!;
    const radio = root.querySelector<HTMLInputElement>('input[value="groups"]')!;
    list.querySelector<HTMLButtonElement>('.manatos-expandable-toggle')!.click();
    fixture.detectChanges();
    const detail = list.querySelector('.manatos-expandable-detail');
    expect(detail).not.toBeNull();
    fixture.componentRef.setInput('language', 'EL');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelector('manatos-list')).toBe(list);
    expect(list.querySelector('.manatos-expandable-detail')).toBe(detail);
    expect(root.querySelector('input[value="groups"]')).toBe(radio);
    const alternate = root.querySelector<HTMLInputElement>('input[value="members"]')!;
    alternate.checked = true;
    alternate.dispatchEvent(new Event('change', { bubbles: true }));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelector('manatos-list')).not.toBe(list);
    expect(root.querySelectorAll('manatos-list')).toHaveLength(1);
    expect(root.textContent).toContain('Member');
    fixture.componentRef.setInput('ownerKey', 'replacement');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelector<HTMLInputElement>('input[value="groups"]')?.checked).toBe(true);
    fixture.destroy();
  });
});
