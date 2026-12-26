import { describe, expect, it } from 'vitest';

import { readNg1HostConfig } from '../src/host/config.js';

describe('NG1 host configuration', () => {
  it('normalizes the configured API origin', () => {
    expect(
      readNg1HostConfig({
        API_BASE_URL: 'https://api.manatos.info/',
        AUTH_DELEGATION_SECRET: 'test-secret',
      }).apiBaseUrl,
    ).toBe('https://api.manatos.info');
  });

  it('defaults an omitted API origin and rejects non-HTTP origins', () => {
    expect(readNg1HostConfig({ AUTH_DELEGATION_SECRET: 'test-secret' }).apiBaseUrl).toBe(
      'http://127.0.0.1:3000',
    );
    expect(() =>
      readNg1HostConfig({ API_BASE_URL: 'file:///tmp/api', AUTH_DELEGATION_SECRET: 'test-secret' }),
    ).toThrow(/HTTP\(S\)/);
  });
});
