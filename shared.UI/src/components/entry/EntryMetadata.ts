import { uiPlatformImageUrl } from '../../browser/ui-platform-request.js';
import { sortReferenceRecords } from './sort-reference-records.js';
import { uiReferencePlatformMatches } from '../list/ListSuperFilters.js';
import type { UiEntryLevel } from './EntryContentRuntime.js';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';
import {
  entryEvaluationScope,
  entryFieldOptions,
  entryFieldOptionAllowed,
} from './EntryEditState.js';
import {
  entryPlatformPolicy,
  entryPolicyReferenceMatches,
  type EntryReferenceRestriction,
} from '../../policies/platform-entry-policy.js';
import {
  uiAbsoluteExpressionDependencies,
  uiAbsoluteVariableDependency,
  uiExpressionVariables,
  uiFunctionRootDependencies,
  type UiCanonicalPathReader,
} from '../../runtime/reactivity.js';
import { createUiFieldBehavior } from '../fields/registry.js';
import { localizeUiFieldIssue, uiProjectedEntryLink } from '../fields/field-types.js';
import { uiStatusToneIcon } from '../fields/StatusPresentation.js';
import { uiLocalTemporalText } from '../fields/temporal-display.js';
import type { UiReadonlyJsonValue } from './ReadonlyJson.js';
import {
  allSysBOMetadata,
  type ExpressionEvaluationCaller,
  type ExpressionExecutionContext,
  type ScopedExpressionEvaluationOptions,
  allManatOSObjectMetadata,
  enumItemsForField,
  evaluateExpressionScoped as evaluateExpression,
  evaluateExpressionAsyncScoped as evaluateExpressionAsync,
  recordEvalEnvironment,
  projectCalculatedRecord,
  createRelatedFieldResolver,
  reactiveDependencyMatchesChange,
  compileExpression,
  tokenizeContextPath,
  type ExpressionCapabilityDelegate,
  prepareEntryRepresentation,
  entryPhotoField,
  allSysBOUIMetadata,
  resolveMetadataText,
  type MetadataLanguage,
  type SysBOUITabContentMetadata,
  type SysBOUIComponentMetadata,
  type SysBOUIEntryActionMetadata,
  type SysBOUIRelatedCollectionMetadata,
  resolveSysBOUIView,
  standardEntryActions,
  type SysBOFieldType,
  type SysBOUIFieldRepresentation,
  type SysBOUIFieldPresentationMetadata,
  relationshipForField,
} from '@manatos/shared/modern';

/** One recovery action vocabulary for both Entry renderers. */
export function entrySaveRecoveryCaption(
  action: NonNullable<UiEntryLevel['state']['entry']['saveRecoveryAction']> | 'cancel',
  language: MetadataLanguage,
): string {
  const key = {
    confirm: 'EntryConfirmAndSave',
    reload: 'EntryDiscardDraftAndReload',
    refresh: 'EntryRefreshSavedRecord',
    retry: 'EntryRetryRecordRefresh',
    recover: 'EntryResolveSaveOutcome',
    cancel: 'EntryCancelSaveConfirmation',
  }[action];
  return resolveMetadataText(`@UIS.${key}`, language);
}

/** Only a clean, restored Create page can hand off its persisted identity.
 * Without a successful Save result, require the changed-receipt notice. */
export function entryRestoredCreate(
  level: UiEntryLevel | null | undefined,
  completed = false,
): {
  record: Readonly<Record<string, unknown>>;
  notice?: string;
} | null {
  if (!level || level.control.host !== 'page' || level.control.invocation.recordId !== 'new')
    return null;
  const { entry } = level.state;
  const { original, current } = level.data;
  if (
    entry.mode === 'create' ||
    entry.loading ||
    entry.saving ||
    entry.dirty ||
    entry.recoveryFailed ||
    entry.saveRecoveryAction ||
    (!completed && !entry.saveNotice) ||
    !original ||
    typeof original.id !== 'string' ||
    original.id !== current?.id
  )
    return null;
  return { record: original, ...(entry.saveNotice ? { notice: entry.saveNotice } : {}) };
}

/** Renderer-only evaluator; independent of the CTX storage owner. */
export interface UiEntryPresentationExpressionContext {
  evaluateExpression(
    expression: string,
    currentCtxNode: unknown,
    caller: ExpressionEvaluationCaller,
    options?: ScopedExpressionEvaluationOptions,
  ): unknown;
}

/** Historical record projection: only read/evaluate capabilities, not storage. */
export interface UiEntryRecordExpressionContext extends UiEntryPresentationExpressionContext {
  root(): unknown;
  evaluateExpressionAsync(
    expression: string,
    execution: ExpressionExecutionContext,
    caller: ExpressionEvaluationCaller,
    options?: ScopedExpressionEvaluationOptions,
  ): Promise<unknown>;
}

/** UI metadata preserved through to both framework renderers. */
export type UiEntryLayoutItem =
  | {
      readonly kind: 'field';
      readonly layoutId: string;
      readonly field: string;
      readonly span: number;
      readonly label?: string;
      readonly representation?: SysBOUIFieldRepresentation;
      readonly relatedFields?: readonly string[];
    }
  | { readonly kind: 'break' | 'spacer'; readonly span: number; readonly layoutId: string }
  | {
      readonly kind: 'collection';
      readonly span: number;
      readonly layoutId: string;
      readonly reference: string;
    }
  | {
      /** Declared, typed component occurrence; native renderers show an inert placeholder until implemented. */
      readonly kind: 'component';
      readonly layoutId: string;
      readonly span: number;
      readonly label: string;
      readonly component: Readonly<SysBOUIComponentMetadata>;
    }
  | {
      readonly kind: 'action';
      readonly layoutId: string;
      readonly span: number;
      readonly action: string;
      readonly label: string;
      readonly flow: string;
      readonly enabled: boolean;
      readonly icon?: string;
      readonly tone?: string;
      readonly emphasis?: 'outline' | 'solid';
    }
  | {
      readonly kind: 'deferred';
      readonly layoutId: string;
      readonly span: number;
      readonly sourceKind: 'collection' | 'action' | 'component';
      readonly reference: string;
    }
  | {
      readonly kind: 'column' | 'inline';
      readonly layoutId: string;
      readonly span: number;
      readonly content: readonly UiEntryLayoutItem[];
    };

/** Only the ordered semantic composition determines whether Entry layout owners
 * must be replaced. Presentation values and geometry update in place. */
function entryLayoutStructure(
  items: readonly UiEntryLayoutItem[],
  entityKey: string,
  runtime?: UiRuntimeCatalogue,
): unknown[] {
  const fieldDefinitions = (
    runtime
      ? runtime.entityMetadata(entityKey)
      : allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata]
  )?.fieldDefinition as Readonly<Record<string, { readonly type: SysBOFieldType }>> | undefined;
  return items.map((item) => {
    const identity = { kind: item.kind, layoutId: item.layoutId };
    switch (item.kind) {
      case 'field':
        return {
          ...identity,
          field: item.field,
          type: fieldDefinitions?.[item.field]?.type,
          representation: item.representation ?? 'default',
          relatedFields: item.relatedFields ?? [],
        };
      case 'collection':
        return { ...identity, reference: item.reference };
      case 'component':
        return {
          ...identity,
          component: item.component.key,
          sourceKey: item.component.options?.['sourceKey'],
          relationship: item.component.options?.['relationship'],
          ...(item.component.key === 'org' ? { options: item.component.options } : {}),
        };
      case 'action':
        return { ...identity, action: item.action, flow: item.flow };
      case 'deferred':
        return { ...identity, sourceKind: item.sourceKind, reference: item.reference };
      case 'column':
      case 'inline':
        return { ...identity, children: entryLayoutStructure(item.content, entityKey, runtime) };
      case 'break':
      case 'spacer':
        return identity;
    }
  });
}

/** Authoritative shared structural signature for semantic Entry tab owners. */
export function uiEntryLayoutStructureSignature(
  layout: readonly UiEntryLayoutItem[],
  entityKey: string,
  runtime?: UiRuntimeCatalogue,
): string {
  return JSON.stringify(entryLayoutStructure(layout, entityKey, runtime));
}

/** EJS1 and the shared CTX owner use the same definition of tab structure. */
export function uiEntryTabsStructureSignature(
  tabs: readonly UiEntryTab[],
  entityKey: string,
  runtime?: UiRuntimeCatalogue,
): string {
  return JSON.stringify(
    tabs.map((tab) => ({
      id: tab.id,
      layout: entryLayoutStructure(tab.layout, entityKey, runtime),
    })),
  );
}

/** Defer localization only; data and authorization must still reconcile while hidden. */
export function uiEntryPanelLanguage(
  current: MetadataLanguage,
  visible: boolean,
  previous?: MetadataLanguage,
): MetadataLanguage {
  return visible ? current : (previous ?? current);
}

export interface UiEntryFieldPresentation {
  readonly entityKey: string;
  readonly field: string;
  readonly language: MetadataLanguage;
  readonly label: string;
  readonly type: SysBOFieldType;
  readonly required: boolean;
  readonly readOnly: boolean;
  readonly visible: boolean;
  readonly dirty: boolean;
  readonly valid: boolean;
  readonly issues: readonly string[];
  readonly fieldToolsVisible?: boolean;
  readonly filterUsage?: boolean;
  readonly maxLength?: number;
  readonly options?: readonly Readonly<{
    value: string;
    label: string;
    icon?: string;
    imageUrl?: string;
  }>[];
  readonly text: string;
  readonly value: unknown;
  readonly presentation?: Readonly<SysBOUIFieldPresentationMetadata>;
  readonly icon?: string;
  readonly layoutId?: string;
  /** Optional input presentation; never changes the canonical Field type. */
  readonly placeholder?: string;
  readonly inputType?: 'tel';
  readonly imageUrl?: string;
  readonly relatedEntityKey?: string;
  /** Host-projected, API-derived read capability for the referenced entity. */
  readonly canViewRelated?: boolean;
  /** Host-derived read authority for the owning Entry, independent of Reference permissions. */
  readonly canViewOwning?: boolean;
  readonly canCreateRelated?: boolean;
  readonly canEditRelated?: boolean;
  readonly relatedCatalogueStatus?: 'unavailable' | 'unauthorized' | 'partial';
  readonly relatedName?: string;
  readonly relatedIcons?: readonly string[];
  readonly relatedPhotoUrl?: string;
  readonly relatedCandidates?: readonly Readonly<{
    id: string;
    name: string;
    icons: readonly string[];
    photoUrl?: string;
    unavailable: boolean;
    unavailableReason?: string;
  }>[];
  readonly contextPath?: string;
}

/** A choice presentation can reuse the native selector while retaining its canonical string Field. */
export function uiEntryNativeFieldKind(
  field: UiEntryFieldPresentation,
): UiEntryFieldPresentation['type'] {
  return field.type === 'string' && field.options?.length ? 'enum' : field.type;
}

export interface UiEntryTab {
  readonly readOnly?: boolean;
  readonly layoutMode: 'form' | 'details' | 'summary' | 'component' | 'debug-calculations';
  readonly id: string;
  readonly label: string;
  readonly fields: readonly string[];
  readonly icon?: string;
  readonly layout: readonly UiEntryLayoutItem[];
}

/** Field membership follows the effective elementary layout; unfinished components own no Fields. */
function fieldsInLayout(items: readonly UiEntryLayoutItem[], output: string[]): void {
  for (const item of items) {
    if (item.kind === 'field') output.push(item.field);
    else if ('content' in item) fieldsInLayout(item.content, output);
  }
}

/** Resolve layout geometry without silently changing invalid declarations. */
function staticSpan(
  value: unknown,
  fallback: number,
  path: string,
  scope: Readonly<Record<string, unknown>> = {},
  context?: UiEntryPresentationExpressionContext,
): number {
  if (value === undefined) return fallback;
  let resolved: unknown = value;
  if (value && typeof value === 'object' && 'expression' in value) {
    if (typeof value.expression !== 'string' || !value.expression.trim())
      throw new Error(`Invalid Entry layout expression at ${path}.`);
    try {
      const caller = {
        source: 'renderer' as const,
        sourcePath: path,
        purpose: 'resolve Entry layout span',
      };
      resolved = context
        ? context.evaluateExpression(value.expression, scope, caller)
        : evaluateExpression(value.expression, scope, scope, caller, {
            environment: recordEvalEnvironment,
          });
    } catch (error) {
      throw new Error(`Cannot resolve Entry layout span at ${path}.`, { cause: error });
    }
  }
  if (typeof resolved === 'number' && Number.isInteger(resolved) && resolved >= 1 && resolved <= 12)
    return resolved;
  throw new Error(`Invalid Entry layout span at ${path}: expected an integer from 1 to 12.`);
}

/** Registered unfinished component keys and their localized display names. */
const ENTRY_UNDER_CONSTRUCTION_TITLES: Readonly<Record<string, string>> = {
  'hierarchy-tree': 'EntryComponentOrganization',
  org: 'EntryComponentOrganization',
  'contextual-help': 'EntryComponentProviderHelp',
  'information-panel': 'EntryComponentProviderHelp',
  'provider-credentials': 'EntryComponentProviderCredentials',
  'workflow-input': 'EntryComponentProviderCredentials',
  'collection-editor': 'EntryComponentContactEditor',
  availability: 'EntryComponentAvailability',
};

/** Human-facing title for a declared unfinished component, without fabricating behavior. */
function componentPlaceholderLabel(
  component: SysBOUIComponentMetadata,
  language: MetadataLanguage,
): string {
  const declared = component.options?.['label'];
  if (typeof declared === 'string' && declared.trim())
    return resolveMetadataText(declared, language);
  const key = ENTRY_UNDER_CONSTRUCTION_TITLES[component.key];
  if (!key) throw new Error(`Unregistered Entry component '${component.key}'.`);
  return resolveMetadataText(`@UIS.${key}`, language);
}

/** Project ordered elementary declarations; report invalid metadata at its source path. */
export function uiEntryResolveLayout(
  content: readonly SysBOUITabContentMetadata[] | undefined,
  entity: { readonly fieldDefinition: Readonly<Record<string, unknown>> },
  options: {
    readonly path: string;
    readonly collections?: Readonly<Record<string, SysBOUIRelatedCollectionMetadata>>;
    readonly actions?: Readonly<Record<string, SysBOUIEntryActionMetadata>>;
    readonly expressionContext?: UiEntryPresentationExpressionContext;
    readonly defaultRepresentation?: SysBOUIFieldRepresentation;
    readonly defaultFieldSpan?: number;
    readonly language?: MetadataLanguage;
    readonly expressionScope?: Readonly<Record<string, unknown>>;
  },
  prefix = '',
): UiEntryLayoutItem[] {
  const items: UiEntryLayoutItem[] = [];
  for (const [index, item] of (content ?? []).entries()) {
    const layoutId = `${prefix}${index}`;
    const path = `${options.path}.content[${index}]`;
    if (item.kind === 'field') {
      if (!Object.hasOwn(entity.fieldDefinition, item.field)) {
        if (item.optional) continue;
        throw new Error(`Unknown Entry Field '${item.field}' at ${path}.`);
      }
      const fieldSpec = entity.fieldDefinition[item.field] as
        { sensitive?: boolean; type?: string } | undefined;
      // Security policy is authoritative: a sensitive Field is never materialized.
      if (fieldSpec?.sensitive) continue;
      // A summary layout does not replace a canonical Reference selector. The
      // Field owns its editable/read-only state; an explicit representation wins.
      const representation =
        item.representation ??
        (fieldSpec?.type === 'reference' && options.defaultRepresentation === 'summary'
          ? undefined
          : options.defaultRepresentation);
      items.push({
        kind: 'field',
        layoutId,
        field: item.field,
        span: staticSpan(
          item.span,
          options.defaultFieldSpan ?? 12,
          `${path}.span`,
          options.expressionScope,
          options.expressionContext,
        ),
        ...(item.label ? { label: item.label } : {}),
        ...(representation ? { representation } : {}),
        ...(item.relatedFields ? { relatedFields: item.relatedFields } : {}),
      });
    } else if (item.kind === 'break' || item.kind === 'spacer') {
      items.push({
        kind: item.kind,
        layoutId,
        span:
          item.kind === 'break'
            ? 12
            : staticSpan(
                item.span,
                12,
                `${path}.span`,
                options.expressionScope,
                options.expressionContext,
              ),
      });
    } else if (item.kind === 'column' || item.kind === 'inline') {
      items.push({
        kind: item.kind,
        layoutId,
        span: staticSpan(
          item.kind === 'column' ? item.span : undefined,
          12,
          `${path}.span`,
          options.expressionScope,
          options.expressionContext,
        ),
        content: uiEntryResolveLayout(item.content, entity, { ...options, path }, `${layoutId}-`),
      });
    } else if (item.kind === 'collection') {
      if (!Object.hasOwn(options.collections ?? {}, item.collection))
        throw new Error(`Unknown Entry collection '${item.collection}' at ${path}.`);
      items.push({
        kind: 'collection',
        layoutId,
        span: staticSpan(
          item.span,
          12,
          `${path}.span`,
          options.expressionScope,
          options.expressionContext,
        ),
        reference: item.collection,
      });
    } else if (item.kind === 'component') {
      // A declared but unfinished component is a visible, noninteractive occurrence.
      // Retain the original metadata (including its options) for its later implementation.
      if (!Object.hasOwn(ENTRY_UNDER_CONSTRUCTION_TITLES, item.component.key))
        throw new Error(`Unregistered Entry component '${item.component.key}' at ${path}.`);
      if (item.component.key === 'availability') {
        const relationship = item.component.options?.['relationship'];
        if (typeof relationship !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(relationship))
          throw new Error(`Missing availability relationship at ${path}.`);
      }
      if (item.component.key === 'collection-editor') {
        const source = item.component.options?.['sourceKey'];
        if (typeof source !== 'string' || !source.trim())
          throw new Error(`Missing collection-editor sourceKey at ${path}.`);
        if (!Object.hasOwn(options.collections ?? {}, source))
          throw new Error(
            `Unknown Entry collection '${source}' at ${path}.component.options.sourceKey.`,
          );
      }
      const span = staticSpan(
        item.span,
        12,
        `${path}.span`,
        options.expressionScope,
        options.expressionContext,
      );
      if (item.component.composition) {
        items.push({
          kind: 'column',
          layoutId,
          span,
          content: uiEntryResolveLayout(
            item.component.composition,
            entity,
            { ...options, path, actions: { ...options.actions, ...item.component.actions } },
            `${layoutId}-`,
          ),
        });
      } else {
        items.push({
          kind: 'component',
          layoutId,
          span,
          label: componentPlaceholderLabel(item.component, options.language ?? 'EN'),
          component: item.component,
        });
      }
    } else if (item.kind === 'action') {
      const action = options.actions?.[item.action];
      if (!action) throw new Error(`Unknown Entry action '${item.action}' at ${path}.`);
      const scope = options.expressionScope ?? {};
      const visible = (value: boolean | { expression: string }, property: string): boolean => {
        if (typeof value === 'boolean') return value;
        try {
          return (
            (options.expressionContext
              ? options.expressionContext.evaluateExpression(value.expression, scope, {
                  source: 'renderer',
                  sourcePath: `${path}.action.${property}`,
                  purpose: 'resolve Entry action policy',
                })
              : evaluateExpression(
                  value.expression,
                  scope,
                  scope,
                  {
                    source: 'renderer',
                    sourcePath: `${path}.action.${property}`,
                    purpose: 'resolve Entry action policy',
                  },
                  { environment: recordEvalEnvironment },
                )) === true
          );
        } catch {
          return false; // A failed policy evaluation never exposes an action.
        }
      };
      if (!visible(action.visible, 'visible')) continue;
      if (action.kind !== 'flow' || !action.flow)
        throw new Error(`Entry action '${item.action}' has no registered Flow at ${path}.`);
      items.push({
        kind: 'action',
        layoutId,
        span: 12,
        action: item.action,
        label: resolveMetadataText(action.label, options.language ?? 'EN'),
        flow: action.flow,
        enabled: action.enabled === undefined || visible(action.enabled, 'enabled'),
        ...(action.icon ? { icon: action.icon } : {}),
        ...(action.tone ? { tone: action.tone } : {}),
        ...(action.emphasis ? { emphasis: action.emphasis } : {}),
      });
    } else {
      throw new Error(`Unknown Entry layout kind at ${path}.`);
    }
  }
  return items;
}

/** External dependencies of the effective Entry view, kept separately for
 * synchronous presentation and (Stage 3) calculated-Field invalidation.
 * Metadata is immutable; neither component owners nor record drafts are stored here.
 */
export function uiEntryExternalDependencies(
  entityKey: string,
  viewKey: string,
  context: UiCanonicalPathReader,
  runtime?: UiRuntimeCatalogue,
): Readonly<{
  presentation: readonly string[];
}> {
  const ui = runtime
    ? runtime.entityUIMetadata(entityKey)
    : allSysBOUIMetadata[entityKey as keyof typeof allSysBOUIMetadata];
  const presentation = new Set<string>();
  const collect = (expression: string, target: Set<string>): void => {
    // A malformed optional presentation rule must not prevent observing
    // other dependencies. Evaluation itself retains its own failure policy.
    try {
      const paths = uiAbsoluteExpressionDependencies(expression, context);
      for (const path of paths) target.add(path);
    } catch {
      // Invalid presentation expressions cannot claim the entire CTX tree.
      // Rendering retains its existing expression-error policy.
    }
  };
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const object = value as Readonly<Record<string, unknown>>;
    if (typeof object.expression === 'string') {
      collect(object.expression, presentation);
      return;
    }
    Object.values(object).forEach(visit);
  };
  if (ui) visit(resolveSysBOUIView(ui, viewKey).metadata.record);
  return { presentation: [...presentation] };
}

/** Prepared, immutable-by-contract facts for one Entry's calculated Fields.
 * Absolute references retain their actual CTX identity even when they point
 * into this Entry's published record (which can differ from a pending draft).
 * Opaque capabilities can read non-CTX data: their mutations are not observable
 * through CTX subscriptions and must not be reported as tracked dependencies.
 */
export interface UiEntryCalculationDependency {
  readonly localFields: ReadonlySet<string>;
  readonly externalPaths: readonly string[];
  readonly scopeNames: ReadonlySet<string>;
  /** Capabilities such as clock/entityResolver can read outside observable CTX. */
  readonly untrackedCapabilities: readonly string[];
  /** Malformed formulas remain conservative; execution owns the error policy. */
  readonly analysisError?: string;
}

export interface UiEntryCalculationGraph {
  readonly calculations: ReadonlyMap<string, UiEntryCalculationDependency>;
  /** Reverse Field edges prepared once; traversal never scans all calculations. */
  readonly dependents: ReadonlyMap<string, readonly string[]>;
}

/** Prepare once for a mounted Entry, shared by selection and the existing scheduler.
 * Each expression is compiled using the existing parser cache and its variables
 * are visited once, sharing the canonical dependency translation with UIS.
 */
export function uiEntryPrepareCalculationGraph(
  entityKey: string,
  context: UiCanonicalPathReader,
  levelPath: string,
  runtime?: UiRuntimeCatalogue,
): UiEntryCalculationGraph {
  const entity = runtime
    ? runtime.entityMetadata(entityKey)
    : allManatOSObjectMetadata[entityKey as keyof typeof allManatOSObjectMetadata];
  const definitions = entity?.fieldDefinition ?? {};
  const knownFields = new Set(Object.keys(definitions));
  const recordPath = `${context.canonicalPath(levelPath)}.data.current`;
  const calculations = new Map<string, UiEntryCalculationDependency>();

  for (const [target, definition] of Object.entries(definitions)) {
    const expression = definition.calculation?.expression;
    if (definition.sensitive || typeof expression !== 'string' || !expression) continue;
    let compiled: ReturnType<typeof compileExpression>;
    try {
      compiled = compileExpression(expression);
    } catch (error) {
      // Preparing the advisory graph must not make an otherwise mountable Entry
      // fail before its existing projection/error handling can run.
      calculations.set(target, {
        localFields: new Set(),
        externalPaths: [],
        scopeNames: new Set(),
        untrackedCapabilities: [],
        analysisError: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    const localFields = new Set<string>();
    const externalPaths = new Set<string>();
    const scopeNames = new Set<string>();
    const unknownNames = new Set<string>();
    let allLocal = false;

    // A CTX read of this record (or any of its ancestors) also observes the
    // unpublished draft: local edits must invalidate it without waiting for a
    // CTX event. Descendant reads can be narrowed to their first Field member.
    // Preserve the absolute path independently for genuine CTX mutations.
    const observeRecordRead = (path: string): void => {
      if (
        path === recordPath ||
        recordPath.startsWith(`${path}.`) ||
        recordPath.startsWith(`${path}[`)
      ) {
        allLocal = true;
      } else if (path.startsWith(`${recordPath}.`) || path.startsWith(`${recordPath}[`)) {
        const member = tokenizeContextPath(path.slice(recordPath.length))[0];
        if (typeof member === 'string') localFields.add(member);
        else allLocal = true;
      }
    };

    // Implicit function reads and explicit absolute variables share the same
    // record/ancestor matching. A function may observe the Entry through a
    // parent CTX level without naming data.current in its expression.
    const variables = uiExpressionVariables(compiled, (name) => {
      for (const path of uiFunctionRootDependencies(name, context)) {
        externalPaths.add(path);
        observeRecordRead(path);
      }
    });
    for (const variable of variables) {
      const absolutePath = uiAbsoluteVariableDependency(variable, context);
      if (absolutePath !== null) {
        externalPaths.add(absolutePath);
        observeRecordRead(absolutePath);
        continue;
      }
      const unwrap = (member: (typeof variable.members)[number] | undefined) =>
        typeof member === 'object' && member.kind === 'resolved-path' ? member.member : member;
      const root = unwrap(variable.members[0]);
      if (root === 'fields') {
        const field = unwrap(variable.members[1]);
        if (typeof field === 'string') {
          if (knownFields.has(field)) localFields.add(field);
          else unknownNames.add(`fields.${field}`);
        } else allLocal = true; // A dynamic field selector or the whole fields object
      } else if (root === 'mode' || root === 'permissions') {
        // entryEvaluationScope() owns these names even when a record uses
        // identical Field keys; they are not record-local dependencies.
        scopeNames.add(root);
      } else if (typeof root === 'string' && knownFields.has(root)) {
        localFields.add(root);
      } else {
        // Calculated Fields have an explicit local scope. An unrecognized name
        // is a metadata error, never an implicit ancestor/whole-CTX dependency.
        unknownNames.add(typeof root === 'string' ? root : '<dynamic root>');
      }
    }
    if (allLocal) for (const field of knownFields) localFields.add(field);
    calculations.set(target, {
      localFields,
      externalPaths: [...externalPaths],
      scopeNames,
      untrackedCapabilities: compiled.requiredCapabilities.filter(
        (capability) => capability !== 'pure' && capability !== 'ctx',
      ),
      ...(unknownNames.size
        ? {
            analysisError: `Unknown calculated Field input(s): ${[...unknownNames].join(', ')}`,
          }
        : {}),
    });
  }
  const dependents = new Map<string, string[]>();
  for (const [target, facts] of calculations) {
    for (const field of facts.localFields) {
      const targets = dependents.get(field) ?? [];
      targets.push(target);
      dependents.set(field, targets);
    }
  }
  return { calculations, dependents };
}

/** Pure, cycle-safe target selection. Explicit edited/policy inputs are never
 * calculation outputs; transitive reachability is retained for other targets.
 * This prepares Stage 3 without scheduling or mutating the live Entry.
 */
export function uiEntrySelectCalculatedTargets(
  graph: UiEntryCalculationGraph,
  changes: Readonly<{
    localFields?: readonly string[];
    externalPaths?: readonly string[];
    /** Parent object identity changed without implying every child changed. */
    identityPaths?: readonly string[];
    scopeNames?: readonly string[];
  }>,
  excludedFields: readonly string[] = [],
): readonly string[] {
  const visited = new Set<string>();
  const queue = [...(changes.localFields ?? [])];
  const changedPaths = changes.externalPaths ?? [];
  const changedIdentities = changes.identityPaths ?? [];
  const changedScopes = new Set(changes.scopeNames ?? []);
  // Preserve the legacy direct-target rule: a changed calculated Field is
  // reachable itself, unless the caller explicitly excludes it as an input.
  const selected = new Set(
    (changes.localFields ?? []).filter((field) => graph.calculations.has(field)),
  );
  for (const [target, facts] of graph.calculations) {
    if (
      facts.externalPaths.some(
        (dependency) =>
          changedPaths.some((path) => reactiveDependencyMatchesChange(dependency, path)) ||
          changedIdentities.some(
            (path) =>
              dependency === path ||
              path.startsWith(`${dependency}.`) ||
              path.startsWith(`${dependency}[`),
          ),
      ) ||
      [...facts.scopeNames].some((scope) => changedScopes.has(scope))
    ) {
      selected.add(target);
      queue.push(target);
    }
  }
  for (let i = 0; i < queue.length; i += 1) {
    const input = queue[i]!;
    if (visited.has(input)) continue;
    visited.add(input);
    for (const target of graph.dependents.get(input) ?? []) {
      selected.add(target);
      if (!visited.has(target)) queue.push(target);
    }
  }
  const excluded = new Set(excludedFields);
  return [...graph.calculations.keys()].filter(
    (target) => selected.has(target) && !excluded.has(target),
  );
}

/** Resolve the transitive calculation dependents of one user edit from the
 * canonical expression AST. Initialization still materializes every calculation.
 * The edited Field is an input, never an output of the same reactive pass.
 */
function entryCalculationDependencies(
  definitions: Readonly<
    Record<string, { readonly calculation?: { readonly expression?: string } }>
  >,
): ReadonlyMap<string, ReadonlySet<string>> {
  const knownFields = new Set(Object.keys(definitions));
  const dependencies = new Map<string, ReadonlySet<string>>();

  for (const [key, field] of Object.entries(definitions)) {
    const expression = field.calculation?.expression;
    if (typeof expression !== 'string' || !expression) continue;
    const referenced = new Set<string>();
    let dynamic = false;
    for (const variable of uiExpressionVariables(compileExpression(expression))) {
      const [root, member] = variable.members;
      if (variable.absolute) dynamic = true;
      else if (root === 'fields') {
        if (typeof member === 'string') {
          if (knownFields.has(member)) referenced.add(member);
        } else dynamic = true;
      } else if (typeof root === 'string') {
        if (knownFields.has(root)) referenced.add(root);
      } else dynamic = true;
    }
    // Unknown/dynamic paths must never suppress a legitimate recalculation.
    dependencies.set(key, dynamic ? knownFields : referenced);
  }
  return dependencies;
}

/** Standalone/no-CTX compatibility path; mounted Entries reuse their prepared graph. */
export function uiEntryCalculationDependencies(
  entityKey: string,
  runtime?: UiRuntimeCatalogue,
): ReadonlyMap<string, ReadonlySet<string>> {
  const entity = runtime
    ? runtime.entityMetadata(entityKey)
    : allManatOSObjectMetadata[entityKey as keyof typeof allManatOSObjectMetadata];
  return entity ? entryCalculationDependencies(entity.fieldDefinition) : new Map();
}

/** Compatibility path when no mounted Entry has supplied exact targets. */
function affectedEntryCalculatedFields(
  definitions: Readonly<
    Record<string, { readonly calculation?: { readonly expression?: string } }>
  >,
  changedFields: readonly string[],
): ReadonlySet<string> {
  const affected = new Set(changedFields);
  const dependencies = entryCalculationDependencies(definitions);

  // Propagation through calculated Fields is required for multi-hop expressions.
  // Cyclic declarations cannot cause this graph walk to loop indefinitely.
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const [key, references] of dependencies) {
      if (affected.has(key)) continue;
      if (![...references].some((dependency) => affected.has(dependency))) continue;
      affected.add(key);
      expanded = true;
    }
  }
  return affected;
}

/** Calculated targets reached by a Field edit, excluding directly edited inputs. */
export function uiEntryCalculatedTargets(
  entityKey: string,
  changedFields: readonly string[],
  excludedFields: readonly string[] = [],
  runtime?: UiRuntimeCatalogue,
): readonly string[] {
  const entity = runtime
    ? runtime.entityMetadata(entityKey)
    : allManatOSObjectMetadata[entityKey as keyof typeof allManatOSObjectMetadata];
  if (!entity || !changedFields.length) return [];
  const affected = affectedEntryCalculatedFields(entity.fieldDefinition, changedFields);
  const excluded = new Set(excludedFields);
  return Object.entries(entity.fieldDefinition)
    .filter(
      ([key, definition]) =>
        affected.has(key) &&
        !excluded.has(key) &&
        !definition.sensitive &&
        typeof definition.calculation?.expression === 'string' &&
        Boolean(definition.calculation.expression),
    )
    .map(([key]) => key);
}

/** Apply the host-independent calculated-record projection before deriving Entry labels. */
export async function uiEntryProjectRecord(
  entityKey: string,
  record: Readonly<Record<string, unknown>>,
  capabilityDelegate?: ExpressionCapabilityDelegate,
  options: {
    mode?: 'edit' | 'create';
    strict?: boolean;
    editedField?: string;
    changedFields?: readonly string[];
    /** Explicit user/policy inputs are never recalculated during this pass. */
    inputFields?: readonly string[];
    /** An Entry scheduler can supply its exact prepared-graph target set.
     * An explicit empty set means no projection, never initialization.
     * User/policy inputs remain excluded even when listed here.
     */
    selectedTargets?: readonly string[];
    expressionContext?: UiEntryRecordExpressionContext;
    runtime?: UiRuntimeCatalogue;
  } = {},
): Promise<Readonly<Record<string, unknown>>> {
  const entity = options.runtime
    ? options.runtime.entityMetadata(entityKey)
    : allManatOSObjectMetadata[entityKey as keyof typeof allManatOSObjectMetadata];
  if (!entity) return record;
  const selected = options.selectedTargets === undefined ? null : new Set(options.selectedTargets);
  // A scheduler contract error must not silently return an uncalculated record.
  if (selected !== null) {
    for (const target of selected) {
      const field = entity.fieldDefinition[target];
      if (
        !field ||
        field.sensitive ||
        typeof field.calculation?.expression !== 'string' ||
        !field.calculation.expression
      )
        throw new Error(`Unknown calculated Entry target '${target}' for '${entityKey}'.`);
    }
  }
  const affected =
    selected === null && (options.editedField || options.changedFields?.length)
      ? affectedEntryCalculatedFields(entity.fieldDefinition, [
          ...(options.editedField ? [options.editedField] : []),
          ...(options.changedFields ?? []),
        ])
      : null;
  const fields = Object.entries(entity.fieldDefinition).flatMap(([key, field]) => {
    const expression = field.calculation?.expression;
    // Mounted Entries execute only explicitly selected graph targets. Standalone
    // calls retain their legacy reachability, and initialization runs all Fields.
    return key === options.editedField ||
      options.inputFields?.includes(key) ||
      (selected !== null ? !selected.has(key) : affected !== null && !affected.has(key)) ||
      field.sensitive ||
      typeof expression !== 'string' ||
      !expression
      ? []
      : [{ key, calculation: { expression }, persistent: field.calculation?.persisted === true }];
  });
  if (selected !== null && !fields.length) return record;
  const knownFields = new Set(
    Object.entries(entity.fieldDefinition)
      .filter(([, definition]) => !definition.sensitive)
      .map(([name]) => name),
  );
  const evaluate = (
    expression: string,
    step: { field: { key: string }; record: Readonly<Record<string, unknown>> },
  ) => {
    // The evaluator's general-purpose lexical ancestry must not resolve a
    // misspelled Entry Field from an unrelated CTX ancestor.
    for (const variable of uiExpressionVariables(compileExpression(expression))) {
      if (variable.absolute || variable.members[0] === '$') continue;
      const first = variable.members[0];
      const root =
        typeof first === 'object' && first.kind === 'resolved-path' ? first.member : first;
      if (root === 'fields') {
        const field = variable.members[1];
        const name =
          typeof field === 'object' && field.kind === 'resolved-path' ? field.member : field;
        if (typeof name === 'string' && !knownFields.has(name))
          throw new Error(
            `Unknown calculated Field input 'fields.${name}' in '${step.field.key}'.`,
          );
        continue;
      }
      if (
        root === 'mode' ||
        root === 'permissions' ||
        (typeof root === 'string' && knownFields.has(root))
      )
        continue;
      throw new Error(`Unknown calculated Field input '${String(root)}' in '${step.field.key}'.`);
    }
    const scope = entryEvaluationScope(
      step.record,
      options.mode ?? 'edit',
      {},
      {},
      entity.fieldDefinition,
    );
    const caller = {
      source: 'renderer' as const,
      sourcePath: `entry.${entityKey}.${step.field.key}`,
      purpose: 'project Entry calculated field',
    };
    const evaluateAsync = options.expressionContext
      ? options.expressionContext.evaluateExpressionAsync.bind(options.expressionContext)
      : evaluateExpressionAsync;
    return capabilityDelegate
      ? evaluateAsync(
          expression,
          {
            owner: 'browser-entry',
            root: options.expressionContext?.root() ?? scope,
            scope,
            capabilities: ['pure', 'clock', 'ctx'],
            capabilityDelegate,
            relatedFieldResolver: createRelatedFieldResolver(
              (provenance) =>
                provenance.owner === scope || provenance.owner === scope.fields
                  ? entityKey
                  : undefined,
              (key) =>
                options.runtime
                  ? (options.runtime.entityMetadata(key) ?? undefined)
                  : allManatOSObjectMetadata[key as keyof typeof allManatOSObjectMetadata],
            ),
          },
          caller,
          {
            relativeScopeOnly: true,
            ...(options.expressionContext ? {} : { environment: recordEvalEnvironment }),
          } as Parameters<typeof evaluateExpressionAsync>[3],
        )
      : options.expressionContext
        ? options.expressionContext.evaluateExpression(expression, scope, caller, {
            relativeScopeOnly: true,
          })
        : evaluateExpression(expression, scope, scope, caller, {
            relativeScopeOnly: true,
            environment: recordEvalEnvironment,
          });
  };
  if (!options.strict) return projectCalculatedRecord(record, fields, evaluate);
  // Only persisted calculated fields are mandatory. Optional presentation
  // calculations remain best-effort and cannot invalidate a clean Entry.
  const persisted = await projectCalculatedRecord(
    record,
    fields.filter((field) => field.persistent),
    evaluate,
    { strict: true },
  );
  return projectCalculatedRecord(
    persisted,
    fields.filter((field) => !field.persistent),
    evaluate,
  );
}

export function uiEntryCaption(
  entityKey: string,
  record: Readonly<Record<string, unknown>> | null,
  language: MetadataLanguage = 'EN',
  runtime?: UiRuntimeCatalogue,
  mode: 'create' | 'edit' | 'view' = 'edit',
): string {
  const entity = runtime
    ? runtime.entityMetadata(entityKey)
    : allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata];
  if (!entity) return '';
  const entityLabel = resolveMetadataText(entity.label, language);
  const entityGenitive = resolveMetadataText(entity.labelForms?.genitive ?? entity.label, language);
  let name = '';
  if (record && mode !== 'create') {
    try {
      name = prepareEntryRepresentation(entity, null)(record, { language }).name.trim();
    } catch {
      name = String(record[entity.primaryField] ?? '').trim();
    }
  }
  const template = resolveMetadataText(
    mode === 'create'
      ? '@CM.NewEntryCaption'
      : mode === 'view'
        ? name
          ? '@CM.ViewEntryCaption'
          : '@CM.ViewEntryCaptionEmpty'
        : name
          ? '@CM.EditEntryCaption'
          : '@CM.EditEntryCaptionEmpty',
    language,
  );
  return template.replace(/\{(entity|entityGenitive|name)\}/g, (_match, key: string) =>
    key === 'entity' ? entityLabel : key === 'entityGenitive' ? entityGenitive : name,
  );
}

export function uiEntryFieldPresentation(
  entityKey: string,
  field: string,
  value: unknown,
  language: MetadataLanguage,
  labelOverride?: string,
  recordId?: string,
  references?: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>,
  state?: Readonly<{
    visible: boolean;
    editable: boolean;
    required?: boolean;
    label?: string;
    allowedValues?: readonly string[];
    excludedValues?: readonly string[];
    referenceRestriction?: EntryReferenceRestriction;
    dirty: boolean;
    valid: boolean;
    issues: readonly string[];
  }>,
  options?: readonly Readonly<{ value: string; label: string }>[],
  catalogueStatus?: Readonly<Record<string, 'unavailable' | 'unauthorized' | 'partial'>>,
  viewKey?: string,
  runtime?: UiRuntimeCatalogue,
  fieldToolsVisible = true,
  filterUsage = false,
): UiEntryFieldPresentation | null {
  const entity = runtime
    ? runtime.entityMetadata(entityKey)
    : allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata];
  const metadata = (
    entity?.fieldDefinition as
      | Record<
          string,
          {
            type: SysBOFieldType;
            label?: string;
            required?: boolean;
            readOnly?: boolean;
            sensitive?: boolean;
            inverseRelationship?: Readonly<{ objectKey: string; relationship: string }>;
          }
        >
      | undefined
  )?.[field];
  if (!metadata || metadata.sensitive) return null;
  const uiMetadata = runtime
    ? runtime.entityUIMetadata(entityKey)
    : allSysBOUIMetadata[entityKey as keyof typeof allSysBOUIMetadata];
  const viewRecord = uiMetadata
    ? resolveSysBOUIView(uiMetadata, viewKey).metadata.record
    : undefined;
  const fieldOverride = viewRecord?.fieldOverrides?.[field];
  const presentation = fieldOverride?.presentation;
  const primitive =
    value === null || value === undefined
      ? ''
      : typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : '';
  // Field behavior remains the canonical formatter (enums, dates, phone, references).
  // Never turn a picture descriptor into JSON text.
  const text = metadata.type === 'picture' || metadata.type === 'pictures' ? '' : primitive;
  const relationship = entity ? relationshipForField(entity, field) : null;
  const relatedEntity =
    relationship?.relationship.references.objectKey ?? metadata.inverseRelationship?.objectKey;
  const relatedRow =
    relatedEntity && value !== null && value !== undefined
      ? references?.[relatedEntity]?.find(
          (row) => String(row.id ?? '').toLowerCase() === String(value).toLowerCase(),
        )
      : undefined;
  const relatedCandidates =
    relatedEntity && metadata.type === 'reference'
      ? sortReferenceRecords(references?.[relatedEntity] ?? []).flatMap((record) => {
          if (
            (!filterUsage && !uiReferencePlatformMatches(relatedEntity, record, runtime)) ||
            !entryPolicyReferenceMatches(state?.referenceRestriction, record)
          )
            return [];
          const availability = record.__referenceFieldAvailability;
          if (
            !filterUsage &&
            (!availability ||
              typeof availability !== 'object' ||
              Array.isArray(availability) ||
              !Object.hasOwn(availability, field))
          )
            return [];
          const id = String(record.id ?? '');
          if (
            !entryFieldOptionAllowed(
              state ? { ...state, required: state.required ?? false } : undefined,
              id,
            )
          )
            return [];
          const target = runtime
            ? runtime.entityMetadata(relatedEntity)
            : allSysBOMetadata[relatedEntity as keyof typeof allSysBOMetadata];
          if (
            !target ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
          )
            return [];
          let name: string;
          let icons: string[];
          let photo: unknown;
          try {
            const representation = prepareEntryRepresentation(target, null)(record, { language });
            name = representation.name || id;
            icons = representation.icons
              .map((icon) => icon.replace(/^bi-/, ''))
              .filter((icon) => /^[a-z][a-z0-9-]*$/.test(icon));
            photo = representation.photo;
          } catch {
            name = String(record.name ?? id);
            icons = [];
          }
          const photoField = entryPhotoField(target);
          const photoUrl =
            photoField && photo && typeof photo === 'object' && !Array.isArray(photo)
              ? uiPlatformImageUrl(
                  `/_manatos/auth/resources/picture/${encodeURIComponent(relatedEntity)}/${encodeURIComponent(id)}/${encodeURIComponent(photoField)}?variant=thumbnail&revision=${encodeURIComponent(String((photo as Readonly<Record<string, unknown>>).revision ?? ''))}`,
                )
              : undefined;
          return [
            {
              id,
              name,
              icons,
              ...(photoUrl ? { photoUrl } : {}),
              unavailable:
                !filterUsage && (availability as Record<string, unknown>)[field] !== true,
              ...((record.__referenceFieldDisabledReason as Record<string, unknown> | undefined)?.[
                field
              ] === 'current-record'
                ? { unavailableReason: resolveMetadataText('@UIS.EntryCurrentRecord', language) }
                : (record.__referenceFieldDisabledReason as Record<string, unknown> | undefined)?.[
                      field
                    ] === 'already-linked'
                  ? { unavailableReason: resolveMetadataText('@UIS.EntryAlreadyLinked', language) }
                  : (
                        record.__referenceFieldDisabledReason as Record<string, unknown> | undefined
                      )?.[field] === 'catalogue-unavailable'
                    ? {
                        unavailableReason: resolveMetadataText(
                          '@UIS.EntryBrowseListVerifyEligibility',
                          language,
                        ),
                      }
                    : {}),
            },
          ];
        })
      : undefined;
  let relatedName: string | undefined;
  let relatedIcons: readonly string[] | undefined;
  let relatedPhotoUrl: string | undefined;
  if (relatedEntity && relatedRow) {
    const target = runtime
      ? runtime.entityMetadata(relatedEntity)
      : allSysBOMetadata[relatedEntity as keyof typeof allSysBOMetadata];
    if (target) {
      try {
        const display = prepareEntryRepresentation(target, null)(relatedRow, { language });
        relatedName = display.name;
        relatedIcons = display.icons
          .map((icon) => icon.replace(/^bi-/, ''))
          .filter((icon) => /^[a-z][a-z0-9-]*$/.test(icon));
        const photoField = entryPhotoField(target);
        const photo = display.photo;
        const referenceId = String(relatedRow.id ?? '');
        if (
          photoField &&
          photo &&
          typeof photo === 'object' &&
          !Array.isArray(photo) &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(referenceId)
        ) {
          relatedPhotoUrl = uiPlatformImageUrl(
            `/_manatos/auth/resources/picture/${encodeURIComponent(relatedEntity)}/${encodeURIComponent(referenceId)}/${encodeURIComponent(photoField)}?variant=thumbnail&revision=${encodeURIComponent(String((photo as Readonly<Record<string, unknown>>).revision ?? ''))}`,
          );
        }
      } catch {
        relatedName = String(relatedRow.name ?? relatedRow.id ?? '');
      }
    }
  }
  const imageUrl =
    metadata.type === 'picture' &&
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    recordId &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(recordId)
      ? uiPlatformImageUrl(
          `/_manatos/auth/resources/picture/${encodeURIComponent(entityKey)}/${encodeURIComponent(recordId)}/${encodeURIComponent(field)}?variant=thumbnail&revision=${encodeURIComponent(String((value as Record<string, unknown>).revision ?? ''))}`,
        )
      : undefined;
  const fieldOptions =
    metadata.type === 'enum'
      ? (options ?? entryFieldOptions(entityKey, field, language, runtime))
      : undefined;
  const allowedValues = state?.editable ? state.allowedValues : undefined;
  return {
    entityKey,
    field,
    language,
    label: resolveMetadataText(
      state?.label ?? labelOverride ?? fieldOverride?.label ?? metadata.label ?? field,
      language,
    ),
    type: metadata.type,
    required: state?.required ?? metadata.required === true,
    readOnly: state ? !state.editable : true,
    visible: state?.visible ?? true,
    dirty: state?.dirty ?? false,
    valid: state?.valid ?? true,
    issues:
      state?.issues.map((issue) => localizeUiFieldIssue(issue, metadata.type, language)) ?? [],
    ...(!fieldToolsVisible ? { fieldToolsVisible: false } : {}),
    ...(fieldOptions
      ? {
          options: allowedValues
            ? fieldOptions.filter((option) => allowedValues.includes(option.value))
            : fieldOptions,
        }
      : {}),
    text,
    value,
    ...(presentation ? { presentation } : {}),
    ...(imageUrl ? { imageUrl } : {}),
    ...(relatedEntity && metadata.type === 'reference' ? { relatedEntityKey: relatedEntity } : {}),
    ...(relatedEntity && catalogueStatus?.[relatedEntity]
      ? { relatedCatalogueStatus: catalogueStatus[relatedEntity] }
      : {}),
    ...(relatedName ? { relatedName } : {}),
    ...(relatedIcons?.length ? { relatedIcons } : {}),
    ...(relatedPhotoUrl ? { relatedPhotoUrl } : {}),
    ...(relatedCandidates ? { relatedCandidates } : {}),
  };
}

/** Renderer-neutral EJS0-style read-only representation for a Field occurrence.
 * The represented value is derived from the same canonical Entry record in both
 * clients; native adapters cannot interpret field types independently. */
export function uiEntryReadOnlyRepresentation(
  field: UiEntryFieldPresentation,
  requested: SysBOUIFieldRepresentation,
  record: Readonly<Record<string, unknown>> | null = null,
  relatedFields: readonly string[] = [],
  viewKey?: string,
  authorizedReferences?: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>,
  presentationOverride?: SysBOUIFieldPresentationMetadata,
  expressionContext?: UiEntryPresentationExpressionContext,
  runtime?: UiRuntimeCatalogue,
): Readonly<{
  kind: SysBOUIFieldRepresentation;
  text: string;
  json?: UiReadonlyJsonValue;
  navigation?: Readonly<{ entityKey: string; id: string }>;
  imageUrl?: string;
  tone?: string;
  icon?: string;
  /** Icons of the referenced or owning record, projected through canonical Entry metadata. */
  linkIcons?: readonly string[];
  /** Reusable System-details decoration, never a fabricated relationship. */
  auditKind?: 'id' | 'actor';
  /** Exact canonical value for copying; never the abbreviated display text. */
}> {
  const kind =
    requested === 'summary'
      ? field.type === 'boolean' || field.type === 'enum'
        ? 'badge'
        : field.type === 'reference'
          ? 'entry-link'
          : 'summary'
      : requested;
  const raw = field.value;
  const selected = field.options?.find((option) => option.value === String(raw));
  const value =
    field.type === 'boolean'
      ? createUiFieldBehavior(field.entityKey, field.field, runtime).formatText(raw, field.language)
      : field.type === 'reference'
        ? raw === null || raw === undefined || raw === ''
          ? '—'
          : (field.relatedName ?? resolveMetadataText('@CM.Unknown', field.language))
        : (selected?.label ??
          (typeof raw === 'string' &&
          (raw === '@CM.ProviderEmailVerified' || raw === '@CM.ProviderEmailNotVerified')
            ? resolveMetadataText(raw, field.language)
            : field.text));
  const text =
    kind === 'period' && relatedFields.length
      ? [value, ...relatedFields.map((key) => String(record?.[key] ?? '—'))].join(' – ')
      : value || '—';
  const linkedId = field.type === 'reference' ? raw : record?.['id'];
  const identity =
    typeof linkedId === 'string' && /^[0-9a-f-]{36}$/i.test(linkedId) ? linkedId : null;
  const entity = field.type === 'reference' ? field.relatedEntityKey : field.entityKey;
  const metadata = runtime
    ? runtime.entityMetadata(field.entityKey)
    : allManatOSObjectMetadata[field.entityKey as keyof typeof allManatOSObjectMetadata];
  const fieldDefinition = metadata?.fieldDefinition[field.field];
  const uiMetadata = runtime
    ? runtime.entityUIMetadata(field.entityKey)
    : allSysBOUIMetadata[field.entityKey as keyof typeof allSysBOUIMetadata];
  const presentation =
    presentationOverride ??
    (uiMetadata
      ? resolveSysBOUIView(uiMetadata, viewKey).metadata.record.fieldOverrides?.[field.field]
          ?.presentation
      : undefined);
  const projectedLink = uiProjectedEntryLink(presentation?.entryLink, record, authorizedReferences);
  const scope = entryEvaluationScope(record ?? {}, 'view', {}, {}, metadata?.fieldDefinition);
  const resolveDecoration = (source: unknown): string | undefined => {
    if (typeof source === 'string') return source;
    if (!source || typeof source !== 'object' || !('expression' in source)) return undefined;
    const expression = source.expression;
    if (typeof expression !== 'string') return undefined;
    try {
      const caller = {
        source: 'renderer' as const,
        sourcePath: `readonly.${field.entityKey}.${field.field}`,
        purpose: 'readonly status decoration',
      };
      const result = expressionContext
        ? expressionContext.evaluateExpression(expression, scope, caller)
        : evaluateExpression(expression, scope, scope, caller, {
            environment: recordEvalEnvironment,
          });
      return typeof result === 'string' ? result : undefined;
    } catch {
      return undefined;
    }
  };
  const enumOption =
    fieldDefinition?.type === 'enum'
      ? enumItemsForField(fieldDefinition).find((item) => item.value === raw)
      : undefined;
  const fieldTones = record?.['__fieldTones'];
  const serverTone =
    fieldTones && typeof fieldTones === 'object' && !Array.isArray(fieldTones)
      ? (fieldTones as Record<string, unknown>)[field.field]
      : undefined;
  // An unrecognized API decoration cannot shadow a valid metadata status tone.
  const candidateTone =
    typeof serverTone === 'string' &&
    ['success', 'warning', 'danger', 'primary', 'secondary', 'info'].includes(serverTone)
      ? serverTone
      : (resolveDecoration(presentation?.tone) ??
        enumOption?.tone ??
        (field.type === 'boolean' ? (raw === true ? 'success' : 'secondary') : undefined));
  const tone =
    candidateTone &&
    ['success', 'warning', 'danger', 'primary', 'secondary', 'info'].includes(candidateTone)
      ? candidateTone
      : undefined;
  // Name-formatted GUIDs resolve only from their explicitly named, host-authorized
  // entity catalogue; never search unrelated references or issue a hidden request.
  const isNameFormattedGuid =
    presentation?.format === 'name' &&
    !presentation.entryLink &&
    typeof raw === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw);
  let resolvedName: string | undefined;
  if (isNameFormattedGuid && presentation.nameEntityKey) {
    const source = presentation.nameEntityKey;
    const row = authorizedReferences?.[source]?.find(
      (candidate) =>
        typeof candidate['id'] === 'string' && candidate['id'].toLowerCase() === raw.toLowerCase(),
    );
    const sourceMetadata = runtime
      ? runtime.entityMetadata(source)
      : allManatOSObjectMetadata[source as keyof typeof allManatOSObjectMetadata];
    if (row && sourceMetadata) {
      try {
        resolvedName =
          prepareEntryRepresentation(
            sourceMetadata as Parameters<typeof prepareEntryRepresentation>[0],
            null,
          )(row, {
            language: field.language,
          }).name || undefined;
      } catch {
        // Missing or incomplete authorized projection remains an unresolved name.
      }
    }
  }
  // Existing System Details presentation is a Field-level typed value, not
  // an aggregate summary row. Localized timestamps remain local to the viewer.
  const emptyCaption = presentation?.emptyTextKey ?? presentation?.emptyText;
  // Only an explicitly supplied empty value may have semantic empty text. An
  // absent record or Field must not imply a known value (e.g. all platforms).
  const hasEmptyCaption =
    requested === 'summary' &&
    emptyCaption !== undefined &&
    (raw === null || raw === '') &&
    record !== null &&
    Object.hasOwn(record, field.field) &&
    record[field.field] === raw;
  let displayedText = hasEmptyCaption
    ? resolveMetadataText(emptyCaption, field.language)
    : field.type === 'datetime' && typeof raw === 'string'
      ? uiLocalTemporalText(
          raw,
          presentation?.format === 'datetime-elapsed' ? 'datetime-elapsed' : 'datetime',
          field.language,
        )
      : isNameFormattedGuid
        ? (resolvedName ?? resolveMetadataText('@CM.Unknown', field.language))
        : text;
  let json: UiReadonlyJsonValue | undefined;
  if (requested === 'json' && typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as UiReadonlyJsonValue;
      displayedText = JSON.stringify(parsed, null, 2);
      json = parsed;
    } catch {
      // Older or malformed stored content remains inspectable as plain text.
      displayedText = raw;
    }
  }
  const semanticKind = projectedLink
    ? 'entry-link'
    : requested === 'summary' && tone
      ? 'badge'
      : kind;
  const candidateIcon = resolveDecoration(presentation?.icon) ?? enumOption?.icon;
  const icon =
    candidateIcon && /^[a-z][a-z0-9-]*$/.test(candidateIcon)
      ? candidateIcon
      : tone
        ? uiStatusToneIcon(tone)
        : undefined;
  const valueIcon = icon;
  let linkIcons: readonly string[] = [];
  if (semanticKind === 'entry-link') {
    if (projectedLink) linkIcons = icon ? [icon] : [];
    else if (field.type === 'reference') linkIcons = field.relatedIcons ?? [];
    else if (record && metadata) {
      try {
        linkIcons = prepareEntryRepresentation(
          metadata as Parameters<typeof prepareEntryRepresentation>[0],
          null,
        )(record, { language: field.language }).icons;
      } catch {
        // The owning record's icon is optional; navigation still uses host authority.
      }
    }
    linkIcons = linkIcons
      .map((entryIcon) => entryIcon.replace(/^bi-/, ''))
      .filter((entryIcon) => /^[a-z][a-z0-9-]*$/.test(entryIcon));
  }
  return {
    kind: semanticKind,
    text: displayedText,
    ...(json !== undefined ? { json } : {}),
    ...(semanticKind === 'badge' && tone ? { tone } : {}),
    ...(valueIcon && !projectedLink ? { icon: valueIcon } : {}),
    ...(linkIcons.length ? { linkIcons } : {}),
    ...(requested === 'summary' && field.type === 'guid' && !isNameFormattedGuid
      ? { auditKind: 'id' as const }
      : requested === 'summary' && isNameFormattedGuid
        ? { auditKind: 'actor' as const }
        : {}),
    ...(kind === 'portrait' && field.imageUrl ? { imageUrl: field.imageUrl } : {}),
    ...(projectedLink
      ? { navigation: projectedLink }
      : semanticKind === 'entry-link' &&
          identity &&
          entity &&
          (field.type === 'reference'
            ? field.canViewRelated === true
            : field.canViewOwning === true) &&
          /^[a-zA-Z][a-zA-Z0-9-]*$/.test(entity)
        ? { navigation: { entityKey: entity, id: identity } }
        : {}),
  };
}

export interface UiEntryFieldTool {
  readonly id:
    | 'copy'
    | 'revert'
    | 'inspect-ctx'
    | 'trim'
    | 'clear'
    | 'zero'
    | 'today'
    | 'now'
    | 'duration-zero'
    | 'view'
    | 'edit'
    | 'add'
    | 'select';
  readonly icon: string;
  readonly label: string;
  readonly enabled: boolean;
  readonly visible?: boolean;
}

/**
 * Field tools follow each concrete registered Field's capability contract.
 * The Entry Surface owns mutation; tools supply availability and native labels.
 */
export function uiEntryFieldTools(
  field: UiEntryFieldPresentation,
  options: { inspectCtx?: boolean } = {},
  runtime?: UiRuntimeCatalogue,
): readonly UiEntryFieldTool[] {
  if (field.fieldToolsVisible === false) return [];
  const capabilities = createUiFieldBehavior(field.entityKey, field.field, runtime).control.tools;
  const label = (key: string): string => resolveMetadataText(`@CM.${key}`, field.language);
  const selected = field.value !== null && field.value !== undefined && field.value !== '';
  const related = field.type === 'reference' && Boolean(field.relatedEntityKey);
  const definitions: Readonly<Record<UiEntryFieldTool['id'], UiEntryFieldTool>> = {
    copy: { id: 'copy', icon: 'copy', label: label('FieldToolCopy'), enabled: true },
    revert: {
      id: 'revert',
      icon: 'arrow-counterclockwise',
      label: label('FieldToolRevert'),
      enabled: field.dirty && !field.readOnly,
    },
    'inspect-ctx': {
      id: 'inspect-ctx',
      icon: 'bug',
      label: label('FieldToolInspect'),
      enabled: true,
    },
    trim: {
      id: 'trim',
      icon: 'text-indent-left',
      label: label('FieldToolTrim'),
      enabled: !field.readOnly,
    },
    clear: {
      id: 'clear',
      icon: field.type === 'reference' ? 'x-circle' : 'eraser',
      label:
        field.type === 'reference'
          ? label('FieldToolClearSelection')
          : field.type === 'duration'
            ? label('FieldToolClearDuration')
            : label('FieldToolClearValue'),
      enabled: !field.readOnly,
    },
    zero: { id: 'zero', icon: '0-circle', label: label('FieldToolZero'), enabled: !field.readOnly },
    today: {
      id: 'today',
      icon: 'calendar-check',
      label: field.type === 'datetime' ? label('FieldToolTodayMidnight') : label('FieldToolToday'),
      enabled: !field.readOnly,
    },
    now: { id: 'now', icon: 'clock', label: label('FieldToolNow'), enabled: !field.readOnly },
    view: {
      id: 'view',
      icon: 'eye',
      label: label('FieldToolView'),
      enabled: selected && field.canViewRelated === true,
    },
    edit: {
      id: 'edit',
      icon: 'pencil-square',
      label: label('FieldToolEdit'),
      enabled: selected && field.canEditRelated === true,
    },
    add: {
      id: 'add',
      icon: 'plus-circle',
      label: label('FieldToolAdd'),
      enabled: !field.readOnly && field.canCreateRelated === true,
      visible: field.canCreateRelated !== false,
    },
    select: {
      id: 'select',
      icon: 'database-check',
      label: label('FieldToolSelect'),
      enabled: !field.readOnly && field.canViewRelated === true,
    },
    'duration-zero': {
      id: 'duration-zero',
      icon: '0-circle',
      label: label('FieldToolZeroDuration'),
      enabled: !field.readOnly,
    },
  };
  // EJS0 renders Inspect only for developer tools. It never shows the action
  // permanently disabled in an ordinary Field Tools menu.
  const common = capabilities.filter(
    (id) => id !== 'clear' && (id !== 'inspect-ctx' || options.inspectCtx === true),
  );
  const actions: readonly UiEntryFieldTool['id'][] = related
    ? [
        ...common,
        'view',
        ...(field.canEditRelated === true ? ['edit' as const] : []),
        'add',
        'select',
        ...(capabilities.includes('clear') ? ['clear' as const] : []),
      ]
    : capabilities.filter((id) => id !== 'inspect-ctx' || options.inspectCtx === true);
  return actions.map((id) => definitions[id]);
}

/** Quick reference selectors share the same clear admission as the semantic
 * Field action. The Field Tools display toggle does not hide selector actions. */
export function uiEntryReferenceCanClear(
  field: UiEntryFieldPresentation,
  runtime?: UiRuntimeCatalogue,
): boolean {
  if (field.filterUsage) return !field.readOnly && Boolean(field.value);
  return (
    field.type === 'reference' &&
    !!field.relatedEntityKey &&
    typeof field.value === 'string' &&
    field.value.length > 0 &&
    uiEntryFieldTools({ ...field, fieldToolsVisible: true }, {}, runtime).some(
      (tool) => tool.id === 'clear' && tool.enabled,
    )
  );
}

export interface UiEntryVisibilityContext {
  readonly mode: 'edit' | 'view' | 'create';
  readonly permissions: Readonly<Record<string, boolean>>;
  readonly record?: Readonly<Record<string, unknown>> | null;
  readonly viewKey?: string;
  /** Live host CTX for evaluator-backed action capabilities, never copied into Entry data. */
  readonly expressionContext?: UiEntryPresentationExpressionContext;
  /** Optional native owner of the selected BO/enum catalogues. */
  readonly runtime?: UiRuntimeCatalogue;
}

/** Footer policy is a projection of the effective Entry view, never a new command owner. */
export interface UiEntryFooterAction {
  readonly key: string;
  readonly kind: 'save' | 'command' | 'delete';
  readonly command?: string;
  readonly placement: 'footer-leading' | 'footer-trailing';
  readonly label: string;
  readonly labelReference?: string;
  readonly icon?: string;
  readonly tone: NonNullable<SysBOUIEntryActionMetadata['tone']>;
  readonly emphasis: 'solid' | 'outline';
  readonly enabled: boolean;
  readonly disabledReason?: string;
}

export function uiEntryFooterActions(
  entityKey: string,
  language: MetadataLanguage,
  context: UiEntryVisibilityContext,
): readonly UiEntryFooterAction[] {
  const ui = context.runtime
    ? context.runtime.entityUIMetadata(entityKey)
    : allSysBOUIMetadata[entityKey as keyof typeof allSysBOUIMetadata];
  if (!ui || !context.record) return [];
  const record = resolveSysBOUIView(ui, context.viewKey).metadata.record;
  const readOnly = context.mode === 'view' || record.readOnly === true;
  // Authorization returns a sparse capability map. Missing grants are false,
  // not unresolved variables which would abort a policy's other branches.
  const entity = context.runtime
    ? context.runtime.entityMetadata(entityKey)
    : allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata];
  const scope = entryEvaluationScope(
    context.record,
    context.mode,
    { read: false, create: false, update: false, delete: false, ...context.permissions },
    {},
    entity?.fieldDefinition,
  );
  const evaluate = (
    value: boolean | string | null | { expression: string },
    path: string,
  ): unknown => {
    if (value === null || typeof value !== 'object') return value;
    const caller = {
      source: 'renderer' as const,
      sourcePath: path,
      purpose: 'resolve Entry action policy',
    };
    try {
      return context.expressionContext
        ? context.expressionContext.evaluateExpression(value.expression, scope, caller)
        : evaluateExpression(value.expression, scope, scope, caller, {
            environment: recordEvalEnvironment,
          });
    } catch {
      return null;
    }
  };
  // Compact related-record Entries historically use the standard Save even
  // when they have no explicit footer declaration. Never override an explicit
  // Save declaration (including hidden/disabled policies).
  const actions: Record<string, SysBOUIEntryActionMetadata> = { ...record.entryActions };
  if (!Object.values(actions).some((action) => action.kind === 'save'))
    actions.save = standardEntryActions.save;
  const result: UiEntryFooterAction[] = [];
  for (const [key, action] of Object.entries(actions).sort(
    ([, a], [, b]) => (a.order ?? 0) - (b.order ?? 0),
  )) {
    if (action.kind !== 'save' && action.kind !== 'command' && action.kind !== 'delete') continue;
    if (readOnly && (action.kind !== 'delete' || action.allowInView !== true)) continue;
    if (action.kind !== 'save' && (context.mode === 'create' || !context.record.id)) continue;
    if (action.kind === 'command' && !action.command) continue;
    const path = `entry.${entityKey}.actions.${key}`;
    if (evaluate(action.visible, `${path}.visible`) !== true) continue;
    const enabled =
      action.enabled === undefined || evaluate(action.enabled, `${path}.enabled`) === true;
    const reason =
      !enabled && action.disabledReason !== undefined
        ? evaluate(action.disabledReason, `${path}.disabledReason`)
        : null;
    result.push({
      key,
      kind: action.kind,
      ...(action.kind === 'command' ? { command: action.command } : {}),
      placement:
        action.placement ?? (action.kind === 'save' ? 'footer-trailing' : 'footer-leading'),
      label: resolveMetadataText(action.label, language),
      labelReference: action.label,
      ...(action.icon && /^[a-z0-9-]+$/i.test(action.icon) ? { icon: action.icon } : {}),
      tone: action.tone ?? (action.kind === 'delete' ? 'danger' : 'primary'),
      emphasis: action.emphasis ?? 'solid',
      enabled,
      ...(typeof reason === 'string' && reason
        ? { disabledReason: resolveMetadataText(reason, language) }
        : {}),
    });
  }
  return result;
}

/** Non-Save actions share the same lifecycle gate in both renderers and the runtime. */
export function uiEntryFooterCommandsReady(
  state: UiEntryLevel['state']['entry'] | null | undefined,
): boolean {
  return (
    !!state &&
    (state.mode === 'edit' || (state.mode === 'view' && state.permissions.delete === true)) &&
    !state.loading &&
    !state.saving &&
    !state.switching &&
    !state.calcsPending &&
    !state.recoveryFailed &&
    !state.authorizationRefreshPending
  );
}

/** Exit and status captions are identical in both native hosts. */
export function uiEntryExitCaption(
  mode: UiEntryVisibilityContext['mode'],
  dirty: boolean,
  host: 'page' | 'popup',
  language: MetadataLanguage,
): string {
  void host;
  return resolveMetadataText(mode !== 'view' && dirty ? '@CM.Cancel' : '@CM.Close', language);
}

export function uiEntryChangeStatus(
  mode: UiEntryVisibilityContext['mode'],
  dirty: boolean,
  valid: boolean,
  language: MetadataLanguage,
): { label: string; icon: string } {
  const key =
    mode === 'create'
      ? valid
        ? 'NewEntryReady'
        : 'NewEntryIncomplete'
      : dirty
        ? valid
          ? 'UnsavedChanges'
          : 'UnsavedChangesIncomplete'
        : 'NoChanges';
  return {
    label: resolveMetadataText(`@CM.${key}`, language),
    icon:
      mode === 'create' || dirty
        ? valid
          ? 'bi-pencil-square'
          : 'bi-exclamation-circle'
        : 'bi-check-circle',
  };
}

/** Evaluate declarative visibility through the canonical restricted evaluator. */
function entryTabVisible(
  tab: { id: string; visible?: boolean | { expression: string } },
  context: UiEntryVisibilityContext,
  scope: Readonly<Record<string, unknown>>,
): boolean {
  if (tab.visible === undefined) return true;
  if (typeof tab.visible === 'boolean') return tab.visible;
  try {
    return (
      (context.expressionContext
        ? context.expressionContext.evaluateExpression(tab.visible.expression, scope, {
            source: 'renderer',
            sourcePath: `entry.tabs.${tab.id}.visible`,
            purpose: 'evaluate Entry tab visibility',
          })
        : evaluateExpression(
            tab.visible.expression,
            scope,
            scope,
            {
              source: 'renderer',
              sourcePath: `entry.tabs.${tab.id}.visible`,
              purpose: 'evaluate Entry tab visibility',
            },
            { environment: recordEvalEnvironment },
          )) === true
    );
  } catch {
    return false; // fail closed, never elevate visibility when evaluation fails
  }
}

/** Stable CTX layout identity for an Entry tab, independent of locale and position.
 * The canonical System tab's metadata id is `system`, while its caption is
 * "System details"; that established semantic name is retained in #layout.
 */
export function uiEntryTabLayoutName(tabId: string): string {
  const semanticId = tabId === 'system' ? 'system-details' : tabId;
  if (!/^[a-z][a-zA-Z0-9]*(?:[-_][a-zA-Z0-9]+)*$/.test(semanticId)) {
    throw new Error(`Invalid canonical Entry tab identity: ${tabId}`);
  }
  const words = semanticId.split(/[-_]/);
  return `${words[0]}${words
    .slice(1)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join('')}Tab`;
}

export function uiEntryTabs(
  entityKey: string,
  language: MetadataLanguage = 'EN',
  context: UiEntryVisibilityContext = { mode: 'view', permissions: {} },
): UiEntryTab[] {
  const entity = context.runtime
    ? context.runtime.entityMetadata(entityKey)
    : allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata];
  const ui = context.runtime
    ? context.runtime.entityUIMetadata(entityKey)
    : allSysBOUIMetadata[entityKey as keyof typeof allSysBOUIMetadata];
  if (!entity || !ui) return [];
  const effective = resolveSysBOUIView(ui, context.viewKey).metadata;
  const declaredTabs = effective.record.tabs;
  const tabs =
    context.mode === 'create' &&
    context.permissions.create === true &&
    effective.record.readOnly !== true
      ? (entryPlatformPolicy(context.runtime, entityKey)?.draftTabs?.(declaredTabs) ?? declaredTabs)
      : declaredTabs;
  const scope = entryEvaluationScope(
    context.record ?? {},
    context.mode,
    context.permissions,
    {},
    entity.fieldDefinition,
  );
  const result = tabs
    .filter((tab) => entryTabVisible(tab, context, scope))
    .sort((a, b) => a.order - b.order)
    .map((tab) => {
      // One effective layout projection is authoritative for both Field membership
      // and native/CTX composition. Do not rediscover Fields from raw tab metadata.
      // A dedicated component tab is one ordinary component occurrence, not an
      // alternative tab renderer or a synthetic Field owner.
      const content =
        tab.content ??
        (tab.component ? [{ kind: 'component' as const, component: tab.component }] : []);
      const layout = uiEntryResolveLayout(content, entity, {
        path: `entry.${entityKey}.${tab.id}`,
        collections: effective.record.relatedCollections,
        actions: effective.record.entryActions,
        expressionContext: context.expressionContext,
        expressionScope: scope,
        defaultRepresentation:
          tab.representation ?? (tab.layout === 'summary' ? 'summary' : undefined),
        defaultFieldSpan: (tab.layout ?? 'form') === 'form' ? 6 : 12,
        language,
      });
      const fields: string[] = [];
      fieldsInLayout(layout, fields);
      const visibleFields = [...new Set(fields)].filter(
        (field) =>
          Object.hasOwn(entity.fieldDefinition, field) && !entity.fieldDefinition[field]?.sensitive,
      );
      return {
        id: tab.id,
        layoutMode: tab.layout ?? 'form',
        readOnly: effective.record.readOnly === true,
        label: resolveMetadataText(tab.label, language),
        ...(tab.icon && /^[a-z0-9-]+$/i.test(tab.icon) ? { icon: tab.icon } : {}),
        fields: visibleFields,
        // Summary is a layout policy and a default Field representation, not a child component.
        layout,
      };
    });
  return result.length
    ? result
    : [
        {
          id: 'general',
          layoutMode: 'form' as const,
          label: resolveMetadataText('@UIS.EntryGeneral', language),
          fields: [entity.primaryField],
          layout: [{ kind: 'field', layoutId: '0', field: entity.primaryField, span: 6 }],
        },
      ];
}

export function uiEntryFieldLabel(
  entityKey: string,
  field: string,
  language: MetadataLanguage,
  runtime?: UiRuntimeCatalogue,
): string {
  const entity = runtime
    ? runtime.entityMetadata(entityKey)
    : allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata];
  const fieldSpec = (entity?.fieldDefinition as Record<string, { label?: string }> | undefined)?.[
    field
  ];
  return fieldSpec?.label ? resolveMetadataText(fieldSpec.label, language) : field;
}
