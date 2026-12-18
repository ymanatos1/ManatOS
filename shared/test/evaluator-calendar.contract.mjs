/**
 * Permanent calendar function contract: independently known Gregorian cases,
 * malformed-input rejection, civil-date semantics and sync/async parity.
 * Run in multiple TZ environments; time-of-day/offset never shifts the written day.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateExpression,
  evaluateExpressionAsync,
  recordEvalEnvironment,
  ExpressionParseError,
} from '../dist/index.js';

const caller = { source: 'test', purpose: 'calendar validation and representation regression' };
const options = { environment: recordEvalEnvironment };
const sync = (source, record) => evaluateExpression(source, record, record, caller, options);
const asyncEval = (source, record) =>
  evaluateExpressionAsync(
    source,
    {
      owner: 'calendar-validation-test',
      root: record,
      scope: record,
      capabilities: [],
    },
    caller,
    options,
  );

async function verifyBoth(source, record, expected, label) {
  const before = structuredClone(record);
  assert.deepStrictEqual(sync(source, record), expected, `sync ${label}`);
  assert.deepStrictEqual(await asyncEval(source, record), expected, `async ${label}`);
  assert.deepStrictEqual(
    record,
    before,
    `calendar functions cannot modify their arguments: ${label}`,
  );
}

const zero = { years: 0, months: 0, days: 0 };
const day = { years: 0, months: 0, days: 1 };
const month = { years: 0, months: 1, days: 0 };
const year = { years: 1, months: 0, days: 0 };

// Case expectations are explicit values, not obtained by calling the evaluator.
const addCases = [
  ['2024-01-31', month, '2024-02-29'],
  ['2023-01-31', month, '2023-02-28'],
  ['1900-01-31', month, '1900-02-28'],
  ['2000-01-31', month, '2000-02-29'],
  ['2024-02-29', year, '2025-02-28'],
  ['2000-02-29', year, '2001-02-28'],
  ['2024-01-31', { years: 0, months: 1, days: 1 }, '2024-03-01'],
  ['2023-12-31', day, '2024-01-01'],
  ['2000-02-29', day, '2000-03-01'],
  ['0001-01-01', zero, '0001-01-01'],
  ['0004-02-28', day, '0004-02-29'],
  ['0099-12-31', day, '0100-01-01'],
  ['0100-01-01', zero, '0100-01-01'],
  ['0400-02-29', day, '0400-03-01'],
  ['9999-12-31', zero, '9999-12-31'],
  ['9999-12-30', day, '9999-12-31'],
  ['9999-12-31', day, null],
  ['9999-12-31', month, null],
  ['9999-12-31', year, null],
  ['9999-01-31', { months: 11 }, '9999-12-31'],
  ['2024-02-31', zero, null],
  ['2023-02-29', zero, null],
  ['1900-02-29', zero, null],
  ['2024-13-01', zero, null],
  ['2024-00-01', zero, null],
  ['2024-01-00', zero, null],
  ['2024-04-31', zero, null],
  ['0000-01-01', zero, null],
  ['2024-01-01T', zero, null],
  ['2024-01-01Tgibberish', zero, null],
  ['2024-01-01T25:99', zero, null],
  ['2024-01-01T12:60', zero, null],
  ['2024-01-01T12:30:60', zero, null],
  ['2024-01-01T12:30:00.1234567890', zero, null],
  ['2024-01-01T12:30+99:00', zero, null],
  ['2024-01-01T12:30+02:60', zero, null],
  ['2024-01-01T12:30:00+', zero, null],
  ['2024-01-01T12:30:00+02', zero, null],
  ['2024-01-01T12:30+14:00junk', zero, null],
  ['2024-01-01 ', zero, null],
  ['2024-1-01', zero, null],
  ['2024-01-01Z', zero, null],
  ['2024-01-01T00:00', zero, '2024-01-01'],
  ['2024-01-01T23:59', day, '2024-01-02'],
  ['2024-01-01T23:59:59.123Z', day, '2024-01-02'],
  ['2024-01-01T23:59:59.123456789+02:30', day, '2024-01-02'],
  ['2024-01-01T23:59-14:00', zero, '2024-01-01'],
  ['2024-01-01', { years: 9999 }, null],
  ['2024-01-01', { years: 1e20 }, null],
  ['2024-01-01', { months: 1e20 }, null],
  ['2024-01-01', { days: 1e20 }, null],
  ['2024-01-01', null, null],
  ['2024-01-01', [], null],
  ['2024-01-01', { days: -1 }, '2024-01-01'], // retain existing nonnegative-part normalization
];

const betweenCases = [
  ['2024-01-31', '2024-02-29', { years: 0, months: 1, days: 0 }],
  ['2024-01-31', '2024-03-02', { years: 0, months: 1, days: 2 }],
  ['2024-02-29', '2025-02-28', { years: 1, months: 0, days: 0 }],
  ['2023-02-28', '2024-02-29', { years: 1, months: 0, days: 1 }],
  ['0001-01-01', '0100-01-01', { years: 99, months: 0, days: 0 }],
  ['0099-12-31', '0100-01-01', { years: 0, months: 0, days: 1 }],
  ['0004-02-28', '0004-02-29', { years: 0, months: 0, days: 1 }],
  ['1900-02-28', '1900-03-01', { years: 0, months: 0, days: 1 }],
  ['2000-02-28', '2000-03-01', { years: 0, months: 0, days: 2 }],
  ['2024-01-01', '2024-01-01', { years: 0, months: 0, days: 0 }],
  ['9999-12-30', '9999-12-31', { years: 0, months: 0, days: 1 }],
  ['2024-01-31', '2024-01-30', null],
  ['2024-02-31', '2024-03-02', null],
  ['2024-03-02', '2024-02-31', null],
  ['2024-01-01Tgibberish', '2024-01-02', null],
  ['2024-01-01', '2024-01-02T25:00', null],
  ['2024-01-01T23:59+14:00', '2024-01-01T00:00Z', { years: 0, months: 0, days: 0 }],
  ['0000-01-01', '0001-01-01', null],
  ['9999-12-31', '10000-01-01', null],
];

test('calendar: adding durations validates Gregorian dates and preserves four-digit years', async (t) => {
  for (const [start, duration, expected] of addCases) {
    await verifyBoth(
      'CalendarAddDuration(start, duration)',
      { start, duration },
      expected,
      `add ${start} ${JSON.stringify(duration)}`,
    );
  }
  t.diagnostic(`${addCases.length * 2} independently expected add results, both drivers`);
});

test('calendar: duration between checks both dates, clamping, historical years, and ordering', async (t) => {
  for (const [start, end, expected] of betweenCases) {
    await verifyBoth(
      'CalendarDurationBetween(start, end)',
      { start, end },
      expected,
      `between ${start} .. ${end}`,
    );
  }
  t.diagnostic(`${betweenCases.length * 2} independently expected between results, both drivers`);
});

test('calendar: arity/type parser contracts and unchanged source records', async () => {
  const record = { start: '2024-01-01', end: '2024-02-01', duration: month };
  for (const source of [
    'CalendarAddDuration(start)',
    'CalendarAddDuration(42, duration)',
    'CalendarDurationBetween(start)',
    'CalendarDurationBetween(start, 42)',
  ]) {
    assert.throws(() => sync(source, record), ExpressionParseError, `sync ${source}`);
    await assert.rejects(asyncEval(source, record), ExpressionParseError, `async ${source}`);
  }
});

test('calendar: independently known 400-year Gregorian leap cycle at early, middle, and upper years', async (t) => {
  let validLeap = 0;
  let rejectedNonLeap = 0;
  for (const firstYear of [1, 1601, 9600]) {
    for (let year = firstYear; year < firstYear + 400 && year <= 9999; year++) {
      const yyyy = String(year).padStart(4, '0');
      const isLeap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      const feb29 = `${yyyy}-02-29`;
      await verifyBoth(
        'CalendarAddDuration(start, duration)',
        { start: feb29, duration: zero },
        isLeap ? feb29 : null,
        `Gregorian ${year} leap=${isLeap}`,
      );
      await verifyBoth(
        'CalendarDurationBetween(start, end)',
        {
          start: `${yyyy}-02-28`,
          end: `${yyyy}-03-01`,
        },
        { years: 0, months: 0, days: isLeap ? 2 : 1 },
        `Gregorian February ${year}`,
      );
      if (isLeap) validLeap++;
      else rejectedNonLeap++;
    }
  }
  assert.equal(validLeap + rejectedNonLeap, 1200);
  assert.ok(validLeap > 250 && rejectedNonLeap > 800);
  t.diagnostic(
    `${validLeap} leap and ${rejectedNonLeap} common-year cases, each tested across both functions and both drivers`,
  );
});
