import { describe, expect, it } from 'vitest';

import {
  ContextTreeRuntime,
  compileExpression,
  contextPointer,
  evaluateCompiledExpression,
  evaluateCompiledExpressionAsync,
  evaluateExpression,
  evaluateExpressionAsync,
  recordEvalEnvironment,
  type ExpressionDiagnostic,
  type IEvalEnvironment,
} from '../src/index.js';

/** Phase 03D R1: synthetic characterization; no production code is changed. */
const caller = { source: 'test' as const, purpose: '03D Field semantics / execution boundary' };
const execution = (root: unknown, scope: unknown) => ({
  owner: '03d-characterization',
  root,
  scope,
  capabilities: [] as const,
});

async function recordBoth(
  expression: string,
  root: unknown,
  scope: unknown,
  expected: unknown,
): Promise<void> {
  const options = { environment: recordEvalEnvironment };
  expect(evaluateExpression(expression, root, scope, caller, options)).toEqual(expected);
  expect(
    await evaluateExpressionAsync(expression, execution(root, scope), caller, options),
  ).toEqual(expected);
}

async function ctxBoth<TRoot extends object>(
  expression: string,
  tree: ContextTreeRuntime<TRoot>,
  scope: unknown,
  expected: unknown,
): Promise<void> {
  expect(tree.evaluateExpression(expression, scope, caller)).toEqual(expected);
  expect(
    await tree.evaluateExpressionAsync(expression, execution(tree.root(), scope), caller),
  ).toEqual(expected);
}

/** A foreign environment explicitly declares only name resolution, not Field semantics. */
function customEnvironment(): IEvalEnvironment {
  return {
    resolveVariable: (variable, root, scope, options) =>
      recordEvalEnvironment.resolveVariable(variable, root, scope, options),
    resolveVariableAsync: (variable, root, scope, options) =>
      recordEvalEnvironment.resolveVariableAsync(variable, root, scope, options),
  };
}

describe('Phase 03D Round 1 — baseline Field interpretation characterization', () => {
  it('keeps stored values live in record and CTX environments', async () => {
    const root = { fields: { price: { value: 4 } } };
    const tree = new ContextTreeRuntime(root);
    await recordBoth('price + 1', root, root.fields, 5);
    await ctxBoth('price + 1', tree, root.fields, 5);
    root.fields.price.value = 11;
    await recordBoth('price + 1', root, root.fields, 12);
    await ctxBoth('price + 1', tree, root.fields, 12);
    await recordBoth('$.fields.price.value', root, root.fields, 11);
    await ctxBoth('$.fields.price.value', tree, root.fields, 11);
  });

  it('prioritizes direct nested members before stored-value transparency', async () => {
    const root = {
      permissions: { canEdit: false, value: { canEdit: true, canView: true } },
      status: { value: 'active', option: { label: 'Active' }, options: [{ code: 'active' }] },
    };
    const tree = new ContextTreeRuntime(root);
    for (const [expression, expected] of [
      ['permissions.canEdit', false],
      ['permissions.canView', true],
      ['permissions.value.canEdit', true],
      ['status.option.label', 'Active'],
      ['status.options[0].code', 'active'],
    ] as const) {
      await recordBoth(expression, root, root, expected);
      await ctxBoth(expression, tree, root, expected);
    }
  });

  it('preserves pointer and explicit .value traversal in both built-in environments', async () => {
    const root = { reference: contextPointer({ id: 'X', details: { active: true } }) };
    const tree = new ContextTreeRuntime(root);
    await recordBoth('reference.id', root, root, 'X');
    await recordBoth('reference.value.details.active', root, root, true);
    await ctxBoth('reference.id', tree, root, 'X');
    await ctxBoth('reference.value.details.active', tree, root, true);
  });

  it('preserves calculated owner scope and explicit expression introspection', async () => {
    const root = {
      seed: 100,
      left: { seed: 2, result: { value: null as number | null, expression: 'seed + 1' } },
      right: { seed: 7, result: { value: null as number | null, expression: 'seed + 1' } },
    };
    const tree = new ContextTreeRuntime(root);
    await recordBoth('left.result + right.result', root, root, 11);
    await ctxBoth('left.result + right.result', tree, root, 11);
    await recordBoth('left.result.expression', root, root, 'seed + 1');
    await ctxBoth('left.result.expression', tree, root, 'seed + 1');
    root.left.seed = 9;
    await recordBoth('left.result + right.result', root, root, 18);
    await ctxBoth('left.result + right.result', tree, root, 18);
  });

  it('keeps absolute-root lookup independent of a calculated Field owner scope', async () => {
    const root = {
      metadata: { currency: 'EUR' },
      groups: { first: { seed: 4, result: { value: null, expression: 'seed + 1' } } },
    };
    const tree = new ContextTreeRuntime(root);
    await recordBoth('$.metadata.currency', root, root.groups.first, 'EUR');
    await ctxBoth('$.metadata.currency', tree, root.groups.first, 'EUR');
    await recordBoth('result', root, root.groups.first, 5);
    await ctxBoth('result', tree, root.groups.first, 5);
  });

  it('preserves the live same-Field fallback on a two-Field calculation cycle', async () => {
    let materialized = 10;
    let reads = 0;
    const origin = {
      get value() {
        reads += 1;
        return materialized;
      },
      expression: 'dependent + 1',
    };
    const root = { fields: { origin, dependent: { value: null, expression: 'origin + 1' } } };
    const options = { environment: recordEvalEnvironment };
    const compiled = compileExpression('origin');
    const ast = JSON.stringify(compiled.ast);
    const sync = () => evaluateCompiledExpression(compiled, root, root.fields, caller, options);
    const asyncEval = () =>
      evaluateCompiledExpressionAsync(compiled, execution(root, root.fields), caller, options);
    expect(sync()).toBe(12);
    const afterSync = reads;
    expect(afterSync).toBeGreaterThanOrEqual(1);
    expect(await asyncEval()).toBe(12);
    expect(reads).toBeGreaterThan(afterSync);
    materialized = 21;
    expect(sync()).toBe(23);
    expect(await asyncEval()).toBe(23);
    // Only evaluating the original Field may read its live fallback getter;
    // diagnostic path discovery is now non-executing. Avoid hardcoding a
    // getter-read count: the invariant is the live, same-identity result.
    expect(reads).toBeGreaterThan(afterSync);
    expect(JSON.stringify(compiled.ast)).toBe(ast);
  });

  it('stops a three-Field evaluator recursion at the original Field, not an arbitrary step count', async () => {
    // Distinct from CTX reactive propagation: its immutable canonical originPath
    // is passed between change events and never replaced by B or C.
    const root = {
      fields: {
        a: { value: 4, expression: 'b + 1' },
        b: { value: null as number | null, expression: 'c + 1' },
        c: { value: null, expression: 'a + 1' },
      },
    };
    await recordBoth('a', root, root.fields, 7);
    root.fields.a.value = 10;
    await recordBoth('a', root, root.fields, 13);
    // A separate evaluation originating at B re-enters B, not A.
    // B currently has null materialization and cannot be added as a number.
    const options = { environment: recordEvalEnvironment };
    expect(() => evaluateExpression('b', root, root.fields, caller, options)).toThrow();
    await expect(
      evaluateExpressionAsync('b', execution(root, root.fields), caller, options),
    ).rejects.toThrow();
    root.fields.b.value = 20;
    await recordBoth('b', root, root.fields, 23);
  });

  it('re-evaluates separately on later calls while preserving distinct Field identities', async () => {
    const root = {
      left: { factor: 3, result: { value: null, expression: 'factor + 1' } },
      right: { factor: 8, result: { value: null, expression: 'factor + 1' } },
    };
    const compiled = compileExpression('left.result + right.result');
    const options = { environment: recordEvalEnvironment };
    expect(evaluateCompiledExpression(compiled, root, root, caller, options)).toBe(13);
    expect(
      await evaluateCompiledExpressionAsync(compiled, execution(root, root), caller, options),
    ).toBe(13);
    root.right.factor = 13;
    expect(evaluateCompiledExpression(compiled, root, root, caller, options)).toBe(18);
    expect(
      await evaluateCompiledExpressionAsync(compiled, execution(root, root), caller, options),
    ).toBe(18);
  });

  it('keeps explicit .expression and .value access from executing a malformed calculation', async () => {
    const root = { fields: { result: { value: 8, expression: 'missingCalculationVariable + 1' } } };
    await recordBoth('result.value', root, root.fields, 8);
    await recordBoth('result.expression', root, root.fields, 'missingCalculationVariable + 1');
    await ctxBoth('result.value', new ContextTreeRuntime(root), root.fields, 8);
    const options = { environment: recordEvalEnvironment };
    expect(() => evaluateExpression('result', root, root.fields, caller, options)).toThrow();
    await expect(
      evaluateExpressionAsync('result', execution(root, root.fields), caller, options),
    ).rejects.toThrow();
  });

  it('preserves dynamic and optional navigation through Field values', async () => {
    const root = { selected: 'A', rows: { value: { A: { score: 7 }, B: { score: 15 } } } };
    await recordBoth('rows.(selected).score', root, root, 7);
    await recordBoth('rows.MISSING?.score', root, root, null);
    const tree = new ContextTreeRuntime(root);
    await ctxBoth('rows.(selected).score', tree, root, 7);
    root.selected = 'B';
    await ctxBoth('rows.(selected).score', tree, root, 15);
  });

  it('keeps full calculated diagnostic ancestry and recovers after a failed calculation', async () => {
    const root = {
      fields: {
        a: { value: null, expression: 'b + 1' },
        b: { value: null, expression: 'missingPhase03D + 1' },
      },
    };
    const options = { environment: recordEvalEnvironment };
    const compiled = compileExpression('a');
    const sync: ExpressionDiagnostic[] = [];
    const asynchronous: ExpressionDiagnostic[] = [];
    expect(() =>
      evaluateCompiledExpression(compiled, root, root.fields, caller, {
        ...options,
        diagnosticSink: (d) => sync.push(d),
      }),
    ).toThrow();
    await expect(
      evaluateCompiledExpressionAsync(compiled, execution(root, root.fields), caller, {
        ...options,
        diagnosticSink: (d) => asynchronous.push(d),
      }),
    ).rejects.toThrow();
    for (const diagnostic of [sync[0], asynchronous[0]]) {
      expect(diagnostic?.expression).toBe('missingPhase03D + 1');
      expect(diagnostic?.variablePath).toBe('missingPhase03D');
      expect(diagnostic?.evaluationChain).toEqual(['ctx.fields.a', 'ctx.fields.b']);
    }
    root.fields.b.expression = '2';
    expect(evaluateCompiledExpression(compiled, root, root.fields, caller, options)).toBe(3);
    expect(
      await evaluateCompiledExpressionAsync(
        compiled,
        execution(root, root.fields),
        caller,
        options,
      ),
    ).toBe(3);
  });

  it('keeps concurrent async compiled calculations isolated by root and Field identity', async () => {
    const compiled = compileExpression('subtotal + factor');
    const ast = JSON.stringify(compiled.ast);
    const make = (seed: number) => ({
      fields: {
        seed,
        subtotal: { value: null, expression: 'seed * 2' },
        factor: 3,
      },
    });
    const first = make(4);
    const second = make(11);
    const options = { environment: recordEvalEnvironment };
    const [a, b] = await Promise.all([
      evaluateCompiledExpressionAsync(compiled, execution(first, first.fields), caller, options),
      evaluateCompiledExpressionAsync(compiled, execution(second, second.fields), caller, options),
    ]);
    expect([a, b]).toEqual([11, 25]);
    expect(JSON.stringify(compiled.ast)).toBe(ast);
  });

  it('continues honoring ordinary custom environments that return scalar values', async () => {
    const environment: IEvalEnvironment = {
      resolveVariable: (variable, _root, scope) => ({
        found: variable.path === 'answer',
        value: 42,
        owner: scope,
        member: 'answer',
      }),
      resolveVariableAsync: async (variable, _root, scope) => ({
        found: variable.path === 'answer',
        value: 42,
        owner: scope,
        member: 'answer',
      }),
    };
    const root = {};
    expect(evaluateExpression('answer + 1', root, root, caller, { environment })).toBe(43);
    expect(
      await evaluateExpressionAsync('answer + 1', execution(root, root), caller, { environment }),
    ).toBe(43);
  });
});

describe('Phase 03D Round 3 — custom environment semantics', () => {
  // Previously quarantined failing R1 characterizations, activated in R3.
  it('returns an ordinary custom-environment {value,expression} object unchanged', async () => {
    const root = { payload: { value: { hidden: 'NESTED' }, expression: '123' } };
    const environment = customEnvironment();
    expect(evaluateExpression('payload', root, root, caller, { environment })).toBe(root.payload);
    expect(
      await evaluateExpressionAsync('payload', execution(root, root), caller, { environment }),
    ).toBe(root.payload);
  });

  it('does not transparently traverse ordinary custom-environment objects through .value', async () => {
    const root = { payload: { value: { hidden: 'NESTED' }, expression: '123' } };
    const environment = customEnvironment();
    expect(() =>
      evaluateExpression('payload.hidden', root, root, caller, { environment }),
    ).toThrow();
    await expect(
      evaluateExpressionAsync('payload.hidden', execution(root, root), caller, { environment }),
    ).rejects.toThrow();
  });

  it('keeps explicit .value navigation for ordinary custom-environment objects', async () => {
    const root = { payload: { value: { hidden: 'NESTED' }, expression: '123' } };
    const environment = customEnvironment();
    expect(evaluateExpression('payload.value.hidden', root, root, caller, { environment })).toBe(
      'NESTED',
    );
    expect(
      await evaluateExpressionAsync('payload.value.hidden', execution(root, root), caller, {
        environment,
      }),
    ).toBe('NESTED');
  });
});
