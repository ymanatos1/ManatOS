import { ownedRecordCollections } from './OwnedRecordEditor.js';
/**
 * Step 15E1 — native CTX2 Entry record consumption boundary.
 *
 * This owns only physical original/current Field storage. Entry's existing
 * business runtime remains the authority for edit admission, history,
 * calculation/validation, Save/Create and view transitions. This deliberately
 * is NOT a second Entry business runtime and is not installed in live UIS.
 */
import {
  relatedEntryTarget,
  resolveOwnedRecordBinding,
  type SysBOMetadata,
  type SysBOEntity,
  resolveSysBOUIView,
  type ManatOSObjectMetadata,
} from '@manatos/shared/modern';
import {
  createCtx2EntryFields,
  mountCtx2EntryCalculatedFields,
  Ctx2Node,
  type Ctx2EntryCalculationPilot,
  type Ctx2EntryCalculationPilotOptions,
  type CtxChange,
  type CtxValue,
} from '@manatos/shared/context2';
import { Ctx2UiRoot } from '../../runtime/ctx2-ui-root.js';
import type { UiRecordCommit } from '../../runtime/surface/content-contract.js';
import {
  Ctx2UiSurfaceRuntime,
  type Ctx2UiSurfaceNodes,
} from '../../runtime/surface/ctx2-surface-runtime.js';
import {
  createUiSurfaceResult,
  createUiEntityInvocation,
  uiEntityRecoveryPolicy,
  uiNativeInvocationCaller,
  type UiEntityInvocationOpening,
} from '../../runtime/surface/invocation.js';
import {
  deriveEntryFieldState,
  assertEntryInvocationRules,
  entryFieldOptionAllowed,
  entryAvailableOptions,
  planEntryFieldEdit,
  type UiEntryFieldHistory,
  type UiEntryFieldsState,
} from './EntryEditState.js';

type RecordName = 'original' | 'current';
type RecordValues = Readonly<Record<string, unknown>>;
type RecordPair = Readonly<{ original: RecordValues; current: RecordValues }>;
type Prepared = ReadonlyMap<string, CtxValue>;
type EntryMode = 'edit' | 'view' | 'create';
type EntryPermissions = Readonly<Record<string, boolean>>;

/** A permission projection is immutable input, not a second mutable policy authority. */
function checkedPermissions(input: EntryPermissions): EntryPermissions {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null)
  ) {
    throw new Error('Invalid native Entry permissions');
  }
  const result: Record<string, boolean> = Object.create(null);
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== 'string' || !/^[a-z][a-zA-Z0-9]*$/.test(key) || forbidden.has(key)) {
      throw new Error('Invalid native Entry permission key');
    }
    const property = Object.getOwnPropertyDescriptor(input, key)!;
    if (!('value' in property) || typeof property.value !== 'boolean') {
      throw new Error('Invalid native Entry permission value');
    }
    result[key] = property.value;
  }
  return result;
}
function checkedMode(mode: unknown): EntryMode {
  if (mode !== 'edit' && mode !== 'view' && mode !== 'create')
    throw new Error('Invalid native Entry mode');
  return mode;
}
const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
let serial = 0;

function copyRecord(
  input: RecordValues,
  allowed: ReadonlySet<string>,
  collections: ReadonlyMap<string, string>,
): Prepared {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null)
  ) {
    throw new Error('Native Entry record must be a plain object');
  }
  const fields = new Map<string, CtxValue>();
  const descriptors = Object.getOwnPropertyDescriptors(input);
  for (const name of Reflect.ownKeys(descriptors)) {
    if (typeof name !== 'string' || forbidden.has(name) || !allowed.has(name))
      throw new Error('Unknown or unsafe native Entry Field: ' + String(name));
    const property = descriptors[name]!;
    if (!('value' in property)) throw new Error('Native Entry accessor is not supported: ' + name);
    // An owned physical CTX leaf must not share a mutable input payload object.
    fields.set(
      name,
      prepareValue(structuredClone(property.value) as CtxValue, collections.get(name)),
    );
  }
  return fields;
}

/** A null keyed collection is empty; check all keys before any CTX2 write. */
function prepareValue(value: CtxValue, collectionKey?: string): CtxValue {
  if (collectionKey && value !== null && !Array.isArray(value))
    throw new Error('Entry collection must be an array or null');
  const prepared = collectionKey && value === null ? [] : value;
  Ctx2Node.validateReconciliation(prepared, collectionKey);
  return prepared;
}

function assignValue(node: Ctx2Node, value: CtxValue, collectionKey?: string): void {
  if (
    collectionKey ||
    node.getStructuralShape() !== undefined ||
    (value !== null && typeof value === 'object')
  )
    node.reconcile(value, collectionKey);
  else node.setValue(value);
}

/** Prevent predictable metadata/ownership errors before a multi-Field reload mutates anything. */
function validatePhysical(branch: Ctx2Node, definitions: ReadonlyMap<string, string>): void {
  for (const child of branch.getChildren()) {
    const name = String(child.getName());
    if (
      !definitions.has(name) ||
      child.getKind() !== 'field' ||
      child.getType() !== definitions.get(name)
    ) {
      throw new Error('Native Entry Field metadata changed: ' + name);
    }
  }
}

/**
 * Update physical Fields only, retaining existing node identity. Caller MUST
 * prevalidate the entire record before this executes. Ordinary Fields emit
 * their independent CTX2 causal events; no implicit atomic setMembers facade.
 */
function updatePhysical(
  branch: Ctx2Node,
  record: Prepared,
  definitions: ReadonlyMap<string, string>,
  collections: ReadonlyMap<string, string>,
): void {
  for (const child of branch.getChildren()) {
    if (!record.has(String(child.getName()))) child.delete();
  }
  for (const [name, value] of record) {
    const node = branch.getChild(name);
    const type = definitions.get(name)!;
    if (node) {
      if (node.getKind() !== 'field' || node.getType() !== type) {
        throw new Error('Native Entry Field metadata changed: ' + name);
      }
      assignValue(node, value, collections.get(name));
    } else {
      const child = branch.addChild(
        name,
        value !== null && typeof value === 'object' ? undefined : value,
        type,
        'field',
      );
      if (value !== null && typeof value === 'object')
        assignValue(child, value, collections.get(name));
    }
  }
}

/** Standalone native typed Entry record owner, prepared for future host cutover. */
export class Ctx2UiEntryRecordsRuntime {
  readonly surface: Ctx2UiSurfaceRuntime;
  readonly entityKey: string;
  readonly #definitions: ReadonlyMap<string, string>;
  readonly #collections: ReadonlyMap<string, string>;
  readonly #allowed: ReadonlySet<string>;
  readonly #root: Ctx2UiRoot;
  readonly metadata: ManatOSObjectMetadata<Record<string, unknown>>;
  readonly #branches: Readonly<{ original: Ctx2Node; current: Ctx2Node }>;
  readonly #history: Ctx2Node;
  readonly #entryState: Ctx2Node;
  readonly #fieldsState: Ctx2Node;
  readonly #fieldStops: Array<() => void> = [];
  #calculated: Ctx2EntryCalculationPilot | null = null;
  #disposed = false;

  /** Native storage resolves relationship metadata from the same effective
   * catalogue as the root Fields; the Entry business runtime grants access. */
  ownedRecordBinding(relationshipKey: string) {
    return resolveOwnedRecordBinding(
      this.entityKey,
      relationshipKey,
      (key) => this.#root.entityMetadata(key) as SysBOMetadata<SysBOEntity> | null,
    );
  }

  ownedCollectionBinding(relationshipKey: string, collectionKey: string) {
    const scope = this.ownedRecordBinding(relationshipKey);
    if (!scope) return null;
    return (
      ownedRecordCollections(
        scope,
        this.#root.entityUIMetadata(scope.target.key),
        (key) => this.#root.entityMetadata(key) as SysBOMetadata<SysBOEntity> | null,
      ).get(collectionKey)?.binding ?? null
    );
  }

  constructor(
    root: Ctx2UiRoot,
    entityKey: string,
    records: RecordPair = { original: {}, current: {} },
    options: {
      parent?: Ctx2UiSurfaceRuntime;
      host?: 'page' | 'popup';
      permissions?: EntryPermissions;
      invocation?: UiEntityInvocationOpening;
      /** Entry layout is authored in the same initial consolidated native publication. */
      prepare?: (nodes: Ctx2UiSurfaceNodes) => void;
      release?: () => void;
      /** The existing UiEntryContentRuntime owns Field presentation when mounted. */
      businessOwnsFieldPolicy?: boolean;
    } = {},
  ) {
    const metadata = root.entityMetadata(entityKey);
    if (!metadata) throw new Error('Unknown native Entry entity');
    const definitions = new Map<string, string>();
    const collections = new Map<string, string>();
    for (const [name, descriptor] of Object.entries(metadata.fieldDefinition)) {
      if (forbidden.has(name) || descriptor.key !== name)
        throw new Error('Invalid Entry BO metadata');
      if (descriptor.collectionKey) collections.set(name, descriptor.collectionKey);
      definitions.set(
        name,
        descriptor.type === 'enum' && descriptor.enum ? `enum.${descriptor.enum}` : descriptor.type,
      );
    }
    const allowed = new Set(definitions.keys());
    const original = copyRecord(records.original, allowed, collections);
    const current = copyRecord(records.current, allowed, collections);
    const opening = options.invocation ?? {};
    const mode = checkedMode(opening.purpose ?? 'view');
    const permissions = checkedPermissions(options.permissions ?? {});
    // Mirror the canonical Entry view resolver used by the legacy business owner.
    // A BO without Entry UI metadata remains usable as a record-only owner.
    const ui = root.entityUIMetadata(entityKey);
    const requestedView = opening.presentation?.view;
    const viewKey = ui ? resolveSysBOUIView(ui, requestedView).key : (requestedView ?? 'main');
    const invocation = createUiEntityInvocation({
      ...opening,
      entityName: metadata.name,
      purpose: mode,
      caller: uiNativeInvocationCaller(
        options.parent,
        opening.callerField,
        opening.callerCollection,
      ),
      presentation: { ...opening.presentation, layout: 'entry', view: viewKey },
    });
    assertEntryInvocationRules(metadata.fieldDefinition, invocation.rules);
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(viewKey)) throw new Error('Invalid native Entry view key');
    this.#root = root;
    this.metadata = metadata;
    this.entityKey = entityKey;
    this.#definitions = definitions;
    this.#collections = collections;
    this.#allowed = allowed;
    let branches: { original: Ctx2Node; current: Ctx2Node } | null = null;
    let owned: { history: Ctx2Node; entryState: Ctx2Node; fieldsState: Ctx2Node } | null = null;
    this.surface = new Ctx2UiSurfaceRuntime(
      root,
      {
        host: options.host ?? 'page',
        kind: 'entry',
        instanceId: `entry-native-records-${++serial}`,
      },
      ({ level, control, state, data }) => {
        control.addChild('invocation', undefined, null, 'ui-invocation').reconcile(invocation);
        control.addChild('result', createUiSurfaceResult(), null, 'ui-result');
        const entryState = state.addChild('entry', undefined, null, 'ui-entry-state').reconcile({});
        entryState.addChild('loading', false);
        entryState.addChild('mode', mode);
        entryState.addChild('permissions').reconcile(permissions);
        entryState.addChild('uiViewKey', viewKey);
        entryState.addChild('saving', false);
        entryState.addChild('recoveryFailed', false);
        const fieldsState = state
          .addChild('fields', undefined, null, 'ui-entry-fields')
          .reconcile({});
        const history = data.addChild('history').reconcile({});
        owned = { entryState, fieldsState, history };
        // Construct original/current + all present Fields WITHIN the 15B outer
        // publication; preserve Type/Kind on the first physical insertion.
        const values = {
          original: Object.fromEntries(original),
          current: Object.fromEntries(current),
        };
        branches = createCtx2EntryFields(root.context, level, metadata, values);
        if (
          data.getChild('original') !== branches.original ||
          data.getChild('current') !== branches.current
        )
          throw new Error('Entry Field publication lost ownership');
        const initial = deriveEntryFieldState(
          entityKey,
          Object.fromEntries(original),
          Object.fromEntries(current),
          mode,
          permissions,
          entryAvailableOptions(entityKey, 'EN', root),
          undefined,
          viewKey,
          root,
          undefined,
          invocation.rules,
        ).fields;
        for (const [name, status] of Object.entries(initial)) {
          fieldsState.addChild(name, undefined, null, 'ui-field-state').reconcile(status);
        }
        options.prepare?.({ level, control, state, layout: level.getChild('layout')!, data });
      },
      options.parent ?? null,
      () => {
        this.#calculated?.dispose();
        this.#calculated = null;
        try {
          for (const stop of this.#fieldStops.splice(0)) stop();
        } finally {
          options.release?.();
        }
      },
      uiEntityRecoveryPolicy(invocation),
    );
    const builtBranches = branches as { original: Ctx2Node; current: Ctx2Node } | null;
    const builtState = owned as {
      history: Ctx2Node;
      entryState: Ctx2Node;
      fieldsState: Ctx2Node;
    } | null;
    if (!builtBranches || !builtState)
      throw new Error('Native Entry record publication incomplete');
    this.#branches = builtBranches;
    this.#history = builtState.history;
    this.#entryState = builtState.entryState;
    this.#fieldsState = builtState.fieldsState;
    try {
      const onChange = (event: CtxChange): void => {
        if (!this.isActive) return;
        // A structured Field edit can publish several child changes together.
        // The status projection must select a real changed source, never invent
        // an origin for the ambiguous CTX2 event.
        if (event.action === 'batch' && event.paths.length) {
          this.#root.context.withEventCause(event, event.paths[0]!, () => this.#syncFieldsState());
        } else this.#syncFieldsState();
      };
      for (const branch of options.businessOwnsFieldPolicy
        ? []
        : [builtBranches.original, builtBranches.current]) {
        for (const type of ['change', 'add', 'deleted', 'structure'] as const)
          this.#fieldStops.push(
            branch.subscribe(type, onChange, {
              includeDescendants: true,
              label: 'native-ui:entry-field-policy',
            }),
          );
      }
    } catch (error) {
      this.surface.dispose();
      throw error;
    }
  }

  /**
   * Opt-in, local-Field native calculations reuse the approved CTX2 Step10
   * observer. This is NOT an alternative Entry calculation scheduler. Targets
   * must be explicitly present as typed Field nodes; the caller remains
   * responsible for checking formula lexical scope, remote capabilities and
   * Save/validation integration before any real UIS cutover.
   */
  mountCalculatedFields(
    targets: readonly string[],
    options: Ctx2EntryCalculationPilotOptions = {},
  ): Ctx2EntryCalculationPilot {
    this.#requireActive();
    if (this.#calculated?.isDisposed()) this.#calculated = null;
    if (this.#calculated) throw new Error('Native Entry calculations already attached');
    const metadata = this.metadata;
    const mounted = mountCtx2EntryCalculatedFields(
      this.#root.context,
      this.surface.nodes.level,
      metadata,
      targets,
      options,
    );
    if (!this.isActive) {
      mounted.dispose();
      throw new Error('Native Entry retired while mounting calculations');
    }
    this.#calculated = mounted;
    return mounted;
  }

  /** A saved related record can change calculations without changing its reference ID. */
  invalidateRelatedEntryCalculations(commit: UiRecordCommit): void {
    if (
      !this.isActive ||
      !this.#calculated ||
      this.#calculated.isDisposed() ||
      commit.kind !== 'update' ||
      !commit.recordId
    )
      return;
    const current = this.branch('current');
    for (const [name, definition] of Object.entries(this.metadata.fieldDefinition)) {
      if (definition.type !== 'reference') continue;
      const field = current.getChild(name);
      if (
        field?.getValue() === commit.recordId &&
        relatedEntryTarget(
          this.metadata,
          name,
          (key) => this.#root.entityMetadata(key) ?? undefined,
        ) === commit.entityKey
      ) {
        field.invalidateValue();
      }
    }
  }

  /** Presentation-only statuses, derived from actual Field nodes and canonical policy. */
  fieldState(): UiEntryFieldsState {
    this.#requireActive();
    const mode = this.#entryState.getChild('mode')!.getValue() as EntryMode;
    const permissions = this.#entryState
      .getChild('permissions')!
      .snapshotValue() as EntryPermissions;
    const viewKey = this.#entryState.getChild('uiViewKey')!.getValue() as string;
    return deriveEntryFieldState(
      this.entityKey,
      this.snapshot('original'),
      this.snapshot('current'),
      mode,
      permissions,
      entryAvailableOptions(this.entityKey, 'EN', this.#root),
      undefined,
      viewKey,
      this.#root,
      undefined,
      this.surface.nodes.control
        .getNode('.invocation.rules')
        ?.snapshotValue() as import('../../runtime/surface/invocation.js').UiEntityInvocation['rules'],
    ).fields;
  }
  #syncFieldsState(): void {
    if (!this.isActive) return;
    try {
      const fields = this.fieldState();
      for (const child of this.#fieldsState.getChildren()) {
        const name = String(child.getName());
        if (!Object.hasOwn(fields, name)) child.delete();
      }
      for (const [name, status] of Object.entries(fields)) {
        if (!this.isActive) return;
        const child = this.#fieldsState.getChild(name);
        if (child) {
          if (child.getKind() !== 'ui-field-state')
            throw new Error('Native Entry Field state corrupted: ' + name);
          child.reconcile(status);
        } else
          this.#fieldsState.addChild(name, undefined, null, 'ui-field-state').reconcile(status);
      }
    } catch (error) {
      // CTX2 deliberately isolates subscription errors. A corrupt published
      // Field policy must retire its owner instead of remaining falsely healthy.
      try {
        this.surface.dispose();
      } catch {
        /* preserve original structural error */
      }
      throw error;
    }
  }
  /** Update only the owned native policy facts; never infer permissions from catalogue presence. */
  setEditingPolicy(next: { mode: EntryMode; permissions: EntryPermissions }): void {
    this.#requireActive();
    const mode = checkedMode(next.mode),
      permissions = checkedPermissions(next.permissions);
    try {
      this.#root.context.mutate('consolidated', () => {
        this.#requireActive();
        this.#entryState.getChild('mode')!.setValue(mode);
        this.#requireActive();
        this.#entryState.getChild('permissions')!.reconcile(permissions);
      });
      this.#requireActive();
      this.#syncFieldsState();
    } catch (error) {
      // The mutation session is not a rollback. A failed partial publication
      // cannot leave an apparently valid policy owner on the screen.
      try {
        this.surface.dispose();
      } catch {
        /* retain the original error */
      }
      throw error;
    }
  }
  /** Same history contract as UiEntryContentRuntime; only #data.history owns it. */
  editHistory(field: string): UiEntryFieldHistory | null {
    this.#requireActive();
    const history = this.#readHistory();
    return history[field] ?? null;
  }
  #readHistory(): Readonly<Record<string, UiEntryFieldHistory>> {
    this.#requireActive();
    if (this.surface.nodes.data.getChild('history') !== this.#history)
      throw new Error('Native Entry history owner retired');
    return this.#history.snapshotValue() as Record<string, UiEntryFieldHistory>;
  }
  async editField(field: string, value: unknown): Promise<void> {
    this.#applyEdit(field, value);
  }
  #applyEdit(
    field: string,
    value: unknown,
    historyOverride?: Readonly<Record<string, UiEntryFieldHistory>>,
  ): void {
    this.#requireActive();
    if (!this.#allowed.has(field)) throw new Error('Unknown native Entry Field: ' + field);
    const current = this.snapshot('current');
    const entry = this.#entryState;
    const state = this.fieldState()[field];
    if (!entryFieldOptionAllowed(state, value, this.metadata.fieldDefinition[field]?.type)) return;
    const planned = planEntryFieldEdit(
      this.entityKey,
      field,
      value,
      current,
      this.#readHistory(),
      {
        active: this.isActive,
        loading: entry.getChild('loading')?.getValue() === true,
        recoveryFailed: entry.getChild('recoveryFailed')?.getValue() === true,
        saving: entry.getChild('saving')?.getValue() === true,
        editable: state?.editable === true,
        materializeAbsentUndefined: true,
      },
      historyOverride,
    );
    if (!planned) return;
    if (planned.history) {
      this.#history.reconcile(planned.history);
      this.#requireActive();
      if (this.surface.nodes.data.getChild('history') !== this.#history)
        throw new Error('Native Entry history owner retired');
    }
    this.writeCurrent(field, value); // one actual changed Field node, one causal source event
  }
  async undoField(field: string): Promise<void> {
    const all = this.#readHistory(),
      history = all[field];
    if (!history || history.cursor === 0) return;
    this.#applyEdit(field, structuredClone(history.changes[history.cursor - 1]!.before), {
      ...all,
      [field]: { ...history, cursor: history.cursor - 1 },
    });
  }
  async redoField(field: string): Promise<void> {
    const all = this.#readHistory(),
      history = all[field];
    if (!history || history.cursor >= history.changes.length) return;
    this.#applyEdit(field, structuredClone(history.changes[history.cursor]!.after), {
      ...all,
      [field]: { ...history, cursor: history.cursor + 1 },
    });
  }
  async revertField(field: string): Promise<void> {
    this.#requireActive();
    if (this.fieldState()[field]?.dirty) this.#applyEdit(field, this.snapshot('original')[field]);
  }

  get isActive(): boolean {
    return (
      !this.#disposed &&
      this.surface.isActive &&
      this.surface.nodes.data.getChild('original') === this.#branches.original &&
      this.surface.nodes.data.getChild('current') === this.#branches.current
    );
  }
  #requireActive(): void {
    if (!this.isActive) throw new Error('Native Entry record owner retired');
  }
  /** Actual node identity for the edit, calculation and asynchronous owners. */
  field(record: RecordName, name: string): Ctx2Node | null {
    this.#requireActive();
    return this.#branches[record].getChild(name);
  }
  branch(record: RecordName): Ctx2Node {
    this.#requireActive();
    return this.#branches[record];
  }
  snapshot(record: RecordName): Readonly<Record<string, unknown>> {
    this.#requireActive();
    return this.#branches[record].snapshotValue() as Record<string, unknown>;
  }
  /** Existing Entry setField will decide business admission/history first. */
  writeCurrent(name: string, value: unknown): void {
    this.#requireActive();
    if (!this.#allowed.has(name)) throw new Error('Unknown native Entry Field: ' + name);
    const valueCopy = prepareValue(structuredClone(value) as CtxValue, this.#collections.get(name));
    const branch = this.#branches.current;
    const node = branch.getChild(name);
    if (node) {
      if (node.getKind() !== 'field' || node.getType() !== this.#definitions.get(name))
        throw new Error('Native Entry Field metadata changed: ' + name);
      assignValue(node, valueCopy, this.#collections.get(name));
    } else if (valueCopy !== null && typeof valueCopy === 'object') {
      this.#root.context.mutate('consolidated', () => {
        const child = branch.addChild(name, undefined, this.#definitions.get(name)!, 'field');
        assignValue(child, valueCopy, this.#collections.get(name));
      });
    } else branch.addChild(name, valueCopy, this.#definitions.get(name)!, 'field');
  }
  /**
   * Explicit load/reload/undo replacement, not one silent mutable record swap.
   * Prevalidate both branches before any effects. This is a structural
   * publication, not transactional rollback; no policy is inferred here.
   */
  /** Preflight before a coordinated state/data publication; no side effects until called. */
  prepareReplacement(records: RecordPair): () => void {
    this.#requireActive();
    const original = copyRecord(records.original, this.#allowed, this.#collections);
    const current = copyRecord(records.current, this.#allowed, this.#collections);
    validatePhysical(this.#branches.original, this.#definitions);
    validatePhysical(this.#branches.current, this.#definitions);
    return () => {
      this.#requireActive();
      validatePhysical(this.#branches.original, this.#definitions);
      validatePhysical(this.#branches.current, this.#definitions);
      updatePhysical(this.#branches.original, original, this.#definitions, this.#collections);
      this.#requireActive();
      updatePhysical(this.#branches.current, current, this.#definitions, this.#collections);
      this.#requireActive();
    };
  }
  replace(records: RecordPair): void {
    const apply = this.prepareReplacement(records);
    this.#root.context.mutate('consolidated', apply);
    this.#requireActive();
  }
  dispose(): void {
    if (this.#disposed) return;
    this.surface.assertCloseAllowed();
    this.#disposed = true;
    this.surface.dispose();
  }
}
