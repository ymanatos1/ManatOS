import { resolveMetadataText, type MetadataLanguage } from '@manatos/shared/modern';
import {
  renderUiListSuperFilterGroups,
  uiListHasActiveSuperFilters,
  uiListSuperFilterPresentation,
  uiListSuperFiltersHelp,
  type UiListPageLevel,
} from '@manatos/shared-ui';
import type { ListNativeRoute } from '../ListNativeInteractions.js';
import { renderNativeComponent } from '../../native-template.js';
import { EjsTransientMenus } from '../../../runtime/transient-menu.js';

export function renderListSuperFilters(): string {
  return renderNativeComponent('ListSuperFilters');
}

/** Only native presentation; group definitions and selected state belong to the List runtime. */
export function updateListSuperFilters(
  host: HTMLElement,
  level: UiListPageLevel,
  language: MetadataLanguage,
): void {
  const tool = host.querySelector<HTMLElement>('[data-list-layout="ListSuperFilters"]');
  if (!tool) return;
  const state = level.state.list;
  const definitions = state.superFilters ?? [];
  const groups = uiListSuperFilterPresentation(definitions, language);
  tool.hidden = groups.length === 0 || level.control.invocation.presentation.showControls === false;
  const region = EjsTransientMenus.forDocument(host.ownerDocument).panelFor(
    host,
    '[data-list-super-filter-panel]',
  );
  if (!region) return;
  region.hidden = tool.hidden || !state.superFiltersOpen;
  const label = resolveMetadataText('@UIS.ListSuperFilters', language);
  region.setAttribute('aria-label', label);
  const trigger = tool.querySelector<HTMLButtonElement>('[data-list-toggle-super-filters]');
  trigger?.setAttribute('aria-expanded', String(!region.hidden));
  trigger?.toggleAttribute('data-super-filters-active', uiListHasActiveSuperFilters(definitions));
  if (trigger) {
    trigger.title = label;
    trigger.setAttribute('aria-label', label);
  }
  // Rebuild only when the group/options identities or captions change, preserving button focus.
  const helpText = uiListSuperFiltersHelp(groups, language);
  const signature = JSON.stringify({
    helpText,
    groups: groups.map((group) => ({
      ...group,
      options: group.options.map(({ action, label, icon }) => ({ action, label, icon })),
    })),
  });
  if (region.dataset['superFilterSignature'] !== signature) {
    region.replaceChildren(
      ...renderUiListSuperFilterGroups(
        region.ownerDocument,
        groups,
        helpText,
        (button, _group, _index, action) => {
          button.dataset['listSuperFilterAction'] = action;
        },
      ),
    );
    region.dataset['superFilterSignature'] = signature;
  }
  const buttons = region.querySelectorAll<HTMLButtonElement>('[data-list-super-filter-action]');
  groups
    .flatMap((group) => group.options)
    .forEach((option, index) => {
      const button = buttons[index];
      if (!button) return;
      button.setAttribute('aria-pressed', String(option.selected));
      button.disabled = option.disabled;
    });
}

export const listSuperFilterClickRoutes: readonly ListNativeRoute[] = [
  {
    selector: '[data-list-toggle-super-filters]',
    kind: 'list-super-filters',
    action: 'toggle-panel',
  },
  {
    selector: '[data-list-super-filter-action]',
    kind: 'list-super-filters',
    actionAttribute: 'data-list-super-filter-action',
  },
];
