import {
  apiPathFor,
  allManatOSEntityDeclarations,
  RECORD_SAVING_PATH,
} from '@manatos/shared/modern';
import { uiBrowserUuid } from '../browser/browser-uuid.js';

export type UiTransportFailureKind = 'aborted' | 'timeout' | 'unavailable';
export type UiTransportSource =
  | 'browser-api'
  | 'browser-auth'
  | 'browser-admin'
  | 'browser-resource'
  | 'host-auth'
  | 'host-admin'
  | 'host-resource'
  | 'host-proxy';

const networkCodes = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);

function errorProperty(error: unknown, key: 'name' | 'code' | 'cause'): unknown {
  try {
    return error && typeof error === 'object' ? (error as Record<string, unknown>)[key] : undefined;
  } catch {
    return undefined;
  }
}

/** No raw exception messages, causes, or arbitrary codes enter diagnostics. */
export function classifyUiTransportFailure(
  error: unknown,
  signal?: AbortSignal,
): {
  kind: UiTransportFailureKind;
  networkCode?: string;
} {
  if (error instanceof UiTransportFailure) {
    const { kind, networkCode } = error.diagnostic;
    return { kind, ...(networkCode ? { networkCode } : {}) };
  }
  const code = errorProperty(error, 'code') ?? errorProperty(errorProperty(error, 'cause'), 'code');
  const networkCode = typeof code === 'string' && networkCodes.has(code) ? code : undefined;
  const name = errorProperty(error, 'name');
  const reasonName = signal?.aborted ? errorProperty(signal.reason, 'name') : undefined;
  // The actual cancellation owner takes precedence over secondary network errors.
  const kind = signal?.aborted
    ? reasonName === 'TimeoutError'
      ? 'timeout'
      : 'aborted'
    : name === 'TimeoutError' || networkCode === 'ETIMEDOUT' || networkCode?.endsWith('_TIMEOUT')
      ? 'timeout'
      : name === 'AbortError'
        ? 'aborted'
        : 'unavailable';
  return { kind, ...(networkCode ? { networkCode } : {}) };
}

export function uiTransportFailureMessage(kind: UiTransportFailureKind): string {
  return kind === 'aborted'
    ? 'Request aborted.'
    : kind === 'timeout'
      ? 'Request timed out.'
      : 'Request failed.';
}

/** Only known static route segments are recorded. Never log query values,
 * arbitrary path values, credentials, request bodies, or exception messages. */
const routeSegments = new Set([
  ...Object.keys(allManatOSEntityDeclarations).flatMap((key) => [key, apiPathFor(key)]),
  RECORD_SAVING_PATH.slice(1),
  'api',
  'v1',
  'health',
  '_manatos',
  'auth',
  'admin',
  'resources',
  'public',
  'internal',
  'ui-bootstrap',
  'login',
  'logout',
  'signin',
  'signout',
  'me',
  'csrf',
  'session',
  'identity',
  'register',
  'email',
  'email-verified',
  'verification',
  'password',
  'change',
  'password-recovery',
  'request',
  'inspect',
  'complete',
  'external-auth-providers',
  'external-identities',
  'runtime',
  'resolve',
  'credentials-for-test',
  'photo',
  '$picture',
  '$pictures',
  '$capabilities',
  '$reference-choice',
  '$delete-impact',
  'verify-email',
  'list',
  'entry',
  'entry-save',
  'entry-action',
  'entry-draft',
  'related',
  'references',
  'reference-choice',
  'expression-function',
  'provider-definitions',
  'picture',
  'picture-item',
  'configuration',
  'configurations',
  'value',
  'system-settings',
  'storage',
  'current',
  'debugging',
  'order',
  'target',
  'test-connection',
  'databases',
  'database',
  'schema',
  'prepare',
]);

function safeRoutePath(url: string): string {
  try {
    return new URL(url, 'http://manatos.invalid').pathname
      .split('/')
      .slice(0, 16)
      .map((segment) => (!segment || routeSegments.has(segment) ? segment : ':value'))
      .join('/');
  } catch {
    return '[invalid path]';
  }
}

export interface UiTransportDiagnostic {
  readonly source: UiTransportSource;
  readonly requestId: string;
  readonly method: string;
  readonly path: string;
  readonly startedAt: string;
  readonly durationMs: number;
  readonly kind: UiTransportFailureKind;
  readonly networkCode?: string;
  readonly phase: 'request' | 'response-body';
  /** null means no HTTP response was received. A response does not prove a mutation's outcome. */
  readonly responseStatus: number | null;
}

/** Transport failures are distinct from HTTP rejections and malformed documents. */
export class UiTransportFailure extends Error {
  readonly status = 503;
  readonly code: 'REQUEST_ABORTED' | 'REQUEST_TIMEOUT' | 'API_UNAVAILABLE';

  constructor(readonly diagnostic: UiTransportDiagnostic) {
    super(uiTransportFailureMessage(diagnostic.kind));
    this.name =
      diagnostic.kind === 'aborted'
        ? 'AbortError'
        : diagnostic.kind === 'timeout'
          ? 'TimeoutError'
          : 'UiTransportFailure';
    this.code =
      diagnostic.kind === 'aborted'
        ? 'REQUEST_ABORTED'
        : diagnostic.kind === 'timeout'
          ? 'REQUEST_TIMEOUT'
          : 'API_UNAVAILABLE';
  }
}

/** Existing EJS1 upstream proxy budget; browser exchanges allow time for its reply. */
export const UI_API_REQUEST_TIMEOUT_MS = 15_000;
export const UI_BROWSER_REQUEST_TIMEOUT_MS = 20_000;

// A nested transport must inherit the active exchange deadline (e.g. a
// bootstrap probe), not start another competing timer. Retired scopes are removed.
const activeRequestDeadlines = new WeakSet<AbortSignal>();

/** One disposable request budget, covering both headers and body. Endpoint owners
 * select the budget; nested exchanges inherit an already active owner budget.
 * Independent exchanges receive the original lifecycle signal. No retries or grants.
 * Timer delivery can be delayed by suspension; the lifecycle owner handles resume.
 */
export async function withUiRequestDeadline<T>(
  owner: AbortSignal | undefined,
  timeoutMilliseconds: number,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (
    !Number.isSafeInteger(timeoutMilliseconds) ||
    timeoutMilliseconds < 1 ||
    timeoutMilliseconds > 2_147_483_647
  ) {
    throw new RangeError('Invalid request deadline.');
  }
  owner?.throwIfAborted();
  const execute = async (signal: AbortSignal): Promise<T> => {
    try {
      const result = await operation(signal);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      // Preserve the canonical exchange diagnostic if the transport has one.
      if (!(error instanceof UiTransportFailure)) signal.throwIfAborted();
      throw error;
    }
  };
  if (owner && activeRequestDeadlines.has(owner)) return execute(owner);
  const controller = new AbortController();
  activeRequestDeadlines.add(controller.signal);
  const cancel = () => controller.abort(owner?.reason);
  owner?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(
    () => controller.abort(new DOMException('Request timed out.', 'TimeoutError')),
    timeoutMilliseconds,
  );
  try {
    return await execute(controller.signal);
  } finally {
    activeRequestDeadlines.delete(controller.signal);
    clearTimeout(timer);
    owner?.removeEventListener('abort', cancel);
  }
}

/** Browser connectivity hints are not health-check results. The bootstrap owner
 * alone decides when to verify connectivity and latch an outage. */
const connectivityListeners = new Set<() => void>();

export function subscribeUiConnectivityFailure(listener: () => void): () => void {
  connectivityListeners.add(listener);
  return () => connectivityListeners.delete(listener);
}

function isConnectivityProbe(url: string): boolean | null {
  try {
    const path = new URL(url, 'http://manatos.invalid').pathname;
    return path === '/health' || path === '/api/v1/public/ui-bootstrap';
  } catch {
    return null;
  }
}

function reportConnectivityFailure(source: UiTransportSource, url: string): void {
  if (!source.startsWith('browser-') || isConnectivityProbe(url) !== false) return;
  for (const listener of connectivityListeners) {
    try {
      listener();
    } catch {
      // A presentation notification must not replace the request outcome.
    }
  }
}

const connectivityCodes = new Set(['API_UNAVAILABLE', 'UI_HOST_UNAVAILABLE', 'HOST_UNAVAILABLE']);

function responseConnectivityFailure(response: Response, payload: unknown): boolean {
  if (![502, 503, 504].includes(response.status)) return false;
  const error =
    payload && typeof payload === 'object'
      ? (payload as { error?: { code?: unknown } }).error
      : undefined;
  const code = error?.code;
  // An unstructured gateway response is also a hint. A known application
  // rejection (including an unrelated unavailable service) is not.
  return code === undefined || (typeof code === 'string' && connectivityCodes.has(code));
}

export interface UiTransportExchange {
  readonly response: Response;
  readonly requestId: string;
  read<T>(read: (response: Response) => Promise<T>): Promise<T>;
  observeResponse(payload: unknown): void;
}

/** One transport boundary for both UIS and both UI hosts. Does not retry,
 * translate HTTP statuses, or decide session/outage policy. */
export async function fetchUiTransport(
  source: UiTransportSource,
  url: string,
  init: RequestInit,
  options: { fetcher?: typeof fetch; report?: (diagnostic: UiTransportDiagnostic) => void } = {},
): Promise<UiTransportExchange> {
  const headers = new Headers(init.headers);
  const existingId = headers.get('x-request-id');
  const rawId = existingId || uiBrowserUuid();
  if (!existingId) headers.set('x-request-id', rawId);
  // Preserve the caller's existing header representation and correlation ID.
  const outgoing = existingId
    ? init.headers
    : init.headers instanceof Headers || Array.isArray(init.headers)
      ? headers
      : { ...init.headers, 'x-request-id': rawId };
  const requestId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(rawId)
    ? rawId
    : '[external]';
  const started = Date.now();
  const rawMethod = (init.method ?? 'GET').toUpperCase();
  const method = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(rawMethod)
    ? rawMethod
    : '[other]';
  const fail = (error: unknown, response?: Response): never => {
    // Release an unread body delivered by a non-cooperative transport after
    // cancellation, without delaying or replacing the failure.
    if (init.signal?.aborted) void response?.body?.cancel().catch(() => undefined);
    const diagnostic: UiTransportDiagnostic = Object.freeze({
      source,
      requestId,
      method,
      path: safeRoutePath(url),
      startedAt: new Date(started).toISOString(),
      durationMs: Math.max(0, Date.now() - started),
      phase: response ? 'response-body' : 'request',
      responseStatus: response?.status ?? null,
      ...classifyUiTransportFailure(error, init.signal ?? undefined),
    });
    try {
      options.report?.(diagnostic);
    } catch {
      // Diagnostics must not change the transport outcome.
    }
    if (diagnostic.kind !== 'aborted') reportConnectivityFailure(source, url);
    throw new UiTransportFailure(diagnostic);
  };
  let response: Response;
  try {
    init.signal?.throwIfAborted();
    response = await (options.fetcher ?? fetch)(url, {
      ...init,
      headers: outgoing,
      ...(isConnectivityProbe(url) ? { cache: 'no-store' } : {}),
    });
  } catch (error) {
    return fail(error);
  }
  if (init.signal?.aborted) return fail(init.signal.reason, response);
  let reported = false;
  const observeResponse = (payload: unknown) => {
    if (!reported && responseConnectivityFailure(response, payload)) {
      reported = true;
      reportConnectivityFailure(source, url);
    }
  };
  return {
    response,
    requestId,
    observeResponse,
    async read<T>(read: (response: Response) => Promise<T>): Promise<T> {
      try {
        init.signal?.throwIfAborted();
        const value = await read(response);
        init.signal?.throwIfAborted();
        if (typeof value !== 'string') observeResponse(value);
        return value;
      } catch (error) {
        // JSON SyntaxError and application validation errors are not transport failures.
        const name = errorProperty(error, 'name');
        if (
          init.signal?.aborted ||
          (name !== 'SyntaxError' &&
            (error instanceof TypeError || name === 'AbortError' || name === 'TimeoutError'))
        ) {
          return fail(error, response);
        }
        if (name === 'SyntaxError') observeResponse(undefined);
        throw error;
      }
    },
  };
}
