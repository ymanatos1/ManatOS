/** Load the shared.UI-owned editor runtime and coordinate native Field lifecycle. */
import type { UiRecoveryRecord } from '../runtime/surface/recovery.js';
type RichTextApi = {
  flush(root: Element): void;
  capture(root: Element, includeFocus: boolean): UiRecoveryRecord;
  restore(root: Element, state: UiRecoveryRecord, current: () => boolean): Promise<void>;
  mount(root: Element): boolean;
  sync(root: Element): boolean;
  dispose(root: Element): void;
};
type RichTextWindow = Window & {
  ManatOS?: { richText?: RichTextApi };
};

let loading: Promise<void> | null = null;
let unavailable = false;
const pending = new Set<Element>();

function editorApi(root: Element): RichTextApi | undefined {
  const owner = root.ownerDocument.defaultView as RichTextWindow | null;
  return owner?.ManatOS?.richText;
}

/** Only mounted editor owners contribute. The plain Markdown fallback
 * has no visual editor state and uses the ordinary textarea bridge. */
export function richTextRecovery(root: Element) {
  const api = editorApi(root);
  if (!api && !unavailable) throw new Error('Rich text renderer is not ready');
  return api;
}

export async function restoreRichText(
  root: Element,
  state: UiRecoveryRecord,
  current: () => boolean,
) {
  if (pending.has(root)) await loading;
  const api = richTextRecovery(root);
  if (!api || !current()) throw new Error('Rich text renderer unavailable');
  await api.restore(root, state, current);
}

function sourceFallback(root: Element): void {
  root.querySelector<HTMLElement>('[data-rich-text-visual]')?.classList.add('d-none');
  root.querySelector<HTMLElement>('[data-rich-text-preview]')?.classList.add('d-none');
  root.querySelector<HTMLElement>('[data-rich-text-source]')?.classList.remove('d-none');
  root.querySelectorAll<HTMLButtonElement>('[data-rich-text-mode]').forEach((button) => {
    button.hidden = button.dataset.richTextMode !== 'source';
  });
  const status = root.querySelector<HTMLElement>('[data-rich-text-engine-status]');
  if (status) status.textContent = 'Markdown · editor unavailable';
}

function install(root: Element, api: RichTextApi): void {
  if (!root.isConnected) return;
  root.querySelectorAll<HTMLButtonElement>('[data-rich-text-mode]').forEach((button) => {
    const mode =
      button.dataset.richTextMode === 'source' ? 'markdown' : button.dataset.richTextMode;
    button.hidden = !root
      .getAttribute('data-rich-text-modes')
      ?.split(',')
      .includes(mode ?? '');
  });
  if (api.mount(root)) api.sync(root);
  else sourceFallback(root);
}

export function mountCanonicalRichText(root: Element): void {
  if (!root.isConnected) return;
  const api = editorApi(root);
  if (api) {
    install(root, api);
    return;
  }
  // A failed shared runtime leaves every RichText Field in usable Markdown mode.
  if (unavailable) {
    sourceFallback(root);
    return;
  }
  pending.add(root);
  if (loading) return;
  const document = root.ownerDocument;
  if (!document.defaultView) {
    pending.delete(root);
    sourceFallback(root);
    return;
  }
  loading = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/_manatos/rich-text/rich-text-runtime.js';
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      reject(new Error('Canonical rich-text runtime unavailable'));
    };
    document.head.append(script);
  })
    .then(() => {
      const api = editorApi(root);
      if (!api) throw new Error('Canonical rich-text runtime did not register');
      for (const field of pending) install(field, api);
      pending.clear();
    })
    .catch(() => {
      unavailable = true;
      for (const field of pending) if (field.isConnected) sourceFallback(field);
      pending.clear();
    })
    .finally(() => {
      loading = null;
    });
}

/** The host has already projected the authoritative CTX2 value into its textarea. */
export function syncCanonicalRichText(root: Element): void {
  editorApi(root)?.sync(root);
}

export function disposeCanonicalRichText(root: Element): void {
  pending.delete(root);
  editorApi(root)?.dispose(root);
}
