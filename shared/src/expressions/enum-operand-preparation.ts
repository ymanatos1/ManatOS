import type {
  EvaluatedSemanticOperand,
  OperandPreparationRequest,
  OperandPreparationResult,
} from './operand-preparation.js';

/** One lazily visited catalogue entry. Defer reading its name until its code
 * matches, so unrelated registered metadata is never evaluated eagerly. */
export interface EnumCatalogueEntry {
  readonly value: unknown;
  readonly name: () => unknown;
}

/** CTX2 and transitional legacy CTX supply ONLY their native metadata access.
 * Pair matching, normalization and operator policy are shared here exactly once.
 * A missing catalogue is not permission to apply JS loose equality. */
export interface EnumOperandMetadata {
  enumTypeOf(operand: EvaluatedSemanticOperand, cache?: Map<unknown, unknown>): string | undefined;
  enumValues(type: string): Iterable<EnumCatalogueEntry> | null;
}

const STRICT_EQUALITY = Object.freeze({ kind: 'equality', mode: 'strict' } as const);
const STRICT_POLICY = Object.freeze({ kind: 'policy', policy: STRICT_EQUALITY } as const);

/**
 * Prepare exactly the two operands the core ALREADY reached; never execute an
 * operator or guess Type from an untyped JS value. IN visits one candidate at
 * a time through the SAME comparison operation, with an evaluation-local cache.
 * Duplicate Enum registrations are handled pairwise: no name-to-one-code map.
 */
export function prepareEnumEqualityOperands(
  request: OperandPreparationRequest,
  metadata: EnumOperandMetadata,
): OperandPreparationResult {
  if (
    request.intent?.kind !== 'equality' ||
    request.operands.length !== 2 ||
    (request.operation !== '==' &&
      request.operation !== '!=' &&
      request.operation !== '===' &&
      request.operation !== '!==')
  )
    return null;

  const left = request.operands[0]!;
  const right = request.operands[1]!;
  const leftType = metadata.enumTypeOf(left, request.operationCache);
  // Preserve existing left-declared-Type precedence; don't query right Type
  // once the left operand already establishes the semantic comparison Type.
  const rightType = leftType ? undefined : metadata.enumTypeOf(right, request.operationCache);
  const type = leftType ?? rightType;
  if (!type) return null;

  const typed = leftType ? left.value : right.value;
  const other = leftType ? right.value : left.value;
  const strictlyExecuted = request.operation === '===' || request.operation === '!==';

  // Declared Enums disable loose JS coercion, including null/undefined,
  // booleans, objects, dates and numeric-looking strings.
  if (
    (typeof typed !== 'string' && typeof typed !== 'number') ||
    (typeof other !== 'string' && typeof other !== 'number')
  ) {
    return strictlyExecuted ? null : STRICT_POLICY;
  }

  if (typeof typed === typeof other) {
    if (typeof typed !== 'string') return strictlyExecuted ? null : STRICT_POLICY;
    if (left.value === right.value) return null;
    return {
      kind: 'values',
      values: [(left.value as string).toLowerCase(), (right.value as string).toLowerCase()],
      policy: STRICT_EQUALITY,
    };
  }

  // Name/code matching uses the LIVE registered catalogue and stops at the
  // first matching PAIR. A name may have multiple registered numeric codes.
  const name = typeof typed === 'string' ? typed : (other as string);
  const code = typeof typed === 'number' ? typed : (other as number);
  const folded = name.toLowerCase();
  const entries = metadata.enumValues(type);
  if (entries) {
    for (const entry of entries) {
      if (entry.value !== code) continue;
      const registeredName = entry.name();
      if (typeof registeredName !== 'string' || registeredName.toLowerCase() !== folded) continue;
      return { kind: 'values', values: [code, code], policy: STRICT_EQUALITY };
    }
  }
  return strictlyExecuted ? null : STRICT_POLICY;
}
