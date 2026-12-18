import type {
  EntityOperationScope,
  PermissionExplanations,
  SysBOEntity,
} from '@manatos/shared/modern';

// Internal construction boundary for intrinsic rule definitions only. Consumers
// select named rules, never supply independent predicates and descriptions.
const ruleIdentity = Symbol('AuthorizationRule');

/** A policy's scope, explanation and executable decision are one value. Collection
 * admission is distinct from record authority (an empty List may be allowed). */
export interface AuthorizationRule {
  readonly [ruleIdentity]: true;
  readonly scope: EntityOperationScope;
  readonly explanations: PermissionExplanations;
  allows(record?: SysBOEntity): boolean;
}

export function freezeExplanations(explanations: PermissionExplanations): PermissionExplanations {
  return Object.freeze(
    explanations.map((reason) =>
      Object.freeze({
        ...reason,
        ...(reason.alternativePath
          ? { alternativePath: Object.freeze([...reason.alternativePath]) }
          : {}),
        ...(reason.allowedValues
          ? { allowedValues: Object.freeze([...reason.allowedValues]) }
          : {}),
        ...(reason.field
          ? {
              field: Object.freeze({
                ...reason.field,
                ...(reason.field.condition
                  ? {
                      condition: Object.freeze({
                        ...reason.field.condition,
                        ...(reason.field.condition.kind === 'principalType'
                          ? { values: Object.freeze([...reason.field.condition.values]) }
                          : {}),
                      }),
                    }
                  : {}),
              }),
            }
          : {}),
      }),
    ),
  );
}

export function makeRule(
  scope: EntityOperationScope,
  predicate: (record: SysBOEntity) => boolean,
  admitCollection: boolean,
  explanations: PermissionExplanations,
): AuthorizationRule {
  return Object.freeze({
    [ruleIdentity]: true as const,
    scope,
    explanations: freezeExplanations(explanations),
    allows: (record?: SysBOEntity) => (record ? predicate(record) : admitCollection),
  });
}

export function scopedRule(
  predicate: (record: SysBOEntity) => boolean,
  admitCollection: boolean,
  explanations: PermissionExplanations,
): AuthorizationRule {
  return makeRule('scoped', predicate, admitCollection, explanations);
}

/** The report retains the same OR branches as the executable composition. */
export function alternativeExplanations(
  ...branches: readonly PermissionExplanations[]
): PermissionExplanations {
  if (branches.length <= 1) return branches[0] ?? [];
  return branches.flatMap((facts, branch) =>
    facts.map((fact) => ({
      ...fact,
      alternativePath: [branch, ...(fact.alternativePath ?? [])],
    })),
  );
}
