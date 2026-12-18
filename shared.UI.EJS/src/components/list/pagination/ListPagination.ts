import { resolveMetadataText } from '@manatos/shared/modern';
import type { ListNativeRoute } from '../ListNativeInteractions.js';
import type { MetadataLanguage } from '@manatos/shared/modern';
import { renderNativeComponent } from '../../native-template.js';

/** EJS Pagination owns page button bounds, indicators and metadata-backed
 * PageSizeOption children. Native event routing is shared; never synthesize
 * options in List.update(). Debug: updateListPagination() and the native
 * click/value route tables below.
 */
export function renderListPagination(language: MetadataLanguage = 'EN'): string {
  return renderNativeComponent('ListPagination', {
    Indicator: `${resolveMetadataText('@UIS.ListPage', language)} 1 ${resolveMetadataText('@UIS.ListText', language)} 1`,
    NavigationLabel: resolveMetadataText('@UIS.ListResultPages', language),
    FirstLabel: resolveMetadataText('@UIS.ListFirstPage', language),
    PreviousLabel: resolveMetadataText('@UIS.ListPreviousPage', language),
    NextLabel: resolveMetadataText('@UIS.ListNextPage', language),
    LastLabel: resolveMetadataText('@UIS.ListLastPage', language),
    RowsLabel: resolveMetadataText('@UIS.ListRows', language),
  });
}

/** Pagination button data-list-page-action is the sole page navigation intent.
 * Bounds and disabled states are projected by updateListPagination, not
 * recomputed inside the shared native event dispatcher.
 */
export const listPaginationClickRoutes: readonly ListNativeRoute[] = [
  {
    selector: '[data-list-page-action]',
    kind: 'list-pagination',
    actionAttribute: 'data-list-page-action',
  },
];

/** The page-size select is the separate value route; the canonical List
 * runtime owns page-size state. Keep its options/selected value in this
 * Pagination child rather than rebuilding it in List.ts.
 */
export const listPaginationValueRoutes: readonly ListNativeRoute[] = [
  { selector: '[data-list-rows-per-page]', kind: 'list-pagination' },
];

/** Pagination alone reconciles its indicators, page-size choices and action bounds.
 * The generic native event router merely forwards the buttons/select to UIS.
 * Keep the option-signature guard so changing List data does not reset selection.
 */
export function updateListPagination(
  host: HTMLElement,
  level: import('@manatos/shared-ui').UiListPageLevel,
  language: MetadataLanguage,
): void {
  const pagingFooter = host.querySelector<HTMLElement>('[data-list-layout="ListPagination"]');
  const minimum = Math.min(...level.state.list.pageSizeOptions);
  if (pagingFooter) pagingFooter.hidden = level.state.list.total < minimum;
  const navigation = host.querySelector<HTMLElement>('[data-list-pagination-nav]');
  if (navigation) navigation.hidden = level.state.list.totalPages <= 1;
  navigation?.setAttribute('aria-label', resolveMetadataText('@UIS.ListResultPages', language));
  const pageLabels = {
    first: '@UIS.ListFirstPage',
    previous: '@UIS.ListPreviousPage',
    next: '@UIS.ListNextPage',
    last: '@UIS.ListLastPage',
  } as const;
  for (const [action, key] of Object.entries(pageLabels)) {
    const button = host.querySelector<HTMLButtonElement>(`[data-list-page-action="${action}"]`);
    const label = resolveMetadataText(key, language);
    button?.setAttribute('aria-label', label);
    button?.setAttribute('title', label);
  }
  const rows = host.querySelector<HTMLElement>('[data-list-layout="ListPagination"] label');
  if (rows?.firstChild?.nodeType === 3)
    rows.firstChild.textContent = resolveMetadataText('@UIS.ListRows', language);
  const currentPage = host.querySelector<HTMLElement>('[data-list-page-current]');
  if (currentPage) currentPage.textContent = String(level.state.list.page);
  const indicator = host.querySelector<HTMLElement>('[data-list-page-indicator]');
  if (indicator) {
    indicator.hidden = level.state.list.totalPages <= 1;
    indicator.textContent = `${resolveMetadataText('@UIS.ListPage', language)} ${level.state.list.page} ${resolveMetadataText('@UIS.ListText', language)} ${Math.max(1, level.state.list.totalPages)}`;
  }
  const pageSize = host.querySelector<HTMLSelectElement>('[data-list-rows-per-page]');
  if (pageSize) {
    pageSize.setAttribute('aria-label', resolveMetadataText('@UIS.ListRowsPerPage', language));
    const options = level.state.list.pageSizeOptions;
    const signature = options.join(',');
    if (pageSize.dataset['options'] !== signature) {
      // The pagination component composes registered option HTML; it does not
      // synthesize controls inside the generic List Surface renderer.
      pageSize.innerHTML = options
        .map((size) => renderNativeComponent('ListPageSizeOption', { Size: size }))
        .join('');
      pageSize.dataset['options'] = signature;
    }
    pageSize.value = String(level.state.list.pageSize);
  }
  for (const action of ['first', 'previous', 'next', 'last'] as const) {
    const button = host.querySelector<HTMLButtonElement>(`[data-list-page-action="${action}"]`);
    if (button)
      button.disabled =
        level.state.list.loading ||
        (['first', 'previous'].includes(action)
          ? level.state.list.page <= 1
          : level.state.list.page >= level.state.list.totalPages);
  }
}

/** Related Pagination owns all bounds, labels and page-size native controls. */
export function configureRelatedPagination(
  host: HTMLElement,
  paging: Readonly<{ page: number; pageSize: number; total: number; totalPages: number }>,
  language: MetadataLanguage,
  loading = false,
): void {
  const footer = host.querySelector<HTMLElement>('[data-list-layout="ListPagination"]');
  if (!footer) throw new Error('List template missing its Pagination slot.');
  footer.hidden = paging.total < 2;
  const navigation = footer.querySelector<HTMLElement>('[data-list-pagination-nav]');
  if (navigation) {
    navigation.hidden = paging.totalPages <= 1;
    navigation.setAttribute('aria-label', resolveMetadataText('@UIS.ListResultPages', language));
  }
  const indicator = footer.querySelector<HTMLElement>('[data-list-page-indicator]');
  if (indicator) {
    indicator.hidden = paging.totalPages <= 1;
    indicator.textContent = `${resolveMetadataText('@CM.Page', language)} ${paging.page} ${resolveMetadataText('@CM.Of', language)} ${paging.totalPages}`;
  }
  const current = footer.querySelector<HTMLElement>('[data-list-page-current]');
  if (current) current.textContent = String(paging.page);
  const labels = {
    first: '@UIS.ListFirstPage',
    previous: '@UIS.ListPreviousPage',
    next: '@UIS.ListNextPage',
    last: '@UIS.ListLastPage',
  } as const;
  for (const button of footer.querySelectorAll<HTMLButtonElement>('[data-list-page-action]')) {
    const action = button.dataset['listPageAction'];
    if (action && Object.hasOwn(labels, action)) {
      const label = resolveMetadataText(labels[action as keyof typeof labels], language);
      button.setAttribute('aria-label', label);
      button.title = label;
    }
    button.disabled =
      loading ||
      (action === 'first' || action === 'previous'
        ? paging.page <= 1
        : paging.page >= paging.totalPages);
  }
  const selector = footer.querySelector<HTMLSelectElement>('[data-list-rows-per-page]');
  if (selector) {
    selector.disabled = loading;
    selector.value = String(paging.pageSize);
    selector.setAttribute('aria-label', resolveMetadataText('@UIS.ListRowsPerPage', language));
    const label = selector.closest('label');
    if (label?.firstChild?.nodeType === Node.TEXT_NODE)
      label.firstChild.nodeValue = resolveMetadataText('@UIS.ListRows', language) + ' ';
  }
}
