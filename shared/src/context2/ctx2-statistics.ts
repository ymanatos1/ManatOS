import type { CtxKey, CtxValue } from './ctx2.js';

/** Two whole-tree logical indicators; not a JavaScript heap-size estimate. */
export type Ctx2StatisticsSnapshot = Readonly<{ nodes: number; bytes: number }>;

/**
 * Deliberately bounded O(1) accounting. Only physical node keys and own values
 * contribute. Strings use UTF-16 code units (2 bytes each); numbers/bigints and
 * numeric keys use 8 bytes; booleans 1, null 4, undefined 0. Objects, arrays,
 * functions and symbols are opaque 8-byte references, never recursively read.
 * Shared objects and child nodes are not double-traversed.
 */
function valueBytes(value: CtxValue): number {
  if (value === undefined) return 0;
  if (value === null) return 4;
  switch (typeof value) {
    case 'string':
      return value.length * 2;
    case 'boolean':
      return 1;
    default:
      return 8;
  }
}

function keyBytes(key: CtxKey | null): number {
  return key === null ? 0 : typeof key === 'string' ? key.length * 2 : 8;
}

/** Internal tree-owned accumulator. No node references, events or subscriptions. */
export class Ctx2Statistics {
  #nodes = 0;
  #bytes = 0;

  attach(key: CtxKey | null, value: CtxValue): void {
    this.#nodes++;
    this.#bytes += keyBytes(key) + valueBytes(value);
  }

  detach(key: CtxKey | null, value: CtxValue): void {
    this.#nodes--;
    this.#bytes -= keyBytes(key) + valueBytes(value);
  }

  change(previous: CtxValue, next: CtxValue): void {
    this.#bytes += valueBytes(next) - valueBytes(previous);
  }

  snapshot(): Ctx2StatisticsSnapshot {
    return Object.freeze({ nodes: this.#nodes, bytes: this.#bytes });
  }
}
