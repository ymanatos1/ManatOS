import { describe, expect, it } from 'vitest';
import {
  ContextTreeRuntime,
  CtxEvalEnvironment,
  contextPathOf,
  evaluateExpression,
  evaluateExpressionAsync,
  ExpressionEvaluationError,
  recordEvalEnvironment,
  type IEvalEnvironment,
  type ExpressionDiagnostic,
} from '../src/index.js';
import { identityPathOf } from '../src/values/identity-location.js';

const caller = {
  source: 'test' as const,
  purpose: 'Phase 03 closure — environment-owned diagnostics',
};
const execution = (root: unknown, scope: unknown) => ({
  owner: '03-closure-synthetic',
  root,
  scope,
  capabilities: [] as const,
});

function errorFrom(operation: () => unknown): ExpressionEvaluationError {
  try {
    operation();
  } catch (error) {
    expect(error).toBeInstanceOf(ExpressionEvaluationError);
    return error as ExpressionEvaluationError;
  }
  throw new Error('Expected an ExpressionEvaluationError');
}

async function asyncErrorFrom(
  operation: () => Promise<unknown>,
): Promise<ExpressionEvaluationError> {
  try {
    await operation();
  } catch (error) {
    expect(error).toBeInstanceOf(ExpressionEvaluationError);
    return error as ExpressionEvaluationError;
  }
  throw new Error('Expected an ExpressionEvaluationError');
}

describe('Phase 03 closure — diagnostic identity is environment-owned', () => {
  it('preserves identical historical record and CTX diagnostics for ordinary paths', () => {
    const child = { value: 12 };
    const root = { rows: [{ id: 'abc-123', child }], odd: { name: true } };
    const expected = 'ctx.rows["abc-123"].child';
    const env = new CtxEvalEnvironment(new ContextTreeRuntime(root));
    expect(identityPathOf(root, child)).toBe(expected);
    expect(contextPathOf(root, child)).toBe(expected);
    expect(recordEvalEnvironment.diagnosticPathOf?.(root, child)).toBe(expected);
    expect(env.diagnosticPathOf(root, child)).toBe(expected);
    expect(identityPathOf(root, root.odd)).toBe('ctx.odd');
    expect(identityPathOf(root, { value: 12 })).toBeNull();
    expect(identityPathOf(7, 7)).toBe('ctx');
  });

  it('preserves non-identifier object names and first-discovered shared references', () => {
    const same = { value: 9 };
    const root = { 'bad-key': { same }, right: { same } };
    expect(identityPathOf(root, same)).toBe('ctx.bad-key.same');
    expect(contextPathOf(root, same)).toBe('ctx.bad-key.same');
  });

  it('keeps getter-free diagnostics distinct from semantic CTX type ownership', () => {
    const owner = { status: 'Enabled' };
    let reads = 0;
    const root = {
      get branch() {
        reads++;
        return owner;
      },
    };
    const tree = new ContextTreeRuntime(root);
    tree.registerDeclaredType('ctx.branch.status', 'enum.Status');
    const ctxEnv = new CtxEvalEnvironment(tree);
    // ContextTreeRuntime initialization may inspect the root. Only the
    // observational diagnostic operation itself must avoid getter reads.
    const beforeDiagnostic = reads;
    expect(ctxEnv.diagnosticPathOf(root, owner)).toBeNull();
    expect(identityPathOf(root, owner)).toBeNull();
    expect(reads).toBe(beforeDiagnostic);
    expect(contextPathOf(root, owner, 'semantic-owner')).toBe('ctx.branch');
    expect(tree.declaredTypeOfMember(owner, 'status')).toBe('enum.Status');
    expect(reads).toBeGreaterThan(0);
  });

  it('uses a custom environment diagnostic hook with its original this binding in sync and async', async () => {
    const fields = {
      a: { value: null, expression: 'b + 1' },
      b: { value: null, expression: 'missing + 1' },
    };
    const root = { fields };
    let calls = 0;
    const env: IEvalEnvironment = {
      ...recordEvalEnvironment,
      diagnosticPathOf(this: IEvalEnvironment, _root: unknown, target: unknown): string | null {
        expect(this).toBe(env);
        calls++;
        if (target === fields.a) return 'custom.a';
        if (target === fields.b) return 'custom.b';
        if (target === fields) return 'custom.fields';
        return null;
      },
    };
    for (const asynchronous of [false, true]) {
      const diagnostics: ExpressionDiagnostic[] = [];
      const options = {
        environment: env,
        diagnosticSink: (item: ExpressionDiagnostic) => diagnostics.push(item),
      };
      const error = asynchronous
        ? await asyncErrorFrom(() =>
            evaluateExpressionAsync('a', execution(root, fields), caller, options),
          )
        : errorFrom(() => evaluateExpression('a', root, fields, caller, options));
      expect(error.expression).toBe('missing + 1');
      expect(error.variablePath).toBe('missing');
      expect(error.evaluationChain).toEqual(['custom.a', 'custom.b']);
      const top = diagnostics.find((item) => item.phase === 'evaluate');
      expect(top?.currentContextPath).toBe('custom.fields');
      expect(top?.evaluationChain).toEqual(['custom.a', 'custom.b']);
    }
    expect(calls).toBeGreaterThan(0);
  });

  it('keeps the old ctx.* spelling for custom environments that omit a diagnostic hook', async () => {
    const fields = { total: { value: null, expression: 'missing + 1' } };
    const root = { fields };
    // This custom environment explicitly opts into record Field descriptions,
    // but does not opt into custom diagnostic formatting.
    const env: IEvalEnvironment = {
      resolveVariable: recordEvalEnvironment.resolveVariable,
      resolveVariableAsync: recordEvalEnvironment.resolveVariableAsync,
      describeValue(value, owner) {
        const describe = recordEvalEnvironment.describeValue;
        return describe ? describe(value, owner) : { kind: 'ordinary', value };
      },
    };
    const errors = [
      errorFrom(() => evaluateExpression('total', root, fields, caller, { environment: env })),
      await asyncErrorFrom(() =>
        evaluateExpressionAsync('total', execution(root, fields), caller, { environment: env }),
      ),
    ];
    for (const error of errors) expect(error.evaluationChain).toEqual(['ctx.fields.total']);
  });

  it('keeps calculated fallback labels for identities unattached to the supplied root', async () => {
    const field = { value: null, expression: 'missing + 1' };
    const foreign = { field };
    const root = { unrelated: true };
    for (const asynchronous of [false, true]) {
      const error = asynchronous
        ? await asyncErrorFrom(() =>
            evaluateExpressionAsync('field', execution(root, foreign), caller, {
              environment: recordEvalEnvironment,
            }),
          )
        : errorFrom(() =>
            evaluateExpression('field', root, foreign, caller, {
              environment: recordEvalEnvironment,
            }),
          );
      expect(error.evaluationChain).toEqual(['<calculated:missing + 1>']);
    }
  });

  it('does not use diagnostic-path callbacks for ordinary successful reads', async () => {
    const root = { count: 4 };
    const env: IEvalEnvironment = {
      ...recordEvalEnvironment,
      diagnosticPathOf() {
        throw new Error('diagnostic path should not be needed on a successful plain read');
      },
    };
    expect(evaluateExpression('count + 1', root, root, caller, { environment: env })).toBe(5);
    expect(
      await evaluateExpressionAsync('count + 1', execution(root, root), caller, {
        environment: env,
      }),
    ).toBe(5);
  });

  it('preserves inaccessible getter safety for calculated-field diagnostic paths', async () => {
    const fields = { total: { value: null, expression: 'base + 1' }, base: 8 };
    const root = Object.defineProperties(
      { fields },
      {
        noisy: {
          enumerable: true,
          get() {
            throw new Error('unrelated getter');
          },
        },
      },
    );
    expect(
      evaluateExpression('total', root, fields, caller, { environment: recordEvalEnvironment }),
    ).toBe(9);
    expect(
      await evaluateExpressionAsync('total', execution(root, fields), caller, {
        environment: recordEvalEnvironment,
      }),
    ).toBe(9);
  });

  it('does not change calculated recursion identity or live materialized fallback', async () => {
    const fields = { total: { value: 10, expression: 'total + 1' } };
    const root = { fields };
    expect(
      evaluateExpression('total', root, fields, caller, { environment: recordEvalEnvironment }),
    ).toBe(11);
    fields.total.value = 20;
    expect(
      await evaluateExpressionAsync('total', execution(root, fields), caller, {
        environment: recordEvalEnvironment,
      }),
    ).toBe(21);
  });
});
