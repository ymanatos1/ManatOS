import { resolveMetadataText, type MetadataLanguage } from '@manatos/shared/modern';
import {
  UiSimpleFieldBehavior,
  escapeFieldHtml,
  uiFieldIcon,
  uiProjectedEntryLink,
  type UiFieldReferences,
} from '../field-types.js';

/** Canonical string presentation includes optional metadata-declared labels/icons.
 * This is shared by ordinary Fields, Lists, summaries and embedded related rows. */
export class TextFieldBehavior extends UiSimpleFieldBehavior {
  readonly type = 'string' as const;
  override readonly editable = true;
  override readonly control = {
    input: 'text',
    semantic: false,
    tools: ['copy', 'revert', 'inspect-ctx', 'trim', 'clear'],
    icon: 'fonts',
  } as const;

  override toolValue(action: string, currentValue: unknown): unknown | undefined {
    return action === 'trim' && typeof currentValue === 'string' ? currentValue.trim() : undefined;
  }

  private option(value: unknown) {
    return this.metadata?.field.optionItems?.find((item) => item.value === value);
  }

  override formatText(value: unknown, language: MetadataLanguage): string {
    const option = this.option(value);
    if (option) return resolveMetadataText(option.label ?? String(value), language);
    // The API sends symbolic calculated statuses, never localized English strings.
    if (typeof value === 'string' && /^@CM\.[A-Za-z][A-Za-z0-9]*$/.test(value))
      return resolveMetadataText(value, language);
    return super.formatText(value, language);
  }

  protected override formatValueHtml(
    value: unknown,
    language: MetadataLanguage,
    row?: Readonly<Record<string, unknown>>,
    references?: UiFieldReferences,
  ): string {
    if (value === null || value === undefined || value === '') return '—';
    const option = this.option(value);
    const icon = uiFieldIcon(option?.icon);
    const text = `${icon ? `${icon} ` : ''}${escapeFieldHtml(this.formatText(value, language))}`;
    const metadata = this.metadata;
    const presentation = metadata?.ui?.record.fieldOverrides?.[metadata.fieldKey]?.presentation;
    const target = uiProjectedEntryLink(presentation?.entryLink, row, references);
    return target
      ? `<a href="/bo/${encodeURIComponent(target.entityKey)}/${encodeURIComponent(target.id)}">${text}</a>`
      : text;
  }
}
