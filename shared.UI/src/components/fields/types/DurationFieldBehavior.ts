import { UiSimpleFieldBehavior, escapeFieldHtml, type UiFieldOption } from '../field-types.js';
import { isCanonicalDurationFieldValue, type MetadataLanguage } from '@manatos/shared/modern';
import type { UiEmbeddedControlEvent } from '../../../runtime/component.js';

/** The canonical Field value is a calendar-duration object. ISO text is only
 * the native control event's wire representation, never an Entry data value. */
export class DurationFieldBehavior extends UiSimpleFieldBehavior {
  readonly type = 'duration' as const;
  override readonly editable = true;
  override readonly control = {
    input: 'duration',
    semantic: true,
    tools: ['copy', 'revert', 'inspect-ctx', 'duration-zero', 'clear'],
    icon: 'clock',
    parts: [
      { id: 'years', kind: 'input', selector: '[data-duration-part="years"]' },
      { id: 'months', kind: 'input', selector: '[data-duration-part="months"]' },
      { id: 'days', kind: 'input', selector: '[data-duration-part="days"]' },
    ],
  } as const;

  override decodeControl(event: UiEmbeddedControlEvent): unknown | undefined {
    if (event.control !== 'duration') return undefined;
    if (event.value === '') return null;
    const match = /^P(\d+)Y(\d+)M(\d+)D$/.exec(event.value);
    if (!match) return undefined;
    const value = {
      years: Number(match[1]),
      months: Number(match[2]),
      days: Number(match[3]),
    };
    return isCanonicalDurationFieldValue(value) ? value : undefined;
  }

  override validate(
    value: unknown,
    required: boolean,
    options: readonly UiFieldOption[],
  ): readonly string[] {
    const issues = [...super.validate(value, required, options)];
    if (value != null && value !== '' && !isCanonicalDurationFieldValue(value))
      issues.push('Invalid duration');
    return issues;
  }

  override formatText(value: unknown, language: MetadataLanguage): string {
    if (value == null) return '';
    if (!isCanonicalDurationFieldValue(value)) return super.formatText(value, language);
    return language === 'EL'
      ? `${value.years} έτη, ${value.months} μήνες, ${value.days} ημέρες`
      : `${value.years} years, ${value.months} months, ${value.days} days`;
  }

  protected override formatValueHtml(value: unknown, language: MetadataLanguage): string {
    return value == null ? '—' : escapeFieldHtml(this.formatText(value, language));
  }

  override toolValue(action: string): unknown | undefined {
    return action === 'duration-zero' ? { years: 0, months: 0, days: 0 } : undefined;
  }
}

/** Project one canonical structured duration into its three native controls. */
export function uiDurationParts(value: unknown): { years: string; months: string; days: string } {
  if (!isCanonicalDurationFieldValue(value)) return { years: '', months: '', days: '' };
  return {
    years: String(value.years),
    months: String(value.months),
    days: String(value.days),
  };
}

/** Encode native input facts; only the Duration Field behavior can commit them.
 * Empty means null; invalid/unsafe values produce no edit (undefined). */
export function uiDurationFromParts(parts: {
  years: string;
  months: string;
  days: string;
}): string | null | undefined {
  const values = [parts.years, parts.months, parts.days].map((text) => text.trim());
  if (values.every((text) => text === '')) return null;
  if (values.some((text) => text !== '' && !/^\d{1,15}$/.test(text))) return undefined;
  const [years, months, days] = values.map((text) => (text === '' ? '0' : String(BigInt(text))));
  return `P${years}Y${months}M${days}D`;
}
