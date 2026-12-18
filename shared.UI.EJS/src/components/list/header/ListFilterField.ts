import { resolveMetadataText } from '@manatos/shared/modern';
import type { ListNativeRoute } from '../ListNativeInteractions.js';
import type { MetadataLanguage } from '@manatos/shared/modern';
import { renderNativeComponent } from '../../native-template.js';

/** Concrete List Filter Field: renders its label and native select/input.
 * List native interactions dispatch control changes to ListFilterFieldEmbedded.
 * UIS ownership: one named filter input/selection and its validated field-change intent.
 */
export function renderListFilterField(
  filter: {
    readonly field: string;
    readonly caption: string;
    readonly options: readonly { readonly value: string; readonly label: string }[];
  },
  language: MetadataLanguage,
): string {
  // Concrete Field chooses its native option/text child; their HTML lives in
  // dedicated templates, not concatenated markup inside this renderer.
  const control = filter.options.length
    ? renderNativeComponent(
        'ListFilterSelect',
        { Field: filter.field, All: resolveMetadataText('@UIS.ListAll', language) },
        {
          Options: filter.options
            .map((option) =>
              renderNativeComponent('ListFilterOption', {
                Value: option.value,
                Label: option.label,
              }),
            )
            .join(''),
        },
      )
    : renderNativeComponent('ListFilterText', { Field: filter.field });
  return renderNativeComponent(
    'ListFilterField',
    { Field: filter.field, Caption: filter.caption },
    { Control: control },
  );
}

/** One Field's input/select supplies its name and value to semantic filtering.
 * updateListFilterField owns its focused control; the shared router must
 * not also mutate this value or rebuild the Filter panel.
 */
export const listFilterFieldValueRoutes: readonly ListNativeRoute[] = [
  {
    selector: '[data-list-filter-name]',
    kind: 'list-filter-field',
    fieldAttribute: 'data-list-filter-name',
  },
];

/** Reconcile this filter's native input/select without replacing the focused
 * control. Filter collection/docking remain ListFilter responsibilities; this
 * leaf alone owns its displayed value. Debug here for value/focus drift after
 * canonical #data.filters changes. */
export function updateListFilterField(panel: HTMLElement, field: string, value: string): void {
  const node = Array.from(
    panel.querySelectorAll<HTMLElement>('[data-list-layout="ListFilterField"]'),
  ).find((candidate) => candidate.dataset['listFilterField'] === field);
  const control = node?.querySelector<HTMLInputElement | HTMLSelectElement>(
    '[data-list-filter-name]',
  );
  if (control && control !== control.ownerDocument.activeElement && control.value !== value)
    control.value = value;
}

/** Localized Field caption/choices are text-only projections of the same controls. */
export function updateListFilterFieldPresentation(
  panel: HTMLElement,
  filter: {
    readonly field: string;
    readonly caption: string;
    readonly options: readonly { readonly value: string; readonly label: string }[];
  },
  language: MetadataLanguage,
): void {
  const node = Array.from(
    panel.querySelectorAll<HTMLElement>('[data-list-layout="ListFilterField"]'),
  ).find((item) => item.dataset['listFilterField'] === filter.field);
  if (!node) return;
  if (node.firstChild?.nodeType === 3 && node.firstChild.textContent !== filter.caption)
    node.firstChild.textContent = filter.caption;
  const select = node.querySelector<HTMLSelectElement>('select');
  if (!select) return;
  const labels = new Map(filter.options.map((option) => [option.value, option.label]));
  for (const option of select.options) {
    const text =
      option.value === ''
        ? resolveMetadataText('@UIS.ListAll', language)
        : labels.get(option.value);
    if (text !== undefined && option.textContent !== text) option.textContent = text;
  }
}
