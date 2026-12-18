import { describe, expect, it } from 'vitest';

import { compileExpression, ContextTreeRuntime } from '../src/index.js';

const caller = { source: 'test' as const, purpose: 'isolated Enum comparison contract' };

function fixture(initial: string | number = 'Active') {
  const root = {
    enums: {
      Status: {
        // Existing $enums indexing is by stored value. `name` retains the
        // registered member identity even when that index is numeric.
        values: {
          '1': { name: 'Active', value: 1 },
          '2': { name: 'Inactive', value: 2 },
        },
      },
    },
    ui: {
      level: {
        data: {
          original: { status: initial },
          current: { status: initial, other: 1, text: 'Active' },
        },
      },
    },
  };
  const ctx = new ContextTreeRuntime(root);
  ctx.registerDeclaredType('ctx.ui.level.data.original.status', 'enum.Status');
  ctx.registerDeclaredType('ctx.ui.level.data.current.status', 'enum.Status');
  const scopePath = 'ctx.ui.level.data.current';
  const sync = (expression: string) =>
    ctx.evaluateExpression(expression, ctx.get(scopePath), caller);
  const asyncValue = (expression: string) =>
    ctx.evaluateExpressionAsync(
      expression,
      { owner: 'test', root: ctx.root(), scope: ctx.get(scopePath), capabilities: [] },
      caller,
    );
  return { ctx, sync, asyncValue, scopePath };
}

describe('semantic CTX Enum equality, synthetic registry', () => {
  it('compares same-type strings case-insensitively and numbers directly', async () => {
    const { ctx, sync, asyncValue } = fixture();
    expect(sync("status === 'active'")).toBe(true);
    expect(sync("'ACTIVE' === status")).toBe(true);
    expect(sync("status !== 'inactive'")).toBe(true);
    expect(await asyncValue("status === 'aCtIvE'")).toBe(true);
    ctx.set('ctx.ui.level.data.current.status', 1);
    expect(sync('status === 1')).toBe(true);
    expect(sync('status === 2')).toBe(false);
    expect(await asyncValue('status === 1')).toBe(true);
  });

  it('translates only the operand using a registered member mapping', async () => {
    const { ctx, sync, asyncValue } = fixture();
    expect(sync('status === 1')).toBe(true);
    expect(sync('status === other')).toBe(true);
    expect(sync('status === 2')).toBe(false);
    expect(sync('status !== 2')).toBe(true);
    expect(sync('status IN [2, 1]')).toBe(true);
    expect(await asyncValue('status === 1')).toBe(true);
    ctx.set('ctx.ui.level.data.current.status', 1);
    expect(sync("status === 'ACTIVE'")).toBe(true);
    expect(sync("'active' === status")).toBe(true);
    expect(sync("status === 'INACTIVE'")).toBe(false);
    expect(await asyncValue("status === 'active'")).toBe(true);
  });

  it('uses LIVE values and JS types without recompilation or storing converted values', () => {
    const { ctx, sync } = fixture('Active');
    const expression = compileExpression('status === other');
    expect(
      ctx.evaluateCompiledExpression(expression, ctx.get('ctx.ui.level.data.current'), caller),
    ).toBe(true);
    ctx.set('ctx.ui.level.data.current.status', 2);
    expect(
      ctx.evaluateCompiledExpression(expression, ctx.get('ctx.ui.level.data.current'), caller),
    ).toBe(false);
    ctx.set('ctx.ui.level.data.current.other', 2);
    expect(
      ctx.evaluateCompiledExpression(expression, ctx.get('ctx.ui.level.data.current'), caller),
    ).toBe(true);
    expect(ctx.get('ctx.ui.level.data.current.status')).toBe(2);
    expect(ctx.describe('ctx.ui.level.data.current.status')?.type).toBe('enum.Status');
    expect(ctx.describe('ctx.ui.level.data.current.status')?.javascriptType).toBe('number');
    expect(sync("status === 'INACTIVE'")).toBe(true);
    ctx.set('ctx.ui.level.data.current.status', 'Active');
    expect(ctx.describe('ctx.ui.level.data.current.status')?.javascriptType).toBe('string');
  });

  it('does not validate `$enums` when declaring, parsing, or comparing the same JS type', () => {
    const { ctx, sync } = fixture();
    ctx.set('ctx.enums', {});
    const compiled = compileExpression("status === 'ACTIVE'");
    expect(
      ctx.evaluateCompiledExpression(compiled, ctx.get('ctx.ui.level.data.current'), caller),
    ).toBe(true);
    expect(sync('status === 1')).toBe(false);
    expect(sync("status === 'active'")).toBe(true);
    expect(ctx.get('ctx.ui.level.data.current.status')).toBe('Active');
  });

  it('does not change ordinary non-Enum equality or infer mappings from coincidental values', () => {
    const { ctx, sync } = fixture();
    expect(sync("text === 'active'")).toBe(false);
    expect(sync("text == 'active'")).toBe(false);
    expect(sync('other === 1')).toBe(true);
    expect(sync("other === '1'")).toBe(false);
    expect(sync("other == '1'")).toBe(true);
    expect(sync("status === '1'")).toBe(false);
    expect(sync("status === 'Unknown'")).toBe(false);
    ctx.registerDeclaredType('ctx.ui.level.data.current.status', 'enum.Unknown');
    expect(sync('status === 1')).toBe(false);
  });

  it('handles canonical runtime aliases and dynamic paths without changing Enum Type', () => {
    const root = {
      runtime: {
        entities: {},
        user: null,
        enums: { Status: { values: { '1': { name: 'Active', value: 1 } } } },
      },
      ui: { level: { data: { current: { status: 'Active' } } } },
    };
    const ctx = new ContextTreeRuntime(root);
    ctx.registerDeclaredType('ctx.ui.level.data.current.status', 'enum.Status');
    const scope = ctx.get('ctx.ui.level.data');
    expect(ctx.evaluateExpression("current.('status') === 1", scope, caller)).toBe(true);
    expect(ctx.evaluateExpression('$ui.level.data.current.status === 1', scope, caller)).toBe(true);
  });

  it('uses one compiled async expression across changes to the node JavaScript type', async () => {
    const { ctx, scopePath } = fixture();
    const compiled = compileExpression('status === 1');
    const evaluation = () =>
      ctx.evaluateCompiledExpressionAsync(
        compiled,
        { owner: 'test', root: ctx.root(), scope: ctx.get(scopePath), capabilities: [] },
        caller,
      );
    expect(await evaluation()).toBe(true);
    ctx.set(`${scopePath}.status`, 2);
    expect(await evaluation()).toBe(false);
    ctx.set(`${scopePath}.status`, 1);
    expect(await evaluation()).toBe(true);
  });

  it('resolves declared Enum types in the CTX-owned async API without caller wiring', async () => {
    const { ctx, scopePath } = fixture();
    const execution = {
      owner: 'test',
      root: ctx.root(),
      scope: ctx.get(scopePath),
      capabilities: [],
    };
    expect(await ctx.evaluateExpressionAsync('status === 1', execution, caller)).toBe(true);
    const compiled = compileExpression('status === 1');
    ctx.set(`${scopePath}.status`, 2);
    expect(await ctx.evaluateCompiledExpressionAsync(compiled, execution, caller)).toBe(false);
  });

  it('preserves original/current independent values and declared ownership', () => {
    const { ctx, sync } = fixture();
    expect(ctx.describe('ctx.ui.level.data.original.status')?.type).toBe('enum.Status');
    ctx.set('ctx.ui.level.data.current.status', 1);
    expect(ctx.get('ctx.ui.level.data.original.status')).toBe('Active');
    expect(sync('status === 1')).toBe(true);
    ctx.unregisterDeclaredType('ctx.ui.level.data.current.status');
    expect(sync("status === 'Active'")).toBe(false);
  });
});
