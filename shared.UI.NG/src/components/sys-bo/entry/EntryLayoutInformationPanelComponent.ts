import { Component, computed, inject, input } from '@angular/core';
import { uiEntryInformationPanel, type UiEntryLayoutItem } from '@manatos/shared-ui';
import { EntryContext } from './EntryContext';
import { injectEntryPresentationLanguage } from './EntryTabPresentation';

type ComponentItem = Extract<UiEntryLayoutItem, { kind: 'component' }>;

/** Passive, metadata-driven information panel; no extra Entry/Field owner. */
@Component({
  selector: 'manatos-entry-layout-information-panel',
  standalone: true,
  host: { style: 'display: contents' },
  templateUrl: './EntryLayoutInformationPanelComponent.html',
})
export class EntryLayoutInformationPanelComponent {
  readonly item = input.required<ComponentItem>();
  protected readonly entry = inject(EntryContext);
  protected readonly language = injectEntryPresentationLanguage();
  protected readonly panel = computed(() =>
    uiEntryInformationPanel(
      this.item().component,
      this.entry.level()?.data.current,
      this.language(),
      this.entry.presentationExpressionContext,
      this.entry.level()?.state.entry.mode ?? 'view',
      this.entry.level()?.state.entry.permissions ?? {},
      this.entry.entityKey(),
      this.entry.runtimeCatalogue(),
    ),
  );
}
