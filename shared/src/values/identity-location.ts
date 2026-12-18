import { collectionMemberKey } from './structural-lookup.js';

/** A root-to-target identity path. Each member connects nodes[index] to nodes[index + 1]. */
export interface IdentityLocation {
  readonly nodes: readonly unknown[];
  readonly members: readonly (string | number)[];
}

function isObject(value: unknown): value is object {
  return value !== null && typeof value === 'object';
}

/**
 * Find the first depth-first object-identity route, without global caching.
 * Context paths use indexed array elements, while lexical ancestry uses the
 * array iterator (which may be overridden). Neither traverses extra array
 * properties. Objects use own enumerable string-keyed members in entry order.
 * The path is built in place and retained only on success, avoiding per-edge
 * ancestry-array allocations. Both lexical ancestry and CTX diagnostics use it.
 *
 * IMPORTANT: these consumers have different rules for accessor properties.
 * Lexical ancestry remains getter-aware but lazily skips inaccessible edges.
 * Diagnostic/CTX identity paths use `data-only`: they are observational metadata and MUST NOT
 * execute unrelated getters just to discover a pathname. An accessor-backed
 * edge cannot be followed safely and is intentionally omitted from diagnostic
 * paths; only existing own data properties supply structural identity edges.
 * Keep one graph traversal implementation and select its access policy.
 */
export function locateObjectByIdentity(
  root: unknown,
  target: unknown,
  arrayTraversal: 'indices' | 'iterator' = 'indices',
  accessors: 'read' | 'data-only' = 'read',
): IdentityLocation | null {
  if (root === target) return { nodes: [root], members: [] };
  if (!isObject(root) || !isObject(target)) return null;

  const seen = new Set<object>();
  const nodes: unknown[] = [root];
  const members: (string | number)[] = [];

  const visitChild = (child: unknown, member: string | number): boolean => {
    if (!isObject(child)) return false;
    nodes.push(child);
    members.push(member);
    if (visit(child)) return true;
    members.pop();
    nodes.pop();
    return false;
  };

  function visit(value: object): boolean {
    if (value === target) return true;
    if (seen.has(value)) return false;
    seen.add(value);

    if (Array.isArray(value)) {
      if (arrayTraversal === 'iterator') {
        let index = 0;
        for (const child of value) {
          if (visitChild(child, index)) return true;
          index += 1;
        }
      } else {
        for (let index = 0; index < value.length; index += 1) {
          if (accessors === 'data-only') {
            const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
            if (descriptor && 'value' in descriptor && visitChild(descriptor.value, index))
              return true;
          } else if (visitChild(value[index], index)) return true;
        }
      }
    } else if (accessors === 'data-only') {
      for (const member of Object.keys(value)) {
        // `Object.entries` executes EVERY enumerable getter up front. Do not
        // let a path-only diagnostic throw or mutate unrelated application state.
        const descriptor = Object.getOwnPropertyDescriptor(value, member);
        if (descriptor && 'value' in descriptor && visitChild(descriptor.value, member))
          return true;
      }
    } else {
      // Preserve lexical getter-backed edges, but visit them ONE AT A TIME.
      // Object.entries eagerly runs every getter, including unrelated ones;
      // an inaccessible edge cannot establish ancestry and must not prevent
      // searching a later valid branch. Direct expression member reads still
      // surface their own getter errors through lookupStructuralMember.
      for (const member of Object.keys(value)) {
        let child: unknown;
        try {
          child = (value as Record<string, unknown>)[member];
        } catch {
          continue;
        }
        if (visitChild(child, member)) return true;
      }
    }
    return false;
  }

  return visit(root) ? { nodes, members } : null;
}

/** Stable lexical ancestry (including historical custom array iterator policy).
 * The supplied cache is evaluation-local, never shared across roots or calls.
 */
export function identityAncestry(
  root: unknown,
  current: unknown,
  cache?: Map<unknown, readonly unknown[] | null>,
): readonly unknown[] | null {
  if (!cache) return locateObjectByIdentity(root, current, 'iterator')?.nodes ?? null;
  if (!cache.has(current))
    cache.set(current, locateObjectByIdentity(root, current, 'iterator')?.nodes ?? null);
  return cache.get(current) ?? null;
}

/**
 * Format an identity path without taking ownership of CTX semantics.
 *
 * Diagnostic traversal is OBSERVATIONAL: only own data edges and data-only
 * semantic array keys are read, so reporting an expression failure cannot
 * execute unrelated getters. Semantic-owner callers deliberately opt into
 * getter-backed ownership discovery; this is needed for declared CTX types.
 * Both purposes reuse the exact same walker and formatter.
 *
 * Historical paths begin with `ctx` even for independently evaluated record
 * graphs. This spelling is intentionally retained for existing diagnostic
 * sinks, saved traces, and external consumers; it does NOT imply CTX ownership.
 * Object key dot formatting (including non-identifier keys) is also preserved.
 * Parser/canonical path formatting changes belong to a separate phase.
 */
export function identityPathOf(
  root: unknown,
  target: unknown,
  accessors: 'read' | 'data-only' = 'data-only',
): string | null {
  const location = locateObjectByIdentity(root, target, 'indices', accessors);
  if (!location) return null;

  let path = 'ctx';
  for (let index = 0; index < location.members.length; index += 1) {
    const parent = location.nodes[index];
    const child = location.nodes[index + 1];
    if (Array.isArray(parent)) {
      const semanticKey = collectionMemberKey(child, accessors);
      path += semanticKey
        ? /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(semanticKey)
          ? `.${semanticKey}`
          : `[${JSON.stringify(semanticKey)}]`
        : `[${location.members[index]}]`;
    } else {
      path += `.${location.members[index]}`;
    }
  }
  return path;
}
