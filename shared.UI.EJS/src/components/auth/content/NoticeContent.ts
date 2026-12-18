import type { PopupPresentationRuntime } from '../../surfaces/PopupPresentationContracts.js';
import { createNativeElement } from '../../native-template.js';
import { type UiPopupContentDefinition } from '@manatos/shared-ui';

/**
 * One visible notice region is an explicit registered child. Only the popup
 * runtime owns message status; this child must not invent a parallel store.
 * Breakpoint: append() when the host composes the semantic notice slot.
 */
export class NoticeContent {
  /** The popup coordinates updates; the Notice alone writes its own native status. */
  refresh(root: HTMLElement, popup: PopupPresentationRuntime): void {
    for (const notice of root.querySelectorAll<HTMLElement>('[data-ejs-popup-notice]')) {
      notice.textContent = popup.level.state.notice ?? '';
      notice.classList.toggle('sign-in-notice-danger', popup.level.state.noticeTone === 'danger');
    }
  }

  append(item: Extract<UiPopupContentDefinition, { kind: 'notice' }>, parent: HTMLElement): void {
    parent.append(createNativeElement('AuthNotice', { Id: item.id }));
  }
}
