import { resolveMetadataText, type SysBOUIRelatedNestedRowsMetadata } from '@manatos/shared/modern';
import {
  uiNestedListRows,
  uiNestedListProjection,
  uiNextRelatedSort,
  type UiRelatedPageState,
} from '@manatos/shared-ui';
import {
  disposeRelatedList,
  renderRelatedList,
  updateRelatedList,
  type RelatedListPresentation,
} from './EmbeddedList.js';
import { relatedRowIdentity } from './ListRow.js';
import { bindListNativeRoutes } from './ListNativeInteractions.js';

type ExpandedPresentation = RelatedListPresentation & {
  readonly nestedRows?: SysBOUIRelatedNestedRowsMetadata;
  readonly rowDefinitions?: ReadonlyMap<
    Readonly<Record<string, unknown>>,
    SysBOUIRelatedNestedRowsMetadata
  >;
};
interface RowExpansion {
  readonly button: HTMLButtonElement;
  detail?: HTMLElement;
  expanded: boolean;
  sort: UiRelatedPageState;
  disposeSort?: () => void;
}
interface Expansion {
  options: ExpandedPresentation;
  rows: Map<string, RowExpansion>;
}
const expansions = new WeakMap<HTMLElement, Expansion>();

export function isExpandableList(root: HTMLElement): boolean {
  return expansions.has(root);
}

function retireDetail(state: RowExpansion): void {
  state.disposeSort?.();
  delete state.disposeSort;
  const child = state.detail?.firstElementChild?.firstElementChild;
  if (child instanceof HTMLElement) disposeExpandableList(child);
  state.detail?.remove();
  delete state.detail;
}

function retireRow(state: RowExpansion): void {
  state.button.onclick = null;
  state.button.remove();
  retireDetail(state);
}

/** Child lists contain only the existing Column/Row/Cell presentation, without tools or paging. */
function showDetail(
  parent: HTMLElement,
  state: RowExpansion,
  row: Readonly<Record<string, unknown>>,
  options: ExpandedPresentation,
  definition: SysBOUIRelatedNestedRowsMetadata,
): void {
  const nested = uiNestedListProjection(
    definition,
    row,
    options.language,
    options.runtime,
    state.sort,
  );
  const child: ExpandedPresentation = {
    ...options,
    ...nested,
    nestedRows: undefined,
    entityKey: definition.entityKey,
    emptyText: '',
    paging: null,
    rowViewVisible: false,
    viewLayout: 'table-list',
    sortField: definition.sortable === false ? null : state.sort.sortField,
    sortDirection: definition.sortable === false ? null : state.sort.sortDirection,
  };
  if (!state.detail) {
    state.detail = parent.ownerDocument.createElement('div');
    state.detail.className = 'manatos-expandable-detail';
    state.detail.setAttribute('role', 'row');
    const cell = parent.ownerDocument.createElement('div');
    cell.setAttribute('role', 'cell');
    state.detail.append(cell);
  }
  const cell = state.detail.firstElementChild!;
  const mounted = cell.firstElementChild as HTMLElement | null;
  const expandable = nested.rowDefinitions.size > 0;
  if (!mounted || isExpandableList(mounted) !== expandable) {
    if (mounted) disposeExpandableList(mounted);
    cell.replaceChildren(
      expandable
        ? renderExpandableList(child, parent.ownerDocument)
        : renderRelatedList(child, parent.ownerDocument),
    );
  } else if (expandable) updateExpandableList(mounted, child);
  else updateRelatedList(mounted, child);
  state.detail.firstElementChild!.setAttribute(
    'aria-colspan',
    String(options.columns.length + (options.rowViewVisible === false ? 0 : 1)),
  );
  if (parent.nextElementSibling !== state.detail) parent.after(state.detail);
  state.disposeSort?.();
  delete state.disposeSort;
  if (!nested.sortable || nested.rows.length < 2) return;
  const childRoot = cell.firstElementChild as HTMLElement;
  state.disposeSort = bindListNativeRoutes(childRoot, {
    belongs: (node) => node instanceof Element && node.closest('[data-list]') === childRoot,
    onRoute(event, match) {
      if (
        match.route.kind !== 'list-column-header' ||
        match.action !== 'sort' ||
        !match.field ||
        !state.expanded ||
        options.loading ||
        !parent.isConnected ||
        state.detail?.firstElementChild?.firstElementChild !== childRoot
      )
        return;
      const next = uiNextRelatedSort(nested, state.sort, match.field);
      if (!next) return;
      event.preventDefault();
      state.sort = next;
      showDetail(parent, state, row, options, definition);
    },
  });
}

function paintToggle(state: RowExpansion, options: ExpandedPresentation): void {
  state.button.disabled = options.loading;
  state.button.setAttribute('aria-expanded', String(state.expanded));
  const label = resolveMetadataText(
    state.expanded ? '@CM.RelatedRowsCollapse' : '@CM.RelatedRowsExpand',
    options.language,
  );
  state.button.title = label;
  state.button.setAttribute('aria-label', label);
  state.button.firstElementChild!.className = state.expanded
    ? 'bi bi-chevron-down'
    : 'bi bi-chevron-right';
}

function attachRows(root: HTMLElement, expansion: Expansion): void {
  const options = expansion.options;
  const body = root.querySelector<HTMLElement>('.manatos-list-rows')!;
  const parents = Array.from(body.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.hasAttribute('data-list-row-index'),
  );
  const previous = expansion.rows;
  expansion.rows = new Map();
  for (const [index, row] of options.rows.entries()) {
    const parent = parents[index];
    const definition = options.rowDefinitions
      ? options.rowDefinitions.get(row)
      : options.nestedRows;
    if (!parent || !definition || !uiNestedListRows(definition, row).length) {
      parent?.classList.remove('manatos-expandable-parent');
      continue;
    }
    const id = relatedRowIdentity(parent);
    if (!id || expansion.rows.has(id)) continue;
    let state = previous.get(id);
    if (!state) {
      const button = root.ownerDocument.createElement('button');
      button.type = 'button';
      button.className = 'manatos-list-btn manatos-expandable-toggle';
      const icon = root.ownerDocument.createElement('i');
      icon.setAttribute('aria-hidden', 'true');
      button.append(icon);
      state = { button, expanded: false, sort: {} };
    }
    const current = state;
    const firstCell = parent.firstElementChild;
    if (!firstCell) continue;
    parent.classList.add('manatos-expandable-parent');
    if (firstCell.firstChild !== current.button) firstCell.prepend(current.button);
    current.button.onclick = () => {
      if (expansion.options.loading || !root.contains(parent)) return;
      current.expanded = !current.expanded;
      paintToggle(current, expansion.options);
      if (current.expanded) showDetail(parent, current, row, expansion.options, definition);
      else retireDetail(current);
    };
    paintToggle(current, options);
    if (current.expanded) showDetail(parent, current, row, options, definition);
    expansion.rows.set(id, current);
  }
  for (const [id, obsolete] of previous) {
    if (expansion.rows.has(id)) continue;
    retireRow(obsolete);
  }
}

export function renderExpandableList(
  options: ExpandedPresentation,
  document: Document,
): HTMLElement {
  const root = renderRelatedList(options, document);
  const expansion: Expansion = { options, rows: new Map() };
  expansions.set(root, expansion);
  attachRows(root, expansion);
  return root;
}

/** The flat keyed reconciler preserves expansion-owned siblings and controls.
 * Expansion repositions or retires them only when their owning row changes. */
export function updateExpandableList(root: HTMLElement, options: ExpandedPresentation): void {
  const expansion = expansions.get(root);
  if (!expansion) throw new Error('Incompatible expandable List root.');
  const focused = root.ownerDocument.activeElement;
  updateRelatedList(root, options);
  expansion.options = options;
  attachRows(root, expansion);
  if (
    focused instanceof HTMLElement &&
    focused.isConnected &&
    root.contains(focused) &&
    root.ownerDocument.activeElement !== focused
  )
    focused.focus({ preventScroll: true });
}

/** Retire an owned tree explicitly when a presentation replaces the whole List. */
export function disposeExpandableList(root: HTMLElement): void {
  const expansion = expansions.get(root);
  if (expansion) {
    for (const state of expansion.rows.values()) retireRow(state);
    expansion.rows.clear();
    expansions.delete(root);
  }
  disposeRelatedList(root);
}
