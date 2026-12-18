import { isCalendarDate, type MetadataLanguage } from '@manatos/shared/modern';

/** Pure local temporal value formatting, shared by existing read-only callers.
 * Absolute time is always shown; elapsed time is only supplemental. */
export function uiLocalTemporalText(
  value: unknown,
  format: 'date' | 'datetime' | 'datetime-elapsed',
  language: MetadataLanguage,
  now: number = Date.now(),
): string {
  if (value === null || value === undefined || value === '') return '—';
  // Business dates are calendar days, not instants. Only datetime values use
  // the browser-local timezone; date-only values are formatted in UTC.
  const calendarDate = format === 'date';
  if (calendarDate && (typeof value !== 'string' || !isCalendarDate(value))) return '—';
  const date = new Date(calendarDate ? `${String(value).slice(0, 10)}T00:00:00Z` : String(value));
  if (!Number.isFinite(date.getTime())) return '—';
  const locale = language === 'EL' ? 'el-GR' : 'en-US';
  const stamp = new Intl.DateTimeFormat(locale, {
    dateStyle: 'short',
    ...(calendarDate ? { timeZone: 'UTC' } : { timeStyle: 'short' as const }),
  }).format(date);
  if (format !== 'datetime-elapsed') return stamp;
  const diff = Math.max(0, now - date.getTime());
  const days = Math.floor(diff / 86400000);
  const elapsed =
    days >= 1
      ? new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' }).format(
          -days,
          'day',
        )
      : new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' }).format(
          -Math.max(1, Math.floor(diff / 3600000)),
          'hour',
        );
  return `${stamp} (${elapsed})`;
}
