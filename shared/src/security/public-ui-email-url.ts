/** Email destinations must be HTTP(S) and must not refer to the recipient's own computer. */
export function parsePublicUiEmailUrl(value: string | undefined, originOnly = false): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/\.$/, '');
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.username ||
      url.password ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === 'localhost.localdomain' ||
      host.endsWith('.localhost.localdomain') ||
      host === '0.0.0.0' ||
      /^127\.\d+\.\d+\.\d+$/.test(host) ||
      host === '[::]' ||
      host === '[::1]' ||
      host === '[::ffff:0:0]' ||
      /^\[::ffff:7f[0-9a-f]{2}:/.test(host) ||
      (originOnly && (url.pathname !== '/' || url.search || url.hash))
    )
      return null;
    return url;
  } catch {
    return null;
  }
}
