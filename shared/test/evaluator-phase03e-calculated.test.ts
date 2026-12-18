import { describe, expect, it } from 'vitest';
import {
  compileExpression,
  evaluateCompiledExpression,
  evaluateCompiledExpressionAsync,
  evaluateExpression,
  evaluateExpressionAsync,
  ExpressionEvaluationError,
  ExpressionParseError,
  recordEvalEnvironment,
  type ExpressionDiagnostic,
  type EvalValueDescription,
} from '../src/index.js';
import { CalculatedExecution } from '../src/expressions/calculated-execution.js';

const caller = { source: 'test' as const, purpose: '03E calculation lifecycle' };
const options = { environment: recordEvalEnvironment };
const execution = (root: unknown, scope: unknown) => ({
  owner: '03e-synthetic',
  root,
  scope,
  capabilities: [] as const,
});

describe('Phase 03E — one calculation lifecycle, two evaluation drivers', () => {
  it('memoizes an explicitly undefined result within one evaluation, never across calls', async () => {
    let reads = 0;
    const fields = {
      calculated: { value: null, expression: 'source' },
      get source() {
        reads++;
        return undefined;
      },
    };
    const root = { fields };
    const compiled = compileExpression('[calculated, calculated]');
    const once = compileExpression('[calculated]');
    const ast = JSON.stringify(compiled.ast);
    // Diagnostic path discovery no longer executes accessors. Compare one
    // calculation with two references to prove that memoization prevents a
    // second expression read without freezing unrelated evaluation details.
    reads = 0;
    expect(evaluateCompiledExpression(once, root, fields, caller, options)).toEqual([undefined]);
    const syncBaseline = reads;
    reads = 0;
    expect(evaluateCompiledExpression(compiled, root, fields, caller, options)).toEqual([
      undefined,
      undefined,
    ]);
    expect(reads).toBe(syncBaseline);
    reads = 0;
    expect(
      await evaluateCompiledExpressionAsync(once, execution(root, fields), caller, options),
    ).toEqual([undefined]);
    const asyncBaseline = reads;
    reads = 0;
    expect(
      await evaluateCompiledExpressionAsync(compiled, execution(root, fields), caller, options),
    ).toEqual([undefined, undefined]);
    expect(reads).toBe(asyncBaseline);
    reads = 0;
    expect(evaluateCompiledExpression(compiled, root, fields, caller, options)).toEqual([
      undefined,
      undefined,
    ]);
    expect(reads).toBe(syncBaseline);
    expect(JSON.stringify(compiled.ast)).toBe(ast);
  });

  it('never shares memo or active identity across distinct fields with identical expressions', async () => {
    const root = {
      left: { factor: 2, result: { expression: 'factor + 1', value: null } },
      right: { factor: 7, result: { expression: 'factor + 1', value: null } },
    };
    const expression = 'left.result + right.result';
    expect(evaluateExpression(expression, root, root, caller, options)).toBe(11);
    expect(await evaluateExpressionAsync(expression, execution(root, root), caller, options)).toBe(
      11,
    );
    root.left.factor = 10;
    expect(evaluateExpression(expression, root, root, caller, options)).toBe(19);
    expect(await evaluateExpressionAsync(expression, execution(root, root), caller, options)).toBe(
      19,
    );
  });

  it('uses the original Field live fallback for a cycle and refreshes it next evaluation', async () => {
    let current = 4;
    const a = {
      expression: 'b + 1',
      get value() {
        return current;
      },
    };
    const root = { fields: { a, b: { expression: 'a + 1', value: null } } };
    const compiled = compileExpression('a');
    const before = JSON.stringify(compiled.ast);
    expect(evaluateCompiledExpression(compiled, root, root.fields, caller, options)).toBe(6);
    expect(
      await evaluateCompiledExpressionAsync(
        compiled,
        execution(root, root.fields),
        caller,
        options,
      ),
    ).toBe(6);
    current = 13;
    expect(evaluateCompiledExpression(compiled, root, root.fields, caller, options)).toBe(15);
    expect(
      await evaluateCompiledExpressionAsync(
        compiled,
        execution(root, root.fields),
        caller,
        options,
      ),
    ).toBe(15);
    expect(JSON.stringify(compiled.ast)).toBe(before);
  });

  it('preserves the deepest expression and full nested diagnostic chain in both drivers', async () => {
    const root = {
      fields: {
        a: { expression: 'b + 1', value: null },
        b: { expression: 'missing + 1', value: null },
      },
    };
    const targeted = { ...caller, targetPath: 'ctx.fields.a' };
    for (const asynchronous of [false, true]) {
      const diagnostics: ExpressionDiagnostic[] = [];
      let caught: unknown;
      try {
        if (asynchronous) {
          await evaluateExpressionAsync('a', execution(root, root.fields), targeted, {
            ...options,
            diagnosticSink: (diagnostic) => diagnostics.push(diagnostic),
          });
        } else {
          evaluateExpression('a', root, root.fields, targeted, {
            ...options,
            diagnosticSink: (diagnostic) => diagnostics.push(diagnostic),
          });
        }
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ExpressionEvaluationError);
      const failure = caught as ExpressionEvaluationError;
      expect(failure.expression).toBe('missing + 1');
      expect(failure.variablePath).toBe('missing');
      expect(failure.evaluationChain).toEqual(['ctx.fields.a', 'ctx.fields.b']);
      expect(diagnostics.find((d) => d.phase === 'evaluate')?.evaluationChain).toEqual([
        'ctx.fields.a',
        'ctx.fields.b',
      ]);
    }
    root.fields.b.expression = '2';
    expect(evaluateExpression('a', root, root.fields, targeted, options)).toBe(3);
    expect(
      await evaluateExpressionAsync('a', execution(root, root.fields), targeted, options),
    ).toBe(3);
  });

  it('keeps parsed-expression errors from poisoning active recursion state', () => {
    const identity = {};
    const root = { fields: { a: identity } };
    const lifecycle = new CalculatedExecution(root, undefined);
    const broken: Extract<EvalValueDescription, { kind: 'calculated' }> = {
      kind: 'calculated',
      identity,
      expression: '1 + )',
      scope: root.fields,
      hasMaterializedValue: false,
      fallback: () => 999,
    };
    expect(() => lifecycle.begin(broken, root.fields, [])).toThrow();
    const fixed = { ...broken, expression: '1 + 2' };
    const step = lifecycle.begin(fixed, root.fields, []);
    expect(step.kind).toBe('evaluate');
    if (step.kind !== 'evaluate')
      throw new Error('Active state incorrectly retained after parse failure');
    lifecycle.succeed(step, 3);
    lifecycle.release(step);
    expect(lifecycle.begin(fixed, root.fields, [])).toEqual({ kind: 'value', value: 3 });
  });

  it('releases active identity after calculation failure and preserves undefined memo entries', () => {
    const identity = {};
    const root = { identity };
    const lifecycle = new CalculatedExecution(root, undefined);
    let anchor = 5;
    const description: Extract<EvalValueDescription, { kind: 'calculated' }> = {
      kind: 'calculated',
      identity,
      expression: '1 + 2',
      scope: root,
      hasMaterializedValue: true,
      fallback: () => anchor,
    };
    const first = lifecycle.begin(description, root, []);
    expect(first.kind).toBe('evaluate');
    if (first.kind !== 'evaluate') throw new Error('Expected fresh calculation');
    expect(lifecycle.begin(description, root, [])).toEqual({ kind: 'value', value: 5 });
    anchor = 12;
    expect(lifecycle.begin(description, root, [])).toEqual({ kind: 'value', value: 12 });
    try {
      lifecycle.fail(
        first,
        new ExpressionEvaluationError('synthetic failure', 'inner', 'inner.value'),
      );
    } catch (error) {
      expect(error).toBeInstanceOf(ExpressionEvaluationError);
      expect((error as ExpressionEvaluationError).evaluationChain).toEqual(['ctx.identity']);
    } finally {
      lifecycle.release(first);
    }
    const retry = lifecycle.begin(description, root, []);
    expect(retry.kind).toBe('evaluate');
    if (retry.kind !== 'evaluate') throw new Error('Failure left Field active');
    lifecycle.succeed(retry, undefined);
    lifecycle.release(retry);
    expect(lifecycle.begin(description, root, [])).toEqual({ kind: 'value', value: undefined });
  });

  it('reuses one compiled AST concurrently without leaking async calculations across roots', async () => {
    const compiled = compileExpression('subtotal + multiplier');
    const before = JSON.stringify(compiled.ast);
    const make = (seed: number) => ({
      fields: {
        seed,
        subtotal: { expression: 'seed * 2', value: null },
        multiplier: 3,
      },
    });
    const roots = Array.from({ length: 16 }, (_, i) => make(i + 1));
    const results = await Promise.all(
      roots.map((root) =>
        evaluateCompiledExpressionAsync(compiled, execution(root, root.fields), caller, options),
      ),
    );
    expect(results).toEqual(roots.map((root) => root.fields.seed * 2 + 3));
    expect(JSON.stringify(compiled.ast)).toBe(before);
  });

  it('does not turn unreachable async capability functions into eager dependencies', async () => {
    const root = {
      fields: {
        condition: false,
        subtotal: {
          expression: "condition ? TraverseEntity('x', 'y', 'z', 'id') : 9",
          value: null,
        },
      },
    };
    expect(
      await evaluateExpressionAsync('subtotal', execution(root, root.fields), caller, options),
    ).toBe(9);
    root.fields.condition = true;
    await expect(
      evaluateExpressionAsync('subtotal', execution(root, root.fields), caller, options),
    ).rejects.toThrow();
  });

  it('keeps parse errors on calculated formulas distinct from expression-evaluation errors', async () => {
    const root = { fields: { bad: { expression: '2 + )', value: null } } };
    expect(() => evaluateExpression('bad', root, root.fields, caller, options)).toThrow();
    let caught: unknown;
    try {
      await evaluateExpressionAsync('bad', execution(root, root.fields), caller, options);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ExpressionParseError);
  });
});
