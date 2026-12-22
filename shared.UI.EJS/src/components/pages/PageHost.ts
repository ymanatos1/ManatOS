import {
  ensureUiPageStylesheet,
  mountDocumentationBrowser,
  type DocumentationBrowserHost,
  type DocumentationLocation,
  type UiPageIdentity,
  type UiPageRoute,
  type UiPageRecoveryContent,
  type UiSurfaceRecoveryCapability,
  uiOrdinaryPageRecovery,
} from '@manatos/shared-ui';

export interface PageHostOptions {
  html: string;
}

export function renderPageHost(options: PageHostOptions): string {
  return `<div class="manatos-page-host" data-manatos-page-host>` + options.html + `</div>`;
}

/**
 * One application-owned content host, corresponding to NG1's mounted PageHost.
 * Translation is deliberately owned by the application (which knows its route,
 * language, and cancellation revision). This adapter owns only the live DOM and
 * the Documentation instance attached to it.
 */
export interface MountedPageHost {
  readonly recovery: UiSurfaceRecoveryCapability;
  getDocumentationLocation(): DocumentationLocation | null;
  navigateDocumentation(location: DocumentationLocation): void;
  hasDocumentation(): boolean;
  present(page: UiPageIdentity, html: string, location?: DocumentationLocation | null): void;
  waitUntilStyled(page: UiPageIdentity): Promise<void>;
  retire(): void;
  destroy(): void;
}

export function mountPageHost(
  scope: ParentNode = document,
  documentationLocationChanged?: (location: DocumentationLocation) => void,
  ordinaryPage?: () => { route: UiPageRoute; content?: UiPageRecoveryContent | undefined } | null,
): MountedPageHost {
  const content = scope.querySelector<HTMLElement>('[data-manatos-page-host]');
  if (!content) throw new Error('EJS1 PageHost is not mounted.');

  let documentationHost: DocumentationBrowserHost | null = null;
  let pendingDocumentationLocation: DocumentationLocation | null = null;
  let lastHtml: string | null = null;
  let lastPageKey: string | null = null;
  let destroyed = false;

  const mountDocumentation = (): void => {
    const documentation = content.querySelector<HTMLElement>('[data-documentation-browser]');
    if (!documentation) return;
    documentationHost = mountDocumentationBrowser(
      documentation,
      undefined,
      undefined,
      documentationLocationChanged,
    );
    if (pendingDocumentationLocation) {
      documentationHost.navigate(pendingDocumentationLocation);
      pendingDocumentationLocation = null;
    }
  };

  // Hydrate the server-rendered Documentation page without rewriting its DOM.
  mountDocumentation();

  return {
    recovery: uiOrdinaryPageRecovery(() => {
      const current = ordinaryPage?.();
      if (!current || destroyed || !content.isConnected) return null;
      const { page } = current.route;
      if (lastPageKey !== null && lastPageKey !== page.folder + '/' + page.name) return null;
      return { route: current.route, content: current.content ?? documentationHost?.recovery };
    }),
    getDocumentationLocation: () =>
      documentationHost?.getLocation() ?? pendingDocumentationLocation,
    hasDocumentation: () => documentationHost !== null,
    navigateDocumentation(location): void {
      if (destroyed) return;
      if (documentationHost) documentationHost.navigate(location);
      else pendingDocumentationLocation = location;
    },
    async waitUntilStyled(page): Promise<void> {
      if (destroyed) throw new Error('EJS1 PageHost has been destroyed.');
      // Retry is explicit: replace a failed OR stalled pre-outage request,
      // rather than mistaking an old pending link for a successful load.
      const previous = content.ownerDocument.head.querySelector<HTMLLinkElement>(
        'link[data-manatos-page-style]',
      );
      if (previous && !previous.sheet) previous.remove();
      ensureUiPageStylesheet(page, content.ownerDocument);
      const link = content.ownerDocument.head.querySelector<HTMLLinkElement>(
        'link[data-manatos-page-style]',
      );
      if (!link || (!link.sheet && !link.isConnected))
        throw new Error('EJS1 page stylesheet could not be attached.');
      if (link.sheet) return;

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (error?: Error): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          link.removeEventListener('load', onLoad);
          link.removeEventListener('error', onError);
          if (error) {
            // A timed-out pending link must not block the next explicit Retry.
            if (!link.sheet && link.isConnected) link.remove();
            reject(error);
          } else resolve();
        };
        const onLoad = (): void => {
          if (link.sheet) finish();
          else finish(new Error('EJS1 page stylesheet did not load.'));
        };
        const onError = (): void => finish(new Error('EJS1 page stylesheet request failed.'));
        const timeout = setTimeout(
          () => finish(new Error('EJS1 page stylesheet request timed out.')),
          10_000,
        );
        link.addEventListener('load', onLoad);
        link.addEventListener('error', onError);
        if (link.sheet) finish();
      });
    },
    present(page, html, location = null): void {
      if (destroyed) return;
      const key = `${page.folder}/${page.name}`;
      // Identical source content must not remount static inputs, links, or the
      // live Documentation viewer after a redundant context notification.
      const changed = lastPageKey !== key || lastHtml !== html;
      // A failed stylesheet must recover even when the page HTML is unchanged.
      ensureUiPageStylesheet(page, content.ownerDocument);
      if (changed) {
        documentationHost?.destroy();
        documentationHost = null;
        content.innerHTML = html;
        lastHtml = html;
        lastPageKey = key;
        pendingDocumentationLocation = location;
        mountDocumentation();
      } else if (location) {
        const current = documentationHost?.getLocation();
        if (!current || current.path !== location.path || current.anchor !== location.anchor) {
          if (documentationHost) documentationHost.navigate(location);
          else pendingDocumentationLocation = location;
        }
      }
    },
    retire(): void {
      documentationHost?.destroy();
      documentationHost = null;
      pendingDocumentationLocation = null;
      lastHtml = null;
      lastPageKey = null;
      content.replaceChildren();
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      documentationHost?.destroy();
      documentationHost = null;
      pendingDocumentationLocation = null;
    },
  };
}
