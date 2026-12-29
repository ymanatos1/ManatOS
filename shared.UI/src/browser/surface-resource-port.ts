import { uiAuthTabReady } from './auth-tab.js';
import {
  fetchUiTransport,
  UiTransportFailure,
  UI_BROWSER_REQUEST_TIMEOUT_MS,
  withUiRequestDeadline,
} from '../api/transport-failure.js';
import { uiBrowserUuid } from './browser-uuid.js';
import { readRecordSavingDeletionConfirmation } from '@manatos/shared/modern';
import { apiTrafficHistory, UI_SURFACE_UPSTREAM_TRACE } from '../debugger/api-traffic-history.js';
import { uiBrowserApiHeaders, uiBrowserHostHeaders } from './ui-platform-request.js';
import {
  UiSurfaceResourceFailure,
  type UiSurfaceResourcePort,
  type UiSurfaceResourceRequest,
  type UiSurfaceRequestOptions,
} from '../runtime/surface/resource-port.js';

/** Expiry evidence and an explicit protected operation are different events. */
type BrowserSessionRecoveryIntent =
  'passive-expiry' | 'requested-expiry' | 'interrupted-operation' | 'owner-mismatch';

/** One registration into the existing host session owner; no independent auth state or replay queue. */
interface BrowserSessionRecovery {
  recover: (intent: BrowserSessionRecoveryIntent) => Promise<boolean>;
  mutationGeneration: () => number | null;
  // Associate the host's existing in-flight wait with the generation that started it.
  wait?: { generation: number; verified: Promise<BrowserRequestAttempt | null> };
}

interface BrowserRequestAttempt {
  registration: BrowserSessionRecovery | null;
  generation: number | null;
}

let sessionRecovery: BrowserSessionRecovery | null = null;
export function registerUiBrowserSessionRecovery(
  handler: (intent: BrowserSessionRecoveryIntent) => Promise<boolean>,
  mutationGeneration: () => number | null,
): () => void {
  const registration: BrowserSessionRecovery = { recover: handler, mutationGeneration };
  sessionRecovery = registration;
  return () => {
    if (sessionRecovery === registration) sessionRecovery = null;
  };
}

function captureRequestAttempt(): BrowserRequestAttempt {
  const registration = sessionRecovery;
  return { registration, generation: registration?.mutationGeneration() ?? null };
}

function isCurrentRequestAttempt(attempt: BrowserRequestAttempt): boolean {
  const { registration, generation } = attempt;
  return (
    registration === sessionRecovery &&
    (!registration || (generation !== null && registration.mutationGeneration() === generation))
  );
}

/** A delayed rejection cannot interrupt a newer session. Concurrent failures from the
 * same verified generation may join its pending host wait, but never a completed one. */
function recoverRequestAttempt(
  attempt: BrowserRequestAttempt,
  requested: boolean,
  ownerMismatch = false,
): Promise<BrowserRequestAttempt | null> | null {
  const { registration, generation } = attempt;
  if (!registration || registration !== sessionRecovery || generation === null) return null;
  const current = registration.mutationGeneration();
  if (current !== null && current !== generation) return null;
  if (registration.wait?.generation === generation) return registration.wait.verified;
  if (current !== generation) return null;

  let recovered: Promise<boolean>;
  try {
    recovered = registration.recover(
      ownerMismatch ? 'owner-mismatch' : requested ? 'requested-expiry' : 'passive-expiry',
    );
  } catch {
    return null;
  }
  // A read may be automatic (e.g. record invalidation). It can join an
  // already-requested recovery above; a passive read alone cannot create a prompt.
  if (!requested) {
    void recovered.catch(() => {});
    return null;
  }
  const wait = {
    generation,
    verified: recovered
      .then(
        (verified) => {
          if (!verified || registration !== sessionRecovery) return null;
          const resumed = captureRequestAttempt();
          return resumed.generation === null ? null : resumed;
        },
        () => null,
      )
      .finally(() => {
        if (registration.wait === wait) registration.wait = undefined;
      }),
  };
  registration.wait = wait;
  return wait.verified;
}

const safeReadKinds = new Set<UiSurfaceResourceRequest['kind']>([
  'sysbo.provider-definitions',
  'sysbo.list',
  'sysbo.entry',
  'sysbo.related',
  'sysbo.organization',
  'sysbo.entry-draft',
  'sysbo.references',
  'sysbo.reference-choice',
  'sysbo.expression-function',
]);

function surfaceTransportError(error: UiTransportFailure): UiSurfaceResourceFailure {
  return new UiSurfaceResourceFailure(
    503,
    'Resource unavailable.',
    'UI_HOST_UNAVAILABLE',
    'unknown',
    undefined,
    { cause: error },
  );
}

/** Same-origin browser adapter: the UI host's HttpOnly session cookie is sent automatically. */
export function createUiBrowserSurfaceResourcePort(
  fetcher: typeof fetch = fetch,
  selectedPlatformId?: () => string | null,
  // Protected resource routes can perform several sequential upstream requests,
  // including authorization and post-save projection. CSRF is a separate read.
  timeoutMilliseconds = 60_000,
  csrfTimeoutMilliseconds = UI_BROWSER_REQUEST_TIMEOUT_MS,
): UiSurfaceResourcePort {
  const requestOnce = async <T>(
    request: UiSurfaceResourceRequest,
    attempt: BrowserRequestAttempt,
    options?: UiSurfaceRequestOptions,
    platformReader = selectedPlatformId,
  ): Promise<T> => {
    const trafficGeneration = apiTrafficHistory.captureGeneration();
    const sharedFavoredLists = request.kind === 'sysbo.shared-favored-lists';
    const mutation =
      request.kind === 'sysbo.entry-save' ||
      request.kind === 'sysbo.entry-action' ||
      sharedFavoredLists;
    const assertMutationContinuation = () => {
      if (mutation && ((options && !options.shouldContinue()) || !isCurrentRequestAttempt(attempt)))
        throw new UiSurfaceResourceFailure(
          409,
          request.kind === 'sysbo.entry-save'
            ? 'The original Save operation is no longer active.'
            : 'The original Entry operation is no longer active.',
          'SAVE_CONTINUATION_CANCELLED',
          'rejected-before-dispatch',
        );
    };
    assertMutationContinuation();
    // Capture the original operation and diagnostic scope before any async tab initialization.
    // Once initialized (or outside a browser), don't introduce a new scheduling boundary.
    const tabReady = uiAuthTabReady();
    if (tabReady) {
      await tabReady;
      assertMutationContinuation();
      if (
        !mutation &&
        (!isCurrentRequestAttempt(attempt) || (options && !options.shouldContinue()))
      )
        throw new UiSurfaceResourceFailure(
          409,
          'The original resource request is no longer active.',
          'RESOURCE_CONTINUATION_CANCELLED',
          'rejected-before-dispatch',
        );
    }
    const endpoint = sharedFavoredLists
      ? '/_manatos/auth/resources/shared-favored-lists'
      : request.kind === 'sysbo.provider-definitions'
        ? '/_manatos/auth/resources/provider-definitions'
        : request.kind === 'sysbo.list'
          ? '/_manatos/auth/resources/list/' +
            encodeURIComponent(request.entityKey) +
            '?' +
            new URLSearchParams(request.query).toString()
          : request.kind === 'sysbo.expression-function'
            ? '/_manatos/auth/resources/expression-function'
            : request.kind === 'sysbo.entry-save'
              ? '/_manatos/auth/resources/entry-save/' + encodeURIComponent(request.entityKey)
              : request.kind === 'sysbo.entry-action'
                ? '/_manatos/auth/resources/entry-action/' +
                  encodeURIComponent(request.entityKey) +
                  '/' +
                  encodeURIComponent(request.recordId)
                : request.kind === 'sysbo.entry-draft'
                  ? '/_manatos/auth/resources/entry-draft/' + encodeURIComponent(request.entityKey)
                  : request.kind === 'sysbo.organization'
                    ? '/_manatos/auth/resources/organization/' +
                      encodeURIComponent(request.entityKey) +
                      '/' +
                      encodeURIComponent(request.recordId) +
                      '/' +
                      encodeURIComponent(request.tabId) +
                      '?view=' +
                      encodeURIComponent(request.viewKey)
                    : request.kind === 'sysbo.related'
                      ? '/_manatos/auth/resources/related/' +
                        encodeURIComponent(request.entityKey) +
                        '/' +
                        encodeURIComponent(request.recordId) +
                        '/' +
                        encodeURIComponent(request.collectionKey)
                      : request.kind === 'sysbo.entry'
                        ? '/_manatos/auth/resources/entry/' +
                          encodeURIComponent(request.entityKey) +
                          '/' +
                          encodeURIComponent(request.recordId) +
                          (request.includeRelated &&
                          (request.includeRelated === 'all' || request.includeRelated.length)
                            ? '?includeRelated=' +
                              encodeURIComponent(
                                request.includeRelated === 'all'
                                  ? 'all'
                                  : request.includeRelated.join(','),
                              )
                            : '')
                        : request.kind === 'sysbo.reference-choice'
                          ? '/_manatos/auth/resources/reference-choice'
                          : '/_manatos/auth/resources/references';
    const method =
      request.kind === 'sysbo.expression-function' ||
      request.kind === 'sysbo.references' ||
      request.kind === 'sysbo.entry-save' ||
      request.kind === 'sysbo.entry-action' ||
      sharedFavoredLists ||
      request.kind === 'sysbo.reference-choice'
        ? 'POST'
        : 'GET';
    const body = sharedFavoredLists
      ? request.intent
      : request.kind === 'sysbo.entry-save'
        ? request.payload
        : request.kind === 'sysbo.entry-action'
          ? request.intent
          : request.kind === 'sysbo.expression-function'
            ? { functionName: request.functionName, args: request.args }
            : request.kind === 'sysbo.references'
              ? { targets: request.targets }
              : request.kind === 'sysbo.reference-choice'
                ? {
                    sourceEntity: request.sourceEntity,
                    sourceId: request.sourceId,
                    field: request.field,
                    candidateId: request.candidateId,
                    ...(request.sourceDraft ? { sourceDraft: request.sourceDraft } : {}),
                  }
                : undefined;
    const requestId = uiBrowserUuid();
    const csrf =
      request.kind === 'sysbo.expression-function' ||
      request.kind === 'sysbo.entry-save' ||
      request.kind === 'sysbo.entry-action' ||
      sharedFavoredLists ||
      request.kind === 'sysbo.reference-choice'
        ? await (async () => {
            let response: Response;
            let data: unknown;
            try {
              ({ response, data } = await withUiRequestDeadline(
                undefined,
                csrfTimeoutMilliseconds,
                async (signal) => {
                  const exchange = await fetchUiTransport(
                    'browser-resource',
                    '/_manatos/auth/csrf',
                    {
                      credentials: 'same-origin',
                      cache: 'no-store',
                      headers: uiBrowserHostHeaders(undefined, platformReader),
                      signal,
                    },
                    { fetcher },
                  );
                  return {
                    response: exchange.response,
                    data: await exchange.read((value) => value.json()),
                  };
                },
              ));
            } catch (error) {
              if (
                !(error instanceof UiTransportFailure) &&
                request.kind !== 'sysbo.entry-save' &&
                request.kind !== 'sysbo.entry-action' &&
                !sharedFavoredLists
              )
                throw error;
              // CSRF acquisition failed before the mutation was even attempted.
              throw new UiSurfaceResourceFailure(
                503,
                'CSRF unavailable.',
                'CSRF_UNAVAILABLE',
                'rejected-before-dispatch',
                undefined,
                error instanceof UiTransportFailure ? { cause: error } : undefined,
              );
            }
            const typed = data as { data?: { csrfToken?: unknown }; error?: { code?: string } };
            const token = typed?.data?.csrfToken;
            if (!response.ok || typeof token !== 'string' || !token)
              throw new UiSurfaceResourceFailure(
                response.status,
                'CSRF unavailable.',
                typed?.error?.code,
                'rejected-before-dispatch',
              );
            return token;
          })()
        : null;
    // CSRF is asynchronous. Require both the original draft and the same verified host lifecycle.
    assertMutationContinuation();
    const headers = Object.fromEntries(
      uiBrowserHostHeaders(
        {
          accept: 'application/json',
          'x-request-id': requestId,
          ...(body ? { 'content-type': 'application/json' } : {}),
          ...(csrf ? { 'x-manatos-csrf': csrf } : {}),
          ...(options?.expectedUserId
            ? { 'x-manatos-expected-user-id': options.expectedUserId }
            : {}),
        },
        platformReader,
      ).entries(),
    );
    const recording = apiTrafficHistory.record(
      {
        requestId,
        method,
        path: endpoint,
        requestHeaders: headers,
        ...(body === undefined ? {} : { requestBody: body }),
      },
      trafficGeneration,
    );
    type ResourceEnvelope = {
      success?: boolean;
      data?: T;
      [UI_SURFACE_UPSTREAM_TRACE]?: unknown;
      error?: {
        message?: string;
        code?: string;
        execution?: string;
        deletionConfirmation?: unknown;
      };
    };
    let response: Response;
    let payload: ResourceEnvelope | null;
    try {
      ({ response, payload } = await withUiRequestDeadline(
        undefined,
        timeoutMilliseconds,
        async (signal) => {
          // A synchronous history observer may have retired the draft/session.
          assertMutationContinuation();
          const exchange = await fetchUiTransport(
            'browser-resource',
            endpoint,
            {
              method,
              credentials: 'same-origin',
              headers,
              signal,
              ...(body ? { body: JSON.stringify(body) } : {}),
            },
            { fetcher },
          );
          const { response } = exchange;
          try {
            const payload = (await exchange.read((value) => value.json())) as ResourceEnvelope;
            if (!payload || typeof payload !== 'object' || Array.isArray(payload))
              throw new Error('Invalid resource envelope.');
            return { response, payload };
          } catch (error) {
            if (error instanceof UiTransportFailure) throw error;
            return { response, payload: null };
          }
        },
      ));
    } catch (error) {
      recording.fail(error);
      if (error instanceof UiTransportFailure) throw surfaceTransportError(error);
      throw error;
    }
    if (!payload) {
      recording.complete({
        status: response.status,
        statusText: response.statusText,
        ok: false,
        responseHeaders: response.headers,
      });
      throw new UiSurfaceResourceFailure(
        response.ok ? 502 : response.status,
        'Invalid resource response.',
        'INVALID_RESPONSE',
        'unknown',
      );
    }
    // Diagnostics are separate from the business response and never enter its
    // history body or the resource's return value.
    const { [UI_SURFACE_UPSTREAM_TRACE]: exchanges, ...resourcePayload } = payload;
    try {
      if (Array.isArray(exchanges))
        for (const item of exchanges.slice(0, 24)) {
          if (!item || typeof item !== 'object') continue;
          const entry = item as Record<string, unknown>;
          if (
            typeof entry.method !== 'string' ||
            !['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(entry.method) ||
            typeof entry.path !== 'string' ||
            !entry.path.startsWith('/api/v1/') ||
            typeof entry.status !== 'number' ||
            !Number.isInteger(entry.status) ||
            (entry.status !== 0 && (entry.status < 100 || entry.status > 599))
          )
            continue;
          const upstream = apiTrafficHistory.record(
            {
              requestId,
              source: 'surface-upstream',
              method: entry.method,
              path: entry.path,
              requestBody: entry.requestBody,
              ...(entry.requestHeaders && typeof entry.requestHeaders === 'object'
                ? { requestHeaders: entry.requestHeaders as Record<string, string> }
                : {}),
            },
            trafficGeneration,
          );
          const transportFailureKind =
            entry.transportFailureKind === 'aborted' ||
            entry.transportFailureKind === 'timeout' ||
            entry.transportFailureKind === 'unavailable'
              ? entry.transportFailureKind
              : entry.status === 0
                ? 'unavailable'
                : undefined;
          upstream.complete({
            status: entry.status,
            ...(transportFailureKind ? { transportFailureKind } : {}),
            statusText: typeof entry.statusText === 'string' ? entry.statusText : '',
            ...(entry.responseHeaders && typeof entry.responseHeaders === 'object'
              ? { responseHeaders: entry.responseHeaders as Record<string, string> }
              : {}),
            responseBody: entry.responseBody,
            diagnostics: entry.diagnostics,
            ok: entry.status >= 200 && entry.status < 400,
            durationMs:
              typeof entry.durationMs === 'number' && Number.isFinite(entry.durationMs)
                ? Math.max(0, entry.durationMs)
                : undefined,
          });
        }
    } catch {
      // An invalid optional trace must never affect the resource operation.
    }
    recording.complete({
      status: response.status,
      statusText: response.statusText,
      ok: response.ok && payload.success === true,
      responseHeaders: response.headers,
      responseBody: resourcePayload,
    });
    if (!response.ok || payload.success !== true || payload.data === undefined)
      throw new UiSurfaceResourceFailure(
        response.status,
        payload.error?.message ?? 'Resource unavailable.',
        payload.error?.code,
        payload.error?.execution === 'rejected-before-dispatch' ||
          payload.error?.execution === 'rejected'
          ? payload.error.execution
          : 'unknown',
        payload.error?.code === 'RECORD_SAVE_DELETE_CONFIRMATION_REQUIRED'
          ? readRecordSavingDeletionConfirmation(payload.error.deletionConfirmation)
          : undefined,
      );
    return payload.data;
  };
  return {
    async request<T>(
      request: UiSurfaceResourceRequest,
      options?: UiSurfaceRequestOptions,
    ): Promise<T> {
      const saving = request.kind === 'sysbo.entry-save';
      const entryAction = request.kind === 'sysbo.entry-action';
      const ownedOperation = saving || entryAction || request.kind === 'sysbo.shared-favored-lists';
      const currentPlatform = () =>
        uiBrowserApiHeaders(undefined, selectedPlatformId).get('x-manatos-platform-id');
      const originalPlatform = ownedOperation ? currentPlatform() : null;
      const listPlatformId =
        request.kind === 'sysbo.shared-favored-lists' && request.intent.action === 'list'
          ? request.listPlatformId
          : undefined;
      const platformReader =
        listPlatformId !== undefined
          ? () => listPlatformId
          : ownedOperation && originalPlatform !== null
            ? () => originalPlatform
            : selectedPlatformId;
      const requestOptions =
        ownedOperation && options
          ? {
              ...options,
              shouldContinue: () => {
                try {
                  return currentPlatform() === originalPlatform && options.shouldContinue();
                } catch {
                  return false;
                }
              },
            }
          : options;
      const attempt = captureRequestAttempt();
      // A new explicit mutation against an already-interrupted session can
      // request ReSignIn. It still fails the original pre-dispatch gate,
      // so it cannot be automatically replayed after authentication.
      if (
        ownedOperation &&
        attempt.registration &&
        attempt.generation === null &&
        (!requestOptions || requestOptions.shouldContinue())
      ) {
        try {
          void attempt.registration.recover('interrupted-operation').catch(() => {});
        } catch {
          // Presentation cannot change the pre-dispatch cancellation outcome.
        }
      }
      try {
        return await requestOnce<T>(request, attempt, requestOptions, platformReader);
      } catch (error) {
        if (!(error instanceof UiSurfaceResourceFailure) || !error.recoverableSessionExpiry)
          throw error;
        // An expiry response from a retired operation must not interrupt a new owner.
        if (requestOptions && !requestOptions.shouldContinue()) throw error;
        // A continuation guard is also used by passive reads; it does not express
        // an explicit authentication request. A mismatch still requires verification.
        const requested = ownedOperation || error.ownerMismatch;
        const verified = recoverRequestAttempt(attempt, requested, error.ownerMismatch);
        if (!verified) throw error;
        // Retry only opt-in reads or a Save proven not to have reached persistence.
        if (!requestOptions || (!ownedOperation && !safeReadKinds.has(request.kind))) {
          void verified.catch(() => {});
          throw error;
        }
        const resumed = await verified.catch(() => null);
        let current = false;
        if (resumed) {
          try {
            current = requestOptions.shouldContinue() && isCurrentRequestAttempt(resumed);
          } catch {
            // A disposed owner is not eligible for continuation.
          }
        }
        if (!resumed || !current) throw error;
        try {
          return await requestOnce<T>(request, resumed, requestOptions, platformReader);
        } catch (retryError) {
          if (
            !ownedOperation &&
            retryError instanceof UiSurfaceResourceFailure &&
            retryError.recoverableSessionExpiry
          ) {
            void recoverRequestAttempt(resumed, false)?.catch(() => {});
          }
          throw retryError;
        }
      }
    },
  };
}
