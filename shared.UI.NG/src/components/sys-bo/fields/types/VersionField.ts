import { EntryFieldRendererBase } from '../EntryFieldRendererBase';
import { FieldControlShell } from '../FieldControlShell';
import { Component, computed, inject } from '@angular/core';
import {
  dispatchUiNativeComponentEvent,
  isCanonicalVersion,
  uiVersionFromParts,
  uiVersionParts,
} from '@manatos/shared-ui';
import { EntryContext } from '../../entry/EntryContext';

/** A single canonical Version Field edited through its three native parts. */
@Component({
  selector: 'manatos-version-field',
  standalone: true,
  imports: [FieldControlShell],
  templateUrl: './VersionField.html',
})
export class VersionField extends EntryFieldRendererBase {
  private readonly entry = inject(EntryContext);
  protected readonly parts = computed(() => uiVersionParts(this.field().value));
  protected readonly unrepresentedValue = computed(() => {
    const value = this.field().value;
    return value != null && value !== '' && !isCanonicalVersion(value) ? String(value) : '';
  });

  protected onPartInput(native: Event): void {
    if (this.field().readOnly || !(native.target instanceof HTMLInputElement)) return;
    const container = native.target.closest<HTMLElement>('[data-entry-control]');
    if (!container) return;
    const part = (name: string): string =>
      container.querySelector<HTMLInputElement>(`[data-version-part="${name}"]`)?.value ?? '';
    const value = uiVersionFromParts({
      major: part('major'),
      minor: part('minor'),
      patch: part('patch'),
    });
    if (value === undefined) return;
    const model = this.field();
    const tab = container.closest<HTMLElement>('[data-entry-tab-index]');
    const index = tab ? Number(tab.dataset['entryTabIndex']) : NaN;
    dispatchUiNativeComponentEvent(
      native,
      model.field,
      { type: 'control-input', control: 'text', value },
      (_path, facts) =>
        this.entry.dispatchFieldInteraction(
          model.field,
          facts,
          model.layoutId,
          Number.isInteger(index) && index >= 0 ? index : undefined,
        ),
    );
  }
}
