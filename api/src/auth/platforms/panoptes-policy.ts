import { createHash } from 'node:crypto';
import {
  isPanoptesDelegatedIdentityEntity,
  PANOPTES_PLATFORM_ID,
  panoptesIdentityFieldRestriction,
  panoptesCompanyHasProjects,
  panoptesIdentityFieldExplanations,
  SysBOPrincipalType,
  SysBOUserRole,
  type SysBOUser,
  type SysBOEntity,
  type SysBOPrincipal,
  type PermissionExplanation,
  type EntryPolicyRecord,
  type PermissionExplanationCode,
} from '@manatos/shared/modern';
import {
  anyRecordRule,
  collectionAdmission,
  deniedRule,
  type AuthorizationRule,
} from '../authorization-rule.js';
import { alternativeExplanations, scopedRule } from '../authorization-rule-internal.js';
import { isRecordCreator } from '../../audit/audit-service.js';
import type { AuthorizationSubject } from '../authorization-service.js';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import type {
  PlatformAuthorizationDecision,
  PlatformAuthorizationPolicy,
} from '../platform-policy.js';
import {
  PANOPTES_PRINCIPAL_EXTENSION,
  resolvePanoptesOrganizationScope,
  type PanoptesOrganizationScope,
  type PanoptesOrganizationStore,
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

type CommittedScopeStore = PanoptesOrganizationStore & Pick<InMemoryDataStore, 'committedUser'>;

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
  if (entityKey === 'sys-principals' && action !== 'delete') {
    if (scope) facts.push(delegatedParentScopeRule(() => scope).explanation);
  }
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
  const hierarchy: PermissionExplanation = {
    ...organizationReason(user ? 'panoptesUserCreate' : 'panoptesPrincipalCreate', scope),
    ...(values?.allowedValues
      ? { allowedValues: values.allowedValues, enumKey: values.enumKey }
      : {}),
  };
  return scopedRule(() => false, true, [
    ...(!user && scope.companyRole === 'Contractor'
      ? alternativeExplanations([hierarchy], [{ code: 'panoptesIndependentEndCustomerCreate' }])
      : [hierarchy]),
    // The main Create reason already carries the same canonical allowed values.
    ...restrictions.filter((fact) => fact !== values),
    ...(!user && scope.companyRole !== 'Contractor'
      ? [{ code: 'panoptesIndependentEndCustomerCreateDenied' as const }]
      : []),
  ]);
}

/** Company, creator and organization read grants compose independently. */
function principalReadRule(
  scope: PanoptesOrganizationScope | null,
  baseline: AuthorizationRule,
  creator?: AuthorizationRule,
): AuthorizationRule {
  return scopedRule(
    (record) =>
      scope?.canReadPrincipal(record.id) === true ||
      (record as SysBOPrincipal).principalType === SysBOPrincipalType.Company ||
      creator?.allows(record) === true,
    baseline.allows(),
    [
      ...alternativeExplanations(
        ...(scope ? [[organizationReason('panoptesPrincipalRead', scope)]] : []),
        [{ code: 'panoptesCompanyRead' }],
        ...(creator && creator.scope !== 'none' ? [creator.explanations] : []),
      ),
      ...(!scope ? [{ code: 'panoptesOrganizationUnavailable' as const }] : []),
    ],
  );
}

function isGuardSupplierOrganization(
  scope: PanoptesOrganizationScope | null,
): scope is PanoptesOrganizationScope {
  return scope?.companyRole === 'GuardSupplier' || scope?.companyRole === 'GuardSupplierAffiliate';
}

/** Guard authority is based on the employer's Company and committed relationships. */
export function panoptesGuardCompanyAccess(
  store: PanoptesOrganizationStore,
  scope: PanoptesOrganizationScope | null,
  role: string,
) {
  const readable = new Set<string>();
  const manageable = new Set<string>();
  if (!scope || (scope.companyRole !== 'Contractor' && !isGuardSupplierOrganization(scope)))
    return { readable, manageable };
  const principals = store.committedAuthorizationRows('sys-principals');
  if (!principals) return { readable, manageable };
  const suppliers = new Set<string>();
  if (scope.companyRole === 'Contractor') {
    for (const project of store.committedAuthorizationRows('sys-projects')?.values() ?? []) {
      const id = project.assignedToCompanyId;
      if (project.contractorCompanyId !== scope.companyId || typeof id !== 'string') continue;
      const companyRole = store.committedExtensionRecord?.(
        PANOPTES_PRINCIPAL_EXTENSION,
        id,
      )?.companyRole;
      if (companyRole === 'GuardSupplier' || companyRole === 'GuardSupplierAffiliate')
        suppliers.add(id);
    }
  }
  for (const [id, company] of principals) {
    if (company.principalType !== SysBOPrincipalType.Company) continue;
    if (scope.containsPrincipal(id)) {
      readable.add(id);
      if (id === scope.companyId || role === SysBOUserRole.Superuser) manageable.add(id);
    }
    if (suppliers.size) {
      let ancestor: string | null = id;
      const visited = new Set<string>();
      while (ancestor && !visited.has(ancestor)) {
        visited.add(ancestor);
        const row = principals.get(ancestor);
        if (row?.principalType !== SysBOPrincipalType.Company) break;
        if (suppliers.has(ancestor)) {
          readable.add(id);
          break;
        }
        ancestor = typeof row.parentId === 'string' ? row.parentId : null;
      }
    }
  }
  return { readable, manageable };
}

function assignedProjectReadRule(
  store: CommittedScopeStore,
  scope: PanoptesOrganizationScope,
  entityKey: string,
  baseline: AuthorizationRule,
  creator: AuthorizationRule,
): AuthorizationRule {
  const projects = store.committedAuthorizationRows('sys-projects');
  return anyRecordRule(
    scopedRule(
      (record) => {
        const projectId =
          entityKey === 'sys-projects'
            ? record.id
            : (record as SysBOEntity & { projectId?: unknown }).projectId;
        return (
          typeof projectId === 'string' &&
          projects?.get(projectId)?.assignedToCompanyId === scope.companyId
        );
      },
      baseline.allows(),
      [{ code: 'panoptesAssignedProjectRead' }],
    ),
    creator,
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
  let guardAccess: ReturnType<typeof panoptesGuardCompanyAccess> | undefined;
  const guards = () =>
    (guardAccess ??= panoptesGuardCompanyAccess(store, organization(), subject.role));
  const decide: PlatformAuthorizationDecision = ({ action, entityKey, baseline, creator }) => {
    if (
      entityKey === 'sys-guards' &&
      subject.role !== SysBOUserRole.Admin &&
      baseline.scope !== 'none'
    ) {
      const access = guards();
      if (!access.manageable.size) return deniedRule('panoptesGuardAccessDenied');
      if (action === 'read')
        return scopedRule(
          (record) =>
            access.readable.has(
              String(
                (record as SysBOEntity & { employerCompanyId?: string }).employerCompanyId ?? '',
              ),
            ),
          baseline.allows(),
          [
            { code: 'panoptesGuardCompanyHierarchy' },
            ...(organization()?.companyRole === 'Contractor'
              ? [{ code: 'panoptesGuardAssignedSupplierRead' as const }]
              : []),
          ],
        );
      return scopedRule(
        (record) =>
          access.manageable.has(
            String(
              (record as SysBOEntity & { employerCompanyId?: string }).employerCompanyId ?? '',
            ),
          ),
        action === 'create' && baseline.allows(),
        [
          {
            code:
              subject.role === SysBOUserRole.Superuser
                ? 'panoptesGuardCompanyHierarchy'
                : 'panoptesGuardOwnCompany',
          },
        ],
      );
    }
    if (
      entityKey === 'sys-projects' ||
      entityKey === 'sys-project-locations' ||
      entityKey === 'sys-posts'
    ) {
      let rule = baseline;
      if (subject.role !== SysBOUserRole.Admin && baseline.scope !== 'none') {
        if (action === 'create') {
          if (organization()?.companyRole !== 'Contractor')
            return deniedRule('panoptesContractorCreateRequired');
          rule = {
            ...baseline,
            explanations: [...baseline.explanations, { code: 'panoptesContractorCreateRequired' }],
          };
        } else if (action === 'update' || action === 'delete') {
          rule = creator;
        } else if (action === 'read') {
          const currentScope = organization();
          if (isGuardSupplierOrganization(currentScope))
            rule = assignedProjectReadRule(store, currentScope, entityKey, baseline, creator);
        }
      }
      if (
        entityKey === 'sys-projects' &&
        rule.scope !== 'none' &&
        (action === 'create' || action === 'update')
      )
        return {
          ...rule,
          explanations: [...rule.explanations, { code: 'panoptesProjectCompanyReferences' }],
        };
      return rule;
    }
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
    if (action === 'read') return principalReadRule(currentScope, baseline, creator);
    return delegatedPrincipalMutationRule(subject, store, currentScope, action, baseline);
  };
  decide.recordScopeRevision = () => recordScopeRevision(subject, store, organization());
  decide.capabilities = () => ({
    independentEndCustomerCreate:
      subject.role === SysBOUserRole.Superuser && organization()?.companyRole === 'Contractor',
  });
  decide.referenceRestrictions = () => {
    const values = [...guards().manageable].sort();
    return values.length ? { 'sys-guards': { employerCompanyId: { field: 'id', values } } } : {};
  };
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
  if (entityKey === 'sys-guards') {
    const scope = panoptesReadScope(subject, store);
    return scope ? { employerCompanyId: scope.companyId, ...values } : values;
  }
  if (!isPanoptesDelegatedIdentityEntity(entityKey)) return values;
  const scope = panoptesDelegationScope(subject, store);
  if (!scope) return values;
  const user = entityKey === 'sys-users';
  return {
    ...(user
      ? { role: SysBOUserRole.User }
      : {
          parentId:
            values.companyRole === 'EndCustomer' && values.principalType === 'Company'
              ? null
              : scope.companyId,
        }),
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
  const facts: unknown[] | null = rows
    ? [
        scope?.personId ?? null,
        scope?.companyId ?? null,
        scope?.rootId ?? null,
        scope?.companyRole ?? null,
        [...rows.entries()]
          .filter(
            ([id, row]) =>
              scope?.canReadPrincipal(id) ||
              row.principalType === SysBOPrincipalType.Company ||
              isRecordCreator(subject.userId, row as unknown as SysBOEntity),
          )
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([id, row]) => [
            id,
            row.principalType,
            store.committedExtensionRecord?.(PANOPTES_PRINCIPAL_EXTENSION, id)?.companyRole ?? null,
            row.parentId,
            row.userId,
            typeof row.userId === 'string' && scope?.containsUser(row.userId)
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
  if (facts && isGuardSupplierOrganization(scope)) {
    facts.push(
      [...(store.committedAuthorizationRows('sys-projects')?.entries() ?? [])]
        .filter(([, project]) => project.assignedToCompanyId === scope.companyId)
        .map(([id]) => id)
        .sort(),
    );
  }
  if (facts && scope?.companyRole === 'Contractor') {
    facts.push([...panoptesGuardCompanyAccess(store, scope, subject.role).readable].sort());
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
  fieldRestriction(subject, store, entityKey, field, mode, record) {
    if (entityKey === 'sys-guards' && field === 'employerCompanyId' && mode !== 'view') {
      const values = [
        ...panoptesGuardCompanyAccess(store, panoptesReadScope(subject, store), subject.role)
          .manageable,
      ].sort();
      return { reference: { field: 'id', values } };
    }
    return panoptesIdentityFieldRestriction(
      {
        ...subject,
        independentEndCustomerCreate:
          field === 'companyRole' &&
          panoptesDelegationScope(subject, store)?.companyRole === 'Contractor',
      },
      entityKey,
      field,
      mode,
      {
        ...record,
        companyRoleLocked:
          field === 'companyRole' &&
          entityKey === 'sys-principals' &&
          panoptesCompanyHasProjects(
            record.id,
            store.committedAuthorizationRows('sys-projects')?.values() ?? [],
          ),
      },
    );
  },
  prepare: preparePanoptesScopedEligibility,
};
