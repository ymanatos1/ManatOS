import { hasIndependentIdentityAuthority } from '../../auth/authorization-rule.js';
import { AsyncLocalStorage } from 'node:async_hooks';

import {
  ConflictError,
  relatedRecordIdentity,
  type RelatedRecordIdentity,
  NotFoundError,
  sysBOAddressesMetadata,
  sysBOPrincipalsMetadata,
  sysBOPrincipalEmailAddressesMetadata,
  sysBOPrincipalTelephoneNumbersMetadata,
  sysBOPrincipalAddressesMetadata,
  type ManatOSRelationshipMetadata,
  type SysBOCreateInput,
  type SysBOUpdateInput,
  type SysEmailAddress,
  type SysPrincipalEmailAddress,
  type SysTelephoneNumber,
  type SysAddress,
  type SysPrincipalAddress,
  evaluateExpressionScoped as evaluateExpression,
  recordEvalEnvironment,
  enumItemsForField,
  type SysPrincipalTelephoneNumber,
  type SysBOPrincipal,
  SysBOPrincipalType,
  PANOPTES_PLATFORM_ID,
  panoptesCompanyHasProjects,
} from '@manatos/shared/modern';

import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import {
  GenericSysBOService,
  type AggregateCommitInput,
  type AggregateCommitResult,
} from './generic-service.js';
import { findRelatedRecordByIdentity } from './related-record-identity.js';
import type { AuditActor } from '../../audit/audit-service.js';

/** Resolve the owning request's physical enum item; out-of-request maintenance
 * uses canonical metadata, never another mutable runtime registry. */
function principalTypeTraits(
  principalType: SysBOPrincipal['principalType'],
): Readonly<Record<string, unknown>> {
  const scope = apiContextRuntime.currentLevel();
  const member = scope
    ? apiContextRuntime
        .getContext()
        .getNode('$enums', scope)
        ?.getChild('SysBOPrincipalType')
        ?.getChild('values')
        ?.getChild(principalType)
    : null;
  if (member)
    return Object.fromEntries(
      member.getChildren().map((child) => [String(child.getName()), child.getValue()]),
    );
  if (scope) throw new Error(`Unknown Principal type in request runtime: ${principalType}`);
  const field = sysBOPrincipalsMetadata.fieldDefinition.principalType!;
  return enumItemsForField(field).find((candidate) => candidate.value === principalType) ?? {};
}

function principalTypeCanHaveParent(principalType: SysBOPrincipal['principalType']): boolean {
  return principalTypeTraits(principalType).canHaveParent === true;
}

function principalTypeCanContainChildren(principalType: SysBOPrincipal['principalType']): boolean {
  return principalTypeTraits(principalType).isContainer === true;
}

function parentTypeEligible(
  childType: SysBOPrincipal['principalType'],
  parentType: SysBOPrincipal['principalType'],
): boolean {
  if (!principalTypeCanHaveParent(childType) || !principalTypeCanContainChildren(parentType))
    return false;
  const allowed = principalTypeTraits(childType).allowedParentTypes;
  return allowed === undefined || (Array.isArray(allowed) && allowed.includes(parentType));
}

/**
 * Application service for customer/commercial principals.
 */
type PrincipalTelephoneInput = { countryCode: string; number: string };
type PrincipalAddressInput = {
  recipientOrAttention: string;
  organization: string;
  addressLine1: string;
  addressLine2: string;
  addressLine3: string;
  poBox: string;
  postalCode: string;
  city: string;
  stateOrProvince: string;
  country: string;
};

function contactIdentityPolicy(metadata: {
  relationships?: Readonly<Record<string, ManatOSRelationshipMetadata>>;
}): RelatedRecordIdentity {
  const policy = metadata.relationships?.principal?.policies?.collectionWrite;
  if (policy?.kind !== 'junction' || !policy.resolveOrCreate)
    throw new Error('Missing canonical contact identity.');
  return policy.resolveOrCreate;
}

function contactIdentity(
  metadata: { relationships?: Readonly<Record<string, ManatOSRelationshipMetadata>> },
  value: Readonly<Record<string, unknown>>,
): string {
  return String(relatedRecordIdentity(contactIdentityPolicy(metadata), value));
}

function normalizeEmailAddress(address: string): string {
  return contactIdentity(sysBOPrincipalEmailAddressesMetadata, { address });
}

type PrincipalRelatedChanges = {
  emailAddresses?: { current?: string[] };
  telephoneNumbers?: { current?: PrincipalTelephoneInput[] };
  addresses?: { current?: PrincipalAddressInput[] };
};

function principalPayload<T extends object>(
  value: T,
): { entity: T; relatedChanges?: PrincipalRelatedChanges } {
  const source = value as T & { relatedChanges?: PrincipalRelatedChanges };
  const { relatedChanges, ...entity } = source;
  return {
    entity: entity as T,
    ...(relatedChanges === undefined ? {} : { relatedChanges }),
  };
}

function canonicalTelephoneKey(countryCode: string, number: string): string {
  return contactIdentity(sysBOPrincipalTelephoneNumbersMetadata, { countryCode, number });
}

function canonicalAddressKey(value: PrincipalAddressInput): string {
  return contactIdentity(sysBOPrincipalAddressesMetadata, value);
}

export class SysBOPrincipalService extends GenericSysBOService<SysBOPrincipal> {
  protected override async projectRuntimeFields(item: SysBOPrincipal): Promise<SysBOPrincipal> {
    const record = await super.projectRuntimeFields(item);
    if (apiContextRuntime.currentPlatformId() !== PANOPTES_PLATFORM_ID) return record;
    const projected = {
      ...record,
      companyRoleLocked: panoptesCompanyHasProjects(
        record.id,
        this.store.collectionForObjectKey('sys-projects')?.values() ?? [],
      ),
    };
    return projected;
  }
  private readonly aggregateBefore = new AsyncLocalStorage<ReadonlyMap<string, SysBOPrincipal>>();

  constructor(store: InMemoryDataStore) {
    super(store, store.sysPrincipals, sysBOPrincipalsMetadata);
  }

  /** A transaction validates only new or changed relationships. An unrelated
   * update must not rejudge a valid link from another platform. */
  override async commitAggregate(
    input: AggregateCommitInput,
    actor: AuditActor,
    authorizeRelatedDeletion?: Parameters<
      GenericSysBOService<SysBOPrincipal>['commitAggregate']
    >[2],
    ownedDeletionAccess?: Parameters<GenericSysBOService<SysBOPrincipal>['commitAggregate']>[3],
  ): Promise<AggregateCommitResult<SysBOPrincipal>> {
    const before = new Map(this.store.sysPrincipals.values().map((row) => [row.id, row]));
    return this.aggregateBefore.run(before, () =>
      super.commitAggregate(input, actor, authorizeRelatedDeletion, ownedDeletionAccess),
    );
  }

  protected override normalizeAggregateMutation(
    changes: Record<string, unknown>,
    previous?: Readonly<Record<string, unknown>>,
  ): Record<string, unknown> {
    const effectiveType = (changes.principalType ?? previous?.principalType) as SysBOPrincipalType;
    return {
      ...changes,
      ...(effectiveType &&
      effectiveType !== SysBOPrincipalType.Person &&
      (Object.hasOwn(changes, 'principalType') || Object.hasOwn(changes, 'userId'))
        ? { userId: null }
        : {}),
    };
  }

  private async assertNoExistingChildren(
    id: string,
    principalType: SysBOPrincipalType,
  ): Promise<void> {
    const children = this.store.sysPrincipals.values().filter((child) => child.parentId === id);
    if (children.some((child) => !parentTypeEligible(child.principalType, principalType))) {
      throw new ConflictError(
        'PRINCIPAL_TYPE_CANNOT_CONTAIN_EXISTING_MEMBERS',
        'The selected Principal type cannot parent its existing members.',
        'Move or remove incompatible child relationships before changing the Principal type.',
      );
    }
  }

  /** Aggregate rows use the normal endpoint validation, but parent constraints
   * are evaluated once the complete hierarchy has been persisted in memory. */
  protected override validateAggregateReferences(
    record: Readonly<Record<string, unknown>>,
    changes: Readonly<Record<string, unknown>>,
    previous?: Readonly<Record<string, unknown>>,
  ): void {
    super.validatePersistedReferences(record, changes, previous);
  }

  protected override async validateAggregateMutation(
    record: Readonly<Record<string, unknown>>,
    changes: Readonly<Record<string, unknown>>,
    actor: AuditActor,
    previous?: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    if (!Object.hasOwn(changes, 'userId')) return;
    await this.validateUserIdentityChange(
      typeof record.id === 'string' && !record.id.startsWith('draft:') ? record.id : undefined,
      previous?.userId as string | null | undefined,
      record.principalType as SysBOPrincipalType,
      record.userId as string | null | undefined,
      actor,
    );
  }

  /** Validate the final hierarchy in linear time, without recursion or row-order coupling. */
  protected override async validateAggregateFinalState(_actor: AuditActor): Promise<void> {
    void _actor;
    const byId = new Map(this.store.sysPrincipals.values().map((record) => [record.id, record]));
    const checked = new Set<string>();
    for (const start of byId.values()) {
      const path = new Set<string>();
      let record: typeof start | undefined = start;
      while (record && !checked.has(record.id)) {
        if (path.has(record.id))
          throw new ConflictError(
            'PRINCIPAL_PARENT_CYCLE',
            'The Principal hierarchy contains a cycle.',
            'Choose a parent outside the Principal descendant hierarchy.',
          );
        path.add(record.id);
        const parentId: string | null | undefined = record.parentId;
        if (!parentId) break;
        if (parentId === record.id)
          throw new ConflictError(
            'SELF_PARENT_NOT_ALLOWED',
            'Self-parent is invalid.',
            'A Principal cannot be its own parent.',
          );
        const parent = byId.get(parentId);
        const before = this.aggregateBefore.getStore();
        const previous: SysBOPrincipal | undefined = before?.get(record.id);
        const previousParent: SysBOPrincipal | undefined = previous?.parentId
          ? before?.get(previous.parentId)
          : undefined;
        const needsValidation =
          !previous ||
          previous.parentId !== record.parentId ||
          previous.principalType !== record.principalType ||
          previousParent?.principalType !== parent?.principalType;
        if (needsValidation && !principalTypeCanHaveParent(record.principalType))
          throw new ConflictError(
            'PRINCIPAL_TYPE_CANNOT_HAVE_PARENT',
            'The selected Principal type cannot have a parent.',
            'Choose a Principal type that may have a parent.',
          );
        if (
          !parent ||
          (needsValidation && !parentTypeEligible(record.principalType, parent.principalType))
        )
          throw new ConflictError(
            'PRINCIPAL_PARENT_NOT_CONTAINER',
            'The selected parent cannot contain members.',
            'Choose a Principal type that may act as a parent.',
          );
        record = parent;
      }
      for (const id of path) checked.add(id);
    }
  }

  /** Owner-side parentability and parent-container rules remain mandatory on ordinary writes. */
  protected override validatePersistedReferences(
    record: Readonly<Record<string, unknown>>,
    changes: Readonly<Record<string, unknown>>,
    previous?: Readonly<Record<string, unknown>>,
  ): void {
    super.validatePersistedReferences(record, changes, previous);
    this.validatePrincipalReferences(record, changes);
  }

  private validatePrincipalReferences(
    record: Readonly<Record<string, unknown>>,
    changes: Readonly<Record<string, unknown>>,
  ): void {
    if (!Object.hasOwn(changes, 'parentId') && !Object.hasOwn(changes, 'principalType')) return;
    const parentId = record.parentId;
    if (!parentId) return;
    if (!principalTypeCanHaveParent(record.principalType as SysBOPrincipalType))
      throw new ConflictError(
        'PRINCIPAL_TYPE_CANNOT_HAVE_PARENT',
        'The selected Principal type cannot have a parent.',
        'Choose a Principal type that may have a parent.',
      );
    if (parentId === record.id)
      throw new ConflictError(
        'SELF_PARENT_NOT_ALLOWED',
        'Self-parent is invalid.',
        'A Principal cannot be its own parent.',
      );
    const parent = this.store.sysPrincipals.values().find((row) => row.id === parentId);
    if (
      !parent ||
      !parentTypeEligible(record.principalType as SysBOPrincipalType, parent.principalType)
    )
      throw new ConflictError(
        'PRINCIPAL_PARENT_NOT_CONTAINER',
        'The selected parent cannot contain members.',
        'Choose a Principal type that may act as a parent.',
      );
  }

  /** Apply identity authorization only to a real link/unlink, including type-driven clearing. */
  private async validateUserIdentityChange(
    principalId: string | undefined,
    previousUserId: string | null | undefined,
    principalType: SysBOPrincipalType,
    nextUserId: string | null | undefined,
    actor: AuditActor,
  ): Promise<void> {
    if ((previousUserId ?? null) === (nextUserId ?? null)) return;
    await this.validateUserIdentityLink(principalId, principalType, nextUserId, actor);
  }

  /** Validate the canonical persisted Principal -> User 1:1 identity endpoint. */
  private async validateUserIdentityLink(
    principalId: string | undefined,
    principalType: SysBOPrincipalType,
    requestedUserId: string | null | undefined,
    actor: AuditActor,
  ): Promise<void> {
    if (requestedUserId === undefined) return;
    const actingUser = actor.userId ? this.store.committedUser(actor.userId) : null;
    if (
      actor.source === 'user' &&
      !hasIndependentIdentityAuthority(actingUser?.role) &&
      !this.store.permitsPlatformIdentityAssignment(
        actor.userId,
        principalId,
        requestedUserId || null,
      )
    ) {
      throw new ConflictError(
        'PRINCIPAL_USER_ADMIN_REQUIRED',
        'Only an Administrator or authorized platform operator can change a Principal identity User.',
        'Choose an eligible User account.',
      );
    }
    if (principalType !== SysBOPrincipalType.Person && requestedUserId) {
      throw new ConflictError(
        'PRINCIPAL_USER_REQUIRES_PERSON',
        'Only a Person Principal can be linked to a User account.',
        'Change Principal type to Person before assigning a User.',
      );
    }

    if (requestedUserId) {
      const candidate = await this.store.sysUsers.getById(requestedUserId);
      if (!candidate) throw new NotFoundError('SysBOUser', requestedUserId);
      const existing = this.store.sysPrincipals
        .values()
        .find((principal) => principal.userId === requestedUserId && principal.id !== principalId);
      if (existing) {
        throw new ConflictError(
          'PRINCIPAL_USER_ALREADY_LINKED',
          `User '${candidate.name}' is already linked to Principal '${existing.name}'.`,
          'Choose an unlinked User account.',
        );
      }
    }
  }

  /**
   * Canonical enum-item metadata owns both sides of the hierarchy contract.
   * The child type decides whether it may have a parent; the selected parent
   * type decides whether it may contain children. Direct API callers therefore
   * cannot bypass the same structural facts exposed to metadata-driven UIs.
   */
  override async create(
    input: SysBOCreateInput<SysBOPrincipal>,
    actor: AuditActor,
    preparedValues = false,
  ): Promise<SysBOPrincipal> {
    return this.store.executeTransaction(async () => {
      const normalized = preparedValues
        ? { ...input }
        : (this.normalizeFields(
            this.applyCreateDefaults(input) as Record<string, unknown>,
          ) as typeof input);
      await this.validateUserIdentityChange(
        undefined,
        null,
        normalized.principalType,
        normalized.userId,
        actor,
      );
      if (normalized.principalType !== SysBOPrincipalType.Person) normalized.userId = null;

      if (normalized.parentId) {
        const parent = await this.repository.getById(normalized.parentId);
        if (!parent) throw new NotFoundError('SysBOPrincipal parent', normalized.parentId);
        if (!parentTypeEligible(normalized.principalType, parent.principalType)) {
          throw new ConflictError(
            'PRINCIPAL_PARENT_NOT_CONTAINER',
            'The selected Principal cannot contain members.',
            'Choose a Principal type that is allowed to act as a parent.',
          );
        }
      }

      const split = principalPayload(normalized);
      const record = split.entity as unknown as Record<string, unknown>;
      if (preparedValues) this.validatePrincipalReferences(record, record);
      else this.validatePersistedReferences(record, record);
      /*
       * Specialized Principal persistence must preserve the same canonical
       * metadata-calculated-field materialization used by GenericSysBOService.
       * Keeping these protected generic hooks inside this single transaction
       * also lets Contact collection synchronization remain atomic with Save.
       */
      const created = await this.repository.create(
        split.entity,
        actor,
        preparedValues ? undefined : (record) => this.materializePersistedCalculatedFields(record),
        preparedValues ? this.savingCalculatedKeys() : [],
      );
      if (!preparedValues) await this.refreshPersistedCalculatedCollection();
      const persisted = (await this.repository.getById(created.id)) ?? created;
      await this.syncEmailAddresses(
        persisted.id,
        split.relatedChanges?.emailAddresses?.current,
        actor,
      );
      await this.syncTelephoneNumbers(
        persisted.id,
        split.relatedChanges?.telephoneNumbers?.current,
        actor,
      );
      await this.syncAddresses(persisted.id, split.relatedChanges?.addresses?.current, actor);
      return persisted;
    });
  }

  /**
   * Update a principal.
   *
   * Adds domain-specific validation for parent relationships and applies the
   * same declarative parentability trait used by the UI evaluator.
   */
  override async update(
    id: string,
    changes: SysBOUpdateInput<SysBOPrincipal>,
    actor: AuditActor,
    skipUnchangedWrite = false,
    preparedValues = false,
  ): Promise<SysBOPrincipal> {
    return this.store.executeTransaction(async () => {
      const split = principalPayload(
        preparedValues
          ? { ...changes }
          : (this.normalizeFields(changes as Record<string, unknown>) as typeof changes),
      );
      const current = await this.repository.getById(id);
      if (!current) throw new NotFoundError('SysBOPrincipal', id);

      const effectiveType = split.entity.principalType ?? current.principalType;
      const normalizedChanges: SysBOUpdateInput<SysBOPrincipal> = split.entity;
      if (
        effectiveType !== SysBOPrincipalType.Person &&
        (effectiveType !== current.principalType || Object.hasOwn(normalizedChanges, 'userId'))
      )
        normalizedChanges.userId = null;
      if (Object.prototype.hasOwnProperty.call(normalizedChanges, 'userId')) {
        await this.validateUserIdentityChange(
          id,
          current.userId,
          effectiveType,
          normalizedChanges.userId,
          actor,
        );
      }

      if (
        Object.hasOwn(normalizedChanges, 'principalType') &&
        effectiveType !== current.principalType
      )
        await this.assertNoExistingChildren(id, effectiveType);

      /*
       * A principal cannot be its own parent.
       */
      if (normalizedChanges.parentId === id) {
        throw new ConflictError(
          'SELF_PARENT_NOT_ALLOWED',

          'Self-parent is invalid.',

          'A customer cannot be its own parent.',
        );
      }

      /*
       * When a parent is supplied, that principal must exist.
       */
      if (normalizedChanges.parentId) {
        // A parent cannot be inside the changed principal's descendant chain.
        const hierarchy = new Map(this.store.sysPrincipals.values().map((row) => [row.id, row]));
        const visited = new Set<string>();
        let parentId: string | null = normalizedChanges.parentId;
        while (parentId) {
          if (parentId === id || visited.has(parentId)) {
            throw new ConflictError(
              'PRINCIPAL_PARENT_CYCLE',
              'The Principal hierarchy contains a cycle.',
              'Choose a parent outside the Principal descendant hierarchy.',
            );
          }
          visited.add(parentId);
          parentId = hierarchy.get(parentId)?.parentId ?? null;
        }
        const parent = await this.repository.getById(normalizedChanges.parentId);
        if (!parent) throw new NotFoundError('SysBOPrincipal parent', normalizedChanges.parentId);
        if (!parentTypeEligible(effectiveType, parent.principalType)) {
          throw new ConflictError(
            'PRINCIPAL_PARENT_NOT_CONTAINER',
            'The selected Principal cannot contain members.',
            'Choose a Principal type that is allowed to act as a parent.',
          );
        }
      }

      const record = { ...current, ...normalizedChanges };
      if (preparedValues) this.validatePrincipalReferences(record, normalizedChanges);
      else
        this.validatePersistedReferences(
          record,
          normalizedChanges,
          current as unknown as Record<string, unknown>,
        );
      const updated =
        !skipUnchangedWrite || this.hasChangedValues(current, normalizedChanges)
          ? await this.repository.update(
              id,
              normalizedChanges,
              actor,
              preparedValues
                ? undefined
                : (record) => this.materializePersistedCalculatedFields(record),
              preparedValues ? this.savingCalculatedKeys() : [],
            )
          : current;
      if (!preparedValues) await this.refreshPersistedCalculatedCollection();
      const persisted = (await this.repository.getById(updated.id)) ?? updated;
      await this.syncEmailAddresses(id, split.relatedChanges?.emailAddresses?.current, actor);
      await this.syncTelephoneNumbers(id, split.relatedChanges?.telephoneNumbers?.current, actor);
      await this.syncAddresses(id, split.relatedChanges?.addresses?.current, actor);
      return persisted;
    });
  }

  /**
   * Resolve-or-create canonical SysEmailAddress rows and synchronize only the
   * Principal association rows. Shared email-address rows are never duplicated
   * or deleted as a side effect of editing one Principal.
   */
  private async syncEmailAddresses(
    principalId: string,
    requested: string[] | undefined,
    actor: AuditActor,
  ) {
    if (requested === undefined) return;

    const unique = [
      ...new Map(
        requested
          .map((address) => address.trim())
          .filter(Boolean)
          .map((address) => [normalizeEmailAddress(address), address] as const),
      ).values(),
    ];

    const existingLinks = (
      await this.store.sysPrincipalEmailAddresses.list({
        page: 1,
        pageSize: 10000,
        direction: 'asc',
        filters: { principalId },
      })
    ).items;

    const wantedIds = new Set<string>();
    for (const address of unique) {
      const normalized = normalizeEmailAddress(address);
      let email = findRelatedRecordByIdentity(
        contactIdentityPolicy(sysBOPrincipalEmailAddressesMetadata),
        this.store.sysEmailAddresses.values(),
        normalized,
      );
      if (!email) {
        email = await this.store.sysEmailAddresses.create(
          {
            name: normalized,
            address,
            enabled: true,
          } as SysBOCreateInput<SysEmailAddress>,
          actor,
        );
      }
      wantedIds.add(email.id);
      if (!existingLinks.some((link) => link.emailAddressId === email!.id)) {
        await this.store.sysPrincipalEmailAddresses.create(
          {
            name: `${principalId}:${email.id}`,
            principalId,
            emailAddressId: email.id,
            enabled: true,
          } as SysBOCreateInput<SysPrincipalEmailAddress>,
          actor,
        );
      }
    }

    for (const link of existingLinks) {
      if (!wantedIds.has(link.emailAddressId)) {
        await this.store.sysPrincipalEmailAddresses.delete(link.id, actor);
      }
    }
  }

  /**
   * Resolve-or-create canonical telephone rows and synchronize Principal links.
   * Country code is a first-class field rather than an inferred presentation
   * detail; the normalized `name` key prevents duplicate canonical telephone
   * rows while retaining the friendly subscriber-number formatting separately.
   */
  private async syncTelephoneNumbers(
    principalId: string,
    requested: PrincipalTelephoneInput[] | undefined,
    actor: AuditActor,
  ) {
    if (requested === undefined) return;

    const unique = new Map<string, PrincipalTelephoneInput>();
    for (const raw of requested) {
      const countryCode = String(raw?.countryCode ?? '').trim();
      const number = String(raw?.number ?? '').trim();
      const key = canonicalTelephoneKey(countryCode, number);
      if (!unique.has(key)) unique.set(key, { countryCode, number });
    }

    const existingLinks = (
      await this.store.sysPrincipalTelephoneNumbers.list({
        page: 1,
        pageSize: 10000,
        direction: 'asc',
        filters: { principalId },
      })
    ).items;

    const wantedIds = new Set<string>();
    for (const [key, value] of unique) {
      let telephone = findRelatedRecordByIdentity(
        contactIdentityPolicy(sysBOPrincipalTelephoneNumbersMetadata),
        this.store.sysTelephoneNumbers.values(),
        key,
      );
      if (telephone && telephone.fullNumber !== key) {
        telephone = await this.store.sysTelephoneNumbers.update(
          telephone.id,
          { name: key, fullNumber: key },
          actor,
        );
      }
      if (!telephone) {
        telephone = await this.store.sysTelephoneNumbers.create(
          {
            name: key,
            countryCode: value.countryCode,
            number: value.number,
            fullNumber: key,
            enabled: true,
          } as SysBOCreateInput<SysTelephoneNumber>,
          actor,
        );
      }

      wantedIds.add(telephone.id);
      if (!existingLinks.some((link) => link.telephoneNumberId === telephone!.id)) {
        await this.store.sysPrincipalTelephoneNumbers.create(
          {
            name: `${principalId}:${telephone.id}`,
            principalId,
            telephoneNumberId: telephone.id,
            enabled: true,
          } as SysBOCreateInput<SysPrincipalTelephoneNumber>,
          actor,
        );
      }
    }

    for (const link of existingLinks) {
      if (!wantedIds.has(link.telephoneNumberId)) {
        await this.store.sysPrincipalTelephoneNumbers.delete(link.id, actor);
      }
    }
  }

  /**
   * Resolve-or-create canonical structured addresses and synchronize Principal links.
   * The canonical key ignores presentation whitespace/case while the persisted
   * constituent fields preserve useful display text. formattedAddress is produced
   * by canonical metadata calculated-field materialization, not by this UI host.
   */
  private async syncAddresses(
    principalId: string,
    requested: PrincipalAddressInput[] | undefined,
    actor: AuditActor,
  ) {
    if (requested === undefined) return;

    const unique = new Map<string, PrincipalAddressInput>();
    for (const raw of requested) {
      const value: PrincipalAddressInput = {
        recipientOrAttention: String(raw?.recipientOrAttention ?? '').trim(),
        organization: String(raw?.organization ?? '').trim(),
        addressLine1: String(raw?.addressLine1 ?? '').trim(),
        addressLine2: String(raw?.addressLine2 ?? '').trim(),
        addressLine3: String(raw?.addressLine3 ?? '').trim(),
        poBox: String(raw?.poBox ?? '').trim(),
        postalCode: String(raw?.postalCode ?? '').trim(),
        city: String(raw?.city ?? '').trim(),
        stateOrProvince: String(raw?.stateOrProvince ?? '').trim(),
        country: String(raw?.country ?? '').trim(),
      };
      if (!value.addressLine1 || !value.city || !value.country) continue;
      const key = canonicalAddressKey(value);
      if (!unique.has(key)) unique.set(key, value);
    }

    const existingLinks = (
      await this.store.sysPrincipalAddresses.list({
        page: 1,
        pageSize: 10000,
        direction: 'asc',
        filters: { principalId },
      })
    ).items;
    const wantedIds = new Set<string>();

    for (const [key, value] of unique) {
      let address = findRelatedRecordByIdentity(
        contactIdentityPolicy(sysBOPrincipalAddressesMetadata),
        this.store.sysAddresses.values(),
        key,
      );
      if (!address) {
        address = await this.store.sysAddresses.create(
          {
            name: key,
            ...value,
            formattedAddress: '',
            enabled: true,
          } as SysBOCreateInput<SysAddress>,
          actor,
          (record) => this.materializeAddress(record),
        );
      }
      wantedIds.add(address.id);
      if (!existingLinks.some((link) => link.addressId === address!.id)) {
        await this.store.sysPrincipalAddresses.create(
          {
            name: `${principalId}:${address.id}`,
            principalId,
            addressId: address.id,
            enabled: true,
          } as SysBOCreateInput<SysPrincipalAddress>,
          actor,
        );
      }
    }

    for (const link of existingLinks) {
      if (!wantedIds.has(link.addressId))
        await this.store.sysPrincipalAddresses.delete(link.id, actor);
    }
  }

  private materializeAddress(record: SysAddress): SysAddress {
    const calculation = sysBOAddressesMetadata.fieldDefinition.formattedAddress?.calculation;
    if (!calculation) return record;
    return {
      ...record,
      formattedAddress: String(
        evaluateExpression(
          calculation.expression,
          record as unknown as Record<string, unknown>,
          record as unknown as Record<string, unknown>,
          { source: 'calculated-field', purpose: 'materialize formatted address' },
          { environment: recordEvalEnvironment },
        ),
      ),
    };
  }
}
