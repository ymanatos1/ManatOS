import type { Ctx2UiRoot, Ctx2UiSurfaceRuntime } from '@manatos/shared-ui';

/**
 * An Angular Popup can only attach beneath an explicitly registered physical
 * owner. A CTX path alone cannot establish ownership: a retired Page/Entry
 * can be replaced at exactly the same path before queued UI callbacks run.
 *
 * The registry owns no CTX nodes and does not create a second event system.
 * Its only watcher uses the original CTX2 node's `deleting` notification.
 */
export class NgNativePopupParents {
  private readonly owners = new Map<
    string,
    {
      surface: Ctx2UiSurfaceRuntime;
      generation: number;
      stop: () => void;
    }
  >();
  private stopped = false;

  constructor(readonly root: Ctx2UiRoot) {}

  private attached(surface: Ctx2UiSurfaceRuntime, generation: number): boolean {
    return (
      !this.stopped &&
      this.root.isReady &&
      this.root.sessionGeneration === generation &&
      surface.isActive &&
      this.root.context.getNode(surface.levelPath) === surface.level
    );
  }

  register(surface: Ctx2UiSurfaceRuntime): () => void {
    const generation = this.root.sessionGeneration;
    if (!this.attached(surface, generation))
      throw new Error('Native Popup parent is not attached to this root');
    const path = surface.levelPath;
    if (this.owners.has(path)) throw new Error('Native Popup parent already registered');
    const entry = { surface, generation, stop: () => {} };
    // A pre-detach notification revokes presentation authority immediately.
    // It does NOT delete any node or perform Angular DOM work in the callback.
    entry.stop = this.root.context.subscribe(
      surface.level,
      'deleting',
      () => {
        if (this.owners.get(path) === entry) {
          this.owners.delete(path);
          entry.stop();
        }
      },
      { includeDescendants: false, label: 'ng-native-popup:registered-parent' },
    );
    this.owners.set(path, entry);
    if (!this.attached(surface, generation)) {
      this.owners.delete(path);
      entry.stop();
      throw new Error('Native Popup parent retired during registration');
    }
    return () => {
      if (this.owners.get(path) !== entry) return;
      this.owners.delete(path);
      entry.stop();
    };
  }

  /** One eligible physical parent, not a name/path fallback. */
  requireAvailable(path: string): Ctx2UiSurfaceRuntime {
    if (!/^ctx\.ui(?:\.level)+$/.test(path)) throw new Error('Invalid native Popup parent path');
    const entry = this.owners.get(path);
    const owner = entry?.surface;
    if (!entry || !owner || !this.attached(owner, entry.generation) || owner.hasChild()) {
      throw new Error('Native Popup requires a registered, available physical parent');
    }
    return owner;
  }

  /** The deepest ACTUAL physical Surface must itself be registered and free.
   * Never fall back to an ancestor just because an unregistered child occupies
   * the deepest path; that would bypass the current owner's authorization. */
  requireDeepestAvailable(): Ctx2UiSurfaceRuntime {
    let level = this.root.context.getNode('ctx.ui.level');
    if (!level) throw new Error('Native Popup requires an attached Page owner');
    while (level.getChild('level')) level = level.getChild('level')!;
    return this.requireAvailable(level.getPath());
  }

  isCurrent(surface: Ctx2UiSurfaceRuntime): boolean {
    const entry = this.owners.get(surface.levelPath);
    return entry?.surface === surface && this.attached(surface, entry.generation);
  }

  dispose(): void {
    if (this.stopped) return;
    this.stopped = true;
    const entries = [...this.owners.values()];
    this.owners.clear();
    for (const entry of entries) entry.stop();
  }
}
