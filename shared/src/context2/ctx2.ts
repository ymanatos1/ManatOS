import type { Ctx2Host } from './ctx2-host.js';
import { Ctx2Statistics, type Ctx2StatisticsSnapshot } from './ctx2-statistics.js';
import { Ctx2Ordering } from './ctx2-ordering.js';

/** Physical API runtime branch for a real platform or the Common scope. */
export function apiRuntimeBranchName(platformId: string | null): string {
  return `runtime_${platformId ?? 'common'}`;
}

/** A direct child name or index in the CTX2 node hierarchy. */
export type CtxKey = string | number;

/**
 * The value owned by one node. This is independent of that node's children.
 * Arrays and objects are permitted as values; neither is automatically
 * converted into child Ctx2Node instances.
 */
export type CtxValue = string | number | boolean | bigint | symbol | object | null | undefined;

export type Ctx2MutationAction = 'set' | 'add' | 'deleting' | 'deleted' | 'structure';
export type Ctx2NotificationMode = 'individual' | 'consolidated';
/** Actual committed child-order change; binding paths are observed addresses. */
export type Ctx2StructureChange = Readonly<{
  path: string;
  bindings: readonly Readonly<{
    path: string;
    previousPath: string | null;
    currentPath: string | null;
  }>[];
}> &
  (
    | Readonly<{
        operation: 'reorder';
        previousOrder: readonly string[];
        currentOrder: readonly string[];
      }>
    | Readonly<{ operation: 'insert' | 'remove'; childPath: string; position: number }>
  );
export type Ctx2BatchChange = Readonly<{
  action: 'set' | 'add' | 'structure';
  path: string;
  structure?: Ctx2StructureChange;
}>;

/**
 * Immutable record of ONE committed logical mutation. `action` and `path`
 * preserve the CTX2 event contract: ordinary `setMembers()` now performs an
 * ordered sequence of ordinary child `setValue()` operations, each publishing
 * its own event. Only an explicit consolidated session produces a batch event
 * with `path: 'ctx'`, unique affected `paths`, and ordered `changes`.
 *
 * `revision` advances once per successful commit, regardless of subscribers;
 * `paths` and the event object are frozen before calling any listener.
 * A single-input independent mutation starts an immutable causalChain with its
 * own path and revision. Every subscriber receives that chain and ordinary
 * subscriber writes extend it, just like calculated output writes. Branches
 * receive separate frozen arrays. Multi-input events have no unique leaf:
 * subscribers explicitly select the source via withEventCause() before writing.
 * `originPath`, `originRevision` and `calculationLineage` are read-only legacy
 * projections from this ONE authoritative chain, not separate causal state.
 *
 * During pre-delete delivery, the affected node still has its parent link.
 * Event subscriptions use `change` for `set` and positional rebinding, `deleting`
 * for pre-delete, `deleted` for completed removal, `add` for insertion and `structure` for topology changes. Consumers must not confuse event action with
 * subscription type or infer old/new JS values from the event payload.
 */
export type Ctx2CausalStep = Readonly<{ path: string; revision?: number }>;
/** First member is the original changed path/revision; later members are downstream paths. */
export type Ctx2CausalChain = readonly Ctx2CausalStep[];
export type Ctx2CausalSignature = Readonly<{
  originPath: string;
  originRevision: number;
  /** Previous calculated/changed paths, including the declared output being evaluated. */
  calculationLineage: readonly string[];
}>;

const EMPTY_CALCULATION_LINEAGE: readonly string[] = Object.freeze([]);
/** Freeze the array AND each element; never mutate a sibling's causal branch. */
function frozenCausalChain(steps: readonly Ctx2CausalStep[]): Ctx2CausalChain {
  return Object.freeze(
    steps.map((step) =>
      Object.freeze(
        step.revision === undefined
          ? { path: step.path }
          : { path: step.path, revision: step.revision },
      ),
    ),
  );
}
function causalPrefix(prefix: Ctx2CausalChain, full: Ctx2CausalChain): boolean {
  return (
    prefix.length <= full.length &&
    prefix.every(
      (step, index) => step.path === full[index]?.path && step.revision === full[index]?.revision,
    )
  );
}
function sameCausalChain(a: Ctx2CausalChain | null, b: Ctx2CausalChain | null): boolean {
  return a === b || (a !== null && b !== null && a.length === b.length && causalPrefix(a, b));
}

export type CtxChange = Readonly<{
  path: string;
  /** Monotonic commit number; one per event, not one per affected member. */
  revision: number;
  /** Exact affected node paths, frozen even for a multi-member update. */
  paths: readonly string[];
  /** Inherited source only; NULL on every independent mutation, single or batch. */
  originPath: string | null;
  /** First event's committed revision for derived events; equals revision on every independent event. */
  originRevision: number;
  /** Authoritative immutable branch; null only for ambiguous multi-input events. */
  causalChain: Ctx2CausalChain | null;
  /** Compatibility view of downstream paths on the causal branch. */
  calculationLineage: readonly string[];
  /** Present on named-topology insertions, detachments and reorders. */
  structure?: Ctx2StructureChange;
}> &
  (
    | Readonly<{ action: Ctx2MutationAction }>
    | Readonly<{ action: 'batch'; changes: readonly Ctx2BatchChange[] }>
  );

/** Event category selected when subscribing to a node or canonical path. */
export type Ctx2SubscriptionType =
  'change' | 'add' | 'deleting' | 'deleted' | 'batch' | 'structure';
/** Identical callback contract for both node-identity and path subscriptions. */
export type Ctx2Listener = (event: CtxChange) => void;
/**
 * Options owned by one registration. Labels are for inspection only: they
 * never influence callback identity, event filtering or delivery order.
 */
export type Ctx2SubscriptionOptions = Readonly<{
  async?: boolean;
  label?: string;
  /** Defaults to the supplied target's type (node instance or absolute path). */
  targetType?: 'node' | 'path';
  /** Observe descendants as well as the exact target; defaults to true. */
  includeDescendants?: boolean;
}>;

/** Global observers always receive all events across the entire tree. */
type Ctx2GlobalSubscriptionOptions = Pick<Ctx2SubscriptionOptions, 'async' | 'label'>;

/**
 * Callback-free snapshot of a live registration for CLI / CTX inspection.
 * `target` is the absolute path at inspection time; `targetType` distinguishes
 * a persistent path observer from a particular Ctx2Node instance.
 * `*` denotes the existing global listener (all mutation actions).
 */
export type Ctx2SubscriptionInfo = Readonly<{
  id: number;
  label: string;
  target: string;
  targetType: 'node' | 'path';
  eventType: Ctx2SubscriptionType | '*';
  async: boolean;
  includeDescendants: boolean;
}>;

/**
 * One independent registration: using a record (rather than only the listener
 * function) means each returned unsubscribe closure removes exactly its own
 * registration, even if the callback was also registered elsewhere.
 */
/**
 * One pending callback invocation shared by ALL matching registrations for
 * that callback and event. The first still-active registration to deliver it
 * marks it complete; cancelling one registration does not cancel another.
 * This implements callback deduplication without coupling unsubscribe closures.
 */
type Ctx2QueuedDelivery = {
  event: CtxChange;
  delivered: boolean;
  registrations: Set<Ctx2Registration>;
  /** Exact physical changed members that matched this callback, before deduplication. */
  sourcePaths: readonly string[];
};
type Ctx2Registration = {
  /** Stable per-registration metadata; separate identical callbacks get IDs. */
  id: number;
  label: string;
  listener: Ctx2Listener;
  active: boolean;
  includeDescendants: boolean;
  async: boolean;
};
type Ctx2RegisteredType = Ctx2SubscriptionType | '*';
/** Immutable navigation facts captured at mutation time (never at delivery). */
type RouteEntry = { node: Ctx2Node; path: string; key: CtxKey | null; position: number | null };
type MutationSource = {
  node: Ctx2Node;
  action: Ctx2MutationAction;
  path: string;
  route: readonly RouteEntry[];
  structure?: Ctx2StructureChange;
  /** Highest registration ID eligible for historical positional rebinding. */
  bindingCutoff?: number;
};
type SessionChange = MutationSource & { action: 'set' | 'add' | 'structure' };
type BindingSnapshot = {
  path: string;
  node: Ctx2Node | null;
  physicalPath: string | null;
  positional: boolean;
};
type StructureOperation =
  | { operation: 'reorder' }
  | { operation: 'insert' | 'remove'; childPath: string; position: number };
type StructureSnapshot = {
  path: string;
  operation: StructureOperation;
  previousOrder: readonly string[];
  bindings: readonly BindingSnapshot[];
};
type MutationSession = {
  mode: Ctx2NotificationMode;
  /** Shared *prefix*; changed session members remain independent sibling leaves. */
  causalChain: Ctx2CausalChain | null;
  changes: SessionChange[];
};

/** One public alias definition, also usable by evaluator and CLI help. */
export type CtxAlias = Readonly<{ name: string; path: string }>;

/**
 * Root aliases. `$name` is the documented generic shorthand for `ctx.name`;
 * the three `runtime.*` aliases override that shorthand. The other named
 * entries are commonly used instances of the generic rule, exposed for help.
 * Definitions are immutable and never cache Ctx2Node instances.
 */
const CTX_ALIASES: readonly CtxAlias[] = Object.freeze(
  [
    { name: 'ctx', path: 'ctx' },
    { name: '$', path: 'ctx' },
    { name: '$company', path: 'ctx.company' },
    { name: '$system', path: 'ctx.system' },
    { name: '$runtime', path: 'ctx.runtime' },
    { name: '$entities', path: 'ctx.runtime.entities' },
    { name: '$enums', path: 'ctx.runtime.enums' },
    { name: '$user', path: 'ctx.runtime.user' },
    { name: '$ui', path: 'ctx.ui' },
    { name: '$flow', path: 'ctx.flow' },
    { name: '$name', path: 'ctx.name' }, // Generic `$name` shorthand pattern.
  ].map((alias) => Object.freeze(alias)),
);

// API aliases select the owning request's platform runtime, never process-global state.
const CTX_API_ALIASES: readonly CtxAlias[] = Object.freeze(
  CTX_ALIASES.map((alias) => {
    if (alias.name === '$user') return Object.freeze({ name: '$user', path: '#api.user' });
    if (alias.name === '$runtime' || alias.name === '$entities' || alias.name === '$enums')
      return Object.freeze({ name: alias.name, path: '#api.platformRuntime' });
    return alias;
  }),
);

const ROOT_SHORTHAND = /^\$[A-Za-z_][A-Za-z0-9_]*$/;

/** Only an unquoted FIRST fragment can be an absolute-root alias. */
function isAliasName(key: CtxKey): key is string {
  return typeof key === 'string' && (key === 'ctx' || key === '$' || ROOT_SHORTHAND.test(key));
}

/** Module-private authorization for node creation and internal notifications. */
const CTX2_INTERNAL = Symbol('CTX2 internal');

/** A JavaScript-style identifier at the beginning of a path segment. */
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*/;

/** An indexed or quoted path segment: [0], ["name"], or ['name']. */
const BRACKET = /^\[(\d+|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\]/;
/** Contextual selectors are resolved by Ctx2Host, never by the path parser. */
const SELECTOR = /^#(?:[A-Za-z_][A-Za-z0-9_]*)?/;

/**
 * Decode a single-quoted path member, including supported backslash escapes.
 * Returns null for a malformed escape instead of resolving a different key.
 * Double-quoted members are decoded separately using JSON.parse().
 */
function singleQuotedValue(text: string): string | null {
  let value = '';
  for (let i = 1; i < text.length - 1; i++) {
    const c = text[i];

    // Append literal characters; a backslash starts an escape sequence.
    if (c !== '\\') {
      value += c;
      continue;
    }
    const escaped = text[++i];
    if (escaped === undefined) return null;

    // Handle the supported one-character escapes.
    const simple: Record<string, string> = {
      n: '\n',
      r: '\r',
      t: '\t',
      b: '\b',
      f: '\f',
      v: '\v',
      '0': '\0',
      "'": "'",
      '"': '"',
      '\\': '\\',
    };
    if (Object.prototype.hasOwnProperty.call(simple, escaped)) {
      value += simple[escaped];
    } else if (escaped === 'u' || escaped === 'x') {
      // Decode a fixed-width Unicode/hex character escape.
      const length = escaped === 'u' ? 4 : 2;
      const hex = text.slice(i + 1, i + 1 + length);
      if (hex.length !== length || !/^[0-9a-fA-F]+$/.test(hex)) return null;
      value += String.fromCharCode(parseInt(hex, 16));
      i += length;
    } else {
      // Unknown escape syntax is not silently accepted.
      return null;
    }
  }
  return value;
}

/**
 * Extract exactly one path fragment; leave the remainder for the next node.
 * Preserve a separating dot in `remaining`: the recursive getNode() call
 * uses it to treat the next fragment as a literal child, not another alias.
 * `bare` is false for bracketed names, which are always literal children.
 */
function extractFromPath(path: string): { key: CtxKey; remaining: string; bare: boolean } | null {
  const source = path;
  let bare = true;

  let key: CtxKey;
  let length: number;
  if (source.startsWith('[')) {
    const match = BRACKET.exec(source);
    if (!match) return null;
    const raw = match[1]!;
    if (/^\d+$/.test(raw)) {
      const index = Number(raw);
      if (!Number.isSafeInteger(index)) return null;
      key = index;
    } else if (raw[0] === '"') {
      try {
        key = JSON.parse(raw) as string;
      } catch {
        return null;
      }
    } else {
      const value = singleQuotedValue(raw);
      if (value === null) return null;
      key = value;
    }
    length = match[0].length;
    bare = false;
  } else {
    const match = (source.startsWith('#') ? SELECTOR : IDENTIFIER).exec(source);
    if (!match) return null;
    key = match[0];
    length = match[0].length;
  }

  const rest = source.slice(length);
  if (!rest) return { key, remaining: '', bare };
  if (rest.startsWith('[')) return { key, remaining: rest, bare };
  // A dot must be followed by an identifier; reject trailing/repeated dots.
  if (rest.startsWith('.') && (IDENTIFIER.test(rest.slice(1)) || SELECTOR.test(rest.slice(1)))) {
    return { key, remaining: rest, bare };
  }
  return null;
}

/**
 * Normalize an absolute subscription path without looking up actual nodes.
 * This allows watching a path BEFORE the corresponding node is created, and
 * ensures equivalent aliases and bracket notations share the same map key.
 *
 * A subscription path must begin with `ctx`, `$`, or a `$name` alias.
 * Contextual `#` selectors and relative paths require a starting node and
 * are deliberately not accepted as persistent path subscriptions.
 */
function canonicalSubscriptionPath(path: string): string {
  let source = path.trim();
  if (!source || source.startsWith('.')) {
    throw new Error('Subscription path must be absolute');
  }

  const first = extractFromPath(source);
  if (!first?.bare || !isAliasName(first.key)) {
    throw new Error('Subscription path must start with a root alias');
  }

  // Convert only the FIRST fragment into its canonical root location. Later
  // `$`-like property names are ordinary children, never nested aliases.
  const fixed = CTX_ALIASES.find((alias) => alias.name === first.key);
  const prefix =
    first.key === 'ctx' || first.key === '$' ? 'ctx' : (fixed?.path ?? `ctx.${first.key.slice(1)}`);
  let canonical = prefix;
  source = first.remaining;

  while (source) {
    // The leading dot is the recursive path separator, not part of the key.
    if (source.startsWith('.')) source = source.slice(1);
    const fragment = extractFromPath(source);
    if (
      !fragment ||
      (typeof fragment.key === 'string' && fragment.key.startsWith('#') && fragment.bare)
    ) {
      throw new Error('Invalid subscription path');
    }
    const key = fragment.key;
    // Match Ctx2Node.getPath() exactly, including quoted names and numeric
    // indices. A prefix such as `ctx.a` never accidentally matches `ctx.ab`.
    canonical += pathFragment(key);
    source = fragment.remaining;
  }
  return canonical;
}

/** Canonical encoding of one physical path fragment. */
function pathFragment(key: CtxKey): string {
  return typeof key === 'number'
    ? `[${key}]`
    : /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
      ? `.${key}`
      : `[${JSON.stringify(key)}]`;
}

/** Keys of an already normalized absolute address, excluding the root. */
function addressKeys(path: string): CtxKey[] {
  const keys: CtxKey[] = [];
  let rest = path.slice(3);
  while (rest) {
    const part = extractFromPath(rest.startsWith('.') ? rest.slice(1) : rest)!;
    keys.push(part.key);
    rest = part.remaining;
  }
  return keys;
}

/** Match a registered address to an ancestor of a captured physical route. */
function routeMatch(keys: readonly CtxKey[], route: readonly RouteEntry[]): number {
  if (keys.length >= route.length) return -1;
  for (let i = 0; i < keys.length; i++) {
    const entry = route[i + 1]!;
    const key = keys[i]!;
    if (key !== entry.key && !(typeof key === 'number' && key === entry.position)) return -1;
  }
  return keys.length;
}

/**
 * Prepared projection for EXPLICIT population only. Keeping a node's own
 * JavaScript `value` beside its independent `children` is intentional: the
 * source object or array is NOT a live view of the CTX2 child-node hierarchy.
 * Preparation completes before any target node is touched, so a cyclic input
 * or a throwing property getter cannot leave a half-constructed subtree.
 */
// Only explicitly reconciled containers carry shape, not an opaque JS value.
// A numeric shape is the array length, including any trailing sparse slots.
type StructuralShape = 'object' | number;

type Projection = {
  value: CtxValue;
  shape?: StructuralShape;
  children: readonly (readonly [CtxKey, Projection])[];
  nameField?: string | undefined;
};

function prepareProjection(value: CtxValue, ancestors = new Set<object>()): Projection {
  if (value === null || typeof value !== 'object') return { value, children: [] };
  const expandable =
    Array.isArray(value) ||
    Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null;
  // Date, Map, Set and class instances remain opaque node values; plain
  // objects and arrays alone are explicitly projected into child nodes.
  if (!expandable) return { value, children: [] };
  if (ancestors.has(value)) throw new Error('Cyclic root factory projection');
  ancestors.add(value);
  try {
    const members: [CtxKey, CtxValue][] = [];
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        if (i in value) members.push([i, value[i]]);
      }
    } else {
      members.push(...Object.entries(value));
    }
    return {
      value,
      children: members.map(([key, child]) => [key, prepareProjection(child, ancestors)]),
    };
  } finally {
    ancestors.delete(value);
  }
}

/** Convert the prepared projection to a single structural representation. */
function structuralProjection(projection: Projection): Projection {
  const { value, children, nameField } = projection;
  if (value === null || typeof value !== 'object') return projection;
  if (
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  ) {
    throw new Error('Structural CTX2 population requires plain objects or arrays');
  }
  return {
    value: undefined,
    shape: Array.isArray(value) ? (nameField === undefined ? value.length : 0) : 'object',
    children: children.map(([key, member]) => [key, structuralProjection(member)] as const),
    nameField,
  };
}

/**
 * Persistent, autonomous CTX2 node.
 *
 * Each node owns its value, semantic Type/Kind, parent relationship and child
 * node index. Value arrays are independent of the child-node collection.
 * Internal properties are JavaScript-private; callers use methods only.
 * Existing node instances survive value changes; deletion removes nodes.
 */
export class Ctx2Node {
  /** Owning tree; null once this node is undergoing or has completed deletion. */
  #tree: Ctx2 | null;
  /** Hierarchical parent; null for the root and after physical deletion. */
  #parent: Ctx2Node | null;
  /** Key within the parent; null only for the root in the normal tree. */
  #key: CtxKey | null;
  /** This node's own JavaScript value, unrelated to its child-node map. */
  #value!: CtxValue;
  /** Explicit reconciliation shape; named arrays derive length from ordered children. */
  #shape: StructuralShape | undefined;
  /** Optional semantic Type; otherwise getType() uses the JavaScript Type. */
  readonly #type: string | null;
  /** Optional semantic classification of this node. */
  readonly #kind: string | null;
  /** Allocated only when the node first receives a child. */
  #children?: Map<CtxKey, Ctx2Node>;
  /** Only named-collection parents allocate an ordering instance. */
  #ordering: Ctx2Ordering | null = null;
  #resetting = false;

  /**
   * Create a node only through CTX2 operations (module-private authorization).
   * Check the key once, and initialize the value through setValue() silently.
   */
  constructor(
    token: typeof CTX2_INTERNAL,
    tree: Ctx2,
    parent: Ctx2Node | null,
    key: CtxKey | null,
    value: CtxValue = undefined,
    type: string | null = null,
    kind: string | null = null,
  ) {
    if (token !== CTX2_INTERNAL) throw new Error('Ctx2Node creation is internal');
    if (parent === null) {
      if (key !== null) throw new Error('Root key must be null');
    } else if (
      typeof key !== 'string' &&
      !(typeof key === 'number' && Number.isSafeInteger(key) && key >= 0)
    ) {
      throw new Error(`Invalid child key: ${String(key)}`);
    }

    this.#tree = tree;
    this.#parent = parent;
    this.#key = key === 0 ? 0 : key; // Normalize negative zero for numeric keys.
    this.#type = type;
    this.#kind = kind;
    this.setValue(value, CTX2_INTERNAL); // No event for a not-yet-registered node.
  }

  /** Return this node's own value, not its descendants' values. */
  getValue(): CtxValue {
    return this.#value;
  }

  /**
   * Change ONLY this node's own JavaScript value. Neither descendants nor the
   * immutable Type/Kind are changed. JavaScript object/array values are never
   * interpreted as child nodes (explicit populate() or reconcile() handles
   * projection). A direct value write ends any explicit structural projection
   * at this node; descendants remain independent.
   *
   * `Object.is` suppresses identical primitive values and repeated references;
   * it does NOT deep-compare object contents. A no-op does not advance revision
   * or notify subscribers. Before committing a public write, block a return
   * to the original full path of the active synchronous reactive cascade.
   *
   * The guard covers every path in the immutable active branch, including
   * ordinary subscriber writes; the explicitly declared calculation output is
   * the sole permitted already-appended target in its evaluation scope.
   * The module-private token is used ONLY for constructor initialization.
   * Every public value mutation emits its own event unless an explicitly
   * consolidated outer publication scope captures the event.
   */
  setValue(value: CtxValue, token?: typeof CTX2_INTERNAL): void {
    this.#writeValue(value, undefined, token);
  }

  /** Reevaluate dependents when external data represented by this value changes. */
  invalidateValue(): void {
    const tree = this.#requireTree();
    const path = this.getPath();
    if (!tree.isOriginReturn(CTX2_INTERNAL, path))
      tree.notify(CTX2_INTERNAL, { action: 'set', path }, this);
  }

  #writeValue(value: CtxValue, shape?: StructuralShape, token?: typeof CTX2_INTERNAL): void {
    const tree = this.#requireTree();
    // Validate liveness first, even if the requested value happens to match.
    if (Object.is(this.#value, value) && this.#shape === shape) return;
    // Public writes check the complete active causal branch and publish their
    // own events. Only not-yet-registered constructor initialization is silent.
    const path = token === CTX2_INTERNAL ? null : this.getPath();
    if (path !== null && tree.isOriginReturn(CTX2_INTERNAL, path)) return;
    const previous = this.#value;
    this.#value = value;
    this.#shape = shape;
    if (path !== null) {
      tree.accountValueStatistics(CTX2_INTERNAL, previous, value);
      // Individual publication is synchronous: direct/ancestor observers may
      // start nested mutations here. A consolidated scope captures this write
      // instead and publishes it at the next boundary or session completion.
      tree.notify(CTX2_INTERNAL, { action: 'set', path }, this);
    }
  }

  /** Validate a batch member before ANY value in that batch is changed. */
  assertWritable(token: typeof CTX2_INTERNAL): void {
    if (token !== CTX2_INTERNAL) throw new Error('CTX2 batch validation is internal');
    this.#requireTree();
  }

  /** Return the declared Type, explicit structural shape, or own JavaScript type. */
  getType(): string {
    return (
      this.#type ??
      (this.#shape === undefined ? this.getJSType() : this.#shape === 'object' ? 'object' : 'array')
    );
  }

  /** Compute the JavaScript value category without storing redundant state. */
  getJSType(): string {
    if (this.#value === null) return 'null';
    if (Array.isArray(this.#value)) return 'array';
    return typeof this.#value;
  }

  /** Return this node's semantic Kind, if one was supplied. */
  getKind(): string | null {
    return this.#kind;
  }
  /** Return the key identifying this node within its parent. */
  getName(): CtxKey | null {
    return this.#key;
  }
  /** Return the parent node directly, without a tree search. */
  getParent(): Ctx2Node | null {
    return this.#parent;
  }

  /**
   * Derive the absolute path by following parent references up to the root.
   * Numeric keys use brackets; identifier strings use dots; other strings
   * are JSON-quoted in brackets. No reverse traversal of the tree is needed.
   * A physically deleted node has no path; during its pre-delete callback
   * its parent link still exists and its path remains inspectable.
   */
  getPath(): string {
    if (!this.#tree && !this.#parent) throw new Error('Node has been deleted');
    const parts: string[] = [];
    let parent = this.#parent;
    let key = this.#key;
    while (parent !== null) {
      parts.push(pathFragment(key!));
      key = parent.#key;
      parent = parent.#parent;
    }
    return 'ctx' + parts.reverse().join('');
  }

  /** Find by canonical name/key, or by ordinal in a named collection. */
  getChild(key: CtxKey): Ctx2Node | null {
    if (this.#ordering && typeof key === 'number') {
      return this.#ordering.getAt(key) ?? null;
    }
    return this.#children?.get(key) ?? null;
  }

  /** Ordinals belong to the parent collection, not to individual child nodes. */
  #ordinal(): number | null {
    const ordering = this.#parent ? this.#parent.#ordering : null;
    return ordering ? ordering.ordinalOf(this) : null;
  }

  #firstChild(): Ctx2Node | undefined {
    return this.#ordering?.first() ?? this.#children?.values().next().value;
  }

  /** First structural child in collection order, without copying all children. */
  getFirstChild(): Ctx2Node | null {
    return this.#firstChild() ?? null;
  }

  /** Internal observation helpers: named mode is not inferred from the value. */
  hasNamedChildren(token: typeof CTX2_INTERNAL): boolean {
    if (token !== CTX2_INTERNAL) throw new Error('CTX2 addressing is internal');
    return this.#ordering !== null;
  }

  /** Capture one route with canonical names and current ordinal alternatives. */
  captureRoute(token: typeof CTX2_INTERNAL): readonly RouteEntry[] {
    if (token !== CTX2_INTERNAL) throw new Error('CTX2 addressing is internal');
    const nodes: Ctx2Node[] = [this];
    for (let node = this.#parent; node; node = node.#parent) nodes.push(node);
    let path = 'ctx';
    return nodes.reverse().map((node) => {
      if (node.#key !== null) path += pathFragment(node.#key);
      return { node, path, key: node.#key, position: node.#ordinal() };
    });
  }

  /** True for a collection itself or any node in its descendants. */
  #inNamedTopology(): boolean {
    if (this.#ordering !== null) return true;
    for (let node = this.#parent; node; node = node.#parent) {
      if (node.#ordering !== null) return true;
    }
    return false;
  }

  /**
   * Resolve from this node. A leading dot means the fragment is local;
   * otherwise an unquoted first fragment may be a root alias (`ctx`, `$`)
   * or a host-owned `#` selector. The extractor preserves dots for recursive
   * calls, so later fragments are always literal children. Empty returns this node.
   */
  getNode(path: string): Ctx2Node | null {
    // During pre-delete notifications the node remains linked and readable.
    // Once detached it can no longer resolve paths.
    if (!this.#tree && !this.#parent) return null;
    if (path === '') return this;
    let source = path.trim();
    if (!source) return null;
    const first = !source.startsWith('.');
    if (!first) source = source.slice(1);
    const fragment = extractFromPath(source);
    if (!fragment) return null;
    // A deleting node remains linked during its pre-delete notification.
    // Its nearest live ancestor still identifies the owning CTX2 tree.
    let tree = this.#tree;
    if (!tree && this.#parent) {
      for (let parent: Ctx2Node | null = this.#parent; parent && !tree; parent = parent.#parent)
        tree = parent.#tree;
    }
    const next =
      first && fragment.bare && typeof fragment.key === 'string' && fragment.key.startsWith('#')
        ? (tree?.getHost()?.resolveSelector(fragment.key, this) ?? null)
        : first && fragment.bare && isAliasName(fragment.key)
          ? (tree?.resolveAlias(fragment.key, this) ?? null)
          : this.getChild(fragment.key);
    return next ? next.getNode(fragment.remaining) : null;
  }

  /**
   * Return a NEW array of direct Ctx2Node references, not child values.
   * Copying the references prevents callers from modifying the internal map.
   */
  getChildren(): readonly Ctx2Node[] {
    return this.#ordering
      ? this.#ordering.children()
      : this.#children
        ? Array.from(this.#children.values())
        : [];
  }

  /**
   * Observe this node (or its canonical path) for one event type.
   * Descendants are included by default; exact-only observation is optional.
   * Registration lives in the owning Ctx2 registry: individual nodes retain
   * no subscriber fields. The returned closure is safe to call repeatedly.
   */
  subscribe(
    type: Ctx2SubscriptionType,
    listener: Ctx2Listener,
    options: Ctx2SubscriptionOptions = {},
  ): () => void {
    return this.#requireTree().subscribe(this, type, listener, options);
  }

  /**
   * Add a direct child without altering this node's own value.
   * A duplicate key is an error; numeric keys must be nonnegative safe ints.
   * The child is inserted before its 'add' notification is broadcast.
   */
  addChild(
    key: CtxKey,
    value: CtxValue = undefined,
    type: string | null = null,
    kind: string | null = null,
  ): Ctx2Node {
    const tree = this.#requireTree();

    // Preserve existing child identity: do not silently overwrite a child.
    // Key validation is centralized in the node constructor.
    if (this.#ordering && (typeof key !== 'string' || !key.length)) {
      throw new Error('Named collection children require nonempty string names');
    }
    this.#validateStructuralKey(key, this.#shape);
    if (this.#children?.has(key)) throw new Error(`Child already exists: ${String(key)}`);

    // Child nodes are distinct objects even if their #value references match.
    const child = new Ctx2Node(CTX2_INTERNAL, tree, this, key, value, type, kind);
    const before = this.#inNamedTopology()
      ? tree.captureStructure(CTX2_INTERNAL, this, {
          operation: 'insert',
          childPath: child.getPath(),
          position: this.#children?.size ?? 0,
        })
      : null;
    (this.#children ??= new Map()).set(key, child);
    this.#ordering?.append(child);
    tree.accountNodeStatistics(CTX2_INTERNAL, 'add', child.#key, child.#value);
    const structure = before ? tree.finishStructure(CTX2_INTERNAL, this, before) : undefined;
    tree.notify(CTX2_INTERNAL, { action: 'add', path: child.getPath() }, child, structure);
    return child;
  }

  /**
   * Delete a nonroot node and all descendants.
   *
   * Notify the current node FIRST, then call delete() recursively on each
   * child, and finally remove this node from its parent's child map.
   * Notification exceptions are collected and ignored by Ctx2.notify().
   * Root/already-deleted nodes return false; successful deletion returns true.
   */
  delete(): boolean {
    const tree = this.#tree;
    const parent = this.#parent;
    if (
      !tree ||
      !parent ||
      this.#resetting ||
      this.#hasDeletingAncestor() ||
      this.#hasDeletingDescendant()
    )
      return false;
    this.#deleteSubtree(tree);
    return true;
  }

  /** Internal child-first physical teardown, after each node's pre-delete event. */
  #deleteSubtree(tree: Ctx2): void {
    const parent = this.#parent!;
    // Capture the path while parent links are still intact. Making #tree null
    // prevents reentrant writes/deletes on this node during notification.
    const path = this.getPath();
    this.#tree = null;

    // Subscribers observe the node before its descendants are removed.
    // Their failures do not stop or roll back structural deletion.
    tree.notify(CTX2_INTERNAL, { action: 'deleting', path }, this);

    // Each descendant runs the same notification-before-removal sequence.
    // Respect named order, not Map insertion order. Read the live collection
    // each iteration; never revisit a child removed by a reentrant callback.
    while (this.#children?.size) {
      const child = this.#firstChild()!;
      child.#deleteSubtree(tree);
    }

    // Remove the node only after the entire descendant subtree is deleted.
    const namedTopology = parent.#inNamedTopology();
    const position =
      this.#ordinal() ??
      (namedTopology ? Array.from(parent.#children!.values()).indexOf(this) : -1);
    const before = namedTopology
      ? tree.captureStructure(CTX2_INTERNAL, parent, {
          operation: 'remove',
          childPath: path,
          position,
        })
      : null;
    const route = this.captureRoute(CTX2_INTERNAL);
    parent.#children?.delete(this.#key!);
    parent.#ordering?.remove(this);
    this.#parent = null;
    tree.accountNodeStatistics(CTX2_INTERNAL, 'remove', this.#key, this.#value);
    // One completed-removal event carries the old route and new positional bindings.
    const structure = before ? tree.finishStructure(CTX2_INTERNAL, parent, before) : undefined;
    try {
      tree.notify(CTX2_INTERNAL, { action: 'deleted', path }, this, structure, true, route);
    } finally {
      tree.forgetNodeSubscriptions(CTX2_INTERNAL, this);
    }
  }

  /** Reset a persistent container without exposing partially reset children to writers.
   * The optional first child is removed first (Flow keeps control until steps close).
   * No global lock: unrelated branches remain writable during notifications.
   */
  resetChildren(value: CtxValue, firstChild?: CtxKey): boolean {
    const tree = this.#tree;
    if (!tree || this.#resetting || this.#hasDeletingAncestor() || this.#hasDeletingDescendant())
      return false;
    const path = this.getPath();
    this.#resetting = true;
    try {
      const first = firstChild === undefined ? null : this.getChild(firstChild);
      if (first) first.#deleteSubtree(tree);
      while (this.#children?.size) this.#firstChild()!.#deleteSubtree(tree);
      if (!Object.is(this.#value, value) || this.#shape !== undefined) {
        const previous = this.#value;
        this.#value = value;
        this.#shape = undefined;
        tree.accountValueStatistics(CTX2_INTERNAL, previous, value);
        tree.notify(CTX2_INTERNAL, { action: 'set', path }, this);
      }
      return true;
    } finally {
      this.#resetting = false;
    }
  }

  /** A descendant's pre-delete callback cannot recursively delete its ancestor. */
  #hasDeletingDescendant(): boolean {
    for (const child of this.#children?.values() ?? []) {
      if (!child.#tree || child.#resetting || child.#hasDeletingDescendant()) return true;
    }
    return false;
  }

  /** Group synchronous mutations in this tree, not just this node's subtree. */
  mutate<T>(mode: Ctx2NotificationMode, work: () => T): T {
    return this.#requireTree().mutate(mode, work);
  }

  /** Import a projection. The target survives; replace controls children; nameField names array records. */
  populate(
    source: CtxValue,
    replace = false,
    mode?: Ctx2NotificationMode,
    nameField?: string,
  ): Ctx2Node {
    const tree = this.#requireTree();
    tree.mutate(mode ?? tree.getNotificationMode(), () => {
      // Preflight getters/cycles before changing any node ourselves. Reject a
      // conflicting session mode before even evaluating the source projection.
      const projection = Ctx2Node.#prepareNamed(
        prepareProjection(source),
        this,
        replace,
        nameField,
      );
      this.#validateProjectionTarget(projection, replace);
      this.#applyProjection(projection, replace);
    });
    return this;
  }

  /** Validate a structural value (and optional collection keys) before any writes. */
  static validateReconciliation(source: CtxValue, nameField?: string): void {
    structuralProjection(
      Ctx2Node.#prepareNamed(prepareProjection(source), undefined, false, nameField),
    );
  }

  /**
   * Reconcile structural data without replacing surviving nodes. Plain objects
   * and arrays have no own JS value; their shape and children are authoritative.
   * Uses the same projection, named ordering and notifications as populate().
   */
  reconcile(source: CtxValue, nameField?: string): Ctx2Node {
    const tree = this.#requireTree();
    tree.mutate('consolidated', () => {
      const prepared = structuralProjection(
        Ctx2Node.#prepareNamed(prepareProjection(source), this, false, nameField),
      );
      this.#validateProjectionTarget(prepared, false, true);
      this.#applyProjection(prepared, false, true);
    });
    return this;
  }

  /** Explicit container shape, independent of declared Field Type and own value. */
  getStructuralShape(): StructuralShape | undefined {
    return this.#shape;
  }

  /** Structural keys must be representable without loss in the live snapshot. */
  #validateStructuralKey(key: CtxKey, shape: StructuralShape | undefined): void {
    if (this.#ordering) return;
    if (shape === 'object' && typeof key !== 'string') {
      throw new Error('Invalid structural CTX2 object child');
    }
    if (
      typeof shape === 'number' &&
      (typeof key !== 'number' || !Number.isInteger(key) || key < 0 || key >= 0xffffffff)
    ) {
      throw new Error('Invalid structural CTX2 array child');
    }
  }

  /** Reconstruct explicitly reconciled values from live nodes, never a cached object. */
  snapshotValue(): CtxValue {
    if (this.#shape === undefined) return this.#value;
    if (this.#shape === 'object') {
      return Object.fromEntries(
        this.getChildren().map((child) => [String(child.getName()), child.snapshotValue()]),
      );
    }
    if (this.#ordering) return this.getChildren().map((child) => child.snapshotValue());
    const result = new Array<CtxValue>(this.#shape);
    for (const child of this.getChildren()) {
      const key = child.getName();
      if (typeof key !== 'number' || key >= 0xffffffff)
        throw new Error('Invalid structural CTX2 array child');
      result[key] = child.snapshotValue();
    }
    return result;
  }

  /** Prepare addressing and validate the complete projection before writes. */
  static #prepareNamed(
    projection: Projection,
    target: Ctx2Node | undefined,
    replace: boolean,
    requested?: string,
  ): Projection {
    if (requested !== undefined && (typeof requested !== 'string' || !requested.length)) {
      throw new Error('Invalid CTX2 population naming field');
    }
    const previous = target ? target.#ordering?.nameField : undefined;
    const field = requested ?? (Array.isArray(projection.value) || !replace ? previous : undefined);
    if (field !== undefined && !Array.isArray(projection.value)) {
      throw new Error('Named population requires an array');
    }
    if (!replace && previous !== field && (target ? (target.#children?.size ?? 0) : 0) > 0) {
      throw new Error('Cannot merge incompatible CTX2 collection addressing');
    }
    if (!replace && previous !== undefined && previous !== field) {
      throw new Error('Cannot change CTX2 collection naming field during merge');
    }
    const names = new Set<CtxKey>();
    const children = projection.children.map(([key, member]) => {
      let name = key;
      if (field !== undefined) {
        const id = member.children.find(([k]) => k === field)?.[1].value;
        if (!(
          (typeof id === 'string' && id.length > 0) ||
          (typeof id === 'number' && Number.isSafeInteger(id))
        )) {
          throw new Error(`Missing or invalid CTX2 collection name field: ${field}`);
        }
        name = String(id);
        if (names.has(name)) throw new Error(`Duplicate CTX2 collection name: ${name}`);
        names.add(name);
      }
      return [
        name,
        Ctx2Node.#prepareNamed(
          member,
          replace || !target ? undefined : target.#children?.get(name),
          replace,
        ),
      ] as const;
    });
    return { value: projection.value, children, nameField: field };
  }

  #validateProjectionTarget(projection: Projection, replace: boolean, reconcile = false): void {
    this.#requireTree();
    if ((replace || reconcile) && this.#hasDeletingDescendant())
      throw new Error('Cannot replace a deleting subtree');
    if (projection.nameField !== undefined && this.#hasDeletingDescendant())
      throw new Error('Cannot populate a deleting named subtree');
    if (!replace)
      for (const [key, member] of projection.children) {
        const child = this.#children?.get(key);
        if (child) child.#validateProjectionTarget(member, false, reconcile);
      }
  }

  /** Commit prepared children; matching names retain the original instances. */
  #applyProjection(projection: Projection, replace: boolean, reconcile = false): void {
    this.#validateProjectionTarget(projection, replace, reconcile);
    if (reconcile) {
      // Do not change topology around a causally suppressed shape/value write.
      if (
        (!Object.is(this.#value, projection.value) || this.#shape !== projection.shape) &&
        this.#requireTree().isOriginReturn(CTX2_INTERNAL, this.getPath())
      )
        return;
    } else {
      this.setValue(projection.value);
      this.#validateProjectionTarget(projection, replace);
    }
    if (replace) {
      for (const child of this.getChildren()) {
        if (!child.delete() && child.getParent() === this)
          throw new Error('Cannot replace a deleting subtree');
      }
    }
    if (reconcile) {
      const incoming = new Set(projection.children.map(([key]) => key));
      for (const child of this.getChildren()) {
        if (!incoming.has(child.getName()!) && !child.delete())
          throw new Error('Cannot reconcile a deleting CTX2 child');
      }
    }
    this.#requireTree();
    // Individual callbacks may have changed the target since preflight.
    if (this.#ordering?.nameField !== projection.nameField && (this.#children?.size ?? 0) > 0) {
      throw new Error('CTX2 collection addressing changed during population');
    }
    if (projection.nameField === undefined) {
      this.#ordering = null;
    } else if (this.#ordering?.nameField !== projection.nameField) {
      this.#ordering = new Ctx2Ordering(projection.nameField);
    }
    // Deletion observers see the previous compatible shape. Publish the new
    // shape only after obsolete children have been removed.
    if (reconcile) {
      // A deletion observer may have inserted another child using the old
      // shape. Never publish a shape that cannot represent the live keys.
      if (this.#shape !== projection.shape) {
        for (const key of this.#children?.keys() ?? []) {
          this.#validateStructuralKey(key, projection.shape);
        }
      }
      this.#writeValue(projection.value, projection.shape);
    }
    for (const [key, member] of projection.children) {
      let child = this.#children?.get(key);
      if (!child) child = this.addChild(key, member.value);
      child.#applyProjection(member, replace, reconcile);
    }
    if (projection.nameField !== undefined) {
      this.#requireTree();
      if (this.#ordering?.nameField !== projection.nameField)
        throw new Error('CTX2 collection addressing changed during population');
      const current = this.getChildren();
      const ordered: Ctx2Node[] = [];
      const included = new Set<Ctx2Node>();
      for (const [key] of projection.children) {
        const child = this.#children?.get(key);
        if (child) {
          ordered.push(child);
          included.add(child);
        }
      }
      for (const child of current) if (!included.has(child)) ordered.push(child);
      if (current.some((child, index) => child !== ordered[index])) {
        const tree = this.#requireTree();
        const before = tree.captureStructure(CTX2_INTERNAL, this, { operation: 'reorder' });
        this.#ordering!.reorder(ordered);
        const structure = tree.finishStructure(CTX2_INTERNAL, this, before);
        tree.notify(CTX2_INTERNAL, { action: 'structure', path: this.getPath() }, this, structure);
      }
    }
  }

  /** True while any enclosing subtree is being deleted. */
  #hasDeletingAncestor(): boolean {
    for (let parent = this.#parent; parent; parent = parent.#parent) {
      if (!parent.#tree || parent.#resetting) return true;
    }
    return false;
  }

  /** Reject writes to detached nodes or descendants of a deleting node. */
  #requireTree(): Ctx2 {
    if (!this.#tree || this.#resetting || this.#hasDeletingAncestor()) {
      throw new Error('Node has been deleted or is being deleted');
    }
    return this.#tree;
  }
}

/**
 * Minimal CTX2 owner, root aliases and path-resolution facade.
 * No alias node copies or cached node references. Contextual `#` selectors
 * are delegated to the optional host.
 */
export class Ctx2 {
  /** The one root node; replacing it is not supported. */
  #root: Ctx2Node;
  /** Exactly two incremental whole-tree logical indicators. */
  #statistics = new Ctx2Statistics();
  /** Optional ManatOS host, the sole authority for contextual selectors. */
  #host: Ctx2Host | null = null;
  /**
   * One registry for both node-identity and absolute-path subscriptions.
   * First key: a Ctx2Node instance OR a canonical `ctx...` string.
   * Second key: the event type (`*` is private, for the old global API).
   * Values are independent registrations, each with its own unsubscribe.
   */
  #subscriptions = new Map<Ctx2Node | string, Map<Ctx2RegisteredType, Set<Ctx2Registration>>>();
  /** Unique, monotonic registration ID. Never reuse IDs after unsubscribe. */
  #nextSubscriptionId = 0;
  /** One tree-wide FIFO of callback/event groups, in commit order. */
  #deferred: Array<Ctx2QueuedDelivery | null> = [];
  #deferredScheduled = false;
  /**
   * Tree-level monotonically increasing commit sequence, NOT a node version.
   * Each ordinary changed value advances it once; only explicitly consolidated
   * publication groups revisions. No-op writes do not advance the counter,
   * and unsubscribed changes still count.
   */
  #revision = 0;
  /** ONE authoritative synchronous causal branch; null outside event work. */
  #activeCausalChain: Ctx2CausalChain | null = null;
  /** Only explicit calculated-output scopes may write their already-appended last member. */
  #activeCalculatedOutput: string | null = null;
  /** A multi-input callback must select its true initiating member before writing. */
  #ambiguousEvent: CtxChange | null = null;

  /** Active synchronous scope only; callbacks execute outside a flushed scope. */
  #session: MutationSession | null = null;

  /** Omitted populate mode inherits the active session, otherwise individual. */
  getNotificationMode(): Ctx2NotificationMode {
    return this.#session?.mode ?? 'individual';
  }

  /**
   * Group notifications, not rollback: mutations happen immediately. Same-mode
   * nesting joins the outer session; a conflicting explicit mode is rejected.
   * A throwing body still publishes its already committed changes. Async work
   * must start a new session after awaiting; no session crosses an await.
   */
  mutate<T>(mode: Ctx2NotificationMode, work: () => T): T {
    if (mode !== 'individual' && mode !== 'consolidated')
      throw new Error('Invalid CTX2 notification mode');
    if (work.constructor.name === 'AsyncFunction')
      throw new Error('CTX2 mutation sessions must be synchronous');
    const run = (): T => {
      const result = work();
      if (result != null && typeof (result as { then?: unknown }).then === 'function') {
        throw new Error('CTX2 mutation sessions must be synchronous');
      }
      return result;
    };
    if (this.#session) {
      if (this.#session.mode !== mode) throw new Error('Conflicting CTX2 notification mode');
      return run();
    }
    const session: MutationSession = { mode, causalChain: this.#activeCausalChain, changes: [] };
    this.#session = session;
    try {
      return run();
    } finally {
      // Close before delivery, so subscriber mutations start independent scopes.
      this.#session = null;
      this.#flushSession(session);
    }
  }

  /** Populate the root through the same generic node operation. */
  populate(
    source: CtxValue,
    replace = false,
    mode?: Ctx2NotificationMode,
    nameField?: string,
  ): Ctx2Node {
    return this.#root.populate(source, replace, mode, nameField);
  }

  /** Publish one segment of a consolidated session; deletion is a boundary. */
  #flushSession(session: MutationSession): unknown[] {
    if (!session.changes.length) return [];
    const changes = session.changes.splice(0);
    // Keep operation order (including repeated writes), but list each path once.
    const paths = Object.freeze([...new Set(changes.map((change) => change.path))]);
    const records = Object.freeze(
      changes.map(({ action, path, structure }) =>
        Object.freeze({ action, path, ...(structure ? { structure } : {}) }),
      ),
    );
    const revision = ++this.#revision;
    const causality = this.#eventCausality(revision, paths, session.causalChain);
    const event: CtxChange = Object.freeze({
      action: 'batch',
      path: 'ctx',
      paths,
      changes: records,
      revision,
      ...causality,
    });
    // A callback may start its own mutation session; never append to the batch
    // being delivered or to a still-open outer session at a delete boundary.
    const previous = this.#session;
    this.#session = null;
    try {
      return this.#publish(event, changes);
    } finally {
      this.#session = previous;
    }
  }

  /** Build an initially childless root, with optional immutable Type/Kind. */
  constructor(value: CtxValue = undefined, type: string | null = null, kind: string | null = null) {
    this.#root = new Ctx2Node(CTX2_INTERNAL, this, null, null, value, type, kind);
    this.#statistics.attach(null, value);
  }

  /** O(1) frozen whole-tree logical snapshot, independent of subscriptions. */
  statistics(): Ctx2StatisticsSnapshot {
    return this.#statistics.snapshot();
  }

  /** Private-token-guarded accounting at successful physical attachment/detachment. */
  accountNodeStatistics(
    token: typeof CTX2_INTERNAL,
    action: 'add' | 'remove',
    key: CtxKey | null,
    value: CtxValue,
  ): void {
    if (token !== CTX2_INTERNAL) throw new Error('CTX2 statistics accounting is internal');
    if (action === 'add') this.#statistics.attach(key, value);
    else this.#statistics.detach(key, value);
  }

  /** Private-token-guarded own-value delta; no tree traversal or notifications. */
  accountValueStatistics(token: typeof CTX2_INTERNAL, previous: CtxValue, next: CtxValue): void {
    if (token !== CTX2_INTERNAL) throw new Error('CTX2 statistics accounting is internal');
    this.#statistics.change(previous, next);
  }

  /**
   * Read the latest logical commit revision. A listener should compare revision
   * numbers: nested synchronous callbacks can publish revision N+1 before a
   * different listener has finished receiving revision N.
   */
  getRevision(): number {
    return this.#revision;
  }

  /**
   * Derive legacy event views from ONE immutable causal chain. On a single
   * mutation append its changed path unless it is the declared output already
   * appended BEFORE evaluation. A multi-member event stores the shared prefix;
   * consumers select a particular changed member with withEventCause().
   */
  #eventCausality(
    revision: number,
    paths: readonly string[],
    active: Ctx2CausalChain | null,
  ): Pick<CtxChange, 'causalChain' | 'originPath' | 'originRevision' | 'calculationLineage'> {
    let causalChain: Ctx2CausalChain | null;
    if (!active) {
      causalChain = paths.length === 1 ? frozenCausalChain([{ path: paths[0]!, revision }]) : null;
    } else {
      const root = active[0]!;
      const realized =
        root.revision === undefined ? [{ path: root.path, revision }, ...active.slice(1)] : active;
      const last = realized[realized.length - 1]!.path;
      causalChain = frozenCausalChain(
        paths.length === 1 && paths[0] !== last ? [...realized, { path: paths[0]! }] : realized,
      );
    }
    const originPath = active ? causalChain![0]!.path : null;
    const originRevision = causalChain?.[0]?.revision ?? revision;
    const calculationLineage =
      causalChain && active
        ? Object.freeze(causalChain.slice(1).map((item) => item.path))
        : EMPTY_CALCULATION_LINEAGE;
    return { causalChain, originPath, originRevision, calculationLineage };
  }

  /** Temporarily activate one branch, restoring it even after reentrant errors. */
  #withChain<T>(chain: Ctx2CausalChain | null, calculatedOutput: string | null, work: () => T): T {
    const previousChain = this.#activeCausalChain;
    const previousOutput = this.#activeCalculatedOutput;
    const previousAmbiguous = this.#ambiguousEvent;
    this.#activeCausalChain = chain;
    this.#activeCalculatedOutput = calculatedOutput;
    this.#ambiguousEvent = null;
    try {
      const result = work();
      if (
        result !== null &&
        (typeof result === 'object' || typeof result === 'function') &&
        typeof (result as { then?: unknown }).then === 'function'
      ) {
        void Promise.resolve(result).catch(() => {
          /* A synchronous scope cannot own a Promise. */
        });
        throw new Error(
          'CTX2 causal work must be synchronous; explicitly restore cause after await',
        );
      }
      return result;
    } finally {
      this.#activeCausalChain = previousChain;
      this.#activeCalculatedOutput = previousOutput;
      this.#ambiguousEvent = previousAmbiguous;
    }
  }

  /**
   * Legacy/manual entry point: keep the OUTERMOST origin, never reroot a
   * nested cascade. With no committed event the first produced revision will
   * be used in event metadata; no fictional revision is invented.
   */
  withOriginPath<T>(path: string, work: () => T, originRevision?: number): T {
    const address = canonicalSubscriptionPath(path);
    if (
      originRevision !== undefined &&
      (!Number.isSafeInteger(originRevision) ||
        originRevision < 1 ||
        originRevision > this.#revision)
    ) {
      throw new Error('Invalid CTX2 originating event revision');
    }
    if (this.#activeCausalChain) return work();
    // Preserve this legacy convenience entry point, but never let a callback
    // reroot an ambiguous event onto a path that it did not actually change.
    if (this.#ambiguousEvent) return this.withEventCause(this.#ambiguousEvent, address, work);
    if (this.#session?.mode === 'consolidated')
      throw new Error('Establish CTX2 origin before a consolidated mutation session');
    const binding = this.#binding(address);
    if (binding.positional && !binding.node)
      throw new Error('Cannot establish an unresolved positional CTX2 origin');
    const canonical = binding.physicalPath ?? address;
    return this.#withChain(
      frozenCausalChain([
        { path: canonical, ...(originRevision === undefined ? {} : { revision: originRevision }) },
      ]),
      null,
      work,
    );
  }

  /**
   * Explicit calculation scope: the output is appended BEFORE evaluation,
   * and may write its own last node; reentrant subscribers may NOT write it
   * again. Ordinary subscribers inherit events automatically without calling
   * this method. Async *calculations* are not supported in this phase.
   */
  withCausalContext<T>(cause: Ctx2CausalSignature, work: () => T): T {
    if (!cause || typeof work !== 'function')
      throw new Error('CTX2 causal scope requires a signature and work');
    const root = canonicalSubscriptionPath(cause.originPath);
    if (
      !Number.isSafeInteger(cause.originRevision) ||
      cause.originRevision < 1 ||
      cause.originRevision > this.#revision
    )
      throw new Error('Invalid CTX2 causal origin revision');
    if (!Array.isArray(cause.calculationLineage))
      throw new Error('Invalid CTX2 causal calculation lineage');
    const binding = this.#binding(root);
    if (binding.positional && !binding.node)
      throw new Error('Cannot establish an unresolved positional CTX2 origin');
    const originPath = binding.physicalPath ?? root;
    const lineage = cause.calculationLineage.map((item) => canonicalSubscriptionPath(item));
    const paths = [originPath, ...lineage];
    if (new Set(paths).size !== paths.length)
      throw new Error('CTX2 causal calculation lineage contains a cycle');
    const chain = frozenCausalChain([
      { path: originPath, revision: cause.originRevision },
      ...lineage.map((path) => ({ path })),
    ]);
    if (this.#session?.mode === 'consolidated') {
      if (!sameCausalChain(this.#session.causalChain, chain))
        throw new Error('Cannot mix different CTX2 calculation causes in one consolidated session');
    }
    if (this.#activeCausalChain && !causalPrefix(this.#activeCausalChain, chain))
      throw new Error('Cannot change an active CTX2 calculation cause');
    return this.#withChain(chain, lineage.at(-1) ?? null, work);
  }

  /**
   * Select ONE actually changed member of an ambiguous batch. This does not
   * create an independent cause: it forks the original event's own immutable
   * causal branch and is valid for ordinary as well as calculated subscribers.
   */
  /** Select the real matched input from a multi-source event, with no invented origin. */
  #chainForEventSource(event: CtxChange, selected: string): Ctx2CausalChain {
    if (!event.paths.includes(selected))
      throw new Error('Selected CTX2 event cause is not a changed path');
    const base = event.causalChain;
    if (base === null) return frozenCausalChain([{ path: selected, revision: event.revision }]);
    if (base.at(-1)?.path === selected) return base;
    if (base.some((step) => step.path === selected))
      throw new Error('CTX2 causal cycle in selected batch member');
    return frozenCausalChain([...base, { path: selected }]);
  }

  withEventCause<T>(event: CtxChange, changedPath: string, work: () => T): T {
    if (!event || typeof work !== 'function')
      throw new Error('CTX2 event cause requires an event and work');
    const selected = canonicalSubscriptionPath(changedPath);
    if (!Number.isSafeInteger(event.revision) || event.revision > this.#revision)
      throw new Error('Invalid CTX2 event revision');
    const chain = this.#chainForEventSource(event, selected);
    if (this.#activeCausalChain && !causalPrefix(this.#activeCausalChain, chain))
      throw new Error('Cannot change an active CTX2 event cause');
    if (
      this.#session?.mode === 'consolidated' &&
      !sameCausalChain(this.#session.causalChain, chain)
    )
      throw new Error('Cannot mix different CTX2 event causes in one consolidated session');
    return this.#withChain(chain, null, work);
  }

  /** Deliberately start unrelated mutations from inside ANY subscriber/cascade. */
  withoutCausalContext<T>(work: () => T): T {
    if (typeof work !== 'function') throw new Error('CTX2 independent work callback required');
    if (this.#session?.mode === 'consolidated')
      throw new Error('Cannot mix independent and derived causes in one consolidated CTX2 session');
    return this.#withChain(null, null, work);
  }

  /**
   * Reject a mutation of ANY path already traversed on this causal branch.
   * Only the declared calculated output may write its own already-appended
   * last path inside the explicit calculation scope. This guards ordinary
   * B→C→B cycles as well as A→…→A; no arbitrary step limits.
   */
  isOriginReturn(token: typeof CTX2_INTERNAL, path: string): boolean {
    if (token !== CTX2_INTERNAL) throw new Error('CTX2 origin check is internal');
    if (this.#ambiguousEvent)
      throw new Error('Ambiguous CTX2 batch cause: select a changed path with withEventCause()');
    const chain = this.#activeCausalChain;
    return (
      chain !== null &&
      chain.some((step) => step.path === path) &&
      !(path === this.#activeCalculatedOutput && chain.at(-1)?.path === path)
    );
  }

  /**
   * Convenience for a validated, ORDERED sequence of ordinary child value
   * mutations, NOT an atomic multi-value transaction. Every changed child uses
   * its public setValue() and emits its own event/cascade immediately.
   *
   * Validate all keys and node ownership before the first write. Subsequent
   * subscriber callbacks may change or delete pending targets; each target is
   * rechecked at its turn. Previously committed values are never rolled back.
   * ReadonlyMap distinguishes numeric keys from quoted numeric strings.
   */
  setMembers(
    parent: Ctx2Node | string,
    values: ReadonlyMap<CtxKey, CtxValue> | Readonly<Record<string, CtxValue>>,
  ): boolean {
    const target = typeof parent === 'string' ? this.getNode(parent) : parent;
    if (!target) throw new Error('CTX2 batch parent not found');
    let owner: Ctx2Node | null = target;
    while (owner?.getParent()) owner = owner.getParent();
    if (owner !== this.#root) throw new Error('CTX2 batch parent belongs to another tree');
    target.assertWritable(CTX2_INTERNAL);

    const entries: [CtxKey, CtxValue][] =
      values instanceof Map
        ? Array.from(values.entries())
        : (Object.entries(values) as [CtxKey, CtxValue][]);
    const updates: Array<{ node: Ctx2Node; value: CtxValue }> = [];
    const seen = new Set<Ctx2Node>();
    for (const [key, value] of entries) {
      const node = target.getChild(key);
      if (!node) throw new Error(`CTX2 batch member does not exist: ${String(key)}`);
      node.assertWritable(CTX2_INTERNAL);
      if (seen.has(node)) throw new Error('Duplicate CTX2 batch member');
      seen.add(node);
      updates.push({ node, value });
    }

    let changed = false;
    for (const { node, value } of updates) {
      // Check at the turn, not during preflight: preceding subscribers may
      // have changed this value or deleted its node. No silent write path.
      node.assertWritable(CTX2_INTERNAL);
      if (Object.is(node.getValue(), value)) continue;
      if (this.isOriginReturn(CTX2_INTERNAL, node.getPath())) continue;
      node.setValue(value);
      changed = true;
    }
    return changed;
  }

  /** Return the persistent root node. */
  getRoot(): Ctx2Node {
    return this.#root;
  }

  /** Attach one host to this tree, without allowing competing host owners. */
  attachHost(host: Ctx2Host): void {
    if (this.#host && this.#host !== host) throw new Error('CTX2 already has a host');
    this.#host = host;
  }

  getHost(): Ctx2Host | null {
    return this.#host;
  }

  /** Expose immutable alias names and canonical paths to external consumers. */
  getAliases(): readonly CtxAlias[] {
    return this.#root.getChild('api') ? CTX_API_ALIASES : CTX_ALIASES;
  }

  /** Root aliases are global, except API `$user` which selects `#api.user`. */
  resolveAlias(name: string, from: Ctx2Node = this.#root): Ctx2Node | null {
    if (name === 'ctx' || name === '$') return this.#root;
    if (!ROOT_SHORTHAND.test(name)) return null;
    if (this.#root.getChild('api')) {
      const request = this.#host?.resolveSelector('#api', from);
      if (name === '$user') return request?.getChild('user') ?? null;
      if (name === '$runtime' || name === '$entities' || name === '$enums') {
        const platformId = request?.getChild('platformId')?.getValue();
        if (platformId !== null && typeof platformId !== 'string') return null;
        const runtime = this.#root.getChild(apiRuntimeBranchName(platformId));
        return name === '$runtime'
          ? (runtime ?? null)
          : (runtime?.getChild(name === '$entities' ? 'entities' : 'enums') ?? null);
      }
    }
    const fixed = CTX_ALIASES.find((alias) => alias.name === name);
    if (fixed && fixed.path !== 'ctx') return this.#root.getNode(fixed.path);
    return this.#root.getChild(name.slice(1));
  }

  /**
   * Resolve from the root, or from `start` for relative paths.
   * Absolute first-fragment aliases ignore `start`, including foreign nodes.
   */
  getNode(path: string, start: Ctx2Node = this.#root): Ctx2Node | null {
    const source = path.trim();
    const first = source.startsWith('.') ? null : extractFromPath(source);
    if (
      first?.bare &&
      isAliasName(first.key) &&
      !(
        ['$user', '$runtime', '$entities', '$enums'].includes(String(first.key)) &&
        this.#root.getChild('api')
      )
    ) {
      return this.#root.getNode(source);
    }
    // A relative starting node must belong to this CTX2 tree.
    let owner: Ctx2Node | null = start;
    while (owner?.getParent()) owner = owner.getParent();
    return owner === this.#root ? start.getNode(path) : null;
  }

  /**
   * Preserve the global observer API; optional async delivery only delays the
   * callback, never the mutation, revision, or construction of the frozen event.
   */
  subscribe(listener: Ctx2Listener, options?: Ctx2GlobalSubscriptionOptions): () => void;
  /** Observe a node instance by default, or its canonical path explicitly. */
  subscribe(
    target: Ctx2Node,
    type: Ctx2SubscriptionType,
    listener: Ctx2Listener,
    options?: Ctx2SubscriptionOptions,
  ): () => void;
  /** Observe a persistent path by default, or resolve its node once explicitly. */
  subscribe(
    target: string,
    type: Ctx2SubscriptionType,
    listener: Ctx2Listener,
    options?: Ctx2SubscriptionOptions,
  ): () => void;
  subscribe(
    targetOrListener: Ctx2Node | string | Ctx2Listener,
    typeOrOptions?: Ctx2SubscriptionType | Ctx2SubscriptionOptions,
    listener?: Ctx2Listener,
    options: Ctx2SubscriptionOptions = {},
  ): () => void {
    if (typeof targetOrListener === 'function') {
      if (listener !== undefined || typeof typeOrOptions === 'string') {
        throw new Error('Invalid global subscription arguments');
      }
      const globalOptions = typeOrOptions ?? {};
      if (
        globalOptions.targetType !== undefined ||
        globalOptions.includeDescendants !== undefined
      ) {
        throw new Error('Global CTX2 subscriptions always observe the entire tree');
      }
      return this.#register(this.#root, '*', targetOrListener, globalOptions);
    }
    if (
      typeOrOptions !== 'change' &&
      typeOrOptions !== 'deleting' &&
      typeOrOptions !== 'deleted' &&
      typeOrOptions !== 'add' &&
      typeOrOptions !== 'batch' &&
      typeOrOptions !== 'structure'
    ) {
      throw new Error(`Invalid CTX2 subscription type: ${String(typeOrOptions)}`);
    }
    if (typeof listener !== 'function') throw new Error('Subscription listener required');

    if (
      options.targetType !== undefined &&
      options.targetType !== 'node' &&
      options.targetType !== 'path'
    ) {
      throw new Error('Invalid CTX2 subscription targetType');
    }
    if (
      options.includeDescendants !== undefined &&
      typeof options.includeDescendants !== 'boolean'
    ) {
      throw new Error('CTX2 subscription includeDescendants must be a boolean');
    }
    let target: Ctx2Node | string;
    if (typeof targetOrListener === 'string') {
      // A request-contextual alias has no process-global physical path.
      // Register against a request-owned Ctx2Node or its canonical address.
      if (
        this.#root.getChild('api') &&
        /^\$(?:user|runtime|entities|enums)(?=\.|\[|$)/.test(targetOrListener)
      ) {
        throw new Error(
          'API contextual alias subscriptions require a request-owned physical node/path',
        );
      }
      const path = canonicalSubscriptionPath(targetOrListener);
      if (options.targetType === 'node') {
        const node = this.getNode(path);
        if (!node) throw new Error(`Subscription node not found at ${path}`);
        target = node;
      } else {
        target = path;
      }
    } else {
      // Validate ownership before converting a node into a persistent path.
      let owner: Ctx2Node | null = targetOrListener;
      while (owner?.getParent()) owner = owner.getParent();
      if (owner !== this.#root) throw new Error('Subscription node is not in this CTX2 tree');
      target = options.targetType === 'path' ? targetOrListener.getPath() : targetOrListener;
    }
    return this.#register(target, typeOrOptions, listener, options);
  }

  /**
   * Return immutable, callback-free information about active registrations.
   * With an optional absolute path, include subscribers of that path and its
   * ancestors as well as watchers inside its subtree, as the legacy viewer
   * expects. Filtering uses whole path SEGMENTS, never raw string prefixes.
   * A path registration is visible even before its target node exists.
   * Node registrations are identified by their actual current node path;
   * physically deleted node registrations have already been retired.
   * Results are sorted by registration ID, not incidental registry traversal.
   */
  subscriptionInfo(path?: string): readonly Ctx2SubscriptionInfo[] {
    if (this.#root.getChild('api') && path && /^\$user(?=\.|\[|$)/.test(path)) {
      throw new Error('API $user inspection requires a request-owned physical path');
    }
    const inspected = path === undefined ? null : canonicalSubscriptionPath(path);
    const contains = (parent: string, child: string): boolean =>
      child === parent || child.startsWith(`${parent}.`) || child.startsWith(`${parent}[`);
    const resolvedInspected = inspected === null ? null : this.#physicalAddress(inspected);
    const result: Ctx2SubscriptionInfo[] = [];
    for (const [target, byType] of this.#subscriptions) {
      // A terminal synchronous callback can inspect the registry after detachment.
      if (typeof target !== 'string' && target !== this.#root && !target.getParent()) continue;
      const targetPath = typeof target === 'string' ? target : target.getPath();
      const resolvedTarget =
        typeof target === 'string' ? this.#physicalAddress(targetPath) : targetPath;
      const exact = inspected === targetPath || resolvedInspected === resolvedTarget;
      const ancestor =
        inspected !== null &&
        (contains(targetPath, inspected) || contains(resolvedTarget, resolvedInspected!));
      const descendant =
        inspected !== null &&
        (contains(inspected, targetPath) || contains(resolvedInspected!, resolvedTarget));
      if (inspected !== null && !ancestor && !descendant) continue;
      for (const [eventType, registrations] of byType) {
        for (const registration of registrations) {
          if (!registration.active) continue;
          // Exact-only ancestors cannot observe the inspected location.
          // Registrations at or below it remain useful in subtree inspection.
          if (inspected !== null && !exact && ancestor && !registration.includeDescendants)
            continue;
          result.push(
            Object.freeze({
              id: registration.id,
              label: registration.label,
              target: targetPath,
              targetType: typeof target === 'string' ? ('path' as const) : ('node' as const),
              eventType,
              async: registration.async,
              includeDescendants: registration.includeDescendants,
            }),
          );
        }
      }
    }
    result.sort((a, b) => a.id - b.id);
    return Object.freeze(result);
  }

  /**
   * Register independently even when the same callback is registered twice:
   * each returned closure deactivates ONLY its own registration. The registry
   * is centralized in Ctx2; Ctx2Node instances need no subscriber property.
   *
   * The optional global subscribe(listener) uses the private `*` type to
   * receive all actions; typed registrations match one action family only.
   */
  #register(
    target: Ctx2Node | string,
    type: Ctx2RegisteredType,
    listener: Ctx2Listener,
    options: Ctx2SubscriptionOptions,
  ): () => void {
    // Validate metadata before editing the registry. Blank labels receive the
    // same stable subscriber-N default used by legacy CTX inspection.
    if (options.label !== undefined && typeof options.label !== 'string') {
      throw new Error('CTX2 subscription label must be a string');
    }
    const id = ++this.#nextSubscriptionId;
    const label = options.label?.trim() || `subscriber-${id}`;
    let byType = this.#subscriptions.get(target);
    if (!byType) {
      byType = new Map();
      this.#subscriptions.set(target, byType);
    }
    let registrations = byType.get(type);
    if (!registrations) {
      registrations = new Set();
      byType.set(type, registrations);
    }
    const registration: Ctx2Registration = {
      id,
      label,
      listener,
      active: true,
      async: options.async === true,
      includeDescendants: options.includeDescendants ?? true,
    };
    registrations.add(registration);
    const entrySet = registrations;
    const typeIndex = byType;

    return () => {
      // Idempotent unsubscribe, including when invoked from inside delivery.
      // `active` is checked again by notify(), so already-collected pending
      // registrations can be cancelled before their turn to run.
      if (!registration.active) return; // Safe when called more than once.
      registration.active = false;
      // Cancel only THIS registration's pending deliveries. Shared delivery
      // markers allow another still-active registration of the same callback
      // to deliver that event once; the microtask checks active before calls.
      entrySet.delete(registration);
      if (entrySet.size === 0) {
        typeIndex.delete(type);
        if (typeIndex.size === 0) this.#subscriptions.delete(target);
      }
    };
  }

  /** Translate the existing prefix, preserving any still-unresolved suffix.
   * Diagnostics must find an ancestor observer even for an absent child.
   */
  #physicalAddress(path: string): string {
    let node: Ctx2Node | null = this.#root;
    let physical = 'ctx';
    for (const key of addressKeys(path)) {
      node = node?.getChild(key) ?? null;
      physical += pathFragment(node ? node.getName()! : key);
    }
    return physical;
  }

  /** Resolve a registered address, distinguishing ordinal hops from numeric keys. */
  #binding(path: string): BindingSnapshot {
    let node: Ctx2Node | null = this.#root;
    let positional = false;
    for (const key of addressKeys(path)) {
      if (!node) break;
      if (typeof key === 'number' && node.hasNamedChildren(CTX2_INTERNAL)) positional = true;
      node = node.getChild(key);
    }
    return { path, node, physicalPath: node?.getPath() ?? null, positional };
  }

  /** Snapshot just the relevant registered addresses before a physical change.
   * Insert/remove are compact deltas; only reorder needs complete old/new order.
   */
  captureStructure(
    token: typeof CTX2_INTERNAL,
    parent: Ctx2Node,
    operation: StructureOperation,
  ): StructureSnapshot {
    if (token !== CTX2_INTERNAL) throw new Error('CTX2 structure is internal');
    const bindings: BindingSnapshot[] = [];
    const route = parent.captureRoute(CTX2_INTERNAL);
    const depth = route.length - 1;
    for (const target of this.#subscriptions.keys()) {
      if (typeof target !== 'string' || !/\[\d+\]/.test(target)) continue;
      const keys = addressKeys(target);
      // A child-list change can only affect paths traversing this parent.
      if (keys.length > depth && routeMatch(keys.slice(0, depth), route) === depth) {
        bindings.push(this.#binding(target));
      }
    }
    return {
      path: parent.getPath(),
      operation,
      bindings,
      previousOrder:
        operation.operation === 'reorder' ? parent.getChildren().map((node) => node.getPath()) : [],
    };
  }

  /** Compare actual instance bindings after the committed topology change. */
  finishStructure(
    token: typeof CTX2_INTERNAL,
    parent: Ctx2Node,
    before: StructureSnapshot,
  ): Ctx2StructureChange {
    if (token !== CTX2_INTERNAL) throw new Error('CTX2 structure is internal');
    const bindings: Ctx2StructureChange['bindings'][number][] = [];
    for (const previous of before.bindings) {
      const current = this.#binding(previous.path);
      if ((previous.positional || current.positional) && previous.node !== current.node) {
        bindings.push(
          Object.freeze({
            path: previous.path,
            previousPath: previous.physicalPath,
            currentPath: current.physicalPath,
          }),
        );
      }
    }
    const base = { path: before.path, bindings: Object.freeze(bindings) };
    if (before.operation.operation === 'reorder') {
      return Object.freeze({
        ...base,
        operation: 'reorder',
        previousOrder: Object.freeze([...before.previousOrder]),
        currentOrder: Object.freeze(parent.getChildren().map((node) => node.getPath())),
      });
    }
    return Object.freeze({ ...base, ...before.operation });
  }

  /**
   * Publish one committed logical mutation through the CENTRAL Ctx2 registry.
   * The internal token ensures only sanctioned node/tree mutations can publish.
   *
   * `sources` identifies the affected node(s). Ordinary `setMembers()` emits
   * a separate notification for each changed child via its public `setValue`.
   * Inside explicit consolidation, capture add/set sources without a revision yet.
   * Otherwise snapshot absolute paths, allocate one revision and freeze the
   * payload before running any listener. A pre-delete event first flushes the
   * pending additions/sets while their node identities are still attached. Even a tree with no subscribers commits the
   * revision. An ordinary mutation supplies its own origin if no cascade is
   * active; a free-standing multi-source batch has no single origin (null).
   *
   * For every source, visit that node AND its ancestors. Check both identity
   * keys and canonical path keys, selecting the requested event type (or the
   * global `*` type). A batch collects all matches before delivery; a callback
   * runs at most once per logical event, even when registered at several paths.
   * Pending registrations retain an `active` bit so unsubscribe during delivery
   * cancels a not-yet-invoked callback; one failing callback cannot stop others.
   *
   * Synchronous delivery is reentrant; nested commits use newer revisions,
   * but some sync observers can see N+1 before N. Optional async subscribers
   * are queued before sync callbacks run, preserving FIFO by revision across deferred
   * registrations. Async callbacks restore their captured origin in try/finally.
   */
  notify(
    token: typeof CTX2_INTERNAL,
    change: { action: Ctx2MutationAction; path: string },
    sources: Ctx2Node | readonly Ctx2Node[],
    structure?: Ctx2StructureChange,
    immediate = false,
    capturedRoute?: readonly RouteEntry[],
  ): unknown[] {
    if (token !== CTX2_INTERNAL) throw new Error('CTX2 notification is internal');
    const affected = Array.isArray(sources)
      ? (sources as readonly Ctx2Node[])
      : [sources as Ctx2Node];
    const bindingCutoff = this.#nextSubscriptionId;
    const session = this.#session;
    if (
      session?.mode === 'consolidated' &&
      change.action !== 'deleting' &&
      change.action !== 'deleted' &&
      !immediate
    ) {
      for (const node of affected) {
        session.changes.push({
          node,
          action: change.action,
          path: node.getPath(),
          route: node.captureRoute(CTX2_INTERNAL),
          ...(structure ? { structure, bindingCutoff } : {}),
        });
      }
      return [];
    }
    // Pre-delete callbacks must run while the node is still attached. Flush
    // previously committed additions/sets first, preserving event chronology.
    // The deleting node is already marked non-writable by #deleteSubtree.
    const boundaryErrors =
      session && (change.action === 'deleting' || change.action === 'deleted' || immediate)
        ? this.#flushSession(session)
        : [];
    // Paths must be captured before a delete physically detaches its source.
    // For batches, this is the exact list of children whose own values changed.
    const paths = Object.freeze(
      affected.map((node) => (capturedRoute ? change.path : node.getPath())),
    );
    const revision = ++this.#revision;
    const causality = this.#eventCausality(revision, paths, this.#activeCausalChain);
    const event: CtxChange = Object.freeze({
      action: change.action,
      path: change.path,
      revision,
      paths,
      ...causality,
      ...(structure ? { structure } : {}),
    });
    if (this.#subscriptions.size === 0) return boundaryErrors;
    // Deliver delete (and all ordinary individual events) outside a session:
    // reentrant subscriber operations are independent of the producer scope.
    const previous = this.#session;
    this.#session = null;
    try {
      return boundaryErrors.concat(
        this.#publish(
          event,
          affected.map((node) => ({
            node,
            action: change.action,
            path: capturedRoute ? change.path : node.getPath(),
            route: capturedRoute ?? node.captureRoute(CTX2_INTERNAL),
            ...(structure ? { structure, bindingCutoff } : {}),
          })),
        ),
      );
    } finally {
      this.#session = previous;
    }
  }

  /** Shared dispatcher: match each source against its own operation type. */
  #publish(event: CtxChange, sources: readonly MutationSource[]): unknown[] {
    // Mutations are committed independently of whether anybody is listening.
    // A subscriber cannot rewrite a frozen event or its paths to mislead peers.
    if (this.#subscriptions.size === 0) return [];

    // Match operation types and actual positional binding changes, plus batch
    // and global observers. Ordinary additions do not imply value changes.
    const pending: Array<{ registration: Ctx2Registration; sourcePath: string }> = [];
    const collect = (
      target: Ctx2Node | string,
      type: Ctx2SubscriptionType,
      exact: boolean,
      sourcePath: string,
      cutoff = Infinity,
    ): void => {
      const byType = this.#subscriptions.get(target);
      if (!byType) return;
      const types: Ctx2RegisteredType[] = [type, '*'];
      if (event.action === 'batch') types.push('batch');
      for (const registeredType of types) {
        const registrations = byType.get(registeredType);
        if (!registrations) continue;
        for (const registration of registrations) {
          if (registration.id <= cutoff && (exact || registration.includeDescendants))
            pending.push({ registration, sourcePath });
        }
      }
    };

    // Canonical and alternate addresses share the same registry. Captured
    // routes preserve historical addressing across consolidated mutations.
    // Only registered numeric addresses need alternate matching; do not
    // enumerate the combinatorial set of mixed named/ordinal path strings.
    const indexed: Array<{ path: string; keys: CtxKey[] }> = [];
    if (sources.some((source) => source.route.some((entry) => entry.position !== null))) {
      for (const target of this.#subscriptions.keys()) {
        if (typeof target === 'string' && /\[\d+\]/.test(target))
          indexed.push({ path: target, keys: addressKeys(target) });
      }
    }
    const collectRoute = (
      route: readonly RouteEntry[],
      type: Ctx2SubscriptionType,
      sourcePath: string,
    ): void => {
      for (let i = route.length - 1; i >= 0; i--) {
        const entry = route[i]!;
        const exact = i === route.length - 1;
        collect(entry.node, type, exact, sourcePath);
        collect(entry.path, type, exact, sourcePath);
      }
      if (route.some((entry) => entry.position !== null)) {
        for (const { path, keys } of indexed) {
          const match = routeMatch(keys, route);
          if (match >= 0 && path !== route[match]!.path)
            collect(path, type, match === route.length - 1, sourcePath);
        }
      }
    };
    for (const source of sources) {
      const type = source.action === 'set' ? 'change' : source.action;
      collectRoute(source.route, type, source.path);
      if (source.structure) {
        // An insertion's structural target is its parent, not the new child.
        if (source.action === 'add' || source.action === 'deleted')
          collectRoute(source.route.slice(0, -1), 'structure', source.path);
        // These registered addresses changed their actual resolved instance.
        // They are exact binding changes, independent of descendant options.
        for (const binding of source.structure.bindings)
          collect(binding.path, 'change', true, source.path, source.bindingCutoff);
      }
    }

    // Group independent registrations by callback, preserving the first
    // matching callback order. A registration may occur under multiple batch
    // sources, so de-duplicate registrations by identity as well.
    const grouped = new Map<
      Ctx2Listener,
      {
        registrations: Set<Ctx2Registration>;
        sourcePaths: Set<string>;
      }
    >();
    for (const { registration, sourcePath } of pending) {
      if (!registration.active) continue;
      let group = grouped.get(registration.listener);
      if (!group) {
        group = { registrations: new Set(), sourcePaths: new Set() };
        grouped.set(registration.listener, group);
      }
      group.registrations.add(registration);
      group.sourcePaths.add(sourcePath);
    }

    // Queue each callback/event group once BEFORE invoking synchronous peers.
    // Reentrant commits append behind this revision, even across registrations.
    const deliveries: Ctx2QueuedDelivery[] = [];
    for (const { registrations, sourcePaths } of grouped.values()) {
      const queued: Ctx2QueuedDelivery = {
        event,
        delivered: false,
        registrations,
        sourcePaths: Object.freeze([...sourcePaths]),
      };
      deliveries.push(queued);
      if ([...registrations].some((registration) => registration.async)) this.#enqueueAsync(queued);
    }

    // A still-active synchronous registration wins; otherwise an eligible
    // deferred registration may deliver. Cancellation never affects peers.
    const errors: unknown[] = [];
    for (const queued of deliveries) {
      const selected = [...queued.registrations].find(
        (registration) => registration.active && !registration.async,
      );
      if (selected) {
        queued.delivered = true;
        this.#deliver(selected, event, queued.sourcePaths, errors);
      }
    }
    return errors;
  }

  /** Single scheduled drain; nested mutations append in commit order. */
  #enqueueAsync(queued: Ctx2QueuedDelivery): void {
    this.#deferred.push(queued);
    if (this.#deferredScheduled) return;
    this.#deferredScheduled = true;
    queueMicrotask(() => {
      try {
        for (let next = 0; next < this.#deferred.length; next++) {
          const delivery = this.#deferred[next]!;
          this.#deferred[next] = null; // Release consumed event/registration references.
          if (delivery.delivered) continue;
          const selected = [...delivery.registrations].find(
            (registration) => registration.active && registration.async,
          );
          if (selected) {
            delivery.delivered = true;
            this.#deliver(selected, delivery.event, delivery.sourcePaths);
          }
        }
      } finally {
        this.#deferred.length = 0;
        this.#deferredScheduled = false;
      }
    });
  }

  /**
   * Every subscriber receives the originating event's branch; ordinary writes
   * extend it exactly as calculated writes do. A multi-input event has no
   * unambiguous leaf: use withEventCause() before publishing dependent writes.
   * Deferred delivery scopes apply only to its synchronous callback portion.
   */
  #deliver(
    registration: Ctx2Registration,
    event: CtxChange,
    sourcePaths: readonly string[],
    errors?: unknown[],
  ): void {
    const previousChain = this.#activeCausalChain;
    const previousOutput = this.#activeCalculatedOutput;
    const previousAmbiguous = this.#ambiguousEvent;
    try {
      // A deduplicated callback reached through exactly one changed input
      // knows its cause, even if the event itself includes other inputs.
      // Truly broad or multiply matched callbacks must select with withEventCause().
      const unambiguous = sourcePaths.length === 1 && event.paths.includes(sourcePaths[0]!);
      this.#activeCausalChain = unambiguous
        ? this.#chainForEventSource(event, sourcePaths[0]!)
        : null;
      this.#activeCalculatedOutput = null;
      this.#ambiguousEvent = unambiguous ? null : event;
      const result: unknown = registration.listener(event);
      if (result !== null && (typeof result === 'object' || typeof result === 'function')) {
        void Promise.resolve(result).catch(() => {
          /* Isolate deferred subscriber failure. */
        });
      }
    } catch (error) {
      errors?.push(error);
    } finally {
      this.#activeCausalChain = previousChain;
      this.#activeCalculatedOutput = previousOutput;
      this.#ambiguousEvent = previousAmbiguous;
    }
  }

  /**
   * Retire subscriptions keyed by the physically removed Ctx2Node INSTANCE.
   * Pre-delete callbacks have already run while its path was inspectable;
   * those identity subscriptions must not bind to a later replacement node.
   * Canonical string-path subscriptions remain untouched and therefore survive
   * deletion/recreation. `registration.active = false` also cancels an already
   * collected but not-yet-invoked callback during a reentrant deletion.
   * Requiring the internal token prevents external subscription tampering.
   */
  forgetNodeSubscriptions(token: typeof CTX2_INTERNAL, node: Ctx2Node): void {
    if (token !== CTX2_INTERNAL) throw new Error('CTX2 subscription cleanup is internal');
    const byType = this.#subscriptions.get(node);
    if (!byType) return;
    for (const registrations of byType.values()) {
      for (const registration of registrations) {
        registration.active = false;
      }
      registrations.clear();
    }
    this.#subscriptions.delete(node);
  }
}
