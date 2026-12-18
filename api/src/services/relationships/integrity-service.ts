import {
  ConflictError,
  allManatOSObjectMetadata,
  allManatOSRelationshipDefinitions,
  relationshipCandidateMatches,
  inverseRelationshipCardinality,
  relationshipEndpointIsSet,
  relationshipsReferencing,
  type ResolvedRelationshipDefinition,
  type ManatOSRelationshipDeleteAction,
  type ManatOSRelationshipConfirmationPolicy,
  type SysBOEntity,
} from '@manatos/shared/modern';

import { apiContextRuntime } from '../../context/api-context-runtime.js';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import { projectRuntimeStorageRecord } from '../sysbo/runtime-record-projection.js';

/** An authenticated deletion of a creator-owned root does not authorize its dependents. */
export type RelatedDeleteAuthorization = (
  action: 'delete' | 'update',
  entityKey: string,
  record: SysBOEntity,
) => Promise<void>;

export interface DeleteImpactItem {
  objectKey: string;
  objectName: string;
  relationship: string;
  count: number;
  action: ManatOSRelationshipDeleteAction;
  confirmation: ManatOSRelationshipConfirmationPolicy;
}

export interface RelationshipRepairReport {
  repaired: number;
  unresolved: Array<{
    objectKey: string;
    recordId: string;
    relationship: string;
    referencedObjectKey: string;
  }>;
}

export interface DeleteImpactPlan {
  targetObjectKey: string;
  targetId: string;
  canExecute: boolean;
  requiresConfirmation: boolean;
  impacts: readonly DeleteImpactItem[];
}

export interface SavingDeleteRecord {
  readonly objectKey: string;
  readonly id: string;
}

export interface SavingDeleteEffect {
  readonly target: SavingDeleteRecord;
  readonly source: SavingDeleteRecord;
  readonly relationship: ResolvedRelationshipDefinition;
  readonly action: ManatOSRelationshipDeleteAction;
  readonly confirmation: ManatOSRelationshipConfirmationPolicy;
}

export interface SavingDeletePlan {
  readonly records: readonly SavingDeleteRecord[];
  readonly effects: readonly SavingDeleteEffect[];
}

export const savingDeleteKey = ({ objectKey, id }: SavingDeleteRecord): string =>
  `${objectKey}:${id}`;

type ObjectMetadata = (typeof allManatOSObjectMetadata)[keyof typeof allManatOSObjectMetadata];

/**
 * Generic referential-integrity planner/executor driven entirely by canonical
 * relationship metadata. It deliberately knows nothing about SysBOUser or any
 * other particular entity. The current in-memory adapter exposes collections
 * by metadata key; future SQL adapters can implement the same planning contract
 * using database metadata/query primitives.
 */
export class RelationshipIntegrityService {
  constructor(private readonly store: InMemoryDataStore) {}

  previewDelete(targetObjectKey: string, targetId: string): DeleteImpactPlan {
    const impacts = this.directImpacts(targetObjectKey, targetId);
    return {
      targetObjectKey,
      targetId,
      canExecute: impacts.every((impact) => impact.action !== 'restrict'),
      requiresConfirmation: impacts.some((impact) => impact.confirmation === 'confirm'),
      impacts,
    };
  }

  async applyDeletePolicies(
    targetObjectKey: string,
    targetId: string,
    authorize?: RelatedDeleteAuthorization,
  ): Promise<void> {
    await this.applyRecursive(targetObjectKey, targetId, new Set<string>(), authorize);
  }

  /** Resolve the complete deletion closure before applying any consequence. This
   * path is for independent Saving: the caller authorizes every indirect mutation
   * and uses normal record persistence, rather than raw-map cascades. Physical
   * relationships outside the active platform must still protect shared storage. */
  planSavingDeletes(roots: readonly SavingDeleteRecord[]): SavingDeletePlan {
    const records = new Map(roots.map((root) => [savingDeleteKey(root), root]));
    const effects: SavingDeleteEffect[] = [];
    // Map iteration includes newly discovered records, and deduplicates cycles.
    for (const target of records.values()) {
      for (const definition of this.savingReferencesTo(target.objectKey)) {
        const policy = definition.relationship.policies?.delete ?? { action: 'restrict' as const };
        for (const [id] of this.matchingEntries(definition, target.objectKey, target.id, true)) {
          const source = { objectKey: definition.sourceObjectKey, id };
          effects.push({
            target,
            source,
            relationship: definition,
            action: policy.action,
            confirmation: policy.confirmation ?? 'inherit',
          });
          if (policy.action === 'cascade' || policy.action === 'unlink') {
            const key = savingDeleteKey(source);
            if (!records.has(key)) records.set(key, source);
          }
        }
      }
    }
    // Restrict prohibits a surviving dependent; an explicitly/cascadingly deleted
    // dependent leaves no reference in the final atomic state.
    if (
      effects.some(
        (effect) => effect.action === 'restrict' && !records.has(savingDeleteKey(effect.source)),
      )
    )
      throw new ConflictError(
        'DELETE_RESTRICTED_BY_RELATIONSHIP',
        'Related deletion is restricted.',
        'A related record prevents deletion.',
      );
    return { records: [...records.values()], effects };
  }

  /** Check even relationships that had no matches during planning: a domain
   * update or calculation must not introduce a new dangling endpoint. */
  assertSavingDeletionComplete(
    target: SavingDeleteRecord,
    previous: Readonly<Record<string, unknown>>,
  ): void {
    for (const definition of this.savingReferencesTo(target.objectKey)) {
      if (definition.relationship.policies?.delete?.action === 'retain') continue;
      if (this.hasSavingDependent(definition, previous))
        throw new ConflictError(
          'DELETE_RESTRICTED_BY_RELATIONSHIP',
          'Related deletion left a dependent Reference.',
          'A related record prevents deletion.',
        );
    }
  }

  /** A deletion policy is not permission to change a referenced key. Only
   * permit an endpoint change when no surviving row still uses the old tuple. */
  assertSavingEndpointIntegrity(
    objectKey: string,
    previous: Readonly<Record<string, unknown>>,
    current: Readonly<Record<string, unknown>>,
  ): void {
    for (const definition of this.savingReferencesTo(objectKey)) {
      if (
        definition.relationship.references.fields.every((key) =>
          Object.is(previous[key], current[key]),
        ) ||
        !relationshipEndpointIsSet(definition, 'inverse', previous)
      )
        continue;
      if (this.hasSavingDependent(definition, previous))
        throw new ConflictError(
          'RECORD_SAVE_REFERENCED_ENDPOINT_CONFLICT',
          'Record Saving would leave a dependent Reference.',
          'A related record prevents changing this referenced value.',
        );
    }
  }

  private hasSavingDependent(
    definition: ResolvedRelationshipDefinition,
    endpoint: Readonly<Record<string, unknown>>,
  ): boolean {
    const source = this.store.collectionForObjectKey(definition.sourceObjectKey);
    if (!source) return false;
    for (const row of source.values()) {
      if (
        relationshipCandidateMatches(
          definition,
          'inverse',
          endpoint,
          projectRuntimeStorageRecord(
            this.store,
            definition.sourceObjectKey,
            row,
            definition.relationship.fields,
          ),
        )
      )
        return true;
    }
    return false;
  }

  /** Include active effective relationships, including new declarations, while
   * retaining canonical relationships belonging to inactive subsystems. */
  private savingReferencesTo(objectKey: string): ResolvedRelationshipDefinition[] {
    const target = allManatOSObjectMetadata[objectKey];
    if (!target) return [];
    const result: ResolvedRelationshipDefinition[] = [];
    for (const source of Object.values(allManatOSObjectMetadata)) {
      const effective = apiContextRuntime.entityMetadata(source.key) as unknown as
        ResolvedRelationshipDefinition['source'] | null;
      const owner = effective ?? source;
      const relationships = { ...source.relationships, ...effective?.relationships };
      for (const [key, relationship] of Object.entries(relationships)) {
        if (relationship.references.objectKey !== objectKey) continue;
        result.push({
          key,
          sourceObjectKey: owner.key,
          targetObjectKey: objectKey,
          source: owner,
          target,
          relationship,
          inverseCardinality: inverseRelationshipCardinality(relationship.cardinality),
        });
      }
    }
    return result;
  }

  /**
   * Startup/maintenance integrity pass. It repairs historical orphans using the
   * same metadata policy that would have prevented them during deletion. This
   * is intentionally generic, so an orphan External Identity is not treated as
   * a special SysBOUser case.
   */
  repairOrphanedReferences(): RelationshipRepairReport {
    let repaired = 0;
    const unresolved: RelationshipRepairReport['unresolved'] = [];

    for (const definition of allManatOSRelationshipDefinitions) {
      const source = this.store.collectionForObjectKey(definition.sourceObjectKey);
      const target = this.store.collectionForObjectKey(definition.targetObjectKey);
      if (!source || !target) continue;
      const targetRecords = [...target.values()];

      for (const [recordId, record] of [...source.entries()]) {
        if (!relationshipEndpointIsSet(definition, 'forward', record)) continue;
        const targetExists = targetRecords.some((candidate) =>
          relationshipCandidateMatches(definition, 'forward', record, candidate),
        );
        if (targetExists) continue;

        const policy = definition.relationship.policies?.delete ?? { action: 'restrict' as const };
        if (policy.action === 'retain') {
          // Semantic/non-destructive relationships may legitimately outlive
          // their target configuration (for example an External Identity
          // retained while its provider configuration is removed).
          continue;
        }
        if (policy.action === 'cascade' || policy.action === 'unlink') {
          source.delete(recordId);
          repaired += 1;
          continue;
        }
        if (policy.action === 'set-null') {
          for (const field of definition.relationship.fields) record[field] = null;
          repaired += 1;
          continue;
        }

        unresolved.push({
          objectKey: definition.sourceObjectKey,
          recordId,
          relationship: definition.key,
          referencedObjectKey: definition.targetObjectKey,
        });
      }
    }

    return { repaired, unresolved };
  }

  private async applyRecursive(
    targetObjectKey: string,
    targetId: string,
    active: Set<string>,
    authorize?: RelatedDeleteAuthorization,
  ): Promise<void> {
    const visitKey = `${targetObjectKey}:${targetId}`;
    if (active.has(visitKey)) return;
    active.add(visitKey);

    try {
      for (const entry of this.referencesTo(targetObjectKey)) {
        const collection = this.store.collectionForObjectKey(entry.sourceObjectKey);
        if (!collection) continue;

        const matching = this.matchingEntries(entry, targetObjectKey, targetId);
        if (matching.length === 0) continue;

        const policy = entry.relationship.policies?.delete ?? {
          action: 'restrict' as const,
          confirmation: 'inherit' as const,
        };
        if (policy.action === 'restrict') {
          throw new ConflictError(
            'DELETE_RESTRICTED_BY_RELATIONSHIP',
            `Delete blocked by ${(entry.source as ObjectMetadata).pluralLabel}.`,
            `${matching.length} related ${(entry.source as ObjectMetadata).pluralLabel} reference this record through '${entry.key}'.`,
          );
        }

        for (const [dependentId, record] of matching) {
          if (policy.action === 'retain') {
            // Semantic/non-destructive relationships may legitimately outlive
            // their target configuration (for example an External Identity
            // retained while its provider configuration is removed).
            continue;
          }
          if (policy.action === 'cascade' || policy.action === 'unlink') {
            if (authorize)
              await authorize('delete', entry.sourceObjectKey, record as unknown as SysBOEntity);
            await this.applyRecursive(entry.sourceObjectKey, dependentId, active, authorize);
            this.store.deleteRecordExtensions(entry.sourceObjectKey, dependentId);
            collection.delete(dependentId);
            continue;
          }

          if (policy.action === 'set-null') {
            if (authorize)
              await authorize('update', entry.sourceObjectKey, record as unknown as SysBOEntity);
            for (const field of entry.relationship.fields) record[field] = null;
          }
        }
      }
    } finally {
      active.delete(visitKey);
    }
  }

  private directImpacts(targetObjectKey: string, targetId: string): DeleteImpactItem[] {
    const result: DeleteImpactItem[] = [];
    for (const entry of this.referencesTo(targetObjectKey)) {
      const collection = this.store.collectionForObjectKey(entry.sourceObjectKey);
      if (!collection) continue;
      const count = this.matchingEntries(entry, targetObjectKey, targetId).length;
      if (count === 0) continue;

      const policy = entry.relationship.policies?.delete ?? {
        action: 'restrict' as const,
        confirmation: 'inherit' as const,
      };
      result.push({
        objectKey: entry.sourceObjectKey,
        objectName: (entry.source as ObjectMetadata).pluralLabel,
        relationship: entry.key,
        count,
        action: policy.action,
        confirmation: policy.confirmation ?? 'inherit',
      });
    }
    return result;
  }

  private referencesTo(targetObjectKey: string): readonly ResolvedRelationshipDefinition[] {
    return relationshipsReferencing(allManatOSRelationshipDefinitions, targetObjectKey);
  }

  private matchingEntries(
    definition: ResolvedRelationshipDefinition,
    targetObjectKey: string,
    targetId: string,
    effective = false,
  ): Array<[string, Record<string, unknown>]> {
    const source = this.store.collectionForObjectKey(definition.sourceObjectKey);
    const target = this.store.collectionForObjectKey(targetObjectKey);
    const targetRecord = target?.get(targetId);
    if (!source || !targetRecord) return [];

    const endpoint = effective
      ? projectRuntimeStorageRecord(
          this.store,
          targetObjectKey,
          targetRecord,
          definition.relationship.references.fields,
        )
      : targetRecord;
    return [...source.entries()].filter(([, record]) =>
      relationshipCandidateMatches(
        definition,
        'inverse',
        endpoint,
        effective
          ? projectRuntimeStorageRecord(
              this.store,
              definition.sourceObjectKey,
              record,
              definition.relationship.fields,
            )
          : record,
      ),
    );
  }
}
