import { SysBOPrincipalType, SysBOUserRole } from '../../domain/entities.js';
import type {
  PermissionExplanation,
  PermissionFieldCondition,
} from '../../policies/authorization.js';
import type {
  EntryFieldRestriction,
  EntryPolicyMode,
  EntryPolicyRecord,
  EntryPolicySubject,
} from '../../policies/entry-field-policy.js';

export const panoptesProjectCompanyRoles = {
  contractorCompanyId: 'Contractor',
  customerCompanyId: 'EndCustomer',
  assignedToCompanyId: 'GuardSupplier',
} as const;

export function isPanoptesEndCustomer(record: EntryPolicyRecord): boolean {
  return (
    record.principalType === SysBOPrincipalType.Company && record.companyRole === 'EndCustomer'
  );
}

export function panoptesCompanyHasProjects(
  id: unknown,
  projects: Iterable<EntryPolicyRecord>,
): boolean {
  if (typeof id !== 'string' || !id) return false;
  for (const project of projects) {
    if (Object.keys(panoptesProjectCompanyRoles).some((field) => project[field] === id))
      return true;
  }
  return false;
}

export const panoptesSpecialPermissionRoles: readonly string[] = Object.freeze([
  SysBOUserRole.Superuser,
  SysBOUserRole.User,
]);

/** Delegation is narrower than the general Principal metadata (no System records). */
export const panoptesDelegatedPrincipalTypes: readonly SysBOPrincipalType[] = Object.freeze([
  SysBOPrincipalType.Person,
  SysBOPrincipalType.Company,
  SysBOPrincipalType.Group,
]);

const companyParent = Object.freeze([SysBOPrincipalType.Company]);
const organizationParents = Object.freeze([SysBOPrincipalType.Company, SysBOPrincipalType.Group]);
const noParents: readonly SysBOPrincipalType[] = Object.freeze([]);

const parentTypesByChild = [
  { types: [SysBOPrincipalType.Company], parents: companyParent },
  { types: [SysBOPrincipalType.Person, SysBOPrincipalType.Group], parents: organizationParents },
] as const;

/** One hierarchy rule for committed scope, proposed writes and Entry presentation. */
export function panoptesDelegatedParentTypes(type: unknown): readonly SysBOPrincipalType[] {
  return (
    parentTypesByChild.find(({ types }) => types.some((value) => value === type))?.parents ??
    noParents
  );
}

const referenceFields: Readonly<Record<string, string>> = {
  'sys-users.principalId': 'principalType',
  'sys-principals.parentId': 'principalType',
  'sys-principals.userId': 'role',
};

export function panoptesReferenceProjectionField(
  entityKey: string,
  field: string,
): string | undefined {
  return referenceFields[`${entityKey}.${field}`];
}

export function isPanoptesDelegatedIdentityEntity(entityKey: string): boolean {
  return entityKey === 'sys-users' || entityKey === 'sys-principals';
}

type IdentityFieldCase = Readonly<{
  field: string;
  restriction: EntryFieldRestriction;
  condition?: PermissionFieldCondition;
  enumKey?: string;
}>;

const locked = Object.freeze({ editable: false });
const otherOrdinaryUser: PermissionFieldCondition = { kind: 'delegatedUser', matches: true };
const ownOrElevatedUser: PermissionFieldCondition = { kind: 'delegatedUser', matches: false };
const person: PermissionFieldCondition = {
  kind: 'principalType',
  values: [SysBOPrincipalType.Person],
  matches: true,
};
const nonPerson: PermissionFieldCondition = { ...person, matches: false };
const reference = (entityKey: string, field: string, values: readonly string[]) => ({
  field: panoptesReferenceProjectionField(entityKey, field)!,
  values,
});
const origin: IdentityFieldCase = { field: 'platformId', restriction: locked };

/** A small, named set of actual Field cases. Each selected restriction also
 * supplies its reportable facts; a report never evaluates a fictitious record. */
function buildIdentityFieldCases(
  entityKey: string,
  mode: 'create' | 'edit',
): readonly IdentityFieldCase[] {
  if (entityKey === 'sys-users')
    return [
      origin,
      {
        field: 'role',
        restriction:
          mode === 'create'
            ? { ...locked, required: true, allowedValues: [SysBOUserRole.User] }
            : locked,
        enumKey: 'SysBOUserRole',
      },
      ...(mode === 'create'
        ? [{ field: 'principalId', restriction: { ...locked, required: false } }]
        : [
            {
              field: 'principalId',
              restriction: {
                editable: true,
                required: true,
                reference: reference(entityKey, 'principalId', [SysBOPrincipalType.Person]),
              },
              condition: otherOrdinaryUser,
              enumKey: 'SysBOPrincipalType',
            },
            { field: 'principalId', restriction: locked, condition: ownOrElevatedUser },
          ]),
    ];
  return [
    origin,
    { field: 'rootId', restriction: locked },
    {
      field: 'principalType',
      restriction: {
        required: true,
        allowedValues: panoptesDelegatedPrincipalTypes,
        ...(mode === 'edit' ? locked : {}),
      },
      enumKey: 'SysBOPrincipalType',
    },
    {
      field: 'parentId',
      restriction: { editable: false, required: false, readOnlyValue: null },
      condition: {
        kind: 'principalType',
        values: [SysBOPrincipalType.Company],
        matches: true,
        companyRole: { values: ['EndCustomer'], matches: true },
      },
    },
    ...parentTypesByChild.map(({ types, parents }) => ({
      field: 'parentId',
      restriction: { required: true, reference: reference(entityKey, 'parentId', parents) },
      condition: {
        kind: 'principalType' as const,
        values: types,
        matches: true,
        ...(types[0] === SysBOPrincipalType.Company
          ? { companyRole: { values: ['EndCustomer'], matches: false } }
          : {}),
      },
      enumKey: 'SysBOPrincipalType',
    })),
    // Unknown source types have no eligible parent. Not a grant to those types.
    {
      field: 'parentId',
      restriction: { required: true, reference: reference(entityKey, 'parentId', noParents) },
      condition: {
        kind: 'principalType',
        values: panoptesDelegatedPrincipalTypes,
        matches: false,
      },
      enumKey: 'SysBOPrincipalType',
    },
    {
      field: 'userId',
      restriction: {
        editable: true,
        reference: reference(entityKey, 'userId', [SysBOUserRole.User]),
      },
      condition: person,
      enumKey: 'SysBOUserRole',
    },
    {
      field: 'userId',
      restriction: {
        editable: false,
        reference: reference(entityKey, 'userId', [SysBOUserRole.User]),
      },
      condition: nonPerson,
      enumKey: 'SysBOUserRole',
    },
  ];
}

function freezeIdentityFieldCases(
  cases: readonly IdentityFieldCase[],
): readonly IdentityFieldCase[] {
  return Object.freeze(
    cases.map(({ restriction, condition, ...rule }) =>
      Object.freeze({
        ...rule,
        restriction: Object.freeze({
          ...restriction,
          ...(restriction.allowedValues
            ? { allowedValues: Object.freeze([...restriction.allowedValues]) }
            : {}),
          ...(restriction.reference
            ? {
                reference: Object.freeze({
                  ...restriction.reference,
                  values: Object.freeze([...restriction.reference.values]),
                }),
              }
            : {}),
        }),
        ...(condition
          ? {
              condition: Object.freeze({
                ...condition,
                ...(condition.kind === 'principalType'
                  ? {
                      values: Object.freeze([...condition.values]),
                      ...(condition.companyRole
                        ? {
                            companyRole: Object.freeze({
                              ...condition.companyRole,
                              values: Object.freeze([...condition.companyRole.values]),
                            }),
                          }
                        : {}),
                    }
                  : {}),
              }),
            }
          : {}),
      }),
    ),
  );
}

const identityCases = new Map(
  ['sys-users', 'sys-principals'].map((key) => [
    key,
    {
      create: freezeIdentityFieldCases(buildIdentityFieldCases(key, 'create')),
      edit: freezeIdentityFieldCases(buildIdentityFieldCases(key, 'edit')),
    },
  ]),
);

function identityFieldCases(
  subject: Pick<EntryPolicySubject, 'role'>,
  entityKey: string,
  mode: EntryPolicyMode,
): readonly IdentityFieldCase[] {
  if (subject.role !== SysBOUserRole.Superuser || mode === 'view') return [];
  return identityCases.get(entityKey)?.[mode] ?? [];
}

function matches(
  condition: PermissionFieldCondition | undefined,
  subject: Pick<EntryPolicySubject, 'userId'>,
  record: EntryPolicyRecord,
): boolean {
  if (!condition) return true;
  const matched =
    condition.kind === 'delegatedUser'
      ? record.id !== subject.userId && record.role === SysBOUserRole.User
      : condition.values.some((value) => value === record.principalType);
  return (
    matched === condition.matches &&
    (condition.kind !== 'principalType' ||
      !condition.companyRole ||
      condition.companyRole.values.some((value) => value === record.companyRole) ===
        condition.companyRole.matches)
  );
}

/** Scenario-local Field restrictions shared by API and Entry presentation. */
export function panoptesIdentityFieldRestriction(
  subject: Pick<EntryPolicySubject, 'role' | 'userId' | 'independentEndCustomerCreate'>,
  entityKey: string,
  field: string,
  mode: EntryPolicyMode,
  record: EntryPolicyRecord,
): EntryFieldRestriction | undefined {
  if (entityKey === 'sys-principals' && mode !== 'view') {
    if (field === 'companyRole' && record.companyRoleLocked === true) return locked;
    if (field === 'parentId' && isPanoptesEndCustomer(record))
      return { editable: false, required: false, readOnlyValue: null };
    if (
      field === 'companyRole' &&
      subject.role === SysBOUserRole.Superuser &&
      !subject.independentEndCustomerCreate &&
      (mode === 'create' || record.companyRole !== 'EndCustomer')
    )
      return { allowedValues: ['Contractor', 'GuardSupplier', 'GuardSupplierAffiliate'] };
  }
  return identityFieldCases(subject, entityKey, mode).find(
    (rule) => rule.field === field && matches(rule.condition, subject, record),
  )?.restriction;
}

/** Public semantic facts are projected from the same cases and values as the
 * actual restrictions. Conditions describe future record-dependent checks. */
export function panoptesIdentityFieldExplanations(
  subject: Pick<EntryPolicySubject, 'role'>,
  entityKey: string,
  mode: EntryPolicyMode,
): readonly PermissionExplanation[] {
  const result: PermissionExplanation[] = [];
  const cases = identityFieldCases(subject, entityKey, mode);
  const reportedRequiredness = new Set<string>();
  for (const { field, restriction, condition, enumKey } of cases) {
    // Declarative lock-value transitions describe business field behavior.
    if (restriction.readOnlyValue !== undefined) continue;
    const location = { entityKey, fieldKey: field, ...(condition ? { condition } : {}) };
    if (restriction.editable === false) result.push({ code: 'fieldLocked', field: location });
    if (restriction.required !== undefined) {
      const uniform = cases.every(
        (candidate) =>
          candidate.field !== field || candidate.restriction.required === restriction.required,
      );
      if (!uniform || !reportedRequiredness.has(field)) {
        result.push({
          code: restriction.required ? 'fieldRequired' : 'fieldOptional',
          field: uniform ? { entityKey, fieldKey: field } : location,
        });
        if (uniform) reportedRequiredness.add(field);
      }
    }
    if (restriction.allowedValues !== undefined)
      result.push({
        code: 'fieldAllowedValues',
        field: location,
        allowedValues: restriction.allowedValues,
        enumKey: enumKey!,
      });
    // Locked Reference values cannot be selected. Retained values are still
    // validated by the authoritative final-state/reference checks.
    if (restriction.reference && restriction.editable !== false)
      result.push({
        code: 'fieldReferenceValues',
        field: location,
        allowedValues: restriction.reference.values,
        enumKey: enumKey!,
      });
  }
  return result;
}
