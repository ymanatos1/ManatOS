import { identityAncestry } from '../values/identity-location.js';
import { lookupStructuralMember, type MemberLookup } from '../values/structural-lookup.js';
import { lookupContextMember } from './manatos-context.js';

function objectLike(value: unknown): value is Record<string | number, unknown> {
  return value !== null && typeof value === 'object';
}

/** CTX owns selector semantics. The neutral resolver never interprets selector names. */
function isUiLevel(value: unknown): boolean {
  if (!objectLike(value)) return false;
  const control = objectLike((value as { control?: unknown }).control)
    ? ((value as { control: Record<string, unknown> }).control as Record<string, unknown>)
    : value;
  const host = control.host;
  const kind = control.kind;
  return (host === 'page' || host === 'popup' || host === 'embedded') && typeof kind === 'string';
}

const MISSING: MemberLookup = { found: false };

function flowStepScope(root: unknown, ancestry: readonly unknown[]): MemberLookup {
  // Lexical Flow Step takes precedence over the active-Step pointer, which
  // is relevant to UI-hosted events. Do not invent ancestry for detached scopes.
  for (let index = ancestry.length - 1; index >= 0; index -= 1) {
    const candidate = ancestry[index];
    if (!objectLike(candidate) || !objectLike(candidate['control'])) continue;
    const control = candidate['control'] as Record<string, unknown>;
    if (control['host'] === 'flow' && control['kind'] === 'step')
      return { found: true, value: candidate };
  }
  if (!objectLike(root) || !objectLike(root['flow'])) return MISSING;
  const flow = root['flow'] as Record<string, unknown>;
  const control = flow['control'];
  if (!objectLike(control) || !objectLike(control['currentStep'])) return MISSING;
  const path = control['currentStep']['value'];
  if (typeof path !== 'string' || !path.startsWith('ctx.flow.steps.')) return MISSING;
  let current: unknown = root;
  for (const member of path.slice(4).split('.')) {
    const found = lookupContextMember(current, member);
    if (!found.found) return MISSING;
    current = found.value;
  }
  return { found: true, value: current };
}

/**
 * CTX selectors distinguish a missing selected scope from a selected member
 * whose value is explicitly undefined. This is necessary for `#data ?? x`:
 * `#data` present but undefined is a legitimate value to coalesce, whereas a
 * missing `data` member still reports a missing expression variable.
 * Selector lookup is CTX-owned; it does not duplicate root-alias resolution.
 */
export function lookupContextRelativeScope(
  selector: string,
  ctxRoot: unknown,
  currentCtxNode: unknown,
  ancestryCache?: Map<unknown, readonly unknown[] | null>,
): MemberLookup {
  const ancestry = identityAncestry(ctxRoot, currentCtxNode, ancestryCache);
  if (!ancestry) return MISSING;
  if (selector === '#')
    return ancestry.length >= 2 ? { found: true, value: ancestry[ancestry.length - 2] } : MISSING;
  if (selector === '#flowstep') return flowStepScope(ctxRoot, ancestry);
  if (['#level', '#control', '#data', '#layout', '#state'].includes(selector)) {
    for (let index = ancestry.length - 1; index >= 0; index -= 1) {
      if (!isUiLevel(ancestry[index])) continue;
      const level = ancestry[index] as Record<string, unknown>;
      return selector === '#level'
        ? { found: true, value: level }
        : lookupStructuralMember(level, selector.slice(1));
    }
  }
  return MISSING;
}

/** Value-returning compatibility API retained for existing CTX consumers. */
export function selectContextRelativeScope(
  selector: string,
  ctxRoot: unknown,
  currentCtxNode: unknown,
  ancestryCache?: Map<unknown, readonly unknown[] | null>,
): unknown | undefined {
  const selected = lookupContextRelativeScope(selector, ctxRoot, currentCtxNode, ancestryCache);
  return selected.found ? selected.value : undefined;
}
