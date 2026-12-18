import { Directive, computed, inject, input, linkedSignal } from '@angular/core';
import type { MetadataLanguage } from '@manatos/shared/modern';
import { uiEntryPanelLanguage } from '@manatos/shared-ui';
import { EntryContext } from './EntryContext';

/** A mounted tab retains its locale while hidden, but never retains stale data or grants. */
@Directive({ selector: '[manatosEntryTab]', standalone: true, exportAs: 'entryTab' })
export class EntryTabPresentation {
  private readonly entry = inject(EntryContext);
  readonly manatosEntryTab = input.required<string>();
  readonly language = linkedSignal<MetadataLanguage | null, MetadataLanguage>({
    source: () =>
      this.entry.level()?.state.entry.activeTab === this.manatosEntryTab()
        ? this.entry.language()
        : null,
    computation: (visibleLanguage, previous) =>
      uiEntryPanelLanguage(
        visibleLanguage ?? this.entry.language(),
        visibleLanguage !== null,
        previous?.value,
      ),
  });
  readonly layout = computed(
    () =>
      this.entry.tabs(this.language()).find((tab) => tab.id === this.manatosEntryTab())?.layout ??
      [],
  );
}

/** Nested layout renderers inherit the existing tab's presentation locale. */
export function injectEntryPresentationLanguage() {
  return (
    inject(EntryTabPresentation, { optional: true })?.language ?? inject(EntryContext).language
  );
}
