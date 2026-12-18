/** Historical CTX UI reactivity oracle. Not imported by modern UI entrypoints. */
import {
  compileExpression,
  reactiveDependencyMatchesChange,
  type CompiledExpression,
  type ContextTreeMutation,
  type ManatOSRuntimeRootContext,
  type ContextTreeRuntime,
} from '@manatos/shared';
import { legacyExpressionDependencies, type UiReactiveExpression } from './reactivity.js';

interface ReactiveEntry {
  readonly key: string;
  readonly outputPath: string;
  readonly compiled: CompiledExpression | null;
  readonly dependencies: readonly string[];
  readonly error: string | null;
}

interface PendingReactiveEvaluation {
  readonly entry: ReactiveEntry;
  /** Immutable FULL canonical CTX path of the original changed variable. */
  readonly originPath: string | null;
}

/** Historical CTX semantic UI expression scheduler. Its original evaluation,
 * origin-cycle rule, event delivery and error recording are unchanged. */
export class UiReactivityRuntime {
  private readonly entries: readonly ReactiveEntry[];
  private readonly pending = new Map<string, PendingReactiveEvaluation>();
  private readonly errors = new Map<string, string>();
  private readonly unsubscribe: () => void;

  private processing = false;
  private disposed = false;

  constructor(
    private readonly context: ContextTreeRuntime<ManatOSRuntimeRootContext>,
    private readonly levelPath: string,
    expressions: readonly UiReactiveExpression[],
    private readonly errorPath: string | null = null,
  ) {
    this.entries = expressions.map((entry) => {
      const key = entry.key;
      try {
        const compiled = entry.expression ? compileExpression(entry.expression) : null;

        return {
          key,
          outputPath: this.context.canonicalPath(entry.outputPath),
          compiled,
          dependencies: compiled
            ? legacyExpressionDependencies(compiled, levelPath, this.context)
            : [],
          error: null,
        };
      } catch (error) {
        return {
          key,
          outputPath: this.context.canonicalPath(entry.outputPath),
          compiled: null,
          dependencies: [],
          error:
            `Expression '${entry.expression ?? ''}' (${entry.key}, ${entry.outputPath}): ` +
            (error instanceof Error ? error.message : String(error)),
        };
      }
    });

    // Subscribe before evaluating: derived writes must activate dependent expressions
    // even when declarations are out of dependency order.
    this.unsubscribe = this.context.subscribe((mutation) => this.enqueue(mutation), {
      label: `ui-reactivity:${levelPath}`,
      async: false,
    });
    try {
      // Bootstrapping has no changed source variable yet. Each resulting
      // derived CTX output becomes the origin of its own initial cascade.
      for (const entry of this.entries) this.queue(entry, null);
      this.flush();
    } catch (error) {
      this.unsubscribe();
      throw error;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
    this.pending.clear();
    this.errors.clear();
  }

  private queue(entry: ReactiveEntry, originPath: string | null): void {
    // Deliberate origin-path rule; do not recalculate the original A on
    // A -> B -> C -> A. Derived B/C must never replace A as the origin.
    if (originPath === entry.outputPath) return;
    const key = JSON.stringify([entry.key, originPath]);
    if (!this.pending.has(key)) this.pending.set(key, { entry, originPath });
  }

  private enqueue(mutation: ContextTreeMutation): void {
    if (this.disposed) return;
    for (const changedPath of mutation.paths) {
      // A multi-member independent atomic commit has distinct origins. An
      // already cascading publication carries its one unchanged originPath.
      const originPath = mutation.originPath ?? this.context.canonicalPath(changedPath);
      for (const entry of this.entries) {
        if (
          entry.dependencies.some((dependency) =>
            reactiveDependencyMatchesChange(dependency, changedPath),
          )
        ) {
          this.queue(entry, originPath);
        }
      }
    }

    this.flush();
  }

  private flush(): void {
    if (this.processing || this.disposed) return;
    this.processing = true;
    try {
      while (this.pending.size > 0) {
        const first = this.pending.entries().next().value;
        if (!first) break;
        const [key, pending] = first;
        this.pending.delete(key);
        // The variable that changed first is the ONLY cycle anchor. Restore
        // that immutable origin while publishing a derived result, including
        // the synchronous CTX events delivered to other UIS levels.
        // Bootstrap has no initiating variable; evaluating it may publish
        // its first *independent* CTX change. Later queued work must inherit
        // the changed A path, never adopt B/C as a new root.
        if (pending.originPath === null) this.evaluate(pending.entry);
        else this.context.withOriginPath(pending.originPath, () => this.evaluate(pending.entry));
      }
    } finally {
      this.processing = false;
    }
  }

  private evaluate(entry: ReactiveEntry): void {
    let next = true;
    let error = entry.error;

    if (entry.compiled) {
      try {
        next =
          this.context.evaluateCompiledExpression(
            entry.compiled,
            this.context.get(this.levelPath),
            {
              source: 'renderer',
              sourcePath: entry.outputPath,
              purpose: 'UI reactive expression',
            },
          ) === true;
        error = null;
      } catch (caught) {
        next = false;
        error = caught instanceof Error ? caught.message : String(caught);
      }
    } else if (error) {
      next = false;
    }

    this.recordError(entry.key, error);

    // The equality check prevents redundant CTX events and
    // unnecessary downstream expression reevaluation.
    if (!Object.is(this.context.get(entry.outputPath), next)) {
      this.context.set(entry.outputPath, next);
    }
  }

  private recordError(key: string, message: string | null): void {
    const previous = this.errors.get(key) ?? null;
    if (previous === message) return;

    if (message) this.errors.set(key, message);
    else this.errors.delete(key);

    if (this.errorPath) this.context.set(this.errorPath, Object.fromEntries(this.errors));
  }
}
