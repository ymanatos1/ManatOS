import { fetchUiHostTransport, uiRetryAfterSeconds } from '../host-transport.js';
import { AuthApiFailure, type AuthWorkflows } from '../auth/workflows.js';
import { timingSafeEqual } from 'node:crypto';
import {
  UiTransportFailure,
  type UiTransportExchange,
  type UiTransportFailureKind,
} from '../../api/transport-failure.js';
import { referenceSelectionRules } from '../../components/entry/reference-selection-rules.js';
import { isDeepStrictEqual } from 'node:util';
import { uiPlatformImageUrl } from '../../browser/ui-platform-request.js';
import {
  sanitizeApiTrafficBody,
  captureApiTrafficDiagnostics,
  sanitizedTrafficPath,
  UI_SURFACE_UPSTREAM_TRACE,
} from '../../debugger/api-traffic-history.js';
import {
  UI_ENTRY_SAVE_REFRESH_REQUIRED,
  type UiEntryDeleteImpact,
} from '../../runtime/surface/resource-port.js';
import { uiEntryProjectRecord } from '../../components/entry/EntryMetadata.js';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';
import {
  uiReferencePlatformExceptions,
  uiReferencePlatformMatches,
} from '../../components/list/ListSuperFilters.js';
import { entryPolicyReferenceProjectionField } from '../../policies/platform-entry-policy.js';
import {
  COMMON_PLATFORM_SELECTION,
  FAVORED_LIST_BOOKMARKS_PATH,
  DEFAULT_API_DIAGNOSTICS_MODE,
  MANATOS_API_DIAGNOSTICS_HEADER,
  MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER,
  apiDiagnosticsModeHeaderValue,
  isApiDiagnosticsResponseEnvelope,
  DIAGNOSTIC_LIMITS,
  DiagnosticBudget,
  diagnosticJsonBytes,
  type ApiRequestDiagnostics,
  allManatOSEntityDeclarations,
  createRuntimeSemanticContext,
  resolvePlatform,
  type OrgSnapshot,
  type SysBOMetadata,
  type SysBOUIMetadata,
  type SysBOEnumItemMetadata,
  apiPathFor,
  RECORD_SAVING_PATH,
  RECORD_SAVING_REVISION,
  RECORD_SAVING_REPLAY_CHANGED,
  RECORD_SAVING_NOTICE,
  parseRecordSavingPayload,
  recordSavingRecoveryRequest,
  readRecordSavingDeletionConfirmation,
  type RecordSavingDeletionConfirmation,
  RECORD_SAVING_CHILD_OPERATIONS,
  assertRecordSavingOperations,
  type RecordSavingOperations,
  type RecordSavingPayload,
  entryNameSource,
  entryPhotoField,
  entryTypeSource,
  relationshipForField,
  MANATOS_COMPANY,
  evaluateExpressionScoped as evaluateExpression,
  expressionFunctions,
  recordEvalEnvironment,
  type ManatOSEntryValueSourceMetadata,
} from '@manatos/shared/modern';
/** Read effective BO metadata from the canonical platform composition for this request. */
function resourceEntityMetadata(
  entityKey: string,
  platformId?: string,
  runtime?: UiRuntimeCatalogue | null,
): SysBOMetadata<Record<string, unknown>> | null {
  if (!Object.hasOwn(allManatOSEntityDeclarations, entityKey)) return null;
  const metadata = (
    runtime === undefined ? resourceRuntimeCatalogue(platformId) : runtime
  )?.entityMetadata(entityKey);
  return (metadata as SysBOMetadata<Record<string, unknown>> | null | undefined) ?? null;
}

/** Request-selected semantic input for headless Entry calculation; never a second live catalogue. */
function resourceRuntimeCatalogue(platformId?: string): UiRuntimeCatalogue | null {
  const platform =
    platformId === COMMON_PLATFORM_SELECTION
      ? null
      : platformId
        ? MANATOS_COMPANY.platforms.find(
            (candidate) => candidate.enabled && candidate.id === platformId,
          )
        : resolvePlatform(MANATOS_COMPANY);
  if (platform === undefined) return null;
  const semantic = createRuntimeSemanticContext(MANATOS_COMPANY, platform);
  const entities = new Map(Object.values(semantic.entities).map((item) => [item.key, item]));
  const enums = new Map(Object.values(semantic.enums).map((item) => [item.key, item]));
  const entity = (key: string) => entities.get(key);
  return {
    // Legacy callers may omit selection; modern resource requests send it explicitly.
    currentPlatformId: platformId === undefined ? undefined : (platform?.id ?? null),
    entityMetadata: (key) => {
      const item = entity(key);
      if (!item?.metadata) return null;
      return {
        ...(item.metadata as Record<string, unknown>),
        key: item.key,
        name: item.name,
        subsystem: item.subsystem,
      } as SysBOMetadata<Record<string, unknown>>;
    },
    entityUIMetadata: (key) => {
      const item = entity(key);
      return item?.['ui-metadata']
        ? ({ ...(item['ui-metadata'] as Record<string, unknown>), key } as SysBOUIMetadata)
        : null;
    },
    enumItems: (key) => {
      const definition = enums.get(key);
      return definition ? (Object.values(definition.values) as SysBOEnumItemMetadata[]) : null;
    },
  };
}

/** Sanitized facts for one actual upstream exchange. */
export interface UiSurfaceUpstreamExchange {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  durationMs: number;
  statusText?: string;
  transportFailureKind?: UiTransportFailureKind;
  readonly requestHeaders?: Readonly<Record<string, string>>;
  readonly responseHeaders?: Readonly<Record<string, string>>;
  readonly requestBody?: unknown;
  /** Filled when the existing resource consumer reads the JSON body. */
  responseBody?: unknown;
  diagnostics?: ApiRequestDiagnostics;
}
export type UiSurfaceUpstreamObserver = ((exchange: UiSurfaceUpstreamExchange) => void) & {
  diagnosticsAllowed?: boolean;
};

type JsonResourceResponse = Pick<Response, 'ok' | 'status' | 'json'>;

/** Scope the existing upstream trace to one authenticated resource response. */
export function createUiSurfaceResponseTrace(
  locals: Record<string, unknown>,
): UiSurfaceUpstreamObserver {
  const exchanges: UiSurfaceUpstreamExchange[] = [];
  locals[UI_SURFACE_UPSTREAM_TRACE] = exchanges;
  return (exchange) => {
    if (exchanges.length < 24) exchanges.push(exchange);
  };
}

/** Select only the authorized members represented by the sanitized candidate.
 * Do not disclose raw upstream data that the host deliberately did not return
 * (e.g. entire reference candidates or a record after permission revocation). */
function authorizedTraceShape(shape: unknown, authorized: unknown): unknown {
  if (!shape || typeof shape !== 'object') return authorized;
  if (Array.isArray(shape)) {
    if (!Array.isArray(authorized) || authorized.length !== shape.length) return undefined;
    return shape.map((item, index) => authorizedTraceShape(item, authorized[index]));
  }
  if (!authorized || typeof authorized !== 'object' || Array.isArray(authorized)) return undefined;
  const record = authorized as Record<string, unknown>;
  // Retain a contextual sensitivity declaration when comparing a narrower shape.
  // Otherwise a value masked in the authorized body could reappear in the trace.
  if (record.sensitive === true && !Object.hasOwn(shape, 'sensitive')) return undefined;
  return Object.fromEntries(
    Object.entries(shape)
      .filter(([key]) => Object.hasOwn(record, key))
      .map(([key, value]) => [key, authorizedTraceShape(value, record[key])]),
  );
}

/** Keep payloads out of HTTP headers. Return only bounded diagnostics alongside
 * the existing resource envelope, without changing its business data. */
export function uiSurfaceResponseEnvelope<T extends object>(
  locals: Record<string, unknown>,
  envelope: T,
): T & { [UI_SURFACE_UPSTREAM_TRACE]?: UiSurfaceUpstreamExchange[] } {
  const captured = locals[UI_SURFACE_UPSTREAM_TRACE] as UiSurfaceUpstreamExchange[] | undefined;
  if (!captured?.length) return envelope;
  try {
    const bodyBudget = new DiagnosticBudget(DIAGNOSTIC_LIMITS.requestBytes);
    const diagnosticBudget = new DiagnosticBudget(DIAGNOSTIC_LIMITS.requestBytes);
    const boundedBody = (body: unknown): unknown => {
      if (body === undefined) return undefined;
      if (bodyBudget.capture(body, 1)) return body;
      const marker = '[Body omitted: trace limit exceeded]';
      return bodyBudget.capture(marker, 1) ? marker : undefined;
    };
    const exchanges = captured.map((exchange) => {
      const { requestBody, responseBody, diagnostics, ...facts } = exchange;
      const authorizedBody =
        responseBody !== undefined &&
        isDeepStrictEqual(
          responseBody,
          sanitizeApiTrafficBody(authorizedTraceShape(responseBody, envelope)),
        )
          ? responseBody
          : undefined;
      // Bound the complete diagnostic projection, including names and array overhead.
      // A diagnostic failure cannot consume the existing business-body budget.
      let boundedDiagnostics: ApiRequestDiagnostics | undefined;
      if (diagnostics && diagnosticBudget.remaining > 0) {
        try {
          const projected = captureApiTrafficDiagnostics(
            diagnostics,
            Math.max(0, diagnosticBudget.remaining - 1),
          );
          if (projected && diagnosticBudget.take(diagnosticJsonBytes(projected) + 1))
            boundedDiagnostics = projected;
        } catch {
          // Optional diagnostics must not remove previously captured body data.
        }
      }
      // Preserve every exchange's status/path even if the body budget is spent.
      return {
        ...facts,
        ...(boundedDiagnostics ? { diagnostics: boundedDiagnostics } : {}),
        ...(requestBody === undefined ? {} : { requestBody: boundedBody(requestBody) }),
        ...(authorizedBody === undefined ? {} : { responseBody: boundedBody(authorizedBody) }),
      };
    });
    return { ...envelope, [UI_SURFACE_UPSTREAM_TRACE]: exchanges };
  } catch {
    // Diagnostics are optional and must never alter the resource outcome.
    return envelope;
  }
}

async function tracedResourceFetch(
  url: string,
  request: RequestInit & { jsonBody?: unknown },
  observe?: UiSurfaceUpstreamObserver,
  platformId?: string,
): Promise<JsonResourceResponse> {
  const { jsonBody, ...init } = request;
  const started = Date.now();
  let status = 0;
  let statusText = '';
  let requestId: string | undefined;
  let transportFailureKind: UiTransportFailureKind | undefined;
  const responseHeaders: Record<string, string> = {};
  let exchange: UiSurfaceUpstreamExchange | undefined;
  let capturedDiagnostics: ApiRequestDiagnostics | undefined;
  let capturedBody: unknown;
  try {
    const headers = new Headers(init.headers);
    if (platformId) headers.set('x-manatos-platform-id', platformId);
    if (observe?.diagnosticsAllowed)
      headers.set(
        MANATOS_API_DIAGNOSTICS_HEADER,
        apiDiagnosticsModeHeaderValue(DEFAULT_API_DIAGNOSTICS_MODE),
      );
    const upstream = await fetchUiHostTransport('host-resource', url, {
      ...init,
      headers,
      ...(jsonBody === undefined ? {} : { body: JSON.stringify(jsonBody) }),
    });
    const { response } = upstream;
    requestId = upstream.requestId;
    status = response.status;
    statusText = response.statusText;
    for (const name of [
      'content-type',
      'content-length',
      'x-request-id',
      'x-manatos-transaction-id',
      MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER,
    ]) {
      const value = response.headers.get(name);
      if (value) responseHeaders[name] = value.slice(0, 256);
    }
    const readBody = () =>
      upstream
        .read((value) => value.json())
        .catch((error: unknown) => {
          if (error instanceof UiTransportFailure) {
            transportFailureKind = error.diagnostic.kind;
            statusText = error.message;
            if (exchange) {
              exchange.transportFailureKind = transportFailureKind;
              exchange.statusText = statusText;
              exchange.durationMs = error.diagnostic.durationMs;
            }
            // If HTTP already rejected the request, preserve that status.
            if (response.ok) throw resourceApiUnavailable();
          }
          throw error;
        });
    let parsed: Promise<unknown> | undefined;
    const readJson = (): Promise<unknown> =>
      (parsed ??= readBody().then((payload: unknown) => {
        const envelope = isApiDiagnosticsResponseEnvelope(
          payload,
          response.headers.get(MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER),
        )
          ? payload
          : null;
        const body = envelope ? envelope.response : payload;
        if (!observe) return body;
        try {
          if (envelope && observe.diagnosticsAllowed) {
            capturedDiagnostics = captureApiTrafficDiagnostics(envelope.$manatosDiagnostics);
            if (exchange && capturedDiagnostics) exchange.diagnostics = capturedDiagnostics;
          }
          capturedBody = sanitizeApiTrafficBody(body);
          if (exchange) exchange.responseBody = capturedBody;
        } catch {
          // A diagnostic observer must not interfere with the JSON consumer.
        }
        return body;
      }));
    // Some resource consumers reject a non-OK response without reading its body.
    // Capture authorized diagnostics from those errors as well, without a second parse.
    if (observe?.diagnosticsAllowed && !response.ok) await readJson().catch(() => undefined);
    return { ok: response.ok, status: response.status, json: readJson };
  } catch (error) {
    if (error instanceof UiTransportFailure) {
      statusText = error.message;
      requestId = error.diagnostic.requestId;
      transportFailureKind = error.diagnostic.kind;
      throw resourceApiUnavailable();
    }
    throw error;
  } finally {
    if (observe) {
      try {
        const outgoing = new Headers(init.headers);
        const requestHeaders: Record<string, string> = {};
        for (const name of [
          'accept',
          'content-type',
          'x-client-name',
          'x-manatos-transaction-id',
        ]) {
          const value = outgoing.get(name);
          if (value) requestHeaders[name] = value.slice(0, 256);
        }
        if (requestId) requestHeaders['x-request-id'] = requestId;
        if (platformId) requestHeaders['x-manatos-platform-id'] = platformId;
        if (outgoing.has('authorization')) requestHeaders.authorization = '[REDACTED]';
        if (outgoing.has('x-internal-api-key')) requestHeaders['x-internal-api-key'] = '[REDACTED]';
        exchange = {
          method: init.method ?? 'GET',
          path: sanitizedTrafficPath(url),
          status,
          statusText,
          ...(transportFailureKind ? { transportFailureKind } : {}),
          durationMs: Math.max(0, Date.now() - started),
          requestHeaders,
          responseHeaders,
          ...(capturedDiagnostics ? { diagnostics: capturedDiagnostics } : {}),
          ...(capturedBody === undefined ? {} : { responseBody: capturedBody }),
          ...(jsonBody === undefined ? {} : { requestBody: sanitizeApiTrafficBody(jsonBody) }),
        };
        observe(exchange);
      } catch {
        // Observability must not alter a resource request's outcome.
      }
    }
  }
}

/** Existing optional JSON decoding must not swallow a successful HTTP response's transport failure. */
async function resourceJsonOrNull(response: JsonResourceResponse): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof UiSysBOResourceFailure) throw error;
    return null;
  }
}

/** Authenticated UI server -> API SysBO list. The caller holds the bearer token server-side. */
export async function requestAuthenticatedSysBOList(
  apiBaseUrl: string,
  accessToken: string,
  entityKey: string,
  raw: Readonly<Record<string, unknown>>,
  observe?: UiSurfaceUpstreamObserver,
  platformId?: string,
): Promise<{
  items: Record<string, unknown>[];
  paging: { total: number; page: number; pageSize: number; totalPages: number };
  pageSizeOptions: number[];
  references: Record<string, Record<string, unknown>[]>;
  imageVariants: Record<string, unknown>;
}> {
  const runtime = resourceRuntimeCatalogue(platformId);
  if (resourceEntityMetadata(entityKey, platformId, runtime) === null)
    throw new UiSysBOResourceFailure(400, 'Unknown entity.');
  const path = apiPathFor(entityKey); // strict allowlist, never use untrusted URL segments
  const defaults = [2, 5, 10, 20, 50, 100];
  let pageSizeOptions = defaults;
  try {
    const response = await tracedResourceFetch(
      `${apiBaseUrl}/api/v1/public/ui-bootstrap`,
      {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(5000),
      },
      observe,
      platformId,
    );
    if (response.ok) {
      const body = (await response.json()) as { data?: { ui?: { pageSizeOptions?: unknown } } };
      const supplied = body.data?.ui?.pageSizeOptions;
      if (Array.isArray(supplied)) {
        const allowed = [...new Set(supplied)]
          .filter(
            (n): n is number =>
              typeof n === 'number' && Number.isSafeInteger(n) && n >= 1 && n <= 100,
          )
          .sort((a, b) => a - b);
        if (allowed.length) pageSizeOptions = allowed;
      }
    }
  } catch {
    /* API bootstrap unavailable; use canonical defaults. */
  }
  const page = boundedInteger(raw.page, 1, 1000000, 1);
  const requested = boundedInteger(raw.pageSize, 1, 100, 10);
  const pageSize = pageSizeOptions.includes(requested) ? requested : pageSizeOptions[0]!;
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
    includeReferences: 'true',
    variant: 'thumbnail',
  });
  const metadata = resourceEntityMetadata(entityKey, platformId, runtime)!;
  const allowed = metadata.fieldDefinition;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'string') continue;
    if (
      key.startsWith('filter.') &&
      allowed[key.slice(7)] &&
      !allowed[key.slice(7)]?.sensitive &&
      value.length <= 200
    )
      params.set(key, value);
  }
  if (typeof raw.sort === 'string' && allowed[raw.sort] && !allowed[raw.sort]?.sensitive) {
    params.set('sort', raw.sort);
    if (raw.direction === 'desc') params.set('direction', 'desc');
  }
  if (raw.listExceptions !== undefined) {
    if (typeof raw.listExceptions !== 'string')
      throw new UiSysBOResourceFailure(400, 'Invalid list exception expression.');
    params.set('listExceptions', raw.listExceptions);
  }
  const target = `${apiBaseUrl}/api/v1/${path}?${params.toString()}`;
  let response: JsonResourceResponse;
  try {
    response = await tracedResourceFetch(
      target,
      {
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${accessToken}`,
          'x-client-name': 'ManatOS UI Surface',
        },
        signal: AbortSignal.timeout(15000),
      },
      observe,
      platformId,
    );
  } catch (error) {
    rethrowResourceTransport(error, 'API unavailable.');
  }
  let envelope: unknown;
  try {
    envelope = await response.json();
  } catch (error) {
    if (error instanceof UiSysBOResourceFailure) throw error;
    throw new UiSysBOResourceFailure(response.ok ? 502 : response.status, 'Invalid API response.');
  }
  if (!response.ok)
    throw new UiSysBOResourceFailure(response.status, 'Unable to retrieve entity records.');
  const data = (envelope as { data?: unknown })?.data;
  if (!data || typeof data !== 'object' || !Array.isArray((data as { items?: unknown }).items))
    throw new UiSysBOResourceFailure(502, 'Invalid entity list payload.');
  const result = data as {
    items: Record<string, unknown>[];
    paging: { total: number; page: number; pageSize: number; totalPages: number };
  };
  if (
    !result.paging ||
    !Number.isFinite(result.paging.total) ||
    !Number.isFinite(result.paging.totalPages)
  )
    throw new UiSysBOResourceFailure(502, 'Invalid paging metadata.');
  const rawReferences = (data as { references?: unknown }).references;
  const references: Record<string, Record<string, unknown>[]> = Object.create(null);
  if (rawReferences && typeof rawReferences === 'object' && !Array.isArray(rawReferences)) {
    for (const [key, value] of Object.entries(rawReferences)) {
      if (resourceEntityMetadata(key, platformId, runtime) === null || !Array.isArray(value))
        continue;
      references[key] = value.filter(
        (row): row is Record<string, unknown> =>
          Boolean(row) && typeof row === 'object' && !Array.isArray(row),
      );
    }
  }
  const imageVariants = resourceImageVariants(
    (data as { imageVariants?: unknown }).imageVariants,
    platformId,
    runtime,
  );
  return { ...result, pageSizeOptions, references, imageVariants };
}
/** Canonical authenticated provider catalogue for server-side credential tests and help. */
export async function fetchAuthenticatedProviderDefinitions(
  apiBaseUrl: string,
  accessToken: string,
  observe?: UiSurfaceUpstreamObserver,
  platformId?: string,
): Promise<{
  providers: Array<{
    provider: string;
    scope: string[];
    tenant?: string;
    generalHelp: unknown;
    secretsHelp: unknown;
  }>;
}> {
  const response = await tracedResourceFetch(
    `${apiBaseUrl}/api/v1/SysExtAuthProviders/definitions`,
    {
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${accessToken}`,
        'x-client-name': 'ManatOS UI Surface',
      },
      signal: AbortSignal.timeout(15000),
    },
    observe,
    platformId,
  );
  const envelope = (await resourceJsonOrNull(response)) as {
    success?: unknown;
    data?: { providers?: unknown };
    error?: { code?: unknown };
  } | null;
  if (!response.ok)
    throw new UiSysBOResourceFailure(
      response.status,
      'Provider help unavailable.',
      typeof envelope?.error?.code === 'string' ? envelope.error.code : 'AUTH_FAILED',
    );
  const providers = envelope?.data?.providers;
  if (
    envelope?.success !== true ||
    !Array.isArray(providers) ||
    providers.length > 64 ||
    !providers.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        !Array.isArray(item) &&
        typeof item.provider === 'string' &&
        Array.isArray(item.scope) &&
        item.scope.every((scope: unknown) => typeof scope === 'string') &&
        (item.tenant === undefined || typeof item.tenant === 'string'),
    )
  )
    throw new UiSysBOResourceFailure(502, 'Invalid provider help catalogue.');
  return {
    providers: providers.map((item) => ({
      provider: item.provider as string,
      scope: item.scope as string[],
      ...(item.tenant === undefined ? {} : { tenant: item.tenant as string }),
      generalHelp: item.generalHelp,
      secretsHelp: item.secretsHelp,
    })),
  };
}

/** Authenticated help projection: preserve the existing public field allowlist. */
export async function requestAuthenticatedProviderDefinitions(
  apiBaseUrl: string,
  accessToken: string,
  observe?: UiSurfaceUpstreamObserver,
  platformId?: string,
): Promise<{ providers: Readonly<Record<string, unknown>>[] }> {
  const { providers } = await fetchAuthenticatedProviderDefinitions(
    apiBaseUrl,
    accessToken,
    observe,
    platformId,
  );
  return {
    providers: providers.map(({ provider, generalHelp, secretsHelp }) => ({
      provider,
      generalHelp,
      secretsHelp,
    })),
  };
}

export class UiSysBOResourceFailure extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly execution?: 'rejected-before-dispatch' | 'rejected' | 'unknown',
    readonly deletionConfirmation?: RecordSavingDeletionConfirmation,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'UiSysBOResourceFailure';
  }
}

/** Use the verified UI session and a fixed upstream route for private-to-shared actions. */
export async function requestAuthenticatedSharedFavoredLists(
  apiBaseUrl: string,
  workflows: AuthWorkflows,
  request: Readonly<{
    cookie: string | null;
    originAllowed: boolean;
    csrf: string;
    expectedUserId: string | undefined;
    platformId: string | undefined;
    body: unknown;
  }>,
  observe?: UiSurfaceUpstreamObserver,
): Promise<unknown> {
  const reject = (status: number, code: string, message: string) =>
    new UiSysBOResourceFailure(status, message, code, 'rejected-before-dispatch');
  if (!request.originAllowed)
    throw reject(403, 'ORIGIN_REQUIRED', 'Request origin is not allowed.');
  const cookie = request.cookie;
  const initial = cookie && workflows.sessions.read(cookie);
  if (!cookie || !initial) throw reject(401, 'SESSION_EXPIRED', 'Please sign in again.');
  const actual = Buffer.from(request.csrf);
  const expected = Buffer.from(initial.csrfToken);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    throw reject(403, 'CSRF_INVALID', 'Your session has changed. Please retry.');
  const restored = await workflows.restore(cookie, true);
  const session = workflows.sessions.read(cookie);
  if (restored.status !== 'authenticated' || !session?.apiAccessToken || session.id !== initial.id)
    throw reject(401, 'SESSION_EXPIRED', 'Please sign in again.');
  if (!request.expectedUserId || request.expectedUserId !== session.userId)
    throw reject(403, 'ENTRY_OWNER_CHANGED', 'The authenticated account changed.');
  if (observe) observe.diagnosticsAllowed = restored.user.role === 'Admin';
  const response = await tracedResourceFetch(
    apiBaseUrl + FAVORED_LIST_BOOKMARKS_PATH,
    {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        authorization: `Bearer ${session.apiAccessToken}`,
        'x-client-name': 'ManatOS UI Surface',
      },
      jsonBody: request.body,
      signal: AbortSignal.timeout(15000),
    },
    observe,
    request.platformId,
  ).catch((error: unknown) => rethrowResourceTransport(error, 'Shared Favored Lists unavailable.'));
  const envelope = (await resourceJsonOrNull(response)) as {
    success?: boolean;
    data?: unknown;
    error?: { code?: string; message?: string };
  } | null;
  if (!response.ok || envelope?.success !== true || envelope.data === undefined)
    throw new UiSysBOResourceFailure(
      response.ok ? 502 : response.status,
      envelope?.error?.message ?? 'Shared Favored Lists unavailable.',
      envelope?.error?.code,
    );
  return envelope.data;
}
/** Picture routes may fail at either the session preflight or resource read.
 * Preserve authoritative HTTP failures; unknown exceptions expose no details. */
export function uiPictureResourceFailure(error: unknown): {
  status: number;
  code: string;
  message: string;
  retryAfterSeconds?: number;
} {
  if (error instanceof AuthApiFailure)
    return {
      status: error.status,
      code: error.code,
      message: error.userMessage,
      retryAfterSeconds: error.retryAfterSeconds,
    };
  if (error instanceof UiSysBOResourceFailure)
    return {
      status: error.status,
      code: error.code === 'API_UNAVAILABLE' ? error.code : 'RESOURCE_UNAVAILABLE',
      message: error.message,
      retryAfterSeconds: error.retryAfterSeconds,
    };
  return { status: 503, code: 'RESOURCE_UNAVAILABLE', message: 'Picture resource unavailable.' };
}
/** Transport loss never proves that a dispatched mutation was rejected. */
function resourceApiUnavailable(
  message = 'API unavailable.',
  execution: UiSysBOResourceFailure['execution'] = 'unknown',
): UiSysBOResourceFailure {
  return new UiSysBOResourceFailure(503, message, 'API_UNAVAILABLE', execution);
}
function rethrowResourceTransport(
  error: unknown,
  message: string,
  execution?: UiSysBOResourceFailure['execution'],
): never {
  if (
    error instanceof UiTransportFailure ||
    (error instanceof UiSysBOResourceFailure && error.code === 'API_UNAVAILABLE')
  )
    throw resourceApiUnavailable(message, execution);
  throw error;
}
function boundedInteger(raw: unknown, minimum: number, maximum: number, fallback: number): number {
  const number = Number(raw);
  return Number.isSafeInteger(number) && number >= minimum && number <= maximum ? number : fallback;
}

/** EJS0-compatible read-only reference candidate catalogue. No selector or mutation authority.
 * Failed catalogues never block reading an already-authorized Entry record.
 */
async function entryReferenceCatalogues(
  apiBaseUrl: string,
  accessToken: string,
  sourceEntity: string,
  sourceId: string,
  record: Readonly<Record<string, unknown>>,
  observe?: UiSurfaceUpstreamObserver,
  platformId?: string,
  runtime?: UiRuntimeCatalogue | null,
): Promise<{
  rows: Record<string, Record<string, unknown>[]>;
  statuses: Record<string, 'unavailable' | 'unauthorized' | 'partial'>;
}> {
  if (runtime === undefined) runtime = resourceRuntimeCatalogue(platformId);
  const entity = resourceEntityMetadata(sourceEntity, platformId, runtime);
  const result: Record<string, Record<string, unknown>[]> = Object.create(null);
  const statuses: Record<string, 'unavailable' | 'unauthorized' | 'partial'> = Object.create(null);
  if (!entity) return { rows: result, statuses };
  // The BFF is only a display-candidate filter. API reference-choice remains
  // authoritative. Use the same effective platform metadata constructor.
  const requests = new Map<string, Promise<Record<string, unknown>[]>>();
  const catalogue = (key: string): Promise<Record<string, unknown>[]> => {
    const existing = requests.get(key);
    if (existing) return existing;
    const job = (async () => {
      try {
        const path = apiPathFor(key);
        const scope = uiReferencePlatformExceptions(key, runtime ?? undefined);
        const query = new URLSearchParams({ pageSize: '500', sort: 'createdAt', direction: 'asc' });
        if (scope) query.set('listExceptions', scope.source);
        const response = await tracedResourceFetch(
          `${apiBaseUrl}/api/v1/${path}?${query}`,
          {
            headers: {
              accept: 'application/json',
              authorization: `Bearer ${accessToken}`,
              'x-client-name': 'ManatOS UI Surface',
            },
            signal: AbortSignal.timeout(15000),
          },
          observe,
          platformId,
        );
        if (!response.ok) {
          statuses[key] =
            response.status === 401 || response.status === 403 ? 'unauthorized' : 'unavailable';
          return [];
        }
        const body: unknown = await response.json();
        const data = (body as { data?: { items?: unknown; paging?: { total?: unknown } } })?.data;
        const items = data?.items;
        if (!Array.isArray(items)) {
          statuses[key] = 'unavailable';
          return [];
        }
        if (typeof data?.paging?.total === 'number' && data.paging.total > items.length)
          statuses[key] = 'partial';
        return items.filter(
          (item): item is Record<string, unknown> =>
            !!item &&
            typeof item === 'object' &&
            !Array.isArray(item) &&
            uiReferencePlatformMatches(key, item, runtime ?? undefined),
        );
      } catch {
        statuses[key] = 'unavailable';
        return [];
      }
    })();
    requests.set(key, job);
    return job;
  };
  for (const [fieldKey, field] of Object.entries(entity.fieldDefinition)) {
    if (field.sensitive || field.type !== 'reference') continue;
    const direct = relationshipForField(entity, fieldKey);
    const targetKey =
      direct?.relationship.references.objectKey ?? field.inverseRelationship?.objectKey;
    if (!targetKey || resourceEntityMetadata(targetKey, platformId, runtime) === null) continue;
    const target = resourceEntityMetadata(targetKey, platformId, runtime)!;
    const rules = referenceSelectionRules(entity, fieldKey, target, record, runtime ?? undefined);
    const rows = await catalogue(targetKey);
    const accepted: Record<string, unknown>[] = [];
    for (const row of rows) {
      const id = String(row.id ?? '');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) continue;
      try {
        if (
          rules.predicates.some(
            (expression) =>
              evaluateExpression(
                expression,
                row,
                row,
                {
                  source: 'reference-selection',
                  sourcePath: `${sourceEntity}.${fieldKey}`,
                  purpose: 'filter reference candidates',
                },
                { environment: recordEvalEnvironment },
              ) !== true,
          )
        )
          continue;
      } catch {
        continue;
      }
      const disabledReason = rules.disabledReason(row, sourceId);
      accepted.push({
        ...(await projectReferenceEntry(
          targetKey,
          row,
          platformId,
          runtime,
          entryPolicyReferenceProjectionField(platformId, sourceEntity, fieldKey),
        )),
        __referenceFieldAvailability: { [fieldKey]: disabledReason === undefined },
        ...(disabledReason
          ? {
              __referenceFieldDisabledReason: {
                [fieldKey]: disabledReason,
              },
            }
          : {}),
      });
    }
    // The selected Entry may be outside the catalogue page. Resolve it through
    // the same authenticated API boundary without exposing arbitrary target IDs.
    const selectedId = record[fieldKey];
    if (
      typeof selectedId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(selectedId) &&
      !accepted.some((row) => String(row.id).toLowerCase() === selectedId.toLowerCase())
    ) {
      try {
        const selectedResponse = await tracedResourceFetch(
          `${apiBaseUrl}/api/v1/${apiPathFor(targetKey)}/${encodeURIComponent(selectedId)}`,
          {
            headers: {
              accept: 'application/json',
              authorization: `Bearer ${accessToken}`,
              'x-client-name': 'ManatOS UI Surface',
            },
            signal: AbortSignal.timeout(15000),
          },
          observe,
          platformId,
        );
        if (selectedResponse.ok) {
          const selectedBody: unknown = await selectedResponse.json();
          const selectedRecord = (selectedBody as { data?: unknown })?.data;
          if (
            selectedRecord &&
            typeof selectedRecord === 'object' &&
            !Array.isArray(selectedRecord)
          )
            accepted.unshift({
              ...(await projectReferenceEntry(
                targetKey,
                selectedRecord as Record<string, unknown>,
                platformId,
                runtime,
                entryPolicyReferenceProjectionField(platformId, sourceEntity, fieldKey),
              )),
              // Display an already selected record, but never grant selection
              // merely because direct-read access to that record succeeded.
              __referenceFieldAvailability: { [fieldKey]: false },
            });
        }
      } catch {
        /* A denied or unavailable related record remains unknown. */
      }
    }
    // Several source fields may reference the same entity but have different
    // selection policies. Merge by record ID without losing field provenance.
    const indexed = new Map(
      (result[targetKey] ?? []).map((row) => [String(row.id).toLowerCase(), row]),
    );
    for (const row of accepted) {
      const id = String(row.id).toLowerCase();
      const previous = indexed.get(id);
      const earlier = previous?.__referenceFieldAvailability;
      const previousReasons = previous?.__referenceFieldDisabledReason;
      const incomingReasons = row.__referenceFieldDisabledReason;
      indexed.set(id, {
        ...previous,
        ...row,
        __referenceFieldAvailability: {
          ...(earlier && typeof earlier === 'object' && !Array.isArray(earlier) ? earlier : {}),
          [fieldKey]: (row.__referenceFieldAvailability as Record<string, boolean>)[fieldKey],
        },
        __referenceFieldDisabledReason: {
          ...(previousReasons &&
          typeof previousReasons === 'object' &&
          !Array.isArray(previousReasons)
            ? previousReasons
            : {}),
          ...(incomingReasons &&
          typeof incomingReasons === 'object' &&
          !Array.isArray(incomingReasons)
            ? incomingReasons
            : {}),
        },
      });
    }
    result[targetKey] = [...indexed.values()];
  }
  return { rows: result, statuses };
}

/** The API alone verifies candidate eligibility, including full-set uniqueness.
 * The 500-row reference catalogue is presentation-only and may be incomplete. */
export async function requestAuthenticatedSysBOReferenceChoice(
  apiBaseUrl: string,
  accessToken: string,
  input: unknown,
  observe?: UiSurfaceUpstreamObserver,
  platformId?: string,
): Promise<Record<string, unknown>> {
  const runtime = resourceRuntimeCatalogue(platformId);
  const args = input as Record<string, unknown> | null;
  const sourceEntity = args?.sourceEntity;
  const sourceId = args?.sourceId;
  const field = args?.field;
  const candidateId = args?.candidateId;
  const sourceDraft = args?.sourceDraft;
  const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (
    !args ||
    typeof sourceEntity !== 'string' ||
    resourceEntityMetadata(sourceEntity, platformId, runtime) === null ||
    typeof sourceId !== 'string' ||
    (sourceId !== 'new' && !guid.test(sourceId)) ||
    typeof field !== 'string' ||
    typeof candidateId !== 'string' ||
    !guid.test(candidateId) ||
    (sourceDraft !== undefined &&
      (!sourceDraft || typeof sourceDraft !== 'object' || Array.isArray(sourceDraft)))
  )
    throw new UiSysBOResourceFailure(400, 'Invalid reference selection request.');
  const response = await tracedResourceFetch(
    `${apiBaseUrl}/api/v1/${apiPathFor(sourceEntity)}/$reference-choice`,
    {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        authorization: `Bearer ${accessToken}`,
        'x-client-name': 'ManatOS UI Surface',
      },
      jsonBody: {
        sourceId,
        field,
        candidateId,
        ...(sourceDraft ? { sourceDraft } : {}),
      },
      signal: AbortSignal.timeout(15000),
    },
    observe,
    platformId,
  ).catch((error: unknown) =>
    rethrowResourceTransport(error, 'Reference verification unavailable.'),
  );
  if (!response.ok) throw new UiSysBOResourceFailure(response.status, 'Reference is not eligible.');
  const envelope: unknown = await resourceJsonOrNull(response);
  const raw = (envelope as { data?: unknown } | null)?.data;
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    String((raw as Record<string, unknown>).id ?? '').toLowerCase() !== candidateId.toLowerCase() ||
    (
      (raw as Record<string, unknown>).__referenceFieldAvailability as
        Record<string, unknown> | undefined
    )?.[field] !== true
  )
    throw new UiSysBOResourceFailure(502, 'Invalid reference verification response.');
  const source = resourceEntityMetadata(sourceEntity, platformId, runtime)!;
  const targetKey =
    relationshipForField(source, field)?.relationship.references.objectKey ??
    source.fieldDefinition[field]?.inverseRelationship?.objectKey;
  if (!targetKey || resourceEntityMetadata(targetKey, platformId, runtime) === null)
    throw new UiSysBOResourceFailure(400, 'Unknown reference target.');
  if (!uiReferencePlatformMatches(targetKey, raw as Record<string, unknown>, runtime ?? undefined))
    throw new UiSysBOResourceFailure(403, 'Reference is outside the selected platform.');
  return {
    ...(await projectReferenceEntry(
      targetKey,
      raw as Record<string, unknown>,
      platformId,
      runtime,
      entryPolicyReferenceProjectionField(platformId, sourceEntity, field),
    )),
    __referenceFieldAvailability: { [field]: true },
  };
}

/** Forward only canonical capability-backed calls; API authorizes every traversed record. */
export async function requestAuthenticatedExpressionFunction(
  apiBaseUrl: string,
  accessToken: string,
  raw: unknown,
  observe?: UiSurfaceUpstreamObserver,
  platformId?: string,
): Promise<{ value: unknown }> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new UiSysBOResourceFailure(400, 'Invalid expression function request.');
  const { functionName, args } = raw as { functionName?: unknown; args?: unknown };
  const definition =
    typeof functionName === 'string' && Object.hasOwn(expressionFunctions, functionName)
      ? expressionFunctions[functionName]
      : undefined;
  if (
    definition?.capability !== 'entityResolver' ||
    !definition.evaluateAsync ||
    !Array.isArray(args) ||
    args.length < definition.signature.minArguments ||
    (definition.signature.maxArguments !== null && args.length > definition.signature.maxArguments)
  )
    throw new UiSysBOResourceFailure(400, 'Unsupported expression function.');
  let response: JsonResourceResponse;
  try {
    response = await tracedResourceFetch(
      `${apiBaseUrl}/api/v1/expressions/evaluate-function`,
      {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${accessToken}`,
          'x-client-name': 'ManatOS UI Surface',
        },
        jsonBody: { functionName, args },
        signal: AbortSignal.timeout(15000),
      },
      observe,
      platformId,
    );
  } catch (error) {
    rethrowResourceTransport(error, 'Expression capability unavailable.');
  }
  const payload: unknown = await resourceJsonOrNull(response);
  if (!response.ok)
    throw new UiSysBOResourceFailure(response.status, 'Expression capability denied.');
  const data = (payload as { data?: { value?: unknown } } | null)?.data;
  if (!data || !Object.hasOwn(data, 'value'))
    throw new UiSysBOResourceFailure(502, 'Invalid expression capability response.');
  return { value: data.value };
}

/** Retrieve one authorized Organization through the existing UI host transport. */
export async function requestAuthenticatedOrganization(
  apiBaseUrl: string,
  accessToken: string,
  entityKey: string,
  recordId: string,
  tabId: string,
  viewKey: string,
  observe?: UiSurfaceUpstreamObserver,
  platformId?: string,
): Promise<OrgSnapshot> {
  const runtime = resourceRuntimeCatalogue(platformId);
  if (
    !resourceEntityMetadata(entityKey, platformId, runtime) ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(recordId) ||
    !/^[A-Za-z][A-Za-z0-9_-]*$/.test(tabId) ||
    !/^[A-Za-z][A-Za-z0-9_-]*$/.test(viewKey)
  )
    throw new UiSysBOResourceFailure(400, 'Invalid Organization request.');
  let response: JsonResourceResponse;
  try {
    response = await tracedResourceFetch(
      `${apiBaseUrl}/api/v1/${apiPathFor(entityKey)}/${encodeURIComponent(recordId)}/$organization/${encodeURIComponent(tabId)}?view=${encodeURIComponent(viewKey)}`,
      {
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${accessToken}`,
          'x-client-name': 'ManatOS UI Surface',
        },
        signal: AbortSignal.timeout(30000),
      },
      observe,
      platformId,
    );
  } catch (error) {
    rethrowResourceTransport(error, 'Organization unavailable.');
  }
  const envelope = await resourceJsonOrNull(response);
  if (!response.ok) throw new UiSysBOResourceFailure(response.status, 'Organization unavailable.');
  const data = (envelope as { data?: OrgSnapshot } | null)?.data;
  if (
    !data ||
    !Array.isArray(data.nodes) ||
    typeof data.rootKey !== 'string' ||
    typeof data.focusKey !== 'string' ||
    !data.references ||
    !data.imageVariants
  )
    throw new UiSysBOResourceFailure(502, 'Invalid Organization response.');
  return { ...data, imageVariants: resourceImageVariants(data.imageVariants, platformId, runtime) };
}

/** Refresh one complete authorized collection without reloading its parent. */
export async function requestAuthenticatedRelatedCollection(
  apiBaseUrl: string,
  accessToken: string,
  entityKey: string,
  recordId: string,
  collectionKey: string,
  observe?: UiSurfaceUpstreamObserver,
  platformId?: string,
): Promise<Record<string, unknown>> {
  const runtime = resourceRuntimeCatalogue(platformId);
  if (
    resourceEntityMetadata(entityKey, platformId, runtime) === null ||
    !/^[0-9a-f-]{36}$/i.test(recordId) ||
    !/^[A-Za-z][A-Za-z0-9_]*$/.test(collectionKey)
  )
    throw new UiSysBOResourceFailure(400, 'Invalid related collection request.');
  let response: JsonResourceResponse;
  try {
    response = await tracedResourceFetch(
      `${apiBaseUrl}/api/v1/${apiPathFor(entityKey)}/${encodeURIComponent(recordId)}/$related/${encodeURIComponent(
        collectionKey,
      )}`,
      {
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${accessToken}`,
          'x-client-name': 'ManatOS UI Surface',
        },
        signal: AbortSignal.timeout(15000),
      },
      observe,
      platformId,
    );
  } catch (error) {
    rethrowResourceTransport(error, 'Related collection unavailable.');
  }
  const envelope: unknown = await resourceJsonOrNull(response);
  if (!response.ok)
    throw new UiSysBOResourceFailure(response.status, 'Related collection unavailable.');
  const data = (envelope as { data?: unknown } | null)?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new UiSysBOResourceFailure(502, 'Invalid related collection payload.');
  return data as Record<string, unknown>;
}

/** Read a single authorized record via the same session-to-API trust boundary as List. */
/** Record-specific capabilities, shared by Loading and confirmed Saving. */
async function entryRecordCapabilities(
  apiBaseUrl: string,
  accessToken: string,
  path: string,
  recordId: string,
  observe?: UiSurfaceUpstreamObserver,
  platformId?: string,
): Promise<Record<string, boolean>> {
  // Collection-level `update` is deliberately false: visibility of Entry tabs
  // requires record-specific capabilities evaluated by the API.
  let permissions: Record<string, boolean> = {};
  try {
    const capabilityResponse = await tracedResourceFetch(
      `${apiBaseUrl}/api/v1/${path}/${encodeURIComponent(recordId)}/$capabilities`,
      {
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${accessToken}`,
          'x-client-name': 'ManatOS UI Surface',
        },
        signal: AbortSignal.timeout(15000),
      },
      observe,
      platformId,
    );
    if (capabilityResponse.status === 403 || capabilityResponse.status === 404)
      return { read: false };
    if (capabilityResponse.ok) {
      const parsed: unknown = await capabilityResponse.json();
      const raw = (parsed as { data?: { capabilities?: unknown } })?.data?.capabilities;
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        permissions = Object.fromEntries(
          Object.entries(raw).filter(
            (entry): entry is [string, boolean] => typeof entry[1] === 'boolean',
          ),
        );
      }
    }
  } catch {
    // Capability failure is fail-closed for privileged tab visibility;
    // the successfully authorized Entry record remains readable.
  }
  return permissions;
}

export async function requestAuthenticatedSysBOEntry(
  apiBaseUrl: string,
  accessToken: string,
  entityKey: string,
  recordId: string,
  observe?: UiSurfaceUpstreamObserver,
  includeRelated?: readonly string[] | 'all',
  platformId?: string,
): Promise<Record<string, unknown>> {
  const runtime = resourceRuntimeCatalogue(platformId);
  const metadata = resourceEntityMetadata(entityKey, platformId, runtime);
  if (!metadata) throw new UiSysBOResourceFailure(400, 'Unknown entity.');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(recordId))
    throw new UiSysBOResourceFailure(400, 'Invalid record identifier.');
  const includeOwned = Object.values(metadata.relationships ?? {}).some(
    (relationship) => relationship.policies?.ownedRecord === true,
  );
  const path = apiPathFor(entityKey);
  let response: JsonResourceResponse;
  try {
    response = await tracedResourceFetch(
      `${apiBaseUrl}/api/v1/${path}/${encodeURIComponent(recordId)}` +
        `?includeReferences=true&variant=thumbnail${
          includeRelated && (includeRelated === 'all' || includeRelated.length)
            ? '&includeRelated=' +
              encodeURIComponent(includeRelated === 'all' ? 'all' : includeRelated.join(','))
            : ''
        }${includeOwned ? '&includeOwned=true' : ''}`,
      {
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${accessToken}`,
          'x-client-name': 'ManatOS UI Surface',
        },
        signal: AbortSignal.timeout(15000),
      },
      observe,
      platformId,
    );
  } catch (error) {
    rethrowResourceTransport(error, 'API unavailable.');
  }
  let envelope: unknown;
  try {
    envelope = await response.json();
  } catch (error) {
    if (error instanceof UiSysBOResourceFailure) throw error;
    throw new UiSysBOResourceFailure(response.ok ? 502 : response.status, 'Invalid API response.');
  }
  if (!response.ok) throw new UiSysBOResourceFailure(response.status, 'Entry unavailable.');
  const data = (envelope as { data?: unknown })?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new UiSysBOResourceFailure(502, 'Invalid entry payload.');
  const permissions = await entryRecordCapabilities(
    apiBaseUrl,
    accessToken,
    path,
    recordId,
    observe,
    platformId,
  );
  if (permissions.read === false)
    throw new UiSysBOResourceFailure(403, 'Entry read permission denied.');
  const original = data as Record<string, unknown>;
  const existing =
    original.references &&
    typeof original.references === 'object' &&
    !Array.isArray(original.references)
      ? (original.references as Record<string, unknown>)
      : {};
  const catalogues = await entryReferenceCatalogues(
    apiBaseUrl,
    accessToken,
    entityKey,
    recordId,
    original,
    observe,
    platformId,
    runtime,
  );
  const references: Record<string, Record<string, unknown>[]> = Object.create(null);
  for (const [key, value] of Object.entries(existing))
    if (resourceEntityMetadata(key, platformId, runtime) !== null && Array.isArray(value))
      references[key] = value
        .filter(
          (row): row is Record<string, unknown> =>
            !!row && typeof row === 'object' && !Array.isArray(row),
        )
        .map((value) => {
          const row = { ...value };
          delete row.__referenceFieldAvailability;
          delete row.__referenceFieldDisabledReason;
          return row;
        });
  for (const [key, rows] of Object.entries(catalogues.rows)) {
    const indexed = new Map(
      (references[key] ?? []).map((row) => [String(row.id ?? '').toLowerCase(), row]),
    );
    for (const row of rows) {
      const id = String(row.id ?? '').toLowerCase();
      const prior = indexed.get(id);
      // The earlier API references are display-only. Preserve their additional
      // display fields, but prefer the freshly projected candidate's values and
      // availability over the earlier record snapshot.
      indexed.set(id, {
        ...prior,
        ...row,
      });
    }
    references[key] = [...indexed.values()];
  }
  return {
    ...original,
    references,
    __surfaceCapabilities: permissions,
    __referenceCatalogueStatus: catalogues.statuses,
  };
}

/** Project only the fields required by canonical entry representation metadata.
 * Never return an entire related Entry record to a List through #data.references.
 */
async function projectReferenceEntry(
  entityKey: string,
  record: Readonly<Record<string, unknown>>,
  platformId?: string,
  runtime?: UiRuntimeCatalogue | null,
  policyField?: string,
): Promise<Record<string, unknown>> {
  if (runtime === undefined) runtime = resourceRuntimeCatalogue(platformId);
  const entity = resourceEntityMetadata(entityKey, platformId, runtime);
  if (!entity || !runtime) throw new UiSysBOResourceFailure(400, 'Unknown related entity.');
  const projected = await uiEntryProjectRecord(entityKey, record, undefined, {
    runtime,
    inputFields: Object.keys(record),
  });
  const fieldDefinitions = entity.fieldDefinition as Readonly<
    Record<string, { sensitive?: boolean } | undefined>
  >;
  // The canonical name resolver falls back to the entity primary field when a
  // calculated entry name is empty. Include that non-sensitive source in the
  // authorized projection instead of leaking the GUID to every consumer.
  const required = new Set<string>([
    'id',
    'createdAt',
    'platformId',
    String(entity.primaryField ?? 'name'),
  ]);
  if (policyField) required.add(policyField);
  const addSource = (source: ManatOSEntryValueSourceMetadata | null | undefined): void => {
    if (!source) return;
    if ('field' in source && typeof source.field === 'string') {
      required.add(source.field);
      return;
    }
    if (!('expression' in source) || typeof source.expression !== 'string') return;
    // Identifiers are inspected only against canonical field names. The
    // evaluator remains authoritative for interpreting the expression.
    for (const field of Object.keys(fieldDefinitions)) {
      if (
        new RegExp(
          `(^|[^a-zA-Z0-9_$])${field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-zA-Z0-9_$])`,
        ).test(source.expression)
      )
        required.add(field);
    }
  };
  addSource(entryNameSource(entity as unknown as Parameters<typeof entryNameSource>[0]));
  addSource(entryTypeSource(entity as unknown as Parameters<typeof entryTypeSource>[0]));
  addSource(entity.entry?.description);
  addSource(entity.entry?.status);
  const photoField = entryPhotoField(entity as unknown as Parameters<typeof entryPhotoField>[0]);
  if (photoField) required.add(photoField);
  const result: Record<string, unknown> = Object.create(null);
  for (const field of required) {
    if (
      field !== 'id' &&
      (!Object.hasOwn(fieldDefinitions, field) || fieldDefinitions[field]?.sensitive)
    )
      continue;
    if (Object.hasOwn(projected, field)) result[field] = projected[field];
  }
  return result;
}

/** Resolve only explicitly requested canonical targets through the existing auth boundary. */
export async function requestAuthenticatedSysBOReferences(
  apiBaseUrl: string,
  accessToken: string,
  raw: unknown,
  observe?: UiSurfaceUpstreamObserver,
  platformId?: string,
): Promise<Record<string, Record<string, Record<string, unknown>>>> {
  const runtime = resourceRuntimeCatalogue(platformId);
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { targets?: unknown }).targets))
    throw new UiSysBOResourceFailure(400, 'Invalid related-record request.');
  const targets = (raw as { targets: unknown[] }).targets;
  if (targets.length > 24) throw new UiSysBOResourceFailure(400, 'Too many related entities.');
  const normalized = new Map<string, Set<string>>();
  for (const target of targets) {
    if (!target || typeof target !== 'object')
      throw new UiSysBOResourceFailure(400, 'Invalid reference target.');
    const key = (target as { entityKey?: unknown }).entityKey;
    const ids = (target as { ids?: unknown }).ids;
    if (
      typeof key !== 'string' ||
      resourceEntityMetadata(key, platformId, runtime) === null ||
      !Array.isArray(ids)
    )
      throw new UiSysBOResourceFailure(400, 'Unknown related entity.');
    const set = normalized.get(key) ?? new Set<string>();
    for (const id of ids) {
      if (
        typeof id !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
      )
        throw new UiSysBOResourceFailure(400, 'Invalid related record ID.');
      set.add(id.toLowerCase());
    }
    normalized.set(key, set);
  }
  const jobs = [...normalized].flatMap(([entityKey, ids]) =>
    [...ids].map((recordId) => ({ entityKey, recordId })),
  );
  if (jobs.length > 500) throw new UiSysBOResourceFailure(400, 'Too many related records.');
  const records: Record<string, Record<string, Record<string, unknown>>> = Object.create(null);
  for (const key of normalized.keys()) records[key] = Object.create(null);
  // Bounded concurrency avoids amplifying a single browser request into a burst.
  let index = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, jobs.length) }, async () => {
      while (index < jobs.length) {
        const job = jobs[index++]!;
        try {
          const row = await requestAuthenticatedSysBOEntry(
            apiBaseUrl,
            accessToken,
            job.entityKey,
            job.recordId,
            observe,
            undefined,
            platformId,
          );
          records[job.entityKey]![job.recordId] = await projectReferenceEntry(
            job.entityKey,
            row,
            platformId,
            runtime,
          );
        } catch (error) {
          // A missing or inaccessible related row must not disclose its existence.
          if (
            error instanceof UiSysBOResourceFailure &&
            (error.status === 403 || error.status === 404)
          )
            continue;
          throw error;
        }
      }
    }),
  );
  return records;
}

/** Rewrite trusted API image descriptors to the same-origin authenticated UI proxy.
 * Only canonical entity keys, GUIDs and picture fields may produce URLs.
 */
function resourceImageVariants(
  raw: unknown,
  platformId?: string,
  runtime?: UiRuntimeCatalogue | null,
): Record<string, unknown> {
  if (runtime === undefined) runtime = resourceRuntimeCatalogue(platformId);
  const result: Record<string, unknown> = Object.create(null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const [entityKey, rows] of Object.entries(raw)) {
    if (
      resourceEntityMetadata(entityKey, platformId, runtime) === null ||
      !rows ||
      typeof rows !== 'object' ||
      Array.isArray(rows)
    )
      continue;
    const metadata = resourceEntityMetadata(entityKey, platformId, runtime)!;
    const projectedRows: Record<string, unknown> = Object.create(null);
    for (const [id, fields] of Object.entries(rows)) {
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ||
        !fields ||
        typeof fields !== 'object' ||
        Array.isArray(fields)
      )
        continue;
      const projectedFields: Record<string, unknown> = Object.create(null);
      for (const [field, variants] of Object.entries(fields)) {
        if (
          metadata.fieldDefinition[field]?.type !== 'picture' ||
          !variants ||
          typeof variants !== 'object' ||
          Array.isArray(variants)
        )
          continue;
        const projectedVariants: Record<string, unknown> = Object.create(null);
        for (const [variant, descriptor] of Object.entries(variants)) {
          if (variant !== 'original' && variant !== 'thumbnail') continue;
          if (!descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor)) continue;
          const revision = (descriptor as Record<string, unknown>).revision;
          projectedVariants[variant] = {
            revision: revision ?? null,
            url: uiPlatformImageUrl(
              `/_manatos/auth/resources/picture/${encodeURIComponent(entityKey)}/${encodeURIComponent(id)}/${encodeURIComponent(field)}?variant=${variant}&revision=${encodeURIComponent(String(revision ?? ''))}`,
              platformId,
            ),
          };
        }
        if (Object.keys(projectedVariants).length) projectedFields[field] = projectedVariants;
      }
      if (Object.keys(projectedFields).length) projectedRows[id] = projectedFields;
    }
    if (Object.keys(projectedRows).length) result[entityKey] = projectedRows;
  }
  return result;
}

/** Accept the selection encoded by native image elements, with the same API authorization as headers. */
export function imageResourcePlatform(
  header: string | undefined,
  query: unknown,
): string | undefined {
  if (query === undefined) return header || undefined;
  if (typeof query !== 'string' || !query || (header && header !== query))
    throw new UiSysBOResourceFailure(400, 'Invalid image platform selection.');
  return query;
}

/** Authenticated binary picture proxy: metadata and GUID validated before issuing API GET. */
export async function requestAuthenticatedSysBOPicture(
  apiBaseUrl: string,
  accessToken: string,
  entityKey: string,
  recordId: string,
  fieldKey: string,
  variant: string,
  platformId?: string,
): Promise<{ bytes: Buffer; contentType: string; actualVariant: string }> {
  const runtime = resourceRuntimeCatalogue(platformId);
  if (resourceEntityMetadata(entityKey, platformId, runtime) === null)
    throw new UiSysBOResourceFailure(400, 'Unknown entity.');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(recordId))
    throw new UiSysBOResourceFailure(400, 'Invalid record identifier.');
  const metadata = resourceEntityMetadata(entityKey, platformId, runtime)!;
  if (
    metadata.fieldDefinition[fieldKey]?.type !== 'picture' ||
    metadata.fieldDefinition[fieldKey]?.sensitive
  )
    throw new UiSysBOResourceFailure(400, 'Unknown picture field.');
  if (variant !== 'original' && variant !== 'thumbnail')
    throw new UiSysBOResourceFailure(400, 'Invalid picture variant.');
  const target = `${apiBaseUrl}/api/v1/${apiPathFor(entityKey)}/${encodeURIComponent(recordId)}/$picture/${encodeURIComponent(fieldKey)}?variant=${variant}`;
  return requestAuthenticatedPictureBytes(target, accessToken, platformId);
}

/** Fetch one persisted picture-collection item through the authenticated BFF. */
export async function requestAuthenticatedSysBOPictureItem(
  apiBaseUrl: string,
  accessToken: string,
  entityKey: string,
  recordId: string,
  fieldKey: string,
  pictureId: string,
  platformId?: string,
): Promise<{ bytes: Buffer; contentType: string }> {
  const runtime = resourceRuntimeCatalogue(platformId);
  if (resourceEntityMetadata(entityKey, platformId, runtime) === null)
    throw new UiSysBOResourceFailure(400, 'Unknown entity.');
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuid.test(recordId) || !uuid.test(pictureId))
    throw new UiSysBOResourceFailure(400, 'Invalid picture identifier.');
  const entity = resourceEntityMetadata(entityKey, platformId, runtime)!;
  if (
    entity.fieldDefinition[fieldKey]?.type !== 'pictures' ||
    entity.fieldDefinition[fieldKey]?.sensitive
  )
    throw new UiSysBOResourceFailure(400, 'Unknown pictures field.');
  const target = `${apiBaseUrl}/api/v1/${apiPathFor(entityKey)}/${encodeURIComponent(recordId)}/$pictures/${encodeURIComponent(fieldKey)}/${encodeURIComponent(pictureId)}`;
  const { bytes, contentType } = await requestAuthenticatedPictureBytes(
    target,
    accessToken,
    platformId,
  );
  return { bytes, contentType };
}

/** Shared authenticated binary transport for single and collection pictures. */
async function requestAuthenticatedPictureBytes(
  target: string,
  accessToken: string,
  platformId?: string,
): Promise<{ bytes: Buffer; contentType: string; actualVariant: string }> {
  let upstream: UiTransportExchange;
  try {
    upstream = await fetchUiHostTransport('host-resource', target, {
      headers: {
        authorization: `Bearer ${accessToken}`,
        'x-client-name': 'ManatOS UI Surface',
        ...(platformId ? { 'x-manatos-platform-id': platformId } : {}),
      },
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    rethrowResourceTransport(error, 'Picture unavailable.');
  }
  const { response } = upstream;
  if (!response.ok)
    throw new UiSysBOResourceFailure(
      response.status,
      'Picture unavailable.',
      undefined,
      undefined,
      undefined,
      uiRetryAfterSeconds(response),
    );
  const contentType = response.headers.get('content-type') ?? '';
  if (!/^image\/(jpeg|png|webp|gif)(;|$)/i.test(contentType))
    throw new UiSysBOResourceFailure(502, 'Invalid picture content type.');
  const length = Number(response.headers.get('content-length') ?? 0);
  if (Number.isFinite(length) && length > 3_000_000)
    throw new UiSysBOResourceFailure(502, 'Picture exceeds supported limit.');
  const bytes = Buffer.from(
    await upstream
      .read((value) => value.arrayBuffer())
      .catch((error) => {
        if (!(error instanceof UiTransportFailure)) throw error;
        throw resourceApiUnavailable('Picture unavailable.');
      }),
  );
  if (bytes.length > 3_000_000)
    throw new UiSysBOResourceFailure(502, 'Picture exceeds supported limit.');
  return {
    bytes,
    contentType,
    actualVariant:
      response.headers.get('x-manatos-image-variant') === 'thumbnail' ? 'thumbnail' : 'original',
  };
}

/** Creation metadata is authorized by the API's collection policy. Do not infer grants from UI metadata. */
export async function requestAuthenticatedSysBOEntryDraft(
  apiBaseUrl: string,
  accessToken: string,
  entityKey: string,
  observe?: UiSurfaceUpstreamObserver,
  platformId?: string,
): Promise<Record<string, unknown>> {
  const runtime = resourceRuntimeCatalogue(platformId);
  const metadata = resourceEntityMetadata(entityKey, platformId, runtime);
  if (!metadata) throw new UiSysBOResourceFailure(400, 'Unknown entity.');
  const includeOwned = Object.values(metadata.relationships ?? {}).some(
    (relationship) => relationship.policies?.ownedRecord === true,
  );
  const path = apiPathFor(entityKey);
  let response: JsonResourceResponse;
  try {
    response = await tracedResourceFetch(
      `${apiBaseUrl}/api/v1/${path}/$capabilities`,
      {
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${accessToken}`,
          'x-client-name': 'ManatOS UI Surface',
        },
        signal: AbortSignal.timeout(15000),
      },
      observe,
      platformId,
    );
  } catch (error) {
    rethrowResourceTransport(error, 'API unavailable.');
  }
  if (!response.ok)
    throw new UiSysBOResourceFailure(response.status, 'Create permission unavailable.');
  const envelope: unknown = await resourceJsonOrNull(response);
  const raw = (envelope as { data?: { capabilities?: unknown } })?.data?.capabilities;
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    (raw as Record<string, unknown>).create !== true
  )
    throw new UiSysBOResourceFailure(403, 'Create permission denied.');
  // The API alone evaluates creation defaults, including context- and clock-based values.
  // This preview does not allocate a persistent ID or execute a Create transaction.
  let draftResponse: JsonResourceResponse;
  try {
    draftResponse = await tracedResourceFetch(
      `${apiBaseUrl}/api/v1/${path}/$draft${includeOwned ? '?includeOwned=true' : ''}`,
      {
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${accessToken}`,
          'x-client-name': 'ManatOS UI Surface',
        },
        signal: AbortSignal.timeout(15000),
      },
      observe,
      platformId,
    );
  } catch (error) {
    rethrowResourceTransport(error, 'Draft preparation unavailable.');
  }
  if (!draftResponse.ok)
    throw new UiSysBOResourceFailure(draftResponse.status, 'Draft preparation denied.');
  const prepared: unknown = await resourceJsonOrNull(draftResponse);
  const draft = (
    prepared as {
      data?: { record?: unknown; relatedCollections?: unknown; ownedRecords?: unknown };
    } | null
  )?.data;
  const candidate = draft?.record;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate))
    throw new UiSysBOResourceFailure(502, 'Invalid prepared draft.');
  // Dependent reference eligibility must observe the calculated draft, not
  // only its static defaults. Calculation errors invalidate draft preparation.
  if (!runtime) throw new UiSysBOResourceFailure(400, 'Unknown entity.');
  const record = {
    ...(await uiEntryProjectRecord(
      entityKey,
      candidate as Record<string, unknown>,
      {
        capabilities: ['entityResolver'],
        evaluateFunction: async (call) =>
          (
            await requestAuthenticatedExpressionFunction(
              apiBaseUrl,
              accessToken,
              call,
              observe,
              platformId,
            )
          ).value,
      },
      { mode: 'create', strict: true, runtime },
    )),
  };
  const catalogues = await entryReferenceCatalogues(
    apiBaseUrl,
    accessToken,
    entityKey,
    '',
    record,
    observe,
    platformId,
    runtime,
  );
  return {
    ...record,
    __preparedDraftProjection: true,
    ...(draft?.relatedCollections ? { relatedCollections: draft.relatedCollections } : {}),
    ...(draft?.ownedRecords ? { ownedRecords: draft.ownedRecords } : {}),
    references: catalogues.rows,
    __surfaceCapabilities: { create: true },
    __referenceCatalogueStatus: catalogues.statuses,
  };
}

/** The host forwards the canonical Save envelope intact. No client-owned transaction or
 * field filtering; the API independently admits and authorizes every intended value. */
/** Trusted host validates protected inputs before attaching internal API authority.
 * Collection keys and their target Entities are resolved from effective metadata. */
export interface ProtectedRecordSavingAuthority {
  readonly internalApiKey?: string;
  authorize(
    operation: string,
    recordId: string | null,
    input: Readonly<Record<string, unknown>>,
  ): Readonly<Record<string, unknown>>;
}

export function authorizeProtectedRecordSavingPayload(
  entityKey: string,
  payload: RecordSavingPayload,
  runtime: UiRuntimeCatalogue,
  authority?: ProtectedRecordSavingAuthority,
): { payload: RecordSavingPayload; internalApiKey?: string } {
  let protectedIntent = false;
  const authorize = (
    key: string,
    id: string | null,
    operations?: RecordSavingOperations,
  ): RecordSavingOperations | undefined => {
    if (!operations || !Object.keys(operations).length) return operations;
    if (!authority?.internalApiKey)
      throw new UiSysBOResourceFailure(403, 'Protected Record Saving is unavailable.');
    const metadata = runtime.entityMetadata(key) as SysBOMetadata<Record<string, unknown>> | null;
    try {
      assertRecordSavingOperations(metadata?.recordSavingOperations, operations);
      protectedIntent = true;
      return Object.fromEntries(
        Object.entries(operations).map(([operation, input]) => [
          operation,
          authority.authorize(operation, id, input),
        ]),
      );
    } catch {
      throw new UiSysBOResourceFailure(
        403,
        'Protected Record Saving proof is invalid or expired.',
        'SAVE_PROOF_EXPIRED',
        'rejected-before-dispatch',
      );
    }
  };
  const operations = authorize(entityKey, payload.recordId, payload.operations);
  const ui = runtime.entityUIMetadata(entityKey);
  const relatedCollections =
    payload.relatedCollections &&
    Object.fromEntries(
      Object.entries(payload.relatedCollections).map(([key, collection]) => [
        key,
        {
          rows: collection.rows.map((row) => {
            const intents = row[RECORD_SAVING_CHILD_OPERATIONS] as
              RecordSavingOperations | undefined;
            if (!intents || !Object.keys(intents).length) return row;
            const declarations = [
              ui?.record.relatedCollections?.[key],
              ...Object.values(ui?.uiViews ?? {}).map(
                (view) => view.record?.relatedCollections?.[key],
              ),
            ].filter((value) => !!value);
            const targets = new Set(
              declarations.map((value) => value.relatedEntityKey ?? value.entityKey),
            );
            if (targets.size !== 1)
              throw new UiSysBOResourceFailure(
                400,
                'Protected related record metadata is unavailable.',
              );
            return {
              ...row,
              [RECORD_SAVING_CHILD_OPERATIONS]: authorize(
                [...targets][0]!,
                typeof row.id === 'string' ? row.id : null,
                intents,
              ),
            };
          }),
        },
      ]),
    );
  return {
    payload: {
      ...payload,
      ...(operations ? { operations } : {}),
      ...(relatedCollections ? { relatedCollections } : {}),
    },
    ...(protectedIntent ? { internalApiKey: authority!.internalApiKey } : {}),
  };
}

export async function requestAuthenticatedSysBOEntrySave(
  apiBaseUrl: string,
  accessToken: string,
  entityKey: string,
  input: unknown,
  observe?: UiSurfaceUpstreamObserver,
  platformId?: string,
  authority?: ProtectedRecordSavingAuthority,
  publicUiOrigin?: string,
): Promise<Record<string, unknown>> {
  const runtime = resourceRuntimeCatalogue(platformId);
  if (!runtime || !resourceEntityMetadata(entityKey, platformId, runtime))
    throw new UiSysBOResourceFailure(400, 'Unknown entity.', undefined, 'rejected-before-dispatch');
  const recovery = recordSavingRecoveryRequest(input);
  const trusted = (() => {
    if (recovery) return { payload: recovery, internalApiKey: undefined };
    let payload: RecordSavingPayload;
    try {
      payload = parseRecordSavingPayload(input);
    } catch {
      throw new UiSysBOResourceFailure(
        400,
        'Invalid Record Saving payload.',
        undefined,
        'rejected-before-dispatch',
      );
    }
    try {
      return authorizeProtectedRecordSavingPayload(entityKey, payload, runtime, authority);
    } catch (error) {
      if (error instanceof UiSysBOResourceFailure)
        throw new UiSysBOResourceFailure(
          error.status,
          error.message,
          error.code,
          'rejected-before-dispatch',
        );
      throw error;
    }
  })();
  const payload = trusted.payload;
  const path = apiPathFor(entityKey);
  const creatingFromUi =
    'recordId' in payload && payload.recordId === null && publicUiOrigin !== undefined;
  const internalKey =
    trusted.internalApiKey ?? (creatingFromUi ? authority?.internalApiKey : undefined);
  let response: JsonResourceResponse;
  try {
    response = await tracedResourceFetch(
      `${apiBaseUrl}/api/v1/${path}${RECORD_SAVING_PATH}`,
      {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${accessToken}`,
          'x-client-name': 'ManatOS UI Surface',
          ...(internalKey ? { 'x-internal-api-key': internalKey } : {}),
          ...(creatingFromUi ? { 'x-manatos-ui-origin': publicUiOrigin } : {}),
        },
        jsonBody: payload,
        signal: AbortSignal.timeout(20000),
      },
      observe,
      platformId,
    );
  } catch (error) {
    rethrowResourceTransport(
      error,
      'Save outcome uncertain. Check the server record before retrying.',
    );
  }
  const envelope = (await resourceJsonOrNull(response).catch((error: unknown) => {
    if (!(error instanceof UiSysBOResourceFailure)) throw error;
    throw resourceApiUnavailable(
      'Save outcome uncertain. Check the server record before retrying.',
    );
  })) as {
    success?: boolean;
    data?: Record<string, unknown>;
    error?: { message?: string; code?: string; deletionConfirmation?: unknown };
  } | null;
  if (!response.ok) {
    const code = typeof envelope?.error?.code === 'string' ? envelope.error.code : undefined;
    // These two API authentication failures are emitted before the Save route runs.
    const expired =
      response.status === 401 &&
      envelope?.success === false &&
      (code === 'INVALID_ACCESS_TOKEN' || code === 'AUTHENTICATION_REQUIRED');
    throw new UiSysBOResourceFailure(
      response.status,
      envelope?.error?.message ?? 'Save rejected.',
      code,
      expired
        ? 'rejected-before-dispatch'
        : envelope?.success === false &&
            code &&
            [400, 401, 403, 404, 409, 413, 422].includes(response.status) &&
            code !== 'TRANSACTION_RECOVERY_REQUIRED'
          ? 'rejected'
          : 'unknown',
      code === 'RECORD_SAVE_DELETE_CONFIRMATION_REQUIRED'
        ? readRecordSavingDeletionConfirmation(envelope?.error?.deletionConfirmation)
        : undefined,
    );
  }
  const saved = envelope?.data;
  if (
    envelope?.success !== true ||
    !saved ||
    typeof saved !== 'object' ||
    Array.isArray(saved) ||
    typeof saved.id !== 'string' ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(saved.id) ||
    ('recordId' in payload &&
      payload.recordId !== null &&
      saved.id.toLowerCase() !== payload.recordId.toLowerCase()) ||
    typeof saved[RECORD_SAVING_REVISION] !== 'string' ||
    !saved[RECORD_SAVING_REVISION]
  )
    throw new UiSysBOResourceFailure(
      502,
      'Save returned an invalid result. Check the server record before retrying.',
    );
  // The POST has committed. Reuse the canonical authorized rich Entry read,
  // with the same upstream identity. Never report a failed read as a failed write.
  const notice =
    typeof saved[RECORD_SAVING_NOTICE] === 'string'
      ? { [RECORD_SAVING_NOTICE]: saved[RECORD_SAVING_NOTICE] }
      : {};
  const committedIdentity = {
    ...notice,
    id: saved.id,
    [RECORD_SAVING_REVISION]: saved[RECORD_SAVING_REVISION],
  };
  try {
    const relatedKeys = Object.keys(saved.relatedCollections ?? {});
    const current = await requestAuthenticatedSysBOEntry(
      apiBaseUrl,
      accessToken,
      entityKey,
      saved.id,
      observe,
      relatedKeys,
      platformId,
    );
    if (
      current.id !== saved.id ||
      typeof current[RECORD_SAVING_REVISION] !== 'string' ||
      !current[RECORD_SAVING_REVISION]
    )
      throw new UiSysBOResourceFailure(502, 'Invalid saved Entry projection.');
    return {
      ...current,
      ...notice,
      ...(saved[RECORD_SAVING_REPLAY_CHANGED] === true ||
      current[RECORD_SAVING_REVISION] !== saved[RECORD_SAVING_REVISION]
        ? { [RECORD_SAVING_REPLAY_CHANGED]: true }
        : {}),
    };
  } catch (error) {
    // Do not leak the prior Save response when current read permission is lost.
    return {
      ...committedIdentity,
      [UI_ENTRY_SAVE_REFRESH_REQUIRED]: true,
      ...(saved[RECORD_SAVING_REPLAY_CHANGED] === true
        ? { [RECORD_SAVING_REPLAY_CHANGED]: true }
        : {}),
      ...(error instanceof UiSysBOResourceFailure && (error.status === 403 || error.status === 404)
        ? { __surfaceCapabilities: { read: false } }
        : {}),
    };
  }
}

/** Entry footer uses the existing API command and deletion authority. The host
 * passes only authenticated session facts; a browser cannot choose an internal URL. */
export async function requestAuthenticatedSysBOEntryAction(
  apiBaseUrl: string,
  accessToken: string,
  entityKey: string,
  recordId: string,
  raw: unknown,
  authority: Readonly<{
    userId: string;
    role: unknown;
    allowAdminEmailVerification: boolean;
    isCurrent: () => boolean;
  }>,
  observe?: UiSurfaceUpstreamObserver,
  platformId?: string,
): Promise<UiEntryDeleteImpact | { id: string }> {
  const runtime = resourceRuntimeCatalogue(platformId);
  const reject = (status: number, message: string, code = 'ENTRY_ACTION_REJECTED') =>
    new UiSysBOResourceFailure(status, message, code, 'rejected-before-dispatch');
  if (!resourceEntityMetadata(entityKey, platformId, runtime)) throw reject(400, 'Unknown entity.');
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(recordId))
    throw reject(400, 'Invalid record identifier.');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw reject(400, 'Invalid Entry action.');
  const intent = raw as Record<string, unknown>;
  const kind = intent.kind;
  if (kind !== 'delete-impact' && kind !== 'delete' && kind !== 'command')
    throw reject(400, 'Invalid Entry action.');
  if (
    Object.keys(intent).some((key) => key !== 'kind' && (kind !== 'command' || key !== 'command'))
  )
    throw reject(400, 'Invalid Entry action.');
  const assertCurrent = () => {
    if (!authority.isCurrent()) throw reject(409, 'Entry action owner changed.');
  };
  const path = `/api/v1/${apiPathFor(entityKey)}/${encodeURIComponent(recordId)}`;
  const request = async (suffix: string, method: 'GET' | 'DELETE' | 'POST') => {
    assertCurrent();
    let response: JsonResourceResponse;
    try {
      response = await tracedResourceFetch(
        apiBaseUrl + path + suffix,
        {
          method,
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${accessToken}`,
            'x-client-name': 'ManatOS UI Surface',
          },
          signal: AbortSignal.timeout(15000),
        },
        observe,
        platformId,
      );
    } catch (error) {
      rethrowResourceTransport(
        error,
        'Entry action API unavailable.',
        method === 'GET' ? 'rejected-before-dispatch' : 'unknown',
      );
    }
    let envelope: {
      success?: boolean;
      data?: unknown;
      error?: { code?: string; message?: string };
    };
    try {
      envelope = await response.json();
    } catch (error) {
      if (error instanceof UiSysBOResourceFailure)
        throw resourceApiUnavailable(
          'Entry action API unavailable.',
          method === 'GET' ? 'rejected-before-dispatch' : 'unknown',
        );
      throw new UiSysBOResourceFailure(
        502,
        'Invalid Entry action response.',
        'ENTRY_ACTION_FAILED',
        method === 'GET' ? 'rejected-before-dispatch' : 'unknown',
      );
    }
    if (!response.ok || envelope?.success !== true) {
      const status = response.ok ? 502 : response.status;
      const execution =
        response.status === 401 || method === 'GET'
          ? 'rejected-before-dispatch'
          : status >= 500
            ? 'unknown'
            : 'rejected';
      throw new UiSysBOResourceFailure(
        status,
        envelope?.error?.message ?? 'Entry action rejected.',
        envelope?.error?.code ?? 'ENTRY_ACTION_REJECTED',
        execution,
      );
    }
    return envelope.data;
  };
  if (kind === 'command') {
    // Only the existing declared administrative email command is registered.
    // This is a command handler, not entity-specific renderer or Save logic.
    if (
      entityKey !== 'sys-users' ||
      intent.command !== 'verify-email' ||
      !Object.values(runtime?.entityUIMetadata(entityKey)?.record.entryActions ?? {}).some(
        (action) => action.kind === 'command' && action.command === intent.command,
      )
    )
      throw reject(400, 'Unknown Entry command.');
    if (
      !authority.allowAdminEmailVerification ||
      authority.role !== 'Admin' ||
      authority.userId.toLowerCase() === recordId.toLowerCase()
    )
      throw reject(403, 'Administrative email verification is not permitted.');
    // The dedicated API command owns the feature switch, authenticated audit
    // actor and idempotent verification. Never substitute internal credentials.
    const result = await request('/verify-email', 'POST');
    if (
      !result ||
      typeof result !== 'object' ||
      (result as Record<string, unknown>).id !== recordId
    )
      throw new UiSysBOResourceFailure(
        502,
        'Invalid Entry command response.',
        'ENTRY_ACTION_FAILED',
        'unknown',
      );
    return { id: recordId };
  }
  if (kind === 'delete-impact') {
    const impact = (await request('/$delete-impact', 'GET')) as UiEntryDeleteImpact;
    if (
      !impact ||
      impact.targetId !== recordId ||
      impact.targetObjectKey !== entityKey ||
      typeof impact.authorized !== 'boolean' ||
      typeof impact.canExecute !== 'boolean' ||
      typeof impact.requiresConfirmation !== 'boolean' ||
      !Array.isArray(impact.impacts) ||
      impact.impacts.some(
        (item) =>
          !item ||
          typeof item.objectKey !== 'string' ||
          typeof item.objectName !== 'string' ||
          typeof item.relationship !== 'string' ||
          !Number.isSafeInteger(item.count) ||
          item.count < 0 ||
          !['cascade', 'unlink', 'set-null', 'retain', 'restrict'].includes(item.action),
      )
    )
      throw reject(502, 'Invalid deletion preview.');
    return impact;
  }
  // API recalculates relationship effects and authorizes DELETE transactionally.
  // A stale browser preview is never submitted as authority.
  const result = await request('', 'DELETE');
  if (!result || typeof result !== 'object' || (result as Record<string, unknown>).id !== recordId)
    throw new UiSysBOResourceFailure(
      502,
      'Invalid deletion response.',
      'ENTRY_ACTION_FAILED',
      'unknown',
    );
  return { id: recordId };
}
