import { resolveMetadataText } from '@manatos/shared/modern';
import type { ListNativeRoute } from '../ListNativeInteractions.js';
import { renderNativeComponent } from '../../native-template.js';
import {
  uiEntryPanelLanguage,
  uiListFilterFields,
  uiListPanelFilterCount,
  type UiListPageLevel,
  type UiRuntimeCatalogue,
} from '@manatos/shared-ui';
import { renderListFilterField, updateListFilterFieldPresentation } from './ListFilterField.js';
import type { MetadataLanguage } from '@manatos/shared/modern';
import { EjsTransientMenus } from '../../../runtime/transient-menu.js';
import { disposeEntryFieldControls } from '../../entry/fields/FieldComponents.js';
/**
 * Native Filter owns panel visibility/docking and the registered filter Field child set.
 * Reconcile by metadata signature, not by rebuilding List or discarding active input. Debug:
 * updateListFilter() and renderListFilterField(); intents route through
 * ListNativeInteractions.
 */
export function renderListFilter(
  language: MetadataLanguage = 'EN',
  superFilters = '',
  views = '',
): string {
  return renderNativeComponent(
    'ListFilter',
    {
      Label: resolveMetadataText('@UIS.ListFilters', language),
      Help: resolveMetadataText('@UIS.ListFiltersHelp', language),
      Clear: resolveMetadataText('@UIS.ListClearFilters', language),
      RefreshTitle: resolveMetadataText('@UIS.ListRefresh', language),
      RefreshLabel: resolveMetadataText('@UIS.ListRefreshList', language),
    },
    { Views: views, SuperFilters: superFilters },
  );
}

/** Filter owns docking/visibility and the collection of metadata-defined
 * child Fields; their individual values and focus preservation belong to
 * ListFilterField. Do not reintroduce native child value updates here. */
export function updateListFilter(
  host: HTMLElement,
  level: UiListPageLevel,
  entityKey: string,
  language: MetadataLanguage,
  runtime?: UiRuntimeCatalogue,
): void {
  const filter = host.querySelector<HTMLElement>('[data-list-layout="ListFilter"]');
  if (!filter) return;
  const refresh = filter.querySelector<HTMLButtonElement>('[data-list-refresh]');
  const filterLabel = resolveMetadataText('@UIS.ListFilters', language);
  const toggleLabel = filter.querySelector<HTMLElement>('[data-list-filter-label]');
  if (toggleLabel) toggleLabel.textContent = filterLabel;
  const filterCount = uiListPanelFilterCount(level);
  if (refresh) {
    refresh.title = resolveMetadataText('@UIS.ListRefresh', language);
    refresh.setAttribute('aria-label', resolveMetadataText('@UIS.ListRefreshList', language));
    refresh.disabled = level.state.list.loading;
    refresh.hidden = false;
  }
  const toggle = filter.querySelector<HTMLButtonElement>('[data-list-toggle-filters]');
  if (toggle) {
    toggle.title = resolveMetadataText('@UIS.ListFiltersHelp', language);
    toggle.setAttribute('aria-expanded', String(level.state.list.filtersVisible));
    toggle.toggleAttribute('data-filters-active', filterCount > 0);
    toggle.setAttribute(
      'aria-label',
      filterCount ? `${filterLabel} (${filterCount})` : filterLabel,
    );
  }
  const badge = filter.querySelector<HTMLElement>('[data-list-filter-count]');
  if (badge) {
    badge.hidden = filterCount === 0;
    badge.textContent = filterCount ? String(filterCount) : '';
  }
  filter.classList.toggle('is-docked', level.state.list.filtersDocked);
  const panel = EjsTransientMenus.forDocument(host.ownerDocument).panelFor(
    host,
    '[data-list-filter-panel]',
  );
  if (!panel) return;
  panel.hidden = !level.state.list.filtersVisible;
  const previous = panel.dataset['filterLanguage'];
  const panelLanguage = uiEntryPanelLanguage(
    language,
    level.state.list.filtersVisible,
    previous === 'EN' || previous === 'EL' ? previous : undefined,
  );
  panel.dataset['filterLanguage'] = panelLanguage;
  const help = panel.querySelector<HTMLElement>('[data-list-filter-help]');
  if (help && previous !== panelLanguage)
    help.textContent = resolveMetadataText('@UIS.ListFiltersHelp', panelLanguage);
  const clear = panel.querySelector<HTMLButtonElement>('[data-list-filter-clear]');
  if (clear) {
    const label = resolveMetadataText('@UIS.ListClearFilters', panelLanguage);
    clear.title = label;
    clear.setAttribute('aria-label', label);
    clear.disabled = filterCount === 0;
  }
  const definitions = uiListFilterFields(entityKey, panelLanguage, level.state.list.view, runtime);
  if (!definitions.length && !filterCount) panel.hidden = true;
  if (toggle) {
    toggle.hidden = !definitions.length && !filterCount;
    if (toggle.hidden) toggle.setAttribute('aria-expanded', 'false');
  }
  const version = `${entityKey}:${level.state.list.view}:${definitions
    .map(
      (field) =>
        `${field.field}:${field.type}:${field.options.map((option) => option.value).join(',')}`,
    )
    .join('|')}`;
  if (panel.dataset['filterVersion'] !== version) {
    // Keep the dock action declared by ListFilter.html; only this Filter's
    // concrete Field children are replaced when their definitions change.
    disposeEntryFieldControls(panel);
    panel
      .querySelectorAll('[data-list-layout="ListFilterField"]')
      .forEach((child) => child.remove());
    panel.insertAdjacentHTML(
      'beforeend',
      definitions.map((field) => renderListFilterField(field, panelLanguage)).join(''),
    );
    panel.dataset['filterVersion'] = version;
  }
  const dock = panel.querySelector<HTMLButtonElement>('[data-list-filter-dock]');
  if (dock) {
    const label = resolveMetadataText(
      level.state.list.filtersDocked ? '@UIS.ListUndockFilters' : '@UIS.ListDockFilters',
      panelLanguage,
    );
    const title = resolveMetadataText(
      level.state.list.filtersDocked ? '@UIS.ListOpenFloatingFilters' : '@UIS.ListDockFilters',
      panelLanguage,
    );
    if (dock.getAttribute('aria-label') !== label) dock.setAttribute('aria-label', label);
    if (dock.title !== title) dock.title = title;
    const icon = dock.querySelector('i');
    const iconClass = level.state.list.filtersDocked ? 'bi bi-x' : 'bi bi-layout-sidebar-inset';
    if (icon && icon.className !== iconClass) icon.className = iconClass;
  }
  for (const definition of definitions) {
    updateListFilterFieldPresentation(panel, definition, entityKey, level, panelLanguage, runtime);
  }
  const header = filter.closest<HTMLElement>('.manatos-list-header');
  if (!header) return;
  if (!panel.hidden && level.state.list.filtersDocked)
    header.style.setProperty('--manatos-list-docked-filter-height', `${panel.offsetHeight + 12}px`);
  else header.style.removeProperty('--manatos-list-docked-filter-height');
}

/** Toggle and dock selectors belong to this Filter, not its Field children.
 * Native routing delivers only action intent; updateListFilter owns DOM state.
 * Debug the route before ListNativeInteractions dispatch; never mutate query state here.
 */
export const listFilterClickRoutes: readonly ListNativeRoute[] = [
  { selector: '[data-list-refresh]', kind: 'list-filter', action: 'refresh' },
  { selector: '[data-list-toggle-filters]', kind: 'list-filter', action: 'toggle' },
  { selector: '[data-list-filter-dock]', kind: 'list-filter', action: 'dock' },
  { selector: '[data-list-filter-clear]', kind: 'list-filter', action: 'clear' },
];
