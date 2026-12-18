import { EntryFieldComponent } from '../EntryFieldComponent.js';
import {
  mountCanonicalRichText,
  syncCanonicalRichText,
  disposeCanonicalRichText,
  type UiEntryFieldPresentation,
} from '@manatos/shared-ui';

/** Present the shared.UI RichText editor on the canonical CTX2 textarea. */
export class RichTextField extends EntryFieldComponent {
  static readonly type = 'richText' as const;
  readonly templateName = 'RichTextField';
  private richTextProjectedValue: unknown = undefined;
  private projectedModes = '';

  constructor(root: HTMLElement) {
    super(root);
  }

  override update(field: UiEntryFieldPresentation): void {
    const root = this.root.querySelector<HTMLElement>('[data-rich-text-field]');
    const source = root?.querySelector<HTMLTextAreaElement>('[data-entry-control]');
    if (!root || !source) return;
    const policy = field.presentation?.richText;
    const requested = policy?.modes ?? ['visual', 'markdown', 'preview'];
    const modes = requested.filter(
      (mode, index) =>
        ['visual', 'markdown', 'preview'].includes(mode) && requested.indexOf(mode) === index,
    );
    const available = modes.length ? modes : ['markdown'];
    const initial =
      policy?.initialMode && available.includes(policy.initialMode)
        ? policy.initialMode
        : (available[0] ?? 'markdown');
    root.dataset.richTextContentType = policy?.contentType ?? 'text/markdown';
    const help = root.querySelector<HTMLElement>('[data-rich-text-help-format]');
    if (help) help.textContent = root.dataset.richTextContentType;
    const modePolicy = available.join(',');
    root.dataset.richTextModes = modePolicy;
    if (this.projectedModes !== modePolicy) {
      const toolbar = root.querySelector<HTMLElement>('.metadata-rich-text-toolbar');
      const status = toolbar?.querySelector<HTMLElement>('[data-rich-text-engine-status]');
      for (const mode of available) {
        const key = mode === 'markdown' ? 'source' : mode;
        const button = toolbar?.querySelector<HTMLButtonElement>(`[data-rich-text-mode="${key}"]`);
        if (button && status) toolbar?.insertBefore(button, status);
      }
      this.projectedModes = modePolicy;
    }
    root.dataset.richTextInitialMode = initial;
    root.dataset.richTextInitialHeight = String(policy?.height?.initial ?? 160);
    root.dataset.richTextMinHeight = String(policy?.height?.min ?? 100);
    root.dataset.richTextMaxHeight = String(policy?.height?.max ?? 800);
    root.dataset.richTextResizable = String(policy?.height?.resizable !== false);
    const value = field.value == null ? '' : String(field.value);
    if (!Object.is(this.richTextProjectedValue, field.value)) {
      if (source.value !== value) source.value = value;
      this.richTextProjectedValue = field.value;
    }
    source.readOnly = field.readOnly;
    mountCanonicalRichText(root);
    syncCanonicalRichText(root);
  }

  override dispose(): void {
    const root = this.root.querySelector<HTMLElement>('[data-rich-text-field]');
    if (root) disposeCanonicalRichText(root);
    super.dispose();
  }
}
