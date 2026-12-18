import type { MetadataLanguage } from '@manatos/shared/modern';
import { uiListSuperFilterPresentation, type UiListPageLevel } from '@manatos/shared-ui';
import type { ListNativeRoute } from '../ListNativeInteractions.js';
import { renderNativeComponent } from '../../native-template.js';

export function renderListSuperFilters(): string {
  return renderNativeComponent('ListSuperFilters');
}

/** Only native presentation; group definitions and selected state belong to the List runtime. */
export function updateListSuperFilters(
  host: HTMLElement,
  level: UiListPageLevel,
  language: MetadataLanguage,
): void {
  const region = host.querySelector<HTMLElement>('[data-list-layout="ListSuperFilters"]');
  if (!region) return;
  const groups = uiListSuperFilterPresentation(level.state.list.superFilters ?? [], language);
  region.hidden =
    groups.length === 0 || level.control.invocation.presentation.showControls === false;
  // Rebuild only when the group/options identities or captions change, preserving button focus.
  const signature = JSON.stringify(
    groups.map((group) => ({
      ...group,
      options: group.options.map(({ action, label, icon }) => ({ action, label, icon })),
    })),
  );
  if (region.dataset['superFilterSignature'] !== signature) {
    const document = region.ownerDocument;
    region.replaceChildren(
      ...groups.map((group) => {
        const container = document.createElement('div');
        container.className = 'manatos-list-super-filter-group';
        container.dataset['listSuperFilterGroup'] = group.id;
        container.setAttribute('role', 'group');
        container.setAttribute('aria-label', group.label);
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
    selector: '[data-list-super-filter-action]',
    kind: 'list-super-filters',
    actionAttribute: 'data-list-super-filter-action',
  },
];
