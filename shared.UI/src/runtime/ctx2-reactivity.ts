/** Native UIS expression/popup reactivity. Reuses CTX2's AST dependency watcher,
 * causal dispatcher, and the single shared evaluator. No parallel scheduler. */
import {
  compileExpression,
  evaluateCompiledExpressionScoped as evaluateCompiledExpression,
  type CompiledExpression,
} from '@manatos/shared/modern';
import {
  Ctx2,
  type Ctx2Node,
  type CtxChange,
  ctx2EvalEnvironment,
  observeCtx2ExpressionDependencies,
  type Ctx2DependencyObserver,
  type Ctx2DependencyPlan,
} from '@manatos/shared/context2';
import type { UiReactiveExpression } from './reactivity.js';
import type { UiPopupExpressionWarning } from '../popups/popup-reactivity.js';

interface NativeEntry {
  readonly key: string;
  readonly node: Ctx2Node;
  readonly compiled: CompiledExpression | null;
  readonly staticError: string | null;
}

function live(context: Ctx2, node: Ctx2Node): boolean {
  try {
    return context.getNode(node.getPath()) === node;
  } catch {
    return false;
  }
}

/** Output fields must exist at first publication; never insert hidden policy data. */
export class Ctx2UiReactivityRuntime {
  readonly #context: Ctx2;
  readonly #level: Ctx2Node;
  readonly #errorsPath: string | null;
  readonly #entries: readonly NativeEntry[];
  readonly #observers: Ctx2DependencyObserver[] = [];
  readonly #errors = new Map<string, string>();
  readonly #evaluating = new Set<string>();
  // Native subscriptions may publish another relevant input synchronously while
  // the current expression writes its error/output. Preserve those committed
  // events and their original causes; never silently discard reentrant changes.
  readonly #deferred = new Map<string, Array<{ event: CtxChange; source: string }>>();
  readonly #draining = new Set<string>();
  #disposed = false;
  #stopLevel: (() => void) | null = null;

  constructor(
    context: Ctx2,
    level: Ctx2Node,
    declarations: readonly UiReactiveExpression[],
    errorsNode: Ctx2Node | null = null,
  ) {
    if (!live(context, level) || !level.getChild('state') || !level.getChild('data'))
      throw new Error('Native reactive UI level is not attached');
    if (
      errorsNode &&
      (!live(context, errorsNode) || errorsNode.getParent() !== level.getChild('state'))
    )
      throw new Error('Native reactive error owner must be a direct State child');
    const entries: NativeEntry[] = [];
    const seen = new Set<string>();
    for (const { key, outputPath, expression } of declarations) {
      if (seen.has(key)) throw new Error(`Duplicate UI reactive expression: ${key}`);
      seen.add(key);
      const node = context.getNode(outputPath);
      if (
        !node ||
        !live(context, node) ||
        node.getPath() !== outputPath ||
        !node.getPath().startsWith(level.getPath() + '.state.') ||
        node === errorsNode
      )
        throw new Error(`Missing or foreign native UI reactive output: ${outputPath}`);
      let compiled: CompiledExpression | null = null;
      let staticError: string | null = null;
      if (expression)
        try {
          compiled = compileExpression(expression);
        } catch (error) {
          staticError = error instanceof Error ? error.message : String(error);
        }
      entries.push({ key, node, compiled, staticError });
    }
    this.#context = context;
    this.#level = level;
    this.#errorsPath = errorsNode?.getPath() ?? null;
    this.#entries = entries;
    try {
      this.#stopLevel = level.subscribe('deleting', () => this.dispose(), {
        includeDescendants: false,
        label: 'native-ui:reactivity-owner',
      });
      // Install *all* dependencies before bootstrap; declaration order cannot
      // suppress a downstream initial calculation or hide an absent input.
      for (const entry of entries)
        if (entry.compiled) {
          const observer = observeCtx2ExpressionDependencies(
            context,
            entry.node,
            entry.compiled,
            (event, current, previous) => this.#onAffected(entry, event, current, previous),
            { scope: level, label: `native-ui:reactivity:${entry.key}` },
          );
          this.#observers.push(observer);
        }
      for (const entry of entries) this.#evaluate(entry);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  get isDisposed(): boolean {
    return this.#disposed || !live(this.#context, this.#level);
  }
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#stopLevel?.();
    this.#stopLevel = null;
    for (const observer of this.#observers) observer.dispose();
    this.#observers.length = 0;
    this.#errors.clear();
    this.#evaluating.clear();
    this.#deferred.clear();
    this.#draining.clear();
  }

  #onAffected(
    entry: NativeEntry,
    event: CtxChange,
    current: Ctx2DependencyPlan,
    previous: Ctx2DependencyPlan,
  ): void {
    if (this.isDisposed || !live(this.#context, entry.node)) {
      this.dispose();
      return;
    }
    // The existing observer already determined relevance and re-bound watches.
    // A consolidated multi-input event has no single source. Select a real
    // committed changed member before producing any derived output.
    const matched = event.paths.find((path) =>
      [...previous.dependencies, ...current.dependencies].some(
        (dep) => path === dep || path.startsWith(dep + '.') || dep.startsWith(path + '.'),
      ),
    );
    const source = matched ?? event.paths[0];
    if (!source) return;
    if (
      source === entry.node.getPath() ||
      event.causalChain?.some((x) => x.path === entry.node.getPath())
    )
      return;
    if (this.#evaluating.has(entry.key)) {
      const pending = this.#deferred.get(entry.key) ?? [];
      pending.push({ event, source });
      this.#deferred.set(entry.key, pending);
      return;
    }
    this.#context.withEventCause(event, source, () => this.#evaluate(entry));
  }

  #evaluate(entry: NativeEntry): void {
    if (this.isDisposed || !live(this.#context, entry.node) || this.#evaluating.has(entry.key))
      return;
    this.#evaluating.add(entry.key);
    try {
      let next = true;
      let error = entry.staticError;
      if (entry.compiled)
        try {
          next =
            evaluateCompiledExpression(
              entry.compiled,
              this.#context.getRoot(),
              this.#level,
              {
                source: 'renderer',
                sourcePath: entry.node.getPath(),
                targetPath: entry.node.getPath(),
                purpose: 'Native UI reactive expression',
              },
              { environment: ctx2EvalEnvironment },
            ) === true;
          error = null;
        } catch (caught) {
          next = false;
          error = caught instanceof Error ? caught.message : String(caught);
        }
      else if (error) next = false;
      if (error) this.#errors.set(entry.key, error);
      else this.#errors.delete(entry.key);
      const errorNode = this.#errorsPath ? this.#context.getNode(this.#errorsPath) : null;
      if (errorNode && errorNode.getParent() === this.#level.getChild('state')) {
        const former = errorNode.getValue();
        // Only these declarations own their own error keys. Embedded content
        // writes other keys into the same single physical error leaf.
        const aggregate: Record<string, string> =
          former && typeof former === 'object' && !Array.isArray(former)
            ? { ...(former as Record<string, string>) }
            : {};
        for (const own of this.#entries) delete aggregate[own.key];
        for (const [key, message] of this.#errors) aggregate[key] = message;
        const unchanged =
          former &&
          typeof former === 'object' &&
          !Array.isArray(former) &&
          Object.keys(former).length === Object.keys(aggregate).length &&
          Object.entries(aggregate).every(
            ([key, val]) => (former as Record<string, unknown>)[key] === val,
          );
        if (!unchanged) errorNode.setValue(aggregate);
      }
      if (!Object.is(entry.node.getValue(), next)) entry.node.setValue(next);
    } finally {
      this.#evaluating.delete(entry.key);
      this.#drain(entry);
    }
  }

  /** Reuse the native event cause for reentrant input changes, in arrival order. */
  #drain(entry: NativeEntry): void {
    if (this.#draining.has(entry.key)) return;
    this.#draining.add(entry.key);
    try {
      while (!this.isDisposed) {
        const pending = this.#deferred.get(entry.key);
        if (!pending?.length) break;
        const { event, source } = pending.shift()!;
        if (!pending.length) this.#deferred.delete(entry.key);
        if (!live(this.#context, entry.node)) break;
        this.#context.withEventCause(event, source, () => this.#evaluate(entry));
      }
    } finally {
      this.#draining.delete(entry.key);
    }
  }
}

/** Existing warning contract, now bound to the real owner and its physical
 * error descendants; callbacks are initial and exact, never whole-tree. */
export function observeCtx2PopupExpressionErrors(
  context: Ctx2,
  level: Ctx2Node,
  report: (warning: UiPopupExpressionWarning) => void,
): () => void {
  if (!live(context, level)) throw new Error('Native Popup warning owner detached');
  const state = level.getChild('state');
  const errors = state?.getChild('expressionErrors');
  if (!errors) throw new Error('Native Popup expressionErrors child required');
  const errorPath = errors.getPath();
  let stopped = false;
  const emit = (): void => {
    if (stopped || !live(context, level)) return;
    const current = context.getNode(errorPath);
    if (!current) return;
    const value = current.getValue();
    const collected = new Map<string, unknown>();
    if (value && typeof value === 'object' && !Array.isArray(value))
      for (const [key, msg] of Object.entries(value)) collected.set(key, msg);
    for (const child of current.getChildren())
      collected.set(String(child.getName()), child.getValue());
    const owner = String(level.getNode('.control.kind')?.getValue() ?? '(unknown)');
    for (const [key, message] of collected)
      if (typeof message === 'string' && message)
        report({ owner, key, message, levelPath: level.getPath() });
  };
  const cancels: (() => void)[] = [];
  try {
    for (const type of ['change', 'add', 'deleted', 'structure', 'batch'] as const)
      cancels.push(
        context.subscribe(errorPath, type, emit, {
          includeDescendants: true,
          label: 'native-ui:popup-errors',
        }),
      );
    cancels.push(
      level.subscribe('deleting', () => stop(), {
        includeDescendants: false,
        label: 'native-ui:popup-errors-owner',
      }),
    );
  } catch (error) {
    for (const cancel of cancels) cancel();
    throw error;
  }
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    for (const cancel of cancels) cancel();
  };
  try {
    emit();
  } catch (error) {
    stop();
    throw error;
  }
  return stop;
}
