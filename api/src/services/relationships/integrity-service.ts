import {
  ConflictError,
  allManatOSObjectMetadata,
  allSysBOMetadata,
  resolveOwnedRecordBinding,
  isOwnedRecordChildRelationship,
  isCanonicalGuidFieldValue,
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
import { hasExclusiveOwnedRecordOwner } from '../sysbo/owned-record-ownership.js';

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
  /** Outgoing lifecycle ownership is not an incoming FK cascade. */
  direction?: 'owned';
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

/** Optional record-level visibility for complete owned-lifecycle previews.
 * The caller supplies the existing committed-read authority, not a new grant. */
export type DeleteImpactVisibility = (key: string, record: SysBOEntity) => boolean;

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

export interface OwnedDeletionEdge {
  readonly owner: SavingDeleteRecord;
  readonly target: SavingDeleteRecord;
  readonly relationship: ResolvedRelationshipDefinition;
}

export interface SavingDeletePlan {
  readonly records: readonly SavingDeleteRecord[];
  readonly effects: readonly SavingDeleteEffect[];
  readonly ownedEdges: readonly OwnedDeletionEdge[];
  /** Exact cleanup-only identities, derived from an owner in this closure.
   * No permission to read, modify or delete other supporting records. */
  readonly ownedCleanupKeys: ReadonlySet<string>;
}

export const savingDeleteKey = ({ objectKey, id }: SavingDeleteRecord): string =>
  `${objectKey}:${id}`;

type ObjectMetadata = (typeof allManatOSObjectMetadata)[keyof typeof allManatOSObjectMetadata];

/** The lifecycle descriptors have canonical base-storage endpoints. */
function isPhysicalOwnership(
  relationship: ResolvedRelationshipDefinition['relationship'],
): boolean {
  return (
    relationship.policies?.ownedRecord === true ||
    (relationship.policies?.collectionWrite?.kind === 'children' &&
      relationship.policies.collectionWrite.authority === 'owner')
  );
}

/**
 * Generic referential-integrity planner/executor driven entirely by canonical
 * relationship metadata. It deliberately knows nothing about SysBOUser or any
 * other particular entity. The current in-memory adapter exposes collections
 * by metadata key; future SQL adapters can implement the same planning contract
 * using database metadata/query primitives.
 */
export class RelationshipIntegrityService {
  constructor(private readonly store: InMemoryDataStore) {}

  previewDelete(
    targetObjectKey: string,
    targetId: string,
    canRead?: DeleteImpactVisibility,
  ): DeleteImpactPlan {
    const target = { objectKey: targetObjectKey, id: targetId };
    // Preserve the established direct-impact description for ordinary graphs.
    // For an owned lifecycle all consequences must be previewed from the same
    // complete physical closure that will be replanned at deletion time.
    let owned: SavingDeletePlan | null;
    try {
      owned = this.planOwnedLifecycleDeletion([target]);
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
      return {
        targetObjectKey,
        targetId,
        canExecute: false,
        requiresConfirmation: false,
        impacts: [],
      };
    }
    if (!owned) {
      const impacts = this.directImpacts(targetObjectKey, targetId);
      return {
        targetObjectKey,
        targetId,
        canExecute: impacts.every((impact) => impact.action !== 'restrict'),
        requiresConfirmation: impacts.some((impact) => impact.confirmation === 'confirm'),
        impacts,
      };
    }
    const deleted = new Set(owned.records.map(savingDeleteKey));
    const impacts: DeleteImpactItem[] = [];
    let requiresConfirmation = false;
    const visible = (record: SavingDeleteRecord) => {
      if (!canRead) return true;
      if (!apiContextRuntime.entityIsEffective(record.objectKey)) return false;
      const row = this.store.collectionForObjectKey(record.objectKey)?.get(record.id);
      return Boolean(
        row &&
        canRead(
          record.objectKey,
          projectRuntimeStorageRecord(this.store, record.objectKey, row) as unknown as SysBOEntity,
        ),
      );
    };
    const add = (item: DeleteImpactItem) => {
      const existing = impacts.find(
        (impact) =>
          impact.objectKey === item.objectKey &&
          impact.relationship === item.relationship &&
          impact.action === item.action &&
          impact.confirmation === item.confirmation &&
          impact.direction === item.direction,
      );
      if (existing) existing.count += item.count;
      else impacts.push(item);
    };
    for (const edge of owned.ownedEdges) {
      if (!visible(edge.target)) continue;
      add({
        objectKey: edge.target.objectKey,
        objectName: (edge.relationship.target as ObjectMetadata).pluralLabel,
        relationship: edge.relationship.key,
        count: 1,
        action: 'cascade', // presentation: deletion follows exclusive lifecycle ownership
        confirmation: 'inherit',
        direction: 'owned',
      });
    }
    for (const effect of owned.effects) {
      // A reference between two removed rows does not restrict deletion and
      // does not cause a surviving set-null update.
      if (
        (effect.action === 'restrict' || effect.action === 'set-null') &&
        deleted.has(savingDeleteKey(effect.source))
      )
        continue;
      requiresConfirmation ||= effect.confirmation === 'confirm';
      if (!visible(effect.source)) continue;
      add({
        objectKey: effect.source.objectKey,
        objectName: (effect.relationship.source as ObjectMetadata).pluralLabel,
        relationship: effect.relationship.key,
        count: 1,
        action: effect.action,
        confirmation: effect.confirmation,
      });
    }
    let canExecute = owned.records.every((record) =>
      Boolean(this.store.repositoryForObjectKey(record.objectKey)),
    );
    try {
      this.assertDeletionUnrestricted(owned);
      this.orderOwnedDeletion(owned);
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
      canExecute = false;
    }
    return {
      targetObjectKey,
      targetId,
      canExecute,
      requiresConfirmation,
      impacts,
    };
  }

  async applyDeletePolicies(
    targetObjectKey: string,
    targetId: string,
    authorize?: RelatedDeleteAuthorization,
  ): Promise<void> {
    // The old method leaves removal of the root to its caller, and therefore
    // cannot safely perform forward lifecycle deletion. Its supported callers
    // use the complete planned executor when ownership is present.
    if (this.planOwnedLifecycleDeletion([{ objectKey: targetObjectKey, id: targetId }]))
      throw new ConflictError(
        'OWNED_DELETE_REQUIRES_PLANNED_EXECUTION',
        'Owned record deletion requires the complete deletion plan.',
        'This record must be deleted through its owning Entry.',
      );
    await this.applyRecursive(targetObjectKey, targetId, new Set<string>(), authorize);
  }

  /** The existing independent Save planner and ordinary owned Delete share the
   * same physical closure. Restriction and ordering are checked before writes. */
  planSavingDeletes(roots: readonly SavingDeleteRecord[]): SavingDeletePlan {
    const plan = this.deletionClosure(roots);
    this.assertDeletionUnrestricted(plan);
    return this.orderOwnedDeletion(plan);
  }

  /** Ordinary non-owned deletes retain the old behavior. Detect an owned edge
   * even when reached indirectly through another record's cascade. A null
   * result means the legacy path can safely run. */
  planOwnedLifecycleDeletion(roots: readonly SavingDeleteRecord[]): SavingDeletePlan | null {
    if (
      !allManatOSRelationshipDefinitions.some(
        ({ relationship }) => relationship.policies?.ownedRecord === true,
      )
    )
      return null;
    const plan = this.deletionClosure(roots);
    return plan.ownedEdges.length ? plan : null;
  }

  /** Ownership is a canonical physical edge, even if the request's effective
   * runtime does not include that subsystem. Never guess an owner or repair
   * an invalid/dangling/shared association as part of an ordinary deletion. */
  private outgoingOwnedEdges(owner: SavingDeleteRecord): OwnedDeletionEdge[] {
    const result: OwnedDeletionEdge[] = [];
    for (const definition of allManatOSRelationshipDefinitions) {
      if (
        definition.sourceObjectKey !== owner.objectKey ||
        definition.relationship.policies?.ownedRecord !== true
      )
        continue;
      const binding = resolveOwnedRecordBinding(
        owner.objectKey,
        definition.key,
        (key) => allSysBOMetadata[key],
      );
      const row = this.store.collectionForObjectKey(owner.objectKey)?.get(owner.id);
      if (!binding || !row) this.invalidOwnership();
      const value = row[binding.foreignKey] ?? null;
      if (value === null) continue;
      if (
        !isCanonicalGuidFieldValue(value) ||
        !this.store.collectionForObjectKey(binding.target.key)?.has(value) ||
        !hasExclusiveOwnedRecordOwner(this.store, binding, owner.id, value)
      )
        this.invalidOwnership();
      // Private child storage must be available even when its subsystem is inactive.
      for (const child of allManatOSRelationshipDefinitions) {
        if (
          child.targetObjectKey === binding.target.key &&
          child.relationship.policies?.collectionWrite?.kind === 'children' &&
          child.relationship.policies.collectionWrite.authority === 'owner' &&
          !this.store.collectionForObjectKey(child.sourceObjectKey)
        )
          this.invalidOwnership();
      }
      result.push({
        owner,
        target: { objectKey: binding.target.key, id: value },
        relationship: definition,
      });
    }
    return result;
  }

  private invalidOwnership(): never {
    throw new ConflictError(
      'OWNED_RECORD_INTEGRITY_CONFLICT',
      'The private ownership relationship cannot be resolved safely.',
      'A related record prevents deletion.',
    );
  }

  private deletionClosure(roots: readonly SavingDeleteRecord[]): SavingDeletePlan {
    const records = new Map(roots.map((root) => [savingDeleteKey(root), root]));
    const effects: SavingDeleteEffect[] = [];
    const ownedEdges: OwnedDeletionEdge[] = [];
    // Map iteration includes newly discovered records, and deduplicates cycles.
    for (const target of records.values()) {
      for (const edge of this.outgoingOwnedEdges(target)) {
        ownedEdges.push(edge);
        const key = savingDeleteKey(edge.target);
        if (!records.has(key)) records.set(key, edge.target);
      }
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
    const targets = new Set(ownedEdges.map(({ target }) => savingDeleteKey(target)));
    const ownedCleanupKeys = new Set(targets);
    for (const effect of effects) {
      if (!targets.has(savingDeleteKey(effect.target))) continue;
      const definition = allManatOSRelationshipDefinitions.find(
        (item) =>
          item.sourceObjectKey === effect.source.objectKey &&
          item.targetObjectKey === effect.target.objectKey &&
          item.key === effect.relationship.key,
      );
      const source = allSysBOMetadata[effect.source.objectKey];
      const target = allSysBOMetadata[effect.target.objectKey];
      // Only a canonical private child of this specific target obtains
      // cleanup authority. Ordinary cascade descendants never inherit it.
      if (
        definition &&
        source &&
        target &&
        isOwnedRecordChildRelationship(source, definition.relationship, target) &&
        effect.action === 'cascade' &&
        this.store.collectionForObjectKey(effect.source.objectKey)?.get(effect.source.id)?.[
          definition.relationship.fields[0]!
        ] === effect.target.id
      )
        ownedCleanupKeys.add(savingDeleteKey(effect.source));
    }
    return { records: [...records.values()], effects, ownedEdges, ownedCleanupKeys };
  }

  private assertDeletionUnrestricted(plan: SavingDeletePlan): void {
    const deleted = new Set(plan.records.map(savingDeleteKey));
    // Restrict prohibits a surviving dependent, not an owner already in this
    // same physical deletion closure.
    if (
      plan.effects.some(
        (effect) => effect.action === 'restrict' && !deleted.has(savingDeleteKey(effect.source)),
      )
    )
      throw new ConflictError(
        'DELETE_RESTRICTED_BY_RELATIONSHIP',
        'Related deletion is restricted.',
        'A related record prevents deletion.',
      );
  }

  /** SQL-safe order for owned graphs: the FK-owning row must disappear before
   * its referenced row. Include every real reference between deleted rows,
   * not just ownership edges. Preserve legacy non-owned closure ordering. */
  private orderOwnedDeletion(plan: SavingDeletePlan): SavingDeletePlan {
    const records = new Map(plan.records.map((record) => [savingDeleteKey(record), record]));
    const privateChildren = plan.effects.some(
      (effect) =>
        effect.relationship.relationship.policies?.collectionWrite?.kind === 'children' &&
        effect.relationship.relationship.policies.collectionWrite.authority === 'owner' &&
        records.has(savingDeleteKey(effect.source)),
    );
    if (!plan.ownedEdges.length && !privateChildren) return plan;
    const incoming = new Map([...records.keys()].map((key) => [key, 0]));
    const dependencies = new Map<string, Set<string>>();
    const add = (source: string, target: string) => {
      if (source === target || !records.has(source) || !records.has(target)) return;
      let next = dependencies.get(source);
      if (!next) dependencies.set(source, (next = new Set()));
      if (next.has(target)) return;
      next.add(target);
      incoming.set(target, incoming.get(target)! + 1);
    };
    // Include explicit owned edges independently of the inverse restrict
    // effect; both describe the same physical FK ordering.
    for (const edge of plan.ownedEdges)
      add(savingDeleteKey(edge.owner), savingDeleteKey(edge.target));
    for (const effect of plan.effects)
      if (effect.action !== 'retain')
        add(savingDeleteKey(effect.source), savingDeleteKey(effect.target));
    const ready = [...records.keys()].filter((key) => incoming.get(key) === 0);
    const ordered: SavingDeleteRecord[] = [];
    for (let index = 0; index < ready.length; index++) {
      const key = ready[index]!;
      ordered.push(records.get(key)!);
      for (const next of dependencies.get(key) ?? []) {
        const remaining = incoming.get(next)! - 1;
        incoming.set(next, remaining);
        if (remaining === 0) ready.push(next);
      }
    }
    if (ordered.length !== records.size)
      throw new ConflictError(
        'DELETE_RESTRICTED_BY_RELATIONSHIP',
        'Owned deletion contains a cyclic reference dependency.',
        'A related record prevents deletion.',
      );
    return { ...plan, records: ordered };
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
          isPhysicalOwnership(definition.relationship)
            ? row
            : projectRuntimeStorageRecord(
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
    // Internal storage operations can run without a selected API runtime.
    // Use the canonical relationship catalogue in that case, including physical
    // ownership edges. Only an active runtime can supply effective extensions.
    if (!apiContextRuntime.hasSelectedRuntime()) return [...this.referencesTo(objectKey)];
    const target = allManatOSObjectMetadata[objectKey];
    if (!target) return [];
    const result: ResolvedRelationshipDefinition[] = [];
    for (const source of Object.values(allManatOSObjectMetadata)) {
      const effective = apiContextRuntime.entityMetadata(source.key) as unknown as
        ResolvedRelationshipDefinition['source'] | null;
      const owner = effective ?? source;
      const relationships = { ...source.relationships, ...effective?.relationships };
      // Effective metadata must never hide or redefine physical ownership.
      for (const [key, relationship] of Object.entries(source.relationships ?? {}))
        if (isPhysicalOwnership(relationship)) relationships[key] = relationship;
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
          // Startup repair is not an authenticated, journaled aggregate delete.
          // Leave an orphaned owning row for explicit repair rather than orphan
          // its private target through the legacy raw-map maintenance path.
          const ownsRecord = allManatOSRelationshipDefinitions.some(
            (candidate) =>
              candidate.sourceObjectKey === definition.sourceObjectKey &&
              candidate.relationship.policies?.ownedRecord === true &&
              record[candidate.relationship.fields[0]!] != null,
          );
          if (!ownsRecord) {
            source.delete(recordId);
            repaired += 1;
            continue;
          }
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

    const useEffective = effective && !isPhysicalOwnership(definition.relationship);
    const endpoint = useEffective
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
        useEffective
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
