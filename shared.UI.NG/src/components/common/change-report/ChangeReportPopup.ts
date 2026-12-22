import { Component, computed } from '@angular/core';
import { resolveMetadataText, type MetadataLanguage } from '@manatos/shared/modern';
import {
  CHANGE_REPORT_POPUP,
  changeReportPopupDefinition,
  localizedChangeReport,
  type UiChangeReport,
  type UiPopupDefinition,
  type UiSurfaceOpenOptions,
  type UiSurfaceEventListener,
  type UiPopupLevel,
} from '@manatos/shared-ui';
import { PopupBase } from '../popups/PopupBase';
import { PopupTitle } from '../../surfaces/PopupTitle';
import { AuthPopupActions } from '../../auth/AuthPopupActions';
import { HierarchicalReport } from './HierarchicalReport';

/** Domain-independent semantic popup. PopupBase owns CTX, focus, modal and disposal. */
@Component({
  selector: 'manatos-change-report-popup',
  standalone: true,
  imports: [PopupTitle, AuthPopupActions, HierarchicalReport],
  templateUrl: './ChangeReportPopup.html',
  styleUrls: ['../../auth/AuthPopup.css', './HierarchicalReport.css'],
})
export class ChangeReportPopup extends PopupBase {
  protected definition: UiPopupDefinition = CHANGE_REPORT_POPUP;
  override open(
    invocation: UiSurfaceOpenOptions = {},
    onSurfaceEvent?: UiSurfaceEventListener<UiPopupLevel>,
  ) {
    this.definition = changeReportPopupDefinition(invocation.params);
    return super.open(invocation, onSurfaceEvent);
  }
  protected readonly reportLanguage = computed<MetadataLanguage>(() =>
    this.currentLanguage()?.id?.toLowerCase() === 'el' ? 'EL' : 'EN',
  );
  protected readonly report = computed<UiChangeReport | null>(() => {
    const value = this.popupContext()?.level().data.content['report'];
    return value && typeof value === 'object' && !Array.isArray(value)
      ? localizedChangeReport(value as UiChangeReport, this.reportLanguage())
      : null;
  });
  protected readonly title = computed(() => {
    this.popupContext();
    const title = this.definition.view!.title;
    return {
      title: resolveMetadataText(String(title.title), this.reportLanguage()),
      subtitle: '',
      icon: title.icon,
    };
  });
}
