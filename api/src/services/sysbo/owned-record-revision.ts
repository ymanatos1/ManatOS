import {
  allManatOSRelationshipDefinitions,
  allSysBOMetadata,
  isCanonicalGuidFieldValue,
  isOwnedRecordChildRelationship,
  ownedRecordForeignKeys,
  ValidationAppError,
  type SysBOMetadata,
  type SysBOEntity,
} from '@manatos/shared/modern';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import {
  effectiveOwnedRecordBindings,
  hasExclusiveOwnedRecordOwner,
} from './owned-record-ownership.js';
import { projectRuntimeStorageRecord } from './runtime-record-projection.js';

type Metadata = SysBOMetadata<SysBOEntity>;
type Row = Readonly<Record<string, unknown>>;

/** Only persisted business and audit facts enter the opaque aggregate revision.
 * Do not include transient display/calculation state or sensitive field values.
 * Audit facts also detect changes to non-disclosed supporting values. */
function revisionRow(store: InMemoryDataStore, metadata: Metadata, row: Row): Row {
  const canonical = allSysBOMetadata[metadata.key];
  const fields = { ...canonical?.fieldDefinition, ...metadata.fieldDefinition };
  const privateFields = ownedRecordForeignKeys(canonical ?? metadata);
  const keys = Object.values(fields)
    .filter(
      (field) =>
        field.persistent !== false &&
        !field.sensitive &&
        !canonical?.fieldDefinition[field.key]?.sensitive &&
        !field.inverseRelationship &&
        !privateFields.has(field.key),
    )
    .map((field) => field.key);
  const projected = projectRuntimeStorageRecord(store, metadata.key, row, keys);
  return Object.fromEntries(keys.map((key) => [key, projected[key]]));
}

/** Read the persisted ownership graph, not Rich GET's permission-filtered
 * presentation. Even hidden members participate in concurrency protection.
 * The returned facts are used solely as input to the existing revision digest;
 * they must never be serialized into a response or stored in a receipt. */
export function ownedRecordRevisionState(
  store: InMemoryDataStore,
  ownerKey: string,
  ownerId: string,
): unknown {
  const bindings = effectiveOwnedRecordBindings(ownerKey);
  if (!bindings.size) return undefined;
  const owner = store.collectionForObjectKey(ownerKey)?.get(ownerId);
  if (!owner) throw new ValidationAppError('Owned record revision owner is missing.');
  return [...bindings.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, binding]) => {
      const targetId = owner[binding.foreignKey] ?? null;
      if (targetId === null) return [key, null];
      if (!isCanonicalGuidFieldValue(targetId)) return [key, 'invalid', targetId];
      const target = store.collectionForObjectKey(binding.target.key)?.get(targetId);
      if (!target || !hasExclusiveOwnedRecordOwner(store, binding, ownerId, targetId))
        return [key, 'unavailable', targetId];
      const children = allManatOSRelationshipDefinitions
        .filter((definition) => {
          const source = allSysBOMetadata[definition.sourceObjectKey];
          const canonicalTarget = allSysBOMetadata[binding.target.key];
          return (
            !!source &&
            !!canonicalTarget &&
            definition.targetObjectKey === binding.target.key &&
            isOwnedRecordChildRelationship(source, definition.relationship, canonicalTarget)
          );
        })
        .sort(
          (a, b) =>
            a.sourceObjectKey.localeCompare(b.sourceObjectKey) || a.key.localeCompare(b.key),
        )
        .map((definition) => {
          const source = (apiContextRuntime.entityMetadata(definition.sourceObjectKey) ??
            allSysBOMetadata[definition.sourceObjectKey]) as Metadata;
          const rows = store.collectionForObjectKey(definition.sourceObjectKey);
          const foreignKey = definition.relationship.fields[0]!;
          return [
            source.key,
            definition.key,
            rows
              ? [...rows.entries()]
                  .filter(([, row]) => row[foreignKey] === targetId)
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([id, row]) => [id, revisionRow(store, source, row)])
              : 'unavailable',
          ];
        });
      return [key, targetId, revisionRow(store, binding.target, target), children];
    });
}
