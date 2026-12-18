import type { UiEntryLayoutItem } from '@manatos/shared-ui';
import { renderNativeComponent } from '../../native-template.js';
import { entryLayoutSpan } from './FormField.js';

/** EJS0's generic transient workflow input: native value only, no CTX binding. */
export function renderEntryLayoutWorkflowInput(item: UiEntryLayoutItem): string {
  if (item.kind !== 'component' || item.component.key !== 'workflow-input')
    throw new Error('Invalid workflow input component.');
  const options = item.component.options ?? {};
  const name = options['name'];
  const label = options['label'];
  const type = options['type'];
  if (
    typeof name !== 'string' ||
    !/^[A-Za-z][A-Za-z0-9]*$/.test(name) ||
    typeof label !== 'string' ||
    (type !== 'text' && type !== 'password')
  )
    throw new Error('Invalid workflow input configuration.');
  const maxLength = options['maxLength'];
  const autocomplete = options['autocomplete'];
  return renderNativeComponent(
    'EntryWorkflowInput',
    {
      Id: item.layoutId,
      Span: entryLayoutSpan(item.span),
      Name: name,
      Label: label,
      Type: type,
      MaxLength: typeof maxLength === 'number' && maxLength > 0 ? maxLength : 2000,
      Autocomplete: typeof autocomplete === 'string' ? autocomplete : 'off',
    },
    {
      SecretDisplay:
        type === 'password'
          ? `<div class="form-control bg-body-secondary text-secondary" data-entry-workflow-display hidden aria-readonly="true"><i class="bi bi-lock-fill me-1"></i><span data-entry-workflow-display-text></span></div>`
          : '',
      Help:
        typeof options['helpText'] === 'string'
          ? `<div class="form-text">${escapeWorkflowText(options['helpText'])}</div>`
          : '',
    },
  );
}

function escapeWorkflowText(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}
