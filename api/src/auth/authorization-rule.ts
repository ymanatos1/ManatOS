import {
  SysBOUserRole,
  type PermissionExplanations,
  type SysBOEntity,
} from '@manatos/shared/modern';
import { isRecordCreator } from '../audit/audit-service.js';
import type { InMemoryDataStore } from '../storage/in-memory-data-store.js';

import {
  alternativeExplanations,
  makeRule,
  scopedRule,
  type AuthorizationRule,
} from './authorization-rule-internal.js';
export { freezeExplanations, type AuthorizationRule } from './authorization-rule-internal.js';

export const allowAll = makeRule('full', () => true, true, [{ code: 'full' }]);

type DenialReason =
  | 'none'
  | 'accountOnly'
  | 'administrationRestricted'
  | 'platformDenied'
  | 'roleCreateDenied'
  | 'collectionGrantDenied'
  | 'favoredListPlatformRequired'
  | 'panoptesContractorCreateRequired'
  | 'panoptesGuardAccessDenied'
  | 'panoptesOrganizationUnavailable';

/** A denial reason can describe only an actual denial, never replace a grant. */
export function deniedRule(code: DenialReason): AuthorizationRule {
  return makeRule('none', () => false, false, [{ code }]);
}

export const denyAll = deniedRule('none');

/** Opening a collection is not evidence that a record operation is authorized. */
export function collectionAdmission(rule: AuthorizationRule, admitted: boolean): AuthorizationRule {
  if (rule.allows() === admitted) return rule;
  return makeRule(rule.scope, (record) => rule.allows(record), admitted, rule.explanations);
}

/** Report the same collection decision without replacing the underlying record rule. */
export function readRuleExplanations(rule: AuthorizationRule): PermissionExplanations {
  if (rule.scope === 'none' || rule.allows()) return rule.explanations;
  return Object.freeze([
    ...rule.explanations,
    Object.freeze({ code: 'collectionReadDenied' as const }),
  ]);
}

export function selfRule(
  userId: string,
  action: 'read' | 'update',
  accountOnly = false,
): AuthorizationRule {
  return scopedRule((record) => record.id === userId, action === 'read', [
    ...(accountOnly ? [{ code: 'accountOnly' } as const] : []),
    { code: action === 'read' ? 'selfRead' : 'selfUpdate' },
  ]);
}

/** Creator rights are conditional on immutable identity, platform and collection access. */
export function creatorRecordRule(
  userId: string,
  canAccessPlatform: (platformId: string) => boolean,
  collectionRead: () => boolean,
  deletion = false,
): AuthorizationRule {
  return scopedRule(
    (record) =>
      isRecordCreator(userId, record) &&
      (record.platformId == null || canAccessPlatform(record.platformId)) &&
      collectionRead(),
    false,
    [{ code: 'creator' }, ...(deletion ? [{ code: 'creatorRelatedChanges' } as const] : [])],
  );
}

/** Transaction validation uses captured committed creator identity; ordinary
 * collection admission is checked by the operation before entering this phase. */
export function committedCreatorRule(userId: string): AuthorizationRule {
  return creatorRecordRule(
    userId,
    () => true,
    () => true,
  );
}

/** Identity assignment must not use the own-User self-service fallback.
 * This intermediate rule is used only by the platform identity condition. */
export function identityEndpointRule(
  userId: string,
  entityKey: string,
  creator: AuthorizationRule,
): AuthorizationRule {
  return scopedRule(
    (record) => !(entityKey === 'sys-users' && record.id === userId) && creator.allows(record),
    false,
    creator.explanations,
  );
}

/** Alternatives retain the rules' own semantics, including short-circuit evaluation. */
export function anyRecordRule(...rules: AuthorizationRule[]): AuthorizationRule {
  const active = rules.filter((candidate) => candidate.scope !== 'none');
  const admitted = rules.some((candidate) => candidate.allows());
  if (!active.length) return collectionAdmission(denyAll, admitted);
  const first = active[0];
  if (first && active.length === 1) return collectionAdmission(first, admitted);
  const unrestricted = active.find((candidate) => candidate.scope === 'full');
  if (unrestricted) return collectionAdmission(unrestricted, admitted);
  return scopedRule(
    (record) => active.some((candidate) => candidate.allows(record)),
    admitted,
    alternativeExplanations(...active.map((candidate) => candidate.explanations)),
  );
}

export function userDeletionRule(userId: string, creator?: AuthorizationRule): AuthorizationRule {
  if (!creator)
    return scopedRule((record) => record.id !== userId, false, [{ code: 'allExceptSelf' }]);
  if (creator.scope === 'none') return denyAll;
  return scopedRule((record) => record.id !== userId && creator.allows(record), false, [
    ...creator.explanations,
    { code: 'selfDeleteDenied' },
  ]);
}

/** Legacy last-updater authority is distinct from the immutable creator grant. */
export function lastUpdaterRule(userName: string): AuthorizationRule {
  return scopedRule(
    (record) => {
      const normalized = normalize(userName);
      return (
        !!normalized &&
        typeof record.updatedBy === 'string' &&
        normalize(record.updatedBy) === normalized
      );
    },
    false,
    [{ code: 'lastUpdater' }],
  );
}

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase();
}

/** The existing organization Read condition, with the creator fast path. Resolve
 * committed organization rows only when a concrete non-creator record needs them. */
export function organizationReadRule(
  userId: string,
  key: 'sys-principals' | 'sys-licenses',
  store: Pick<InMemoryDataStore, 'committedAuthorizationRows'>,
  creator: AuthorizationRule,
): AuthorizationRule {
  let organization: ((record: SysBOEntity) => boolean) | undefined;
  const resolveOrganization = () => {
    const principals = store.committedAuthorizationRows('sys-principals');
    let rootId: string | null = null;
    if (principals) {
      for (const [id, principal] of principals) {
        if (principal.userId === userId) {
          rootId = typeof principal.rootId === 'string' ? principal.rootId : id;
          break;
        }
      }
    }
    if (!rootId || !principals) return () => false;
    const licenses = key === 'sys-licenses' ? store.committedAuthorizationRows(key) : null;
    return (record: SysBOEntity) => {
      const principalId =
        key === 'sys-principals' ? record.id : licenses?.get(record.id)?.principalId;
      if (typeof principalId !== 'string') return false;
      const principal = principals.get(principalId);
      return !!principal && (principalId === rootId || principal.rootId === rootId);
    };
  };
  return scopedRule(
    (record) => creator.allows(record) || (organization ??= resolveOrganization())(record),
    true,
    alternativeExplanations(
      [{ code: 'organizationRead' }],
      ...(creator.scope !== 'none' ? [creator.explanations] : []),
    ),
  );
}

/** Role assignment is a protected Field operation, not a separate CRUD grant. */
export function userRoleChangeRestriction(role: SysBOUserRole, entityKey: string): boolean {
  return entityKey === 'sys-users' && role !== SysBOUserRole.Admin;
}

/** Independent identity assignment is reserved to Administrators; other
 * operators must pass the existing platform-specific pair authorization. */
export function hasIndependentIdentityAuthority(role: string | null | undefined): boolean {
  return role === SysBOUserRole.Admin;
}
