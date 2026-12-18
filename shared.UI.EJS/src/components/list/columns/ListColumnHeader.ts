import type { ListNativeRoute } from '../ListNativeInteractions.js';
import { renderNativeComponent } from '../../native-template.js';
/**
 * EJS Header selects a real sortable or passive HTML template; it never assembles icon markup
 * or mutates rendered HTML strings. Sort indication and route live here, not in List. Debug:
 * renderListColumnHeader() / updateListSortIndicators().
 */
export function renderListColumnHeader(
  caption: string,
  index: number,
  field?: string,
  sortable = false,
): string {
  // The concrete sortable/non-sortable templates own their actual controls.
  // In particular a read-only heading MUST NOT acquire a fake sort action.
  return renderNativeComponent(sortable && field ? 'ListColumnHeader' : 'ListColumnHeaderPlain', {
    Caption: caption,
    Index: index,
    SortField: sortable && field ? field : '',
    ColumnField: field ?? '',
  });
}

/** Only sortable Header templates expose data-list-sort-field for this route.
 * The semantic Header validates sortability before List state mutation;
 * never make a passive heading interactive in a generic route.
 */
export const listColumnHeaderClickRoutes: readonly ListNativeRoute[] = [
  {
    selector: '[data-list-sort-field]',
    kind: 'list-column-header',
    action: 'sort',
    fieldAttribute: 'data-list-sort-field',
  },
];

/** Header-owned availability: keep the sortable template mounted while its result set
 * has 0–1 records. Restore the existing route and focus target when it grows.
 */
function setSortAvailability(header: HTMLElement, available: boolean, loading = false): void {
  const icon = header.querySelector<HTMLElement>('[data-list-sort-icon]');
  if (!icon) return; // Metadata-defined non-sortable headers stay passive.
  const field = header.dataset['listColumnField'] ?? header.dataset['listSortField'];
  if (available && field) header.dataset['listSortField'] = field;
  else header.removeAttribute('data-list-sort-field');
  icon.hidden = !available;
  if (available) {
    header.tabIndex = loading ? -1 : 0;
    if (loading) header.setAttribute('aria-disabled', 'true');
    else header.removeAttribute('aria-disabled');
  } else {
    header.removeAttribute('tabindex');
    header.removeAttribute('aria-disabled');
    header.removeAttribute('aria-sort');
  }
}

/** One Header's native sort indicator, driven by canonical result count and sort state.
 * Never let the List host manipulate individual Header controls directly.
 */
export function updateListSortIndicators(
  host: HTMLElement,
  level: import('@manatos/shared-ui').UiListPageLevel,
): void {
  const available = level.state.list.total > 1;
  for (const icon of host.querySelectorAll<HTMLElement>('[data-list-sort-icon]')) {
    const header = icon.closest<HTMLElement>('[data-list-layout="ListColumnHeader"]');
    if (!header) continue;
    setSortAvailability(header, available);
    if (!available) continue;
    const sorted = header.dataset['listSortField'] === level.state.list.sort;
    header.setAttribute(
      'aria-sort',
      sorted ? (level.state.list.direction === 'asc' ? 'ascending' : 'descending') : 'none',
    );
    icon.className = `bi manatos-list-sort-icon bi-${sorted ? (level.state.list.direction === 'asc' ? 'arrow-up' : 'arrow-down') : 'arrow-down-up'}`;
  }
}

/** A related Header owns its sort semantics and native accessibility state. */
export function configureRelatedSort(
  host: HTMLElement,
  sortField?: string | null,
  sortDirection?: string | null,
  loading = false,
  sortAvailable = true,
): void {
  for (const icon of host.querySelectorAll<HTMLElement>('[data-list-sort-icon]')) {
    const header = icon.closest<HTMLElement>('[data-list-layout="ListColumnHeader"]');
    if (!header) continue;
    setSortAvailability(header, sortAvailable, loading);
    if (!sortAvailable) continue;
    const sorted = header.dataset['listSortField'] === sortField;
    header.setAttribute(
      'aria-sort',
      sorted ? (sortDirection === 'desc' ? 'descending' : 'ascending') : 'none',
    );
    icon.className = `bi manatos-list-sort-icon bi-${sorted ? (sortDirection === 'desc' ? 'arrow-down' : 'arrow-up') : 'arrow-down-up'}`;
  }
}

/** One Header-owned semantic reconciliation for standalone and embedded Lists.
 * A column may move or be relabeled without discarding its live focus/controls. */
export function reconcileListColumnHeaders(current: HTMLElement, incoming: HTMLElement): void {
  const prior = Array.from(current.children) as HTMLElement[];
  const next = Array.from(incoming.children) as HTMLElement[];
  const identity = (header: HTMLElement): string => {
    const field =
      header.dataset['listColumnField'] ??
      header.dataset['listSortField'] ??
      `index:${header.dataset['listColumnIndex'] ?? ''}`;
    return `${header.dataset['listLayout'] ?? ''}:${field}`;
  };
  const priorKeys = prior.map(identity);
  const nextKeys = next.map(identity);
  const distinct = (keys: readonly string[]): boolean =>
    keys.every((key) => !key.endsWith('index:')) && new Set(keys).size === keys.length;
  // Ambiguous identities must never reuse the wrong Header; replace the set safely.
  if (!distinct(priorKeys) || !distinct(nextKeys)) {
    current.replaceChildren(...next);
    return;
  }
  const focused = current.contains(current.ownerDocument.activeElement)
    ? current.ownerDocument.activeElement
    : null;
  const existing = new Map(prior.map((header, index) => [priorKeys[index]!, header]));
  for (const [index, fresh] of next.entries()) {
    const key = nextKeys[index]!;
    const retained = existing.get(key);
    let node = retained ?? fresh;
    if (retained) {
      existing.delete(key);
      const caption = retained.querySelector<HTMLElement>('[data-list-column-caption]');
      const nextCaption = fresh.querySelector<HTMLElement>('[data-list-column-caption]');
      // A sortable Header and a passive Header have different native controls.
      // Replace only this child when its template changes, keeping sibling identities intact.
      const sameControlStructure =
        Boolean(retained.querySelector('[data-list-sort-icon]')) ===
        Boolean(fresh.querySelector('[data-list-sort-icon]'));
      if (!sameControlStructure || !caption || !nextCaption) {
        retained.replaceWith(fresh);
        node = fresh;
      } else {
        if (caption.textContent !== nextCaption.textContent)
          caption.textContent = nextCaption.textContent;
        const icon = retained.querySelector<HTMLElement>('[data-list-sort-icon]');
        const nextIcon = fresh.querySelector<HTMLElement>('[data-list-sort-icon]');
        if (icon && nextIcon) {
          icon.className = nextIcon.className;
          icon.hidden = nextIcon.hidden;
        }
        for (const attribute of Array.from(retained.attributes))
          if (!fresh.hasAttribute(attribute.name)) retained.removeAttribute(attribute.name);
        for (const attribute of Array.from(fresh.attributes))
          if (retained.getAttribute(attribute.name) !== attribute.value)
            retained.setAttribute(attribute.name, attribute.value);
      }
    }
    const anchor = current.children.item(index);
    if (node !== anchor) current.insertBefore(node, anchor);
  }
  for (const obsolete of existing.values()) obsolete.remove();
  if (
    focused instanceof HTMLElement &&
    focused.isConnected &&
    current.contains(focused) &&
    current.ownerDocument.activeElement !== focused
  )
    focused.focus({ preventScroll: true });
}
