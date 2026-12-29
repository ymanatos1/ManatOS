import {
  activePlatformPolicyId,
  PANOPTES_PLATFORM_ID,
  SysBOUserRole,
  type SysBOFieldMetadata,
  type ManatOSRelationshipMetadata,
  type EntryFieldRestriction,
  type EntryPolicyMode,
  type EntryPolicyRecord,
  type EntryReferenceRestrictionMap,
} from '@manatos/shared/modern';
import type { AuthorizationRule } from './authorization-rule.js';
import type { AuthorizationSubject, SysBOAuthorizationAction } from './authorization-service.js';
import type { InMemoryDataStore } from '../storage/in-memory-data-store.js';
import type { DatabaseState } from '../storage/types.js';
import { apiContextRuntime } from '../context/api-context-runtime.js';
import { panoptesAuthorizationModule } from './platforms/panoptes-authorization-module.js';
import type {
  FavoredListAudienceReadPredicate,
  FavoredListPlatformAudience,
} from './favored-list-policy.js';

/** Undefined preserves the baseline rule, including its scope. */
export interface PlatformAuthorizationDecision {
  (input: {
    action: SysBOAuthorizationAction;
    entityKey: string;
    baseline: AuthorizationRule;
    creator: AuthorizationRule;
  }): AuthorizationRule | undefined;
  /** Session projection only: reuse the same prepared authority facts. */
  recordScopeRevision?(): string | undefined;
  capabilities?(): Readonly<Record<string, boolean>>;
  referenceRestrictions?(): EntryReferenceRestrictionMap;
}

/** Reference admission and final confirmation have distinct platform-specific requirements. */
export type PendingRecordPurpose = 'reference' | 'confirmation';

export interface PlatformAuthorizationPolicy {
  /** One decision function per operation, including a complete list scan. */
  prepare(subject: AuthorizationSubject, store: InMemoryDataStore): PlatformAuthorizationDecision;
  /** A readable ancestor need not be an eligible mutation endpoint. */
  referenceChoiceAllowed?(
    subject: AuthorizationSubject,
    store: InMemoryDataStore,
    entityKey: string,
    field: string,
    candidate: EntryPolicyRecord,
  ): boolean | undefined;
  /** Restrictions on owner-mediated supporting record mutations. */
  restrictedSupportingRecordNames?(subject: AuthorizationSubject): readonly string[];
  /** Contextual Field restrictions after the operation itself has been authorized. */
  fieldRestriction?(
    subject: AuthorizationSubject,
    store: InMemoryDataStore,
    entityKey: string,
    field: string,
    mode: EntryPolicyMode,
    record: EntryPolicyRecord,
  ): EntryFieldRestriction | undefined;
}

/** Captured transaction authority. Only the server invokes these hooks. */
export interface PlatformMutationAccess {
  readonly actorId: string;
  validate(proposed: Readonly<DatabaseState>): void;
  pending?(
    proposed: Readonly<DatabaseState>,
    entityKey: string,
    id: string,
    purpose: PendingRecordPurpose,
  ): boolean;
  derivedReference?(
    proposed: Readonly<DatabaseState>,
    entityKey: string,
    fields: Readonly<Record<string, SysBOFieldMetadata>>,
    relationship: ManatOSRelationshipMetadata,
    source: Readonly<Record<string, unknown>>,
    targetKey: string,
    targetId: string,
  ): boolean;
  identityAssignment?(
    proposed: Readonly<DatabaseState>,
    principalId: string | undefined,
    userId: string | null,
  ): boolean;
}

export interface PlatformAuthorizationModule {
  readonly authorization: PlatformAuthorizationPolicy;
  favoredListAudience?(
    subject: AuthorizationSubject,
    store: InMemoryDataStore,
    readPredicate: FavoredListAudienceReadPredicate,
  ): FavoredListPlatformAudience;
  validateIntegrity?(before: Readonly<DatabaseState>, after: Readonly<DatabaseState>): void;
  createDefaults?(
    subject: AuthorizationSubject,
    store: InMemoryDataStore,
    entityKey: string,
    values: Readonly<Record<string, unknown>>,
    purpose: 'create' | 'draft',
  ): Readonly<Record<string, unknown>>;
  derivedExpression?(
    subject: AuthorizationSubject,
    store: InMemoryDataStore,
    name: string,
    args: readonly unknown[],
  ): string | undefined;
  prepareMutation?(
    subject: AuthorizationSubject,
    committed: Readonly<DatabaseState>,
    operationBefore: Readonly<DatabaseState>,
  ): PlatformMutationAccess | undefined;
}

const platformPolicies = new Map<string, PlatformAuthorizationModule>([
  [PANOPTES_PLATFORM_ID, panoptesAuthorizationModule],
]);

/** Bookmark audiences apply to all eligible roles, independently of delegated entity policy. */
export function resolvePlatformFavoredListAudience(
  subject: AuthorizationSubject,
  store: InMemoryDataStore,
  platformId: string | null,
  hasPlatformAccess: boolean,
  readPredicate: FavoredListAudienceReadPredicate,
): FavoredListPlatformAudience | undefined {
  return platformId && hasPlatformAccess
    ? platformPolicies.get(platformId)?.favoredListAudience?.(subject, store, readPredicate)
    : undefined;
}

function resolvePlatformModule(
  subject: AuthorizationSubject,
  platformId: string | null,
  hasPlatformAccess: boolean,
): PlatformAuthorizationModule | undefined {
  const active = activePlatformPolicyId(platformId, subject.role, hasPlatformAccess);
  return active === null ? undefined : platformPolicies.get(active);
}

export function resolvePlatformAuthorizationPolicy(
  subject: AuthorizationSubject,
  platformId: string | null,
  hasPlatformAccess: boolean,
): PlatformAuthorizationPolicy | null {
  return resolvePlatformModule(subject, platformId, hasPlatformAccess)?.authorization ?? null;
}

/** The active request identity, never an identity supplied in mutation values. */
function activeRequestPolicy() {
  const platformId = apiContextRuntime.currentPlatformId();
  if (platformId === null) return;
  const user = apiContextRuntime.currentOwnership()?.requestNode.getNode('.user');
  const userId = user?.getNode('.fields.id.value')?.getValue();
  const role = user?.getNode('.fields.role.value')?.getValue();
  if (
    typeof userId !== 'string' ||
    typeof role !== 'string' ||
    !Object.values(SysBOUserRole).includes(role as SysBOUserRole)
  )
    return;
  const hasPlatformAccess =
    user
      ?.getNode('.permissions.platforms')
      ?.getChild(platformId)
      ?.getNode('.capabilities.platformAccess')
      ?.getValue() === true;
  const subject: AuthorizationSubject = { userId, userName: userId, role: role as SysBOUserRole };
  const policy = resolvePlatformModule(subject, platformId, hasPlatformAccess);
  return policy ? { subject, policy } : undefined;
}

/** Resolve the operation-local Field rules from authenticated request state. */
export function activePlatformEntryFields(store: InMemoryDataStore, entityKey: string) {
  const active = activeRequestPolicy();
  const restriction = active?.policy.authorization.fieldRestriction;
  if (!active || !restriction) return undefined;
  return (field: string, mode: EntryPolicyMode, record: EntryPolicyRecord) =>
    restriction(active.subject, store, entityKey, field, mode, record);
}

export function activePlatformCreateDefaults(
  store: InMemoryDataStore,
  entityKey: string,
  values: Readonly<Record<string, unknown>>,
  purpose: 'create' | 'draft' = 'create',
): Readonly<Record<string, unknown>> {
  const active = activeRequestPolicy();
  return (
    active?.policy.createDefaults?.(active.subject, store, entityKey, values, purpose) ?? values
  );
}

export function activePlatformDerivedExpression(
  store: InMemoryDataStore,
  name: string,
  args: readonly unknown[],
): string | undefined {
  const active = activeRequestPolicy();
  return active?.policy.derivedExpression?.(active.subject, store, name, args);
}

/** Platform-owned business invariants apply independently of the caller's role or active platform. */
export function validatePlatformDataIntegrity(
  before: Readonly<DatabaseState>,
  after: Readonly<DatabaseState>,
): void {
  for (const policy of platformPolicies.values()) policy.validateIntegrity?.(before, after);
}

/** Capture the authenticated policy at transaction admission. A later request
 * teardown must not silently disable the final-state check. */
export function prepareActivePlatformMutation(
  committed: Readonly<DatabaseState>,
  operationBefore = committed,
): PlatformMutationAccess | undefined {
  const active = activeRequestPolicy();
  return active?.policy.prepareMutation?.(active.subject, committed, operationBefore);
}
