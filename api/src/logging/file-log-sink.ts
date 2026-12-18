import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

import { config } from '../config.js';
import type { LogEntry, LogSink } from './log-sink.js';

const priorities: Record<LogEntry['level'], number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  fatal: 50,
};

function resolveConfiguredPath(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return resolve(process.cwd(), value);
}

/**
 * JSON-lines file sink.
 *
 * File storage is enabled purely by configured path presence. This keeps the
 * configuration symmetric with future sinks (for example a database URL).
 * Any file-system failure is best-effort and never terminates the API.
 */
export class FileLogSink implements LogSink {
  private readonly normalFile = resolveConfiguredPath(config.LOG_FILE_PATH);
  private readonly errorFile = resolveConfiguredPath(config.LOG_ERROR_FILE_PATH);
  private failureReported = false;

  constructor() {
    for (const file of new Set([this.normalFile, this.errorFile])) {
      if (!file) continue;
      try {
        mkdirSync(dirname(file), { recursive: true });
      } catch (error) {
        this.reportFailure(`Unable to create log directory for ${file}`, error);
      }
    }
  }

  write(entry: LogEntry): readonly string[] {
    const destinations = new Set<string>();
    if (this.normalFile && priorities[entry.level] >= priorities[config.LOG_FILE_MIN_LEVEL]) {
      destinations.add(this.normalFile);
    }
    if (this.errorFile && priorities[entry.level] >= priorities[config.LOG_ERROR_FILE_MIN_LEVEL]) {
      destinations.add(this.errorFile);
    }

    if (!destinations.size) return [];
    const line = `${JSON.stringify(entry)}\n`;

    // Preserve ordering and report only actual writes. Optional file logging must
    // never sleep or retry synchronously on the API event loop. Each subsequent
    // event can try again; one failed destination cannot prevent another write.
    const files = new Set<string>();
    for (const file of destinations) {
      if (this.writeFile(file, line)) files.add(basename(file));
    }
    return [...files];
  }

  private writeFile(file: string, line: string): boolean {
    try {
      this.rotateIfNeeded(file, Buffer.byteLength(line));
      appendFileSync(file, line, 'utf8');
      return true;
    } catch (error) {
      this.reportFailure(`Unable to persist server log entry to ${file}`, error);
      return false;
    }
  }

  private rotateIfNeeded(file: string, incomingBytes: number): void {
    const current = statSync(file, { throwIfNoEntry: false });
    if (!current || current.size + incomingBytes <= config.LOG_FILE_MAX_BYTES) return;

    const previous = `${file}.1`;
    rmSync(previous, { force: true });
    renameSync(file, previous);
  }

  private reportFailure(message: string, error: unknown): void {
    if (this.failureReported) return;
    this.failureReported = true;

    // Intentionally bypass the logger to avoid recursion when logging itself fails.
    try {
      console.error(`[ManatOS logging] ${message}:`, error);
    } catch {
      // A broken console must not prevent other configured file writes.
    }
  }
}
