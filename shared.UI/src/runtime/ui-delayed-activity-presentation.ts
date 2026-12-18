/** Presentation-only timing for a surface-local activity. The caller owns the operation and error state. */
export interface UiDelayedActivitySnapshot {
  readonly visible: boolean;
  readonly covering: boolean;
}

export class UiDelayedActivityPresentation {
  private pending = false;
  private visible = false;
  private covering = false;
  private shownAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(
    private readonly changed: (snapshot: UiDelayedActivitySnapshot) => void,
    private readonly delayMs = 200,
    private readonly minimumVisibleMs = 160,
  ) {}

  get snapshot(): UiDelayedActivitySnapshot {
    return { visible: this.visible, covering: this.covering };
  }

  /** Repeated cycles are supported; an error may reveal its recovery UI immediately. */
  setPending(pending: boolean, immediate = false): void {
    if (this.disposed) return;
    if (pending === this.pending && !(immediate && !pending && this.covering)) return;
    this.clearTimer();
    this.pending = pending;
    if (pending) {
      this.covering = true;
      if (!this.visible && this.delayMs === 0) {
        this.visible = true;
        this.shownAt = Date.now();
      } else if (!this.visible) {
        this.timer = setTimeout(() => {
          this.timer = null;
          if (this.disposed || !this.pending) return;
          this.visible = true;
          this.shownAt = Date.now();
          this.changed(this.snapshot);
        }, this.delayMs);
      }
    } else if (!immediate && this.visible) {
      const remaining = Math.max(0, this.minimumVisibleMs - (Date.now() - this.shownAt));
      if (remaining > 0) {
        this.timer = setTimeout(() => {
          this.timer = null;
          if (!this.disposed && !this.pending) this.finish();
        }, remaining);
      } else {
        this.finish();
        return;
      }
    } else {
      this.finish();
      return;
    }
    this.changed(this.snapshot);
  }

  private finish(): void {
    this.visible = false;
    this.covering = false;
    this.changed(this.snapshot);
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
  }
}
