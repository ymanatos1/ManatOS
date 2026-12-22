import type { UiAuthenticationMethod } from '../domain/entities.js';
import type { EntryReferenceRestrictionMap } from '../policies/entry-field-policy.js';
import type {
  EntityCollectionAuthorizationCapabilities,
  EntityPermissionOverrides,
  EntityOperationScopeMap,
  EntityOperationExplanationMap,
  OwnerCollectionPermissionMap,
} from '../policies/authorization.js';
import type { CompanyInfo, SysPlatform } from '../domain/company-platform.js';
import type { ManatOSSubsystemContextProjection } from '../metadata/subsystems/registry.js';
import {
  collectionMemberKey,
  lookupStructuralMember,
  type MemberLookup,
} from '../values/structural-lookup.js';
import { identityPathOf } from '../values/identity-location.js';

export interface ManatOSSysBOContext {
  key: string;
  contribution: Readonly<{ sysBOKey: string }>;
}

export interface ManatOSPlatformContext extends SysPlatform {
  sysBO: Readonly<Record<string, ManatOSSysBOContext>>;
}

export interface ManatOSCompanyContext extends Omit<CompanyInfo, 'platforms'> {
  sysBO: Readonly<Record<string, ManatOSSysBOContext>>;
  platforms: readonly ManatOSPlatformContext[];
  currentPlatform: string | null;
  currentPlatformIndex: number;
}

/** Company catalogue used by the modern runtime without duplicated entity catalogues. */
export interface ManatOSRuntimeCompanyContext extends Omit<CompanyInfo, 'platforms'> {
  platforms: readonly SysPlatform[];
  currentPlatform: string | null;
  currentPlatformIndex: number;
}

export interface ManatOSServerContext {
  apiBaseUrl: string;
}
export interface ManatOSRuntimeContext {
  /** Raw safe runtime mode (normally development/test/production). */
  mode: string;
  /** Stable declarative flag used by CTX/UI metadata for developer-only surfaces. */
  developerMode: boolean;
}
export interface ManatOSClientContext {
  kind: string;
  version: string;
  /** Safe browser/UI feature facts available to declarative expressions. */
  features: Readonly<Record<string, boolean>>;
}

/** Stable runtime/host facts grouped away from business/user/company context. */
export interface ManatOSHostSystemContext {
  /** Active runtime/application scope for the root ManatOS context. */
  scope: string;
  runtime: ManatOSRuntimeContext;
  server: ManatOSServerContext;
  client: ManatOSClientContext;
}

/** Legacy system context retained for EJS0/API compatibility. */
export interface ManatOSSystemContext extends ManatOSHostSystemContext {
  /** Effective ManatOS + selected-platform subsystem catalogue. */
  subsystems: Readonly<Record<string, ManatOSSubsystemContextProjection>>;
}

/**
 * Canonical entity knowledge available from every context branch.
 *
 * Registry property names are canonical symbolic entity names declared by
 * metadata (for example `sysUsers` or `sysExternalIdentities`). `key` preserves
 * the secondary metadata/storage/API key (`sys-users`, `external-identities`, etc.).
 * Entries may describe either
 * first-class SysBOs or canonical related/value objects and can be enriched
 * later when metadata is loaded on demand.
 */
export interface ManatOSEntityContext {
  /** Secondary metadata/storage/API key retained for its explicit technical uses. */
  key: string;
  /** Canonical symbolic entity name; this is also the ctx.entities property key. */
  name: string;
  /** Owning subsystem, projected directly for CTX/debugger discovery. */
  subsystem: string;
  metadata?: unknown;
  ['ui-metadata']?: unknown;
  /** Legacy EJS0-only UI metadata, populated by its own registration path (not modern CTX2). */
  uiMetadata?: unknown;
  /** Canonical metadata-derived entry representation for browser/runtime consumers. */
  entryRepresentation?: unknown;
  /** Canonical UI entity icon when this entity has a UI definition. */
  icon?: string;
}
export type ManatOSEntitiesContext = Record<string, ManatOSEntityContext>;

/**
 * A page/user field owns only its runtime value. The key in `fields` IS the
 * field name, so duplicating `name` inside the value object would be redundant.
 *
 * Canonical metadata is resolved from ctx.entities on demand; it is not copied
 * into every field/page scope.
 */
/**
 * Small lexical pointer node used to expose contextual state to descendants.
 *
 * Pointer nodes deliberately use the same `value` contract as stored CTX fields,
 * so the CTX evaluation environment authorizes transparent navigation while
 * the CTX tree keeps the contextual value explicit at its nearest owner.
 * Direct members (including present undefined) always precede transparency.
 */
export interface ManatOSContextPointer<T = unknown> {
  readonly kind: 'pointer';
  readonly value: T;
}

/** Create an immutable CTX pointer node. */
export function contextPointer<T>(value: T): ManatOSContextPointer<T> {
  return Object.freeze({ kind: 'pointer' as const, value });
}

export interface ManatOSStoredContextField<T = unknown> {
  value: T;

  /**
   * For enum/reference fields, the selected metadata/runtime option is exposed
   * as `field.option`. Expressions can therefore consume declarative traits or
   * reference labels without teaching the evaluator about a particular entity.
   */
  option?: Readonly<Record<string, unknown>> | null;

  /** Available enum/reference choices in a common evaluator-friendly shape. */
  options?: readonly Readonly<Record<string, unknown>>[];
}

export interface ManatOSCalculatedContextField<T = unknown> {
  /** Optional materialized/edited anchor; normal evaluation still uses expression. */
  value: T | null;
  expression: string;
}

export type ManatOSContextField<T = unknown> =
  ManatOSStoredContextField<T> | ManatOSCalculatedContextField<T>;
export type ManatOSContextFields = Record<string, ManatOSContextField>;

/** Legacy capability-only context also used by the frozen EJS0 owner. */
export interface ManatOSPlatformPermissionContext {
  capabilities: Readonly<{
    platformAccess?: boolean;
    [capability: string]: unknown;
  }>;
}

/** Collection-level facts only; record-specific decisions remain API-owned. */
export interface ManatOSPermissionScopeContext extends ManatOSPlatformPermissionContext {
  capabilities: Readonly<Record<string, boolean>>;
  entities: EntityCollectionAuthorizationCapabilities;
}

/** Canonical API/modern UI permissions. Common is a scope, not a platform. */
export interface ManatOSUserPermissionsContext {
  userRole: string;
  platforms: Readonly<Record<string, ManatOSPermissionScopeContext>> &
    Readonly<{ common: ManatOSPermissionScopeContext }>;
  /** API-resolved policy summaries, keyed by Common or effective platform context. */
  readonly entityOperationScopes?: Readonly<Record<string, EntityOperationScopeMap>>;
  /** Explanations from the resolved rules, never additional authorization inputs. */
  readonly entityOperationExplanations?: Readonly<Record<string, EntityOperationExplanationMap>>;
  /** Master-mediated paths, separate from direct CRUD; keyed by context and master. */
  readonly ownerCollectionPermissions?: Readonly<Record<string, OwnerCollectionPermissionMap>>;
  /** Optional API-resolved deltas on session defaults; never effective CTX grants. */
  readonly platformEntityOverrides?: Readonly<Record<string, EntityPermissionOverrides>>;
  readonly platformCapabilityOverrides?: Readonly<
    Record<string, Readonly<Record<string, boolean>>>
  >;
  /** Opaque API-owned record-scope revisions; not grants or effective CTX values. */
  readonly platformRecordScopeRevisions?: Readonly<Record<string, string>>;
  readonly platformReferenceRestrictions?: Readonly<Record<string, EntryReferenceRestrictionMap>>;
}

export interface ManatOSUserContext {
  /** Trusted method establishing the authenticated session, if known. */
  authenticationMethod?: UiAuthenticationMethod | null;
  /** Effective application/runtime scope owning this user context. */
  scope: string;
  /** Expression-safe ctx.entities key that supplies this user's metadata. */
  entityName: string;
  /**
   * Nearest lexical record-mode pointer for calculations owned by ctx.user.
   * The authenticated-user branch represents an already-existing entity, so
   * its stable lifecycle mode is `view`; page-entry branches expose their own
   * create/edit/view mode and therefore shadow this pointer for page fields.
   */
  mode: ManatOSContextPointer<string>;
  fields: ManatOSContextFields;
  /** Effective authorization context available to expressions and DEBUG. */
  permissions: Pick<ManatOSUserPermissionsContext, 'userRole'> & {
    platforms: Readonly<Record<string, ManatOSPlatformPermissionContext>>;
  };
}

/** The modern API and UIS owners require the same complete permission shape. */
export interface ManatOSRuntimeUserContext extends ManatOSUserContext {
  permissions: ManatOSUserPermissionsContext;
}

/**
 * A collection member may expose a stable semantic key in addition to its
 * positional array index. The expression evaluator can therefore resolve the
 * same member as `collection[0]` or `collection.semanticKey`.
 *
 * `id` is preferred because platform/domain objects already use it as their
 * stable identity; `key` is accepted for metadata-style collection members.
 * Keys do not have to be expression identifiers: UUIDs and similar ids are
 * addressable through quoted bracket syntax, for example
 * `ctx.ui.level.data.list.entries['8c7d...']`.
 */
export function contextCollectionMemberKey(value: unknown): string | null {
  return collectionMemberKey(value);
}

/** Marks a modern CTX root whose legacy names are resolver aliases, not members. */
export const MODERN_CTX_ALIASES = Symbol.for('manatos.ctx.runtime-aliases');

/** One canonical mapping for root aliases used by both evaluation and CTX paths. */
const MODERN_ROOT_ALIASES: Readonly<Record<string, readonly (string | number)[]>> = {
  entities: ['runtime', 'entities'],
  enums: ['runtime', 'enums'],
  user: ['runtime', 'user'],
};

/** Query the ONE authoritative alias table without duplicating its names in path APIs. */
export function isContextRootAliasName(name: string): boolean {
  return Object.hasOwn(MODERN_ROOT_ALIASES, name);
}

/** Expand an alias only at the marked root; nested members retain their own names. */
export function canonicalContextRootMembers(
  root: unknown,
  members: readonly (string | number)[],
): readonly (string | number)[] {
  if (!root || typeof root !== 'object' || !members.length) return members;
  if ((root as Record<symbol, unknown>)[MODERN_CTX_ALIASES] !== true) return members;
  const first = members[0];
  const alias =
    typeof first === 'string' && Object.hasOwn(MODERN_ROOT_ALIASES, first)
      ? MODERN_ROOT_ALIASES[first]
      : undefined;
  return alias ? [...alias, ...members.slice(1)] : members;
}

/**
 * Presence-aware CTX lookup uses the SAME canonical root-alias mapping as
 * `canonicalContextRootMembers` and the SAME structural lookup as records.
 * Only a marked CTX root interprets aliases; nested objects remain ordinary.
 * A marked alias takes priority even if its canonical target is undefined or
 * absent: never fall back to a shadow alias-named property on the root.
 */
export function lookupContextMember(container: unknown, member: string | number): MemberLookup {
  if (
    container !== null &&
    !Array.isArray(container) &&
    typeof container === 'object' &&
    (container as Record<symbol, unknown>)[MODERN_CTX_ALIASES] === true
  ) {
    const canonical = canonicalContextRootMembers(container, [member]);
    if (canonical.length !== 1 || canonical[0] !== member) {
      return lookupContextMembers(container, canonical);
    }
  }
  return lookupStructuralMember(container, member);
}

/** Strict downward CTX lookup; present undefined is distinct from absent. */
export function lookupContextMembers(
  root: unknown,
  members: readonly (string | number)[],
): MemberLookup {
  let value = root;
  for (const member of members) {
    const result = lookupContextMember(value, member);
    if (!result.found) return result;
    value = result.value;
  }
  return { found: true, value };
}

/**
 * Public compatibility API: value-only CTX callers still receive undefined
 * for either absent or present-undefined; expression resolution MUST use
 * `lookupContextMember()` for lexical shadowing and Field transparency.
 */
export function resolveContextMember(container: unknown, member: string | number): unknown {
  const result = lookupContextMember(container, member);
  return result.found ? result.value : undefined;
}

/** Public value-returning form of strict downward CTX lookup. */
export function resolveContextMembers(
  root: unknown,
  members: readonly (string | number)[],
): unknown {
  const result = lookupContextMembers(root, members);
  return result.found ? result.value : undefined;
}

/**
 * Return the canonical debugger/diagnostic path of a value inside a CTX tree.
 *
 * This is intentionally identity-based: it reports the path of the exact
 * object supplied to the evaluator. Detached scopes (for example a temporary
 * related row that is not currently attached to ctx) return null.
 *
 * Diagnostics are OBSERVATIONAL: unlike lexical ancestry, this traversal
 * never evaluates getter-backed edges or getter-backed semantic array keys.
 * Such paths cannot safely be discovered; returning null (or a positional
 * array path) is preferable to changing application behavior while reporting.
 *
 * Declared-type ownership is DIFFERENT from diagnostics: a producer can attach
 * a semantic declaration to a getter-backed CTX node. The explicit
 * `semantic-owner` option retains that established getter-aware owner lookup,
 * without making ordinary calculated-field diagnostics execute user getters.
 * Both use the same identity walker and path formatter; no duplicate logic.
 */
export function contextPathOf(
  ctxRoot: unknown,
  target: unknown,
  purpose: 'diagnostic' | 'semantic-owner' = 'diagnostic',
): string | null {
  return identityPathOf(ctxRoot, target, purpose === 'semantic-owner' ? 'read' : 'data-only');
}

export interface ManatOSEnumContext {
  key: string;
  name: string;
  subsystem: string;
  label: string;
  values: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

export type ManatOSEnumsContext = Record<string, ManatOSEnumContext>;

/**
 * Canonical effective execution projection for modern ManatOS clients.
 *
 * Immutable metadata defines what can exist. This branch defines what is
 * effective for the currently selected Company + Platform + User combination.
 */
export interface ManatOSEffectiveRuntimeContext {
  subsystems: Readonly<Record<string, ManatOSSubsystemContextProjection>>;
  entities: ManatOSEntitiesContext;
  enums: ManatOSEnumsContext;
  user: ManatOSUserContext | null;
}

/**
 * Modern root CTX used by EJS1/NG1 and later clients.
 *
 * `$entities`, `$enums` and `$user` are resolver aliases of `runtime.*`.
 * They are deliberately not enumerable root members.
 */
/** Live Flow CTX identity; step payloads are owned by the FlowRunner. */
export interface ManatOSRuntimeFlowContext {
  readonly control: {
    readonly host: 'flow';
    readonly kind: 'flow';
    readonly name: string;
    readonly instanceId: string;
    readonly status: string;
    readonly currentStep: { readonly kind: 'pointer'; readonly value: string } | null;
  };
  readonly steps: Record<string, unknown>;
}

export interface ManatOSRuntimeRootContext {
  system: ManatOSHostSystemContext;
  company: ManatOSRuntimeCompanyContext;
  runtime: ManatOSEffectiveRuntimeContext;
  /** Current Flow execution, or null when no Flow is running. */
  flow?: ManatOSRuntimeFlowContext | null;
}

export interface ManatOSContext {
  /**
   * Runtime/host facts are intentionally the first root branch in DEBUG/CTX
   * traversal. The active root scope belongs here (`system.scope`) rather than
   * beside the major semantic context branches.
   */
  system: ManatOSSystemContext;
  /** Effective enum catalogue for the selected subsystem composition. */
  enums: ManatOSEnumsContext;
  entities: ManatOSEntitiesContext;
  company: ManatOSCompanyContext;
  /** Null while anonymous; populated at login and absent again after logout. */
  user: ManatOSUserContext | null;
}
