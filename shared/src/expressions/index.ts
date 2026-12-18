export * from './types.js';
export * from './diagnostics.js';
export * from './tokenizer.js';
export * from './parser.js';
export * from './variable-analysis.js';
export * from './resolver.js';
export * from './eval-environment.js';
export * from './operand-preparation.js';
export * from './record-eval-environment.js';
export * from './evaluator.js';
/** Strict evaluator APIs for CTX2/request/record owners; no legacy implicit fallback. */
export {
  evaluateExpression as evaluateExpressionScoped,
  evaluateCompiledExpression as evaluateCompiledExpressionScoped,
  evaluateExpressionAsync as evaluateExpressionAsyncScoped,
  evaluateCompiledExpressionAsync as evaluateCompiledExpressionAsyncScoped,
} from './evaluator-core.js';
export * from './functions/registry.js';

export * from './calculated-field.js';

export * from './record-projection.js';
