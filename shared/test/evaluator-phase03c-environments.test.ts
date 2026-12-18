import { describe, expect, it } from 'vitest';
import {
  ContextTreeRuntime,
  CtxEvalEnvironment,
  MODERN_CTX_ALIASES,
  compileExpression,
  evaluateCompiledExpression,
  evaluateCompiledExpressionAsync,
  evaluateExpression,
  evaluateExpressionAsync,
  recordEvalEnvironment,
} from '../src/index.js';
import { resolveStructuralMember } from '../src/values/structural-lookup.js';

const caller = { source: 'test' as const, purpose: 'Phase 03C environment separation' };
const execution = (root: unknown, scope: unknown) => ({
  owner: 'phase03c',
  root,
  scope,
  capabilities: [] as const,
});

async function recordBoth(expression: string, root: unknown, scope: unknown, expected: unknown) {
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
) {
  expect(tree.evaluateExpression(expression, scope, caller)).toEqual(expected);
  expect(
    await tree.evaluateExpressionAsync(expression, execution(tree.root(), scope), caller),
  ).toEqual(expected);
}

describe('Phase 03C — neutral record vs owning CTX resolution', () => {
  it('resolves absolute and lexical record paths with independent root and scope', async () => {
    const root = {
      metadata: { currency: 'EUR' },
      fields: { amount: { value: 17 }, fee: { value: 3 } },
    };
    await recordBoth('$.metadata.currency', root, root.fields, 'EUR');
    await recordBoth('$.fields.amount + fee', root, root.fields, 20);
    await recordBoth('amount + fee', root, root.fields, 20);
    await recordBoth('$.fields.fee.value', root, root.fields, 3);
  });

  it('does not treat record-owned names as aliases even on a marked root', async () => {
    const root = {
      [MODERN_CTX_ALIASES]: true,
      runtime: { user: { name: 'CTX' }, entities: { A: { id: 9 } }, enums: {} },
      user: { name: 'RECORD' },
      entities: { A: { id: 3 } },
    };
    await recordBoth('user.name', root, root, 'RECORD');
    await recordBoth('$.entities.A.id', root, root, 3);
    const tree = new ContextTreeRuntime(root);
    await ctxBoth('user.name', tree, root, 'CTX');
    await ctxBoth('$.entities.A.id', tree, root, 9);
  });

  it('rejects CTX selectors in the record environment and retains them in the CTX environment', async () => {
    const root = {
      ui: {
        level: {
          control: { host: 'page', kind: 'entry', entityName: 'Example' },
          data: { current: { price: 7 } },
          state: { enabled: true },
        },
      },
    };
    const scope = root.ui.level.data.current;
    const tree = new ContextTreeRuntime(root);
    for (const [expression, result] of [
      ['#data.current.price', 7],
      ['#control.entityName', 'Example'],
      ['#state.enabled', true],
    ] as const) {
      await ctxBoth(expression, tree, scope, result);
      const options = { environment: recordEvalEnvironment };
      expect(() => evaluateExpression(expression, root, scope, caller, options)).toThrow();
      await expect(
        evaluateExpressionAsync(expression, execution(root, scope), caller, options),
      ).rejects.toThrow();
    }
  });

  it('preserves nearest UI selector ownership and active flow-step fallback', async () => {
    const root = {
      ui: {
        level: {
          control: { host: 'page', kind: 'list', id: 'parent' },
          data: { value: 1 },
          nested: {
            control: { host: 'popup', kind: 'entry', id: 'child' },
            data: { value: 2 },
            record: { x: 4 },
          },
        },
      },
      flow: {
        control: { currentStep: { value: 'ctx.flow.steps.first' } },
        steps: { first: { control: { host: 'flow', kind: 'step' }, name: 'FIRST' } },
      },
    };
    const tree = new ContextTreeRuntime(root);
    await ctxBoth('#data.value', tree, root.ui.level.nested.record, 2);
    await ctxBoth('#control.id', tree, root.ui.level.nested.record, 'child');
    await ctxBoth('#flowstep.name', tree, root.ui.level.nested.record, 'FIRST');
    await ctxBoth('#', tree, root.ui.level.nested.record, root.ui.level.nested);
  });

  it('preserves dynamic, optional and keyed-member semantics under both environments', async () => {
    const root = {
      rows: [
        { id: 'A', value: { score: 4 } },
        { key: 'B', value: { score: 9 } },
      ],
      key: 'B',
    };
    await recordBoth('rows.(key).score', root, root, 9);
    await recordBoth('rows.A.score', root, root, 4);
    await recordBoth('rows.MISSING?.score', root, root, null);
    const tree = new ContextTreeRuntime(root);
    await ctxBoth('rows.(key).score', tree, root, 9);
  });

  it('prevents foreign-request data from reaching record predicates through lexical fallback', async () => {
    const shared = {
      api: {
        A: { token: 'A_SECRET', row: { amount: 3 } },
        B: { token: 'B_SECRET', row: { amount: 6 } },
      },
    };
    const row = shared.api.A.row;
    await recordBoth('amount', row, row, 3);
    for (const expression of ['$.api.B.token', 'token', '$api.B.token']) {
      expect(() =>
        evaluateExpression(expression, row, row, caller, { environment: recordEvalEnvironment }),
      ).toThrow();
      await expect(
        evaluateExpressionAsync(expression, execution(row, row), caller, {
          environment: recordEvalEnvironment,
        }),
      ).rejects.toThrow();
    }
  });

  it('preserves request-lexical ancestry with owning CTX expression evaluation', async () => {
    const root = {
      api: {
        requestA: {
          user: { role: 'Admin' },
          operation: { data: { marker: 8 }, row: { amount: 4 } },
        },
        requestB: { user: { role: 'Guest' } },
      },
    };
    const tree = new ContextTreeRuntime(root);
    await ctxBoth(
      "user.role === 'Admin' && data.marker === 8",
      tree,
      root.api.requestA.operation,
      true,
    );
    await ctxBoth('$.api.requestB.user.role', tree, root.api.requestA.operation, 'Guest');
    // Absolute visibility follows the supplied root and authorization policy, NOT environment labels.
    await recordBoth('$.api.requestB.user.role', root, root.api.requestA.operation, 'Guest');
  });

  it('keeps temporary UI facts and explicit CTX aliases independent of selector anchoring', async () => {
    const root = {
      [MODERN_CTX_ALIASES]: true,
      runtime: { user: { fields: { id: { value: 'user-A' } } }, entities: {}, enums: {} },
      ui: {
        level: { control: { host: 'page', kind: 'entry' }, data: { record: { id: 'user-A' } } },
      },
    };
    const facts = { id: 'user-A' };
    const tree = new ContextTreeRuntime(root);
    await ctxBoth('id === $user.fields.id.value', tree, facts, true);
    expect(() => tree.evaluateExpression('#control.host', facts, caller)).toThrow();
  });

  it('isolates two simultaneous compiled calculations without shared policy or AST mutations', async () => {
    const compiled = compileExpression('$.record.amount + fee');
    const left = { record: { amount: 4 }, fees: { fee: 1 } };
    const right = { record: { amount: 11 }, fees: { fee: 9 } };
    const ast = JSON.stringify(compiled.ast);
    const options = { environment: recordEvalEnvironment };
    const [a, b] = await Promise.all([
      evaluateCompiledExpressionAsync(compiled, execution(left, left.fees), caller, options),
      evaluateCompiledExpressionAsync(compiled, execution(right, right.fees), caller, options),
    ]);
    expect([a, b]).toEqual([5, 20]);
    expect(evaluateCompiledExpression(compiled, left, left.fees, caller, options)).toBe(5);
    expect(JSON.stringify(compiled.ast)).toBe(ast);
  });

  it('rejects foreign CTX roots instead of silently guessing a record environment', async () => {
    const one = new ContextTreeRuntime({ fields: { amount: 2 } });
    const other = { fields: { amount: 6 } };
    await expect(
      one.evaluateExpressionAsync('$.fields.amount', execution(other, other.fields), caller),
    ).rejects.toThrow();
    await recordBoth('$.fields.amount', other, other.fields, 6);
    const foreign = new ContextTreeRuntime(other);
    await ctxBoth('$.fields.amount', foreign, other.fields, 6);
  });

  it('does not duplicate the canonical member alias table inside the CTX environment', () => {
    const root = {
      [MODERN_CTX_ALIASES]: true,
      runtime: { user: { id: 'modern' }, entities: {}, enums: {} },
      user: { id: 'old' },
    };
    const environment = new CtxEvalEnvironment(new ContextTreeRuntime(root));
    const compiled = compileExpression('user.id');
    expect(evaluateCompiledExpression(compiled, root, root, caller, { environment })).toBe(
      'modern',
    );
    expect(resolveStructuralMember(root, 'user')).toBe(root.user);
    expect(
      evaluateCompiledExpression(compiled, root, root, caller, {
        environment: recordEvalEnvironment,
      }),
    ).toBe('old');
  });
});
