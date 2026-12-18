import type { IEvalEnvironment } from '../expressions/eval-environment.js';
import type {
  EvaluatedSemanticOperand,
  OperandMemberProvenance,
} from '../expressions/operand-preparation.js';
import { describeBuiltinFieldValue } from '../expressions/builtin-field-description.js';
import {
  resolveExpressionVariable,
  resolveExpressionVariableAsync,
} from '../expressions/resolver.js';
import type { ExpressionResolutionPolicy } from '../expressions/resolution-types.js';
import { contextPathOf, lookupContextMember } from './manatos-context.js';
import { lookupContextRelativeScope } from './context-selectors.js';
import {
  prepareCtxOperands,
  type CtxOperandPreparationContext,
} from './ctx-operand-preparation.js';
import { collectionMemberKey } from '../values/structural-lookup.js';

/**
 * Prove a route to an object supplied as an unanchored lexical scope. The
 * evaluation API historically accepts the scope object rather than its path.
 * A FIRST identity match is NOT Type ownership: aliased scopes have more than
 * one valid route and cannot be assigned a declared Type arbitrarily.
 *
 * Inspect own DATA descriptors only, so proving a path cannot execute an
 * unrelated accessor. Cycles are guarded by the active traversal branch;
 * distinct paths through shared nodes are still counted as ambiguous. The
 * caller's evaluation-local cache prevents repeated graph walks for the same
 * lexical scope. Explicit expression paths never invoke this fallback.
 */
function uniqueCtxScopePath(
  root: unknown,
  owner: unknown,
  cache?: Map<unknown, unknown>,
): readonly (string | number)[] | undefined {
  if (owner === root) return [];
  if (!owner || typeof owner !== 'object' || !root || typeof root !== 'object') return undefined;
  if (cache?.has(owner))
    return (cache.get(owner) as readonly (string | number)[] | null) ?? undefined;

  let single: (string | number)[] | undefined;
  let ambiguous = false;
  const traversing = new Set<object>();
  const route: (string | number)[] = [];
  const visit = (current: object): void => {
    if (current === owner) {
      if (single) ambiguous = true;
      else single = [...route];
      return;
    }
    if (traversing.has(current)) return;
    traversing.add(current);
    try {
      for (const key of Object.keys(current)) {
        const descriptor = Object.getOwnPropertyDescriptor(current, key);
        if (!descriptor || !('value' in descriptor)) continue;
        const child: unknown = descriptor.value;
        if (!child || typeof child !== 'object') continue;
        const member: string | number = Array.isArray(current)
          ? (collectionMemberKey(child, 'data-only') ??
            (/^(0|[1-9]\d*)$/.test(key) && Number.isSafeInteger(Number(key)) ? Number(key) : key))
          : key;
        route.push(member);
        visit(child);
        route.pop();
        if (ambiguous) break;
      }
    } finally {
      traversing.delete(current);
    }
  };
  visit(root);
  const result = ambiguous ? undefined : single;
  cache?.set(owner, result ?? null);
  return result;
}

const CTX_POLICY: ExpressionResolutionPolicy = {
  lookupMember: lookupContextMember,
  describeValue: describeBuiltinFieldValue,
  lookupScope: lookupContextRelativeScope,
};

/**
 * Historical implicit direct-evaluation entry points used CTX member/selector
 * lookup even without a ContextTreeRuntime owner. This read-only, ownerless
 * adapter shares the EXACT resolution policy of an owned CtxEvalEnvironment;
 * it cannot infer a producer-declared Type or prepare CTX operands.
 * Explicit recordEvalEnvironment remains structurally record-only.
 */
export const implicitCtxEvalEnvironment: IEvalEnvironment = {
  resolveVariable: (variable, root, scope, options) =>
    resolveExpressionVariable(variable, root, scope, options, CTX_POLICY),
  resolveVariableAsync: (variable, root, scope, options) =>
    resolveExpressionVariableAsync(variable, root, scope, options, CTX_POLICY),
  describeValue: describeBuiltinFieldValue,
  diagnosticPathOf: contextPathOf,
};

/**
 * CTX-owned evaluation environment. Never snapshots Field values or JS types;
 * its owner supplies semantic declarations for the live resolved node.
 *
 * Delegates path traversal to the neutral resolver and CTX-specific semantics
 * to the existing canonical CTX member and selector services. Field interpretation
 * is environment-owned and reused by the neutral resolver and evaluator.
 */
export class CtxEvalEnvironment implements IEvalEnvironment {
  constructor(private readonly ctx: CtxOperandPreparationContext) {}

  resolveVariable: IEvalEnvironment['resolveVariable'] = implicitCtxEvalEnvironment.resolveVariable;

  resolveVariableAsync: IEvalEnvironment['resolveVariableAsync'] =
    implicitCtxEvalEnvironment.resolveVariableAsync;

  readonly describeValue = describeBuiltinFieldValue;
  /** Keep CTX-owned diagnostic formatting behind the environment boundary. */
  readonly diagnosticPathOf = contextPathOf;

  /**
   * Prepare only the two ACTUALLY reached operands. A lexical scope supplied
   * as a raw object has no authored root route; a proven UNIQUE data-only path
   * may anchor its member. An alias with multiple paths remains untyped.
   * This work belongs HERE, not in the generic resolver or eager RHS array
   * materialization. An IN operation shares only its short-lived local cache.
   */
  prepareOperands: NonNullable<IEvalEnvironment['prepareOperands']> = (request) => {
    // Preserve the B3 wrong-owner error BEFORE any root graph inspection.
    if (request.root !== this.ctx.root()) return prepareCtxOperands(request, this.ctx);
    const cache = request.operationCache ?? new Map<unknown, unknown>();
    let adapted: EvaluatedSemanticOperand[] | undefined;
    for (let index = 0; index < request.operands.length; index += 1) {
      const operand = request.operands[index]!;
      const provenance = operand.provenance;
      if (!provenance || provenance.kind !== 'member' || provenance.rootPath) continue;
      let anchored = cache.get(provenance);
      if (anchored === undefined) {
        const parent = uniqueCtxScopePath(request.root, provenance.owner, cache);
        if (!parent) continue;
        const rooted = [...parent, provenance.member];
        anchored = {
          ...provenance,
          rootPath: rooted,
          ...(provenance.nativeArrayIndex === undefined
            ? {}
            : {
                physicalRootPath: [...parent, provenance.nativeArrayIndex],
              }),
        };
        cache.set(provenance, anchored);
      }
      if (!adapted) adapted = [...request.operands];
      adapted[index] = {
        value: operand.value,
        provenance: anchored as OperandMemberProvenance,
      };
    }
    return prepareCtxOperands(adapted ? { ...request, operands: adapted } : request, this.ctx);
  };
}
