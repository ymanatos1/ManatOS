import { Component, computed, inject, input } from '@angular/core';
import { ListContext } from './ListContext';
import { EntryContext } from '../entry/EntryContext';
import { RichTooltip } from '../../common/RichTooltip';
import type { MetadataLanguage } from '@manatos/shared/modern';
import {
  createUiFieldBehavior,
  type UiFieldReferences,
  escapeFieldHtml,
  decorateUiRelatedCell,
  uiRelatedCellRichTooltip,
  uiInvocationEntityKey,
  type UiListColumn,
} from '@manatos/shared-ui';
/** Type-specific behavior field HTML from the canonical field registry.
 * UIS ownership: one column value within a specific indexed row; the field formatter supplies the value markup. */
@Component({
  selector: 'manatos-list-cell',
  standalone: true,
  imports: [RichTooltip],
  templateUrl: './ListCell.html',
})
export class ListCell {
  readonly index = input.required<number>();
  readonly cellIndex = input.required<number>();
  readonly field = input.required<string>();
  readonly column = input<UiListColumn | null>(null);
  private readonly context = inject(ListContext, { optional: true });
  private readonly entryOwner = inject(EntryContext, { optional: true });
  readonly embeddedRow = input<Readonly<Record<string, unknown>> | null>(null);
  readonly embeddedEntityKey = input('');
  readonly embeddedLanguage = input<MetadataLanguage>('EN');
  readonly embeddedReferences = input<UiFieldReferences>({});
  private readonly embeddedBehavior = computed(() => {
    const entityKey = this.embeddedEntityKey();
    return entityKey
      ? createUiFieldBehavior(
          entityKey,
          this.field(),
          this.entryOwner?.runtimeCatalogue() ?? this.context?.runtimeCatalogue(),
        )
      : null;
  });
  protected readonly richTooltip = computed(() =>
    uiRelatedCellRichTooltip(
      this.column(),
      this.embeddedRow() ?? this.context?.level()?.data.list[this.index()] ?? {},
    ),
  );
  /** Native Cell owns the record link; sanitized field HTML is only its content. */
  protected owningRecordHref(): string | null {
    const embedded = this.embeddedRow();
    const level = this.context?.level();
    if (embedded === null && level?.control.host !== 'page') return null;
    const row = embedded ?? level?.data.list[this.index()];
    const behavior = embedded
      ? this.embeddedBehavior()
      : this.context?.fieldBehaviorForColumn(this.cellIndex());
    const entityKey = embedded
      ? this.embeddedEntityKey()
      : uiInvocationEntityKey(level?.control.invocation.entityName);
    const id = row?.['id'];
    const value = row?.[this.field()];
    if (
      !behavior?.isPrimaryField ||
      !entityKey ||
      typeof id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ||
      value === null ||
      value === undefined ||
      value === ''
    )
      return null;
    return `/bo/${encodeURIComponent(entityKey)}/${encodeURIComponent(id)}`;
  }
  protected html(): string {
    const embedded = this.embeddedRow();
    const row = embedded ?? this.context?.level()?.data.list[this.index()];
    const value = row?.[this.field()];
    const behavior = embedded
      ? this.embeddedBehavior()
      : this.context?.fieldBehaviorForColumn(this.cellIndex());
    const level = this.context?.level();
    const primaryInSelector = level?.control.host === 'popup' && behavior?.isPrimaryField === true;
    const language = embedded ? this.embeddedLanguage() : (this.context?.language() ?? 'EN');
    const references = embedded ? this.embeddedReferences() : level?.data.references;
    const selectorPresentation =
      primaryInSelector ||
      (embedded !== null && behavior?.isPrimaryField) ||
      this.owningRecordHref() !== null;
    const html = selectorPresentation
      ? (behavior?.formatSelectorHtml(value, language, row, references) ??
        escapeFieldHtml(value ?? '—'))
      : (behavior?.formatHtml(value, language, row, references, behavior.isPrimaryField) ??
        escapeFieldHtml(value ?? '—'));
    // Angular's innerHTML sanitizer strips the loading attribute from these thumbnails.
    const decorated = decorateUiRelatedCell(
      this.column(),
      html.replaceAll(' alt="" loading="lazy" />', ' alt="" />'),
      row ?? {},
      language,
    );
    return primaryInSelector
      ? `<strong class="manatos-list-selector-name">${decorated}</strong>`
      : decorated;
  }
}
