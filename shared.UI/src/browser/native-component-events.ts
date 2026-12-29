import type { UiEmbeddedDispatchResult, UiEmbeddedInteractionEvent } from '../runtime/component.js';

/**
 * Native adapter boundary for all DOM event kinds, including non-bubbling
 * focus/blur events delivered through capture or focusin/focusout.
 * The adapter supplies normalized, non-secret facts and a semantic owner path.
 * A consumed semantic event stops DOM propagation; preventDefault is separate.
 */
export function dispatchUiNativeComponentEvent(
  native: Event,
  ownerPath: string,
  event: UiEmbeddedInteractionEvent,
  dispatch: (path: string, value: UiEmbeddedInteractionEvent) => UiEmbeddedDispatchResult,
): UiEmbeddedDispatchResult {
  const outcome = dispatch(ownerPath, event);
  if (outcome.preventDefault && native.cancelable) native.preventDefault();
  if (outcome.consumed) native.stopPropagation();
  return outcome;
}

/**
 * Normalize a native control event once, at the owning renderer boundary.
 * A native `change` following `input` must not commit the same edit twice.
 * Other DOM events carry only non-sensitive facts and follow semantic ancestry.
 * Credentials MUST use their dedicated Auth native-only policy, never this bridge.
 */
/** Deduplicate native input/change pairs without retaining elements after disposal. */
const recentInput = new WeakMap<Element, string>();

export function uiNativeFieldInteraction(native: Event): UiEmbeddedInteractionEvent | null {
  const target = native.target;
  if (
    !(
      target instanceof HTMLInputElement ||
      target instanceof HTMLSelectElement ||
      target instanceof HTMLTextAreaElement
    ) ||
    !target.hasAttribute('data-entry-control')
  )
    return null;
  if (target instanceof HTMLInputElement && target.type === 'password') return null;
  if (native.type === 'input' || native.type === 'change') {
    const isSelect = target instanceof HTMLSelectElement;
    const isCheck = target instanceof HTMLInputElement && target.type === 'checkbox';
    if (native.type === 'input' && (isSelect || isCheck)) return null;
    if (!isSelect && !isCheck) {
      if (native.type === 'change') {
        const duplicate = recentInput.get(target) === target.value;
        recentInput.delete(target);
        // Preserve completion without publishing the already accepted raw value.
        if (duplicate) return { type: 'control-complete' };
      } else recentInput.set(target, target.value);
    }
    const control = isSelect
      ? 'select'
      : isCheck
        ? 'checkbox'
        : target instanceof HTMLInputElement && target.type === 'number'
          ? 'number'
          : target.getAttribute('data-entry-control') === 'time'
            ? 'time'
            : 'text';
    return {
      type: 'control-input',
      ...(native.type === 'change' ? { completed: true } : {}),
      control,
      value: target.value,
      ...(isCheck && target instanceof HTMLInputElement ? { checked: target.checked } : {}),
    };
  }
  if (typeof KeyboardEvent !== 'undefined' && native instanceof KeyboardEvent)
    return { type: native.type, key: native.key, code: native.code };
  if (
    native.type === 'click' ||
    native.type === 'focusin' ||
    native.type === 'focusout' ||
    native.type === 'pointerdown' ||
    native.type === 'pointerup'
  )
    return { type: native.type };
  return null;
}

/** A retained, hidden/inert native surface does not own interaction or focus. */
export function uiNativeElementInteractive(element: HTMLElement | null): element is HTMLElement {
  return (
    !!element?.isConnected &&
    !element.closest('[hidden], [inert]') &&
    element.getClientRects().length > 0
  );
}

/** Native Field focus order, not button order. Exclude hidden native proxy selects,
 * read-only Fields and controls belonging to a collapsed presentation. */
const collectionControlSelector =
  'input[data-entry-control], select[data-entry-control], textarea[data-entry-control], ' +
  'button[data-entry-control], ' +
  '[data-entry-control] input, .manatos-enum-trigger, .manatos-reference-trigger';

function collectionItemControls(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(collectionControlSelector)).filter(
    (control) =>
      !control.matches('[disabled], [readonly], [type="hidden"], [tabindex="-1"]') &&
      !control.closest('[hidden], .is-readonly') &&
      control.getClientRects().length > 0,
  );
}

/** A parent surface must not intercept the item editor's keys in capture phase. */
export function uiCollectionEditorOwnsKey(event: KeyboardEvent): boolean {
  return (
    (event.key === 'Enter' || event.key === 'Escape') &&
    event.target instanceof Element &&
    !!event.target.closest('.manatos-collection-draft:not([hidden])')
  );
}

/** The item editor owns plain Enter on text Fields and Escape inside the draft.
 * Enter in multiline Fields and native selectors retains native behavior. */
export function uiCollectionEditorKeyboardAction(
  event: KeyboardEvent,
  root: HTMLElement,
  canAccept: boolean,
): 'accept' | 'cancel' | null {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.repeat ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return null;
  const target = event.target;
  if (!(target instanceof Element) || !root.contains(target)) return null;
  if (target.closest('[aria-expanded="true"]') || target instanceof HTMLSelectElement) return null;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    return 'cancel';
  }
  if (
    event.key !== 'Enter' ||
    !(target instanceof HTMLInputElement) ||
    target.disabled ||
    target.readOnly ||
    !['text', 'email', 'tel', 'number', 'url', 'search'].includes(target.type)
  )
    return null;
  const currentField = target.closest('[data-entry-field]');
  if (!currentField) return null;
  const controls = collectionItemControls(root);
  const index = controls.indexOf(target);
  if (index < 0) return null;
  const next = controls
    .slice(index + 1)
    .find((control) => control.closest('[data-entry-field]') !== currentField);
  event.preventDefault();
  event.stopPropagation();
  if (next) {
    next.focus();
    return null;
  }
  return canAccept ? 'accept' : null;
}

/** Focus the first available Field even when a new draft is still invalid. */
export function focusUiCollectionItem(root: ParentNode): void {
  collectionItemControls(root)[0]?.focus();
}

/** Presentation-only outside interaction; the canonical draft owns its dirty state.
 * A portaled selector is still inside its owning editor. */
export function uiCollectionEditorShouldCancelOutside(
  event: PointerEvent,
  draft: HTMLElement,
  modified: boolean,
  ownsOverlay: (node: Node) => boolean,
): boolean {
  const target = event.target;
  if (
    modified ||
    event.button !== 0 ||
    !draft.isConnected ||
    !draft.getClientRects().length ||
    !(target instanceof Element) ||
    event.composedPath().includes(draft) ||
    ownsOverlay(target)
  )
    return false;
  const targetDialog = target.closest('[role="dialog"]');
  return !targetDialog || targetDialog === draft.closest('[role="dialog"]');
}
