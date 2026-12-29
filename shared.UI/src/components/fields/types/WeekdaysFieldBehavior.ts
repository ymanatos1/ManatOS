import {
  isCanonicalWeekdaysFieldValue,
  resolveMetadataText,
  type MetadataLanguage,
} from '@manatos/shared/modern';
import type { UiEmbeddedControlEvent } from '../../../runtime/component.js';
import { UiSimpleFieldBehavior, escapeFieldHtml, type UiFieldOption } from '../field-types.js';

const weekdayKeys = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

/** Localized captions, always ordered according to the canonical Monday-first mask. */
export function uiWeekdayLabels(language: MetadataLanguage): readonly string[] {
  return weekdayKeys.map((day) => resolveMetadataText(`@CM.Weekday${day}`, language));
}

export function toggleWeekday(value: unknown, day: number): string | undefined {
  if (!isCanonicalWeekdaysFieldValue(value) || !Number.isInteger(day) || day < 0 || day > 6)
    return undefined;
  return value.slice(0, day) + (value[day] === 'Y' ? 'n' : 'Y') + value.slice(day + 1);
}

/** One projection for both native weekday selectors. */
export function uiWeekdayOptions(value: unknown, language: MetadataLanguage) {
  const pattern = isCanonicalWeekdaysFieldValue(value) ? value : null;
  return uiWeekdayLabels(language).map((label, index) => ({
    index,
    label,
    shortLabel: label.slice(0, 3),
    selected: pattern?.[index] === 'Y',
  }));
}

/** A nullable Field starts with no selected days only on an explicit selection. */
export function uiWeekdayControlInput(
  value: unknown,
  index: number,
): UiEmbeddedControlEvent | undefined {
  const next = toggleWeekday(value ?? 'nnnnnnn', index);
  return next === undefined
    ? undefined
    : { type: 'control-input', control: 'weekdays', value: next, completed: true };
}

/** Shared semantic policy; the native selector owns the seven visible controls. */
export class WeekdaysFieldBehavior extends UiSimpleFieldBehavior {
  readonly type = 'weekdays' as const;
  override readonly editable = true;
  override readonly control = {
    input: 'weekdays',
    semantic: true,
    tools: ['copy', 'revert', 'inspect-ctx', 'clear'],
    icon: 'calendar-week',
  } as const;

  override decodeControl(event: UiEmbeddedControlEvent): unknown | undefined {
    if (event.control !== 'weekdays') return undefined;
    if (event.value === '') return null;
    return isCanonicalWeekdaysFieldValue(event.value) ? event.value : undefined;
  }

  override validate(
    value: unknown,
    required: boolean,
    options: readonly UiFieldOption[],
  ): readonly string[] {
    const issues = [...super.validate(value, required, options)];
    if (value != null && !isCanonicalWeekdaysFieldValue(value)) issues.push('Invalid weekdays');
    return issues;
  }

  override formatText(value: unknown, language: MetadataLanguage): string {
    if (!isCanonicalWeekdaysFieldValue(value)) return super.formatText(value, language);
    return (
      uiWeekdayLabels(language)
        .filter((_name, day) => value[day] === 'Y')
        .join(', ') || resolveMetadataText('@CM.WeekdaysNone', language)
    );
  }

  override copyText(value: unknown, language: MetadataLanguage): string {
    return isCanonicalWeekdaysFieldValue(value) ? value : super.copyText(value, language);
  }

  protected override formatValueHtml(value: unknown, language: MetadataLanguage): string {
    return value == null || value === '' ? '—' : escapeFieldHtml(this.formatText(value, language));
  }
}
