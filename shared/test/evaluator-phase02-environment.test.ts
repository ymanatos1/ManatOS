import { describe, expect, it } from 'vitest';

import {
  compileExpression,
  ContextTreeRuntime,
  CtxEvalEnvironment,
  evaluateCompiledExpression,
  evaluateCompiledExpressionAsync,
  evaluateExpression,
  evaluateExpressionAsync,
  recordEvalEnvironment,
  type IEvalEnvironment,
} from '../src/index.js';

const caller = { source: 'test' as const, purpose: 'Phase 02 evaluation environment contract' };

/** Artificial environment: proves the core actually delegates variable lookup. */
const virtualEnvironment: IEvalEnvironment = {
  resolveVariable(variable, root, scope, options) {
    if (variable.path === 'virtual') {
      return {
        found: true,
        value: (scope as { virtualValue: number }).virtualValue,
        owner: scope,
        member: 'virtualValue',
      };
    }
    return recordEvalEnvironment.resolveVariable(variable, root, scope, options);
  },
  async resolveVariableAsync(variable, root, scope, options) {
    if (variable.path === 'virtual') {
      return {
        found: true,
        value: (scope as { virtualValue: number }).virtualValue,
        owner: scope,
        member: 'virtualValue',
      };
    }
    return recordEvalEnvironment.resolveVariableAsync(variable, root, scope, options);
  },
};

function syntheticCtx() {
  const root = {
    enums: { Status: { values: { '1': { name: 'Active', value: 1 } } } },
    ui: {
      level: {
        control: { host: 'page', kind: 'entry' },
        data: { current: { status: 'Active', price: 4, key: 'price' } },
      },
    },
  };
  const ctx = new ContextTreeRuntime(root);
  ctx.registerDeclaredType('ctx.ui.level.data.current.status', 'enum.Status');
  return { ctx, root, scope: root.ui.level.data.current };
}

describe('Phase 02 — executable IEvalEnvironment boundary', () => {
  it('dispatches variable resolution through the supplied environment in both evaluation modes', async () => {
    const compiled = compileExpression('virtual * 2');
    const root = { scope: { virtualValue: 3 } };
    const evaluateSync = () =>
      evaluateCompiledExpression(compiled, root, root.scope, caller, {
        environment: virtualEnvironment,
      });
    const evaluateAsync = () =>
      evaluateCompiledExpressionAsync(
        compiled,
        { owner: 'test', root, scope: root.scope, capabilities: [] },
        caller,
        { environment: virtualEnvironment },
      );
    expect(evaluateSync()).toBe(6);
    expect(await evaluateAsync()).toBe(6);
    root.scope.virtualValue = 9;
    expect(evaluateSync()).toBe(18);
    expect(await evaluateAsync()).toBe(18);
    expect(() => evaluateCompiledExpression(compiled, root, root.scope, caller)).toThrow();
  });

  it('keeps detached root/scope behavior when no environment is explicitly supplied', async () => {
    const root = { parentValue: 7, child: { price: 2, quantity: 3 } };
    const compiled = compileExpression('parentValue + price * quantity');
    expect(evaluateCompiledExpression(compiled, root, root.child, caller)).toBe(13);
    expect(
      await evaluateCompiledExpressionAsync(
        compiled,
        { owner: 'test', root, scope: root.child, capabilities: [] },
        caller,
      ),
    ).toBe(13);
    expect(evaluateExpression('price + 1', root.child, root.child, caller)).toBe(3);
    expect(
      await evaluateExpressionAsync(
        'price + 1',
        { owner: 'test', root: root.child, scope: root.child, capabilities: [] },
        caller,
      ),
    ).toBe(3);
  });

  it('CTX-owned evaluation uses declared Enum Type and LIVE values in sync and async modes', async () => {
    const { ctx, root, scope } = syntheticCtx();
    const compiled = compileExpression('status === 1 && #data.current.price === 4');
    const runSync = () => ctx.evaluateCompiledExpression(compiled, scope, caller);
    const runAsync = () =>
      ctx.evaluateCompiledExpressionAsync(
        compiled,
        { owner: 'test', root, scope, capabilities: ['ctx'] },
        caller,
      );
    expect(runSync()).toBe(true);
    expect(await runAsync()).toBe(true);
    ctx.set('ctx.ui.level.data.current.status', 2);
    expect(runSync()).toBe(false);
    expect(await runAsync()).toBe(false);
    ctx.set('ctx.ui.level.data.current.status', 1);
    expect(runSync()).toBe(true);
    expect(await runAsync()).toBe(true);
    expect(ctx.describe('ctx.ui.level.data.current.status')?.type).toBe('enum.Status');
    expect(ctx.describe('ctx.ui.level.data.current.status')?.javascriptType).toBe('number');
  });

  it('makes CTX node type provenance available without changing the AST or storage', () => {
    const { ctx, root, scope } = syntheticCtx();
    const environment = new CtxEvalEnvironment(ctx);
    const compiled = compileExpression('status === 1');
    const astBefore = JSON.stringify(compiled.ast);
    expect(evaluateCompiledExpression(compiled, root, scope, caller, { environment })).toBe(true);
    expect(ctx.get('ctx.ui.level.data.current.status')).toBe('Active');
    expect(ctx.declaredTypeOfPath(['ui', 'level', 'data', 'current', 'status'])).toBe(
      'enum.Status',
    );
    expect(JSON.stringify(compiled.ast)).toBe(astBefore);
    expect(evaluateCompiledExpression(compiled, root, scope, caller)).toBe(false);
  });

  it('preserves optional/dynamic path semantics and current scope in both modes', async () => {
    const { ctx, root, scope } = syntheticCtx();
    const compiled = compileExpression('#data.current.(key) === 4 && #data.current?.price === 4');
    expect(ctx.evaluateCompiledExpression(compiled, scope, caller)).toBe(true);
    expect(
      await ctx.evaluateCompiledExpressionAsync(
        compiled,
        { owner: 'test', root, scope, capabilities: [] },
        caller,
      ),
    ).toBe(true);
    ctx.set('ctx.ui.level.data.current.price', 5);
    expect(ctx.evaluateCompiledExpression(compiled, scope, caller)).toBe(false);
  });
});

describe('Phase 02 correction — environment authority and detached ownership', () => {
  it('makes declared Enum semantics exclusive to the explicit owning CTX environment', async () => {
    const { root, scope, ctx } = syntheticCtx();
    const compiled = compileExpression('status === 1');
    const execution = { owner: 'test', root, scope, capabilities: [] as const };

    // Records and ownerless legacy entry points cannot borrow CTX metadata.
    const untyped = { environment: recordEvalEnvironment };
    expect(evaluateCompiledExpression(compiled, root, scope, caller, untyped)).toBe(false);
    expect(await evaluateCompiledExpressionAsync(compiled, execution, caller, untyped)).toBe(false);
    expect(evaluateCompiledExpression(compiled, root, scope, caller)).toBe(false);
    expect(await evaluateCompiledExpressionAsync(compiled, execution, caller)).toBe(false);

    // Only the real CTX owner may supply live producer Types.
    const typed = { environment: new CtxEvalEnvironment(ctx) };
    expect(evaluateCompiledExpression(compiled, root, scope, caller, typed)).toBe(true);
    expect(await evaluateCompiledExpressionAsync(compiled, execution, caller, typed)).toBe(true);
  });

  it('keeps owning CTX declarations separate from unrelated record roots and explicit foreign environments', async () => {
    const { ctx, scope } = syntheticCtx();
    const foreignRoot = {
      enums: { Status: { values: { '1': { name: 'Active', value: 1 } } } },
      ui: { level: { data: { current: { status: 'Active' } } } },
    };
    const foreignScope = foreignRoot.ui.level.data.current;
    const foreignTree = new ContextTreeRuntime(foreignRoot);
    foreignTree.registerDeclaredType('ctx.ui.level.data.current.status', 'enum.Status');
    const foreignEnvironment = new CtxEvalEnvironment(foreignTree);
    const compiled = compileExpression('status === 1');
    const sameTypeCompiled = compileExpression("status === 'active'");
    const astBefore = JSON.stringify(compiled.ast);
    const execution = {
      owner: 'test',
      root: foreignRoot,
      scope: foreignScope,
      capabilities: [] as const,
    };

    // CTX declarations belong only to their owning runtime; an unrelated
    // detached graph is evaluated directly using its explicit record environment.
    expect(ctx.evaluateCompiledExpression(compiled, scope, caller)).toBe(true);
    expect(
      evaluateCompiledExpression(compiled, foreignRoot, foreignScope, caller, {
        environment: recordEvalEnvironment,
      }),
    ).toBe(false);
    expect(
      evaluateExpression('status === 1', foreignRoot, foreignScope, caller, {
        environment: recordEvalEnvironment,
      }),
    ).toBe(false);
    expect(
      await evaluateCompiledExpressionAsync(compiled, execution, caller, {
        environment: recordEvalEnvironment,
      }),
    ).toBe(false);
    expect(
      await evaluateExpressionAsync('status === 1', execution, caller, {
        environment: recordEvalEnvironment,
      }),
    ).toBe(false);

    // An owning foreign CTX environment restores its correct semantic declaration.
    expect(
      evaluateCompiledExpression(sameTypeCompiled, foreignRoot, foreignScope, caller, {
        environment: recordEvalEnvironment,
      }),
    ).toBe(false);
    expect(
      evaluateCompiledExpression(sameTypeCompiled, foreignRoot, foreignScope, caller, {
        environment: foreignEnvironment,
      }),
    ).toBe(true);
    expect(
      evaluateExpression("status === 'active'", foreignRoot, foreignScope, caller, {
        environment: foreignEnvironment,
      }),
    ).toBe(true);
    expect(
      await evaluateCompiledExpressionAsync(compiled, execution, caller, {
        environment: foreignEnvironment,
      }),
    ).toBe(true);
    expect(
      await evaluateExpressionAsync('status === 1', execution, caller, {
        environment: foreignEnvironment,
      }),
    ).toBe(true);
    // The owning CTX wrapper must reject foreign roots rather than inspect roots to guess a mode.
    await expect(
      ctx.evaluateCompiledExpressionAsync(compiled, execution, caller),
    ).rejects.toThrow();

    foreignTree.set('ctx.ui.level.data.current.status', 2);
    expect(
      await evaluateCompiledExpressionAsync(compiled, execution, caller, {
        environment: foreignEnvironment,
      }),
    ).toBe(false);
    expect(JSON.stringify(compiled.ast)).toBe(astBefore);
  });
});
