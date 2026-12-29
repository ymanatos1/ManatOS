import { expect, it } from 'vitest';
import { createUiFieldBehavior } from '../src/components/fields/registry.js';
import {
  toggleWeekday,
  uiWeekdayLabels,
} from '../src/components/fields/types/WeekdaysFieldBehavior.js';
import { timeText, timeFromText } from '../src/components/fields/types/TimeFieldBehavior.js';

it('keeps weekday presentation localized while editing and copying the Monday-first mask', () => {
  const field = createUiFieldBehavior('sys-availabilities', 'weekdays');
  expect(uiWeekdayLabels('EN')[0]).toBe('Monday');
  expect(uiWeekdayLabels('EL')[6]).toBe('Κυριακή');
  expect(toggleWeekday('YYYYYnn', 5)).toBe('YYYYYYn');
  expect(toggleWeekday('YYYYYnn', 0)).toBe('nYYYYnn');
  expect(toggleWeekday(null, 0)).toBeUndefined();
  expect(
    field.decodeControl({ type: 'control-input', control: 'weekdays', value: 'nnnnnnn' }),
  ).toBe('nnnnnnn');
  expect(field.validate('nnnnnnn', true, [])).toEqual([]);
  expect(field.validate('yyyyynn', true, [])).toContain('Invalid weekdays');
  expect(field.formatText('Ynnnnnn', 'EL')).toBe('Δευτέρα');
  expect(field.copyText('YYYYYnn', 'EL')).toBe('YYYYYnn');
});

it('represents valid times as integral minutes and permits only explicitly admitted 24:00', () => {
  const start = createUiFieldBehavior('sys-availabilities', 'startTime');
  const end = createUiFieldBehavior('sys-availabilities', 'endTime');
  const input = (value: string) => ({ type: 'control-input', control: 'time', value }) as const;
  expect(start.decodeControl(input('00:00'))).toBe(0);
  expect(start.validate(0, true, [])).toEqual([]);
  expect(start.decodeControl(input('24:00'))).toBe('24:00');
  expect(start.validate('24:00', true, [])).toContain('Invalid time');
  expect(end.decodeControl(input('24:00'))).toBe(1440);
  expect(end.validate(1440, true, [])).toEqual([]);
  expect(end.decodeControl(input(''))).toBeNull();
  expect(end.copyText(1440, 'EN')).toBe('24:00');
  expect(timeText(480)).toBe('08:00');
  expect(timeFromText('12:99', true)).toBeUndefined();
  expect(timeFromText('24:01', true)).toBeUndefined();
  expect(timeFromText('08:00\n', true)).toBeUndefined();
});
