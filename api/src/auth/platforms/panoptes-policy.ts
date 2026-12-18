import { createHash } from 'node:crypto';
import {
  isPanoptesDelegatedIdentityEntity,
  PANOPTES_PLATFORM_ID,
  panoptesIdentityFieldRestriction,
  panoptesIdentityFieldExplanations,
  SysBOPrincipalType,
  SysBOUserRole,
  type SysBOUser,
  type PermissionExplanation,
  type EntryPolicyRecord,
  type PermissionExplanationCode,
} from '@manatos/shared/modern';
import { collectionAdmission, deniedRule, type AuthorizationRule } from '../authorization-rule.js';
import { alternativeExplanations, scopedRule } from '../authorization-rule-internal.js';
import { isRecordCreator } from '../../audit/audit-service.js';
import type { AuthorizationSubject } from '../authorization-service.js';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import type {
  PlatformAuthorizationDecision,
  PlatformAuthorizationPolicy,
} from '../platform-policy.js';
import {
  resolvePanoptesOrganizationScope,
  type PanoptesOrganizationScope,
} from './panoptes-organization-scope.js';

// The transaction guard and its report use the same protected authentication facts.
export const panoptesProtectedAuthenticationFields = Object.freeze([
  'emailVerified',
  'emailVerifiedAt',
  'emailVerificationSource',
  'passwordHash',
  'passwordChangedAt',
] as const);

export function panoptesRequiresProposedMutation(subject: AuthorizationSubject): boolean {
  return subject.role === SysBOUserRole.Superuser;
}

// The same supporting-record restriction drives capability projection and
// proposed-state validation, including legacy aggregate mutation paths.
export const panoptesContactCollections = [
  'sysEmailAddresses',
  'sysPrincipalEmailAddresses',
  'sysTelephoneNumbers',
  'sysPrincipalTelephoneNumbers',
  'sysAddresses',
  'sysPrincipalAddresses',
] as const;

export function panoptesRestrictedSupportingRecords(
  subject: AuthorizationSubject,
): readonly (typeof panoptesContactCollections)[number][] {
  return subject.role === SysBOUserRole.Superuser ? panoptesContactCollections : [];
}

/** An ambiguous or out-of-scope link is not an absent link. */
function isUnassociatedPanoptesUser(
  scope: PanoptesOrganizationScope,
  user: SysBOUser | null | undefined,
): boolean {
  return (
    !!user &&
    user.role === SysBOUserRole.User &&
    user.platformId === PANOPTES_PLATFORM_ID &&
    !scope.hasUserLink(user.id)
  );
}

/** Newly created pending Users must have the authenticated creator identity. */
export function isOwnedUnassociatedPanoptesUser(
  subject: AuthorizationSubject,
  scope: PanoptesOrganizationScope,
  user: SysBOUser | null | undefined,
): boolean {
  return (
    isUnassociatedPanoptesUser(scope, user) && isRecordCreator(subject.userId, user ?? undefined)
  );
}

type CommittedScopeStore = Pick<InMemoryDataStore, 'committedAuthorizationRows' | 'committedUser'>;

function organizationReason(
  code: PermissionExplanationCode,
  scope: PanoptesOrganizationScope | null,
): PermissionExplanation {
  return { code, ...(scope?.companyName ? { organizationName: scope.companyName } : {}) };
}

function organizationUnavailable() {
  return deniedRule('panoptesOrganizationUnavailable');
}

function delegatedParentScopeRule(scope: () => PanoptesOrganizationScope | null) {
  return {
    allows(candidate: EntryPolicyRecord): boolean {
      return typeof candidate.id === 'string' && scope()?.containsPrincipal(candidate.id) === true;
    },
    explanation: { code: 'panoptesParentScope' as const },
  };
}

/** Supplemental facts come from the actual Field cases and transaction gate.
 * An unavailable organization cannot imply delegated access to other Users. */
function contextualMutationExplanations(
  subject: AuthorizationSubject,
  entityKey: string,
  action: 'create' | 'update' | 'delete',
  scope: PanoptesOrganizationScope | null,
): readonly PermissionExplanation[] {
  const facts: PermissionExplanation[] =
    action === 'delete'
      ? []
      : [
          ...panoptesIdentityFieldExplanations(
            subject,
            entityKey,
            action === 'create' ? 'create' : 'edit',
          ),
        ].filter(
          (fact) =>
            scope ||
            fact.field?.condition?.kind !== 'delegatedUser' ||
            !fact.field.condition.matches,
        );
  if (scope && entityKey === 'sys-principals' && action !== 'delete')
    facts.push(delegatedParentScopeRule(() => scope).explanation);
  if (panoptesRequiresProposedMutation(subject)) facts.push({ code: 'proposedStateChecked' });
  if (
    scope &&
    entityKey === 'sys-users' &&
    action !== 'delete' &&
    panoptesProtectedAuthenticationFields.length
  )
    facts.push({ code: 'protectedAuthenticationFields' });
  return facts;
}

/** Collection Create admission is not a grant to any already materialized row.
 * The same contextual Field declaration supplies the reported allowed values. */
function delegatedCreateRule(
  subject: AuthorizationSubject,
  entityKey: string,
  scope: PanoptesOrganizationScope,
): AuthorizationRule {
  const user = entityKey === 'sys-users';
  const restrictions = contextualMutationExplanations(subject, entityKey, 'create', scope);
  const values = restrictions.find(
    (fact) =>
      fact.code === 'fieldAllowedValues' &&
      fact.field?.fieldKey === (user ? 'role' : 'principalType'),
  );
  return scopedRule(() => false, true, [
    {
      ...organizationReason(user ? 'panoptesUserCreate' : 'panoptesPrincipalCreate', scope),
      ...(values?.allowedValues
        ? { allowedValues: values.allowedValues, enumKey: values.enumKey }
        : {}),
    },
    // The main Create reason already carries the same canonical allowed values.
    ...restrictions.filter((fact) => fact !== values),
  ]);
}

/** Ordinary Users retain independent creator Read; Superusers use delegated
 * organization Read only. Visible ancestors are not writable members. */
function principalReadRule(
  scope: PanoptesOrganizationScope | null,
  baseline: AuthorizationRule,
  creator?: AuthorizationRule,
): AuthorizationRule {
  if (!scope && !creator) return collectionAdmission(organizationUnavailable(), baseline.allows());
  return scopedRule(
    (record) => scope?.canReadPrincipal(record.id) === true || creator?.allows(record) === true,
    baseline.allows(),
    scope
      ? alternativeExplanations(
          [organizationReason('panoptesPrincipalRead', scope)],
          ...(creator && creator.scope !== 'none' ? [creator.explanations] : []),
        )
      : [
          organizationReason('panoptesOrganizationUnavailable', null),
          ...(creator && creator.scope !== 'none' ? creator.explanations : []),
        ],
  );
}

function delegatedUserRule(
  subject: AuthorizationSubject,
  store: CommittedScopeStore,
  scope: PanoptesOrganizationScope | null,
  action: 'read' | 'update' | 'delete',
  baseline: AuthorizationRule,
): AuthorizationRule {
  if (action === 'delete' && (!scope || baseline.scope === 'none'))
    return !scope ? organizationUnavailable() : collectionAdmission(baseline, false);
  const organization = organizationReason(
    !scope
      ? 'panoptesOrganizationUnavailable'
      : action === 'read'
        ? 'panoptesUserRead'
        : action === 'update'
          ? 'panoptesUserUpdate'
          : 'panoptesUserDelete',
    scope,
  );
  const self = baseline.explanations
    .filter((item) => item.code === 'selfRead' || item.code === 'selfUpdate')
    .map((item) => {
      const fact = { ...item };
      delete fact.alternativePath;
      return fact;
    });
  return scopedRule(
    (record) => {
      if (record.id === subject.userId) return action !== 'delete' && baseline.allows(record);
      if (!scope) return false;
      if (action === 'read' && scope.containsUser(record.id)) return true;
      const user = store.committedUser(record.id);
      const pending = isUnassociatedPanoptesUser(scope, user);
      if (action === 'read') return pending && baseline.allows(record);
      if (user?.role !== SysBOUserRole.User) return false;
      if (action === 'delete')
        return (scope.containsUser(record.id) || pending) && baseline.allows(record);
      return scope.containsUser(record.id) || (pending && baseline.allows(record));
    },
    action === 'read' && baseline.allows(),
    [
      // Only own-User self-service survives independently of organization membership.
      ...(scope && self.length
        ? alternativeExplanations([organization], self)
        : [organization, ...self]),
      ...baseline.explanations.filter((item) => item.code === 'creatorRelatedChanges'),
      ...(action === 'read'
        ? []
        : contextualMutationExplanations(subject, 'sys-users', action, scope)),
    ],
  );
}

function delegatedPrincipalMutationRule(
  subject: AuthorizationSubject,
  store: CommittedScopeStore,
  scope: PanoptesOrganizationScope | null,
  action: 'update' | 'delete',
  baseline: AuthorizationRule,
): AuthorizationRule {
  if (!scope) return organizationUnavailable();
  if (action === 'delete' && baseline.scope === 'none') return collectionAdmission(baseline, false);
  return scopedRule(
    (record) => {
      if (!scope.containsPrincipal(record.id)) return false;
      if (record.id === scope.companyId || record.id === scope.personId) return false;
      const principal = store.committedAuthorizationRows('sys-principals')?.get(record.id);
      if (!principal) return false;
      const userId = principal.userId;
      const eligible =
        userId == null ||
        userId === '' ||
        (typeof userId === 'string' &&
          scope.containsUser(userId) &&
          store.committedUser(userId)?.role === SysBOUserRole.User);
      return eligible && (action !== 'delete' || baseline.allows(record));
    },
    false,
    [
      organizationReason(
        action === 'delete' ? 'panoptesPrincipalDelete' : 'panoptesPrincipalUpdate',
        scope,
      ),
      ...baseline.explanations.filter((item) => item.code === 'creatorRelatedChanges'),
      ...contextualMutationExplanations(subject, 'sys-principals', action, scope),
    ],
  );
}

/** Current-record eligibility for an authorized, active Panoptes runtime only.
 * Writes additionally require proposed-state enforcement. The prepared rules
 * and revision share one operation-local committed organization resolution. */
export function preparePanoptesScopedEligibility(
  subject: AuthorizationSubject,
  store: CommittedScopeStore,
  resolveScope = () => panoptesReadScope(subject, store),
): PlatformAuthorizationDecision {
  let scope: PanoptesOrganizationScope | null | undefined;
  const organization = () => {
    if (scope === undefined) scope = resolveScope();
    return scope;
  };
  const decide: PlatformAuthorizationDecision = ({ action, entityKey, baseline, creator }) => {
    if (!isPanoptesDelegatedIdentityEntity(entityKey)) return undefined;
    if (subject.role === SysBOUserRole.User) {
      if (entityKey !== 'sys-principals' || action !== 'read') return undefined;
      return principalReadRule(organization(), baseline, creator);
    }
    if (subject.role !== SysBOUserRole.Superuser) return undefined;
    const currentScope = organization();
    if (action === 'create')
      return currentScope
        ? delegatedCreateRule(subject, entityKey, currentScope)
        : organizationUnavailable();
    if (entityKey === 'sys-users')
      return delegatedUserRule(subject, store, currentScope, action, baseline);
    if (action === 'read') return principalReadRule(currentScope, baseline);
    return delegatedPrincipalMutationRule(subject, store, currentScope, action, baseline);
  };
  decide.recordScopeRevision = () => recordScopeRevision(subject, store, organization());
  return decide;
}

/** Read membership shares the validated hierarchy, without granting delegation. */
function panoptesReadScope(
  subject: AuthorizationSubject,
  store: Pick<InMemoryDataStore, 'committedAuthorizationRows' | 'committedUser'>,
): PanoptesOrganizationScope | null {
  const actor = store.committedUser(subject.userId);
  if (
    (subject.role !== SysBOUserRole.User && subject.role !== SysBOUserRole.Superuser) ||
    actor?.role !== subject.role ||
    actor.enabled !== true
  )
    return null;
  return resolvePanoptesOrganizationScope(store, subject.userId);
}

/** Fresh committed identity for an already authorized Panoptes request.
 * Platform entitlement is resolved at dispatch, not from the record's origin. */
export function panoptesDelegationScope(
  subject: AuthorizationSubject,
  store: Pick<InMemoryDataStore, 'committedAuthorizationRows' | 'committedUser'>,
): PanoptesOrganizationScope | null {
  return subject.role === SysBOUserRole.Superuser ? panoptesReadScope(subject, store) : null;
}

/** Defaults are suggestions, never coercions of a submitted value. The mutation
 * guard rejects invalid explicit values and verifies the final hierarchy. */
export function panoptesCreateDefaults(
  subject: AuthorizationSubject,
  store: Pick<InMemoryDataStore, 'committedAuthorizationRows' | 'committedUser'>,
  entityKey: string,
  values: Readonly<Record<string, unknown>>,
  purpose: 'create' | 'draft' = 'create',
): Readonly<Record<string, unknown>> {
  if (!isPanoptesDelegatedIdentityEntity(entityKey)) return values;
  const scope = panoptesDelegationScope(subject, store);
  if (!scope) return values;
  const user = entityKey === 'sys-users';
  return {
    ...(user ? { role: SysBOUserRole.User } : { parentId: scope.companyId }),
    // These are public draft facts, not writable payload or persistence defaults.
    ...(purpose === 'draft'
      ? {
          platformId: PANOPTES_PLATFORM_ID,
          ...(user ? { emailVerified: false, hasPassword: false } : {}),
        }
      : {}),
    ...values,
  };
}

/** The only cross-scope result needed by Principal's canonical root calculation
 * is the root ID, not the ancestor record or any of its other fields. */
export function panoptesPrincipalRoot(
  subject: AuthorizationSubject,
  store: Pick<InMemoryDataStore, 'committedAuthorizationRows' | 'committedUser'>,
  parentId: string,
): string | undefined {
  const scope = panoptesDelegationScope(subject, store);
  if (!scope?.containsPrincipal(parentId)) return undefined;
  const parent = store.committedAuthorizationRows('sys-principals')?.get(parentId);
  return parent?.principalType === SysBOPrincipalType.Company ||
    parent?.principalType === SysBOPrincipalType.Group
    ? scope.rootId
    : undefined;
}

/** Include only facts affecting this actor's record authorization and candidate scope.
 * Ordinary record edits and unrelated organizations do not invalidate the UI. */
function recordScopeRevision(
  subject: AuthorizationSubject,
  store: CommittedScopeStore,
  scope: PanoptesOrganizationScope | null,
): string | undefined {
  if (subject.role !== SysBOUserRole.Superuser && subject.role !== SysBOUserRole.User)
    return undefined;
  const rows = store.committedAuthorizationRows('sys-principals');
  const facts: unknown[] | null =
    scope && rows
      ? [
          scope.personId,
          scope.companyId,
          scope.rootId,
          [...rows.entries()]
            .filter(([id]) => scope.canReadPrincipal(id))
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([id, row]) => [
              id,
              row.principalType,
              row.parentId,
              row.userId,
              typeof row.userId === 'string' && scope.containsUser(row.userId)
                ? (store.committedUser(row.userId)?.role ?? null)
                : null,
            ]),
        ]
      : null;
  if (facts && scope && subject.role === SysBOUserRole.Superuser) {
    // A pending owned User can lose authority through a link outside the
    // visible hierarchy, without any change to the visible Principal rows.
    const pending: string[] = [];
    for (const id of store.committedAuthorizationRows('sys-users')?.keys() ?? []) {
      if (isOwnedUnassociatedPanoptesUser(subject, scope, store.committedUser(id)))
        pending.push(id);
    }
    if (pending.length) facts.push(pending.sort());
  }
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex');
}

export const panoptesPolicy: PlatformAuthorizationPolicy = {
  restrictedSupportingRecordNames: panoptesRestrictedSupportingRecords,
  referenceChoiceAllowed(subject, store, entityKey, field, candidate) {
    if (
      subject.role !== SysBOUserRole.Superuser ||
      entityKey !== 'sys-principals' ||
      field !== 'parentId'
    )
      return undefined;
    return delegatedParentScopeRule(() => panoptesDelegationScope(subject, store)).allows(
      candidate,
    );
  },
  fieldRestriction(subject, _store, entityKey, field, mode, record) {
    return panoptesIdentityFieldRestriction(subject, entityKey, field, mode, record);
  },
  prepare: preparePanoptesScopedEligibility,
};
