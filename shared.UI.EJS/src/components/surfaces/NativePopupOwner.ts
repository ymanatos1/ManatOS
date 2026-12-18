/** Physical native Popup owner for EJS1. No legacy CTX owner or business duplicate. */
import {
  Ctx2UiPopupRuntime,
  type Ctx2UiRoot,
  type Ctx2UiSurfaceRuntime,
  type UiPopupDefinition,
  type UiSurfaceOpenOptions,
} from '@manatos/shared-ui';
import type { EjsPopupOwner, PopupPresentationRuntime } from './PopupPresentationContracts.js';

/** The existing CTX2 Popup validates foreign parent, ownership and child lifecycle. */
export function createNativeEjsPopupOwner(
  root: Ctx2UiRoot,
  definition: UiPopupDefinition,
  invocation: UiSurfaceOpenOptions,
  parent: Ctx2UiSurfaceRuntime | null = null,
): EjsPopupOwner {
  const popup = new Ctx2UiPopupRuntime(root, definition, { invocation, parent });
  const runtime: PopupPresentationRuntime = popup;
  return {
    runtime,
    nativeSurface: popup.surface,
    onEvent: (listener) => popup.onPresentationEvent(listener),
  };
}
