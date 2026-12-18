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
} from '../src/index.js';

/**
 * Permanent, artificial-data regression contracts for the ManatOS evaluator.
 * These run with the ordinary shared Vitest suite on every future release.
 *
 * Core execution owns operators. An environment may supply declaration and
 * preparation semantics, but a JavaScript string inside a materialized array
 * is data, NEVER an implicit reference to a CTX variable.
 *
 * Baseline IN: the evaluator first evaluates/materializes the entire RHS
 * expression as a real JS array; array-literal item expressions run in source
 * order. Then comparisons short-circuit left-to-right. A variable holding an
 * already materialized array retains that exact array identity. Future
 * environment preparation must return the SAME array when no change is
 * required; if any member must change, preparation must not mutate its input.
 *
 * Integrated 04C retains independent declared-type provenance only for
 * reached RHS array-literal candidates, without inspecting or altering raw
 * already-materialized array contents.
 */
const caller = {
  source: 'test' as const,
  purpose: 'permanent operator/operand semantics regression',
};
const execution = (root: unknown, scope: unknown) => ({
  owner: 'permanent-synthetic-operator-test',
  root,
  scope,
  capabilities: [] as const,
});

function record(root: Record<string, unknown>) {
  const compiled = (source: string) => compileExpression(source);
  return {
    compiled,
    sync(source: string) {
      return evaluateCompiledExpression(compiled(source), root, root, caller, {
        environment: recordEvalEnvironment,
      });
    },
    async asyncValue(source: string) {
      return evaluateCompiledExpressionAsync(compiled(source), execution(root, root), caller, {
        environment: recordEvalEnvironment,
      });
    },
  };
}

function ctxFixture() {
  const root = {
    enums: {
      Status: {
        values: {
          '1': { name: 'Active', value: 1 },
          '2': { name: 'Paused', value: 2 },
        },
      },
      Other: {
        values: {
          '7': { name: 'Active', value: 7 },
        },
      },
    },
    ui: {
      level: {
        data: {
          original: { status: 'Active' as string | number },
          current: {
            status: 'Active' as string | number,
            otherStatus: 1 as string | number,
            plainNumber: 1,
            plainText: 'Active',
            key: 'status',
            candidateArray: ['Active', 1, 2] as unknown[],
            field: { value: 'Active' as string | number },
            chosen: true,
            calculated: { value: null as unknown, expression: 'plainNumber + 1' },
          },
        },
      },
    },
  };
  const ctx = new ContextTreeRuntime(root);
  ctx.registerDeclaredType('ctx.ui.level.data.original.status', 'enum.Status');
  ctx.registerDeclaredType('ctx.ui.level.data.current.status', 'enum.Status');
  ctx.registerDeclaredType('ctx.ui.level.data.current.otherStatus', 'enum.Other');
  ctx.registerDeclaredType('ctx.ui.level.data.current.field', 'enum.Status');
  const scope = root.ui.level.data.current;
  const sync = (source: string) =>
    ctx.evaluateCompiledExpression(compileExpression(source), scope, caller);
  const asyncValue = (source: string) =>
    ctx.evaluateCompiledExpressionAsync(
      compileExpression(source),
      execution(ctx.root(), scope),
      caller,
    );
  return { ctx, root, scope, sync, asyncValue };
}

describe('permanent ordinary-operator baseline: synthetic records', () => {
  it('keeps ordinary strict and loose equality distinct, in sync and async', async () => {
    const sample = record({ count: 1, text: '1', upper: 'Active', lower: 'active' });
    for (const [expression, expected] of [
      ['count == text', true],
      ['count === text', false],
      ['count != text', false],
      ['count !== text', true],
      ['upper == lower', false],
      ['upper === lower', false],
      ['count IN [0, 1]', true],
      ["count IN ['1']", false],
    ] as const) {
      expect(sample.sync(expression)).toBe(expected);
      expect(await sample.asyncValue(expression)).toBe(expected);
    }
  });

  it('leaves arithmetic, bitwise, relational and logical behavior independently owned by core', async () => {
    const sample = record({ first: 9, second: 3 });
    const cases: readonly (readonly [string, unknown])[] = [
      ['first + second', 12],
      ['first - second', 6],
      ['first * second', 27],
      ['first / second', 3],
      ['first % second', 0],
      ['first > second', true],
      ['first << 1', 18],
      ['first & second', 1],
      ['first === second', false],
      ['false && missing', false],
      ['true || missing', true],
      ['4 ?? missing', 4],
    ];
    for (const [expression, expected] of cases) {
      expect(sample.sync(expression)).toBe(expected);
      expect(await sample.asyncValue(expression)).toBe(expected);
    }
  });

  it('requires a genuine array on the IN right-hand side', async () => {
    const sample = record({ value: 2, nonArray: '2', scalar: 2 });
    expect(() => sample.sync('value IN nonArray')).toThrow('IN requires an array');
    await expect(sample.asyncValue('value IN scalar')).rejects.toThrow('IN requires an array');
  });

  it('materializes array-literal variables and computed expressions before IN comparisons', async () => {
    const sample = record({ value: 6, a: 2, b: 3, c: 5 });
    const expression = 'value IN [a, b * 2, c]';
    const compiled = compileExpression(expression);
    expect(compiled.ast.kind).toBe('binary');
    if (compiled.ast.kind !== 'binary') throw new Error('unexpected compiler AST');
    expect(compiled.ast.operator).toBe('IN');
    expect(compiled.ast.right.kind).toBe('array');
    expect(sample.sync(expression)).toBe(true);
    expect(await sample.asyncValue(expression)).toBe(true);
  });

  it('does not skip a failing later RHS expression merely because an earlier candidate matches', async () => {
    const sample = record({ needle: 1 });
    // RHS construction is eager. Only subsequent membership comparisons may
    // short-circuit; otherwise a missing variable could be hidden by a match.
    expect(() => sample.sync('needle IN [needle, missing]')).toThrow(
      'Expression variable not found',
    );
    await expect(sample.asyncValue('needle IN [needle, missing]')).rejects.toThrow(
      'Expression variable not found',
    );
  });

  it('evaluates RHS literal item expressions eagerly and in order before membership', async () => {
    const reads: string[] = [];
    const root = {
      get needle() {
        reads.push('left');
        return 1;
      },
      get first() {
        reads.push('first');
        return 1;
      },
      get second() {
        reads.push('second');
        return 2;
      },
    };
    const sync = () =>
      evaluateExpression('needle IN [first, second]', root, root, caller, {
        environment: recordEvalEnvironment,
      });
    const asyncValue = () =>
      evaluateExpressionAsync('needle IN [first, second]', execution(root, root), caller, {
        environment: recordEvalEnvironment,
      });
    expect(sync()).toBe(true);
    expect(reads).toEqual(['left', 'first', 'second']);
    reads.length = 0;
    expect(await asyncValue()).toBe(true);
    expect(reads).toEqual(['left', 'first', 'second']);
  });

  it('preserves an already materialized RHS array reference and never mutates it', async () => {
    const values = [1, 'Active', 2];
    const sample = record({ needle: 1, values });
    expect(sample.sync('values')).toBe(values);
    expect(await sample.asyncValue('values')).toBe(values);
    expect(sample.sync('needle IN values')).toBe(true);
    expect(await sample.asyncValue('needle IN values')).toBe(true);
    expect(sample.sync('values')).toBe(values);
    expect(values).toEqual([1, 'Active', 2]);
  });

  it('short-circuits comparison of materialized RHS candidates, without reading later getters', async () => {
    const values = [1, 2] as unknown[];
    Object.defineProperty(values, '1', {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('later array candidate was accessed');
      },
    });
    const sample = record({ needle: 1, values });
    expect(sample.sync('needle IN values')).toBe(true);
    expect(await sample.asyncValue('needle IN values')).toBe(true);
  });

  it('does not automatically resolve string values in existing arrays as CTX/record paths', async () => {
    const sample = record({ needle: 7, other: 7, values: ['other', 'ctx.other'] });
    expect(sample.sync('needle IN values')).toBe(false);
    expect(await sample.asyncValue('needle IN values')).toBe(false);
    expect(sample.sync("'other' IN values")).toBe(true);
  });

  it('preserves sparse arrays and existing undefined/null values', async () => {
    const values = Array(2) as unknown[];
    values[1] = undefined;
    const sample = record({ absent: undefined, none: null, values });
    expect(sample.sync('absent IN values')).toBe(true);
    expect(await sample.asyncValue('absent IN values')).toBe(true);
    expect(sample.sync('none IN values')).toBe(false);
    expect(values.length).toBe(2);
    expect(Object.hasOwn(values, '0')).toBe(false);
  });
});

describe('permanent declared Enum semantic baseline: synthetic CTX', () => {
  it('uses live declared Type, case-insensitive typed strings and exact numeric codes', async () => {
    const { ctx, root, sync, asyncValue } = ctxFixture();
    const cases: readonly (readonly [string, boolean])[] = [
      ["status === 'active'", true],
      ["'ACTIVE' === status", true],
      ["status == 'ACTIVE'", true],
      ["status != 'paused'", true],
      ["status === 'Paused'", false],
      ['status === 1', true],
      ['status === 2', false],
      ['plainText === "active"', false],
      ['plainNumber == "1"', true],
      ['plainNumber === "1"', false],
    ];
    for (const [expression, expected] of cases) {
      expect(sync(expression)).toBe(expected);
      expect(await asyncValue(expression)).toBe(expected);
    }
    ctx.set('ctx.ui.level.data.current.status', 1);
    expect(sync('status === 1')).toBe(true);
    expect(await asyncValue('status === 1')).toBe(true);
    root.ui.level.data.current.status = 2;
    expect(sync("status === 'PAUSED'")).toBe(true);
    expect(await asyncValue("status === 'PAUSED'")).toBe(true);
  });

  it('preserves typed-left priority over a differently typed right operand', async () => {
    const { sync, asyncValue } = ctxFixture();
    // Status maps Active to 1; Other maps Active to 7. The left declaration
    // wins even if the other operand has its own declared Type.
    expect(sync('status === otherStatus')).toBe(true);
    expect(await asyncValue('status === otherStatus')).toBe(true);
    expect(sync('otherStatus === status')).toBe(false);
    expect(await asyncValue('otherStatus === status')).toBe(false);
  });

  it('keeps typed same-type string comparison even without an Enum catalogue', async () => {
    const { ctx, sync, asyncValue } = ctxFixture();
    ctx.set('ctx.enums', {});
    expect(sync("status === 'ACTIVE'")).toBe(true);
    expect(await asyncValue("status === 'ACTIVE'")).toBe(true);
    expect(sync('status === 1')).toBe(false);
    expect(await asyncValue('status === 1')).toBe(false);
  });

  it('reads the live registered member names and numeric mappings each time', async () => {
    const { root, sync, asyncValue } = ctxFixture();
    const compiled = compileExpression('status === 1');
    const scope = root.ui.level.data.current;
    const ctx = new ContextTreeRuntime(root);
    ctx.registerDeclaredType('ctx.ui.level.data.current.status', 'enum.Status');
    const direct = () => ctx.evaluateCompiledExpression(compiled, scope, caller);
    expect(direct()).toBe(true);
    root.enums.Status.values['1']!.name = 'Enabled';
    expect(direct()).toBe(false);
    scope.status = 'Enabled';
    expect(direct()).toBe(true);
    expect(sync('status === 1')).toBe(true);
    expect(await asyncValue('status === 1')).toBe(true);
  });

  it('preserves grouped and dynamic variable declarations, but does not propagate to .value', async () => {
    const { sync, asyncValue } = ctxFixture();
    const cases: readonly (readonly [string, boolean])[] = [
      ["(status) === 'ACTIVE'", true],
      ["current.('status') === 1", true],
      ["field === 'active'", true],
      ["field.value === 'active'", false],
      ["field.value === 'Active'", true],
    ];
    for (const [expression, expected] of cases) {
      expect(sync(expression)).toBe(expected);
      expect(await asyncValue(expression)).toBe(expected);
    }
  });

  it('keeps independent original/current values and explicit declaration removal', async () => {
    const { ctx, root, sync, asyncValue } = ctxFixture();
    ctx.set('ctx.ui.level.data.current.status', 2);
    expect(sync('status === 2')).toBe(true);
    expect(root.ui.level.data.original.status).toBe('Active');
    expect(ctx.evaluateExpression('original.status === 1', root.ui.level.data, caller)).toBe(true);
    ctx.unregisterDeclaredType('ctx.ui.level.data.current.status');
    expect(sync("status === '2'")).toBe(false);
    expect(await asyncValue("status === '2'")).toBe(false);
  });

  it('uses only the left declared Enum Type for current IN membership, including CTX expressions', async () => {
    const { sync, asyncValue } = ctxFixture();
    const cases: readonly (readonly [string, boolean])[] = [
      ['status IN [plainNumber, 2]', true],
      ["status IN ['paused', plainNumber]", true],
      ['status IN [calculated, plainNumber]', true],
      ['plainNumber IN [status]', true],
      ['plainNumber IN [otherStatus]', true],
      ['plainText IN [status]', true],
      ["plainText IN ['active']", false],
      ['status IN candidateArray', true],
    ];
    for (const [expression, expected] of cases) {
      expect(sync(expression)).toBe(expected);
      expect(await asyncValue(expression)).toBe(expected);
    }
  });

  it('reuses a CTX RHS array by identity when its values need no preparation', async () => {
    const { root, sync, asyncValue } = ctxFixture();
    const values = root.ui.level.data.current.candidateArray;
    expect(sync('candidateArray')).toBe(values);
    expect(await asyncValue('candidateArray')).toBe(values);
    expect(sync('status IN candidateArray')).toBe(true);
    expect(await asyncValue('status IN candidateArray')).toBe(true);
    expect(root.ui.level.data.current.candidateArray).toBe(values);
    expect(values).toEqual(['Active', 1, 2]);
  });

  it('discovers the left declared Type once across reached IN candidates', async () => {
    const { ctx, root } = ctxFixture();
    let leftTypeReads = 0;
    const environment = new CtxEvalEnvironment({
      root: () => ctx.root(),
      declaredTypeOfPath(path) {
        if (path[path.length - 1] === 'status') leftTypeReads += 1;
        return ctx.declaredTypeOfPath(path);
      },
    });
    const scope = root.ui.level.data.current;
    // Match the THIRD candidate: its source is an ordinary array literal,
    // so every visited equality pair is prepared by the same CTX owner.
    const expr = compileExpression('status IN [0, 2, 1]');
    const options = { environment };
    expect(evaluateCompiledExpression(expr, root, scope, caller, options)).toBe(true);
    expect(leftTypeReads).toBe(1);
    leftTypeReads = 0;
    expect(
      await evaluateCompiledExpressionAsync(expr, execution(root, scope), caller, options),
    ).toBe(true);
    expect(leftTypeReads).toBe(1);
  });

  it('keeps record and ownerless evaluation untyped while CTX preparation stays authoritative', async () => {
    const { ctx, root, scope } = ctxFixture();
    const expr = compileExpression('status === 1');
    const exec = execution(root, scope);
    expect(
      evaluateCompiledExpression(expr, root, scope, caller, { environment: recordEvalEnvironment }),
    ).toBe(false);
    expect(
      await evaluateCompiledExpressionAsync(expr, exec, caller, {
        environment: recordEvalEnvironment,
      }),
    ).toBe(false);
    expect(evaluateCompiledExpression(expr, root, scope, caller)).toBe(false);
    expect(await evaluateCompiledExpressionAsync(expr, exec, caller)).toBe(false);
    const typed = { environment: new CtxEvalEnvironment(ctx) };
    expect(evaluateCompiledExpression(expr, root, scope, caller, typed)).toBe(true);
    expect(await evaluateCompiledExpressionAsync(expr, exec, caller, typed)).toBe(true);
  });

  it('keeps actual Enum comparisons confined to their owning CTX root', async () => {
    const { root, scope } = ctxFixture();
    const detached = { status: 'Active', enumPlaceholder: 1 };
    const expression = 'status === enumPlaceholder';
    expect(
      evaluateExpression(expression, detached, detached, caller, {
        environment: recordEvalEnvironment,
      }),
    ).toBe(false);
    expect(
      await evaluateExpressionAsync(expression, execution(detached, detached), caller, {
        environment: recordEvalEnvironment,
      }),
    ).toBe(false);
    expect(
      evaluateExpression('status === 1', root, scope, caller, {
        environment: recordEvalEnvironment,
      }),
    ).toBe(false);
  });
});

/*
 * Phase 04C acceptance: RHS expression-array candidates carry their own
 * actually evaluated producer provenance through materialization, without
 * ever treating strings in stored arrays as variable references.
 * No variable-name strings in existing arrays should ever be auto-evaluated.
 */
describe('integrated per-candidate RHS IN provenance and preparation', () => {
  it('prepares an independently typed candidate relative to an untyped left value', async () => {
    const { sync, asyncValue } = ctxFixture();
    expect(sync('plainNumber IN [status]')).toBe(true);
    expect(await asyncValue('plainNumber IN [status]')).toBe(true);
  });
});

/*
 * Evaluation-lifecycle boundaries for 04C: a stored Field reached through a
 * variable/member expression is interpreted by the existing Field owner.
 * A Field-shaped object selected directly from a materialized array is RAW
 * under the approved preservation contract. Only the direct member expression
 * is interpreted through Field semantics. Phase 04C must retain this distinction
 * without changing array contents or reading inaccessible candidates.
 */
describe('preserved materialized-array behavior and selected conditional provenance', () => {
  it('characterizes direct member versus already-materialized Field candidate behavior', async () => {
    const fields = [{ value: 1 }];
    const sample = record({ needle: 1, fields });
    expect(sample.sync('fields')).toBe(fields);
    expect(sample.sync('needle IN [fields[0]]')).toBe(true);
    expect(await sample.asyncValue('needle IN [fields[0]]')).toBe(true);
    expect(() => sample.sync('needle IN fields')).toThrow('does not support arrays/objects');
    await expect(sample.asyncValue('needle IN fields')).rejects.toThrow(
      'does not support arrays/objects',
    );
    expect(await sample.asyncValue('fields')).toBe(fields);
    expect(fields).toEqual([{ value: 1 }]);
  });

  it('preserves only the actually selected conditional-branch provenance', async () => {
    const { sync, asyncValue } = ctxFixture();
    expect(sync('(chosen ? status : plainNumber) === 1')).toBe(true);
    expect(await asyncValue('(chosen ? status : plainNumber) === 1')).toBe(true);
  });
});

/**
 * Phase 04C integrated-core contracts. These cases use the REAL expression
 * engine, not a synthetic test comparator. They guard provenance, lazy
 * visitation, environment ownership and CTX write/event neutrality.
 */
describe('Phase 04C integrated equality and IN acceptance', () => {
  it('retains exact Type ownership for aliased objects and refuses to guess a relative alias path', async () => {
    const shared = { status: 'Active' };
    const root = {
      left: shared,
      right: shared,
      enums: {
        A: { values: { a: { name: 'Active', value: 1 } } },
        B: { values: { b: { name: 'Active', value: 7 } } },
      },
    };
    const ctx = new ContextTreeRuntime(root);
    ctx.registerDeclaredType('ctx.left.status', 'enum.A');
    ctx.registerDeclaredType('ctx.right.status', 'enum.B');
    const run = (source: string) => ctx.evaluateExpression(source, shared, caller);
    const asyncRun = (source: string) =>
      ctx.evaluateExpressionAsync(source, execution(root, shared), caller);
    for (const [source, result] of [
      ['$.left.status === 1', true],
      ['$.left.status === 7', false],
      ['$.right.status === 7', true],
      ['$.right.status === 1', false],
      ['status === 1', false],
      ['status === 7', false],
    ] as const) {
      expect(run(source)).toBe(result);
      expect(await asyncRun(source)).toBe(result);
    }
    // The same object reachable via two CTX paths has no unique relative
    // producer route. Identity-first inference would incorrectly select A.
    expect(shared.status).toBe('Active');
  });

  it('proves a unique relative CTX scope without changing the Field or the compiled AST', async () => {
    const { ctx, root, scope } = ctxFixture();
    const compiled = compileExpression('(chosen ? (status) : plainNumber) === 1');
    const original = JSON.stringify(compiled.ast);
    const revision = ctx.revision;
    const changes: string[] = [];
    const unsubscribe = ctx.subscribe((mutation) => changes.push(mutation.path));
    try {
      for (let iteration = 0; iteration < 3; iteration += 1) {
        expect(ctx.evaluateCompiledExpression(compiled, scope, caller)).toBe(true);
        expect(
          await ctx.evaluateCompiledExpressionAsync(compiled, execution(root, scope), caller),
        ).toBe(true);
      }
      expect(ctx.revision).toBe(revision);
      expect(changes).toEqual([]);
      expect(root.ui.level.data.current.status).toBe('Active');
      expect(JSON.stringify(compiled.ast)).toBe(original);
    } finally {
      unsubscribe();
    }
  });

  it('prepares only reached IN candidates after fully evaluating the RHS literal', async () => {
    const { ctx, root, scope } = ctxFixture();
    const expressions = [
      'plainNumber IN [0, (chosen ? status : otherStatus), missing]',
      'plainNumber IN [0, (chosen ? status : otherStatus)]',
    ] as const;
    // A later missing expression must fail before membership begins, even
    // though an earlier typed candidate would have matched.
    expect(() => ctx.evaluateExpression(expressions[0], scope, caller)).toThrow(
      'Expression variable not found',
    );
    await expect(
      ctx.evaluateExpressionAsync(expressions[0], execution(root, scope), caller),
    ).rejects.toThrow('Expression variable not found');
    expect(ctx.evaluateExpression(expressions[1], scope, caller)).toBe(true);
    expect(await ctx.evaluateExpressionAsync(expressions[1], execution(root, scope), caller)).toBe(
      true,
    );
  });

  it('does not read Type metadata for unvisited IN candidates after eager RHS evaluation', async () => {
    const { ctx, root, scope } = ctxFixture();
    const inspected: string[] = [];
    const environment = new CtxEvalEnvironment({
      root: () => ctx.root(),
      declaredTypeOfPath(path) {
        inspected.push(String(path[path.length - 1]));
        return ctx.declaredTypeOfPath(path);
      },
    });
    const compiled = compileExpression('plainNumber IN [status, otherStatus]');
    const options = { environment };
    expect(evaluateCompiledExpression(compiled, root, scope, caller, options)).toBe(true);
    expect(inspected).toContain('status');
    expect(inspected).not.toContain('otherStatus');
    inspected.length = 0;
    expect(
      await evaluateCompiledExpressionAsync(compiled, execution(root, scope), caller, options),
    ).toBe(true);
    expect(inspected).toContain('status');
    expect(inspected).not.toContain('otherStatus');
  });

  it('leaves pre-materialized raw Field candidates untouched and never auto-evaluates stored strings', async () => {
    const field = { value: 1 };
    const array: unknown[] = ['needle', field];
    const root = { needle: 1, choices: array };
    const options = { environment: recordEvalEnvironment };
    const expression = compileExpression('needle IN choices');
    expect(() => evaluateCompiledExpression(expression, root, root, caller, options)).toThrow(
      'does not support arrays/objects',
    );
    await expect(
      evaluateCompiledExpressionAsync(expression, execution(root, root), caller, options),
    ).rejects.toThrow('does not support arrays/objects');
    expect(root.choices).toBe(array);
    expect(array[0]).toBe('needle');
    expect(array[1]).toBe(field);
  });

  it('keeps live Enum catalogue getters lazy and propagates only reached failures', async () => {
    let unrelatedReads = 0;
    let reachedReads = 0;
    const values = { first: { name: 'Active', value: 1 }, later: { name: 'Unused', value: 9 } };
    const root = { enums: { Status: { values } }, scope: { status: 'Active' } };
    const ctx = new ContextTreeRuntime(root);
    ctx.registerDeclaredType('ctx.scope.status', 'enum.Status');
    // Install the accessor AFTER CTX construction; global statistics have
    // independent historical getter observations outside evaluator scope.
    Object.defineProperty(values, 'later', {
      enumerable: true,
      configurable: true,
      get() {
        unrelatedReads += 1;
        throw Error('unrelated Enum getter');
      },
    });
    const expression = compileExpression('status === 1');
    const typed = { environment: new CtxEvalEnvironment(ctx) };
    expect(evaluateCompiledExpression(expression, root, root.scope, caller, typed)).toBe(true);
    expect(
      await evaluateCompiledExpressionAsync(expression, execution(root, root.scope), caller, typed),
    ).toBe(true);
    expect(unrelatedReads).toBe(0);
    Object.defineProperty(values, 'first', {
      enumerable: true,
      configurable: true,
      get() {
        reachedReads += 1;
        throw Error('reached Enum getter');
      },
    });
    expect(() => evaluateCompiledExpression(expression, root, root.scope, caller, typed)).toThrow(
      'reached Enum getter',
    );
    await expect(
      evaluateCompiledExpressionAsync(expression, execution(root, root.scope), caller, typed),
    ).rejects.toThrow('reached Enum getter');
    expect(reachedReads).toBe(2);
  });

  it('validates custom preparation results and preserves their this binding', async () => {
    let calls = 0;
    const custom = {
      ...recordEvalEnvironment,
      prepareOperands(request: import('../src/index.js').OperandPreparationRequest) {
        expect(this).toBe(custom);
        calls += 1;
        expect(request.intent.kind).toBe('equality');
        return {
          kind: 'policy' as const,
          policy: { kind: 'equality' as const, mode: 'strict' as const },
        };
      },
    };
    const root = { a: 1, b: '1' };
    const options = { environment: custom };
    expect(evaluateExpression('a == b', root, root, caller, options)).toBe(false);
    expect(await evaluateExpressionAsync('a == b', execution(root, root), caller, options)).toBe(
      false,
    );
    expect(calls).toBe(2);
    expect(evaluateExpression('a + 1', root, root, caller, options)).toBe(2);
    expect(calls).toBe(2); // No preparation for arithmetic.

    const malformed = {
      ...recordEvalEnvironment,
      prepareOperands() {
        return { kind: 'values' as const, values: [1] };
      },
    };
    expect(() =>
      evaluateExpression('a === b', root, root, caller, { environment: malformed }),
    ).toThrow('Prepared operand count does not match');
    await expect(
      evaluateExpressionAsync('a === b', execution(root, root), caller, { environment: malformed }),
    ).rejects.toThrow('Prepared operand count does not match');
  });
});

describe('Phase 04C scope and concurrency audit', () => {
  it('preserves lexical fallback Type provenance without changing relativeScopeOnly semantics', async () => {
    const root = {
      parent: { status: 'Active', child: { local: 3 } },
      enums: { A: { values: { yes: { name: 'Active', value: 1 } } } },
    };
    const ctx = new ContextTreeRuntime(root);
    ctx.registerDeclaredType('ctx.parent.status', 'enum.A');
    const scope = root.parent.child;
    expect(ctx.evaluateExpression('status === 1', scope, caller)).toBe(true);
    expect(await ctx.evaluateExpressionAsync('status === 1', execution(root, scope), caller)).toBe(
      true,
    );
    expect(() =>
      ctx.evaluateExpression('status === 1', scope, caller, { relativeScopeOnly: true }),
    ).toThrow('Expression variable not found');
  });

  it('keeps provenance and Enum metadata separate across concurrent async owners of one compiled AST', async () => {
    const make = (code: number) => {
      const root = {
        scope: { status: 'Active' },
        enums: { Status: { values: { registered: { name: 'Active', value: code } } } },
      };
      const ctx = new ContextTreeRuntime(root);
      ctx.registerDeclaredType('ctx.scope.status', 'enum.Status');
      return { root, ctx };
    };
    const first = make(1);
    const second = make(7);
    const expression = compileExpression('status === 1');
    const run = (owner: typeof first) =>
      owner.ctx.evaluateCompiledExpressionAsync(
        expression,
        execution(owner.root, owner.root.scope),
        caller,
      );
    for (let repeat = 0; repeat < 3; repeat += 1) {
      expect(await Promise.all([run(first), run(second)])).toEqual([true, false]);
    }
  });

  it('does not search root paths for arithmetic; proof is lazy for typed comparison', async () => {
    let rootEnumerations = 0;
    const data = {
      scope: { status: 'Active', number: 3 },
      enums: { Status: { values: { yes: { name: 'Active', value: 1 } } } },
    };
    const root = new Proxy(data, {
      ownKeys(target) {
        rootEnumerations += 1;
        return Reflect.ownKeys(target);
      },
    });
    const ctx = new ContextTreeRuntime(root);
    ctx.registerDeclaredType('ctx.scope.status', 'enum.Status');
    rootEnumerations = 0;
    expect(ctx.evaluateExpression('number + 1', data.scope, caller)).toBe(4);
    expect(
      await ctx.evaluateExpressionAsync('number + 1', execution(root, data.scope), caller),
    ).toBe(4);
    expect(rootEnumerations).toBe(0);
    expect(ctx.evaluateExpression('status === 1', data.scope, caller)).toBe(true);
    expect(rootEnumerations).toBeGreaterThan(0);
  });
});
