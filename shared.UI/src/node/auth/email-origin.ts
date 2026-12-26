import { networkInterfaces } from 'node:os';
import { isIP } from 'node:net';
import { parsePublicUiEmailUrl } from '@manatos/shared/modern';

/**
 * Trust a same-origin browser request only at this UIS machine's own IP address and
 * browser-facing port. Origin/Host agreement alone cannot prevent DNS rebinding or
 * password-reset poisoning. An explicit deployment origin covers DNS names, reverse
 * proxies and requests from localhost without trusting forwarded headers.
 */
export function resolveUiEmailOrigin(
  request: { get(name: string): string | undefined; host?: string; protocol?: string },
  browserPort: number,
  configuredOrigin?: string,
  localAddresses?: readonly string[],
): string | undefined {
  const fallback = parsePublicUiEmailUrl(configuredOrigin, true)?.origin;
  const origin = parsePublicUiEmailUrl(request.get('origin'), true);
  if (
    !origin ||
    origin.host !== (request.host ?? request.get('host')) ||
    (request.protocol && origin.protocol !== request.protocol + ':') ||
    request.get('sec-fetch-site') === 'cross-site' ||
    Number(origin.port || (origin.protocol === 'https:' ? 443 : 80)) !== browserPort
  )
    return fallback;

  const hostname = origin.hostname.replace(/^\[|\]$/g, '');
  if (!isIP(hostname)) return fallback;

  const addresses =
    localAddresses ??
    Object.values(networkInterfaces()).flatMap((entries) =>
      (entries ?? []).map(({ address }) => address),
    );
  return addresses.some((address) => {
    // URL canonicalization also handles equivalent IPv6 spellings. Scoped IPv6
    // addresses cannot be browser URL hosts and are not eligible.
    const family = isIP(address);
    if (!family || address.includes('%')) return false;
    return (
      new URL(`http://${family === 6 ? `[${address}]` : address}`).hostname === origin.hostname
    );
  })
    ? origin.origin
    : fallback;
}
