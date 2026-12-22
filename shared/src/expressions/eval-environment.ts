import type {
  AsyncExpressionPathResolutionOptions,
  ExpressionPathResolutionOptions,
  ResolvedExpressionVariable,
} from './resolution-types.js';
import type { ExpressionRelatedFieldResolver, ExpressionVariableNode } from './types.js';
import type { MemberLookup } from '../values/structural-lookup.js';
import type { OperandPreparationRequest, OperandPreparationResult } from './operand-preparation.js';

/**
 * Semantic description of a resolved value, supplied by its environment.
 * The evaluator owns execution; descriptions contain no caches or evaluation
 * side effects. Live readers defer materialized-value access until necessary.
 *
 * `scope` is the container owning the calculated Field, not the Field itself.
 * The evaluator may use its current lexical scope when that owner is absent.
 */
export type EvalValueDescription =
  | { readonly kind: 'ordinary'; readonly value: unknown }
  | { readonly kind: 'stored'; readonly readValue: () => unknown }
  | {
      readonly kind: 'calculated';
      /** Stable original Field identity for memoization and recursion detection. */
      readonly identity: object;
      readonly expression: string;
      readonly scope: unknown;
      /** Explicitly distinguishes absent value from an own undefined value. */
      readonly hasMaterializedValue: boolean;
      /** Live fallback for re-entry of THIS calculated Field only. */
      readonly fallback: () => unknown;
    };

/**
 * Optional per-evaluation read validation, used by environments whose
 * nodes and addresses have independent lifetime/identity (CTX2). Read facts
 * belong to one evaluation, not to an AST, an environment singleton, or CTX.
 * A stale result throws rather than silently rebinding to a replacement node.
 * Implementations may additionally observe context alias/selector decisions:
 * those are not ordinary structural member lookups, and an initially absent
 * selection can change while an asynchronous expression is suspended.
 * Read validation compares the final observed state; it does not promise to
 * detect a change that is undone before completion (ABA).
 */
export interface EvaluationReadGuard {
  recordMember(container: unknown, key: string | number, lookup: MemberLookup): void;
  /** First structural child, including a previously empty collection. */
  recordFirstChild?(container: unknown, first: unknown | null): void;
  /** An ordered structural enumeration, including empty collections. */
  recordChildren?(container: unknown, children: readonly unknown[]): void;
  /** A scalar value actually consumed through contextual navigation. */
  recordValue?(node: unknown, value: unknown): void;
  /** Optional environment-owned lookup selection (including an absent result).
   * `base` and `name` must identify the same lookup when validated later. */
  recordSelection?(base: unknown, name: string, selected: unknown): void;
  /** Structural function arguments read node identity, not their own value. */
  recordResolved(resolution: ResolvedExpressionVariable, structuralOnly?: boolean): void;
  validate(): void;
}

/** Minimal navigation used by contextual functions. No node cloning/conversion. */
export interface ContextNavigation {
  first(node: unknown): unknown | null;
  children(node: unknown): readonly unknown[];
  child(node: unknown, key: string | number): unknown | null;
  /** Keyed hierarchy ID lookup, distinct from named-collection ordinals. */
  keyedChild(node: unknown, id: string): unknown | null;
  value(node: unknown): unknown;
}

/**
 * Environment-dependent services used by the expression evaluator core.
 *
 * This contract grows only when an existing evaluator operation genuinely
 * needs another environment-specific service. Parsing, AST execution and
 * generic function dispatch currently remain responsibilities of the core.
 * Typed Enum preparation and contextual structural navigation are supplied
 * through optional hooks; the core still owns evaluation and dispatch.
 */
export interface IEvalEnvironment {
  resolveRelatedField?: ExpressionRelatedFieldResolver;
  /** Validate environment-specific root/scope ownership before executing ANY AST,
   * even a literal-only one. Optional for existing record and legacy adapters. */
  validateEvaluation?(root: unknown, scope: unknown): void;

  /** Fresh, evaluation-local structural read guard for async execution only.
   * Omission preserves ordinary-record and legacy CTX evaluation unchanged. */
  createEvaluationGuard?(root: unknown, scope: unknown): EvaluationReadGuard;

  /** Retain a real structural argument instead of its ordinary scalar value. */
  retainContextNode?(value: unknown): boolean;

  /** Optional native structural navigation for reached contextual functions. */
  createContextNavigation?(
    root: unknown,
    scope: unknown,
    guard?: EvaluationReadGuard,
  ): ContextNavigation;

  resolveVariable(
    variable: ExpressionVariableNode,
    root: unknown,
    scope: unknown,
    options: ExpressionPathResolutionOptions,
  ): ResolvedExpressionVariable;

  resolveVariableAsync(
    variable: ExpressionVariableNode,
    root: unknown,
    scope: unknown,
    options: AsyncExpressionPathResolutionOptions,
  ): Promise<ResolvedExpressionVariable>;

  /**
   * Optional environment-owned Field interpretation. Absence means ordinary
   * passthrough (not implicit structural Field detection). The existing core
   * consumes this contract in the current evaluator and neutral resolver.
   */
  describeValue?(value: unknown, owner: unknown): EvalValueDescription;

  /**
   * Optional, observational diagnostic identity path of a value inside `root`.
   * This is NOT lexical path evaluation and must not execute unrelated getters.
   * A detached/unreachable target returns null. Environments may format paths
   * differently without teaching the neutral evaluator their root semantics.
   *
   * Omission preserves the historical neutral `ctx.*` path for existing custom
   * environments (and ordinary records); a present method is invoked with its
   * environment instance as `this`. This method is never used to authorize or
   * resolve expression members or determine declared semantic types.
   */
  diagnosticPathOf?(root: unknown, target: unknown): string | null;

  /**
   * Optional, synchronous semantic preparation of already evaluated operands.
   * The core alone decides WHEN and WHY to request preparation. Each request
   * carries a mandatory core-authorized intent: recognizing `operation` does
   * NOT itself permit transforming values (e.g. type-inspecting operations
   * must receive original JS values and bypass the hook entirely).
   * Environments MAY normalize values or select a generic core execution policy
   * strictly within that intent. Only the core evaluates expressions and
   * executes operators. An absent hook has zero request/allocation cost.
   * Returning null preserves all original
   * operands (including array identity) without replacement allocations.
   *
   * No arity or evaluation-strategy assumption: the core invokes this only
   * for values actually reached (e.g. one comparison at a time inside IN).
   * Array-valued operands remain single operands unless the CORE operator
   * explicitly visits an element as a new operand; never flatten input arrays
   * or infer their elements' semantic provenance from array contents.
   * When invoked, `this` remains the active environment instance.
   */
  prepareOperands?(request: OperandPreparationRequest): OperandPreparationResult;
}
