/**
 * Step 9: expression dependency analysis and observation for CTX2.
 *
 * This is an AST-to-CTX2 bridge, NOT an evaluator or calculation engine.
 * It reuses the shared parser/traversal, existing Ctx2Node navigation, and the
 * existing Ctx2 subscription registry. It neither reads raw-object properties
 * as nodes nor creates new CTX2 nodes.
 */
import { appendContextPathMember, tokenizeContextPath } from '../context/context-path.js';
import { compileExpression } from '../expressions/parser.js';
import { expressionVariables } from '../expressions/variable-analysis.js';
import { expressionFunctions } from '../expressions/functions/registry.js';
import type {
  CompiledExpression,
  ExpressionFunctionRegistry,
  ExpressionPathMember,
  ExpressionVariableNode,
} from '../expressions/types.js';
import type { Ctx2, Ctx2Node, Ctx2SubscriptionType, CtxChange } from './ctx2.js';

export type Ctx2DependencyWatch = Readonly<{
  path: string;
  eventType: Ctx2SubscriptionType;
  includeDescendants: boolean;
}>;

export type Ctx2DependencyDiagnostic = Readonly<{
  variable: string;
  expression: string;
  message: string;
}>;

/** Immutable, conservative declaration of which CTX2 paths an AST reads. */
export type Ctx2DependencyPlan = Readonly<{
  expression: string;
  /** Primary resolved paths; dynamic selectors use their known static prefix. */
  dependencies: readonly string[];
  /** Registration plan including ancestor deletion and lexical-shadow watches. */
  watches: readonly Ctx2DependencyWatch[];
  /** Unresolved references are explicit; they never imply observing the whole CTX. */
  diagnostics: readonly Ctx2DependencyDiagnostic[];
}>;

export type Ctx2DependencyOptions = Readonly<{
  /** Expression lexical/contextual start. Defaults to its lifetime owner node. */
  scope?: Ctx2Node;
  /** Exclude lexical ancestor fallback, matching the evaluator's native resolution option. */
  relativeScopeOnly?: boolean;
  /** For compiled expressions produced with a non-default function registry. */
  functions?: ExpressionFunctionRegistry;
  label?: string;
  /** Optional consumer-owned authorization of every physical watch path.
   * Shared CTX2 has no ambient API identity; API supplies a bound policy. */
  authorizeWatch?: (watch: Ctx2DependencyWatch) => boolean;
}>;

export type Ctx2DependencyObserver = Readonly<{
  /** Latest resolution, refreshed after relevant mutations. */
  getPlan(): Ctx2DependencyPlan;
  dispose(): void;
  isDisposed(): boolean;
}>;

function membersOf(variable: ExpressionVariableNode): readonly ExpressionPathMember[] {
  return variable.members.map((raw) =>
    typeof raw === 'object' && raw.kind === 'resolved-path' ? raw.member : raw,
  );
}

function ownedBy(context: Ctx2, node: Ctx2Node): boolean {
  return context.getNode('', node) === node;
}

function compiledSource(
  input: string | CompiledExpression,
  functions: ExpressionFunctionRegistry | undefined,
): CompiledExpression {
  return typeof input === 'string'
    ? compileExpression(input, functions ? { functions } : {})
    : input;
}

/**
 * Static paths are evaluated as CTX2 NODE paths, not legacy raw JS properties.
 * Observe direct value changes and topology at the resolved address, the first
 * absent segment's creation, and deletion of any existing intermediate node.
 * The watches remain persistent so missing-but-well-formed paths can appear.
 */
export function analyzeCtx2ExpressionDependencies(
  context: Ctx2,
  owner: Ctx2Node,
  input: string | CompiledExpression,
  options: Ctx2DependencyOptions = {},
): Ctx2DependencyPlan {
  const scope = options.scope ?? owner;
  if (!ownedBy(context, owner) || !ownedBy(context, scope))
    throw new Error('CTX2 expression owner and scope must be live nodes in this tree');
  const compiled = compiledSource(input, options.functions);
  const functions = options.functions ?? expressionFunctions;
  const dependencies = new Set<string>();
  const watches = new Map<string, Ctx2DependencyWatch>();
  const diagnostics: Ctx2DependencyDiagnostic[] = [];

  const watch = (
    path: string,
    eventType: Ctx2SubscriptionType,
    includeDescendants = false,
  ): void => {
    const key = `${path}\u0000${eventType}\u0000${includeDescendants}`;
    const candidate = Object.freeze({ path, eventType, includeDescendants });
    if (options.authorizeWatch && !options.authorizeWatch(candidate)) {
      throw new Error('CTX2 dependency watch denied: outside owning request');
    }
    watches.set(key, candidate);
  };
  const diagnostic = (variable: string, message: string): void => {
    diagnostics.push(
      Object.freeze({
        variable,
        expression: compiled.source,
        message: `${message}: '${variable}' in expression '${compiled.source}'`,
      }),
    );
  };
  const watchStatic = (path: string): void => {
    dependencies.add(path);
    const keys = tokenizeContextPath(path);
    let node: Ctx2Node | null = context.getRoot();
    let prefix = 'ctx';
    for (const key of keys) {
      prefix = appendContextPathMember(prefix, key);
      const child: Ctx2Node | null = node?.getChild(key) ?? null;
      if (!child) {
        // First absent member: its addition is sufficient to reanalyze the
        // entire static tail; no CTX-wide or ancestor subtree fallback.
        watch(prefix, 'add');
        return;
      }
      watch(prefix, 'deleted');
      node = child;
    }
    for (const eventType of ['change', 'add', 'deleted', 'structure'] as const)
      watch(path, eventType, node?.getStructuralShape() !== undefined);
  };
  const watchDynamic = (path: string): void => {
    dependencies.add(path);
    // Only an explicitly compiled root-dynamic selector or a CTX function's
    // declared rootDependency reaches `ctx` here. This is NOT an unresolved-
    // variable fallback: unknown lexical names remain diagnosed and bounded.
    // A dynamic selector cannot be evaluated in Step 9. Watch its nearest
    // static subtree (which may explicitly be root) and its key AST separately.
    for (const eventType of ['change', 'add', 'deleted', 'structure'] as const)
      watch(path, eventType, true);
    // If even the prefix does not yet exist, observe its earliest creation.
    const keys = tokenizeContextPath(path);
    let node: Ctx2Node | null = context.getRoot();
    let prefix = 'ctx';
    for (const key of keys) {
      prefix = appendContextPathMember(prefix, key);
      const next: Ctx2Node | null = node?.getChild(key) ?? null;
      if (!next) {
        watch(prefix, 'add');
        break;
      }
      watch(prefix, 'deleted');
      node = next;
    }
  };
  const expandPath = (base: string, tail: readonly ExpressionPathMember[]): void => {
    let path = base;
    for (const member of tail) {
      if (typeof member !== 'string' && typeof member !== 'number') {
        watchDynamic(path);
        return;
      }
      path = appendContextPathMember(path, member);
    }
    watchStatic(path);
  };

  const expressionVar = (variable: ExpressionVariableNode): void => {
    const members = membersOf(variable);
    const first = members[0];
    const firstOriginal = variable.members[0];
    const optionalFirst =
      typeof firstOriginal === 'object' &&
      firstOriginal.kind === 'resolved-path' &&
      firstOriginal.optional;
    if (variable.absolute || first === '$') {
      // The parser expands generic `$name` aliases to ["$", "name", ...],
      // but special constructs such as `$entity.Name` expand into a DIFFERENT
      // AST route ["$", "entities", dynamic(entityName), "Name"]. Only use
      // source spelling to disambiguate a genuine `$name` versus `$.name`;
      // never override a synthetic route authored by the canonical parser.
      const aliasName = /^\$([A-Za-z_][A-Za-z0-9_]*)(?=\.|\[|$)/.exec(variable.path)?.[1];
      if (aliasName && members[1] === aliasName) {
        const alias = `$${aliasName}`;
        const declared = context.getAliases().find((entry) => entry.name === alias);
        if (
          context.getRoot().getChild('api') &&
          (alias === '$user' || alias === '$runtime' || alias === '$entities' || alias === '$enums')
        ) {
          // Contextual API aliases always expand to the actual request-owned
          // physical node; static global alias paths would cross platforms.
          const resolved = context.resolveAlias(alias, scope);
          if (!resolved) {
            if (!optionalFirst) diagnostic(variable.path, 'Unscoped API contextual alias');
            return;
          }
          expandPath(resolved.getPath(), members.slice(2));
        } else {
          const base =
            declared && alias !== '$name'
              ? declared.path
              : appendContextPathMember('ctx', aliasName);
          expandPath(base, members.slice(2));
        }
      } else {
        expandPath('ctx', members.slice(1));
      }
      return;
    }
    if (typeof first !== 'string') {
      diagnostic(variable.path, 'Unresolved CTX2 expression variable');
      return;
    }
    if (first === 'ctx') {
      // CTX2 alone reserves ctx as the canonical root alias. It cannot be
      // shadowed by a lexical child named ctx (unlike the record environment).
      expandPath('ctx', members.slice(1));
      return;
    }
    if (first.startsWith('#')) {
      const selected = scope.getNode(first);
      if (first === '#flowstep' || first === '#flow') {
        // A surface-owned #flowstep may be selected by currentStep and change
        // without moving the owner. This bounded Flow watch covers that case.
        let lexicalStep = false;
        if (first === '#flowstep' && selected) {
          for (let node: Ctx2Node | null = scope; node; node = node.getParent()) {
            if (node === selected) {
              lexicalStep = true;
              break;
            }
          }
        }
        if (!selected || (first === '#flowstep' && !lexicalStep)) watchDynamic('ctx.flow');
      }
      if (!selected) {
        if (first !== '#flow' && first !== '#flowstep' && !optionalFirst)
          diagnostic(variable.path, 'Unresolved CTX2 contextual selector');
        return;
      }
      expandPath(selected.getPath(), members.slice(1));
      return;
    }

    // Lexical fallback searches node -> ancestors, exactly as the shared
    // evaluator searches lexical scopes. A nearer PRESENT child shadows an
    // ancestor even when its own value is undefined. Observe missing nearer
    // candidates for later shadowing, without watching the entire CTX.
    const candidates: string[] = [];
    for (let node: Ctx2Node | null = scope; node; node = node.getParent()) {
      const candidate = appendContextPathMember(node.getPath(), first);
      if (node.getChild(first)) {
        for (const missing of candidates) watch(missing, 'add');
        expandPath(candidate, members.slice(1));
        return;
      }
      candidates.push(candidate);
      if (options.relativeScopeOnly) break;
    }
    for (const missing of candidates) watch(missing, 'add');
    // Optional navigation treats a missing first lexical member as null, not
    // as an unresolved-variable evaluation error. Still observe its creation.
    if (!optionalFirst) diagnostic(variable.path, 'Unresolved CTX2 lexical variable');
  };

  const variables = expressionVariables(compiled, (name, capability) => {
    if (capability !== 'ctx') return;
    const definition = functions[name];
    // The compiled AST retains parse-time function capabilities. Reject a
    // mismatched/missing custom registry instead of silently dropping an
    // implicit CTX dependency.
    if (definition?.capability !== 'ctx')
      throw new Error(
        `CTX function '${name}' needs its compilation registry for dependency analysis`,
      );
    if (!definition.rootDependencies)
      throw new Error(`CTX function '${name}' must declare rootDependencies`);
    for (const path of definition.rootDependencies) {
      if (!/^ctx(?:\.|\[|$)/.test(path))
        throw new Error(`CTX function '${name}' has noncanonical dependency '${path}'`);
      // A CTX-capable function can read arbitrary descendants of its declared
      // root (e.g. CurrentUiLevel traverses nested .level children). Observe
      // the bounded declared subtree, never an undeclared whole-CTX fallback.
      watchDynamic(path);
    }
  });
  variables.forEach(expressionVar);
  return Object.freeze({
    expression: compiled.source,
    dependencies: Object.freeze([...dependencies]),
    watches: Object.freeze([...watches.values()]),
    diagnostics: Object.freeze(diagnostics),
  });
}

/**
 * Observe one expression's dependencies for the lifetime of `owner`.
 *
 * One callback is registered across all watches; the existing CTX2 dispatcher
 * deduplicates it per committed event. Each relevant change recomputes the
 * static dependency plan (no expression evaluation), so lexical shadows,
 * initially missing nodes, named/indexed rebinding and #flowstep selection
 * remain correctly observed. The returned handle is the ONLY external state.
 *
 * `deleting` of owner, or of a separate lexical scope, disposes all persistent
 * path registrations synchronously before the node detaches. The callback's
 * third argument contains the PRE-rebinding dependency plan, allowing Step10
 * to attribute independent changed paths without guessing. No new registry
 * or node fields are added.
 */
export function observeCtx2ExpressionDependencies(
  context: Ctx2,
  owner: Ctx2Node,
  input: string | CompiledExpression,
  onAffected: (event: CtxChange, current: Ctx2DependencyPlan, previous: Ctx2DependencyPlan) => void,
  options: Ctx2DependencyOptions & Readonly<{ async?: boolean }> = {},
): Ctx2DependencyObserver {
  if (typeof onAffected !== 'function')
    throw new Error('CTX2 dependency callback must be a function');
  const compiled = compiledSource(input, options.functions);
  let current = analyzeCtx2ExpressionDependencies(context, owner, compiled, options);
  const registrations = new Map<string, () => void>();
  const scope = options.scope ?? owner;
  let disposed = false;
  const label = options.label ?? `ctx2-expression:${owner.getPath()}`;
  const keyOf = (watch: Ctx2DependencyWatch): string =>
    `${watch.path}\u0000${watch.eventType}\u0000${watch.includeDescendants}`;

  const synchronize = (next: Ctx2DependencyPlan): void => {
    // Stage new registrations BEFORE retiring old ones. Any invalid path or
    // option rejects without leaking a partially changed observation set.
    const desired = new Map(next.watches.map((w) => [keyOf(w), w]));
    const created = new Map<string, () => void>();
    try {
      for (const [key, watch] of desired) {
        if (!registrations.has(key)) {
          created.set(
            key,
            context.subscribe(watch.path, watch.eventType, handleMutation, {
              targetType: 'path',
              includeDescendants: watch.includeDescendants,
              async: options.async ?? false,
              label,
            }),
          );
        }
      }
    } catch (error) {
      for (const unsubscribe of created.values()) unsubscribe();
      throw error;
    }
    for (const [key, unsubscribe] of registrations) {
      if (!desired.has(key)) {
        unsubscribe();
        registrations.delete(key);
      }
    }
    for (const [key, unsubscribe] of created) registrations.set(key, unsubscribe);
    current = next;
  };
  const handleMutation = (event: CtxChange): void => {
    if (disposed) return;
    if (!ownedBy(context, owner) || !ownedBy(context, scope)) {
      dispose();
      return;
    }
    // Restore logical path observations before invoking a consumer which may
    // itself publish another mutation reentrantly. A notified owner can inspect
    // unresolved-variable diagnostics in the updated frozen plan.
    const previous = current;
    synchronize(analyzeCtx2ExpressionDependencies(context, owner, compiled, options));
    if (!disposed) onAffected(event, current, previous);
  };
  let stopOwner: (() => void) | undefined;
  let stopScope: (() => void) | undefined;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    for (const unsubscribe of registrations.values()) unsubscribe();
    registrations.clear();
    stopOwner?.();
    stopScope?.();
  };
  try {
    // Register lifecycle cleanup before other watches; even if a later
    // subscription fails, no persistent path observer is left behind.
    // Use node.subscribe here (rather than tree.subscribe(node,...)):
    // the node method rejects registration once #tree is cleared at the
    // start of `deleting`. A late lifetime registration would miss the only
    // teardown callback and leak its persistent path observations.
    stopOwner = owner.subscribe('deleting', dispose, {
      targetType: 'node',
      includeDescendants: false,
      label,
    });
    if (scope !== owner)
      stopScope = scope.subscribe('deleting', dispose, {
        targetType: 'node',
        includeDescendants: false,
        label,
      });
    synchronize(current);
  } catch (error) {
    dispose();
    throw error;
  }
  return Object.freeze({ getPlan: () => current, dispose, isDisposed: () => disposed });
}
