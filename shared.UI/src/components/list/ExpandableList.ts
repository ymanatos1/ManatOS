import {
  resolveMetadataText,
  type MetadataLanguage,
  type SysBOUIRelatedNestedRowsMetadata,
} from '@manatos/shared/modern';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';
import {
  uiEntryRelatedListProjection,
  uiEntryRelatedViews,
  uiSortRelatedRows,
  type UiRelatedPageState,
} from '../entry/EntrySections.js';

/** No work or state is allocated for ordinary lists. Nested rows are already authorized
 * and supplied with the parent; projection happens only when expanded. */
export function uiNestedListRows(
  definition: SysBOUIRelatedNestedRowsMetadata,
  row: Readonly<Record<string, unknown>>,
): readonly Readonly<Record<string, unknown>>[] {
  const children = row[definition.sourceKey];
  return Array.isArray(children) ? children : [];
}

export function uiNestedListProjection(
  definition: SysBOUIRelatedNestedRowsMetadata,
  row: Readonly<Record<string, unknown>>,
  language: MetadataLanguage,
  runtime?: UiRuntimeCatalogue,
  sort: UiRelatedPageState = {},
) {
  const view = uiEntryRelatedViews(
    {
      label: '',
      entityKey: definition.entityKey,
      fields: definition.fields,
      layout: 'table-list',
      sortable: definition.sortable !== false,
    },
    language,
    runtime,
  )[0]!;
  const source = uiNestedListRows(definition, row);
  const projection = uiEntryRelatedListProjection(view, source, language);
  const rowDefinitions = new Map<
    Readonly<Record<string, unknown>>,
    SysBOUIRelatedNestedRowsMetadata
  >();
  const grouping = definition.grouping;
  const rows: Readonly<Record<string, unknown>>[] = [];
  const groups = new Map<string, Readonly<Record<string, unknown>>[]>();
  const usedIds = new Set(source.flatMap((item) => [item['id'], item['__relationshipId']]));
  // First declared group wins; each source record appears exactly once, in source order
  // within its group. The heading exists only in this presentation projection.
  const memberships = new Map<string, string>();
  if (grouping) {
    for (const [key, group] of Object.entries(grouping.groups)) {
      for (const member of group.members) {
        if (!memberships.has(member)) memberships.set(member, key);
      }
    }
  }
  const groupDefinition: SysBOUIRelatedNestedRowsMetadata = {
    sourceKey: '__nestedGroupRows',
    entityKey: definition.entityKey,
    fields: definition.fields,
    sortable: definition.sortable !== false,
    ...(definition.nestedRows ? { nestedRows: definition.nestedRows } : {}),
  };
  for (const [index, item] of source.entries()) {
    const projected = projection.rows[index]!;
    const member = grouping ? item[grouping.keyField] : undefined;
    const key = typeof member === 'string' ? memberships.get(member) : undefined;
    if (grouping && key !== undefined) {
      let children = groups.get(key);
      if (!children) {
        children = [];
        groups.set(key, children);
        let id = `group:${key}`;
        while (usedIds.has(id)) id = `:${id}`;
        usedIds.add(id);
        const heading = {
          id,
          [grouping.labelField]: resolveMetadataText(grouping.groups[key]!.label, language),
          [groupDefinition.sourceKey]: children,
        };
        rows.push(heading);
        rowDefinitions.set(heading, groupDefinition);
      }
      children.push(item);
    } else {
      rows.push(projected);
      if (definition.nestedRows && uiNestedListRows(definition.nestedRows, item).length)
        rowDefinitions.set(
          projected,
          definition.sortable === false
            ? { ...definition.nestedRows, sortable: false }
            : definition.nestedRows,
        );
    }
  }
  return {
    rows: uiSortRelatedRows(
      rows,
      {
        ...view,
        columns: view.columns.map((column) => ({ ...column, sourceField: column.field })),
      },
      sort,
    ),
    rowDefinitions,
    sortable: view.sortable !== false,
    columns: projection.columns,
  };
}
