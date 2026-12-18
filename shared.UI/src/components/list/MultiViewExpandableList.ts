import {
  resolveMetadataText,
  type MetadataLanguage,
  type SysBOUIRelatedCollectionMetadata,
  type SysBOUIRelatedNestedRowsMetadata,
} from '@manatos/shared/modern';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';
import {
  uiEntryRelatedListProjection,
  uiEntryRelatedLocalPage,
  uiEntryRelatedViews,
  uiNextRelatedPage,
  type UiRelatedPageAction,
  type UiRelatedPageState,
} from '../entry/EntrySections.js';
import {
  uiRelatedMultiViewProjector,
  type UiRelatedProjectionRows,
} from './RelatedMultiViewProjections.js';

export interface UiMultiViewExpandableInput {
  readonly collection: SysBOUIRelatedCollectionMetadata;
  readonly rows: UiRelatedProjectionRows;
  /** Physical presentation owner, not a business record ID. */
  readonly owner: string;
  readonly language: MetadataLanguage;
  readonly runtime?: UiRuntimeCatalogue;
  readonly loading?: boolean;
  readonly complete?: boolean;
}

export interface UiMultiViewSelection {
  readonly owner: string;
  readonly label: string;
  readonly choices: readonly Readonly<{ key: string; label: string }>[];
  readonly selected: string;
  readonly disabled: boolean;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(value);
const isLabel = (value: unknown): value is string => typeof value === 'string' && !!value.trim();

/** Validate the extension's metadata, without eagerly traversing inactive row data. */
function validNestedRows(value: unknown): value is SysBOUIRelatedNestedRowsMetadata {
  const seen = new Set<unknown>();
  for (let node = value; node !== undefined; node = node['nestedRows']) {
    if (
      !isRecord(node) ||
      seen.has(node) ||
      seen.size >= 32 ||
      !isLabel(node['sourceKey']) ||
      !isLabel(node['entityKey']) ||
      !isRecord(node['fields']) ||
      !Object.keys(node['fields']).length ||
      !Object.values(node['fields']).every(isRecord) ||
      (node['sortable'] !== undefined && typeof node['sortable'] !== 'boolean')
    )
      return false;
    seen.add(node);
    const grouping = node['grouping'];
    if (
      grouping !== undefined &&
      (!isRecord(grouping) ||
        !isLabel(grouping['keyField']) ||
        !isLabel(grouping['labelField']) ||
        !Object.hasOwn(node['fields'], grouping['labelField']) ||
        !isRecord(grouping['groups']) ||
        !Object.values(grouping['groups']).every(
          (group) =>
            isRecord(group) &&
            isLabel(group['label']) &&
            Array.isArray(group['members']) &&
            group['members'].every(isLabel),
        ))
    )
      return false;
  }
  return seen.size > 0;
}

function validRows(
  rows: unknown,
  nested?: SysBOUIRelatedNestedRowsMetadata,
): rows is UiRelatedProjectionRows {
  if (!Array.isArray(rows)) return false;
  const ids = new Set<string>();
  for (const row of rows) {
    if (!isRecord(row)) return false;
    const id = row['__relationshipId'] ?? row['id'];
    if (!isLabel(id) || ids.has(id)) return false;
    ids.add(id);
    if (nested) {
      const children = row[nested.sourceKey];
      if (children != null && !validRows(children, nested.nestedRows)) return false;
    }
  }
  return true;
}

/** Compatible refreshes retain row state, but changed relationship/entity shape does not. */
function nestedIdentity(definition: SysBOUIRelatedNestedRowsMetadata): readonly unknown[] {
  const result: unknown[] = [];
  for (
    let node: SysBOUIRelatedNestedRowsMetadata | undefined = definition;
    node;
    node = node.nestedRows
  )
    result.push([
      node.entityKey,
      node.sourceKey,
      node.grouping?.keyField,
      node.grouping?.labelField,
    ]);
  return result;
}

export function uiRelatedMultiViewOwner(instanceId: string, collectionKey: string): string {
  return JSON.stringify([instanceId, collectionKey]);
}

function resolvePresentation(
  input: UiMultiViewExpandableInput,
  previous: UiMultiViewExpandablePresentation | null,
  requested: string | undefined,
  page: UiRelatedPageState,
) {
  try {
    const { collection, rows, language, owner, runtime, loading, complete } = input;
    const definition = collection.multiView;
    if (
      !definition ||
      !isRecord(definition.modes) ||
      !isLabel(definition.label) ||
      !isKey(definition.defaultMode) ||
      !Object.hasOwn(definition.modes, definition.defaultMode) ||
      !Array.isArray(rows) ||
      !isLabel(owner)
    )
      return null;
    const views = uiEntryRelatedViews(collection, language, runtime);
    const modes = Object.entries(definition.modes);
    if (modes.length < 2 || modes.length > 32) return null;
    for (const [key, mode] of modes) {
      if (
        !isKey(key) ||
        !isRecord(mode) ||
        !isLabel(mode.label) ||
        !isKey(mode.projection) ||
        !uiRelatedMultiViewProjector(mode.projection) ||
        !isLabel(mode.view) ||
        !views.some((view) => view.key === mode.view) ||
        (mode.sourceKey !== undefined && !isLabel(mode.sourceKey)) ||
        (mode.projection === 'children' && !mode.sourceKey) ||
        !validNestedRows(mode.nestedRows ?? collection.nestedRows)
      )
        return null;
    }
    const selected =
      previous?.selector.owner === owner && requested && Object.hasOwn(definition.modes, requested)
        ? requested
        : definition.defaultMode;
    const mode = definition.modes[selected]!;
    const view = views.find((item) => item.key === mode.view)!;
    const nestedRows = mode.nestedRows ?? collection.nestedRows!;
    // Remount the existing child table at a genuine projection or physical owner boundary.
    const entityKey = collection.relatedEntityKey ?? collection.entityKey;
    const identity = JSON.stringify([
      owner,
      selected,
      mode.projection,
      mode.sourceKey,
      mode.view,
      entityKey,
      nestedIdentity(nestedRows),
    ]);
    const selectedPage = previous?.identity === identity ? page : {};
    const sortField = selectedPage.sortField;
    const state =
      view.sortable === false ||
      (sortField && !view.columns.some((column) => column.field === sortField))
        ? { page: selectedPage.page, pageSize: selectedPage.pageSize }
        : selectedPage;
    const source = uiRelatedMultiViewProjector(mode.projection)!(rows, mode, language, runtime);
    if (!validRows(source, nestedRows)) return null;
    const paging = uiEntryRelatedLocalPage(source, view, state);
    const selector: UiMultiViewSelection = {
      owner,
      label: resolveMetadataText(definition.label, language),
      choices: modes.map(([key, item]) => ({
        key,
        label: resolveMetadataText(item.label, language),
      })),
      selected,
      disabled: loading === true,
    };
    return {
      identity,
      selector,
      state,
      view,
      entityKey,
      nestedRows: collection.sortable === false ? { ...nestedRows, sortable: false } : nestedRows,
      // Alternative synthetic rows have no independent record navigation contract.
      rowViewVisible: collection.rowViewVisible !== false && mode.projection === 'source',
      paging,
      list: uiEntryRelatedListProjection(view, paging.rows, language),
      emptyText:
        complete === false
          ? resolveMetadataText('@CM.RelatedCollectionIncomplete', language)
          : view.emptyText,
    };
  } catch {
    // Reject malformed declarations without keeping the former projection visible.
    return null;
  }
}

export interface UiMultiViewExpandablePresentation {
  readonly identity: string;
  readonly selector: UiMultiViewSelection;
  readonly state: UiRelatedPageState;
  readonly view: ReturnType<typeof uiEntryRelatedViews>[number];
  readonly entityKey: string;
  readonly nestedRows: SysBOUIRelatedNestedRowsMetadata;
  readonly rowViewVisible: boolean;
  readonly paging: ReturnType<typeof uiEntryRelatedLocalPage>;
  readonly list: ReturnType<typeof uiEntryRelatedListProjection>;
  readonly emptyText: string;
}

/** A local, disposable third-level owner. No CTX writes or resource requests. */
export class UiMultiViewExpandableList {
  private input?: UiMultiViewExpandableInput;
  private value: UiMultiViewExpandablePresentation | null = null;

  get presentation(): UiMultiViewExpandablePresentation | null {
    return this.value;
  }

  update(input: UiMultiViewExpandableInput): UiMultiViewExpandablePresentation | null {
    this.input = input;
    return this.resolve(this.value?.selector.selected, this.value?.state ?? {});
  }

  select(key: string): UiMultiViewExpandablePresentation | null {
    const current = this.value;
    if (
      !current ||
      current.selector.disabled ||
      key === current.selector.selected ||
      !current.selector.choices.some((mode) => mode.key === key)
    )
      return current;
    return this.resolve(key, {});
  }

  page(action: UiRelatedPageAction, value?: string): UiMultiViewExpandablePresentation | null {
    const current = this.value;
    if (!current || current.selector.disabled) return current;
    if (!['first', 'previous', 'next', 'last', 'size', 'sort'].includes(action)) return current;
    if (action === 'sort' && current.paging.total < 2) return current;
    const next = uiNextRelatedPage(
      current.view,
      current.state,
      current.paging.total,
      action,
      value,
    );
    return next ? this.resolve(current.selector.selected, { ...current.state, ...next }) : current;
  }

  dispose(): void {
    this.input = undefined;
    this.value = null;
  }

  private resolve(key: string | undefined, page: UiRelatedPageState) {
    return (this.value = this.input
      ? resolvePresentation(this.input, this.value, key, page)
      : null);
  }
}
