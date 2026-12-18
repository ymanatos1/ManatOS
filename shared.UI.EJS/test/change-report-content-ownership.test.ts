// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { UiChangeReport } from '@manatos/shared-ui';
import type { UiPopupRuntime } from '@manatos/shared-ui/legacy-oracle';
import { ChangeReportContent } from '../src/components/common/change-report/ChangeReportContent.js';

describe('EJS1 Change Report child ownership', () => {
  it('refreshes its own DOM and preserves the expansion state', () => {
    const report: UiChangeReport = {
      kind: 'entry',
      count: 1,
      summary: 'One change',
      nodes: [{ id: 'entry', label: 'User', expanded: true }],
    };
    const runtime = {
      activeTab: { id: 'main' },
      level: { data: { content: { report } } },
    } as unknown as UiPopupRuntime;
    const root = document.createElement('div');
    root.innerHTML = '<section class="ejs-semantic-popup-content" data-popup-tab="main"></section>';
    const content = root.querySelector('section')!;
    const owner = new ChangeReportContent();
    owner.mount(content, runtime, 'EN');
    const node = content.querySelector<HTMLDetailsElement>('details[data-change-node-path]')!;
    expect(node).toBeDefined();
    node.open = false;
    owner.refreshLanguage(root, runtime, 'EL');
    expect(content.querySelectorAll('.ejs-change-report-frame').length).toBe(1);
    expect(content.querySelector<HTMLDetailsElement>('details[data-change-node-path]')?.open).toBe(
      false,
    );
  });
});
