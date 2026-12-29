import { isCanonicalTimeFieldValue, type MetadataLanguage } from '@manatos/shared/modern';
import type { UiEmbeddedControlEvent } from '../../../runtime/component.js';
import { UiSimpleFieldBehavior, escapeFieldHtml, type UiFieldOption } from '../field-types.js';

/** Canonical clock presentation, not a Date or localized instant. */
export function timeText(value: unknown): string {
  if (!isCanonicalTimeFieldValue(value, true)) return '';
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

export function timeFromText(text: string, allowEndOfDay = false): number | undefined {
  if (text === '24:00') return allowEndOfDay ? 1440 : undefined;
  const match = /^(\d{2}):([0-5]\d)$/.exec(text);
  if (!match || text.length !== 5 || Number(match[1]) > 23) return undefined;
  return 60 * Number(match[1]) + Number(match[2]);
}

/** Supports the ordinary Time Field and an explicitly admitted 24:00 boundary. */
export class TimeFieldBehavior extends UiSimpleFieldBehavior {
  readonly type = 'time' as const;
  override readonly editable = true;
  override readonly control = {
    input: 'time',
    semantic: true,
    tools: ['copy', 'revert', 'inspect-ctx', 'clear'],
    icon: 'clock',
  } as const;

  override decodeControl(event: UiEmbeddedControlEvent): unknown | undefined {
    if (event.control !== 'time') return undefined;
    if (event.value === '') return null;
    // Keep an invalid edit visible and blocking, rather than silently accepting
    // a previous value or coercing malformed clock text.
    return timeFromText(event.value, this.metadata?.field.allowEndOfDay === true) ?? event.value;
  }

  override validate(
    value: unknown,
    required: boolean,
    options: readonly UiFieldOption[],
  ): readonly string[] {
    const issues = [...super.validate(value, required, options)];
    if (
      value != null &&
      !isCanonicalTimeFieldValue(value, this.metadata?.field.allowEndOfDay === true)
    )
      issues.push('Invalid time');
    return issues;
  }

  override formatText(value: unknown, language: MetadataLanguage): string {
    return isCanonicalTimeFieldValue(value, this.metadata?.field.allowEndOfDay === true)
      ? timeText(value)
      : super.formatText(value, language);
  }

  protected override formatValueHtml(value: unknown, language: MetadataLanguage): string {
    return value == null || value === '' ? '—' : escapeFieldHtml(this.formatText(value, language));
  }
}
