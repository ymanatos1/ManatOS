import {
  assertValidAvailabilityAggregate,
  createAvailabilityDatePredicate,
  createAvailabilityInstantPredicate,
  sysBOAvailabilitiesMetadata,
  sysBOAvailabilityExceptionsMetadata,
  ValidationAppError,
  type AvailabilityExceptionValue,
  type SysBOAvailability,
  type SysBOEntity,
} from '@manatos/shared/modern';
import type {
  AuthorizationService,
  AuthorizationSubject,
} from '../../auth/authorization-service.js';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import { GenericSysBOService } from './generic-service.js';

/** An exact instant or a civil date (any actual available time on that date).
 * Both are interpreted by the shared evaluator on the API's operational host. */
export type AvailabilityQuery =
  | { readonly kind: 'instant'; readonly instant: number }
  | { readonly kind: 'date'; readonly date: string };

/** The private schedule owns the temporal invariants of its complete aggregate.
 * The generic owner-mediated Save still owns authorization, writes and rollback.
 * No individual exception write validates against a transient sibling list. */
export class SysBOAvailabilityService extends GenericSysBOService<SysBOAvailability> {
  constructor(store: InMemoryDataStore) {
    super(store, store.sysAvailabilities, sysBOAvailabilitiesMetadata);
  }

  /**
   * Internal relational filter for any effective Entity owning Availability.
   * Compose with the ordinary List/related selection BEFORE pagination; this
   * is not a standalone schedule query or a new scheduling authorization rule.
   * Candidates must be trusted, unprojected server records. Ownership and Read
   * admission are resolved again against their stored identities.
   *
   * InMemory: resolve root->schedule ownership once, group all matching
   * exceptions in a single traversal by canonical FK, then evaluate the exact
   * shared predicate per admitted aggregate. A future adapter can use joins
   * and indices to fetch the same membership without changing temporal rules.
   * Keep the whole membership: a hidden/disabled/invalid exception must never
   * disappear and accidentally make a guard available.
   */
  async filterAvailableOwners<T extends SysBOEntity>(
    ownerKey: string,
    relationshipKey: string,
    candidates: readonly T[],
    query: AvailabilityQuery,
    access: { authorization: AuthorizationService; subject: AuthorizationSubject },
  ): Promise<T[]> {
    const { authorization, subject } = access;
    const assertCurrent = authorization.beginCommittedRead();
    const scope = authorization.readOwnedRecordTargets(
      subject,
      ownerKey,
      relationshipKey,
      candidates.map(({ id }) => id),
    );
    if (!scope) return []; // No effective owner binding: subsystem unavailable.
    if (scope.binding.target.key !== this.metadata.key)
      throw new ValidationAppError('The selected ownership path is not Availability.');

    // A disabled owner is not an eligible candidate, even if its own schedule
    // permits this instant. Use the actual authorized root, not a UI projection.
    const targets = new Map([...scope.targets].filter(([, { owner }]) => owner.enabled === true));
    if (!targets.size) return [];
    const exceptionKey = sysBOAvailabilityExceptionsMetadata.key;
    // Same collection admission and concrete Read rule as related Entry loading.
    const mayReadExceptions = await authorization.can('read', subject, exceptionKey);
    assertCurrent();
    if (!mayReadExceptions) return [];
    const canReadException = authorization.readPredicate(subject, exceptionKey);
    const predicate =
      query.kind === 'instant'
        ? createAvailabilityInstantPredicate(query.instant)
        : createAvailabilityDatePredicate(query.date);

    const targetIds = new Set([...targets.values()].map(({ targetId }) => targetId));
    const grouped = new Map<string, AvailabilityExceptionValue[]>();
    const incomplete = new Set<string>();
    for (const exception of this.store.sysAvailabilityExceptions.matchingRelatedRecords((row) =>
      targetIds.has(row.availabilityId),
    )) {
      if (!canReadException(exception)) {
        // Deny the complete aggregate instead of treating an unreadable
        // override as absent. Never return private schedules or reason text.
        incomplete.add(exception.availabilityId);
        continue;
      }
      const { enabled, validFrom, validUntil, available, availabilityId } = exception;
      const value = { enabled, validFrom, validUntil, available };
      const group = grouped.get(availabilityId);
      if (group) group.push(value);
      else grouped.set(availabilityId, [value]);
    }

    const availableIds = new Set<string>();
    for (const pattern of this.repository.matchingRelatedRecords(
      (row) => targetIds.has(row.id) && !incomplete.has(row.id),
    )) {
      // The exact predicate validates the complete aggregate. Propagate
      // integrity errors; do not turn corrupt input into a successful query.
      if (predicate(pattern, grouped.get(pattern.id) ?? [])) availableIds.add(pattern.id);
    }
    const result = candidates.filter((candidate) => {
      const target = targets.get(candidate.id);
      return target !== undefined && availableIds.has(target.targetId);
    });
    assertCurrent();
    return result;
  }

  protected override async validateSavingDomainState(
    record: Readonly<SysBOAvailability>,
  ): Promise<void> {
    // Read the complete physical membership from the current transaction,
    // including retained or disabled rows, not a paginated editor projection.
    const exceptions = this.store.sysAvailabilityExceptions.matchingRelatedRecords(
      (exception) => exception.availabilityId === record.id,
    );
    assertValidAvailabilityAggregate(record, exceptions);
  }
}
