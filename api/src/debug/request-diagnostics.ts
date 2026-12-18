import {
  ApiDiagnosticCapture,
  DIAGNOSTIC_LIMITS,
  type ApiDiagnosticContextSnapshot,
  type ApiRequestDiagnostics,
} from '@manatos/shared/modern';

import type {
  ApiContextSnapshotCapture,
  ApiContextSnapshotConsumer,
  ApiLevelSnapshot,
  ApiLevelSnapshotTarget,
  ApiRequestSnapshot,
} from '../context/api-context-runtime.js';
import { projectApiDiagnosticValue } from '../context/api-context-snapshot.js';
import { apiContextRuntime } from '../context/api-context-runtime.js';
import { logger } from '../logging/logger.js';
import type { LogEntry } from '../logging/log-sink.js';

/**
 * Request-scoped in-memory diagnostics collector used only to enrich an opted-in
 * original API response. It does not own persistent logs or CTX state.
 */
export class ApiRequestDiagnosticsCollector implements ApiContextSnapshotCapture {
  private readonly active = new Map<string, ApiDiagnosticCapture>();

  constructor() {
    logger.subscribe((entry, files) => this.captureLog(entry, files));
  }

  begin(internalId: string, requestId: string): boolean {
    if (this.active.has(internalId)) throw new Error('Duplicate internal API diagnostics owner');
    if (this.active.size >= DIAGNOSTIC_LIMITS.activeRequests || requestId.length > 4096)
      return false;
    this.active.set(internalId, new ApiDiagnosticCapture(requestId, new Date().toISOString()));
    return true;
  }

  discard(internalId: string): void {
    this.active.delete(internalId);
  }

  complete(
    internalId: string,
    readRequestSnapshot: () => ApiRequestSnapshot | null = () => null,
  ): ApiRequestDiagnostics {
    const active = this.active.get(internalId);
    this.active.delete(internalId);
    const capture = active ?? new ApiDiagnosticCapture('', new Date().toISOString());
    if (active) {
      if (capture.canCaptureRootContext()) {
        const requestSnapshot = readRequestSnapshot();
        if (requestSnapshot)
          capture.captureRootContext(this.context(requestSnapshot), projectApiDiagnosticValue);
      } else {
        capture.markTruncated();
      }
    }
    return capture.complete(new Date().toISOString());
  }

  prepareRequest(): null {
    // The response middleware captures the request root immediately before the
    // original response is serialized. Post-finish request disposal is too late
    // to include in that same response and is still handled by the file writer.
    return null;
  }

  prepareLevel(target: ApiLevelSnapshotTarget): ApiContextSnapshotConsumer | null {
    const capture = this.active.get(target.internalId);
    if (!capture || target.diagnosticGroup !== 'storage') return null;
    if (!capture.canCaptureContext()) {
      capture.markTruncated();
      return null;
    }
    return (context) =>
      capture.captureStorageContext(
        this.context({ ...target, context }),
        projectApiDiagnosticValue,
      );
  }

  private captureLog(entry: Readonly<LogEntry>, files: readonly string[]): void {
    // The log entry's requestId is untrusted correlation, not ownership.
    const ownerId = apiContextRuntime.currentInternalRequestId();
    if (!ownerId) return;
    const capture = this.active.get(ownerId);
    if (!capture) return;
    if (!capture.canCaptureLog()) {
      capture.markTruncated();
      return;
    }
    // The destination is API-owned, not a caller-supplied logging field.
    capture.captureLog({ ...entry, diagnosticFiles: files }, projectApiDiagnosticValue);
  }

  private context(snapshot: ApiRequestSnapshot | ApiLevelSnapshot): ApiDiagnosticContextSnapshot {
    return {
      path: snapshot.levelPath,
      ...('diagnosticGroup' in snapshot && snapshot.diagnosticGroup
        ? { subsystem: snapshot.diagnosticGroup, levelIds: snapshot.diagnosticLevelIds }
        : {}),
      ctx: snapshot.context,
    };
  }
}

export const apiRequestDiagnostics = new ApiRequestDiagnosticsCollector();
