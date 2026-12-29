import { ValidationAppError } from '../errors/app-error.js';
import type { SysBOEntity } from '../domain/entities.js';
import type {
  ManatOSCollectionWritePolicy,
  ManatOSRelationshipMetadata,
  SysBOMetadata,
} from './bo/types.js';
import type { SysBOUIRelatedCollectionMetadata, SysBOUIMetadata } from './ui/types.js';
import { isOwnedRecordChildRelationship, type OwnedRecordBinding } from './owned-record.js';
import { resolveSysBOUIView } from './ui/view-resolution.js';
import { evaluateExpression } from '../expressions/evaluator-core.js';
import { recordEvalEnvironment } from '../expressions/record-eval-environment.js';

type Metadata = SysBOMetadata<SysBOEntity>;

export interface RelatedCollectionWriteBinding {
  readonly source: Metadata;
  readonly relationship: ManatOSRelationshipMetadata;
  readonly policy: ManatOSCollectionWritePolicy;
  readonly target?: Metadata;
  readonly targetRelationship?: ManatOSRelationshipMetadata;
}

/** Owner authority is a relationship access path, never a standalone Entity grant. */
export type OwnerCollectionWriteBinding = RelatedCollectionWriteBinding & {
  readonly policy: Extract<ManatOSCollectionWritePolicy, { kind: 'junction' }> & {
    readonly authority: 'owner';
  };
  readonly target: Metadata;
  readonly targetRelationship: ManatOSRelationshipMetadata;
};

export function isOwnerCollectionWriteBinding(
  binding: RelatedCollectionWriteBinding,
): binding is OwnerCollectionWriteBinding {
  return (
    binding.policy.kind === 'junction' &&
    binding.policy.authority === 'owner' &&
    !!binding.target &&
    !!binding.targetRelationship
  );
}

/** Metadata collection union across all resolved UI views; query identity is view-independent. */
export function declaredRelatedCollections(
  ui: SysBOUIMetadata,
): Map<string, SysBOUIRelatedCollectionMetadata> {
  const result = new Map<string, SysBOUIRelatedCollectionMetadata>();
  const keys = new Set([ui.defaultUIView ?? 'main', ...Object.keys(ui.uiViews ?? {})]);
  for (const viewKey of keys) {
    const collections = resolveSysBOUIView(ui, viewKey).metadata.record.relatedCollections ?? {};
    for (const [key, collection] of Object.entries(collections)) {
      const previous = result.get(key);
      if (
        previous &&
        (previous.entityKey !== collection.entityKey ||
          previous.relatedEntityKey !== collection.relatedEntityKey ||
          JSON.stringify(previous.source) !== JSON.stringify(collection.source))
      )
        throw new Error(`Conflicting related collection '${ui.key}.${key}' across views.`);
      result.set(key, collection);
    }
  }
  return result;
}

/** Resolve a declared inverse relationship from the effective catalogue. */
export function resolveRelatedCollectionRelationshipKey(
  ownerKey: string,
  collection: SysBOUIRelatedCollectionMetadata,
  relationships: Readonly<Record<string, ManatOSRelationshipMetadata>>,
): string | null {
  const source = collection.source;
  if (!source) return null;
  const candidates = Object.entries(relationships).filter(
    ([key, relationship]) =>
      relationship.references.objectKey === ownerKey &&
      (source.relationshipKey
        ? key === source.relationshipKey
        : relationship.fields.length === 1 &&
          relationship.fields[0] === source.filterField &&
          relationship.references.fields[0] === (source.currentField ?? 'id')),
  );
  if (candidates.length !== 1)
    throw new ValidationAppError('Invalid canonical related collection relationship.');
  return candidates[0]![0];
}

/** Resolve structural write metadata, never operation authorization. */
export function resolveRelatedCollectionWriteBinding(
  ownerKey: string,
  collection: SysBOUIRelatedCollectionMetadata,
  metadataFor: (key: string) => Metadata | null | undefined,
  ownedScope?: OwnedRecordBinding,
): RelatedCollectionWriteBinding | null {
  if (collection.source?.kind !== 'entity-query') return null;
  const source = metadataFor(collection.entityKey);
  if (!source) return null;
  const key = resolveRelatedCollectionRelationshipKey(
    ownerKey,
    collection,
    source.relationships ?? {},
  );
  const relationship = key === null ? undefined : source.relationships?.[key];
  const policy = relationship?.policies?.collectionWrite;
  if (!relationship || !policy) return null;
  if (relationship.cardinality !== 'many-to-one')
    throw new ValidationAppError('Invalid writable collection binding.');
  if (policy.kind === 'children') {
    // The usual direct collection surface must never acquire owner authority
    // merely because an internal child's metadata advertises it.
    if (ownedScope) {
      if (
        ownedScope.target.key !== ownerKey ||
        !isOwnedRecordChildRelationship(source, relationship, ownedScope.target)
      )
        return null;
    } else if (policy.authority === 'owner') return null;
    if (collection.relatedEntityKey && collection.relatedEntityKey !== source.key)
      throw new ValidationAppError('Invalid writable child collection.');
    return { source, relationship, policy };
  }
  if (ownedScope) return null; // Only private children are admitted in this scope.
  const targetRelationship = source.relationships?.[policy.targetRelationship];
  const target = targetRelationship && metadataFor(targetRelationship.references.objectKey);
  if (
    !targetRelationship ||
    !target ||
    target.key !== collection.relatedEntityKey ||
    targetRelationship.cardinality !== 'many-to-one' ||
    targetRelationship.fields.some((field) => relationship.fields.includes(field))
  )
    throw new ValidationAppError('Invalid writable junction collection.');
  if (
    policy.authority === 'owner' &&
    (source.exposure !== 'internal' || target.exposure !== 'internal')
  )
    throw new ValidationAppError('Owner-scoped collection requires internal supporting records.');
  return { source, relationship, policy, target, targetRelationship };
}

export type RelatedRecordIdentity = NonNullable<
  Extract<ManatOSCollectionWritePolicy, { kind: 'junction' }>['resolveOrCreate']
>;

/** Canonical natural identity of a related record, independent of persistence or UI. */
export function relatedRecordIdentity(
  identity: RelatedRecordIdentity,
  values: Readonly<Record<string, unknown>>,
): unknown {
  return identity.keyExpression
    ? evaluateExpression(
        identity.keyExpression,
        values,
        values,
        { source: 'other', purpose: 'resolve related canonical identity' },
        { environment: recordEvalEnvironment },
      )
    : identity.inputFields
        .map((field) =>
          String(values[field] ?? '')
            .trim()
            .replace(/\s+/g, ' ')
            .toLocaleLowerCase(),
        )
        .join('\u001f');
}
