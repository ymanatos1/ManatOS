import type { UiEntryLayoutItem } from '@manatos/shared-ui';
import { renderNativeComponent } from '../../native-template.js';
import { entryLayoutSpan } from './FormField.js';

/** The native template owns one inert information-panel occurrence. */
export function renderEntryLayoutInformationPanel(item: UiEntryLayoutItem): string {
  if (item.kind !== 'component' || item.component.key !== 'information-panel')
    throw new Error('Invalid information panel component.');
  return renderNativeComponent('EntryInformationPanel', {
    Id: item.layoutId,
    Span: entryLayoutSpan(item.span),
  });
}
