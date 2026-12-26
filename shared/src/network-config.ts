/** Server-side deployment configuration. No browser origin is used to resolve
 * a listening port or an upstream address. */
export const DEFAULT_API_PORT = 3000;

export function deploymentValue(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed !== '.' ? trimmed : undefined;
}

function resolvePort(value: string, base: number, name: string, relative: boolean): number {
  const valid = relative ? /^[+-]?\d+$/ : /^\d+$/;
  const port = valid.test(value)
    ? Number(value) + (relative && /^[+-]/.test(value) ? base : 0)
    : NaN;
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535)
    throw new Error(`${name} must resolve to a port from 1 to 65535; received ${value}.`);
  return port;
}

export function resolveListeningPort(
  environment: Record<string, string | undefined>,
  name: 'API_PORT' | 'UI_PORT',
  defaultPort: number,
): number {
  const configured = deploymentValue(environment[name]);
  const platform = deploymentValue(environment.PORT);
  const port = configured ? resolvePort(configured, defaultPort, name, true) : defaultPort;
  if (!platform) return port;
  const platformPort = resolvePort(platform, defaultPort, 'PORT', false);
  if (configured && port !== platformPort)
    throw new Error(`${name} (${port}) conflicts with hosting PORT (${platformPort}).`);
  return platformPort;
}

export function parseHttpOrigin(name: string, value: string): string {
  let url: URL;
  try {
    if (!/^https?:\/\/[^/?#\s]+\/?$/i.test(value)) throw new Error('Invalid origin');
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute HTTP(S) origin.`);
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !url.hostname ||
    url.hostname === '*' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.port === '0'
  )
    throw new Error(
      `${name} must be an HTTP(S) origin without credentials, path, query or fragment.`,
    );
  return url.origin;
}

export function resolveApiBaseUrl(value: string | undefined, uiPort: number): string {
  const configured = deploymentValue(value);
  const origin = !configured
    ? `http://127.0.0.1:${DEFAULT_API_PORT}`
    : configured.startsWith('*:')
      ? `http://127.0.0.1:${resolvePort(configured.slice(2), uiPort, 'API_BASE_URL', true)}`
      : parseHttpOrigin('API_BASE_URL', configured);
  const url = new URL(origin);
  if (
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
    Number(url.port || (url.protocol === 'https:' ? 443 : 80)) === uiPort
  )
    throw new Error('API_BASE_URL points to the UI listening port. Configure a separate API port.');
  return origin;
}
