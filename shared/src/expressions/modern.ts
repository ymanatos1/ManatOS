/** Same expression services, with NO implicit historical evaluator facade. */
export * from './types.js';
export * from './diagnostics.js';
export * from './tokenizer.js';
export * from './parser.js';
export * from './variable-analysis.js';
export * from './resolver.js';
export * from './eval-environment.js';
export * from './operand-preparation.js';
export * from './record-eval-environment.js';
// Expose the one strict evaluator core; missing owner is always an error.
export {
  evaluateExpression as evaluateExpressionScoped,
  evaluateCompiledExpression as evaluateCompiledExpressionScoped,
  evaluateExpressionAsync as evaluateExpressionAsyncScoped,
  evaluateCompiledExpressionAsync as evaluateCompiledExpressionAsyncScoped,
} from './evaluator-core.js';
export * from './functions/registry.js';

export * from './calculated-field.js';

export * from './record-projection.js';
