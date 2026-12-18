import { UiPopupRuntime } from '@manatos/shared-ui/legacy-oracle';
/**
 * EJS Popup presentation boundary for Step 15G2C.
 *
 * Both original UIS Popup business implementations supply this SAME public
 * renderer contract. The EJS DOM/credential presenter never owns a CTX model.
 * A native host has a CTX2 root and NO legacy ContextTreeRuntime, and vice versa.
 * Modern EJS1 uses the native branch; the old branch is retained for compatibility.
 */
import type { ContextTreeRuntime, ManatOSRuntimeRootContext } from '@manatos/shared';
import {
  type Ctx2UiRoot,
  type Ctx2UiSurfaceRuntime,
  type UiPopupDefinition,
  type UiSurfaceOpenOptions,
} from '@manatos/shared-ui';

export type {
  PopupPresentationRuntime,
  NativePopupRendererContract,
  EjsPopupOwner,
} from './PopupPresentationContracts.js';
import type { EjsPopupOwner, PopupPresentationRuntime } from './PopupPresentationContracts.js';
import { createNativeEjsPopupOwner } from './NativePopupOwner.js';

export type EjsPopupOwnerSource =
  | {
      readonly context: ContextTreeRuntime<ManatOSRuntimeRootContext>;
      readonly nativeRoot?: never;
      readonly nativeParent?: never;
    }
  | {
      readonly nativeRoot: Ctx2UiRoot;
      readonly nativeParent?: Ctx2UiSurfaceRuntime | null;
      readonly context?: never;
    };

/** Exactly one live context owner is mandatory; no two-tree fallback. */
export function createEjsPopupOwner(
  source: EjsPopupOwnerSource,
  definition: UiPopupDefinition,
  invocation: UiSurfaceOpenOptions,
): EjsPopupOwner {
  const hasLegacy = source.context != null;
  const hasNative = source.nativeRoot != null;
  if (hasLegacy === hasNative || (hasLegacy && source.nativeParent != null))
    throw new Error('EJS Popup requires exactly one exclusive context owner.');
  if (hasNative)
    return createNativeEjsPopupOwner(
      source.nativeRoot!,
      definition,
      invocation,
      source.nativeParent ?? null,
    );
  // Compiler checks that legacy compatibility still implements the ONE native renderer contract.
  const popup = new UiPopupRuntime(source.context!, definition, null, invocation);
  const runtime: PopupPresentationRuntime = popup;
  return { runtime, nativeSurface: null, onEvent: (listener) => popup.onSurfaceEvent(listener) };
}
