import type { UiChangeReport } from '../../components/common/change-report/change-report.js';
import type { UiSurfaceManager } from './uiSurfaceManager.js';

/** A decision authorizes only the draft and owner captured when Discard is chosen. */
export type UiDiscardApproval = () => boolean;

/** Optional presentation of the source Surface, resolved without taking ownership of its CTX. */
export interface UiDirtyClosePresentation {
  readonly ownerLabel?: string;
  /** A pending write must be resolved before ordinary exit is allowed. */
  readonly canExit?: () => boolean;
  readonly captureDiscardApproval?: () => UiDiscardApproval;
  readonly reviewChanges?: () => UiChangeReport | null;
  /** Fixed opening-time Save eligibility, not a live popup subscription. */
  readonly allowSaving?: boolean;
  /** Current runtime guard, checked again before the actual transaction. */
  readonly canSave?: () => boolean;
  /** A real persistence operation; native Save settles the handoff before commit notification. */
  readonly save?: (handoff?: (saved: boolean) => void) => Promise<boolean>;
  /** Reconcile a committed Create after the decision closes, before any requested exit. */
  readonly onSaveSettled?: (saved: boolean) => void;
  /** Persistence failure belongs to the invoking host, not the decision popup. */
  readonly onSaveError?: (error: unknown) => void;
}

/**
 * One pending user-authorized exit per application host. No dirty Page state is
 * destroyed in prepare or decision; dismissal of the decision or its review
 * preserves the originally mounted Page and its original/current values.
 */
export class UiDirtyCloseCoordinator {
  private pending = false;
  private approvedHostUnload: boolean | UiDiscardApproval = false;

  /** A full document navigation initiated within ManatOS uses the same decision
   * as a Page transition. External navigation keeps the native browser warning.
   */
  requestHostNavigation(
    url: string,
    location: Pick<Location, 'href' | 'origin' | 'assign'>,
    isDirty: () => boolean,
    surfaces: UiSurfaceManager,
    presentation: () => UiDirtyClosePresentation,
  ): void {
    const target = new URL(url, location.href);
    const current = new URL(location.href);
    const fragmentOnly =
      target.origin === current.origin &&
      target.pathname === current.pathname &&
      target.search === current.search &&
      target.hash !== current.hash;
    const assign = (approved: boolean | UiDiscardApproval): void => {
      this.approvedHostUnload = approved;
      try {
        location.assign(target.href);
      } catch (error) {
        this.approvedHostUnload = false;
        throw error;
      }
    };
    if (target.origin !== location.origin || fragmentOnly) {
      assign(false);
      return;
    }
    this.requestExit(
      isDirty,
      (discarded, approval) => assign(approval ?? discarded),
      surfaces,
      presentation(),
    );
  }

  /** A semantic approval bypasses only the ensuing native unload warning. */
  protectUnload(event: BeforeUnloadEvent, isDirty: () => boolean): void {
    const approved = this.approvedHostUnload;
    this.approvedHostUnload = false;
    if ((typeof approved === 'function' ? approved() : approved) || !isDirty()) return;
    event.preventDefault();
    event.returnValue = '';
  }

  requestExit(
    isDirty: () => boolean,
    // Only explicit Discard authorizes bypassing a subsequent dirty check.
    // A confirmed Save can reuse the just-verified session, not a discard approval.
    continueExit: (discarded: boolean, approval?: UiDiscardApproval, committed?: boolean) => void,
    surfaces: UiSurfaceManager,
    presentation: UiDirtyClosePresentation = {},
  ): void {
    if (this.pending || presentation.canExit?.() === false) return;
    if (!isDirty()) {
      continueExit(false);
      return;
    }
    this.pending = true;
    const allowSaving =
      presentation.allowSaving === true && typeof presentation.save === 'function';
    let saving = false;
    try {
      const popup = surfaces.open('semantic.unsavedChanges', {
        params: { ownerLabel: presentation.ownerLabel ?? '', allowSaving },
        events: {
          discard: 'dirty-close-discard',
          review: 'dirty-close-review',
          ...(allowSaving ? { save: 'dirty-close-save' } : {}),
        },
        allowXClosure: true,
        allowBackdropClosure: false,
      });
      popup.onEvent((name) => {
        if (name === 'disposing') {
          this.pending = false;
          return;
        }
        if (!this.pending || !popup.isOpen() || saving) return;
        if (name === 'dirty-close-save') {
          if (
            !allowSaving ||
            !presentation.save ||
            presentation.canSave?.() === false ||
            presentation.canExit?.() === false
          )
            return;
          saving = true;
          void (async () => {
            try {
              popup.setBusy(true);
              let settled = false;
              const complete = (saved: boolean): void => {
                if (settled) return;
                settled = true;
                if (!this.pending || !popup.isOpen()) return;
                popup.setBusy(false);
                // An unsuccessful or uncertain Save leaves its draft and inline
                // recovery/confirmation with the Entry, never authorizes exit.
                const exit = saved && presentation.canExit?.() !== false;
                this.pending = false;
                popup.close('flow');
                if (!popup.isOpen()) presentation.onSaveSettled?.(saved);
                if (exit) continueExit(false, undefined, true);
              };
              complete(await presentation.save!(complete));
            } catch (error) {
              presentation.onSaveError?.(error);
            } finally {
              if (popup.isOpen()) popup.setBusy(false);
              saving = false;
            }
          })();
          return;
        }
        if (name === 'dirty-close-review') {
          // The report is another *child* Popup Surface. Closing that report
          // returns to the still-pending decision without changing the Page.
          const report = presentation.reviewChanges?.();
          if (report?.count) {
            surfaces.open('semantic.changeReport', {
              params: { report },
              allowXClosure: true,
              allowBackdropClosure: false,
            });
          }
          return;
        }
        if (name !== 'dirty-close-discard' || presentation.canExit?.() === false) return;
        const approval = presentation.captureDiscardApproval?.();
        this.pending = false;
        popup.close('flow');
        if (approval) continueExit(true, approval);
        else continueExit(true);
      });
    } catch (error) {
      this.pending = false;
      throw error;
    }
  }
}
