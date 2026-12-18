import type { UiEntryLayoutItem } from '@manatos/shared-ui';
import { renderNativeComponent } from '../../native-template.js';
import { entryLayoutSpan } from './FormField.js';

/** Passive native action rendering; Flow execution belongs to the application host. */
export function renderEntryLayoutAction(item: UiEntryLayoutItem): string {
  if (item.kind !== 'action') throw new Error('Invalid Entry action declaration.');
  return renderNativeComponent(
    'EntryAction',
    {
      Id: item.layoutId,
      Span: entryLayoutSpan(item.span),
      Action: item.action,
      Flow: item.flow,
      Label: item.label,
      Tone: item.tone ?? 'primary',
      Emphasis: item.emphasis === 'solid' ? '' : 'outline-',
      Disabled: item.enabled ? '' : 'disabled',
    },
    {
      Icon:
        item.icon && /^[a-z][a-z0-9-]*$/.test(item.icon)
          ? `<i class="bi bi-${item.icon} me-1" aria-hidden="true" data-entry-action-icon></i>`
          : '',
    },
  );
}

/** Refresh native action properties without remounting its control. */
export function updateEntryLayoutAction(
  element: HTMLElement,
  item: Extract<UiEntryLayoutItem, { kind: 'action' }>,
): void {
  const button = element.querySelector<HTMLButtonElement>('button[data-entry-action]');
  if (!button || button.dataset['entryAction'] !== item.action) return;
  const icon = button.querySelector<HTMLElement>('[data-entry-action-icon]');
  if (icon) icon.className = item.icon ? `bi bi-${item.icon} me-1` : '';
  button.replaceChildren(...(icon ? [icon] : []), button.ownerDocument.createTextNode(item.label));
  button.className = `btn btn-${item.emphasis === 'solid' ? '' : 'outline-'}${item.tone ?? 'primary'} btn-sm`;
  button.disabled = !item.enabled;
}
