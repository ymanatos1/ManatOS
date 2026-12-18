import type {
  UiEntryContextCapabilities,
  UiEntryContextChange,
} from './EntryContextCapabilities.js';
import {
  appendContextPathMember,
  reactiveDependencyMatchesChange,
  tokenizeContextPath,
} from '@manatos/shared/modern';
import { uiEntrySelectCalculatedTargets, type UiEntryCalculationGraph } from './EntryMetadata.js';

/** The single Entry CTX change-event dependency classifier, NOT a parallel
 * mutation dispatcher. It handles both local Field edits and foreign CTX
 * changes through the existing prepared dependency graph. The settled ManatOS
 * decision is A->B->C->A: all dependent calculations carry unchanged original
 * full CTX pathname A; never reevaluate A, never reroot at B/C.
 * Executor registers superseding work before acknowledging a snapshot.
 * The revision attached to each target prevents an older acknowledgement from
 * erasing an invalidation received during reentrant CTX notification.
 */
export class UiEntryExternalInvalidations {
  /** One queued calculation per (target, original changed-variable pathname).
   * SETTLED USER DECISION: an atomic change to A and B preserves BOTH origins;
   * neither can overwrite the other when they select the same target C.
   * Each cascade carries its own immutable original path and skips that origin.
   */
  private readonly pendingByTarget = new Map<
    string,
    Map<
      string,
      {
        revision: number;
        inputFields: readonly string[];
      }
    >
  >();
  /** Monotonic latest relevant CTX mutation even after dispatch acknowledgement. */
  private readonly observedTargetRevisions = new Map<string, number>();
  private failure: string | null = null;
  private latestRevision = 0;
  private readonly levelPath: string;
  private readonly dataPath: string;
  private readonly statePath: string;
  private readonly recordPath: string;
  private readonly scopePath: string;
  private observedData: Readonly<Record<string, unknown>> | null = null;
  private observedState: Readonly<Record<string, unknown>> | null = null;
  private observedEntry: Readonly<Record<string, unknown>> | null = null;
  private observedRecord: Readonly<Record<string, unknown>> | null = null;
  private observedLevelObject: unknown;
  private observedDataObject: unknown;
  private observedStateObject: unknown;
  private observedEntryObject: unknown;
  private observedControl: unknown;
  private observedLayout: unknown;
  private readonly localNames: ReadonlySet<string>;

  constructor(
    private readonly graph: UiEntryCalculationGraph,
    private readonly context: Pick<
      UiEntryContextCapabilities,
      'get' | 'canonicalPath' | 'revision'
    >,
    levelPath: string,
  ) {
    const level = context.canonicalPath(levelPath);
    this.levelPath = level;
    this.dataPath = `${level}.data`;
    this.statePath = `${level}.state`;
    this.recordPath = `${level}.data.current`;
    this.scopePath = `${level}.state.entry`;
    this.localNames = new Set([...graph.dependents.keys(), ...graph.calculations.keys()]);
    this.syncObservedEntry();
  }

  /** Cache shallow field snapshots because CTX setMembers preserves container
   * identity. Both OWNED Entry publications and foreign writes must be
   * observed by the same event handler; never skip the local edit event.
   */
  syncObservedEntry(): void {
    const data = this.context.get(this.dataPath);
    const state = this.context.get(this.statePath);
    const entry = this.context.get(this.scopePath);
    this.observedLevelObject = this.context.get(this.levelPath);
    this.observedDataObject = data;
    this.observedStateObject = state;
    this.observedEntryObject = entry;
    this.observedData =
      data && typeof data === 'object' ? { ...(data as Record<string, unknown>) } : null;
    this.observedState =
      state && typeof state === 'object' ? { ...(state as Record<string, unknown>) } : null;
    this.observedEntry =
      entry && typeof entry === 'object' ? { ...(entry as Record<string, unknown>) } : null;
    const record = this.context.get(this.recordPath);
    this.observedRecord =
      record && typeof record === 'object' && !Array.isArray(record)
        ? { ...(record as Record<string, unknown>) }
        : null;
    this.observedControl = this.context.get(`${this.levelPath}.control`);
    this.observedLayout = this.context.get(`${this.levelPath}.layout`);
  }

  /** Advance ONLY snapshots represented by this delivered mutation. Other
   * listeners may produce a newer nested event before an older parent event
   * reaches us. Refreshing the entire Entry on that nested event would swallow
   * the still-undelivered parent's changes and destroy their original origin.
   * Precise Field changes never require reconstructing a record-level diff.
   */
  private syncChangedPaths(paths: readonly string[]): void {
    const snapshot = (value: unknown): Readonly<Record<string, unknown>> | null =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? { ...(value as Record<string, unknown>) }
        : null;
    const member = (path: string, base: string): string | null => {
      if (!path.startsWith(`${base}.`) && !path.startsWith(`${base}[`)) return null;
      const [key] = tokenizeContextPath(path.slice(base.length));
      return typeof key === 'string' ? key : null;
    };
    for (const path of paths) {
      if (path === this.levelPath) {
        this.syncObservedEntry();
      } else if (path === this.dataPath) {
        const data = this.context.get(this.dataPath);
        this.observedDataObject = data;
        this.observedData = snapshot(data);
        this.observedRecord = snapshot(this.context.get(this.recordPath));
      } else if (path === this.statePath) {
        const state = this.context.get(this.statePath);
        this.observedStateObject = state;
        this.observedState = snapshot(state);
        this.observedEntry = snapshot(this.context.get(this.scopePath));
      } else if (path === this.recordPath) {
        const record = this.context.get(this.recordPath);
        this.observedRecord = snapshot(record);
        if (this.observedData) this.observedData = { ...this.observedData, current: record };
      } else if (path === this.scopePath) {
        const entry = this.context.get(this.scopePath);
        this.observedEntry = snapshot(entry);
        this.observedEntryObject = entry;
        if (this.observedState) this.observedState = { ...this.observedState, entry };
      } else {
        const recordField = member(path, this.recordPath);
        const entryMember = member(path, this.scopePath);
        const dataMember = member(path, this.dataPath);
        const stateMember = member(path, this.statePath);
        if (recordField !== null && this.observedRecord) {
          const record = this.context.get(this.recordPath) as Record<string, unknown>;
          this.observedRecord = { ...this.observedRecord, [recordField]: record?.[recordField] };
        } else if (entryMember !== null && this.observedEntry) {
          const entry = this.context.get(this.scopePath) as Record<string, unknown>;
          this.observedEntry = { ...this.observedEntry, [entryMember]: entry?.[entryMember] };
        } else if (dataMember !== null && this.observedData) {
          const data = this.context.get(this.dataPath) as Record<string, unknown>;
          this.observedData = { ...this.observedData, [dataMember]: data?.[dataMember] };
        } else if (stateMember !== null && this.observedState) {
          const state = this.context.get(this.statePath) as Record<string, unknown>;
          this.observedState = { ...this.observedState, [stateMember]: state?.[stateMember] };
        }
        if (path === `${this.levelPath}.control`) this.observedControl = this.context.get(path);
        if (path === `${this.levelPath}.layout`) this.observedLayout = this.context.get(path);
      }
    }
  }

  /** Narrow a parent publication to members whose values actually changed.
   * Unknown/explicit paths remain conservative, including reads of catalogues.
   */
  private changedPaths(paths: readonly string[]): Readonly<{
    paths: readonly string[];
    identityPaths: readonly string[];
    localFields: readonly string[];
  }> {
    const asRecord = (value: unknown): Readonly<Record<string, unknown>> | null =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Readonly<Record<string, unknown>>)
        : null;
    const differences = (
      path: string,
      before: Readonly<Record<string, unknown>> | null,
      after: Readonly<Record<string, unknown>> | null,
    ): string[] => {
      if (!before && !after) return [];
      if (!before || !after) return [path];
      return [...new Set([...Object.keys(before), ...Object.keys(after)])]
        .filter((member) => !Object.is(before[member], after[member]))
        .map((member) => appendContextPathMember(path, member));
    };
    const currentData = asRecord(this.context.get(this.dataPath));
    const currentRecord = asRecord(this.context.get(this.recordPath));
    const hadRecord = this.observedRecord !== null && currentRecord !== null;
    const currentState = asRecord(this.context.get(this.statePath));
    // DECIDED MANATOS CTX EVENT CONTRACT: one owned setMembers(data) event
    // must report the *actual changed Field path*, not pretend every Field changed.
    // This is the same observation path for setField and direct external CTX sets.
    const changedRecord = () =>
      hadRecord ? differences(this.recordPath, this.observedRecord, currentRecord) : [];
    const changedData = () =>
      differences(this.dataPath, this.observedData, currentData).flatMap((path) =>
        path === this.recordPath ? changedRecord() : [path],
      );
    const changedEntry = () =>
      differences(this.scopePath, this.observedEntry, asRecord(this.context.get(this.scopePath)));
    const changedState = () =>
      differences(this.statePath, this.observedState, currentState).flatMap((path) =>
        path === this.scopePath ? changedEntry() : [path],
      );
    // Precise CTX mutations already identify the changed variable. Never
    // reconstruct unrelated Field changes by scanning a second snapshot.
    // Shallow comparisons remain ONLY for genuinely broad parent publications
    // whose event cannot identify which existing record member was replaced.
    const broadData = paths.some(
      (path) => path === this.levelPath || path === this.dataPath || path === this.recordPath,
    );
    const broadState = paths.some(
      (path) => path === this.levelPath || path === this.statePath || path === this.scopePath,
    );
    // Never infer record-field edits from a state-only publication (or vice
    // versa). That would create a false feedback event during initialization.
    const narrowed: string[] = [
      ...(broadData ? [...changedData(), ...changedRecord()] : []),
      ...(broadState ? changedState() : []),
    ];
    if (
      paths.includes(this.levelPath) &&
      !Object.is(this.observedControl, this.context.get(`${this.levelPath}.control`))
    )
      narrowed.push(`${this.levelPath}.control`);
    if (
      paths.includes(this.levelPath) &&
      !Object.is(this.observedLayout, this.context.get(`${this.levelPath}.layout`))
    )
      narrowed.push(`${this.levelPath}.layout`);
    const identities: string[] = [];
    for (const path of paths) {
      if (
        path === this.levelPath ||
        path === this.dataPath ||
        path === this.statePath ||
        path === this.scopePath
      ) {
        if (path === this.scopePath) narrowed.push(...changedEntry());
        const previous =
          path === this.levelPath
            ? this.observedLevelObject
            : path === this.dataPath
              ? this.observedDataObject
              : path === this.statePath
                ? this.observedStateObject
                : this.observedEntryObject;
        if (!Object.is(previous, this.context.get(path))) identities.push(path);
      } else if (path === this.recordPath) {
        narrowed.push(...changedRecord());
      } else if (path.startsWith(`${this.recordPath}.`) || path.startsWith(`${this.recordPath}[`)) {
        if (hadRecord) narrowed.push(path);
      } else narrowed.push(path);
    }
    this.syncChangedPaths(paths);
    const unique = [...new Set(narrowed)];
    const localFields = [
      ...new Set(
        unique.flatMap((path) => {
          if (!path.startsWith(`${this.recordPath}.`) && !path.startsWith(`${this.recordPath}[`))
            return [];
          const [field] = tokenizeContextPath(path.slice(this.recordPath.length));
          return typeof field === 'string' ? [field] : [];
        }),
      ),
    ];
    return { paths: unique, identityPaths: [...new Set(identities)], localFields };
  }

  /** Match actual node-value changes to prepared explicit CTX and Entry scope dependencies. */
  observe(mutation: UiEntryContextChange, queue = true): readonly string[] {
    return this.observeDetailed(mutation, queue).targets;
  }

  /** Single CTX event classifier for both owning Entry edits and foreign writes.
   * SETTLED DECISION: the original full CTX variable path is immutable.
   * A changes -> B -> C -> A skips A; B and C never create new origins.
   */
  observeDetailed(
    mutation: UiEntryContextChange,
    queue = true,
  ): Readonly<{ targets: readonly string[]; localFields: readonly string[] }> {
    const { paths: changedPaths, identityPaths, localFields } = this.changedPaths(mutation.paths);
    const affected = new Set<string>();
    // A target may have several independent origins in the SAME atomic event.
    const work = new Map<string, Map<string, readonly string[]>>();
    const select = (target: string, origin: string, inputs: readonly string[]): void => {
      if (this.context.canonicalPath(`${this.recordPath}.${target}`) === origin) return;
      affected.add(target);
      const origins = work.get(target) ?? new Map<string, readonly string[]>();
      origins.set(origin, [...new Set([...(origins.get(origin) ?? []), ...inputs])]);
      work.set(target, origins);
    };
    // One independent atomic CTX publication may change several variables.
    // Classify each input separately; a derived publication keeps its ONE
    // inherited originPath for all B/C evaluations. A -> B -> C -> A skips A.
    for (const path of changedPaths) {
      const directLocal = new Set<string>();
      if (reactiveDependencyMatchesChange(this.recordPath, path)) {
        if (
          path === this.recordPath ||
          this.recordPath.startsWith(`${path}.`) ||
          this.recordPath.startsWith(`${path}[`)
        ) {
          for (const name of this.localNames) directLocal.add(name);
        } else {
          const [field] = tokenizeContextPath(path.slice(this.recordPath.length));
          if (typeof field === 'string') directLocal.add(field);
        }
      }
      const directScopes = ['mode', 'permissions'].filter((scope) =>
        reactiveDependencyMatchesChange(`${this.scopePath}.${scope}`, path),
      );
      const selected = uiEntrySelectCalculatedTargets(
        this.graph,
        {
          localFields: [...directLocal],
          externalPaths: [path],
          scopeNames: directScopes,
        },
        localFields,
      );
      const origin = this.context.canonicalPath(mutation.originPath ?? path);
      for (const target of selected) select(target, origin, [...directLocal]);
    }
    // Identity-only ancestor changes never imply changes in every local Field.
    // Keep the prepared graph's precise identity matching as a separate input.
    for (const path of identityPaths) {
      const origin = this.context.canonicalPath(mutation.originPath ?? path);
      const selected = uiEntrySelectCalculatedTargets(this.graph, { identityPaths: [path] });
      for (const target of selected) select(target, origin, []);
    }
    for (const target of affected) this.observedTargetRevisions.set(target, mutation.revision);
    if (queue) {
      for (const [target, origins] of work) {
        const pending = this.pendingByTarget.get(target) ?? new Map();
        for (const [origin, inputFields] of origins)
          pending.set(origin, { revision: mutation.revision, inputFields });
        this.pendingByTarget.set(target, pending);
      }
      if (affected.size) this.latestRevision = Math.max(this.latestRevision, mutation.revision);
    }
    return { targets: [...affected], localFields };
  }

  /** Unexpected observer failures remain visible until the Entry is reloaded.
   * Stage 3C must fail closed if this state exists during activation. */
  fail(error: unknown, revision: number): void {
    const message = error instanceof Error ? error.message : String(error);
    this.failure = message.trim() ? message : 'Unable to invalidate external Entry calculations.';
    this.latestRevision = Math.max(this.latestRevision, revision);
    // An observer failure cannot make an in-flight result appear fresh.
    for (const target of this.graph.calculations.keys())
      this.observedTargetRevisions.set(target, revision);
  }

  snapshot(): Readonly<{
    revision: number;
    targets: readonly string[];
    work: readonly Readonly<{
      target: string;
      originPath: string;
      inputFields: readonly string[];
    }>[];
    failure: string | null;
  }> {
    return {
      revision: this.latestRevision,
      targets: [...this.pendingByTarget.keys()],
      work: [...this.pendingByTarget].flatMap(([target, origins]) =>
        [...origins].map(([originPath, item]) => ({
          target,
          originPath,
          inputFields: item.inputFields,
        })),
      ),
      failure: this.failure,
    };
  }

  get pending(): boolean {
    return this.pendingByTarget.size > 0 || this.failure !== null;
  }

  /** Execution freshness is distinct from unacknowledged scheduling work. */
  revisionFor(target: string): number {
    return this.observedTargetRevisions.get(target) ?? 0;
  }

  /** Acknowledge only after Stage 3C has synchronously registered the new
   * per-target calculation generations and Save protection. */
  acknowledge(revision: number, targets: readonly string[], originPath?: string): void {
    for (const target of targets) {
      const origins = this.pendingByTarget.get(target);
      if (!origins) continue;
      for (const [origin, item] of origins) {
        if ((originPath === undefined || originPath === origin) && item.revision <= revision)
          origins.delete(origin);
      }
      if (!origins.size) this.pendingByTarget.delete(target);
    }
  }

  reset(): void {
    this.pendingByTarget.clear();
    this.observedTargetRevisions.clear();
    this.failure = null;
    this.latestRevision = this.context.revision;
    this.syncObservedEntry();
  }
}
