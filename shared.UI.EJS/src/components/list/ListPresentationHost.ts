import { mountCompositionLanguage } from '../../runtime/composition-language.js';
import { uiListClearAllowed, uiListConfirmableSelection } from '@manatos/shared-ui';
import { renderNativeComponent } from '../native-template.js';
import { EjsTransientMenus } from '../../runtime/transient-menu.js';
import type { MetadataLanguage } from '@manatos/shared/modern';
import {
  Ctx2UiListRuntime,
  type Ctx2UiSurfaceRuntime,
  UiDelayedActivityPresentation,
  uiListHideEmptyToolbarActions,
  uiListOpeningSettled,
  mountUiFavoredLists,
  type UiListFilterSelectorOpener,
  type UiListReferenceQuickPicker,
} from '@manatos/shared-ui';
import { renderList, updateList, updateListOpening } from './List.js';
import { mountListNativeInteractions } from './ListNativeInteractions.js';
import { renderSurfaceActions } from '../surfaces/SurfaceActions.js';
import { disposeEntryFieldControls } from '../entry/fields/FieldComponents.js';

/** Page caption and breadcrumb remain owned by the already mounted Page.
 * UIS ownership: the List Surface mounting boundary and host-owned lifecycle; the List child owns toolbar/row composition. */
export function renderListPageHost(language: MetadataLanguage = 'EN'): string {
  return renderNativeComponent('ListPageHost', {}, { List: renderList(language) });
}
export interface MountedListPageHost {
  destroy(): void;
  updateLanguage(language: MetadataLanguage): void;
  readonly entityKey: string;
  readonly nativeSurface: Ctx2UiSurfaceRuntime | null;
}

/** One List DOM/rendering owner for both the established legacy runtime and
 * the existing native CTX2 List. Only the runtime factory changes; all UIS
 * controls, overlays, localization and disposal remain the original ones. */
export interface EjsListPageHostOptions {
  host?: 'page' | 'popup';
  parentLevelPath?: string | null;
  invocation?: import('@manatos/shared-ui').UiEntityInvocationOpening;
  onRowSelected?: (ids: readonly string[]) => void;
  onCancel?: () => void;
  canCreate?: () => boolean;
  onCreateRequested?: () => void;
  openFilterSelector?: UiListFilterSelectorOpener;
}

/** Only the observable List presentation protocol, derived from the native
 * CTX2 List. The original legacy List implements the same view contract.
 * Neither kind of owner is constructed or mutated by this renderer. */
export type EjsListPresentationRuntime = Pick<
  Ctx2UiListRuntime,
  | 'level'
  | 'levelPath'
  | 'subscribe'
  | 'fieldBehaviorForColumn'
  | 'setFiltersVisible'
  | 'setViewsOpen'
  | 'setSuperFiltersOpen'
  | 'selectRow'
  | 'dispatchInteraction'
  | 'dispose'
>;

export function mountListPageHostWithRuntime(
  scope: ParentNode,
  entityKey: string,
  initialLanguage: MetadataLanguage,
  options: EjsListPageHostOptions,
  createRuntime: () => EjsListPresentationRuntime,
): MountedListPageHost {
  const host = scope.querySelector<HTMLElement>('[data-list-page-host]');
  if (!host) throw new Error('List page host is not mounted.');
  if (initialLanguage === 'EL') {
    const template = host.ownerDocument.createElement('template');
    template.innerHTML = renderList(initialLanguage);
    const localized = template.content.firstElementChild;
    const current = host.querySelector('[data-list]');
    if (localized && current) current.replaceWith(localized);
  }
  const overlays = EjsTransientMenus.forDocument(host.ownerDocument);
  const runtime = createRuntime();
  let destroyed = false;
  const stillOwned = (): boolean =>
    !destroyed && (!(runtime instanceof Ctx2UiListRuntime) || runtime.isActive);
  // An EJS mount can fail AFTER the native List has acquired ctx.ui.level.
  // Own every partial presentation resource until the Host is returned.
  const rollback: Array<() => void> = [() => runtime.dispose()];
  try {
    if (options.host === 'popup')
      host.insertAdjacentHTML(
        'beforeend',
        renderSurfaceActions(
          'list',
          'popup',
          entityKey,
          initialLanguage,
          [],
          '',
          runtime.level.control.invocation.behavior.allowClear,
        ),
      );
    host.dataset.uiLevelPath = runtime.levelPath;
    let language = initialLanguage;
    let openingCompleted = false;
    let openingFocusAttempted = false;
    const openingActivity = new UiDelayedActivityPresentation(() => {
      queueMicrotask(() => {
        if (!stillOwned()) return;
        updateListOpening(
          host,
          runtime.level,
          language,
          openingActivity.snapshot,
          refreshActivity.snapshot,
        );
        const state = runtime.level.state.list;
        if (
          openingFocusAttempted ||
          !openingCompleted ||
          openingActivity.snapshot.covering ||
          state.loading ||
          state.error ||
          !state.loadSucceeded
        )
          return;
        openingFocusAttempted = true;
        if (!runtime.level.control.invocation.behavior.autofocus) return;
        const active = host.ownerDocument.activeElement;
        const dialog = options.host === 'popup' ? host.closest('[role="dialog"]') : null;
        if (active && active !== host.ownerDocument.body && active !== dialog) return;
        const search = host.querySelector<HTMLInputElement>('input[type=search]:not([disabled])');
        if (
          search?.getClientRects().length &&
          !search.closest('[hidden], [inert], [aria-hidden="true"]')
        )
          search.focus({ preventScroll: true });
      });
    });
    rollback.push(() => openingActivity.dispose());
    const refreshActivity = new UiDelayedActivityPresentation(() => {
      queueMicrotask(() => {
        if (stillOwned())
          updateListOpening(
            host,
            runtime.level,
            language,
            openingActivity.snapshot,
            refreshActivity.snapshot,
          );
      });
    });
    rollback.push(() => refreshActivity.dispose());
    openingActivity.setPending(true);
    // Localized List markup can be replaced without replacing its CTX Surface.
    // Rebind the observer to the live filter panel after each presentation swap.
    let observedFilterPanel: HTMLElement | null = null;
    const filterObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (!stillOwned()) return;
            const panel = observedFilterPanel;
            const header = panel?.closest<HTMLElement>('.manatos-list-header');
            if (!panel || !header) return;
            const state = runtime.level.state.list;
            if (state.filtersVisible && state.filtersDocked)
              header.style.setProperty(
                '--manatos-list-docked-filter-height',
                `${panel.offsetHeight + 12}px`,
              );
          })
        : null;
    rollback.push(() => filterObserver?.disconnect());
    rollback.push(() => overlays.closeOwned(host));
    rollback.push(() => {
      const panel = overlays.panelFor(host, '[data-list-filter-panel]');
      if (panel) disposeEntryFieldControls(panel);
    });
    const favoredHost = host.querySelector<HTMLElement>('[data-list-favored-lists]');
    const favored =
      favoredHost && runtime instanceof Ctx2UiListRuntime
        ? mountUiFavoredLists(
            favoredHost,
            runtime,
            (panel, anchor, close, options) => {
              overlays.open(panel, anchor, host, close, options);
              return () => overlays.release(panel);
            },
            initialLanguage,
          )
        : undefined;
    if (favored) rollback.push(favored.dispose);
    const observeFilterPanel = (): void => {
      const panel = overlays.panelFor(host, '[data-list-filter-panel]');
      if (panel === observedFilterPanel) return;
      filterObserver?.disconnect();
      observedFilterPanel = panel;
      if (panel) filterObserver?.observe(panel);
    };
    observeFilterPanel();
    const render = (): void => {
      if (!stillOwned()) return;
      favored?.update(language);
      const { filtersDocked, filtersVisible, superFiltersOpen, viewsOpen } =
        runtime.level.state.list;
      const floatingFilter = overlays.panelFor(host, '[data-list-filter-panel]');
      const superFilters = overlays.panelFor(host, '[data-list-super-filter-panel]');
      if (superFilters && !superFiltersOpen) overlays.release(superFilters);
      const views = overlays.panelFor(host, '[data-list-view-menu]');
      if (views && !viewsOpen) overlays.release(views);
      if (floatingFilter && (filtersDocked || !filtersVisible)) {
        if (overlays.isOpen(floatingFilter)) overlays.release(floatingFilter);
        else if (!filtersVisible) overlays.closeChildOf(floatingFilter);
      }
      // Only the first terminal List result completes initial surface opening.
      if (!openingCompleted && uiListOpeningSettled(runtime.level)) {
        openingCompleted = true;
        openingActivity.setPending(false, !!runtime.level.state.list.error);
      }
      refreshActivity.setPending(
        openingCompleted && !openingActivity.snapshot.covering && runtime.level.state.list.loading,
        !runtime.level.state.list.loading,
      );
      updateList(
        host,
        runtime.level,
        language,
        (index) => runtime.fieldBehaviorForColumn(index),
        options.host !== 'popup' && options.canCreate?.() === true,
        openingActivity.snapshot,
        refreshActivity.snapshot,
        options.host !== 'popup',
        runtime instanceof Ctx2UiListRuntime ? runtime.runtimeCatalogue : undefined,
      );
      if (!stillOwned()) return;
      const select = host.querySelector<HTMLButtonElement>('[data-surface-action="select"]');
      if (select) select.disabled = uiListConfirmableSelection(runtime.level) === null;
      const clear = host.querySelector<HTMLButtonElement>('[data-surface-action="clear"]');
      if (clear) clear.disabled = !uiListClearAllowed(runtime.level);
      const filter = overlays.panelFor(host, '[data-list-filter-panel]');
      if (filter?.hidden) overlays.release(filter);
      if (
        superFiltersOpen &&
        superFilters &&
        !superFilters.hidden &&
        !overlays.isOpen(superFilters)
      ) {
        const anchor = host.querySelector<HTMLElement>('[data-list-toggle-super-filters]');
        if (anchor)
          overlays.open(superFilters, anchor, host, () => {
            if (stillOwned()) runtime.setSuperFiltersOpen(false);
          });
      }
      if (
        runtime.level.state.list.filtersVisible &&
        !runtime.level.state.list.filtersDocked &&
        filter &&
        !filter.hidden
      ) {
        const anchor = host.querySelector<HTMLElement>('[data-list-toggle-filters]');
        if (anchor && !overlays.isOpen(filter))
          overlays.open(filter, anchor, host, () => {
            if (stillOwned()) runtime.setFiltersVisible(false);
          });
      }
      if (!stillOwned()) return;
      if (
        runtime.level.state.list.viewsOpen &&
        views &&
        !uiListHideEmptyToolbarActions(runtime.level)
      ) {
        const anchor = host.querySelector<HTMLElement>('[data-list-toggle-views]');
        if (anchor && !overlays.isOpen(views))
          overlays.open(views, anchor, host, () => {
            if (stillOwned()) runtime.setViewsOpen(false);
          });
      } else if (views && overlays.isOpen(views)) overlays.close(views);
    };
    const unsubscribe = runtime.subscribe(render);
    rollback.push(unsubscribe);
    const confirmSelection = (): void => {
      if (!stillOwned()) return;
      const selected = uiListConfirmableSelection(runtime.level);
      if (selected) options.onRowSelected?.(selected);
    };
    const disposeNative = mountListNativeInteractions(host, runtime, confirmSelection, stillOwned);
    rollback.push(disposeNative);
    const onFilterReference = (event: Event): void => {
      if (
        !stillOwned() ||
        !(runtime instanceof Ctx2UiListRuntime) ||
        !(event.target instanceof Element)
      )
        return;
      const wrapper = event.target.closest<HTMLElement>('[data-list-filter-field]');
      if (!wrapper || (!host.contains(wrapper) && !overlays.owns(host, wrapper))) return;
      const detail = (
        event as CustomEvent<{
          field: string;
          language: MetadataLanguage;
          resolve?: (quick?: UiListReferenceQuickPicker) => void;
        }>
      ).detail;
      if (!detail || detail.field !== wrapper.dataset['listFilterField']) return;
      if (event.type === 'manatos:reference-browse' && options.openFilterSelector) {
        overlays.closeOwned(host);
        runtime.browseFilterReference(detail.field, options.openFilterSelector);
      } else if (detail.resolve) {
        const resolve = detail.resolve;
        void runtime
          .loadFilterReference(detail.field, detail.language)
          .then(resolve, () => resolve());
      }
    };
    const filterEvents = ['manatos:filter-reference-load', 'manatos:reference-browse'];
    for (const event of filterEvents) host.ownerDocument.addEventListener(event, onFilterReference);
    const disposeFilterEvents = () => {
      for (const event of filterEvents)
        host.ownerDocument.removeEventListener(event, onFilterReference);
    };
    rollback.push(disposeFilterEvents);
    const onAction = (event: MouseEvent): void => {
      if (!stillOwned()) return;
      const target =
        event.target instanceof Element
          ? event.target.closest<HTMLButtonElement>('[data-surface-action]')
          : null;
      if (!target || !host.contains(target) || target.disabled) return;
      const action = target.dataset['surfaceAction'];
      if (action === 'cancel') options.onCancel?.();
      if (action === 'select') confirmSelection();
      if (action === 'clear' && uiListClearAllowed(runtime.level)) options.onRowSelected?.([]);
    };
    rollback.push(() => host.removeEventListener('click', onAction));
    host.addEventListener('click', onAction);
    const compositionLanguage = mountCompositionLanguage(
      host,
      stillOwned,
      () => language,
      (nextLanguage) => {
        if (nextLanguage !== language) {
          language = nextLanguage;
          // Child List owners reconcile their existing native controls in place.
          if (options.host === 'popup') {
            host.querySelector('.manatos-surface-actions')?.remove();
            host.insertAdjacentHTML(
              'beforeend',
              renderSurfaceActions(
                'list',
                'popup',
                entityKey,
                language,
                [],
                '',
                runtime.level.control.invocation.behavior.allowClear,
              ),
            );
          }
          observeFilterPanel();
        }
        // Same-language refreshes may carry a new host-owned Create capability.
        render();
      },
    );
    rollback.push(compositionLanguage.dispose);
    render();
    if (!stillOwned()) throw new Error('Native List retired during EJS Host mounting');
    const mountedHost: MountedListPageHost = {
      entityKey,
      nativeSurface: runtime instanceof Ctx2UiListRuntime ? runtime.surface : null,
      updateLanguage: compositionLanguage.request,
      destroy(): void {
        if (destroyed) return;
        destroyed = true;
        openingActivity.dispose();
        refreshActivity.dispose();
        compositionLanguage.dispose();
        host.removeEventListener('click', onAction);
        disposeNative();
        disposeFilterEvents();
        favored?.dispose();
        overlays.closeOwned(host);
        const panel = host.querySelector('[data-list-filter-panel]');
        if (panel) disposeEntryFieldControls(panel);
        unsubscribe();
        filterObserver?.disconnect();
        runtime.dispose();
        if (host.dataset.uiLevelPath === runtime.levelPath) delete host.dataset.uiLevelPath;
      },
    };
    return mountedHost;
  } catch (error) {
    // Stop queued activity before retiring the physical List. A queued
    // callback must never read the retired owner after an early DOM failure.
    destroyed = true;
    for (const release of rollback.reverse()) {
      try {
        release();
      } catch {
        // Preserve the original mount failure while releasing every resource.
      }
    }
    if (host.dataset.uiLevelPath === runtime.levelPath) delete host.dataset.uiLevelPath;
    throw error;
  }
}
