import { resolveMetadataText } from '@manatos/shared/modern';
import type { ListNativeRoute } from '../ListNativeInteractions.js';
import { renderNativeComponent } from '../../native-template.js';
import type { MetadataLanguage } from '@manatos/shared/modern';
import { EjsTransientMenus } from '../../../runtime/transient-menu.js';
import { uiListAvailableViews } from '@manatos/shared-ui';
import { reconcileChoiceItems, updateChoiceLabel } from '../../common/ChoicePresentation.js';
/**
 * EJS Views owns menu open state projection and metadata-derived ViewOption children. The
 * native route exports only action identity, not state mutation. Debug: updateListViews() /
 * listViewsClickRoutes.
 */
export function renderListViews(language: MetadataLanguage = 'EN'): string {
  return renderNativeComponent('ListViews', {
    Label: resolveMetadataText('@UIS.ListViewMode', language),
  });
}

/** UIS ownership: ListViews alone updates its menu and each named option button.
 * Keep view metadata and escaping in this component; List only invokes reconciliation.
 */
export function updateListViews(
  host: HTMLElement,
  entityKey: string,
  language: MetadataLanguage,
  selected: string,
  expanded: boolean,
  hideEmptyActions = false,
): void {
  const toggle = host.querySelector<HTMLButtonElement>('[data-list-toggle-views]');
  if (toggle) {
    toggle.hidden = hideEmptyActions;
    toggle.title = resolveMetadataText('@UIS.ListViewMode', language);
    toggle.setAttribute('aria-label', toggle.title);
    toggle.setAttribute('aria-expanded', String(expanded && !hideEmptyActions));
  }
  const menu = EjsTransientMenus.forDocument(host.ownerDocument).panelFor(
    host,
    '[data-list-view-menu]',
  );
  if (!menu) return;
  menu.hidden = !expanded || hideEmptyActions;
  const views = uiListAvailableViews(entityKey, language);
  const visible = expanded && !hideEmptyActions;
  const signature = JSON.stringify([views, selected, visible]);
  if (menu.dataset['viewSignature'] === signature) return;
  reconcileChoiceItems(
    menu,
    views,
    (view) => view.key,
    (view, previous) => {
      const checked = String(view.key === selected);
      if (!previous) {
        const template = host.ownerDocument.createElement('template');
        template.innerHTML = renderNativeComponent('ListViewOption', {
          Key: view.key,
          Label: view.label,
          Selected: checked,
        });
        return template.content.firstElementChild as HTMLElement;
      }
      const label = previous.querySelector<HTMLElement>('span');
      if (label) updateChoiceLabel(label, view.label, visible);
      if (previous.getAttribute('aria-checked') !== checked)
        previous.setAttribute('aria-checked', checked);
      return previous;
    },
  );
  menu.dataset['viewSignature'] = signature;
}

/** Views exposes distinct toggle and view-key actions from its own template.
 * The shared router only transports intent to semantic ListViews; do not
 * duplicate canonical view selection in this native menu owner.
 */
export const listViewsClickRoutes: readonly ListNativeRoute[] = [
  { selector: '[data-list-toggle-views]', kind: 'list-views', action: 'toggle' },
  { selector: '[data-list-view-key]', kind: 'list-views', actionAttribute: 'data-list-view-key' },
];
