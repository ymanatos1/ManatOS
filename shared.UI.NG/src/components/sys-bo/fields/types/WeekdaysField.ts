import { Component, computed, inject } from '@angular/core';
import {
  dispatchUiNativeComponentEvent,
  uiWeekdayControlInput,
  uiWeekdayOptions,
} from '@manatos/shared-ui';
import { EntryContext } from '../../entry/EntryContext';
import { EntryFieldRendererBase } from '../EntryFieldRendererBase';
import { FieldControlShell } from '../FieldControlShell';

/** Seven native buttons represent one canonical Monday-first mask. */
@Component({
  selector: 'manatos-weekdays-field',
  standalone: true,
  imports: [FieldControlShell],
  templateUrl: './WeekdaysField.html',
})
export class WeekdaysField extends EntryFieldRendererBase {
  private readonly entry = inject(EntryContext);
  protected readonly days = computed(() =>
    uiWeekdayOptions(this.field().value, this.field().language),
  );

  protected selectDay(native: Event, index: number): void {
    const field = this.field();
    if (field.readOnly || !(native.target instanceof HTMLButtonElement)) return;
    const event = uiWeekdayControlInput(field.value, index);
    if (!event) return;
    const tab = native.target.closest<HTMLElement>('[data-entry-tab-index]');
    const tabIndex = tab ? Number(tab.dataset['entryTabIndex']) : NaN;
    dispatchUiNativeComponentEvent(native, field.field, event, (_path, facts) =>
      this.entry.dispatchFieldInteraction(
        field.field,
        facts,
        field.layoutId,
        Number.isInteger(tabIndex) && tabIndex >= 0 ? tabIndex : undefined,
      ),
    );
  }
}
