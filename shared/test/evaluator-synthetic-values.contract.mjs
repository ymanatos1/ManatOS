/**
 * Permanent, evaluator-independent scalar oracle for the accepted expression language.
 * These assertions are deliberately based on known JS scalar results, NOT on a
 * second invocation of the evaluator as the expected answer. Neither legacy CTX
 * nor CTX2 is mutated. Seed, case count, and errors are deterministic.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { syntheticScalarRows } from './support/evaluator-oracle-fixtures.mjs';
import {
  compileExpression,
  evaluateExpression,
  evaluateExpressionAsync,
  recordEvalEnvironment,
  ExpressionEvaluationError,
} from '../dist/index.js';

const caller = { source: 'test', purpose: 'permanent synthetic evaluator regression oracle' };
const options = { environment: recordEvalEnvironment };
const sync = (record, expression) =>
  evaluateExpression(expression, record, record, caller, options);
const asyncEval = (record, expression) =>
  evaluateExpressionAsync(
    expression,
    { owner: 'synthetic-record', root: record, scope: record, capabilities: [] },
    caller,
    options,
  );

async function verifyBoth(record, source, expected, label) {
  assert.deepStrictEqual(sync(record, source), expected, `sync: ${source}; ${label}`);
  assert.deepStrictEqual(await asyncEval(record, source), expected, `async: ${source}; ${label}`);
}

test('Evaluator oracle: 750 deterministic records, operators, comparison, logical and conditional sync/async', async (t) => {
  let checks = 0;
  const coverage = {
    flagTrue: 0,
    flagFalse: 0,
    evenB: 0,
    oddB: 0,
    positiveA: 0,
    negativeA: 0,
    zeroA: 0,
    equalAB: 0,
    differentAB: 0,
  };
  const distinctB = new Set();
  for (const { i, record, cases } of syntheticScalarRows()) {
    const { a, b, flag } = record;
    coverage[flag ? 'flagTrue' : 'flagFalse']++;
    coverage[b % 2 ? 'oddB' : 'evenB']++;
    coverage[a > 0 ? 'positiveA' : a < 0 ? 'negativeA' : 'zeroA']++;
    coverage[a === b ? 'equalAB' : 'differentAB']++;
    distinctB.add(b);
    for (const [source, expected] of cases) {
      await verifyBoth(record, source, expected, `case ${i}`);
      checks += 2;
    }
  }
  assert.equal(checks, 750 * 39 * 2, 'every original scalar assertion retained');
  for (const [name, count] of Object.entries(coverage)) {
    assert.ok(
      count >= (name === 'equalAB' || name === 'zeroA' ? 15 : 100),
      `insufficient synthetic ${name} coverage: ${count}`,
    );
  }
  assert.ok(distinctB.size >= 80, `insufficient distinct divisors: ${distinctB.size}`);
  t.diagnostic(
    `${checks} independently expected scalar evaluations (both drivers); coverage=${JSON.stringify(coverage)}`,
  );
});

test('Evaluator oracle: laziness, nullish semantics, valid nested paths, and explicit errors', async (t) => {
  let checks = 0;
  for (const [source, expected] of [
    ['true || missing', true],
    ['false && missing', false],
    ['3 ?? missing', 3],
    ['false ? missing : 12', 12],
    ['true ? 12 : missing', 12],
    ['null ?? 15', 15],
    ['false || true', true],
    ['true && true', true],
  ]) {
    await verifyBoth({}, source, expected, 'lazy branch');
    checks += 2;
  }
  const record = { nested: { amount: 7 }, items: [{ code: 'A' }, { code: 'B' }], zero: 0 };
  for (const [source, expected] of [
    ['nested.amount', 7],
    ['items[0].code', 'A'],
    ['items[1].code', 'B'],
    ['zero ?? nested.amount', 0],
    ['false ? items[7].code : nested.amount', 7],
  ]) {
    await verifyBoth(record, source, expected, 'nested/positional');
    checks += 2;
  }
  for (const [source, message] of [
    ['missing + 1', /Expression variable not found: missing/],
    ['1/0', /Division by zero/],
    ['2%0', /Modulo by zero/],
    ['[1,2] + 4', /requires numeric operands/],
    ['1 ? 3 : 4', /requires a boolean condition/],
    ['5 IN 2', /requires an array on the right-hand side/],
  ]) {
    const expectedError = (error) =>
      error instanceof ExpressionEvaluationError && message.test(error.message);
    assert.throws(() => sync({}, source), expectedError, `sync error: ${source}`);
    await assert.rejects(asyncEval({}, source), expectedError, `async error: ${source}`);
    checks += 2;
  }
  t.diagnostic(`${checks} lazy/paths/errors checks`);
});

test('Evaluator oracle: compiled AST caches by source and evaluation does not mutate record', async () => {
  const original = { a: 4, b: 8, inner: { value: 12 } };
  const before = structuredClone(original);
  const first = compileExpression('a + b');
  const second = compileExpression('a + b');
  assert.equal(first, second);
  assert.notEqual(compileExpression('a - b'), first);
  await verifyBoth(original, 'a + b', 12, 'compiled cache');
  await verifyBoth(original, 'inner.value', 12, 'nested value');
  assert.deepStrictEqual(original, before, 'pure evaluation must not mutate inputs');
});

test('Evaluator oracle: separate root/lexical scope, rooted aliases and index compatibility', async () => {
  const root = { a: 2, outer: { a: 7, nested: { a: 11 } }, arr: [4, 5] };
  const scope = root.outer.nested;
  for (const [source, expected] of [
    ['a', 11],
    ['$.a', 2],
    ['outer.a', 7],
    ['$outer.a', 7],
    ['outer.nested.a', 11],
    ['arr[0]', 4],
    ['arr["0"]', 4],
  ]) {
    assert.deepStrictEqual(
      evaluateExpression(source, root, scope, caller, options),
      expected,
      `sync ${source}`,
    );
    assert.deepStrictEqual(
      await evaluateExpressionAsync(
        source,
        {
          owner: 'synthetic-lexical',
          root,
          scope,
          capabilities: [],
        },
        caller,
        options,
      ),
      expected,
      `async ${source}`,
    );
  }
});
