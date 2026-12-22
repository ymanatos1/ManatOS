import type {
  UiEntityInvocation,
  UiInvocationFieldRule,
} from '../../runtime/surface/invocation.js';
import { normalizeUiFieldEditValue } from '../fields/field-types.js';
import type { UiEntryPolicyEvaluator } from './EntryContextCapabilities.js';
import {
  entryPlatformPolicy,
  entryPolicyReferenceMatches,
  type EntryReferenceRestriction,
  type EntryFieldRestriction,
} from '../../policies/platform-entry-policy.js';
import { createUiFieldBehavior } from '../fields/registry.js';
import type { UiFieldReferences } from '../fields/field-types.js';
import {
  allSysBOMetadata,
  allSysBOUIMetadata,
  compileExpression,
  enumItemsForField,
  equivalentCalculatedValue,
  evaluateCompiledExpressionScoped as evaluateCompiledExpression,
  recordEvalEnvironment,
  type CompiledExpression,
  type ExpressionNode,
  type ExpressionPathMember,
  calculateEntryAggregatePolicy,
  staticEntryFieldUx,
  entryPolicyRequired,
  entryPolicyLockedValue,
  isRecordSavingField,
  reconcileRestrictedOptionValue,
  entryPolicyValueMatches,
  isEmptyEntryFieldValue,
  resolveSysBOUIView,
  relationshipForField,
  resolveMetadataText,
  type MetadataLanguage,
  type SysBOUIFieldOverrideMetadata,
  type SysBOFieldMetadata,
  type SysBOEnumItemMetadata,
} from '@manatos/shared/modern';

type RuntimeMetadata = import('../../runtime/ctx2-ui-root.js').UiRuntimeCatalogue;

export interface UiEntryFieldState {
  readonly visible: boolean;
  readonly editable: boolean;
  readonly required: boolean;
  readonly label?: string;
  readonly allowedValues?: readonly string[];
  readonly excludedValues?: readonly string[];
  readonly referenceRestriction?: EntryReferenceRestriction;
  readonly dirty: boolean;
  readonly valid: boolean;
  readonly issues: readonly string[];
}
export type UiEntryFieldsState = Readonly<Record<string, UiEntryFieldState>>;

/** Canonical per-Field reversible edit journal, shared by legacy and native owners. */
export interface UiEntryFieldHistory {
  readonly changes: readonly { readonly before: unknown; readonly after: unknown }[];
  readonly cursor: number;
}

/** An edit decision contains only bookkeeping; the caller owns the one Field write. */
export function planEntryFieldEdit(
  entityKey: string,
  field: string,
  value: unknown,
  current: Readonly<Record<string, unknown>>,
  history: Readonly<Record<string, UiEntryFieldHistory>>,
  admission: Readonly<{
    readonly active: boolean;
    readonly loading: boolean;
    readonly recoveryFailed: boolean;
    readonly saving: boolean;
    readonly editable: boolean;
    /** Native physical Field creation distinguishes absent from present-undefined. */
    readonly materializeAbsentUndefined?: boolean;
  }>,
  historyOverride?: Readonly<Record<string, UiEntryFieldHistory>>,
  runtime?: RuntimeMetadata,
): Readonly<{ history?: Readonly<Record<string, UiEntryFieldHistory>> }> | null {
  if (
    !admission.active ||
    admission.loading ||
    admission.recoveryFailed ||
    admission.saving ||
    !admission.editable
  )
    return null;
  const before = current[field];
  // Use the same semantic equality as change reporting and calculations.
  // Native absent-to-undefined materialization remains a separate decision.
  if (
    historyOverride === undefined &&
    equivalentCalculatedValue(before, value) &&
    !(admission.materializeAbsentUndefined && !Object.hasOwn(current, field))
  )
    return null;
  let nextHistory = historyOverride;
  const fieldType = (
    runtime
      ? runtime.entityMetadata(entityKey)
      : allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata]
  )?.fieldDefinition[field]?.type;
  if (!nextHistory && (fieldType === 'picture' || fieldType === 'reference')) {
    const previous = history[field] ?? { changes: [], cursor: 0 };
    const changes = [
      ...previous.changes.slice(0, previous.cursor),
      { before: structuredClone(before), after: structuredClone(value) },
    ].slice(-20);
    nextHistory = { ...history, [field]: { changes, cursor: changes.length } };
  }
  return nextHistory ? { history: nextHistory } : {};
}
export type UiEntryFieldOptions = Readonly<
  Record<string, readonly Readonly<{ value: string; label: string; icon?: string }>[]>
>;

/** Ephemeral EJS0-compatible evaluation facts; never copied into CTX. */
export function entryEvaluationScope(
  record: Readonly<Record<string, unknown>>,
  mode: string,
  permissions: Readonly<Record<string, boolean>>,
  options: UiEntryFieldOptions = {},
  fieldDefinition: Readonly<Record<string, SysBOFieldMetadata>> = {},
): Record<string, unknown> {
  // Complete only the evaluation facts, never the original/current record.
  // Explicit values (including undefined) retain their original semantics.
  const values = Object.fromEntries([
    ...Object.entries(fieldDefinition)
      .filter(([, definition]) => !definition.sensitive)
      .map(([name]) => [name, null]),
    ...Object.entries(record).filter(([name]) => !fieldDefinition[name]?.sensitive),
  ]);
  const fields = Object.fromEntries(
    Object.entries(values).map(([name, value]) => [
      name,
      {
        value,
        option:
          value == null
            ? null
            : (options[name]?.find((item) => item.value === String(value)) ?? null),
        options: options[name] ?? [],
      },
    ]),
  );
  return { ...values, fields, mode, permissions };
}

/** One mechanism for subsystem enum references and entity field-declared options.
 * A declared enum is authoritative; missing/broken enum definitions never fall
 * back to unrelated inline values. This projection is never owned by #data.
 */
export function resolveEntryOptions(
  field: Pick<SysBOFieldMetadata, 'type' | 'sensitive' | 'enum' | 'enumItems' | 'enumValues'>,
  language: MetadataLanguage,
  runtime?: Pick<RuntimeMetadata, 'enumItems'>,
): readonly Readonly<{ value: string; label: string; icon?: string }>[] {
  if (field.sensitive || field.type !== 'enum') return [];
  const items =
    runtime && field.enum ? (runtime.enumItems(field.enum) ?? []) : enumItemsForField(field);
  const declared: readonly SysBOEnumItemMetadata[] = field.enum
    ? items
    : items.length
      ? items
      : (field.enumValues ?? []).map((value) => ({ value, label: value }));
  return declared.map((item) => ({
    ...item, // Policy expressions need canonical enum traits such as canHaveParent.
    value: String(item.value),
    label: resolveMetadataText(item.label ?? String(item.value), language),
    ...(item.icon ? { icon: item.icon } : {}),
  }));
}

export function entryFieldOptions(
  entityKey: string,
  fieldKey: string,
  language: MetadataLanguage,
  runtime?: RuntimeMetadata,
): readonly Readonly<{ value: string; label: string; icon?: string }>[] {
  const entity = runtime
    ? runtime.entityMetadata(entityKey)
    : allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata];
  const definition = (
    entity?.fieldDefinition as Readonly<Record<string, SysBOFieldMetadata>> | undefined
  )?.[fieldKey];
  return definition ? resolveEntryOptions(definition, language, runtime) : [];
}

/** Convenience for expression-policy evaluation only; NEVER publish to #data. */
export function entryAvailableOptions(
  entityKey: string,
  language: MetadataLanguage,
  runtime?: RuntimeMetadata,
): UiEntryFieldOptions {
  const entity = runtime
    ? runtime.entityMetadata(entityKey)
    : allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata];
  if (!entity) return {};
  return Object.fromEntries(
    Object.entries(entity.fieldDefinition)
      .filter(([, definition]) => !definition.sensitive && definition.type === 'enum')
      .map(([field]) => [field, entryFieldOptions(entityKey, field, language, runtime)]),
  );
}

/**
 * Only actual parsed Enum Field references need the EJS0-compatible `.option`
 * projection. Never rewrite expression source: strings, other CTX paths and
 * scalar Enum comparisons must retain their exact meaning. The canonical
 * shared compiler owns parsing; its cached AST is never mutated.
 */
export function compileEntryEnumPolicyExpression(
  source: string,
  options: UiEntryFieldOptions,
): CompiledExpression {
  const compiled = compileExpression(source);
  const pathName = (member: ExpressionPathMember | undefined): string | null => {
    while (member && typeof member === 'object' && member.kind === 'resolved-path')
      member = member.member;
    return typeof member === 'string' ? member : null;
  };
  const rewriteMember = (member: ExpressionPathMember): ExpressionPathMember => {
    if (typeof member !== 'object') return member;
    return member.kind === 'dynamic-path'
      ? { ...member, expression: rewrite(member.expression) }
      : { ...member, member: rewriteMember(member.member) };
  };
  const rewrite = (node: ExpressionNode): ExpressionNode => {
    switch (node.kind) {
      case 'related-entry':
        return { ...node, source: rewrite(node.source) as typeof node.source };
      case 'literal':
        return node;
      case 'variable': {
        // The parser distinguishes a standalone local Field from a member of
        // some other expression, and strings are always literal AST nodes.
        const field = pathName(node.members[0]);
        const members = node.members.map(rewriteMember);
        const isLocalOption =
          !node.absolute &&
          field !== null &&
          Object.hasOwn(options, field) &&
          pathName(members[1]) === 'option';
        return isLocalOption
          ? { ...node, path: `fields.${node.path}`, members: ['fields', ...members] }
          : { ...node, members };
      }
      case 'array':
        return { ...node, items: node.items.map(rewrite) };
      case 'function':
        return { ...node, arguments: node.arguments.map(rewrite) };
      case 'group':
        return { ...node, expression: rewrite(node.expression) };
      case 'unary':
        return { ...node, operand: rewrite(node.operand) };
      case 'binary':
        return { ...node, left: rewrite(node.left), right: rewrite(node.right) };
      case 'conditional':
        return {
          ...node,
          condition: rewrite(node.condition),
          whenTrue: rewrite(node.whenTrue),
          whenFalse: rewrite(node.whenFalse),
        };
    }
  };
  return { ...compiled, ast: rewrite(compiled.ast) };
}

/** Merge presentation policy for this operation only. Canonical BO constraints and
 * operation admission are independent and cannot be bypassed by this projection.
 * An explicit contextual lock replaces the ordinary lock-value transition too.
 */
function contextualFieldOverride(
  base: SysBOUIFieldOverrideMetadata | undefined,
  restriction: EntryFieldRestriction | undefined,
): SysBOUIFieldOverrideMetadata | undefined {
  if (!restriction) return base;
  return {
    ...base,
    ...(restriction.visible !== undefined ? { visible: restriction.visible } : {}),
    ...(restriction.editable !== undefined
      ? { editable: restriction.editable, readOnlyValue: undefined }
      : {}),
    ...(restriction.readOnlyValue !== undefined
      ? { readOnlyValue: restriction.readOnlyValue }
      : {}),
  };
}

/** Existing scalar option constraints also govern explicit Reference choices. */
export function entryFieldOptionAllowed(
  state: Pick<UiEntryFieldState, 'allowedValues' | 'excludedValues' | 'required'> | undefined,
  value: unknown,
  fieldType?: SysBOFieldMetadata['type'],
): boolean {
  // An editable reference may be temporarily empty; requiredness is checked by draft validation.
  if (fieldType === 'reference' && isEmptyEntryFieldValue(value)) return true;
  return (
    (!state?.allowedValues || entryPolicyValueMatches(state, value)) &&
    !(typeof value === 'string' && state?.excludedValues?.includes(value))
  );
}

/** Invocation options narrow the effective catalogue, including platform Enum traits. */
function invocationOptionValues(
  definition: SysBOFieldMetadata,
  options: UiEntryFieldOptions[string],
  rule: UiInvocationFieldRule | undefined,
  allowed: readonly string[] | undefined,
): readonly string[] | undefined {
  if (!rule) return allowed;
  let result = allowed;
  if (
    definition.type === 'enum' &&
    (rule.allowedValues || rule.excludedValues || rule.allowedEnumItemTrait)
  ) {
    result = options
      .filter(
        (option) =>
          (!allowed || allowed.includes(option.value)) &&
          (!rule.allowedValues || rule.allowedValues.includes(option.value)) &&
          !rule.excludedValues?.includes(option.value) &&
          (!rule.allowedEnumItemTrait ||
            (option as Readonly<Record<string, unknown>>)[rule.allowedEnumItemTrait] === true),
      )
      .map((option) => option.value);
  } else if (rule.allowedValues) {
    result = rule.allowedValues.filter((value) => !allowed || allowed.includes(value));
  }
  return result;
}

/** Caller data never describes generated, protected or sensitive values. */
export function assertEntryInvocationRules(
  definitions: Readonly<Record<string, SysBOFieldMetadata>>,
  rules: UiEntityInvocation['rules'],
): void {
  for (const [key, rule] of Object.entries(rules.values)) {
    const definition = definitions[key];
    if (
      !definition ||
      !isRecordSavingField(definition) ||
      definition.type === 'picture' ||
      definition.type === 'pictures'
    )
      throw new Error('Invalid Entry invocation value Field: ' + key);
    if (
      (Object.hasOwn(rule, 'fixed') && rule.fixed === undefined) ||
      (!Object.hasOwn(rule, 'fixed') &&
        Object.hasOwn(rule, 'default') &&
        rule.default === undefined)
    )
      throw new Error('Undefined Entry invocation value: ' + key);
  }
  for (const key of Object.keys(rules.fields)) {
    if (!definitions[key] || definitions[key].sensitive)
      throw new Error('Invalid Entry invocation Field: ' + key);
  }
}

/** Seed only the initial authorized Create draft. Do not replay caller defaults
 * on a persisted record, refresh, ReSignIn or a view transition. The existing
 * calculation and saving engines consume the resulting ordinary Field values. */
export function seedEntryInvocationDraft(
  entityKey: string,
  record: Readonly<Record<string, unknown>>,
  rules: UiEntityInvocation['rules'],
  runtime?: RuntimeMetadata,
): Readonly<Record<string, unknown>> {
  const metadata = runtime
    ? runtime.entityMetadata(entityKey)
    : allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata];
  if (!metadata) throw new Error('Unknown Entry invocation metadata');
  const policy = entryPlatformPolicy(runtime, entityKey);
  let next: Record<string, unknown> | undefined;
  for (const [key, rule] of Object.entries(rules.values)) {
    const fixed = Object.hasOwn(rule, 'fixed');
    if (!fixed && !Object.hasOwn(rule, 'default')) continue;
    const definition = metadata.fieldDefinition[key];
    if (
      !definition ||
      !isRecordSavingField(definition) ||
      definition.type === 'picture' ||
      definition.type === 'pictures'
    )
      throw new Error('Invalid Entry invocation value Field: ' + key);
    const value = normalizeUiFieldEditValue(definition, fixed ? rule.fixed : rule.default);
    if (value === undefined) throw new Error('Undefined Entry invocation value: ' + key);
    // Caller seeds may match an explicit contextual lock transition. Other
    // locked values must retain their authorized draft baseline.
    const restriction = policy?.field(key, 'create', next ?? record);
    if (
      restriction?.editable === false &&
      !equivalentCalculatedValue(
        value,
        entryPolicyLockedValue(policy?.field(key, 'create', record), restriction, record[key]),
      )
    )
      throw new Error('Entry invocation conflicts with a contextual Field lock: ' + key);
    if (!equivalentCalculatedValue(value, record[key])) {
      next ??= { ...record };
      next[key] = structuredClone(value);
    }
  }
  for (const [key, rule] of Object.entries(rules.fields)) {
    const definition = metadata.fieldDefinition[key];
    if (!definition || definition.sensitive)
      throw new Error('Invalid Entry invocation Field: ' + key);
    if (
      definition.type !== 'enum' ||
      !isRecordSavingField(definition) ||
      Object.hasOwn(rules.values[key] ?? {}, 'fixed')
    )
      continue;
    const restriction = policy?.field(key, 'create', next ?? record);
    if (restriction?.editable === false) continue;
    const allowed = invocationOptionValues(
      definition,
      resolveEntryOptions(definition, 'EN', runtime),
      rule,
      restriction?.allowedValues,
    );
    if (!allowed) continue;
    const current = (next ?? record)[key];
    const value = reconcileRestrictedOptionValue(current, allowed);
    if (!equivalentCalculatedValue(current, value)) {
      next ??= { ...record };
      next[key] = value;
    }
  }
  return next ?? record;
}

/** Recompute fields from the record; state is derived, never a second value authority. */
export function deriveEntryFieldState(
  entityKey: string,
  original: Readonly<Record<string, unknown>>,
  current: Readonly<Record<string, unknown>>,
  mode: 'edit' | 'view' | 'create',
  permissions: Readonly<Record<string, boolean>>,
  options?: UiEntryFieldOptions,
  evaluationContext?: UiEntryPolicyEvaluator,
  viewKey?: string,
  runtime?: RuntimeMetadata,
  references?: UiFieldReferences,
  invocation?: UiEntityInvocation['rules'],
): {
  readonly fields: UiEntryFieldsState;
  readonly aggregate: ReturnType<typeof calculateEntryAggregatePolicy>;
} {
  const entity = runtime
    ? runtime.entityMetadata(entityKey)
    : allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata];
  options ??= entryAvailableOptions(entityKey, 'EN', runtime);
  const ui = runtime
    ? runtime.entityUIMetadata(entityKey)
    : allSysBOUIMetadata[entityKey as keyof typeof allSysBOUIMetadata];
  if (!entity || !ui)
    return {
      fields: {},
      aggregate: calculateEntryAggregatePolicy({ mode, fieldDirty: false, fieldValid: true }),
    };
  const view = resolveSysBOUIView(ui, viewKey).metadata.record;
  const overrides: Readonly<Record<string, SysBOUIFieldOverrideMetadata>> = view.fieldOverrides;
  const scope = entryEvaluationScope(current, mode, permissions, options, entity.fieldDefinition);
  const evaluateBool = (
    rule: boolean | Readonly<{ expression: string }> | undefined,
    fallback: boolean,
    field: string,
  ): boolean => {
    if (rule === undefined) return fallback;
    if (typeof rule === 'boolean') return rule;
    try {
      // Compile once through the canonical parser; rebase parsed Enum-option
      // variables only. No source-text replacement or parallel parser.
      const compiled = compileEntryEnumPolicyExpression(rule.expression, options);
      const caller = {
        source: 'renderer' as const,
        sourcePath: `entry.field.${field}`,
        purpose: 'resolve Entry field policy',
      };
      return (
        (evaluationContext
          ? evaluationContext.evaluateCompiledExpression(compiled, scope, caller)
          : evaluateCompiledExpression(compiled, scope, scope, caller, {
              environment: recordEvalEnvironment,
            })) === true
      );
    } catch {
      return false;
    }
  };
  const fields: Record<string, UiEntryFieldState> = {};
  const permitted =
    (mode === 'create' ? permissions['create'] === true : permissions['update'] === true) &&
    mode !== 'view' &&
    view.readOnly !== true;
  const platformPolicy = entryPlatformPolicy(runtime, entityKey);
  for (const [key, definition] of Object.entries(entity.fieldDefinition)) {
    if (definition.sensitive) continue;
    const restriction = permitted ? platformPolicy?.field(key, mode, current) : undefined;
    const override = contextualFieldOverride(overrides[key], restriction);
    const callerRule = invocation?.fields[key];
    const fixedRule = invocation?.values[key];
    const fixed = fixedRule !== undefined && Object.hasOwn(fixedRule, 'fixed');
    const staticUx = staticEntryFieldUx(
      mode,
      definition.readOnly === true ||
        definition.generated === true ||
        (definition.applicationManaged === true &&
          definition.type !== 'picture' &&
          definition.type !== 'pictures') ||
        !permitted,
      override,
    );
    const visible =
      evaluateBool(override?.visible, staticUx.visible, key) && callerRule?.visible !== false;
    // The registered Field decides editability; Entry only applies record policy.
    const behavior = createUiFieldBehavior(entityKey, key, runtime);
    const editable =
      permitted &&
      behavior.editable &&
      staticUx.editable &&
      evaluateBool(override?.editable, true, key) &&
      callerRule?.enabled !== false &&
      callerRule?.readOnly !== true &&
      !fixed;
    const value = current[key];
    const required = entryPolicyRequired(definition, restriction) || callerRule?.required === true;
    const fieldOptions = options[key] ?? [];
    const allowedValues = invocationOptionValues(
      definition,
      fieldOptions,
      callerRule,
      restriction?.allowedValues,
    );
    const excludedValues = callerRule?.excludedValues;
    const effectiveOptions = allowedValues
      ? fieldOptions.filter((option) => allowedValues.includes(option.value))
      : fieldOptions;
    const issues = [
      ...behavior.validate(
        value,
        (editable ||
          (permitted &&
            (restriction?.required === true ||
              callerRule?.required === true ||
              ((fixed || callerRule?.enabled === false || callerRule?.readOnly === true) &&
                isRecordSavingField(definition))))) &&
          required,
        effectiveOptions,
      ),
    ];
    // Contextual value constraints apply to ordinary text as well as Enums.
    // An empty Enum catalogue must not admit a nonempty selection.
    if (
      allowedValues &&
      !isEmptyEntryFieldValue(value) &&
      (!entryPolicyValueMatches({ ...restriction, allowedValues }, value) ||
        (definition.type === 'enum' && effectiveOptions.length === 0)) &&
      !issues.includes('Invalid option')
    )
      issues.push('Invalid option');
    if (
      excludedValues &&
      typeof value === 'string' &&
      excludedValues.includes(value) &&
      !issues.includes('Invalid option')
    )
      issues.push('Invalid option');
    if (
      permitted &&
      fixed &&
      !equivalentCalculatedValue(value, normalizeUiFieldEditValue(definition, fixedRule.fixed))
    )
      issues.push('Fixed invocation value does not match');
    // A changed source Field can invalidate a previously selected Reference
    // (for example Person -> Company with a Group parent). Use only known
    // projected facts: an incomplete catalogue is not proof of ineligibility.
    if (restriction?.reference && references && typeof value === 'string' && value) {
      const target =
        relationshipForField(entity, key)?.relationship.references.objectKey ??
        definition.inverseRelationship?.objectKey;
      const candidate = target
        ? references[target]?.find(
            (row) => typeof row.id === 'string' && row.id.toLowerCase() === value.toLowerCase(),
          )
        : undefined;
      if (
        candidate &&
        Object.hasOwn(candidate, restriction.reference.field) &&
        !entryPolicyReferenceMatches(restriction.reference, candidate)
      )
        issues.push('Reference is not eligible');
    }
    fields[key] = {
      visible,
      editable,
      required,
      ...(callerRule?.label !== undefined ? { label: callerRule.label } : {}),
      ...(allowedValues ? { allowedValues } : {}),
      ...(excludedValues ? { excludedValues } : {}),
      ...(restriction?.reference ? { referenceRestriction: restriction.reference } : {}),
      // Calculated fields may also be directly edited. Only canonical policy,
      // not the presence of a calculation, determines whether they are mutable.
      dirty:
        !definition.generated &&
        !definition.readOnly &&
        (!definition.applicationManaged ||
          definition.type === 'picture' ||
          definition.type === 'pictures') &&
        !equivalentCalculatedValue(value, original[key]),
      valid: issues.length === 0,
      issues,
    };
  }
  const aggregate = calculateEntryAggregatePolicy({
    mode,
    fieldDirty: Object.values(fields).some((field) => field.dirty),
    fieldValid: Object.values(fields).every((field) => field.valid),
  });
  return { fields, aggregate };
}

/** Apply a declared readOnlyValue when an editable field becomes locked.
 * This pure pre-projection transition uses the existing CTX-derived policy state;
 * the caller remains the sole writer of #data.current.
 */
export function reconcileEntryReadOnlyValues(
  entityKey: string,
  original: Readonly<Record<string, unknown>>,
  beforeFields: UiEntryFieldsState,
  changed: Readonly<Record<string, unknown>>,
  mode: 'edit' | 'view' | 'create',
  permissions: Readonly<Record<string, boolean>>,
  context?: UiEntryPolicyEvaluator,
  viewKey?: string,
  runtime?: RuntimeMetadata,
  invocation?: UiEntityInvocation['rules'],
): Readonly<Record<string, unknown>> {
  const ui = runtime
    ? runtime.entityUIMetadata(entityKey)
    : allSysBOUIMetadata[entityKey as keyof typeof allSysBOUIMetadata];
  if (!ui) return changed;
  const view = resolveSysBOUIView(ui, viewKey).metadata.record;
  const permitted =
    (mode === 'create' ? permissions['create'] === true : permissions['update'] === true) &&
    mode !== 'view' &&
    view.readOnly !== true;
  const policy = permitted ? entryPlatformPolicy(runtime, entityKey) : undefined;
  const transitions = Object.entries(beforeFields).flatMap(([key, before]) => {
    if (!before.editable) return [];
    const override = contextualFieldOverride(
      view.fieldOverrides[key],
      policy?.field(key, mode, changed),
    );
    return override?.readOnlyValue !== undefined ? [{ key, value: override.readOnlyValue }] : [];
  });
  if (!transitions.length) return changed;
  const changedFields = deriveEntryFieldState(
    entityKey,
    original,
    changed,
    mode,
    permissions,
    undefined,
    context,
    viewKey,
    runtime,
    undefined,
    invocation,
  ).fields;
  let result: Record<string, unknown> | undefined;
  for (const { key, value } of transitions) {
    if (changedFields[key]?.editable || equivalentCalculatedValue(changed[key], value)) continue;
    result ??= { ...changed };
    result[key] = value;
  }
  return result ?? changed;
}
