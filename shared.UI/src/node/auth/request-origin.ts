import { parseHttpOrigin } from '@manatos/shared/node';

interface UiOriginRequest {
  readonly host?: string | undefined;
  readonly protocol: string;
  get(name: string): string | undefined;
}

/** Express resolves host and protocol through its configured, bounded proxy trust.
 * This is the request origin, not permission to publish arbitrary Host values in email. */
export function uiRequestOrigin(request: UiOriginRequest): string | undefined {
  const host = request.host ?? request.get('host');
  if (!host) return undefined;
  try {
    return parseHttpOrigin('Request origin', `${request.protocol}://${host}`);
  } catch {
    return undefined;
  }
}

export function checkUiRequestOrigin(request: UiOriginRequest): boolean {
  const origin = request.get('origin');
  if (!origin || request.get('sec-fetch-site') === 'cross-site') return false;
  try {
    return parseHttpOrigin('Origin', origin) === uiRequestOrigin(request);
  } catch {
    return false;
  }
}

export function uiAuthCookieOptions(request: UiOriginRequest, production: boolean) {
  return {
    httpOnly: true,
    secure: production || request.protocol === 'https',
    sameSite: 'lax' as const,
    path: '/',
  };
}

/** A configured OAuth callback belongs to one exact public origin. Without
 * configuration, only an ordinary local-development loopback origin is eligible.
 * A reverse proxy's arbitrary host header must not choose an OAuth redirect. */
export function resolveUiOAuthOrigin(
  request: UiOriginRequest,
  config: { publicBaseUrl?: string; nodeEnv: string; uiPort: number },
): string | undefined {
  const origin = uiRequestOrigin(request);
  if (!origin) return undefined;
  const url = new URL(origin);
  if (config.nodeEnv === 'production' && url.protocol !== 'https:') return undefined;
  if (config.publicBaseUrl) return origin === config.publicBaseUrl ? origin : undefined;
  if (
    config.nodeEnv !== 'production' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
    Number(url.port || (url.protocol === 'https:' ? 443 : 80)) === config.uiPort
  )
    return origin;
  return undefined;
}
