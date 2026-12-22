import { PANOPTES_PLATFORM_ID } from '../platforms/panoptes/platform.js';
import { panoptesSpecialPermissionRoles } from '../platforms/panoptes/identity-policy.js';
import { objectSubsystemOwner } from '../metadata/subsystems/registry.js';
import type { ManatOSUserPermissionsContext } from '../context/manatos-context.js';
import type { SysBOAuthorizationCapabilities } from './authorization.js';

// Composition only: each platform declares its own policy activation roles.
const policyRoles = new Map<string, readonly string[]>([
  [PANOPTES_PLATFORM_ID, panoptesSpecialPermissionRoles],
]);

/** Select policy only for the authorized, currently active platform. */
export function activePlatformPolicyId(
  platformId: string | null,
  role: string,
  hasPlatformAccess: boolean,
): string | null {
  return hasPlatformAccess && platformId !== null && policyRoles.get(platformId)?.includes(role)
    ? platformId
    : null;
}

/** Compose API-resolved overrides onto the original, immutable session grants.
 * The result contains only effective grants, never the source overrides.
 * It does not confer platform access or introduce previously absent entities. */
export function effectiveUserPermissions(
  defaults: ManatOSUserPermissionsContext,
  platformId: string | null,
): ManatOSUserPermissionsContext {
  const extensions = defaults.platformEntityOverrides;
  const capabilityExtensions = defaults.platformCapabilityOverrides;
  if (!extensions && !capabilityExtensions && !defaults.platformRecordScopeRevisions)
    return defaults;
  const base = Object.freeze({
    userRole: defaults.userRole,
    platforms: defaults.platforms,
    ...(defaults.entityOperationScopes
      ? { entityOperationScopes: defaults.entityOperationScopes }
      : {}),
    ...(defaults.entityOperationExplanations
      ? { entityOperationExplanations: defaults.entityOperationExplanations }
      : {}),
    ...(defaults.ownerCollectionPermissions
      ? { ownerCollectionPermissions: defaults.ownerCollectionPermissions }
      : {}),
    ...(defaults.platformReferenceRestrictions
      ? { platformReferenceRestrictions: defaults.platformReferenceRestrictions }
      : {}),
  });
  const active =
    platformId !== null && defaults.platforms[platformId]?.capabilities.platformAccess === true
      ? platformId
      : null;
  if (!active) return base;
  const overrides = extensions?.[active];
  const capabilityOverrides = capabilityExtensions?.[active];
  if (!overrides && !capabilityOverrides) return base;
  const platformScope = base.platforms[active]!;
  const common = { ...base.platforms.common.entities };
  const selected = { ...platformScope.entities };
  for (const [key, override] of Object.entries(overrides ?? {})) {
    const owner = objectSubsystemOwner(key);
    if (!owner || (owner.kind === 'platform' && owner.platformId !== active)) continue;
    const entities = owner.kind === 'manatos' ? common : selected;
    if (!Object.hasOwn(entities, key)) continue;
    const grants: SysBOAuthorizationCapabilities = { ...entities[key]! };
    for (const action of ['read', 'create', 'update', 'delete'] as const) {
      if (typeof override[action] === 'boolean') grants[action] = override[action];
    }
    entities[key] = Object.freeze(grants);
  }
  const capabilities = { ...platformScope.capabilities };
  for (const [key, allowed] of Object.entries(capabilityOverrides ?? {})) {
    if (key !== 'platformAccess' && typeof allowed === 'boolean') capabilities[key] = allowed;
  }
  return Object.freeze({
    ...base,
    platforms: Object.freeze({
      ...base.platforms,
      common: Object.freeze({ ...base.platforms.common, entities: Object.freeze(common) }),
      [active]: Object.freeze({
        ...platformScope,
        capabilities: Object.freeze(capabilities),
        entities: Object.freeze(selected),
      }),
    }),
  });
}
