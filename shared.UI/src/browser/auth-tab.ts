import { uiBrowserUuid } from './browser-uuid.js';
import {
  AUTH_TAB_HEADER,
  AUTH_TAB_QUERY,
  AUTH_TAB_STORAGE_KEY,
  isAuthTabId,
} from '../auth/tab-identity.js';

let ready: Promise<string> | undefined;
let selected: string | null = null;

/** A browser document owns a logical authentication tab for its whole lifetime.
 * Presentation state is independent; it can be reset without changing credentials.
 * Only return a promise while the tab actually needs initialization. */
export function uiAuthTabReady(): Promise<string> | null {
  if (typeof window === 'undefined' || selected) return null;
  return (ready ??= claim());
}

async function claim(): Promise<string> {
  let saved: string | null = null;
  try {
    saved = window.sessionStorage.getItem(AUTH_TAB_STORAGE_KEY);
  } catch {
    // Storage can be disabled. A fresh scope is still usable in this document.
  }
  const lockManager = window.navigator.locks;
  const persist = (id: string): string => {
    selected = id;
    try {
      window.sessionStorage.setItem(AUTH_TAB_STORAGE_KEY, id);
    } catch {
      /* Do not silently share another session when storage is disabled. */
    }
    return id;
  };
  if (lockManager) {
    // sessionStorage can be cloned. An exclusive, document-lifetime lock
    // distinguishes a refresh from a concurrently open duplicate.
    return new Promise<string>((resolve) => {
      const acquire = (id: string) => {
        void lockManager
          .request('manatos.auth.tab.' + id, { ifAvailable: true }, (lock) => {
            if (!lock) {
              acquire(uiBrowserUuid());
              return;
            }
            return new Promise<void>((release) => {
              window.addEventListener(
                'pagehide',
                () => {
                  selected = null;
                  release();
                },
                { once: true },
              );
              window.addEventListener('pageshow', (event) => {
                if (event.persisted) window.location.reload();
              });
              resolve(persist(id));
            });
          })
          .catch(() => resolve(persist(uiBrowserUuid())));
      };
      acquire(isAuthTabId(saved) ? saved : uiBrowserUuid());
    });
  }
  // An insecure origin may not expose Web Locks. Never assume a copied tab
  // credential is exclusively owned: a fresh document starts signed out.
  return persist(uiBrowserUuid());
}

/** The tab selector is public routing information, NOT an authentication secret. */
export function uiAuthTabHeaders(input?: HeadersInit): Headers {
  const headers = new Headers(input);
  if (selected) headers.set(AUTH_TAB_HEADER, selected);
  return headers;
}

/** For native image elements and OAuth navigation, which cannot set headers. */
export function uiAuthTabUrl(url: string): string {
  if (!selected || !/^\/(?:_manatos\/auth\/|auth\/oauth\/)/.test(url)) return url;
  const [pathname, query = ''] = url.split('?', 2);
  const params = new URLSearchParams(query);
  params.set(AUTH_TAB_QUERY, selected);
  return pathname + '?' + params.toString();
}
