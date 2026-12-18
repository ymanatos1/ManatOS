import {
  DIAGNOSTIC_LIMITS,
  DiagnosticBudget,
  diagnosticJsonBytes,
  diagnosticOwnValue,
} from './diagnostic-budget.js';

/** Request header controlling optional ManatOS API diagnostics. */
export const MANATOS_API_DIAGNOSTICS_HEADER = 'x-manatos-diagnostics';

/** Response-only marker: the body uses the existing version 1 diagnostics envelope. */
export const MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER = 'x-manatos-diagnostics-envelope';
export const MANATOS_API_DIAGNOSTICS_ENVELOPE_VERSION = '1';

/**
 * Three-state diagnostics transport policy.
 * false        -> diagnostics disabled
 * true         -> diagnostics enabled, normal JSON response
 * 'compressed' -> diagnostics enabled, compressed JSON response
 */
export type ApiDiagnosticsMode = false | true | 'compressed';

/** Current development default. Configuration ownership is deliberately deferred. */
export const DEFAULT_API_DIAGNOSTICS_MODE: ApiDiagnosticsMode = true;

export function apiDiagnosticsModeHeaderValue(mode: ApiDiagnosticsMode): string {
  if (mode === 'compressed') return 'compressed';
  return mode ? 'true' : 'false';
}

export function parseApiDiagnosticsMode(value: unknown): ApiDiagnosticsMode {
  const normalized = String(value ?? '')
    .trim()
    .toLowerCase();
  if (normalized === 'compressed') return 'compressed';
  if (normalized === 'true') return true;
  return false;
}

export interface ApiDiagnosticLogEntry {
  readonly timestamp: string;
  readonly level: string;
  readonly requestId: string;
  readonly message: string;
  /** Logical file destinations successfully written at capture time (not absolute paths). */
  readonly diagnosticFiles?: readonly string[];
  readonly [key: string]: unknown;
}

export interface ApiDiagnosticContextSnapshot {
  readonly path: string;
  readonly subsystem?: string;
  readonly levelIds?: readonly string[];
  readonly ctx: unknown;
}

export interface ApiRequestDiagnostics {
  readonly requestId: string;
  readonly capturedAt: string;
  readonly apiContext: ApiDiagnosticContextSnapshot | null;
  readonly storageContexts: readonly ApiDiagnosticContextSnapshot[];
  readonly logs: readonly ApiDiagnosticLogEntry[];
  /** Optional capture was incomplete; business response was not truncated. */
  readonly truncated?: true;
}

/** Reserved response envelope used only when diagnostics were requested and allowed. */
export interface ApiDiagnosticsResponseEnvelope<T = unknown> {
  readonly $manatosDiagnostics: ApiRequestDiagnostics;
  readonly response: T;
}

/** Only the explicit wire marker identifies an envelope. Its optional diagnostic
 * projection is untrusted and must be validated independently by the consumer. */
export function isApiDiagnosticsResponseEnvelope(
  value: unknown,
  version: string | null,
): value is { readonly response: unknown; readonly $manatosDiagnostics?: unknown } {
  return (
    version === MANATOS_API_DIAGNOSTICS_ENVELOPE_VERSION &&
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.hasOwn(value, 'response')
  );
}

/** Validate the optional diagnostic projection before passing it to a viewer. */
export function isApiRequestDiagnostics(value: unknown): value is ApiRequestDiagnostics {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const snapshot = (entry: unknown): boolean => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const context = entry as Record<string, unknown>;
    return (
      typeof context.path === 'string' &&
      (context.subsystem === undefined || typeof context.subsystem === 'string') &&
      (context.levelIds === undefined ||
        (Array.isArray(context.levelIds) &&
          context.levelIds.every((id: unknown) => typeof id === 'string')))
    );
  };
  return (
    typeof item.requestId === 'string' &&
    typeof item.capturedAt === 'string' &&
    (item.apiContext === null || snapshot(item.apiContext)) &&
    Array.isArray(item.storageContexts) &&
    item.storageContexts.every(snapshot) &&
    Array.isArray(item.logs) &&
    item.logs.every((log: unknown) => {
      if (!log || typeof log !== 'object' || Array.isArray(log)) return false;
      const record = log as Record<string, unknown>;
      return (
        ['timestamp', 'level', 'requestId', 'message'].every(
          (key) => typeof record[key] === 'string',
        ) &&
        (record.diagnosticFiles === undefined ||
          (Array.isArray(record.diagnosticFiles) &&
            record.diagnosticFiles.every((file) => typeof file === 'string' && file.length > 0)))
      );
    })
  );
}

type DiagnosticProjector = (value: unknown) => { readonly value: unknown } | null;

/** The same bounded diagnostics accumulator is used at collection and transport boundaries.
 * Attempt limits also bound rejected or oversized items, not just retained items. */
export class ApiDiagnosticCapture {
  private readonly budget: DiagnosticBudget;
  private readonly logs: ApiDiagnosticLogEntry[] = [];
  private readonly contexts: ApiDiagnosticContextSnapshot[] = [];
  private context: ApiDiagnosticContextSnapshot | null = null;
  private truncated = false;
  private logAttempts = 0;
  private contextAttempts = 0;
  private logsClosed = false;
  private contextsClosed = false;

  constructor(
    private readonly requestId: string,
    private readonly capturedAt: string,
    maxBytes: number = DIAGNOSTIC_LIMITS.requestBytes,
  ) {
    this.budget = new DiagnosticBudget(
      Math.max(
        0,
        maxBytes -
          diagnosticJsonBytes({
            requestId,
            capturedAt,
            apiContext: null,
            storageContexts: [],
            logs: [],
            truncated: true,
          }),
      ),
    );
  }

  markTruncated(): void {
    this.truncated = true;
  }

  canCaptureLog(): boolean {
    return (
      !this.logsClosed &&
      this.logAttempts < DIAGNOSTIC_LIMITS.requestLogs &&
      this.budget.remaining > 0
    );
  }

  canCaptureContext(): boolean {
    return (
      !this.contextsClosed &&
      this.contextAttempts < DIAGNOSTIC_LIMITS.requestContexts &&
      this.budget.remaining > 0
    );
  }

  canCaptureRootContext(): boolean {
    return this.budget.remaining > 0;
  }

  captureLog(value: object, project: DiagnosticProjector): boolean {
    if (!this.canCaptureLog()) {
      this.markTruncated();
      return false;
    }
    this.logAttempts++;
    const log = project(value)?.value;
    if (!log || typeof log !== 'object' || Array.isArray(log)) {
      this.markTruncated();
      return true;
    }
    if (!this.budget.capture(log, 1)) {
      this.logsClosed = true;
      this.markTruncated();
      return false;
    }
    this.logs.push(log as ApiDiagnosticLogEntry);
    return true;
  }

  captureStorageContext(value: object, project: DiagnosticProjector): boolean {
    if (!this.canCaptureContext()) {
      this.markTruncated();
      return false;
    }
    this.contextAttempts++;
    const context = this.projectContext(value, project);
    if (!context) return true;
    if (!this.budget.capture(context, 1)) {
      this.contextsClosed = true;
      this.markTruncated();
      return false;
    }
    this.contexts.push(context);
    return true;
  }

  captureRootContext(value: object, project: DiagnosticProjector): void {
    if (!this.canCaptureRootContext()) {
      this.markTruncated();
      return;
    }
    const context = this.projectContext(value, project);
    if (!context) return;
    if (this.budget.capture(context)) this.context = context;
    else this.markTruncated();
  }

  /** Preserve an independently inspectable context tab even when its payload
   * is too large, using the same fallback in the API and both UI paths. */
  private projectContext(
    value: object,
    project: DiagnosticProjector,
  ): ApiDiagnosticContextSnapshot | null {
    const projected = project(value);
    if (projected) return projected.value as ApiDiagnosticContextSnapshot;
    this.markTruncated();
    const fallback = project({
      path: diagnosticOwnValue(value, 'path'),
      subsystem: diagnosticOwnValue(value, 'subsystem'),
      levelIds: diagnosticOwnValue(value, 'levelIds'),
      ctx: '[Truncated]',
    });
    return fallback ? (fallback.value as ApiDiagnosticContextSnapshot) : null;
  }

  complete(capturedAt = this.capturedAt): ApiRequestDiagnostics {
    return Object.freeze({
      requestId: this.requestId,
      capturedAt,
      apiContext: this.context,
      storageContexts: Object.freeze([...this.contexts]),
      logs: Object.freeze([...this.logs]),
      ...(this.truncated ? { truncated: true as const } : {}),
    });
  }
}
