import {
  uiListAllowsAddAction,
  uiListCountLabel,
  type UiRuntimeCatalogue,
} from '@manatos/shared-ui';
import { renderNativeComponent } from '../../native-template.js';
import type { MetadataLanguage } from '@manatos/shared/modern';
import { renderListFilter } from './ListFilter.js';
import { renderListViews } from './ListViews.js';
import { renderListSearch } from './ListSearch.js';
import { renderListSuperFilters, updateListSuperFilters } from './ListSuperFilters.js';
import { renderListAdd, updateListAdd } from './ListAdd.js';
/** UIS ownership: the count region and the Filter, Views, Search and Add children; each child owns its own control. */
export function renderListHeader(language: MetadataLanguage = 'EN'): string {
  return renderNativeComponent(
    'ListHeader',
    {
      CountLabel: uiListCountLabel(0, language),
    },
    {
      Filter: renderListFilter(language, renderListSuperFilters(), renderListViews(language)),
      Search: renderListSearch(language),
      Add: renderListAdd(language),
    },
  );
}

/** Header-owned count and toolbar visibility; Search/Views/Filter/Add remain
 * distinct children and do not inherit these status projections.
 */
export function updateListHeader(
  host: HTMLElement,
  level: import('@manatos/shared-ui').UiListPageLevel,
  canCreate = false,
  language: MetadataLanguage = 'EN',
  runtime?: UiRuntimeCatalogue,
): void {
  const countLabel = host.querySelector<HTMLElement>('[data-list-count-label]');
  if (countLabel) countLabel.textContent = uiListCountLabel(level.state.list.total, language);
  updateListSuperFilters(host, level, language);
  updateListAdd(host, language);
  const controls = host.querySelector<HTMLElement>('[data-list-controls]');
  if (controls) controls.hidden = level.control.invocation.presentation.showControls === false;
  const add = host.querySelector<HTMLButtonElement>('[data-list-layout="ListAdd"]');
  if (add) {
    add.hidden =
      level.state.list.selectionMode !== 'none' || !uiListAllowsAddAction(level, runtime);
    add.disabled = add.hidden || !canCreate;
  }
  const count = host.querySelector<HTMLElement>('[data-list-count]');
  if (count) count.textContent = String(level.state.list.total);
}
