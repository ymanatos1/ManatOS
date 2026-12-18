import { identityPathOf } from '../values/identity-location.js';
import { ExpressionEvaluationError } from './diagnostics.js';
import { compileExpression } from './parser.js';
import type { EvalValueDescription } from './eval-environment.js';
import type { CompiledExpression, ExpressionDiagnosticSink } from './types.js';

type CalculatedDescription = Extract<EvalValueDescription, { kind: 'calculated' }>;

/**
 * A calculated Field either already has a result (memoized or live recursion
 * anchor) or needs its expression executed by the calling sync/async AST driver.
 * The original Field object, NEVER this frame or a freshly created description,
 * is the identity throughout one outer expression evaluation.
 */
export type CalculatedStep =
  | { readonly kind: 'value'; readonly value: unknown }
  | {
      readonly kind: 'evaluate';
      readonly identity: object;
      readonly compiled: CompiledExpression;
      readonly scope: unknown;
      readonly evaluationChain: readonly string[];
    };

type ExecutableStep = Extract<CalculatedStep, { kind: 'evaluate' }>;

/**
 * The single per-evaluation lifecycle for calculated Fields, shared by both AST
 * drivers. It owns *only* memoization, active recursion, lazy compilation,
 * diagnostic-chain attribution and cleanup; it never executes an AST itself.
 *
 * A CTX propagation cycle is different: its immutable full canonical originPath
 * is managed by UI reactivity and stops propagation BEFORE revisiting the
 * originally changed variable. Do not replace that rule with this guard, a
 * fixed-point loop, or an arbitrary iteration cap.
 *
 * Maps are local to one evaluateCompiledExpression[Async] invocation. Cached
 * values can legitimately be `undefined`, so `has` (not `get !== undefined`)
 * determines whether a Field was already evaluated. Concurrent requests and
 * independent calls must never share these maps.
 */
export class CalculatedExecution {
  private readonly memo = new Map<object, unknown>();
  private readonly active = new Set<object>();

  constructor(
    private readonly root: unknown,
    private readonly diagnosticSink: ExpressionDiagnosticSink | undefined,
    private readonly diagnosticPathOf: (
      root: unknown,
      target: unknown,
    ) => string | null = identityPathOf,
  ) {}

  begin(
    description: CalculatedDescription,
    currentScope: unknown,
    evaluationChain: readonly string[],
  ): CalculatedStep {
    const { identity, expression, scope, fallback } = description;
    if (this.memo.has(identity)) return { kind: 'value', value: this.memo.get(identity) };

    // Re-entry is anchored to this SAME Field. Read the materialized value NOW,
    // not when the description was constructed; it may have changed meanwhile.
    if (this.active.has(identity)) return { kind: 'value', value: fallback() };

    const fieldPath = this.diagnosticPathOf(this.root, identity) ?? `<calculated:${expression}>`;
    this.active.add(identity);
    try {
      // Parser caching is already process-global and keyed by source/registry.
      // Never create an additional cache in the evaluation lifecycle.
      const compiled = compileExpression(expression, {
        ...(this.diagnosticSink ? { diagnosticSink: this.diagnosticSink } : {}),
      });
      const nextChain =
        evaluationChain[evaluationChain.length - 1] === fieldPath
          ? evaluationChain
          : [...evaluationChain, fieldPath];
      return {
        kind: 'evaluate',
        identity,
        compiled,
        scope: scope ?? currentScope,
        evaluationChain: nextChain,
      };
    } catch (error) {
      // Parsing can fail before the AST driver has a frame to release.
      this.active.delete(identity);
      throw error;
    }
  }

  succeed(step: ExecutableStep, value: unknown): void {
    this.memo.set(step.identity, value);
  }

  /** Preserve the original inner error's expression/path and existing chain. */
  fail(step: ExecutableStep, error: unknown): never {
    if (error instanceof ExpressionEvaluationError && !error.evaluationChain) {
      throw new ExpressionEvaluationError(
        error.message,
        error.expression ?? step.compiled.source,
        error.variablePath,
        step.evaluationChain,
      );
    }
    throw error;
  }

  /** Always called in finally, including rejected async calculations. */
  release(step: ExecutableStep): void {
    this.active.delete(step.identity);
  }
}
