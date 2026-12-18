import {
  ConflictError,
  NotFoundError,
  ValidationAppError,
  isRecordSavingField,
  entryPolicyRequired,
  relationshipCandidateMatches,
  relationshipEndpointIsSet,
  type SysBOFieldMetadata,
} from '@manatos/shared/modern';
import { inverseBinding, linkedRow, projectRuntimeRecord } from './runtime-record-projection.js';
import { activePlatformEntryFields } from '../../auth/platform-policy.js';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import {
  referenceCandidateApplies,
  referenceSourceApplies,
  assertSavingReferencePolicies,
} from './reference-policy.js';

type RecordValue = Readonly<Record<string, unknown>>;

export type InverseReferenceWriter = (
  sourceKey: string,
  sourceId: string,
  changes: Readonly<Record<string, unknown>>,
) => Promise<void>;

/** Apply a singular inverse association inside the caller's independent Save
 * transaction. The writer is the existing authorized domain-service path. */
export async function saveInverseReferences(
  store: InMemoryDataStore,
  entityKey: string,
  fields: Readonly<Record<string, SysBOFieldMetadata>>,
  target: RecordValue,
  values: RecordValue,
  write: InverseReferenceWriter,
): Promise<void> {
  for (const [key, desired] of Object.entries(values)) {
    const field = fields[key];
    if (
      !field ||
      !isRecordSavingField(field) ||
      !field.inverseRelationship ||
      (desired !== null && typeof desired !== 'string')
    )
      throw new ValidationAppError('Invalid inverse Reference value.');
    const binding = inverseBinding(store, entityKey, field);
    const { source, relationship, rows } = binding;
    const effectiveTarget = projectRuntimeRecord(store, entityKey, fields, target);
    if (!relationshipEndpointIsSet(binding, 'inverse', effectiveTarget))
      throw new ValidationAppError('Inverse Reference target has no complete identity.');
    for (const sourceField of relationship.fields) {
      const definition = source.fieldDefinition[sourceField];
      if (
        !definition ||
        !isRecordSavingField(definition) ||
        definition.persistent === false ||
        definition.inverseRelationship
      )
        throw new ValidationAppError('Inverse Reference owner is not writable.');
    }
    const linked = linkedRow(store, binding, effectiveTarget);
    const raw = desired === null ? null : rows.get(desired);
    if (desired !== null && !raw) throw new NotFoundError('Reference', desired);
    const next = raw ? projectRuntimeRecord(store, source.key, source.fieldDefinition, raw) : null;
    if (
      next &&
      (!referenceCandidateApplies(relationship, source, next, binding.target, effectiveTarget) ||
        !referenceSourceApplies(
          relationship,
          next,
          `${source.key}.${field.inverseRelationship.relationship}`,
        ) ||
        (relationship.fields.some(
          (sourceField) => next[sourceField] != null && next[sourceField] !== '',
        ) &&
          !relationshipCandidateMatches(binding, 'inverse', effectiveTarget, next)))
    )
      throw new ConflictError(
        'INVERSE_REFERENCE_INELIGIBLE',
        'Inverse Reference is unavailable or already associated.',
        'Select an eligible, unlinked record.',
      );
    if (linked?.id === next?.id) continue;
    if (linked) {
      const changes = Object.fromEntries(
        relationship.fields.map((sourceField) => [sourceField, null]),
      );
      const policy = activePlatformEntryFields(store, source.key);
      const proposed = policy
        ? { ...projectRuntimeRecord(store, source.key, source.fieldDefinition, linked), ...changes }
        : linked;
      if (
        relationship.fields.some((sourceField) => {
          const definition = source.fieldDefinition[sourceField]!;
          return (
            definition.nullable === false ||
            entryPolicyRequired(definition, policy?.(sourceField, 'edit', proposed))
          );
        })
      )
        throw new ValidationAppError('Inverse Reference cannot be unlinked.');
      await write(source.key, String(linked.id), changes);
    }
    if (next) {
      const changes = Object.fromEntries(
        relationship.fields.map((sourceField, index) => [
          sourceField,
          effectiveTarget[relationship.references.fields[index]!],
        ]),
      );
      await write(source.key, String(next.id), changes);
      const saved = rows.get(String(next.id));
      if (!saved) throw new ValidationAppError('Inverse Reference owner disappeared.');
      await assertSavingReferencePolicies(
        store,
        source,
        projectRuntimeRecord(store, source.key, source.fieldDefinition, saved),
        next,
        changes,
      );
    }
    if ((linkedRow(store, binding, effectiveTarget)?.id ?? null) !== desired)
      throw new ValidationAppError('Inverse Reference was not persisted.');
  }
}
