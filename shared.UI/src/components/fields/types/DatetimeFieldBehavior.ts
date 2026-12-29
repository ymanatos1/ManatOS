import {
  isCalendarDate,
  isCanonicalDateTimeFieldValue,
  type MetadataLanguage,
} from '@manatos/shared/modern';
import type { UiEmbeddedControlEvent } from '../../../runtime/component.js';
import { UiSimpleFieldBehavior, escapeFieldHtml, type UiFieldOption } from '../field-types.js';

/** Behavior display skeleton for EJS0's canonical datetime field component.
 * UIS FieldBehavior: Centralizes timestamp formatting/decoding semantics used by List and Entry; native DatetimeField owns the actual control. Never relocate semantic child composition to this policy object. */
export class DatetimeFieldBehavior extends UiSimpleFieldBehavior {
  readonly type = 'datetime' as const;
  override readonly editable = true;
  override readonly control = {
    input: 'text',
    semantic: true,
    tools: ['copy', 'revert', 'inspect-ctx', 'today', 'now', 'clear'],
    icon: 'calendar2-week',
  } as const;
  override decodeControl(event: UiEmbeddedControlEvent): unknown | undefined {
    if (event.control !== this.control.input) return undefined;
    if (event.value === '') return null;
    return typeof event.value === 'string'
      ? (localDatetimeInstant(event.value) ?? event.value)
      : event.value;
  }
  override validate(
    value: unknown,
    required: boolean,
    options: readonly UiFieldOption[],
  ): readonly string[] {
    const issues = [...super.validate(value, required, options)];
    if (value != null && !isCanonicalDateTimeFieldValue(value))
      issues.push('Invalid or ambiguous date/time');
    return issues;
  }
  override toolValue(action: string): unknown | undefined {
    if (action !== 'today' && action !== 'now') return undefined;
    const now = new Date();
    if (action === 'now') return now.toISOString();
    const local = localWallTime(now).slice(0, 10) + 'T00:00';
    return localDatetimeInstant(local) ?? local;
  }
  override formatDisplayText(value: unknown, language: MetadataLanguage): string {
    if (value === null || value === undefined || value === '') return '';
    const date = new Date(String(value));
    return !Number.isNaN(date.getTime())
      ? new Intl.DateTimeFormat(language === 'EL' ? 'el-GR' : 'en-GB', {
          dateStyle: 'medium',
          timeStyle: 'short',
        }).format(date)
      : super.formatDisplayText(value, language);
  }
  protected override formatValueHtml(value: unknown, language: MetadataLanguage): string {
    return escapeFieldHtml(this.formatDisplayText(value, language) || '—');
  }
}

function localWallTime(date: Date): string {
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

/** A local control has no timezone offset. Reject nonexistent and ambiguous
 * wall times rather than silently selecting the wrong instant during DST changes. */
function localDatetimeInstant(value: string): string | null {
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(value) ||
    !isCalendarDate(value)
  )
    return null;
  const wall = Date.parse(value + 'Z');
  if (!Number.isFinite(wall)) return null;
  const offsets = new Set(
    [-36, 0, 36].map((hours) => new Date(wall + hours * 3600000).getTimezoneOffset()),
  );
  const target = new Date(wall).toISOString().slice(0, -1);
  const matches = [...offsets]
    .map((offset) => new Date(wall + offset * 60000))
    .filter((date) => localWallTime(date) === target);
  return matches.length === 1 ? matches[0]!.toISOString() : null;
}

/** Native datetime-local input is a wall time, while CTX2 stores an instant. */
export function uiDatetimeInputValue(value: unknown): string {
  if (isCanonicalDateTimeFieldValue(value)) return localWallTime(new Date(value));
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) ? value : '';
}
