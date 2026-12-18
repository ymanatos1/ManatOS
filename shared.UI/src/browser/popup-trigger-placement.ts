/** EJS0's trigger placement, adapted to the exact physical CTX2 Page owner. */
export interface UiPopupTriggerRect {
  readonly left: number;
  readonly width: number;
  readonly bottom: number;
}

export function observeUiPopupTrigger(
  doc: Document,
  pageOwner: (path: string) => object | null | undefined,
) {
  let captured: { owner: object; rect: UiPopupTriggerRect } | null = null;
  const capture = (event: Event): void => {
    captured = null;
    const trigger =
      event.target instanceof Element ? event.target.closest('button, a, [role="button"]') : null;
    const path = trigger?.closest('[data-ui-level-path]')?.getAttribute('data-ui-level-path');
    const owner = path === 'ctx.ui.level' ? pageOwner(path) : null;
    if (!trigger || !owner) return;
    const { left, width, bottom, height } = trigger.getBoundingClientRect();
    if (![left, width, bottom, height].every(Number.isFinite) || (!width && !height)) return;
    captured = { owner, rect: { left, width, bottom } };
  };
  // Pointer capture preserves the geometry before a control is removed;
  // click capture also covers keyboard activation.
  doc.addEventListener('pointerdown', capture, true);
  doc.addEventListener('click', capture, true);
  return {
    take(owner: object): UiPopupTriggerRect | null {
      const rect = captured?.owner === owner ? captured.rect : null;
      captured = null;
      return rect;
    },
    clear(): void {
      captured = null;
    },
    dispose(): void {
      captured = null;
      doc.removeEventListener('pointerdown', capture, true);
      doc.removeEventListener('click', capture, true);
    },
  };
}

/** Retain the modal's existing sizing/flex rules, including debugger docking.
 * Translate only its position and keep it within the available backdrop. */
export function placeUiPopupAtTrigger(
  dialog: HTMLElement,
  anchor: UiPopupTriggerRect | null | undefined,
): () => void {
  const backdrop = dialog.parentElement;
  const view = dialog.ownerDocument.defaultView;
  if (!anchor || !backdrop || !view) return () => {};
  const original = dialog.style.translate;
  let dx = 0;
  let dy = 0;
  const place = (): void => {
    if (!dialog.isConnected) return;
    const bounds = backdrop.getBoundingClientRect();
    const rect = dialog.getBoundingClientRect();
    const padding = view.getComputedStyle(backdrop);
    const left = bounds.left + Math.max(8, parseFloat(padding.paddingLeft) || 0);
    const right = bounds.right - Math.max(8, parseFloat(padding.paddingRight) || 0);
    const top = bounds.top + Math.max(8, parseFloat(padding.paddingTop) || 0);
    const bottom = bounds.bottom - Math.max(8, parseFloat(padding.paddingBottom) || 0);
    if (rect.width > right - left || rect.height > bottom - top) {
      dx = dy = 0;
    } else {
      const x = Math.max(
        left,
        Math.min(right - rect.width, anchor.left + (anchor.width - rect.width) / 2),
      );
      const y = Math.max(top, Math.min(bottom - rect.height, anchor.bottom + 8));
      dx = Math.round(x - (rect.left - dx));
      dy = Math.round(y - (rect.top - dy));
    }
    dialog.style.translate = `${dx}px ${dy}px`;
  };
  place();
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
  observer?.observe(backdrop);
  observer?.observe(dialog);
  view.addEventListener('resize', place);
  return () => {
    observer?.disconnect();
    view.removeEventListener('resize', place);
    dialog.style.translate = original;
  };
}
