import { describe, expect, it } from 'vitest';
import {
  compileExpression,
  evaluateCompiledExpression,
  ContextTreeRuntime,
  enumItemsForField,
  resolveMetadataText,
  sysBOUsersMetadata,
} from '@manatos/shared';
import { compileEntryEnumPolicyExpression } from '../src/components/entry/EntryEditState.js';
import {
  deriveEntryFieldState,
  entryAvailableOptions,
  entryEvaluationScope,
  resolveEntryOptions,
  uiEntryCaption,
  uiEntryFieldPresentation,
  uiEntryFieldTools,
  uiEntryTabs,
} from '../src/index.js';

describe('Entry editing foundation', () => {
  const original = {
    id: '1',
    name: 'yiannis',
    firstName: 'Yiannis',
    lastName: 'Manatos',
    email: 'yiannis@example.com',
    enabled: true,
    role: 'User',
  };
  const options = entryAvailableOptions('sys-users', 'EN');

  it('rewrites parsed Enum-option references without changing quoted literals, scalar values or unrelated paths', () => {
    const enumOptions = {
      status: [{ value: 'Active', label: 'Active', trait: true }],
      category: [{ value: 'Enabled', label: 'Enabled', trait: true }],
    };
    const scope = entryEvaluationScope(
      { status: 'Active', category: 'Enabled', other: { status: { option: { trait: true } } } },
      'edit',
      { update: true },
      enumOptions,
    );
    const caller = {
      source: 'renderer' as const,
      sourcePath: 'entry.field.status',
      purpose: 'test Enum policy',
    };
    const evaluate = (expression: string): unknown =>
      evaluateCompiledExpression(
        compileEntryEnumPolicyExpression(expression, enumOptions),
        scope,
        scope,
        caller,
      );

    expect(evaluate('status.option.trait === true && status === "Active"')).toBe(true);
    expect(evaluate('category.option.trait === true && status.option.trait === true')).toBe(true);
    expect(evaluate('status["option"].trait === true')).toBe(true);
    expect(evaluate('status?.option.trait === true')).toBe(true);
    expect(evaluate('status.option?.trait === true')).toBe(true);
    expect(evaluate('status?.option?.trait === true')).toBe(true);
    expect(evaluate('other.status.option.trait === true')).toBe(true);
    expect(evaluate('fields.status.option.trait === true')).toBe(true);
    expect(evaluate("'status.option' === 'fields.status.option'")).toBe(false);
    expect(evaluate('"status.option" === "fields.status.option"')).toBe(false);
    expect(evaluate("'it\\'s status.option' === 'it\\'s status.option'")).toBe(true);
    expect(evaluate('status === "Active" ? status.option.trait : false')).toBe(true);

    const source = 'status.option.trait === true';
    const canonical = compileExpression(source);
    const originalAst = JSON.stringify(canonical.ast);
    const transformed = compileEntryEnumPolicyExpression(source, enumOptions);
    expect(JSON.stringify(canonical.ast)).toBe(originalAst);
    expect(compileExpression(source).ast).toBe(canonical.ast);
    expect(transformed).not.toBe(canonical);
    expect(transformed.source).toBe(source);
    expect(JSON.stringify(transformed.ast)).not.toBe(originalAst);
    const ctx = new ContextTreeRuntime({ state: 'unrelated' });
    expect(ctx.evaluateCompiledExpression(transformed, scope, caller)).toBe(true);
  });

  it('rewrites Enum references inside parsed dynamic and optional paths', () => {
    const options = { status: [{ value: 'Active', label: 'Active' }] };
    const scope = entryEvaluationScope(
      { status: 'Active', lookup: { Active: 'Matched' } },
      'edit',
      {},
      options,
    );
    const caller = { source: 'renderer' as const, purpose: 'dynamic enum option policy' };
    for (const expression of [
      "lookup.(status.option.value) === 'Matched'",
      "lookup?.(status.option.value) === 'Matched'",
    ]) {
      expect(
        evaluateCompiledExpression(
          compileEntryEnumPolicyExpression(expression, options),
          scope,
          scope,
          caller,
        ),
      ).toBe(true);
    }
  });

  it('preserves the actual Principal parent policy using enum option traits', () => {
    const base = { principalType: 'Person', parentId: null };
    const person = deriveEntryFieldState('sys-principals', base, base, 'edit', { update: true });
    const company = { ...base, principalType: 'Company' };
    const companyState = deriveEntryFieldState('sys-principals', company, company, 'edit', {
      update: true,
    });
    expect(person.fields.parentId?.editable).toBe(true);
    expect(companyState.fields.parentId?.editable).toBe(false);
  });

  it('uses contextual grammatical forms without changing the canonical singular label', () => {
    for (const language of ['EN', 'EL'] as const) {
      const expected = resolveMetadataText('@CM.EditEntryCaption', language)
        .replace('{entity}', resolveMetadataText(sysBOUsersMetadata.label, language))
        .replace(
          '{entityGenitive}',
          resolveMetadataText(
            sysBOUsersMetadata.labelForms?.genitive ?? sysBOUsersMetadata.label,
            language,
          ),
        )
        .replace('{name}', 'Yiannis Manatos');
      expect(
        uiEntryCaption('sys-users', { ...original, fullName: 'Yiannis Manatos' }, language),
      ).toBe(expected);
    }
  });

  it('uses the same option resolution for canonical and inline options, retaining icons', () => {
    const enumOptions = resolveEntryOptions({ type: 'enum', enum: 'SysBOUserRole' }, 'EL');
    const declared = enumItemsForField(sysBOUsersMetadata.fieldDefinition.role);
    expect(enumOptions.map((item) => [item.value, item.label, item.icon])).toEqual(
      declared.map((item) => [
        String(item.value),
        resolveMetadataText(item.label ?? String(item.value), 'EL'),
        item.icon,
      ]),
    );
    const inlineOptions = resolveEntryOptions(
      {
        type: 'enum',
        enumItems: [
          { value: 'one', label: { EN: 'One', EL: 'Ένα' }, icon: 'star' },
          { value: 'two', label: 'Two' },
        ],
      },
      'EL',
    );
    expect(inlineOptions).toEqual([
      { value: 'one', label: 'Ένα', icon: 'star' },
      { value: 'two', label: 'Two' },
    ]);
    expect(resolveEntryOptions({ type: 'enum', enum: 'MissingEnum' }, 'EN')).toEqual([]);
  });

  it('keeps current/original as sole values, with derived dirty and validation state', () => {
    const initial = deriveEntryFieldState(
      'sys-users',
      original,
      original,
      'edit',
      { update: true },
      options,
    );
    expect(initial.fields.email?.dirty).toBe(false);
    expect(initial.aggregate.dirty).toBe(false);

    const changed = { ...original, email: '' };
    const next = deriveEntryFieldState(
      'sys-users',
      original,
      changed,
      'edit',
      { update: true },
      options,
    );
    expect(next.fields.email).toMatchObject({
      visible: true,
      editable: true,
      dirty: true,
      valid: false,
    });
    expect(next.aggregate).toMatchObject({ dirty: true, valid: false, saveReady: false });
    expect(entryEvaluationScope(changed, 'edit', {}).fields).toHaveProperty('email');
  });

  it('does not grant editing based on UI presentation alone', () => {
    const denied = deriveEntryFieldState(
      'sys-users',
      original,
      original,
      'edit',
      { update: false },
      options,
    );
    expect(denied.fields.email?.editable).toBe(false);
    const viewer = deriveEntryFieldState(
      'sys-users',
      original,
      original,
      'view',
      { update: true },
      options,
    );
    expect(viewer.fields.email?.editable).toBe(false);
    expect(viewer.fields.fullName?.editable).toBe(false);
  });

  it('does not lock calculated License Fields merely because they have formulas', () => {
    const original = {
      validFrom: '2026-09-01',
      validityDuration: { years: 0, months: 1, days: 14 },
      validUntil: '2026-10-15',
    };
    const editable = deriveEntryFieldState('sys-licenses', original, original, 'edit', {
      update: true,
    });
    for (const key of ['validFrom', 'validityDuration', 'validUntil'])
      expect(editable.fields[key]?.editable).toBe(true);

    const changed = deriveEntryFieldState(
      'sys-licenses',
      original,
      { ...original, validityDuration: { years: 0, months: 2, days: 14 } },
      'edit',
      { update: true },
    );
    expect(changed.fields.validityDuration?.dirty).toBe(true);
    expect(changed.aggregate.dirty).toBe(true);
    expect(
      deriveEntryFieldState('sys-licenses', original, original, 'view', { update: true }).fields
        .validityDuration?.editable,
    ).toBe(false);
  });

  it('presents enum option labels and enables only actual field tools', () => {
    const state = deriveEntryFieldState(
      'sys-users',
      original,
      { ...original, name: '  yiannis  ' },
      'edit',
      { update: true },
      options,
    );
    const field = uiEntryFieldPresentation(
      'sys-users',
      'name',
      '  yiannis  ',
      'EN',
      undefined,
      undefined,
      undefined,
      state.fields.name,
    );
    expect(field).not.toBeNull();
    expect(field?.dirty).toBe(true);
    const tools = uiEntryFieldTools(field!);
    expect(tools.find((tool) => tool.id === 'revert')?.enabled).toBe(true);
    expect(tools.find((tool) => tool.id === 'trim')?.enabled).toBe(true);
    expect(tools.some((tool) => tool.id === 'inspect-ctx')).toBe(false);
  });

  it('localizes actual Field Tools without changing their action identities or permission semantics', () => {
    const state = deriveEntryFieldState(
      'sys-users',
      original,
      original,
      'edit',
      { update: true },
      options,
    );
    const en = uiEntryFieldPresentation(
      'sys-users',
      'name',
      original.name,
      'EN',
      undefined,
      undefined,
      undefined,
      state.fields.name,
    );
    const el = uiEntryFieldPresentation(
      'sys-users',
      'name',
      original.name,
      'EL',
      undefined,
      undefined,
      undefined,
      state.fields.name,
    );
    expect(en).not.toBeNull();
    expect(el).not.toBeNull();
    const enTools = uiEntryFieldTools(en!, { inspectCtx: true });
    const elTools = uiEntryFieldTools(el!, { inspectCtx: true });
    expect(elTools.map((tool) => [tool.id, tool.enabled])).toEqual(
      enTools.map((tool) => [tool.id, tool.enabled]),
    );
    expect(elTools.find((tool) => tool.id === 'copy')?.label).toBe(
      resolveMetadataText('@CM.FieldToolCopy', 'EL'),
    );
    expect(elTools.find((tool) => tool.id === 'inspect-ctx')?.label).toBe(
      resolveMetadataText('@CM.FieldToolInspect', 'EL'),
    );
    expect(elTools.every((tool) => !tool.label.startsWith('@CM.'))).toBe(true);
  });

  it('preserves the Authentication tab only under its metadata permission rule', () => {
    expect(
      uiEntryTabs('sys-users', 'EN', {
        mode: 'edit',
        permissions: { update: true },
        record: original,
      }).some((tab) => tab.id === 'authentication'),
    ).toBe(true);
    expect(
      uiEntryTabs('sys-users', 'EN', {
        mode: 'edit',
        permissions: { update: false },
        record: original,
      }).some((tab) => tab.id === 'authentication'),
    ).toBe(false);
  });
});
