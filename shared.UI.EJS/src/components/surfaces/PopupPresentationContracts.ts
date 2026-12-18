/** EJS Popup renderer contract owned by the native CTX2 implementation.
 * Legacy owner implements the same presentation shape as a compatibility consumer;
 * native renderer and Flow never depend on its type or lifecycle.
 */
import type { Ctx2UiPopupRuntime, UiPopupLevel, UiSurfaceEventListener } from '@manatos/shared-ui';

/** No private legacy fields: the exact public API consumed by existing EJS presenters. */
export type PopupPresentationRuntime = Pick<
  Ctx2UiPopupRuntime,
  | 'definition'
  | 'views'
  | 'hasTabs'
  | 'instanceId'
  | 'levelPath'
  | 'level'
  | 'activeTab'
  | 'setFieldValue'
  | 'setSensitiveFacts'
  | 'commitBaseline'
  | 'tabVisible'
  | 'tabEnabled'
  | 'tabRequired'
  | 'tabInvalidated'
  | 'acknowledgeTab'
  | 'canSelectTab'
  | 'selectTab'
  | 'reconcileTabLayout'
  | 'setBusy'
  | 'setNotice'
  | 'setResource'
  | 'setResourceStatus'
  | 'subscribe'
  | 'onAction'
  | 'requestAction'
  | 'requestSurfaceAction'
  | 'setClosingResult'
  | 'notifyShown'
  | 'dispose'
>;

/** The original EJS presenter consumes native Popup operations, not legacy CTX owners. */
type Assert<T extends true> = T;
export type NativePopupRendererContract = Assert<
  Ctx2UiPopupRuntime extends PopupPresentationRuntime ? true : false
>;

export interface EjsPopupOwner {
  readonly runtime: PopupPresentationRuntime;
  /** The physical native owner for identity tests; null in legacy EJS. */
  readonly nativeSurface: Ctx2UiPopupRuntime['surface'] | null;
  /** Existing UiSurfaceHandle event contract: synchronous read-only Popup level. */
  onEvent(listener: UiSurfaceEventListener<UiPopupLevel>): () => void;
}
