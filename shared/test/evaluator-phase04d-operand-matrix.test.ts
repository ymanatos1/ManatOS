import { describe, expect, it } from 'vitest';
import {
  compileExpression,
  ContextTreeRuntime,
  CtxEvalEnvironment,
  evaluateCompiledExpression,
  evaluateCompiledExpressionAsync,
  recordEvalEnvironment,
  type EvaluatedSemanticOperand,
  type IEvalEnvironment,
  type OperandPreparationRequest,
} from '../src/index.js';
import { validateOperandPreparationResult } from '../src/expressions/operand-preparation-runtime.js';

/**
 * Phase 04D: independent, artificial-data acceptance of 04C operand grouping.
 * A list of independently evaluated operands is NEVER the same thing as ONE
 * operand whose value happens to be an array (possibly containing arrays).
 * Current core execution authorizes binary equality, including each reached
 * IN candidate; arbitrary n-ary operators and recursively resolved collection
 * values are deliberately NOT implemented by this contract.
 */
const caller = { source: 'test' as const, purpose: '04D operand-grouping / Enum IN acceptance' };
const runContext = (root: unknown, scope: unknown) => ({
  owner: 'phase04d-synthetic',
  root,
  scope,
  capabilities: [] as const,
});

function ctxFixture() {
  const scope = {
    needle: 1,
    status: 'Active',
    other: 'Active',
    late: 9,
    ordinary: 'Active',
    candidateArray: ['Active', 1] as unknown[],
    nested: [[1], 1] as unknown[],
  };
  const root = {
    enums: {
      Status: {
        values: {
          first: { name: 'Active', value: 1 },
          second: { name: 'Paused', value: 2 },
        },
      },
      Other: { values: { other: { name: 'Active', value: 7 } } },
    },
    data: { scope },
  };
  const ctx = new ContextTreeRuntime(root);
  ctx.registerDeclaredType('ctx.data.scope.status', 'enum.Status');
  ctx.registerDeclaredType('ctx.data.scope.other', 'enum.Other');
  ctx.registerDeclaredType('ctx.data.scope.late', 'enum.Other');
  const evalSync = (expression: string) =>
    ctx.evaluateCompiledExpression(compileExpression(expression), scope, caller);
  const evalAsync = (expression: string) =>
    ctx.evaluateCompiledExpressionAsync(
      compileExpression(expression),
      runContext(root, scope),
      caller,
    );
  return { root, scope, ctx, evalSync, evalAsync };
}

describe('04D — operand cardinality is independent of array-valued contents', () => {
  it('preserves 4 separate operands containing a flat array, nested array, scalar and another array', () => {
    const first = [1, 2];
    const nested = [[3], ['Active', 7]];
    const fourth = [null, undefined];
    const operands: readonly EvaluatedSemanticOperand[] = [
      { value: first },
      { value: nested },
      { value: 'Active' },
      { value: fourth },
    ];
    const request: OperandPreparationRequest = {
      operation: 'future.four-operands',
      intent: { kind: 'equality' },
      operands,
      root: { test: true },
      scope: { current: true },
    };
    expect(request.operands).toHaveLength(4);
    expect(request.operands[0]?.value).toBe(first);
    expect(request.operands[1]?.value).toBe(nested);
    expect(request.operands[3]?.value).toBe(fourth);
    // An unmodified result is safe for future arities, but no multi-operand
    // execution policy has been authorized by the core.
    expect(validateOperandPreparationResult(request, null)).toBeNull();
    expect(() =>
      validateOperandPreparationResult(request, {
        kind: 'values',
        values: [first, nested, 'Active', fourth],
      }),
    ).toThrow('authorized two-operand equality');
    expect(operands[0]?.value).toBe(first);
    expect(nested[1]).toEqual(['Active', 7]);
  });

  it('distinguishes one array-valued operand from 3 independent array-valued operands', () => {
    const input = [[1], [2], [3]];
    const single: readonly EvaluatedSemanticOperand[] = [{ value: input }];
    const triple: readonly EvaluatedSemanticOperand[] = input.map((value) => ({ value }));
    expect(single).toHaveLength(1);
    expect(triple).toHaveLength(3);
    expect(single[0]?.value).toBe(input);
    for (let i = 0; i < input.length; i += 1) {
      expect(triple[i]?.value).toBe(input[i]);
    }
    expect(input).toEqual([[1], [2], [3]]);
  });
});

describe('04D — actual binary IN traverses reached candidates without flattening', () => {
  it('materializes 4 RHS expressions in order, then prepares exactly 3 independent equality pairs', async () => {
    const reads: string[] = [];
    const compared: unknown[] = [];
    const source = {
      needle: 2,
      get first() {
        reads.push('first');
        return 0;
      },
      get second() {
        reads.push('second');
        return '2';
      },
      get third() {
        reads.push('third');
        return 2;
      },
      get fourth() {
        reads.push('fourth');
        return 9;
      },
    };
    const environment: IEvalEnvironment = {
      ...recordEvalEnvironment,
      prepareOperands(request) {
        expect(request.operation).toBe('===');
        expect(request.intent.kind).toBe('equality');
        expect(request.operands).toHaveLength(2);
        expect(request.operands[0]?.value).toBe(2);
        compared.push(request.operands[1]?.value);
        return null;
      },
    };
    const compiled = compileExpression('needle IN [first, second, third, fourth]');
    const sync = () =>
      evaluateCompiledExpression(compiled, source, source, caller, { environment });
    const asyncValue = () =>
      evaluateCompiledExpressionAsync(compiled, runContext(source, source), caller, {
        environment,
      });
    for (const evaluation of [sync, asyncValue]) {
      expect(await evaluation()).toBe(true);
      expect(reads).toEqual(['first', 'second', 'third', 'fourth']);
      expect(compared).toEqual([0, '2', 2]);
      reads.length = 0;
      compared.length = 0;
    }
  });

  it('does not recursively flatten existing or expression-created nested array candidates', async () => {
    const root = { needle: 1, stored: [[1], 2] as unknown[] };
    const options = { environment: recordEvalEnvironment };
    const sync = (source: string) =>
      evaluateCompiledExpression(compileExpression(source), root, root, caller, options);
    const asyncValue = (source: string) =>
      evaluateCompiledExpressionAsync(
        compileExpression(source),
        runContext(root, root),
        caller,
        options,
      );
    for (const expression of ['needle IN stored', 'needle IN [[1], 2]']) {
      expect(() => sync(expression)).toThrow('does not support arrays/objects');
      await expect(asyncValue(expression)).rejects.toThrow('does not support arrays/objects');
    }
    // Comparison short-circuits after the first match. RHS expressions still
    // materialize, but the nested *candidate* is never compared.
    expect(sync('needle IN [needle, stored[0]]')).toBe(true);
    expect(await asyncValue('needle IN [needle, stored[0]]')).toBe(true);
    expect(root.stored).toEqual([[1], 2]);
  });

  it('keeps non-Enum scalar types and null/undefined distinct in 4+ candidates', async () => {
    const root = { needle: 1, text: 'Active', missing: undefined as unknown };
    const options = { environment: recordEvalEnvironment };
    const cases = [
      ['needle IN [false, null, "1", 1]', true],
      ['needle IN [false, null, "1", true]', false],
      ["text IN ['active', 7, false, 'Active']", true],
      ["text IN ['active', 7, false, 'ACTIVE']", false],
      ['missing IN [null, false, 2, missing]', true],
      ['null IN [missing, false, 2, null]', true],
    ] as const;
    for (const [expression, expected] of cases) {
      const compiled = compileExpression(expression);
      expect(evaluateCompiledExpression(compiled, root, root, caller, options)).toBe(expected);
      expect(
        await evaluateCompiledExpressionAsync(compiled, runContext(root, root), caller, options),
      ).toBe(expected);
    }
  });
});

describe('04D — CTX Enum provenance across heterogeneous IN candidates', () => {
  it('uses only the reached typed candidate among 5 mixed candidates and preserves CTX state', async () => {
    const { ctx, root, scope, evalSync, evalAsync } = ctxFixture();
    const revision = ctx.revision;
    const events: string[] = [];
    const unsubscribe = ctx.subscribe((change) => events.push(change.path));
    const expression = 'needle IN [2, false, other, status, late]';
    try {
      expect(evalSync(expression)).toBe(true);
      expect(await evalAsync(expression)).toBe(true);
      expect(evalSync('needle IN [2, false, other, 1]')).toBe(true);
      expect(await evalAsync('needle IN [2, false, other, 1]')).toBe(true);
      expect(evalSync('needle IN [2, false, other, "1"]')).toBe(false);
      expect(await evalAsync('needle IN [2, false, other, "1"]')).toBe(false);
      expect(ctx.revision).toBe(revision);
      expect(events).toEqual([]);
      expect(root.data.scope).toBe(scope);
      expect(scope.status).toBe('Active');
      expect(scope.candidateArray).toEqual(['Active', 1]);
    } finally {
      unsubscribe();
    }
  });

  it('respects ordinary CTX scalar, Date and GUID values without inventing Enum conversions', async () => {
    const when = new Date('2026-01-01T00:00:00.000Z');
    const otherWhen = new Date(when.getTime());
    const scope = {
      flag: true,
      number: 7,
      text: 'Active',
      guid: '5ec4d803-183a-4c9b-a5ef-0eb43ae12b77',
      when,
      otherWhen,
      missing: undefined as unknown,
      none: null as null,
    };
    const root = { scope };
    const ctx = new ContextTreeRuntime(root);
    const cases = [
      ['flag IN [false, true, 7, "true"]', true],
      ['number IN [false, 7, "7", true]', true],
      ['number IN [false, "7", true]', false],
      ["text IN ['active', 'Active', 7, null]", true],
      ["guid IN ['other', guid, 7, null]", true],
      ['when IN [otherWhen, when]', true],
      ['when IN [otherWhen]', false],
      ['missing IN [null, false, 7, missing]', true],
      ['none IN [missing, false, null, 7]', true],
    ] as const;
    for (const [expression, expected] of cases) {
      const compiled = compileExpression(expression);
      expect(ctx.evaluateCompiledExpression(compiled, scope, caller)).toBe(expected);
      expect(
        await ctx.evaluateCompiledExpressionAsync(compiled, runContext(root, scope), caller),
      ).toBe(expected);
    }
    expect(scope.when).toBe(when);
    expect(scope.otherWhen).toBe(otherWhen);
  });

  it('never invents Enum provenance for raw stored-array members or their strings', async () => {
    const { scope, evalSync, evalAsync } = ctxFixture();
    const original = scope.candidateArray;
    for (const expression of [
      'needle IN candidateArray',
      'needle IN [candidateArray]',
      'needle IN nested',
    ]) {
      const first = expression === 'needle IN candidateArray';
      if (first) {
        expect(evalSync(expression)).toBe(true);
        expect(await evalAsync(expression)).toBe(true);
      } else {
        expect(() => evalSync(expression)).toThrow('does not support arrays/objects');
        await expect(evalAsync(expression)).rejects.toThrow('does not support arrays/objects');
      }
    }
    expect(scope.candidateArray).toBe(original);
    expect(scope.nested).toEqual([[1], 1]);
  });

  it('does not inspect Type metadata of a later candidate once an earlier Enum candidate matches', async () => {
    const { ctx, root, scope } = ctxFixture();
    const visited: string[] = [];
    const env = new CtxEvalEnvironment({
      root: () => ctx.root(),
      declaredTypeOfPath(path) {
        visited.push(String(path[path.length - 1]));
        return ctx.declaredTypeOfPath(path);
      },
    });
    const compiled = compileExpression('needle IN [false, other, status, late]');
    const options = { environment: env };
    for (const evaluation of [
      () => evaluateCompiledExpression(compiled, root, scope, caller, options),
      () => evaluateCompiledExpressionAsync(compiled, runContext(root, scope), caller, options),
    ]) {
      expect(await evaluation()).toBe(true);
      expect(visited).toContain('status');
      expect(visited).not.toContain('late');
      visited.length = 0;
    }
  });
});
