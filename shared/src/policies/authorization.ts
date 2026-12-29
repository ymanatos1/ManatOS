import {
  allManatOSObjectMetadata,
  allManatOSRelationshipDefinitions,
} from '../metadata/bo/registry.js';
import { relationshipBindingForField } from '../metadata/bo/relationships.js';
import { canonicalEnumMetadata } from '../metadata/subsystems/enum-registry.js';
import { effectiveObjectKeys, objectSubsystemOwner } from '../metadata/subsystems/registry.js';
import { allManatOSEntityDeclarations } from '../metadata/subsystems/object-catalogue.js';
import type { SysPlatform } from '../platforms/types.js';
import { MANATOS_COMPANY } from '../domain/company-platform.js';
import type { SysBOEntity } from '../domain/entities.js';
import type { SysBOMetadata } from '../metadata/bo/types.js';
import {
  declaredRelatedCollections,
  isOwnerCollectionWriteBinding,
  resolveRelatedCollectionWriteBinding,
  type OwnerCollectionWriteBinding,
} from '../metadata/collection-write.js';

/**
 * Canonical API authorization capability projection for one SysBO scope.
 *
 * These flags are presentation inputs for clients. They do not replace the
 * authoritative server-side authorization check that runs again when an API
 * operation executes.
 */
export interface SysBOAuthorizationCapabilities {
  read: boolean;
  create: boolean;
  update: boolean;
  delete: boolean;
}

/** Collection capability projections keyed by canonical entity/SysBO key. */
export type EntityCollectionAuthorizationCapabilities = Readonly<
  Record<string, SysBOAuthorizationCapabilities>
>;

/** API-resolved changes to existing collection grants, keyed by canonical Entity. */
export type EntityPermissionOverrides = Readonly<
  Record<string, Readonly<Partial<SysBOAuthorizationCapabilities>>>
>;

/**
 * Canonical API capability projection for one platform scope.
 *
 * Clients consume the resolved outcome only; they never receive the license,
 * principal-link or role policy used to derive it.
 */
export interface PlatformAuthorizationCapabilities {
  platformAccess: boolean;
}

/** Summary of the executable policy, not a record capability or record count. */
export type EntityOperationScope = 'full' | 'scoped' | 'none';
export type EntityOperationScopes = Readonly<
  Record<'read' | 'create' | 'update' | 'delete', EntityOperationScope>
>;
export type EntityOperationScopeMap = Readonly<Record<string, EntityOperationScopes>>;

const fieldFactCodeList = [
  'fieldLocked',
  'fieldRequired',
  'fieldOptional',
  'fieldAllowedValues',
  'fieldReferenceValues',
] as const;
const permissionNoteCodeList = [
  'recordScopeChecked',
  'listAdmissionOnly',
  'referenceTargetsChecked',
  'fieldEditabilityChecked',
  'proposedStateChecked',
  'creatorRelatedChanges',
  'dataIntegrityChecked',
  'sharedValueIndependent',
  'scopeDetailsWithheld',
  'favoredListAdminInspection',
  'favoredListApply',
  'favoredListCompanyPublish',
  'favoredListProjectPublish',
  'favoredListProjectUse',
] as const;

/** Presentation-only explanations emitted by the same rule as its scope.
 * Codes are language-neutral; parameters contain only approved display facts. */
export const permissionExplanationCodes = Object.freeze([
  'full',
  'none',
  'scoped',
  'accountOnly',
  'selfRead',
  'selfUpdate',
  'creator',
  'favoredListPublic',
  'favoredListOwn',
  'favoredListPlatformRequired',
  'favoredListTarget',
  'favoredListModeration',
  'favoredListCompany',
  'favoredListProject',
  'lastUpdater',
  'selfDeleteDenied',
  'allExceptSelf',
  'organizationRead',
  'roleCreateDenied',
  'administrationRestricted',
  'platformDenied',
  'collectionGrantDenied',
  'collectionReadDenied',
  'ownerCollectionRead',
  'ownerCollectionInitial',
  'ownerCollectionEdit',
  'ownerCollectionMasterReadDenied',
  'ownerCollectionMasterReadScoped',
  'ownerCollectionSupportingDenied',
  'ownerCollectionSupportingReadDenied',
  'ownerCollectionSupportingReadScoped',
  'ownerCollectionSupportingListDenied',
  'panoptesOrganizationUnavailable',
  'panoptesPrincipalRead',
  'panoptesCompanyRead',
  'panoptesIndependentEndCustomerCreate',
  'panoptesIndependentEndCustomerCreateDenied',
  'panoptesContractorCreateRequired',
  'panoptesAssignedProjectRead',
  'panoptesGuardAccessDenied',
  'panoptesGuardOwnCompany',
  'panoptesGuardCompanyHierarchy',
  'panoptesGuardAssignedSupplierRead',
  'panoptesProjectCompanyReferences',
  'panoptesUserRead',
  'panoptesUserCreate',
  'panoptesPrincipalCreate',
  'panoptesUserUpdate',
  'panoptesUserDelete',
  'panoptesPrincipalUpdate',
  'panoptesPrincipalDelete',
  'platformExecution',
  'platformInspection',
  'platformModification',
  'administrationFull',
  'administrationReadOnly',
  'administrationScoped',
  'administrationNone',
  'principalLicenseSummary',
  ...fieldFactCodeList,
  ...permissionNoteCodeList,
  'protectedAuthenticationFields',
  'identityAssignmentRestricted',
  'panoptesParentScope',
] as const);

export type PermissionExplanationCode = (typeof permissionExplanationCodes)[number];
/** Conditions used by actual contextual Field policy, not UI inference. */
export type PermissionFieldCondition =
  | { readonly kind: 'delegatedUser'; readonly matches: boolean }
  | {
      readonly kind: 'principalType';
      readonly values: readonly string[];
      readonly matches: boolean;
      readonly companyRole?: Readonly<{ values: readonly string[]; matches: boolean }>;
    };

export interface PermissionFieldFact {
  readonly entityKey: string;
  readonly fieldKey: string;
  readonly condition?: PermissionFieldCondition;
}

/** Supplementary execution-phase caveats; never grants or decisive restrictions. */
const permissionNoteCodes: ReadonlySet<PermissionExplanationCode> = new Set(permissionNoteCodeList);

export function isPermissionExplanationNote(code: PermissionExplanationCode): boolean {
  return permissionNoteCodes.has(code);
}

export interface PermissionExplanation {
  readonly code: PermissionExplanationCode;
  /** Branch identity inside an intrinsic OR, relative to this explanation only. */
  readonly alternativePath?: readonly number[];
  readonly organizationName?: string;
  readonly allowedValues?: readonly string[];
  readonly enumKey?: string;
  readonly field?: PermissionFieldFact;
  readonly principalScope?: EntityOperationScope;
  readonly licenseScope?: EntityOperationScope;
}
export type PermissionExplanations = readonly PermissionExplanation[];
export type EntityOperationExplanations = Readonly<
  Record<keyof EntityOperationScopes, PermissionExplanations>
>;
export type EntityOperationExplanationMap = Readonly<Record<string, EntityOperationExplanations>>;

const fieldFactCodes: ReadonlySet<PermissionExplanationCode> = new Set(fieldFactCodeList);
const organizationFactCodes: ReadonlySet<PermissionExplanationCode> = new Set([
  'panoptesPrincipalRead',
  'panoptesUserRead',
  'panoptesUserCreate',
  'panoptesPrincipalCreate',
  'panoptesUserUpdate',
  'panoptesUserDelete',
  'panoptesPrincipalUpdate',
  'panoptesPrincipalDelete',
]);

export const permissionOperations = ['read', 'create', 'update', 'delete'] as const;

function permissionRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function isEntityOperationScope(value: unknown): value is EntityOperationScope {
  return value === 'full' || value === 'scoped' || value === 'none';
}

function validPermissionTones(value: unknown, fields: readonly string[]): boolean {
  return (
    value === undefined ||
    (permissionRecord(value) &&
      Object.entries(value).every(
        ([field, tone]) =>
          fields.includes(field) &&
          typeof tone === 'string' &&
          ['success', 'warning', 'danger', 'primary', 'secondary', 'info'].includes(tone),
      ))
  );
}

function permissionKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 128 &&
    /^[A-Za-z][A-Za-z0-9_-]*$/.test(value) &&
    !['constructor', 'prototype', '__proto__'].includes(value)
  );
}

function permissionValues(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= 64 &&
    value.every((item: unknown) => typeof item === 'string' && item.length <= 256)
  );
}

function validEnumValues(enumKey: string, values: readonly string[]): boolean {
  const metadata = canonicalEnumMetadata(enumKey);
  return (
    !!metadata &&
    values.every((value) =>
      Object.values(metadata.values).some((item) => String(item.value) === value),
    )
  );
}

function validCompanyRoleCondition(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const condition = value as Record<string, unknown>;
  return (
    Object.keys(condition).every((key) => ['matches', 'values'].includes(key)) &&
    typeof condition.matches === 'boolean' &&
    permissionValues(condition.values) &&
    condition.values.length > 0 &&
    validEnumValues('CompanyRole', condition.values)
  );
}

function isPermissionFieldFact(value: unknown): value is PermissionFieldFact {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const fact = value as Record<string, unknown>;
  if (
    !Object.keys(fact).every((key) => ['entityKey', 'fieldKey', 'condition'].includes(key)) ||
    !permissionKey(fact.entityKey) ||
    !permissionKey(fact.fieldKey)
  )
    return false;
  const field = allManatOSObjectMetadata[fact.entityKey]?.fieldDefinition[fact.fieldKey];
  if (!field || field.sensitive) return false;
  if (fact.condition === undefined) return true;
  if (!fact.condition || typeof fact.condition !== 'object' || Array.isArray(fact.condition))
    return false;
  const condition = fact.condition as Record<string, unknown>;
  return (
    typeof condition.matches === 'boolean' &&
    ((condition.kind === 'delegatedUser' &&
      Object.keys(condition).every((key) => ['kind', 'matches'].includes(key))) ||
      (condition.kind === 'principalType' &&
        Object.keys(condition).every((key) =>
          ['kind', 'matches', 'values', 'companyRole'].includes(key),
        ) &&
        permissionValues(condition.values) &&
        condition.values.length > 0 &&
        validEnumValues('SysBOPrincipalType', condition.values) &&
        (condition.companyRole === undefined || validCompanyRoleCondition(condition.companyRole))))
  );
}

/** An allowed-value fact must refer to the actual Field's Enum, or an Enum
 * of its canonical related target. A valid but unrelated Enum is not a valid
 * explanation of this Field. */
function isPermissionFieldEnum(
  fact: PermissionFieldFact,
  enumKey: string,
  reference: boolean,
): boolean {
  const metadata = allManatOSObjectMetadata[fact.entityKey];
  const field = metadata?.fieldDefinition[fact.fieldKey];
  if (!metadata || !field || field.sensitive) return false;
  if (!reference) return field.type === 'enum' && field.enum === enumKey;
  if (field.type !== 'reference') return false;
  const binding = relationshipBindingForField(
    allManatOSRelationshipDefinitions,
    metadata,
    fact.fieldKey,
  );
  if (!binding) return false;
  const target =
    binding.direction === 'forward' ? binding.definition.target : binding.definition.source;
  return Object.values(target.fieldDefinition).some(
    (candidate) => candidate.type === 'enum' && candidate.enum === enumKey && !candidate.sensitive,
  );
}

/** Validate the small, explicitly public explanation payload at transport boundaries. */
export function isPermissionExplanations(value: unknown): value is PermissionExplanations {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 128 &&
    value.some(
      (item: unknown) =>
        permissionRecord(item) && !permissionNoteCodes.has(item.code as PermissionExplanationCode),
    ) &&
    value.every((item: unknown) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
      const { alternativePath, ...reason } = item as Record<string, unknown>;
      if (
        alternativePath !== undefined &&
        (!Array.isArray(alternativePath) ||
          !alternativePath.length ||
          alternativePath.length > 8 ||
          !Array.from(alternativePath).every(
            (part) => Number.isSafeInteger(part) && part >= 0 && part < 128,
          ))
      )
        return false;
      const code = reason.code as PermissionExplanationCode;
      if (!permissionExplanationCodes.includes(code)) return false;
      if (fieldFactCodes.has(code)) {
        if (!isPermissionFieldFact(reason.field)) return false;
        if (code === 'fieldAllowedValues' || code === 'fieldReferenceValues') {
          return (
            Object.keys(reason).every((key) =>
              ['code', 'field', 'enumKey', 'allowedValues'].includes(key),
            ) &&
            permissionKey(reason.enumKey) &&
            isPermissionFieldEnum(reason.field, reason.enumKey, code === 'fieldReferenceValues') &&
            permissionValues(reason.allowedValues) &&
            validEnumValues(reason.enumKey, reason.allowedValues)
          );
        }
        return Object.keys(reason).every((key) => ['code', 'field'].includes(key));
      }
      if (code === 'principalLicenseSummary') {
        return (
          Object.keys(reason).every((key) =>
            ['code', 'principalScope', 'licenseScope'].includes(key),
          ) &&
          isEntityOperationScope(reason.principalScope) &&
          isEntityOperationScope(reason.licenseScope)
        );
      }
      if (organizationFactCodes.has(code)) {
        const createEnum =
          code === 'panoptesUserCreate'
            ? 'SysBOUserRole'
            : code === 'panoptesPrincipalCreate'
              ? 'SysBOPrincipalType'
              : undefined;
        return (
          Object.keys(reason).every((key) =>
            [
              'code',
              'organizationName',
              ...(createEnum ? ['allowedValues', 'enumKey'] : []),
            ].includes(key),
          ) &&
          (reason.organizationName === undefined ||
            (typeof reason.organizationName === 'string' &&
              reason.organizationName.length <= 1024)) &&
          (reason.allowedValues === undefined
            ? reason.enumKey === undefined
            : createEnum !== undefined &&
              (reason.enumKey === undefined || reason.enumKey === createEnum) &&
              permissionValues(reason.allowedValues) &&
              validEnumValues(createEnum, reason.allowedValues))
        );
      }
      return Object.keys(reason).length === 1 && Object.hasOwn(reason, 'code');
    }) &&
    validPermissionAlternatives(value as PermissionExplanations)
  );
}

/** Validate branch shape without interpreting any executable policy. */
function validPermissionAlternatives(facts: PermissionExplanations): boolean {
  const groups = new Map<string, Set<string>>();
  const meaningful = new Set<string>();
  for (const fact of facts) {
    const path = fact.alternativePath ?? [];
    for (let depth = 0; depth < path.length; depth++) {
      const parent = path.slice(0, depth).join('.');
      const branch = path.slice(0, depth + 1).join('.');
      const branches = groups.get(parent) ?? new Set<string>();
      branches.add(branch);
      groups.set(parent, branches);
      if (!isPermissionExplanationNote(fact.code)) meaningful.add(branch);
    }
  }
  return [...groups.values()].every(
    (branches) => branches.size > 1 && [...branches].every((branch) => meaningful.has(branch)),
  );
}

export interface OwnerCollectionPath {
  readonly collectionKey: string;
  readonly label: string;
  readonly binding: OwnerCollectionWriteBinding;
}

/** Structural inventory only. Effective subsystem membership is checked for
 * each context; no subject, resolved policy, or record is cached here.
 * Runtime Entity extensions currently add Fields, not relationships/views. */
export const ownerCollectionPaths = (() => {
  const paths = new Map<string, readonly OwnerCollectionPath[]>();
  const metadataFor = (key: string) =>
    allManatOSEntityDeclarations[key]?.metadata as SysBOMetadata<SysBOEntity> | undefined;
  for (const { key, uiMetadata } of Object.values(allManatOSEntityDeclarations)) {
    if (!uiMetadata) continue;
    const collections: OwnerCollectionPath[] = [];
    for (const [collectionKey, collection] of declaredRelatedCollections(uiMetadata)) {
      const binding = resolveRelatedCollectionWriteBinding(key, collection, metadataFor);
      if (binding && isOwnerCollectionWriteBinding(binding))
        collections.push(Object.freeze({ collectionKey, label: collection.label, binding }));
    }
    if (collections.length) paths.set(key, Object.freeze(collections));
  }
  return paths as ReadonlyMap<string, readonly OwnerCollectionPath[]>;
})();

/** Owner-mediated membership is not direct CRUD. Initial/edit scopes describe
 * collection-editor admission; individual records and final state are checked at Save. */
export interface OwnerCollectionPermissionDecision {
  readonly scope: EntityOperationScope;
  readonly explanations: PermissionExplanations;
}
export interface OwnerCollectionPermission {
  readonly collectionKey: string;
  readonly sourceEntityKey: string;
  readonly targetEntityKey: string;
  readonly resolveOrCreate: boolean;
  readonly read: OwnerCollectionPermissionDecision;
  readonly initial: OwnerCollectionPermissionDecision;
  readonly edit: OwnerCollectionPermissionDecision;
}
export type OwnerCollectionPermissionMap = Readonly<
  Record<string, readonly OwnerCollectionPermission[]>
>;

/** Validate the public, data-only access paths before disclosure or UI publication. */
export function isOwnerCollectionPermissions(
  value: unknown,
): value is readonly OwnerCollectionPermission[] {
  const decision = (item: unknown) =>
    permissionRecord(item) &&
    Object.keys(item).length === 2 &&
    isEntityOperationScope(item.scope) &&
    isPermissionExplanations(item.explanations);
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 128 &&
    value.every(
      (item: unknown) =>
        permissionRecord(item) &&
        Object.keys(item).length === 7 &&
        permissionKey(item.collectionKey) &&
        permissionKey(item.sourceEntityKey) &&
        permissionKey(item.targetEntityKey) &&
        typeof item.resolveOrCreate === 'boolean' &&
        decision(item.read) &&
        decision(item.initial) &&
        decision(item.edit),
    ) &&
    new Set(value.map((item) => item.collectionKey)).size === value.length
  );
}

/** Direct CRUD facts must agree with explicit scope facts. Owner-mediated
 * decisions deliberately retain their master's explanations, so do not apply
 * this check to inherited paths. This validates data, never grants access. */
export function isDirectPermissionExplanation(
  scope: unknown,
  facts: unknown,
): facts is PermissionExplanations {
  return (
    isEntityOperationScope(scope) &&
    isPermissionExplanations(facts) &&
    (scope !== 'full' || facts.some((fact) => fact.code === 'full')) &&
    facts.every((fact) => !isEntityOperationScope(fact.code) || fact.code === scope)
  );
}

/** The existing value-object summary fields are derived solely from direct
 * scopes in the canonical projection. Missing facts are unavailable, not None. */
export function permissionContextSummaries(scopes: EntityOperationScopeMap) {
  const configurations = scopes['sys-configurations'];
  const providers = scopes['sys-ext-auth-providers'];
  const administrationScopes = configurations && providers ? [configurations, providers] : null;
  const administration = !administrationScopes
    ? null
    : administrationScopes.every((scope) =>
          permissionOperations.every((action) => scope[action] === 'full'),
        )
      ? 'full'
      : administrationScopes.every((scope) =>
            permissionOperations.every((action) => scope[action] === 'none'),
          )
        ? 'none'
        : administrationScopes.every((scope) =>
              (['create', 'update', 'delete'] as const).every((action) => scope[action] === 'none'),
            )
          ? 'read-only'
          : 'scoped';
  const principal = scopes['sys-principals']?.read;
  const license = scopes['sys-licenses']?.read;
  const principalsAndLicenses =
    principal === undefined || license === undefined
      ? null
      : principal === 'full' && license === 'full'
        ? 'all'
        : principal === 'none' && license === 'none'
          ? 'none'
          : 'scoped';
  const explanations: Record<string, PermissionExplanations> = {};
  if (administration !== null) {
    const code = {
      full: 'administrationFull',
      'read-only': 'administrationReadOnly',
      scoped: 'administrationScoped',
      none: 'administrationNone',
    } as const;
    explanations.administration = [{ code: code[administration] }];
  }
  if (principal !== undefined && license !== undefined)
    explanations.principalsAndLicenses = [
      { code: 'principalLicenseSummary', principalScope: principal, licenseScope: license },
    ];
  return { administration, principalsAndLicenses, explanations } as const;
}

/** Validate presentation maps together when both are supplied. Older
 * capability-only consumers may still omit either optional map. */
export function consistentPermissionOperationMaps(
  scopes: Readonly<Record<string, EntityOperationScopeMap>> | undefined,
  explanations: Readonly<Record<string, EntityOperationExplanationMap>> | undefined,
): boolean {
  if (!scopes || !explanations) return true;
  return (
    Object.keys(scopes).length === Object.keys(explanations).length &&
    Object.entries(scopes).every(([context, entities]) => {
      const reasons = explanations[context];
      return (
        !!reasons &&
        Object.keys(entities).length === Object.keys(reasons).length &&
        Object.entries(entities).every(([key, operations]) =>
          permissionOperations.every((action) =>
            isDirectPermissionExplanation(operations[action], reasons[key]?.[action]),
          ),
        )
      );
    })
  );
}

/** Report direct operations and supporting collection paths. Dedicated internal
 * storage has no direct public operation to report. Its internal grants are
 * still resolved where an owning operation uses them. */
export function permissionContextEntityKeys(platform: SysPlatform | null): Set<string> {
  const keys = effectiveObjectKeys(MANATOS_COMPANY, platform);
  for (const key of keys) {
    const declaration = Object.hasOwn(allManatOSEntityDeclarations, key)
      ? allManatOSEntityDeclarations[key]
      : undefined;
    const owner = objectSubsystemOwner(key);
    if (
      !declaration ||
      (declaration.metadata.exposure === 'internal' && declaration.apiResource === 'dedicated') ||
      !owner ||
      (owner.kind === 'platform' && owner.platformId !== platform?.id)
    )
      keys.delete(key);
  }
  return keys;
}

/** Validate the existing public related-value-object report as one unit. The
 * optional owner ID is used only before server-side public field projection.
 * No additional authority DTO, revision token, or hidden equality key. */
export function isPermissionReportRows(value: unknown, ownerId?: string): boolean {
  if (!Array.isArray(value) || value.length > 128) return false;
  const contexts = new Set<string>();
  for (const row of value) {
    if (
      !permissionRecord(row) ||
      !permissionKey(row.id) ||
      contexts.has(row.id) ||
      typeof row.platformName !== 'string' ||
      row.platformName.length > 1024 ||
      !Array.isArray(row.entities) ||
      row.entities.length > 1024 ||
      !permissionRecord(row.__fieldExplanations) ||
      !validPermissionTones(row.__fieldTones, [
        'execution',
        'inspection',
        'modification',
        'administration',
        'principalsAndLicenses',
      ]) ||
      !Object.keys(row).every((key) =>
        [
          'id',
          'platformName',
          'execution',
          'inspection',
          'modification',
          'administration',
          'principalsAndLicenses',
          'entities',
          '__fieldExplanations',
          '__fieldTones',
          ...(ownerId === undefined ? [] : ['userId', 'platformOrder']),
        ].includes(key),
      ) ||
      (ownerId !== undefined &&
        (row.userId !== ownerId || !Number.isSafeInteger(row.platformOrder)))
    )
      return false;
    const platform =
      row.id === 'common'
        ? null
        : MANATOS_COMPANY.platforms.find((item) => item.id === row.id && item.enabled);
    if (
      platform === undefined ||
      row.platformName !== (platform?.shortName ?? '@CM.PermissionCommon')
    )
      return false;
    const applicable = permissionContextEntityKeys(platform);
    contexts.add(row.id);
    const entities: Record<string, EntityOperationScopes> = Object.create(null);
    for (const entity of row.entities) {
      if (
        !permissionRecord(entity) ||
        !permissionKey(entity.id) ||
        Object.hasOwn(entities, entity.id) ||
        !applicable.has(entity.id) ||
        typeof entity.entityName !== 'string' ||
        entity.entityName.length > 1024 ||
        !permissionRecord(entity.__fieldExplanations) ||
        !validPermissionTones(entity.__fieldTones, permissionOperations) ||
        Object.keys(entity.__fieldExplanations).length !== permissionOperations.length ||
        !Object.keys(entity).every((key) =>
          [
            'id',
            'entityName',
            ...permissionOperations,
            '__fieldExplanations',
            '__ownerCollectionPermissions',
            '__fieldTones',
          ].includes(key),
        ) ||
        !permissionOperations.every((action) =>
          isDirectPermissionExplanation(
            entity[action],
            (entity.__fieldExplanations as Record<string, unknown>)[action],
          ),
        ) ||
        (entity.__ownerCollectionPermissions !== undefined &&
          !isOwnerCollectionPermissions(entity.__ownerCollectionPermissions))
      )
        return false;
      entities[entity.id] = Object.fromEntries(
        permissionOperations.map((action) => [action, entity[action]]),
      ) as EntityOperationScopes;
    }
    for (const entity of row.entities) {
      const expectedPaths = (ownerCollectionPaths.get(entity.id) ?? []).filter(
        ({ binding }) =>
          Object.hasOwn(entities, binding.source.key) &&
          Object.hasOwn(entities, binding.target.key),
      );
      const paths = (entity.__ownerCollectionPermissions ??
        []) as readonly OwnerCollectionPermission[];
      if (
        paths.length !== expectedPaths.length ||
        expectedPaths.some(
          ({ collectionKey, binding }) =>
            !paths.some(
              (path) =>
                path.collectionKey === collectionKey &&
                path.sourceEntityKey === binding.source.key &&
                path.targetEntityKey === binding.target.key &&
                path.resolveOrCreate === !!binding.policy.resolveOrCreate,
            ),
        )
      )
        return false;
    }
    const summary = permissionContextSummaries(entities);
    if (
      row.administration !== summary.administration ||
      row.principalsAndLicenses !== summary.principalsAndLicenses
    )
      return false;
    const expected = { ...summary.explanations };
    for (const [field, code] of [
      ['execution', 'platformExecution'],
      ['inspection', 'platformInspection'],
      ['modification', 'platformModification'],
    ] as const) {
      if (row.id === 'common') {
        if (row[field] !== null) return false;
      } else {
        if (typeof row[field] !== 'boolean') return false;
        expected[field] = [{ code: row[field] ? code : 'platformDenied' }];
      }
    }
    const facts = row.__fieldExplanations;
    if (Object.keys(facts).length !== Object.keys(expected).length) return false;
    for (const [field, reasons] of Object.entries(expected)) {
      const detail = facts[field];
      if (
        !isPermissionExplanations(detail) ||
        detail.length !== reasons.length ||
        !reasons.every((reason, index) => {
          const fact = detail[index];
          return (
            fact?.code === reason.code &&
            fact.principalScope === reason.principalScope &&
            fact.licenseScope === reason.licenseScope
          );
        })
      )
        return false;
    }
  }
  return value.length === 0 || contexts.has('common');
}
