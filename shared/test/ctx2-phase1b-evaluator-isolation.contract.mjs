/** Legacy implicit evaluation is a compatibility facade, never the modern evaluator core. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  evaluateExpression,
  evaluateExpressionAsync,
  evaluateCompiledExpression,
  evaluateCompiledExpressionAsync,
  evaluateExpressionScoped,
  evaluateExpressionAsyncScoped,
  evaluateCompiledExpressionScoped,
  evaluateCompiledExpressionAsyncScoped,
  implicitCtxEvalEnvironment,
  recordEvalEnvironment,
  compileExpression,
} from '../dist/index.js';
import { Ctx2, ctx2EvalEnvironment } from '../dist/context2/index.js';

const caller = { source: 'test', purpose: 'phase 1B compatibility separation' };
const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const variants = [
  ['amount + 3', { amount: 7 }],
  ['field.value', { field: { value: 11 } }],
  ['missing?.value ?? 5', { amount: 3 }],
  ['missing.value', { amount: 3 }],
];
const settled = (fn) => {
  try {
    return { ok: true, result: fn() };
  } catch (e) {
    return { ok: false, name: e.name, message: e.message };
  }
};
const settledAsync = async (fn) => {
  try {
    return { ok: true, result: await fn() };
  } catch (e) {
    return { ok: false, name: e.name, message: e.message };
  }
};

test('legacy facade preserves implicit CTX behavior exactly, including sync and async errors', async () => {
  for (const [expression, scope] of variants) {
    const classic = () => evaluateExpression(expression, scope, scope, caller);
    const explicit = () =>
      evaluateExpression(expression, scope, scope, caller, {
        environment: implicitCtxEvalEnvironment,
      });
    assert.deepEqual(settled(classic), settled(explicit), expression);
    const execution = { owner: 'legacy-oracle', root: scope, scope, capabilities: ['pure'] };
    assert.deepEqual(
      await settledAsync(() => evaluateExpressionAsync(expression, execution, caller)),
      await settledAsync(() =>
        evaluateExpressionAsync(expression, execution, caller, {
          environment: implicitCtxEvalEnvironment,
        }),
      ),
      expression,
    );
  }
});

test('explicit modern evaluator matches compatibility facade on records, compiled AST and errors', async () => {
  for (const [expression, scope] of variants) {
    const options = { environment: recordEvalEnvironment };
    const compiled = compileExpression(expression);
    assert.deepEqual(
      settled(() => evaluateExpressionScoped(expression, scope, scope, caller, options)),
      settled(() => evaluateExpression(expression, scope, scope, caller, options)),
    );
    assert.deepEqual(
      settled(() => evaluateCompiledExpressionScoped(compiled, scope, scope, caller, options)),
      settled(() => evaluateCompiledExpression(compiled, scope, scope, caller, options)),
    );
    const execution = { owner: 'record', root: scope, scope, capabilities: ['pure'] };
    assert.deepEqual(
      await settledAsync(() =>
        evaluateExpressionAsyncScoped(expression, execution, caller, options),
      ),
      await settledAsync(() => evaluateExpressionAsync(expression, execution, caller, options)),
    );
    assert.deepEqual(
      await settledAsync(() =>
        evaluateCompiledExpressionAsyncScoped(compiled, execution, caller, options),
      ),
      await settledAsync(() =>
        evaluateCompiledExpressionAsync(compiled, execution, caller, options),
      ),
    );
  }
});

test('explicit core refuses missing environment even for literal expression', async () => {
  const scope = { amount: 7 };
  assert.throws(
    () => evaluateExpressionScoped('1', scope, scope, caller, {}),
    /explicit evaluation environment/i,
  );
  const execution = { owner: 'test', root: scope, scope, capabilities: ['pure'] };
  await assert.rejects(
    evaluateExpressionAsyncScoped('1', execution, caller, {}),
    /explicit evaluation environment/i,
  );
});

test('explicit core evaluates actual CTX2-owned values and stays independent of legacy CTX code', async () => {
  const root = new Ctx2().getRoot();
  root.addChild('answer', 42);
  assert.equal(
    evaluateExpressionScoped('answer', root, root, caller, { environment: ctx2EvalEnvironment }),
    42,
  );
  assert.equal(
    await evaluateExpressionAsyncScoped(
      'answer',
      { owner: 'native', root, scope: root, capabilities: ['pure'] },
      caller,
      { environment: ctx2EvalEnvironment },
    ),
    42,
  );
  const source = readFileSync(join(rootDir, 'shared/src/expressions/evaluator-core.ts'), 'utf8');
  assert.doesNotMatch(
    source,
    /implicitCtxEvalEnvironment|ctx-eval-environment|context-tree-runtime/,
  );
  const compatibility = readFileSync(join(rootDir, 'shared/src/expressions/evaluator.ts'), 'utf8');
  assert.match(compatibility, /implicitCtxEvalEnvironment/);
});

test('explicit core preserves diagnostic error semantics and sink attribution', () => {
  const root = { value: 5 };
  const old = [],
    modern = [];
  const oldResult = settled(() =>
    evaluateExpression(
      'missing.property',
      root,
      root,
      { ...caller, targetPath: 'ctx.test.output' },
      { environment: recordEvalEnvironment, diagnosticSink: (d) => old.push(d) },
    ),
  );
  const modernResult = settled(() =>
    evaluateExpressionScoped(
      'missing.property',
      root,
      root,
      { ...caller, targetPath: 'ctx.test.output' },
      { environment: recordEvalEnvironment, diagnosticSink: (d) => modern.push(d) },
    ),
  );
  assert.deepEqual(modernResult, oldResult);
  const normalized = (ds) =>
    ds.map((event) => {
      const rest = { ...event };
      delete rest.timestamp;
      delete rest.correlationId;
      return rest;
    });
  assert.equal(old.length, 1);
  assert.deepEqual(normalized(modern), normalized(old));
});
