import { EjsTransientMenus } from '../../runtime/transient-menu.js';
import { listFilterClickRoutes } from './header/ListFilter.js';
import { listAddClickRoutes } from './header/ListAdd.js';
import { listSuperFilterClickRoutes } from './header/ListSuperFilters.js';
import { listViewsClickRoutes } from './header/ListViews.js';
import { listColumnHeaderClickRoutes } from './columns/ListColumnHeader.js';
import {
  listPaginationClickRoutes,
  listPaginationValueRoutes,
} from './pagination/ListPagination.js';
import { listSearchValueRoutes } from './header/ListSearch.js';
import { listFilterFieldValueRoutes } from './header/ListFilterField.js';
import {
  dispatchUiNativeComponentEvent,
  type UiEmbeddedInteractionEvent,
  type Ctx2UiListRuntime,
} from '@manatos/shared-ui';

/** Concrete List children declare routes; the binder owns only native listeners. */
export interface ListNativeRoute {
  readonly selector: string;
  readonly kind: string;
  readonly action?: string;
  readonly actionAttribute?: string;
  readonly fieldAttribute?: string;
}

export interface MatchedListRoute {
  readonly route: ListNativeRoute;
  readonly target: HTMLElement;
  readonly action: string | null;
  readonly field: string | null;
}

export interface ListNativeBindingHandlers {
  readonly belongs?: (node: Node) => boolean;
  readonly onRoute: (event: Event, match: MatchedListRoute) => void;
  /** Returning true consumes only this List's native event, not the canonical action result. */
  readonly onClickBeforeRoute?: (event: MouseEvent) => boolean;
  readonly onKeydownBeforeRoute?: (event: KeyboardEvent) => boolean;
  readonly onDoubleClick?: (event: MouseEvent) => void;
  readonly includePortals?: boolean;
}

const clickRoutes: readonly ListNativeRoute[] = [
  ...listAddClickRoutes,
  ...listFilterClickRoutes,
  ...listViewsClickRoutes,
  ...listSuperFilterClickRoutes,
  ...listColumnHeaderClickRoutes,
  ...listPaginationClickRoutes,
];
const valueRoutes: readonly ListNativeRoute[] = [
  ...listSearchValueRoutes,
  ...listPaginationValueRoutes,
  ...listFilterFieldValueRoutes,
];

/** One native route matcher for standalone and embedded Lists.
 * Concrete owners keep their DOM selectors; callers own semantic state transitions.
 */
export function bindListNativeRoutes(
  host: HTMLElement,
  handlers: ListNativeBindingHandlers,
): () => void {
  const belongs = handlers.belongs ?? ((node: Node) => host.contains(node));
  const dispatched = new WeakSet<Event>();
  const dispatch = (event: Event, target: HTMLElement, route: ListNativeRoute): void => {
    // Docking can reparent the target between the host and Document listeners.
    if (dispatched.has(event)) return;
    dispatched.add(event);
    handlers.onRoute(event, {
      route,
      target,
      action:
        route.action ?? (route.actionAttribute ? target.getAttribute(route.actionAttribute) : null),
      field: route.fieldAttribute ? target.getAttribute(route.fieldAttribute) : null,
    });
  };
  const onClick = (event: MouseEvent): void => {
    const source = event.target;
    if (!(source instanceof Element) || !belongs(source)) return;
    if (handlers.onClickBeforeRoute?.(event)) return;
    for (const route of clickRoutes) {
      const target = source.closest<HTMLElement>(route.selector);
      if (!target || !belongs(target) || target.closest<HTMLButtonElement>('button:disabled'))
        continue;
      dispatch(event, target, route);
      return;
    }
  };
  const onValue = (event: Event): void => {
    if (event.type !== 'change') return;
    const source = event.target;
    if (!(source instanceof HTMLInputElement || source instanceof HTMLSelectElement)) return;
    if (!belongs(source) || source.disabled) return;
    for (const route of valueRoutes) {
      if (!source.matches(route.selector)) continue;
      dispatch(event, source, route);
      return;
    }
  };
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const source = event.target;
    if (!(source instanceof Element) || !belongs(source)) return;
    if (handlers.onKeydownBeforeRoute?.(event)) return;
    const header = source.closest<HTMLElement>('[data-list-sort-field]');
    if (!header || !belongs(header) || !header.dataset['listSortField']) return;
    // A non-button sortable heading has no native keyboard click activation.
    if (source.closest('button, a, input, select, textarea')) return;
    event.preventDefault();
    dispatch(event, header, listColumnHeaderClickRoutes[0]!);
  };
  const onDoubleClick = (event: MouseEvent): void => {
    if (event.target instanceof Node && belongs(event.target)) handlers.onDoubleClick?.(event);
  };
  const onExternalClick = (event: MouseEvent): void => {
    if (event.target instanceof Node && !host.contains(event.target)) onClick(event);
  };
  const onExternalValue = (event: Event): void => {
    if (event.target instanceof Node && !host.contains(event.target)) onValue(event);
  };
  host.addEventListener('click', onClick);
  if (handlers.onDoubleClick) host.addEventListener('dblclick', onDoubleClick);
  host.addEventListener('change', onValue);
  host.addEventListener('keydown', onKeydown);
  if (handlers.includePortals) {
    host.ownerDocument.addEventListener('click', onExternalClick);
    host.ownerDocument.addEventListener('change', onExternalValue);
  }
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    host.removeEventListener('click', onClick);
    if (handlers.onDoubleClick) host.removeEventListener('dblclick', onDoubleClick);
    host.removeEventListener('change', onValue);
    host.removeEventListener('keydown', onKeydown);
    if (handlers.includePortals) {
      host.ownerDocument.removeEventListener('click', onExternalClick);
      host.ownerDocument.removeEventListener('change', onExternalValue);
    }
  };
}

/** Standalone List facade preserves existing runtime dispatch and selection semantics. */
export function mountListNativeInteractions(
  host: HTMLElement,
  runtime: Pick<Ctx2UiListRuntime, 'level' | 'selectRow' | 'dispatchInteraction'>,
  onRowSelected?: (id: string) => void,
  stillOwned: () => boolean = () => true,
): () => void {
  const overlays = EjsTransientMenus.forDocument(host.ownerDocument);
  const belongs = (node: Node): boolean =>
    stillOwned() && (host.contains(node) || overlays.owns(host, node));
  const rowId = (row: HTMLElement): string | undefined => {
    const id = runtime.level.data.list[Number(row.dataset['listRowIndex'])]?.id;
    return typeof id === 'string' ? id : undefined;
  };
  return bindListNativeRoutes(host, {
    belongs,
    includePortals: true,
    onClickBeforeRoute(event): boolean {
      const source = event.target;
      if (!(source instanceof Element)) return false;
      const row = source.closest<HTMLElement>('[data-list-row-index]');
      if (
        !row ||
        !belongs(row) ||
        source.closest('button, input, select, textarea') ||
        runtime.level.state.list.selectionMode === 'none'
      )
        return false;
      if (source.closest('a')) event.preventDefault();
      const id = rowId(row);
      if (id) runtime.selectRow(id);
      return true;
    },
    onKeydownBeforeRoute(event): boolean {
      const row =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('[data-list-row-index]')
          : null;
      if (
        !row ||
        !belongs(row) ||
        event.target !== row ||
        runtime.level.state.list.selectionMode === 'none'
      )
        return false;
      const id = rowId(row);
      if (id && runtime.selectRow(id) && stillOwned()) {
        event.preventDefault();
        if (runtime.level.state.list.selectionMode === 'single') onRowSelected?.(id);
      }
      return true;
    },
    onDoubleClick(event): void {
      const source = event.target;
      if (!(source instanceof Element) || runtime.level.state.list.selectionMode !== 'single')
        return;
      const row = source.closest<HTMLElement>('[data-list-row-index]');
      if (!row || !belongs(row) || source.closest('button, input, select, textarea')) return;
      if (source.closest('a')) event.preventDefault();
      const id = rowId(row);
      if (id && runtime.selectRow(id) && stillOwned()) onRowSelected?.(id);
    },
    onRoute(event, match): void {
      const { route, field, action } = match;
      if (event.type === 'change') {
        const source = event.target;
        if (!(source instanceof HTMLInputElement || source instanceof HTMLSelectElement)) return;
        const facts: UiEmbeddedInteractionEvent = {
          type: 'control-input',
          control: source instanceof HTMLSelectElement ? 'select' : 'text',
          value: source.value,
          ...(field ? { field } : {}),
        };
        dispatchUiNativeComponentEvent(event, route.kind, facts, () =>
          runtime.dispatchInteraction(route.kind, facts, field || undefined),
        );
      } else if (action) {
        const facts: UiEmbeddedInteractionEvent = {
          type: 'action',
          action,
          ...(field ? { field } : {}),
        };
        dispatchUiNativeComponentEvent(event, route.kind, facts, () =>
          runtime.dispatchInteraction(route.kind, facts, field || undefined),
        );
      }
    },
  });
}
