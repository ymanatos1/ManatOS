/**
 * Ordinary JavaScript record/array access shared by expression and CTX callers.
 * CTX root aliases, lexical selectors and transparent Field access are NOT
 * structural operations; their owners layer those policies over this module.
 */

/**
 * The presence of a member is independent of its value.
 *
 * - `found: false`: genuinely absent; lexical search or Field transparency MAY
 *   continue according to its owner's rules.
 * - `found: true, value: undefined`: explicitly present, shadows ancestors and
 *   MUST NOT trigger an alternate lookup, despite being nullish for `??`.
 * - `found: true, value: null`: also present; a caller may apply its separate
 *   optional-path/nullish semantics, but MUST NOT treat it as absent.
 *
 * Do not collapse this into `value !== undefined`. Domain-level defaults that
 * intentionally check `undefined` are a separate decision by those consumers.
 */
export type MemberLookup =
  | {
      readonly found: true;
      readonly value: unknown;
      /** Actual native array index reached through its canonical string spelling.
       * Supplied by the SAME successful `in` test as the value lookup, so a
       * resolver never has to re-access getters or repeat Proxy `has` traps. */
      readonly nativeArrayIndex?: number;
    }
  | { readonly found: false };

const MEMBER_MISSING: MemberLookup = Object.freeze({ found: false });

export function collectionMemberKey(
  value: unknown,
  accessors: 'read' | 'data-only' = 'read',
): string | null {
  if (!value || typeof value !== 'object') return null;

  const record = value as Record<string, unknown>;
  // Normal lookup keeps inherited/accessor-backed id/key compatibility. Path
  // diagnostics use only own data descriptors; label discovery must not invoke
  // unrelated user code or turn a valid evaluation into a thrown getter error.
  const candidate = (name: 'id' | 'key'): unknown =>
    accessors === 'data-only' ? Object.getOwnPropertyDescriptor(record, name)?.value : record[name];
  for (const name of ['id', 'key'] as const) {
    const key = candidate(name);
    if (typeof key === 'string' && key.length > 0) return key;
  }
  return null;
}

/**
 * Retain native array/object members before semantic array keys.
 * `in` deliberately includes inherited properties, matching the old getter
 * behavior; an array HOLE is absent, but its own undefined slot is present.
 * Array `id` wins over `key` per element, and native members win over both.
 * Presence is checked before reading a property to avoid unnecessary getters.
 */
export function lookupStructuralMember(container: unknown, member: string | number): MemberLookup {
  if (container === null || typeof container !== 'object') return MEMBER_MISSING;

  if (Array.isArray(container)) {
    if (member in container) {
      const index =
        typeof member === 'string' && /^(0|[1-9]\d*)$/.test(member) ? Number(member) : NaN;
      return {
        found: true,
        value: (container as unknown as Record<string | number, unknown>)[member],
        ...(Number.isInteger(index) && index < 4294967295 ? { nativeArrayIndex: index } : {}),
      };
    }
    if (typeof member === 'number') return MEMBER_MISSING;
    // Preserve native `.find` behavior (including custom array iterators).
    const selected: unknown = container.find((item) => collectionMemberKey(item) === member);
    return selected === undefined ? MEMBER_MISSING : { found: true, value: selected };
  }

  const key = String(member);
  return key in container
    ? { found: true, value: (container as Record<string, unknown>)[key] }
    : MEMBER_MISSING;
}

/**
 * Compatibility value-returning API: callers that only need the value retain
 * `undefined` for BOTH missing and present-undefined. Expression resolution
 * must use `lookupStructuralMember()` to distinguish those cases.
 */
export function resolveStructuralMember(container: unknown, member: string | number): unknown {
  const lookup = lookupStructuralMember(container, member);
  return lookup.found ? lookup.value : undefined;
}
