import {
  equivalentCalculatedValue,
  isCanonicalGuidFieldValue,
  ownedRecordForeignKeys,
  isRecordSavingField,
  prepareSysBOCreateDefaults,
  resolveOwnedRecordBinding,
  resolveRelatedCollectionWriteBinding,
  declaredRelatedCollections,
  type SysBOUIMetadata,
  type SysBOUIRelatedCollectionMetadata,
  type RelatedCollectionWriteBinding,
  type OwnedRecordBinding,
  type SysBOMetadata,
  type SysBOEntity,
  type OwnedRecordSavingIntent,
} from '@manatos/shared/modern';
import type { UiEntryLevel } from './EntryContentRuntime.js';
import { deriveEntryFieldState, entryFieldOptionAllowed } from './EntryEditState.js';
import {
  collectionItemDraftModified,
  collectionItemBinding,
  collectionItemMembers,
  collectionChildIdentityState,
  inlineItemField,
  type UiCollectionItemDraft,
} from './CollectionItemEditor.js';
import { normalizeUiFieldEditValue } from '../fields/field-types.js';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';

type Row = Readonly<Record<string, unknown>>;
type Metadata = SysBOMetadata<SysBOEntity>;
type Collections = NonNullable<UiEntryLevel['data']['relatedCollections']>;

/** A single native Entry owns these resources. A null record is known absent
 * only when ready; unavailable resources contain no authorized record values.
 * The native host materializes original/current as typed Field branches. */
export interface UiOwnedRecordResource {
  readonly entityKey: string;
  readonly status: 'ready' | 'unavailable' | 'forbidden';
  readonly writeAllowed: boolean;
  readonly original: Row | null;
  readonly current: Row | null;
  readonly relatedCollections: Collections;
  readonly collectionItemDraft?: UiCollectionItemDraft;
}
export type UiOwnedRecordResources = Readonly<Record<string, UiOwnedRecordResource>>;

function object(value: unknown): value is Row {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function unavailableOwnedRecord(
  entityKey: string,
  status: 'forbidden' | 'unavailable' = 'unavailable',
): UiOwnedRecordResource {
  return {
    entityKey,
    status,
    writeAllowed: false,
    original: null,
    current: null,
    relatedCollections: {},
  };
}

/** Retire private data as soon as its authorization projection is invalidated. */
export function unavailableOwnedRecords(
  resources?: UiOwnedRecordResources,
  status: 'forbidden' | 'unavailable' = 'unavailable',
): UiOwnedRecordResources {
  return Object.fromEntries(
    Object.entries(resources ?? {}).map(([key, resource]) => [
      key,
      unavailableOwnedRecord(resource.entityKey, status),
    ]),
  );
}

/** Resolve the response by admitted relationship, never by a returned Entity key.
 * Incomplete/malformed projections are unavailable, not a removable null target. */
export function decodeOwnedRecordResources(
  ownerKey: string,
  raw: unknown,
  metadataFor: (key: string) => Metadata | null | undefined,
  decodeCollections: (
    binding: OwnedRecordBinding<Metadata>,
    value: unknown,
    present: boolean,
  ) => Collections,
): UiOwnedRecordResources {
  const result: Record<string, UiOwnedRecordResource> = Object.create(null);
  const owner = metadataFor(ownerKey);
  for (const [key, relationship] of Object.entries(owner?.relationships ?? {})) {
    if (relationship.policies?.ownedRecord !== true) continue;
    const binding = resolveOwnedRecordBinding(ownerKey, key, metadataFor);
    if (!binding) continue; // An ineffective relationship has no resource.
    const unavailable = () => unavailableOwnedRecord(binding.target.key);
    const projection = object(raw) && Object.hasOwn(raw, key) ? raw[key] : undefined;
    if (!object(projection) || projection.status !== 'ready') {
      result[key] = unavailableOwnedRecord(
        binding.target.key,
        object(projection) && projection.status === 'forbidden' ? 'forbidden' : 'unavailable',
      );
      continue;
    }
    const record = projection.record;
    if (
      (record !== null && (!object(record) || !isCanonicalGuidFieldValue(record.id))) ||
      typeof projection.writeAllowed !== 'boolean' ||
      !object(projection.relatedCollections) ||
      (record === null && Object.keys(projection.relatedCollections).length)
    ) {
      result[key] = unavailable();
      continue;
    }
    const ownedFields = ownedRecordForeignKeys(binding.target);
    if (
      record !== null &&
      Object.keys(record).some(
        (field) =>
          !Object.hasOwn(binding.target.fieldDefinition, field) ||
          binding.target.fieldDefinition[field]?.sensitive ||
          ownedFields.has(field),
      )
    ) {
      result[key] = unavailable();
      continue;
    }
    let relatedCollections: Collections;
    try {
      relatedCollections = decodeCollections(
        binding,
        projection.relatedCollections,
        record !== null,
      );
    } catch {
      // Invalid scoped collection metadata cannot publish a partial private record.
      result[key] = unavailable();
      continue;
    }
    if (
      Object.keys(relatedCollections).length !==
        Object.keys(projection.relatedCollections).length ||
      Object.values(relatedCollections).some(
        (collection) => !collection.complete || !!collection.error,
      )
    ) {
      result[key] = unavailable();
      continue;
    }
    result[key] = {
      entityKey: binding.target.key,
      status: 'ready',
      // Admit the aggregate only when the server authorizes its complete scope.
      writeAllowed:
        projection.writeAllowed &&
        Object.values(relatedCollections).every((collection) => collection.writeAllowed === true),
      original: structuredClone(record),
      current: structuredClone(record),
      relatedCollections,
    };
  }
  return result;
}

/** Changes in private Fields and membership count even when the ordinary
 * owner Fields have not changed. No second dirty ledger is maintained. */
export function ownedRecordModified(resource: UiOwnedRecordResource): boolean {
  return (
    resource.status === 'ready' &&
    (!equivalentCalculatedValue(resource.original, resource.current) ||
      collectionItemDraftModified(resource.collectionItemDraft) ||
      Object.values(resource.relatedCollections).some(
        (collection) => collection.pendingRows !== undefined,
      ))
  );
}

export function ownedRecordsModified(resources?: UiOwnedRecordResources): boolean {
  return Object.values(resources ?? {}).some(ownedRecordModified);
}

export function ownedRecordFieldState(
  binding: OwnedRecordBinding<Metadata>,
  resource: UiOwnedRecordResource,
  runtime?: UiRuntimeCatalogue,
) {
  if (resource.status !== 'ready' || !resource.current) return null;
  const mode = !resource.writeAllowed ? 'view' : resource.original ? 'edit' : 'create';
  const derived = deriveEntryFieldState(
    binding.target.key,
    resource.original ?? resource.current,
    resource.current,
    mode,
    { create: resource.writeAllowed, update: resource.writeAllowed },
    undefined,
    undefined,
    undefined,
    runtime,
  );
  return {
    ...derived,
    fields: Object.fromEntries(
      Object.entries(derived.fields).map(([field, state]) => {
        const definition = binding.target.fieldDefinition[field];
        return [
          field,
          {
            ...state,
            editable:
              state.editable &&
              inlineItemField(definition) &&
              !definition.calculation &&
              Object.hasOwn(resource.current!, field),
          },
        ];
      }),
    ),
  };
}

/** Initialize a private record without allocating an ID or manufacturing a
 * lifecycle FK. Context-dependent defaults require an authorized server preview. */
export function initializeOwnedRecord(binding: OwnedRecordBinding<Metadata>): Row {
  const ordinary = Object.values(binding.target.fieldDefinition).filter(
    (field) => isRecordSavingField(field) && field.persistent !== false,
  );
  if (
    ordinary.some(
      (field) =>
        field.calculation ||
        !inlineItemField(field) ||
        (field.createDefaultValue && typeof field.createDefaultValue === 'object'),
    )
  ) {
    throw new Error('Unsupported private record draft fields or defaults.');
  }
  const defaults = prepareSysBOCreateDefaults({
    name: binding.target.name,
    fieldDefinition: Object.fromEntries(ordinary.map((field) => [field.key, field])),
  });
  return Object.fromEntries(ordinary.map((field) => [field.key, defaults[field.key] ?? null]));
}

/** Only ordinary scalar Field values may be edited here. The owner and
 * supporting-record permissions are admitted by the Entry before this call. */
export function editOwnedRecordField(
  binding: OwnedRecordBinding<Metadata>,
  resource: UiOwnedRecordResource,
  field: string,
  value: unknown,
  runtime?: UiRuntimeCatalogue,
): UiOwnedRecordResource | null {
  const definition = binding.target.fieldDefinition[field];
  if (
    !resource.current ||
    !resource.writeAllowed ||
    !inlineItemField(definition) ||
    definition.calculation ||
    value === undefined ||
    !Object.hasOwn(resource.current, field)
  )
    return null;
  const state = ownedRecordFieldState(binding, resource, runtime)?.fields[field];
  if (!state?.editable || !state.visible || !entryFieldOptionAllowed(state, value, definition.type))
    return null;
  // Keep the same in-progress Field values as ordinary Entry editing. Normalize
  // admitted values at the Save boundary; the current draft may be invalid.
  if (equivalentCalculatedValue(resource.current[field], value)) return resource;
  return { ...resource, current: { ...resource.current, [field]: structuredClone(value) } };
}

/** Project only canonical scalar inputs, never the private identity, lifecycle
 * FK, system Fields or derived values. Recovery keeps raw draft values; Save
 * normalizes separately with the same Field helpers as the ordinary Entry. */
export function ownedRecordDraftFields(
  binding: OwnedRecordBinding<Metadata>,
  resource: UiOwnedRecordResource,
): Row {
  if (!resource.current) return {};
  const result: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(resource.current)) {
    if (resource.original && equivalentCalculatedValue(resource.original[field], value)) continue;
    const definition = binding.target.fieldDefinition[field];
    if (!inlineItemField(definition) || definition.calculation || value === undefined)
      throw new Error('Unsupported private record draft Field.');
    result[field] = value;
  }
  if (
    resource.original &&
    Object.keys(resource.original).some((field) => !Object.hasOwn(resource.current!, field))
  )
    throw new Error('Private record draft has an incomplete Field set.');
  return result;
}

/** One owned-resource intent within the ordinary immutable Entry submission.
 * Local child keys and all presentation state remain in CTX, never in the payload. */
export function ownedRecordSavingIntent(
  binding: OwnedRecordBinding<Metadata>,
  resource: UiOwnedRecordResource,
  collections: ReturnType<typeof ownedRecordCollections>,
  runtime?: UiRuntimeCatalogue,
): OwnedRecordSavingIntent | null {
  if (resource.status !== 'ready' || !resource.writeAllowed || resource.collectionItemDraft)
    throw new Error('Private record Saving is unavailable.');
  if (!resource.current) return null;
  const state = ownedRecordFieldState(binding, resource, runtime);
  if (!state?.aggregate.valid) throw new Error('Invalid private record draft.');
  const record: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(ownedRecordDraftFields(binding, resource))) {
    const definition = binding.target.fieldDefinition[field]!;
    if (resource.original && !state.fields[field]?.editable)
      throw new Error('Private record Field is no longer editable.');
    // Preserve explicit nulls, including dates cleared from a default, but
    // omit untouched non-nullable optional placeholders on Create.
    if (!resource.original && value === null && definition.nullable !== true) continue;
    if (!resource.original && !state.fields[field]?.editable) continue;
    record[field] = normalizeUiFieldEditValue(definition, value);
  }
  if (
    Object.keys(resource.relatedCollections).length !== collections.size ||
    [...collections.keys()].some((key) => !Object.hasOwn(resource.relatedCollections, key))
  )
    throw new Error('Private collection projection is incomplete.');
  const relatedCollections: Record<string, { rows: readonly Row[] }> = {};
  for (const [key, collection] of Object.entries(resource.relatedCollections)) {
    if (
      !collection.complete ||
      collection.loading ||
      collection.error ||
      collection.draftBaselineRows !== undefined
    )
      throw new Error('Private collection is incomplete.');
    if (collection.pendingRows === undefined) continue;
    const child = collectionItemBinding(collections.get(key)?.binding ?? null);
    if (!child || child.kind !== 'children' || collection.writeAllowed !== true)
      throw new Error('Private collection Saving is unavailable.');
    collectionChildIdentityState(collection.pendingRows, 1, collection);
    collectionItemMembers(
      child,
      collection.rows,
      collection.pendingRows,
      collection.pendingRowKeys,
    );
    relatedCollections[key] = { rows: collection.pendingRows };
  }
  return { record, ...(Object.keys(relatedCollections).length ? { relatedCollections } : {}) };
}

/** Revert membership intent, preserving the authorized loaded membership.
 * A pending removal is represented only by current:null, not by deleting
 * individual children before the owning Entry Save. */
export function resetOwnedRecord(resource: UiOwnedRecordResource): UiOwnedRecordResource {
  const loaded = { ...resource };
  delete loaded.collectionItemDraft;
  return {
    ...loaded,
    current: resource.original === null ? null : structuredClone(resource.original),
    relatedCollections:
      resource.original === null
        ? {}
        : Object.fromEntries(
            Object.entries(resource.relatedCollections).map(([key, collection]) => {
              const projection = { ...collection };
              delete projection.pendingRows;
              delete projection.pendingRowKeys;
              delete projection.draftBaselineRows;
              return [key, projection];
            }),
          ),
  };
}

/** One metadata-driven catalogue for the scope, shared by loading, editing
 * and native Field construction. Only canonical private-child bindings enter. */
export function ownedRecordCollections(
  binding: OwnedRecordBinding<Metadata>,
  ui: SysBOUIMetadata | null | undefined,
  metadataFor: (key: string) => Metadata | null | undefined,
): Map<
  string,
  { definition: SysBOUIRelatedCollectionMetadata; binding: RelatedCollectionWriteBinding }
> {
  if (!ui) return new Map();
  return new Map(
    [...declaredRelatedCollections(ui)].flatMap(([key, definition]) => {
      const collection = resolveRelatedCollectionWriteBinding(
        binding.target.key,
        definition,
        metadataFor,
        binding,
      );
      return collection ? [[key, { definition, binding: collection }] as const] : [];
    }),
  );
}
