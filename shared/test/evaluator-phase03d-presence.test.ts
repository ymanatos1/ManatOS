import { describe, expect, it } from 'vitest';
import {
  ContextTreeRuntime,
  MODERN_CTX_ALIASES,
  evaluateExpression,
  evaluateExpressionAsync,
  recordEvalEnvironment,
  type IEvalEnvironment,
} from '../src/index.js';
import { lookupStructuralMember } from '../src/values/structural-lookup.js';
import { lookupContextMember } from '../src/context/manatos-context.js';

const caller = { source: 'test' as const, purpose: '03D R4 presence-aware resolution' };
const execution = (root: unknown, scope: unknown) => ({
  owner: '03d-r4',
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
async function ctxBoth(expression: string, root: object, scope: unknown, expected: unknown) {
  const tree = new ContextTreeRuntime(root);
  expect(tree.evaluateExpression(expression, scope, caller)).toEqual(expected);
  expect(await tree.evaluateExpressionAsync(expression, execution(root, scope), caller)).toEqual(
    expected,
  );
}

describe('03D R4 — absent vs present undefined (normative)', () => {
  it('reports presence independently of own, inherited and nullish values', () => {
    const record = Object.create({ inherited: undefined }) as Record<string, unknown>;
    record.own = undefined;
    record.nil = null;
    expect(lookupStructuralMember(record, 'own')).toEqual({ found: true, value: undefined });
    expect(lookupStructuralMember(record, 'inherited')).toEqual({ found: true, value: undefined });
    expect(lookupStructuralMember(record, 'nil')).toEqual({ found: true, value: null });
    expect(lookupStructuralMember(record, 'missing')).toEqual({ found: false });
  });

  it('shadows ancestor values with a present undefined local member', async () => {
    const root = { setting: 99, child: { setting: undefined as number | undefined } };
    await recordBoth('setting ?? 5', root, root.child, 5);
    await ctxBoth('setting ?? 5', root, root.child, 5);
    await recordBoth('setting', root, root.child, undefined);
  });

  it('does not confuse null, undefined and missing with coalescing', async () => {
    const root = { item: { optional: undefined, explicitNull: null, answer: 42 } };
    await recordBoth('item.optional ?? 5', root, root, 5);
    await recordBoth('item.explicitNull ?? 5', root, root, 5);
    await recordBoth('item.answer ?? 5', root, root, 42);
    const options = { environment: recordEvalEnvironment };
    expect(() => evaluateExpression('item.missing ?? 5', root, root, caller, options)).toThrow();
    await expect(
      evaluateExpressionAsync('item.missing ?? 5', execution(root, root), caller, options),
    ).rejects.toThrow();
    await recordBoth('item.missing?.answer', root, root, null);
  });

  it('preserves direct Field undefined and never enters a throwing transparent getter', async () => {
    let reads = 0;
    const field = {
      direct: undefined,
      get value() {
        reads++;
        throw new Error('wrong fallback');
      },
    };
    const root = { field };
    await recordBoth('field.direct ?? 6', root, root, 6);
    expect(reads).toBe(0);
    await recordBoth('field.direct', root, root, undefined);
    expect(reads).toBe(0);
  });

  it('does not mistake an explicitly undefined Field materialization for missing', async () => {
    const root = { field: { value: undefined } };
    await recordBoth('field.value ?? 7', root, root, 7);
    await recordBoth('field ?? 7', root, root, 7);
  });

  it('distinguishes sparse holes, own undefined slots and inherited slots', async () => {
    const rows = new Array<unknown>(2);
    rows[0] = undefined;
    const root = { rows };
    expect(lookupStructuralMember(rows, 0)).toEqual({ found: true, value: undefined });
    expect(lookupStructuralMember(rows, 1)).toEqual({ found: false });
    await recordBoth('rows[0] ?? 11', root, root, 11);
    const opts = { environment: recordEvalEnvironment };
    expect(() => evaluateExpression('rows[1] ?? 11', root, root, caller, opts)).toThrow();
    await expect(
      evaluateExpressionAsync('rows[1] ?? 11', execution(root, root), caller, opts),
    ).rejects.toThrow();
  });

  it('keeps native array members above keyed identity and id ahead of key', async () => {
    const root = {
      rows: [
        { id: 'A', key: 'B', value: { score: undefined } },
        { key: 'C', value: { score: 3 } },
      ],
    };
    await recordBoth('rows.A.score ?? 6', root, root, 6);
    await recordBoth('rows.C.score', root, root, 3);
    expect(lookupStructuralMember(root.rows, 'B')).toEqual({ found: false });
    expect(lookupStructuralMember(root.rows, 'length')).toEqual({ found: true, value: 2 });
  });

  it('preserves marked CTX alias priority even when canonical target contains undefined', async () => {
    const root = {
      [MODERN_CTX_ALIASES]: true,
      runtime: { user: undefined as unknown },
      user: 'SHADOW',
    };
    expect(lookupContextMember(root, 'user')).toEqual({ found: true, value: undefined });
    await ctxBoth("user ?? 'empty'", root, root, 'empty');
    await recordBoth('user', root, root, 'SHADOW');
    await ctxBoth("$.user ?? 'empty'", root, root, 'empty');
  });

  it('distinguishes a present undefined CTX selector value from a missing selector', async () => {
    const present = {
      ui: { level: { control: { host: 'page', kind: 'entry' }, data: undefined } },
    };
    await ctxBoth('#data ?? 23', present, present.ui.level, 23);
    const missing = { ui: { level: { control: { host: 'page', kind: 'entry' } } } };
    const tree = new ContextTreeRuntime(missing);
    expect(() => tree.evaluateExpression('#data ?? 23', missing.ui.level, caller)).toThrow();
    await expect(
      tree.evaluateExpressionAsync('#data ?? 23', execution(missing, missing.ui.level), caller),
    ).rejects.toThrow();
  });

  it('keeps standalone record access restricted to the supplied record graph', async () => {
    const root = { value: undefined, hidden: { secret: 'do not expose' } };
    await recordBoth('value ?? 14', { value: root.value }, { value: root.value }, 14);
    const record = { value: root.value };
    const opts = { environment: recordEvalEnvironment };
    expect(() => evaluateExpression('hidden.secret', record, record, caller, opts)).toThrow();
  });

  it('preserves dynamic member keys and absent optional behavior', async () => {
    const root = { key: 'slot', item: { slot: undefined } };
    await recordBoth('item.(key) ?? 77', root, root, 77);
    await recordBoth('item.nope?.child', root, root, null);
  });

  it('does not delegate a present undefined direct member to custom transparency', async () => {
    const token = { direct: undefined };
    const root = { token };
    let descriptions = 0;
    const custom: IEvalEnvironment = {
      resolveVariable: (variable, base, scope, opts) =>
        recordEvalEnvironment.resolveVariable(variable, base, scope, opts),
      resolveVariableAsync: (variable, base, scope, opts) =>
        recordEvalEnvironment.resolveVariableAsync(variable, base, scope, opts),
      describeValue(value) {
        descriptions++;
        return value === token
          ? { kind: 'stored', readValue: () => ({ direct: 15 }) }
          : { kind: 'ordinary', value };
      },
    };
    const options = { environment: custom };
    expect(evaluateExpression('token.direct ?? 2', root, root, caller, options)).toBe(2);
    expect(
      await evaluateExpressionAsync('token.direct ?? 2', execution(root, root), caller, options),
    ).toBe(2);
    // Final resolved undefined may be described, but the token itself cannot
    // be re-described in a fallback path after an existing direct member.
    expect(descriptions).toBeGreaterThanOrEqual(2);
  });
});

describe('03D R4 — CTX diagnostic and accessor consumers', () => {
  it('describes inherited and own undefined CTX members, but not absent ones', () => {
    const root = Object.create({ inherited: undefined }) as { inherited?: unknown; own?: unknown };
    root.own = undefined;
    const ctx = new ContextTreeRuntime(root);
    expect(ctx.describe('ctx.inherited')?.javascriptType).toBe('undefined');
    expect(ctx.describe('ctx.own')?.javascriptType).toBe('undefined');
    expect(ctx.describe('ctx.missing')).toBeNull();
    // Public get remains value-only even though the diagnostic description
    // uses the full found/absent contract.
    expect(ctx.get('ctx.inherited')).toBeUndefined();
    expect(ctx.get('ctx.missing')).toBeUndefined();
  });

  it('reads a present getter once, including when it returns undefined', async () => {
    let reads = 0;
    const root = {
      item: {
        get optional() {
          reads++;
          return undefined;
        },
      },
    };
    await recordBoth('item.optional ?? 5', root, root, 5);
    expect(reads).toBe(2); // one per sync and async invocation
    const ctx = new ContextTreeRuntime(root);
    // Tree initialization may inspect getter-backed members for its statistics;
    // assert the delta from describe(), not a global count across both owners.
    const beforeDescribe = reads;
    const description = ctx.describe('ctx.item.optional');
    expect(description?.javascriptType).toBe('undefined');
    expect(reads).toBe(beforeDescribe + 1); // no redundant missing-member retry
  });

  it('keeps optional navigation nullish and absence distinct', async () => {
    const root = { item: { optional: undefined, nil: null } };
    await recordBoth('item.optional?.child', root, root, null);
    await recordBoth('item.nil?.child', root, root, null);
    await recordBoth('item.notHere?.child', root, root, null);
    const opts = { environment: recordEvalEnvironment };
    expect(() => evaluateExpression('item.optional.child', root, root, caller, opts)).toThrow();
  });
});

describe('03D R4 — lexical and metadata consumer boundaries', () => {
  it('keeps inherited local undefined above a defined ancestor', async () => {
    const local = Object.create({ flag: undefined }) as { flag?: unknown };
    const root = { flag: true, local };
    await recordBoth('flag ?? false', root, local, false);
    await ctxBoth('flag ?? false', root, local, false);
  });

  it('uses an undefined ancestor only when nearer scopes truly lack the member', async () => {
    const root = { option: undefined, child: { leaf: { other: 1 } } };
    await recordBoth('option ?? 12', root, root.child.leaf, 12);
    await ctxBoth('option ?? 12', root, root.child.leaf, 12);
  });

  it('preserves a calculated Field owner with a present undefined sibling', async () => {
    const root = {
      sibling: 99,
      child: { sibling: undefined, field: { expression: 'sibling ?? 17', value: 0 } },
    };
    await recordBoth('field', root, root.child, 17);
    await ctxBoth('field', root, root.child, 17);
  });

  it('resolves null-prototype API-style records with no artificial parent members', async () => {
    const record: Record<string, unknown> = Object.create(null);
    record['item'] = undefined;
    const root = { item: 91, row: record };
    await recordBoth('item ?? 7', root, record, 7);
    expect(lookupStructuralMember(record, 'toString')).toEqual({ found: false });
  });

  it('describes undefined through canonical marked aliases, without using shadow properties', () => {
    const root = {
      [MODERN_CTX_ALIASES]: true,
      runtime: { user: undefined as unknown },
      user: { id: 'SHADOW' },
    };
    const ctx = new ContextTreeRuntime(root);
    expect(ctx.describe('ctx.user')?.javascriptType).toBe('undefined');
    expect(ctx.get('ctx.user')).toBeUndefined();
  });
});
