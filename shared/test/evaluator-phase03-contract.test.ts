import { describe, expect, it } from 'vitest';

import {
  compileExpression,
  contextPointer,
  ContextTreeRuntime,
  evaluateCompiledExpression,
  evaluateCompiledExpressionAsync,
  evaluateExpression,
  evaluateExpressionAsync,
  type ExpressionDiagnostic,
} from '../src/index.js';

/** Phase 03A: artificial values only; no production UIS metadata or implementation internals. */
const caller = { source: 'test' as const, purpose: 'Phase 03A extraction contracts' };
const execution = (root: unknown, scope: unknown) => ({
  owner: 'phase03a-synthetic',
  root,
  scope,
  capabilities: [] as const,
});

async function expectBoth(
  expression: string,
  root: unknown,
  scope: unknown,
  expected: unknown,
): Promise<void> {
  expect(evaluateExpression(expression, root, scope, caller)).toEqual(expected);
  expect(await evaluateExpressionAsync(expression, execution(root, scope), caller)).toEqual(
    expected,
  );
}

async function expectBothFail(
  expression: string,
  root: unknown,
  scope: unknown,
  options: { relativeScopeOnly?: boolean } = {},
): Promise<void> {
  const compiled = compileExpression(expression);
  expect(() => evaluateCompiledExpression(compiled, root, scope, caller, options)).toThrow();
  await expect(
    evaluateCompiledExpressionAsync(compiled, execution(root, scope), caller, options),
  ).rejects.toThrow();
}

describe('Phase 03A — resolution/Field interpretation characterization', () => {
  it('preserves stored scalar Field unwrapping and explicit `.value` introspection', async () => {
    const root = { record: { price: { value: 4 } } };
    await expectBoth('price + 1', root, root.record, 5);
    await expectBoth('price.value + 1', root, root.record, 5);
    root.record.price.value = 8;
    await expectBoth('price + 1', root, root.record, 9);
  });

  it('prefers a direct nested member before falling transparently through `.value`', async () => {
    const root = {
      permissions: {
        create: false,
        value: { create: true, read: true },
      },
    };
    await expectBoth('permissions.create', root, root, false);
    await expectBoth('permissions.read', root, root, true);
    await expectBoth('permissions.value.create', root, root, true);
  });

  it('preserves explicit `.option`, `.options`, `.expression`, and pointer navigation', async () => {
    const root = {
      status: { value: 'active', option: { canEdit: true }, options: [{ code: 'active' }] },
      total: { value: 7, expression: 'status.value == "active" ? 7 : 0' },
      mode: contextPointer({ selected: 'edit' }),
    };
    await expectBoth('status.option.canEdit', root, root, true);
    await expectBoth('status.options[0].code', root, root, 'active');
    await expectBoth('total.expression', root, root, 'status.value == "active" ? 7 : 0');
    await expectBoth('total.value', root, root, 7);
    await expectBoth('mode.selected', root, root, 'edit');
    await expectBoth('mode.value.selected', root, root, 'edit');
  });

  it('searches ancestors only for the first lexical identifier, never for a missing descendant', async () => {
    const root = {
      fallback: 7,
      details: { price: 90 },
      child: { own: 2, details: {} },
    };
    await expectBoth('own + fallback', root, root.child, 9);
    await expectBothFail('details.price', root, root.child);
    await expectBothFail('fallback + 1', root, root.child, { relativeScopeOnly: true });
  });

  it('resolves keyed collections, positional indices, and dynamic members in the same scope', async () => {
    const root = {
      rows: [
        { id: 'A', score: 10 },
        { key: 'B', score: 20 },
        { id: 'C', score: 30 },
      ],
      selected: 'B',
      index: 0,
    };
    await expectBoth('rows[0].score', root, root, 10);
    await expectBoth('rows.A.score', root, root, 10);
    await expectBoth('rows.B.score', root, root, 20);
    await expectBoth('rows.(selected).score', root, root, 20);
    await expectBoth('rows.(index).score', root, root, 10);
    root.selected = 'C';
    await expectBoth('rows.(selected).score', root, root, 30);
  });

  it('short-circuits optional paths, but rejects non-optional missing members', async () => {
    const root = { record: { nullable: null, id: 2 }, records: [{ id: 1 }] };
    await expectBoth('record.missing?.name', root, root, null);
    await expectBoth('record.nullable?.name', root, root, null);
    await expectBoth('records[9]?.id', root, root, null);
    await expectBothFail('record.missing', root, root);
  });

  it('rejects invalid dynamic member types consistently in sync and async modes', async () => {
    const root = { record: { a: 1 }, emptyKey: '', negativeIndex: -1, boolKey: false };
    for (const expression of ['record.(emptyKey)', 'record.(negativeIndex)', 'record.(boolKey)']) {
      await expectBothFail(expression, root, root);
    }
  });

  it('evaluates nested calculated Fields in the resolved owner scope', async () => {
    const root = {
      group: {
        seed: 3,
        first: { value: null as number | null, expression: 'seed + 1' },
        second: { value: null as number | null, expression: 'first * 2' },
      },
    };
    const compiled = compileExpression('group.second');
    const ast = JSON.stringify(compiled.ast);
    expect(evaluateCompiledExpression(compiled, root, root, caller)).toBe(8);
    expect(await evaluateCompiledExpressionAsync(compiled, execution(root, root), caller)).toBe(8);
    root.group.seed = 8;
    expect(evaluateCompiledExpression(compiled, root, root, caller)).toBe(18);
    expect(await evaluateCompiledExpressionAsync(compiled, execution(root, root), caller)).toBe(18);
    expect(JSON.stringify(compiled.ast)).toBe(ast);
  });

  it('anchors recursive calculation re-entry to the active Field materialized value', async () => {
    const root = {
      fields: {
        a: { value: 10, expression: 'b + 1' },
        b: { value: null as number | null, expression: 'a + 1' },
      },
    };
    await expectBoth('a', root, root.fields, 12);
    root.fields.a.value = 20;
    await expectBoth('a', root, root.fields, 22);
  });

  it('does not conflate separate Field object identities with identical expressions', async () => {
    const root = {
      left: { seed: 1, result: { value: null, expression: 'seed + 1' } },
      right: { seed: 8, result: { value: null, expression: 'seed + 1' } },
    };
    await expectBoth('left.result + right.result', root, root, 11);
    root.right.seed = 12;
    await expectBoth('left.result + right.result', root, root, 15);
  });

  it('preserves the caller-selected calculated scope policy until explicitly redesigned', async () => {
    const root = {
      price: 4,
      fields: { total: { value: null as number | null, expression: 'price + 1' } },
    };
    await expectBoth('total', root, root.fields, 5);
    await expectBothFail('total', root, root.fields, { relativeScopeOnly: true });
  });

  it('preserves detached nested diagnostic expression and identity-based Field path', async () => {
    const root = {
      fields: {
        a: { value: null as number | null, expression: 'b + 1' },
        b: { value: null as number | null, expression: 'unknownPhase03 + 1' },
      },
    };
    const sync: ExpressionDiagnostic[] = [];
    const asyncDiagnostics: ExpressionDiagnostic[] = [];
    const compiled = compileExpression('a');
    expect(() =>
      evaluateCompiledExpression(compiled, root, root.fields, caller, {
        diagnosticSink: (diagnostic) => sync.push(diagnostic),
      }),
    ).toThrow();
    await expect(
      evaluateCompiledExpressionAsync(compiled, execution(root, root.fields), caller, {
        diagnosticSink: (diagnostic) => asyncDiagnostics.push(diagnostic),
      }),
    ).rejects.toThrow();
    for (const diagnostic of [sync[0], asyncDiagnostics[0]]) {
      expect(diagnostic?.expression).toBe('unknownPhase03 + 1');
      expect(diagnostic?.variablePath).toBe('unknownPhase03');
      expect(diagnostic?.evaluationChain).toEqual(['ctx.fields.a', 'ctx.fields.b']);
    }
  });

  it('keeps concurrent async roots and evaluations isolated when reusing a compiled AST', async () => {
    const compiled = compileExpression('result + adjustment');
    const ast = JSON.stringify(compiled.ast);
    const first = {
      adjustment: 2,
      fields: { result: { value: null, expression: 'seed * 2' }, seed: { value: 3 } },
    };
    const second = {
      adjustment: 8,
      fields: { result: { value: null, expression: 'seed * 2' }, seed: { value: 5 } },
    };
    const [a, b] = await Promise.all([
      evaluateCompiledExpressionAsync(compiled, execution(first, first.fields), caller),
      evaluateCompiledExpressionAsync(compiled, execution(second, second.fields), caller),
    ]);
    expect(a).toBe(8);
    expect(b).toBe(18);
    expect(JSON.stringify(compiled.ast)).toBe(ast);
    first.fields.seed.value = 9;
    expect(evaluateCompiledExpression(compiled, first, first.fields, caller)).toBe(20);
    expect(
      await evaluateCompiledExpressionAsync(compiled, execution(second, second.fields), caller),
    ).toBe(18);
  });

  it('preserves owned CTX wrapper resolution for a nested Field and its diagnostic context', async () => {
    const root = {
      ui: {
        level: {
          control: { host: 'page', kind: 'entry' },
          data: {
            current: { input: { value: 4 }, result: { value: null, expression: 'input + 1' } },
          },
        },
      },
    };
    const tree = new ContextTreeRuntime(root);
    const current = root.ui.level.data.current;
    const compiled = compileExpression('#data.current.result');
    expect(tree.evaluateCompiledExpression(compiled, current, caller)).toBe(5);
    expect(
      await tree.evaluateCompiledExpressionAsync(compiled, execution(root, current), caller),
    ).toBe(5);
    current.input.value = 9;
    expect(tree.evaluateCompiledExpression(compiled, current, caller)).toBe(10);
    expect(
      await tree.evaluateCompiledExpressionAsync(compiled, execution(root, current), caller),
    ).toBe(10);
  });
});
