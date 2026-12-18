import { resolveMetadataText } from '@manatos/shared/modern';
import { uiListRowExcluded } from '@manatos/shared-ui';
import { renderNativeComponent } from '../native-template.js';
import {
  createUiFieldBehavior,
  bindUiRichTooltip,
  uiRelatedCellRichTooltip,
  UI_ENTRY_RELATED_VIEW_ACTION_FIELD,
  multilingual,
  uiListHasActiveFilters,
  type UiListColumn,
  type UiFieldBehavior,
  type UiFieldReferences,
  type UiRuntimeCatalogue,
} from '@manatos/shared-ui';
import { reconcileListCell, renderListCell } from './ListCell.js';
/** The row's flat CTX scope is #data.list[index].
 * UIS ownership: one row and the ordered Cell children for the selected view; do not move cell ownership to List. */
export function renderListRow(
  row: Readonly<Record<string, unknown>>,
  index: number,
  columns: readonly UiListColumn[],
  language: import('@manatos/shared/modern').MetadataLanguage,
  behaviorForColumn: (index: number) => UiFieldBehavior | undefined,
  references: UiFieldReferences,
  selector = false,
): string {
  return renderNativeComponent(
    'ListRow',
    { Index: index },
    {
      Cells: columns
        .map((column, columnIndex) =>
          renderListCell(
            behaviorForColumn(columnIndex),
            column.field,
            row[column.field],
            columnIndex,
            language,
            row,
            references,
            column,
            selector && behaviorForColumn(columnIndex)?.isPrimaryField === true,
          ),
        )
        .join(''),
    },
  );
}

/** Own reconciliation of keyed Row instances and their ordered Cell children.
 * Keep the existing signature guard: rebuilding Row DOM unnecessarily loses
 * focus and selection while List filters and page actions update.
 */
export function updateListRows(
  host: HTMLElement,
  level: import('@manatos/shared-ui').UiListPageLevel,
  columns: readonly UiListColumn[],
  version: string,
  language: import('@manatos/shared/modern').MetadataLanguage,
  behaviorForColumn: (index: number) => UiFieldBehavior | undefined,
): void {
  const rows = host.querySelector<HTMLElement>('.manatos-list-rows');
  if (!rows) return;
  const rowsSignature = JSON.stringify([
    version,
    level.state.list.selectionMode,
    level.data.list,
    level.data.references,
    // Reconcile the empty-row message only when a load completes or fails.
    level.data.list.length === 0
      ? [
          level.state.list.loadSucceeded,
          !level.state.list.loading && !level.state.list.error,
          uiListHasActiveFilters(level),
        ]
      : null,
  ]);
  if (rows.dataset['listRowsSignature'] !== rowsSignature) {
    const selector = level.state.list.selectionMode !== 'none';
    const html = level.data.list.length
      ? level.data.list
          .map((row, index) =>
            renderListRow(
              row,
              index,
              columns,
              language,
              behaviorForColumn,
              level.data.references,
              selector,
            ),
          )
          .join('')
      : !level.state.list.loadSucceeded || level.state.list.loading || level.state.list.error
        ? ''
        : renderNativeComponent('ListEmpty', {
            Message: multilingual(language, []).resolve(
              uiListHasActiveFilters(level) ? '@CM.NoEntriesMatchFilters' : '@CM.NoEntriesFound',
            ),
          });
    const next = rows.ownerDocument.createElement('template');
    next.innerHTML = html;
    for (const [index, node] of Array.from(next.content.children).entries()) {
      const id = level.data.list[index]?.id;
      if (typeof id === 'string' && id.length > 0) (node as HTMLElement).dataset['listRowKey'] = id;
    }
    reconcileKeyedRows(rows, next.content, (row) => row.dataset['listRowKey'] ?? null);
    bindRowTooltips(rows, level.data.list, columns);
    rows.dataset['listRowsSignature'] = rowsSignature;
  }
  const selector = level.state.list.selectionMode !== 'none';
  for (const row of rows.querySelectorAll<HTMLElement>('[data-list-row-index]')) {
    const rowId = level.data.list[Number(row.dataset['listRowIndex'])]?.id;
    const disabled = selector && typeof rowId === 'string' && uiListRowExcluded(level, rowId);
    const selectable = selector && !disabled;
    if (disabled) {
      row.setAttribute('aria-disabled', 'true');
      row.setAttribute(
        'title',
        resolveMetadataText('@UIS.ListEntryNotEligibleSelection', language),
      );
    } else {
      row.removeAttribute('aria-disabled');
      row.removeAttribute('title');
    }
    row.classList.toggle('manatos-list-selectable-row', selectable);
    if (selectable) {
      row.tabIndex = 0;
      row.setAttribute(
        'aria-selected',
        String(typeof rowId === 'string' && level.data.listModel.selectedIds.includes(rowId)),
      );
    } else {
      row.removeAttribute('tabindex');
      row.removeAttribute('aria-selected');
    }
  }
}

/** Each mounted Cell owns its tooltip trigger. Prepared markup never owns listeners. */
function bindRowTooltips(
  body: HTMLElement,
  records: readonly Readonly<Record<string, unknown>>[],
  columns: readonly UiListColumn[],
): void {
  // The List can be detached during initial rendering. Walk its owned children directly.
  for (const row of Array.from(body.children)) {
    if (!(row instanceof HTMLElement) || !row.hasAttribute('data-list-row-index')) continue;
    const record = records[Number(row.dataset['listRowIndex'])];
    if (!record) continue;
    for (const cell of Array.from(row.children)) {
      if (!(cell instanceof HTMLElement) || !cell.hasAttribute('data-list-cell-index')) continue;
      const anchor = Array.from(cell.children).find(
        (child): child is HTMLElement =>
          child instanceof HTMLElement && child.hasAttribute('data-list-cell-value'),
      );
      if (!anchor) continue;
      bindUiRichTooltip(
        anchor,
        uiRelatedCellRichTooltip(columns[Number(cell.dataset['listCellIndex'])] ?? null, record),
      );
    }
  }
}

/** Retire mounted Cell bindings before their Row or owning List is discarded. */
export function disposeListRowTooltips(scope: ParentNode): void {
  for (const anchor of scope.querySelectorAll<HTMLElement>('[data-list-cell-value]'))
    bindUiRichTooltip(anchor, null);
}

/** Related Rows own their record identities and Cell composition. */
export function renderRelatedRows(
  host: HTMLElement,
  records: readonly Readonly<Record<string, unknown>>[],
  columns: readonly UiListColumn[],
  entityKey: string,
  language: import('@manatos/shared/modern').MetadataLanguage,
  references: UiFieldReferences,
  emptyText: string,
  runtime?: UiRuntimeCatalogue,
): void {
  const body = renderRelatedRowsMarkup(
    host,
    records,
    columns,
    entityKey,
    language,
    references,
    emptyText,
    runtime,
  );
  bindRowTooltips(body, records, columns);
}

function renderRelatedRowsMarkup(
  host: HTMLElement,
  records: readonly Readonly<Record<string, unknown>>[],
  columns: readonly UiListColumn[],
  entityKey: string,
  language: import('@manatos/shared/modern').MetadataLanguage,
  references: UiFieldReferences,
  emptyText: string,
  runtime?: UiRuntimeCatalogue,
): HTMLElement {
  const body = host.querySelector<HTMLElement>('.manatos-list-rows');
  if (!body) throw new Error('List template missing its Row slot.');
  if (!records.length) {
    body.replaceChildren();
    if (emptyText) {
      const message = host.ownerDocument.createElement('div');
      message.className = 'manatos-list-empty';
      message.textContent = emptyText;
      body.append(message);
    }
    return body;
  }
  const behaviors = columns.map((column) =>
    column.field === UI_ENTRY_RELATED_VIEW_ACTION_FIELD
      ? undefined
      : createUiFieldBehavior(entityKey, column.field, runtime),
  );
  body.innerHTML = records
    .map((record, index) =>
      renderListRow(record, index, columns, language, (i) => behaviors[i], references),
    )
    .join('');
  for (const [index, record] of records.entries()) {
    if (typeof record['id'] !== 'string') continue;
    const row = body.querySelector<HTMLElement>(`[data-list-row-index="${index}"]`);
    if (!row) continue;
    row.dataset['entryRelatedId'] = record['id'];
    if (typeof record['__relationshipId'] === 'string')
      row.dataset['entryRelatedRelationshipId'] = record['__relationshipId'];
  }
  return body;
}

/** Synchronize only Row attributes, never its registered Cell descendants. */
function syncRowAttributes(current: HTMLElement, incoming: HTMLElement): void {
  for (const attribute of Array.from(current.attributes))
    if (!incoming.hasAttribute(attribute.name)) current.removeAttribute(attribute.name);
  for (const attribute of Array.from(incoming.attributes))
    if (current.getAttribute(attribute.name) !== attribute.value)
      current.setAttribute(attribute.name, attribute.value);
}

/** The single Row-owned keyed reconciliation for standalone and embedded Lists.
 * Identity policy is supplied by the owning List mode; Cell updates stay in ListCell.
 * Never reuse a Row when identity or Cell structure is ambiguous. */
function reconcileKeyedRows(
  previous: HTMLElement,
  incoming: ParentNode,
  identity: (row: HTMLElement) => string | null,
): void {
  // Expansion detail siblings are owned by ExpandableList, not the flat Row set.
  const isDetail = (child: Element) => child.classList.contains('manatos-expandable-detail');
  const current = Array.from(previous.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement && !isDetail(child),
  );
  const future = Array.from(incoming.children) as HTMLElement[];
  const currentIds = current.map(identity);
  const futureIds = future.map(identity);
  const valid = (ids: readonly (string | null)[]): boolean =>
    ids.every((id): id is string => typeof id === 'string' && id.length > 0) &&
    new Set(ids).size === ids.length;
  const hasNonRowText = (parent: ParentNode): boolean =>
    Array.from(parent.childNodes).some(
      (node) => node.nodeType === Node.TEXT_NODE && Boolean(node.textContent?.trim()),
    );
  if (
    !current.length ||
    !future.length ||
    !valid(currentIds) ||
    !valid(futureIds) ||
    // Ignore template indentation, but never treat meaningful non-row text as keyed markup.
    hasNonRowText(previous) ||
    hasNonRowText(incoming)
  ) {
    disposeListRowTooltips(previous);
    previous.replaceChildren(...Array.from(incoming.childNodes));
    return;
  }
  const active = previous.ownerDocument.activeElement;
  const focused = active instanceof HTMLElement && previous.contains(active) ? active : null;
  const mounted = new Map(current.map((row, index) => [currentIds[index]!, row]));
  let previousRow: HTMLElement | null = null;
  for (const [position, fresh] of future.entries()) {
    const key = futureIds[position]!;
    const prior = mounted.get(key);
    let row = prior ?? fresh;
    if (prior) {
      mounted.delete(key);
      const cells = Array.from(prior.children) as HTMLElement[];
      const nextCells = Array.from(fresh.children) as HTMLElement[];
      if (
        !cells.length ||
        cells.length !== nextCells.length ||
        cells.some(
          (cell, index) =>
            !cell.hasAttribute('data-list-cell-index') ||
            !nextCells[index]?.hasAttribute('data-list-cell-index') ||
            cell.dataset['listCellIndex'] !== nextCells[index]?.dataset['listCellIndex'],
        )
      ) {
        disposeListRowTooltips(prior);
        prior.replaceWith(fresh);
        row = fresh;
      } else {
        for (const [index, cell] of cells.entries()) {
          const decoration = cell.querySelector<HTMLElement>(':scope > .manatos-expandable-toggle');
          reconcileListCell(cell, nextCells[index]!, decoration ?? undefined);
        }
        if (prior.classList.contains('manatos-expandable-parent'))
          fresh.classList.add('manatos-expandable-parent');
        syncRowAttributes(prior, fresh);
      }
    }
    // Read the current anchor after any structural replacement; never reuse a detached cursor.
    let anchor: Element | null = previousRow
      ? previousRow.nextElementSibling
      : previous.firstElementChild;
    while (anchor && isDetail(anchor)) anchor = anchor.nextElementSibling;
    if (row !== anchor) previous.insertBefore(row, anchor);
    previousRow = row;
  }
  for (const obsolete of mounted.values()) {
    disposeListRowTooltips(obsolete);
    obsolete.remove();
  }
  if (
    focused?.isConnected &&
    previous.contains(focused) &&
    previous.ownerDocument.activeElement !== focused
  )
    focused.focus({ preventScroll: true });
}

export function relatedRowIdentity(row: HTMLElement): string | null {
  const relationshipId = row.dataset['entryRelatedRelationshipId'];
  if (relationshipId) return `relationship:${relationshipId}`;
  const recordId = row.dataset['entryRelatedId'];
  return recordId ? `record:${recordId}` : null;
}

/** Related Row identity prioritizes a junction relationship over its target record.
 * Both List modes use reconcileKeyedRows; the related mode supplies only its identity policy. */
export function reconcileRelatedRows(previousRoot: HTMLElement, incomingRoot: HTMLElement): void {
  const previous = previousRoot.querySelector<HTMLElement>('.manatos-list-rows') ?? previousRoot;
  const incoming = incomingRoot.querySelector<HTMLElement>('.manatos-list-rows') ?? incomingRoot;
  reconcileKeyedRows(previous, incoming, relatedRowIdentity);
}

/** Re-render only the related Row child set; the existing keyed reconciler owns updates. */
export function updateRelatedRows(
  host: HTMLElement,
  records: readonly Readonly<Record<string, unknown>>[],
  columns: readonly UiListColumn[],
  entityKey: string,
  language: import('@manatos/shared/modern').MetadataLanguage,
  references: UiFieldReferences,
  emptyText: string,
  runtime?: UiRuntimeCatalogue,
): void {
  const template = host.ownerDocument.createElement('template');
  const prepared = template.content.ownerDocument.createElement('div');
  const body = prepared.ownerDocument.createElement('div');
  body.className = 'manatos-list-rows';
  prepared.append(body);
  renderRelatedRowsMarkup(
    prepared,
    records,
    columns,
    entityKey,
    language,
    references,
    emptyText,
    runtime,
  );
  reconcileRelatedRows(host, prepared);
  bindRowTooltips(host.querySelector<HTMLElement>('.manatos-list-rows') ?? host, records, columns);
}
