/**
 * Step 15D — native CTX2 List Page / selector Popup content.
 *
 * Reuse the existing UiListContentRuntime + EntityListRuntime for ALL query,
 * selection, validation and retry policy. Only the UiSurfaceContentContext
 * boundary changes: one real CTX2 surface, live physical List fields, named
 * rows (including ordinal rebinding), and on-demand presentation snapshots.
 * No second row/query model or parallel legacy context is retained.
 * The production UIS still uses the legacy host until the coordinated cutover.
 */
import { type Ctx2Node, type CtxValue } from '@manatos/shared/context2';
import {
  FAVORED_LIST_ENTITY,
  FAVORED_LIST_VISIBILITY_ENUM,
  isCanonicalGuidFieldValue,
  resolveSysBOUIListView,
} from '@manatos/shared/modern';
import { Ctx2UiRoot } from '../../runtime/ctx2-ui-root.js';
import { Ctx2UiSurfaceRuntime } from '../../runtime/surface/ctx2-surface-runtime.js';
import { Ctx2UiEmbeddedRuntime } from '../../runtime/surface/ctx2-embedded-runtime.js';
import { createUiSemanticLayoutNode } from '../../runtime/layout/node.js';
import {
  createUiEntityInvocation,
  uiEntityRecoveryPolicy,
  uiNativeInvocationCaller,
  type UiEntityInvocationOpening,
  createUiSurfaceResult,
} from '../../runtime/surface/invocation.js';
import type { UiSurfaceContentContext } from '../../runtime/surface/content-contract.js';
import type { UiSurfaceResourcePort } from '../../runtime/surface/resource-port.js';
import type { EntityListSelectionMode } from './data/entity-list-contracts.js';
import { createListEmbeddedRegistry } from './embedded/registry.js';
import { listPlacement, type UiListEffect } from './embedded/base.js';
import { UiEmbeddedEffectDispatcher } from '../../runtime/effect-dispatcher.js';
import { UI_COMPONENT_RUNTIME_CATALOGUE } from '../../runtime/component.js';
import type {
  UiEmbeddedInteractionEvent,
  UiEmbeddedDispatchResult,
} from '../../runtime/component.js';
import {
  UiListContentRuntime,
  initializeList,
  createUiListEffectDispatcher,
  type UiListPageLevel,
  type UiListFilterPreset,
} from './ListContentRuntime.js';
import { uiListPlatformOptions, uiListSuperFilterGroups } from './ListSuperFilters.js';
import { uiListAvailableViews, uiListFilterFields, uiListResolvedColumns } from './ListMetadata.js';
import type { UiFavoredListScope } from './favored-list-store.js';
import { createUiFieldBehavior } from '../fields/registry.js';
import type { UiFieldBehavior } from '../fields/field-types.js';
import { uiEntryFieldPresentation, type UiEntryFieldPresentation } from '../entry/EntryMetadata.js';
import {
  referenceCandidateFilter,
  referenceSelectionRules,
} from '../entry/reference-selection-rules.js';
import type { MetadataLanguage, SharedFavoredListOperation } from '@manatos/shared/modern';

export interface UiListReferenceQuickPicker {
  readonly candidates: NonNullable<UiEntryFieldPresentation['relatedCandidates']>;
  choose(id: string): boolean;
}

const ID_KEY = 'id';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FORBIDDEN_KEY = new Set(['__proto__', 'constructor', 'prototype']);

/** Read only at point of use. Never turn this into a mutable CTX authority. */
function read(node: Ctx2Node): unknown {
  if (node.getKind() === 'ui-invocation') return node.snapshotValue();
  if (node.getKind() === 'ui-list-rows') return node.getChildren().map(read);
  const children = node.getChildren();
  if (children.length) {
    const value: Record<string, unknown> = Object.create(null);
    for (const child of children) value[String(child.getName())] = read(child);
    return value;
  }
  const value = node.getValue();
  return value === undefined ? undefined : structuredClone(value);
}

/** Validate the entire result BEFORE touching the physical row collection. */
function checkedRows(
  rows: readonly Record<string, unknown>[],
  entityKey: string,
  root: Ctx2UiRoot,
): readonly Readonly<Record<string, CtxValue>>[] {
  if (!Array.isArray(rows)) throw new Error('Invalid native List result');
  const result: Readonly<Record<string, CtxValue>>[] = [];
  const ids = new Set<string>();
  const metadata = root.entityMetadata(entityKey);
  if (!metadata) throw new Error('Unknown native List entity metadata');
  for (const source of rows) {
    if (
      !source ||
      typeof source !== 'object' ||
      Array.isArray(source) ||
      (Object.getPrototypeOf(source) !== Object.prototype && Object.getPrototypeOf(source) !== null)
    ) {
      throw new Error('Invalid native List row');
    }
    const properties = Object.getOwnPropertyDescriptors(source);
    const record: Record<string, CtxValue> = Object.create(null);
    for (const key of Reflect.ownKeys(properties)) {
      if (typeof key !== 'string' || FORBIDDEN_KEY.has(key))
        throw new Error('Unsafe native List field');
      if (metadata.fieldDefinition[key]?.sensitive === true) {
        throw new Error('Sensitive native List result field is not permitted');
      }
      const property = properties[key]!;
      if (!property.enumerable) continue;
      if (
        !('value' in property) ||
        typeof property.value === 'function' ||
        typeof property.value === 'symbol'
      ) {
        throw new Error('Invalid native List field value');
      }
      // Clone, both to validate nested copyability and prevent mutable API
      // payload references from becoming permanent CTX leaf authorities.
      record[key] = structuredClone(property.value) as CtxValue;
    }
    const id = record[ID_KEY];
    if (typeof id !== 'string' || !id.trim() || ids.has(id)) {
      throw new Error('Missing or duplicate native List row ID');
    }
    ids.add(id);
    result.push(record);
  }
  return result;
}

/** Write one existing structural namespace's scalar leafs; stable identities survive updates. */
function assignLeaves(parent: Ctx2Node, values: Readonly<Record<string, unknown>>): void {
  for (const [key, value] of Object.entries(values)) {
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(key) || FORBIDDEN_KEY.has(key)) {
      throw new Error('Invalid native List state field');
    }
    const node = parent.getChild(key);
    if (node) node.setValue(value as CtxValue);
    else parent.addChild(key, value as CtxValue);
  }
}

/** Name/ordinal ordering is the core's existing Ctx2Ordering, not an app-side map. */
function publishRows(
  collection: Ctx2Node,
  records: readonly Readonly<Record<string, CtxValue>>[],
): void {
  const wanted = new Set(records.map((row) => row.id as string));
  for (const child of collection.getChildren()) {
    if (!wanted.has(String(child.getName())) && !child.delete()) {
      throw new Error('Native List row is being deleted');
    }
  }
  // Populate only the ID projections. All other row fields remain physical
  // leaf nodes, and both the collection and row own-values are kept empty.
  const ids = records.map((row) => ({ id: row.id }));
  collection.populate(ids, false, undefined, ID_KEY);
  collection.setValue(undefined);
  for (const record of records) {
    const row = collection.getChild(record.id as string);
    if (!row) throw new Error('Native List row retired during publication');
    row.setValue(undefined);
    const keys = new Set(Object.keys(record));
    for (const field of row.getChildren()) {
      if (!keys.has(String(field.getName())) && !field.delete()) {
        throw new Error('Native List field is being deleted');
      }
    }
    assignLeaves(row, record);
  }
}

/** Implements exactly the pre-existing List content host; no policy copied. */
class NativeListContentHost implements UiSurfaceContentContext<UiListPageLevel> {
  readonly levelPath: string;
  readonly #surface: Ctx2UiSurfaceRuntime;
  readonly #root: Ctx2UiRoot;
  readonly #generation: number;
  readonly #entityKey: string;
  readonly #embedded: Ctx2UiEmbeddedRuntime;
  #publishing = false;
  readonly #pendingListeners = new Set<() => void>();
  // The chosen record may be absent from the source List results after filtering.
  // Retain one authorized display record per field for this List's lifetime.
  readonly #filterReferences = new Map<
    string,
    {
      entityKey: string;
      authorization: number;
      row: Readonly<Record<string, unknown>>;
    }
  >();
  constructor(
    root: Ctx2UiRoot,
    surface: Ctx2UiSurfaceRuntime,
    embedded: Ctx2UiEmbeddedRuntime,
    entityKey: string,
  ) {
    this.#root = root;
    this.#surface = surface;
    this.#embedded = embedded;
    this.#generation = root.sessionGeneration;
    this.#entityKey = entityKey;
    this.levelPath = surface.levelPath;
  }
  get isActive(): boolean {
    return this.#surface.isActive && this.#root.sessionGeneration === this.#generation;
  }
  get savingUserId(): string | null {
    const id = this.#root.context.getNode('$user.fields.id.value')?.getValue();
    return typeof id === 'string' && id ? id : null;
  }
  get level(): UiListPageLevel {
    const nodes = this.#surface.nodes;
    const filterReferences = this.#filterReferences;
    const authorization = this.#root.authorizationGeneration;
    // List content usually needs only State or Control. A Page with many
    // mounted Cell nodes must not allocate a full layout/row projection just
    // because the query runtime checks a page number or panel flag.
    return {
      get control() {
        return read(nodes.control) as UiListPageLevel['control'];
      },
      get state() {
        return read(nodes.state) as UiListPageLevel['state'];
      },
      get layout() {
        return read(nodes.layout) as UiListPageLevel['layout'];
      },
      get data() {
        const data = read(nodes.data) as UiListPageLevel['data'];
        if (!filterReferences.size) return data;
        const references = { ...data.references };
        for (const [field, { entityKey, authorization: granted, row }] of filterReferences) {
          if (authorization !== granted || data.filters[field] !== row.id) continue;
          const current = references[entityKey] ?? [];
          if (!current.some((record) => record.id === row.id))
            references[entityKey] = [...current, row];
        }
        return { ...data, references };
      },
    };
  }
  rememberFilterReference(
    field: string,
    entityKey: string,
    row?: Readonly<Record<string, unknown>>,
  ): void {
    if (row)
      this.#filterReferences.set(field, {
        entityKey,
        authorization: this.#root.authorizationGeneration,
        row,
      });
    else this.#filterReferences.delete(field);
  }
  subscribe(listener: (level: UiListPageLevel) => void, label: string): () => void {
    if (!this.isActive) return () => {};
    const emit = (): void => {
      if (this.isActive) listener(this.level);
    };
    const stop = this.#surface.subscribe(() => {
      if (!this.isActive) return;
      if (this.#publishing) this.#pendingListeners.add(emit);
      else emit();
    }, label);
    return () => {
      this.#pendingListeners.delete(emit);
      stop();
    };
  }
  set(relativePath: string, value: unknown): void {
    if (!this.isActive) return;
    if (relativePath === 'state.list') {
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('Invalid List state');
      this.#surface.publish((state) =>
        assignLeaves(state.getChild('list')!, value as Record<string, unknown>),
      );
    } else if (relativePath === 'data.listModel') {
      this.#surface.set(relativePath, value as CtxValue);
    } else if (relativePath === 'data.filters') {
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('Invalid List filters');
      const filters = this.#surface.nodes.data.getChild('filters')!;
      const next = value as Record<string, unknown>;
      for (const [field, { row }] of this.#filterReferences) {
        if (!Object.hasOwn(next, field) || row.id !== next[field])
          this.#filterReferences.delete(field);
      }
      this.#root.context.mutate('consolidated', () => {
        for (const child of filters.getChildren()) {
          const field = String(child.getName());
          if (field !== 'search' && !Object.hasOwn(next, field)) child.delete();
        }
        assignLeaves(filters, next);
      });
    } else if (/^data\.filters\.[A-Za-z][A-Za-z0-9]*$/.test(relativePath)) {
      const key = relativePath.slice('data.filters.'.length);
      const node = this.#surface.nodes.data.getChild('filters')!;
      const target = node.getChild(key);
      if (target) target.setValue(value as CtxValue);
      else node.addChild(key, value as CtxValue);
    } else {
      this.#surface.set(relativePath, value as CtxValue);
    }
  }
  publish(state: UiListPageLevel['state'], data: UiListPageLevel['data']): void {
    if (!this.isActive) return;
    let rows: readonly Readonly<Record<string, CtxValue>>[];
    try {
      rows = checkedRows(data.list, this.#entityKey, this.#root);
    } catch (error) {
      // Invalid server rows are a rejected native publication, not a partially
      // healthy List. In particular, a same-query refresh can retain invalid
      // entries in the existing query engine until explicitly reloaded.
      try {
        this.#surface.dispose();
      } catch {
        /* keep the actual input error */
      }
      throw error;
    }
    this.#publishing = true;
    try {
      this.#embedded.withCoordinatedPresentation(() =>
        this.#surface.publish((stateNode, dataNode) => {
          assignLeaves(stateNode.getChild('list')!, state.list);
          publishRows(dataNode.getChild('list')!, rows);
          dataNode.getChild('references')!.setValue(data.references as CtxValue);
          dataNode.getChild('imageVariants')!.setValue(data.imageVariants as CtxValue);
          dataNode.getChild('listModel')!.setValue(data.listModel as CtxValue);
        }),
      );
    } catch (error) {
      // A CTX2 consolidated mutation is NOT rollback-capable. A failed
      // structural publication may have committed some deletes: retire owner.
      try {
        this.#surface.dispose();
      } catch {
        /* retain original failure */
      }
      throw error;
    } finally {
      this.#publishing = false;
      const pending = [...this.#pendingListeners];
      this.#pendingListeners.clear();
      if (this.isActive)
        for (const notify of pending) {
          // CTX2 isolates listener failures. A presentation subscriber must not
          // turn an already-committed authorized List result into a query error.
          try {
            notify();
          } catch {
            /* independent renderer failure */
          }
        }
    }
  }
}

let nextNativeList = 0;
export interface Ctx2UiListOptions {
  readonly host?: 'page' | 'popup';
  readonly parent?: Ctx2UiSurfaceRuntime | null;
  readonly invocation?: UiEntityInvocationOpening;
  readonly canCreate?: () => boolean;
  readonly onCreateRequested?: () => void;
}

export type UiListFilterSelectorOpener = (
  entityKey: string,
  parentLevelPath: string,
  select: (ids: readonly string[]) => Promise<boolean>,
  invocation: UiEntityInvocationOpening,
) => void;

export class Ctx2UiListRuntime {
  readonly surface: Ctx2UiSurfaceRuntime;
  readonly content: UiListContentRuntime;
  readonly embedded: Ctx2UiEmbeddedRuntime;
  readonly #host: NativeListContentHost;
  readonly #root: Ctx2UiRoot;
  readonly #effectDispatcher: UiEmbeddedEffectDispatcher<UiListEffect>;
  readonly #eventPaths = new Map<string, string>();
  readonly #fieldBehaviors = new Map<string, UiFieldBehavior>();
  readonly #fieldEntityKey: string;
  #disposed = false;
  #favoredApplyRevision = 0;

  constructor(
    root: Ctx2UiRoot,
    entityKey: string,
    private readonly resourcePort?: UiSurfaceResourcePort,
    options: Ctx2UiListOptions = {},
  ) {
    const metadata = /^[a-z][a-z0-9-]*$/.test(entityKey) ? root.entityUIMetadata(entityKey) : null;
    if (!metadata) {
      throw new Error('Invalid native List entity key');
    }
    if (!root.entityMetadata(entityKey)) throw new Error('Unknown native List entity');
    this.#root = root;
    this.#fieldEntityKey = entityKey;
    const opening = options.invocation ?? {};
    const view = resolveSysBOUIListView(metadata, opening.presentation?.view).key;
    const selection: EntityListSelectionMode = opening.behavior?.selection ?? 'none';
    const purpose = opening.purpose ?? (selection === 'none' ? 'browse' : 'select');
    if (purpose !== (selection === 'none' ? 'browse' : 'select'))
      throw new Error('Invalid List invocation purpose');
    const host = options.host ?? 'page';
    const invocation = createUiEntityInvocation({
      ...opening,
      entityName: root.entityMetadata(entityKey)!.name,
      purpose,
      caller: uiNativeInvocationCaller(options.parent, opening.callerField),
      presentation: { showControls: true, ...opening.presentation, layout: 'list', view },
      behavior: { ...opening.behavior, selection },
    });
    const instanceId = `native-list-${++nextNativeList}`;
    let embedded: Ctx2UiEmbeddedRuntime | null = null;
    let content: UiListContentRuntime | null = null;
    const requiredStops: Array<() => void> = [];
    const surface = new Ctx2UiSurfaceRuntime(
      root,
      { host, kind: 'list', instanceId },
      (nodes) => {
        const controlInvocation = nodes.control.addChild(
          'invocation',
          undefined,
          null,
          'ui-invocation',
        );
        controlInvocation.reconcile(invocation);
        const result = nodes.control.addChild('result', undefined, null, 'ui-result');
        result.populate(createUiSurfaceResult());
        const entity = root.entityMetadata(entityKey);
        nodes.control.addChild('entityName', entity?.pluralLabel ?? entityKey);
        const initial = initializeList(
          uiListSuperFilterGroups(entityKey, root, undefined, invocation.rules.query.filter),
          view,
        );
        const list = nodes.state.addChild('list', undefined, null, 'ui-list-state');
        assignLeaves(list, {
          ...initial.state.list,
          selectionMode: selection,
          filtersDocked: root.listFiltersDocked,
        });
        const errors = nodes.state.addChild('embeddedErrors', {});
        const rows = nodes.data.addChild('list', undefined, null, 'ui-list-rows');
        rows.populate([], false, undefined, ID_KEY);
        rows.setValue(undefined);
        nodes.data.addChild('filters', undefined, null, 'ui-list-filters').addChild('search', '');
        nodes.data.addChild('references', {});
        nodes.data.addChild('imageVariants', {});
        nodes.data.addChild('listModel', initial.data.listModel);
        embedded = new Ctx2UiEmbeddedRuntime(root.context, nodes, createListEmbeddedRegistry(), {
          createNode: (kind, id, selector, field) =>
            createUiSemanticLayoutNode(kind, id, `list:${id}`, selector, {}, field),
          errorsNode: errors,
          services: new Map([[UI_COMPONENT_RUNTIME_CATALOGUE.id, () => root]]),
        });
        embedded.mountRoot(
          listPlacement('List', 'list', '[data-list-layout="List"]', entityKey, {
            showActions: host === 'popup',
            allowClear: invocation.behavior.allowClear && selection !== 'none',
          }),
        );
      },
      options.parent ?? null,
      () => {
        for (const stop of requiredStops.splice(0)) stop();
        content?.dispose();
        embedded?.dispose();
      },
      uiEntityRecoveryPolicy(invocation),
    );
    this.surface = surface;
    try {
      // These structural locations are the actual List contract. An external
      // deletion invalidates this content even though the four host namespaces
      // still exist. Exact native path watches survive child replacement and
      // are torn down with this surface, never left as global List watchers.
      for (const path of [
        '.control.invocation',
        '.state.list',
        '.data.list',
        '.data.filters',
        '.data.listModel',
      ]) {
        const canonical = surface.levelPath + path;
        requiredStops.push(
          root.context.subscribe(
            canonical,
            'deleted',
            (event) => {
              if (event.path === canonical) surface.dispose();
            },
            { includeDescendants: false, label: 'native-ui:list-required' },
          ),
        );
      }
      if (!embedded) throw new Error('Native List embedded runtime missing');
      this.embedded = embedded;
      this.embedded.attach(surface);
      this.#host = new NativeListContentHost(root, surface, this.embedded, entityKey);
      this.content = new UiListContentRuntime(this.#host, resourcePort, root, (docked) =>
        root.rememberListFiltersDocked(docked),
      );
      content = this.content;
      if (surface.recoveryPolicy === 'recoverable' && resourcePort)
        surface.registerRecoveryCapability({
          capture: (purpose) => this.content.captureRecovery(purpose),
          apply: (state, invocation) => this.content.applyRecovery(state, invocation),
          verify: (state, invocation) => this.content.verifyRecovery(state, invocation),
        });
      if (resourcePort) surface.onRecordCommitted(() => this.content.invalidateRecords());
      // Reuse the one legacy/native List effect policy table; no drift.
      this.#effectDispatcher = createUiListEffectDispatcher(
        this.content,
        host,
        selection,
        options.canCreate,
        options.onCreateRequested,
      );
      if (!surface.isActive) throw new Error('Native List surface retired during mount');
    } catch (error) {
      surface.dispose();
      throw error;
    }
  }

  get runtimeCatalogue(): import('../../runtime/ctx2-ui-root.js').UiRuntimeCatalogue {
    return this.#root;
  }
  get isActive(): boolean {
    return !this.#disposed && this.#host.isActive;
  }
  get levelPath(): string {
    return this.surface.levelPath;
  }
  get level(): UiListPageLevel {
    if (!this.isActive) throw new Error('Native List is retired');
    return this.#host.level;
  }
  subscribe(listener: (level: UiListPageLevel) => void): () => void {
    if (!this.isActive) return () => {};
    return this.content.subscribe(listener);
  }
  /** Same registered Field service used by the legacy EJS/NG List renderer. */
  fieldBehaviorForColumn(index: number): UiFieldBehavior | undefined {
    if (!this.isActive) return undefined;
    const column = uiListResolvedColumns(
      this.#fieldEntityKey,
      this.level.state.list.view,
      'EN',
      this.#root,
    )[index];
    if (!column) return undefined;
    let behavior = this.#fieldBehaviors.get(column.field);
    if (!behavior) {
      behavior = createUiFieldBehavior(this.#fieldEntityKey, column.field, this.#root);
      this.#fieldBehaviors.set(column.field, behavior);
    }
    return behavior;
  }
  refresh(): void {
    if (this.isActive) this.content.refresh();
  }
  setPage(page: number): void {
    if (this.isActive) this.content.setPage(page);
  }
  setPageSize(size: number): void {
    if (this.isActive) this.content.setPageSize(size);
  }
  setSort(field: string): void {
    if (this.isActive) this.content.setSort(field);
  }
  setView(view: string): void {
    if (this.isActive) this.content.setView(view);
  }
  setSearch(value: string): void {
    if (this.isActive) this.content.setSearch(value);
  }
  setFilter(name: string, value: string): void {
    if (this.isActive) this.content.setFilter(name, value);
  }
  setFiltersVisible(visible: boolean): void {
    if (this.isActive) this.content.setFiltersVisible(visible);
  }
  setFiltersDocked(value: boolean): void {
    if (this.isActive) this.content.setFiltersDocked(value);
  }
  setViewsOpen(value: boolean): void {
    if (this.isActive) this.content.setViewsOpen(value);
  }
  setSuperFiltersOpen(value: boolean): void {
    if (this.isActive) this.content.setSuperFiltersOpen(value);
  }
  selectRow(id: string): boolean {
    if (!this.isActive || !UUID.test(id)) return false;
    const level = this.level;
    if (
      level.state.list.loading ||
      level.state.list.selectionMode === 'none' ||
      !level.data.list.some((row) => row.id === id)
    )
      return false;
    return this.content.select(id);
  }
  deselect(id: string): void {
    if (this.isActive) this.content.deselect(id);
  }
  clearSelection(): void {
    if (this.isActive) this.content.clearSelection();
  }
  /** Route through the already-mounted semantic component, never a new UI rule switch. */
  dispatchEvent(targetPath: string, event: UiEmbeddedInteractionEvent): UiEmbeddedDispatchResult {
    if (!this.isActive)
      return { handled: false, consumed: false, preventDefault: false, effects: [] };
    const result = this.embedded.dispatchEvent(targetPath, event);
    this.#effectDispatcher.dispatch(result.effects as readonly UiListEffect[]);
    return result;
  }
  /** Framework compatibility: resolve the actual typed component, not a free-form DOM selector. */
  dispatchInteraction(
    kind: string,
    event: UiEmbeddedInteractionEvent,
    field?: string,
  ): UiEmbeddedDispatchResult {
    const empty: UiEmbeddedDispatchResult = {
      handled: false,
      consumed: false,
      preventDefault: false,
      effects: [],
    };
    if (!this.isActive) return empty;
    const key = `${kind}\u0000${field ?? ''}`;
    let path = this.#eventPaths.get(key);
    const matches = (node: Ctx2Node): boolean => {
      const metadata = node.getValue();
      return (
        metadata !== null &&
        typeof metadata === 'object' &&
        !Array.isArray(metadata) &&
        (metadata as Record<string, unknown>).kind === kind &&
        (!field || (metadata as Record<string, unknown>).field === field)
      );
    };
    if (!path || !this.#rootNodeAt(path) || !matches(this.#rootNodeAt(path)!)) {
      path = undefined;
      const pending = [this.surface.nodes.layout];
      while (pending.length) {
        const next = pending.shift()!;
        if (matches(next)) {
          path = next.getPath();
          break;
        }
        pending.push(...next.getChildren());
      }
      if (!path) return empty;
      this.#eventPaths.set(key, path);
    }
    return this.dispatchEvent(path, event);
  }
  #rootNodeAt(path: string): Ctx2Node | null {
    try {
      return this.surface.nodes.level.getNode(path);
    } catch {
      return null;
    }
  }
  dispatchAction(kind: string, action: string, field?: string): void {
    this.dispatchInteraction(kind, { type: 'action', action, ...(field ? { field } : {}) }, field);
  }
  dispatchControl(kind: string, value: string, field?: string): void {
    this.dispatchInteraction(
      kind,
      { type: 'control-input', control: 'text', value, ...(field ? { field } : {}) },
      field,
    );
  }
  browseFilterReference(field: string, open: UiListFilterSelectorOpener): void {
    const scope = this.filterReferenceScope(field);
    if (!scope || this.surface.hasChild()) return;
    const { target, filter, active } = scope;
    const value = this.level.data.filters[field];
    open(
      target,
      this.levelPath,
      async (ids) => {
        if (!active() || ids.length > 1) return false;
        const rows = this.surface.nodes.level.getChild('level')?.getChild('data')?.getChild('list');
        const row = ids[0] ? rows?.getChild(ids[0]) : undefined;
        if (ids.length && (!isCanonicalGuidFieldValue(ids[0]) || !row)) return false;
        return this.commitFilterReference(
          field,
          target,
          ids[0] ?? '',
          row ? (read(row) as Readonly<Record<string, unknown>>) : undefined,
        );
      },
      {
        purpose: 'select',
        callerField: field,
        behavior: { selection: 'single', allowClear: true, autofocus: true },
        ...(filter ? { rules: { query: { filter } } } : {}),
        initialSelection: value ? [value] : [],
      },
    );
  }
  private filterReferenceDefinition(field: string, view?: string) {
    if (!this.isActive) return;
    const definition = uiListFilterFields(
      this.#fieldEntityKey,
      'EN',
      view ?? this.level.state.list.view,
      this.#root,
    ).find((filter) => filter.field === field && filter.type === 'reference');
    if (!definition) return;
    const behavior = createUiFieldBehavior(this.#fieldEntityKey, field, this.#root);
    const target = 'targetEntityKey' in behavior ? behavior.targetEntityKey : undefined;
    if (typeof target !== 'string' || this.#root.entityCapabilitiesFor(target).read !== true)
      return;
    const rulesFrom = definition.referenceRulesFrom ?? field;
    if (rulesFrom !== field) {
      const ruleField = this.#root.entityMetadata(this.#fieldEntityKey)?.fieldDefinition[rulesFrom];
      if (ruleField?.type !== 'reference' || ruleField.sensitive) return;
      const source = createUiFieldBehavior(this.#fieldEntityKey, rulesFrom, this.#root);
      if (!('targetEntityKey' in source) || source.targetEntityKey !== target) return;
    }
    return { target, rulesFrom };
  }
  private filterReferenceScope(field: string, view?: string) {
    const definition = this.filterReferenceDefinition(field, view);
    if (!definition) return;
    const { target, rulesFrom } = definition;
    const sourceMetadata = this.#root.entityMetadata(this.#fieldEntityKey);
    const targetMetadata = this.#root.entityMetadata(target);
    if (!sourceMetadata || !targetMetadata) return;
    // A List filter has no edited source record. Resolve the relationship's target rules.
    const rules = referenceSelectionRules(
      sourceMetadata,
      rulesFrom,
      targetMetadata,
      {},
      this.#root,
    );
    const filter = referenceCandidateFilter(target, this.#root, rules.predicates);
    const authorization = this.#root.authorizationGeneration;
    const active = () => {
      if (this.#root.authorizationGeneration !== authorization) return false;
      const current = this.filterReferenceDefinition(field, view);
      return current?.target === target && current.rulesFrom === rulesFrom;
    };
    return { target, filter, active };
  }

  favoredListScope(): UiFavoredListScope | null {
    if (!this.isActive) return null;
    const userId = this.#host.savingUserId;
    if (
      !userId ||
      userId === 'anonymous' ||
      this.#root.entityUIMetadata(this.#fieldEntityKey)?.bookmarks === false ||
      this.level.control.invocation.presentation.showControls === false
    )
      return null;
    return { userId, platformId: this.#root.currentPlatformId, entityKey: this.#fieldEntityKey };
  }

  canBrowseOnlineFavoredLists(): boolean {
    const scope = this.favoredListScope();
    return (
      !!scope?.platformId &&
      this.#root.entityCapabilitiesFor(FAVORED_LIST_ENTITY).read === true &&
      this.#root.entityCapabilitiesFor(scope.entityKey).read === true
    );
  }

  favoredListVisibilityOptions() {
    const scope = this.favoredListScope();
    return scope?.platformId &&
      this.#root.entityCapabilitiesFor(FAVORED_LIST_ENTITY).create === true &&
      this.#root.entityCapabilitiesFor(scope.entityKey).read === true
      ? (this.#root.enumItems(FAVORED_LIST_VISIBILITY_ENUM) ?? [])
      : [];
  }

  favoredListPlatforms() {
    return uiListPlatformOptions(this.#root).filter(
      (option): option is typeof option & { value: string } =>
        option.available && typeof option.value === 'string',
    );
  }

  requestSharedFavoredList<T>(
    operation: SharedFavoredListOperation,
    listPlatformId?: string,
  ): Promise<T> {
    const owner = this.favoredListScope();
    if (
      !owner ||
      (!owner.platformId && listPlatformId === undefined) ||
      !this.resourcePort ||
      (listPlatformId !== undefined &&
        (operation.action !== 'list' ||
          this.#root.allowedPlatformIds?.includes(listPlatformId) !== true))
    )
      throw new Error('Shared Favored Lists are unavailable');
    const authorization = this.#root.authorizationGeneration;
    return this.resourcePort.request<T>(
      {
        kind: 'sysbo.shared-favored-lists',
        intent: { ...operation, entityKey: owner.entityKey },
        ...(listPlatformId !== undefined ? { listPlatformId } : {}),
      },
      {
        expectedUserId: owner.userId,
        shouldContinue: () => {
          const current = this.favoredListScope();
          return (
            current?.userId === owner.userId &&
            current.platformId === owner.platformId &&
            this.#root.authorizationGeneration === authorization
          );
        },
      },
    );
  }

  async applyFavoredList(preset: UiListFilterPreset): Promise<void> {
    const owner = this.favoredListScope();
    if (!owner) throw new Error('List is no longer available');
    const authorization = this.#root.authorizationGeneration;
    const revision = ++this.#favoredApplyRevision;
    const active = () => {
      const current = this.favoredListScope();
      return (
        current?.userId === owner.userId &&
        current.platformId === owner.platformId &&
        this.#favoredApplyRevision === revision &&
        this.#root.authorizationGeneration === authorization
      );
    };
    const validated = this.content.validateFilterPreset(preset);
    const views = uiListAvailableViews(owner.entityKey, 'EN', this.#root);
    const source = this.#root.entityMetadata(owner.entityKey);
    const port = this.resourcePort;
    const references = await Promise.all(
      Object.entries(validated.filters).map(async ([field, value]) => {
        if (!value || source?.fieldDefinition[field]?.type !== 'reference') return;
        const view = views.find(({ key }) =>
          uiListFilterFields(owner.entityKey, 'EN', key, this.#root).some(
            (item) => item.field === field,
          ),
        );
        const scope = view && this.filterReferenceScope(field, view.key);
        if (!port || !scope) throw new Error('Favored List reference is unavailable');
        const excludesOtherIds = `id !== ${JSON.stringify(value)}`;
        const listExceptions = scope.filter
          ? `${excludesOtherIds} || !(${scope.filter})`
          : excludesOtherIds;
        const result = await port.request<{ items: readonly Record<string, unknown>[] }>(
          {
            kind: 'sysbo.list',
            entityKey: scope.target,
            query: { page: '1', pageSize: '1', listExceptions },
          },
          { shouldContinue: () => active() && scope.active(), expectedUserId: owner.userId },
        );
        const row = result.items.find((candidate) => candidate.id === value);
        if (!row) throw new Error('Favored List reference is unavailable');
        return { field, target: scope.target, row };
      }),
    );
    if (!active()) throw new Error('List is no longer available');
    for (const reference of references) {
      if (reference)
        this.#host.rememberFilterReference(reference.field, reference.target, reference.row);
    }
    await this.content.applyFilterPreset(validated);
  }
  async loadFilterReference(
    field: string,
    language: MetadataLanguage,
  ): Promise<UiListReferenceQuickPicker | undefined> {
    const scope = this.filterReferenceScope(field);
    if (!scope || !this.resourcePort) return;
    const { target, filter, active } = scope;
    const result = await this.resourcePort.request<{ items: readonly Record<string, unknown>[] }>(
      {
        kind: 'sysbo.list',
        entityKey: target,
        query: { page: '1', pageSize: '10', ...(filter ? { listExceptions: `!(${filter})` } : {}) },
      },
      { shouldContinue: active, expectedUserId: this.#host.savingUserId ?? undefined },
    );
    if (!active()) return;
    const candidates =
      uiEntryFieldPresentation(
        this.#fieldEntityKey,
        field,
        null,
        language,
        undefined,
        undefined,
        { [target]: result.items },
        undefined,
        undefined,
        undefined,
        undefined,
        this.#root,
        false,
        true,
      )?.relatedCandidates ?? [];
    return {
      candidates,
      choose: (id) => {
        if (!active() || !candidates.some((candidate) => candidate.id === id)) return false;
        return this.commitFilterReference(
          field,
          target,
          id,
          result.items.find((row) => row.id === id),
        );
      },
    };
  }
  private commitFilterReference(
    field: string,
    target: string,
    value: string,
    row?: Readonly<Record<string, unknown>>,
  ): boolean {
    this.#host.rememberFilterReference(field, target, row);
    return this.dispatchInteraction(
      'list-filter-field',
      {
        type: 'control-input',
        control: 'select',
        field,
        value,
      },
      field,
    ).handled;
  }
  requestCreate(): void {
    if (this.isActive) this.#effectDispatcher.dispatch([{ type: 'request-create' }]);
  }
  dispose(): void {
    if (this.#disposed) return;
    this.surface.assertCloseAllowed();
    this.#disposed = true;
    this.surface.dispose();
  }
}
