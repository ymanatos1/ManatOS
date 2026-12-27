import { resolveMetadataText } from '@manatos/shared/modern';
import type { ListNativeRoute } from '../ListNativeInteractions.js';
import type { MetadataLanguage } from '@manatos/shared/modern';
import { renderNativeComponent } from '../../native-template.js';
import {
  uiListFilterNativeKind,
  uiListFilterSizing,
  uiListFilterPresentation,
  type UiListFilterField,
  type UiListPageLevel,
  type UiRuntimeCatalogue,
} from '@manatos/shared-ui';
import {
  mountEntryFieldControls,
  updateEntryFieldControl,
} from '../../entry/fields/FieldComponents.js';

/** Concrete List Filter Field: renders its label and native select/input.
 * List native interactions dispatch control changes to ListFilterFieldEmbedded.
 * UIS ownership: one named filter input/selection and its validated field-change intent.
 */
export function renderListFilterField(
  filter: UiListFilterField,
  language: MetadataLanguage,
): string {
  // Concrete Field chooses its native option/text child; their HTML lives in
  // dedicated templates, not concatenated markup inside this renderer.
  const kind = uiListFilterNativeKind(filter);
  const control = kind
    ? ''
    : filter.options.length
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
    { Field: filter.field, Caption: filter.caption, Size: uiListFilterSizing(filter) },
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

/** Reconcile the caption and current value without replacing the native control. */
export function updateListFilterFieldPresentation(
  panel: HTMLElement,
  filter: UiListFilterField,
  entityKey: string,
  level: UiListPageLevel,
  language: MetadataLanguage,
  runtime?: UiRuntimeCatalogue,
): void {
  const node = Array.from(
    panel.querySelectorAll<HTMLElement>('[data-list-layout="ListFilterField"]'),
  ).find((item) => item.dataset['listFilterField'] === filter.field);
  if (!node) return;
  const caption = node.querySelector('[data-list-filter-caption]');
  if (caption && caption.textContent !== `${filter.caption}:`)
    caption.textContent = `${filter.caption}:`;
  node.toggleAttribute('data-filter-active', Boolean(level.data.filters[filter.field]?.trim()));
  const presentation = uiListFilterPresentation(entityKey, filter, level, language, runtime);
  if (presentation) {
    if (!node.querySelector('[data-entry-typed-field]')) {
      const slot = node.ownerDocument.createElement('div');
      slot.dataset['entryTypedField'] = presentation.type;
      node.append(slot);
      mountEntryFieldControls(node);
      slot
        .querySelector('[data-entry-control]')
        ?.setAttribute('data-list-filter-name', filter.field);
    }
    updateEntryFieldControl(node, presentation, undefined, runtime);
    return;
  }
  const control = node.querySelector<HTMLInputElement | HTMLSelectElement>(
    '[data-list-filter-name]',
  );
  control?.setAttribute('aria-label', filter.caption);
  const select = node.querySelector<HTMLSelectElement>('select');
  const labels = new Map(filter.options.map((option) => [option.value, option.label]));
  for (const option of select?.options ?? []) {
    const text =
      option.value === ''
        ? resolveMetadataText('@UIS.ListAll', language)
        : labels.get(option.value);
    if (text !== undefined && option.textContent !== text) option.textContent = text;
  }
  const value = level.data.filters[filter.field] ?? '';
  if (control && control !== control.ownerDocument.activeElement && control.value !== value)
    control.value = value;
}
