import { describe, expect, it } from 'vitest';
import {
  contextPathOf,
  ContextTreeRuntime,
  evaluateExpression,
  evaluateExpressionAsync,
  ExpressionEvaluationError,
  recordEvalEnvironment,
  resolveContextMember,
} from '../src/index.js';
import { identityAncestry } from '../src/values/identity-location.js';

const caller = { source: 'test' as const, purpose: 'Phase 03F diagnostic traversal purity' };
const options = { environment: recordEvalEnvironment };
const execution = (root: unknown, scope: unknown) => ({
  owner: '03f-synthetic',
  root,
  scope,
  capabilities: [] as const,
});

function rootWithUnrelatedAccessor(fields: object): { fields: object } {
  const root = {} as { fields: object };
  Object.defineProperty(root, 'unrelated', {
    enumerable: true,
    get() {
      throw new Error('An unrelated diagnostic getter must never execute');
    },
  });
  root.fields = fields;
  return root;
}

describe('Phase 03F — diagnostic identity is observational, not executable', () => {
  it('finds ordinary data paths without evaluating an unrelated throwing getter', () => {
    const fields = { total: { expression: 'base + 1', value: null }, base: 7 };
    const root = rootWithUnrelatedAccessor(fields);
    expect(contextPathOf(root, fields.total)).toBe('ctx.fields.total');
    expect(contextPathOf(root, fields)).toBe('ctx.fields');
  });

  it('evaluates calculated Fields with correct identity and scope in BOTH drivers', async () => {
    const fields = { total: { expression: 'base + 1', value: null }, base: 7 };
    const root = rootWithUnrelatedAccessor(fields);
    expect(evaluateExpression('total', root, fields, caller, options)).toBe(8);
    expect(await evaluateExpressionAsync('total', execution(root, fields), caller, options)).toBe(
      8,
    );
  });

  it('does not access even a harmless getter solely to discover a diagnostic path', () => {
    const target = { answer: 5 };
    let reads = 0;
    const root = {
      get accessorOnly() {
        reads++;
        return target;
      },
      ordinary: { target },
    };
    expect(contextPathOf(root, target)).toBe('ctx.ordinary.target');
    expect(reads).toBe(0);

    const getterOnly = {
      get branch() {
        reads++;
        return target;
      },
    };
    expect(contextPathOf(getterOnly, target)).toBeNull();
    expect(reads).toBe(0);
    // Lexical ancestor discovery is a separate, historically getter-aware
    // operation. A diagnostic-only fix must not silently change its behavior.
    expect(identityAncestry(getterOnly, target)).toEqual([getterOnly, target]);
    expect(reads).toBe(1);
  });

  it('preserves indexed array diagnostics and cycles without observing accessor slots', () => {
    const target = { value: 5 };
    const rows: unknown[] = [];
    Object.defineProperty(rows, '0', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('Unrelated array getter must not run');
      },
    });
    rows[1] = target;
    const root: { rows: unknown[]; self?: unknown } = { rows };
    root.self = root;
    expect(contextPathOf(root, target)).toBe('ctx.rows[1]');
  });

  it('does not evaluate semantic-array id/key accessors for diagnostic labels', () => {
    const row: Record<string, unknown> = { value: 17 };
    Object.defineProperty(row, 'id', {
      enumerable: true,
      get() {
        throw new Error('Diagnostic id getter must not run');
      },
    });
    const root = { rows: [row] };
    expect(contextPathOf(root, row)).toBe('ctx.rows[0]');
    Object.defineProperty(row, 'key', { enumerable: true, value: 'known', configurable: true });
    expect(contextPathOf(root, row)).toBe('ctx.rows.known');
  });

  it('does not eagerly read a lower-priority semantic key during ordinary lookup', () => {
    const row = {
      id: 'primary',
      get key() {
        throw new Error('key must not be read when id already matched');
      },
    };
    expect(resolveContextMember([row], 'primary')).toBe(row);
  });

  it('preserves declared-type ownership for getter-backed CTX levels', () => {
    const level = { choice: 'Active' };
    let reads = 0;
    const root = {
      get external() {
        reads++;
        return level;
      },
    };
    const ctx = new ContextTreeRuntime(root);
    ctx.registerDeclaredType('ctx.external.choice', 'enum.Status');
    const beforeDiagnostic = reads;
    expect(contextPathOf(root, level)).toBeNull();
    expect(reads).toBe(beforeDiagnostic);
    expect(ctx.declaredTypeOfMember(level, 'choice')).toBe('enum.Status');
    expect(contextPathOf(root, level, 'semantic-owner')).toBe('ctx.external');
  });

  it('preserves real getter errors on DIRECT expression member access', async () => {
    const root = rootWithUnrelatedAccessor({});
    expect(() => evaluateExpression('unrelated', root, root, caller, options)).toThrow();
    await expect(
      evaluateExpressionAsync('unrelated', execution(root, root), caller, options),
    ).rejects.toThrow();
  });

  it('keeps lexical ancestry through good getter edges while skipping inaccessible siblings', () => {
    const child = { sibling: 19 };
    const root = Object.defineProperties(
      {},
      {
        broken: {
          enumerable: true,
          get() {
            throw new Error('Unrelated ancestry getter');
          },
        },
        branch: {
          enumerable: true,
          get() {
            return child;
          },
        },
      },
    ) as Record<string, unknown>;
    expect(identityAncestry(root, child)).toEqual([root, child]);
    expect(evaluateExpression('sibling', root, child, caller, options)).toBe(19);
  });

  it('reports actual nested calculation failure, not an unrelated diagnostic getter', async () => {
    const fields = { total: { expression: 'missing + 1', value: null } };
    const root = rootWithUnrelatedAccessor(fields);
    for (const asynchronous of [false, true]) {
      let error: unknown;
      try {
        if (asynchronous)
          await evaluateExpressionAsync('total', execution(root, fields), caller, options);
        else evaluateExpression('total', root, fields, caller, options);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ExpressionEvaluationError);
      const failure = error as ExpressionEvaluationError;
      expect(failure.expression).toBe('missing + 1');
      expect(failure.variablePath).toBe('missing');
      expect(failure.evaluationChain).toEqual(['ctx.fields.total']);
    }
  });
});
