import { Component } from '@angular/core';
import {
  uiReadonlyObjectPopupDefinition,
  uiReadonlyObjectRecoveryCapability,
  createMessagePopupDefinition,
  type UiPopupDefinition,
} from '@manatos/shared-ui';
import { PopupBase } from './PopupBase';
import { PopupTitle } from '../../surfaces/PopupTitle';
import { AuthPopupActions } from '../../auth/AuthPopupActions';
import { PopupBodyOutlet } from './PopupBodyOutlet';
import { PopupFooterActions } from './PopupFooterActions';

/** Existing popup host, metadata-driven readonly body; never an editable Entry. */
@Component({
  selector: 'manatos-readonly-object-popup',
  standalone: true,
  templateUrl: './Popup.html',
  styleUrls: ['../../auth/AuthPopup.css', '../../auth/RegisterPopup.css'],
  imports: [PopupTitle, AuthPopupActions, PopupBodyOutlet, PopupFooterActions],
})
export class ReadonlyObjectPopup extends PopupBase {
  protected definition: UiPopupDefinition = createMessagePopupDefinition(
    'message.alert',
    '@CM.Notice',
    [{ id: 'ok', label: '@CM.Ok' }],
  );
  override open(
    invocation: Parameters<PopupBase['open']>[0] = {},
    event?: Parameters<PopupBase['open']>[1],
  ) {
    this.definition = uiReadonlyObjectPopupDefinition(
      String(invocation.params?.['objectKey'] ?? ''),
      this.nativeRoot() ?? undefined,
    );
    const existing = this.popupContext();
    const popup = super.open(invocation, event);
    if (!existing) {
      const runtime = popup.nativeRuntime;
      const root = this.nativeRoot();
      if (!runtime || !root) throw new Error('Readonly object recovery owner unavailable');
      runtime.surface.registerRecoveryCapability(
        uiReadonlyObjectRecoveryCapability(
          this.nativeParent(),
          () => runtime.level.data.content,
          root,
        ),
      );
    }
    return popup;
  }
}
