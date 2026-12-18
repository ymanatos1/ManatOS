import {
  allManatOSObjectMetadata,
  allSysBOUIMetadata,
  resolveMetadataText,
  resolveSysBOUIView,
  resolveSysBOUIRelatedCollection,
  evaluateExpressionScoped,
  recordEvalEnvironment,
  standardRelatedListRefreshViewVisible,
  type MetadataLanguage,
  type SysBOUIRelatedCollectionMetadata,
} from '@manatos/shared/modern';
import { resolveEntryOptions } from './EntryEditState.js';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';
import { uiLocalTemporalText } from '../fields/temporal-display.js';

/** Preserve every authorized reference label when collections and pages share an entity. */
export function uiEntryMergeReferences(
  previous: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>,
  received: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>,
): Record<string, readonly Readonly<Record<string, unknown>>[]> {
  const merged: Record<string, readonly Readonly<Record<string, unknown>>[]> = {};
  for (const key of new Set([...Object.keys(previous), ...Object.keys(received)])) {
    const items = new Map<string, Readonly<Record<string, unknown>>>();
    for (const record of [...(previous[key] ?? []), ...(received[key] ?? [])]) {
      const id = record['id'];
      if (typeof id === 'string' && id) items.set(id.toLowerCase(), record);
    }
    merged[key] = [...items.values()].sort((a, b) =>
      String(a['id'] ?? '').localeCompare(String(b['id'] ?? '')),
    );
  }
  return merged;
}

/** Presentation-only action column for embedded related Lists. No entity field is created. */
export const UI_ENTRY_RELATED_VIEW_ACTION_FIELD = '__relatedView';
export function uiEntryRelatedViewActionColumn(language: MetadataLanguage) {
  return {
    field: UI_ENTRY_RELATED_VIEW_ACTION_FIELD,
    caption: resolveMetadataText('@UIS.EntryView', language),
    sizing: 'action' as const,
  };
}

/** Inspect the physical CTX2 parent of all related collection nodes.
 * Authorization belongs to the invoking UI's existing debugger boundary.
 */
export function uiEntryRelatedCollectionsInspectPath(levelPath: string): string {
  return `${levelPath}.data.relatedCollections`;
}

/** Shared CTX-backed visibility policy for related List Refresh/View.
 * The loaded-empty expression controls the View selector only; the same
 * header Refresh is used for every collection state. */
export function uiEntryHideEmptyRelatedToolbarActions(
  resource:
    | Readonly<{
        complete?: boolean;
        loading: boolean;
        error: string | null;
        rows: readonly unknown[];
      }>
    | null
    | undefined,
): boolean {
  if (!resource) return false;
  return (
    evaluateExpressionScoped(
      standardRelatedListRefreshViewVisible.expression,
      resource,
      resource,
      {
        source: 'renderer',
        sourcePath: 'ui.entry.relatedList.toolbar',
        purpose: 'related Refresh/View visibility',
      },
      { environment: recordEvalEnvironment, relativeScopeOnly: true },
    ) === false
  );
}

/** Resolved collection contract shared by the two Entry hosts. No second data authority. */
export function uiEntryRelatedCollection(
  entityKey: string,
  key: string,
  viewKey?: string,
  runtime?: UiRuntimeCatalogue,
): SysBOUIRelatedCollectionMetadata | null {
  const ui = runtime
    ? runtime.entityUIMetadata(entityKey)
    : allSysBOUIMetadata[entityKey as keyof typeof allSysBOUIMetadata];
  if (!ui) return null;
  const collection = resolveSysBOUIView(ui, viewKey).metadata.record.relatedCollections?.[key];
  if (!collection) return null;
  const relatedKey = collection.relatedEntityKey ?? collection.entityKey;
  const related = runtime
    ? runtime.entityUIMetadata(relatedKey)
    : allSysBOUIMetadata[relatedKey as keyof typeof allSysBOUIMetadata];
  return resolveSysBOUIRelatedCollection(collection, related ?? undefined);
}

/** Presentation-only formatter. System values use the browser's local timezone, not UTC input controls. */
export function uiEntryDisplayValue(
  value: unknown,
  format: string = 'text',
  language: MetadataLanguage = 'EN',
): string {
  if (value === undefined || value === null || value === '') return '—';
  if (value === '@CM.ProviderEmailVerified' || value === '@CM.ProviderEmailNotVerified')
    return resolveMetadataText(value, language);
  if (format === 'date' || format === 'datetime' || format === 'datetime-elapsed')
    return uiLocalTemporalText(value, format, language);
  if (typeof value === 'object') {
    if ('name' in value && typeof value.name === 'string') return value.name;
    return '—';
  }
  return String(value);
}

export interface UiEntryRelatedView {
  readonly key: string;
  readonly label: string;
  readonly sortable?: boolean;
  readonly columns: readonly Readonly<{
    field: string;
    label: string;
    sourceField: string;
    format?: string;
    representation?: 'badge';
    nullBadge?: Readonly<{ label: string; title: string }>;
    toneExpression?: string;
    icon?: string;
    localize?: boolean;
  }>[];
  readonly layout: 'panel-list' | 'table-list';
  readonly emptyText: string;
}
export function uiEntryRelatedViews(
  collection: SysBOUIRelatedCollectionMetadata,
  language: MetadataLanguage,
  runtime?: UiRuntimeCatalogue,
): readonly UiEntryRelatedView[] {
  const views = collection.relatedListViews ?? {};
  const list = Object.keys(views).length
    ? Object.entries(views)
    : ([[collection.relatedListView ?? 'default', collection]] as const);
  return list.flatMap(([key, view]) => {
    const fields = view.fields ?? collection.fields;
    if (!fields) return [];
    const targetKey = collection.relatedEntityKey ?? collection.entityKey;
    const metadata = runtime
      ? runtime.entityMetadata(targetKey)
      : allManatOSObjectMetadata[targetKey as keyof typeof allManatOSObjectMetadata];
    return [
      {
        key,
        sortable: collection.sortable !== false,
        label: resolveMetadataText(view.label ?? key, language),
        layout: view.layout ?? collection.layout ?? 'table-list',
        emptyText: resolveMetadataText(
          view.emptyText ?? collection.emptyText ?? '@UIS.ListNoRelatedEntries',
          language,
        ),
        columns: Object.entries(fields).map(([field, spec]) => ({
          field,
          sourceField: spec.sourceField ?? field,
          ...(spec.format ? { format: spec.format } : {}),
          ...(spec.nullBadge ? { nullBadge: spec.nullBadge } : {}),
          ...((spec.representation ?? (spec.presentation?.tone ? 'badge' : undefined))
            ? { representation: spec.representation ?? ('badge' as const) }
            : {}),
          ...(typeof spec.presentation?.tone === 'object' &&
          spec.presentation.tone &&
          'expression' in spec.presentation.tone
            ? { toneExpression: spec.presentation.tone.expression }
            : {}),
          ...(spec.icon ? { icon: spec.icon } : {}),
          ...(spec.localize ? { localize: true } : {}),
          label: resolveMetadataText(
            spec.label ?? metadata?.fieldDefinition[field]?.label ?? field,
            language,
          ),
        })),
      },
    ];
  });
}

export function uiEntryRelatedCell(
  collection: SysBOUIRelatedCollectionMetadata,
  row: Readonly<Record<string, unknown>>,
  field: string,
  language: MetadataLanguage,
  references: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>> = {},
  sourceField: string = field,
  formatOverride?: string,
  runtime?: UiRuntimeCatalogue,
): string {
  const entityKey = collection.relatedEntityKey ?? collection.entityKey;
  const metadata = runtime
    ? runtime.entityMetadata(entityKey)
    : allManatOSObjectMetadata[entityKey as keyof typeof allManatOSObjectMetadata];
  const fieldSpec = metadata?.fieldDefinition[field];
  const value = row[sourceField];
  if (fieldSpec?.type === 'enum' && typeof value === 'string') {
    const option = resolveEntryOptions(fieldSpec, language, runtime).find(
      (item) => item.value === value,
    );
    if (option) return option.label;
  }
  if (fieldSpec?.type === 'reference' && typeof value === 'string') {
    const match = Object.values(references)
      .flat()
      .find((item) => item.id === value);
    if (match) return String(match.name ?? match.fullName ?? value);
  }
  if (fieldSpec?.type === 'boolean')
    return value === true
      ? resolveMetadataText('@UIS.EntryEnabled', language)
      : resolveMetadataText('@UIS.EntryDisabled', language);
  const format =
    formatOverride ??
    (fieldSpec?.type === 'date' ? 'date' : fieldSpec?.type === 'datetime' ? 'datetime' : 'text');
  return uiEntryDisplayValue(value, format, language);
}

/** Local-data adapter for the existing List presentation. Keep complete data in
 * Entry CTX; sorting and slicing happen before constructing Field/Cell models. */
export const UI_RELATED_PAGE_SIZES = [2, 5, 10, 20, 50, 100] as const;
export interface UiRelatedPageState {
  readonly page?: number;
  readonly pageSize?: number;
  readonly sortField?: string;
  readonly sortDirection?: 'asc' | 'desc';
}
function relatedSortColumn<T extends { field: string }>(
  view: { readonly sortable?: boolean; readonly columns: readonly T[] },
  field: string | undefined,
): T | undefined {
  return view.sortable === false || field === undefined
    ? undefined
    : view.columns.find((column) => column.field === field);
}

/** One local sort rule for ordinary and recursively expanded related lists. */
export function uiNextRelatedSort(
  view: { readonly sortable?: boolean; readonly columns: readonly { field: string }[] },
  state: UiRelatedPageState,
  field: string | undefined,
): Pick<UiRelatedPageState, 'sortField' | 'sortDirection'> | null {
  if (field === undefined || !relatedSortColumn(view, field)) return null;
  return {
    sortField: field,
    sortDirection: state.sortField === field && state.sortDirection === 'asc' ? 'desc' : 'asc',
  };
}

export type UiRelatedPageAction = 'first' | 'previous' | 'next' | 'last' | 'size' | 'sort';

/** A single local paging/sorting transition, independent of the presentation owner. */
export function uiNextRelatedPage(
  view: Pick<UiEntryRelatedView, 'sortable' | 'columns'>,
  state: UiRelatedPageState,
  total: number,
  action: UiRelatedPageAction,
  value?: string,
): UiRelatedPageState | null {
  if (action === 'sort') {
    const sort = uiNextRelatedSort(view, state, value);
    return sort ? { ...sort, page: 1 } : null;
  }
  if (action === 'size') {
    const size = Number(value);
    return UI_RELATED_PAGE_SIZES.some((option) => option === size)
      ? { pageSize: size, page: 1 }
      : null;
  }
  const totalPages = Math.max(1, Math.ceil(total / (state.pageSize ?? 10)));
  const page = Math.min(state.page ?? 1, totalPages);
  const next =
    action === 'first'
      ? 1
      : action === 'last'
        ? totalPages
        : action === 'previous'
          ? page - 1
          : page + 1;
  const nextPage = Math.max(1, Math.min(totalPages, next));
  return state.page === nextPage ? null : { page: nextPage };
}

export function uiSortRelatedRows(
  rows: readonly Readonly<Record<string, unknown>>[],
  view: Pick<UiEntryRelatedView, 'sortable' | 'columns'>,
  state: UiRelatedPageState,
): readonly Readonly<Record<string, unknown>>[] {
  const selected = relatedSortColumn(view, state.sortField);
  return selected
    ? [...rows].sort((left, right) => {
        const a = left[selected.sourceField];
        const b = right[selected.sourceField];
        const compare =
          a == null || b == null
            ? a == null
              ? b == null
                ? 0
                : -1
              : 1
            : typeof a === 'number' && typeof b === 'number'
              ? a - b
              : typeof a === 'boolean' && typeof b === 'boolean'
                ? Number(a) - Number(b)
                : String(a).localeCompare(String(b), 'en-US', {
                    numeric: true,
                    sensitivity: 'base',
                  });
        if (compare) return state.sortDirection === 'desc' ? -compare : compare;
        return String(left['__relationshipId'] ?? left['id'] ?? '').localeCompare(
          String(right['__relationshipId'] ?? right['id'] ?? ''),
        );
      })
    : rows;
}

export function uiEntryRelatedLocalPage(
  rows: readonly Readonly<Record<string, unknown>>[],
  view: UiEntryRelatedView,
  state: UiRelatedPageState,
): {
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly totalPages: number;
} {
  const pageSize = UI_RELATED_PAGE_SIZES.find((size) => size === state.pageSize) ?? 10;
  const total = rows.length;
  const totalPages = Math.ceil(total / pageSize);
  const page = Math.min(Math.max(1, state.page ?? 1), Math.max(1, totalPages));
  const sorted = uiSortRelatedRows(rows, view, state);
  return {
    rows: sorted.slice((page - 1) * pageSize, page * pageSize),
    page,
    pageSize,
    total,
    totalPages,
  };
}

/** Adapt related-view metadata to the canonical List Row/Cell presentation contract.
 * No second formatter, row store or List Surface is created. */
export function uiEntryRelatedListProjection(
  view: UiEntryRelatedView,
  rows: readonly Readonly<Record<string, unknown>>[],
  language: MetadataLanguage = 'EN',
): {
  columns: readonly import('../list/ListMetadata.js').UiListColumn[];
  rows: readonly Record<string, unknown>[];
} {
  return {
    columns: view.columns.map((column) => ({
      field: column.field,
      caption: column.label,
      sortable: view.sortable !== false,
      ...(column.nullBadge ? { nullBadge: column.nullBadge } : {}),
      ...(column.representation ? { representation: column.representation } : {}),
      ...(column.toneExpression ? { toneExpression: column.toneExpression } : {}),
      ...(column.icon ? { icon: column.icon } : {}),
    })),
    rows: rows.map((source) => {
      const row: Record<string, unknown> = { ...source };
      for (const column of view.columns) {
        const value = source[column.sourceField];
        row[column.field] =
          column.localize && typeof value === 'string'
            ? resolveMetadataText(value, language)
            : value;
      }
      return row;
    }),
  };
}
