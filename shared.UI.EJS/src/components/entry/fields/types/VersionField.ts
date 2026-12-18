import { EntryFieldComponent } from '../EntryFieldComponent.js';
import {
  uiVersionParts,
  uiVersionFromParts,
  isCanonicalVersion,
  type UiEntryFieldPresentation,
  type UiEmbeddedInteractionEvent,
} from '@manatos/shared-ui';

/** Native EJS Version Field: three inputs, one canonical value and one edit event. */
export class VersionField extends EntryFieldComponent {
  static readonly type = 'version' as const;
  readonly templateName = 'VersionField';

  constructor(root: HTMLElement) {
    super(root);
  }

  override update(field: UiEntryFieldPresentation): void {
    const parts = uiVersionParts(field.value);
    const storedText = this.root.querySelector<HTMLElement>('[data-version-stored-value]');
    if (storedText) {
      const value = field.value;
      const text = value != null && value !== '' && !isCanonicalVersion(value) ? String(value) : '';
      storedText.textContent = text;
      storedText.hidden = !text;
    }
    for (const name of ['major', 'minor', 'patch'] as const) {
      const input = this.root.querySelector<HTMLInputElement>(`[data-version-part="${name}"]`);
      if (!input) continue;
      input.readOnly = field.readOnly;
      this.reconcileInput(input, parts[name], field);
    }
  }

  protected override nativeInteraction(native: Event): UiEmbeddedInteractionEvent | null {
    const target = native.target;
    if (!(target instanceof HTMLInputElement) || !target.hasAttribute('data-version-part'))
      return super.nativeInteraction(native);
    if (native.type !== 'input' || target.readOnly || target.disabled) return null;
    const part = (name: string): string =>
      this.root.querySelector<HTMLInputElement>(`[data-version-part="${name}"]`)?.value ?? '';
    const value = uiVersionFromParts({
      major: part('major'),
      minor: part('minor'),
      patch: part('patch'),
    });
    return value === undefined ? null : { type: 'control-input', control: 'text', value };
  }
}
