import { describe, expect, it } from 'vitest';
import {
  ContextTreeRuntime,
  CtxEvalEnvironment,
  MODERN_CTX_ALIASES,
  compileExpression,
  recordEvalEnvironment,
  type EvaluatedSemanticOperand,
  type OperandPreparationRequest,
  type OperandPreparationResult,
} from '../src/index.js';
import { validateOperandPreparationResult } from '../src/expressions/operand-preparation-runtime.js';

/**
 * Permanent SYNTHETIC CTX semantic-preparation tests. The environment provides
 * values and core-supported policy, never the comparison result. Phase 04C
 * integrates this mechanism into AST execution, while these direct B3 tests
 * continue to check that preparation never executes an operator itself.
 */
function fixture() {
  const root = {
    enums: {
      Status: {
        values: {
          '1': { name: 'Active', value: 1 },
          '2': { name: 'Paused', value: 2 },
          '3': { name: 'Active', value: 3 }, // duplicate names are not forbidden
        },
      },
      Other: { values: { '7': { name: 'Active', value: 7 } } },
    },
    ui: {
      level: {
        data: {
          current: {
            status: 'Active' as unknown,
            other: 7 as unknown,
            number: 1 as unknown,
            text: 'Active' as unknown,
            choices: [1, 'Active'] as unknown[],
          },
        },
      },
    },
  };
  const ctx = new ContextTreeRuntime(root);
  ctx.registerDeclaredType('ctx.ui.level.data.current.status', 'enum.Status');
  ctx.registerDeclaredType('ctx.ui.level.data.current.other', 'enum.Other');
  const scope = ctx.get('ctx.ui.level.data.current') as typeof root.ui.level.data.current;
  const env = new CtxEvalEnvironment(ctx);
  const member = (key: keyof typeof scope, value = scope[key]): EvaluatedSemanticOperand => ({
    value,
    provenance: {
      kind: 'member',
      owner: scope,
      member: key,
      rootPath: ['ui', 'level', 'data', 'current', key],
    },
  });
  const plain = (value: unknown): EvaluatedSemanticOperand => ({ value });
  const request = (
    operator: string,
    left: EvaluatedSemanticOperand,
    right: EvaluatedSemanticOperand,
  ): OperandPreparationRequest => ({
    operation: operator,
    intent: { kind: 'equality' },
    operands: [left, right],
    root: ctx.root(),
    scope,
  });
  const prepare = (request: OperandPreparationRequest): OperandPreparationResult => {
    const prepared = env.prepareOperands(request);
    return validateOperandPreparationResult(request, prepared);
  };
  const compare = (req: OperandPreparationRequest): boolean => {
    const result = prepare(req);
    const values =
      result?.kind === 'values' ? result.values : req.operands.map((operand) => operand.value);
    // This is a deliberately simplistic synthetic CORE strict-equality driver.
    // Neither CtxEvalEnvironment nor its preparer executes equality.
    const matched = values[0] === values[1];
    return req.operation === '!=' || req.operation === '!==' ? !matched : matched;
  };
  return { root, ctx, scope, env, member, plain, request, prepare, compare };
}

describe('permanent CTX equality operand-preparation semantics', () => {
  it('does nothing for ordinary members, literals and non-Enum provenance', () => {
    const f = fixture();
    const req = f.request('==', f.member('number'), f.plain('1'));
    expect(f.prepare(req)).toBeNull();
    expect(recordEvalEnvironment.prepareOperands).toBeUndefined();
    expect(f.compare(f.request('===', f.plain(1), f.plain('1')))).toBe(false);
  });

  it('prepares same-type Enum strings case-insensitively without a catalogue lookup', () => {
    const f = fixture();
    const req = f.request('===', f.member('status'), f.plain('aCtIvE'));
    expect(f.prepare(req)).toEqual({
      kind: 'values',
      values: ['active', 'active'],
      policy: { kind: 'equality', mode: 'strict' },
    });
    expect(f.compare(req)).toBe(true);
    expect(f.compare(f.request('!=', f.member('status'), f.plain('paused')))).toBe(true);
    expect(f.compare(f.request('==', f.plain('ACTIVE'), f.member('status')))).toBe(true);
  });

  it('returns no replacements for identical already comparable strings', () => {
    const f = fixture();
    expect(f.prepare(f.request('===', f.member('status'), f.plain('Active')))).toBeNull();
  });

  it('prepares mixed registered name/code pairs in both orientations without executing equality', () => {
    const f = fixture();
    for (const code of [1, 3]) {
      const req = f.request('===', f.member('status'), f.plain(code));
      expect(f.prepare(req)).toEqual({
        kind: 'values',
        values: [code, code],
        policy: { kind: 'equality', mode: 'strict' },
      });
      expect(f.compare(req)).toBe(true);
      expect(f.compare(f.request('==', f.plain(code), f.member('status')))).toBe(true);
    }
    expect(f.compare(f.request('===', f.member('status'), f.plain(2)))).toBe(false);
    expect(f.compare(f.request('!=', f.member('status'), f.plain(2)))).toBe(true);
    expect(f.compare(f.request('!==', f.member('status'), f.plain(1)))).toBe(false);
  });

  it('supports duplicate names without choosing one canonical code', () => {
    const f = fixture();
    expect(f.compare(f.request('===', f.member('status'), f.plain(1)))).toBe(true);
    expect(f.compare(f.request('===', f.member('status'), f.plain(3)))).toBe(true);
    expect(f.compare(f.request('===', f.member('status'), f.plain(999)))).toBe(false);
  });

  it('keeps shared no-allocation execution policy objects immutable between requests', () => {
    const f = fixture();
    const first = f.prepare(f.request('==', f.member('status', null), f.plain(undefined)));
    const second = f.prepare(f.request('==', f.member('status', false), f.plain(0)));
    expect(first).toBe(second);
    expect(Object.isFrozen(first)).toBe(true);
    if (first?.kind !== 'policy') throw new Error('expected policy');
    expect(Object.isFrozen(first.policy)).toBe(true);
  });

  it('uses the left declared Enum type first, otherwise the right declaration', () => {
    const f = fixture();
    // `Status` defines Active -> codes 1 and 3, but Other defines Active -> 7.
    expect(f.compare(f.request('===', f.member('status'), f.member('other')))).toBe(false);
    expect(f.compare(f.request('===', f.plain('Active'), f.member('other')))).toBe(true);
    expect(f.compare(f.request('===', f.member('other'), f.plain('Active')))).toBe(true);
    expect(f.compare(f.request('===', f.plain(7), f.member('status')))).toBe(false);
  });

  it('preserves strict fallback for unmatched mixed types even for surface loose ==', () => {
    const f = fixture();
    const req = f.request('==', f.member('status', 1), f.plain('1'));
    expect(f.prepare(req)).toEqual({
      kind: 'policy',
      policy: { kind: 'equality', mode: 'strict' },
    });
    expect(f.compare(req)).toBe(false);
    expect(f.compare(f.request('==', f.member('status', null), f.plain(undefined)))).toBe(false);
    expect(f.compare(f.request('==', f.member('status', false), f.plain(0)))).toBe(false);
  });

  it('preserves numeric equality and unsupported values without arbitrary conversion', () => {
    const f = fixture();
    expect(f.prepare(f.request('===', f.member('status', 1), f.plain(1)))).toBeNull();
    expect(f.prepare(f.request('==', f.member('status', 1), f.plain(1)))).toEqual({
      kind: 'policy',
      policy: { kind: 'equality', mode: 'strict' },
    });
    const source = [1, 2];
    const req = f.request('===', f.member('status', source), f.plain(source));
    expect(f.prepare(req)).toBeNull();
    expect(req.operands[0]?.value).toBe(source);
  });

  it('retains a live catalogue with no cached conversions across evaluations', () => {
    const f = fixture();
    const req = f.request('===', f.member('status'), f.plain(1));
    expect(f.compare(req)).toBe(true);
    f.root.enums.Status.values['1']!.name = 'Enabled';
    expect(f.compare(req)).toBe(false);
    const switched = f.request('===', f.member('status', 'Enabled'), f.plain(1));
    expect(f.compare(switched)).toBe(true);
    expect(f.scope.status).toBe('Active'); // preparation must never mutate stored CTX
  });

  it('does not consult a missing catalogue for same-type strings', () => {
    const f = fixture();
    for (const key of Object.keys(f.root.enums.Status.values)) {
      delete (f.root.enums.Status.values as Record<string, unknown>)[key];
    }
    expect(f.compare(f.request('===', f.member('status'), f.plain('ACTIVE')))).toBe(true);
    expect(f.compare(f.request('===', f.member('status'), f.plain(1)))).toBe(false);
  });

  it('does not read unrelated registered getters after a matching pair', () => {
    const f = fixture();
    const values = f.root.enums.Status.values;
    Object.defineProperty(values, 'later', {
      enumerable: true,
      get() {
        throw new Error('unrelated catalogue getter');
      },
    });
    expect(f.compare(f.request('===', f.member('status'), f.plain(1)))).toBe(true);
    expect(f.compare(f.request('===', f.member('status'), f.plain(3)))).toBe(true);
  });

  it('propagates a reached catalogue getter failure rather than silently hiding it', () => {
    const f = fixture();
    Object.defineProperty(f.root.enums.Status.values, '0', {
      enumerable: true,
      get() {
        throw new Error('reached registration failed');
      },
    });
    expect(() => f.prepare(f.request('===', f.member('status'), f.plain(999)))).toThrow(
      'reached registration failed',
    );
  });

  it('supports an IN candidate as the same independent equality operand pair', () => {
    const f = fixture();
    const rhs = [1, 2, 3];
    const needle = f.member('status');
    const found = rhs.some((candidate) => f.compare(f.request('===', needle, f.plain(candidate))));
    expect(found).toBe(true);
    expect(rhs).toEqual([1, 2, 3]);
  });

  it('does not flatten an array-valued operand or infer declarations from array contents', () => {
    const f = fixture();
    const rhs = f.scope.choices;
    const req = f.request('===', f.plain(1), f.member('choices'));
    expect(f.prepare(req)).toBeNull();
    expect(req.operands[1]?.value).toBe(rhs);
    expect(rhs).toEqual([1, 'Active']);
  });

  it('uses live own-root declarations and never invents CTX semantics for a foreign record', () => {
    const f = fixture();
    const detached = { status: 'Active' };
    const foreign = {
      value: detached.status,
      provenance: { kind: 'member' as const, owner: detached, member: 'status' },
    };
    expect(f.prepare(f.request('===', foreign, f.plain(1)))).toBeNull();
    f.ctx.unregisterDeclaredType('ctx.ui.level.data.current.status');
    expect(f.prepare(f.request('===', f.member('status'), f.plain(1)))).toBeNull();
  });
});

describe('B1–B3 path-precise member provenance and root ownership', () => {
  /** Obtain a genuine resolved occurrence, including the dynamic member actually visited. */
  function variable(expression: string) {
    const node = compileExpression(expression).ast;
    if (node.kind !== 'variable') throw new Error('Expected a member expression');
    return node;
  }

  it('uses distinct Type declarations for aliases of the SAME owner in both sync and async resolutions', async () => {
    const shared = { status: 'Active' };
    const root = {
      a: shared,
      b: shared,
      enums: {
        A: { values: { first: { name: 'Active', value: 1 } } },
        B: { values: { second: { name: 'Active', value: 7 } } },
      },
    };
    const ctx = new ContextTreeRuntime(root);
    ctx.registerDeclaredType('ctx.a.status', 'enum.A');
    ctx.registerDeclaredType('ctx.b.status', 'enum.B');
    const env = new CtxEvalEnvironment(ctx);
    const left = env.resolveVariable(variable('$.a.status'), root, root, {});
    const right = await env.resolveVariableAsync(variable('$.b.status'), root, root, {
      evaluateDynamicPath: async () => {
        throw new Error('no dynamic key');
      },
    });
    expect(left.value).toBe('Active');
    expect(right.value).toBe('Active');
    expect(left.owner).toBe(shared);
    expect(right.owner).toBe(shared);
    expect(left.rootPath).toEqual(['a', 'status']);
    expect(right.rootPath).toEqual(['b', 'status']);
    // Legacy owner identity cannot distinguish them; the exact route can.
    expect(ctx.declaredTypeOfMember(shared, 'status')).toBe('enum.A');
    expect(ctx.declaredTypeOfPath(right.rootPath!)).toBe('enum.B');
    expect(
      env.prepareOperands({
        root,
        scope: root,
        operation: '===',
        intent: { kind: 'equality' },
        operands: [
          { value: 'Active', provenance: { kind: 'member', owner: shared, member: 'status' } },
          { value: 1 },
        ],
      }),
    ).toBeNull(); // No exact path: no first-alias guessing.
    const operand = (r: typeof left): EvaluatedSemanticOperand => ({
      value: r.value,
      provenance: { kind: 'member', owner: r.owner, member: r.member!, rootPath: r.rootPath! },
    });
    const request = (r: typeof left, code: number): OperandPreparationRequest => ({
      root,
      scope: root,
      operation: '===',
      intent: { kind: 'equality' },
      operands: [operand(r), { value: code }],
    });
    expect(env.prepareOperands(request(left, 1))).toEqual({
      kind: 'values',
      values: [1, 1],
      policy: { kind: 'equality', mode: 'strict' },
    });
    expect(env.prepareOperands(request(left, 7))).toBeNull();
    expect(env.prepareOperands(request(right, 7))).toEqual({
      kind: 'values',
      values: [7, 7],
      policy: { kind: 'equality', mode: 'strict' },
    });
    expect(env.prepareOperands(request(right, 1))).toBeNull();
    const swapped = request(right, 7);
    expect(env.prepareOperands({ ...swapped, operands: [...swapped.operands].reverse() })).toEqual({
      kind: 'values',
      values: [7, 7],
      policy: { kind: 'equality', mode: 'strict' },
    });
    ctx.unregisterDeclaredType('ctx.b.status');
    expect(env.prepareOperands(request(right, 7))).toBeNull();
    expect(env.prepareOperands(request(left, 1))?.kind).toBe('values');
  });

  it('retains actual dynamic path segments without inventing a path for an aliased lexical scope', async () => {
    const shared = { status: 'Active' };
    const root = { a: shared, b: shared, key: 'status' };
    const env = new CtxEvalEnvironment(new ContextTreeRuntime(root));
    const node = variable('$.b.(key)');
    const options = { evaluateDynamicPath: () => 'status' };
    const sync = env.resolveVariable(node, root, shared, options);
    const asyncResult = await env.resolveVariableAsync(node, root, shared, {
      evaluateDynamicPath: async () => 'status',
    });
    expect(sync.rootPath).toEqual(['b', 'status']);
    expect(asyncResult.rootPath).toEqual(sync.rootPath);
    expect(sync.member).toBe('status');
    const lexical = env.resolveVariable(variable('status'), root, shared, {});
    expect(lexical.found).toBe(true);
    expect(lexical.rootPath).toBeUndefined();
    const rooted = env.resolveVariable(variable('b.status'), root, root, {});
    expect(rooted.rootPath).toEqual(['b', 'status']);
  });

  it('uses actual semantic-keyed array paths rather than index-based identity discovery', () => {
    const rows = [{ id: 'A', status: 'Active' }];
    const root = { rows, enums: { A: { values: { enabled: { name: 'Active', value: 11 } } } } };
    const tree = new ContextTreeRuntime(root);
    tree.registerDeclaredType('ctx.rows.A.status', 'enum.A');
    const env = new CtxEvalEnvironment(tree);
    const found = env.resolveVariable(variable('$.rows.A.status'), root, root, {});
    expect(found.rootPath).toEqual(['rows', 'A', 'status']);
    expect(tree.declaredTypeOfPath(found.rootPath!)).toBe('enum.A');
    expect(tree.declaredTypeOfMember(rows[0], 'status')).toBe('enum.A');
    expect(
      env.prepareOperands({
        root,
        scope: root,
        operation: '===',
        intent: { kind: 'equality' },
        operands: [
          {
            value: found.value,
            provenance: {
              kind: 'member',
              owner: found.owner,
              member: found.member!,
              rootPath: found.rootPath!,
            },
          },
          { value: 11 },
        ],
      })?.kind,
    ).toBe('values');
  });

  it('canonicalizes root aliases for Type lookup and live Enum catalogue in the same tree', () => {
    const root = {
      runtime: {
        user: { status: 'Active' },
        entities: {},
        enums: { Status: { values: { active: { name: 'Active', value: 4 } } } },
      },
    };
    const tree = new ContextTreeRuntime(root);
    expect((root as Record<symbol, unknown>)[MODERN_CTX_ALIASES]).toBe(true);
    tree.registerDeclaredType('ctx.runtime.user.status', 'enum.Status');
    const env = new CtxEvalEnvironment(tree);
    const found = env.resolveVariable(variable('$.user.status'), root, root, {});
    expect(found.rootPath).toEqual(['user', 'status']);
    expect(tree.declaredTypeOfPath(found.rootPath!)).toBe('enum.Status');
    expect(
      env.prepareOperands({
        root,
        scope: root,
        operation: '===',
        intent: { kind: 'equality' },
        operands: [
          {
            value: found.value,
            provenance: {
              kind: 'member',
              owner: found.owner,
              member: found.member!,
              rootPath: found.rootPath!,
            },
          },
          { value: 4 },
        ],
      })?.kind,
    ).toBe('values');
  });

  it('keeps present undefined path provenance without treating the member as absent', async () => {
    const root = { field: { status: undefined as string | undefined } };
    const env = new CtxEvalEnvironment(new ContextTreeRuntime(root));
    const sync = env.resolveVariable(variable('$.field.status'), root, root, {});
    const asyncValue = await env.resolveVariableAsync(variable('$.field.status'), root, root, {
      evaluateDynamicPath: async () => {
        throw new Error('should not run');
      },
    });
    expect(sync).toMatchObject({ found: true, value: undefined, rootPath: ['field', 'status'] });
    expect(asyncValue).toMatchObject({
      found: true,
      value: undefined,
      rootPath: ['field', 'status'],
    });
  });

  it('never invents an exact CTX root route across transparent Field interpretation', async () => {
    const root = { field: { value: { status: 'Active' } } };
    const env = new CtxEvalEnvironment(new ContextTreeRuntime(root));
    const sync = env.resolveVariable(variable('$.field.status'), root, root, {});
    const asyncValue = await env.resolveVariableAsync(variable('$.field.status'), root, root, {
      evaluateDynamicPath: async () => {
        throw new Error('should not run');
      },
    });
    expect(sync.value).toBe('Active');
    expect(asyncValue.value).toBe('Active');
    expect(sync.rootPath).toBeUndefined();
    expect(asyncValue.rootPath).toBeUndefined();
    expect(env.resolveVariable(variable('$.field.value.status'), root, root, {}).rootPath).toEqual([
      'field',
      'value',
      'status',
    ]);
  });

  it('rejects mismatched root before reading any foreign catalogue, even for no-op requests', () => {
    const f = fixture();
    let foreignReads = 0;
    const foreign = {
      get enums() {
        foreignReads++;
        throw new Error('foreign catalogue was read');
      },
    };
    const request = { ...f.request('===', f.member('status'), f.plain(1)), root: foreign };
    expect(() => f.env.prepareOperands(request)).toThrow(
      'CTX operand preparation root does not belong',
    );
    expect(() => f.env.prepareOperands({ ...request, operation: 'IN' })).toThrow(
      'CTX operand preparation root does not belong',
    );
    expect(foreignReads).toBe(0);
    expect(f.env.prepareOperands(f.request('===', f.member('status'), f.plain(1)))?.kind).toBe(
      'values',
    );
  });

  it('fails closed on a contradictory root-path/member declaration without falling back to owner identity', () => {
    const f = fixture();
    const incorrect = f.member('status');
    const req = f.request(
      '===',
      {
        ...incorrect,
        provenance: {
          ...incorrect.provenance!,
          rootPath: ['ui', 'level', 'data', 'current', 'other'],
        },
      },
      f.plain(1),
    );
    expect(f.env.prepareOperands(req)).toBeNull();
  });
});

/**
 * These checks compare direct PREPARATION with the Phase04C-integrated
 * production evaluator. Its comparison semantics now deliberately match B3.
 * Exact path metadata remains independently registered; the array-indexed
 * effective comparison Type reproduces the historical semantic-owner rule.
 */
describe('B1–B3 legacy array comparison parity and metadata paths', () => {
  const caller = { source: 'test' as const, purpose: 'array comparison backward compatibility' };
  const enumType = 'enum.Status';

  function comparison<T extends object>(root: T) {
    const tree = new ContextTreeRuntime(root);
    const env = new CtxEvalEnvironment(tree);
    const prepare = (path: string, other: number) => {
      const node = compileExpression(path).ast;
      if (node.kind !== 'variable') throw Error('Expected a variable');
      const resolved = env.resolveVariable(node, root, root, {});
      if (!resolved.found || resolved.member === undefined) throw Error('Unresolved member');
      const request: OperandPreparationRequest = {
        root,
        scope: root,
        operation: '===',
        intent: { kind: 'equality' },
        operands: [
          {
            value: resolved.value,
            provenance: {
              kind: 'member',
              owner: resolved.owner,
              member: resolved.member,
              ...(resolved.rootPath === undefined ? {} : { rootPath: resolved.rootPath }),
              ...(resolved.physicalRootPath === undefined
                ? {}
                : { physicalRootPath: resolved.physicalRootPath }),
            },
          },
          { value: other },
        ],
      };
      const result = validateOperandPreparationResult(request, env.prepareOperands(request));
      const values =
        result?.kind === 'values' ? result.values : request.operands.map((item) => item.value);
      return { matched: values[0] === values[1], resolved, result };
    };
    const legacy = (path: string, other: number) =>
      tree.evaluateExpression(`${path} === ${other}`, root, caller);
    return { tree, env, root, prepare, legacy };
  }

  function rootFixture() {
    return {
      arr: [{ status: 'Active' }],
      object: { '0': { status: 'Active' }, '01': { status: 'Active' } },
      enums: {
        Status: { values: { enabled: { name: 'Active', value: 1 } } },
        Other: { values: { enabled: { name: 'Active', value: 7 } } },
      },
    };
  }

  it('keeps [0]/["0"] registered paths separate while matching numeric-declaration legacy comparison', () => {
    const f = comparison(rootFixture());
    f.tree.registerDeclaredType('ctx.arr[0].status', enumType);
    expect(f.tree.canonicalPath('ctx.arr[0].status')).not.toBe(
      f.tree.canonicalPath('ctx.arr["0"].status'),
    );
    expect(f.tree.declaredTypeOfPath(['arr', 0, 'status'])).toBe(enumType);
    expect(f.tree.declaredTypeOfPath(['arr', '0', 'status'])).toBeUndefined();
    for (const path of ['$.arr[0].status', '$.arr["0"].status']) {
      expect(f.prepare(path, 1).matched).toBe(f.legacy(path, 1));
      expect(f.prepare(path, 7).matched).toBe(f.legacy(path, 7));
    }
  });

  it('does NOT activate reverse-only quoted registration missing from legacy effective owner Type', () => {
    const f = comparison(rootFixture());
    f.tree.registerDeclaredType('ctx.arr["0"].status', enumType);
    expect(f.tree.declaredTypeOfPath(['arr', 0, 'status'])).toBeUndefined();
    expect(f.tree.declaredTypeOfPath(['arr', '0', 'status'])).toBe(enumType);
    for (const path of ['$.arr[0].status', '$.arr["0"].status']) {
      expect(f.legacy(path, 1)).toBe(false);
      expect(f.prepare(path, 1).matched).toBe(false);
      expect(f.prepare(path, 1).result).toBeNull();
    }
  });

  it('reproduces legacy effective Type precedence when numeric and quoted types conflict', () => {
    const f = comparison(rootFixture());
    f.tree.registerDeclaredType('ctx.arr[0].status', enumType);
    f.tree.registerDeclaredType('ctx.arr["0"].status', 'enum.Other');
    for (const path of ['$.arr[0].status', '$.arr["0"].status']) {
      for (const other of [1, 7])
        expect(f.prepare(path, other).matched).toBe(f.legacy(path, other));
    }
    expect(f.prepare('$.arr["0"].status', 1).matched).toBe(true);
    expect(f.prepare('$.arr["0"].status', 7).matched).toBe(false);
  });

  it('handles every mixed spelling across four visited array levels without enumerating path variants', () => {
    const root = {
      rows: [{ children: [{ leaves: [{ values: [{ status: 'Active' }] }] }] }],
      enums: rootFixture().enums,
    };
    const f = comparison(root);
    f.tree.registerDeclaredType('ctx.rows[0].children[0].leaves[0].values[0].status', enumType);
    for (let mask = 0; mask < 16; mask += 1) {
      const key = (bit: number) => (mask & (1 << bit) ? '["0"]' : '[0]');
      const path = `$.rows${key(0)}.children${key(1)}.leaves${key(2)}.values${key(3)}.status`;
      expect(f.prepare(path, 1).matched).toBe(f.legacy(path, 1));
      expect(f.prepare(path, 7).matched).toBe(f.legacy(path, 7));
    }
  });

  it('preserves native array-index evidence for getter-backed and inherited members', () => {
    const values = [{ status: 'Active' }];
    const root = { rows: values, enums: rootFixture().enums };
    const f = comparison(root);
    Object.defineProperty(root, 'rows', { enumerable: true, get: () => values });
    f.tree.registerDeclaredType('ctx.rows[0].status', enumType);
    expect(f.prepare('$.rows["0"].status', 1).matched).toBe(f.legacy('$.rows["0"].status', 1));

    const inherited = new Array<{ status: string }>(1);
    Object.setPrototypeOf(
      inherited,
      Object.assign(Object.create(Array.prototype), {
        0: { status: 'Active' },
      }),
    );
    const g = comparison({ rows: inherited, enums: rootFixture().enums });
    g.tree.registerDeclaredType('ctx.rows[0].status', enumType);
    expect(g.prepare('$.rows["0"].status', 1).matched).toBe(g.legacy('$.rows["0"].status', 1));
  });

  it('supports terminal Field getter and retains legacy comparison Type', () => {
    const root = rootFixture();
    const f = comparison(root);
    Object.defineProperty(root.arr[0], 'status', { enumerable: true, get: () => 'Active' });
    f.tree.registerDeclaredType('ctx.arr[0].status', enumType);
    const path = '$.arr["0"].status';
    expect(f.prepare(path, 1).matched).toBe(f.legacy(path, 1));
    expect(f.prepare(path, 1).matched).toBe(true);
  });

  it('does not confuse ordinary object keys or 01 with a native array index', () => {
    const f = comparison(rootFixture());
    f.tree.registerDeclaredType('ctx.object["0"].status', enumType);
    f.tree.registerDeclaredType('ctx.arr[0].status', enumType);
    expect(f.tree.declaredTypeOfPath(['object', 0, 'status'])).toBeUndefined();
    expect(f.tree.declaredTypeOfPath(['arr', '01', 'status'])).toBeUndefined();
    // Legacy identity formatting used `ctx.object.0`, an INVALID CTX producer
    // path; B3 and the 04C-integrated core respect the real quoted object key.
    // This approved exact-Type improvement is unrelated to native array
    // numeric/string value equivalence and must not be widened to arrays.
    expect(f.prepare('$.object["0"].status', 1).matched).toBe(true);
    expect(f.legacy('$.object["0"].status', 1)).toBe(true);
    expect(f.prepare('$.object["01"].status', 1).matched).toBe(false);
    const absent = compileExpression('$.arr["01"].status').ast;
    if (absent.kind !== 'variable') throw new Error('Expected variable');
    expect(f.env.resolveVariable(absent, f.root, f.root, {}).found).toBe(false);
  });

  it('retains path identity for aliased owners, without speculative Type lookup', () => {
    const rows = [{ status: 'Active' }];
    const tree = new ContextTreeRuntime({ left: rows, right: rows });
    tree.registerDeclaredType('ctx.left[0].status', enumType);
    expect(tree.declaredTypeOfPath(['left', '0', 'status'])).toBeUndefined();
    expect(tree.declaredTypeOfPath(['right', '0', 'status'])).toBeUndefined();
    expect(tree.declaredTypeOfPath(['left', 0, 'status'])).toBe(enumType);
  });

  it('parses root marker without losing a real ctx-named property', () => {
    const root = { ctx: { a: 42 }, a: 99 };
    const tree = new ContextTreeRuntime(root);
    expect(tree.canonicalPath('$.ctx.a')).toBe('ctx.ctx.a');
    expect(tree.canonicalPath('ctx.ctx.a')).toBe('ctx.ctx.a');
    expect(tree.get('$.ctx.a')).toBe(42);
    expect(tree.get('ctx.a')).toBe(99);
  });

  it('round-trips quotes, bracket characters and literal backslashes in quoted keys', () => {
    const f = comparison(rootFixture());
    const keys = ['a]b', 'x"y', 'x\\y', 'a]"\\b', 'a.['];
    for (const key of keys) {
      (f.root.object as Record<string, unknown>)[key] = { status: 'Active' };
      const path = `ctx.object[${JSON.stringify(key)}].status`;
      expect(f.tree.canonicalPath(path)).toBe(path);
      f.tree.registerDeclaredType(path, enumType);
      expect(f.tree.declaredTypeOfPath(['object', key, 'status'])).toBe(enumType);
      expect(f.tree.get(path)).toBe('Active');
    }
  });

  it('preserves legacy numeric-delete metadata retirement without changing alternate declarations', () => {
    const f = comparison(rootFixture());
    f.tree.registerDeclaredType('ctx.arr[0].status', enumType);
    f.tree.registerDeclaredType('ctx.arr["0"].status', 'enum.Other');
    f.tree.delete('ctx.arr[0]');
    expect(f.tree.declaredTypeOfPath(['arr', 0, 'status'])).toBeUndefined();
    // Legacy intentionally did not retire the other path spelling.
    // Repairing stale metadata is deferred to the CTX mutation-engine backlog.
    expect(f.tree.declaredTypeOfPath(['arr', '0', 'status'])).toBe('enum.Other');
  });

  it('decodes single-quoted bracket escapes exactly as expression paths do', () => {
    const f = comparison(rootFixture());
    const key = 'line\n]quote';
    (f.root.object as Record<string, unknown>)[key] = { status: 'Active' };
    const single = "$.object['line\\n]quote'].status";
    const canonical = `ctx.object[${JSON.stringify(key)}].status`;
    expect(f.tree.canonicalPath(single)).toBe(canonical);
    expect(f.tree.get(single)).toBe('Active');
    expect(f.tree.evaluateExpression(single, f.root, caller)).toBe('Active');
    f.tree.registerDeclaredType(single, enumType);
    expect(f.tree.declaredTypeOfPath(['object', key, 'status'])).toBe(enumType);
  });

  it('preserves legacy quoted-index deletion metadata without retiring numeric declarations', () => {
    const f = comparison(rootFixture());
    f.tree.registerDeclaredType('ctx.arr[0].status', enumType);
    f.tree.registerDeclaredType('ctx.arr["0"].status', 'enum.Other');
    f.tree.delete('ctx.arr["0"]');
    expect(f.tree.declaredTypeOfPath(['arr', 0, 'status'])).toBe(enumType);
    expect(f.tree.declaredTypeOfPath(['arr', '0', 'status'])).toBeUndefined();
  });

  it('does not read CTX getters during exact metadata lookup', () => {
    let reads = 0;
    const root = { rows: [{ status: 'Active' }] };
    const tree = new ContextTreeRuntime(root);
    Object.defineProperty(root, 'rows', {
      get() {
        reads += 1;
        throw new Error('unexpected getter');
      },
    });
    tree.registerDeclaredType('ctx.rows[0].status', enumType);
    expect(tree.declaredTypeOfPath(['rows', '0', 'status'])).toBeUndefined();
    expect(tree.declaredTypeOfPath(['rows', 0, 'status'])).toBe(enumType);
    expect(reads).toBe(0);
  });

  it('tracks actual dynamic string/numeric native indexes in sync and async resolution', async () => {
    const root = rootFixture();
    const f = comparison(root);
    f.tree.registerDeclaredType('ctx.arr[0].status', enumType);
    const node = compileExpression('$.arr.(index).status').ast;
    if (node.kind !== 'variable') throw Error('Expected variable');
    const sync = f.env.resolveVariable(node, root, root, { evaluateDynamicPath: () => '0' });
    const asynchronous = await f.env.resolveVariableAsync(node, root, root, {
      evaluateDynamicPath: async () => 0,
    });
    expect(sync.rootPath).toEqual(['arr', '0', 'status']);
    expect(asynchronous.rootPath).toEqual(['arr', 0, 'status']);
    expect(f.tree.declaredTypeOfPath(sync.rootPath!)).toBeUndefined();
    expect(f.tree.declaredTypeOfPath(asynchronous.rootPath!)).toBe(enumType);
  });
});

/** B1–B3 closure: the *traversal* establishes numeric-index equivalence. */
describe('B1–B3 closure: actual native-index provenance and legacy boundaries', () => {
  const caller = { source: 'test' as const, purpose: 'closure compatibility' };
  const parsed = (text: string) => {
    const ast = compileExpression(text).ast;
    if (ast.kind !== 'variable') throw new Error('Expected variable');
    return ast;
  };
  const requestFrom = (env: CtxEvalEnvironment, root: object, expression: string, rhs: unknown) => {
    const resolved = env.resolveVariable(parsed(expression), root, root, {});
    if (!resolved.found || resolved.member === undefined) throw Error('Expected member');
    return {
      resolved,
      request: {
        root,
        scope: root,
        operation: '===',
        intent: { kind: 'equality' as const },
        operands: [
          {
            value: resolved.value,
            provenance: {
              kind: 'member' as const,
              owner: resolved.owner,
              member: resolved.member,
              ...(resolved.rootPath ? { rootPath: resolved.rootPath } : {}),
              ...(resolved.physicalRootPath ? { physicalRootPath: resolved.physicalRootPath } : {}),
            },
          },
          { value: rhs },
        ],
      },
    };
  };

  it('preserves exact alias Types inside arrays while normalizing only visited native string indexes', () => {
    const shared = { status: 'Active' };
    const root = {
      rows: [{ left: shared, right: shared }],
      enums: {
        A: { values: { x: { name: 'Active', value: 1 } } },
        B: { values: { y: { name: 'Active', value: 7 } } },
      },
    };
    const tree = new ContextTreeRuntime(root);
    tree.registerDeclaredType('ctx.rows[0].left.status', 'enum.A');
    tree.registerDeclaredType('ctx.rows[0].right.status', 'enum.B');
    const env = new CtxEvalEnvironment(tree);
    for (const route of ['$.rows[0].right.status', '$.rows["0"].right.status']) {
      const { resolved, request } = requestFrom(env, root, route, 7);
      expect(resolved.rootPath).toEqual([
        'rows',
        route.includes('["0"]') ? '0' : 0,
        'right',
        'status',
      ]);
      expect(env.prepareOperands(request)?.kind).toBe('values');
      if (route.includes('["0"]'))
        expect(resolved.physicalRootPath).toEqual(['rows', 0, 'right', 'status']);
      else expect(resolved.physicalRootPath).toBeUndefined();
      expect(env.prepareOperands(requestFrom(env, root, route, 1).request)).toBeNull();
    }
    // Legacy identity lookup took the first alias. The integrated core now
    // agrees with B3's approved exact producer-path semantics for BOTH routes.
    expect(tree.evaluateExpression('$.rows[0].right.status === 1', root, caller)).toBe(false);
    expect(tree.evaluateExpression('$.rows[0].right.status === 7', root, caller)).toBe(true);
  });

  it('does not mistake semantic collection key "0" for a native array property', () => {
    const rows: Array<{ id: string; status: string } | undefined> = [
      undefined,
      { id: '0', status: 'Active' },
    ];
    delete rows[0]; // absent native property, semantic lookup must use `.find`
    const root = { rows, enums: { B: { values: { x: { name: 'Active', value: 7 } } } } };
    const tree = new ContextTreeRuntime(root);
    tree.registerDeclaredType('ctx.rows["0"].status', 'enum.B');
    const env = new CtxEvalEnvironment(tree);
    const { resolved, request } = requestFrom(env, root, '$.rows["0"].status', 7);
    expect(resolved.rootPath).toEqual(['rows', '0', 'status']);
    expect(resolved.physicalRootPath).toBeUndefined();
    expect(env.prepareOperands(request)?.kind).toBe('values');
  });

  it('records identical physical provenance for sync/async dynamic string indexes', async () => {
    const root = { rows: [{ status: 'Active' }] };
    const env = new CtxEvalEnvironment(new ContextTreeRuntime(root));
    const node = parsed('$.rows.(index).status');
    const sync = env.resolveVariable(node, root, root, { evaluateDynamicPath: () => '0' });
    const asynchronous = await env.resolveVariableAsync(node, root, root, {
      evaluateDynamicPath: async () => '0',
    });
    expect(sync.rootPath).toEqual(['rows', '0', 'status']);
    expect(sync.physicalRootPath).toEqual(['rows', 0, 'status']);
    expect(asynchronous.physicalRootPath).toEqual(sync.physicalRootPath);
    const numeric = await env.resolveVariableAsync(node, root, root, {
      evaluateDynamicPath: async () => 0,
    });
    expect(numeric.rootPath).toEqual(['rows', 0, 'status']);
    expect(numeric.physicalRootPath).toBeUndefined();
  });

  it('does not re-read the selected member getter during B3 Type preparation', () => {
    const root = {
      rows: [{ status: 'Active' }],
      enums: { A: { values: { x: { name: 'Active', value: 1 } } } },
    };
    const tree = new ContextTreeRuntime(root);
    let reads = 0;
    Object.defineProperty(root.rows[0], 'status', {
      enumerable: true,
      get() {
        reads += 1;
        return 'Active';
      },
    });
    tree.registerDeclaredType('ctx.rows[0].status', 'enum.A');
    const env = new CtxEvalEnvironment(tree);
    const { request } = requestFrom(env, root, '$.rows["0"].status', 1);
    const before = reads;
    expect(env.prepareOperands(request)?.kind).toBe('values');
    expect(reads).toBe(before);
  });

  it('never searches an unrelated CTX getter for the first matching owner alias', () => {
    const root = {
      unrelated: { other: true },
      rows: [{ status: 'Active' }],
      enums: { A: { values: { x: { name: 'Active', value: 1 } } } },
    };
    const tree = new ContextTreeRuntime(root);
    let reads = 0;
    Object.defineProperty(root, 'unrelated', {
      enumerable: true,
      get() {
        reads += 1;
        throw Error('unrelated getter must not run');
      },
    });
    tree.registerDeclaredType('ctx.rows[0].status', 'enum.A');
    const env = new CtxEvalEnvironment(tree);
    const { request } = requestFrom(env, root, '$.rows["0"].status', 1);
    expect(env.prepareOperands(request)?.kind).toBe('values');
    expect(env.prepareOperands(request)?.kind).toBe('values');
    expect(reads).toBe(0);
  });

  it('rejects contradictory physical-path provenance instead of borrowing another Type', () => {
    const root = {
      arr: [{ status: 'Active' }],
      enums: { A: { values: { x: { name: 'Active', value: 1 } } } },
    };
    const tree = new ContextTreeRuntime(root);
    tree.registerDeclaredType('ctx.arr[0].status', 'enum.A');
    const env = new CtxEvalEnvironment(tree);
    const { request } = requestFrom(env, root, '$.arr["0"].status', 1);
    const member = request.operands[0]!;
    const malformed = {
      ...request,
      operands: [
        {
          ...member,
          provenance: {
            ...member.provenance!,
            physicalRootPath: ['other', 0, 'status'],
          },
        },
        request.operands[1]!,
      ],
    };
    expect(env.prepareOperands(malformed)).toBeNull();
  });

  it('round-trips JSON-escaped CTX keys without redefining unknown escapes', () => {
    const keys = [
      'a]b',
      'quote"',
      'back\\slash',
      'back\b',
      'form\f',
      'nul\0',
      'lone\ud800',
      'line\n',
      'tab\t',
    ];
    for (const key of keys) {
      const root = { obj: { [key]: 42 } };
      const ctx = new ContextTreeRuntime(root);
      const path = `$.obj[${JSON.stringify(key)}]`;
      expect(ctx.get(path)).toBe(42);
      expect(ctx.evaluateExpression(path, root, caller)).toBe(42);
      expect(ctx.canonicalPath(path)).toBe(`ctx.obj[${JSON.stringify(key)}]`);
    }
    const root = { obj: { uZZZZ: 99 } };
    const ctx = new ContextTreeRuntime(root);
    expect(ctx.evaluateExpression('$.obj["\\uZZZZ"]', root, caller)).toBe(99);
    expect(() => ctx.get('ctx.obj["\\uZZZZ"]')).toThrow(); // invalid JSON CTX path stays invalid
  });

  it('preserves legacy numeric-splice notifications and only retires the authored index metadata', () => {
    const rows = [{ status: 'A' }, { status: 'B' }, { status: 'C' }];
    const tree = new ContextTreeRuntime({ rows });
    for (const i of [0, 1, 2]) {
      tree.registerDeclaredType(`ctx.rows[${i}].status`, 'enum.A');
      tree.registerDeclaredType(`ctx.rows["${i}"].status`, 'enum.B');
    }
    const events: Array<{ origin: string | null; paths: readonly string[] }> = [];
    const seen: string[] = [];
    for (const path of ['ctx.rows[0].status', 'ctx.rows["0"].status', 'ctx.rows[1].status']) {
      tree.subscribe(
        (mutation) => {
          seen.push(path);
          events.push({ origin: mutation.originPath, paths: mutation.paths });
        },
        { path },
      );
    }
    tree.delete('ctx.rows[0]');
    expect(rows.map((row) => row.status)).toEqual(['B', 'C']);
    expect(tree.revision).toBe(1);
    expect(seen).toEqual(['ctx.rows[0].status']);
    for (const mutation of events) {
      expect(mutation.origin).toBe('ctx.rows[0]');
      expect(mutation.paths).toEqual(['ctx.rows[0]']);
    }
    expect(tree.declaredTypeOfPath(['rows', 0, 'status'])).toBeUndefined();
    expect(tree.declaredTypeOfPath(['rows', '0', 'status'])).toBe('enum.B');
    // Shifts do not automatically reassign or retire other producer metadata.
    expect(tree.declaredTypeOfPath(['rows', 1, 'status'])).toBe('enum.A');
    expect(tree.declaredTypeOfPath(['rows', 2, 'status'])).toBe('enum.A');
  });

  it('keeps quoted-index delete sparse, and preserves unaffected index declarations', () => {
    const rows = [{ status: 'A' }, { status: 'B' }];
    const tree = new ContextTreeRuntime({ rows });
    tree.registerDeclaredType('ctx.rows[0].status', 'enum.A');
    tree.registerDeclaredType('ctx.rows["0"].status', 'enum.B');
    tree.registerDeclaredType('ctx.rows[1].status', 'enum.C');
    const events: string[] = [];
    tree.subscribe((m) => events.push(m.originPath ?? ''), { path: 'ctx.rows[0].status' });
    tree.subscribe((m) => events.push(m.originPath ?? ''), { path: 'ctx.rows["0"].status' });
    tree.delete('ctx.rows["0"]');
    expect(rows.length).toBe(2);
    expect(0 in rows).toBe(false);
    expect(1 in rows).toBe(true);
    expect(events).toEqual(['ctx.rows["0"]']);
    expect(tree.declaredTypeOfPath(['rows', 0, 'status'])).toBe('enum.A');
    expect(tree.declaredTypeOfPath(['rows', '0', 'status'])).toBeUndefined();
    expect(tree.declaredTypeOfPath(['rows', 1, 'status'])).toBe('enum.C');
  });

  it('delivers one legacy delete event to exact subscribers, without alternate or parent fan-out', () => {
    for (const deleted of ['ctx.rows[0]', 'ctx.rows["0"]']) {
      const rows = [{ status: 'A' }, { status: 'B' }];
      const tree = new ContextTreeRuntime({ rows });
      const delivered: Array<{
        subscriber: string;
        kind: string;
        path: string;
        paths: readonly string[];
        origin: string | null;
        revision: number;
      }> = [];
      for (const watched of ['ctx.rows[0]', 'ctx.rows["0"]', 'ctx.rows', 'ctx.rows[1]']) {
        tree.subscribe(
          (m) =>
            delivered.push({
              subscriber: watched,
              kind: m.kind,
              path: m.path,
              paths: [...m.paths],
              origin: m.originPath,
              revision: m.revision,
            }),
          { path: watched, recursive: false },
        );
      }
      tree.delete(deleted);
      expect(delivered).toEqual([
        {
          subscriber: deleted,
          kind: 'delete',
          path: deleted,
          paths: [deleted],
          origin: deleted,
          revision: 1,
        },
      ]);
      expect(tree.revision).toBe(1);
      expect(rows.length).toBe(2 - (deleted === 'ctx.rows[0]' ? 1 : 0));
    }
  });

  it('preserves one immutable inherited origin for delete notifications', async () => {
    const tree = new ContextTreeRuntime({ rows: [{ status: 'A' }] });
    const delivered: Array<{ origin: string | null; paths: readonly string[] }> = [];
    tree.subscribe((m) => delivered.push({ origin: m.originPath, paths: [...m.paths] }), {
      path: 'ctx.rows[0]',
      recursive: false,
      async: true,
    });
    tree.withOriginPath('ctx.ui.level.data.current.source', () => tree.delete('ctx.rows[0]'));
    await Promise.resolve();
    expect(delivered).toEqual([
      { origin: 'ctx.ui.level.data.current.source', paths: ['ctx.rows[0]'] },
    ]);
  });
});
