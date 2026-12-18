import type { PopupPresentationRuntime } from '../../surfaces/PopupPresentationContracts.js';
import { type UiChangeReport } from '@manatos/shared-ui';
import { renderHierarchicalReport } from './HierarchicalReport.js';

/** Concrete Change Report owns its language refresh and expansion-preserving DOM updates. */
export class ChangeReportContent {
  private report(runtime: PopupPresentationRuntime): UiChangeReport | null {
    const value = runtime.level.data.content['report'];
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as UiChangeReport)
      : null;
  }

  mount(root: HTMLElement, runtime: PopupPresentationRuntime, language: 'EN' | 'EL'): void {
    const report = this.report(runtime);
    if (report) renderHierarchicalReport(root, report, language);
  }

  refreshLanguage(
    root: HTMLElement,
    runtime: PopupPresentationRuntime,
    language: 'EN' | 'EL',
  ): void {
    const report = this.report(runtime);
    if (!report) return;
    const content = root.querySelector<HTMLElement>(
      `[data-popup-tab="${runtime.activeTab.id}"].ejs-semantic-popup-content`,
    );
    if (!content) return;
    const expansion = new Map<string, boolean>();
    for (const node of content.querySelectorAll<HTMLDetailsElement>(
      'details[data-change-node-path]',
    )) {
      const path = node.dataset['changeNodePath'];
      if (path) expansion.set(path, node.open);
    }
    content.querySelector('.ejs-change-report-frame')?.remove();
    renderHierarchicalReport(content, report, language, expansion);
  }
}
