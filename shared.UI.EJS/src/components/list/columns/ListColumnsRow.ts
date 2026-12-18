import { renderNativeComponent } from '../../native-template.js';
import type { UiListColumn } from '@manatos/shared-ui';
import {
  renderListColumnHeader,
  configureRelatedSort,
  reconcileListColumnHeaders,
} from './ListColumnHeader.js';
/**
 * EJS ColumnsRow composes its own Header children and re-renders only when the view/locale
 * signature changes. Preserve stable indices and avoid remounting Row/Cell children here.
 * Debug: renderListColumnsRow() / updateListColumnsRow().
 */
export function renderListColumnsRow(columns: readonly UiListColumn[]): string {
  return renderNativeComponent(
    'ListColumnsRow',
    {},
    {
      Headers: columns
        .map((column, index) =>
          renderListColumnHeader(column.caption, index, column.field, column.sortable),
        )
        .join(''),
    },
  );
}

/** Reconcile the column-header child set only when view/locale identity changes.
 * The List parent owns neither the individual Header markup nor sort intents.
 */
export function updateListColumnsRow(
  host: HTMLElement,
  columns: readonly UiListColumn[],
  version: string,
): void {
  const header = host.querySelector<HTMLElement>('[data-list-table-heading]');
  const rows = host.querySelector<HTMLElement>('.manatos-list-rows');
  if (header && rows && header.dataset['listVersion'] !== version) {
    const prepared = host.ownerDocument.createElement('div');
    prepared.innerHTML = renderListColumnsRow(columns);
    reconcileRelatedHeading(header, prepared);
    header.dataset['listVersion'] = version;
  }
}

/** ColumnsRow mounts its own Headers and delegates their native state to Header owners. */
export function renderRelatedColumnsRow(
  host: HTMLElement,
  columns: readonly UiListColumn[],
  sortField?: string | null,
  sortDirection?: string | null,
  loading = false,
  sortAvailable = true,
): void {
  const slot = host.querySelector<HTMLElement>('[data-list-table-heading]');
  if (!slot) throw new Error('List template missing its ColumnsRow slot.');
  slot.innerHTML = renderListColumnsRow(columns);
  configureRelatedSort(slot, sortField, sortDirection, loading, sortAvailable);
}

/** Preserve registered Header children when their semantics are unchanged. */
export function reconcileRelatedHeading(
  previousRoot: HTMLElement,
  incomingRoot: HTMLElement,
): void {
  const previous =
    previousRoot.querySelector<HTMLElement>('[data-list-table-heading]') ?? previousRoot;
  const incoming =
    incomingRoot.querySelector<HTMLElement>('[data-list-table-heading]') ?? incomingRoot;
  const current = previous.querySelector<HTMLElement>('[data-list-layout="ListColumnsRow"]');
  const next = incoming.querySelector<HTMLElement>('[data-list-layout="ListColumnsRow"]');
  if (!current || !next) {
    previous.replaceChildren(...Array.from(incoming.childNodes));
    return;
  }
  reconcileListColumnHeaders(current, next);
  for (const attribute of Array.from(current.attributes))
    if (!next.hasAttribute(attribute.name)) current.removeAttribute(attribute.name);
  for (const attribute of Array.from(next.attributes))
    if (current.getAttribute(attribute.name) !== attribute.value)
      current.setAttribute(attribute.name, attribute.value);
}

/** Update the existing related Header children without creating another List root. */
export function updateRelatedColumnsRow(
  host: HTMLElement,
  columns: readonly UiListColumn[],
  sortField?: string | null,
  sortDirection?: string | null,
  loading = false,
  sortAvailable = true,
): void {
  const slot = host.querySelector<HTMLElement>('[data-list-table-heading]');
  if (!slot) throw new Error('List template missing its ColumnsRow slot.');
  const prepared = host.ownerDocument.createElement('div');
  prepared.innerHTML = renderListColumnsRow(columns);
  configureRelatedSort(prepared, sortField, sortDirection, loading, sortAvailable);
  reconcileRelatedHeading(slot, prepared);
}
