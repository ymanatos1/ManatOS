/**
 * Environment-owned semantic preparation for operations executed by the core.
 *
 * These contracts describe ALREADY evaluated values, not AST nodes or deferred
 * expressions. The core alone decides evaluation order, short-circuiting,
 * iteration, which operands reach preparation, and how an operator executes.
 * Environments may normalize values or choose a CORE-SUPPORTED execution
 * discipline; they must never execute an operator or return its result.
 *
 * The contract deliberately does not prescribe an operand count. The same
 * preparation service can be invoked for a pair, a unary operation, or an
 * individual reached step of a future iterator. No current operator is forced
 * to evaluate a lazy operand merely to construct this request.
 */

/**
 * Provenance of the actually resolved member, not a type guessed from `value`.
 * A member may legitimately hold `undefined`; its provenance still exists.
 * Compound expressions carry no member provenance unless the evaluator can
 * establish it from the expression that WAS evaluated (not an inactive branch).
 * Additional provenance kinds can be added when a real environment needs one.
 */
export interface OperandMemberProvenance {
  readonly kind: 'member';
  readonly owner: unknown;
  readonly member: string | number;
  /**
   * Exact root-anchored member route observed during this evaluation, if known.
   * Unlike owner identity, this distinguishes aliases of the same object with
   * different producer-declared Types. Segments include evaluated dynamic keys;
   * never reconstruct them by searching the root for the owner's identity.
   * An unknown route stays absent (not an invented first-identity path).
   * An environment requiring exact provenance (CTX declarations) must refuse
   * semantic preparation if this route is absent, not guess from owner identity.
   */
  readonly rootPath?: readonly (string | number)[];
  /**
   * Physical route evidenced by the actual lookup. Native array keys may
   * normalize string indices to numbers; CTX2 uses the resolved node's unique
   * parent/name chain, including named-collection ordinal rebinding. Distinct
   * from the author's `rootPath`. Never derived by walking arbitrary JS graphs
   * or selecting the first equivalent value/alias.
   */
  readonly physicalRootPath?: readonly (string | number)[];
  /** Last member's observed native array index when the full root route is
   * unavailable. The CTX owner can use it only after proving a unique route. */
  readonly nativeArrayIndex?: number;
}

/**
 * ONE evaluated operand, with its own optional semantic provenance. Its `value`
 * may itself be an array or another structured value: that does NOT turn its
 * elements into independent semantic operands. Only the core operator's
 * execution strategy can select elements as separate operands (e.g. the
 * visited candidates of an `IN` comparison).
 *
 * Do not wrap, copy, traverse or infer member declarations for array elements
 * merely because the value is an Array. When an element actually becomes an
 * operand, the core supplies its independently known provenance, if any.
 */
export interface EvaluatedSemanticOperand {
  readonly value: unknown;
  readonly provenance?: OperandMemberProvenance;
}

/**
 * A capability selected by the CORE for the particular operation step.
 * `operation` identifies the operator; `intent` authorizes a specific kind of
 * semantic normalization. Environments must not infer permission to alter
 * values merely because they recognize an operator's name.
 *
 * Only equality is defined today; introduce another intent alongside its
 * concrete, core-owned execution semantics, never as a catch-all permission.
 * Operators requiring original runtime values/types (e.g. a future typeOf)
 * must not invoke preparation at all. For `IN` the core prepares each visited
 * (needle, candidate) pair with equality intent, not the full array at once.
 */
export type OperandPreparationIntent = { readonly kind: 'equality' };

/**
 * An operation identifier is not restricted to unary/binary AST operators.
 * `operands` contains only values the core has ALREADY evaluated. The environment
 * must not evaluate AST nodes, infer provenance from strings, or mutate inputs.
 * `operands` is the list of INDEPENDENT operands participating in this one
 * preparation invocation; it is not a flattened representation of array-valued
 * operands. A request containing one array-valued operand has length 1, while
 * a request containing two independent operands has length 2 even if either
 * value is an array. The core owns this grouping, including future iterators.
 * `root` and `scope` describe the active evaluation, not a cached global CTX.
 * The mandatory `intent` is chosen by the core, not by the environment.
 */
export interface OperandPreparationRequest {
  readonly operation: string;
  readonly intent: OperandPreparationIntent;
  readonly operands: readonly EvaluatedSemanticOperand[];
  readonly root: unknown;
  readonly scope: unknown;
  /**
   * Optional state shared by the visited comparisons of ONE core operation.
   * Environments may remember live metadata established earlier in the same
   * operation (e.g. the left declared Enum Type across IN candidates).
   * This map is never global, never attached to AST/CTX and is discarded at
   * operation completion. A new expression evaluation gets a fresh map.
   */
  readonly operationCache?: Map<unknown, unknown>;
}

/**
 * The only currently needed alternative discipline: strict equality.
 * The union is intentionally small; add policies when the CORE gains a real,
 * domain-neutral way to execute them. This is not an operator callback.
 */
export type OperandExecutionPolicy = {
  readonly kind: 'equality';
  readonly mode: 'strict';
};

/**
 * `null` means no change: preserve original values and original array
 * instances, without allocating replacement operands. A policy-only decision
 * avoids copying unchanged values. Replacement `values` preserve the request's
 * operand count/order and do NOT mutate the request or its source objects.
 *
 * A prepared value may itself be `undefined`: neither that nor a falsey value
 * indicates an absent operand or an unhandled preparation. The environment
 * never supplies an operation result (boolean, number, etc.).
 */
export type OperandPreparationResult =
  | null
  | {
      readonly kind: 'values';
      readonly values: readonly unknown[];
      readonly policy?: OperandExecutionPolicy;
    }
  | {
      readonly kind: 'policy';
      readonly policy: OperandExecutionPolicy;
    };
