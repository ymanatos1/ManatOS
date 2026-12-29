import type { ManatOSRelationshipMetadata, SysBOMetadata } from './bo/types.js';
import { relationshipForField } from './bo/relationships.js';

/** The structural metadata shared by canonical and effective Entity catalogues. */
type Metadata = Pick<
  SysBOMetadata<Record<string, unknown>>,
  'key' | 'fieldDefinition' | 'relationships' | 'exposure'
>;
type MetadataReader<T extends Metadata> = (key: string) => T | null | undefined;

export interface OwnedRecordBinding<T extends Metadata = Metadata> {
  readonly owner: T;
  readonly relationshipKey: string;
  readonly relationship: ManatOSRelationshipMetadata;
  readonly foreignKey: string;
  readonly target: T;
}

function invalid(owner: string, relationship: string, reason: string): never {
  throw new Error(`Invalid owned-record relationship ${owner}.${relationship}: ${reason}`);
}

/** Lifecycle FKs are private even when the target subsystem is ineffective.
 * Ordinary Field projections, reference catalogues and draft inputs must not
 * disclose them. The scoped resource is the public representation. */
export function ownedRecordForeignKeys(
  metadata: Pick<Metadata, 'relationships'>,
): ReadonlySet<string> {
  return new Set(
    Object.values(metadata.relationships ?? {})
      .filter((relationship) => relationship.policies?.ownedRecord === true)
      .flatMap((relationship) => relationship.fields),
  );
}

/** Resolves structure and effective availability, not access to a particular record. */
export function resolveOwnedRecordBinding<T extends Metadata>(
  ownerKey: string,
  relationshipKey: string,
  metadataFor: MetadataReader<T>,
): OwnedRecordBinding<T> | null {
  const owner = metadataFor(ownerKey);
  const relationship =
    owner?.relationships && Object.hasOwn(owner.relationships, relationshipKey)
      ? owner.relationships[relationshipKey]
      : undefined;
  if (!owner || relationship?.policies?.ownedRecord !== true) return null;
  const target = metadataFor(relationship.references.objectKey);
  if (!target) return null; // An ineffective subsystem is not an empty owned record.

  const foreignKey = relationship.fields[0];
  const field = foreignKey ? owner.fieldDefinition[foreignKey] : undefined;
  const id = target.fieldDefinition.id;
  if (
    !foreignKey ||
    relationship.fields.length !== 1 ||
    relationship.references.fields.length !== 1 ||
    relationship.references.fields[0] !== 'id' ||
    relationship.cardinality !== 'one-to-one' ||
    relationship.sourceFilterExpression ||
    relationship.selection ||
    relationship.requiredSubsystems?.length ||
    relationship.policies.delete?.action !== 'restrict' ||
    relationship.policies.collectionWrite ||
    !field ||
    field.type !== 'reference' ||
    field.nullable !== true ||
    field.required === true ||
    field.unique !== true ||
    field.readOnly !== true ||
    field.applicationManaged !== true ||
    field.persistent === false ||
    field.generated ||
    field.inverseRelationship ||
    field.calculation ||
    (field.createDefaultValue !== undefined && field.createDefaultValue !== null) ||
    relationshipForField(owner, foreignKey)?.relationshipKey !== relationshipKey ||
    target.exposure !== 'internal' ||
    id?.type !== 'guid' ||
    id.generated !== true ||
    id.unique !== true ||
    id.persistent === false
  ) {
    invalid(ownerKey, relationshipKey, 'expected a nullable managed unique FK to a private Entity');
  }

  return { owner, relationshipKey, relationship, foreignKey, target };
}

/** A child is private to the admitted owned target; this is not an authorization grant. */
export function isOwnedRecordChildRelationship(
  source: Metadata,
  relationship: ManatOSRelationshipMetadata,
  target: Metadata,
): boolean {
  const policy = relationship.policies?.collectionWrite;
  const foreignKey = relationship.fields[0];
  const field = foreignKey ? source.fieldDefinition[foreignKey] : undefined;
  return (
    source.key !== target.key &&
    source.exposure === 'internal' &&
    target.exposure === 'internal' &&
    relationship.references.objectKey === target.key &&
    relationship.cardinality === 'many-to-one' &&
    relationship.references.fields.length === 1 &&
    relationship.references.fields[0] === 'id' &&
    relationship.fields.length === 1 &&
    !relationship.sourceFilterExpression &&
    !relationship.selection &&
    field?.type === 'reference' &&
    field.nullable === false &&
    field.required === true &&
    !field.calculation &&
    field.readOnly === true &&
    field.applicationManaged === true &&
    field.persistent !== false &&
    !field.generated &&
    !field.inverseRelationship &&
    policy?.kind === 'children' &&
    policy.authority === 'owner' &&
    policy.remove === 'delete' &&
    !policy.allowAttach &&
    relationship.policies?.delete?.action === 'cascade'
  );
}

/** Validate the physical ownership graph against the complete canonical catalogue,
 * including inactive subsystems and value objects. Only one owned-record level
 * and its immediate private children are admitted; no arbitrary graph writes.
 */
export function validateOwnedRecordDeclarations(
  objects: Readonly<Record<string, Metadata>>,
  entities: Readonly<Record<string, Metadata>>,
): void {
  const metadataFor = (key: string) => (Object.hasOwn(entities, key) ? entities[key] : undefined);
  const bindings: OwnedRecordBinding[] = [];
  for (const owner of Object.values(objects)) {
    for (const [key, relationship] of Object.entries(owner.relationships ?? {})) {
      if (relationship.policies?.ownedRecord !== true) continue;
      const binding = resolveOwnedRecordBinding(owner.key, key, metadataFor);
      if (!binding) invalid(owner.key, key, 'ownership requires two canonical Entities');
      bindings.push(binding);
    }
  }

  const ownedTargets = new Set(bindings.map(({ target }) => target.key));
  const ownedRoots = new Set(bindings.map(({ owner }) => owner.key));
  for (const { owner, relationshipKey } of bindings) {
    if (ownedTargets.has(owner.key))
      invalid(owner.key, relationshipKey, 'cyclic or deeper ownership is unsupported');
  }

  const privateChildren = new Set<string>();
  for (const source of Object.values(objects)) {
    for (const [key, relationship] of Object.entries(source.relationships ?? {})) {
      const policy = relationship.policies?.collectionWrite;
      const target = metadataFor(relationship.references.objectKey);
      if (policy?.kind === 'children' && policy.authority === 'owner') {
        if (
          !target ||
          !ownedTargets.has(target.key) ||
          !metadataFor(source.key) ||
          !isOwnedRecordChildRelationship(source, relationship, target) ||
          ownedTargets.has(source.key) ||
          ownedRoots.has(source.key) ||
          privateChildren.has(source.key)
        )
          invalid(source.key, key, 'invalid private child ownership');
        privateChildren.add(source.key);
      } else if (
        ownedTargets.has(relationship.references.objectKey) &&
        relationship.policies?.ownedRecord !== true
      ) {
        invalid(source.key, key, 'a private record cannot be referenced outside its owning path');
      }
    }
  }
}
