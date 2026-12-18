import { lookupStructuralMember, type MemberLookup } from '../values/structural-lookup.js';
import { identityAncestry } from '../values/identity-location.js';
import { ExpressionEvaluationError } from './diagnostics.js';
import type { IEvalEnvironment } from './eval-environment.js';
import type {
  AsyncExpressionPathResolutionOptions,
  ExpressionPathResolutionOptions,
  ResolvedExpressionVariable,
  ExpressionResolutionPolicy,
} from './resolution-types.js';
import type { ExpressionPathMember, ExpressionVariableNode } from './types.js';

export type {
  AsyncExpressionPathResolutionOptions,
  ExpressionPathResolutionOptions,
  ResolvedExpressionVariable,
} from './resolution-types.js';

/** The baseline record policy is a genuine structural lookup, without CTX aliases. */
const RECORD_POLICY: ExpressionResolutionPolicy = { lookupMember: lookupStructuralMember };

function optionalNullish(value: unknown, policy: ExpressionResolutionPolicy): boolean {
  return policy.isOptionalNullish?.(value) ?? (value === null || value === undefined);
}

/**
 * First try the requested member itself, then (only if ABSENT) ask the active
 * environment whether transparent Field navigation is authorized. An own or
 * inherited member containing undefined/null is PRESENT and wins, so this
 * must never use a `direct.value !== undefined` shortcut. In particular, the
 * shortcut would read unrelated Field getters and leak ancestor values.
 *
 * The environment owns Field recognition. Identity/scope and live materialized
 * fallback are preserved; evaluator recursion and CTX originPath safeguards
 * remain independent of this neutral member traversal.
 */
function resolveMemberForExpression(
  container: unknown,
  member: string | number,
  policy: ExpressionResolutionPolicy,
  describeValue: IEvalEnvironment['describeValue'],
  owner: unknown,
): MemberLookup & { readonly implicit?: true } {
  const direct = policy.lookupMember(container, member);
  if (direct.found) return direct;

  // CTX2 nodes own an independent value and child hierarchy. A missing child
  // must NEVER transparently descend into the node's raw own value.
  if (policy.allowTransparentValueFallback === false) return direct;
  const description = describeValue?.(container, owner);
  // A transparent Field lookup is not the explicit `container.member` path.
  // Do not publish its apparent member route as a producer-declared CTX path.
  if (description?.kind === 'stored')
    return { ...policy.lookupMember(description.readValue(), member), implicit: true };
  if (description?.kind === 'calculated' && description.hasMaterializedValue)
    return { ...policy.lookupMember(description.fallback(), member), implicit: true };
  return direct;
}

function resolution(member: ExpressionPathMember): {
  member: ExpressionPathMember;
  optional: boolean;
} {
  return typeof member === 'object' && member.kind === 'resolved-path'
    ? { member: member.member, optional: member.optional }
    : { member, optional: false };
}

/**
 * Dynamic-key validation is CTX-independent. Historical error messages still
 * say "CTX path" for diagnostic compatibility; do not casually rename them
 * during a semantic refactor (03F audited and retained the wording).
 */
function dynamicPathKey(
  member: ExpressionPathMember,
  options: ExpressionPathResolutionOptions,
): string | number {
  if (typeof member === 'string' || typeof member === 'number') return member;
  if (member.kind !== 'dynamic-path') {
    throw new ExpressionEvaluationError('Invalid dynamic CTX path segment.');
  }
  const value = options.evaluateDynamicPath?.(member.expression);
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  throw new ExpressionEvaluationError(
    `Dynamic CTX path segment (${member.source}) must resolve to a non-empty string or non-negative integer; received ${type}.`,
  );
}

function resolveDownward(
  start: unknown,
  members: readonly ExpressionPathMember[],
  options: ExpressionPathResolutionOptions,
  policy: ExpressionResolutionPolicy,
  startOwner: unknown,
  startPath?: readonly (string | number)[],
): ResolvedExpressionVariable {
  const describeValue = options.describeValue ?? policy.describeValue;
  let value = start;
  let owner: unknown = startOwner;
  let lastMember: string | number | undefined;
  let rootPath = startPath ? [...startPath] : undefined;
  let physicalRootPath = startPath ? [...startPath] : undefined;
  let normalizedArrayIndex = false;
  let lastNativeArrayIndex: number | undefined;

  for (const rawMember of members) {
    const resolved = resolution(rawMember);
    const member = dynamicPathKey(resolved.member, options);
    lastMember = member;

    const container = value;
    const lookup = resolveMemberForExpression(container, member, policy, describeValue, owner);
    owner = container;
    if (lookup.implicit) {
      rootPath = undefined;
      physicalRootPath = undefined;
      normalizedArrayIndex = false;
    }

    if (!lookup.found) {
      return resolved.optional
        ? { found: true, value: null, owner }
        : { found: false, value: undefined, owner };
    }
    value = lookup.value;
    lastNativeArrayIndex = lookup.nativeArrayIndex;
    if (rootPath) rootPath.push(member);
    if (physicalRootPath) {
      physicalRootPath.push(lookup.nativeArrayIndex ?? member);
      if (lookup.nativeArrayIndex !== undefined) normalizedArrayIndex = true;
    }
    // Optional navigation tests a PRESENT value for nullishness. Missing
    // members use the separate !lookup.found branch above. Do not confuse
    // this language-level `?.` rule with lexical or Field fallback eligibility.
    if (resolved.optional && optionalNullish(value, policy)) {
      return { found: true, value: null, owner };
    }
  }

  return {
    found: true,
    value,
    owner,
    ...(lastMember === undefined ? {} : { member: lastMember }),
    ...(rootPath === undefined ? {} : { rootPath }),
    ...(physicalRootPath !== undefined && normalizedArrayIndex ? { physicalRootPath } : {}),
    ...(lastNativeArrayIndex === undefined ? {} : { nativeArrayIndex: lastNativeArrayIndex }),
  };
}

/**
 * One authoritative first-identifier lexical/selector decision for BOTH sync
 * and async evaluation. Path tails alone need distinct dynamic-key drivers.
 */
type InitialResolution =
  | { readonly kind: 'complete'; readonly result: ResolvedExpressionVariable }
  | {
      readonly kind: 'traverse';
      readonly value: unknown;
      readonly owner: unknown;
      readonly members: readonly ExpressionPathMember[];
      readonly rootPath?: readonly (string | number)[];
    };

function initialResolution(
  variable: ExpressionVariableNode,
  root: unknown,
  scope: unknown,
  options: ExpressionPathResolutionOptions,
  policy: ExpressionResolutionPolicy,
): InitialResolution {
  const members = [...variable.members];
  const complete = (result: ResolvedExpressionVariable): InitialResolution => ({
    kind: 'complete',
    result,
  });
  const traverse = (
    value: unknown,
    owner?: unknown,
    rootPath?: readonly (string | number)[],
  ): InitialResolution => ({
    kind: 'traverse',
    value,
    owner,
    members,
    ...(rootPath === undefined ? {} : { rootPath }),
  });
  const absent = (optional = false, owner?: unknown): InitialResolution =>
    complete({ found: optional, value: optional ? null : undefined, owner });

  if (!members.length) return absent();
  if (variable.absolute) {
    members.shift();
    return members.length
      ? traverse(root, undefined, [])
      : complete({ found: true, value: root, owner: undefined });
  }

  const { member: first, optional } = resolution(members.shift()!);
  if (typeof first !== 'string') return absent();

  // `ctx` is a reserved root alias ONLY for environments explicitly opting
  // in; records and transitional legacy CTX continue ordinary lexical lookup.
  if (
    first.startsWith('#') ||
    (policy.lookupScope && (first.startsWith('$') || first === policy.rootAliasName))
  ) {
    const selected = policy.lookupScope?.(first, root, scope, options.ancestryCache);
    if (!selected?.found) return absent(optional);
    if (optional && optionalNullish(selected.value, policy))
      return complete({ found: true, value: null, owner: undefined });
    return members.length
      ? traverse(selected.value)
      : complete({ found: true, value: selected.value, owner: undefined });
  }

  // Only a genuinely ABSENT first identifier searches current -> parent ->
  // root. A local present-undefined SHADOWS its ancestors. Downward members
  // never restart lexical search, even after an absent descendant.
  const immediate = policy.lookupMember(scope, first);
  if (immediate.found) {
    if (optional && optionalNullish(immediate.value, policy))
      return complete({ found: true, value: null, owner: scope });
    const rootPath = scope === root ? [first] : undefined;
    return members.length
      ? traverse(immediate.value, scope, rootPath)
      : complete({
          found: true,
          value: immediate.value,
          owner: scope,
          member: first,
          ...(rootPath === undefined ? {} : { rootPath }),
        });
  }
  if (options.relativeScopeOnly) return absent(optional);

  // When scope is outside the root, the legacy synthetic [root, scope]
  // fallback still permits first-token lookup on the supplied root.
  const ancestry = policy.ancestry?.(root, scope, options.ancestryCache) ??
    identityAncestry(root, scope, options.ancestryCache) ?? [root, scope];
  for (let index = ancestry.length - 2; index >= 0; index -= 1) {
    const parent = ancestry[index];
    const lookup = policy.lookupMember(parent, first);
    if (!lookup.found) continue;
    if (optional && optionalNullish(lookup.value, policy))
      return complete({ found: true, value: null, owner: parent });
    const rootPath = parent === root ? [first] : undefined;
    return members.length
      ? traverse(lookup.value, parent, rootPath)
      : complete({
          found: true,
          value: lookup.value,
          owner: parent,
          member: first,
          ...(rootPath === undefined ? {} : { rootPath }),
        });
  }
  return absent(optional);
}

/** Neutral synchronous resolver; environment policy supplies members/selectors. */
export function resolveExpressionVariable(
  variable: ExpressionVariableNode,
  root: unknown,
  scope: unknown,
  options: ExpressionPathResolutionOptions = {},
  policy: ExpressionResolutionPolicy = RECORD_POLICY,
): ResolvedExpressionVariable {
  const initial = initialResolution(variable, root, scope, options, policy);
  return initial.kind === 'complete'
    ? initial.result
    : resolveDownward(
        initial.value,
        initial.members,
        options,
        policy,
        initial.owner,
        initial.rootPath,
      );
}

async function dynamicPathKeyAsync(
  member: ExpressionPathMember,
  options: AsyncExpressionPathResolutionOptions,
): Promise<string | number> {
  if (typeof member === 'string' || typeof member === 'number') return member;
  if (member.kind !== 'dynamic-path') {
    throw new ExpressionEvaluationError('Invalid dynamic CTX path segment.');
  }
  const value = await options.evaluateDynamicPath(member.expression);
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  throw new ExpressionEvaluationError(
    `Dynamic CTX path segment (${member.source}) must resolve to a non-empty string or non-negative integer; received ${type}.`,
  );
}

async function resolveDownwardAsync(
  start: unknown,
  members: readonly ExpressionPathMember[],
  options: AsyncExpressionPathResolutionOptions,
  policy: ExpressionResolutionPolicy,
  startOwner: unknown,
  startPath?: readonly (string | number)[],
): Promise<ResolvedExpressionVariable> {
  const describeValue = options.describeValue ?? policy.describeValue;
  let value = start;
  let owner: unknown = startOwner;
  let lastMember: string | number | undefined;
  let rootPath = startPath ? [...startPath] : undefined;
  let physicalRootPath = startPath ? [...startPath] : undefined;
  let normalizedArrayIndex = false;
  let lastNativeArrayIndex: number | undefined;

  for (const rawMember of members) {
    const resolved = resolution(rawMember);
    const member = await dynamicPathKeyAsync(resolved.member, options);
    lastMember = member;

    const container = value;
    const lookup = resolveMemberForExpression(container, member, policy, describeValue, owner);
    owner = container;
    if (lookup.implicit) {
      rootPath = undefined;
      physicalRootPath = undefined;
      normalizedArrayIndex = false;
    }

    if (!lookup.found) {
      return resolved.optional
        ? { found: true, value: null, owner }
        : { found: false, value: undefined, owner };
    }
    value = lookup.value;
    lastNativeArrayIndex = lookup.nativeArrayIndex;
    if (rootPath) rootPath.push(member);
    if (physicalRootPath) {
      physicalRootPath.push(lookup.nativeArrayIndex ?? member);
      if (lookup.nativeArrayIndex !== undefined) normalizedArrayIndex = true;
    }
    // Optional navigation tests a PRESENT value for nullishness. Missing
    // members use the separate !lookup.found branch above. Do not confuse
    // this language-level `?.` rule with lexical or Field fallback eligibility.
    if (resolved.optional && optionalNullish(value, policy)) {
      return { found: true, value: null, owner };
    }
  }

  return {
    found: true,
    value,
    owner,
    ...(lastMember === undefined ? {} : { member: lastMember }),
    ...(rootPath === undefined ? {} : { rootPath }),
    ...(physicalRootPath !== undefined && normalizedArrayIndex ? { physicalRootPath } : {}),
    ...(lastNativeArrayIndex === undefined ? {} : { nativeArrayIndex: lastNativeArrayIndex }),
  };
}

/** Async traversal uses exactly the same first-token selection; only dynamic
 * path key evaluation must await the owner-supplied expression execution.
 */
export async function resolveExpressionVariableAsync(
  variable: ExpressionVariableNode,
  root: unknown,
  scope: unknown,
  options: AsyncExpressionPathResolutionOptions,
  policy: ExpressionResolutionPolicy = RECORD_POLICY,
): Promise<ResolvedExpressionVariable> {
  const initial = initialResolution(variable, root, scope, options, policy);
  return initial.kind === 'complete'
    ? initial.result
    : resolveDownwardAsync(
        initial.value,
        initial.members,
        options,
        policy,
        initial.owner,
        initial.rootPath,
      );
}
