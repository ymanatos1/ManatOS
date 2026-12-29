import {
  canonicalEnumMetadata,
  enumItemsFromDefinition,
} from '../metadata/subsystems/enum-registry.js';
import { MANATOS_COMPANY, resolvePlatform } from '../domain/company-platform.js';
import {
  allManatOSEntityDeclarations,
  allManatOSObjectDeclarations,
} from '../metadata/subsystems/object-catalogue.js';
import {
  allManatOSSubsystemMetadata,
  effectiveSubsystemContextCatalogue,
  effectiveEnumKeys,
  effectiveObjectKeys,
  subsystemContextCatalogue,
  selectedSubsystemKeys,
  effectiveEntityExtensions,
  objectSubsystemOwner,
} from '../metadata/subsystems/registry.js';
import type { ManatOSSubsystemContextProjection } from '../metadata/subsystems/registry.js';
import type {
  ManatOSEnumValueMetadata,
  ManatOSSubsystemMetadata,
} from '../metadata/subsystems/types.js';
import type { CompanyInfo, SysPlatform } from '../platforms/types.js';
import type {
  ManatOSCompanyContext,
  ManatOSEffectiveRuntimeContext,
  ManatOSEntitiesContext,
  ManatOSEnumsContext,
  ManatOSEntityContext,
  ManatOSHostSystemContext,
  ManatOSRuntimeCompanyContext,
  ManatOSSystemContext,
  ManatOSRuntimeUserContext,
  ManatOSUserPermissionsContext,
  ManatOSPermissionScopeContext,
} from './manatos-context.js';
import { contextPointer } from './manatos-context.js';
import type { SysBOAuthorizationCapabilities } from '../policies/authorization.js';

const CONTEXT_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export function entityContextName(objectKey: string): string {
  const metadata =
    allManatOSObjectDeclarations[objectKey as keyof typeof allManatOSObjectDeclarations];
  if (!metadata) throw new Error(`Unknown ManatOS object key for ctx.entities: ${objectKey}`);
  if (!CONTEXT_IDENTIFIER.test(metadata.name)) {
    throw new Error(`Invalid ManatOS ctx entity identifier: ${metadata.name}`);
  }
  return metadata.name;
}

function sysBOContext(keys: Iterable<string>) {
  return Object.freeze(
    Object.fromEntries(
      [...keys].map((sysBOKey) => {
        const name = entityContextName(sysBOKey);
        return [name, Object.freeze({ key: sysBOKey, name, contribution: { sysBOKey } })];
      }),
    ),
  );
}

export function createCompanyContext(
  company: CompanyInfo = MANATOS_COMPANY,
  currentPlatform: SysPlatform | null = resolvePlatform(company),
): ManatOSCompanyContext {
  const currentPlatformIndex =
    currentPlatform === null
      ? -1
      : company.platforms.findIndex((candidate) => candidate.id === currentPlatform.id);
  const effectiveKeys = effectiveObjectKeys(company, currentPlatform);
  const companyKeys = Object.values(allManatOSObjectDeclarations)
    .filter((metadata) => {
      const subsystem =
        allManatOSSubsystemMetadata[metadata.subsystem as keyof typeof allManatOSSubsystemMetadata];
      return effectiveKeys.has(metadata.key) && subsystem?.owner.kind === 'manatos';
    })
    .map((metadata) => metadata.key);
  return Object.freeze({
    ...company,
    sysBO: sysBOContext(companyKeys),
    platforms: Object.freeze(
      company.platforms.map((platform) => {
        const platformKeys =
          currentPlatform !== null && platform.id === currentPlatform.id
            ? Object.values(allManatOSObjectDeclarations)
                .filter((metadata) => {
                  const subsystem =
                    allManatOSSubsystemMetadata[
                      metadata.subsystem as keyof typeof allManatOSSubsystemMetadata
                    ];
                  return (
                    effectiveKeys.has(metadata.key) &&
                    subsystem?.owner.kind === 'platform' &&
                    subsystem.owner.platformId === platform.id
                  );
                })
                .map((metadata) => metadata.key)
            : [];
        return Object.freeze({ ...platform, sysBO: sysBOContext(platformKeys) });
      }),
    ),
    currentPlatform: currentPlatform?.id ?? null,
    currentPlatformIndex,
  });
}

/** Build the stable modern Company branch without duplicating effective entity catalogues. */
export function createRuntimeCompanyContext(
  company: CompanyInfo = MANATOS_COMPANY,
  currentPlatform: SysPlatform | null = resolvePlatform(company),
): ManatOSRuntimeCompanyContext {
  const currentPlatformIndex =
    currentPlatform === null
      ? -1
      : company.platforms.findIndex((candidate) => candidate.id === currentPlatform.id);

  return Object.seal({
    ...company,
    platforms: Object.freeze(company.platforms.map((platform) => Object.freeze({ ...platform }))),
    currentPlatform: currentPlatform?.id ?? null,
    currentPlatformIndex,
  });
}

/** Update only the mutable current-platform selector of the stable modern Company branch. */
export function selectRuntimeCompanyPlatform(
  companyContext: ManatOSRuntimeCompanyContext,
  currentPlatform: SysPlatform | null,
): void {
  companyContext.currentPlatform = currentPlatform?.id ?? null;
  companyContext.currentPlatformIndex =
    currentPlatform === null
      ? -1
      : companyContext.platforms.findIndex((candidate) => candidate.id === currentPlatform.id);
}

function selectedExtensions(company: CompanyInfo, platform: SysPlatform | null) {
  const selected = selectedSubsystemKeys(company, platform);
  return (Object.values(allManatOSSubsystemMetadata) as readonly ManatOSSubsystemMetadata[]).filter(
    (subsystem) => selected.has(subsystem.key),
  );
}

function contextMetadata(value: unknown, omitOwnKey = false): unknown {
  if (Array.isArray(value)) return value.map((item) => contextMetadata(item));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => key !== 'ast' && !(omitOwnKey && (key === 'key' || key === 'subsystem')))
      .map(([key, child]) => [key, contextMetadata(child)]),
  );
}

/** Effective canonical enum catalogue for the selected subsystem composition. */
export function createEnumsContext(
  company: CompanyInfo = MANATOS_COMPANY,
  currentPlatform: SysPlatform | null = resolvePlatform(company),
): ManatOSEnumsContext {
  const effective = effectiveEnumKeys(company, currentPlatform);
  const selected = selectedExtensions(company, currentPlatform);
  const overrides = new Map<string, Record<string, Record<string, unknown>>>();
  const additions = new Map<string, Map<string, ManatOSEnumValueMetadata>>();
  for (const subsystem of selected) {
    for (const [enumKey, items] of Object.entries(subsystem.enumValueAdditions ?? {})) {
      if (!canonicalEnumMetadata(enumKey)) throw new Error(`Unknown extended enum: ${enumKey}`);
      if (!effective.has(enumKey)) continue;
      const members = additions.get(enumKey) ?? new Map<string, ManatOSEnumValueMetadata>();
      for (const [name, value] of Object.entries(items)) {
        if (members.has(name)) throw new Error(`Duplicate enum addition: ${enumKey}.${name}`);
        members.set(name, value);
      }
      additions.set(enumKey, members);
    }
    for (const [enumKey, items] of Object.entries(subsystem.enumValueOverrides ?? {})) {
      const existing = overrides.get(enumKey) ?? {};
      for (const [name, patch] of Object.entries(items)) {
        if (existing[name]) throw new Error(`Conflicting enum override: ${enumKey}.${name}`);
        existing[name] = { ...patch };
      }
      overrides.set(enumKey, existing);
    }
  }
  return Object.freeze(
    Object.fromEntries(
      selected.flatMap((subsystem) =>
        Object.values(subsystem.enums ?? {})
          .filter((definition) => effective.has(definition.key))
          .map((definition) => {
            const values = { ...definition.values };
            const codes = new Set(Object.values(values).map((value) => String(value.value)));
            for (const [name, value] of additions.get(definition.key) ?? []) {
              const code = String(value.value);
              if (Object.hasOwn(values, name) || codes.has(code))
                throw new Error(`Duplicate enum member: ${definition.key}.${name}`);
              values[name] = value;
              codes.add(code);
            }
            const memberNames = Object.keys(values);
            return [
              definition.name,
              Object.freeze({
                key: definition.key,
                name: definition.name,
                subsystem: subsystem.key,
                label: definition.label,
                values: Object.freeze(
                  Object.fromEntries(
                    enumItemsFromDefinition({ ...definition, values }).map((value, index) => [
                      String(value.value),
                      // Keep value-based indexing for existing CTX consumers;
                      // also retain the symbolic member for numeric comparisons.
                      Object.freeze({
                        ...value,
                        ...(overrides.get(definition.key)?.[memberNames[index]!] ?? {}),
                        name: memberNames[index],
                      }),
                    ]),
                  ),
                ),
              }),
            ];
          }),
      ),
    ),
  );
}

/** Complete canonical entity registry used by every ManatOS CTX host. */
export function createEntitiesContext(
  company: CompanyInfo = MANATOS_COMPANY,
  currentPlatform: SysPlatform | null = resolvePlatform(company),
): ManatOSEntitiesContext {
  const effectiveKeys = effectiveObjectKeys(company, currentPlatform);
  const additions = new Map<string, Record<string, unknown>>();
  for (const declaration of Object.values(allManatOSObjectDeclarations)) {
    if (!effectiveKeys.has(declaration.key)) continue;
    const fields: Record<string, unknown> = {};
    for (const extension of effectiveEntityExtensions(company, currentPlatform, declaration.key)) {
      for (const [field, definition] of Object.entries(extension.fieldDefinition)) {
        if (
          Object.hasOwn(declaration.metadata.fieldDefinition, field) ||
          Object.hasOwn(fields, field)
        )
          throw new Error(`Duplicate extension field: ${declaration.key}.${field}`);
        fields[field] = definition;
      }
    }
    additions.set(declaration.key, fields);
  }
  return Object.fromEntries(
    Object.values(allManatOSObjectDeclarations)
      .filter((declaration) => effectiveKeys.has(declaration.key))
      .map((declaration) => {
        const name = entityContextName(declaration.key);
        const entity: ManatOSEntityContext = {
          key: declaration.key,
          name,
          subsystem: declaration.subsystem,
          metadata: contextMetadata(
            {
              ...declaration.metadata,
              fieldDefinition: {
                ...declaration.metadata.fieldDefinition,
                ...(additions.get(declaration.key) ?? {}),
              },
            },
            true,
          ),
          ...(declaration.uiMetadata
            ? {
                ['ui-metadata']: contextMetadata(declaration.uiMetadata, true),
              }
            : {}),
        };
        return [name, entity];
      }),
  );
}

export interface SystemContextOptions {
  scope?: string;
  runtimeMode?: string;
  developerMode?: boolean;
  apiBaseUrl?: string;
  clientKind: string;
  clientVersion: string;
  clientFeatures?: Readonly<Record<string, boolean>>;
  company?: CompanyInfo;
  currentPlatform?: SysPlatform | null;
}

export function createHostSystemContext(options: SystemContextOptions): ManatOSHostSystemContext {
  const runtimeMode = options.runtimeMode ?? 'development';
  return Object.freeze({
    scope: options.scope ?? 'sys',
    runtime: Object.freeze({
      mode: runtimeMode,
      developerMode: options.developerMode ?? runtimeMode !== 'production',
    }),
    server: Object.freeze({ apiBaseUrl: options.apiBaseUrl ?? '' }),
    client: Object.freeze({
      kind: options.clientKind,
      version: options.clientVersion,
      features: Object.freeze({ ...(options.clientFeatures ?? {}) }),
    }),
  });
}

export function createSystemContext(options: SystemContextOptions): ManatOSSystemContext {
  const company = options.company ?? MANATOS_COMPANY;
  const currentPlatform =
    options.currentPlatform === undefined ? resolvePlatform(company) : options.currentPlatform;

  return Object.freeze({
    ...createHostSystemContext(options),
    subsystems: subsystemContextCatalogue(company, currentPlatform),
  });
}

export interface RuntimeSemanticProjection {
  readonly subsystems: Readonly<Record<string, ManatOSSubsystemContextProjection>>;
  readonly entities: ManatOSEntitiesContext;
  readonly enums: ManatOSEnumsContext;
}

/**
 * Immutable effective Company + Platform semantics.
 *
 * User/session state is layered on top separately. Hosts may cache this
 * projection within their own runtime lifetime when appropriate; the shared
 * factory deliberately does not share mutable CTX entity projections across
 * independent hosts/requests.
 */
export function createRuntimeSemanticContext(
  company: CompanyInfo = MANATOS_COMPANY,
  currentPlatform: SysPlatform | null = resolvePlatform(company),
): RuntimeSemanticProjection {
  return Object.freeze({
    subsystems: effectiveSubsystemContextCatalogue(company, currentPlatform),
    entities: createEntitiesContext(company, currentPlatform),
    enums: createEnumsContext(company, currentPlatform),
  });
}

/** Build the canonical effective runtime branch for modern clients. */
export function createEffectiveRuntimeContext(
  company: CompanyInfo = MANATOS_COMPANY,
  currentPlatform: SysPlatform | null = resolvePlatform(company),
  user: ManatOSEffectiveRuntimeContext['user'] = null,
  semantic: RuntimeSemanticProjection = createRuntimeSemanticContext(company, currentPlatform),
): ManatOSEffectiveRuntimeContext {
  return Object.freeze({
    subsystems: semantic.subsystems,
    entities: semantic.entities,
    enums: semantic.enums,
    user,
  });
}

export interface RuntimeUserIdentity {
  readonly id: string;
  readonly name: string;
  readonly role: string;
}

/** Shape resolved collection grants by canonical ownership, never infer grants. */
export function createRuntimeUserPermissions(
  userRole: string,
  platformCapabilities: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {},
  entityGrants: Readonly<Record<string, Readonly<Partial<SysBOAuthorizationCapabilities>>>> = {},
): ManatOSUserPermissionsContext {
  type Scope = {
    capabilities: ManatOSPermissionScopeContext['capabilities'];
    entities: Record<string, SysBOAuthorizationCapabilities>;
  };
  const common: Scope = { capabilities: Object.freeze({}), entities: {} };
  const platforms = new Map<string, Scope>();
  for (const [platformId, capabilities] of Object.entries(platformCapabilities)) {
    if (!platformId || platformId === 'common')
      throw new Error('Invalid platform permission scope');
    const flags = Object.fromEntries(
      Object.entries(capabilities).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === 'boolean',
      ),
    );
    platforms.set(platformId, {
      capabilities: Object.freeze({
        ...flags,
        platformAccess: capabilities.platformAccess === true,
      }),
      entities: {},
    });
  }
  for (const [entityKey, grants] of Object.entries(entityGrants)) {
    if (!Object.hasOwn(allManatOSEntityDeclarations, entityKey)) continue;
    const owner = objectSubsystemOwner(entityKey);
    if (!owner) continue;
    const scope = owner.kind === 'manatos' ? common : platforms.get(owner.platformId);
    // Unknown or unavailable scopes must never be treated as Common.
    if (scope && (owner.kind === 'manatos' || scope.capabilities.platformAccess)) {
      scope.entities[entityKey] = Object.freeze({
        read: grants.read === true,
        create: grants.create === true,
        update: grants.update === true,
        delete: grants.delete === true,
      });
    }
  }
  for (const scope of [common, ...platforms.values()]) {
    Object.freeze(scope.entities);
    Object.freeze(scope);
  }
  return Object.freeze({
    userRole,
    platforms: Object.freeze({ common, ...Object.fromEntries(platforms) }),
  });
}

/** Shape the authenticated identity using the shared API/UIS permission contract. */
export function createRuntimeUserContext(
  identity: RuntimeUserIdentity,
  permissions: ManatOSUserPermissionsContext = createRuntimeUserPermissions(identity.role),
  scope = 'sys',
  accountRecord?: Readonly<Record<string, unknown>>,
): ManatOSRuntimeUserContext {
  if (permissions.userRole !== identity.role) throw new Error('User permission role mismatch');
  // Only canonical public User Fields enter the account projection. Identity
  // and permission facts still come from the trusted authentication owner.
  const accountFields = accountRecord
    ? Object.fromEntries(
        Object.values(allManatOSEntityDeclarations['sys-users']!.metadata.fieldDefinition)
          .filter((field) => !field.sensitive)
          .map((field) => [field.key, Object.freeze({ value: accountRecord[field.key] ?? null })]),
      )
    : {};
  return Object.freeze({
    scope,
    entityName: entityContextName('sys-users'),
    mode: contextPointer('view'),
    fields: Object.freeze({
      ...accountFields,
      id: Object.freeze({ value: identity.id }),
      name: Object.freeze({ value: identity.name }),
      role: Object.freeze({ value: identity.role }),
    }),
    permissions,
  });
}
