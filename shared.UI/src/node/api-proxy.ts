import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER,
  MANATOS_API_DIAGNOSTICS_HEADER,
} from '@manatos/shared/modern';
import { UI_API_REQUEST_TIMEOUT_MS } from '../api/transport-failure.js';
import { fetchUiHostTransport, withUiHostResponseDeadline } from './host-transport.js';

const proxyRequestHeaderNames = new Set([
  'accept',
  'accept-language',
  'authorization',
  'content-type',
  'cookie',
  MANATOS_API_DIAGNOSTICS_HEADER,
  'x-manatos-platform-id',
  'x-manatos-transaction-id',
  'x-request-id',
]);

const proxyResponseHeaderNames = new Set([
  MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER,
  'cache-control',
  'content-type',
  'etag',
  'expires',
  'location',
  'retry-after',
  'x-manatos-transaction-id',
  'x-request-id',
  'x-manatos-api-run-id',
  'x-manatos-api-internal-id',
]);

function createProxyRequestHeaders(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    const normalized = name.toLowerCase();
    if (!proxyRequestHeaderNames.has(normalized)) continue;
    if (value == null) continue;
    // Generic proxy callers may provide their own API credentials. The
    // HttpOnly UI-host session cookie, however, must never reach the API.
    if (normalized === 'cookie') {
      const forwarded = (Array.isArray(value) ? value.join('; ') : String(value))
        .split(';')
        .map((part) => part.trim())
        .filter((part) => part && !/^manatos_(?:ejs1|ng1)_auth(?:_[0-9a-f-]+)?\s*=/i.test(part));
      if (forwarded.length) headers.set(name, forwarded.join('; '));
      continue;
    }
    headers.set(name, Array.isArray(value) ? value.join(', ') : String(value));
  }
  if (!headers.has('accept')) headers.set('accept', 'application/json');
  return headers;
}

function copyProxyResponseHeaders(upstream: Response, response: ServerResponse): void {
  upstream.headers.forEach((value, name) => {
    const normalized = name.toLowerCase();
    if (!proxyResponseHeaderNames.has(normalized)) return;
    response.setHeader(name, value);
  });

  // The host's HttpOnly session is not an upstream API session. Never relay
  // API Set-Cookie headers into the trusted UI browser origin.
}

export async function proxyUiApiRequest(
  request: IncomingMessage & { originalUrl: string; body?: unknown },
  response: ServerResponse,
  apiBaseUrl: string,
): Promise<void> {
  const target = `${apiBaseUrl}${request.originalUrl}`;

  try {
    const { upstream, bytes } = await withUiHostResponseDeadline(
      response,
      UI_API_REQUEST_TIMEOUT_MS,
      async (signal) => {
        const init: RequestInit = {
          redirect: 'manual',
          method: request.method,
          headers: createProxyRequestHeaders(request),
          signal,
        };

        if (Buffer.isBuffer(request.body) && request.body.length > 0) {
          init.body = new Uint8Array(request.body);
        }

        const exchange = await fetchUiHostTransport('host-proxy', target, init);
        return {
          upstream: exchange.response,
          bytes: await exchange.read((value) => value.arrayBuffer()),
        };
      },
    );

    if (response.destroyed || response.writableEnded) return;
    response.statusCode = upstream.status;
    copyProxyResponseHeaders(upstream, response);
    response.end(request.method === 'HEAD' ? undefined : Buffer.from(bytes));
  } catch {
    if (response.destroyed || response.writableEnded) return;
    if (response.headersSent) {
      response.destroy();
      return;
    }
    // Never publish upstream headers for a failed or incomplete exchange.
    for (const name of proxyResponseHeaderNames) response.removeHeader(name);
    response.statusCode = 503;
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'application/json');
    response.end(
      JSON.stringify({
        success: false,
        errorMessage: 'API unavailable.',
        error: {
          code: 'API_UNAVAILABLE',
          message: 'API unavailable.',
          retryable: request.method === 'GET' || request.method === 'HEAD',
        },
      }),
    );
  }
}
