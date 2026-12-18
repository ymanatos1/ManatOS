import { implicitCtxEvalEnvironment } from '../context/ctx-eval-environment.js';
import {
  evaluateExpression as evaluateExpressionCore,
  evaluateCompiledExpression as evaluateCompiledExpressionCore,
  evaluateExpressionAsync as evaluateExpressionAsyncCore,
  evaluateCompiledExpressionAsync as evaluateCompiledExpressionAsyncCore,
} from './evaluator-core.js';
import type {
  CompiledExpression,
  ExplicitExpressionEvaluationOptions,
  ExpressionEvaluationCaller,
  ExpressionEvaluationOptions,
  ExpressionExecutionContext,
} from './types.js';

/**
 * Compatibility entry points for frozen EJS0 and legacy differential oracles.
 * This is the ONLY place where a missing owner still selects historical CTX
 * path/Field semantics. A caller with an explicit environment is passed through
 * unchanged, including diagnostics, async capability and evaluation options.
 * Modern first-party owners use the separate, environment-required core.
 */
function legacyOptions(options: ExpressionEvaluationOptions): ExplicitExpressionEvaluationOptions {
  if (options.environment) return options as ExplicitExpressionEvaluationOptions;
  return { ...options, environment: implicitCtxEvalEnvironment };
}

export function evaluateCompiledExpression(
  compiled: CompiledExpression,
  root: unknown,
  scope: unknown,
  caller: ExpressionEvaluationCaller,
  options: ExpressionEvaluationOptions = {},
): unknown {
  return evaluateCompiledExpressionCore(compiled, root, scope, caller, legacyOptions(options));
}

export function evaluateExpression(
  expression: string,
  root: unknown,
  scope: unknown,
  caller: ExpressionEvaluationCaller,
  options: ExpressionEvaluationOptions = {},
): unknown {
  return evaluateExpressionCore(expression, root, scope, caller, legacyOptions(options));
}

export async function evaluateCompiledExpressionAsync(
  compiled: CompiledExpression,
  execution: ExpressionExecutionContext,
  caller: ExpressionEvaluationCaller,
  options: ExpressionEvaluationOptions = {},
): Promise<unknown> {
  return evaluateCompiledExpressionAsyncCore(compiled, execution, caller, legacyOptions(options));
}

export async function evaluateExpressionAsync(
  expression: string,
  execution: ExpressionExecutionContext,
  caller: ExpressionEvaluationCaller,
  options: ExpressionEvaluationOptions = {},
): Promise<unknown> {
  return evaluateExpressionAsyncCore(expression, execution, caller, legacyOptions(options));
}
