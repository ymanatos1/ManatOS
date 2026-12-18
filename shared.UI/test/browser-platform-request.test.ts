import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserApiTransport } from '../src/api/browser-api-transport.js';
import { UiBrowserAdministrationClient } from '../src/browser/administration-client.js';
import { UiBrowserAuthClient } from '../src/browser/auth-client.js';
import { createUiBrowserSurfaceResourcePort } from '../src/browser/surface-resource-port.js';
import {
  registerUiBrowserPlatformReader,
  uiBrowserApiHeaders,
} from '../src/browser/ui-platform-request.js';

afterEach(() => vi.unstubAllGlobals());

describe('selected platform on UI-originated API requests', () => {
  it('reads the native owner at request time, supports switching, and clears on teardown', () => {
    let platform: string | null = 'panoptes';
    const unregister = registerUiBrowserPlatformReader(() => platform);
    try {
      expect(uiBrowserApiHeaders({ accept: 'application/json' }).get('x-manatos-platform-id')).toBe(
        'panoptes',
      );
      platform = 'protocrm';
      expect(uiBrowserApiHeaders().get('x-manatos-platform-id')).toBe('protocrm');
      platform = null;
      expect(
        uiBrowserApiHeaders({ 'x-manatos-platform-id': 'stale' }).get('x-manatos-platform-id'),
      ).toBe('common');
    } finally {
      unregister();
    }
    expect(uiBrowserApiHeaders().has('x-manatos-platform-id')).toBe(false);
  });

  it('covers API, auth, administration and resource calls through one platform reader', async () => {
    let platform: string | null = 'panoptes';
    const requests: Array<{ path: string; method: string; platform: string | null }> = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      requests.push({
        path,
        method: init?.method ?? 'GET',
        platform: new Headers(init?.headers).get('x-manatos-platform-id'),
      });
      if (path.endsWith('/csrf'))
        return Response.json({ success: true, data: { csrfToken: 'trusted' } });
      if (path.includes('/auth/resources/')) return Response.json({ success: true, data: {} });
      if (path.endsWith('/auth/session'))
        return Response.json({ success: true, data: { status: 'anonymous' } });
      if (path.includes('/auth/admin/'))
        return Response.json({ success: true, data: { items: [] } });
      return Response.json({ success: true, data: [] });
    });
    vi.stubGlobal('fetch', fetcher);
    const unregister = registerUiBrowserPlatformReader(() => platform);
    try {
      const api = new BrowserApiTransport();
      await api.request({ method: 'GET', path: '/api/v1/test' });
      await new UiBrowserAuthClient().session();
      await new UiBrowserAdministrationClient().configurations();
      await createUiBrowserSurfaceResourcePort(fetcher as typeof fetch).request({
        kind: 'sysbo.list',
        entityKey: 'sys-guards',
        query: {},
      });
      expect(requests.map((request) => request.platform)).toEqual([
        'panoptes',
        'panoptes',
        'panoptes',
        'panoptes',
      ]);

      platform = 'protocrm';
      await api.request({ method: 'GET', path: '/api/v1/test' });
      await new UiBrowserAuthClient().session();
      await new UiBrowserAdministrationClient().configurations();
      await createUiBrowserSurfaceResourcePort(fetcher as typeof fetch).request({
        kind: 'sysbo.list',
        entityKey: 'sys-users',
        query: {},
      });
      expect(requests.slice(4).map((request) => request.platform)).toEqual([
        'protocrm',
        'protocrm',
        'protocrm',
        'protocrm',
      ]);

      platform = null;
      await new UiBrowserAuthClient().session();
      expect(requests.at(-1)?.platform).toBe('common');
    } finally {
      unregister();
    }
  });

  it('uses the same platform for CSRF requests and resource mutations', async () => {
    let platform: string | null = 'panoptes';
    const requests: Array<{ path: string; platform: string | null }> = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      requests.push({ path, platform: new Headers(init?.headers).get('x-manatos-platform-id') });
      return Response.json(
        path.endsWith('/csrf')
          ? { success: true, data: { csrfToken: 'trusted' } }
          : { success: true, data: {} },
      );
    });
    const unregister = registerUiBrowserPlatformReader(() => platform);
    try {
      const port = createUiBrowserSurfaceResourcePort(fetcher as typeof fetch);
      await port.request({
        kind: 'sysbo.entry-save',
        entityKey: 'sys-guards',
        payload: {
          recordId: null,
          revision: null,
          submissionId: '123e4567-e89b-42d3-a456-426614174000',
          record: {},
        },
      });
      platform = 'protocrm';
      await port.request({
        kind: 'sysbo.entry-save',
        entityKey: 'sys-users',
        payload: {
          recordId: null,
          revision: null,
          submissionId: '223e4567-e89b-42d3-a456-426614174000',
          record: {},
        },
      });
      platform = null;
      await port.request({
        kind: 'sysbo.entry-save',
        entityKey: 'sys-users',
        payload: {
          recordId: null,
          revision: null,
          submissionId: '323e4567-e89b-42d3-a456-426614174000',
          record: {},
        },
      });
      expect(requests.map((request) => request.platform)).toEqual([
        'panoptes',
        'panoptes',
        'protocrm',
        'protocrm',
        'common',
        'common',
      ]);
      expect(requests.filter((request) => request.path.endsWith('/csrf'))).toHaveLength(3);
    } finally {
      unregister();
    }
  });
});
