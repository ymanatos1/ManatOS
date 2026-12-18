import { access, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const ui = (path: string) => readFile(resolve(here, '..', '..', path), 'utf8');
const shared = (path: string) => readFile(resolve(here, '..', '..', '..', 'shared', path), 'utf8');
const api = (path: string) => readFile(resolve(here, '..', '..', '..', 'api', path), 'utf8');

describe('canonical field type / value-source architecture', () => {
  it('keeps one field renderer path regardless of calculation source', async () => {
    const form = await ui('views/components/sysbo/entry/fields/form-field.ejs');
    const dispatcher = await ui('views/components/sysbo/entry/fields/entity-field.ejs');

    expect(form).toContain("include('entity-field'");
    expect(form).toContain('const calculation = field.calculation');
    expect(form).not.toContain("include('reference-select'");
    expect(form).not.toContain("include('calculated-field'");
    expect(dispatcher).toContain("field.type === 'reference'");
    expect(dispatcher).toContain("field.type === 'enum'");
    expect(dispatcher).not.toContain('calculation');
    expect(dispatcher).not.toContain('persisted');

    await expect(
      access(resolve(here, '..', '..', 'views/components/sysbo/entry/fields/calculated-field.ejs')),
    ).rejects.toThrow();
  });

  it('defines renderable calculations on canonical typed fields rather than a parallel derivedFields catalogue', async () => {
    const types = await shared('src/metadata/bo/types.ts');
    const identity = await shared('src/metadata/bo/manatos/auth/bo-users.ts');
    const business = await shared('src/metadata/bo/manatos/principals/bo-principals.ts');
    const contact = await shared('src/metadata/bo/manatos/contacts/bo-addresses.ts');

    expect(types).toContain('calculation?: Readonly<SysBOFieldCalculationMetadata>');
    expect(types).toContain('persisted?: boolean');
    expect(types).not.toContain('triggeredBy?: readonly string[]');
    for (const source of [types, identity, business, contact])
      expect(source).not.toContain('derivedFields');
    expect(identity).toContain("key: 'fullName'");
    expect(identity).toContain("key: 'emailVerificationStatus'");
    expect(identity).toContain("key: 'localPasswordStatus'");
    expect(business).toContain("key: 'rootId'");
  });

  it('keeps summary as a higher-level canonical-field container rather than a calculated-field renderer', async () => {
    const tabs = await ui('views/components/sysbo/entry/shell/entry-tab-content.ejs');
    const summary = await ui('views/components/sysbo/entry/content/summary.ejs');
    expect(tabs).toContain("include('../content/summary'");
    expect(summary).toContain('metadata.fieldDefinition[key]');
    expect(summary).toContain('valueFor(key)');
    expect(summary).toContain('data-v2-summary-field-key="<%= key %>"');
    expect(summary).not.toContain('derived');
    expect(summary).not.toContain('field.calculation');
  });

  it('keeps calculation scheduling generic and delegates type-specific DOM synchronization to field-components', async () => {
    const formRuntime = await ui('public/js/sysbo/entry/form-runtime.js');
    const fieldRuntime = await ui('public/js/sysbo/entry/field-runtime.js');

    expect(formRuntime).toContain(
      'const canonicalFieldDefinitions = entryEntity?.metadata?.fieldDefinition || {}',
    );
    expect(formRuntime).toContain('const projectFieldFromCtx = (key) =>');
    expect(formRuntime).toContain('ManatOS?.fieldComponents?.setFieldValue');
    expect(formRuntime).toContain('projectCtxFieldChange(change)');
    expect(formRuntime).toContain('{ emit: false }');
    expect(formRuntime).toContain('definition?.calculation?.expression');
    expect(formRuntime).not.toContain(
      "form.querySelectorAll('[data-field-calculation-expression]')",
    );
    expect(formRuntime).toContain('const entryPagePath = form.dataset.ctxScopePath || null;');
    expect(formRuntime).toContain('const entryPageFieldsPath = `${entryPagePath}.data.fields`;');
    expect(formRuntime).toContain("surfaceRuntime.register('reactive-entry-form', install);");
    expect(formRuntime).toContain('const pagePath = entryPagePath;');
    expect(formRuntime).not.toContain('data-ctx-calculated-field');
    expect(fieldRuntime).toContain('const setFieldValue =');
    expect(fieldRuntime).toContain('const setReferenceValue =');
    expect(fieldRuntime).toContain('const setEnumValue =');
  });

  it('materializes persisted calculations from canonical field metadata at the storage boundary', async () => {
    const service = await api('src/services/sysbo/generic-service.ts');
    const persistedCalculation = await api('src/storage/persisted-calculation.ts');

    expect(service).toContain('materializePersistedCalculations');
    expect(persistedCalculation).toContain('field.calculation?.persisted === true');
    expect(persistedCalculation).toContain(
      'sourcePath: `fieldDefinition.${field.key}.calculation`',
    );
    expect(persistedCalculation).not.toContain('metadata.derivedFields');
  });
  it('enforces metadata string lengths in the UI component and canonical CTX field mutation path', async () => {
    const text = await ui('views/components/sysbo/entry/fields/text-field.ejs');
    const fieldRuntime = await ui('public/js/sysbo/entry/field-runtime.js');
    const ctxRuntime = await ui('public/js/runtime/context-runtime.js');

    expect(text).toContain('field.minLength');
    expect(text).toContain('field.maxLength');
    expect(text).toContain('minlength=');
    expect(text).toContain('maxlength=');
    expect(fieldRuntime).toContain('applyStringLengthValidity');
    expect(fieldRuntime).toContain("control.getAttribute('minlength')");
    expect(fieldRuntime).toContain("control.getAttribute('maxlength')");
    expect(ctxRuntime).toContain('const stringLengthIssues =');
    expect(ctxRuntime).toContain("source: 'metadata-length'");
    expect(ctxRuntime).toContain('field.validationIssues =');
    expect(ctxRuntime).toContain('field.valid =');
    expect(ctxRuntime).toContain('const resolvedOption =');
    expect(ctxRuntime).toContain(
      'if (match) return updateField(match[1], match[2], value, undefined, cause)',
    );
  });
  it('resolves ordinary field variables through real CTX during explicit initialization scopes', async () => {
    const expressionRuntime = await ui('public/js/sysbo/entry/expression-runtime.js');

    expect(expressionRuntime).toContain('evaluationScopePath && runtime?.resolveVariableWithPath');
    expect(expressionRuntime).toContain(
      'runtime.resolveVariableWithPath(node, evaluationScopePath',
    );
    expect(expressionRuntime).not.toContain('explicitEvaluationScopePath');
  });

  it('keeps create-page representation tolerant of incomplete records and clears Person principal names', async () => {
    const supplemental = await ui('src/routes/sysbo/entry/supplemental-data.ts');
    const business = await shared('src/metadata/bo/manatos/principals/bo-principals.ts');

    expect(supplemental).toContain('const entryRepresentation = isNew');
    expect(supplemental).toContain('? null');
    expect(supplemental).toContain('rawPrimaryValue ?? definition.boMetadata.label');
    expect(business).toContain(
      "principalType === 'Person' ? Concatenate([firstName, lastName], ' ') : name",
    );
  });
});

// Semantic field tools are commands over canonical CTX state. The DOM is only
// an input/rendering adapter and may transiently diverge (for example browser autofill).
describe('canonical field-tool value authority', () => {
  it('reads semantic action values from CTX rather than native control state', async () => {
    const fieldRuntime = await ui('public/js/sysbo/entry/field-runtime.js');

    expect(fieldRuntime).toContain('const fieldActionContext = (action, control, root) =>');
    expect(fieldRuntime).toContain('currentValue: field.value');
    expect(fieldRuntime).toContain('const value = canonicalCopyValue(context, control, root);');
    expect(fieldRuntime).toContain('const next = context.currentValue.trim();');
    expect(fieldRuntime).toContain(
      'publishSemanticActionValue(control, context.currentValue !== true',
    );
    expect(fieldRuntime).toContain('const identity = String(recordId);');
    expect(fieldRuntime).toContain('recordId: identity');
    expect(fieldRuntime).toContain('initialSelection: context?.currentValue ?? null');

    expect(fieldRuntime).not.toContain('const value = controlValue(control, root);');
    expect(fieldRuntime).not.toContain('control.value = control.value.trim();');
    expect(fieldRuntime).not.toContain('control.checked = !control.checked;');
    expect(fieldRuntime).not.toContain('recordId: control.value');
    expect(fieldRuntime).not.toContain('initialSelection: control.value || null');
    expect(fieldRuntime).not.toContain('Native backing controls are the canonical browser value');
  });

  it('makes trim a CTX-based no-op when canonical content does not change', async () => {
    const fieldRuntime = await ui('public/js/sysbo/entry/field-runtime.js');

    expect(fieldRuntime).toContain(
      "if (!context || typeof context.currentValue !== 'string') return;",
    );
    expect(fieldRuntime).toContain('if (Object.is(next, context.currentValue)) return;');
  });
});
