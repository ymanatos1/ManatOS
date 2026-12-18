import {
  DIAGNOSTIC_LIMITS,
  diagnosticOwnValue,
  projectBoundedDiagnostic,
} from '@manatos/shared/modern';

import { randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';

import { logger } from '../logging/logger.js';
import { API_RUN_ID } from './api-run-id.js';
import { isSensitiveContextKey } from './api-context-safety.js';
import type {
  ApiContextSnapshotCapture,
  ApiContextSnapshotConsumer,
  ApiContextLevel,
  ApiLevelSnapshotTarget,
  ApiRequestSnapshotTarget,
} from './api-context-runtime.js';

function safePathSegment(value: string): string {
  const safe = value
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^\.+$/, '_')
    .slice(0, 180);
  return safe || '_';
}

/** Bounded, non-mutating diagnostic sanitization, including cyclic arrays,
 * accessors, decorated arrays, and shared references. Never evaluate getters. */
export function projectApiDiagnosticValue(value: unknown) {
  return projectBoundedDiagnostic(value, {
    sensitiveKey: isSensitiveContextKey,
    errorMessage: true,
  });
}

export function sanitizeDiagnosticValue(value: unknown): unknown {
  const projected = projectApiDiagnosticValue(value);
  return projected ? projected.value : '[Truncated]';
}

/** File diagnostics have their own budget, independent of HTTP and business logs. */
export const API_CONTEXT_SNAPSHOT_LIMITS = Object.freeze({
  pendingWrites: 32,
  pendingBytes: 2 * 1024 * 1024,
  fileBytes: 256 * 1024,
  trackedRequests: 64,
});

export interface ApiContextSnapshotWriterOptions {
  settings: () => ApiContextSnapshotSettings;
  warn?: (message: string, fields?: Record<string, unknown>) => void;
}

export interface ApiContextSnapshotSettings {
  enabled: boolean;
  outputDirectory: string;
}

/**
 * Post-request API CTX diagnostic writer.
 *
 * Capture is deliberately fire-and-forget from request lifecycle code: the CTX
 * subtree is sanitized and serialized synchronously before disposal. Only bounded
 * payloads are retained by the asynchronous writer.
 * Snapshot failures are diagnostics failures only and can never fail the API
 * operation that produced them.
 */
export class ApiContextSnapshotWriter implements ApiContextSnapshotCapture {
  private readonly pending = new Set<Promise<void>>();
  private readonly requestDates = new Map<string, string>();
  private pendingBytes = 0;
  private capacityWarned = false;
  private readonly warn: (message: string, fields?: Record<string, unknown>) => void;

  constructor(private readonly options: ApiContextSnapshotWriterOptions) {
    this.warn = options.warn ?? logger.warn;
  }

  prepareRequest(target: ApiRequestSnapshotTarget): ApiContextSnapshotConsumer | null {
    const day = this.requestDates.get(target.internalId);
    // Always release the date, even if capture was disabled during the request.
    this.requestDates.delete(target.internalId);
    const outputRoot = this.enabledOutputRoot();
    if (outputRoot === null || !this.canQueueWrite()) return null;
    const filePath = resolve(
      outputRoot,
      day ?? new Date().toISOString().slice(0, 10),
      API_RUN_ID,
      safePathSegment(target.internalId),
      'api.json',
    );
    return (context) => {
      this.capture(filePath, 'request-dispose', target, context);
    };
  }

  prepareLevel(target: ApiLevelSnapshotTarget): ApiContextSnapshotConsumer | null {
    if (
      target.diagnosticGroup !== 'storage' ||
      !target.diagnosticLevelIds.length ||
      target.diagnosticLevelIds.length > DIAGNOSTIC_LIMITS.depth
    )
      return null;
    const outputRoot = this.enabledOutputRoot();
    if (outputRoot === null || !this.canQueueWrite()) return null;
    if (!this.canTrackRequest(target.internalId)) return null;
    const ids = target.diagnosticLevelIds.map(safePathSegment);
    return (context) => {
      if (!this.canQueueWrite() || !this.canTrackRequest(target.internalId)) return;
      const day = this.requestDates.get(target.internalId) ?? new Date().toISOString().slice(0, 10);
      const pathParts: string[] = [
        outputRoot,
        day,
        API_RUN_ID,
        safePathSegment(target.internalId),
        'storage',
        ids[0]!,
      ];
      for (const nestedId of ids.slice(1)) pathParts.push('levels', nestedId);
      pathParts.push('ctx.json');
      if (this.capture(resolve(...pathParts), 'level-dispose', target, context)) {
        // Retain a date only for a request with an admitted storage snapshot.
        this.requestDates.set(target.internalId, day);
      }
    };
  }

  /** Wait for the accepted work present when flush is called. */
  async flush(): Promise<void> {
    await Promise.all([...this.pending]);
  }

  private enabledOutputRoot(): string | null {
    try {
      const settings = this.options.settings();
      if (settings.enabled !== true) return null;
      const directory = settings.outputDirectory.trim() || '../data/logs/api/';
      return isAbsolute(directory) ? directory : resolve(process.cwd(), directory);
    } catch (error) {
      this.safeWarn('API CTX snapshot settings could not be read', { error });
      return null;
    }
  }

  private safeWarn(message: string, fields?: Record<string, unknown>): void {
    try {
      this.warn(message, fields);
    } catch {
      // A diagnostics warning is itself optional.
    }
  }

  private canQueueWrite(): boolean {
    // Leave room for an entire bounded file before asking for a CTX projection.
    const available =
      this.pending.size < API_CONTEXT_SNAPSHOT_LIMITS.pendingWrites &&
      this.pendingBytes <=
        API_CONTEXT_SNAPSHOT_LIMITS.pendingBytes - API_CONTEXT_SNAPSHOT_LIMITS.fileBytes;
    if (available) {
      this.capacityWarned = false;
    } else if (!this.capacityWarned) {
      this.capacityWarned = true;
      this.safeWarn('API CTX snapshot write capacity exhausted');
    }
    return available;
  }

  private canTrackRequest(internalId: string): boolean {
    // Never evict a live date: that could split a request across UTC day folders.
    return (
      this.requestDates.has(internalId) ||
      this.requestDates.size < API_CONTEXT_SNAPSHOT_LIMITS.trackedRequests
    );
  }

  private document(
    reason: 'request-dispose' | 'level-dispose',
    snapshot: ApiRequestSnapshotTarget | ApiLevelSnapshotTarget,
    context: ApiContextLevel,
  ) {
    const control =
      context && typeof context === 'object' ? diagnosticOwnValue(context, 'control') : undefined;
    const controlValue = (key: string) =>
      control && typeof control === 'object' ? diagnosticOwnValue(control, key) : undefined;
    return {
      snapshot: sanitizeDiagnosticValue({
        apiRunId: API_RUN_ID,
        callId: snapshot.callId,
        internalId: snapshot.internalId,
        method: controlValue('method'),
        path: controlValue('path'),
        callPath: snapshot.callPath,
        levelPath: snapshot.levelPath,
        capturedAt: new Date().toISOString(),
        reason,
        ...('diagnosticGroup' in snapshot && snapshot.diagnosticGroup
          ? {
              subsystem: snapshot.diagnosticGroup,
              levelIds: snapshot.diagnosticLevelIds,
            }
          : {}),
      }),
      ctx: sanitizeDiagnosticValue(context),
    };
  }

  private capture(
    filePath: string,
    reason: 'request-dispose' | 'level-dispose',
    snapshot: ApiRequestSnapshotTarget | ApiLevelSnapshotTarget,
    context: ApiContextLevel,
  ): boolean {
    // Eligibility and consumption are separate; recheck before retaining data.
    if (!this.canQueueWrite()) return false;
    try {
      const document = this.document(reason, snapshot, context);
      let json = `${JSON.stringify(document, null, 2)}\n`;
      // Indentation can be much larger than the bounded JSON itself. Prefer
      // readable files, but retain the same data in compact form if necessary.
      if (Buffer.byteLength(json, 'utf8') > API_CONTEXT_SNAPSHOT_LIMITS.fileBytes)
        json = `${JSON.stringify(document)}\n`;
      if (Buffer.byteLength(json, 'utf8') > API_CONTEXT_SNAPSHOT_LIMITS.fileBytes) return false;
      if (!this.canQueueWrite()) return false;
      const payload = Buffer.from(json, 'utf8');
      this.pendingBytes += payload.byteLength;
      const task: Promise<void> = this.write(filePath, payload, {
        callId: snapshot.callId,
        levelPath: snapshot.levelPath,
      }).finally(() => {
        this.pending.delete(task);
        this.pendingBytes -= payload.byteLength;
      });
      this.pending.add(task);
      return true;
    } catch (error) {
      this.safeWarn('API CTX snapshot could not be prepared', { error });
      return false;
    }
  }

  private async write(
    filePath: string,
    payload: Buffer,
    identity: { callId: string; levelPath: string },
  ): Promise<void> {
    let temporary: string | null = null;
    try {
      await mkdir(dirname(filePath), { recursive: true });
      const path = `${filePath}.${randomUUID()}.tmp`;
      const handle = await open(path, 'wx');
      temporary = path;
      try {
        await handle.writeFile(payload);
      } finally {
        await handle.close();
      }
      // Publish only a complete file. Do not touch the previous file on failure.
      await rename(path, filePath);
      temporary = null;
    } catch (error) {
      this.safeWarn('API CTX snapshot could not be written', { ...identity, filePath, error });
    } finally {
      if (temporary !== null) {
        try {
          // Only the unique temporary file successfully opened by this writer.
          await rm(temporary, { force: true });
        } catch (error) {
          this.safeWarn('API CTX temporary snapshot could not be removed', { error });
        }
      }
    }
  }
}

export function composeApiContextSnapshotCaptures(
  ...captures: readonly (ApiContextSnapshotCapture | null | undefined)[]
): ApiContextSnapshotCapture | null {
  const active = captures.filter((capture): capture is ApiContextSnapshotCapture =>
    Boolean(capture),
  );
  if (!active.length) return null;
  const prepare = (
    select: (capture: ApiContextSnapshotCapture) => ApiContextSnapshotConsumer | null,
  ): ApiContextSnapshotConsumer | null => {
    const consumers: ApiContextSnapshotConsumer[] = [];
    for (const capture of active) {
      try {
        const consume = select(capture);
        if (consume) consumers.push(consume);
      } catch {
        // One diagnostics sink cannot prevent another sink or CTX cleanup.
      }
    }
    if (!consumers.length) return null;
    return (context) => {
      for (const consume of consumers) {
        try {
          consume(context);
        } catch {
          // Isolate capture failures independently of eligibility failures.
        }
      }
    };
  };
  return {
    prepareRequest: (target) => prepare((capture) => capture.prepareRequest(target)),
    prepareLevel: (target) => prepare((capture) => capture.prepareLevel(target)),
  };
}

let configuredWriter: ApiContextSnapshotWriter | null = null;

export function configureApiContextSnapshots(settings: () => ApiContextSnapshotSettings): void {
  configuredWriter = new ApiContextSnapshotWriter({ settings });
}

export function apiContextSnapshotCapture(): ApiContextSnapshotCapture | null {
  return configuredWriter;
}
