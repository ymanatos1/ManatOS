import { isDeepStrictEqual } from 'node:util';
import {
  ForbiddenAppError,
  allManatOSSubsystemMetadata,
  PANOPTES_PLATFORM_ID,
  entryPolicyValueMatches,
  panoptesIdentityFieldRestriction,
  isPanoptesEndCustomer,
  panoptesCompanyHasProjects,
  panoptesProjectCompanyRoles,
  ValidationAppError,
  SysBOUserRole,
  type ManatOSRelationshipMetadata,
  type SysBOFieldMetadata,
  type SysBOEntity,
  type EntryPolicyRecord,
  type SysBOPrincipal,
  type SysBOUser,
} from '@manatos/shared/modern';
import { isRecordCreator } from '../../audit/audit-service.js';
import { committedCreatorRule, denyAll, identityEndpointRule } from '../authorization-rule.js';
import type { AuthorizationSubject } from '../authorization-service.js';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import {
  resolvePanoptesOrganizationScope,
  type PanoptesOrganizationScope,
  type PanoptesOrganizationStore,
  PANOPTES_PRINCIPAL_EXTENSION,
} from './panoptes-organization-scope.js';
import type { PendingRecordPurpose, PlatformAuthorizationDecision } from '../platform-policy.js';
import {
  isOwnedUnassociatedPanoptesUser,
  panoptesDelegationScope,
  panoptesContactCollections,
  panoptesRestrictedSupportingRecords,
  preparePanoptesScopedEligibility,
  panoptesProtectedAuthenticationFields,
  panoptesRequiresProposedMutation,
  panoptesGuardCompanyAccess,
} from './panoptes-policy.js';

type ExtensionRows = ReadonlyMap<string, Readonly<Record<string, unknown>>>;

export interface PanoptesMutationState extends Partial<
  Readonly<Record<(typeof panoptesContactCollections)[number], ReadonlyMap<string, unknown>>>
> {
  readonly sysUsers: ReadonlyMap<string, SysBOUser>;
  readonly sysPrincipals: ReadonlyMap<string, SysBOPrincipal>;
  readonly extensions?: Readonly<Record<string, ExtensionRows>>;
  readonly sysProjects?: ReadonlyMap<string, SysBOEntity>;
  readonly sysGuards?: ReadonlyMap<string, SysBOEntity>;
}

const extensionCollections = Object.values(allManatOSSubsystemMetadata).flatMap((subsystem) => {
  const extension = subsystem.entityExtensions?.['sys-principals']?.storage;
  return extension ? [extension.collection] : [];
});

function contextualValueMatches(
  subject: AuthorizationSubject,
  entityKey: string,
  field: string,
  mode: 'create' | 'edit',
  row: SysBOEntity,
): boolean {
  const record = row as unknown as EntryPolicyRecord;
  return entryPolicyValueMatches(
    panoptesIdentityFieldRestriction(subject, entityKey, field, mode, record),
    record[field],
  );
}

function eligibleNewUser(
  subject: AuthorizationSubject,
  row: SysBOUser | undefined,
  id: string,
): boolean {
  return (
    row?.id === id &&
    contextualValueMatches(subject, 'sys-users', 'role', 'create', row) &&
    row.platformId === PANOPTES_PLATFORM_ID &&
    row.emailVerified === false &&
    panoptesProtectedAuthenticationFields.every(
      (field) => field === 'emailVerified' || row[field] == null,
    )
  );
}

function scopeStore(
  state: PanoptesMutationState,
): PanoptesOrganizationStore & Pick<InMemoryDataStore, 'committedUser'> {
  return {
    committedAuthorizationRows: (key) =>
      key === 'sys-principals' ? (state.sysPrincipals as unknown as ExtensionRows) : null,
    committedExtensionRecord: (collection, id) => state.extensions?.[collection]?.get(id) ?? null,
    committedUser: (id) => state.sysUsers.get(id) ?? null,
  };
}

function effectivePrincipal(state: PanoptesMutationState, id: string): EntryPolicyRecord {
  return {
    ...state.sysPrincipals.get(id),
    ...state.extensions?.[PANOPTES_PRINCIPAL_EXTENSION]?.get(id),
  };
}

function independentlyCreatedCustomer(
  subject: AuthorizationSubject,
  scope: PanoptesOrganizationScope | null,
  committed: PanoptesMutationState,
  proposed: PanoptesMutationState,
  id: string,
): boolean {
  const row = proposed.sysPrincipals.get(id);
  return (
    scope?.companyRole === 'Contractor' &&
    !committed.sysPrincipals.has(id) &&
    row?.id === id &&
    row.platformId === PANOPTES_PLATFORM_ID &&
    isRecordCreator(subject.userId, row) &&
    !row.parentId &&
    !row.rootId &&
    !row.userId &&
    isPanoptesEndCustomer(effectivePrincipal(proposed, id))
  );
}

/** Company invariants use the persisted base and platform extension together.
 * Unaffected legacy records are deliberately outside this transition check. */
export function validatePanoptesCompanyIntegrity(
  before: PanoptesMutationState,
  after: PanoptesMutationState,
): void {
  const affected = new Set(
    [...changedRows(before.sysPrincipals, after.sysPrincipals)].map(([id]) => id),
  );
  for (const [id] of changedRows(
    before.extensions?.[PANOPTES_PRINCIPAL_EXTENSION],
    after.extensions?.[PANOPTES_PRINCIPAL_EXTENSION],
  ))
    affected.add(id);
  const priorProjects = before.sysProjects?.values() ?? [];
  const nextProjects = after.sysProjects?.values() ?? [];
  const oldProjects = [...priorProjects] as unknown as EntryPolicyRecord[];
  const newProjects = [...nextProjects] as unknown as EntryPolicyRecord[];
  for (const id of affected) {
    if (!after.sysPrincipals.has(id)) continue;
    const old = effectivePrincipal(before, id);
    const next = effectivePrincipal(after, id);
    if (
      ((old.companyRole ?? null) !== (next.companyRole ?? null) ||
        (old.principalType === 'Company' && next.principalType !== 'Company')) &&
      before.sysPrincipals.has(id) &&
      (panoptesCompanyHasProjects(id, oldProjects) || panoptesCompanyHasProjects(id, newProjects))
    )
      throw new ValidationAppError(
        'Company role is locked while the Company participates in a Project.',
      );
    if (
      isPanoptesEndCustomer(next) &&
      next.parentId &&
      (old.parentId !== next.parentId ||
        old.companyRole !== next.companyRole ||
        old.principalType !== next.principalType)
    )
      throw new ValidationAppError('End Customer companies must have an empty Parent principal.');
  }
  for (const [, old, project] of changedRows(before.sysProjects, after.sysProjects)) {
    if (!project) continue;
    const row = project as unknown as EntryPolicyRecord;
    for (const [field, role] of Object.entries(panoptesProjectCompanyRoles)) {
      const id = row[field];
      if (!id || (old as unknown as EntryPolicyRecord | undefined)?.[field] === id) continue;
      const target = typeof id === 'string' ? effectivePrincipal(after, id) : {};
      if (target.principalType !== 'Company' || target.companyRole !== role)
        throw new ValidationAppError('Project company reference has an incompatible Company role.');
    }
  }
}

/** Complete ancestry, not a stored rootId. The scope resolver checks the type
 * constraints; this also identifies indirect moves of protected identities. */
function ancestry(state: PanoptesMutationState, id: string): string[] | null {
  const path: string[] = [];
  const seen = new Set<string>();
  for (;;) {
    const row = state.sysPrincipals.get(id);
    if (!row || row.id !== id || seen.has(id)) return null;
    seen.add(id);
    path.push(id);
    if (row.parentId == null || row.parentId === '') return path;
    if (typeof row.parentId !== 'string') return null;
    id = row.parentId;
  }
}

function identityLinks(state: PanoptesMutationState): Map<string, string[]> {
  const links = new Map<string, string[]>();
  for (const [id, row] of state.sysPrincipals) {
    if (!row.userId) continue;
    const linked = links.get(row.userId);
    if (linked) linked.push(id);
    else links.set(row.userId, [id]);
  }
  return links;
}

/** Only server-owned transaction code may use this pending-state admission.
 * It never changes ordinary read authorization or the committed authority. */
export function preparePanoptesMutationAccess(
  subject: AuthorizationSubject,
  committed: PanoptesMutationState,
  operationBefore = committed,
) {
  const authority = scopeStore(committed);
  let committedScope: PanoptesOrganizationScope | null | undefined;
  const organization = () => {
    if (committedScope === undefined) committedScope = panoptesDelegationScope(subject, authority);
    return committedScope;
  };
  const eligible = preparePanoptesScopedEligibility(subject, authority, organization);
  const proposedOrganization = (proposed: PanoptesMutationState) => {
    const scope = organization();
    if (!scope) return null;
    const next = resolvePanoptesOrganizationScope(scopeStore(proposed), subject.userId);
    return next && next.companyId === scope.companyId && next.personId === scope.personId
      ? next
      : null;
  };
  const pending = (
    proposed: PanoptesMutationState,
    key: string,
    id: string,
    purpose: PendingRecordPurpose,
    resolveScope = () => proposedOrganization(proposed),
  ): boolean => {
    if (purpose !== 'reference' && purpose !== 'confirmation') return false;
    if (typeof id !== 'string' || !id) return false;
    if (key === 'sys-users') {
      if (committed.sysUsers.has(id) || !eligibleNewUser(subject, proposed.sysUsers.get(id), id))
        return false;
      const next = resolveScope();
      return (
        next !== null &&
        (purpose === 'reference' ||
          next.containsUser(id) ||
          isOwnedUnassociatedPanoptesUser(subject, next, proposed.sysUsers.get(id)))
      );
    }
    if (key === 'sys-principals') {
      const row = proposed.sysPrincipals.get(id);
      return (
        !committed.sysPrincipals.has(id) &&
        row?.id === id &&
        row.platformId === PANOPTES_PLATFORM_ID &&
        (resolveScope()?.containsPrincipal(id) === true ||
          independentlyCreatedCustomer(subject, organization(), committed, proposed, id))
      );
    }
    return false;
  };
  return {
    actorId: subject.userId,
    validate: (proposed: PanoptesMutationState) =>
      validateMutation(subject, committed, proposed, operationBefore, organization, eligible),
    pending: (
      proposed: PanoptesMutationState,
      key: string,
      id: string,
      purpose: PendingRecordPurpose,
    ) => pending(proposed, key, id, purpose),
    derivedReference(
      proposed: PanoptesMutationState,
      entityKey: string,
      fields: Readonly<Record<string, SysBOFieldMetadata>>,
      relationship: ManatOSRelationshipMetadata,
      source: Readonly<Record<string, unknown>>,
      targetKey: string,
      targetId: string,
    ): boolean {
      const scope = organization();
      if (
        !scope ||
        scope.rootId !== targetId ||
        entityKey !== 'sys-principals' ||
        targetKey !== entityKey ||
        relationship.fields.length !== 1 ||
        relationship.fields[0] !== 'rootId' ||
        !fields.rootId?.readOnly ||
        !fields.rootId.calculation?.persisted ||
        typeof source.id !== 'string'
      )
        return false;
      const principalId = source.id;
      const next = proposedOrganization(proposed);
      const row = proposed.sysPrincipals.get(principalId);
      return Boolean(
        next &&
        next.rootId === targetId &&
        next.containsPrincipal(principalId) &&
        row?.parentId &&
        row.rootId === targetId,
      );
    },
    /** Both directions of the same identity relationship use one pair decision.
     * An undefined Principal ID means its create is not materialized yet;
     * a null User ID means unlinking, subject to final-state validation. */
    identityAssignment(
      proposed: PanoptesMutationState,
      principalId: string | undefined,
      userId: string | null,
    ): boolean {
      if (
        (principalId !== undefined && (typeof principalId !== 'string' || !principalId)) ||
        (userId !== null && (typeof userId !== 'string' || !userId)) ||
        !organization()
      )
        return false;
      // Cache only within this synchronous pair decision, never across writes.
      let next: PanoptesOrganizationScope | null | undefined;
      const resolveScope = () => {
        if (next === undefined) next = proposedOrganization(proposed);
        return next;
      };
      const endpoint = (entityKey: 'sys-users' | 'sys-principals', id: string | undefined) => {
        if (id === undefined)
          return (
            eligible({
              action: 'create',
              entityKey,
              baseline: denyAll,
              creator: denyAll,
            })?.allows() === true
          );
        const row = (entityKey === 'sys-users' ? committed.sysUsers : committed.sysPrincipals).get(
          id,
        );
        return row
          ? eligible({
              action: 'update',
              entityKey,
              baseline: identityEndpointRule(
                subject.userId,
                entityKey,
                committedCreatorRule(subject.userId),
              ),
              creator: denyAll,
            })?.allows(row) === true
          : pending(proposed, entityKey, id, 'reference', resolveScope);
      };
      return (
        endpoint('sys-principals', principalId) &&
        (userId === null || endpoint('sys-users', userId))
      );
    },
  };
}

/** Compare each record once; keep the committed snapshot as the authority even
 * when an explicit transaction contains several previously validated operations. */
function* changedRows<T>(
  before: ReadonlyMap<string, T> | undefined,
  after: ReadonlyMap<string, T> | undefined,
): IterableIterator<readonly [string, T | undefined, T | undefined]> {
  for (const [id, old] of before ?? []) {
    const row = after?.get(id);
    if (!isDeepStrictEqual(old, row)) yield [id, old, row];
  }
  for (const [id, row] of after ?? []) {
    if (!before?.has(id)) yield [id, undefined, row];
  }
}

/** Enforce the employer scope inside the transaction, including reassignments. */
export function validatePanoptesGuardMutations(
  subject: AuthorizationSubject,
  committed: PanoptesMutationState,
  operationBefore: PanoptesMutationState,
  proposed: PanoptesMutationState,
): void {
  const changes = changedRows(operationBefore.sysGuards, proposed.sysGuards);
  const first = changes.next();
  if (first.done) return;
  const store = scopeStore(committed);
  const account = committed.sysUsers.get(subject.userId);
  const scope =
    account?.enabled === true && account.role === subject.role
      ? resolvePanoptesOrganizationScope(store, subject.userId)
      : null;
  const { manageable } = panoptesGuardCompanyAccess(store, scope, subject.role);
  const allows = (record: SysBOEntity | undefined) =>
    !record ||
    manageable.has(
      String((record as SysBOEntity & { employerCompanyId?: string }).employerCompanyId ?? ''),
    );
  const validate = ([, before, after]: readonly [
    string,
    SysBOEntity | undefined,
    SysBOEntity | undefined,
  ]) => {
    if (!allows(before) || !allows(after))
      throw new ForbiddenAppError(
        'The Guard employer company is outside the authorized Panoptes scope.',
      );
  };
  validate(first.value);
  for (const change of changes) validate(change);
}

/** Validate the complete resulting Users/Principals state against committed
 * authority. This is a mutation invariant, never a source of read grants.
 * Call inside the existing transaction, before persistence/publication. */
export function assertPanoptesProposedMutation(
  subject: AuthorizationSubject,
  committed: PanoptesMutationState,
  proposed: PanoptesMutationState,
  operationBefore = committed,
): void {
  preparePanoptesMutationAccess(subject, committed, operationBefore).validate(proposed);
}

function validateMutation(
  subject: AuthorizationSubject,
  committed: PanoptesMutationState,
  proposed: PanoptesMutationState,
  operationBefore: PanoptesMutationState,
  organization: () => PanoptesOrganizationScope | null,
  eligible: PlatformAuthorizationDecision,
): void {
  if (!panoptesRequiresProposedMutation(subject)) return;
  function deny(): never {
    throw new ForbiddenAppError('The proposed change is outside the authorized Panoptes policy.');
  }
  // Contact entities have no delegated mutation grant. Compare this operation,
  // not earlier steps of an explicit transaction or its authorization snapshot.
  if (
    panoptesRestrictedSupportingRecords(subject).some(
      (key) => !isDeepStrictEqual(operationBefore[key], proposed[key]),
    )
  )
    deny();
  const users = [...changedRows(committed.sysUsers, proposed.sysUsers)];
  const principals = [...changedRows(committed.sysPrincipals, proposed.sysPrincipals)];
  const extensions = extensionCollections.flatMap((key) => [
    ...changedRows(committed.extensions?.[key], proposed.extensions?.[key]),
  ]);
  if (!users.length && !principals.length && !extensions.length) return;

  const actor = committed.sysUsers.get(subject.userId);
  if (!actor || actor.role !== SysBOUserRole.Superuser || actor.enabled !== true) deny();

  const touchedUsers = new Set<string>();
  const allowed = (
    action: 'create' | 'update' | 'delete',
    entityKey: string,
    record?: SysBOEntity,
  ) =>
    eligible({
      action,
      entityKey,
      baseline: committedCreatorRule(subject.userId),
      creator: denyAll,
    })?.allows(record) === true;

  for (const [id, old, row] of users) {
    if (!row) {
      if (!old || !allowed('delete', 'sys-users', old)) deny();
      touchedUsers.add(id);
      continue;
    }
    if (old) {
      if (
        row.id !== id ||
        row.role !== old.role ||
        row.platformId !== old.platformId ||
        row.createdById !== old.createdById
      )
        deny();
      if (id === subject.userId) continue; // existing self-service; identity checked below
      if (
        !allowed('update', 'sys-users', old) ||
        panoptesProtectedAuthenticationFields.some(
          (field) => !isDeepStrictEqual(old[field], row[field]),
        )
      )
        deny();
    } else if (!allowed('create', 'sys-users') || !eligibleNewUser(subject, row, id)) deny();
    touchedUsers.add(id);
  }

  // Ordinary Account self-service needs no organizational scan unless a
  // related Principal or delegated User actually changed.
  if (!touchedUsers.size && !principals.length && !extensions.length) return;

  const hierarchyChanged = principals.some(
    ([, old, row]) =>
      old?.id !== row?.id ||
      old?.principalType !== row?.principalType ||
      old?.parentId !== row?.parentId ||
      old?.userId !== row?.userId,
  );
  const before = organization();
  const after = hierarchyChanged
    ? resolvePanoptesOrganizationScope(scopeStore(proposed), subject.userId)
    : before;
  const sameScope =
    before !== null &&
    after !== null &&
    before.companyId === after.companyId &&
    before.personId === after.personId;

  for (const [id, old, row] of principals) {
    if (!row) {
      if (!old || !sameScope || !allowed('delete', 'sys-principals', old)) deny();
      if (old.userId) touchedUsers.add(old.userId);
      continue;
    }
    if (old) {
      // A canonical root-only repair may affect an otherwise unchanged record
      // outside the delegation scope; it cannot grant membership or modify data.
      if (isDeepStrictEqual({ ...old, rootId: row.rootId }, row)) {
        const path = ancestry(proposed, id);
        if (path && row.rootId === (path.length > 1 ? path.at(-1) : null)) continue;
      }
      if (
        !allowed('update', 'sys-principals', old) ||
        row.id !== id ||
        row.principalType !== old.principalType ||
        row.platformId !== old.platformId ||
        row.createdById !== old.createdById
      )
        deny();
    } else if (
      !allowed('create', 'sys-principals') ||
      row.id !== id ||
      row.platformId !== PANOPTES_PLATFORM_ID ||
      !contextualValueMatches(subject, 'sys-principals', 'principalType', 'create', row)
    )
      deny();
    if (!old && sameScope && independentlyCreatedCustomer(subject, before, committed, proposed, id))
      continue;
    // The resolved scope already validates the complete ancestry of every member.
    if (
      !sameScope ||
      !after?.containsPrincipal(id) ||
      !contextualValueMatches(
        subject,
        'sys-principals',
        'parentId',
        old ? 'edit' : 'create',
        row,
      ) ||
      row.rootId !== after.rootId
    )
      deny();
    if (old?.userId !== row.userId) {
      if (old?.userId) touchedUsers.add(old.userId);
      if (row.userId) touchedUsers.add(row.userId);
    }
  }

  // Extension rows have exactly the same authorization as their base Principal.
  for (const [id, , row] of extensions) {
    const old = committed.sysPrincipals.get(id);
    if (!row && old && !proposed.sysPrincipals.has(id)) {
      if (!sameScope || !allowed('delete', 'sys-principals', old)) deny();
      continue;
    }
    if (
      !sameScope ||
      (!after?.containsPrincipal(id) &&
        !independentlyCreatedCustomer(subject, before, committed, proposed, id)) ||
      !(old ? allowed('update', 'sys-principals', old) : allowed('create', 'sys-principals'))
    )
      deny();
  }

  // Only a hierarchy/identity change can indirectly relocate an elevated User.
  // Check all such identities, including ambiguous legacy links.
  if (hierarchyChanged) {
    const oldLinks = identityLinks(committed);
    const newLinks = identityLinks(proposed);
    for (const [id, old] of committed.sysUsers) {
      if (old.role === SysBOUserRole.User) continue;
      const previous = oldLinks.get(id) ?? [];
      const current = newLinks.get(id) ?? [];
      if (!isDeepStrictEqual(previous, current)) deny();
      for (const principalId of previous) {
        if (!isDeepStrictEqual(ancestry(committed, principalId), ancestry(proposed, principalId)))
          deny();
      }
    }
  }

  // Creation may leave an owned User unassociated. Every subsequent delegated
  // update must finish with exactly one valid in-scope Person link.
  for (const id of touchedUsers) {
    const old = committed.sysUsers.get(id);
    const current = proposed.sysUsers.get(id);
    if (
      !current &&
      old &&
      sameScope &&
      allowed('delete', 'sys-users', old) &&
      !after?.hasUserLink(id)
    )
      continue;
    if (
      !sameScope ||
      !current ||
      current.role !== SysBOUserRole.User ||
      (old && !allowed('update', 'sys-users', old)) ||
      (!after?.containsUser(id) &&
        (old !== undefined || !after || !isOwnedUnassociatedPanoptesUser(subject, after, current)))
    )
      deny();
  }
}
