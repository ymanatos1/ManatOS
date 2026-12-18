import {
  fetchUiTransport,
  UI_BROWSER_REQUEST_TIMEOUT_MS,
  withUiRequestDeadline,
} from './transport-failure.js';
import { uiBrowserUuid } from '../browser/browser-uuid.js';
import {
  DEFAULT_API_DIAGNOSTICS_MODE,
  MANATOS_API_DIAGNOSTICS_HEADER,
  MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER,
  apiDiagnosticsModeHeaderValue,
  isApiDiagnosticsResponseEnvelope,
  type ApiDiagnosticsMode,
} from '@manatos/shared/modern';

import type { ApiRequest, ApiTransport, ApiTransportResponse } from './api-client.js';
import { apiTrafficHistory, type ApiTrafficHistory } from '../debugger/api-traffic-history.js';
import { uiBrowserApiHeaders } from '../browser/ui-platform-request.js';

export interface BrowserApiTransportOptions {
  baseUrl?: string;
  trafficHistory?: ApiTrafficHistory;
  diagnosticsMode?: ApiDiagnosticsMode;
  timeoutMilliseconds?: number;
}

function headersRecord(headers: Headers): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  headers.forEach((value, name) => {
    result[name] = value;
  });
  return Object.freeze(result);
}

export class BrowserApiTransport implements ApiTransport {
  private readonly baseUrl: string;
  private readonly history: ApiTrafficHistory;
  private readonly diagnosticsMode: ApiDiagnosticsMode;
  private readonly timeoutMilliseconds: number;

  constructor(options: BrowserApiTransportOptions = {}) {
    this.baseUrl = options.baseUrl ?? '';
    this.history = options.trafficHistory ?? apiTrafficHistory;
    this.diagnosticsMode = options.diagnosticsMode ?? DEFAULT_API_DIAGNOSTICS_MODE;
    this.timeoutMilliseconds = options.timeoutMilliseconds ?? UI_BROWSER_REQUEST_TIMEOUT_MS;
  }

  async request(request: ApiRequest): Promise<ApiTransportResponse> {
    const correlationId = uiBrowserUuid();
    const headers = uiBrowserApiHeaders(request.headers ?? {});
    headers.set('x-request-id', correlationId);
    headers.set(
      MANATOS_API_DIAGNOSTICS_HEADER,
      apiDiagnosticsModeHeaderValue(this.diagnosticsMode),
    );
    if (request.body !== undefined && !headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }

    const recording = this.history.record({
      requestId: correlationId,
      method: request.method,
      path: request.path,
      requestHeaders: headers,
      ...(request.body === undefined ? {} : { requestBody: request.body }),
    });

    try {
      const operation = async (signal: AbortSignal) => {
        const exchange = await fetchUiTransport('browser-api', `${this.baseUrl}${request.path}`, {
          method: request.method,
          headers,
          signal,
          body: request.body === undefined ? undefined : JSON.stringify(request.body),
          credentials: 'same-origin',
        });
        const { response } = exchange;

        let body: unknown = undefined;
        let diagnostics: unknown;

        if (response.status !== 204) {
          const text = await exchange.read((value) => value.text());

          if (text) {
            try {
              body = JSON.parse(text);
            } catch {
              body = text;
            }
          }
        }

        if (
          isApiDiagnosticsResponseEnvelope(
            body,
            response.headers.get(MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER),
          )
        ) {
          if (this.diagnosticsMode !== false) diagnostics = body.$manatosDiagnostics;
          body = body.response;
        }

        const responseHeaders = headersRecord(response.headers);
        return {
          exchange,
          response,
          responseHeaders,
          body,
          diagnostics,
        };
      };
      const { exchange, response, responseHeaders, body, diagnostics } = request.signal?.aborted
        ? await operation(request.signal)
        : await withUiRequestDeadline(request.signal, this.timeoutMilliseconds, operation);
      exchange.observeResponse(body);
      recording.complete({
        status: response.status,
        statusText: response.statusText,
        ok: response.ok,
        responseHeaders,
        responseBody: body,
        ...(diagnostics ? { diagnostics } : {}),
      });

      return {
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
        body,
      };
    } catch (error) {
      recording.fail(error);
      throw error;
    }
  }
}
