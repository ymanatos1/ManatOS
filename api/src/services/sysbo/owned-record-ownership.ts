import {
  allManatOSRelationshipDefinitions,
  allSysBOMetadata,
  ownedRecordForeignKeys,
  resolveRelatedCollectionWriteBinding,
  resolveOwnedRecordBinding,
  resolveRelatedCollectionRelationshipKey,
  ValidationAppError,
  type SysBOMetadata,
  type SysBOEntity,
  type SysBOUIRelatedCollectionMetadata,
  type OwnedRecordBinding,
  type RelatedCollectionWriteBinding,
} from '@manatos/shared/modern';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';

/** Legacy CRUD and workspace commands do not own the private lifecycle.
 * Check canonical metadata even when the target subsystem is not selected.
 * The prepared ordinary Save writer receives these values only from its
 * admitted relationship plan, never from the public record payload. */
export function assertNoOwnedRecordInputs(
  metadata: Pick<SysBOMetadata<SysBOEntity>, 'relationships'>,
  values: Readonly<Record<string, unknown>>,
): void {
  if ([...ownedRecordForeignKeys(metadata)].some((field) => Object.hasOwn(values, field)))
    throw new ValidationAppError('Private relationship values require their owning Entry Save.');
}

/** Admit only relationships whose owner and target are effective in the
 * selected runtime. A dormant physical FK is not a loaded null resource. */
export function effectiveOwnedRecordBindings(ownerKey: string) {
  type Metadata = SysBOMetadata<SysBOEntity>;
  const metadataFor = (key: string) => apiContextRuntime.entityMetadata(key) as Metadata | null;
  const result = new Map<string, OwnedRecordBinding<Metadata>>();
  // Ownership is declared on canonical physical Entities. Skip ordinary
  // Entities (and calls with no selected runtime) without resolving CTX data.
  if (!apiContextRuntime.hasSelectedRuntime()) return result;
  for (const [key, relationship] of Object.entries(
    allSysBOMetadata[ownerKey]?.relationships ?? {},
  )) {
    if (relationship.policies?.ownedRecord !== true) continue;
    const binding = resolveOwnedRecordBinding(ownerKey, key, metadataFor);
    if (binding) result.set(key, binding);
  }
  return result;
}

/**
 * Resolve actual incoming ownership from the complete physical catalogue,
 * not the request's effective platform. Inactive subsystems can still hold
 * references. Call inside the caller's committed-read or Save transaction
 * boundary; never cache the storage Maps across either boundary.
 */
export function hasExclusiveOwnedRecordOwner(
  store: InMemoryDataStore,
  binding: OwnedRecordBinding,
  ownerId: string,
  targetId: string,
): boolean {
  return ownedRecordOwnerIndex(store, binding, new Set([targetId]))?.get(targetId) === ownerId;
}

/** A target scheduled for removal must already be detached from every owner,
 * including owners outside the selected runtime. Missing storage fails closed. */
export function hasNoOwnedRecordOwner(
  store: InMemoryDataStore,
  binding: OwnedRecordBinding,
  targetId: string,
): boolean {
  const owners = ownedRecordOwnerIndex(store, binding, new Set([targetId]));
  return owners !== null && !owners.has(targetId);
}

/**
 * Resolve ownership of the requested target IDs in one traversal of the whole
 * physical catalogue. An absent key has no owner; a null value has a conflicting
 * owner (duplicate ownership or a different owning relationship); a string is
 * the sole owner through the requested binding. Missing physical storage
 * invalidates the entire lookup. The same check serves single-record lifecycle
 * operations and bulk reads; no persistent secondary registry or cross-request
 * cache is introduced. Use only inside the current read/transaction boundary.
 */
export function ownedRecordOwnerIndex(
  store: InMemoryDataStore,
  binding: OwnedRecordBinding,
  targetIds: ReadonlySet<string>,
): ReadonlyMap<string, string | null> | null {
  const owners = new Map<string, string | null>();
  for (const definition of allManatOSRelationshipDefinitions) {
    if (
      definition.targetObjectKey !== binding.target.key ||
      definition.relationship.policies?.ownedRecord !== true
    )
      continue;
    const records = store.collectionForObjectKey(definition.sourceObjectKey);
    const field = definition.relationship.fields[0];
    if (!records || !field) return null;
    const sameBinding =
      definition.sourceObjectKey === binding.owner.key &&
      definition.key === binding.relationshipKey;
    for (const [id, record] of records) {
      const targetId = record[field];
      if (typeof targetId !== 'string' || !targetIds.has(targetId)) continue;
      owners.set(targetId, sameBinding && !owners.has(targetId) ? id : null);
    }
  }
  return owners;
}

/** Resolve every physical private child relationship exactly once, through the
 * same effective collection declarations used for Entry loading and Saving.
 * Missing or ineffective projections must never imply empty membership. */
export function ownedRecordCollectionBindings(
  scope: OwnedRecordBinding,
  available: ReadonlyMap<string, SysBOUIRelatedCollectionMetadata>,
): Map<string, RelatedCollectionWriteBinding> {
  const ownerKey = scope.target.key;
  const expected = allManatOSRelationshipDefinitions.filter(
    (definition) =>
      definition.targetObjectKey === ownerKey &&
      definition.relationship.policies?.collectionWrite?.kind === 'children' &&
      definition.relationship.policies.collectionWrite.authority === 'owner',
  );
  const admitted = new Set<string>();
  const result = new Map<string, RelatedCollectionWriteBinding>();
  for (const [key, collection] of available) {
    const writable = resolveRelatedCollectionWriteBinding(
      ownerKey,
      collection,
      (entityKey) =>
        apiContextRuntime.entityMetadata(entityKey) as SysBOMetadata<SysBOEntity> | null,
      scope,
    );
    if (!writable) continue;
    const relationshipKey = resolveRelatedCollectionRelationshipKey(
      ownerKey,
      collection,
      writable.source.relationships ?? {},
    );
    const identity = JSON.stringify([writable.source.key, relationshipKey]);
    if (admitted.has(identity))
      throw new ValidationAppError('Ambiguous private collection declaration.');
    admitted.add(identity);
    result.set(key, writable);
  }
  if (
    admitted.size !== expected.length ||
    expected.some(
      (definition) => !admitted.has(JSON.stringify([definition.sourceObjectKey, definition.key])),
    )
  )
    throw new ValidationAppError('Private collection projection is incomplete.');
  return result;
}
