import type { IEvalEnvironment } from './eval-environment.js';
import { describeBuiltinFieldValue } from './builtin-field-description.js';
import { lookupStructuralMember } from '../values/structural-lookup.js';
import { identityPathOf } from '../values/identity-location.js';
import type { ExpressionResolutionPolicy } from './resolution-types.js';
import { resolveExpressionVariable, resolveExpressionVariableAsync } from './resolver.js';

/** Built-in record Field semantics reuse the CTX Field interpreter.
 * The neutral resolver owns navigation, never structural Field recognition.
 */
const RECORD_POLICY: ExpressionResolutionPolicy = {
  lookupMember: lookupStructuralMember,
  describeValue: describeBuiltinFieldValue,
};

/** Stateless, CTX-independent record resolution with the single shared traversal. */
export const recordEvalEnvironment: IEvalEnvironment = {
  resolveVariable: (variable, root, scope, options) =>
    resolveExpressionVariable(variable, root, scope, options, RECORD_POLICY),
  resolveVariableAsync: (variable, root, scope, options) =>
    resolveExpressionVariableAsync(variable, root, scope, options, RECORD_POLICY),
  describeValue: describeBuiltinFieldValue,
  diagnosticPathOf: identityPathOf,
};
