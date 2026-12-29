import {
  UI_FAVORED_LIST_PANEL_WIDTH,
  UiTransientOverlayOwnership,
  placeUiOverlayByParent,
  type UiTransientOverlayOptions,
} from '@manatos/shared-ui';

/** Native placement for clipping-safe EJS overlays. */
interface ActiveMenu extends UiTransientOverlayOptions {
  readonly panel: HTMLElement;
  readonly anchor: HTMLElement;
  readonly owner: HTMLElement;
  readonly alternateTrigger?: HTMLElement;
  readonly focusTarget?: HTMLElement;
  readonly parent: HTMLElement;
  readonly next: Node | null;
  readonly style: string | null;
  readonly dismiss: () => void;
}

const coordinators = new WeakMap<Document, EjsTransientMenus>();

export class EjsTransientMenus {
  static forDocument(document: Document): EjsTransientMenus {
    let coordinator = coordinators.get(document);
    if (!coordinator) {
      coordinator = new EjsTransientMenus(document);
      coordinators.set(document, coordinator);
    }
    return coordinator;
  }

  private readonly ownership = new UiTransientOverlayOwnership<ActiveMenu>((entry) =>
    this.restore(entry),
  );
  private constructor(private readonly document: Document) {}

  panelFor(owner: HTMLElement, selector: string): HTMLElement | null {
    return (
      this.ownership.findOwned(owner, (entry) => entry.panel.matches(selector))?.panel ??
      owner.querySelector<HTMLElement>(selector)
    );
  }

  owns(owner: HTMLElement, node: Node): boolean {
    return this.ownership.owns(owner, node);
  }

  isOpen(panel: HTMLElement): boolean {
    return this.ownership.panelEntry(panel) !== undefined;
  }

  open(
    panel: HTMLElement,
    anchor: HTMLElement,
    owner: HTMLElement,
    dismiss: () => void,
    options: UiTransientOverlayOptions & Pick<ActiveMenu, 'alternateTrigger' | 'focusTarget'> = {},
  ): void {
    const existing = this.ownership.panelEntry(panel);
    if (existing) {
      this.place(existing);
      return;
    }
    const parent = panel.parentElement;
    if (!parent || !anchor.isConnected || !panel.isConnected) return;
    const entry: ActiveMenu = {
      panel,
      anchor,
      owner,
      parent,
      next: panel.nextSibling,
      style: panel.getAttribute('style'),
      dismiss,
      ...options,
    };
    const depth = this.ownership.open(entry);
    if (depth < 0) return;
    this.document.defaultView?.dispatchEvent(new Event('manatos:transient-menu-open'));
    const styles = this.document.defaultView?.getComputedStyle(anchor);
    if (styles) {
      panel.style.setProperty(
        '--manatos-font-scale',
        styles.getPropertyValue('--manatos-font-scale').trim() || '1',
      );
      panel.style.font = styles.font;
      panel.style.color = styles.color;
    }
    panel.dataset['manatosTransientOverlay'] = 'true';
    // Maintain a safe physical correlation for the owning Field's CTX layout.
    if (panel.classList.contains('manatos-field-tool-menu')) {
      const field = anchor.closest<HTMLElement>('[data-entry-field]');
      const level = anchor.closest<HTMLElement>('[data-ui-level-path]');
      if (field?.dataset['entryField'] && level?.dataset['uiLevelPath']) {
        panel.dataset['uiOverlayField'] = field.dataset['entryField'];
        panel.dataset['uiOverlayOwnerPath'] = level.dataset['uiLevelPath'];
      }
    }
    this.document.body.append(panel);
    panel.hidden = false;
    panel.style.position = 'fixed';
    if (panel.classList.contains('manatos-field-tool-menu')) panel.style.display = 'grid';
    panel.style.zIndex = String(2147483000 + depth);
    this.place(entry);
    if (this.ownership.panelEntry(panel) !== entry) return;
    this.document.addEventListener('pointerdown', this.outside, true);
    this.document.addEventListener('keydown', this.escape, true);
    this.document.defaultView?.addEventListener('resize', this.position);
    this.document.defaultView?.addEventListener('scroll', this.position, true);
    this.document.defaultView?.addEventListener('manatos:navigation-menu-open', this.closeAll);
  }

  close = (panel?: HTMLElement): void => this.ownership.dismiss(panel);

  private readonly closeAll = (): void => this.ownership.dismissAll();

  /** Restore placement for an owner-driven transition without requesting dismissal. */
  release(panel: HTMLElement): void {
    const entry = this.ownership.panelEntry(panel);
    if (entry) this.ownership.release(entry, (released) => this.restore(released));
  }

  closeChildOf(panel: HTMLElement): void {
    this.ownership.dismissChildrenOf(panel);
  }

  private restore(entry: ActiveMenu): void {
    if (!this.ownership.active) {
      this.document.removeEventListener('pointerdown', this.outside, true);
      this.document.removeEventListener('keydown', this.escape, true);
      this.document.defaultView?.removeEventListener('resize', this.position);
      this.document.defaultView?.removeEventListener('scroll', this.position, true);
      this.document.defaultView?.removeEventListener('manatos:navigation-menu-open', this.closeAll);
    }
    const { panel, parent, next, style } = entry;
    panel.hidden = true;
    delete panel.dataset['manatosTransientOverlay'];
    delete panel.dataset['uiOverlayField'];
    delete panel.dataset['uiOverlayOwnerPath'];
    if (style === null) panel.removeAttribute('style');
    else panel.setAttribute('style', style);
    // Do not resurrect a retired child template during a host's disposal.
    if (parent.isConnected) parent.insertBefore(panel, next?.parentNode === parent ? next : null);
    else panel.remove();
  }

  closeOwned(owner: HTMLElement): void {
    this.ownership.dismissOwned(owner);
  }

  private readonly outside = (event: PointerEvent): void => this.ownership.outside(event);

  private readonly escape = (event: KeyboardEvent): void => this.ownership.escape(event);

  private readonly position = (): void => this.ownership.reposition((entry) => this.place(entry));
  private place(entry: ActiveMenu | undefined): void {
    if (!entry) return;
    const { panel, anchor } = entry;
    const view = this.document.defaultView;
    if (!view || !panel.isConnected || !anchor.isConnected) {
      this.close(panel);
      return;
    }
    const rect = anchor.getBoundingClientRect();
    if (
      rect.bottom <= 0 ||
      rect.top >= view.innerHeight ||
      rect.right <= 0 ||
      rect.left >= view.innerWidth
    ) {
      this.close(panel);
      return;
    }
    const margin = 8;
    const tools = panel.classList.contains('manatos-field-tool-menu');
    const reference = panel.classList.contains('manatos-reference-quick-panel');
    const filters =
      panel.classList.contains('manatos-list-filters') ||
      panel.classList.contains('manatos-favored-list-super-filters') ||
      panel.hasAttribute('data-list-super-filter-panel');
    const views = panel.classList.contains('manatos-list-view-menu');
    const favored = panel.hasAttribute('data-list-favored-panel');
    const maxWidth = Math.max(0, view.innerWidth - margin * 2);
    const illustratedChoices =
      panel.classList.contains('manatos-enum-menu') &&
      panel.querySelector('.manatos-field-option-image');
    const width = Math.min(
      maxWidth,
      tools
        ? 240
        : reference
          ? 420
          : filters
            ? 500
            : favored
              ? UI_FAVORED_LIST_PANEL_WIDTH
              : Math.max(rect.width, views ? 150 : illustratedChoices ? 304 : 180),
    );
    if (
      entry.placement === 'centered-on-parent' &&
      placeUiOverlayByParent(panel, anchor, width, 440, margin)
    )
      return;
    panel.style.width = `${width}px`;
    panel.style.minWidth = '0';
    panel.style.maxWidth = `${maxWidth}px`;
    panel.style.boxSizing = 'border-box';
    panel.style.margin = '0';
    panel.style.right = 'auto';
    panel.style.insetInlineEnd = 'auto';
    const preferredLeft = panel.classList.contains('manatos-entry-save-menu')
      ? rect.right - width
      : rect.left;
    const left = Math.max(margin, Math.min(preferredLeft, view.innerWidth - margin - width));
    const below = Math.max(0, view.innerHeight - rect.bottom - margin - 4);
    const above = Math.max(0, rect.top - margin - 4);
    const heightCap = reference ? 370 : filters ? 440 : 320;
    panel.style.maxHeight = `${Math.min(heightCap, view.innerHeight - margin * 2)}px`;
    const desired = Math.min(panel.scrollHeight, heightCap);
    const flip = below < desired && above > below;
    const available = flip ? above : below;
    const height = Math.min(desired, available);
    panel.style.maxHeight = `${Math.max(0, Math.min(heightCap, available))}px`;
    panel.style.overflowY = reference
      ? 'hidden'
      : filters || favored || desired > available
        ? 'auto'
        : 'visible';
    panel.style.left = `${left}px`;
    panel.style.insetInlineStart = `${left}px`;
    panel.style.top = `${Math.max(margin, Math.min(flip ? rect.top - height - 4 : rect.bottom + 4, view.innerHeight - margin - height))}px`;
  }
}
