import type { MetadataLanguage } from '@manatos/shared/modern';

/** Retain the latest locale through IME composition without delaying runtime updates. */
export function mountCompositionLanguage(
  host: HTMLElement,
  stillOwned: () => boolean,
  currentLanguage: () => MetadataLanguage,
  apply: (language: MetadataLanguage) => void,
): { request(language: MetadataLanguage): void; dispose(): void } {
  let composing = false;
  let pending: MetadataLanguage | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const clearPendingTimer = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const request = (language: MetadataLanguage): void => {
    if (disposed || !stillOwned()) return;
    if (composing) {
      pending = language === currentLanguage() ? null : language;
      // A same-locale request can still carry host-owned capability changes.
      if (pending === null) {
        clearPendingTimer();
        apply(language);
      }
      return;
    }
    clearPendingTimer();
    pending = null;
    apply(language);
  };
  const start = (event: CompositionEvent): void => {
    if (
      !disposed &&
      stillOwned() &&
      event.target instanceof HTMLElement &&
      host.contains(event.target)
    )
      composing = true;
  };
  const end = (): void => {
    composing = false;
    if (disposed || !stillOwned() || pending === null) return;
    clearPendingTimer();
    // The final composition input/change must reach the native Field first.
    timer = setTimeout(() => {
      timer = undefined;
      if (!disposed && stillOwned() && !composing && pending !== null) request(pending);
    }, 0);
  };
  host.addEventListener('compositionstart', start);
  host.addEventListener('compositionend', end);
  return {
    request,
    dispose(): void {
      disposed = true;
      clearPendingTimer();
      pending = null;
      host.removeEventListener('compositionstart', start);
      host.removeEventListener('compositionend', end);
    },
  };
}
