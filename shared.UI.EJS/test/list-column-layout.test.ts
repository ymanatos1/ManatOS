// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderRelatedList, updateRelatedList } from '../src/components/list/EmbeddedList.js';
import {
  disposeEntryRelatedCollections,
  updateEntryRelatedCollections,
} from '../src/components/entry/EntryRelatedCollection.js';
import {
  disposeExpandableList,
  renderExpandableList,
  updateExpandableList,
} from '../src/components/list/ExpandableList.js';

import {
  renderMultiViewExpandableList,
  updateMultiViewExpandableList,
  disposeMultiViewExpandableList,
} from '../src/components/list/MultiViewExpandableList.js';

beforeEach(() => {
  for (const name of [
    'List',
    'ListPagination',
    'ListColumnsRow',
    'ListColumnHeader',
    'ListColumnHeaderPlain',
    'ListRow',
    'ListCell',
  ]) {
    const template = document.createElement('template');
    template.dataset['uisComponentTemplate'] = name;
    template.innerHTML = readFileSync(
      resolve('src', 'components', 'list', 'templates', `${name}.html`),
      'utf8',
    );
    document.body.append(template);
  }
});
afterEach(() => document.body.replaceChildren());

describe('EJS1 embedded List content-aware column layout', () => {
  it('updates the shared tracks in place while preserving the mounted List', () => {
    const first = {
      entityKey: 'sys-users',
      language: 'EN' as const,
      columns: [{ field: 'email', caption: 'Email', sortable: true }],
      rows: [{ id: 'first', email: 'short@example.org' }],
      references: {},
      paging: { page: 1, pageSize: 5, total: 1, totalPages: 1 },
      viewLayout: 'table-list' as const,
      loading: false,
    };
    const list = renderRelatedList(first);
    const before = list.style.getPropertyValue('--manatos-list-column-tracks');
    expect(before).toContain('minmax(');
    expect(before).toContain('94px'); // Compact, metadata-designated View action.
    const heading = list.querySelector('[data-list-table-heading]');
    updateRelatedList(list, {
      ...first,
      rows: [{ id: 'first', email: 'much.longer.address.for.a.person@example.org' }],
    });
    expect(list.querySelector('[data-list-table-heading]')).toBe(heading);
    expect(list.style.getPropertyValue('--manatos-list-column-tracks')).not.toBe(before);
  });
});

describe('PERM-08 generic rich Cell lifecycle', () => {
  it('retains the native Cell and visible tooltip across a localized refresh', () => {
    const content = { title: 'Details', sections: [{ bullets: ['Literal <b> & Ελληνικά'] }] };
    const row = { id: 'a', enabled: true, __fieldTooltips: { enabled: content } };
    const options = {
      entityKey: 'sys-users',
      language: 'EN' as const,
      columns: [{ field: 'enabled', caption: 'Enabled' }],
      rows: [row],
      references: {},
      paging: null,
      rowViewVisible: false,
      viewLayout: 'table-list' as const,
      loading: false,
    };
    const list = renderRelatedList(options);
    document.body.append(list);
    const anchor = list.querySelector<HTMLElement>('[data-list-cell-value]')!;
    list.style.visibility = 'visible';
    const rect = new DOMRect(10, 10, 80, 20);
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(rect);
    vi.spyOn(anchor, 'getClientRects').mockReturnValue([rect] as unknown as DOMRectList);
    expect(document.querySelector('.manatos-rich-tooltip')).toBeNull();
    expect(anchor.tabIndex).toBe(0);
    anchor.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
    const tooltip = document.querySelector<HTMLElement>('.manatos-rich-tooltip')!;
    expect(tooltip.textContent).toContain('Literal <b> & Ελληνικά');
    expect(tooltip.querySelector('b')).toBeNull();
    updateRelatedList(list, {
      ...options,
      language: 'EL',
      rows: [{ ...row, __fieldTooltips: { enabled: { ...content, title: 'Λεπτομέρειες' } } }],
    });
    expect(list.querySelector('[data-list-cell-value]')).toBe(anchor);
    expect(document.querySelector('.manatos-rich-tooltip')).toBe(tooltip);
    expect(tooltip.textContent).toContain('Λεπτομέρειες');
    updateRelatedList(list, { ...options, rows: [{ id: row.id, enabled: true }] });
    expect(document.querySelector('.manatos-rich-tooltip')).toBeNull();
    expect(anchor.hasAttribute('tabindex')).toBe(false);
    vi.restoreAllMocks();
  });
});

describe('Expandable embedded List composition', () => {
  it('creates children only on demand and preserves parent identity across refresh and sorting', () => {
    const options = {
      entityKey: 'user-platform-permissions',
      language: 'EN' as const,
      columns: [{ field: 'platformName', caption: 'Platform', sortable: true }],
      rows: [
        { id: 'common', platformName: '@CM.PermissionCommon', entities: [] },
        {
          id: 'panoptes',
          platformName: '@PL.Panoptes.ShortName',
          entities: [{ id: 'sys-guards', entityName: '@CM.PermissionEntity', read: 'full' }],
        },
      ],
      nestedRows: {
        sourceKey: 'entities',
        entityKey: 'user-entity-permissions',
        fields: { entityName: { localize: true }, read: {} },
      },
      emptyText: '',
      references: {},
      paging: { page: 1, pageSize: 5, total: 2, totalPages: 1 },
      rowViewVisible: false,
      viewLayout: 'table-list' as const,
      loading: false,
    };
    const list = renderExpandableList(options, document);
    document.body.append(list);
    const body = list.querySelector('.manatos-list-rows')!;
    const parent = body.children[1]!;
    const button = parent.querySelector<HTMLButtonElement>('.manatos-expandable-toggle')!;
    expect(body.children).toHaveLength(2);
    expect(body.children[0]?.querySelector('button')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    button.click();
    expect(body.children).toHaveLength(3);
    const detail = body.children[2]!;
    expect(detail.textContent).toContain('Entity');
    expect(detail.querySelector('[data-list-layout="ListPagination"]')).toBeNull();
    expect(detail.querySelector('.manatos-field-badge--success')).not.toBeNull();
    button.focus();
    const childList = detail.querySelector('.manatos-list-embedded');
    const observer = new MutationObserver(() => {});
    observer.observe(body, { childList: true, subtree: true });
    updateExpandableList(list, { ...options, language: 'EL' });
    const removed = observer.takeRecords().flatMap((record) => Array.from(record.removedNodes));
    observer.disconnect();
    expect(
      removed.some(
        (node) =>
          node === detail || node === button || node.contains(detail) || node.contains(button),
      ),
    ).toBe(false);
    expect(detail.querySelector('.manatos-list-embedded')).toBe(childList);
    expect(detail.textContent).toContain('Οντότητα');
    expect(document.activeElement).toBe(button);
    updateExpandableList(list, options);
    updateExpandableList(list, { ...options, rows: [...options.rows].reverse() });
    expect(body.children[0]).toBe(parent);
    expect(body.children[1]).toBe(detail);
    expect(document.activeElement).toBe(button);
    updateExpandableList(list, { ...options, language: 'EL', loading: true });
    expect(button.disabled).toBe(true);
    expect(detail.textContent).toContain('Οντότητα');
    updateExpandableList(list, options);
    button.click();
    expect(body.children).toHaveLength(2);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    const ordinary = renderRelatedList(options);
    expect(ordinary.querySelector('.manatos-expandable-toggle')).toBeNull();
  });
});

describe('Recursive grouped embedded List', () => {
  it('keeps nested expansion and focus through refresh, then retires absent groups', () => {
    const member = { id: 'email', entityName: 'Email', read: 'full' };
    const parent = { id: 'common', platformName: 'Common', entities: [member] };
    const options = {
      entityKey: 'user-platform-permissions',
      language: 'EN' as const,
      columns: [{ field: 'platformName', caption: 'Platform' }],
      rows: [parent],
      nestedRows: {
        sourceKey: 'entities',
        entityKey: 'user-entity-permissions',
        fields: { entityName: {}, read: {} },
        grouping: {
          keyField: 'id',
          labelField: 'entityName',
          groups: { contacts: { label: '@CM.PermissionContacts', members: ['email'] } },
        },
      },
      emptyText: '',
      references: {},
      paging: null,
      rowViewVisible: false,
      viewLayout: 'table-list' as const,
      loading: false,
    };
    const root = renderExpandableList(options, document);
    document.body.append(root);
    const toggles = () => root.querySelectorAll<HTMLButtonElement>('.manatos-expandable-toggle');
    const platform = toggles()[0]!;
    platform.click();
    expect(toggles()).toHaveLength(2);
    const group = toggles()[1]!;
    expect(root.textContent).toContain('Contacts');
    expect(root.textContent).not.toContain('Email');
    expect(root.querySelector('.manatos-field-badge--success')).toBeNull();
    group.click();
    expect(root.textContent).toContain('Email');
    expect(root.querySelector('.manatos-field-badge--success')).not.toBeNull();
    group.focus();
    updateExpandableList(root, {
      ...options,
      rows: [{ ...parent, entities: [{ ...member, read: 'none' }] }],
    });
    expect(toggles()[0]).toBe(platform);
    expect(toggles()[1]).toBe(group);
    expect(group.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(group);
    expect(root.querySelector('.manatos-field-badge--success')).toBeNull();
    expect(root.querySelector('.manatos-field-badge--secondary')).not.toBeNull();
    updateExpandableList(root, {
      ...options,
      rows: [{ ...parent, entities: [{ ...member, id: 'other' }] }],
    });
    expect(toggles()).toHaveLength(1);
    expect(root.textContent).not.toContain('Contacts');
    expect(root.textContent).toContain('Email');
    updateExpandableList(root, { ...options, rows: [{ ...parent, entities: [] }] });
    expect(toggles()).toHaveLength(0);
    expect(root.querySelector('.manatos-expandable-detail')).toBeNull();
  });
});

describe('PERM-07 nested sorting', () => {
  it('sorts only the expanded child with mouse and keyboard and removes passive routes', () => {
    const definition = {
      sourceKey: 'entities',
      entityKey: 'user-entity-permissions',
      fields: { entityName: {} },
    };
    const options = {
      entityKey: 'user-platform-permissions',
      language: 'EN' as const,
      columns: [{ field: 'platformName', caption: 'Platform', sortable: false }],
      rows: [
        {
          id: 'common',
          platformName: 'Common',
          entities: [
            { id: 'z', entityName: 'Zulu' },
            { id: 'a', entityName: 'Alpha' },
          ],
        },
      ],
      nestedRows: definition,
      emptyText: '',
      references: {},
      paging: null,
      rowViewVisible: false,
      viewLayout: 'table-list' as const,
      loading: false,
    };
    const root = renderExpandableList(options, document);
    document.body.append(root);
    const toggle = root.querySelector<HTMLButtonElement>('.manatos-expandable-toggle')!;
    toggle.click();
    const child = root.querySelector<HTMLElement>('.manatos-expandable-detail [data-list]')!;
    const rows = () => Array.from(child.querySelectorAll<HTMLElement>('[data-list-row-index]'));
    const zulu = rows()[0]!;
    const alpha = rows()[1]!;
    const header = child.querySelector<HTMLElement>('[data-list-sort-field="entityName"]')!;
    header.click();
    expect(rows()[0]).toBe(alpha);
    expect(rows()[1]).toBe(zulu);
    expect(header.getAttribute('aria-sort')).toBe('ascending');
    header.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(rows()[0]).toBe(zulu);
    expect(rows()[1]).toBe(alpha);
    expect(header.getAttribute('aria-sort')).toBe('descending');
    updateExpandableList(root, { ...options, loading: true });
    header.click();
    expect(rows()[0]).toBe(zulu);
    expect(rows()[1]).toBe(alpha);
    updateExpandableList(root, { ...options, nestedRows: { ...definition, sortable: false } });
    expect(child.querySelector('[data-list-sort-field]')).toBeNull();
    expect(child.querySelector('.manatos-list-sort-icon')).toBeNull();
    expect(rows()[0]).toBe(zulu);
    expect(rows()[1]).toBe(alpha);
    expect(options.rows[0]!.entities.map((row) => row.id)).toEqual(['z', 'a']);
  });
});

describe('PERM-09 generic Multi-view Expandable Related Entries', () => {
  it('keeps the mode ahead of the trailing tools across localization and inspector changes', () => {
    const panel = document.createElement('div');
    panel.innerHTML = '<section data-entry-related="platformPermissions"></section>';
    document.body.append(panel);
    const level = {
      control: { instanceId: 'entry-toolbar' },
      state: { entry: { uiViewKey: 'quickView', loading: false } },
      data: {
        references: {},
        relatedCollections: {
          platformPermissions: { rows: [], references: {}, loading: false, error: null },
        },
      },
    } as unknown as Parameters<typeof updateEntryRelatedCollections>[1];
    try {
      updateEntryRelatedCollections(panel, level, 'sys-users', 'EN', false);
      const header = panel.querySelector<HTMLElement>('.manatos-entry-related-header')!;
      const tools = header.querySelector<HTMLElement>('.manatos-entry-related-tools')!;
      const selector = header.querySelector<HTMLElement>('.manatos-multi-view-selector')!;
      const refresh = tools.querySelector<HTMLButtonElement>('[data-entry-related-refresh]')!;
      expect(selector.hidden).toBe(false);
      expect(selector.nextElementSibling).toBe(tools);
      expect(header.lastElementChild).toBe(tools);
      expect(tools.querySelector<HTMLElement>('.manatos-entry-related-views')?.hidden).toBe(true);
      expect(tools.querySelector('[data-entry-related-inspect]')).toBeNull();
      const radio = selector.querySelector<HTMLInputElement>('input[value="ownership"]')!;
      expect(radio.checked).toBe(true);
      radio.focus();
      updateEntryRelatedCollections(panel, level, 'sys-users', 'EL', true);
      expect(header.querySelector('.manatos-multi-view-selector')).toBe(selector);
      expect(selector.querySelector('input[value="ownership"]')).toBe(radio);
      expect(document.activeElement).toBe(radio);
      expect(tools.firstElementChild).toBe(refresh);
      const inspect = tools.querySelector<HTMLButtonElement>('[data-entry-related-inspect]')!;
      expect(tools.lastElementChild).toBe(inspect);
      const intents: unknown[] = [];
      panel.addEventListener('manatos:entry-child-intent', (event) => {
        intents.push((event as CustomEvent).detail);
      });
      refresh.click();
      inspect.click();
      expect(intents).toEqual([
        { kind: 'related-refresh', key: 'platformPermissions' },
        { kind: 'related-inspect', key: 'platformPermissions' },
      ]);
      updateEntryRelatedCollections(panel, level, 'sys-users', 'EN', false);
      expect(tools.querySelector('[data-entry-related-inspect]')).toBeNull();
      expect(selector.nextElementSibling).toBe(tools);
      expect(header.lastElementChild).toBe(tools);
    } finally {
      disposeEntryRelatedCollections(panel);
      panel.remove();
    }
  });

  it('uses one table, retains compatible expansion and retires cross-mode identity', () => {
    const fields = { fullName: { label: 'Name' } };
    const collection = {
      label: 'Catalogue',
      entityKey: 'sys-users',
      rowViewVisible: false,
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
    };
    const rows = [{ id: 'same', fullName: 'Group', members: [{ id: 'same', fullName: 'Member' }] }];
    const options = { collection, rows, owner: 'fixture', language: 'EN' as const, references: {} };
    const root = renderMultiViewExpandableList(options, document);
    document.body.append(root);
    const radio = root.querySelector<HTMLInputElement>('input[value="groups"]')!;
    const list = root.querySelector<HTMLElement>('.manatos-list-embedded')!;
    const toggle = list.querySelector<HTMLButtonElement>('.manatos-expandable-toggle')!;
    toggle.click();
    const detail = list.querySelector('.manatos-expandable-detail');
    radio.focus();
    updateMultiViewExpandableList(root, { ...options, language: 'EL' });
    expect(root.querySelector('.manatos-list-embedded')).toBe(list);
    expect(list.querySelector('.manatos-expandable-detail')).toBe(detail);
    expect(root.querySelector('input[value="groups"]')).toBe(radio);
    expect(document.activeElement).toBe(radio);
    const alternate = root.querySelector<HTMLInputElement>('input[value="members"]')!;
    alternate.checked = true;
    alternate.dispatchEvent(new Event('change', { bubbles: true }));
    expect(root.querySelector('.manatos-list-embedded')).not.toBe(list);
    expect(root.querySelectorAll('.manatos-list-embedded')).toHaveLength(1);
    expect(root.textContent).toContain('Member');
    expect(root.querySelector('[data-list-sort-field]')).toBeNull();
    expect(toggle.onclick).toBeNull();
    updateMultiViewExpandableList(root, { ...options, owner: 'replacement' });
    expect(root.querySelector<HTMLInputElement>('input[value="groups"]')?.checked).toBe(true);
    disposeMultiViewExpandableList(root);
    expect(root.querySelector('.manatos-list-embedded')).toBeNull();
    expect(root.querySelector('input[type="radio"]')).toBeNull();
  });
});

describe('PERM-11 nested presentation retirement', () => {
  it('disposes nested controls and tooltips on collapse, shape change and row removal', () => {
    const fields = { fullName: { label: 'Name' } };
    const child = {
      id: 'child',
      fullName: 'Child',
      children: [
        {
          id: 'leaf',
          fullName: 'Leaf',
          __fieldTooltips: {
            fullName: { sections: [{ bullets: ['Leaf explanation'] }] },
          },
        },
      ],
    };
    const parent = { id: 'parent', fullName: 'Parent', children: [child] };
    const options = {
      entityKey: 'sys-users',
      language: 'EN' as const,
      columns: [{ field: 'fullName', caption: 'Name', sortable: false }],
      rows: [parent],
      nestedRows: {
        entityKey: 'sys-users',
        sourceKey: 'children',
        fields,
        nestedRows: { entityKey: 'sys-users', sourceKey: 'children', fields },
      },
      emptyText: '',
      references: {},
      paging: null,
      rowViewVisible: false,
      viewLayout: 'table-list' as const,
      loading: false,
    };
    const root = renderExpandableList(options, document);
    document.body.append(root);
    const toggles = () =>
      Array.from(root.querySelectorAll<HTMLButtonElement>('.manatos-expandable-toggle'));
    const outer = toggles()[0]!;
    const expandChild = () => {
      const inner = toggles()[1]!;
      inner.click();
      const anchor = Array.from(root.querySelectorAll<HTMLElement>('[data-list-cell-value]')).find(
        (item) => item.textContent?.trim() === 'Leaf',
      )!;
      expect(anchor.getAttribute('tabindex')).toBe('0');
      return { inner, anchor };
    };
    outer.click();
    const collapsed = expandChild();
    outer.click();
    expect(collapsed.inner.onclick).toBeNull();
    expect(collapsed.anchor.hasAttribute('tabindex')).toBe(false);
    outer.click();
    const replaced = expandChild();
    updateExpandableList(root, {
      ...options,
      rows: [{ ...parent, children: [{ ...child, children: [] }] }],
    });
    expect(replaced.inner.onclick).toBeNull();
    expect(replaced.anchor.hasAttribute('tabindex')).toBe(false);
    updateExpandableList(root, options);
    const removed = expandChild();
    updateExpandableList(root, { ...options, rows: [] });
    expect(outer.onclick).toBeNull();
    expect(removed.inner.onclick).toBeNull();
    expect(removed.anchor.hasAttribute('tabindex')).toBe(false);
    disposeExpandableList(root);
  });

  it('releases rich bindings of removed ordinary rows', () => {
    const row = {
      id: 'old',
      fullName: 'Old',
      __fieldTooltips: {
        fullName: { sections: [{ bullets: ['Old explanation'] }] },
      },
    };
    const options = {
      entityKey: 'sys-users',
      language: 'EN' as const,
      columns: [{ field: 'fullName', caption: 'Name' }],
      rows: [row],
      references: {},
      paging: null,
      rowViewVisible: false,
      viewLayout: 'table-list' as const,
      loading: false,
      emptyText: '',
    };
    const list = renderRelatedList(options);
    document.body.append(list);
    const anchor = list.querySelector<HTMLElement>('[data-list-cell-value]')!;
    expect(anchor.getAttribute('tabindex')).toBe('0');
    updateRelatedList(list, { ...options, rows: [] });
    expect(anchor.hasAttribute('tabindex')).toBe(false);
  });
});
