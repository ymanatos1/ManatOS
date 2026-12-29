import { Component, computed, inject, input } from '@angular/core';
import type { UiEntryLayoutItem } from '@manatos/shared-ui';
import { FormField } from '../fields/FormField';
import { EntryContext } from './EntryContext';
import { EntryLayoutCollectionEditorComponent } from './EntryLayoutCollectionEditorComponent';
import { injectEntryPresentationLanguage } from './EntryTabPresentation';

/** Native presentation only. The owning Entry retains the private record,
 * collection drafts, dirty state, recovery and atomic Save/Delete policy. */
@Component({
  selector: 'manatos-entry-layout-availability',
  standalone: true,
  imports: [FormField, EntryLayoutCollectionEditorComponent],
  host: { style: 'display: contents' },
  templateUrl: './EntryLayoutAvailabilityComponent.html',
})
export class EntryLayoutAvailabilityComponent {
  readonly item = input.required<Extract<UiEntryLayoutItem, { kind: 'component' }>>();
  private readonly entry = inject(EntryContext);
  private readonly language = injectEntryPresentationLanguage();
  protected readonly model = computed(() =>
    this.entry.availabilityPresentation(this.item(), this.language()),
  );
  protected setPresent(present: boolean): void {
    const model = this.model();
    if (model?.canToggle)
      void this.entry.setAvailabilityPresent(this.item().layoutId, model.relationship, present);
  }
}
