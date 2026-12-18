import { CHANGE_REPORT_POPUP, type UiSurfaceOpenOptions } from '@manatos/shared-ui';
import { PopupBase, type EjsPopupHost } from '../popups/PopupBase.js';

/** Standard semantic popup registered with the existing EJS Surface manager. */
export class ChangeReportPopup extends PopupBase {
  constructor(invocation: UiSurfaceOpenOptions, host: EjsPopupHost) {
    super('semantic.changeReport', CHANGE_REPORT_POPUP, invocation, host);
  }
}
