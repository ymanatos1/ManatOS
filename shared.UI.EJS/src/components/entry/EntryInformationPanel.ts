import {
  uiEntryInformationPanel,
  type UiEntryLayoutItem,
  type UiEntryLevel,
  type UiEntryPresentationExpressionContext,
  type UiRuntimeCatalogue,
} from '@manatos/shared-ui';
import type { MetadataLanguage } from '@manatos/shared/modern';

type ComponentItem = Extract<UiEntryLayoutItem, { kind: 'component' }>;

/** Refresh passive native panels in place; no private lifecycle, state or server calls. */
export function updateEntryInformationPanels(
  scope: HTMLElement,
  layout: readonly UiEntryLayoutItem[],
  level: UiEntryLevel,
  entityKey: string,
  language: MetadataLanguage,
  expressionContext?: UiEntryPresentationExpressionContext,
  runtime?: UiRuntimeCatalogue,
): void {
  const visit = (items: readonly UiEntryLayoutItem[]): void => {
    for (const item of items) {
      if (item.kind === 'component' && item.component.key === 'information-panel') {
        const node = Array.from(
          scope.querySelectorAll<HTMLElement>('[data-entry-component-key="information-panel"]'),
        ).find((candidate) => candidate.dataset['entryLayoutId'] === item.layoutId);
        if (!node) continue;
        const info = uiEntryInformationPanel(
          (item as ComponentItem).component,
          level.data.current,
          language,
          expressionContext ?? null,
          level.state.entry.mode,
          level.state.entry.permissions,
          entityKey,
          runtime,
        );
        node.hidden = !info;
        if (!info) continue;
        node.dataset['entryPanelTone'] = info.tone;
        const heading = node.querySelector<HTMLElement>('[data-entry-information-title]');
        const body = node.querySelector<HTMLElement>('[data-entry-information-text]');
        const icon = node.querySelector<HTMLElement>('[data-entry-information-icon]');
        if (heading) heading.textContent = info.title;
        if (body) body.textContent = info.text;
        if (icon) {
          icon.className = info.icon ? `bi bi-${info.icon}` : '';
          icon.hidden = !info.icon;
        }
      } else if ('content' in item) visit(item.content);
    }
  };
  visit(layout);
}
