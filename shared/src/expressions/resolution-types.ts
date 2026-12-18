import type { ExpressionNode } from './types.js';
import type { EvalValueDescription, EvaluationReadGuard } from './eval-environment.js';
import type { MemberLookup } from '../values/structural-lookup.js';

/** Policy owned by an evaluation environment, never by the neutral traversal. */
export interface ExpressionResolutionPolicy {
  /**
   * Presence-aware member access; found=true with undefined MUST shadow
   * ancestors and suppress Field transparency. Never infer absence from value.
   */
  lookupMember(container: unknown, name: string | number): MemberLookup;
  /** Optional semantic interpretation supplied by the owning environment. */
  describeValue?: (value: unknown, owner: unknown) => EvalValueDescription;
  /** Optional root-to-scope ancestry for non-object-backed environment scopes. */
  ancestry?(
    root: unknown,
    scope: unknown,
    cache?: Map<unknown, readonly unknown[] | null>,
  ): readonly unknown[] | null;
  /** Default true: legacy stored/calculated Field navigation may read its own value.
   * CTX2 structural nodes explicitly disable this: node values and children are independent. */
  allowTransparentValueFallback?: boolean;
  /** CTX2 may have a physical node whose independent own value is nullish.
   * Only optional traversal consults this hook; structural children still win. */
  isOptionalNullish?: (value: unknown) => boolean;
  /** Optional sole root alias: CTX2 sets `ctx`, but ordinary/legacy policies do not. */
  rootAliasName?: string;
  lookupScope?(
    selector: string,
    root: unknown,
    scope: unknown,
    cache?: Map<unknown, readonly unknown[] | null>,
  ): MemberLookup;
}

/** Neutral path-resolution contracts; resolver and environments depend on these types. */
export interface ResolvedExpressionVariable {
  /**
   * false means an unresolved/missing variable and causes the evaluator's
   * missing-variable diagnostic. true means resolution succeeded EVEN IF
   * `value` is undefined; `??` and optional evaluation then decide how to
   * interpret that present value. Never recompute found from the value.
   */
  found: boolean;
  value: unknown;
  /** Container owning the last resolved member, used for Field evaluation scope. */
  owner: unknown;
  /** Resolved final member on the owner, including dynamic paths. */
  member?: string | number;
  /**
   * Exact root-anchored route traversed to the final member, when the starting
   * node was provably root-anchored. An aliased/detached lexical scope does not
   * imply any particular root path merely because object identities match.
   */
  rootPath?: readonly (string | number)[];
  /**
   * Physical root route evidenced by the environment's actual navigation.
   * Ordinary array lookup normalizes observed numeric-string indices; CTX2
   * supplies the canonical key chain of the ACTUAL resolved node (so ordinal
   * [0] and literal ["0"] remain physically distinct). `rootPath` retains
   * the authored/producer route. Neither path may be guessed by searching
   * for coincidentally equal JS values or an ambiguous identity alias.
   */
  physicalRootPath?: readonly (string | number)[];
  /** Final-member native array string index observed by the resolver, even
   * when the lexical starting scope had no rooted route. This evidence lets
   * the CTX environment add a physical path ONLY if that scope is proved. */
  nativeArrayIndex?: number;
}

export interface ExpressionPathResolutionOptions {
  /** Disable first-identifier ancestor search; local explicit undefined still wins. */
  relativeScopeOnly?: boolean;
  /** Evaluate a dynamic path segment in the current expression scope. */
  evaluateDynamicPath?: (expression: ExpressionNode) => unknown;
  /** Evaluation-local ancestry cache; never shared between evaluation roots. */
  ancestryCache?: Map<unknown, readonly unknown[] | null>;
  /** Optional per-evaluation read history, never global/shared across evaluations. */
  evaluationGuard?: EvaluationReadGuard;
  /** Contextual argument uses the resolved node's children, not its own value. */
  structuralOnly?: boolean;
  /** The ACTIVE environment's interpretation overrides delegated resolver defaults. */
  describeValue?: (value: unknown, owner: unknown) => EvalValueDescription;
}

export interface AsyncExpressionPathResolutionOptions {
  /** Disable first-identifier ancestor search; local explicit undefined still wins. */
  relativeScopeOnly?: boolean;
  evaluateDynamicPath: (expression: ExpressionNode) => Promise<unknown>;
  /** Optional per-evaluation read history, never global/shared across evaluations. */
  evaluationGuard?: EvaluationReadGuard;
  structuralOnly?: boolean;
  ancestryCache?: Map<unknown, readonly unknown[] | null>;
  /** The ACTIVE environment's interpretation overrides delegated resolver defaults. */
  describeValue?: (value: unknown, owner: unknown) => EvalValueDescription;
}
