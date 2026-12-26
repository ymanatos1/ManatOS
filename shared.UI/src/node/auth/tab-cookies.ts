import { randomBytes, randomUUID } from 'node:crypto';
import {
  AUTH_TAB_HEADER,
  AUTH_TAB_QUERY,
  AUTH_TAB_STORAGE_KEY,
  isAuthTabId,
} from '../../auth/tab-identity.js';
import type { BrowserAuthSessions } from './browser-sessions.js';

interface TabRequest {
  get(name: string): string | undefined;
  readonly method: string;
  readonly query: Readonly<Record<string, unknown>>;
}

/** Only an exact, validated selector can choose a cookie. No default account. */
export function requestAuthTab(req: TabRequest, allowQuery = false): string | null {
  const header = req.get(AUTH_TAB_HEADER);
  const query = req.query[AUTH_TAB_QUERY];
  if (
    query !== undefined &&
    (!allowQuery || !['GET', 'HEAD'].includes(req.method) || !isAuthTabId(query))
  )
    return null;
  if (header !== undefined && !isAuthTabId(header)) return null;
  if (header && query && header !== query) return null;
  return header ?? (isAuthTabId(query) ? query : null);
}

export class TabAuthCookies {
  constructor(readonly prefix: string) {}

  name(tabId: string): string {
    if (!isAuthTabId(tabId)) throw new Error('Invalid authentication tab.');
    return this.prefix + '_' + tabId;
  }

  /** Limit the root-scoped cookies on one browser; don't evict a live account. */
  canIssue(req: TabRequest, sessions: BrowserAuthSessions, tabId?: string): boolean {
    const active = new Set<string>();
    for (const part of req.get('cookie')?.split(';') ?? []) {
      const match = part.trim();
      const eq = match.indexOf('=');
      if (eq < 0 || !match.startsWith(this.prefix + '_')) continue;
      const scope = match.slice(this.prefix.length + 1, eq);
      if (isAuthTabId(scope) && sessions.read(match.slice(eq + 1))?.tabId === scope)
        active.add(scope);
    }
    return (tabId !== undefined && active.has(tabId)) || active.size < 32;
  }

  read(req: TabRequest, sessions: BrowserAuthSessions, tabId = requestAuthTab(req)): string | null {
    if (!tabId || !isAuthTabId(tabId)) return null;
    const name = this.name(tabId) + '=';
    const matches = req
      .get('cookie')
      ?.split(';')
      .map((part) => part.trim())
      .filter((part) => part.startsWith(name));
    if (matches?.length !== 1) return null;
    const value = matches[0]!.slice(name.length);
    return sessions.read(value)?.tabId === tabId ? value : null;
  }
}

/** Email verification opens a new, server-created scope. Never replace an
 * existing tab or accept a caller-supplied selector on an emailed link. */
export function createEmailAuthTab(): { tabId: string; nonce: string; html: string } {
  const tabId = randomUUID();
  const nonce = randomBytes(24).toString('base64url');
  const html =
    '<!doctype html><meta charset="utf-8"><title>Email verified</title>' +
    '<p>Your email has been verified. <a href="/?emailVerified=verified">Continue to ManatOS</a>.</p>' +
    '<script nonce="' +
    nonce +
    '">try{if(!navigator.locks){location.replace("/?emailVerified=verified");}else{sessionStorage.setItem(' +
    JSON.stringify(AUTH_TAB_STORAGE_KEY) +
    ',' +
    JSON.stringify(tabId) +
    ');location.replace("/?emailVerified=success")}}catch{location.replace("/?emailVerified=verified")}</script>';
  return { tabId, nonce, html };
}
