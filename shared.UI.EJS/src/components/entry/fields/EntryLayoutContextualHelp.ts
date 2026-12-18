import type { UiEntryLayoutItem } from '@manatos/shared-ui';
import { renderNativeComponent } from '../../native-template.js';
import { entryLayoutSpan } from './FormField.js';

/** Inert initial markup; the mounted native child owns its asynchronous content. */
export function renderEntryLayoutContextualHelp(item: UiEntryLayoutItem): string {
  if (item.kind !== 'component' || item.component.key !== 'contextual-help')
    throw new Error('Invalid contextual help component.');
  return renderNativeComponent('EntryContextualHelp', {
    Id: item.layoutId,
    Span: entryLayoutSpan(item.span),
    Label: item.label,
  });
}
