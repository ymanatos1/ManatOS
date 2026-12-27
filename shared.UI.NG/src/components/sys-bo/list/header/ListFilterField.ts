import { resolveMetadataText } from '@manatos/shared/modern';
import { Component, computed, forwardRef, inject, input } from '@angular/core';
import { NgComponentOutlet } from '@angular/common';
import {
  uiInvocationEntityKey,
  uiListFilterPresentation,
  uiListFilterSizing,
} from '@manatos/shared-ui';
import { ListContext } from '../ListContext';
import { FILTER_FIELD_OWNER } from '../../fields/FilterFieldOwner';
import { ngEntryFieldRegistry } from '../../fields/FieldComponentRegistry';
import { NgUiSurfaceManager } from '../../../../runtime/surfaces/uiSurfaceManager';

/** One List filter Field owns its native label, options, value and control dispatch.
 * Canonical filtering remains with ListFilterFieldEmbedded / ListPageRuntime.
 */
/** UIS ownership: one named filter input/selection and its validated field-change intent. */
@Component({
  selector: 'manatos-list-filter-field',
  standalone: true,
  imports: [NgComponentOutlet],
  providers: [{ provide: FILTER_FIELD_OWNER, useExisting: forwardRef(() => ListFilterField) }],
  host: { style: 'display: contents' },
  templateUrl: './ListFilterField.html',
})
export class ListFilterField {
  /** Resolve native presentation text without changing UIS state. */
  protected uiText(key: string, language: 'EN' | 'EL'): string {
    return resolveMetadataText(`@UIS.${key}`, language);
  }

  readonly filter = input.required<ReturnType<ListContext['filterFields']>[number]>();
  protected readonly context = inject(ListContext);
  private readonly surfaces = inject(NgUiSurfaceManager);
  protected readonly presentation = computed(() => {
    const level = this.context.level();
    const entityKey = uiInvocationEntityKey(level?.control.invocation.entityName);
    return level && entityKey
      ? uiListFilterPresentation(
          entityKey,
          this.filter(),
          level,
          this.context.language(),
          this.runtimeCatalogue(),
        )
      : null;
  });
  protected readonly controlType = computed(() => {
    const field = this.presentation();
    return field ? (ngEntryFieldRegistry.get(field.type) ?? null) : null;
  });

  protected readonly sizing = computed(() => uiListFilterSizing(this.filter()));
  load(field: string, language: 'EN' | 'EL') {
    return this.context.loadFilterReference(field, language);
  }
  runtimeCatalogue() {
    return this.context.runtimeCatalogue();
  }
  browse(field: string): void {
    this.context.browseFilterReference(field, (...args) => this.surfaces.openListSelector(...args));
  }
  change(field: string, value: string): void {
    this.context.dispatchControl('list-filter-field', value, field);
  }
  protected changeNative(event: Event): void {
    const control = event.target;
    if (control instanceof HTMLSelectElement || control instanceof HTMLInputElement)
      this.change(this.filter().field, control.value);
  }
}
