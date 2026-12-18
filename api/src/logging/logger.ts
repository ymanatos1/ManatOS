import { operationContext } from '@manatos/shared/node';

import { config } from '../config.js';
import { isSensitiveContextKey } from '../context/api-context-safety.js';
import { runtimeString } from '../runtime-configuration.js';
import { FileLogSink } from './file-log-sink.js';
import type { LogEntry, LogSink } from './log-sink.js';

export type LogLevel = LogEntry['level'];
export type LogFields = Record<string, unknown>;
export type LogListener = (entry: Readonly<LogEntry>, files: readonly string[]) => void;

const priorities: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  fatal: 50,
};

const excludedLogKey = /^operationTrace$/i;
const reservedLogKeys = new Set(['timestamp', 'level', 'requestId', 'message']);

/** Bound a WHOLE log event, not merely each recursive branch. A shared-reference
 * graph otherwise expands exponentially even when there is no cycle. */
const MAX_LOG_DEPTH = 24;
const MAX_LOG_VISITS = 512;
const MAX_LOG_PROPERTIES = 128;
const MAX_LOG_ARRAY = 256;
const MAX_LOG_STRING = 2_048;
const MAX_LOG_KEY = 128;
const MAX_LOG_CHARS = 16_384;
const TRUNCATED = '[Truncated]';
const UNAVAILABLE = '[Unavailable]';

type LogBudget = {
  visits: number;
  chars: number;
  seen: WeakSet<object>;
  active: WeakSet<object>;
};

function clipped(text: string, limit: LogBudget, maxLength = MAX_LOG_STRING): string {
  const allowed = Math.max(0, Math.min(maxLength, limit.chars));
  const truncated = text.length > allowed;
  const result = truncated ? `${text.slice(0, allowed)}${TRUNCATED}` : text;
  limit.chars -= Math.min(text.length, allowed);
  return result;
}

/** Never read untrusted property values through getters. Own descriptors are
 * inspected under exception containment (Proxy traps can themselves throw). */
function descriptorsOf(value: object): Array<[string, PropertyDescriptor]> | null {
  try {
    const keys = Reflect.ownKeys(value);
    const properties: Array<[string, PropertyDescriptor]> = [];
    for (const key of keys.slice(0, MAX_LOG_PROPERTIES + 1)) {
      if (typeof key !== 'string') continue;
      const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
      if (descriptor?.enumerable) properties.push([key, descriptor]);
    }
    return properties;
  } catch {
    return null;
  }
}

function sanitize(value: unknown, limit: LogBudget, key?: string, depth = 0): unknown {
  if (key && isSensitiveContextKey(key)) return '[REDACTED]';
  if (key && excludedLogKey.test(key)) return undefined;
  if (depth > MAX_LOG_DEPTH || --limit.visits < 0 || limit.chars <= 0) return TRUNCATED;
  if (typeof value === 'string') return clipped(value, limit);
  if (typeof value === 'bigint') return clipped(String(value), limit);
  if (typeof value === 'symbol') return '[Symbol]';
  if (typeof value === 'function') return '[Function]';
  if (value === null || typeof value !== 'object') return value;
  if (limit.active.has(value)) return '[Circular]';
  if (limit.seen.has(value)) return '[Reference]';
  limit.seen.add(value);
  limit.active.add(value);
  try {
    const array = Array.isArray(value);
    const error = value instanceof Error;
    const properties = descriptorsOf(value);
    if (!properties) return UNAVAILABLE;
    if (array) {
      // A native Array length descriptor is a data property, even for Proxies.
      const rawLength: unknown = Reflect.getOwnPropertyDescriptor(value, 'length')?.value;
      if (typeof rawLength !== 'number' || !Number.isSafeInteger(rawLength) || rawLength < 0) {
        return UNAVAILABLE;
      }
      const length = rawLength;
      if (length > MAX_LOG_ARRAY) return '[Truncated Array]';
      const items: unknown[] = new Array(length);
      const named: Record<string, unknown> = Object.create(null);
      let count = 0;
      for (const [childKey, descriptor] of properties) {
        if (++count > MAX_LOG_PROPERTIES || limit.visits <= 0 || limit.chars <= 0) break;
        const index =
          /^(0|[1-9][0-9]*)$/.test(childKey) && Number(childKey) < 4294967295
            ? Number(childKey)
            : null;
        if (index !== null && index >= length) continue;
        const child = sanitize(
          'value' in descriptor ? descriptor.value : '[Accessor]',
          limit,
          childKey,
          depth + 1,
        );
        if (child === undefined) continue;
        if (index === null) {
          const safeKey = clipped(childKey, limit, MAX_LOG_KEY);
          if (!Object.hasOwn(named, safeKey)) {
            Object.defineProperty(named, safeKey, {
              value: child,
              enumerable: true,
              configurable: false,
              writable: false,
            });
          }
        } else items[index] = child;
      }
      Object.freeze(items);
      return Object.keys(named).length
        ? Object.freeze({ $array: items, $properties: Object.freeze(named) })
        : items;
    }
    const result: Record<string, unknown> = Object.create(null);
    if (error) {
      // Resolve the standard error class name without evaluating inherited getters.
      let name = 'Error';
      try {
        let prototype: object | null = value;
        for (let i = 0; i < 4 && prototype; i += 1) {
          const descriptor = Reflect.getOwnPropertyDescriptor(prototype, 'name');
          if (descriptor && 'value' in descriptor && typeof descriptor.value === 'string') {
            name = descriptor.value;
            break;
          }
          prototype = Reflect.getPrototypeOf(prototype);
        }
      } catch {
        // Untrusted Error prototypes are diagnostic-only.
      }
      result.name = name;
    }
    let count = 0;
    // Native Errors put their useful message/code on non-enumerable properties.
    // Never follow inherited getters such as Error.response.
    for (const [childKey, descriptor] of properties) {
      if (++count > MAX_LOG_PROPERTIES || limit.visits <= 0 || limit.chars <= 0) break;
      if (excludedLogKey.test(childKey) || (error && childKey === 'stack')) continue;
      const child = sanitize(
        'value' in descriptor ? descriptor.value : '[Accessor]',
        limit,
        childKey,
        depth + 1,
      );
      if (child !== undefined) {
        const safeKey = clipped(childKey, limit, MAX_LOG_KEY);
        if (!Object.hasOwn(result, safeKey)) {
          Object.defineProperty(result, safeKey, {
            value: child,
            enumerable: true,
            writable: false,
            configurable: false,
          });
        }
      }
    }
    if (error) {
      // Reflect the common Error fields even though they are non-enumerable.
      for (const childKey of ['name', 'message', 'code', 'responseCode', 'response', 'command']) {
        if (Object.hasOwn(result, childKey)) continue;
        const descriptor = Reflect.getOwnPropertyDescriptor(value, childKey);
        if (!descriptor) continue;
        const child = sanitize(
          'value' in descriptor ? descriptor.value : '[Accessor]',
          limit,
          childKey,
          depth + 1,
        );
        if (child !== undefined) {
          Object.defineProperty(result, childKey, {
            value: child,
            enumerable: true,
            writable: false,
            configurable: true,
          });
        }
      }
    }
    return Object.freeze(result);
  } catch {
    return UNAVAILABLE;
  } finally {
    limit.active.delete(value);
  }
}

/** Build one immutable, bounded safe graph. Sanitization failure itself is a
 * diagnostic failure, not an error in the caller's business transaction. */
function sanitizeFields(fields: LogFields): LogFields {
  const limit: LogBudget = {
    visits: MAX_LOG_VISITS,
    chars: MAX_LOG_CHARS,
    seen: new WeakSet(),
    active: new WeakSet(),
  };
  try {
    const result = sanitize(fields, limit);
    if (!result || typeof result !== 'object' || Array.isArray(result)) return Object.freeze({});
    const clean = result as Record<string, unknown>;
    const permitted: Record<string, unknown> = Object.create(null);
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(clean))) {
      if (reservedLogKeys.has(key) || excludedLogKey.test(key)) continue;
      if ('value' in descriptor) {
        Object.defineProperty(permitted, key, {
          value: descriptor.value,
          enumerable: true,
          writable: false,
        });
      }
    }
    return Object.freeze(permitted);
  } catch {
    return Object.freeze({ diagnostic: UNAVAILABLE });
  }
}

/** Persistence destinations are independent and must never change the
 * outcome of a request, even when a sink or console formatter fails. */
const sinks: LogSink[] = [new FileLogSink()];
const listeners = new Set<LogListener>();

function effectiveConsoleMinLevel(): LogLevel {
  const configured = runtimeString('LOG_CONSOLE_MIN_LEVEL', config.LOG_CONSOLE_MIN_LEVEL ?? '');
  if (configured) return configured as LogLevel;
  return config.NODE_ENV === 'test' ? 'fatal' : 'info';
}

function write(level: LogLevel, message: string, fields: LogFields = {}): void {
  try {
    const entry: LogEntry = Object.freeze({
      ...sanitizeFields(fields),
      timestamp: new Date().toISOString(),
      level,
      requestId: operationContext.getRequestId(),
      message: typeof message === 'string' ? message.slice(0, MAX_LOG_STRING) : '[Invalid message]',
    });
    try {
      if (priorities[level] >= priorities[effectiveConsoleMinLevel()]) writeConsole(entry);
    } catch {
      // Console I/O/formatting cannot affect business operations.
    }
    const files = new Set<string>();
    for (const sink of sinks) {
      try {
        for (const file of sink.write(entry) ?? []) files.add(file);
      } catch (error) {
        // Preserve a best-effort infrastructure warning without recursion.
        try {
          console.error('[ManatOS logging] Log sink failed:', error);
        } catch {
          // Ignore console failures too.
        }
      }
    }
    const destinations = Object.freeze([...files]);
    for (const listener of listeners) {
      try {
        listener(entry, destinations);
      } catch {
        // Observers are best-effort.
      }
    }
  } catch {
    // Even pathological diagnostic values or a failed source of request metadata
    // cannot convert a logger call into an application failure.
  }
}

function writeConsole(entry: LogEntry): void {
  if (config.LOG_FORMAT === 'json') {
    const line = JSON.stringify(entry);
    if (entry.level === 'fatal' || entry.level === 'error') console.error(line);
    else if (entry.level === 'warn') console.warn(line);
    else console.log(line);
    return;
  }
  const { timestamp, level, requestId, message, ...details } = entry;
  const serializedDetails = Object.keys(details).length ? ` ${JSON.stringify(details)}` : '';
  const line = `[${timestamp}] [${level.toUpperCase()}] [${requestId}] ${message}${serializedDetails}`;
  if (level === 'fatal' || level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export const logger = {
  debug: (message: string, fields?: LogFields) => write('debug', message, fields),
  info: (message: string, fields?: LogFields) => write('info', message, fields),
  warn: (message: string, fields?: LogFields) => write('warn', message, fields),
  error: (message: string, fields?: LogFields) => write('error', message, fields),
  fatal: (message: string, fields?: LogFields) => write('fatal', message, fields),
  subscribe: (listener: LogListener): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
