import { ExpressionEvaluationError } from './diagnostics.js';
import type {
  OperandExecutionPolicy,
  OperandPreparationRequest,
  OperandPreparationResult,
} from './operand-preparation.js';

/**
 * Validate an environment's preparation instructions without executing an
 * operator or materializing any replacement values. The core calls this only
 * when an environment supplied a preparation result; the absent-hook and null
 * paths remain allocation-free and preserve all original operand identities.
 *
 * `request.operands` is a list of INDEPENDENT operands. A replacement value may
 * itself be an array: `values: [[1, 2]]` replaces ONE array-valued operand,
 * whereas `values: [1, 2]` replaces TWO operands. Never infer cardinality from
 * a value's structure, flatten arrays, or overwrite the original operands.
 *
 * The validation result is the ORIGINAL object (or null), so no normalization
 * object, copied array, or metadata cache is introduced. Actual operand choice
 * and operation execution remain owned by the integrated evaluator.
 */
export function validateOperandPreparationResult(
  request: OperandPreparationRequest,
  result: OperandPreparationResult,
): OperandPreparationResult {
  if (result === null) return null;
  if (!result || typeof result !== 'object') {
    throw new ExpressionEvaluationError('Invalid operand preparation result.');
  }

  // An operator name alone does not authorize semantic conversion. The CORE
  // selects an intent only after deciding the actual execution strategy.
  // Even replacement-only results must obey it; otherwise an environment
  // could accidentally change the runtime type observed by a future typeOf.
  // For IN, the core sends each reached candidate as a normal '===' pair.
  // This checks *authorization*, not whether normalization is semantically
  // correct: the environment remains responsible for that interpretation.
  const operation = request.operation;
  if (
    request.intent?.kind !== 'equality' ||
    request.operands.length !== 2 ||
    (operation !== '==' && operation !== '!=' && operation !== '===' && operation !== '!==')
  ) {
    throw new ExpressionEvaluationError(
      'Operand preparation requires an authorized two-operand equality operation.',
    );
  }

  let policy: OperandExecutionPolicy | undefined;
  switch (result.kind) {
    case 'policy':
      policy = result.policy;
      break;
    case 'values': {
      const replacements = result.values;
      if (!Array.isArray(replacements) || replacements.length !== request.operands.length) {
        throw new ExpressionEvaluationError(
          'Prepared operand count does not match evaluated operand count.',
        );
      }
      // A sparse replacement list is NOT a list with explicit `undefined`
      // operands. Validate presence without reading candidate getters or values.
      for (let index = 0; index < replacements.length; index += 1) {
        if (!Object.hasOwn(replacements, index)) {
          throw new ExpressionEvaluationError(
            'Prepared operand values must have a present entry for every operand.',
          );
        }
      }
      policy = result.policy;
      break;
    }
    default:
      throw new ExpressionEvaluationError('Unknown operand preparation result kind.');
  }

  if (policy !== undefined) {
    if (!policy || policy.kind !== 'equality' || policy.mode !== 'strict') {
      throw new ExpressionEvaluationError('Unknown operand execution policy.');
    }
  } else if (result.kind === 'policy') {
    throw new ExpressionEvaluationError('Missing operand execution policy.');
  }

  return result;
}
