/**
 * Permanent execution contract for every registered evaluator function.
 * Expected results are explicit, not derived by running another evaluator.
 * Invalid calendar dates are a KNOWN PRE-EXISTING DEFECT, to be fixed separately.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateExpression,
  evaluateExpressionAsync,
  recordEvalEnvironment,
  expressionFunctions,
  normalizeMetadataFieldValues,
  ExpressionEvaluationError,
  ExpressionParseError,
} from '../dist/index.js';

const caller = { source: 'test', purpose: 'permanent synthetic function oracle' };
const localInstant = new Date('2024-03-15T12:34:30.500Z');
const deep = { id: 'deep' };
const middle = { id: 'middle', level: deep };
const top = { id: 'top', level: middle };
const root = {
  rows: [
    { id: 'A', amount: 1 },
    { id: 'B', amount: 2 },
  ],
  entries: { A: { id: 'A', parent: null }, B: { id: 'B', parent: 'A' } },
  duration: { years: 0, months: 1, days: 0 },
  instant: localInstant.getTime(),
  ui: { level: top },
};
const frozenNow = new Date('2024-03-15T12:00:00Z');
const options = { environment: recordEvalEnvironment, now: () => frozenNow };
const localDay =
  [
    String(frozenNow.getFullYear()).padStart(4, '0'),
    String(frozenNow.getMonth() + 1).padStart(2, '0'),
    String(frozenNow.getDate()).padStart(2, '0'),
  ].join('-') + 'T00:00';
const sync = (source) => evaluateExpression(source, root, root, caller, options);
const asyncEval = (source, additional = {}) =>
  evaluateExpressionAsync(
    source,
    {
      owner: 'permanent-function-oracle',
      root,
      scope: root,
      capabilities: ['ctx', 'clock'],
      ...additional,
    },
    caller,
    options,
  );

const standardCases = [
  ['EmailAddress', "EmailAddress('  USER@Example.com  ')", 'user@example.com'],
  ['EmailAddress', "EmailAddress('  ')", null],
  ['TelephoneNbr', "TelephoneNbr('+30 694 438 6714')", '+306944386714'],
  ['TelephoneNbr', "TelephoneNbr('+30','6944386714')", '+306944386714'],
  ['Capitalize', "Capitalize('yiannis')", 'Yiannis'],
  ['Capitalize', "Capitalize('mCdonald')", 'MCdonald'],
  ['StrCharAt', "StrCharAt('YYYYYnn', 5)", 'n'],
  ['Concatenate', "Concatenate(['Ada', 'Lovelace'], ' ')", 'Ada Lovelace'],
  ['SqRoot', 'SqRoot(81)', 9],
  ['FirstCtx', "FirstCtx(rows,'id')", 'A'],
  ['FindCtx', "FindCtx(rows,'id','B','amount')", 2],
  ['TraverseCtx', "TraverseCtx('B',entries,'parent','id')", 'A'],
  ['CurrentUiLevel', 'CurrentUiLevel()', deep],
  ['TraverseUiLevels', 'TraverseUiLevels()', [top, middle, deep]],
  ['CurrentDay', 'CurrentDay()', localDay],
  ['GetTime', 'GetTime()', frozenNow.getTime()],
  ['StrFormat', "StrFormat('{0} / {1}', 'A', 2)", 'A / 2'],
  ['CalendarDateInRange', "CalendarDateInRange('2027-01-04', null, '2027-01-04')", true],
  ['CalendarWeekday', "CalendarWeekday('2027-01-04')", 0],
  ['DateTimeToEpoch', "DateTimeToEpoch('1970-01-01T02:00:00+02:00')", 0],
  [
    'DateTimeLocalDate',
    'DateTimeLocalDate(instant)',
    [
      localInstant.getFullYear(),
      String(localInstant.getMonth() + 1).padStart(2, '0'),
      String(localInstant.getDate()).padStart(2, '0'),
    ].join('-'),
  ],
  [
    'DateTimeLocalMinute',
    'DateTimeLocalMinute(instant)',
    localInstant.getHours() * 60 + localInstant.getMinutes() + 30.5 / 60,
  ],
  ['CalendarAddDuration', "CalendarAddDuration('2024-01-31',duration)", '2024-02-29'],
  [
    'CalendarDurationBetween',
    "CalendarDurationBetween('2024-01-31','2024-02-29')",
    { years: 0, months: 1, days: 0 },
  ],
];

test('Evaluator function oracle: every registered function has deterministic real execution coverage', async (t) => {
  const covered = new Set();
  for (const [name, source, expected] of standardCases) {
    assert.deepStrictEqual(sync(source), expected, `sync ${source}`);
    assert.deepStrictEqual(await asyncEval(source), expected, `async ${source}`);
    covered.add(name);
  }
  // EntityResolver functions are async-only and require explicit permission.
  const records = { A: { id: 'A', parent: null }, B: { id: 'B', parent: 'A' } };
  const resolverExecution = {
    capabilities: ['entityResolver'],
    entityResolver: {
      async getById(key, id) {
        assert.equal(key, 'items');
        return records[id] ?? null;
      },
    },
  };
  const resolverCases = [
    ['TraverseEntity', "TraverseEntity('B','items','parent','id')", 'A'],
    ['ReadEntityField', "ReadEntityField('B','items','parent')", 'A'],
  ];
  for (const [name, source, expected] of resolverCases) {
    assert.deepStrictEqual(await asyncEval(source, resolverExecution), expected, `async ${source}`);
    covered.add(name);
  }
  assert.deepStrictEqual(
    [...covered].sort(),
    Object.keys(expressionFunctions).sort(),
    'every registered function must have at least one explicit synthetic call',
  );
  t.diagnostic(
    `${standardCases.length * 2 + resolverCases.length} deterministic function results covering ${covered.size} functions`,
  );
});

test('Evaluator function oracle: explicit argument, format, and capability failures', async () => {
  for (const [source, errorType, message] of [
    ["EmailAddress('bad')", ExpressionEvaluationError, /valid email address/],
    ["TelephoneNbr('bad')", ExpressionEvaluationError, /international number/],
    ['EmailAddress(1,2)', ExpressionParseError, /expects.*received 2 argument/],
    ['SqRoot("bad")', ExpressionParseError, /argument 1 must be number/],
    ['TelephoneNbr(1,2,3)', ExpressionParseError, /expects.*received 3 argument/],
  ])
    assert.throws(
      () => sync(source),
      (error) => error instanceof errorType && message.test(error.message),
      `sync rejects ${source}`,
    );
  for (const [source, errorType] of [
    ["EmailAddress('bad')", ExpressionEvaluationError],
    ["TelephoneNbr('bad')", ExpressionEvaluationError],
    ['SqRoot("bad")', ExpressionParseError],
  ]) {
    await assert.rejects(asyncEval(source), errorType, `async rejects ${source}`);
  }
  await assert.rejects(
    asyncEval("TraverseEntity('B','items','parent','id')", { capabilities: [] }),
    /requires capability/i,
  );
});

test('Evaluator function oracle: pure calls do not mutate their arguments', async () => {
  const before = structuredClone(root);
  assert.equal(sync("FindCtx(rows,'id','A','amount')"), 1);
  assert.deepStrictEqual(
    await asyncEval("CalendarAddDuration('2024-01-31',duration)"),
    '2024-02-29',
  );
  assert.deepStrictEqual(root, before);
});

test('TelephoneNbr accepts Greek national and explicit international input, not malformed text', async () => {
  for (const [source, expected] of [
    ["TelephoneNbr('694 800 6566')", '+306948006566'],
    ["TelephoneNbr('2101234567')", '+302101234567'],
    ["TelephoneNbr('0030 (694) 800-6566')", '+306948006566'],
    ["TelephoneNbr('+44 7700 900123')", '+447700900123'],
    ["TelephoneNbr('0044', '7700 900123')", '+447700900123'],
    ["TelephoneNbr(' ')", null],
  ]) {
    assert.equal(sync(source), expected);
    assert.equal(await asyncEval(source), expected);
  }
  for (const source of [
    "TelephoneNbr('+30abc6948006566')",
    "TelephoneNbr('+30+6948006566')",
    "TelephoneNbr('+30 (694 8006566')",
    "TelephoneNbr('694800')",
    "TelephoneNbr('+30', '+6948006566')",
    "TelephoneNbr('+012345')",
  ]) {
    assert.throws(() => sync(source), ExpressionEvaluationError);
    await assert.rejects(asyncEval(source), ExpressionEvaluationError);
  }
});

test('Telephone Field metadata uses canonical normalization and safe Field-specific errors', () => {
  const metadata = { fieldDefinition: { contact: { key: 'contact', type: 'telephone' } } };
  assert.deepEqual(normalizeMetadataFieldValues(metadata, { contact: '6948006566' }), {
    contact: '+306948006566',
  });
  assert.throws(
    () => normalizeMetadataFieldValues(metadata, { contact: '+30invalid6948006566' }),
    /Invalid normalization for Field 'contact'/,
  );
});
