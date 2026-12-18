import {
  isPermissionExplanationNote,
  type EntityOperationScope,
  type OwnerCollectionPermission,
  type OwnerCollectionPermissionDecision,
  type OwnerCollectionWriteBinding,
  type OwnerCollectionPath,
  type PermissionExplanation,
} from '@manatos/shared/modern';
import { denyAll } from './authorization-rule.js';
import { makeRule, type AuthorizationRule } from './authorization-rule-internal.js';

/** The same supporting-record restriction is used for actual writes and
 * editor admission; selected-runtime availability is supplied by the caller. */
export function supportingMutationAllowed(
  metadata: Readonly<{ key: string; name: string }>,
  available: (key: string) => boolean,
  restrictedNames: readonly string[],
): boolean {
  return available(metadata.key) && !restrictedNames.includes(metadata.name);
}

interface SupportingAuthority {
  readonly read: AuthorizationRule;
  readonly mutationAllowed: boolean;
}

/** Resolve both canonical supporting endpoints through the same gate for
 * reporting and editor admission. Concrete member reads remain record rules. */
export function supportingAuthority(
  binding: OwnerCollectionWriteBinding,
  readRuleFor: (key: string) => AuthorizationRule,
  available: (key: string) => boolean,
  restrictedNames: readonly string[],
): readonly SupportingAuthority[] {
  return [binding.source, binding.target].map((metadata) => ({
    read: available(metadata.key) ? readRuleFor(metadata.key) : denyAll,
    mutationAllowed: supportingMutationAllowed(metadata, available, restrictedNames),
  }));
}

type Mode = 'initial' | 'edit';
type OwnerCollectionMasterRules = Readonly<Record<'read' | 'create' | 'update', AuthorizationRule>>;

/** Read scope is the intersection of the master and supporting-record
 * policies, not a row count. The supporting concrete reads remain in the
 * existing related-reader/transaction writer; they cannot be evaluated
 * without the actual membership. */
function intersectionScope(rules: readonly AuthorizationRule[]): EntityOperationScope {
  if (rules.some((rule) => rule.scope === 'none')) return 'none';
  return rules.every((rule) => rule.scope === 'full') ? 'full' : 'scoped';
}

/** These are the restrictions of the actual related-record Read rules, not
 * a standalone mutation grant. A Full master does not imply a Full path. */
function supportingReadRestrictions(
  supporting: readonly SupportingAuthority[],
): PermissionExplanation[] {
  if (supporting.some(({ read }) => read.scope === 'none'))
    return [{ code: 'ownerCollectionSupportingReadDenied' }];
  if (supporting.some(({ read }) => read.scope === 'scoped'))
    return [{ code: 'ownerCollectionSupportingReadScoped' }];
  return [];
}

/** Intrinsic owner-mediated admission. No standalone supporting-record grant
 * is created. Existing master Read and Update must both authorize the record.
 * The related reader checks complete membership and Save verifies every touched record. */
export function ownerCollectionRule(
  mode: Mode,
  master: OwnerCollectionMasterRules,
  supporting: readonly SupportingAuthority[],
): AuthorizationRule {
  const write = mode === 'initial' ? master.create : master.update;
  const reasons: PermissionExplanation[] = [
    {
      code:
        mode === 'initial' ? ('ownerCollectionInitial' as const) : ('ownerCollectionEdit' as const),
    },
    ...write.explanations.filter(
      (reason) =>
        reason.code !== 'full' && !reason.field && !isPermissionExplanationNote(reason.code),
    ),
    ...(mode === 'edit' && master.read.scope !== 'full'
      ? [
          {
            code:
              master.read.scope === 'none'
                ? 'ownerCollectionMasterReadDenied'
                : 'ownerCollectionMasterReadScoped',
          } as const,
        ]
      : []),
    ...supportingReadRestrictions(supporting),
  ];
  const mutationDenied = supporting.some((item) => !item.mutationAllowed);
  const listDenied = supporting.some((item) => !item.read.allows());
  const initialAllowed = mode === 'initial' && write.allows();
  if (mutationDenied || listDenied || (mode === 'initial' && !initialAllowed)) {
    if (mutationDenied) reasons.push({ code: 'ownerCollectionSupportingDenied' });
    if (listDenied) reasons.push({ code: 'ownerCollectionSupportingListDenied' });
    return makeRule('none', () => false, false, reasons);
  }
  // Admission alone never establishes permission to read an individual
  // member. A restricted supporting Read makes an otherwise Full path scoped.
  const masterScope = mode === 'edit' ? intersectionScope([write, master.read]) : write.scope;
  if (masterScope !== 'none') {
    reasons.push({ code: 'sharedValueIndependent' });
    if (!reasons.some((reason) => reason.code === 'proposedStateChecked'))
      reasons.push({ code: 'proposedStateChecked' });
  }
  const scope =
    masterScope === 'full' && supporting.some((item) => item.read.scope !== 'full')
      ? 'scoped'
      : masterScope;
  return makeRule(
    scope,
    (record) => mode === 'edit' && master.read.allows(record) && write.allows(record),
    initialAllowed,
    reasons,
  );
}

function describeRead(
  master: AuthorizationRule,
  supporting: readonly SupportingAuthority[],
): OwnerCollectionPermissionDecision {
  const scope = intersectionScope([master, ...supporting.map((item) => item.read)]);
  return Object.freeze({
    scope,
    explanations: Object.freeze([
      Object.freeze({ code: 'ownerCollectionRead' as const }),
      ...master.explanations.filter(({ code }) => code !== 'full'),
      ...supportingReadRestrictions(supporting).map((reason) => Object.freeze(reason)),
    ]),
  });
}

function describe(rule: AuthorizationRule): OwnerCollectionPermissionDecision {
  return Object.freeze({ scope: rule.scope, explanations: rule.explanations });
}

/** A data-only projection of the same admission conditions. Each access path
 * carries its actual binding; the target's direct CRUD scopes stay separate. */
export function describeOwnerCollection(
  path: OwnerCollectionPath,
  master: OwnerCollectionMasterRules,
  supporting: readonly SupportingAuthority[],
): OwnerCollectionPermission {
  const { collectionKey, binding } = path;
  return Object.freeze({
    collectionKey,
    sourceEntityKey: binding.source.key,
    targetEntityKey: binding.target.key,
    resolveOrCreate: !!binding.policy.resolveOrCreate,
    read: describeRead(master.read, supporting),
    initial: describe(ownerCollectionRule('initial', master, supporting)),
    edit: describe(ownerCollectionRule('edit', master, supporting)),
  });
}
