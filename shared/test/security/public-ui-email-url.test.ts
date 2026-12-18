import { describe, expect, it } from 'vitest';
import { parsePublicUiEmailUrl } from '../../src/security/public-ui-email-url.js';

describe('public UIS email destinations', () => {
  it('accepts recipient-accessible HTTP and HTTPS origins, including Tailscale', () => {
    for (const origin of [
      'https://ui.example.test',
      'http://ui.example.test',
      'http://100.64.1.2:3002',
      'http://192.168.1.20:3003',
      'https://manatos.example-tailnet.ts.net:3003',
      'https://100.64.1.2:3003',
    ]) {
      expect(parsePublicUiEmailUrl(origin, true)?.origin).toBe(origin);
    }
  });

  it('rejects unsupported, local and malformed destinations', () => {
    for (const value of [
      undefined,
      '',
      'not-a-url',
      'ftp://ui.example.test',
      'javascript:alert(1)',
      'http://localhost:3003',
      'http://127.0.0.2',
      'http://0.0.0.0',
      'http://[::1]',
      'http://[::ffff:127.0.0.1]',
      'https://LOCALHOST.',
      'https://app.localhost',
      'https://127.0.0.2',
      'https://2130706433',
      'https://0.0.0.0',
      'https://[::1]',
      'https://[::]',
      'https://[::ffff:127.0.0.1]',
      'https://user:pass@ui.example.test',
    ]) {
      expect(parsePublicUiEmailUrl(value)).toBeNull();
      expect(parsePublicUiEmailUrl(value, true)).toBeNull();
    }
  });

  it('allows action links but not paths, queries or fragments in a configured origin', () => {
    for (const value of [
      'https://ui.example.test/auth/password/reset?token=test',
      'http://100.64.1.2:3002/auth/password/reset?token=test',
      'http://ui.example.test/?token=test',
      'http://ui.example.test/#action',
      'https://ui.example.test/?token=test',
      'https://ui.example.test/#action',
    ]) {
      expect(parsePublicUiEmailUrl(value)?.href).toBe(value);
      expect(parsePublicUiEmailUrl(value, true)).toBeNull();
    }
  });
});
