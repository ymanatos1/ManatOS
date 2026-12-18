import {
  tokenizeContextPath,
  contextCollectionMemberKey,
  type ApiDiagnosticContextSnapshot,
} from '@manatos/shared/modern';
import type { CtxTreeSource } from '../ctx-inspection.js';

/** API diagnostics are already detached and redacted by the API. A viewer needs
 * a safe, immutable *value snapshot*, not another mutable CTX or CTX2 owner.
 * Re-snapshot defensively because tests/embedders can supply non-JSON objects.
 */
const MAX_SNAPSHOT_DEPTH = 64;
const MAX_SNAPSHOT_MEMBERS = 10_000;

function captureDiagnosticValue(
  input: unknown,
  active: WeakSet<object>,
  budget: { remaining: number },
  depth: number,
): unknown {
  if (depth > MAX_SNAPSHOT_DEPTH || budget.remaining-- <= 0) return '[Truncated]';
  if (input === null || typeof input !== 'object') {
    if (typeof input === 'function') return '[Function]';
    if (typeof input === 'symbol') return '[Symbol]';
    if (typeof input === 'bigint') return String(input);
    return input;
  }
  if (active.has(input)) return '[Circular]';
  active.add(input);
  try {
    if (Array.isArray(input) && input.length > MAX_SNAPSHOT_MEMBERS) return '[Truncated Array]';
    const descriptors = Object.getOwnPropertyDescriptors(input);
    const entries = Object.entries(descriptors).filter(([, descriptor]) => descriptor.enumerable);
    const output: Record<string, unknown> | unknown[] = Array.isArray(input)
      ? Array.from({ length: input.length }, () => null)
      : (Object.create(null) as Record<string, unknown>);
    const extra: Record<string, unknown> = Object.create(null);
    for (const [key, descriptor] of entries.slice(0, MAX_SNAPSHOT_MEMBERS)) {
      const value =
        'value' in descriptor
          ? captureDiagnosticValue(descriptor.value, active, budget, depth + 1)
          : '[Accessor]';
      if (Array.isArray(output)) {
        if (/^(0|[1-9]\d*)$/.test(key) && Number(key) < output.length) output[Number(key)] = value;
        else extra[key] = value;
      } else output[key] = value;
    }
    if (entries.length > MAX_SNAPSHOT_MEMBERS) {
      if (Array.isArray(output)) extra['$truncated'] = '[Truncated]';
      else output['$truncated'] = '[Truncated]';
    }
    Object.freeze(output);
    // The API uses the same tagged shape for decorated arrays: JSON would
    // otherwise silently discard their enumerable named properties.
    return Array.isArray(output) && Object.keys(extra).length
      ? Object.freeze({ $array: output, $properties: Object.freeze(extra) })
      : output;
  } catch {
    return '[Unavailable]';
  } finally {
    active.delete(input);
  }
}

/** One read-only source shared by NG1 and EJS1 API Traffic tree presentation.
 * It has no `revision`, `subscribe`, `set`, live CTX2 root or side effects.
 */
export function createApiTrafficContextSource(
  snapshot: ApiDiagnosticContextSnapshot,
): CtxTreeSource {
  const value = captureDiagnosticValue(
    snapshot.ctx,
    new WeakSet(),
    { remaining: MAX_SNAPSHOT_MEMBERS },
    0,
  );
  const root =
    value && typeof value === 'object' && !Array.isArray(value) ? value : Object.freeze({ value });

  // Unlike the legacy tree's general expression lookup, diagnostic inspection
  // must never walk a JavaScript prototype, invoke an accessor or resolve a
  // synthetic CTX alias. Only captured own data members are visible.
  const lookup = (path: string): { found: boolean; value?: unknown } => {
    if (path !== 'ctx' && !path.startsWith('ctx.') && !path.startsWith('ctx['))
      return { found: false };
    let current: unknown = root;
    let members: readonly (string | number)[];
    try {
      members = tokenizeContextPath(path);
    } catch {
      return { found: false };
    }
    for (const member of members) {
      if (!current || typeof current !== 'object') return { found: false };
      const descriptor = Object.getOwnPropertyDescriptor(current, String(member));
      if (descriptor && 'value' in descriptor) {
        current = descriptor.value;
        continue;
      }
      // The original viewer exposes an array record by its unique id/key or
      // by ordinal. The captured array contains only inert, own data values.
      if (Array.isArray(current) && typeof member === 'string') {
        let match: unknown;
        for (let index = 0; index < current.length; index += 1) {
          const item = Object.getOwnPropertyDescriptor(current, String(index))?.value;
          if (contextCollectionMemberKey(item) === member) {
            match = item;
            break;
          }
        }
        if (match !== undefined) {
          current = match;
          continue;
        }
      }
      return { found: false };
    }
    return { found: true, value: current };
  };

  return Object.freeze({
    snapshot: true as const,
    get(path: string): unknown {
      const result = lookup(path);
      return result.found ? result.value : undefined;
    },
    describe(path: string): ReturnType<CtxTreeSource['describe']> {
      const result = lookup(path);
      if (!result.found) return null;
      const node = result.value;
      const record =
        node !== null && typeof node === 'object' ? (node as Record<string, unknown>) : null;
      const javascriptType = node === null ? 'null' : Array.isArray(node) ? 'array' : typeof node;
      const calculated = typeof record?.expression === 'string';
      const pointer = record?.kind === 'pointer' && Object.hasOwn(record, 'value');
      let kind = 'value';
      if (calculated) kind = 'calculated';
      else if (pointer) kind = 'reference';
      else if (Array.isArray(node)) kind = 'collection';
      else if (record) kind = 'container';
      return Object.freeze({
        path,
        kind,
        type: javascriptType,
        javascriptType,
        childCount: Array.isArray(node) ? node.length : record ? Object.keys(record).length : 0,
        calculated,
        pointer,
      });
    },
  });
}
