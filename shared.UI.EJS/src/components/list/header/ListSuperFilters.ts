import { resolveMetadataText, type MetadataLanguage } from '@manatos/shared/modern';
import {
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
    const document = region.ownerDocument;
    const help = document.createElement('p');
    help.className = 'manatos-list-panel-help';
    help.textContent = helpText;
    region.replaceChildren(
      help,
      ...groups.map((group) => {
        const container = document.createElement('div');
        container.className = 'manatos-list-super-filter-group';
        container.dataset['listSuperFilterGroup'] = group.id;
        container.setAttribute('role', 'group');
        container.setAttribute('aria-label', group.label);
        const label = document.createElement('span');
        label.className = 'manatos-list-super-filter-label';
        label.textContent = group.label;
        container.append(label);
        for (const option of group.options) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'manatos-list-btn manatos-list-super-filter';
          button.dataset['listSuperFilterAction'] = option.action;
          button.title = option.label;
          button.setAttribute('aria-label', option.label);
          const icon = document.createElement('i');
          icon.className = option.icon;
          icon.setAttribute('aria-hidden', 'true');
          button.append(icon);
          if (group.showOptionLabels) {
            const caption = document.createElement('span');
            caption.textContent = option.label;
            button.append(caption);
          }
          container.append(button);
        }
        return container;
      }),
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
