/**
 * Availability business semantics, not an additional Field or evaluator
 * function contract. Dates are interpreted in the host's operational calendar.
 * The five cases intentionally exercise the public aggregate predicates.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertValidAvailabilityAggregate,
  availabilityValidityInterval,
  createAvailabilityDatePredicate,
  isAvailableAt,
} from '../dist/modern.js';

const schedule = (changes = {}) => ({
  enabled: true,
  weekdays: 'YYYYYnn',
  startTime: 480,
  endTime: 960,
  validFrom: null,
  validUntil: null,
  ...changes,
});
const instant = (date, time = '00:00:00.000') => Date.parse(`${date}T${time}`);
const localException = (date, from, until, available = false) => ({
  enabled: true,
  available,
  validFrom: new Date(instant(date, from)).toISOString(),
  validUntil: new Date(instant(date, until)).toISOString(),
});
const override = (validFrom, validUntil, available) => ({
  enabled: true,
  available,
  validFrom,
  validUntil,
});
const validationError = { code: 'VALIDATION_ERROR' };

test('normal availability uses Monday-first weekdays, inclusive validity and half-open hours', () => {
  const pattern = schedule({ validFrom: '2027-01-04', validUntil: '2027-01-08' });
  assert.equal(isAvailableAt(null, [], instant('2027-01-04', '08:00:00')), false);
  for (const [date, time, expected] of [
    ['2027-01-01', '10:00:00', false], // Friday, outside validity
    ['2027-01-04', '07:59:59.999', false],
    ['2027-01-04', '08:00:00', true], // Monday, first valid day
    ['2027-01-08', '15:59:59.999', true], // Friday, last valid day
    ['2027-01-08', '16:00:00', false],
    ['2027-01-11', '10:00:00', false], // Monday, outside validity
  ]) {
    assert.equal(isAvailableAt(pattern, [], instant(date, time)), expected, `${date} ${time}`);
  }
  assert.equal(isAvailableAt(schedule(), [], instant('2027-01-09', '10:00:00')), false); // Saturday
});

test('overnight hours belong to their starting weekday, clipped by validity and midnight', () => {
  const overnight = schedule({ weekdays: 'Ynnnnnn', startTime: 1320, endTime: 360 });
  for (const [date, time, expected] of [
    ['2027-01-04', '21:59:59.999', false],
    ['2027-01-04', '22:00:00', true],
    ['2027-01-05', '00:00:00', true],
    ['2027-01-05', '05:59:59.999', true],
    ['2027-01-05', '06:00:00', false],
    ['2027-01-05', '22:00:00', false],
  ]) {
    assert.equal(isAvailableAt(overnight, [], instant(date, time)), expected, `${date} ${time}`);
  }
  assert.equal(
    isAvailableAt({ ...overnight, validUntil: '2027-01-04' }, [], instant('2027-01-05')),
    false,
  );
  const untilMidnight = { ...overnight, endTime: 1440 };
  assert.equal(isAvailableAt(untilMidnight, [], instant('2027-01-04', '23:59:59.999')), true);
  assert.equal(isAvailableAt(untilMidnight, [], instant('2027-01-05')), false);
});

test('exceptions override the normal pattern as instants; contradictory or out-of-period aggregates fail', () => {
  const closed = schedule({ weekdays: 'nnnnnnn' });
  const open = schedule({ weekdays: 'YYYYYYY', startTime: 0, endTime: 1440 });
  // Offsets are deliberately different: the first range is actually 08:00–09:00 UTC.
  const positive = override('2027-01-04T10:00:00+02:00', '2027-01-04T09:00:00Z', true);
  const extended = override('2027-01-04T08:30:00Z', '2027-01-04T09:30:00Z', true);
  const adjacent = override('2027-01-04T09:30:00Z', '2027-01-04T10:00:00Z', false);
  assert.doesNotThrow(() =>
    assertValidAvailabilityAggregate(closed, [positive, extended, adjacent]),
  );
  assert.equal(isAvailableAt(closed, [positive], Date.parse('2027-01-04T07:59:59.999Z')), false);
  assert.equal(isAvailableAt(closed, [positive], Date.parse('2027-01-04T08:00:00Z')), true);
  assert.equal(isAvailableAt(closed, [positive], Date.parse('2027-01-04T09:00:00Z')), false);
  assert.equal(
    isAvailableAt(closed, [positive, extended, adjacent], Date.parse('2027-01-04T09:15:00Z')),
    true,
  );
  assert.equal(
    isAvailableAt(open, [{ ...positive, available: false }], Date.parse('2027-01-04T08:30:00Z')),
    false,
  );

  const contradictory = override('2027-01-04T08:45:00Z', '2027-01-04T09:15:00Z', false);
  assert.throws(
    () => assertValidAvailabilityAggregate(closed, [positive, contradictory]),
    validationError,
  );
  assert.throws(
    () => isAvailableAt(closed, [positive, contradictory], Date.parse('2027-01-04T08:00:00Z')),
    validationError,
  );
  const outsideValidity = localException('2027-01-05', '00:00:00', '01:00:00', true);
  assert.throws(
    () =>
      assertValidAvailabilityAggregate({ ...closed, validUntil: '2027-01-04' }, [outsideValidity]),
    validationError,
  );
  assert.throws(
    () => isAvailableAt(null, [positive], Date.parse('2027-01-04T08:00:00Z')),
    validationError,
  );
});

test('date search finds any real availability, even a millisecond gap, not full-shift coverage', () => {
  const monday = '2027-01-04';
  const dateQuery = createAvailabilityDatePredicate(monday);
  const morning = localException(monday, '08:00:00', '12:00:00');
  const afternoon = localException(monday, '12:00:00', '16:00:00');
  assert.equal(dateQuery(schedule(), []), true);
  assert.equal(dateQuery(schedule(), [morning, afternoon]), false);
  assert.equal(
    dateQuery(schedule(), [morning, localException(monday, '12:00:00.001', '16:00:00')]),
    true,
  );
  assert.equal(dateQuery(null, []), false);

  const saturday = '2027-01-09';
  const weekendQuery = createAvailabilityDatePredicate(saturday);
  assert.equal(weekendQuery(schedule(), []), false);
  assert.equal(
    weekendQuery(schedule(), [localException(saturday, '10:00:00', '10:00:00.001', true)]),
    true,
  );
  const overnight = schedule({ weekdays: 'Ynnnnnn', startTime: 1320, endTime: 360 });
  const tuesdayQuery = createAvailabilityDatePredicate('2027-01-05');
  assert.equal(tuesdayQuery(overnight, []), true);
  assert.equal(tuesdayQuery({ ...overnight, validUntil: monday }, []), false);
});

test('operational calendar respects actual time across 23-hour and 25-hour civil days', () => {
  // Node's test runner isolates this file in its own process. Restore TZ even
  // on failure. This tests the deployment calendar, not a per-record timezone.
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'Europe/Athens';
    const spring = '2027-03-28';
    const autumn = '2027-10-31';
    // In Athens the spring jump skips 03:00–03:59; the autumn fold repeats it.
    const onDay = (date) =>
      schedule({
        weekdays: 'nnnnnnY',
        startTime: 195,
        endTime: 225,
        validFrom: date,
        validUntil: date,
      });
    const springPattern = onDay(spring);
    const autumnPattern = onDay(autumn);
    const springValidity = availabilityValidityInterval(springPattern);
    const autumnValidity = availabilityValidityInterval(autumnPattern);
    assert.equal(springValidity.until - springValidity.from, 23 * 60 * 60 * 1000);
    assert.equal(autumnValidity.until - autumnValidity.from, 25 * 60 * 60 * 1000);

    assert.equal(createAvailabilityDatePredicate(spring)(springPattern, []), false);
    const autumnQuery = createAvailabilityDatePredicate(autumn);
    assert.equal(autumnQuery(autumnPattern, []), true);
    assert.equal(isAvailableAt(autumnPattern, [], Date.parse('2027-10-31T03:20:00+03:00')), true);
    assert.equal(isAvailableAt(autumnPattern, [], Date.parse('2027-10-31T03:20:00+02:00')), true);

    // Blocking one occurrence of the repeated normal hours does not block the other.
    const first = override('2027-10-31T03:15:00+03:00', '2027-10-31T03:45:00+03:00', false);
    const second = override('2027-10-31T03:15:00+02:00', '2027-10-31T03:45:00+02:00', false);
    assert.equal(autumnQuery(autumnPattern, [first]), true);
    assert.equal(autumnQuery(autumnPattern, [first, second]), false);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
