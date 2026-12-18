import { resolveMetadataText } from '@manatos/shared/modern';
import { Component, input } from '@angular/core';
import { injectEntryPresentationLanguage } from './EntryTabPresentation';
import { type EntryLayoutDeferred } from './EntryLayoutItems';

/** Owns the unavailable metadata slot. Never invent an editor or mutate CTX because a deferred child is not yet implemented. Breakpoint: this component's HTML slot and its input projection. */
@Component({
  selector: 'manatos-entry-layout-deferred',
  standalone: true,
  host: { style: 'display: contents' },
  templateUrl: './EntryLayoutDeferredComponent.html',
})
export class EntryLayoutDeferredComponent {
  /** Resolve native presentation text without changing UIS state. */
  protected uiText(key: string, language: 'EN' | 'EL'): string {
    return resolveMetadataText(`@UIS.${key}`, language);
  }

  readonly item = input.required<EntryLayoutDeferred>();
  protected readonly language = injectEntryPresentationLanguage();
}
