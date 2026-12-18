/** Optional diagnostics only. Never apply these limits to business data. */
export const DIAGNOSTIC_LIMITS = Object.freeze({
  itemBytes: 64 * 1024,
  requestBytes: 256 * 1024,
  requestLogs: 128,
  requestContexts: 32,
  activeRequests: 64,
  historyBytes: 8 * 1024 * 1024,
  headerBytes: 8 * 1024,
  headerFields: 128,
  depth: 64,
  members: 10_000,
});

const encoder = new TextEncoder();

/** Measure an already bounded, detached JSON projection, including UTF-8/escaping. */
export function diagnosticJsonBytes(value: unknown): number {
  const json = JSON.stringify(value);
  return json === undefined ? 0 : encoder.encode(json).byteLength;
}

export class DiagnosticBudget {
  private remainingBytes: number;

  constructor(bytes: number) {
    this.remainingBytes = bytes;
  }

  get remaining(): number {
    return this.remainingBytes;
  }

  take(bytes: number): boolean {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.remainingBytes) return false;
    this.remainingBytes -= bytes;
    return true;
  }

  capture(value: unknown, overhead = 0): boolean {
    return this.take(diagnosticJsonBytes(value) + overhead);
  }
}

/** Own data only: diagnostic projection must not invoke application getters. */
export function diagnosticOwnValue(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}

export interface DiagnosticProjectionPolicy {
  readonly sensitiveKey: (key: string) => boolean;
  readonly sensitiveMember?: (owner: object, key: string) => boolean;
  readonly special?: (value: unknown, key?: string) => string | undefined;
  readonly errorMessage?: boolean;
}

/** One bounded, detached JSON projection for optional browser/server diagnostics.
 * Domain-specific redaction remains with the existing diagnostic owner. */
export function projectBoundedDiagnostic(
  input: unknown,
  policy: DiagnosticProjectionPolicy,
  maxBytes: number = DIAGNOSTIC_LIMITS.itemBytes,
): { readonly value: unknown; readonly bytes: number } | null {
  const budget = new DiagnosticBudget(maxBytes);
  const ancestors = new WeakSet<object>();
  let members = DIAGNOSTIC_LIMITS.members;
  const consume = (size: number) => {
    if (!budget.take(size)) throw new Error('Diagnostic budget exhausted');
  };
  const text = (value: string): string => {
    // Reject oversized strings before allocating their escaped representation.
    if (value.length > budget.remaining) throw new Error('Diagnostic budget exhausted');
    consume(diagnosticJsonBytes(value));
    return value;
  };
  const visit = (value: unknown, key?: string, depth = 0, owner?: object): unknown => {
    if (--members < 0 || depth > DIAGNOSTIC_LIMITS.depth)
      throw new Error('Diagnostic traversal limit exceeded');
    consume(4);
    if (key !== undefined) {
      text(key);
      if (policy.sensitiveKey(key) || (owner && policy.sensitiveMember?.(owner, key)))
        return text('[REDACTED]');
    }
    const special = policy.special?.(value, key);
    if (special !== undefined) return text(special);
    if (typeof value === 'string') return text(value);
    if (typeof value === 'bigint') return text(value.toString());
    if (typeof value === 'function') return text('[Function]');
    if (typeof value === 'symbol') return text('[Symbol]');
    if (value === null || typeof value !== 'object') return value;
    if (value instanceof Date) {
      return text(
        Number.isNaN(Date.prototype.getTime.call(value))
          ? '[Invalid Date]'
          : Date.prototype.toISOString.call(value),
      );
    }
    if (value instanceof Error) {
      let name: unknown;
      let prototype: object | null = value;
      for (let i = 0; i < 4 && prototype; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(prototype, 'name');
        if (descriptor) {
          name = 'value' in descriptor ? descriptor.value : undefined;
          break;
        }
        prototype = Object.getPrototypeOf(prototype);
      }
      const message = diagnosticOwnValue(value, 'message');
      return Object.freeze({
        name: text(typeof name === 'string' ? name : 'Error'),
        message: text(policy.errorMessage && typeof message === 'string' ? message : '[REDACTED]'),
      });
    }
    if (ArrayBuffer.isView(value)) {
      const prototype =
        value instanceof DataView
          ? DataView.prototype
          : Object.getPrototypeOf(Uint8Array.prototype);
      const byteLength = Object.getOwnPropertyDescriptor(prototype, 'byteLength')?.get?.call(value);
      return text(`[Binary: ${byteLength} bytes]`);
    }
    if (value instanceof ArrayBuffer) {
      const byteLength = Object.getOwnPropertyDescriptor(
        ArrayBuffer.prototype,
        'byteLength',
      )?.get?.call(value);
      return text(`[Binary: ${byteLength} bytes]`);
    }
    if (ancestors.has(value)) return text('[Circular]');
    ancestors.add(value);
    try {
      const array = Array.isArray(value);
      const length = array ? diagnosticOwnValue(value, 'length') : undefined;
      if (
        array &&
        (typeof length !== 'number' ||
          !Number.isSafeInteger(length) ||
          length < 0 ||
          length > DIAGNOSTIC_LIMITS.members)
      )
        throw new Error('Diagnostic array limit exceeded');
      // Sparse array holes also consume wire capacity.
      if (typeof length === 'number') consume(length * 5);
      const result: Record<string, unknown> | unknown[] = array ? new Array(length as number) : {};
      const named: Record<string, unknown> = {};
      const define = (target: object, key: string, value: unknown) =>
        Object.defineProperty(target, key, { value, enumerable: true });
      for (const childKey in value) {
        if (--members < 0) throw new Error('Diagnostic traversal limit exceeded');
        const descriptor = Object.getOwnPropertyDescriptor(value, childKey);
        if (!descriptor?.enumerable) continue;
        const child = visit(
          'value' in descriptor ? descriptor.value : '[Accessor]',
          childKey,
          depth + 1,
          value,
        );
        if (Array.isArray(result)) {
          const numeric =
            /^(0|[1-9][0-9]*)$/.test(childKey) && Number(childKey) < (length as number);
          if (numeric) result[Number(childKey)] = child;
          else define(named, childKey, child);
        } else define(result, childKey, child);
      }
      Object.freeze(result);
      return array && Object.keys(named).length
        ? Object.freeze({ $array: result, $properties: Object.freeze(named) })
        : result;
    } finally {
      ancestors.delete(value);
    }
  };
  try {
    const value = visit(input);
    const bytes = diagnosticJsonBytes(value);
    return bytes <= maxBytes ? { value, bytes } : null;
  } catch {
    return null;
  }
}
