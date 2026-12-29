import { isCanonicalDateFieldValue, type MetadataLanguage } from '@manatos/shared/modern';
import type { UiEmbeddedControlEvent } from '../../../runtime/component.js';
import { UiSimpleFieldBehavior, escapeFieldHtml, type UiFieldOption } from '../field-types.js';

/** Behavior display skeleton for EJS0's canonical date field component.
 * UIS FieldBehavior: Provides date-only formatting/decoding and validation independent of browser-local timestamp shifts; native DateField owns the input. Never relocate semantic child composition to this policy object. */
export class DateFieldBehavior extends UiSimpleFieldBehavior {
  readonly type = 'date' as const;
  override readonly editable = true;
  override readonly control = {
    input: 'text',
    semantic: true,
    tools: ['copy', 'revert', 'inspect-ctx', 'today', 'clear'],
    icon: 'calendar-event',
  } as const;
  override decodeControl(event: UiEmbeddedControlEvent): unknown | undefined {
    if (event.control !== this.control.input) return undefined;
    return event.value === '' ? null : event.value;
  }
  override validate(
    value: unknown,
    required: boolean,
    options: readonly UiFieldOption[],
  ): readonly string[] {
    const issues = [...super.validate(value, required, options)];
    if (value != null && !isCanonicalDateFieldValue(value)) issues.push('Invalid date');
    return issues;
  }
  override toolValue(action: string): unknown | undefined {
    if (action !== 'today') return undefined;
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  }
  override formatDisplayText(value: unknown, language: MetadataLanguage): string {
    if (value === null || value === undefined || value === '') return '';
    if (!isCanonicalDateFieldValue(value)) return super.formatDisplayText(value, language);
    return new Intl.DateTimeFormat(language === 'EL' ? 'el-GR' : 'en-GB', {
      dateStyle: 'medium',
      timeZone: 'UTC',
    }).format(new Date(`${value}T00:00:00Z`));
  }
  protected override formatValueHtml(value: unknown, language: MetadataLanguage): string {
    return escapeFieldHtml(this.formatDisplayText(value, language) || '—');
  }
}

/** Native date input needs YYYY-MM-DD, not a localized display string. */
export function uiDateInputValue(value: unknown): string {
  if (typeof value !== 'string') return '';
  return isCanonicalDateFieldValue(value) ? value : '';
}
