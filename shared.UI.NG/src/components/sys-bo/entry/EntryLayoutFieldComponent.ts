import { Component, ElementRef, computed, effect, inject, input, viewChild } from '@angular/core';
import { FormField } from '../fields/FormField';
import { FieldToolsMenu } from '../fields/FieldToolsMenu';
import { uiEntryReadOnlyRepresentation, updateUiReadonlyJson } from '@manatos/shared-ui';
import { EntryContext } from './EntryContext';
import { injectEntryPresentationLanguage } from './EntryTabPresentation';
import { type EntryLayoutField } from './EntryLayoutItems';

/** Owns one metadata Field slot and its FormField child, retaining the layoutId for duplicate-tab contexts. No Field type switching here. Breakpoint: this component's HTML slot and its input projection. */
@Component({
  selector: 'manatos-entry-layout-field',
  standalone: true,
  imports: [FormField, FieldToolsMenu],
  host: { style: 'display: contents' },
  templateUrl: './EntryLayoutFieldComponent.html',
})
export class EntryLayoutFieldComponent {
  readonly item = input.required<EntryLayoutField>();
  protected readonly entry = inject(EntryContext);
  protected readonly language = injectEntryPresentationLanguage();
  /** Preserve the exact semantic Field identity across duplicate tab presentations. */
  protected readonly fieldPresentation = computed(() => {
    const item = this.item();
    const field = this.entry.field(item.field, item.label, this.language());
    return field ? { ...field, layoutId: item.layoutId } : null;
  });
  protected readonly readonlyToolsField = computed(() => {
    const field = this.fieldPresentation();
    return field ? { ...field, readOnly: true } : null;
  });
  protected readonly representation = computed(() => {
    const item = this.item();
    const field = this.fieldPresentation();
    return item.representation && item.representation !== 'default' && field
      ? uiEntryReadOnlyRepresentation(
          field,
          item.representation,
          this.entry.level()?.data.current ?? null,
          item.relatedFields,
          this.entry.level()?.state.entry.uiViewKey,
          this.entry.authorizedReferenceProjections(),
          undefined,
          this.entry.presentationExpressionContext ?? undefined,
          this.entry.runtimeCatalogue(),
        )
      : null;
  });
  private readonly jsonViewer = viewChild<ElementRef<HTMLElement>>('jsonViewer');

  constructor() {
    effect(() => {
      const host = this.jsonViewer()?.nativeElement;
      const display = this.representation();
      const field = this.fieldPresentation();
      if (host && display?.kind === 'json' && field)
        updateUiReadonlyJson(host, display, field.label);
    });
  }
}
