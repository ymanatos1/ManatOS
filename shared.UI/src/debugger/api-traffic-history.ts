import {
  classifyUiTransportFailure,
  uiTransportFailureMessage,
  UiTransportFailure,
  type UiTransportDiagnostic,
  type UiTransportFailureKind,
} from '../api/transport-failure.js';
import {
  allManatOSSubsystemDeclarations,
  ApiDiagnosticCapture,
  DIAGNOSTIC_LIMITS,
  DiagnosticBudget,
  diagnosticJsonBytes,
  diagnosticOwnValue,
  projectBoundedDiagnostic,
  isApiRequestDiagnostics,
  RECORD_SAVING_CHILD_OPERATIONS,
  type ApiRequestDiagnostics,
  type ManatOSSubsystemMetadata,
  type SysBOFieldMetadata,
} from '@manatos/shared/modern';

export const DEFAULT_API_TRAFFIC_HISTORY_CAPACITY = 500;
export const UI_SURFACE_UPSTREAM_TRACE = '$manatosSurfaceUpstream';
const OMITTED_BODY = '[Body omitted: capture limit exceeded]';

export type ApiTrafficEntryState = 'pending' | 'completed' | 'failed';

export interface ApiTrafficEntry {
  readonly id: number;
  readonly requestId: string;
  readonly source?: 'surface-upstream';
  readonly startedAt: string;
  readonly durationMs: number | null;
  readonly method: string;
  readonly path: string;
  readonly status: number | null;
  readonly statusText: string;
  readonly ok: boolean | null;
  readonly state: ApiTrafficEntryState;
  readonly requestHeaders: Readonly<Record<string, string>>;
  readonly responseHeaders: Readonly<Record<string, string>>;
  readonly requestBody?: unknown;
  readonly responseBody?: unknown;
  readonly error?: string;
  readonly transportFailure?: UiTransportDiagnostic;
  readonly transactionId?: string;
  readonly diagnostics?: ApiRequestDiagnostics;
}

export interface ApiTrafficSnapshot {
  readonly revision: number;
  readonly scopeGeneration: number;
  readonly available: boolean;
  readonly entries: readonly ApiTrafficEntry[];
}

export interface ApiTrafficBeginInput {
  requestId: string;
  source?: 'surface-upstream';
  method: string;
  path: string;
  requestHeaders?: Headers | Readonly<Record<string, string>>;
  requestBody?: unknown;
}

export interface ApiTrafficCompleteInput {
  status: number;
  statusText?: string;
  ok: boolean;
  responseHeaders?: Headers | Readonly<Record<string, string>>;
  responseBody?: unknown;
  diagnostics?: unknown;
  durationMs?: number;
  transportFailureKind?: UiTransportFailureKind;
}

/** Diagnostic authority is a projection of the existing browser session owner. */
export interface ApiTrafficScope {
  readonly ownerGeneration: number;
  readonly access: 'active' | 'suspended' | 'retired';
}

export type ApiTrafficHistoryListener = (revision: number, history: ApiTrafficHistory) => void;

// A diagnostic can contain several Entities, including related rows and
// platform extensions. Conservatively protect all declared sensitive Field keys.
const sensitiveFieldNames = new Set<string>();
for (const { subsystem, objects } of allManatOSSubsystemDeclarations) {
  const protectFields = (fields: Readonly<Record<string, SysBOFieldMetadata>>) => {
    for (const [key, field] of Object.entries(fields))
      if (field.sensitive) sensitiveFieldNames.add(key.toLowerCase());
  };
  for (const object of objects) protectFields(object.metadata.fieldDefinition);
  for (const extension of Object.values(
    (subsystem as ManatOSSubsystemMetadata).entityExtensions ?? {},
  ))
    protectFields(extension.fieldDefinition);
}

function sensitiveName(key: string): boolean {
  return (
    sensitiveFieldNames.has(
      key
        .toLowerCase()
        .replace(/^filter\./, '')
        .replace(/^filter\[([^\]]+)\]$/, '$1'),
    ) ||
    /(?:authorization|cookie|csrf|token|secret|password|credential|api[-_]?key|private[-_]?key|connection[-_]?string|session[-_]?id|surface-upstream|proof)/i.test(
      key,
    ) ||
    key === 'operations' ||
    key === RECORD_SAVING_CHILD_OPERATIONS ||
    key === UI_SURFACE_UPSTREAM_TRACE
  );
}

function binarySummary(encoded: string, offset = 0): string {
  // Valid base64 uploads have a multiple-of-four encoded length. Never copy
  // their contents into the diagnostic, including malformed uploads.
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  const length = encoded.length - offset;
  return length % 4 === 0
    ? `[Binary: ${Math.max(0, (length / 4) * 3 - padding)} bytes]`
    : `[Binary: ${length} encoded characters]`;
}

function projectTrafficValue(value: unknown) {
  return projectBoundedDiagnostic(value, {
    sensitiveKey: sensitiveName,
    sensitiveMember: (owner, key) => {
      if (!['before', 'after', 'value'].includes(key)) return false;
      const field = Object.getOwnPropertyDescriptor(owner, 'field');
      const sensitive = Object.getOwnPropertyDescriptor(owner, 'sensitive');
      return (
        (key === 'value' && !!sensitive && (!('value' in sensitive) || sensitive.value === true)) ||
        (!!field &&
          (!('value' in field) ||
            (typeof field.value === 'string' &&
              (field.value.length > MAX_TRAFFIC_FACT_CHARS || sensitiveName(field.value)))))
      );
    },
    special: (item, key) => {
      if (key === 'deletionConfirmation' && typeof item === 'string') return '[REDACTED]';
      if (key?.toLowerCase() === 'database64') {
        if (typeof item !== 'string') return '[Binary omitted]';
        return /^\[Binary: \d+ (?:bytes|encoded characters)\]$/.test(item) ||
          item === '[Binary omitted]'
          ? item
          : binarySummary(item);
      }
      if (typeof item === 'string') {
        const dataUrl = /^data:[^,]{0,256};base64,/i.exec(item);
        if (dataUrl) return binarySummary(item, dataUrl[0].length);
      }
      return undefined;
    },
  });
}

/** A bounded, detached diagnostic projection; never use it as a transport body. */
export function sanitizeApiTrafficBody(value: unknown): unknown {
  const projected = projectTrafficValue(value);
  return projected ? projected.value : OMITTED_BODY;
}

const MAX_TRAFFIC_FACT_CHARS = 4096;
function trafficText(value: string): string {
  return value.length <= MAX_TRAFFIC_FACT_CHARS ? value : '[Omitted: capture limit exceeded]';
}

export function sanitizedTrafficPath(path: string): string {
  if (path.length > MAX_TRAFFIC_FACT_CHARS) return '/[Omitted]';
  try {
    // Relative URLs need an inert base solely for parsing query keys.
    const url = new URL(path, 'http://manatos.invalid');
    // Iterate a stable key set: mutating duplicate keys can otherwise skip a secret.
    for (const key of new Set(url.searchParams.keys()))
      if (sensitiveName(key)) url.searchParams.set(key, '[REDACTED]');
    return trafficText(url.pathname + url.search);
  } catch {
    return '/[Unavailable]';
  }
}

function transactionIdFromDiagnostics(
  diagnostics: ApiRequestDiagnostics | undefined,
): string | null {
  const ids = new Set(
    (diagnostics?.logs ?? [])
      .filter((log) => typeof log.transactionEvent === 'string')
      .map((log) => log.transactionId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0),
  );
  return ids.size === 1 ? [...ids][0]! : null;
}

/** Bound the whole diagnostic envelope, not just individual contexts. The host
 * and browser use the same capture policy and retain valid independent items. */
export function captureApiTrafficDiagnostics(
  value: unknown,
  maxBytes: number = DIAGNOSTIC_LIMITS.requestBytes,
): ApiRequestDiagnostics | undefined {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const requestId = diagnosticOwnValue(value, 'requestId');
    const capturedAt = diagnosticOwnValue(value, 'capturedAt');
    const apiContext = diagnosticOwnValue(value, 'apiContext');
    const storageContexts = diagnosticOwnValue(value, 'storageContexts');
    const logs = diagnosticOwnValue(value, 'logs');
    if (
      typeof requestId !== 'string' ||
      requestId.length > MAX_TRAFFIC_FACT_CHARS ||
      typeof capturedAt !== 'string' ||
      capturedAt.length > MAX_TRAFFIC_FACT_CHARS ||
      !Array.isArray(storageContexts) ||
      !Array.isArray(logs)
    )
      return undefined;
    const storageCount = diagnosticOwnValue(storageContexts, 'length');
    const logCount = diagnosticOwnValue(logs, 'length');
    if (
      typeof storageCount !== 'number' ||
      !Number.isSafeInteger(storageCount) ||
      storageCount < 0 ||
      typeof logCount !== 'number' ||
      !Number.isSafeInteger(logCount) ||
      logCount < 0
    )
      return undefined;
    const capture = new ApiDiagnosticCapture(requestId, capturedAt, maxBytes);
    if (diagnosticOwnValue(value, 'truncated') === true) capture.markTruncated();
    const validContext = (raw: unknown): raw is NonNullable<ApiRequestDiagnostics['apiContext']> =>
      !!raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      typeof diagnosticOwnValue(raw, 'path') === 'string';
    const validLog = (raw: unknown): raw is ApiRequestDiagnostics['logs'][number] =>
      !!raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      ['timestamp', 'level', 'requestId', 'message'].every(
        (key) => typeof diagnosticOwnValue(raw, key) === 'string',
      );
    if (apiContext !== null) {
      if (!validContext(apiContext)) return undefined;
      capture.captureRootContext(apiContext, projectTrafficValue);
    }
    if (storageCount > DIAGNOSTIC_LIMITS.requestContexts) capture.markTruncated();
    for (let i = 0; i < Math.min(storageCount, DIAGNOSTIC_LIMITS.requestContexts); i++) {
      if (!capture.canCaptureContext()) {
        capture.markTruncated();
        break;
      }
      const raw = diagnosticOwnValue(storageContexts, String(i));
      if (!validContext(raw)) return undefined;
      if (!capture.captureStorageContext(raw, projectTrafficValue)) break;
    }
    if (logCount > DIAGNOSTIC_LIMITS.requestLogs) capture.markTruncated();
    for (let i = 0; i < Math.min(logCount, DIAGNOSTIC_LIMITS.requestLogs); i++) {
      if (!capture.canCaptureLog()) {
        capture.markTruncated();
        break;
      }
      const raw = diagnosticOwnValue(logs, String(i));
      if (!validLog(raw)) return undefined;
      if (!capture.captureLog(raw, projectTrafficValue)) break;
    }
    const result = capture.complete();
    return isApiRequestDiagnostics(result) && diagnosticJsonBytes(result) <= maxBytes
      ? result
      : undefined;
  } catch {
    return undefined;
  }
}

function transactionIdFromBody(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const transactionId = diagnosticOwnValue(value, 'transactionId');
  if (typeof transactionId === 'string' && transactionId) return trafficText(transactionId);
  const data = diagnosticOwnValue(value, 'data');
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const id = diagnosticOwnValue(data, 'transactionId');
  return typeof id === 'string' && id ? trafficText(id) : null;
}

function transactionIdFromPath(path: string): string | null {
  if (path.length > MAX_TRAFFIC_FACT_CHARS) return null;
  const match = path.match(/\/transactions\/([^/?]+)(?:\/|$)/);
  try {
    return match?.[1] ? trafficText(decodeURIComponent(match[1])) : null;
  } catch {
    return null;
  }
}

function headerRecord(
  headers?: Headers | Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  if (!headers) return Object.freeze({});
  const result: Record<string, string> = {};
  const budget = new DiagnosticBudget(DIAGNOSTIC_LIMITS.headerBytes - 2);
  let fields = 0;
  const append = (name: string, value: unknown): boolean => {
    if (name.length > MAX_TRAFFIC_FACT_CHARS || typeof value !== 'string') return false;
    const safe = sensitiveName(name) ? '[REDACTED]' : trafficText(value);
    if (!budget.capture(name, 2) || !budget.capture(safe)) return false;
    Object.defineProperty(result, name, { value: safe, enumerable: true, configurable: true });
    return true;
  };
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    for (const [name, value] of headers.entries()) {
      if (++fields > DIAGNOSTIC_LIMITS.headerFields || !append(name, value)) break;
    }
  } else {
    for (const name in headers) {
      if (++fields > DIAGNOSTIC_LIMITS.headerFields) break;
      const descriptor = Object.getOwnPropertyDescriptor(headers, name);
      if (
        descriptor?.enumerable &&
        !append(name, 'value' in descriptor ? descriptor.value : '[Accessor]')
      )
        break;
    }
  }
  return Object.freeze(result);
}

function frozenEntries(entries: ApiTrafficEntry[]): readonly ApiTrafficEntry[] {
  return Object.freeze(entries);
}

/**
 * Canonical browser-side history of UI -> API exchanges.
 *
 * The transport owns recording. Debugger components only subscribe/select/filter
 * this history and never keep a second copy of the captured exchanges.
 *
 * Each revision owns one immutable entry-array snapshot. Paused viewers may retain
 * a snapshot reference while recording continues into later bounded revisions.
 */
export class ApiTrafficHistory {
  private readonly listeners = new Set<ApiTrafficHistoryListener>();
  private entriesValue: readonly ApiTrafficEntry[] = Object.freeze([]);
  private sequence = 0;
  private revisionValue = 0;
  private scopeGeneration = 0;
  private scope: ApiTrafficScope = { ownerGeneration: 0, access: 'active' };
  private readScope: (() => ApiTrafficScope) | null = null;
  private snapshotValue: ApiTrafficSnapshot = Object.freeze({
    revision: 0,
    scopeGeneration: 0,
    available: true,
    entries: this.entriesValue,
  });

  private readonly entryBytes = new WeakMap<ApiTrafficEntry, number>();

  constructor(
    readonly capacity = DEFAULT_API_TRAFFIC_HISTORY_CAPACITY,
    readonly maxBytes: number = DIAGNOSTIC_LIMITS.historyBytes,
  ) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error('API traffic history capacity must be a positive integer.');
    }
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 2)
      throw new Error('Invalid API traffic byte capacity.');
  }

  get revision(): number {
    return this.revisionValue;
  }

  entries(): readonly ApiTrafficEntry[] {
    return this.snapshotValue.entries;
  }

  snapshot(): ApiTrafficSnapshot {
    return this.snapshotValue;
  }

  get(id: number): ApiTrafficEntry | null {
    return this.entries().find((entry) => entry.id === id) ?? null;
  }

  subscribe(listener: ApiTrafficHistoryListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Bind only the actual browser host, never a request-local SSR owner. */
  registerScope(read: () => ApiTrafficScope): () => void {
    const reader = () => read();
    this.readScope = reader;
    this.scope = { ownerGeneration: 0, access: 'retired' };
    this.clear();
    this.synchronizeScope();
    return () => {
      if (this.readScope !== reader) return;
      this.readScope = null;
      this.scope = { ownerGeneration: 0, access: 'retired' };
      this.clear();
    };
  }

  /** Temporary suspension hides history, but an already captured exchange
   * still belongs to the same diagnostic owner. Retirement invalidates it. */
  synchronizeScope(): void {
    if (!this.readScope) return;
    let next: ApiTrafficScope;
    try {
      next = this.readScope();
    } catch {
      next = { ownerGeneration: this.scope.ownerGeneration, access: 'retired' };
    }
    const ownerChanged = next.ownerGeneration !== this.scope.ownerGeneration;
    if (!ownerChanged && next.access === this.scope.access) return;
    const retired = ownerChanged || next.access === 'retired';
    this.scope = next;
    if (retired) this.clear();
    else this.emit();
  }

  /** Capture before any await, including CSRF acquisition and upstream traces. */
  captureGeneration(): number | null {
    try {
      this.synchronizeScope();
      return this.scope.access === 'active' ? this.scopeGeneration : null;
    } catch {
      return null;
    }
  }

  private isCurrentGeneration(generation: number | null): boolean {
    this.synchronizeScope();
    return (
      generation !== null && this.scope.access !== 'retired' && generation === this.scopeGeneration
    );
  }

  /** The transport uses this boundary for every exchange. A recorder failure
   * must not replace a business response or the original transport error. */
  record(
    input: ApiTrafficBeginInput,
    generation = this.captureGeneration(),
  ): {
    complete(input: ApiTrafficCompleteInput): void;
    fail(error: unknown): void;
  } {
    let id: number | undefined;
    try {
      if (this.isCurrentGeneration(generation)) id = this.begin(input, generation);
    } catch {
      // Recording is optional; the request still proceeds.
    }
    const finish = (write: (entryId: number) => void): void => {
      if (id === undefined) return;
      try {
        if (!this.isCurrentGeneration(generation)) return;
        write(id);
      } catch {
        // Never leave an exchange pending when its diagnostic update failed.
        try {
          const remaining = this.entriesValue.filter(
            (entry) => entry.id !== id || entry.state !== 'pending',
          );
          if (remaining.length !== this.entriesValue.length) {
            this.entriesValue = frozenEntries(remaining);
            this.emit();
          }
        } catch {
          // Even diagnostic cleanup must not escape to the transport.
        }
      }
    };
    return {
      complete: (result) => finish((entryId) => this.complete(entryId, result)),
      fail: (error) => finish((entryId) => this.fail(entryId, error)),
    };
  }

  begin(input: ApiTrafficBeginInput, generation = this.captureGeneration()): number {
    const id = ++this.sequence;
    if (!this.isCurrentGeneration(generation)) return id;
    const requestHeaders = headerRecord(input.requestHeaders);
    const transactionId =
      Object.entries(requestHeaders).find(
        ([name]) => name.toLowerCase() === 'x-manatos-transaction-id',
      )?.[1] ?? transactionIdFromPath(input.path);

    const entry: ApiTrafficEntry = Object.freeze({
      id,
      requestId: trafficText(input.requestId),
      ...(input.source ? { source: input.source } : {}),
      startedAt: new Date().toISOString(),
      durationMs: null,
      method: trafficText(input.method),
      path: sanitizedTrafficPath(input.path),
      status: null,
      statusText: '',
      ok: null,
      state: 'pending' as const,
      requestHeaders,
      responseHeaders: Object.freeze({}),
      ...(input.requestBody === undefined
        ? {}
        : { requestBody: sanitizeApiTrafficBody(input.requestBody) }),
      ...(transactionId ? { transactionId } : {}),
    });

    if (!this.isCurrentGeneration(generation)) return id;
    const next = [...this.entriesValue, entry];
    this.entriesValue = this.retainEntries(next);
    this.emit();
    return id;
  }

  complete(id: number, input: ApiTrafficCompleteInput): void {
    const generation = this.scopeGeneration;
    if (!this.isCurrentGeneration(generation)) return;
    const index = this.entriesValue.findIndex((entry) => entry.id === id);
    if (index < 0) return;
    const current = this.entriesValue[index]!;
    const durationMs = Math.max(0, Date.now() - Date.parse(current.startedAt));

    const responseHeaders = headerRecord(input.responseHeaders);
    const diagnostics = captureApiTrafficDiagnostics(input.diagnostics);
    const transactionId =
      current.transactionId ??
      Object.entries(responseHeaders).find(
        ([name]) => name.toLowerCase() === 'x-manatos-transaction-id',
      )?.[1] ??
      transactionIdFromBody(input.responseBody) ??
      transactionIdFromDiagnostics(diagnostics) ??
      undefined;

    const entry: ApiTrafficEntry = Object.freeze({
      ...current,
      durationMs: input.durationMs ?? durationMs,
      status: input.transportFailureKind && input.status === 0 ? null : input.status,
      statusText: trafficText(input.statusText ?? ''),
      ok: input.transportFailureKind ? false : input.ok,
      state: input.transportFailureKind ? ('failed' as const) : ('completed' as const),
      ...(input.transportFailureKind
        ? { error: uiTransportFailureMessage(input.transportFailureKind) }
        : {}),
      responseHeaders,
      ...(transactionId ? { transactionId } : {}),
      ...(input.responseBody === undefined
        ? {}
        : { responseBody: sanitizeApiTrafficBody(input.responseBody) }),
      ...(diagnostics ? { diagnostics } : {}),
    });
    this.replaceEntry(generation, current, entry);
  }

  fail(id: number, error: unknown): void {
    const generation = this.scopeGeneration;
    if (!this.isCurrentGeneration(generation)) return;
    const index = this.entriesValue.findIndex((entry) => entry.id === id);
    if (index < 0) return;
    const current = this.entriesValue[index]!;
    const diagnostic =
      error instanceof UiTransportFailure
        ? (projectTrafficValue(error.diagnostic)?.value as UiTransportDiagnostic | undefined)
        : undefined;
    const entry: ApiTrafficEntry = Object.freeze({
      ...current,
      durationMs: Math.max(0, Date.now() - Date.parse(current.startedAt)),
      ok: false,
      state: 'failed' as const,
      // Never retain raw exception details.
      error: uiTransportFailureMessage(classifyUiTransportFailure(error).kind),
      ...(diagnostic ? { transportFailure: diagnostic, status: diagnostic.responseStatus } : {}),
    });
    this.replaceEntry(generation, current, entry);
  }

  private replaceEntry(generation: number, current: ApiTrafficEntry, entry: ApiTrafficEntry): void {
    if (!this.isCurrentGeneration(generation)) return;
    const index = this.entriesValue.indexOf(current);
    if (index < 0) return;
    const next = [...this.entriesValue];
    next[index] = entry;
    this.entriesValue = this.retainEntries(next);
    this.emit();
  }

  /** Each immutable revision, including the one paused by the single native
   * debugger owner, has the same byte and count bound. No copied payload graph. */
  private retainEntries(entries: ApiTrafficEntry[]): readonly ApiTrafficEntry[] {
    let bytes = 2;
    let start = entries.length;
    while (start > 0 && entries.length - start < this.capacity) {
      const entry = entries[start - 1]!;
      let size = this.entryBytes.get(entry);
      if (size === undefined) {
        size = diagnosticJsonBytes(entry) + 1;
        this.entryBytes.set(entry, size);
      }
      if (bytes + size > this.maxBytes) break;
      bytes += size;
      start--;
    }
    return frozenEntries(entries.slice(start));
  }

  clear(): void {
    ++this.scopeGeneration;
    this.entriesValue = Object.freeze([]);
    this.emit();
  }

  private emit(): void {
    const revision = ++this.revisionValue;
    this.snapshotValue = Object.freeze({
      revision,
      scopeGeneration: this.scopeGeneration,
      available: this.scope.access === 'active',
      entries: this.scope.access === 'active' ? this.entriesValue : Object.freeze([]),
    });
    for (const listener of this.listeners) {
      try {
        listener(revision, this);
      } catch {
        // A viewer failure must never affect transport recording.
      }
    }
  }
}

export const apiTrafficHistory = new ApiTrafficHistory();
