import { EntryFieldComponent } from '../EntryFieldComponent.js';
import type { UiEntryFieldPresentation } from '@manatos/shared-ui';

/** Clock text input deliberately supports 24:00 and ordinary native edit reconciliation. */
export class TimeField extends EntryFieldComponent {
  static readonly type = 'time' as const;
  readonly templateName = 'TimeField';

  constructor(root: HTMLElement) {
    super(root);
  }

  override update(field: UiEntryFieldPresentation): void {
    const input = this.root.querySelector<HTMLInputElement>('[data-entry-control]');
    if (input) {
      input.placeholder = field.placeholder ?? 'HH:mm';
      this.reconcileInput(input, this.displayText(field), field);
    }
  }
}
