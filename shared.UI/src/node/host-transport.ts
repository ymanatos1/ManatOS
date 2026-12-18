import type { ServerResponse } from 'node:http';
import {
  fetchUiTransport,
  withUiRequestDeadline,
  type UiTransportSource,
} from '../api/transport-failure.js';

/** Preserve the API's canonical positive-integer throttling interval. */
export function uiRetryAfterSeconds(response: Response): number | undefined {
  const value = Number(response.headers.get('retry-after'));
  return response.status === 429 && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** Host logs contain only the canonical bounded transport diagnostic. */
export function fetchUiHostTransport(
  source: Extract<UiTransportSource, `host-${string}`>,
  url: string,
  init: RequestInit,
) {
  return fetchUiTransport(source, url, init, {
    report: (diagnostic) => console.warn('[ManatOS UI] Transport failure:', diagnostic),
  });
}

/** Bind the upstream request budget to the downstream response's lifetime.
 * IncomingMessage's close event can denote a normally consumed request body;
 * the response's close event is the relevant downstream ownership boundary.
 */
export async function withUiHostResponseDeadline<T>(
  response: ServerResponse,
  timeoutMilliseconds: number,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const owner = new AbortController();
  const disconnect = () => owner.abort(new DOMException('Client disconnected.', 'AbortError'));
  response.once('close', disconnect);
  try {
    if (response.destroyed || response.writableEnded) disconnect();
    return await withUiRequestDeadline(owner.signal, timeoutMilliseconds, operation);
  } finally {
    response.off('close', disconnect);
  }
}
