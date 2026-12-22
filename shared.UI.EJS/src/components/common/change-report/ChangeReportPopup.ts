import { changeReportPopupDefinition, type UiSurfaceOpenOptions } from '@manatos/shared-ui';
import { PopupBase, type EjsPopupHost } from '../popups/PopupBase.js';

/** Standard semantic popup registered with the existing EJS Surface manager. */
export class ChangeReportPopup extends PopupBase {
  constructor(invocation: UiSurfaceOpenOptions, host: EjsPopupHost) {
    const definition = changeReportPopupDefinition(invocation.params);
    super(definition.id, definition, invocation, host);
  }
}
