import type { UiPageIdentity } from '@manatos/shared/modern';
import { withUiRequestDeadline } from '../api/transport-failure.js';

export interface UiPageContentSource {
  readPage(page: UiPageIdentity, language?: string): Promise<string>;
}

function encodePath(value: string): string {
  return value.split('/').filter(Boolean).map(encodeURIComponent).join('/');
}

export function uiPageFolderUrl(page: UiPageIdentity): string {
  return `/_manatos/pages/${encodePath(page.folder)}`;
}

export function uiPageTemplateUrl(page: UiPageIdentity, language = 'en'): string {
  const suffix = language.toLowerCase() === 'el' ? '-EL' : '';
  return `${uiPageFolderUrl(page)}/${encodeURIComponent(page.name + suffix)}.html`;
}

export function uiPageStylesheetUrl(page: UiPageIdentity): string {
  return `${uiPageFolderUrl(page)}/Styles.css`;
}

export class BrowserUiPageContentSource implements UiPageContentSource {
  constructor(private readonly timeoutMilliseconds = 10_000) {}

  readPage(page: UiPageIdentity, language = 'en'): Promise<string> {
    // Recovery must not remain busy indefinitely if the UI host stalls.
    // One budget covers the localized fallback and the entire response body.
    return withUiRequestDeadline(undefined, this.timeoutMilliseconds, async (signal) => {
      const options = { headers: { accept: 'text/html' }, signal };
      let response = await fetch(uiPageTemplateUrl(page, language), options);
      if (response.status === 404 && language.toLowerCase() === 'el') {
        void response.body?.cancel().catch(() => undefined);
        response = await fetch(uiPageTemplateUrl(page), options);
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        throw new Error(
          `UI page resource '${page.folder}/${page.name}' returned ${response.status}.`,
        );
      }
      return response.text();
    });
  }
}

// A newly inserted stylesheet has no sheet until its load completes. Do not
// mistake that normal pending state for a failed request on a quick rerender.
const pendingPageStylesheets = new WeakSet<HTMLLinkElement>();

export function ensureUiPageStylesheet(
  page: UiPageIdentity,
  documentRoot: Document = document,
): void {
  const href = uiPageStylesheetUrl(page);
  const existing = documentRoot.head.querySelector<HTMLLinkElement>(
    'link[data-manatos-page-style]',
  );

  // An SSR stylesheet may have failed before hydration. An unsuccessful link
  // can also remain after an outage; a matching href does not mean it loaded.
  if (
    existing?.getAttribute('href') === href &&
    (existing.sheet !== null || pendingPageStylesheets.has(existing))
  ) {
    existing.dataset.manatosPageStyle = page.folder;
    return;
  }

  const link = documentRoot.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.dataset.manatosPageStyle = page.folder;

  pendingPageStylesheets.add(link);
  const settled = (): void => {
    pendingPageStylesheets.delete(link);
  };
  link.addEventListener('load', settled, { once: true });
  link.addEventListener('error', settled, { once: true });

  if (existing) existing.replaceWith(link);
  else documentRoot.head.append(link);
}
