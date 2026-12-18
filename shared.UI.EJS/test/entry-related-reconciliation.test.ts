// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { reconcileRelatedHeading } from '../src/components/list/columns/ListColumnsRow.js';
import {
  reconcileRelatedRows,
  renderRelatedRows,
  updateRelatedRows,
} from '../src/components/list/ListRow.js';
import { configureRelatedPagination } from '../src/components/list/pagination/ListPagination.js';
import { configureRelatedSort } from '../src/components/list/columns/ListColumnHeader.js';
import { bindEmbeddedListIntents } from '../src/components/list/EmbeddedList.js';

const row = (id: string, label: string, position: number): string =>
  `<div data-entry-related-id="${id}" data-list-row-index="${position}">` +
  `<div data-list-cell-index="0"><span data-list-cell-value><button type="button">${label}</button></span></div>` +
  `<div data-list-cell-index="1">stable</div></div>`;

const junctionRow = (
  recordId: string,
  relationshipId: string,
  label: string,
  index: number,
): string =>
  row(recordId, label, index).replace(
    'data-entry-related-id=',
    `data-entry-related-relationship-id="${relationshipId}" data-entry-related-id=`,
  );

describe('EJS1 related List row ownership', () => {
  it('renders declared empty text inside the same List Rows slot, including loading transitions', () => {
    const root = document.createElement('div');
    root.innerHTML = '<div class="manatos-list-rows"></div>';
    renderRelatedRows(root, [], [], 'designer-connections', 'EN', {}, 'No connections.');
    expect(root.querySelector('.manatos-list-rows .manatos-list-empty')?.textContent).toBe(
      'No connections.',
    );
    updateRelatedRows(root, [], [], 'designer-connections', 'EN', {}, '');
    expect(root.querySelector('.manatos-list-rows')?.children).toHaveLength(0);
    updateRelatedRows(root, [], [], 'designer-connections', 'EN', {}, 'No connections.');
    expect(root.querySelector('.manatos-list-rows .manatos-list-empty')?.textContent).toBe(
      'No connections.',
    );
  });

  it('preserves stable rows and unchanged cell controls across reordering and updates', () => {
    const mounted = document.createElement('div');
    mounted.innerHTML = row('a', 'Alpha', 0) + row('b', 'Beta', 1);
    document.body.append(mounted);
    const first = mounted.children[0];
    const second = mounted.children[1];
    const button = second.querySelector('button')!;
    button.focus();
    const incoming = document.createElement('div');
    incoming.innerHTML = row('b', 'Beta updated', 0) + row('a', 'Changed', 1);
    reconcileRelatedRows(mounted, incoming);
    expect([...mounted.children]).toEqual([second, first]);
    expect(mounted.children[0].querySelector('button')).toBe(button);
    expect(button.textContent).toBe('Beta updated');
    expect(mounted.ownerDocument.activeElement).toBe(button);
    expect(mounted.children[0].getAttribute('data-list-row-index')).toBe('0');
    expect(mounted.children[1].textContent).toContain('Changed');
    mounted.remove();
  });

  it('replaces a keyed row with a changed column structure without a detached insertion cursor', () => {
    const mounted = document.createElement('div');
    mounted.innerHTML = row('a', 'Alpha', 0) + row('b', 'Beta', 1);
    const stable = mounted.children[1];
    const incoming = document.createElement('div');
    incoming.innerHTML =
      row('a', 'Alpha', 0).replace(
        '</div></div>',
        '</div><div data-list-cell-index="2">extra</div></div>',
      ) + row('b', 'Beta', 1);
    expect(() => reconcileRelatedRows(mounted, incoming)).not.toThrow();
    expect(mounted.children).toHaveLength(2);
    expect(mounted.children[0]?.querySelector('[data-list-cell-index="2"]')).not.toBeNull();
    expect(mounted.children[1]).toBe(stable);
  });

  it('replaces unkeyed or ambiguous rows instead of matching them by page index', () => {
    const mounted = document.createElement('div');
    mounted.innerHTML = '<p>No entries</p>';
    const incoming = document.createElement('div');
    incoming.innerHTML = row('a', 'Alpha', 0);
    reconcileRelatedRows(mounted, incoming);
    expect(mounted.children).toHaveLength(1);
    expect((mounted.firstElementChild as HTMLElement).dataset.entryRelatedId).toBe('a');
    const next = document.createElement('div');
    next.innerHTML = '<p>No entries</p>';
    reconcileRelatedRows(mounted, next);
    expect(mounted.textContent).toBe('No entries');
  });
});

describe('EJS1 related List Cell reconciliation', () => {
  it('retains a live handler and nested presentation nodes when only labels change', () => {
    const mounted = document.createElement('div');
    mounted.innerHTML = row('a', 'Alpha', 0);
    document.body.append(mounted);
    const originalRow = mounted.firstElementChild!;
    const button = mounted.querySelector('button')!;
    let clicks = 0;
    button.addEventListener('click', () => clicks++);
    button.focus();
    const incoming = document.createElement('div');
    incoming.innerHTML = row('a', 'Renamed', 0);
    reconcileRelatedRows(mounted, incoming);
    expect(mounted.firstElementChild).toBe(originalRow);
    expect(mounted.querySelector('button')).toBe(button);
    expect(button.textContent).toBe('Renamed');
    expect(document.activeElement).toBe(button);
    button.click();
    expect(clicks).toBe(1);
    mounted.remove();
  });

  it('retains decorated control trees when only descendant text changes', () => {
    const mounted = document.createElement('div');
    mounted.innerHTML = row('a', 'Alpha', 0).replace(
      '<button type="button">Alpha</button>',
      '<button type="button"><i aria-hidden="true"></i><span>Alpha</span></button>',
    );
    document.body.append(mounted);
    const button = mounted.querySelector('button')!;
    const icon = button.querySelector('i')!;
    const label = button.querySelector('span')!;
    const incoming = document.createElement('div');
    incoming.innerHTML = row('a', 'Renamed', 0).replace(
      '<button type="button">Renamed</button>',
      '<button type="button"><i aria-hidden="true"></i><span>Renamed</span></button>',
    );
    reconcileRelatedRows(mounted, incoming);
    expect(mounted.querySelector('button')).toBe(button);
    expect(button.querySelector('i')).toBe(icon);
    expect(button.querySelector('span')).toBe(label);
    expect(label.textContent).toBe('Renamed');
    mounted.remove();
  });

  it('replaces only a changed Cell when its action semantics change', () => {
    const mounted = document.createElement('div');
    mounted.innerHTML = row('a', 'Alpha', 0);
    const originalRow = mounted.firstElementChild!;
    const originalAction = mounted.querySelector('button')!;
    const stableCell = mounted.querySelector('[data-list-cell-index="1"]')!;
    const incoming = document.createElement('div');
    incoming.innerHTML = row('a', 'Alpha', 0).replace(
      '<button type="button">',
      '<button type="button" disabled>',
    );
    reconcileRelatedRows(mounted, incoming);
    expect(mounted.firstElementChild).toBe(originalRow);
    expect(mounted.querySelector('button')).not.toBe(originalAction);
    expect((mounted.querySelector('button') as HTMLButtonElement).disabled).toBe(true);
    expect(mounted.querySelector('[data-list-cell-index="1"]')).toBe(stableCell);
  });

  it('keys junction rows by relationship identity, independently of record identity', () => {
    const mounted = document.createElement('div');
    mounted.innerHTML =
      junctionRow('record', 'link-1', 'First', 0) + junctionRow('record', 'link-2', 'Second', 1);
    const first = mounted.children[0];
    const second = mounted.children[1];
    const incoming = document.createElement('div');
    incoming.innerHTML =
      junctionRow('record', 'link-2', 'Second revised', 0) +
      junctionRow('record', 'link-1', 'First', 1);
    reconcileRelatedRows(mounted, incoming);
    expect([...mounted.children]).toEqual([second, first]);
    expect(mounted.children[0].textContent).toContain('Second revised');
  });
});

describe('EJS1 related heading presentation', () => {
  it('preserves Header focus and node identity while updating its caption and sort state', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<div data-list-table-heading><div data-list-layout="ListColumnsRow">' +
      '<div data-list-layout="ListColumnHeader" data-list-column-index="0" data-list-sort-field="name" aria-sort="none" tabindex="0">' +
      '<span data-list-column-caption>Old</span><i data-list-sort-icon class="bi bi-arrow-down-up"></i></div></div></div>';
    document.body.append(root);
    const prior = root.querySelector<HTMLElement>('[data-list-column-index]')!;
    prior.focus();
    const incoming = document.createElement('div');
    incoming.innerHTML =
      '<div data-list-table-heading><div data-list-layout="ListColumnsRow">' +
      '<div data-list-layout="ListColumnHeader" data-list-column-index="0" data-list-sort-field="name" aria-sort="ascending" tabindex="0" data-entry-related-sort="name">' +
      '<span data-list-column-caption>New</span><i data-list-sort-icon class="bi bi-arrow-up"></i></div></div></div>';
    reconcileRelatedHeading(root, incoming);
    expect(root.querySelector('[data-list-column-index]')).toBe(prior);
    expect(prior.querySelector('[data-list-column-caption]')?.textContent).toBe('New');
    expect(prior.getAttribute('aria-sort')).toBe('ascending');
    expect(prior.querySelector('[data-list-sort-icon]')?.classList.contains('bi-arrow-up')).toBe(
      true,
    );
    expect(document.activeElement).toBe(prior);
    root.remove();
  });

  it('replaces only a changed related Header template while preserving other live Headers', () => {
    const mounted = document.createElement('section');
    mounted.innerHTML =
      '<div data-list-table-heading><div data-list-layout="ListColumnsRow">' +
      '<div data-list-layout="ListColumnHeader" data-list-column-field="name" data-list-sort-field="name" tabindex="0">' +
      '<span data-list-column-caption>Name</span><i data-list-sort-icon></i></div>' +
      '<div data-list-layout="ListColumnHeader" data-list-column-field="stable" data-list-sort-field="stable" tabindex="0">' +
      '<span data-list-column-caption>Stable</span><i data-list-sort-icon></i></div></div></div>';
    document.body.append(mounted);
    const name = mounted.querySelector<HTMLElement>('[data-list-column-field="name"]')!;
    const stable = mounted.querySelector<HTMLElement>('[data-list-column-field="stable"]')!;
    stable.focus();
    const incoming = document.createElement('section');
    incoming.innerHTML =
      '<div data-list-table-heading><div data-list-layout="ListColumnsRow">' +
      '<div data-list-layout="ListColumnHeader" data-list-column-field="name">' +
      '<span data-list-column-caption>Name</span></div>' +
      '<div data-list-layout="ListColumnHeader" data-list-column-field="stable" data-list-sort-field="stable" tabindex="0">' +
      '<span data-list-column-caption>Stable</span><i data-list-sort-icon></i></div></div></div>';
    reconcileRelatedHeading(mounted, incoming);
    const nowName = mounted.querySelector<HTMLElement>('[data-list-column-field="name"]')!;
    expect(nowName).not.toBe(name);
    expect(nowName.hasAttribute('data-list-sort-field')).toBe(false);
    expect(nowName.querySelector('[data-list-sort-icon]')).toBeNull();
    expect(mounted.querySelector('[data-list-column-field="stable"]')).toBe(stable);
    expect(document.activeElement).toBe(stable);
    mounted.remove();
  });

  it('keeps Pagination controls mounted and disables them during refresh', () => {
    const current = document.createElement('section');
    current.innerHTML =
      '<footer data-list-layout="ListPagination">' +
      '<span data-list-page-indicator></span><span data-list-page-current></span>' +
      '<nav data-list-pagination-nav><button data-list-page-action="next"></button></nav>' +
      '<label>Rows <select data-list-rows-per-page><option value="2">2</option>' +
      '<option value="5">5</option></select></label></footer>';
    document.body.append(current);
    const selector = current.querySelector('select')!;
    const next = current.querySelector('button')!;
    selector.focus();
    configureRelatedPagination(
      current,
      { page: 3, pageSize: 5, total: 12, totalPages: 3 },
      'EL',
      true,
    );
    expect(current.querySelector('select')).toBe(selector);
    expect(selector.getAttribute('aria-label')).toBe('Γραμμές ανά σελίδα');
    expect(current.querySelector('label')?.firstChild?.textContent).toContain('Γραμμές');
    expect(selector.disabled).toBe(true);
    expect(next.disabled).toBe(true);
    configureRelatedPagination(
      current,
      { page: 1, pageSize: 5, total: 12, totalPages: 3 },
      'EN',
      false,
    );
    expect(current.querySelector('select')).toBe(selector);
    expect(selector.disabled).toBe(false);
    expect(next.disabled).toBe(false);
    expect(current.querySelector('label')?.firstChild?.textContent).toContain('Rows');
    expect(selector.getAttribute('aria-label')).toBe('Rows per page');
    selector.focus();
    expect(document.activeElement).toBe(selector);
    current.remove();
  });

  it('rejects all embedded List intents and link navigation while refreshing', () => {
    const root = document.createElement('section');
    root.className = 'manatos-list-embedded';
    root.setAttribute('data-list', '');
    root.dataset['relatedBusy'] = 'true';
    root.setAttribute('inert', '');
    root.innerHTML =
      '<div data-entry-related-id="record">' +
      '<a href="/other" data-uis-entry-own-link>Open</a>' +
      '<button type="button" data-entry-related-view-row>View</button>' +
      '<a href="/reference">Reference</a></div>' +
      '<div data-list-sort-field="name">Name</div>' +
      '<button type="button" data-list-page-action="next">Next</button>' +
      '<select data-list-rows-per-page><option value="5">5</option></select>';
    document.body.append(root);
    const intents: string[] = [];
    const dispose = bindEmbeddedListIntents(root, (intent) => intents.push(intent.kind));
    const owningLink = root.querySelector<HTMLAnchorElement>('[data-uis-entry-own-link]')!;
    const referenceLink = root.querySelector<HTMLAnchorElement>('a[href="/reference"]')!;
    for (const link of [owningLink, referenceLink]) {
      const click = new MouseEvent('click', { bubbles: true, cancelable: true });
      link.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(true);
    }
    root.querySelector<HTMLButtonElement>('[data-entry-related-view-row]')!.click();
    root.querySelector<HTMLButtonElement>('[data-list-page-action]')!.click();
    root.querySelector<HTMLElement>('[data-list-sort-field]')!.click();
    const select = root.querySelector<HTMLSelectElement>('select')!;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    root
      .querySelector<HTMLElement>('[data-list-sort-field]')!
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    owningLink.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    expect(intents).toEqual([]);
    root.dataset['relatedBusy'] = 'false';
    root.removeAttribute('inert');
    root.querySelector<HTMLButtonElement>('[data-list-page-action]')!.click();
    owningLink.click();
    expect(intents).toEqual(['page', 'open']);
    dispose();
    root.remove();
  });

  it('does not dispatch nested List actions to the parent List', () => {
    const root = document.createElement('section');
    root.setAttribute('data-list', '');
    root.innerHTML =
      '<button data-list-page-action="previous">Parent</button>' +
      '<section data-list><button data-list-page-action="next">Child</button></section>';
    const nested = root.querySelector<HTMLElement>('[data-list]')!;
    const intents: string[] = [];
    const nestedIntents: string[] = [];
    const dispose = bindEmbeddedListIntents(root, (intent) => intents.push(intent.kind));
    const disposeNested = bindEmbeddedListIntents(nested, (intent) =>
      nestedIntents.push(intent.kind),
    );
    nested.querySelector<HTMLButtonElement>('button')!.click();
    expect(intents).toEqual([]);
    expect(nestedIntents).toEqual(['page']);
    root.querySelector<HTMLButtonElement>('[data-list-page-action="previous"]')!.click();
    expect(intents).toEqual(['page']);
    expect(nestedIntents).toEqual(['page']);
    disposeNested();
    dispose();
  });

  it('handles structural replacement followed by keyed row reordering', () => {
    const mounted = document.createElement('div');
    mounted.innerHTML = row('a', 'A', 0) + row('b', 'B', 1);
    const incoming = document.createElement('div');
    incoming.innerHTML =
      row('b', 'B', 0).replace(
        '<div data-list-cell-index="1">stable</div>',
        '<div data-list-cell-index="1">stable</div><div data-list-cell-index="2">extra</div>',
      ) + row('a', 'A', 1);
    expect(() => reconcileRelatedRows(mounted, incoming)).not.toThrow();
    expect((mounted.children[0] as HTMLElement).dataset.entryRelatedId).toBe('b');
    expect((mounted.children[1] as HTMLElement).dataset.entryRelatedId).toBe('a');
  });
});

describe('unified standalone/embedded Row reconciliation', () => {
  it('reuses keyed related Rows separated by template whitespace', () => {
    const mounted = document.createElement('div');
    mounted.innerHTML = `\n  ${row('a', 'Alpha', 0)}\n  ${row('b', 'Beta', 1)}\n`;
    const first = mounted.children[0];
    const second = mounted.children[1];
    const incoming = document.createElement('div');
    incoming.innerHTML = `\n  ${row('b', 'Beta updated', 0)}\n  ${row('a', 'Alpha', 1)}\n`;
    reconcileRelatedRows(mounted, incoming);
    expect(mounted.children[0]).toBe(second);
    expect(mounted.children[1]).toBe(first);
  });

  it('does not reuse two relationships with a duplicated relationship ID', () => {
    const mounted = document.createElement('div');
    mounted.innerHTML =
      junctionRow('a', 'duplicate', 'One', 0) + junctionRow('b', 'duplicate', 'Two', 1);
    const oldRow = mounted.children[0];
    const incoming = document.createElement('div');
    incoming.innerHTML = junctionRow('a', 'duplicate', 'New', 0);
    reconcileRelatedRows(mounted, incoming);
    expect(mounted.children).toHaveLength(1);
    expect(mounted.children[0]).not.toBe(oldRow);
    expect(mounted.textContent).toContain('New');
  });

  it('updates relationship identity without reusing a different junction row', () => {
    const mounted = document.createElement('div');
    mounted.innerHTML = junctionRow('same-record', 'before', 'One', 0);
    const original = mounted.children[0];
    const incoming = document.createElement('div');
    incoming.innerHTML = junctionRow('same-record', 'after', 'One', 0);
    reconcileRelatedRows(mounted, incoming);
    expect(mounted.children[0]).not.toBe(original);
    expect((mounted.children[0] as HTMLElement).dataset.entryRelatedRelationshipId).toBe('after');
  });
});

describe('Step 6: related child-owned incremental controls', () => {
  it('keeps the same Pagination controls through refresh and language changes', () => {
    const root = document.createElement('section');
    root.innerHTML = `<footer data-list-layout="ListPagination">
      <nav data-list-pagination-nav><button data-list-page-action="first"></button>
        <button data-list-page-action="previous"></button>
        <span data-list-page-current></span>
        <button data-list-page-action="next"></button>
        <button data-list-page-action="last"></button></nav>
      <span data-list-page-indicator></span>
      <label>Rows <select data-list-rows-per-page><option value="2">2</option>
        <option value="5">5</option></select></label></footer>`;
    document.body.append(root);
    const select = root.querySelector<HTMLSelectElement>('[data-list-rows-per-page]')!;
    const next = root.querySelector<HTMLButtonElement>('[data-list-page-action="next"]')!;
    configureRelatedPagination(root, { page: 1, pageSize: 2, total: 4, totalPages: 2 }, 'EN', true);
    expect(select.disabled).toBe(true);
    expect(next.disabled).toBe(true);
    configureRelatedPagination(root, { page: 2, pageSize: 5, total: 7, totalPages: 2 }, 'EL');
    expect(root.querySelector('[data-list-rows-per-page]')).toBe(select);
    expect(select.disabled).toBe(false);
    expect(select.value).toBe('5');
    expect(select.getAttribute('aria-label')).toBe('Γραμμές ανά σελίδα');
    expect(root.querySelector('label')?.firstChild?.textContent).toContain('Γραμμές');
    expect(next.disabled).toBe(true);
    expect(
      root.querySelector<HTMLButtonElement>('[data-list-page-action="previous"]')?.disabled,
    ).toBe(false);
    root.remove();
  });

  it('disables and re-enables sortable Header navigation without remounting', () => {
    const header = document.createElement('div');
    // Match the registered sortable Header template: the Header owner is located
    // through its layout marker and can restore its route from its column field.
    header.innerHTML = `<div data-list-layout="ListColumnHeader" data-list-column-field="name"
      data-list-sort-field="name" tabindex="0">
      <i data-list-sort-icon class="bi"></i></div>`;
    document.body.append(header);
    const sort = header.firstElementChild as HTMLElement;
    configureRelatedSort(header, 'name', 'asc', true);
    expect(sort.getAttribute('aria-disabled')).toBe('true');
    expect(sort.tabIndex).toBe(-1);
    expect(sort.getAttribute('aria-sort')).toBe('ascending');
    configureRelatedSort(header, 'name', 'desc', false);
    expect(header.firstElementChild).toBe(sort);
    expect(sort.hasAttribute('aria-disabled')).toBe(false);
    expect(sort.tabIndex).toBe(0);
    expect(sort.getAttribute('aria-sort')).toBe('descending');
    header.remove();
  });
});
