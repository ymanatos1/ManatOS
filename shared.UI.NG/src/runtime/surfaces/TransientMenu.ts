import {
  AfterViewInit,
  Directive,
  ElementRef,
  Injectable,
  OnDestroy,
  inject,
  input,
} from '@angular/core';
import {
  UI_FAVORED_LIST_PANEL_WIDTH,
  UiTransientOverlayOwnership,
  placeUiOverlayByParent,
  type UiTransientOverlayOptions,
} from '@manatos/shared-ui';

type ActiveMenu = UiTransientOverlayOptions & {
  readonly panel: HTMLElement;
  readonly anchor: HTMLElement;
  readonly focusTarget?: HTMLElement;
  readonly dismiss: () => void;
  readonly origin: HTMLElement;
  readonly nextSibling: Node | null;
  readonly originalStyle: string | null;
};

/** Native placement for clipping-safe Angular overlays. */
@Injectable({ providedIn: 'root' })
export class UiTransientMenuCoordinator {
  private readonly ownership = new UiTransientOverlayOwnership<ActiveMenu>((entry) => {
    if (!this.ownership.active) this.stopListeners();
    entry.panel.style.display = 'none';
  });
  owns(owner: HTMLElement, node: Node): boolean {
    return this.ownership.owns(owner, node);
  }
  private readonly outside = (event: PointerEvent): void => this.ownership.outside(event);
  private readonly keyboard = (event: KeyboardEvent): void => this.ownership.escape(event);
  readonly dismissAll = (): void => this.ownership.dismissAll();
  private readonly reposition = (): void =>
    this.ownership.reposition((entry) => this.position(entry));
  private position(entry: ActiveMenu | undefined): void {
    if (!entry) return;
    const { panel: menu, anchor } = entry;
    if (!menu.isConnected || !anchor.isConnected) {
      this.ownership.dismiss(menu);
      return;
    }
    const rect = anchor.getBoundingClientRect();
    // A scrolled-away anchor must not leave a detached ghost panel on screen.
    if (
      rect.bottom <= 0 ||
      rect.top >= window.innerHeight ||
      rect.right <= 0 ||
      rect.left >= window.innerWidth
    ) {
      this.ownership.dismiss(menu);
      return;
    }
    const margin = 8;
    const viewportWidth = Math.max(0, window.innerWidth - margin * 2);
    const viewportHeight = Math.max(0, window.innerHeight - margin * 2);
    const isTools = menu.classList.contains('manatos-field-tool-menu');
    const isReference = menu.classList.contains('manatos-reference-quick-panel');
    const isFilters =
      menu.classList.contains('manatos-list-filters') ||
      menu.classList.contains('manatos-favored-list-super-filters') ||
      menu.hasAttribute('data-list-super-filter-panel');
    const isEnum = menu.classList.contains('manatos-enum-menu');
    const favored = menu.hasAttribute('data-list-favored-panel');
    const illustratedChoices = isEnum && menu.querySelector('.manatos-field-option-image');
    const desiredWidth = isTools
      ? 240
      : isReference
        ? 420
        : isFilters
          ? 500
          : favored
            ? UI_FAVORED_LIST_PANEL_WIDTH
            : Math.max(
                rect.width,
                menu.classList.contains('manatos-list-view-menu')
                  ? 150
                  : illustratedChoices
                    ? 304
                    : 180,
              );
    const width = Math.max(0, Math.min(desiredWidth, viewportWidth));
    if (
      entry.placement === 'centered-on-parent' &&
      placeUiOverlayByParent(menu, anchor, width, 440, margin)
    )
      return;
    menu.style.width = `${width}px`;
    menu.style.minWidth = '0';
    menu.style.maxWidth = `${viewportWidth}px`;
    menu.style.boxSizing = 'border-box';
    menu.style.right = 'auto';
    menu.style.insetInlineEnd = 'auto';
    menu.style.margin = '0';
    const preferredLeft = menu.classList.contains('manatos-entry-save-menu')
      ? rect.right - width
      : rect.left;
    const left = Math.max(margin, Math.min(preferredLeft, window.innerWidth - width - margin));
    const below = Math.max(0, window.innerHeight - rect.bottom - margin - 4);
    const above = Math.max(0, rect.top - margin - 4);
    // Measure unconstrained first, then choose the side with sufficient space.
    menu.style.maxHeight = `${viewportHeight}px`;
    const heightCap = isReference ? 370 : isEnum ? 260 : isFilters ? 440 : 320;
    const desiredHeight = Math.min(menu.scrollHeight, heightCap);
    const flip = below < desiredHeight && above > below;
    const available = Math.max(0, flip ? above : below);
    const height = Math.min(desiredHeight, available, viewportHeight);
    menu.style.maxHeight = `${Math.min(heightCap, available, viewportHeight)}px`;
    menu.style.overflowY = isReference
      ? 'hidden'
      : isFilters || favored || desiredHeight > available
        ? 'auto'
        : 'visible';
    menu.style.left = `${left}px`;
    menu.style.insetInlineStart = `${left}px`;
    const preferredTop = flip ? rect.top - height - 4 : rect.bottom + 4;
    menu.style.top = `${Math.max(
      margin,
      Math.min(preferredTop, window.innerHeight - height - margin),
    )}px`;
  }
  dismiss(): void {
    this.ownership.dismiss();
  }
  private stopListeners(): void {
    document.removeEventListener('pointerdown', this.outside, true);
    document.removeEventListener('keydown', this.keyboard, true);
    window.removeEventListener('resize', this.reposition);
    window.removeEventListener('scroll', this.reposition, true);
    window.removeEventListener('manatos:navigation-menu-open', this.dismissAll);
  }
  mount(
    menu: HTMLElement,
    anchor: HTMLElement,
    dismiss: () => void,
    focusTarget?: HTMLElement | null,
    options: UiTransientOverlayOptions = {},
  ): (restore?: boolean) => void {
    const origin = menu.parentElement;
    if (!origin) return () => {};
    const entry: ActiveMenu = {
      panel: menu,
      anchor,
      dismiss,
      ...(focusTarget ? { focusTarget } : {}),
      origin,
      nextSibling: menu.nextSibling,
      originalStyle: menu.getAttribute('style'),
      ...options,
    };
    const depth = this.ownership.open(entry);
    if (depth < 0) return () => {};
    window.dispatchEvent(new CustomEvent('manatos:transient-menu-open'));
    menu.dataset['manatosTransientOverlay'] = 'true';
    // A floating Tools menu keeps its semantic owner in the existing Entry level.
    if (menu.classList.contains('manatos-field-tool-menu')) {
      const field = anchor.closest<HTMLElement>('[data-entry-field]');
      const level = anchor.closest<HTMLElement>('[data-ui-level-path]');
      if (field?.dataset['entryField'] && level?.dataset['uiLevelPath']) {
        menu.dataset['uiOverlayField'] = field.dataset['entryField'];
        menu.dataset['uiOverlayOwnerPath'] = level.dataset['uiLevelPath'];
      }
    }
    // Body portaling avoids clipping/parent scrollbars. Preserve popup-local
    // typography/font scaling, which otherwise disappears with DOM ancestry.
    const anchorStyle = getComputedStyle(anchor);
    menu.style.setProperty(
      '--manatos-font-scale',
      anchorStyle.getPropertyValue('--manatos-font-scale').trim() || '1',
    );
    menu.style.font = anchorStyle.font;
    menu.style.color = anchorStyle.color;
    document.body.appendChild(menu);
    menu.style.position = 'fixed';
    menu.style.zIndex = String(2147483000 + depth);
    let released = false;
    const restorePlacement = (restore: boolean) => {
      if (released) return;
      released = true;
      if (!this.ownership.active) this.stopListeners();
      delete menu.dataset['manatosTransientOverlay'];
      delete menu.dataset['uiOverlayField'];
      delete menu.dataset['uiOverlayOwnerPath'];
      if (entry.originalStyle === null) menu.removeAttribute('style');
      else menu.setAttribute('style', entry.originalStyle);
      // On Angular view destruction, restoring to an already-retired @if block
      // would reinsert orphaned "ghost" menus. Restore only for a live remount
      // (e.g. floating Filters changing to docked); destroy removes the portal.
      if (restore && origin.isConnected)
        origin.insertBefore(
          menu,
          entry.nextSibling?.parentNode === origin ? entry.nextSibling : null,
        );
      else menu.remove();
    };
    this.position(entry);
    if (this.ownership.panelEntry(menu) !== entry) {
      restorePlacement(false);
      return () => {};
    }
    document.addEventListener('pointerdown', this.outside, true);
    document.addEventListener('keydown', this.keyboard, true);
    window.addEventListener('resize', this.reposition);
    window.addEventListener('scroll', this.reposition, true);
    window.addEventListener('manatos:navigation-menu-open', this.dismissAll);
    return (restore = true) => {
      if (!this.ownership.release(entry, () => restorePlacement(restore)))
        restorePlacement(restore);
    };
  }
}

/** Native templates retain semantic ownership; the directive owns only placement/dismissal. */
@Directive({ selector: '[manatosTransientMenu]', standalone: true })
export class TransientMenuDirective implements AfterViewInit, OnDestroy {
  readonly anchor = input.required<HTMLElement | null>({ alias: 'manatosTransientMenu' });
  readonly focusTarget = input<HTMLElement | null>(null, { alias: 'manatosTransientFocus' });
  readonly onDismiss = input.required<() => void>({ alias: 'onTransientDismiss' });
  private readonly coordinator = inject(UiTransientMenuCoordinator);
  private readonly element = inject(ElementRef<HTMLElement>);
  private release: ((restore?: boolean) => void) | null = null;
  ngAfterViewInit(): void {
    const anchor = this.anchor();
    if (!anchor) return;
    this.release = this.coordinator.mount(
      this.element.nativeElement,
      anchor,
      () => this.onDismiss()(),
      this.focusTarget(),
    );
  }
  ngOnDestroy(): void {
    this.release?.(false);
    this.release = null;
  }
}
