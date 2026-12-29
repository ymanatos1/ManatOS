/** Native hosts provide placement and cleanup. Ownership follows the opening anchor. */
export interface UiTransientOverlayOptions {
  readonly placement?: 'centered-on-parent';
  readonly outside?: 'self';
}

export interface UiTransientOverlay extends UiTransientOverlayOptions {
  readonly panel: HTMLElement;
  readonly anchor: HTMLElement;
  readonly owner?: HTMLElement;
  readonly alternateTrigger?: HTMLElement;
  readonly focusTarget?: HTMLElement;
  readonly dismiss: () => void;
}

/** A branch of portaled overlays. Opening from an ancestor replaces its old descendants. */
export class UiTransientOverlayOwnership<T extends UiTransientOverlay> {
  private readonly branch: T[] = [];

  constructor(private readonly hide: (entry: T) => void) {}

  get active(): T | undefined {
    return this.branch.at(-1);
  }

  reposition(place: (entry: T) => void): void {
    for (const entry of [...this.branch]) {
      if (this.panelEntry(entry.panel) === entry) place(entry);
    }
  }

  open(entry: T): number {
    const parent = this.lastIndex((candidate) => candidate.panel.contains(entry.anchor));
    const retired = this.branch.splice(parent + 1);
    this.branch.push(entry);
    this.finish(retired);
    return this.branch.indexOf(entry);
  }

  panelEntry(panel: HTMLElement): T | undefined {
    return this.branch.find((entry) => entry.panel === panel);
  }

  findOwned(owner: HTMLElement, matches: (entry: T) => boolean): T | undefined {
    const start = this.ownerIndex(owner);
    if (start < 0) return undefined;
    const index = this.lastIndex(matches);
    return index >= start ? this.branch[index] : undefined;
  }

  owns(owner: HTMLElement, node: Node): boolean {
    return this.findOwned(owner, (entry) => entry.panel.contains(node)) !== undefined;
  }

  dismiss(panel?: HTMLElement): void {
    const index = panel
      ? this.branch.findIndex((entry) => entry.panel === panel)
      : this.branch.length - 1;
    if (index >= 0) this.finish(this.branch.splice(index));
  }

  dismissAll(): void {
    this.finish(this.branch.splice(0));
  }

  dismissOwned(owner: HTMLElement): void {
    const index = this.ownerIndex(owner);
    if (index >= 0) this.finish(this.branch.splice(index));
  }

  dismissChildrenOf(panel: HTMLElement): void {
    const index = this.branch.findIndex((entry) => entry.panel === panel);
    const child =
      index >= 0 ? index + 1 : this.branch.findIndex((entry) => panel.contains(entry.anchor));
    if (child >= 0) this.finish(this.branch.splice(child));
  }

  /** Release the requested overlay without notifying its owner. Descendants still dismiss. */
  release(entry: T, restore: (entry: T) => void): boolean {
    const index = this.branch.indexOf(entry);
    if (index < 0) return false;
    this.finish(this.branch.splice(index), restore);
    return true;
  }

  outside(event: PointerEvent): void {
    const target = event.target;
    if (!(target instanceof Node)) return;
    const inside = this.lastIndex(
      (entry) =>
        entry.panel.contains(target) ||
        entry.anchor.contains(target) ||
        entry.alternateTrigger?.contains(target) === true,
    );
    const active = this.active;
    if (active?.outside === 'self' && inside < this.branch.length - 1) {
      event.preventDefault();
      this.dismiss();
      this.focusTrigger(active);
      return;
    }
    this.finish(this.branch.splice(inside + 1));
  }

  escape(event: KeyboardEvent): void {
    const entry = this.active;
    if (event.key !== 'Escape' || !entry) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.dismiss();
    this.focusTrigger(entry);
  }

  private focusTrigger(entry: T): void {
    const target = entry.focusTarget ?? entry.anchor;
    if (target.isConnected) target.focus({ preventScroll: true });
  }

  private ownerIndex(owner: HTMLElement): number {
    return this.branch.findIndex((entry) => owner.contains(entry.owner ?? entry.anchor));
  }

  private lastIndex(matches: (entry: T) => boolean): number {
    for (let index = this.branch.length - 1; index >= 0; index--) {
      if (matches(this.branch[index]!)) return index;
    }
    return -1;
  }

  private finish(retired: T[], restore?: (entry: T) => void): void {
    // Restore placement child-first before callbacks can synchronously render.
    const released = restore ? retired.shift() : undefined;
    retired.reverse();
    for (const entry of retired) this.hide(entry);
    if (released && restore) restore(released);
    for (const entry of retired) entry.dismiss();
  }
}

/** Place a portaled child over its parent, leaving the parent's left half visible
 * when there is enough room. Clamp both panels' overlap on narrow viewports. */
export function placeUiOverlayByParent(
  panel: HTMLElement,
  anchor: HTMLElement,
  preferredWidth: number,
  heightLimit: number,
  margin: number,
): boolean {
  const parent = anchor.closest<HTMLElement>('[data-manatos-transient-overlay]');
  const view = panel.ownerDocument.defaultView;
  if (!parent || !view) return false;
  const rect = parent.getBoundingClientRect();
  const maxWidth = Math.max(0, view.innerWidth - 2 * margin);
  const maxHeight = Math.max(0, Math.min(heightLimit, view.innerHeight - 2 * margin));
  const width = Math.min(maxWidth, preferredWidth);
  Object.assign(panel.style, {
    width: `${width}px`,
    minWidth: '0',
    maxWidth: `${maxWidth}px`,
    maxHeight: `${maxHeight}px`,
    boxSizing: 'border-box',
    margin: '0',
    right: 'auto',
    insetInlineEnd: 'auto',
    overflowY: 'auto',
  });
  const height = panel.getBoundingClientRect().height;
  const left = Math.max(
    margin,
    Math.min(rect.left + rect.width / 2, view.innerWidth - width - margin),
  );
  const top = Math.max(
    margin,
    Math.min(rect.top + (rect.height - height) / 2, view.innerHeight - height - margin),
  );
  panel.style.left = panel.style.insetInlineStart = `${left}px`;
  panel.style.top = `${top}px`;
  return true;
}
