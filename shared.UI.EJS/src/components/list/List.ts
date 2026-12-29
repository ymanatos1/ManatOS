import { uiInvocationEntityKey } from '@manatos/shared-ui';
import { resolveMetadataText } from '@manatos/shared/modern';
import type { MetadataLanguage } from '@manatos/shared/modern';
import {
  uiListResolvedColumns,
  uiListColumnLayout,
  uiListNotice,
  uiListHideEmptyToolbarActions,
  uiListEntityLabel,
  multilingual,
  type UiListPageLevel,
  type UiRuntimeCatalogue,
  type UiFieldBehavior,
  type UiDelayedActivitySnapshot,
} from '@manatos/shared-ui';
import { renderListHeader } from './header/ListHeader.js';
import { updateListRows } from './ListRow.js';
import { renderListPagination } from './pagination/ListPagination.js';
import { updateListColumnsRow } from './columns/ListColumnsRow.js';
import { updateListSortIndicators } from './columns/ListColumnHeader.js';
import { updateListPagination } from './pagination/ListPagination.js';
import { updateListSearch } from './header/ListSearch.js';
import { updateListHeader } from './header/ListHeader.js';
import { renderNativeComponent } from '../native-template.js';
import { updateListFilter } from './header/ListFilter.js';
import { updateListViews } from './header/ListViews.js';

/** UIS ownership: the List component skeleton and explicitly delegated header/columns/rows/pagination children. */
export function renderList(language: MetadataLanguage = 'EN'): string {
  return renderNativeComponent(
    'List',
    {},
    {
      Header: renderListHeader(language),
      Pagination: renderListPagination(language),
    },
  );
}

/** The List owns its native opening/status presentation. Timer-only ticks must not
 * reconcile rows, headers or controls; canonical CTX updates still use updateList.
 */
export function updateListOpening(
  host: HTMLElement,
  level: UiListPageLevel,
  language: MetadataLanguage,
  opening?: UiDelayedActivitySnapshot,
  refresh?: UiDelayedActivitySnapshot,
): void {
  const list = host.querySelector<HTMLElement>('[data-list]');
  list?.classList.toggle('manatos-list-opening', opening?.covering === true);
  list?.toggleAttribute('inert', level.state.list.loading && opening?.covering !== true);
  list?.setAttribute('aria-busy', String(opening?.covering === true || level.state.list.loading));
  const overlay = host.querySelector<HTMLElement>('[data-list-opening-overlay]');
  if (overlay) {
    const showingRefresh = opening?.covering !== true && refresh?.visible === true;
    overlay.hidden = !(opening?.visible === true && opening.covering) && !showingRefresh;
    overlay.classList.toggle('manatos-list-activity-overlay', showingRefresh);
    const label = overlay.querySelector<HTMLElement>('[data-list-opening-label]');
    if (label) label.textContent = resolveMetadataText('@UIS.ListLoading', language);
  }
  const status = host.querySelector<HTMLElement>('[data-list-status]');
  if (status) {
    status.setAttribute('role', level.state.list.error ? 'alert' : 'status');
    status.textContent =
      level.state.list.error ??
      (level.state.list.loading ? resolveMetadataText('@UIS.ListLoading', language) : '');
    status.hidden = !status.textContent || (opening?.covering === true && !level.state.list.error);
  }
}

/** Coordinate native child reconciliation in semantic child order.
 * List owns the status and list-wide column count only. Each child module
 * updates its own DOM; do not move child state back into this host. In-place
 * updates preserve the focused Search/Filter controls and native listeners.
 * Debug: updateList -> updateListColumnsRow/Rows/Sort/Header/Pagination/Filter/Views/Search.
 */
export function updateList(
  host: HTMLElement,
  level: UiListPageLevel,
  language: MetadataLanguage,
  behaviorForColumn: (index: number) => UiFieldBehavior | undefined,
  canCreate = false,
  opening?: UiDelayedActivitySnapshot,
  refresh?: UiDelayedActivitySnapshot,
  pageNotice = true,
  runtime?: UiRuntimeCatalogue,
): void {
  const entityKey = String(uiInvocationEntityKey(level.control.invocation.entityName) ?? '');
  const noticeElement = host.querySelector<HTMLElement>('[data-list-notice]');
  if (noticeElement) {
    const metadata = runtime?.entityUIMetadata(entityKey);
    const notice = pageNotice ? uiListNotice(metadata, level.state.list.view, language) : null;
    noticeElement.hidden = !notice;
    if (notice) {
      noticeElement.dataset['tone'] = notice.tone;
      const icon = noticeElement.querySelector<HTMLElement>('[data-list-notice-icon]');
      if (icon) {
        icon.hidden = !notice.icon;
        icon.className = notice.icon ? `bi bi-${notice.icon}` : '';
      }
      const title = noticeElement.querySelector<HTMLElement>('[data-list-notice-title]');
      if (title) {
        title.hidden = !notice.title;
        title.textContent = notice.title ?? '';
      }
      const text = noticeElement.querySelector<HTMLElement>('[data-list-notice-text]');
      if (text) text.textContent = notice.text;
    }
  }
  const columns = uiListResolvedColumns(entityKey, level.state.list.view, language, runtime);
  const entityName = level.control.entityName;
  const entityLabel = entityName
    ? multilingual(language, []).resolve(entityName)
    : uiListEntityLabel(entityKey, language, runtime);
  host.querySelector<HTMLElement>('[data-list-table]')?.setAttribute('aria-label', entityLabel);
  const layout = uiListColumnLayout(columns, level.data.list, level.data.references);
  const listRoot = host.querySelector<HTMLElement>('[data-list]');
  listRoot?.style.setProperty('--manatos-list-column-tracks', layout.tracks);
  listRoot?.style.setProperty('--manatos-list-column-minimum', layout.minimumWidth);
  host
    .querySelector<HTMLElement>('[data-list]')
    ?.style.setProperty('--manatos-list-column-count', String(columns.length));
  // A single bounded effective column signature drives both Header and Row owners.
  const version = JSON.stringify([entityKey, language, level.state.list.view, columns]);
  updateListColumnsRow(host, columns, version);
  updateListRows(host, level, columns, version, language, behaviorForColumn);
  updateListSortIndicators(host, level);
  updateListHeader(host, level, canCreate, language, runtime);
  updateListPagination(host, level, language);
  updateListOpening(host, level, language, opening, refresh);
  updateListFilter(host, level, entityKey, language, runtime);
  updateListViews(
    host,
    entityKey,
    language,
    level.state.list.view,
    level.state.list.viewsOpen,
    uiListHideEmptyToolbarActions(level),
  );
  updateListSearch(host, level, language);
}
