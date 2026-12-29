/**
 * Step 15E3B — private CTX2 *storage port* for the existing Entry business runtime.
 * No policy, calculation, evaluator, resource scheduler, or second CTX lives here.
 * Original/current stay physical, typed Field children. All projections are
 * read-only, on-demand views with stable identity until an owning node changes.
 */
import {
  compileExpression,
  equivalentCalculatedValue,
  type SysBOMetadata,
  type SysBOEntity,
  expressionVariables,
  type CompiledExpression,
  type ExpressionNode,
} from '@manatos/shared/modern';
import {
  analyzeCtx2ExpressionDependencies,
  createCtx2EmbeddedEntryFields,
  createCtx2OwnedRecordFields,
  type Ctx2,
  type Ctx2EntryCalculationPilot,
  Ctx2Node,
  type CtxChange,
  type CtxValue,
} from '@manatos/shared/context2';
import type {
  UiRecordCommit,
  UiSurfaceContentContext,
} from '../../runtime/surface/content-contract.js';
import type { UiEntryContentRuntime, UiEntryLevel } from './EntryContentRuntime.js';
import type { UiOwnedRecordResources } from './OwnedRecordEditor.js';
import { Ctx2UiEntryRecordsRuntime } from './Ctx2EntryRecordsRuntime.js';
import type { UiCollectionItemDraft } from './CollectionItemEditor.js';

const PROHIBITED = new Set(['__proto__', 'prototype', 'constructor']);
const MEMBER = /^[A-Za-z][A-Za-z0-9]*$/;
/** Bind the ONE Entry-local lexical fact already owned by the live surface.
 * The canonical AST is copied, not the expression text or the mode value.
 * Step9 and the native evaluator both resolve #state against the same UI owner.
 */
function bindEntryMode(expression: CompiledExpression): CompiledExpression {
  const physical = compileExpression('#state.entry.mode').ast;
  if (physical.kind !== 'variable') throw new Error('Invalid CTX2 Entry mode selector');
  const visit = (node: ExpressionNode): ExpressionNode => {
    switch (node.kind) {
      case 'related-entry':
        return { ...node, source: visit(node.source) as typeof node.source };
      case 'variable':
        return !node.absolute &&
          node.path === 'mode' &&
          node.members.length === 1 &&
          node.members[0] === 'mode'
          ? physical
          : node;
      case 'array':
        return { ...node, items: node.items.map(visit) };
      case 'function':
        return { ...node, arguments: node.arguments.map(visit) };
      case 'group':
        return { ...node, expression: visit(node.expression) };
      case 'unary':
        return { ...node, operand: visit(node.operand) };
      case 'binary':
        return { ...node, left: visit(node.left), right: visit(node.right) };
      case 'conditional':
        return {
          ...node,
          condition: visit(node.condition),
          whenTrue: visit(node.whenTrue),
          whenFalse: visit(node.whenFalse),
        };
      case 'literal':
        return node;
    }
  };
  return { ...expression, ast: visit(expression.ast) };
}

/** One-off presentation projection, never a stored native model or an authority. */
function snapshot(node: Ctx2Node): unknown {
  if (node.getStructuralShape() !== undefined) return node.snapshotValue();
  const children = node.getChildren();
  if (children.length) {
    const result: Record<string, unknown> = Object.create(null);
    for (const child of children) result[String(child.getName())] = snapshot(child);
    return result;
  }
  return structuredClone(node.getValue());
}

/** Refuse accessors/foreign keys before the first coordinated native mutation. */
function checkedObject(value: unknown, name: string): Readonly<Record<string, unknown>> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  ) {
    throw new Error('Invalid native Entry ' + name);
  }
  const result: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (
      typeof key !== 'string' ||
      !key ||
      key.includes('\0') ||
      PROHIBITED.has(key) ||
      ((name === 'entry state' || name === 'field states') && !MEMBER.test(key))
    )
      throw new Error('Unsafe native Entry ' + name + ' key');
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if (!('value' in descriptor)) throw new Error('Native Entry ' + name + ' getter is forbidden');
    result[key] = structuredClone(descriptor.value);
  }
  Ctx2Node.validateReconciliation(result);
  return result;
}

/** Native Entry storage port; existing Step10 owns derived-Field computation. */
export class NativeEntryContentHost implements UiSurfaceContentContext<UiEntryLevel> {
  readonly levelPath: string;
  /** Existing native calculation and owner gate; no entity or Field category exclusions. */
  get canCommit(): boolean {
    return this.#allowNativeCreate && this.canEdit;
  }
  get calculationsPending(): boolean {
    return this.#calculated?.isPending() === true;
  }
  get calculationSaveBlocked(): boolean {
    return this.#calculated?.isSaveBlocked() === true;
  }
  get canTransitionUIView(): boolean {
    return this.#allowNativeUIViewTransition && this.isActive;
  }
  get canUpdate(): boolean {
    return this.#allowNativeUpdate && this.canEdit;
  }
  get savingUserId(): string | null {
    const id = this.#context.getNode('$user.fields.id.value')?.getValue();
    return typeof id === 'string' && id ? id : null;
  }
  get savingPlatformId(): string | null {
    const id = this.#context.getNode('ctx.company.currentPlatform')?.getValue();
    return typeof id === 'string' ? id : null;
  }
  get canRefreshRecords(): boolean {
    return this.isActive && !this.#records.surface.hasChild();
  }
  notifyRecordCommitted(commit: UiRecordCommit): void {
    this.#records.surface.notifyRecordCommitted(commit);
  }
  readonly #allowNativeUpdate: boolean;
  readonly #allowNativeUIViewTransition: boolean;
  readonly #allowNativeCreate: boolean;
  /** Edits need a COMPLETE live native observer set for calculated outputs.
   * A normalizer alone never revokes Field editing; the existing Entry business
   * runtime still decides each Field's permission. */
  get canEdit(): boolean {
    return (
      this.isActive &&
      (this.#staticCanEdit ||
        (this.#calculatedEditsReady &&
          this.#calculated?.isDisposed() === false &&
          [...this.#calculatedOutputNodes].every(
            ([name, node]) => this.#records.field('current', name) === node,
          )))
    );
  }
  readonly #staticCanEdit: boolean;
  readonly #calculatedNames: readonly string[];
  #calculatedEditsReady = false;
  #calculatedOutputNodes = new Map<string, Ctx2Node>();
  readonly #records: Ctx2UiEntryRecordsRuntime;
  readonly #context: Ctx2;
  #calculated: Ctx2EntryCalculationPilot | null = null;
  #nativeCalculationError: string | null = null;
  readonly #stops: Array<() => void> = [];
  #entryCache: UiEntryLevel['state']['entry'] | undefined;
  #originalCache: UiEntryLevel['data']['original'] | undefined;
  #currentCache: UiEntryLevel['data']['current'] | undefined;
  #publishing = false;
  #disposed = false;
  #content: UiEntryContentRuntime | null = null;

  constructor(
    records: Ctx2UiEntryRecordsRuntime,
    canEdit: boolean,
    context: Ctx2,
    allowNativeCreate = false,
    allowNativeUIViewTransition = false,
    allowNativeUpdate = false,
  ) {
    this.#allowNativeUpdate = allowNativeUpdate;
    this.#allowNativeUIViewTransition = allowNativeUIViewTransition;
    this.#records = records;
    this.#context = context;
    this.#staticCanEdit = canEdit;
    this.#allowNativeCreate = allowNativeCreate;
    const definitions = records.metadata.fieldDefinition;
    this.#calculatedNames = Object.entries(definitions)
      .filter(([, field]) => Boolean(field.calculation?.expression))
      .map(([name]) => name);
    this.levelPath = records.surface.levelPath;
    const changed = (event: CtxChange): void => {
      this.#currentCache = undefined;
      if (this.#publishing || this.#disposed || !this.#records.isActive) return;
      try {
        // A real Field value change (single or expressly consolidated) must
        // invalidate any prior reference authorization. No second observer.
        const prefix = branch.getPath() + '.';
        const sourcePaths =
          event.action === 'batch'
            ? event.changes
                .filter(
                  (change) =>
                    change.action === 'set' ||
                    change.action === 'structure' ||
                    change.action === 'add',
                )
                .map((change) => change.path)
            : event.action === 'set' ||
                event.action === 'structure' ||
                event.action === 'add' ||
                event.action === 'deleted'
              ? [event.path]
              : [];
        const fields = new Set<string>();
        for (const path of sourcePaths) {
          if (!path.startsWith(prefix)) continue;
          const name = path.slice(prefix.length).split(/\.|\[/, 1)[0]!;
          if (/^[A-Za-z][A-Za-z0-9]*$/.test(name) && branch.getChild(name)?.getKind() === 'field')
            fields.add(name);
        }
        const publishStatus = (): void =>
          this.#content?.notifyNativeCurrentFieldChanged([...fields]);
        // A consolidated multi-source event has no implicit origin. The
        // combined presentation/status update is attributed to one actual
        // changed member; each Field's own CTX2 calculation still observes
        // its individual source through the native dependency registry.
        if (event.action === 'batch' && event.paths.length) {
          const cause =
            sourcePaths.find(
              (path) =>
                path.startsWith(prefix) &&
                fields.has(path.slice(prefix.length).split(/\.|\[/, 1)[0]!),
            ) ?? event.paths[0]!;
          this.#context.withEventCause(event, cause, publishStatus);
        } else publishStatus();
      } catch (error) {
        // CTX2 isolates subscriber exceptions; retire a corrupted Entry owner.
        try {
          this.#records.dispose();
        } catch {
          /* preserve original error */
        }
        throw error;
      }
    };
    const branch = records.branch('current');
    try {
      for (const type of ['change', 'add', 'deleted', 'structure'] as const)
        this.#stops.push(
          branch.subscribe(type, changed, {
            includeDescendants: true,
            label: 'native-entry:business-field-change',
          }),
        );
      this.#stops.push(
        records.surface.subscribe(
          (_nodes, event) => this.#invalidate(event),
          'native-entry:business-projections',
        ),
      );
      this.#stops.push(
        context.subscribe(
          this.levelPath + '.level',
          'deleted',
          () => this.#content?.resumeRecordInvalidation(),
          { includeDescendants: false, label: 'native-entry:child-record-invalidation' },
        ),
      );
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  /** Discover observable calculations from their actual AST dependencies.
   * Step10, not Entry, owns calculated-to-calculated and self-reference cycles.
   * Capability admission uses the existing evaluator/delegate contract.
   */
  #localTargets(): Readonly<{
    targets: readonly string[];
    preparedExpressions: ReadonlyMap<string, CompiledExpression>;
  }> {
    const metadata = this.#records.metadata;
    const definitions = metadata.fieldDefinition;
    const current = this.#records.branch('current');
    const prefix = current.getPath() + '.';
    const eligible: string[] = [];
    const preparedExpressions = new Map<string, CompiledExpression>();
    const mode = this.#records.surface.nodes.state.getChild('entry')?.getChild('mode');
    const modeValue = mode?.getValue();
    const validMode =
      mode && (modeValue === 'edit' || modeValue === 'view' || modeValue === 'create');
    for (const [name, definition] of Object.entries(definitions)) {
      if (definition.sensitive || !definition.calculation?.expression || !current.getChild(name))
        continue;
      try {
        const original = compileExpression(definition.calculation.expression);
        const usesMode = expressionVariables(original).some(
          (variable) => !variable.absolute && variable.path === 'mode',
        );
        if (usesMode && !validMode) continue;
        const compiled = usesMode ? bindEntryMode(original) : original;
        // Reuse exactly the evaluator's available capabilities. Entry neither
        // recognizes formula text nor maintains a second function allowlist.
        const delegate = this.#content?.calculatedFieldCapabilityDelegate;
        let unsupportedFunction = false;
        expressionVariables(compiled, (_name, capability) => {
          if (
            capability !== 'pure' &&
            capability !== 'ctx' &&
            !delegate?.capabilities.includes(capability)
          )
            unsupportedFunction = true;
        });
        if (unsupportedFunction) continue;
        const plan = analyzeCtx2ExpressionDependencies(
          this.#context,
          current.getChild(name)!,
          compiled,
          { scope: current, relativeScopeOnly: true },
        );
        // An optional declared Field can be absent from this record (for
        // example, Person names on a Company). The Entry calculation environment
        // treats this lexical absence as null. Step9 still watches Field creation;
        // unknown and sensitive inputs remain inadmissible.
        if (
          plan.diagnostics.some(
            ({ variable }) =>
              !MEMBER.test(variable) ||
              !Object.hasOwn(definitions, variable) ||
              definitions[variable]?.sensitive === true ||
              current.getChild(variable) !== null,
          ) ||
          plan.dependencies.some((path) => {
            if (usesMode && path === mode?.getPath()) return false;
            if (!path.startsWith(prefix)) return true;
            const field = path.slice(prefix.length);
            return (
              !MEMBER.test(field) ||
              definitions[field]?.sensitive === true ||
              current.getChild(field)?.getKind() !== 'field'
            );
          })
        )
          continue;
        eligible.push(name);
        if (usesMode) preparedExpressions.set(name, compiled);
      } catch {
        /* Leave unsupported formula on the existing server baseline. */
      }
    }
    return { targets: eligible, preparedExpressions };
  }

  /** Native calculation results always go to the real output Field nodes.
   * One presentation-only status acknowledgement, never another scheduler.
   */
  #syncCalculationStatus(): void {
    if (!this.isActive || !this.#calculated) return;
    try {
      const entry = this.#records.surface.nodes.state.getChild('entry')!;
      const pending = this.#calculated.isPending();
      let refresh = !pending && entry.getChild('calcsPending')?.getValue() === true;
      const errors = this.#calculated.getErrors();
      const message = errors.size
        ? [...errors.entries()]
            .map(
              ([field, error]) =>
                `Entry calculation ${field}: ${error instanceof Error ? error.message : String(error)}`,
            )
            .join('; ')
        : null;
      const set = (name: string, value: unknown): void => {
        const node = entry.getChild(name);
        if (!node) throw new Error(`Native Entry calculation status missing: ${name}`);
        if (node.getValue() !== value) node.setValue(value as CtxValue);
      };
      if (pending || message) set('saveReady', false);
      const errorNode = entry.getChild('error')!;
      if (message) {
        if (
          errorNode.getValue() === null ||
          errorNode.getValue() === this.#nativeCalculationError
        ) {
          set('error', message);
          this.#nativeCalculationError = message;
        }
        set('blocked', true);
      } else if (this.#nativeCalculationError) {
        if (errorNode.getValue() === this.#nativeCalculationError) {
          set('error', null);
          this.#nativeCalculationError = null;
          refresh = true;
        } else this.#nativeCalculationError = null;
      }
      // Settlement may not change an output value. Reuse the existing Entry
      // status authority even in that case, rather than leave Save disabled.
      if (refresh && !message) this.#content?.notifyNativeCurrentFieldChanged();
      // Publish Step10's pending truth after status reconstruction.
      set('calcsPending', pending);
    } catch (error) {
      try {
        this.#records.dispose();
      } catch {
        /* preserve the original status error */
      }
      throw error;
    }
  }

  #retireCalculations(): void {
    this.#calculated?.dispose();
    this.#calculated = null;
    this.#calculatedEditsReady = false;
    this.#calculatedOutputNodes.clear();
    this.#nativeCalculationError = null;
  }
  #mountCalculations(): void {
    if (
      !this.isActive ||
      this.#calculated ||
      this.#records.surface.nodes.data.getChild('recordReady')?.getValue() !== true
    )
      return;
    const { targets, preparedExpressions } = this.#localTargets();
    if (!targets.length) return;
    const delegate = this.#content?.calculatedFieldCapabilityDelegate;
    const current = this.#records.branch('current');
    this.#calculated = this.#records.mountCalculatedFields(targets, {
      preparedExpressions,
      onStatusChange: () => this.#syncCalculationStatus(),
      ...(delegate ? { capabilityDelegate: delegate } : {}),
    });
    // Edit admission depends on COMPLETE native calculated outputs, not on
    // unrelated normalization metadata. Actual Field policy/grants remain in
    // UiEntryContentRuntime. Create/Update persistence keep their own gates.
    this.#calculatedEditsReady =
      this.#calculatedNames.length > 0 &&
      targets.length === this.#calculatedNames.length &&
      this.#calculatedNames.every((name) => targets.includes(name));
    if (this.#calculatedEditsReady) {
      this.#calculatedOutputNodes = new Map(targets.map((name) => [name, current.getChild(name)!]));
      this.#content?.notifyNativeCurrentFieldChanged();
    }
  }

  /** A capability restriction, never a competing Field-policy derivation. */
  #safeFields(fields: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
    if (this.canEdit) return fields;
    return Object.fromEntries(
      Object.entries(fields).map(([name, raw]) => {
        const state = checkedObject(raw, 'field status');
        return [name, { ...state, editable: false }];
      }),
    );
  }
  bind(content: UiEntryContentRuntime): void {
    if (this.#disposed || this.#content)
      throw new Error('Native Entry content already bound or retired');
    this.#content = content;
  }
  get isActive(): boolean {
    return !this.#disposed && this.#records.isActive;
  }
  #requireActive(): void {
    if (!this.isActive) throw new Error('Native Entry content owner retired');
  }
  #invalidate(event: CtxChange): void {
    if (this.#disposed) return;
    const paths = event.paths?.length ? event.paths : [event.path];
    const current = this.levelPath + '.data.current';
    const original = this.levelPath + '.data.original';
    const entry = this.levelPath + '.state.entry';
    for (const path of paths) {
      if (path === current || path.startsWith(current + '.')) this.#currentCache = undefined;
      if (path === original || path.startsWith(original + '.')) this.#originalCache = undefined;
      if (path === entry || path.startsWith(entry + '.')) {
        this.#entryCache = undefined;
        this.#content?.resumeRecordInvalidation();
      }
    }
  }
  #entry(): UiEntryLevel['state']['entry'] {
    this.#requireActive();
    if (this.#entryCache === undefined) {
      const raw = snapshot(this.#records.surface.nodes.state.getChild('entry')!);
      this.#entryCache = Object.freeze(raw as UiEntryLevel['state']['entry']);
    }
    return this.#entryCache;
  }
  #record(record: 'original' | 'current'): UiEntryLevel['data']['original'] {
    this.#requireActive();
    const present = this.#records.surface.nodes.data.getChild('recordReady')?.getValue() === true;
    if (!present) return null;
    if (record === 'original')
      return (this.#originalCache ??= Object.freeze(this.#records.snapshot('original')));
    return (this.#currentCache ??= Object.freeze(this.#records.snapshot('current')));
  }
  get level(): UiEntryLevel {
    this.#requireActive();
    const records = this.#records;
    const readEntry = () => this.#entry();
    const readRecord = (record: 'original' | 'current') => this.#record(record);
    // Like native List: materialize only the projection actually requested.
    // A layout read must not scan the whole embedded tree on every status check.
    return {
      get control() {
        return snapshot(records.surface.nodes.control) as unknown as UiEntryLevel['control'];
      },
      get state() {
        const nodes = records.surface.nodes;
        return {
          embeddedErrors: snapshot(
            nodes.state.getChild('embeddedErrors')!,
          ) as UiEntryLevel['state']['embeddedErrors'],
          fields: (snapshot(nodes.state.getChild('fields')!) ??
            {}) as UiEntryLevel['state']['fields'],
          entry: readEntry(),
        };
      },
      get layout() {
        return snapshot(records.surface.nodes.layout) as UiEntryLevel['layout'];
      },
      get data() {
        const nodes = records.surface.nodes;
        return {
          original: readRecord('original'),
          current: readRecord('current'),
          references: snapshot(
            nodes.data.getChild('references')!,
          ) as UiEntryLevel['data']['references'],
          imageVariants: snapshot(
            nodes.data.getChild('imageVariants')!,
          ) as UiEntryLevel['data']['imageVariants'],
          history: snapshot(nodes.data.getChild('history')!) as UiEntryLevel['data']['history'],
          ...(nodes.data.getChild('referenceCatalogueStatus')
            ? {
                referenceCatalogueStatus: snapshot(
                  nodes.data.getChild('referenceCatalogueStatus')!,
                ) as UiEntryLevel['data']['referenceCatalogueStatus'],
              }
            : {}),
          ...(nodes.data.getChild('ownedRecords')
            ? {
                ownedRecords: snapshot(
                  nodes.data.getChild('ownedRecords')!,
                ) as UiOwnedRecordResources,
              }
            : {}),
          ...(nodes.data.getChild('collectionItemDraft')
            ? {
                collectionItemDraft: snapshot(
                  nodes.data.getChild('collectionItemDraft')!,
                ) as UiCollectionItemDraft,
              }
            : {}),
          ...(nodes.data.getChild('organizations')
            ? {
                organizations: snapshot(
                  nodes.data.getChild('organizations')!,
                ) as UiEntryLevel['data']['organizations'],
              }
            : {}),
          ...(nodes.data.getChild('relatedCollections')
            ? {
                relatedCollections: snapshot(
                  nodes.data.getChild('relatedCollections')!,
                ) as UiEntryLevel['data']['relatedCollections'],
              }
            : {}),
        };
      },
    };
  }
  subscribe(listener: (level: UiEntryLevel) => void, label: string): () => void {
    if (!this.isActive) return () => {};
    return this.#records.surface.subscribe(() => {
      if (this.isActive) listener(this.level);
    }, label);
  }

  /** Inline item Fields use the same physical constructor as Entry Fields.
   * The business owner alone decides whether editing/staging is admitted. */
  setCollectionItemDraft(
    draft: UiCollectionItemDraft | null,
    metadata?: SysBOMetadata<SysBOEntity>,
    ownedRelationshipKey?: string,
  ): void {
    if (!this.isActive) return;
    const data = this.#records.surface.nodes.data;
    const scope =
      ownedRelationshipKey === undefined
        ? data
        : data.getChild('ownedRecords')?.getChild(ownedRelationshipKey);
    if (!scope) throw new Error('Collection item scope unavailable');
    const existing = scope.getChild('collectionItemDraft');
    if (!draft) {
      existing?.delete();
      return;
    }
    if (!metadata || metadata.key !== draft.entityKey)
      throw new Error('Invalid collection item metadata');
    if (ownedRelationshipKey !== undefined) {
      const binding = this.#records.ownedCollectionBinding(
        ownedRelationshipKey,
        draft.collectionKey,
      );
      if (
        !binding ||
        binding.policy.kind !== 'children' ||
        binding.source.key !== draft.entityKey ||
        scope.getChild('status')?.getValue() !== 'ready' ||
        scope.getChild('writeAllowed')?.getValue() !== true ||
        scope.getChild('current')?.getStructuralShape() !== 'object'
      )
        throw new Error('Invalid owned collection item scope');
    }
    const { original, current, ...status } = draft;
    const fields = checkedObject(status, 'collection item status');
    const originalValues = checkedObject(original, 'collection item original');
    const currentValues = checkedObject(current, 'collection item current');
    const definitions = metadata.fieldDefinition;
    for (const [key, value] of Object.entries(currentValues)) {
      if (!definitions[key] || definitions[key]!.sensitive)
        throw new Error('Invalid collection item Field');
      Ctx2Node.validateReconciliation(value as CtxValue, definitions[key]!.collectionKey);
    }
    if (existing) {
      const old = snapshot(existing) as UiCollectionItemDraft;
      if (
        old.collectionKey !== draft.collectionKey ||
        old.entityKey !== draft.entityKey ||
        old.itemKey !== draft.itemKey ||
        !equivalentCalculatedValue(old.original, originalValues)
      )
        throw new Error('Collection item draft owner changed');
      const branch = existing.getChild('current');
      if (!branch || branch.getChildren().length !== Object.keys(currentValues).length)
        throw new Error('Collection item Field set changed');
      for (const key of Object.keys(currentValues))
        if (branch.getChild(key)?.getKind() !== 'field')
          throw new Error('Collection item Field owner changed');
    }
    this.#records.surface.publish(() => {
      if (!existing) {
        const owner = scope.addChild('collectionItemDraft').reconcile(fields);
        try {
          createCtx2EmbeddedEntryFields(
            this.#context,
            this.#records.surface.level,
            owner,
            metadata,
            {
              original: originalValues,
              current: currentValues,
            },
            ownedRelationshipKey,
          );
        } catch (error) {
          owner.delete();
          throw error;
        }
      } else {
        const branch = existing.getChild('current')!;
        for (const [key, value] of Object.entries(currentValues)) {
          const field = branch.getChild(key)!;
          if (!equivalentCalculatedValue(snapshot(field), value))
            field.reconcile(value as CtxValue, definitions[key]!.collectionKey);
        }
        // Reconcile status children only; never replace typed record branches.
        for (const child of existing.getChildren()) {
          const key = String(child.getName());
          if (key !== 'original' && key !== 'current' && !Object.hasOwn(fields, key))
            child.delete();
        }
        for (const [key, value] of Object.entries(fields)) {
          const child = existing.getChild(key) ?? existing.addChild(key);
          child.reconcile(value as CtxValue);
        }
      }
    });
  }

  /** Prepare the native physical publication before changing any Entry nodes.
   * Keep existing typed Field identities during edits and ordinary tab/view
   * publications. Only a new association/baseline replaces a record branch. */
  #prepareOwnedRecords(resources: UiOwnedRecordResources): () => void {
    const data = this.#records.surface.nodes.data;
    const plans = Object.entries(checkedObject(resources, 'owned records')).flatMap(
      ([key, value]) => {
        const binding = this.#records.ownedRecordBinding(key);
        // A formerly effective relationship can become dormant on authorization refresh.
        if (!binding) return [];
        const resource = value as UiOwnedRecordResources[string];
        if (
          !resource ||
          resource.entityKey !== binding.target.key ||
          !['ready', 'forbidden', 'unavailable'].includes(resource.status) ||
          typeof resource.writeAllowed !== 'boolean' ||
          (resource.status !== 'ready' &&
            (resource.writeAllowed ||
              resource.original !== null ||
              resource.current !== null ||
              Object.keys(resource.relatedCollections).length ||
              resource.collectionItemDraft !== undefined))
        )
          throw new Error('Invalid owned record resource');
        const { original, current, collectionItemDraft, ...details } = resource;
        const liveDraft = data
          .getChild('ownedRecords')
          ?.getChild(key)
          ?.getChild('collectionItemDraft');
        if (
          collectionItemDraft &&
          (!liveDraft ||
            !equivalentCalculatedValue(snapshot(liveDraft), collectionItemDraft) ||
            current === null ||
            !resource.writeAllowed)
        )
          throw new Error('Owned collection item must use its native editing lifecycle');
        checkedObject(details.relatedCollections, 'owned related collections');
        Ctx2Node.validateReconciliation(details as unknown as CtxValue);
        for (const record of [original, current]) {
          if (record === null) continue;
          for (const [field, fieldValue] of Object.entries(
            checkedObject(record, 'owned record Fields'),
          )) {
            const definition = binding.target.fieldDefinition[field];
            if (!definition || definition.sensitive)
              throw new Error('Invalid private record Field');
            Ctx2Node.validateReconciliation(fieldValue as CtxValue, definition.collectionKey);
          }
        }
        return [{ key, resource, binding, original, current, details, collectionItemDraft }];
      },
    );
    return () => {
      let branch = data.getChild('ownedRecords');
      if (!plans.length) {
        branch?.delete();
        return;
      }
      branch ??= data.addChild('ownedRecords').reconcile({});
      const keys = new Set(plans.map((plan) => plan.key));
      for (const child of branch.getChildren()) {
        if (!keys.has(String(child.getName()))) child.delete();
      }
      for (const {
        key,
        resource,
        binding,
        original,
        current,
        details,
        collectionItemDraft,
      } of plans) {
        let owner = branch.getChild(key);
        if (owner && equivalentCalculatedValue(snapshot(owner), resource)) continue;
        // An ordinary edit changes values in the existing native Field nodes.
        // Presence or authoritative-baseline changes are lifecycle transitions.
        const existingCurrent = owner?.getChild('current');
        const stable =
          owner &&
          owner.getChild('entityKey')?.getValue() === binding.target.key &&
          equivalentCalculatedValue(
            owner.getChild('original') && snapshot(owner.getChild('original')!),
            original,
          ) &&
          current !== null &&
          existingCurrent?.getStructuralShape() === 'object' &&
          existingCurrent.getChildren().length === Object.keys(current).length &&
          Object.keys(current).every(
            (field) => existingCurrent.getChild(field)?.getKind() === 'field',
          );
        if (collectionItemDraft && !stable)
          throw new Error('Cannot replace the owner of an active collection item');
        if (stable && owner && existingCurrent && current) {
          if (!collectionItemDraft) owner.getChild('collectionItemDraft')?.delete();
          for (const [field, fieldValue] of Object.entries(current)) {
            const node = existingCurrent.getChild(field)!;
            if (!equivalentCalculatedValue(snapshot(node), fieldValue))
              node.reconcile(
                fieldValue as CtxValue,
                binding.target.fieldDefinition[field]!.collectionKey,
              );
          }
          for (const [name, detail] of Object.entries(details))
            (owner.getChild(name) ?? owner.addChild(name)).reconcile(detail as CtxValue);
          continue;
        }
        owner?.delete();
        owner = branch.addChild(key).reconcile(details as unknown as CtxValue);
        if (original === null && current === null) {
          owner.addChild('original', null);
          owner.addChild('current', null);
          continue;
        }
        createCtx2OwnedRecordFields(
          this.#context,
          this.#records.surface.level,
          owner,
          binding.target,
          { original: original ?? {}, current: current ?? {} },
        );
        // A known absent endpoint is represented explicitly as null, never an
        // apparently populated record with an empty set of Field children.
        for (const [name, record] of [
          ['original', original],
          ['current', current],
        ] as const) {
          if (record === null) {
            owner.getChild(name)?.delete();
            owner.addChild(name, null);
          }
        }
      }
    };
  }

  set(path: string, value: unknown): void {
    if (!this.isActive) return;
    const nodes = this.#records.surface.nodes;
    if (path === 'state' || path === 'state.entry') {
      const checked = path === 'state' ? checkedObject(value, 'state') : null;
      const state = checked
        ? checkedObject(checked['entry'], 'entry state')
        : checkedObject(value, 'entry state');
      const fields = checked
        ? this.#safeFields(checkedObject(checked['fields'], 'field states'))
        : null;
      const errors = checked ? checkedObject(checked['embeddedErrors'], 'embedded errors') : null;
      this.#publishing = true;
      try {
        this.#records.surface.publish(() => {
          this.#entryCache = undefined;
          nodes.state.getChild('entry')!.reconcile(state);
          if (fields) nodes.state.getChild('fields')!.reconcile(fields);
          if (errors) nodes.state.getChild('embeddedErrors')!.reconcile(errors);
        });
      } catch (error) {
        try {
          this.#records.dispose();
        } catch {
          // Retiring an already-failed owner is best-effort; rethrow the original error.
        }
        throw error;
      } finally {
        this.#publishing = false;
      }
    } else if (path === 'state.entry.activeTab') {
      if (typeof value !== 'string' || !value.trim()) throw new Error('Invalid Entry tab');
      this.#entryCache = undefined;
      nodes.state.getChild('entry')!.getChild('activeTab')!.setValue(value);
    } else if (path === 'data.ownedRecords') {
      const publish = this.#prepareOwnedRecords(value as UiOwnedRecordResources);
      this.#publishing = true;
      try {
        this.#records.surface.publish(publish);
      } catch (error) {
        try {
          this.#records.dispose();
        } catch {
          /* retain original publication error */
        }
        throw error;
      } finally {
        this.#publishing = false;
      }
    } else if (/^data\.relatedCollections\.[A-Za-z][A-Za-z0-9]*$/.test(path)) {
      const key = path.slice('data.relatedCollections.'.length);
      const values = checkedObject(value, 'related collection');
      const node = nodes.data.getChild('relatedCollections')!;
      const collection = node.getChild(key);
      if (collection) collection.reconcile(values);
      else this.#records.surface.publish(() => node.addChild(key).reconcile(values));
    } else if (
      path === 'data.history' ||
      path === 'data.references' ||
      path === 'data.imageVariants' ||
      path === 'data.organizations' ||
      path === 'data.relatedCollections' ||
      path === 'data.referenceCatalogueStatus'
    ) {
      const checked = checkedObject(value, path);
      const name = path.slice('data.'.length);
      const node = nodes.data.getChild(name);
      if (node) node.reconcile(checked);
      else this.#records.surface.publish(() => nodes.data.addChild(name).reconcile(checked));
    } else if (/^data\.current\.[A-Za-z][A-Za-z0-9]*$/.test(path)) {
      this.#records.writeCurrent(path.slice('data.current.'.length), value);
    } else throw new Error('Unsupported native Entry business path: ' + path);
  }

  publish(state: UiEntryLevel['state'], data: UiEntryLevel['data']): void {
    if (!this.isActive) return;
    // Strict preflight before mutating any of the four owned namespaces.
    const entry = checkedObject(state.entry, 'entry state');
    const fields = this.#safeFields(checkedObject(state.fields, 'field states'));
    const errors = checkedObject(state.embeddedErrors, 'embedded errors');
    if ((data.original === null) !== (data.current === null))
      throw new Error('Native Entry original/current must share lifecycle');
    const original = data.original === null ? {} : data.original;
    const current = data.current === null ? {} : data.current;
    const changeRecords =
      data.original !== this.#originalCache || data.current !== this.#currentCache;
    const replace = changeRecords ? this.#records.prepareReplacement({ original, current }) : null;
    const references = checkedObject(data.references, 'references');
    const variants = checkedObject(data.imageVariants, 'image variants');
    const history = checkedObject(data.history, 'history');
    const catalogue =
      data.referenceCatalogueStatus === undefined
        ? null
        : checkedObject(data.referenceCatalogueStatus, 'catalogue status');
    const related =
      data.relatedCollections === undefined
        ? null
        : checkedObject(data.relatedCollections, 'related collections');
    const organizations = checkedObject(data.organizations ?? {}, 'organizations');
    const owned =
      data.original === null
        ? this.#prepareOwnedRecords({})
        : data.ownedRecords !== undefined
          ? this.#prepareOwnedRecords(data.ownedRecords)
          : null;
    const nodes = this.#records.surface.nodes;
    // A previous asynchronous Step10 result must lose ownership BEFORE a
    // reload clears/replaces its typed Field; CTX2 has no transaction rollback.
    if (changeRecords || data.original === null) this.#retireCalculations();
    this.#publishing = true;
    try {
      this.#records.surface.publish(() => {
        replace?.();
        nodes.data.getChild('recordReady')!.setValue(data.original !== null);
        if (data.original === null) nodes.data.getChild('collectionItemDraft')?.delete();
        nodes.data.getChild('references')!.reconcile(references);
        nodes.data.getChild('imageVariants')!.reconcile(variants);
        nodes.data.getChild('history')!.reconcile(history);
        if (catalogue) nodes.data.getChild('referenceCatalogueStatus')!.reconcile(catalogue);
        if (related) nodes.data.getChild('relatedCollections')!.reconcile(related);
        owned?.();
        (nodes.data.getChild('organizations') ?? nodes.data.addChild('organizations')).reconcile(
          organizations,
        );
        this.#entryCache = undefined;
        nodes.state.getChild('entry')!.reconcile(entry);
        nodes.state.getChild('fields')!.reconcile(fields);
        nodes.state.getChild('embeddedErrors')!.reconcile(errors);
        if (changeRecords) {
          this.#originalCache = undefined;
          this.#currentCache = undefined;
        }
      });
    } catch (error) {
      // A CTX2 mutation session does not roll back partially changed nodes.
      try {
        this.#records.dispose();
      } catch {
        /* retain original error */
      }
      throw error;
    } finally {
      this.#publishing = false;
    }
    // All record/status business publication has finished. Step10 observers
    // never run a second initial projection and never alter original Fields.
    if (data.original !== null) this.#mountCalculations();
  }
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#content = null;
    this.#retireCalculations();
    let failure: unknown;
    for (const stop of this.#stops.splice(0))
      try {
        stop();
      } catch (error) {
        failure ??= error;
      }
    if (failure !== undefined) throw failure;
  }
}
