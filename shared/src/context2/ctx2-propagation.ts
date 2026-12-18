/**
 * Step 10: event-driven derived-output recalculation.
 *
 * A changed dependency (observed by Step9) calls the owner's synchronous
 * recalculation callback under the original CTX2 event's causal context.
 * The callback may set its output node; ONLY that normal CTX2 write can emit
 * the next event. No second evaluator, subscription registry, graph executor,
 * or global propagation queue is introduced here.
 */
import type { CompiledExpression } from '../expressions/types.js';
import type {
  Ctx2,
  Ctx2Node,
  Ctx2StructureChange,
  CtxChange,
  Ctx2CausalChain,
  CtxValue,
} from './ctx2.js';
import {
  observeCtx2ExpressionDependencies,
  type Ctx2DependencyObserver,
  type Ctx2DependencyOptions,
  type Ctx2DependencyPlan,
  type Ctx2DependencyWatch,
} from './ctx2-dependencies.js';

/** Cause of ONE invalidation: several atomic inputs may share a revision. */
export type Ctx2RecalculationCause = Readonly<{
  /** Immutable FULL canonical original input path throughout this cascade. */
  originPath: string;
  /** Revision of its first committed event; pair with originPath for atomic inputs. */
  originRevision: number;
  /** Revision of the immediate event that invalidated this output. */
  triggerRevision: number;
  /** Input path in the immediate event (may differ from original originPath). */
  changedPath: string;
  /** ONE immutable original cause plus all intermediate writes and this output. */
  causalChain: Ctx2CausalChain;
  /** Compatibility view of this branch's downstream paths. */
  calculationLineage: readonly string[];
  /** Frozen original committed event, for diagnostics only. */
  event: CtxChange;
}>;

export type Ctx2DerivedOptions = Ctx2DependencyOptions &
  Readonly<{
    /** Deferred OBSERVATION only; the recalculation callback itself is synchronous. */
    async?: boolean;
    /** Optional diagnostic hook; last failure is also exposed by the handle. */
    onError?: (error: unknown, cause: Ctx2RecalculationCause) => void;
  }>;

export type Ctx2DerivedObserver = Readonly<{
  getPlan(): Ctx2DependencyPlan;
  getLastError(): unknown | null;
  isDisposed(): boolean;
  dispose(): void;
}>;

type Ctx2InputChange = Readonly<{
  path: string;
  action: 'set' | 'add' | 'deleted' | 'structure';
  structure?: Ctx2StructureChange;
}>;

/** Canonical path-boundary check; preserves [0] versus ["0"] and avoids reparsing. */
function containsPath(ancestor: string, descendant: string): boolean {
  return (
    ancestor === descendant ||
    descendant.startsWith(`${ancestor}.`) ||
    descendant.startsWith(`${ancestor}[`)
  );
}

function changeInputs(event: CtxChange): readonly Ctx2InputChange[] {
  if (event.action === 'batch') return event.changes.map((change) => change);
  if (
    event.action === 'set' ||
    event.action === 'add' ||
    event.action === 'deleted' ||
    event.action === 'structure'
  ) {
    return event.paths.map((path) => ({
      path,
      action: event.action as Ctx2InputChange['action'],
      ...(event.structure ? { structure: event.structure } : {}),
    }));
  }
  return []; // Step9 never subscribes to pre-detach `deleting` events.
}

function affectsWatch(context: Ctx2, change: Ctx2InputChange, watch: Ctx2DependencyWatch): boolean {
  const matches = (path: string, affected: string): boolean =>
    path === affected || (watch.includeDescendants && containsPath(path, affected));
  const eventType = change.action === 'set' ? 'change' : change.action;
  if (watch.eventType === eventType) {
    if (matches(watch.path, change.path)) return true;
    // A named collection's [0] address observes the same physical Ctx2Node
    // as its stable name. The event reports the PHYSICAL path, whereas the
    // Step9 watch retains the indexed address. Resolve through the current
    // CTX2 node identity instead of treating the paths as unrelated sources.
    const node = context.getNode(watch.path);
    if (node && matches(node.getPath(), change.path)) return true;
  }
  const structure = change.structure;
  if (!structure) return false;
  // Structural rebinding of an indexed ancestor changes the interpretation
  // of ALL its watched descendants, without a separate descendant value set.
  if (
    (watch.eventType === 'change' || watch.eventType === 'deleted' || watch.eventType === 'add') &&
    structure.bindings.some(
      (binding) => matches(watch.path, binding.path) || containsPath(binding.path, watch.path),
    )
  ) {
    return true;
  }
  if (watch.eventType === 'structure' && matches(watch.path, structure.path)) return true;
  return false;
}

/** Identify ACTUAL triggering inputs using the plan BEFORE Step9 rebinds. */
function affectedInputPaths(
  context: Ctx2,
  event: CtxChange,
  previous: Ctx2DependencyPlan,
): readonly string[] {
  const causes: string[] = [];
  for (const change of changeInputs(event)) {
    if (
      previous.watches.some((watch) => affectsWatch(context, change, watch)) &&
      !causes.includes(change.path)
    ) {
      causes.push(change.path);
    }
  }
  return causes;
}

/** Create exact per-source causes once for both synchronous and async outputs. */
function causesForInvalidation(
  context: Ctx2,
  event: CtxChange,
  previous: Ctx2DependencyPlan,
  outputPath: string,
): readonly Ctx2RecalculationCause[] {
  const triggered = affectedInputPaths(context, event, previous);
  if (!triggered.length) return [];
  const causes: Ctx2RecalculationCause[] = [];
  // A derived event has exactly one original cause; an independent explicitly
  // consolidated event can contain multiple initiating input paths.
  const selected = event.originPath !== null ? triggered.slice(0, 1) : triggered;
  for (const changedPath of selected) {
    const prior =
      event.causalChain ?? Object.freeze([{ path: changedPath, revision: event.revision }]);
    const selectedBranch =
      event.paths.length > 1 && prior.at(-1)?.path !== changedPath
        ? [...prior, { path: changedPath }]
        : prior;
    const originPath = selectedBranch[0]!.path;
    if (originPath === outputPath) continue; // Skip return to A BEFORE evaluation.
    const causalChain: Ctx2CausalChain = Object.freeze([
      ...selectedBranch,
      Object.freeze({ path: outputPath }),
    ]);
    causes.push(
      Object.freeze({
        originPath,
        originRevision: selectedBranch[0]!.revision ?? event.revision,
        triggerRevision: event.revision,
        changedPath,
        causalChain,
        calculationLineage: Object.freeze(causalChain.slice(1).map((step) => step.path)),
        event,
      }),
    );
  }
  return causes;
}

function unattributedCause(event: CtxChange): Ctx2RecalculationCause {
  return Object.freeze({
    originPath: event.originPath ?? event.paths[0] ?? 'ctx',
    originRevision: event.originRevision,
    triggerRevision: event.revision,
    changedPath: event.path,
    causalChain: event.causalChain ?? Object.freeze([]),
    calculationLineage: event.calculationLineage,
    event,
  });
}

/** Repeated outputs are never recalculated or reported as errors.
 * Distinguish direct self-publication from an earlier non-adjacent return only
 * to preserve the asynchronous completion acknowledgement for the latter.
 */
function outputRevisit(
  cause: Ctx2RecalculationCause,
  outputPath: string,
  structuralOutput = false,
): 'self' | 'cycle' | null {
  const prior = cause.causalChain.slice(0, -1);
  const matches = (step: (typeof prior)[number]): boolean =>
    structuralOutput ? containsPath(outputPath, step.path) : step.path === outputPath;
  if (!prior.some(matches)) return null;
  const last = prior.at(-1);
  const directSelf = last !== undefined && matches(last);
  const earlierRepeat = prior.slice(0, -1).some(matches);
  return directSelf && !earlierRepeat ? 'self' : 'cycle';
}

/**
 * Bind one calculated output node to an expression's Step9 dependencies.
 * The supplied callback owns evaluation and optional output.setValue; Step10
 * never performs a calculated write itself. No initial calculation happens here.
 *
 * The tiny PER-OUTPUT pending map handles synchronous reentrancy and collapses
 * duplicate still-pending work for the same original event/source. It is not
 * a global scheduler, and no permanent "already processed" cache drops later
 * legitimate invalidations of a previously processed source.
 *
 * Work is SYNCHRONOUS. After await, callers must explicitly restore the
 * complete (originPath, originRevision, calculationLineage) via
 * Ctx2.withCausalContext(); stale asynchronous results need their own guard.
 */
export function observeCtx2DerivedNode(
  context: Ctx2,
  output: Ctx2Node,
  input: string | CompiledExpression,
  recalculate: (cause: Ctx2RecalculationCause) => void,
  options: Ctx2DerivedOptions = {},
): Ctx2DerivedObserver {
  if (typeof recalculate !== 'function')
    throw new Error('CTX2 recalculation callback must be a function');
  const pending = new Map<string, Ctx2RecalculationCause>();
  let lastError: unknown | null = null;
  let processing = false;
  let disposed = false;
  // Reentrant subscribers can commit and deliver a newer relevant event
  // before an earlier event reaches this observer.
  let newestInputRevision = 0;
  // A registration callback may run before the observer has been installed.
  const observerRef: { current?: Ctx2DependencyObserver } = {};

  const isDisposed = (): boolean => disposed || observerRef.current?.isDisposed() === true;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    pending.clear();
    observerRef.current?.dispose();
  };
  const reportError = (error: unknown, cause: Ctx2RecalculationCause): void => {
    lastError = error;
    try {
      options.onError?.(error, cause);
    } catch {
      /* The original error remains visible via getLastError(). */
    }
  };
  const drain = (): void => {
    if (processing || isDisposed()) return;
    processing = true;
    try {
      while (pending.size && !isDisposed()) {
        const first = pending.entries().next().value;
        if (!first) break;
        const [key, cause] = first;
        pending.delete(key);
        // Do not evaluate the initiating variable again (A -> ... -> A).
        if (cause.originPath === output.getPath()) continue;
        // Also refuse B -> C -> B under origin A. Without branch ancestry a
        // non-root cycle can loop forever despite immutable root protection.
        const revisit = outputRevisit(cause, output.getPath());
        if (revisit === 'self') continue;
        if (revisit === 'cycle') continue;
        try {
          context.withCausalContext(
            {
              originPath: cause.originPath,
              originRevision: cause.originRevision,
              calculationLineage: cause.calculationLineage,
            },
            () => {
              const result: unknown = recalculate(cause);
              if (
                result !== null &&
                (typeof result === 'object' || typeof result === 'function') &&
                typeof (result as { then?: unknown }).then === 'function'
              ) {
                // Observe rejection without treating an async continuation as
                // automatically origin-scoped; this Step10 callback is sync-only.
                void Promise.resolve(result).catch(() => {});
                throw new Error('CTX2 recalculation callback must be synchronous');
              }
            },
          );
          lastError = null;
        } catch (error) {
          reportError(error, cause);
        }
      }
    } finally {
      processing = false;
      if (isDisposed()) pending.clear();
    }
  };

  const onInvalidated = (
    event: CtxChange,
    _current: Ctx2DependencyPlan,
    previous: Ctx2DependencyPlan,
  ): void => {
    if (isDisposed()) return;
    const superseded = event.revision < newestInputRevision;
    newestInputRevision = Math.max(newestInputRevision, event.revision);
    const causes = causesForInvalidation(context, event, previous, output.getPath());
    if (!causes.length && affectedInputPaths(context, event, previous).length === 0) {
      // A newer structural rebind may already have replaced an indexed
      // watch's physical target. The older event is valid, not an error.
      if (superseded) return;
      reportError(
        new Error(`Unattributed CTX2 dependency change, revision ${event.revision}`),
        unattributedCause(event),
      );
      return;
    }
    for (const cause of causes) {
      const key = JSON.stringify([cause.originRevision, cause.originPath]);
      if (!pending.has(key)) pending.set(key, cause);
    }
    drain();
  };

  observerRef.current = observeCtx2ExpressionDependencies(context, output, input, onInvalidated, {
    ...(options.scope ? { scope: options.scope } : {}),
    ...(options.relativeScopeOnly ? { relativeScopeOnly: true } : {}),
    ...(options.functions ? { functions: options.functions } : {}),
    async: options.async ?? false,
    label: options.label ?? `ctx2-derived:${output.getPath()}`,
  });
  return Object.freeze({
    getPlan: () => observerRef.current!.getPlan(),
    getLastError: () => lastError,
    isDisposed,
    dispose,
  });
}

/**
 * Async counterpart to observeCtx2DerivedNode for *state-valued* outputs.
 * Evaluation computes a value, never writes to the output itself. One binding
 * owns publication and invalidates an older result when a relevant input or
 * the output itself changes. Invalidations are ALWAYS observed synchronously;
 * Promise completion may occur in any order without affecting causal identity.
 */
export type Ctx2AsyncDerivedOptions = Omit<Ctx2DerivedOptions, 'async'> &
  Readonly<{
    /** Presentation-only lifecycle acknowledgement even when the result is
     * equal to the existing output and therefore emits NO CTX2 change event.
     * Invoked only for the latest live evaluation, after pending is cleared. */
    onSettled?: (cause: Ctx2RecalculationCause) => void;
    /** Optional existing-consumer input-ownership rule. Every relevant event
     * still supersedes older asynchronous work; a rejected cause starts no
     * evaluation or CTX write. Used only by explicitly audited reciprocal Fields.
     */
    acceptCause?: (cause: Ctx2RecalculationCause) => boolean;
    /** Entry Field containers publish through canonical structural reconciliation. */
    structuralOutput?: boolean;
  }>;
export type Ctx2AsyncDerivedObserver = Ctx2DerivedObserver &
  Readonly<{
    /** True while the latest eligible evaluation has not settled. */
    isPending(): boolean;
  }>;

export function observeCtx2AsyncDerivedNode(
  context: Ctx2,
  output: Ctx2Node,
  input: string | CompiledExpression,
  evaluate: (cause: Ctx2RecalculationCause) => Promise<CtxValue> | CtxValue,
  options: Ctx2AsyncDerivedOptions = {},
): Ctx2AsyncDerivedObserver {
  if (typeof evaluate !== 'function')
    throw new Error('CTX2 async evaluation callback must be a function');
  if ((options as Ctx2DerivedOptions).async === true)
    throw new Error('CTX2 async calculations require synchronous dependency observations');
  const outputPath = output.getPath();
  let generation = 0;
  let pending = false;
  let disposed = false;
  let lastError: unknown | null = null;
  // A nested commit can be delivered before the earlier outer event reaches
  // this observer. Freshness follows COMMIT revision, not callback order.
  let newestInputRevision = 0;
  let observer: Ctx2DependencyObserver | undefined;
  const outputStops: (() => void)[] = [];
  let stopScope: (() => void) | undefined;

  const isDisposed = (): boolean => disposed || observer?.isDisposed() === true;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    generation++;
    pending = false;
    observer?.dispose();
    for (const stop of outputStops.splice(0)) stop();
    stopScope?.();
  };
  const reportError = (error: unknown, cause: Ctx2RecalculationCause): void => {
    lastError = error;
    try {
      options.onError?.(error, cause);
    } catch {
      /* Keep the original failure available via getLastError(). */
    }
  };
  const current = (ticket: number): boolean =>
    ticket === generation && !isDisposed() && context.getNode(outputPath) === output;
  const notifySettled = (cause: Ctx2RecalculationCause): void => {
    if (isDisposed()) return;
    try {
      options.onSettled?.(cause);
    } catch {
      /* Presentation hooks cannot alter Step10 evaluation results. */
    }
  };

  const onInvalidated = (
    event: CtxChange,
    _current: Ctx2DependencyPlan,
    previous: Ctx2DependencyPlan,
  ): void => {
    if (isDisposed()) return;
    if (event.revision < newestInputRevision) return;
    newestInputRevision = event.revision;
    const causes = causesForInvalidation(context, event, previous, outputPath);
    if (!causes.length && affectedInputPaths(context, event, previous).length === 0) {
      reportError(
        new Error(`Unattributed CTX2 dependency change, revision ${event.revision}`),
        unattributedCause(event),
      );
      return;
    }
    for (const cause of causes) {
      // Freshness changes synchronously, even if evaluate awaits a Promise.
      // An older completion can never publish over a later invalidation.
      const ticket = ++generation;
      pending = false;
      // Input priority is a consumer decision; Step10 still owns dependency
      // invalidation and stale completion. Apply it BEFORE cycle reporting:
      // deliberately suppressed return edges are not calculation failures.
      try {
        if (options.acceptCause && !options.acceptCause(cause)) {
          lastError = null;
          notifySettled(cause);
          continue;
        }
      } catch (error) {
        if (current(ticket)) {
          reportError(error, cause);
          notifySettled(cause);
        }
        continue;
      }
      const revisit = outputRevisit(cause, outputPath, options.structuralOutput);
      if (revisit === 'self') continue;
      if (revisit === 'cycle') {
        notifySettled(cause); // Release pending presentation state, with no error.
        continue;
      }
      pending = true;
      lastError = null;
      let result: Promise<CtxValue> | CtxValue | undefined;
      try {
        // The evaluation itself does not own a causal mutation scope. Only
        // the synchronous, freshly validated publication restores the chain.
        // Scope callbacks MUST be synchronous, even when they START async work:
        // capture the Promise locally rather than returning it from the scope.
        context.withoutCausalContext(() => {
          result = evaluate(cause);
        });
      } catch (error) {
        if (current(ticket)) {
          pending = false;
          reportError(error, cause);
          notifySettled(cause);
        }
        continue;
      }
      void Promise.resolve(result).then(
        (value) => {
          if (!current(ticket)) return;
          pending = false;
          lastError = null;
          try {
            context.withCausalContext(
              {
                originPath: cause.originPath,
                originRevision: cause.originRevision,
                calculationLineage: cause.calculationLineage,
              },
              () => {
                if (
                  options.structuralOutput &&
                  (output.getStructuralShape() !== undefined ||
                    (value !== null && typeof value === 'object'))
                )
                  output.reconcile(value);
                else output.setValue(value);
              },
            );
          } catch (error) {
            reportError(error, cause);
          }
          notifySettled(cause);
        },
        (error) => {
          if (!current(ticket)) return;
          pending = false;
          reportError(error, cause);
          notifySettled(cause);
        },
      );
    }
  };

  try {
    // A direct edit of the calculated output supersedes a pending result too.
    // This uses the existing node-identity subscription registry; publishing
    // our own value safely invalidates its already-completed ticket as well.
    const invalidateOutput = (): void => {
      generation++;
      pending = false;
    };
    const outputEvents = options.structuralOutput
      ? (['change', 'add', 'deleted', 'structure'] as const)
      : (['change'] as const);
    for (const type of outputEvents)
      outputStops.push(
        output.subscribe(type, invalidateOutput, {
          targetType: 'node',
          includeDescendants: options.structuralOutput === true,
          label: options.label ?? `ctx2-async-output:${outputPath}`,
        }),
      );
    // A separate lexical scope may be deleted while the calculated output
    // remains live. Retire our *extra* output watch together with Step9's
    // dependency subscriptions; node identity alone would otherwise leak it.
    if (options.scope && options.scope !== output) {
      stopScope = options.scope.subscribe('deleting', dispose, {
        targetType: 'node',
        includeDescendants: false,
        label: options.label ?? `ctx2-async-scope:${outputPath}`,
      });
    }
    observer = observeCtx2ExpressionDependencies(context, output, input, onInvalidated, {
      ...(options.scope ? { scope: options.scope } : {}),
      ...(options.relativeScopeOnly ? { relativeScopeOnly: true } : {}),
      ...(options.functions ? { functions: options.functions } : {}),
      async: false,
      label: options.label ?? `ctx2-async-derived:${outputPath}`,
    });
  } catch (error) {
    dispose();
    throw error;
  }

  return Object.freeze({
    getPlan: () => observer!.getPlan(),
    getLastError: () => lastError,
    isDisposed,
    isPending: () => pending && !isDisposed(),
    dispose,
  });
}
