import { describe, expect, it } from 'vitest';

import {
  compileExpression,
  ContextTreeRuntime,
  evaluateCompiledExpression,
  evaluateCompiledExpressionAsync,
  evaluateExpression,
  evaluateExpressionAsync,
  expressionFunctions,
  type ExpressionDiagnostic,
  type ExpressionFunctionRegistry,
} from '../src/index.js';

/**
 * Refactoring baseline: preserve observable expression behavior, not the current
 * CTX resolver/evaluator implementation. All data are synthetic; no BO/UI fixtures.
 */
const caller = { source: 'test' as const, purpose: 'Phase 01 environment boundary baseline' };
const execution = (
  root: unknown,
  scope: unknown,
  capabilities: readonly ('pure' | 'ctx')[] = [],
) => ({ owner: 'phase01-test', root, scope, capabilities });

function syntheticCtx() {
  const root = {
    runtime: { user: { id: 'synthetic-user' }, enums: {} },
    entry: { current: { price: 4 } },
    ui: {
      level: {
        control: { host: 'page', kind: 'entry', entityName: 'Synthetic' },
        data: { current: { price: 5, quantity: 3, key: 'price' } },
        state: { enabled: true },
        level: {
          control: { host: 'popup', kind: 'entry' },
          data: { current: { price: 8 } },
        },
      },
    },
    flow: {
      control: { currentStep: { value: 'ctx.flow.steps.stepA' } },
      steps: { stepA: { control: { host: 'flow', kind: 'step' }, name: 'synthetic-step' } },
    },
    rows: {
      a: { id: 'a', parentId: null },
      b: { id: 'b', parentId: 'a' },
    },
  };
  return {
    root,
    ctx: new ContextTreeRuntime(root),
    scope: root.ui.level.data.current,
    nestedScope: root.ui.level.level.data.current,
  };
}

describe('Phase 01 — evaluator environment migration baseline', () => {
  it('reuses source+registry compilation while isolating independent registries', () => {
    const source = 'Configured(2)';
    const definition = (capability: 'pure' | 'ctx') =>
      ({
        Configured: {
          name: 'Configured',
          capability,
          signature: { text: 'Configured(value)', minArguments: 1, maxArguments: 1 },
          evaluate: ([value]: readonly unknown[]) => value,
        },
      }) satisfies ExpressionFunctionRegistry;
    const pureFunctions = definition('pure');
    const ctxFunctions = definition('ctx');
    const pure = compileExpression(source, { functions: pureFunctions });
    const ctx = compileExpression(source, { functions: ctxFunctions });
    expect(compileExpression(source, { functions: pureFunctions })).toBe(pure);
    expect(compileExpression(source, { functions: ctxFunctions })).toBe(ctx);
    expect(pure === ctx).toBe(false);
    expect(pure.requiredCapabilities).toEqual(['pure']);
    expect(ctx.requiredCapabilities).toEqual(['ctx']);
    expect(compileExpression('SqRoot(16)')).toBe(
      compileExpression('SqRoot(16)', { functions: expressionFunctions }),
    );
  });

  it('reuses the same compiled AST safely across detached roots and scope updates', async () => {
    const compiled = compileExpression('price * quantity + surcharge');
    const first = { surcharge: 1, current: { price: 4, quantity: 2 } };
    const second = { surcharge: 9, current: { price: 3, quantity: 5 } };
    const before = JSON.stringify(compiled.ast);
    const sync = (root: typeof first) =>
      evaluateCompiledExpression(compiled, root, root.current, caller);
    const asyncValue = (root: typeof first) =>
      evaluateCompiledExpressionAsync(compiled, execution(root, root.current), caller);
    expect(sync(first)).toBe(9);
    expect(sync(second)).toBe(24);
    expect(await asyncValue(first)).toBe(9);
    expect(await asyncValue(second)).toBe(24);
    first.current.price = 10;
    expect(sync(first)).toBe(21);
    expect(await asyncValue(first)).toBe(21);
    expect(JSON.stringify(compiled.ast)).toBe(before);
  });

  it('preserves all four public entry points for ordinary detached evaluation', async () => {
    const root = { a: 2, b: 3 };
    const source = 'a + b * 2';
    const compiled = compileExpression(source);
    expect(evaluateExpression(source, root, root, caller)).toBe(8);
    expect(evaluateCompiledExpression(compiled, root, root, caller)).toBe(8);
    expect(await evaluateExpressionAsync(source, execution(root, root), caller)).toBe(8);
    expect(await evaluateCompiledExpressionAsync(compiled, execution(root, root), caller)).toBe(8);
  });

  it('distinguishes lexical ancestor lookup from calculated-field local-only scope', async () => {
    const root = { fallback: 10, child: { local: 3 } };
    const compiled = compileExpression('local + fallback');
    expect(evaluateCompiledExpression(compiled, root, root.child, caller)).toBe(13);
    expect(
      await evaluateCompiledExpressionAsync(compiled, execution(root, root.child), caller),
    ).toBe(13);
    expect(() =>
      evaluateCompiledExpression(compiled, root, root.child, caller, { relativeScopeOnly: true }),
    ).toThrow();
    await expect(
      evaluateCompiledExpressionAsync(compiled, execution(root, root.child), caller, {
        relativeScopeOnly: true,
      }),
    ).rejects.toThrow();
  });

  it('preserves canonical AST path representation without fixing a live value', async () => {
    const { ctx, root, scope } = syntheticCtx();
    const compiled = compileExpression('$runtime.user.id');
    expect(compiled.ast.kind).toBe('variable');
    expect(ctx.evaluateCompiledExpression(compiled, scope, caller)).toBe('synthetic-user');
    expect(
      await ctx.evaluateCompiledExpressionAsync(compiled, execution(root, scope), caller),
    ).toBe('synthetic-user');
    ctx.set('ctx.runtime.user.id', 'updated-user');
    expect(ctx.evaluateCompiledExpression(compiled, scope, caller)).toBe('updated-user');
    expect(
      await ctx.evaluateCompiledExpressionAsync(compiled, execution(root, scope), caller),
    ).toBe('updated-user');
  });

  it('resolves relative CTX selectors and flowstep in both evaluation modes', async () => {
    const { ctx, root, scope } = syntheticCtx();
    const cases: readonly (readonly [string, unknown])[] = [
      ['#data.current.price', 5],
      ['#control.entityName', 'Synthetic'],
      ['#state.enabled', true],
      ['#flowstep.name', 'synthetic-step'],
      ['$entry-current.price', 4],
    ];
    for (const [source, result] of cases) {
      expect(ctx.evaluateExpression(source, scope, caller)).toEqual(result);
      expect(
        await ctx.evaluateExpressionAsync(source, execution(root, scope, ['ctx']), caller),
      ).toEqual(result);
    }
  });

  it('honors the nearest nested UI level rather than an unrelated outer level', async () => {
    const { ctx, root, nestedScope } = syntheticCtx();
    expect(ctx.evaluateExpression('#data.current.price', nestedScope, caller)).toBe(8);
    expect(
      await ctx.evaluateExpressionAsync(
        '#data.current.price',
        execution(root, nestedScope, ['ctx']),
        caller,
      ),
    ).toBe(8);
  });

  it('resolves dynamic/optional members without altering compiled expression meaning', async () => {
    const { ctx, root, scope } = syntheticCtx();
    const source = '#data.current.(key) === 5 && #data.current?.price === 5';
    const compiled = compileExpression(source);
    expect(ctx.evaluateCompiledExpression(compiled, scope, caller)).toBe(true);
    expect(
      await ctx.evaluateCompiledExpressionAsync(compiled, execution(root, scope, ['ctx']), caller),
    ).toBe(true);
    ctx.set('ctx.ui.level.data.current.price', 7);
    expect(ctx.evaluateCompiledExpression(compiled, scope, caller)).toBe(false);
  });

  it('keeps contextual collection and traversal functions registered in the core', async () => {
    const { ctx, root, scope } = syntheticCtx();
    const cases: readonly (readonly [string, unknown])[] = [
      ["FirstCtx($rows, 'id')", 'a'],
      ["FindCtx($rows, 'id', 'b', 'parentId')", 'a'],
      ["TraverseCtx('b', $rows, 'parentId', 'id')", 'a'],
    ];
    for (const [source, result] of cases) {
      expect(ctx.evaluateExpression(source, scope, caller)).toEqual(result);
      expect(
        await ctx.evaluateExpressionAsync(source, execution(root, scope, ['ctx']), caller),
      ).toEqual(result);
    }
    expect(expressionFunctions.FirstCtx?.rootDependencies).toEqual([]);
    expect(expressionFunctions.FindCtx?.rootDependencies).toEqual([]);
    expect(expressionFunctions.TraverseCtx?.rootDependencies).toEqual([]);
  });

  it('provides current-level and traversal function semantics with declared dependencies', async () => {
    const { ctx, root, scope } = syntheticCtx();
    const current = ctx.evaluateExpression('CurrentUiLevel()', scope, caller);
    const levels = ctx.evaluateExpression('TraverseUiLevels()', scope, caller);
    expect(current).toBe(root.ui.level.level);
    expect(levels).toEqual([root.ui.level, root.ui.level.level]);
    expect(
      await ctx.evaluateExpressionAsync(
        'CurrentUiLevel()',
        execution(root, scope, ['ctx']),
        caller,
      ),
    ).toBe(current);
    expect(
      await ctx.evaluateExpressionAsync(
        'TraverseUiLevels()',
        execution(root, scope, ['ctx']),
        caller,
      ),
    ).toEqual(levels);
    expect(expressionFunctions.CurrentUiLevel?.rootDependencies).toEqual(['ctx.ui.level']);
    expect(expressionFunctions.TraverseUiLevels?.rootDependencies).toEqual(['ctx.ui.level']);
  });

  it('does not invoke contextual functions in unreachable branches', async () => {
    const { ctx, root, scope } = syntheticCtx();
    const source = 'false && FirstCtx($rows)';
    expect(ctx.evaluateExpression(source, scope, caller)).toBe(false);
    expect(await ctx.evaluateExpressionAsync(source, execution(root, scope, []), caller)).toBe(
      false,
    );
    await expect(
      ctx.evaluateExpressionAsync('FirstCtx($rows)', execution(root, scope, []), caller),
    ).rejects.toThrow();
  });

  it('retains evaluation provenance and complete expression text on failure', async () => {
    const root = { record: { known: 2 } };
    const source = 'known + missingPhase01Variable';
    const compiled = compileExpression(source);
    const sync: ExpressionDiagnostic[] = [];
    const async: ExpressionDiagnostic[] = [];
    expect(() =>
      evaluateCompiledExpression(compiled, root, root.record, caller, {
        diagnosticSink: (d) => sync.push(d),
      }),
    ).toThrow();
    await expect(
      evaluateCompiledExpressionAsync(compiled, execution(root, root.record), caller, {
        diagnosticSink: (d) => async.push(d),
      }),
    ).rejects.toThrow();
    expect(sync[0]?.expression).toBe(source);
    expect(async[0]?.expression).toBe(source);
    expect(sync[0]?.variablePath).toBe('missingPhase01Variable');
    expect(async[0]?.variablePath).toBe('missingPhase01Variable');
    expect(sync[0]?.caller?.source).toBe('test');
    expect(async[0]?.caller?.source).toBe('test');
  });
});
