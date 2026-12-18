import { describe, expect, it, vi } from 'vitest';
import { createUiBrowserSurfaceResourcePort } from '../src/browser/surface-resource-port.js';

describe('Entry expression capability resource', () => {
  it('uses the authenticated UI host with CSRF and submits only a function call', async () => {
    const requests: Array<{ path: string; init?: RequestInit }> = [];
    const fetcher = vi.fn(async (path: string | URL | Request, init?: RequestInit) => {
      requests.push({ path: String(path), ...(init ? { init } : {}) });
      return Response.json(
        String(path).endsWith('/csrf')
          ? { success: true, data: { csrfToken: 'local-csrf' } }
          : { success: true, data: { value: 'resolved-root' } },
      );
    });
    const port = createUiBrowserSurfaceResourcePort(fetcher as typeof fetch);
    const value = await port.request<{ value: string }>({
      kind: 'sysbo.expression-function',
      functionName: 'TraverseEntity',
      args: ['parent', 'sys-principals', 'parentId', 'id'],
    });
    expect(value.value).toBe('resolved-root');
    expect(requests).toHaveLength(2);
    expect(requests[1]?.path).toBe('/_manatos/auth/resources/expression-function');
    expect(requests[1]?.init?.method).toBe('POST');
    expect((requests[1]?.init?.headers as Record<string, string>)['x-manatos-csrf']).toBe(
      'local-csrf',
    );
    expect(JSON.parse(String(requests[1]?.init?.body))).toEqual({
      functionName: 'TraverseEntity',
      args: ['parent', 'sys-principals', 'parentId', 'id'],
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

// The port reads the current CTX2 platform for EACH request; a reused Page/Popup
// port must not keep an earlier platform after the user switches applications.
describe('platform-scoped browser resource requests', () => {
  it('uses the live platform for consecutive List and Entry requests', async () => {
    let platform: string | null = 'panoptes';
    const headers: Array<string | null> = [];
    const fetcher = vi.fn(async (_path: string | URL | Request, init?: RequestInit) => {
      headers.push(new Headers(init?.headers).get('x-manatos-platform-id'));
      return Response.json({ success: true, data: {} });
    });
    const port = createUiBrowserSurfaceResourcePort(fetcher as typeof fetch, () => platform);
    await port.request({ kind: 'sysbo.list', entityKey: 'sys-guards', query: {} });
    platform = 'protocrm';
    await port.request({ kind: 'sysbo.entry', entityKey: 'sys-users', recordId: 'test' });
    platform = null;
    await port.request({ kind: 'sysbo.list', entityKey: 'sys-users', query: {} });
    expect(headers).toEqual(['panoptes', 'protocrm', 'common']);
  });
});
