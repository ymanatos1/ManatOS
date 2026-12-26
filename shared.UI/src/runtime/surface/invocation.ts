import {
  allSysBOMetadata,
  type ManatOSRelationshipSelectionMetadata,
} from '@manatos/shared/modern';
import type { Ctx2UiSurfaceRuntime } from './ctx2-surface-runtime.js';
import type { UiRecoveryRecord, UiSurfaceRecoveryPolicy } from './recovery.js';

export interface UiSurfaceInvocation {
  readonly params: Readonly<Record<string, unknown>>;
  readonly events: Readonly<Record<string, string>>;
  readonly allowXClosure: boolean;
  readonly allowBackdropClosure: boolean;
}

/** Optional identity of the Flow step that opened this UI surface. */
export interface UiSurfaceFlowControl {
  readonly flowId: string;
  readonly stepPath: string;
  readonly events: Readonly<Record<string, string>>;
}

/** The Flow association becomes #control.flow, not invocation metadata. */
export type UiSurfaceOpenOptions = Partial<UiSurfaceInvocation> & {
  readonly flow?: UiSurfaceFlowControl;
};

export type UiSurfaceCloseReason = 'button' | 'x' | 'backdrop' | 'escape' | 'flow' | 'host';

export interface UiSurfaceResult {
  readonly reason: 'action' | UiSurfaceCloseReason | null;
  readonly actionId: string | null;
  readonly value: string | null;
}

export function createUiSurfaceInvocation(
  source: Partial<UiSurfaceInvocation> = {},
): UiSurfaceInvocation {
  return {
    params: { ...source.params },
    events: { ...source.events },
    allowXClosure: source.allowXClosure ?? true,
    allowBackdropClosure: source.allowBackdropClosure ?? false,
  };
}

export function createUiSurfaceResult(): UiSurfaceResult {
  return {
    reason: null,
    actionId: null,
    value: null,
  };
}

/** Semantic invocation for an Entity surface. Opening intent is immutable;
 * resolved Entry mode, live selection and List queries belong to state/data. */
export interface UiEntityInvocation {
  readonly entityName: string;
  readonly recordId?: string;
  readonly purpose: 'browse' | 'select' | 'create' | 'edit' | 'view';
  readonly caller: UiEntityInvocationCaller | null;
  readonly presentation: Readonly<{
    layout: 'list' | 'entry';
    view: string;
    title?: string;
    entryDensity?: 'normal' | 'compact';
    anchorToTrigger?: boolean;
    showControls?: boolean;
    fieldToolsVisible?: boolean;
    entryLinkTarget?: 'page';
  }>;
  readonly rules: Readonly<{
    query: Readonly<{ filter?: string; exclude?: readonly string[] }>;
    values: Readonly<Record<string, Readonly<{ default?: unknown; fixed?: unknown }>>>;
    fields: Readonly<Record<string, UiInvocationFieldRule>>;
  }>;
  readonly behavior: Readonly<{
    selection: 'none' | 'single' | 'multiple';
    allowClear: boolean;
    autofocus: boolean;
    /** Persisted workspace replay policy (the sole Entity recoverability declaration). */
    recoverable: boolean;
  }>;
  readonly initialSelection: readonly string[];
  readonly events: Readonly<Record<string, string>>;
  readonly allowXClosure: boolean;
  readonly allowBackdropClosure: boolean;
}

export interface UiEntityInvocationCaller {
  readonly surfaceRef: string;
  readonly entityName?: string;
  readonly recordId?: string;
  /** Semantic source for a reference selector or related creation; never an event path. */
  readonly field?: string;
  readonly collection?: string;
}

/** Invocation-local, static EJS0 Field restrictions. Dynamic presentation
 * expressions continue to belong to the effective metadata. */
export interface UiInvocationFieldRule {
  readonly label?: string;
  readonly visible?: boolean;
  readonly required?: boolean;
  readonly enabled?: boolean;
  readonly readOnly?: boolean;
  readonly allowedValues?: readonly string[];
  readonly excludedValues?: readonly string[];
  readonly allowedEnumItemTrait?: string;
}

/** Construction input, never a second published invocation representation. */
export type UiEntityInvocationInput = Pick<
  UiEntityInvocation,
  'entityName' | 'purpose' | 'presentation'
> &
  Partial<
    Omit<UiEntityInvocation, 'entityName' | 'purpose' | 'presentation' | 'rules' | 'behavior'>
  > & {
    readonly rules?: Partial<UiEntityInvocation['rules']>;
    readonly behavior?: Partial<UiEntityInvocation['behavior']>;
  };

/** Caller-supplied opening choices. Entity identity and caller ownership are
 * resolved by the surface owner; view defaults come from effective metadata. */
export type UiEntityInvocationOpening = Omit<
  Partial<UiEntityInvocationInput>,
  'entityName' | 'caller' | 'presentation'
> & {
  readonly presentation?: Partial<Omit<UiEntityInvocation['presentation'], 'layout'>>;
  readonly callerField?: string;
  readonly callerCollection?: string;
};

export type UiRelatedEntryOpening = Pick<
  UiEntityInvocationOpening,
  'callerField' | 'callerCollection'
> & {
  readonly purpose?: 'edit' | 'view';
};

/** One Entry opening intention, independent of caller and layout.
 * The authorized record projection determines the effective mode.
 * A structural Entry without a record keeps its inspection-only default. */
export function uiEntryOpeningPurpose(
  recordId: string | undefined,
  requested?: UiEntityInvocation['purpose'],
): 'create' | 'edit' | 'view' {
  const purpose =
    requested ?? (recordId === undefined ? 'view' : recordId === 'new' ? 'create' : 'edit');
  if (purpose !== 'create' && purpose !== 'edit' && purpose !== 'view')
    throw new Error('Invalid Entry invocation purpose');
  if (recordId !== undefined && (recordId === 'new') !== (purpose === 'create'))
    throw new Error('Native Entry mode is incompatible with record ID');
  return purpose;
}

export function createUiEntityInvocation(source: UiEntityInvocationInput): UiEntityInvocation {
  return structuredClone({
    entityName: source.entityName,
    ...(source.recordId !== undefined ? { recordId: source.recordId } : {}),
    purpose: source.purpose,
    caller: source.caller ?? null,
    presentation: source.presentation,
    rules: {
      query: source.rules?.query ?? {},
      values: source.rules?.values ?? {},
      fields: source.rules?.fields ?? {},
    },
    behavior: {
      selection: 'none',
      allowClear: false,
      autofocus: true,
      recoverable: true,
      ...source.behavior,
    },
    initialSelection: source.initialSelection ?? [],
    events: source.events ?? {},
    allowXClosure: source.allowXClosure ?? true,
    allowBackdropClosure: source.allowBackdropClosure ?? false,
  });
}

/** Derive policy from the canonical opening intent, not another Entity flag. */
export function uiEntityRecoveryPolicy(invocation: UiEntityInvocation): UiSurfaceRecoveryPolicy {
  const declared = invocation.behavior.recoverable;
  if (declared === true) return 'recoverable';
  if (declared === false) return 'excluded';
  return 'unclassified';
}

/** The metadata name is the invocation identity. Route keys are derived, not stored twice. */
const entityKeysByName = new Map(
  Object.values(allSysBOMetadata).map((metadata) => [metadata.name, metadata.key]),
);

export function uiInvocationEntityKey(entityName: unknown): string | undefined {
  return typeof entityName === 'string' ? entityKeysByName.get(entityName) : undefined;
}

/** Caller identity is derived from the exact existing parent, not a path lookup. */
export function uiNativeInvocationCaller(
  parent?: Pick<Ctx2UiSurfaceRuntime, 'levelPath' | 'level'> | null,
  field?: string,
  collection?: string,
): UiEntityInvocationCaller | null {
  if (!parent) return null;
  const entityName = parent.level.getNode('.control.invocation.entityName')?.getValue();
  const recordId =
    parent.level.getNode('.state.entry.mode')?.getValue() === 'create'
      ? parent.level.getNode('.control.invocation.recordId')?.getValue()
      : (parent.level.getNode('.data.original.id')?.getValue() ??
        parent.level.getNode('.control.invocation.recordId')?.getValue());
  return {
    surfaceRef: parent.levelPath,
    ...(field !== undefined ? { field } : {}),
    ...(collection !== undefined ? { collection } : {}),
    ...(typeof entityName === 'string' ? { entityName } : {}),
    ...(typeof recordId === 'string' ? { recordId } : {}),
  };
}

/** Recovery opening intent is a semantic projection, not a second invocation.
 * Query restrictions, defaults/fixed values, selection callbacks and event paths
 * are regenerated by the normal caller on replay. The coordinator must refuse
 * an invocation it cannot recreate; old authorization is never a grant. */
export function uiEntityRecoveryInvocation(
  invocation: UiEntityInvocation,
  host: 'page' | 'popup',
  actual?: { recordId: string; purpose: 'create' | 'edit' | 'view'; account: boolean },
): UiRecoveryRecord {
  const { caller, presentation, behavior, rules, events } = invocation;
  // Only a known semantic caller can regenerate nontrivial restrictions and
  // event bindings. Never advertise successful capture after dropping them.
  const restrictedQuery = rules.query.filter || rules.query.exclude?.length;
  const restrictedEntry = Object.keys(rules.values).length || Object.keys(rules.fields).length;
  if (
    Object.keys(events).length ||
    (caller?.field && caller.collection) ||
    (restrictedQuery && (!caller?.field || invocation.purpose !== 'select')) ||
    (restrictedEntry && (!caller?.field || invocation.purpose !== 'create')) ||
    (invocation.purpose === 'select' && caller && !caller.field)
  ) {
    throw new Error('Entity recovery requires a semantic invocation source');
  }
  return {
    entityName: invocation.entityName,
    host,
    purpose: actual?.purpose ?? invocation.purpose,
    recordId: actual?.recordId ?? invocation.recordId,
    account: actual?.account ?? false,
    caller: caller
      ? {
          entityName: caller.entityName,
          recordId: caller.recordId,
          field: caller.field,
          collection: caller.collection,
        }
      : null,
    presentation: {
      layout: presentation.layout,
      view: presentation.view,
      title: presentation.title,
      entryDensity: presentation.entryDensity,
      anchorToTrigger: presentation.anchorToTrigger,
      showControls: presentation.showControls,
      fieldToolsVisible: presentation.fieldToolsVisible,
      entryLinkTarget: presentation.entryLinkTarget,
    },
    behavior: {
      selection: behavior.selection,
      allowClear: behavior.allowClear,
      autofocus: behavior.autofocus,
      recoverable: behavior.recoverable,
    },
    initialSelection: [...invocation.initialSelection],
    allowXClosure: invocation.allowXClosure,
    allowBackdropClosure: invocation.allowBackdropClosure,
  };
}

/** Translate the existing relationship caller declaration directly into the
 * canonical invocation. Source values are captured from the calling draft,
 * never from a global record or a second set of popup parameters. */
export function composeUiEntryCallerRules(
  declaration:
    | (Omit<
        NonNullable<ManatOSRelationshipSelectionMetadata['createRelated']>,
        'defaults' | 'fixedValues'
      > & {
        readonly defaults?: Readonly<
          Record<string, { readonly sourceField: string } | { readonly value: unknown }>
        >;
        readonly fixedValues?: Readonly<
          Record<string, { readonly sourceField: string } | { readonly value: unknown }>
        >;
      })
    | undefined,
  source: Readonly<Record<string, unknown>>,
): Pick<UiEntityInvocation['rules'], 'values' | 'fields'> {
  const values: Record<string, { default?: unknown; fixed?: unknown }> = {};
  for (const [field, mapping] of Object.entries(declaration?.defaults ?? {})) {
    const value = 'value' in mapping ? mapping.value : source[mapping.sourceField];
    if (value !== undefined) values[field] = { default: value };
  }
  for (const [field, mapping] of Object.entries(declaration?.fixedValues ?? {})) {
    const value = 'value' in mapping ? mapping.value : source[mapping.sourceField];
    if (value === undefined) throw new Error('Missing fixed Entry caller value: ' + field);
    values[field] = { fixed: value };
  }
  const fields: Record<string, UiInvocationFieldRule> = {};
  for (const [field, { editable, ...rule }] of Object.entries(declaration?.uiOverrides ?? {})) {
    fields[field] = { ...rule, ...(editable !== undefined ? { readOnly: !editable } : {}) };
  }
  return structuredClone({ values, fields });
}
