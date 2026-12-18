import { Component, input } from '@angular/core';
import { resolveMetadataText } from '@manatos/shared/modern';
import type { UiEntryLayoutItem } from '@manatos/shared-ui';
import { injectEntryPresentationLanguage } from './EntryTabPresentation';

type ComponentItem = Extract<UiEntryLayoutItem, { kind: 'component' }>;

/** A noninteractive placeholder; the component key/options remain in canonical metadata. */
@Component({
  selector: 'manatos-entry-layout-under-construction',
  standalone: true,
  host: { style: 'display: contents' },
  templateUrl: './EntryLayoutUnderConstructionComponent.html',
})
export class EntryLayoutUnderConstructionComponent {
  readonly item = input.required<ComponentItem>();
  protected readonly language = injectEntryPresentationLanguage();
  protected readonly status = (language: 'EN' | 'EL'): string =>
    resolveMetadataText('@UIS.EntryUnderConstruction', language);
}
