import {
  ForbiddenAppError,
  SysBOUserRole,
  FAVORED_LIST_ENTITY,
  objectSubsystemOwner,
  createRuntimeUserPermissions,
  effectiveUserPermissions,
  entryPolicyReferenceMatches,
  entryPolicyLockedValue,
  type EntryPolicyMode,
  type EntryPolicyRecord,
  type EntryReferenceRestrictionMap,
  effectiveObjectKeys,
  allManatOSEntityDeclarations,
  allManatOSObjectMetadata,
  MANATOS_COMPANY,
  authorizedPlatformIds,
  type ManatOSUserPermissionsContext,
  type EntityCollectionAuthorizationCapabilities,
  type EntityPermissionOverrides,
  type EntityOperationScopes,
  type EntityOperationScopeMap,
  type EntityOperationExplanationMap,
  type EntityOperationExplanations,
  type PermissionExplanations,
  type PermissionExplanation,
  type SysBOAuthorizationCapabilities,
  type PlatformAuthorizationCapabilities,
  type SysBOEntity,
  type SysBOMetadata,
  type OwnedRecordBinding,
  resolveOwnedRecordBinding,
  isCanonicalGuidFieldValue,
  type RelatedCollectionWriteBinding,
  isOwnerCollectionWriteBinding,
  isRecordSavingField,
  permissionContextSummaries,
  isPermissionReportRows,
  ownerCollectionPaths,
  permissionContextEntityKeys,
  type OwnerCollectionPermissionMap,
} from '@manatos/shared/modern';
import { operationContext } from '@manatos/shared/node';
import { apiContextRuntime } from '../context/api-context-runtime.js';
import { isRecordCreator } from '../audit/audit-service.js';
import type { RelatedDeleteAuthorization } from '../services/relationships/integrity-service.js';

import {
  allowAll,
  anyRecordRule,
  collectionAdmission,
  creatorRecordRule,
  deniedRule,
  denyAll,
  identityEndpointRule,
  lastUpdaterRule,
  organizationReadRule,
  readRuleExplanations,
  selfRule,
  userDeletionRule,
  userRoleChangeRestriction,
  freezeExplanations,
  hasIndependentIdentityAuthority,
  type AuthorizationRule,
} from './authorization-rule.js';
import {
  describeOwnerCollection,
  ownerCollectionRule,
  supportingMutationAllowed,
  supportingAuthority,
} from './owner-collection-policy.js';
import type { InMemoryDataStore } from '../storage/in-memory-data-store.js';
import {
  resolvePlatformAuthorizationPolicy,
  resolvePlatformFavoredListAudience,
  type PlatformAuthorizationDecision,
} from './platform-policy.js';
import { prepareFavoredListPolicy } from './favored-list-policy.js';
import {
  hasExclusiveOwnedRecordOwner,
  ownedRecordOwnerIndex,
} from '../services/sysbo/owned-record-ownership.js';

type EffectiveOwnedBinding = OwnedRecordBinding<SysBOMetadata<SysBOEntity>>;

/** Server-owned facts for one admitted path. No caller-supplied target identity.
 * Mutation eligibility is advisory until rechecked inside the owning Save,
 * including proposed-root rules, final membership and scoped validation. */
export type OwnedRecordAccess =
  | { readonly status: 'forbidden' | 'unavailable' }
  | {
      readonly status: 'ready';
      readonly binding: EffectiveOwnedBinding;
      readonly targetId: string | null;
      readonly mutationAllowed: boolean;
    };

/**
 * Transport-neutral authenticated subject.
 *
 * AccessTokenContext already has this shape, so it can be passed
 * directly without making AuthorizationService depend on Express.
 */
export interface AuthorizationSubject {
  userId: string;
  userName: string;
  role: SysBOUserRole;
  platformId?: string | null;
  readonly permissions?: ManatOSUserPermissionsContext;
}

export type SysBOAuthorizationAction = 'read' | 'create' | 'update' | 'delete';
const actions = ['read', 'create', 'update', 'delete'] as const;

/** Additional enforcement phases are not independently authored grants.
 * Report only phases applicable to a permitted operation and the real metadata. */
function operationExplanations(
  action: SysBOAuthorizationAction,
  key: string,
  role: SysBOUserRole,
  rule: AuthorizationRule,
): PermissionExplanations {
  const explanations = action === 'read' ? readRuleExplanations(rule) : rule.explanations;
  if (rule.scope === 'none') {
    // Collection admission can survive even when no concrete record is readable.
    // Keep the denied record scope and report the independent List admission.
    return action === 'read' && rule.allows()
      ? freezeExplanations([...explanations, { code: 'listAdmissionOnly' }])
      : explanations;
  }
  const facts: PermissionExplanation[] = [];
  if (rule.scope === 'scoped' && action !== 'create')
    facts.push({
      code: action === 'read' && rule.allows() ? 'listAdmissionOnly' : 'recordScopeChecked',
    });
  if (
    action === 'update' &&
    userRoleChangeRestriction(role, key) &&
    !explanations.some(
      (fact) =>
        fact.code === 'fieldLocked' && fact.field?.fieldKey === 'role' && !fact.field.condition,
    )
  )
    facts.push({ code: 'fieldLocked', field: { entityKey: key, fieldKey: 'role' } });
  if (
    (action === 'create' || action === 'update') &&
    (key === 'sys-users' || key === 'sys-principals') &&
    !hasIndependentIdentityAuthority(role)
  )
    facts.push({ code: 'identityAssignmentRestricted' });
  const metadata = allManatOSEntityDeclarations[key]?.metadata;
  if (metadata && (action === 'create' || action === 'update')) {
    if (Object.values(metadata.fieldDefinition).some((field) => !isRecordSavingField(field)))
      facts.push({ code: 'fieldEditabilityChecked' });
    if (
      Object.keys(metadata.relationships ?? {}).length ||
      Object.values(metadata.fieldDefinition).some((field) => field.inverseRelationship)
    )
      facts.push({ code: 'referenceTargetsChecked' });
    facts.push({ code: 'dataIntegrityChecked' });
  }
  if (metadata && action === 'delete') facts.push({ code: 'dataIntegrityChecked' });
  return facts.length ? freezeExplanations([...explanations, ...facts]) : explanations;
}

/**
 * Central authorization service for SysBO access.
 *
 * Platform-owned business entities use platform entitlement; protected
 * administration and company-owned records retain their existing rules.
 */
export class AuthorizationService {
  private readonly projections = new WeakMap<
    ManatOSUserPermissionsContext,
    {
      revision: number;
      identity: string;
      session?: ManatOSUserPermissionsContext;
      request?: ManatOSUserPermissionsContext;
    }
  >();

  constructor(private readonly store: InMemoryDataStore) {}

  /** Bind an asynchronous read and its authorization to one committed revision. */
  beginCommittedRead(): () => void {
    return this.store.beginCommittedRead();
  }

  async assertCan(
    action: SysBOAuthorizationAction,
    subject: AuthorizationSubject,
    sysBOKey: string,
    record?: SysBOEntity,
  ): Promise<void> {
    await operationContext.run('Authorize SysBO operation', async (scope) => {
      scope.addContext({ action, sysBOKey, userId: subject.userId, recordId: record?.id ?? null });

      const allowed = await this.can(action, subject, sysBOKey, record);

      if (!allowed) {
        throw new ForbiddenAppError(
          `${subject.userName} is not authorized to ${action} ${sysBOKey}.`,
        );
      }
    });
  }

  /** Apply the same protected User role policy to every record-update transport. */
  async assertCanUpdate(
    subject: AuthorizationSubject,
    entityKey: string,
    record: SysBOEntity,
    changes: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await this.assertCan('update', subject, entityKey, record);
    if (
      userRoleChangeRestriction(subject.role, entityKey) &&
      changes.role !== undefined &&
      changes.role !== (record as { role?: unknown }).role
    )
      throw new ForbiddenAppError('Only an Admin may change a user role.');
  }

  /**
   * Resolve the capability set exposed to clients for one SysBO scope.
   *
   * Collection scope has no target record, therefore update/delete are false.
   * Record scope reuses the exact same can() policy used by mutation routes.
   *
   * This is a projection only. Every eventual API operation must still call
   * assertCan()/can() at execution time so clients can never turn a stale
   * capability snapshot into authorization.
   */
  async capabilities(
    subject: AuthorizationSubject,
    sysBOKey: string,
    record?: SysBOEntity,
  ): Promise<SysBOAuthorizationCapabilities> {
    if (!this.entityInRuntime(sysBOKey))
      return { read: false, create: false, update: false, delete: false };
    return this.capabilitiesForPolicy(
      this.activePlatformPolicy(subject),
      subject,
      sysBOKey,
      record,
    );
  }

  private capabilitiesForPolicy(
    policy: PlatformAuthorizationDecision | undefined,
    subject: AuthorizationSubject,
    key: string,
    record?: SysBOEntity,
  ): SysBOAuthorizationCapabilities {
    const rule = (action: SysBOAuthorizationAction) =>
      this.resolveRule(policy, action, subject, key);
    return {
      read: rule('read').allows(record),
      create: rule('create').allows(),
      update: !!record && rule('update').allows(record),
      delete: !!record && rule('delete').allows(record),
    };
  }

  /**
   * Resolve collection capabilities for several entities through the same
   * authoritative can() policy used by CRUD and per-entity capability routes.
   * This projection exists so shell/navigation consumers do not reconstruct
   * role/entity visibility rules independently.
   */
  async entityCollectionCapabilities(
    subject: AuthorizationSubject,
    sysBOKeys: readonly string[],
  ): Promise<EntityCollectionAuthorizationCapabilities> {
    const policy = this.activePlatformPolicy(subject);
    return Object.fromEntries(
      [...new Set(sysBOKeys)].map((key) => [
        key,
        this.entityInRuntime(key)
          ? this.capabilitiesForPolicy(policy, subject, key)
          : { read: false, create: false, update: false, delete: false },
      ]),
    );
  }

  /** Resolve immutable default session grants, then current platform extensions.
   * INVARIANT: functional permissions and their descriptions must agree 100%.
   * Establish both together at Sign In from the same canonical rules, never
   * from independently maintained policy/description tables. Refresh them
   * together when committed authority changes; evaluate the same rules
   * against concrete records and proposed state at execution. */
  sessionPermissions({
    userId,
    userName,
    role,
    platformId,
  }: AuthorizationSubject): ManatOSUserPermissionsContext {
    const subject = { userId, userName, role, platformId: platformId ?? null };
    const platformCapabilities: Record<string, { platformAccess: boolean }> = {};
    // Include supporting Entities used by related collections, not just public CRUD routes.
    const entityKeys = effectiveObjectKeys(MANATOS_COMPANY, null);
    for (const platform of MANATOS_COMPANY.platforms) {
      if (!AuthorizationService.canAccessPlatform(subject, platform.id)) continue;
      platformCapabilities[platform.id] = { platformAccess: true };
      for (const key of effectiveObjectKeys(MANATOS_COMPANY, platform)) entityKeys.add(key);
    }
    const hasPlatformAccess = Object.keys(platformCapabilities).length > 0;
    const bookmarkGrants = this.favoredListAuthorization(subject, null, undefined).rules;
    const entities = Object.fromEntries(
      [...entityKeys]
        .filter((key) => Object.hasOwn(allManatOSEntityDeclarations, key))
        .map((key) => {
          if (key === FAVORED_LIST_ENTITY)
            return [
              key,
              {
                read: bookmarkGrants.read.allows(),
                create: bookmarkGrants.create.allows(),
                update: false,
                delete: false,
              },
            ] as const;
          const read = this.resolveRule(
            undefined,
            'read',
            subject,
            key,
            hasPlatformAccess,
          ).allows();
          const create = this.resolveRule(
            undefined,
            'create',
            subject,
            key,
            hasPlatformAccess,
          ).allows();
          return [key, { read, create, update: false, delete: false }] as const;
        }),
    );
    const defaults = createRuntimeUserPermissions(subject.role, platformCapabilities, entities);
    return this.refreshSessionPermissions(subject, defaults);
  }

  /** Replace only policy deltas, using committed facts and the original session grants.
   * Never use a previous extension as the input to another extension. */
  refreshSessionPermissions(
    subject: AuthorizationSubject,
    defaults: ManatOSUserPermissionsContext,
    projection: 'session' | 'request' = 'session',
  ): ManatOSUserPermissionsContext {
    if (subject.role !== defaults.userRole) throw new Error('User permission role mismatch');
    const revision = this.store.authorizationRevision;
    const identity = JSON.stringify([
      subject.userId,
      subject.userName,
      subject.role,
      subject.platformId ?? null,
    ]);
    const cached = this.projections.get(defaults);
    const current =
      typeof revision === 'number' && cached?.revision === revision && cached.identity === identity
        ? cached
        : undefined;
    if (current?.[projection]) return current[projection];
    const base = { ...effectiveUserPermissions(defaults, null) };
    delete base.platformReferenceRestrictions;
    const authenticated = { ...subject, permissions: base };
    const extensions: Record<string, EntityPermissionOverrides> = {};
    const revisions: Record<string, string> = {};
    const capabilityOverrides: Record<string, Readonly<Record<string, boolean>>> = {};
    const referenceRestrictions: Record<string, EntryReferenceRestrictionMap> = {};
    const summaries: Record<string, EntityOperationScopeMap> = {};
    const explanations: Record<string, EntityOperationExplanationMap> = {};
    const ownerCollections: Record<string, OwnerCollectionPermissionMap> = {};
    const hasPlatformAccess = AuthorizationService.allowedPlatformIds(authenticated).length > 0;
    const project = (
      contextId: string,
      keys: ReadonlySet<string>,
      policy?: PlatformAuthorizationDecision,
      restrictedSupportingNames: readonly string[] = [],
    ) => {
      const scopes: Record<string, EntityOperationScopes> = {};
      const reasons: Record<string, EntityOperationExplanations> = {};
      const overrides: Record<string, Readonly<Partial<SysBOAuthorizationCapabilities>>> = {};
      const resolvedRules = new Map<string, Record<SysBOAuthorizationAction, AuthorizationRule>>();
      for (const key of keys) {
        const owner = objectSubsystemOwner(key);
        if (!owner || (owner.kind === 'platform' && owner.platformId !== contextId)) continue;
        const grants =
          base.platforms[owner.kind === 'manatos' ? 'common' : owner.platformId]?.entities[key];
        if (!grants) continue;
        const rules =
          key === FAVORED_LIST_ENTITY
            ? this.favoredListAuthorization(
                authenticated,
                contextId === 'common' ? null : contextId,
                policy,
                { projecting: true },
              ).rules
            : (Object.fromEntries(
                actions.map((action) => [
                  action,
                  this.resolveRule(policy, action, authenticated, key, hasPlatformAccess),
                ]),
              ) as Record<SysBOAuthorizationAction, AuthorizationRule>);
        resolvedRules.set(key, rules);
        scopes[key] = Object.freeze({
          read: rules.read.scope,
          create: rules.create.scope,
          update: rules.update.scope,
          delete: rules.delete.scope,
        });
        const changes: Partial<SysBOAuthorizationCapabilities> = {};
        for (const action of ['read', 'create'] as const) {
          const rule = rules[action];
          const allowed = rule.allows();
          if (allowed !== grants[action]) changes[action] = allowed;
        }
        reasons[key] = Object.freeze({
          read: operationExplanations('read', key, authenticated.role, rules.read),
          create: operationExplanations('create', key, authenticated.role, rules.create),
          update: operationExplanations('update', key, authenticated.role, rules.update),
          delete: operationExplanations('delete', key, authenticated.role, rules.delete),
        });
        if (Object.keys(changes).length) overrides[key] = Object.freeze(changes);
      }
      const paths: Record<string, OwnerCollectionPermissionMap[string]> = {};
      for (const [ownerKey, declarations] of ownerCollectionPaths) {
        const master = resolvedRules.get(ownerKey);
        if (!master) continue;
        const available = declarations.flatMap((path) => {
          const { source, target } = path.binding;
          const sourceRules = resolvedRules.get(source.key);
          const targetRules = resolvedRules.get(target.key);
          if (!sourceRules || !targetRules) return [];
          return [
            describeOwnerCollection(
              path,
              master,
              supportingAuthority(
                path.binding,
                (key) => resolvedRules.get(key)?.read ?? denyAll,
                (key) => keys.has(key),
                restrictedSupportingNames,
              ),
            ),
          ];
        });
        if (available.length) paths[ownerKey] = Object.freeze(available);
      }
      if (Object.keys(paths).length) ownerCollections[contextId] = Object.freeze(paths);
      summaries[contextId] = Object.freeze(scopes);
      explanations[contextId] = Object.freeze(reasons);
      if (contextId !== 'common' && Object.keys(overrides).length)
        extensions[contextId] = Object.freeze(overrides);
    };
    project('common', permissionContextEntityKeys(null));
    for (const platform of MANATOS_COMPANY.platforms) {
      if (!AuthorizationService.canAccessPlatform(authenticated, platform.id)) continue;
      const extension = resolvePlatformAuthorizationPolicy(authenticated, platform.id, true);
      const policy = extension?.prepare(authenticated, this.store);
      project(
        platform.id,
        permissionContextEntityKeys(platform),
        policy,
        extension?.restrictedSupportingRecordNames?.(authenticated),
      );
      const capabilities = policy?.capabilities?.();
      if (capabilities && Object.keys(capabilities).length)
        capabilityOverrides[platform.id] = Object.freeze({ ...capabilities });
      const restrictions = policy?.referenceRestrictions?.();
      if (restrictions && Object.keys(restrictions).length)
        referenceRestrictions[platform.id] = restrictions;
      if (projection === 'session') {
        const revision = policy?.recordScopeRevision?.();
        if (revision !== undefined) revisions[platform.id] = revision;
      }
    }
    const resolved = Object.freeze({
      ...base,
      entityOperationScopes: Object.freeze(summaries),
      entityOperationExplanations: Object.freeze(explanations),
      ownerCollectionPermissions: Object.freeze(ownerCollections),
      ...(Object.keys(referenceRestrictions).length
        ? { platformReferenceRestrictions: Object.freeze(referenceRestrictions) }
        : {}),
      ...(Object.keys(extensions).length
        ? { platformEntityOverrides: Object.freeze(extensions) }
        : {}),
      ...(Object.keys(capabilityOverrides).length
        ? { platformCapabilityOverrides: Object.freeze(capabilityOverrides) }
        : {}),
      ...(Object.keys(revisions).length
        ? { platformRecordScopeRevisions: Object.freeze(revisions) }
        : {}),
    });
    // Cache the serializable projection, never a record predicate. A future
    // time-dependent policy must also invalidate at its next validity boundary.
    if (typeof revision === 'number' && revision === this.store.authorizationRevision)
      this.projections.set(defaults, { ...current, revision, identity, [projection]: resolved });
    return resolved;
  }

  /** One authoritative platform entitlement policy, independent of the requested runtime. */
  static canAccessPlatform(subject: AuthorizationSubject, platformId: string): boolean {
    if (
      !MANATOS_COMPANY.platforms.some((platform) => platform.enabled && platform.id === platformId)
    )
      return false;
    if (subject.permissions)
      return subject.permissions.platforms[platformId]?.capabilities.platformAccess === true;
    if (subject.role === SysBOUserRole.Admin) return true;
    if (subject.role !== SysBOUserRole.Superuser && subject.role !== SysBOUserRole.User)
      return false;
    return !subject.platformId?.trim() || subject.platformId === platformId;
  }

  /** The configured order is also the default platform selection order. */
  static allowedPlatformIds(subject: AuthorizationSubject): string[] {
    return authorizedPlatformIds(MANATOS_COMPANY, (id) => this.canAccessPlatform(subject, id));
  }

  /** The protected administration policy is also the summary shown to authorized users. */
  static administrationLevel(subject: AuthorizationSubject): 'full' | 'read-only' | 'none' {
    return subject.role === SysBOUserRole.Admin
      ? 'full'
      : subject.role === SysBOUserRole.Superuser
        ? 'read-only'
        : 'none';
  }

  /** Default platform grants. Entity-specific restrictions remain in can(). */
  private static platformGrants(subject: AuthorizationSubject, platformId: string) {
    const allowed = this.canAccessPlatform(subject, platformId);
    return { execution: allowed, inspection: allowed, modification: allowed };
  }

  /** Saved target-user permissions, never a projection of the inspecting operator. */
  async userPlatformPermissions(
    inspector: AuthorizationSubject,
    userId: string,
  ): Promise<ReadonlyArray<Readonly<Record<string, unknown>>>> {
    const assertCurrent = this.beginCommittedRead();
    const user = this.store.committedUser(userId);
    if (!user) return [];
    await this.assertCan('read', inspector, 'sys-users', user);
    assertCurrent();
    if (user.enabled === false) return [];
    const subject: AuthorizationSubject = {
      userId: user.id,
      userName: user.name,
      role: user.role,
      platformId: user.platformId,
    };
    const permissions =
      inspector.userId === user.id && inspector.permissions
        ? this.refreshSessionPermissions(subject, inspector.permissions, 'request')
        : this.sessionPermissions(subject);
    const authorizedSubject = { ...subject, permissions };
    const allowed = new Set(AuthorizationService.allowedPlatformIds(authorizedSubject));
    // Organizational display names are safe for the subject and unrestricted Admin.
    // Reading another User alone does not establish access to their Company.
    const discloseOrganization =
      inspector.userId === user.id || inspector.role === SysBOUserRole.Admin;
    const publicReasons = (reasons: PermissionExplanations): PermissionExplanations => {
      if (discloseOrganization || !reasons.some((reason) => reason.organizationName !== undefined))
        return reasons;
      return freezeExplanations([
        ...reasons.map((reason) => {
          const publicReason = { ...reason };
          delete publicReason.organizationName;
          return publicReason;
        }),
        { code: 'scopeDetailsWithheld' },
      ]);
    };
    const describe = (
      contextId: string,
      platformGrants?: ReturnType<typeof AuthorizationService.platformGrants>,
    ) => {
      const scopes = permissions.entityOperationScopes?.[contextId] ?? {};
      const { administration, principalsAndLicenses, explanations } =
        permissionContextSummaries(scopes);
      const fieldExplanations = { ...explanations };
      if (platformGrants) {
        fieldExplanations.execution = [
          { code: platformGrants.execution ? 'platformExecution' : 'platformDenied' },
        ];
        fieldExplanations.inspection = [
          { code: platformGrants.inspection ? 'platformInspection' : 'platformDenied' },
        ];
        fieldExplanations.modification = [
          { code: platformGrants.modification ? 'platformModification' : 'platformDenied' },
        ];
      }
      return {
        administration,
        __fieldExplanations: fieldExplanations,
        principalsAndLicenses,
        entities: Object.entries(scopes).map(([id, grants]) => {
          const reasons = permissions.entityOperationExplanations?.[contextId]?.[id];
          const paths = permissions.ownerCollectionPermissions?.[contextId]?.[id];
          return {
            id,
            entityName: allManatOSObjectMetadata[id]?.pluralLabel ?? id,
            ...grants,
            ...(paths
              ? {
                  __ownerCollectionPermissions: discloseOrganization
                    ? paths
                    : paths.map((path) => ({
                        ...path,
                        read: { ...path.read, explanations: publicReasons(path.read.explanations) },
                        initial: {
                          ...path.initial,
                          explanations: publicReasons(path.initial.explanations),
                        },
                        edit: { ...path.edit, explanations: publicReasons(path.edit.explanations) },
                      })),
                }
              : {}),
            ...(reasons
              ? {
                  __fieldExplanations: Object.fromEntries(
                    actions.map((action) => [action, publicReasons(reasons[action])]),
                  ),
                }
              : {}),
          };
        }),
      };
    };
    const report = [
      {
        id: 'common',
        userId: user.id,
        platformName: '@CM.PermissionCommon',
        platformOrder: 0,
        execution: null,
        inspection: null,
        modification: null,
        ...describe('common'),
      },
      ...MANATOS_COMPANY.platforms
        .filter((platform) => allowed.has(platform.id))
        .map((platform, index) => {
          const grants = AuthorizationService.platformGrants(authorizedSubject, platform.id);
          return {
            id: platform.id,
            userId: user.id,
            platformName: platform.shortName,
            platformOrder: index + 1,
            ...grants,
            ...describe(platform.id, grants),
          };
        }),
    ];
    if (!isPermissionReportRows(report, user.id)) throw new Error('Invalid permission report.');
    assertCurrent();
    return report;
  }

  /** Safe capability projection; policy inputs remain API-private. */
  async platformCapabilities(
    subject: AuthorizationSubject,
    platformId: string,
  ): Promise<PlatformAuthorizationCapabilities> {
    return {
      platformAccess: AuthorizationService.platformGrants(subject, platformId).execution,
    };
  }

  async can(
    action: SysBOAuthorizationAction,
    subject: AuthorizationSubject,
    sysBOKey: string,
    record?: SysBOEntity,
  ): Promise<boolean> {
    // Selected-platform membership is independent of role/record permissions.
    // A public route may be mounted for every known Entity, but a request may
    // access only Entities present in its own effective CTX2 runtime.
    if (!this.entityInRuntime(sysBOKey)) return false;

    return this.resolveRule(this.activePlatformPolicy(subject), action, subject, sysBOKey).allows(
      record,
    );
  }

  /** Admission for owner-mediated junction membership replacement. This is
   * not a grant to directly mutate shared supporting records; the transaction
   * still checks the concrete members, references and proposed final state. */
  async canWriteOwnerCollection(
    subject: AuthorizationSubject,
    ownerKey: string,
    binding: RelatedCollectionWriteBinding,
    owner?: SysBOEntity,
  ): Promise<boolean> {
    if (
      !isOwnerCollectionWriteBinding(binding) ||
      binding.relationship.references.objectKey !== ownerKey ||
      !this.entityInRuntime(ownerKey)
    )
      return false;
    const extension = this.activePlatformAuthorization(subject);
    const policy = extension?.prepare(subject, this.store);
    const restrictedNames = extension?.restrictedSupportingRecordNames?.(subject) ?? [];
    const master = {
      read: this.resolveRule(policy, 'read', subject, ownerKey),
      create: this.resolveRule(policy, 'create', subject, ownerKey),
      update: this.resolveRule(policy, 'update', subject, ownerKey),
    };
    const supporting = supportingAuthority(
      binding,
      (key) => this.resolveRule(policy, 'read', subject, key),
      (key) => this.entityInRuntime(key),
      restrictedNames,
    );
    return ownerCollectionRule(owner ? 'edit' : 'initial', master, supporting).allows(owner);
  }

  /**
   * Resolve a private forward ownership path from the trusted loaded root.
   * Root permissions and concrete supporting Read restrictions are an
   * intersection, not a new Entity-wide access grant. The null root is a
   * non-persisting create preview, never permission to attach another target.
   */
  async resolveOwnedRecordAccess(
    subject: AuthorizationSubject,
    ownerKey: string,
    relationshipKey: string,
    owner: SysBOEntity | null,
  ): Promise<OwnedRecordAccess | null> {
    const binding = resolveOwnedRecordBinding(
      ownerKey,
      relationshipKey,
      (key) => apiContextRuntime.entityMetadata(key) as SysBOMetadata<SysBOEntity> | null,
    );
    if (!binding) return null;
    const policy = this.activePlatformPolicy(subject);
    const read = this.resolveRule(policy, 'read', subject, binding.target.key);
    const authorized = owner
      ? await this.can('read', subject, ownerKey, owner)
      : await this.can('create', subject, ownerKey);
    if (!authorized || read.scope === 'none') return { status: 'forbidden' };

    const resolved = this.resolveOwnedRecordTarget(
      binding,
      owner?.id ?? null,
      read,
      (ownerId, targetId) => hasExclusiveOwnedRecordOwner(this.store, binding, ownerId, targetId),
    );
    if (resolved.status !== 'ready') return resolved;
    const rootWritable = owner ? await this.can('update', subject, ownerKey, owner) : authorized;
    return {
      ...resolved,
      binding,
      mutationAllowed: rootWritable && this.ownerSupportingMutationAllowed(subject, binding.target),
    };
  }

  /** Shared physical ownership and supporting-record Read decision. The caller
   * has already admitted the actual owning record (or a create preview). Neither
   * the single Entry path nor a batch reader accepts a supplied target FK. */
  private resolveOwnedRecordTarget(
    binding: EffectiveOwnedBinding,
    ownerId: string | null,
    read: AuthorizationRule,
    exclusivelyOwned: (ownerId: string, targetId: string) => boolean,
  ): { status: 'forbidden' | 'unavailable' } | { status: 'ready'; targetId: string | null } {
    if (read.scope === 'none') return { status: 'forbidden' };
    const physicalOwner =
      ownerId === null ? null : this.store.collectionForObjectKey(binding.owner.key)?.get(ownerId);
    if (ownerId !== null && !physicalOwner) return { status: 'unavailable' };
    const value = physicalOwner?.[binding.foreignKey] ?? null;
    if (value !== null) {
      if (!isCanonicalGuidFieldValue(value) || ownerId === null) return { status: 'unavailable' };
      const target = this.store.collectionForObjectKey(binding.target.key)?.get(value);
      if (!target || !exclusivelyOwned(ownerId, value)) return { status: 'unavailable' };
      if (!read.allows(target as unknown as SysBOEntity)) return { status: 'forbidden' };
    }
    return { status: 'ready', targetId: value };
  }

  /**
   * Internal owner-scoped batch read for relational queries, before pagination.
   * Reuses the Entry ownership/Read decision but does not calculate mutation
   * eligibility or construct editor projections. Prepare rules and exclusive
   * ownership once per operation. Return only admitted physical root records
   * and their existing target IDs; absent/dormant/denied paths are never exposed
   * as a usable target. Supporting child Read admission remains the consumer's
   * responsibility; this is not a standalone private Entity grant.
   */
  readOwnedRecordTargets(
    subject: AuthorizationSubject,
    ownerKey: string,
    relationshipKey: string,
    ownerIds: Iterable<string>,
  ) {
    if (!apiContextRuntime.hasSelectedRuntime()) return null;
    const assertCurrent = this.beginCommittedRead();
    const binding = resolveOwnedRecordBinding(
      ownerKey,
      relationshipKey,
      (key) => apiContextRuntime.entityMetadata(key) as SysBOMetadata<SysBOEntity> | null,
    );
    if (!binding) return null;
    const targets = new Map<string, { owner: SysBOEntity; targetId: string }>();
    const policy = this.activePlatformPolicy(subject);
    const rootRead = this.resolveRule(policy, 'read', subject, ownerKey);
    const targetRead = this.resolveRule(policy, 'read', subject, binding.target.key);
    if (
      !this.entityInRuntime(ownerKey) ||
      !this.entityInRuntime(binding.target.key) ||
      !rootRead.allows() ||
      targetRead.scope === 'none'
    )
      return { binding, targets };

    const owners = this.store.collectionForObjectKey(ownerKey);
    if (!owners) return { binding, targets };
    const admitted = new Map<string, SysBOEntity>();
    const targetIds = new Set<string>();
    for (const ownerId of ownerIds) {
      const physical = owners.get(ownerId);
      if (!physical || !rootRead.allows(physical as unknown as SysBOEntity)) continue;
      const id = physical[binding.foreignKey];
      if (!isCanonicalGuidFieldValue(id)) continue;
      admitted.set(ownerId, physical as unknown as SysBOEntity);
      targetIds.add(id);
    }
    if (!targetIds.size) return { binding, targets };
    const index = ownedRecordOwnerIndex(this.store, binding, targetIds);
    if (!index) return { binding, targets };
    for (const [ownerId, owner] of admitted) {
      const resolved = this.resolveOwnedRecordTarget(
        binding,
        ownerId,
        targetRead,
        (id, targetId) => index.get(targetId) === id,
      );
      if (resolved.status === 'ready' && resolved.targetId !== null)
        targets.set(ownerId, { owner, targetId: resolved.targetId });
    }
    assertCurrent();
    return { binding, targets };
  }

  /** Invoked only by the owner-authorized collection writer, not direct CRUD. */
  assertOwnerSupportingMutation(
    subject: AuthorizationSubject,
    metadata: Readonly<{ key: string; name: string }>,
  ): void {
    if (!this.ownerSupportingMutationAllowed(subject, metadata))
      throw new ForbiddenAppError('Related collection mutation is not authorized.');
  }

  /** Advisory capability for a complete owner-scoped editor. Actual mutation
   * still rechecks the owner and concrete supporting records in its transaction. */
  ownerSupportingMutationAllowed(
    subject: AuthorizationSubject,
    metadata: Readonly<{ key: string; name: string }>,
  ): boolean {
    return supportingMutationAllowed(
      metadata,
      (key) => this.entityInRuntime(key),
      this.activePlatformAuthorization(subject)?.restrictedSupportingRecordNames?.(subject) ?? [],
    );
  }

  private entityInRuntime(key: string): boolean {
    return (
      !apiContextRuntime.hasRequestExecutionScope() ||
      (!!apiContextRuntime.currentLevel() && apiContextRuntime.entityIsEffective(key))
    );
  }

  /** A creator grant is an ordinary scoped rule, not a reporting exception. */
  private creatorRule(
    subject: AuthorizationSubject,
    entityKey: string,
    hasPlatformAccess: boolean,
    collectionRead: () => boolean,
    enabled: boolean,
    deletion = false,
  ): AuthorizationRule {
    if (!enabled || !hasPlatformAccess || !Object.hasOwn(allManatOSEntityDeclarations, entityKey))
      return denyAll;
    return creatorRecordRule(
      subject.userId,
      (platformId) => AuthorizationService.canAccessPlatform(subject, platformId),
      collectionRead,
      deletion,
    );
  }

  /** Resolve the executable rule and its summary together. A missing cached
   * collection grant remains fail-closed; record decisions never trust UI flags. */
  private resolveRule(
    policy: PlatformAuthorizationDecision | undefined,
    action: SysBOAuthorizationAction,
    subject: AuthorizationSubject,
    key: string,
    hasPlatformAccess = AuthorizationService.allowedPlatformIds(subject).length > 0,
    allowCreator = true,
  ): AuthorizationRule {
    if (key === FAVORED_LIST_ENTITY)
      return this.favoredListAuthorization(subject, apiContextRuntime.currentPlatformId(), policy, {
        allowCreator,
      }).rules[action];
    let read: boolean | undefined;
    const creator = this.creatorRule(
      subject,
      key,
      hasPlatformAccess,
      () =>
        (read ??= this.resolveRule(
          policy,
          'read',
          subject,
          key,
          hasPlatformAccess,
          false,
        ).allows()),
      allowCreator,
      action === 'delete',
    );
    let baseline = this.baseRule(action, subject, key, hasPlatformAccess, creator);
    const collection = action === 'read' || action === 'create';
    let missing = false;
    if (subject.permissions && collection) {
      const owner = objectSubsystemOwner(key);
      const grants =
        subject.permissions.platforms[owner?.kind === 'platform' ? owner.platformId : 'common']
          ?.entities[key];
      missing = !grants;
      baseline =
        action === 'create' && grants?.create !== true
          ? baseline.scope === 'none'
            ? collectionAdmission(baseline, false)
            : deniedRule('collectionGrantDenied')
          : collectionAdmission(baseline, baseline.allows() && grants?.[action] === true);
    }
    const resolved = policy?.({ action, entityKey: key, baseline, creator }) ?? baseline;
    return missing ? collectionAdmission(resolved, false) : resolved;
  }

  private favoredListAuthorization(
    subject: AuthorizationSubject,
    platformId: string | null,
    policy: PlatformAuthorizationDecision | undefined,
    { allowCreator = true, projecting = false } = {},
  ) {
    const active =
      platformId !== null && AuthorizationService.canAccessPlatform(subject, platformId);
    const canReadTarget = (entityKey: string) => {
      if (
        !active ||
        apiContextRuntime.currentPlatformId() !== platformId ||
        entityKey === FAVORED_LIST_ENTITY
      )
        return false;
      const declaration = allManatOSEntityDeclarations[entityKey];
      if (!declaration || declaration.apiResource === 'dedicated') return false;
      const ui = apiContextRuntime.entityUIMetadata(entityKey);
      return (
        !!ui &&
        ui.bookmarks !== false &&
        this.resolveRule(policy, 'read', subject, entityKey).allows()
      );
    };
    const resolved = prepareFavoredListPolicy(
      subject,
      platformId,
      active,
      canReadTarget,
      resolvePlatformFavoredListAudience(subject, this.store, platformId, active, (entityKey) =>
        this.readPredicate(subject, entityKey),
      ),
      allowCreator,
    );
    if (subject.permissions && !projecting) {
      // Platform admission is a delta over the Common grants, which only
      // describe operations without a selected platform.
      const grants = effectiveUserPermissions(subject.permissions, platformId).platforms.common
        ?.entities[FAVORED_LIST_ENTITY];
      for (const action of ['read', 'create'] as const) {
        const rule = resolved.rules[action];
        if (rule.allows() && grants?.[action] !== true)
          resolved.rules[action] =
            action === 'create'
              ? deniedRule('collectionGrantDenied')
              : collectionAdmission(rule, false);
      }
    }
    return { ...resolved, canReadTarget };
  }

  /** The bookmark transport consumes the same rules as Account Permissions. */
  favoredListAccess(subject: AuthorizationSubject) {
    const access = this.favoredListAuthorization(
      subject,
      apiContextRuntime.currentPlatformId(),
      this.activePlatformPolicy(subject),
    );
    return {
      ...access,
      canInspectAll: access.rules.read.allows() && access.rules.read.scope === 'full',
    };
  }

  /** Check indirect mutations only when the root deletion relies on the creator grant.
   * Preserve ordinary deletion authority, including contextual policy decisions. */
  creatorDeletionEffects(
    subject: AuthorizationSubject,
    entityKey: string,
    root: SysBOEntity,
  ): RelatedDeleteAuthorization | undefined {
    if (!isRecordCreator(subject.userId, root)) return undefined;
    if (
      this.resolveRule(
        this.activePlatformPolicy(subject),
        'delete',
        subject,
        entityKey,
        undefined,
        false,
      ).allows(root)
    )
      return undefined;
    return async (action, entityKey, record) => {
      await this.assertCan('read', subject, entityKey, record);
      await this.assertCan(action, subject, entityKey, record);
    };
  }

  /** Identity selection must use the active extension's own grant, not the
   * general self-service update fallback. Ordinary authorization stays unchanged. */
  allowsPlatformIdentityEndpoint(
    subject: AuthorizationSubject,
    entityKey: string,
    record?: SysBOEntity,
  ): boolean {
    const policy = this.activePlatformPolicy(subject);
    if (!policy) return false;
    const hasPlatform = AuthorizationService.allowedPlatformIds(subject).length > 0;
    const creator = this.creatorRule(
      subject,
      entityKey,
      hasPlatform,
      () => this.resolveRule(policy, 'read', subject, entityKey).allows(),
      true,
    );
    const baseline = identityEndpointRule(subject.userId, entityKey, creator);
    return (
      policy({ action: record ? 'update' : 'create', entityKey, baseline, creator })?.allows(
        record,
      ) === true
    );
  }

  /** Additional contextual restrictions for an already authorized reference preview.
   * Canonical relationship and record authorization remain mandatory. */
  platformReferenceChoiceAllowed(
    subject: AuthorizationSubject,
    entityKey: string,
    field: string,
    mode: EntryPolicyMode,
    original: EntryPolicyRecord,
    source: EntryPolicyRecord,
    candidate: EntryPolicyRecord,
  ): boolean {
    const policy = this.activePlatformAuthorization(subject);
    if (
      policy?.referenceChoiceAllowed?.(subject, this.store, entityKey, field, candidate) === false
    )
      return false;
    if (!policy?.fieldRestriction) return true;
    const restriction = (key: string, record: EntryPolicyRecord) =>
      policy.fieldRestriction!(subject, this.store, entityKey, key, mode, record);
    // A caller cannot forge a locked source Field to obtain a more permissive
    // preview. Honor exactly the same declared lock transition as Saving.
    for (const key of Object.keys(source)) {
      const rule = restriction(key, source);
      if (
        rule?.editable === false &&
        !Object.is(
          source[key] ?? null,
          entryPolicyLockedValue(restriction(key, original), rule, original[key]) ?? null,
        )
      )
        return false;
    }
    const rule = restriction(field, source);
    return rule?.editable !== false && entryPolicyReferenceMatches(rule?.reference, candidate);
  }

  private activePlatformAuthorization(subject: AuthorizationSubject) {
    const platformId = apiContextRuntime.currentPlatformId();
    return resolvePlatformAuthorizationPolicy(
      subject,
      platformId,
      platformId !== null && AuthorizationService.canAccessPlatform(subject, platformId),
    );
  }

  private activePlatformPolicy(
    subject: AuthorizationSubject,
  ): PlatformAuthorizationDecision | undefined {
    return this.activePlatformAuthorization(subject)?.prepare(subject, this.store);
  }

  /** The baseline policy is the only definition of role, self-service and
   * audit authority. Each rule carries the scope of its own predicate. */
  private baseRule(
    action: SysBOAuthorizationAction,
    subject: AuthorizationSubject,
    key: string,
    hasPlatformAccess: boolean,
    creator: AuthorizationRule,
  ): AuthorizationRule {
    if (!hasPlatformAccess) {
      if (key !== 'sys-users') return deniedRule('accountOnly');
      return action === 'read' || action === 'update'
        ? selfRule(subject.userId, action, true)
        : deniedRule('accountOnly');
    }
    const administration = () => {
      const level = AuthorizationService.administrationLevel(subject);
      return level === 'full' || (level === 'read-only' && action === 'read')
        ? allowAll
        : deniedRule('administrationRestricted');
    };
    if (key === 'sys-ext-auth-providers' || key === 'sys-configurations') return administration();
    const owner = objectSubsystemOwner(key);
    if (owner?.kind === 'platform') {
      const grants = AuthorizationService.platformGrants(subject, owner.platformId);
      if (!(action === 'read' ? grants.inspection : grants.modification))
        return deniedRule('platformDenied');
      return key === 'sys-applications' ? administration() : allowAll;
    }
    if (action === 'delete' && key === 'sys-users')
      return userDeletionRule(
        subject.userId,
        subject.role === SysBOUserRole.Admin ? undefined : creator,
      );
    if (subject.role === SysBOUserRole.Admin) return allowAll;
    if (action === 'read') {
      if (key === 'sys-users') return anyRecordRule(selfRule(subject.userId, 'read'), creator);
      if (key === 'sys-principals' || key === 'sys-licenses')
        return organizationReadRule(subject.userId, key, this.store, creator);
      return allowAll;
    }
    if (action === 'create') return deniedRule('roleCreateDenied');
    // Superusers retain creator authority and own-User self-service; ordinary
    // Users also retain the existing last-updater rule.
    return anyRecordRule(
      creator,
      action === 'update' && key === 'sys-users' ? selfRule(subject.userId, 'update') : denyAll,
      subject.role !== SysBOUserRole.Superuser ? lastUpdaterRule(subject.userName) : denyAll,
    );
  }

  /**
   * Filter materialized rows through the same record-level read permission
   * used by direct GET /:id authorization.
   *
   * This is intentionally an in-memory implementation detail for now: it lets
   * the current Map-backed repository remove unauthorized rows before client
   * filters and pagination. A future RDBMS adapter should translate equivalent
   * role/record policy into its SQL WHERE predicate instead of materializing
   * rows and calling this method.
   */
  async filterListItems<T extends SysBOEntity>(
    subject: AuthorizationSubject,
    sysBOKey: string,
    items: readonly T[],
  ): Promise<T[]> {
    return items.filter(this.readPredicate(subject, sysBOKey));
  }

  /** One operation-scoped record policy for lists and streamed related collections. */
  readPredicate(subject: AuthorizationSubject, sysBOKey: string): (record: SysBOEntity) => boolean {
    // Even Admin must pass selected-platform membership before receiving rows.
    if (!this.entityInRuntime(sysBOKey)) return () => false;
    const assertCurrent = this.beginCommittedRead();
    const rule = this.resolveRule(this.activePlatformPolicy(subject), 'read', subject, sysBOKey);
    return (record) => {
      assertCurrent();
      return rule.allows(record);
    };
  }
}
