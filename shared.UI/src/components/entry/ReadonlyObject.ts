import {
  allManatOSObjectMetadata,
  equivalentCalculatedValue,
  enumItemsForField,
  resolveMetadataText,
  allManatOSValueObjectMetadata,
  allSysBOUIMetadata,
  resolveSysBOUIView,
  tabContentKeys,
  type MetadataLanguage,
} from '@manatos/shared/modern';
import { createMessagePopupDefinition } from '../../popups/messages/definitions.js';
import { uiEntryReadOnlyRepresentation, type UiEntryFieldPresentation } from './EntryMetadata.js';
import { createUiFieldBehavior } from '../fields/registry.js';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';
import type { Ctx2UiSurfaceRuntime } from '../../runtime/surface/ctx2-surface-runtime.js';
import { uiInvocationEntityKey } from '../../runtime/surface/invocation.js';
import { assertUiRecoveryInvocation } from '../../runtime/surface/recovery.js';
import type {
  UiRecoveryRecord,
  UiSurfaceRecoveryCapability,
} from '../../runtime/surface/recovery.js';
import { uiEntryRelatedCollection } from './EntrySections.js';

/** Value-object row projection belongs to the value-object popup, not Entry tab composition. */
export interface UiReadonlyObjectFieldRow {
  readonly field: string;
  readonly label: string;
  readonly text: string;
  readonly type: string;
  readonly icon?: string;
  readonly tone?: string;
}
function projectReadonlyObjectFields(
  entityKey: string,
  fields: readonly string[],
  record: Readonly<Record<string, unknown>> | null,
  language: MetadataLanguage,
  viewKey?: string,
  runtime?: UiRuntimeCatalogue,
): readonly UiReadonlyObjectFieldRow[] {
  const metadata = runtime
    ? runtime.entityMetadata(entityKey)
    : allManatOSObjectMetadata[entityKey as keyof typeof allManatOSObjectMetadata];
  const ui = runtime
    ? runtime.entityUIMetadata(entityKey)
    : allSysBOUIMetadata[entityKey as keyof typeof allSysBOUIMetadata];
  if (!metadata || !ui || !record) return [];
  const overrides = resolveSysBOUIView(ui, viewKey).metadata.record.fieldOverrides;
  return fields.flatMap((key) => {
    const spec = metadata.fieldDefinition[key];
    if (!spec || spec.sensitive) return [];
    const presentation =
      overrides?.[key]?.presentation ??
      ui.relatedListViews?.[ui.relatedListView ?? 'default']?.fields[key]?.presentation;
    const value = record[key];
    const behavior = createUiFieldBehavior(entityKey, key, runtime);
    const options =
      spec.type === 'enum'
        ? (runtime ? (runtime.enumItems(spec.enum ?? '') ?? []) : enumItemsForField(spec)).map(
            (item) => ({
              value: String(item.value),
              label: resolveMetadataText(item.label ?? String(item.value), language),
              ...(item.icon ? { icon: item.icon } : {}),
            }),
          )
        : undefined;
    const field: UiEntryFieldPresentation = {
      entityKey,
      field: key,
      language,
      label: resolveMetadataText(overrides?.[key]?.label ?? spec.label ?? key, language),
      type: spec.type,
      required: spec.required === true,
      readOnly: true,
      visible: true,
      dirty: false,
      valid: true,
      issues: [],
      text: behavior.formatText(value, language),
      value,
      ...(options ? { options } : {}),
    };
    const display = uiEntryReadOnlyRepresentation(
      field,
      'summary',
      record,
      [],
      viewKey,
      undefined,
      presentation,
      undefined,
      runtime,
    );
    return [
      {
        field: key,
        label: field.label,
        text: display.text,
        type: spec.type,
        ...(display.tone ? { tone: display.tone } : {}),
        ...(display.icon ? { icon: display.icon } : {}),
      },
    ];
  });
}

/** Readonly value objects are not made into fake SysBO CRUD entities. */
export function uiIsValueObject(key: string): boolean {
  return Object.hasOwn(allManatOSValueObjectMetadata, key);
}

export function uiReadonlyObjectRows(
  objectKey: string,
  record: Readonly<Record<string, unknown>>,
  language: MetadataLanguage,
  runtime?: UiRuntimeCatalogue,
) {
  if (!uiIsValueObject(objectKey)) return [];
  const ui = runtime
    ? runtime.entityUIMetadata(objectKey)
    : allSysBOUIMetadata[objectKey as keyof typeof allSysBOUIMetadata];
  const metadata = runtime
    ? runtime.entityMetadata(objectKey)
    : allManatOSObjectMetadata[objectKey as keyof typeof allManatOSObjectMetadata];
  if (!ui || !metadata) return [];
  const tabs = resolveSysBOUIView(ui, ui.defaultUIView).metadata.record.tabs;
  const declared = [...new Set(tabs.flatMap((tab) => tabContentKeys(tab.content)))];
  const fields = declared.filter(
    (field) => metadata.fieldDefinition[field] && !metadata.fieldDefinition[field].sensitive,
  );
  return projectReadonlyObjectFields(
    objectKey,
    fields,
    record,
    language,
    ui.defaultUIView,
    runtime,
  );
}

export function uiReadonlyObjectPopupDefinition(objectKey: string, runtime?: UiRuntimeCatalogue) {
  if (!uiIsValueObject(objectKey)) throw new Error('Unknown readonly value object.');
  const metadata = runtime
    ? runtime.entityMetadata(objectKey)
    : allManatOSValueObjectMetadata[objectKey as keyof typeof allManatOSValueObjectMetadata];
  if (!metadata) throw new Error('Unknown readonly value object.');
  const caption = metadata.label;
  const base = createMessagePopupDefinition('message.alert', caption, [
    { id: 'ok', label: '@CM.Ok' },
  ]);
  return {
    ...base,
    id: 'semantic.readonlyObject',
    recovery: 'recoverable',
    presentation: { content: 'readonly-object' },
    view: {
      ...base.view!,
      title: { title: caption, subtitle: '', icon: 'bi-person-badge' },
      content: [],
    },
  } as const;
}

/** The viewer is a clean business Surface. Its parent collection is the
 * reopening authority; the original popup's raw record is never serialized. */
export function uiReadonlyObjectRecoveryCapability(
  parent: Ctx2UiSurfaceRuntime | null | undefined,
  params: () => Readonly<Record<string, unknown>>,
  runtime: UiRuntimeCatalogue,
): UiSurfaceRecoveryCapability {
  const state = (): UiRecoveryRecord => {
    const { objectKey, record, collectionKey } = params();
    if (
      !parent?.isActive ||
      typeof objectKey !== 'string' ||
      !uiIsValueObject(objectKey) ||
      typeof collectionKey !== 'string' ||
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record)
    )
      throw new Error('Readonly object recovery source unavailable');
    const recordId = (record as Record<string, unknown>)['id'];
    const entityKey = uiInvocationEntityKey(
      parent.level.getNode('.control.invocation.entityName')?.getValue(),
    );
    const view = parent.level.getNode('.state.entry.uiViewKey')?.getValue();
    const collection =
      entityKey &&
      uiEntryRelatedCollection(
        entityKey,
        collectionKey,
        typeof view === 'string' ? view : undefined,
        runtime,
      );
    if (
      !collection ||
      (collection.relatedEntityKey ?? collection.entityKey) !== objectKey ||
      typeof recordId !== 'string'
    )
      throw new Error('Readonly object recovery source changed');
    const resource = parent.nodes.data
      .getChild('relatedCollections')
      ?.getChild(collectionKey)
      ?.snapshotValue() as { rows?: unknown; loading?: boolean; error?: unknown } | undefined;
    if (!resource || resource.loading || resource.error || !Array.isArray(resource.rows))
      throw new Error('Readonly object recovery collection unavailable');
    const rows = resource.rows.filter(
      (row) => row && typeof row === 'object' && row.id === recordId,
    );
    if (rows.length !== 1 || !equivalentCalculatedValue(rows[0], record))
      throw new Error('Readonly object recovery record unavailable');
    return { objectKey, collectionKey, recordId };
  };
  const verify = (expected: UiRecoveryRecord): boolean => {
    try {
      return equivalentCalculatedValue(state(), expected);
    } catch {
      return false;
    }
  };
  return {
    capture: () => {
      try {
        const source = state();
        return {
          status: 'captured',
          snapshot: {
            invocation: { kind: 'semantic.readonlyObject', ...source },
            state: source,
            hasChanges: false,
          },
        };
      } catch {
        return { status: 'blocked', reason: 'incomplete-state' };
      }
    },
    apply: (expected, opening) => {
      assertUiRecoveryInvocation({ kind: 'semantic.readonlyObject', ...expected }, opening);
      if (!verify(expected))
        throw new Error('Readonly object recovery requires its current authorized parent row');
    },
    verify,
  };
}
