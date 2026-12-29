import { uiInvocationEntityKey } from '@manatos/shared-ui';
import { resolveMetadataText } from '@manatos/shared/modern';
import { Injectable, computed, signal } from '@angular/core';
import type { MetadataLanguage } from '@manatos/shared/modern';
import {
  Ctx2UiListRuntime,
  type Ctx2UiRoot,
  type Ctx2UiSurfaceRuntime,
  uiListColumns,
  uiListAvailableViews,
  uiListFilterFields,
  uiListEntityLabel,
  multilingual,
  type UiListPageLevel,
  type UiFieldBehavior,
  type UiListFilterSelectorOpener,
  uiListHideEmptyToolbarActions,
  uiListHasActiveFilters,
} from '@manatos/shared-ui';

/** Components share their Host's single canonical CTX; no copies of row data. */
@Injectable()
/** UIS ownership: a single Angular projection of the List Surface state and dispatch functions, not an alternate state store. */
export class ListContext {
  private runtime: Ctx2UiListRuntime | null = null;
  private nativeRoot: Ctx2UiRoot | null = null;
  activeListRuntime(): Ctx2UiListRuntime | null {
    this.level();
    return this.runtime?.isActive ? this.runtime : null;
  }
  runtimeCatalogue(): Ctx2UiRoot | undefined {
    return this.runtime?.isActive ? (this.nativeRoot ?? undefined) : undefined;
  }
  private nativeStop: (() => void) | null = null;
  private unsubscribe: (() => void) | null = null;
  readonly level = signal<UiListPageLevel | null>(null);
  readonly language = signal<MetadataLanguage>('EN');
  readonly createAllowed = signal(false);
  readonly levelPath = computed(() => (this.level() ? (this.runtime?.levelPath ?? null) : null));

  /** Bind the already-created physical CTX2 List; Angular does not create a second owner. */
  bindNative(
    nativeRoot: Ctx2UiRoot,
    runtime: Ctx2UiListRuntime,
    entityKey: string,
    language: MetadataLanguage,
    options: {
      host?: 'page' | 'popup';
      parentSurface?: Ctx2UiSurfaceRuntime | null;
    } = {},
  ): void {
    const host = options.host ?? 'page';
    const parent = options.parentSurface ?? null;
    // Validate BOTH the node and its physical parent, never the path alone.
    if (
      !nativeRoot.isReady ||
      !runtime.isActive ||
      nativeRoot.context.getNode(runtime.levelPath) !== runtime.surface.level ||
      runtime.level.control.kind !== 'list' ||
      runtime.level.control.host !== host ||
      uiInvocationEntityKey(runtime.level.control.invocation.entityName) !== entityKey ||
      (host === 'popup'
        ? !parent ||
          !parent.isActive ||
          nativeRoot.context.getNode(parent.levelPath) !== parent.level ||
          parent.level.getChild('level') !== runtime.surface.level
        : !!parent || runtime.levelPath !== 'ctx.ui.level')
    ) {
      throw new Error('Native Angular List owner, parent, or invocation mismatch');
    }
    if (this.runtime === runtime && this.nativeRoot === nativeRoot) {
      this.language.set(language);
      return;
    }
    this.dispose();
    this.language.set(language);
    this.runtime = runtime;
    this.nativeRoot = nativeRoot;
    try {
      this.level.set(this.snapshot(runtime.level));
      this.unsubscribe = runtime.subscribe((level) => {
        if (this.runtime === runtime && runtime.isActive) this.level.set(this.snapshot(level));
      });
      this.nativeStop = nativeRoot.context.subscribe(
        runtime.surface.level,
        'deleting',
        () => {
          // Pre-detach is for UI retirement, never for a reentrant CTX deletion.
          if (this.runtime !== runtime) return;
          this.unsubscribe?.();
          this.unsubscribe = null;
          this.nativeStop?.();
          this.nativeStop = null;
          this.runtime = null;
          this.nativeRoot = null;
          this.level.set(null);
        },
        { includeDescendants: false, label: 'ng-native-list:owner-retirement' },
      );
      if (!runtime.isActive) throw new Error('Native Angular List retired while binding');
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  /** Column's mounted semantic header owns the prepared FieldBehavior. */
  fieldBehaviorForColumn(index: number): UiFieldBehavior | undefined {
    return this.runtime?.fieldBehaviorForColumn(index);
  }
  readonly columns = () =>
    uiListColumns(
      String(uiInvocationEntityKey(this.level()?.control.invocation.entityName) ?? ''),
      this.language(),
      this.level()?.state.list.view ?? 'main',
      this.runtimeCatalogue(),
    );
  readonly views = () =>
    uiListAvailableViews(
      String(uiInvocationEntityKey(this.level()?.control.invocation.entityName) ?? ''),
      this.language(),
    );
  readonly filterFields = () =>
    uiListFilterFields(
      String(uiInvocationEntityKey(this.level()?.control.invocation.entityName) ?? ''),
      this.language(),
      this.level()?.state.list.view ?? 'main',
      this.runtimeCatalogue(),
    );
  readonly hideEmptyToolbarActions = () => uiListHideEmptyToolbarActions(this.level());
  readonly entityLabel = () => {
    const name = this.level()?.control.entityName;
    return name
      ? multilingual(this.language(), []).resolve(name)
      : uiListEntityLabel(
          String(uiInvocationEntityKey(this.level()?.control.invocation.entityName) ?? ''),
          this.language(),
          this.runtimeCatalogue(),
        );
  };
  readonly emptyMessage = () =>
    multilingual(this.language(), []).resolve(
      uiListHasActiveFilters(this.level()) ? '@CM.NoEntriesMatchFilters' : '@CM.NoEntriesFound',
    );
  readonly searchPlaceholder = () =>
    multilingual(this.language(), []).format(
      resolveMetadataText('@UIS.ListSearchEntity', this.language()),
      { entity: this.entityLabel().toLocaleLowerCase(this.language() === 'EL' ? 'el' : 'en') },
    );

  /** Components send semantic events; the shared List components own interpretation. */
  dispatchAction(kind: string, action: string, field?: string): void {
    this.runtime?.dispatchAction(kind, action, field);
  }
  dispatchControl(kind: string, value: string, field?: string): void {
    this.runtime?.dispatchControl(kind, value, field);
  }
  async loadFilterReference(field: string, language: MetadataLanguage) {
    return this.runtime?.loadFilterReference(field, language);
  }
  browseFilterReference(field: string, open: UiListFilterSelectorOpener): void {
    this.runtime?.browseFilterReference(field, open);
  }
  setFiltersVisible(value: boolean): void {
    this.runtime?.setFiltersVisible(value);
  }
  setViewsOpen(value: boolean): void {
    this.runtime?.setViewsOpen(value);
  }
  setSuperFiltersOpen(value: boolean): void {
    this.runtime?.setSuperFiltersOpen(value);
  }
  setFiltersDocked(value: boolean): void {
    this.runtime?.setFiltersDocked(value);
  }
  setView(key: string): void {
    this.runtime?.setView(key);
  }
  setSearch(value: string): void {
    this.runtime?.setSearch(value);
  }
  setFilter(name: string, value: string): void {
    this.runtime?.setFilter(name, value);
  }
  readonly displayedTotalPages = () => Math.max(1, this.level()?.state.list.totalPages ?? 0);
  setPage(page: number): void {
    this.runtime?.setPage(page);
  }
  setPageSize(size: number): void {
    this.runtime?.setPageSize(size);
  }
  /** A single-select popup returns only rows accepted by the canonical List. */
  selectRow(id: string): boolean {
    return this.runtime?.selectRow(id) ?? false;
  }
  setSort(field: string): void {
    this.runtime?.setSort(field);
  }
  private snapshot(level: UiListPageLevel): UiListPageLevel {
    return {
      ...level,
      state: { ...level.state, list: { ...level.state.list } },
      data: { ...level.data, filters: { ...level.data.filters } },
    };
  }
  dispose(): void {
    const runtime = this.runtime;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.nativeStop?.();
    this.nativeStop = null;
    this.runtime = null;
    this.level.set(null);
    this.nativeRoot = null;
    // An old native List can only dispose its own physical node. A child may
    // delay physical retirement; CTX2, not Angular, owns that sequencing.
    runtime?.dispose();
  }
}
