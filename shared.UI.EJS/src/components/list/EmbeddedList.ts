import { resolveMetadataText, type MetadataLanguage } from '@manatos/shared/modern';
import {
  uiEntryRelatedViewActionColumn,
  uiListColumnLayout,
  UiDelayedActivityPresentation,
  type UiListColumn,
  type UiFieldReferences,
  type UiRuntimeCatalogue,
} from '@manatos/shared-ui';
import { renderNativeComponent } from '../native-template.js';
import { bindListNativeRoutes } from './ListNativeInteractions.js';
import { renderRelatedColumnsRow, updateRelatedColumnsRow } from './columns/ListColumnsRow.js';
import { disposeListRowTooltips, renderRelatedRows, updateRelatedRows } from './ListRow.js';
import { renderListPagination, configureRelatedPagination } from './pagination/ListPagination.js';

/** The embedded List owns composition and its root; its registered children own their markup. */
export interface RelatedListPresentation {
  readonly entityKey: string;
  readonly language: MetadataLanguage;
  readonly columns: readonly UiListColumn[];
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly emptyText: string;
  readonly references: UiFieldReferences;
  readonly runtime?: UiRuntimeCatalogue;
  readonly paging: {
    readonly page: number;
    readonly pageSize: number;
    readonly total: number;
    readonly totalPages: number;
  } | null;
  readonly rowViewVisible?: boolean;
  readonly viewLayout: 'panel-list' | 'table-list';
  readonly loading: boolean;
  readonly sortField?: string | null;
  readonly sortDirection?: string | null;
}

/** Presentation-only timer per mounted List; the Entry still owns loading state. */
const relatedLoadingActivities = new WeakMap<HTMLElement, UiDelayedActivityPresentation>();

/** Called only after the List has committed to its owning Entry mount. */
export function updateRelatedListLoading(
  root: HTMLElement,
  pending: boolean,
  language: MetadataLanguage,
): void {
  const overlay = root.querySelector<HTMLElement>('[data-list-opening-overlay]');
  if (!overlay) return;
  overlay.classList.add('manatos-list-activity-overlay');
  const label = overlay.querySelector<HTMLElement>('[data-list-opening-label]');
  if (label) label.textContent = resolveMetadataText('@UIS.ListLoading', language);
  let activity = relatedLoadingActivities.get(root);
  if (!activity && pending) {
    activity = new UiDelayedActivityPresentation((state) => {
      // A stale timer must not reveal a detached/replaced List.
      overlay.hidden = !state.visible || !root.isConnected;
    });
    relatedLoadingActivities.set(root, activity);
  }
  activity?.setPending(pending, !pending);
}

/** Disposal belongs to the List, invoked by the Entry's existing child lifecycle. */
export function disposeRelatedListLoading(root: HTMLElement): void {
  relatedLoadingActivities.get(root)?.dispose();
  relatedLoadingActivities.delete(root);
}

/** Retire the existing List's owned presentation resources before removal. */
export function disposeRelatedList(root: HTMLElement): void {
  disposeRelatedListLoading(root);
  disposeListRowTooltips(root);
}

export function renderRelatedList(
  options: RelatedListPresentation,
  ownerDocument: Document = document,
): HTMLElement {
  const displayColumns =
    options.rowViewVisible === false
      ? options.columns
      : [...options.columns, uiEntryRelatedViewActionColumn(options.language)];
  const holder = ownerDocument.createElement('div');
  holder.innerHTML = renderNativeComponent(
    'List',
    {},
    {
      Header: '',
      Pagination: options.paging ? renderListPagination(options.language) : '',
    },
  );
  const root = holder.firstElementChild;
  if (!(root instanceof HTMLElement)) throw new Error('Invalid List component template.');
  root.classList.add('manatos-list-embedded');
  root.classList.toggle('manatos-list-panel-layout', options.viewLayout === 'panel-list');
  root.style.setProperty('--manatos-list-column-count', String(displayColumns.length));
  const layout = uiListColumnLayout(displayColumns, options.rows, options.references);
  root.style.setProperty('--manatos-list-column-tracks', layout.tracks);
  root.style.setProperty('--manatos-list-column-minimum', layout.minimumWidth);
  renderRelatedColumnsRow(
    root,
    displayColumns,
    options.sortField,
    options.sortDirection,
    options.loading,
    (options.paging?.total ?? options.rows.length) > 1,
  );
  renderRelatedRows(
    root,
    options.rows,
    displayColumns,
    options.entityKey,
    options.language,
    options.references,
    options.loading ? '' : options.emptyText,
    options.runtime,
  );
  if (options.paging)
    configureRelatedPagination(root, options.paging, options.language, options.loading);
  root.dataset['relatedBusy'] = String(options.loading === true);
  root.toggleAttribute('inert', options.loading);
  root.setAttribute('aria-busy', String(options.loading));
  return root;
}

/** Only the List owner knows whether its registered child slots are compatible. */
export function isRelatedListCompatible(root: HTMLElement, paginated = true): boolean {
  return (
    root.classList.contains('manatos-list-embedded') &&
    root.querySelector('[data-list-table-heading]') !== null &&
    root.querySelector('.manatos-list-rows') !== null &&
    (root.querySelector('[data-list-layout="ListPagination"]') !== null) === paginated
  );
}

/** Incrementally update registered children; never build a second full List. */
export function updateRelatedList(root: HTMLElement, options: RelatedListPresentation): void {
  if (!isRelatedListCompatible(root, options.paging !== null))
    throw new Error('Incompatible embedded List root.');
  const columns =
    options.rowViewVisible === false
      ? options.columns
      : [...options.columns, uiEntryRelatedViewActionColumn(options.language)];
  updateRelatedColumnsRow(
    root,
    columns,
    options.sortField,
    options.sortDirection,
    options.loading,
    (options.paging?.total ?? options.rows.length) > 1,
  );
  updateRelatedRows(
    root,
    options.rows,
    columns,
    options.entityKey,
    options.language,
    options.references,
    options.loading ? '' : options.emptyText,
    options.runtime,
  );
  if (options.paging)
    configureRelatedPagination(root, options.paging, options.language, options.loading);
  root.classList.toggle('manatos-list-panel-layout', options.viewLayout === 'panel-list');
  root.style.setProperty('--manatos-list-column-count', String(columns.length));
  const layout = uiListColumnLayout(columns, options.rows, options.references);
  root.style.setProperty('--manatos-list-column-tracks', layout.tracks);
  root.style.setProperty('--manatos-list-column-minimum', layout.minimumWidth);
  root.dataset['relatedBusy'] = String(options.loading === true);
  root.toggleAttribute('inert', options.loading);
  root.setAttribute('aria-busy', String(options.loading));
}

/** Only semantic intents cross the embedded List boundary; Entry owns canonical actions. */
export type EmbeddedListIntent =
  | { readonly kind: 'page'; readonly action: 'first' | 'previous' | 'next' | 'last' }
  | { readonly kind: 'sort'; readonly field: string }
  | { readonly kind: 'size'; readonly size: string }
  | { readonly kind: 'open'; readonly id: string };

/** Native List routing is shared with standalone List; no parent DOM selector routing. */
export function bindEmbeddedListIntents(
  root: HTMLElement,
  onIntent: (intent: EmbeddedListIntent) => void,
): () => void {
  return bindListNativeRoutes(root, {
    belongs: (node) => node instanceof Element && node.closest('[data-list]') === root,
    onRoute(event, match): void {
      if (root.dataset['relatedBusy'] === 'true') return;
      if (match.route.kind === 'list-column-header' && match.action === 'sort' && match.field) {
        event.preventDefault();
        onIntent({ kind: 'sort', field: match.field });
      } else if (match.route.kind === 'list-pagination') {
        if (event.type === 'change' && match.target instanceof HTMLSelectElement) {
          onIntent({ kind: 'size', size: match.target.value });
        } else if (
          match.action === 'first' ||
          match.action === 'previous' ||
          match.action === 'next' ||
          match.action === 'last'
        ) {
          event.preventDefault();
          onIntent({ kind: 'page', action: match.action });
        }
      }
    },
    onKeydownBeforeRoute(event): boolean {
      if (root.dataset['relatedBusy'] !== 'true') return false;
      event.preventDefault();
      return true;
    },
    onClickBeforeRoute(event): boolean {
      if (root.dataset['relatedBusy'] === 'true') {
        event.preventDefault();
        return true;
      }
      const source = event.target;
      if (!(source instanceof Element)) return false;
      const row = source.closest<HTMLElement>('[data-entry-related-id]');
      if (!row || !root.contains(row)) return false;
      // A Reference or mailto link belongs to its Cell; it must never open the
      // containing Entry. Only explicit owning-record links and View actions do.
      const view = source.closest<HTMLButtonElement>('[data-entry-related-view-row]');
      const ownLink = source.closest<HTMLAnchorElement>('a[data-uis-entry-own-link]');
      if (!view && !ownLink) return false;
      if (view?.disabled) return true;
      const id = row.dataset['entryRelatedId'];
      if (!id) return false;
      event.preventDefault();
      onIntent({ kind: 'open', id });
      return true;
    },
  });
}
