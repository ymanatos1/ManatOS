import { uiAuthTabHeaders, uiAuthTabUrl } from './auth-tab.js';
import { COMMON_PLATFORM_SELECTION } from '@manatos/shared/domain/company-platform';

/** The active CTX2 owner supplies this value at request time, never a cached platform ID. */
export type UiPlatformIdReader = () => string | null;

let activePlatformReader: UiPlatformIdReader | null = null;

/** Register only the current UI application's native owner. */
export function registerUiBrowserPlatformReader(reader: UiPlatformIdReader): () => void {
  activePlatformReader = reader;
  return () => {
    if (activePlatformReader === reader) activePlatformReader = null;
  };
}

/** Canonical header construction for every browser-originated API request. */
export function uiBrowserApiHeaders(input?: HeadersInit, reader?: UiPlatformIdReader): Headers {
  const headers = new Headers(input);
  const selected = reader ?? activePlatformReader;
  if (selected) {
    headers.set('x-manatos-platform-id', selected() ?? COMMON_PLATFORM_SELECTION);
  }
  return headers;
}

/** Only same-origin UI-host requests carry the tab selector. */
export function uiBrowserHostHeaders(input?: HeadersInit, reader?: UiPlatformIdReader): Headers {
  return uiAuthTabHeaders(uiBrowserApiHeaders(input, reader));
}

/** Native image elements cannot attach headers. Use the same selection in their URL.
 * Do not change unrelated, external, data or object URLs. */
export function uiPlatformImageUrl(url: string, platformId?: string | null): string {
  if (!/^\/_manatos\/auth\/(?:photo(?:\?|$)|resources\/pictures?\/)/.test(url)) return url;
  const selected = platformId !== undefined ? platformId : activePlatformReader?.();
  if (selected === undefined) return uiAuthTabUrl(url);
  const [pathname, query = ''] = url.split('?', 2);
  const params = new URLSearchParams(query);
  params.set('platformId', selected ?? COMMON_PLATFORM_SELECTION);
  return uiAuthTabUrl(pathname + '?' + params.toString());
}
