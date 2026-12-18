import { Component, computed, inject, input } from '@angular/core';
import { EntryContext } from '../entry/EntryContext';
import { NgComponentOutlet } from '@angular/common';
import { FieldToolsMenu } from './FieldToolsMenu';
import { createUiFieldBehavior, uiEntryNativeFieldKind } from '@manatos/shared-ui';
import { ngEntryFieldRegistry } from './FieldComponentRegistry';
import type { UiEntryFieldPresentation } from '@manatos/shared-ui';
/** Canonical form label/control wrapper; typed controls own their presentations.
 * UIS ownership: the field label/container and mounted typed control; the Field child, not FormField, owns tools and decoding. */
@Component({
  selector: 'manatos-form-field',
  standalone: true,
  imports: [NgComponentOutlet, FieldToolsMenu],
  templateUrl: './FormField.html',
})
export class FormField {
  private readonly catalogueOwner = inject(EntryContext);
  readonly field = input.required<UiEntryFieldPresentation>();
  readonly changed = input(false);
  /** Registry resolution is the only type-selection step in this adapter. */
  protected readonly nativeKind = computed(() => uiEntryNativeFieldKind(this.field()));
  protected readonly controlType = computed(() => {
    const type = ngEntryFieldRegistry.get(this.nativeKind());
    if (!type) throw new Error(`Unregistered Angular Field: ${this.field().type}`);
    return type;
  });
  protected readonly componentInputs = computed(() => ({ field: this.field() }));
  protected readonly policy = computed(
    () =>
      createUiFieldBehavior(
        this.field().entityKey,
        this.field().field,
        this.catalogueOwner.runtimeCatalogue(),
      ).control,
  );
  /** Debugger-only Tools do not change a semantic Picture's ordinary frame. */
  protected readonly labelTools = computed(
    () =>
      this.field().presentation?.toolsPlacement === 'label-end' && this.policy().tools.length > 0,
  );
  protected readonly semanticFrame = computed(
    () => this.policy().semantic && this.policy().tools.every((id) => id === 'inspect-ctx'),
  );
}
