import type { MetadataLanguage } from '@manatos/shared/modern';
import { UiSimpleFieldBehavior, escapeFieldHtml, uiFieldIcon } from '../field-types.js';

/** Email-specific compact badge; escaping and URL handling remain framework-neutral.
 * UIS FieldBehavior: Encapsulates email validation and safe display formatting; native EmailField declares the actual email input. Never relocate semantic child composition to this policy object. */
export class EmailFieldBehavior extends UiSimpleFieldBehavior {
  readonly type = 'email' as const;
  override readonly editable = true;
  override readonly control = {
    input: 'text',
    semantic: false,
    tools: ['copy', 'revert', 'inspect-ctx', 'clear'],
    icon: 'envelope',
  } as const;
  override formatSelectorHtml(
    value: unknown,
    language: MetadataLanguage,
    row?: Readonly<Record<string, unknown>>,
  ): string {
    return this.withPrimaryEntryPrefix(this.formatEmail(value, false), language, row);
  }

  protected override formatValueHtml(value: unknown): string {
    return this.formatEmail(value, true);
  }

  private formatEmail(value: unknown, link: boolean): string {
    if (value === null || value === undefined || value === '') return '—';
    const address = String(value).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) return escapeFieldHtml(address);
    const content = `${uiFieldIcon('envelope')} ${escapeFieldHtml(address)}`;
    return link
      ? `<a class="manatos-field-badge manatos-field-badge--email" href="mailto:${encodeURIComponent(address)}">${content}</a>`
      : `<span class="manatos-field-badge manatos-field-badge--email">${content}</span>`;
  }
}
