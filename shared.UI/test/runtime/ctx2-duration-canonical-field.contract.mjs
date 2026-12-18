import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DurationFieldBehavior,
  uiDurationFromParts,
  uiDurationParts,
} from '../../dist/components/fields/types/DurationFieldBehavior.js';
import { DateFieldBehavior } from '../../dist/components/fields/types/DateFieldBehavior.js';
import { uiLocalTemporalText } from '../../dist/components/fields/temporal-display.js';

const duration = new DurationFieldBehavior();
const event = (value, control = 'duration') => ({ type: 'control-input', control, value });

test('canonical Duration object displays the three calendar units and validates', () => {
  const value = { years: 0, months: 3, days: 0 };
  assert.deepEqual(uiDurationParts(value), { years: '0', months: '3', days: '0' });
  assert.deepEqual(duration.validate(value, false, []), []);
  assert.equal(duration.formatText(value, 'EN'), '0 years, 3 months, 0 days');
  assert.equal(duration.formatText(value, 'EL'), '0 έτη, 3 μήνες, 0 ημέρες');
  assert.equal(duration.formatHtml(value, 'EN'), '0 years, 3 months, 0 days');
  assert.deepEqual(uiDurationParts(null), { years: '', months: '', days: '' });
  assert.deepEqual(duration.toolValue('duration-zero'), { years: 0, months: 0, days: 0 });
  assert.ok(
    duration.validate({ years: 0, months: -1, days: 0 }, false, []).includes('Invalid duration'),
  );
});

test('Duration native control facts decode through its own behavior into structured CTX Field data', () => {
  const wire = uiDurationFromParts({ years: '0', months: '03', days: '0' });
  assert.equal(wire, 'P0Y3M0D');
  assert.deepEqual(duration.decodeControl(event(wire)), { years: 0, months: 3, days: 0 });
  assert.equal(duration.decodeControl(event('')), null);
  assert.equal(uiDurationFromParts({ years: '', months: '', days: '' }), null);
  assert.equal(duration.decodeControl(event('P0Y3M0D', 'number')), undefined);
  assert.equal(duration.decodeControl(event('P9007199254740992Y0M0D')), undefined);
  assert.equal(uiDurationFromParts({ years: '-1', months: '3', days: '0' }), undefined);
});

test('Date tool and read-only calendar presentation do not shift the business day', () => {
  const behavior = new DateFieldBehavior();
  assert.equal(behavior.decodeControl(event('2026-01-01', 'text')), '2026-01-01');
  assert.equal(behavior.decodeControl(event('', 'text')), null);
  assert.match(behavior.toolValue('today'), /^\d{4}-\d{2}-\d{2}$/);
  const expected = new Intl.DateTimeFormat('en-US', {
    dateStyle: 'short',
    timeZone: 'UTC',
  }).format(new Date('2026-01-01T00:00:00Z'));
  assert.equal(uiLocalTemporalText('2026-01-01', 'date', 'EN'), expected);
  assert.equal(uiLocalTemporalText('2026-01-01T23:45:00-05:00', 'date', 'EN'), expected);
});
