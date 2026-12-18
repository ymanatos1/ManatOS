import { gzipSync } from 'node:zlib';

import type { RequestHandler } from 'express';

import {
  MANATOS_API_DIAGNOSTICS_HEADER,
  MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER,
  MANATOS_API_DIAGNOSTICS_ENVELOPE_VERSION,
  SysBOUserRole,
  parseApiDiagnosticsMode,
  type ApiDiagnosticsResponseEnvelope,
} from '@manatos/shared/modern';

import { config } from '../../config.js';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import { apiRequestDiagnostics } from '../../debug/request-diagnostics.js';

/**
 * Opt-in diagnostics response envelope for development/test API calls.
 *
 * The header controls three transport states only: false, true, compressed.
 * The header is not authorization. Only an authenticated administrator may
 * receive diagnostics; the route authenticates after this middleware starts.
 */
export const requestDiagnosticsMiddleware: RequestHandler = (req, res, next) => {
  const mode = parseApiDiagnosticsMode(req.header(MANATOS_API_DIAGNOSTICS_HEADER));
  if (mode === false || config.NODE_ENV === 'production') {
    next();
    return;
  }

  const requestId = String(res.getHeader('x-request-id') ?? '').trim();
  const internalId = apiContextRuntime.currentInternalRequestId();
  if (!requestId || !internalId) {
    next();
    return;
  }

  const discard = () => {
    try {
      apiRequestDiagnostics.discard(internalId);
    } catch {
      // Optional diagnostic cleanup must not interrupt the HTTP lifecycle.
    }
  };
  let admitted = false;
  try {
    admitted = apiRequestDiagnostics.begin(internalId, requestId);
    if (admitted) res.vary(MANATOS_API_DIAGNOSTICS_HEADER);
  } catch {
    discard();
    next();
    return;
  }

  if (!admitted) {
    next();
    return;
  }

  const originalJson = res.json.bind(res);
  let completed = false;
  const responseUncommitted = () => !res.headersSent && !res.writableEnded && !res.destroyed;

  res.json = ((body: unknown) => {
    if (completed) return originalJson(body);
    completed = true;
    if (
      req.auth?.role !== SysBOUserRole.Admin ||
      !responseUncommitted() ||
      req.method === 'HEAD' ||
      [204, 205, 304].includes(res.statusCode) ||
      body === undefined
    ) {
      discard();
      return originalJson(body);
    }

    let payload: string | Buffer;
    try {
      const envelope: ApiDiagnosticsResponseEnvelope = {
        $manatosDiagnostics: apiRequestDiagnostics.complete(internalId, () =>
          apiContextRuntime.currentRequestSnapshot(),
        ),
        response: body,
      };
      if (mode === 'compressed') {
        payload = gzipSync(Buffer.from(JSON.stringify(envelope), 'utf8'));
      } else {
        // Match Express JSON settings in the existing uncompressed mode. Prepare
        // the actual wire text once, rather than serialize again during send.
        const json = JSON.stringify(
          envelope,
          res.app.get('json replacer'),
          res.app.get('json spaces'),
        );
        if (typeof json !== 'string') throw new Error('Missing diagnostic JSON response');
        payload = res.app.get('json escape')
          ? json.replace(/[<>&]/g, (character) => `\\u00${character.charCodeAt(0).toString(16)}`)
          : json;
      }
    } catch (error) {
      // Only a response that has not started transmission can fall back.
      discard();
      if (!responseUncommitted()) throw error;
      return originalJson(body);
    }

    // Sending is deliberately outside the optional preparation boundary. Never
    // attempt a second response if transmission or HTTP framing itself fails.
    res.setHeader(
      MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER,
      MANATOS_API_DIAGNOSTICS_ENVELOPE_VERSION,
    );
    res.setHeader('cache-control', 'private, no-store');
    if (Buffer.isBuffer(payload)) {
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.setHeader('content-encoding', 'gzip');
      res.setHeader('content-length', String(payload.byteLength));
    } else if (!res.getHeader('content-type')) {
      res.setHeader('content-type', 'application/json; charset=utf-8');
    }
    return res.send(payload);
  }) as typeof res.json;

  const discardIfUnsent = () => {
    if (completed) return;
    completed = true;
    discard();
  };
  res.once('finish', discardIfUnsent);
  res.once('close', discardIfUnsent);

  next();
};
