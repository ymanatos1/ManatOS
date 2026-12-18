/** Native HTTP-middleware harness: deterministic ALS/diagnostic overlap without Express packages. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import zlib from 'node:zlib';
import { requestContextMiddleware } from '../dist/http/middleware/request-context.js';
import { requestDiagnosticsMiddleware } from '../dist/http/middleware/request-diagnostics.js';
import { apiContextRuntime } from '../dist/context/api-context-runtime.js';
import { logger } from '../dist/logging/logger.js';
import { apiRequestDiagnostics } from '../dist/debug/request-diagnostics.js';
import { config } from '../dist/config.js';
import {
  MANATOS_API_DIAGNOSTICS_HEADER,
  MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER,
  MANATOS_API_DIAGNOSTICS_ENVELOPE_VERSION,
} from '../../shared/dist/index.js';
import { createCorsMiddleware } from '../dist/http/middleware/cors.js';

class Response extends EventEmitter {
  headers = {};
  body;
  payload;
  statusCode = 200;
  headersSent = false;
  writableEnded = false;
  destroyed = false;
  jsonCalls = 0;
  sendCalls = 0;
  app = { get: () => undefined };
  getHeader(key) {
    return this.headers[key.toLowerCase()];
  }
  setHeader(key, value) {
    this.headers[key.toLowerCase()] = value;
    return this;
  }
  vary(name) {
    this.headers.vary = name;
    return this;
  }
  json(body) {
    this.jsonCalls++;
    this.body = body;
    this.emit('finish');
    return this;
  }
  send(body) {
    this.sendCalls++;
    this.payload = body;
    this.body = JSON.parse(Buffer.isBuffer(body) ? zlib.gunzipSync(body).toString('utf8') : body);
    this.emit('finish');
    return this;
  }
}
function gate() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release: () => release() };
}
function begin(marker, role = 'Admin', mode = 'true') {
  const proceed = gate();
  const req = {
    method: 'GET',
    path: '/inspect',
    header(name) {
      if (name === 'x-request-id') return 'duplicate-header';
      if (name === MANATOS_API_DIAGNOSTICS_HEADER) return mode;
      return undefined;
    },
  };
  const res = new Response();
  let owner;
  const completed = new Promise((resolve, reject) => {
    try {
      requestContextMiddleware(req, res, () =>
        requestDiagnosticsMiddleware(req, res, () => {
          if (role) req.auth = { role };
          owner = apiContextRuntime.currentOwnership();
          assert(owner, 'request scope must exist before handler');
          // Start the continuation in its real owning ALS scope. Only the gate
          // is released from the test process; no sleep or global scope reset.
          (async () => {
            await proceed.promise;
            assert.equal(apiContextRuntime.currentInternalRequestId(), owner.internalId);
            logger.info('diagnostic ' + marker, { marker, password: marker + '-private' });
            res.json({ marker });
            resolve({ owner, body: res.body });
          })().catch(reject);
        }),
      );
    } catch (error) {
      reject(error);
    }
  });
  return {
    proceed,
    completed,
    get owner() {
      return owner;
    },
    response: res,
  };
}

for (const finishFirst of ['A', 'B']) {
  test(`overlapping HTTP diagnostics with same correlation remain isolated when ${finishFirst} finishes first`, async () => {
    const a = begin('A');
    const b = begin('B');
    const results = {};
    try {
      assert.notEqual(a.owner.internalId, b.owner.internalId);
      assert.equal(apiContextRuntime.tree().getChild('api').getChildren().length, 2);
      const first = finishFirst === 'A' ? a : b;
      const second = finishFirst === 'A' ? b : a;
      first.proceed.release();
      results[finishFirst] = await first.completed;
      assert.equal(apiContextRuntime.tree().getChild('api').getChildren().length, 1);
      assert.strictEqual(
        apiContextRuntime.tree().getChild('api').getChild(`level-${second.owner.internalId}`),
        second.owner.requestNode,
      );
      second.proceed.release();
      results[finishFirst === 'A' ? 'B' : 'A'] = await second.completed;
      for (const marker of ['A', 'B']) {
        const current = results[marker];
        assert.equal(current.body.response.marker, marker);
        assert.equal(current.body.$manatosDiagnostics.requestId, 'duplicate-header');
        const entries = current.body.$manatosDiagnostics.logs.filter((x) => x.marker);
        assert.deepEqual(
          entries.map((x) => x.marker),
          [marker],
        );
        assert.equal(entries[0].password, '[REDACTED]');
        assert.ok(!JSON.stringify(current.body).includes(marker + '-private'));
      }
      assert.equal(apiContextRuntime.tree().getChild('api').getChildren().length, 0);
    } finally {
      a.proceed.release();
      b.proceed.release();
      await Promise.allSettled([a.completed, b.completed]);
    }
  });
}

for (const role of [null, 'Guest', 'User', 'Superuser']) {
  for (const mode of ['true', 'compressed']) {
    test(`diagnostic header cannot grant ${role ?? 'anonymous'} access (${mode})`, async () => {
      const request = begin('private', role, mode);
      request.proceed.release();
      const { body } = await request.completed;
      assert.deepEqual(body, { marker: 'private' });
      assert.equal(request.response.getHeader('content-encoding'), undefined);
      assert.equal(request.response.getHeader(MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER), undefined);
    });
  }
}

// Exercise the actual middleware with a response double that distinguishes
// ordinary JSON delegation from transmission of a prepared diagnostic payload.
function withResponse(mode, run, role = 'Admin') {
  const req = {
    method: 'POST',
    path: '/save',
    auth: { role },
    header(name) {
      if (name === MANATOS_API_DIAGNOSTICS_HEADER) return mode;
      if (name === 'x-request-id') return 'q3-correlation';
      return undefined;
    },
  };
  const res = new Response();
  res.statusCode = 429;
  res.setHeader('retry-after', '7');
  res.setHeader('x-manatos-transaction-id', 'transaction-identity');
  res.setHeader('content-type', 'application/json; charset=utf-8');
  try {
    requestContextMiddleware(req, res, () => {
      const owner = apiContextRuntime.currentOwnership();
      requestDiagnosticsMiddleware(req, res, () => run(res, owner));
    });
  } finally {
    res.emit('close');
  }
  return res;
}

const originalBody = Object.freeze({ success: false, code: 'RATE_LIMITED', value: '<&>' });

function assertFallback(res) {
  assert.strictEqual(res.body, originalBody);
  assert.equal(res.statusCode, 429);
  assert.equal(res.getHeader('retry-after'), '7');
  assert.equal(res.getHeader('x-manatos-transaction-id'), 'transaction-identity');
  assert.equal(res.getHeader('x-request-id'), 'q3-correlation');
  assert.equal(res.getHeader('content-type'), 'application/json; charset=utf-8');
  assert.equal(res.getHeader('content-encoding'), undefined);
  assert.equal(res.getHeader('content-length'), undefined);
  assert.equal(res.getHeader(MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER), undefined);
  assert.equal(res.getHeader('cache-control'), undefined);
  assert.equal(res.jsonCalls, 1);
  assert.equal(res.sendCalls, 0);
}

for (const mode of ['true', 'compressed']) {
  test(`Q3 ${mode}: collector setup failure delegates to the original response`, (t) => {
    const begin = apiRequestDiagnostics.begin.bind(apiRequestDiagnostics);
    t.mock.method(apiRequestDiagnostics, 'begin', (internalId, requestId) => {
      begin(internalId, requestId);
      throw new Error('injected diagnostic setup failure');
    });
    const res = withResponse(mode, (response, owner) => {
      assert.equal(apiRequestDiagnostics.complete(owner.internalId).requestId, '');
      response.json(originalBody);
    });
    assertFallback(res);
  });

  test(`Q3 ${mode}: projection failure delegates without changing headers or status`, (t) => {
    t.mock.method(apiContextRuntime, 'currentRequestSnapshot', () => {
      throw new Error('injected projection failure');
    });
    assertFallback(withResponse(mode, (response) => response.json(originalBody)));
  });

  test(`Q3 ${mode}: envelope serialization failure delegates to ordinary JSON`, (t) => {
    const complete = apiRequestDiagnostics.complete.bind(apiRequestDiagnostics);
    t.mock.method(apiRequestDiagnostics, 'complete', (...args) => ({
      ...complete(...args),
      apiContext: {
        path: '/broken',
        ctx: {
          toJSON() {
            throw new Error('diagnostic JSON');
          },
        },
      },
    }));
    assertFallback(withResponse(mode, (response) => response.json(originalBody)));
  });

  test(`Q3 ${mode}: a transmission failure is never followed by fallback`, (t) => {
    const error = new Error('injected transmission failure');
    const res = withResponse(mode, (response) => {
      t.mock.method(response, 'send', () => {
        throw error;
      });
      assert.throws(
        () => response.json(originalBody),
        (received) => received === error,
      );
      assert.equal(response.jsonCalls, 0);
      assert.equal(response.send.mock.callCount(), 1);
    });
    assert.equal(res.jsonCalls, 0);
  });

  test(`Q3 ${mode}: envelope preserves status and original business response`, () => {
    const res = withResponse(mode, (response) => response.json(originalBody));
    assert.deepEqual(res.body.response, originalBody);
    assert.equal(res.body.$manatosDiagnostics.requestId, 'q3-correlation');
    assert.equal(res.statusCode, 429);
    assert.equal(res.getHeader('retry-after'), '7');
    assert.equal(res.getHeader('x-manatos-transaction-id'), 'transaction-identity');
    assert.equal(res.getHeader('content-encoding'), mode === 'compressed' ? 'gzip' : undefined);
    if (mode === 'compressed') {
      assert.equal(Number(res.getHeader('content-length')), res.payload.byteLength);
    }
    assert.equal(res.sendCalls, 1);
    assert.equal(res.jsonCalls, 0);
  });
}

test('Q3 gzip failure leaves the ordinary response uncompressed and unchanged', (t) => {
  const mock = t.mock.method(zlib, 'gzipSync', () => {
    throw new Error('injected compression failure');
  });
  syncBuiltinESMExports();
  try {
    assertFallback(withResponse('compressed', (response) => response.json(originalBody)));
    assert.equal(mock.mock.callCount(), 1);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('Q3 plain diagnostics retain the existing Express JSON serialization settings', () => {
  const res = withResponse('true', (response) => {
    const settings = {
      'json replacer': (key, value) => (key === 'value' ? `${value}!` : value),
      'json spaces': 2,
      'json escape': true,
    };
    response.app.get = (name) => settings[name];
    response.json(originalBody);
  });
  assert.equal(res.body.response.value, '<&>!');
  assert.ok(res.payload.includes('\n  "response"'));
  assert.ok(res.payload.includes('\\u003c\\u0026\\u003e!'));
});

test('Q3 fallback does not suppress an ordinary business serialization error', (t) => {
  const businessError = new Error('ordinary business response failed');
  t.mock.method(apiContextRuntime, 'currentRequestSnapshot', () => {
    throw new Error('diagnostic failure');
  });
  // Install the ordinary JSON failure before diagnostics captures the original method.
  t.mock.method(Response.prototype, 'json', () => {
    throw businessError;
  });
  withResponse('true', (response) => {
    assert.throws(
      () => response.json(originalBody),
      (received) => received === businessError,
    );
    assert.equal(response.sendCalls, 0);
  });
});

test('Q3 closing an unsent response retires the diagnostic collector only once', (t) => {
  const complete = t.mock.method(apiRequestDiagnostics, 'complete');
  withResponse('true', (response, owner) => {
    logger.info('before-close');
    response.emit('close');
    response.emit('finish');
    response.json(originalBody);
    assert.equal(complete.mock.callCount(), 0);
    assert.equal(apiRequestDiagnostics.complete(owner.internalId).requestId, '');
    assert.equal(response.sendCalls, 0);
  });
});

test('Q3 an already committed response bypasses optional diagnostic preparation', (t) => {
  const complete = t.mock.method(apiRequestDiagnostics, 'complete');
  const res = withResponse('true', (response) => {
    response.headersSent = true;
    response.json(originalBody);
  });
  assertFallback(res);
  assert.equal(complete.mock.callCount(), 0);
});

test('Q3 preparation failure after transmission starts must not send a fallback', (t) => {
  const error = new Error('injected preparation failure after commitment');
  withResponse('true', (response) => {
    t.mock.method(apiRequestDiagnostics, 'complete', () => {
      response.headersSent = true;
      throw error;
    });
    assert.throws(
      () => response.json(originalBody),
      (received) => received === error,
    );
    assert.equal(response.jsonCalls, 0);
    assert.equal(response.sendCalls, 0);
  });
});

test('Q3 disabled diagnostics and production suppression bypass optional setup', (t) => {
  const begin = t.mock.method(apiRequestDiagnostics, 'begin', () => {
    throw new Error('must not begin');
  });
  assertFallback(withResponse('false', (response) => response.json(originalBody)));
  const previous = config.NODE_ENV;
  try {
    config.NODE_ENV = 'production';
    assertFallback(withResponse('true', (response) => response.json(originalBody)));
    assertFallback(withResponse('compressed', (response) => response.json(originalBody)));
  } finally {
    config.NODE_ENV = previous;
  }
  assert.equal(begin.mock.callCount(), 0);
});

test('Q4 collector capacity exhaustion returns the original HTTP response without wrapping', (t) => {
  t.mock.method(apiRequestDiagnostics, 'begin', () => false);
  for (const mode of ['true', 'compressed'])
    assertFallback(withResponse(mode, (response) => response.json(originalBody)));
});

test('Q4 diagnostic limits never constrain the actual business response', () => {
  const body = { success: true, data: 'α'.repeat(300_000) };
  for (const mode of ['true', 'compressed']) {
    const res = withResponse(mode, (response) => response.json(body));
    assert.deepEqual(res.body.response, body);
    assert.equal(res.body.$manatosDiagnostics.requestId, 'q3-correlation');
    assert.equal(res.jsonCalls, 0);
  }
});

test('Q5 disabled diagnostics and unauthorized HTTP responses do not project the root', (t) => {
  const snapshot = t.mock.method(apiContextRuntime, 'currentRequestSnapshot');
  for (const [mode, role] of [
    ['false', 'Admin'],
    ['true', 'User'],
    ['compressed', 'Superuser'],
  ]) {
    const res = withResponse(mode, (response) => response.json(originalBody), role);
    assert.strictEqual(res.body, originalBody);
  }
  assert.equal(snapshot.mock.callCount(), 0);
});

test('Q5 collector discarded before HTTP response does not trigger a late root projection', (t) => {
  const snapshot = t.mock.method(apiContextRuntime, 'currentRequestSnapshot');
  const res = withResponse('true', (response, owner) => {
    apiRequestDiagnostics.discard(owner.internalId);
    response.json(originalBody);
  });
  assert.deepEqual(res.body.response, originalBody);
  assert.equal(res.body.$manatosDiagnostics.apiContext, null);
  assert.equal(snapshot.mock.callCount(), 0);
});

for (const mode of ['true', 'compressed']) {
  test(`Q7 ${mode}: the existing envelope gains only an explicit response marker and private caching policy`, () => {
    const collision = { response: { data: 7 }, $manatosDiagnostics: { requestId: 'business' } };
    const res = withResponse(mode, (response) => {
      response.setHeader('cache-control', 'public, max-age=60');
      response.json(collision);
    });
    assert.deepEqual(res.body.response, collision);
    assert.deepEqual(Object.keys(res.body).sort(), ['$manatosDiagnostics', 'response']);
    assert.equal(
      res.getHeader(MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER),
      MANATOS_API_DIAGNOSTICS_ENVELOPE_VERSION,
    );
    assert.equal(res.getHeader('cache-control'), 'private, no-store');
    assert.equal(res.statusCode, 429);
    assert.equal(res.getHeader('retry-after'), '7');
  });

  test(`Q7 ${mode}: bodyless responses do not advertise a diagnostic envelope`, () => {
    for (const status of [204, 205, 304]) {
      const res = withResponse(mode, (response) => {
        response.statusCode = status;
        response.json(originalBody);
      });
      assert.equal(res.getHeader(MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER), undefined);
      assert.equal(res.getHeader('cache-control'), undefined);
      assert.equal(res.jsonCalls, 1);
      assert.equal(res.sendCalls, 0);
    }
  });
}

test('Q7 CORS exposes the response marker to allowed origins without making it a request capability', async () => {
  const cors = createCorsMiddleware((origin) => origin === 'https://allowed.example');
  const req = {
    method: 'GET',
    header(name) {
      return name === 'origin' ? 'https://allowed.example' : undefined;
    },
  };
  const res = new Response();
  let nextCalls = 0;
  await cors(req, res, () => ++nextCalls);
  assert.equal(nextCalls, 1);
  assert.ok(
    res
      .getHeader('access-control-expose-headers')
      .split(', ')
      .includes(MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER),
  );
  assert.equal(res.getHeader(MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER), undefined);

  const rejected = new Response();
  rejected.status = function (code) {
    this.statusCode = code;
    return this;
  };
  rejected.end = () => rejected;
  await cors(
    {
      method: 'OPTIONS',
      header(name) {
        return {
          origin: 'https://allowed.example',
          'access-control-request-method': 'GET',
          'access-control-request-headers': MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER,
        }[name];
      },
    },
    rejected,
    () => ++nextCalls,
  );
  assert.equal(rejected.statusCode, 403);
  assert.equal(nextCalls, 1);
});
