import { EntryFieldComponent } from '../EntryFieldComponent.js';
import {
  uiWeekdayControlInput,
  uiWeekdayOptions,
  type UiEmbeddedInteractionEvent,
  type UiEntryFieldPresentation,
} from '@manatos/shared-ui';

/** Seven buttons represent one canonical Field; native clicks dispatch typed intent. */
export class WeekdaysField extends EntryFieldComponent {
  static readonly type = 'weekdays' as const;
  readonly templateName = 'WeekdaysField';
  private presentation: UiEntryFieldPresentation | null = null;

  constructor(root: HTMLElement) {
    super(root);
  }

  override update(field: UiEntryFieldPresentation): void {
    this.presentation = field;
    const days = uiWeekdayOptions(field.value, field.language);
    const group = this.root.querySelector<HTMLElement>('[role="group"]');
    group?.setAttribute('aria-label', field.label);
    for (const button of this.root.querySelectorAll<HTMLButtonElement>('[data-weekday-index]')) {
      const day = days[Number(button.dataset['weekdayIndex'])];
      if (!day) continue;
      button.textContent = day.shortLabel;
      button.title = day.label;
      button.setAttribute('aria-label', day.label);
      button.setAttribute('aria-pressed', String(day.selected));
      button.classList.toggle('btn-primary', day.selected);
      button.classList.toggle('btn-outline-secondary', !day.selected);
      button.disabled = field.readOnly;
    }
  }

  protected override nativeInteraction(native: Event): UiEmbeddedInteractionEvent | null {
    const target = native.target;
    if (!(target instanceof HTMLButtonElement) || !target.hasAttribute('data-weekday-index'))
      return super.nativeInteraction(native);
    if (
      native.type !== 'click' ||
      target.disabled ||
      !this.presentation ||
      this.presentation.readOnly
    )
      return null;
    return (
      uiWeekdayControlInput(this.presentation.value, Number(target.dataset['weekdayIndex'])) ?? null
    );
  }
}
