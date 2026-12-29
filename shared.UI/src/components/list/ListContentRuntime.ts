import {
  uiEntityRecoveryInvocation,
  uiInvocationEntityKey,
} from '../../runtime/surface/invocation.js';
/** Shared List query/paging/filter/effect implementation, reused directly by
 * CTX2 and by the original legacy Page. No CTX owner is created here. */
import {
  allSysBOMetadata,
  equivalentCalculatedValue,
  compileExpression,
  evaluateExpressionScoped,
  recordEvalEnvironment,
  standardListRefreshViewVisible,
  type CompiledExpression,
  type FavoredListFilterPreset,
} from '@manatos/shared/modern';
import {
  uiListAllowsAddAction,
  uiListAvailableViews,
  uiListResolvedColumns,
  uiListFilterFields,
  uiListFilterValueAllowed,
  uiListSupersededFilterFields,
} from './ListMetadata.js';
import { EntityListRuntime } from './data/entity-list-runtime.js';
import { entityListQueryParams } from './data/entity-list-query.js';
import type {
  EntityListPage,
  EntityListDescriptor,
  EntityListQuery,
  EntityListSnapshot,
  EntityListSelectionMode,
} from './data/entity-list-contracts.js';
import {
  UiSurfaceResourceFailure,
  type UiRelatedRecords,
  type UiSurfaceResourcePort,
} from '../../runtime/surface/resource-port.js';
import type { UiSurfaceContentContext } from '../../runtime/surface/content-contract.js';
import { assertUiRecoveryInvocation } from '../../runtime/surface/recovery.js';
import type {
  UiRecoveryRecord,
  UiSurfaceRecoveryCapture,
  UiSurfaceRecoveryCapturePurpose,
} from '../../runtime/surface/recovery.js';
import type { UiEntityInvocation } from '../../runtime/surface/invocation.js';
import { UiEmbeddedEffectDispatcher } from '../../runtime/effect-dispatcher.js';
import type { UiListEffect } from './embedded/base.js';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';
import {
  uiListSuperFilterExceptions,
  toggleUiListSuperFilter,
  captureUiListSuperFilterSelections,
  restoreUiListSuperFilterSelections,
  uiListSuperFilterGroups,
  type UiListSuperFilterGroup,
} from './ListSuperFilters.js';

export type UiListFilterPreset = FavoredListFilterPreset;

export interface UiListPageLevel {
  readonly control: {
    readonly host: 'page' | 'popup';
    readonly kind: 'list';
    readonly entityName: string;
    readonly instanceId: string;
    readonly invocation: UiEntityInvocation;
  };
  readonly state: {
    readonly embeddedErrors: Record<string, string>;
    readonly list: {
      superFilters?: readonly UiListSuperFilterGroup[];
      filtersVisible: boolean;
      filtersDocked: boolean;
      superFiltersOpen?: boolean;
      viewsOpen: boolean;
      view: string;
      page: number;
      pageSize: number;
      pageSizeOptions: readonly number[];
      total: number;
      totalPages: number;
      sort: string;
      direction: 'asc' | 'desc';
      loading: boolean;
      /** True only after a successful server response; never infer it from zero rows. */
      loadSucceeded: boolean;
      error: string | null;
      selectionMode: 'none' | 'single' | 'multiple';
      referencesError: string | null;
      referencesLoading: boolean;
    };
  };
  readonly layout: Record<string, unknown>;
  readonly data: {
    readonly list: Record<string, unknown>[];
    readonly filters: Record<string, string>;
    readonly references: UiRelatedRecords;
    readonly imageVariants: Readonly<Record<string, unknown>>;
    /** EJS0 List semantics; visible records retain their existing #data.list paths. */
    readonly listModel: {
      readonly definition: EntityListDescriptor | null;
      readonly query: EntityListQuery | null;
      readonly selectedIds: readonly string[];
      readonly paging: EntityListPage<Record<string, unknown>>['paging'];
      readonly pageSizeOptions: readonly number[];
    };
  };
}

/** List contributes only state/data. Every embedded component constructs its own layout. */
export function initializeList(
  superFilters: readonly UiListSuperFilterGroup[] = [],
  view = 'main',
): Pick<UiListPageLevel, 'state' | 'data'> {
  return {
    state: {
      list: {
        superFilters,
        filtersVisible: false,
        filtersDocked: false,
        superFiltersOpen: false,
        viewsOpen: false,
        view,
        page: 1,
        pageSize: 10,
        pageSizeOptions: [2, 5, 10, 20, 50, 100],
        total: 0,
        totalPages: 0,
        sort: '',
        direction: 'asc',
        loading: false,
        loadSucceeded: false,
        error: null,
        selectionMode: 'none',
        referencesError: null,
        referencesLoading: false,
      },
      embeddedErrors: {},
    },
    data: {
      list: [],
      filters: { search: '' },
      references: {},
      imageVariants: {},
      listModel: {
        definition: null,
        query: null,
        selectedIds: [],
        paging: { total: 0, page: 1, pageSize: 10, totalPages: 0 },
        pageSizeOptions: [2, 5, 10, 20, 50, 100],
      },
    },
  };
}

/** EJS0 invocation exclusions disable selection, not visibility. An existing
 * selection is exempt, as in the original selector contract. */
export function uiListRowExcluded(level: UiListPageLevel, id: string): boolean {
  const invocation = level.control.invocation;
  return (
    invocation.rules.query.exclude?.includes(id) === true &&
    !invocation.initialSelection.includes(id)
  );
}

/** A host can mount after the initial query has already settled. */
export function uiListOpeningSettled(level: UiListPageLevel): boolean {
  const { loading, loadSucceeded, error } = level.state.list;
  return !loading && (loadSucceeded || error !== null);
}

/** Only an explicitly clearable, successfully loaded selector may submit an empty selection. */
export function uiListClearAllowed(level: UiListPageLevel): boolean {
  const { selectionMode, loading, error, loadSucceeded } = level.state.list;
  const invocation = level.control.invocation;
  return (
    invocation.purpose === 'select' &&
    invocation.behavior.allowClear &&
    selectionMode !== 'none' &&
    !loading &&
    !error &&
    loadSucceeded
  );
}

/** A confirmation uses the existing List session selection, not another host-owned set.
 * Single-record selectors retain their visible-row check; multiple selections
 * may span pages. The caller still authorizes the submitted IDs. */
export function uiListConfirmableSelection(level: UiListPageLevel): readonly string[] | null {
  const { selectionMode, loading, error, loadSucceeded } = level.state.list;
  const ids = level.data.listModel.selectedIds;
  if (
    selectionMode === 'none' ||
    loading ||
    error ||
    !loadSucceeded ||
    !ids.length ||
    ids.some((id) => uiListRowExcluded(level, id))
  )
    return null;
  if (
    selectionMode === 'single' &&
    (ids.length !== 1 || !level.data.list.some((row) => row.id === ids[0]))
  )
    return null;
  return [...ids];
}

/** Host-independent List behavior. The host already owns/publishes the canonical Surface.
 * This component owns only querying, state changes, and cancellation; no #level lifecycle.
 */
export class UiListContentRuntime {
  private rememberUserPageSize = false;
  private readonly queryRuntime: EntityListRuntime<Record<string, unknown>> | null;
  private requestVersion = 0;
  private disposed = false;
  private initialSelectionPending = false;
  private readonly baseListExceptions: CompiledExpression | undefined;

  allowsAddAction(): boolean {
    return uiListAllowsAddAction(this.level, this.runtime);
  }

  constructor(
    private readonly host: UiSurfaceContentContext<UiListPageLevel>,
    private readonly resourcePort?: UiSurfaceResourcePort,
    private readonly runtime?: UiRuntimeCatalogue,
    private readonly rememberFiltersDocked?: (docked: boolean) => void,
  ) {
    const invocation = host.level.control.invocation;
    const entityKey = uiInvocationEntityKey(invocation.entityName);
    if (!entityKey) throw new Error('Unknown List invocation entity');
    const selectionMode = invocation.behavior.selection;
    const filter = invocation.rules.query.filter;
    // Derive the existing true-to-exclude API query from the invocation's
    // positive applicability predicate. Never store another caller rule.
    this.baseListExceptions = filter ? compileExpression(`!(${filter})`) : undefined;
    const view = invocation.presentation.view;
    const columns = uiListResolvedColumns(entityKey, view, 'EN', runtime);
    const entity = runtime
      ? runtime.entityMetadata(entityKey)
      : (
          allSysBOMetadata as unknown as Readonly<
            Record<
              string,
              {
                primaryField: string;
                entry?: { name?: { field?: string; expression?: string } };
                fieldDefinition: Readonly<Record<string, unknown>>;
              }
            >
          >
        )[entityKey];
    const source = resourcePort;
    let initialRequest = true;

    this.queryRuntime = source
      ? new EntityListRuntime({
          entityKey,
          idField: 'id',
          viewKey: view,
          columns: columns.map((column) => ({
            field: column.field,
            label: column.caption,
            sortable: column.sortable,
          })),
          selectionMode,
          initialQuery: {
            page: 1,
            pageSize: 10,
            direction: 'asc',
            filters: {},
            listExceptions: uiListSuperFilterExceptions(
              this.level.state.list.superFilters ?? [],
              this.baseListExceptions,
            ),
            searchField:
              entity?.entry?.name &&
              'field' in entity.entry.name &&
              entity.entry.name.field &&
              Object.hasOwn(entity.fieldDefinition, entity.entry.name.field)
                ? entity.entry.name.field
                : entity?.primaryField,
          },
          dataSource: {
            load: async (query) => {
              const params = Object.fromEntries(entityListQueryParams(query).entries());
              if (initialRequest) {
                params['preferSavedPageSize'] = 'true';
                initialRequest = false;
              }
              if (this.rememberUserPageSize) {
                params['rememberPageSize'] = 'true';
                this.rememberUserPageSize = false;
              }
              const version = this.requestVersion;
              return source.request<EntityListPage<Record<string, unknown>>>(
                { kind: 'sysbo.list', entityKey, query: params },
                {
                  shouldContinue: () =>
                    !this.disposed &&
                    version === this.requestVersion &&
                    this.queryRuntime?.snapshot.query === query,
                  expectedUserId: this.host.savingUserId ?? undefined,
                },
              );
            },
          },
        })
      : null;
    if (this.queryRuntime) {
      for (const id of invocation.initialSelection) this.queryRuntime.select(id);
      this.initialSelectionPending = this.queryRuntime.snapshot.selectedIds.length > 0;
      this.publishModel(this.queryRuntime.snapshot);
      void this.loadQuery();
    }
  }
  get levelPath(): string {
    return this.host.levelPath;
  }
  get level(): UiListPageLevel {
    return this.host.level;
  }
  subscribe(listener: (level: UiListPageLevel) => void): () => void {
    return this.host.subscribe(listener, `${this.level.control.instanceId}:list-view`);
  }
  /** One atomic state update keeps floating List panels mutually exclusive. */
  setFiltersVisible(value: boolean): void {
    this.publishListState({
      filtersVisible: value,
      ...(value ? { viewsOpen: false, superFiltersOpen: false } : {}),
    });
  }
  setViewsOpen(value: boolean): void {
    this.publishListState({
      viewsOpen: value,
      ...(value ? { filtersVisible: false, superFiltersOpen: false } : {}),
    });
  }
  setSuperFiltersOpen(value: boolean): void {
    this.publishListState({
      superFiltersOpen: value,
      ...(value
        ? {
            viewsOpen: false,
            ...(!this.level.state.list.filtersDocked ? { filtersVisible: false } : {}),
          }
        : {}),
    });
  }
  setFiltersDocked(value: boolean): void {
    this.rememberFiltersDocked?.(value);
    this.publishListState({
      filtersDocked: value,
      filtersVisible: true,
      viewsOpen: false,
      superFiltersOpen: false,
    });
  }
  /** One request owns the entire query result. Never publish stale rows or paging. */
  private async loadQuery(
    change?: (runtime: EntityListRuntime<Record<string, unknown>>) => Promise<unknown>,
    sameQueryRefresh = false,
    superFilters?: readonly UiListSuperFilterGroup[],
  ): Promise<void> {
    const runtime = this.queryRuntime;
    if (!runtime || this.disposed) return;
    const request = ++this.requestVersion;
    // Retain the previous authorized result only when reloading the identical query.
    // A changed query always clears obsolete rows before publishing its loading state.
    const pending = change ? change(runtime) : runtime.load({ preserveResults: sameQueryRefresh });
    const starting = runtime.snapshot;
    this.publishResourceSnapshot(starting, true, null, false, !sameQueryRefresh, superFilters);
    try {
      await pending;
      if (this.disposed || request !== this.requestVersion) return;
      if (this.initialSelectionPending) {
        await this.validateInitialSelection(runtime, request);
        if (this.disposed || request !== this.requestVersion) return;
        this.initialSelectionPending = false;
      }
      // Selection identity belongs to the List session, not the current page.
      // Actual selection actions still require the row to be visible, while
      // reference commits are revalidated through the API eligibility boundary.
      this.publishResourceSnapshot(runtime.snapshot, false, null, true);
    } catch (error) {
      if (this.disposed || request !== this.requestVersion) return;
      const expired = error instanceof UiSurfaceResourceFailure && error.recoverableSessionExpiry;
      const authorizationFailed =
        error instanceof UiSurfaceResourceFailure &&
        (error.status === 403 || (error.status === 401 && !expired));
      if ((!sameQueryRefresh && !expired) || authorizationFailed) runtime.clearResults();
      // Confirmed session expiry suspends results; an actual denial invalidates selection.
      if (authorizationFailed) runtime.clearSelection();
      this.publishResourceSnapshot(
        runtime.snapshot,
        false,
        error instanceof Error ? error.message : 'Unable to load records.',
      );
    }
  }

  /** Initial IDs are provisional until the authorized applicability query has
   * admitted them. A visible first-page row already proves applicability;
   * resolve only the remaining IDs, without changing the displayed query or
   * requiring them to be on the current page. */
  private async validateInitialSelection(
    runtime: EntityListRuntime<Record<string, unknown>>,
    request: number,
  ): Promise<void> {
    const snapshot = runtime.snapshot;
    const visible = new Set(snapshot.entries.map((row) => row.id));
    const missing = snapshot.selectedIds.filter((id) => !visible.has(id));
    if (!missing.length) return;
    const port = this.resourcePort;
    if (!port) throw new Error('Unable to validate initial selection.');
    const active = () => !this.disposed && request === this.requestVersion;
    const accepted = new Set<string>();
    // Keep each predicate bounded, even with large multiple selections.
    for (let offset = 0; offset < missing.length; offset += 20) {
      const batch = missing.slice(offset, offset + 20);
      const membership = `!(id IN ${JSON.stringify(batch)})`;
      const scope = snapshot.query.listExceptions?.source;
      const listExceptions = scope ? `(${scope}) || ${membership}` : membership;
      let page = 1;
      let totalPages = 1;
      do {
        const result = await port.request<EntityListPage<Record<string, unknown>>>(
          {
            kind: 'sysbo.list',
            entityKey: snapshot.definition.entityKey,
            query: {
              page: String(page),
              pageSize: '100',
              sort: 'id',
              direction: 'asc',
              listExceptions,
            },
          },
          { shouldContinue: active, expectedUserId: this.host.savingUserId ?? undefined },
        );
        if (!active()) return;
        if (
          !Array.isArray(result.items) ||
          result.paging.page !== page ||
          !Number.isSafeInteger(result.paging.totalPages) ||
          result.paging.totalPages < 0 ||
          result.paging.totalPages > batch.length
        )
          throw new Error('Invalid initial selection result.');
        for (const row of result.items) {
          if (typeof row.id === 'string' && batch.includes(row.id)) accepted.add(row.id);
        }
        totalPages = result.paging.totalPages;
        page++;
      } while (page <= totalPages);
    }
    if (active()) {
      for (const id of missing) if (!accepted.has(id)) runtime.deselect(id);
    }
  }

  /** Invalidation supersedes even an in-flight query; the query, view and
   * selection remain owned by the existing List engine. */
  invalidateRecords(): void {
    if (!this.disposed) void this.loadQuery(undefined, true);
  }

  /** Refresh in place with the current query; the mounted CTX/list session is retained. */
  refresh(): void {
    if (!this.disposed && !this.level.state.list.loading) void this.loadQuery(undefined, true);
  }

  private publishResourceSnapshot(
    snapshot: EntityListSnapshot<Record<string, unknown>>,
    loading: boolean,
    error: string | null,
    succeeded = false,
    hideRows = false,
    superFilters?: readonly UiListSuperFilterGroup[],
  ): void {
    const state = {
      ...this.level.state,
      list: {
        ...this.level.state.list,
        ...(superFilters ? { superFilters } : {}),
        loading,
        loadSucceeded: succeeded,
        // An empty successful result must not reopen a previously portaled View menu.
        viewsOpen:
          succeeded && snapshot.paging.total === 0 ? false : this.level.state.list.viewsOpen,
        error,
        referencesError: null,
        referencesLoading: false,
        page: snapshot.paging.page,
        pageSize: snapshot.paging.pageSize,
        pageSizeOptions: snapshot.pageSizeOptions,
        total: snapshot.paging.total,
        totalPages: snapshot.paging.totalPages,
        sort: snapshot.query.sort ?? '',
        direction: snapshot.query.direction,
      },
    };
    const data = {
      ...this.level.data,
      list: hideRows ? [] : [...snapshot.entries],
      references: snapshot.references,
      imageVariants: snapshot.imageVariants,
      listModel: {
        definition: snapshot.definition,
        query: snapshot.query,
        selectedIds: snapshot.selectedIds,
        paging: snapshot.paging,
        pageSizeOptions: snapshot.pageSizeOptions,
      },
    };
    this.host.publish(state, data);
  }

  /** Project the existing EntityListRuntime snapshot; do not create a second List engine. */
  private publishModel(snapshot: EntityListSnapshot<Record<string, unknown>>): void {
    this.host.set('data.listModel', {
      definition: snapshot.definition,
      query: snapshot.query,
      selectedIds: snapshot.selectedIds,
      paging: snapshot.paging,
      pageSizeOptions: snapshot.pageSizeOptions,
    });
  }

  /** Selection is content state, shared by Page and future Popup hosts. */
  select(id: string): boolean {
    if (this.disposed || !this.queryRuntime || !id) return false;
    const level = this.level;
    if (
      level.state.list.loading ||
      level.state.list.selectionMode === 'none' ||
      uiListRowExcluded(level, id) ||
      !level.data.list.some((row) => row.id === id)
    )
      return false;
    if (
      level.state.list.selectionMode === 'multiple' &&
      this.queryRuntime.snapshot.selectedIds.includes(id)
    )
      this.queryRuntime.deselect(id);
    else this.queryRuntime.select(id);
    this.publishModel(this.queryRuntime.snapshot);
    return true;
  }
  deselect(id: string): void {
    if (!this.queryRuntime) return;
    this.queryRuntime.deselect(id);
    this.publishModel(this.queryRuntime.snapshot);
  }
  clearSelection(): void {
    if (!this.queryRuntime) return;
    this.queryRuntime.clearSelection();
    this.publishModel(this.queryRuntime.snapshot);
  }

  private validateColumnFilters(filters: unknown): Record<string, string> {
    const entityKey = uiInvocationEntityKey(this.level.control.invocation.entityName);
    if (
      !entityKey ||
      !filters ||
      typeof filters !== 'object' ||
      Array.isArray(filters) ||
      filters instanceof Blob
    )
      throw new Error('Invalid List filters');
    const definitions = uiListAvailableViews(entityKey, 'EN', this.runtime).flatMap((view) =>
      uiListFilterFields(entityKey, 'EN', view.key, this.runtime),
    );
    const result: [string, string][] = [];
    for (const [field, value] of Object.entries(filters)) {
      if (
        !uiListFilterValueAllowed(
          definitions.find((item) => item.field === field),
          value,
        )
      )
        throw new Error('List filter is unavailable');
      result.push([field, value]);
    }
    return Object.fromEntries(result);
  }

  private restoreSuperFilters(
    selections: unknown,
    preserveLocked = false,
  ): readonly UiListSuperFilterGroup[] {
    const invocation = this.level.control.invocation;
    const entityKey = uiInvocationEntityKey(invocation.entityName)!;
    const defaults = uiListSuperFilterGroups(
      entityKey,
      this.runtime,
      undefined,
      invocation.rules.query.filter,
    );
    return restoreUiListSuperFilterSelections(
      defaults,
      selections as UiListFilterPreset['superFilters'],
      preserveLocked,
    );
  }

  captureFilterPreset(): UiListFilterPreset {
    const filters = Object.entries(this.level.data.filters).filter(
      ([field, value]) => field !== 'search' && value !== '',
    );
    return {
      filters: this.validateColumnFilters(Object.fromEntries(filters)),
      superFilters: captureUiListSuperFilterSelections(this.level.state.list.superFilters ?? []),
    };
  }

  validateFilterPreset(preset: UiListFilterPreset) {
    return {
      filters: this.validateColumnFilters(preset.filters),
      groups: this.restoreSuperFilters(preset.superFilters, true),
    };
  }

  async applyFilterPreset({
    filters,
    groups,
  }: ReturnType<UiListContentRuntime['validateFilterPreset']>): Promise<void> {
    if (this.disposed || !this.queryRuntime) throw new Error('List is no longer available');
    const search = this.level.data.filters['search'] ?? '';
    this.host.set('data.filters', { ...filters, search });
    this.queryRuntime.clearSelection();
    await this.loadQuery(
      (engine) =>
        engine.setQuery({
          page: 1,
          filters,
          listExceptions: uiListSuperFilterExceptions(groups, this.baseListExceptions),
        }),
      false,
      groups,
    );
  }

  /** List recovery owns intent, not the previous authorized rows or totals. */
  private recoveryState(): UiRecoveryRecord {
    const {
      control,
      state: { list },
      data,
    } = this.level;
    const query = this.queryRuntime?.snapshot.query;
    if (!query) throw new Error('List recovery query is unavailable');
    const entityKey = uiInvocationEntityKey(control.invocation.entityName);
    const metadata =
      entityKey &&
      (this.runtime
        ? this.runtime.entityMetadata(entityKey)
        : allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata]);
    if (
      !metadata ||
      Object.keys(data.filters).some(
        (field) =>
          field !== 'search' &&
          (!metadata.fieldDefinition[field] || metadata.fieldDefinition[field]!.sensitive),
      )
    )
      throw new Error('List recovery filter is unavailable');
    return {
      view: list.view,
      // An in-flight query may still show the preceding result's paging.
      page: query.page,
      pageSize: query.pageSize,
      sort: query.sort ?? '',
      direction: query.direction,
      filters: { ...data.filters },
      superFilters: captureUiListSuperFilterSelections(list.superFilters ?? []),
      selectedIds: [...data.listModel.selectedIds],
      filtersVisible: list.filtersVisible,
      filtersDocked: list.filtersDocked,
      // A transient View chooser is not an independent business Surface.
    };
  }
  captureRecovery(purpose: UiSurfaceRecoveryCapturePurpose = 'outage'): UiSurfaceRecoveryCapture {
    if (this.disposed || !this.queryRuntime || this.initialSelectionPending)
      return { status: 'blocked', reason: 'not-ready' };
    const {
      control,
      state: { list },
    } = this.level;
    if (purpose === 'replay' && (list.loading || !list.loadSucceeded))
      return { status: 'blocked', reason: 'not-ready' };
    try {
      return {
        status: 'captured',
        snapshot: {
          invocation: uiEntityRecoveryInvocation(control.invocation, control.host),
          state: this.recoveryState(),
          hasChanges: false,
        },
      };
    } catch {
      return { status: 'blocked', reason: 'incomplete-state' };
    }
  }
  async applyRecovery(state: UiRecoveryRecord, invocation: UiRecoveryRecord): Promise<void> {
    const runtime = this.queryRuntime;
    if (
      this.disposed ||
      !runtime ||
      this.level.state.list.loading ||
      !this.level.state.list.loadSucceeded
    )
      throw new Error('List recovery requires a fresh initialized List');
    const {
      control,
      state: { list },
    } = this.level;
    const entity = uiInvocationEntityKey(control.invocation.entityName)!;
    assertUiRecoveryInvocation(
      uiEntityRecoveryInvocation(control.invocation, control.host),
      invocation,
    );
    const {
      view,
      page,
      pageSize,
      sort,
      direction,
      filters,
      selectedIds,
      superFilters,
      filtersVisible,
      filtersDocked,
    } = this.currentRecoveryFilters(state);
    if (
      typeof view !== 'string' ||
      !uiListAvailableViews(entity, 'EN', this.runtime).some((item) => item.key === view) ||
      typeof page !== 'number' ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      typeof pageSize !== 'number' ||
      !list.pageSizeOptions.includes(pageSize) ||
      typeof sort !== 'string' ||
      (direction !== 'asc' && direction !== 'desc') ||
      typeof filtersVisible !== 'boolean' ||
      typeof filtersDocked !== 'boolean' ||
      !filters ||
      Array.isArray(filters) ||
      typeof filters !== 'object' ||
      filters instanceof Blob ||
      !Array.isArray(selectedIds) ||
      selectedIds.some(
        (id) => typeof id !== 'string' || !id || uiListRowExcluded(this.level, id),
      ) ||
      new Set(selectedIds).size !== selectedIds.length ||
      (list.selectionMode === 'none' && selectedIds.length > 0) ||
      (list.selectionMode === 'single' && selectedIds.length > 1)
    )
      throw new Error('Invalid List recovery intent');
    // Sort and filters may survive a view change; admit against the complete
    // set of currently authorized List views, not just the visible columns.
    const views = uiListAvailableViews(entity, 'EN', this.runtime);
    if (
      sort &&
      !views.some((item) =>
        uiListResolvedColumns(entity, item.key, 'EN', this.runtime).some(
          (column) => column.field === sort && column.sortable,
        ),
      )
    )
      throw new Error('List recovery sort is unavailable');
    const { search, ...columnFilters } = filters as Record<string, unknown>;
    if (search !== undefined && typeof search !== 'string') throw new Error('Invalid List search');
    const validatedFilters = this.validateColumnFilters(columnFilters);
    const groups = this.restoreSuperFilters(superFilters);
    this.setView(view);
    this.host.set('data.filters', {
      ...validatedFilters,
      ...(search !== undefined ? { search } : {}),
    });
    runtime.clearSelection();
    for (const id of selectedIds) runtime.select(id as string);
    // Use the existing cross-page eligibility check, also used for opening selections.
    this.initialSelectionPending = selectedIds.length > 0;
    // Install the exact captured panel state in one publication. The normal
    // docking action opens the panel, which would otherwise create and close
    // a transient menu during replay and reenter its renderer callbacks.
    this.publishListState({ filtersDocked, filtersVisible, viewsOpen: false });
    await this.loadQuery(
      (engine) =>
        engine.setQuery({
          page,
          pageSize,
          sort: sort || undefined,
          direction,
          search,
          filters: validatedFilters,
          listExceptions: uiListSuperFilterExceptions(groups, this.baseListExceptions),
        }),
      false,
      groups,
    );
  }
  verifyRecovery(state: UiRecoveryRecord, invocation?: UiRecoveryRecord): boolean {
    if (invocation && !this.disposed) {
      const { control } = this.level;
      assertUiRecoveryInvocation(
        uiEntityRecoveryInvocation(control.invocation, control.host),
        invocation,
      );
    }
    if (
      this.disposed ||
      this.initialSelectionPending ||
      !this.level.state.list.loadSucceeded ||
      this.level.state.list.loading
    )
      return false;
    const expected = this.currentRecoveryFilters(state);
    return equivalentCalculatedValue(this.recoveryState(), {
      ...expected,
      superFilters: captureUiListSuperFilterSelections(
        this.restoreSuperFilters(expected.superFilters),
      ),
    });
  }

  /** Older Lists can contain an ordinary enum filter now owned by Super-filters. */
  private currentRecoveryFilters(state: UiRecoveryRecord): UiRecoveryRecord {
    const filters = state.filters;
    if (
      !filters ||
      typeof filters !== 'object' ||
      Array.isArray(filters) ||
      filters instanceof Blob
    )
      return state;
    const entityKey = uiInvocationEntityKey(this.level.control.invocation.entityName);
    if (!entityKey) return state;
    const superseded = uiListSupersededFilterFields(entityKey, this.runtime);
    return {
      ...state,
      filters: Object.fromEntries(
        Object.entries(filters).filter(
          ([field, value]) =>
            !superseded.has(field) || typeof value !== 'string' || value.length > 512,
        ),
      ),
    };
  }

  private publishListState(change: Partial<UiListPageLevel['state']['list']>): void {
    if (this.disposed) return;
    this.host.set('state.list', { ...this.level.state.list, ...change });
  }
  setPage(page: number): void {
    if (
      Number.isSafeInteger(page) &&
      page > 0 &&
      page <= Math.max(1, this.level.state.list.totalPages)
    )
      void this.loadQuery((engine) => engine.setPage(page, true));
  }
  setPageSize(size: number): void {
    if (this.level.state.list.pageSizeOptions.includes(size)) {
      this.rememberUserPageSize = true;
      void this.loadQuery((engine) => engine.setQuery({ page: 1, pageSize: size }, true));
    }
  }
  setSort(field: string): void {
    const entity = String(uiInvocationEntityKey(this.level.control.invocation.entityName));
    const columns = uiListResolvedColumns(entity, this.level.state.list.view, 'EN', this.runtime);
    if (!columns.some((column) => column.field === field && column.sortable)) return;
    const previous = this.level.state.list;
    const direction = previous.sort === field && previous.direction === 'asc' ? 'desc' : 'asc';
    void this.loadQuery((engine) => engine.setSort(field, direction, true));
  }
  setView(key: string): void {
    const entityKey = String(uiInvocationEntityKey(this.level.control.invocation.entityName) ?? '');
    if (!uiListAvailableViews(entityKey, 'EN', this.runtime).some((view) => view.key === key))
      return;
    if (this.level.state.list.view !== key) {
      // Component-owned reconciliations observe this one canonical state change.
      this.host.set('state.list.view', key);
      const columns = uiListResolvedColumns(entityKey, key, 'EN', this.runtime);
      if (this.queryRuntime) {
        void this.queryRuntime.setView(
          key,
          columns.map((column) => ({
            field: column.field,
            label: column.caption,
            sortable: column.sortable,
            filterable: column.filterable,
          })),
        );
        this.publishModel(this.queryRuntime.snapshot);
      }
    }
    this.setViewsOpen(false);
  }
  setSearch(value: string): void {
    if (this.level.data.filters.search !== value) {
      this.host.set('data.filters.search', value);
      if (this.queryRuntime) void this.loadQuery((engine) => engine.setSearch(value, true));
    }
  }
  toggleSuperFilter(groupId: string, index: number): void {
    if (this.disposed || !this.queryRuntime) return;
    const groups = toggleUiListSuperFilter(
      this.level.state.list.superFilters ?? [],
      groupId,
      index,
    );
    if (!groups) return;
    const listExceptions = uiListSuperFilterExceptions(groups, this.baseListExceptions);
    this.queryRuntime.clearSelection();
    void this.loadQuery((engine) => engine.setQuery({ page: 1, listExceptions }), false, groups);
  }
  setFilter(name: string, value: string): void {
    const entity = String(uiInvocationEntityKey(this.level.control.invocation.entityName));
    const allowed = uiListFilterFields(entity, 'EN', this.level.state.list.view, this.runtime);
    if (!allowed.some((field) => field.field === name) || value.length > 512) return;
    if (this.level.data.filters[name] !== value) {
      this.host.set(`data.filters.${name}`, value);
      if (this.queryRuntime) void this.loadQuery((engine) => engine.setFilter(name, value, true));
    }
  }
  clearFilters(): void {
    if (this.disposed || !uiListHasPanelFilters(this.level)) return;
    this.host.set('data.filters', { search: this.level.data.filters['search'] ?? '' });
    if (this.queryRuntime)
      void this.loadQuery((engine) => engine.setQuery({ page: 1, filters: {} }, true));
  }
  dispose(): void {
    this.disposed = true;
    this.requestVersion++;
  }
}

/** One List effect-policy table for both legacy and CTX2 surface owners.
 * Component handlers interpret actions; the existing content runtime commits.
 */
export function createUiListEffectDispatcher(
  content: UiListContentRuntime,
  hostKind: 'page' | 'popup',
  selectionMode: EntityListSelectionMode,
  canCreate?: () => boolean,
  onCreateRequested?: () => void,
): UiEmbeddedEffectDispatcher<UiListEffect> {
  return new UiEmbeddedEffectDispatcher<UiListEffect>()
    .register('refresh-list', () => content.refresh())
    .register('clear-filters', () => content.clearFilters())
    .register('request-create', () => {
      if (
        hostKind === 'page' &&
        selectionMode === 'none' &&
        canCreate?.() === true &&
        content.allowsAddAction()
      )
        onCreateRequested?.();
    })
    .register('filters-visible', (effect) => content.setFiltersVisible(effect.value))
    .register('filters-docked', (effect) => content.setFiltersDocked(effect.value))
    .register('views-open', (effect) => content.setViewsOpen(effect.value))
    .register('super-filters-open', (effect) => content.setSuperFiltersOpen(effect.value))
    .register('toggle-super-filter', (effect) =>
      content.toggleSuperFilter(effect.groupId, effect.index),
    )
    .register('set-filter', (effect) => content.setFilter(effect.field, effect.value))
    .register('set-search', (effect) => content.setSearch(effect.value))
    .register('set-view', (effect) => content.setView(effect.value))
    .register('set-sort', (effect) => content.setSort(effect.value))
    .register('set-page', (effect) => content.setPage(effect.value))
    .register('set-page-size', (effect) => content.setPageSize(effect.value));
}

/** Both native List hosts evaluate the same canonical UIS visibility expression
 * against each CTX-backed List snapshot. A false result hides Views only;
 * Refresh remains in the same header regardless of record count. */
export function uiListHideEmptyToolbarActions(level: UiListPageLevel | null): boolean {
  if (!level) return false;
  return (
    evaluateExpressionScoped(
      standardListRefreshViewVisible.expression,
      level,
      level,
      {
        source: 'renderer',
        sourcePath: 'ui.list.toolbar',
        purpose: 'common Refresh/View visibility',
      },
      { environment: recordEvalEnvironment, relativeScopeOnly: true },
    ) === false
  );
}

/** Empty-result presentation shares the same ordinary and super-filter state. */
export function uiListHasActiveFilters(level: UiListPageLevel | null): boolean {
  return (
    !!level &&
    (uiListHasPanelFilters(level) ||
      (level.state.list.superFilters ?? []).some(
        (group) => group.visible && group.options.some((option) => !option.selected),
      ))
  );
}

export function uiListHasPanelFilters(level: UiListPageLevel | null): boolean {
  return uiListPanelFilterCount(level) > 0;
}

export function uiListPanelFilterCount(level: UiListPageLevel | null): number {
  return level
    ? Object.entries(level.data.filters).filter(
        ([key, value]) => key !== 'search' && Boolean(value.trim()),
      ).length
    : 0;
}
