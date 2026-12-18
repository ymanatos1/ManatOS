import { describe, expect, it } from 'vitest';

import {
  MODERN_CTX_ALIASES,
  ContextTreeRuntime,
  CtxEvalEnvironment,
  canonicalContextRootMembers,
  contextCollectionMemberKey,
  contextPathOf,
  resolveContextMember,
  resolveContextMembers,
  evaluateExpression,
  evaluateExpressionAsync,
} from '../src/index.js';

import { locateObjectByIdentity } from '../src/values/identity-location.js';
import { collectionMemberKey, resolveStructuralMember } from '../src/values/structural-lookup.js';

const caller = { source: 'test' as const, purpose: 'Phase 03B neutral extraction contracts' };
const asyncExecution = (root: unknown, scope: unknown) => ({
  owner: 'phase03b',
  root,
  scope,
  capabilities: [] as const,
});

const both = async (expression: string, root: unknown, scope: unknown, expected: unknown) => {
  expect(evaluateExpression(expression, root, scope, caller)).toEqual(expected);
  expect(await evaluateExpressionAsync(expression, asyncExecution(root, scope), caller)).toEqual(
    expected,
  );
};

describe('Phase 03B — structural member and identity extraction characterization', () => {
  it('keeps neutral member lookup unaware of CTX alias markers', () => {
    const root = {
      [MODERN_CTX_ALIASES]: true,
      entities: 'ordinary',
      runtime: { entities: 'canonical' },
    };
    expect(resolveStructuralMember(root, 'entities')).toBe('ordinary');
    expect(resolveContextMember(root, 'entities')).toBe('canonical');
    expect(collectionMemberKey({ id: 'A', key: 'B' })).toBe('A');
  });

  it('returns deterministic first-match identity paths without cross-call caching', () => {
    const leaf = { value: 10 };
    const rows = [{ id: 'one', leaf }];
    const root = { rows };
    const first = locateObjectByIdentity(root, leaf);
    expect(first?.nodes).toEqual([root, rows, rows[0], leaf]);
    expect(first?.members).toEqual(['rows', 0, 'leaf']);
    rows[0]!.leaf = { value: 20 };
    expect(locateObjectByIdentity(root, leaf)).toBeNull();
    expect(locateObjectByIdentity(root, rows[0]!.leaf)?.members).toEqual(['rows', 0, 'leaf']);
  });

  it('prefers nonempty id over key, allows key fallback, and uses first duplicate match', () => {
    const idAndKey = { id: 'primary', key: 'secondary', value: 1 };
    const fallback = { id: '', key: 'fallback', value: 2 };
    const duplicate = { id: 'primary', value: 3 };
    const rows = [idAndKey, fallback, duplicate];
    expect(contextCollectionMemberKey(idAndKey)).toBe('primary');
    expect(contextCollectionMemberKey(fallback)).toBe('fallback');
    expect(contextCollectionMemberKey({ id: 5, key: 'other' })).toBe('other');
    expect(contextCollectionMemberKey({ id: '', key: '' })).toBeNull();
    expect(contextCollectionMemberKey(null)).toBeNull();
    expect(contextCollectionMemberKey(0)).toBeNull();
    expect(resolveContextMember(rows, 'primary')).toBe(idAndKey);
    expect(resolveContextMember(rows, 'secondary')).toBe(undefined);
    expect(resolveContextMember(rows, 'fallback')).toBe(fallback);
    rows.reverse();
    expect(resolveContextMember(rows, 'primary')).toBe(duplicate);
  });

  it('retains direct array properties and positional precedence over keyed rows', () => {
    const rows = [
      { id: '0', value: 'key' },
      { id: 'length', value: 'not-property' },
    ];
    expect(resolveContextMember(rows, 0)).toBe(rows[0]);
    expect(resolveContextMember(rows, '0')).toBe(rows[0]);
    expect(resolveContextMember(rows, 'length')).toBe(2);
    expect(resolveContextMember(rows, 'find')).toBe(rows.find);
    expect(resolveContextMember(rows, '1')).toBe(rows[1]);
    expect(resolveContextMember(rows, 9)).toBe(undefined);
    expect(resolveContextMember(rows, 'not-present')).toBe(undefined);
    expect(resolveContextMember(rows, 'toString')).toBe(rows.toString);
  });

  it('retains inherited object property access, excludes primitive member access', () => {
    const inherited = { inherited: 4 };
    const object = Object.create(inherited) as Record<string, unknown>;
    object.direct = 7;
    expect(resolveContextMember(object, 'direct')).toBe(7);
    expect(resolveContextMember(object, 'inherited')).toBe(4);
    expect(resolveContextMember(object, 9)).toBe(undefined);
    expect(resolveContextMember('text', 'length')).toBe(undefined);
    expect(resolveContextMember(null, 'id')).toBe(undefined);
  });

  it('applies aliases only on a marked CTX root and keeps root alias priority', () => {
    const plain = { entities: 'ordinary', runtime: { entities: 'canonical' } };
    expect(resolveContextMember(plain, 'entities')).toBe('ordinary');
    const marked = {
      [MODERN_CTX_ALIASES]: true,
      entities: 'shadow',
      enums: 'shadow-enums',
      user: 'shadow-user',
      runtime: { entities: { A: 1 }, enums: { B: 2 }, user: { id: 'modern' } },
      nested: { entities: 'nested', user: 'nested-user' },
    };
    expect(resolveContextMember(marked, 'entities')).toBe(marked.runtime.entities);
    expect(resolveContextMember(marked, 'enums')).toBe(marked.runtime.enums);
    expect(resolveContextMember(marked, 'user')).toBe(marked.runtime.user);
    expect(resolveContextMembers(marked, ['entities', 'A'])).toBe(1);
    expect(resolveContextMembers(marked, ['nested', 'entities'])).toBe('nested');
    expect(resolveContextMember(marked.nested, 'user')).toBe('nested-user');
    expect(canonicalContextRootMembers(marked, ['user', 'id'])).toEqual(['runtime', 'user', 'id']);
    expect(canonicalContextRootMembers(plain, ['user', 'id'])).toEqual(['user', 'id']);
    expect(
      resolveContextMember({ [MODERN_CTX_ALIASES]: false, entities: 'ordinary' }, 'entities'),
    ).toBe('ordinary');
  });

  it('retains exact identity paths through arrays, ids, UUIDs and original key formatting', () => {
    const direct = { value: 1 };
    const semantic = { id: 'A', child: { value: 2 } };
    const uuid = { id: '0123-4567', child: { value: 3 } };
    const root = { rows: [direct, semantic, uuid], 'bad-key': { value: 4 } };
    expect(contextPathOf(root, root)).toBe('ctx');
    expect(contextPathOf(root, direct)).toBe('ctx.rows[0]');
    expect(contextPathOf(root, semantic.child)).toBe('ctx.rows.A.child');
    expect(contextPathOf(root, uuid.child)).toBe('ctx.rows["0123-4567"].child');
    expect(contextPathOf(root, root['bad-key'])).toBe('ctx.bad-key');
    expect(contextPathOf(root, { value: 1 })).toBeNull();
    expect(contextPathOf(4, 4)).toBe('ctx');
  });

  it('is cycle-safe and preserves first-discovered shared-object path', () => {
    const target = { ok: 1 };
    const branch = { target };
    const root: Record<string, unknown> = { left: branch, right: { target } };
    branch.target = target;
    root.loop = root;
    expect(contextPathOf(root, target)).toBe('ctx.left.target');
    expect(contextPathOf(root, root)).toBe('ctx');
    expect(contextPathOf(root, {})).toBeNull();
  });

  it('limits both ancestry and diagnostic paths to array elements (not extra props)', () => {
    const row = { name: 'extra' };
    const rows = Object.assign([{ id: 'a' }], { extra: row });
    const root = { rows };
    const selector = { kind: 'variable' as const, path: '#', members: ['#'], absolute: false };
    const env = new CtxEvalEnvironment(new ContextTreeRuntime(root));
    const parent = env.resolveVariable(selector, root, rows[0], {});
    expect(parent.found).toBe(true);
    expect(parent.value).toBe(rows);
    expect(env.resolveVariable(selector, root, row, {}).found).toBe(false);
    expect(contextPathOf(root, row)).toBeNull();
  });

  it('retains the legacy iterator-vs-index distinction for unusual arrays', () => {
    const inserted = { name: 'iterator-only' };
    const indexed = { name: 'index-only' };
    const rows = [indexed];
    rows[Symbol.iterator] = function* () {
      yield inserted;
      return undefined;
    };
    const root = { rows };
    const selector = { kind: 'variable' as const, path: '#', members: ['#'], absolute: false };
    // Lexical ancestry historically follows the array iterator; diagnostics
    // historically follow concrete numeric indices.
    const env = new CtxEvalEnvironment(new ContextTreeRuntime(root));
    expect(env.resolveVariable(selector, root, inserted, {}).value).toBe(rows);
    expect(env.resolveVariable(selector, root, indexed, {}).found).toBe(false);
    expect(contextPathOf(root, indexed)).toBe('ctx.rows[0]');
    expect(contextPathOf(root, inserted)).toBeNull();
  });

  it('preserves first-token direct member precedence and nested transparent fallback', async () => {
    const root = { object: { value: { direct: 3, nested: 9 }, direct: 5 } };
    await both('object.direct', root, root, 5);
    await both('object.nested', root, root, 9);
    await both('object.value.nested', root, root, 9);
  });

  it('preserves sync/async array and marked-root member semantics without new resolver copies', async () => {
    const root = {
      [MODERN_CTX_ALIASES]: true,
      runtime: { entities: { a: { label: 'A' } }, enums: {}, user: null },
      entities: { a: { label: 'OLD' } },
      rows: [
        { id: 'one', score: 2 },
        { key: 'two', score: 3 },
      ],
    };
    // The historical *implicit* public evaluator is CTX-compatible. Explicit
    // recordEvalEnvironment remains record-only; see Phase 03C tests.
    const ctx = new ContextTreeRuntime(root);
    expect(ctx.evaluateExpression('entities.a.label', root, caller)).toBe('A');
    expect(
      await ctx.evaluateExpressionAsync('entities.a.label', asyncExecution(root, root), caller),
    ).toBe('A');
    await both('entities.a.label', root, root, 'A');
    await both('rows.one.score + rows.two.score', root, root, 5);
  });
});
