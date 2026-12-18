import {
  allSysBOMetadata,
  ConflictError,
  ValidationAppError,
  MANATOS_COMPANY,
  effectiveEntityExtensions,
  relationshipCandidateMatches,
  relationshipEndpointIsSet,
  type SysBOEntity,
  type SysBOFieldMetadata,
  type SysBOMetadata,
} from '@manatos/shared/modern';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';

type RecordValue = Readonly<Record<string, unknown>>;

/** Resolve the physical endpoint using the effective BO catalogue. No Entity or
 * Field-name conventions determine the direction, cardinality or owner. */
export function inverseBinding(
  store: InMemoryDataStore,
  entityKey: string,
  field: SysBOFieldMetadata,
) {
  const inverse = field.inverseRelationship;
  if (!inverse || field.type !== 'reference')
    throw new ValidationAppError('Invalid inverse Reference metadata.');
  const source = (
    apiContextRuntime.hasSelectedRuntime()
      ? apiContextRuntime.entityMetadata(inverse.objectKey)
      : allSysBOMetadata[inverse.objectKey as keyof typeof allSysBOMetadata]
  ) as SysBOMetadata<SysBOEntity> | null | undefined;
  const relationship = source?.relationships?.[inverse.relationship];
  const rows = store.collectionForObjectKey(inverse.objectKey);
  if (
    !source ||
    !rows ||
    !relationship ||
    relationship.references.objectKey !== entityKey ||
    relationship.cardinality !== 'one-to-one' ||
    !relationship.fields.length ||
    relationship.fields.length !== relationship.references.fields.length
  )
    throw new ValidationAppError('Inverse Reference endpoint is unavailable or not singular.');
  const target = (
    apiContextRuntime.hasSelectedRuntime()
      ? apiContextRuntime.entityMetadata(entityKey)
      : allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata]
  ) as SysBOMetadata<SysBOEntity> | null | undefined;
  if (!target) throw new ValidationAppError('Inverse Reference target metadata is unavailable.');
  return {
    source,
    relationship,
    rows,
    target,
    key: inverse.relationship,
    sourceObjectKey: source.key,
    targetObjectKey: entityKey,
    inverseCardinality: 'one-to-one' as const,
  };
}

export function linkedRow(
  store: InMemoryDataStore,
  binding: ReturnType<typeof inverseBinding>,
  target: RecordValue,
  rows: ReadonlyMap<string, RecordValue> = binding.rows,
) {
  if (!relationshipEndpointIsSet(binding, 'inverse', target)) return null;
  let linked: RecordValue | null = null;
  for (const row of rows.values()) {
    // Relationship ownership is physical. Compose stored extension values without
    // recursively evaluating the owner's inverse References.
    const source = projectRuntimeStorageRecord(
      store,
      binding.source.key,
      row,
      binding.relationship.fields,
    );
    if (!relationshipCandidateMatches(binding, 'inverse', target, source)) continue;
    if (linked)
      throw new ConflictError(
        'INVERSE_REFERENCE_CARDINALITY',
        'Inverse Reference is not singular.',
        'The relationship has conflicting records.',
      );
    linked = source;
  }
  return linked;
}

/** Project an inverse Reference using exactly the same endpoint mapping as Save. */
export function projectInverseReferences(
  store: InMemoryDataStore,
  entityKey: string,
  fields: Readonly<Record<string, SysBOFieldMetadata>>,
  record: RecordValue,
  committedRows?: (objectKey: string) => ReadonlyMap<string, RecordValue> | null,
): RecordValue {
  let projected = record;
  for (const [key, field] of Object.entries(fields)) {
    if (!field.inverseRelationship || field.type !== 'reference') continue;
    const binding = inverseBinding(store, entityKey, field);
    const rows = committedRows ? committedRows(binding.sourceObjectKey) : binding.rows;
    if (!rows) throw new ValidationAppError('Committed inverse Reference endpoint is unavailable.');
    const linked = linkedRow(store, binding, record, rows);
    projected = { ...projected, [key]: linked?.id ?? null };
  }
  return projected;
}

export function runtimeRecordExtensions(entityKey: string) {
  const platformId = apiContextRuntime.currentPlatformId();
  const platform = MANATOS_COMPANY.platforms.find((candidate) => candidate.id === platformId);
  return platform ? effectiveEntityExtensions(MANATOS_COMPANY, platform, entityKey) : [];
}

/** Compose physical fields before resolving relationship endpoints. Inverse
 * Fields are semantic values even when declared by an extension with storage. */
export function projectRuntimeStorageRecord(
  store: InMemoryDataStore,
  entityKey: string,
  item: RecordValue,
  keys?: readonly string[],
): RecordValue {
  let composed: Record<string, unknown> | undefined;
  const extensions = runtimeRecordExtensions(entityKey);
  for (const extension of extensions) {
    if (!extension.storage) continue;
    const row = store.extensionRecord(extension.storage.collection, String(item.id));
    for (const [key, field] of Object.entries(extension.fieldDefinition)) {
      if (field.persistent === false || field.inverseRelationship || (keys && !keys.includes(key)))
        continue;
      const value = row?.[key];
      if (value !== undefined && value !== null && field.type === 'enum') {
        // Runtime Enum metadata validates the physical payload before projection.
        const enums = apiContextRuntime
          .getContext()
          .getNode('$enums', apiContextRuntime.currentLevel()!);
        const definition = enums?.getChild(field.enum!);
        if (!definition?.getChild('values')?.getChild(String(value)))
          throw new Error(`Invalid stored extension enum value: ${key}`);
      }
      (composed ??= { ...item })[key] = value === undefined ? null : value;
    }
  }
  return composed ?? item;
}

function runtimeRecordFields(
  entityKey: string,
  baseFields: Readonly<Record<string, SysBOFieldMetadata>>,
): Readonly<Record<string, SysBOFieldMetadata>> {
  const effective = apiContextRuntime.hasSelectedRuntime()
    ? apiContextRuntime.entityMetadata(entityKey)
    : null;
  return (effective?.fieldDefinition ?? baseFields) as Record<string, SysBOFieldMetadata>;
}

/** Effective record projection shared by ordinary reads and aggregate revisions. */
export function projectRuntimeRecord(
  store: InMemoryDataStore,
  entityKey: string,
  baseFields: Readonly<Record<string, SysBOFieldMetadata>>,
  item: RecordValue,
): RecordValue {
  return projectInverseReferences(
    store,
    entityKey,
    runtimeRecordFields(entityKey, baseFields),
    projectRuntimeStorageRecord(store, entityKey, item),
  );
}

/** Match stored endpoints before expanding inverse References on matching rows.
 * Unknown or semantic endpoint Fields retain full projection before matching.
 * A caller supplying matchFields must declare every Field read by its predicate.
 * Returned rows always have the complete effective projection. */
export function* matchingRuntimeRecords(
  store: InMemoryDataStore,
  entityKey: string,
  baseFields: Readonly<Record<string, SysBOFieldMetadata>>,
  candidates: Iterable<RecordValue>,
  matches: (record: RecordValue) => boolean,
  matchFields?: readonly string[],
): IterableIterator<RecordValue> {
  const fields = runtimeRecordFields(entityKey, baseFields);
  const storedMatch =
    matchFields !== undefined &&
    matchFields.length > 0 &&
    matchFields.every((key) => {
      const field = fields[key];
      return field && field.persistent !== false && !field.inverseRelationship;
    });
  for (const raw of candidates) {
    const stored = projectRuntimeStorageRecord(store, entityKey, raw);
    if (storedMatch && !matches(stored)) continue;
    const record = projectInverseReferences(store, entityKey, fields, stored);
    if (storedMatch || matches(record)) yield record;
  }
}
