import type { Ctx2Node } from './ctx2.js';

/**
 * Positional addressing for ONE named collection. Its owning Ctx2Node remains
 * authoritative for child names; this class only indexes the SAME child nodes
 * by position. No ordering state is stored on the children.
 *
 * Physical slots survive front deletion. The reverse index makes ordinalOf()
 * O(1), including during synchronous event-route capture. Middle deletions,
 * compaction and reorder update affected indexes before notifications.
 */
export class Ctx2Ordering {
  readonly nameField: string;
  #order: (Ctx2Node | undefined)[] = [];
  #orderStart = 0;
  #slots = new Map<Ctx2Node, number>();

  constructor(nameField: string) {
    this.nameField = nameField;
  }

  getAt(index: number): Ctx2Node | undefined {
    return Number.isSafeInteger(index) && index >= 0
      ? this.#order[this.#orderStart + index]
      : undefined;
  }

  first(): Ctx2Node | undefined {
    return this.#order[this.#orderStart];
  }

  children(): Ctx2Node[] {
    return this.#order.slice(this.#orderStart) as Ctx2Node[];
  }

  /** The physical index is cached; only the prefix offset needs subtraction. */
  ordinalOf(node: Ctx2Node): number | null {
    const slot = this.#slots.get(node);
    return slot === undefined ? null : slot - this.#orderStart;
  }

  append(node: Ctx2Node): void {
    if (this.#slots.has(node)) throw new Error('CTX2 ordering child is already present');
    this.#slots.set(node, this.#order.length);
    this.#order.push(node);
  }

  /** Front removal is amortized O(1); middle removal updates shifted slots. */
  remove(node: Ctx2Node): void {
    const slot = this.#slots.get(node);
    if (slot === undefined) throw new Error('CTX2 ordering child is not present');
    this.#slots.delete(node);
    const front = slot === this.#orderStart;
    if (front) {
      this.#order[slot] = undefined;
      this.#orderStart++;
    } else {
      this.#order.splice(slot, 1);
    }
    if (this.#orderStart > 0 && this.#orderStart * 2 >= this.#order.length) {
      this.#order = this.#order.slice(this.#orderStart);
      this.#orderStart = 0;
      this.#reindex(0);
    } else if (!front) {
      // A non-front splice shifted only the suffix, not the prefix.
      this.#reindex(slot);
    }
  }

  /** Identity is retained; order and reverse index change together. */
  reorder(nodes: readonly Ctx2Node[]): void {
    const slots = new Map<Ctx2Node, number>();
    nodes.forEach((node, index) => {
      if (slots.has(node)) throw new Error('Duplicate CTX2 ordering child');
      slots.set(node, index);
    });
    this.#order = Array.from(nodes);
    this.#orderStart = 0;
    this.#slots = slots;
  }

  #reindex(from: number): void {
    for (let i = from; i < this.#order.length; i++) {
      this.#slots.set(this.#order[i]!, i);
    }
  }
}
