import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  requestAuthenticatedSysBOEntryDraft,
  requestAuthenticatedSysBOReferenceChoice,
  UiSysBOResourceFailure,
} from '../src/node/resources/sysbo-list.js';

const id = '11111111-1111-4111-8111-111111111111';
const choice = {
  sourceEntity: 'sys-principals',
  sourceId: 'new',
  field: 'userId',
  candidateId: id,
};

afterEach(() => vi.unstubAllGlobals());

describe('reference-choice BFF transport', () => {
  it('uses one API-owned POST verification, never a paginated List lookup', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        urls.push(url);
        expect(init.method).toBe('POST');
        expect(JSON.parse(String(init.body))).toEqual({
          sourceId: 'new',
          field: 'userId',
          candidateId: id,
        });
        return new Response(
          JSON.stringify({
            data: { id, name: 'Candidate', __referenceFieldAvailability: { userId: true } },
          }),
          { status: 200 },
        );
      }),
    );
    const result = await requestAuthenticatedSysBOReferenceChoice(
      'http://example.test',
      'token',
      choice,
    );
    expect(result.id).toBe(id);
    expect(result.__referenceFieldAvailability).toEqual({ userId: true });
    expect(urls).toEqual(['http://example.test/api/v1/SysPrincipals/$reference-choice']);
  });

  it('fails closed on an unapproved or malformed API projection', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ data: { id, __referenceFieldAvailability: { userId: false } } }),
            { status: 200 },
          ),
      ),
    );
    await expect(
      requestAuthenticatedSysBOReferenceChoice('http://example.test', 'token', choice),
    ).rejects.toMatchObject({ status: 502 } satisfies Partial<UiSysBOResourceFailure>);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 403 })),
    );
    await expect(
      requestAuthenticatedSysBOReferenceChoice('http://example.test', 'token', choice),
    ).rejects.toMatchObject({ status: 403 } satisfies Partial<UiSysBOResourceFailure>);
  });

  it('projects an initially empty Principal draft without missing-Field calculation errors', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (rawUrl: string, init: RequestInit) => {
        const url = String(rawUrl);
        calls.push(url);
        if (url.includes('/$capabilities'))
          return new Response(JSON.stringify({ data: { capabilities: { create: true } } }), {
            status: 200,
          });
        if (url.includes('/$draft')) {
          expect(new Headers(init.headers).get('x-manatos-platform-id')).toBe('panoptes');
          return new Response(
            JSON.stringify({
              data: {
                record: {
                  principalType: 'Person',
                  enabled: true,
                  name: null,
                  firstName: null,
                  lastName: null,
                  parentId: null,
                  rootId: null,
                  userId: null,
                  companyRole: null,
                },
              },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ data: { items: [], paging: { total: 0 } } }), {
          status: 200,
        });
      }),
    );
    const draft = await requestAuthenticatedSysBOEntryDraft(
      'http://example.test',
      'token',
      'sys-principals',
      undefined,
      'panoptes',
    );
    expect(draft.name).toBe('');
    expect(draft.companyRole).toBeNull();
    expect(draft.__preparedDraftProjection).toBe(true);
    expect(calls.some((url) => url.endsWith('/SysPrincipals/$draft'))).toBe(true);
  });

  it('keeps quick-selector choices possible when the linked catalogue is only partially loaded', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (rawUrl: string) => {
        const url = String(rawUrl);
        urls.push(url);
        const data = url.includes('/$capabilities')
          ? { capabilities: { create: true } }
          : url.includes('/$draft')
            ? {
                record: {
                  name: 'Draft',
                  firstName: 'Demo',
                  lastName: 'Person',
                  principalType: 'Person',
                  enabled: true,
                  parentId: null,
                  userId: null,
                  rootId: null,
                },
              }
            : url.includes('/SysUsers?')
              ? {
                  items: [{ id, name: 'Selectable User', enabled: true, principalId: null }],
                  paging: { total: 700 },
                }
              : { items: [], paging: { total: 700 } };
        return new Response(JSON.stringify({ data }), { status: 200 });
      }),
    );
    const draft = await requestAuthenticatedSysBOEntryDraft(
      'http://example.test',
      'token',
      'sys-principals',
    );
    const userRows = (draft.references as Record<string, Record<string, unknown>[]>)['sys-users'];
    expect(userRows?.find((row) => row.id === id)?.__referenceFieldAvailability).toEqual({
      userId: true,
    });
    // The User's API-projected inverse link supplies the uniqueness fact,
    // independently of the first-page subset of Principals.
    expect(urls.some((url) => url.includes('/SysPrincipals?'))).toBe(true);
  });
});
