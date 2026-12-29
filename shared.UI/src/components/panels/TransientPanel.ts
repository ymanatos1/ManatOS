import type { UiTransientOverlayOptions } from '../../browser/transient-overlay-ownership.js';

export type UiPanelOverlayLauncher = (
  panel: HTMLElement,
  anchor: HTMLElement,
  dismiss: () => void,
  options?: UiTransientOverlayOptions,
) => () => void;

/** Shared frame for panels positioned by the host's transient overlay coordinator. */
export function createUiTransientPanel(host: HTMLElement, openOverlay: UiPanelOverlayLauncher) {
  const document = host.ownerDocument;
  const element = document.createElement('section');
  element.className = 'manatos-transient-panel';
  element.tabIndex = -1;
  element.hidden = true;
  let release: (() => void) | undefined;
  let anchor: HTMLElement | undefined;

  return {
    element,
    open(trigger: HTMLElement, dismiss: () => void): boolean {
      anchor = trigger;
      trigger.setAttribute('aria-expanded', 'true');
      element.hidden = false;
      element.removeAttribute('aria-busy');
      const stop = openOverlay(element, trigger, dismiss);
      if (anchor !== trigger) {
        stop();
        if (!anchor && !host.contains(element)) host.append(element);
        return false;
      }
      release = stop;
      return true;
    },
    close() {
      anchor?.setAttribute('aria-expanded', 'false');
      anchor = undefined;
      element.hidden = true;
      element.replaceChildren();
      const stop = release;
      release = undefined;
      stop?.();
      if (!host.contains(element)) host.append(element);
    },
    setBusy(busy: boolean) {
      if (busy) element.setAttribute('aria-busy', 'true');
      else element.removeAttribute('aria-busy');
    },
    startContent(title: string) {
      const heading = document.createElement('strong');
      heading.textContent = title;
      element.setAttribute('aria-label', title);
      element.replaceChildren(heading);
    },
    appendStatus(caption: string, presentation: 'alert' | 'loading' | 'status') {
      const message = document.createElement('p');
      message.setAttribute('role', presentation === 'alert' ? 'alert' : 'status');
      if (presentation === 'loading') {
        message.className = 'd-flex justify-content-center py-4';
        const spinner = document.createElement('span');
        spinner.className = 'spinner-border spinner-border-sm text-primary';
        spinner.setAttribute('aria-hidden', 'true');
        const status = document.createElement('span');
        status.className = 'visually-hidden';
        status.textContent = caption;
        message.append(spinner, status);
      } else message.textContent = caption;
      element.append(message);
    },
  };
}
