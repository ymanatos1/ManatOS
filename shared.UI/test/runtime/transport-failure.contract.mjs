import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, request as httpRequest, ServerResponse } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import {
  fetchUiTransport,
  classifyUiTransportFailure,
  subscribeUiConnectivityFailure,
  UiTransportFailure,
  withUiRequestDeadline,
} from '../../dist/api/transport-failure.js';
import { BrowserApiTransport } from '../../dist/api/browser-api-transport.js';
import { ManatosApiClient } from '../../dist/api/api-client.js';
import { ApiHandler } from '../../dist/api/apiHandler.js';
import { UiBusyRuntime, resolveUiBusyCopy } from '../../dist/runtime/ui-busy-runtime.js';
import {
  MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER,
  MANATOS_API_DIAGNOSTICS_ENVELOPE_VERSION,
} from '../../../shared/dist/modern.js';
import {
  ApiTrafficHistory,
  apiTrafficHistory,
  UI_SURFACE_UPSTREAM_TRACE,
} from '../../dist/debugger/api-traffic-history.js';
import { UiBrowserAuthClient } from '../../dist/browser/auth-client.js';
import {
  reconcileApiTrafficView,
  toggleApiTrafficPause,
} from '../../dist/debugger/api-traffic/api-traffic-view.js';
import { UiBrowserAdministrationClient } from '../../dist/browser/administration-client.js';
import { createUiBrowserSurfaceResourcePort } from '../../dist/browser/surface-resource-port.js';
import { UiHostAuthApi } from '../../dist/node/auth/host-auth-api.js';
import {
  fetchUiHostTransport,
  withUiHostResponseDeadline,
} from '../../dist/node/host-transport.js';
import { AuthApiFailure, AuthWorkflows } from '../../dist/node/auth/workflows.js';
import { BrowserAuthSessions } from '../../dist/node/auth/browser-sessions.js';
import {
  createUiSurfaceResponseTrace,
  requestAuthenticatedSysBOList,
  requestAuthenticatedProviderDefinitions,
  requestAuthenticatedSysBOEntrySave,
  requestAuthenticatedSysBOPicture,
  requestAuthenticatedSysBOPictureItem,
  UiSysBOResourceFailure,
  uiPictureResourceFailure,
} from '../../dist/node/resources/sysbo-list.js';

const ID = '00000000-0000-4000-8000-000000000001';
const secret = 'PRIVATE_TRANSPORT_VALUE';
const disconnected = () =>
  new TypeError(`fetch failed ${secret}`, {
    cause: Object.assign(new Error(secret), { code: 'ECONNREFUSED' }),
  });
const unavailable = async () => {
  throw disconnected();
};
const brokenBody = (status = 200) =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.error(disconnected());
      },
    }),
    { status },
  );

async function withFetch(fetcher, run) {
  const previous = globalThis.fetch;
  globalThis.fetch = fetcher;
  try {
    await run();
  } finally {
    globalThis.fetch = previous;
  }
}

async function withHostLogs(run) {
  const previous = console.warn;
  const records = [];
  console.warn = (...args) => records.push(args);
  try {
    await run(records);
  } finally {
    console.warn = previous;
  }
}

test('canonical transport distinguishes connection failure, cancellation, timeout and HTTP rejection safely', async () => {
  const reports = [];
  let outgoing;
  await assert.rejects(
    fetchUiTransport(
      'host-auth',
      `http://user:${secret}@example.invalid/api/v1/auth/${secret}?token=${secret}`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}`, 'x-request-id': ID },
        body: secret,
      },
      {
        fetcher: async (_url, init) => {
          outgoing = init;
          throw disconnected();
        },
        report: (diagnostic) => reports.push(diagnostic),
      },
    ),
    (error) => {
      assert.ok(error instanceof UiTransportFailure);
      assert.equal(error.code, 'API_UNAVAILABLE');
      assert.deepEqual(error.diagnostic, reports[0]);
      assert.equal(error.diagnostic.requestId, ID);
      assert.equal(error.diagnostic.responseStatus, null);
      assert.equal(error.diagnostic.networkCode, 'ECONNREFUSED');
      assert.equal(error.diagnostic.phase, 'request');
      assert.equal(error.diagnostic.path, '/api/v1/auth/:value');
      assert.ok(!JSON.stringify(error).includes(secret));
      assert.ok(!error.stack.includes(secret));
      return true;
    },
  );
  assert.equal(outgoing.headers['x-request-id'], ID);
  assert.equal(outgoing.headers.authorization, `Bearer ${secret}`);
  assert.deepEqual(classifyUiTransportFailure(new DOMException(secret, 'AbortError')), {
    kind: 'aborted',
  });
  assert.deepEqual(classifyUiTransportFailure(new DOMException(secret, 'TimeoutError')), {
    kind: 'timeout',
  });
  assert.deepEqual(
    classifyUiTransportFailure(
      Object.assign(new Error(secret), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
    ),
    { kind: 'timeout', networkCode: 'UND_ERR_CONNECT_TIMEOUT' },
  );
  assert.deepEqual(classifyUiTransportFailure(Object.assign(new Error(secret), { code: secret })), {
    kind: 'unavailable',
  });
  const controller = new AbortController();
  controller.abort(secret);
  assert.equal(classifyUiTransportFailure(secret, controller.signal).kind, 'aborted');
  await assert.rejects(
    fetchUiTransport(
      'browser-api',
      '/api/v1/SysUsers',
      {},
      {
        fetcher: unavailable,
        report: () => {
          throw new Error(secret);
        },
      },
    ),
    { code: 'API_UNAVAILABLE' },
  );
  const denied = await fetchUiTransport(
    'browser-api',
    '/api/v1/SysUsers',
    {},
    {
      fetcher: async (_url, init) => {
        assert.match(new Headers(init.headers).get('x-request-id'), /^[0-9a-f-]{36}$/i);
        return Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 });
      },
      report: () => assert.fail('HTTP rejection is not a transport failure'),
    },
  );
  assert.equal(denied.response.status, 403);
  assert.equal((await denied.read((value) => value.json())).error.code, 'FORBIDDEN');
});

test('COM-02 request deadlines retire on settlement and preserve the first cancellation reason', async () => {
  const owner = new AbortController();
  let completedSignal;
  assert.equal(
    await withUiRequestDeadline(owner.signal, 5, async (signal) => {
      completedSignal = signal;
      return 42;
    }),
    42,
  );
  owner.abort();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(completedSignal.aborted, false);
  await assert.rejects(
    withUiRequestDeadline(owner.signal, 5, async () => assert.fail('Retired owner dispatched')),
    { name: 'AbortError' },
  );
  const next = new AbortController();
  let timedSignal;
  await assert.rejects(
    withUiRequestDeadline(next.signal, 5, async (signal) => {
      timedSignal = signal;
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
      return 'late success';
    }),
    { name: 'TimeoutError' },
  );
  next.abort();
  assert.equal(timedSignal.reason.name, 'TimeoutError');
  const cancelling = new AbortController();
  await assert.rejects(
    withUiRequestDeadline(cancelling.signal, 1_000, async () => {
      cancelling.abort();
      throw disconnected();
    }),
    { name: 'AbortError' },
  );
});

test('R2 one active deadline per exchange, including a transport nested in a bootstrap budget', async () => {
  const api = new BrowserApiTransport({
    trafficHistory: new ApiTrafficHistory(),
    timeoutMilliseconds: 5,
  });
  let outerSignal;
  await withUiRequestDeadline(undefined, 1_000, async (signal) => {
    outerSignal = signal;
    await withFetch(
      async (_url, init) => {
        assert.equal(init.signal, signal);
        await new Promise((resolve) => setTimeout(resolve, 25));
        assert.equal(init.signal.aborted, false);
        return Response.json({ success: true, data: 7 });
      },
      async () => {
        assert.equal((await api.request({ method: 'GET', path: '/health', signal })).body.data, 7);
      },
    );
  });
  // Retired deadline signals are ordinary owners, not permanent exemptions.
  await withUiRequestDeadline(outerSignal, 1_000, async (signal) => {
    assert.notEqual(signal, outerSignal);
  });
});

test(
  'R2/R3 actual HTTP browser exchanges bound both phases and never replay timed-out mutations',
  {
    timeout: 20_000,
  },
  async () => {
    const requests = [];
    let scenario = 'headers';
    const server = createServer((request, response) => {
      requests.push({ path: request.url, method: request.method });
      request.resume();
      if (request.url.endsWith('/csrf') && !scenario.startsWith('csrf-')) {
        response.end(JSON.stringify({ success: true, data: { csrfToken: 'csrf' } }));
        return;
      }
      if (scenario.endsWith('body')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.write('{"success":true,');
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const nativeFetch = globalThis.fetch;
    const loopback = (url, init) => nativeFetch(new URL(url, base), init);
    const timeout = 500;
    const history = new ApiTrafficHistory();
    const api = new ManatosApiClient(
      new BrowserApiTransport({ trafficHistory: history, timeoutMilliseconds: timeout }),
    );
    const auth = new UiBrowserAuthClient('/_manatos/auth', timeout);
    const admin = new UiBrowserAdministrationClient('/_manatos/auth/admin', timeout, timeout);
    const port = createUiBrowserSurfaceResourcePort(loopback, undefined, timeout, timeout);
    const busy = new UiBusyRuntime(0);
    const flow = new ApiHandler(api, auth, { withBusy: busy.run.bind(busy) });
    const save = {
      kind: 'sysbo.entry-save',
      entityKey: 'sys-applications',
      payload: { recordId: null },
    };
    let hints = 0;
    const unsubscribe = subscribeUiConnectivityFailure(() => ++hints);
    try {
      await withFetch(loopback, async () => {
        const csrf = '/_manatos/auth/csrf';
        const users = '/api/v1/SysUsers';
        const cases = [
          ['headers', () => flow.get(users), 'REQUEST_TIMEOUT', [users]],
          ['body', () => flow.post(users, { name: 'Owner' }), 'REQUEST_TIMEOUT', [users]],
          [
            'csrf-headers',
            () => port.request(save),
            'CSRF_UNAVAILABLE',
            [csrf],
            'rejected-before-dispatch',
          ],
          [
            'csrf-body',
            () => port.request(save),
            'CSRF_UNAVAILABLE',
            [csrf],
            'rejected-before-dispatch',
          ],
          [
            'body',
            () => port.request(save),
            'UI_HOST_UNAVAILABLE',
            [csrf, '/_manatos/auth/resources/entry-save/sys-applications'],
            'unknown',
          ],
          [
            'headers',
            () => port.request({ kind: 'sysbo.entry', entityKey: 'sys-users', recordId: ID }),
            'UI_HOST_UNAVAILABLE',
            ['/_manatos/auth/resources/entry/sys-users/' + ID],
          ],
          [
            'csrf-headers',
            () => admin.addStorageConfiguration({ name: 'New' }),
            'HOST_UNAVAILABLE',
            [csrf],
          ],
          [
            'body',
            () => admin.addStorageConfiguration({ name: 'New' }),
            'HOST_UNAVAILABLE',
            [csrf, '/_manatos/auth/admin/storage/configurations'],
          ],
          [
            'body',
            () => flow.register('Owner', 'owner@example.test', 'password', 'password'),
            'UI_HOST_UNAVAILABLE',
            [csrf, '/_manatos/auth/register/email'],
          ],
          [
            'headers',
            () => auth.providerCredentialTestStatus(ID),
            'UI_HOST_UNAVAILABLE',
            ['/_manatos/auth/credential-tests/' + ID],
          ],
        ];
        for (const [mode, run, code, paths, execution] of cases) {
          scenario = mode;
          const start = requests.length;
          const initialHints = hints;
          await assert.rejects(run(), (error) => {
            assert.equal(error.code, code);
            const failure = error instanceof UiTransportFailure ? error : error.cause;
            assert.ok(failure instanceof UiTransportFailure);
            assert.equal(failure.diagnostic.kind, 'timeout');
            assert.equal(
              failure.diagnostic.phase,
              mode.endsWith('body') ? 'response-body' : 'request',
            );
            assert.equal(failure.diagnostic.responseStatus, mode.endsWith('body') ? 200 : null);
            if (execution) assert.equal(error.execution, execution);
            return true;
          });
          assert.deepEqual(
            requests.slice(start).map((entry) => entry.path),
            paths,
          );
          assert.equal(hints, initialHints + 1);
          assert.equal(busy.snapshot().activeCount, 0);
        }
        assert.equal(
          requests.filter((entry) => entry.path === users && entry.method === 'POST').length,
          1,
        );
        assert.equal(
          history.entries().filter((entry) => entry.transportFailure?.kind === 'timeout').length,
          2,
        );
      });
    } finally {
      unsubscribe();
      apiTrafficHistory.clear();
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
    }
  },
);

test('R3 Flow owner cancellation is distinct from transport timeout and releases its busy lease', async () => {
  const owner = new AbortController();
  const history = new ApiTrafficHistory();
  const busy = new UiBusyRuntime(0);
  const api = new ManatosApiClient(
    new BrowserApiTransport({ trafficHistory: history, timeoutMilliseconds: 1_000 }),
  );
  const flow = new ApiHandler(api, new UiBrowserAuthClient(), { withBusy: busy.run.bind(busy) });
  let requests = 0;
  let hints = 0;
  const unsubscribe = subscribeUiConnectivityFailure(() => ++hints);
  try {
    await withFetch(
      async (_url, init) => {
        ++requests;
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
          owner.abort(new Error('retired owner'));
        });
      },
      async () => {
        await assert.rejects(flow.get('/api/v1/SysUsers', { signal: owner.signal }), {
          code: 'REQUEST_ABORTED',
        });
        await assert.rejects(flow.get('/api/v1/SysUsers', { signal: owner.signal }), {
          code: 'REQUEST_ABORTED',
        });
        assert.equal(requests, 1);
        assert.equal(hints, 0);
        assert.equal(busy.snapshot().activeCount, 0);
        assert.ok(history.entries().every((entry) => entry.transportFailure.kind === 'aborted'));
      },
    );
  } finally {
    unsubscribe();
  }
});

test('R2 a Save retired by a synchronous history observer never reaches dispatch', async () => {
  apiTrafficHistory.clear();
  let current = true;
  const calls = [];
  const port = createUiBrowserSurfaceResourcePort(async (url) => {
    calls.push(url);
    assert.ok(url.endsWith('/csrf'), 'Retired Save must not dispatch');
    return Response.json({ success: true, data: { csrfToken: 'csrf' } });
  });
  const unsubscribe = apiTrafficHistory.subscribe(() => {
    if (apiTrafficHistory.entries().some((entry) => entry.path.includes('/entry-save/')))
      current = false;
  });
  try {
    await assert.rejects(
      port.request(
        { kind: 'sysbo.entry-save', entityKey: 'sys-applications', payload: { recordId: null } },
        { shouldContinue: () => current },
      ),
      { code: 'SAVE_CONTINUATION_CANCELLED', execution: 'rejected-before-dispatch' },
    );
    assert.deepEqual(calls, ['/_manatos/auth/csrf']);
    assert.ok(apiTrafficHistory.entries().every((entry) => entry.state !== 'pending'));
  } finally {
    unsubscribe();
    apiTrafficHistory.clear();
  }
});

test('COM-06 retired downstream responses cannot dispatch an upstream request', async () => {
  const response = new ServerResponse({ method: 'GET', httpVersionMajor: 1, httpVersionMinor: 1 });
  response.destroy();
  const listeners = response.listenerCount('close');
  await assert.rejects(
    withUiHostResponseDeadline(response, 1000, async () =>
      assert.fail('Retired response dispatched'),
    ),
    { name: 'AbortError' },
  );
  assert.equal(response.listenerCount('close'), listeners);
});

test(
  'COM-06 real HTTP host deadline and downstream disconnect retire both upstream phases',
  {
    timeout: 20_000,
  },
  async (t) => {
    await withHostLogs(async (records) => {
      const cases = [
        { path: '/success', mode: 'success' },
        { path: '/timeout-headers', mode: 'headers', kind: 'timeout', phase: 'request' },
        { path: '/timeout-body', mode: 'body', kind: 'timeout', phase: 'response-body' },
        { path: '/disconnect-headers', mode: 'headers', kind: 'aborted', phase: 'request' },
        { path: '/disconnect-body', mode: 'body', kind: 'aborted', phase: 'response-body' },
      ];
      const requests = new Map(
        cases.map((scenario) => [
          scenario.path,
          {
            ...scenario,
            started: Promise.withResolvers(),
            headers: Promise.withResolvers(),
            closed: Promise.withResolvers(),
            completed: Promise.withResolvers(),
            dispatches: 0,
          },
        ]),
      );
      const upstream = createServer(async (req, res) => {
        const scenario = requests.get(req.url);
        scenario.dispatches++;
        res.once('close', scenario.closed.resolve);
        let body = '';
        for await (const chunk of req) body += chunk;
        scenario.started.resolve();
        if (scenario.mode === 'success') {
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(body);
        } else if (scenario.mode === 'body') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.write('{');
        }
      });
      const proxy = createServer(async (req, res) => {
        const scenario = requests.get(req.url);
        const before = res.listeners('close');
        let signal;
        let failure;
        let body = '';
        for await (const chunk of req) body += chunk;
        try {
          const result = await withUiHostResponseDeadline(
            res,
            scenario.kind === 'timeout' ? 1000 : 5000,
            async (currentSignal) => {
              signal = currentSignal;
              const exchange = await fetchUiHostTransport(
                'host-proxy',
                `http://127.0.0.1:${upstream.address().port}${req.url}`,
                {
                  method: req.method,
                  body,
                  signal,
                  headers: { 'content-type': 'application/json' },
                },
              );
              scenario.headers.resolve();
              return {
                status: exchange.response.status,
                body: await exchange.read((value) => value.text()),
              };
            },
          );
          if (!res.destroyed && !res.writableEnded) {
            res.statusCode = result.status;
            res.end(result.body);
          }
        } catch (error) {
          failure = error;
          if (!res.destroyed && !res.writableEnded) {
            res.statusCode = 503;
            res.end();
          }
        } finally {
          scenario.completed.resolve({
            signal,
            failure,
            leaked: res.listeners('close').filter((listener) => !before.includes(listener)),
          });
        }
      });
      t.after(async () => {
        proxy.closeAllConnections();
        upstream.closeAllConnections();
        await Promise.all([
          new Promise((resolve) => proxy.close(resolve)),
          new Promise((resolve) => upstream.close(resolve)),
        ]);
      });
      upstream.listen(0, '127.0.0.1');
      await once(upstream, 'listening');
      proxy.listen(0, '127.0.0.1');
      await once(proxy, 'listening');
      const base = `http://127.0.0.1:${proxy.address().port}`;
      for (const scenario of requests.values()) {
        const reply = Promise.withResolvers();
        const client = httpRequest(`${base}${scenario.path}`, { method: 'POST' }, async (res) => {
          let body = '';
          for await (const chunk of res) body += chunk;
          reply.resolve({ status: res.statusCode, body });
        });
        client.on('error', () => reply.resolve(null));
        client.end('{"value":1}');
        await scenario.started.promise;
        if (scenario.kind === 'aborted') {
          if (scenario.phase === 'response-body') await scenario.headers.promise;
          client.destroy();
        }
        const result = await scenario.completed.promise;
        await scenario.closed.promise;
        const answer = await reply.promise;
        assert.equal(scenario.dispatches, 1, scenario.path);
        assert.deepEqual(result.leaked, [], scenario.path);
        if (!scenario.kind) {
          assert.deepEqual(answer, { status: 201, body: '{"value":1}' });
          assert.equal(result.signal.aborted, false);
          assert.equal(result.failure, undefined);
        } else {
          assert.ok(result.failure instanceof UiTransportFailure);
          assert.equal(result.failure.diagnostic.kind, scenario.kind);
          assert.equal(result.failure.diagnostic.phase, scenario.phase);
          assert.equal(
            result.failure.diagnostic.responseStatus,
            scenario.phase === 'request' ? null : 200,
          );
          assert.equal(result.signal.aborted, true);
          assert.equal(answer?.status ?? null, scenario.kind === 'timeout' ? 503 : null);
        }
      }
      assert.deepEqual(
        records.map((record) => record[1].kind),
        ['timeout', 'timeout', 'aborted', 'aborted'],
      );
    });
  },
);

test('COM-02 intentional cancellation never dispatches or publishes obsolete responses', async () => {
  const cancelled = new AbortController();
  cancelled.abort();
  let hints = 0;
  const unsubscribe = subscribeUiConnectivityFailure(() => hints++);
  try {
    await assert.rejects(
      fetchUiTransport(
        'browser-api',
        '/api/v1/test',
        { signal: cancelled.signal },
        { fetcher: async () => assert.fail('Cancelled request dispatched') },
      ),
      (error) => error.code === 'REQUEST_ABORTED' && error.diagnostic.responseStatus === null,
    );
    assert.equal(
      classifyUiTransportFailure(new DOMException(secret, 'TimeoutError'), cancelled.signal).kind,
      'aborted',
    );
    const headersOwner = new AbortController();
    let bodyCancelled = false;
    await assert.rejects(
      fetchUiTransport(
        'browser-api',
        '/api/v1/test',
        { signal: headersOwner.signal },
        {
          fetcher: async () => {
            headersOwner.abort();
            return new Response(
              new ReadableStream({
                cancel: () => {
                  bodyCancelled = true;
                },
              }),
            );
          },
        },
      ),
      (error) => error.code === 'REQUEST_ABORTED' && error.diagnostic.responseStatus === 200,
    );
    assert.equal(bodyCancelled, true);
    const bodyOwner = new AbortController();
    const exchange = await fetchUiTransport(
      'browser-api',
      '/api/v1/test',
      { signal: bodyOwner.signal },
      { fetcher: async () => Response.json({ success: true }) },
    );
    await assert.rejects(
      exchange.read(async (response) => {
        const body = await response.json();
        bodyOwner.abort();
        return body;
      }),
      (error) => error.code === 'REQUEST_ABORTED' && error.diagnostic.phase === 'response-body',
    );
    assert.equal(hints, 0);
  } finally {
    unsubscribe();
  }
});

test('COM-02 probes bypass caches at the canonical boundary without changing ordinary requests', async () => {
  for (const [source, url, cache] of [
    ['browser-api', '/health', 'no-store'],
    ['browser-api', 'http://api.example/api/v1/public/ui-bootstrap', 'no-store'],
    ['host-proxy', 'http://api.example/health', 'no-store'],
    ['browser-api', '/api/v1/test', 'default'],
  ]) {
    const exchange = await fetchUiTransport(
      source,
      url,
      { cache: 'default' },
      {
        fetcher: async (_url, init) => {
          assert.equal(init.cache, cache);
          return Response.json({ success: true });
        },
      },
    );
    await exchange.read((response) => response.json());
  }
  const hostile = {
    get name() {
      throw new Error(secret);
    },
    get code() {
      throw new Error(secret);
    },
  };
  assert.deepEqual(classifyUiTransportFailure(hostile), { kind: 'unavailable' });
});

test('body stream failure records the received status; malformed JSON remains a protocol error', async () => {
  const reports = [];
  const exchange = await fetchUiTransport(
    'browser-api',
    '/api/v1/SysUsers',
    {},
    {
      fetcher: async () => brokenBody(),
      report: (diagnostic) => reports.push(diagnostic),
    },
  );
  await assert.rejects(
    exchange.read((value) => value.json()),
    (error) => {
      assert.ok(error instanceof UiTransportFailure);
      assert.equal(error.diagnostic.responseStatus, 200);
      assert.equal(error.diagnostic.phase, 'response-body');
      assert.equal(error.diagnostic.requestId, exchange.requestId);
      return true;
    },
  );
  assert.equal(reports.length, 1);
  const malformed = await fetchUiTransport(
    'browser-api',
    '/api/v1/SysUsers',
    {},
    {
      fetcher: async () => new Response('invalid JSON'),
      report: () => assert.fail(),
    },
  );
  await assert.rejects(
    malformed.read((value) => value.json()),
    SyntaxError,
  );
});

test('browser API history records safe diagnostics and preserves authoritative HTTP statuses', async () => {
  const history = new ApiTrafficHistory();
  const api = new BrowserApiTransport({ trafficHistory: history });
  const request = { method: 'GET', path: '/api/v1/SysUsers' };
  await withFetch(unavailable, async () => {
    await assert.rejects(api.request(request), { code: 'API_UNAVAILABLE' });
    const entry = history.entries()[0];
    assert.equal(entry.state, 'failed');
    assert.equal(entry.status, null);
    assert.equal(entry.transportFailure.requestId, entry.requestId);
    assert.equal(entry.transportFailure.networkCode, 'ECONNREFUSED');
    assert.ok(!JSON.stringify(entry).includes(secret));
  });
  await withFetch(
    async () => brokenBody(),
    async () => {
      await assert.rejects(api.request(request), { code: 'API_UNAVAILABLE' });
      const entry = history.entries().at(-1);
      assert.equal(entry.state, 'failed');
      assert.equal(entry.status, 200);
      assert.equal(entry.transportFailure.phase, 'response-body');
    },
  );
  await withFetch(
    async () => Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 }),
    async () => {
      const response = await api.request(request);
      assert.equal(response.status, 403);
      assert.equal(response.body.error.code, 'FORBIDDEN');
      assert.equal(history.entries().at(-1).state, 'completed');
    },
  );
});

test('Q1 recorder failures never replace browser responses or original transport failures', async () => {
  const history = new ApiTrafficHistory();
  const api = new BrowserApiTransport({ trafficHistory: history });
  const request = { method: 'GET', path: '/api/v1/SysUsers' };
  let hints = 0;
  const unsubscribe = subscribeUiConnectivityFailure(() => ++hints);
  try {
    for (const stage of ['begin', 'complete', 'fail']) {
      const original = history[stage];
      history[stage] = () => {
        throw new Error(secret);
      };
      try {
        await withFetch(
          async () => Response.json({ data: 7 }, { status: 201 }),
          async () => {
            const result = await api.request(request);
            assert.equal(result.status, 201);
            assert.deepEqual(result.body, { data: 7 });
          },
        );
        assert.equal(hints, 0);
        assert.ok(history.entries().every((entry) => entry.state !== 'pending'));
        await withFetch(unavailable, async () => {
          await assert.rejects(api.request(request), { code: 'API_UNAVAILABLE' });
        });
        assert.equal(hints, 1);
        hints = 0;
        assert.ok(history.entries().every((entry) => entry.state !== 'pending'));
      } finally {
        history[stage] = original;
      }
    }
  } finally {
    unsubscribe();
  }
});

test('Q1 malformed optional diagnostics and transaction paths do not obscure a valid response', async () => {
  const history = new ApiTrafficHistory();
  const api = new BrowserApiTransport({ trafficHistory: history });
  const unsubscribe = history.subscribe(() => {
    throw new Error(secret);
  });
  try {
    await withFetch(
      async () =>
        Response.json(
          {
            $manatosDiagnostics: { requestId: ID, logs: [null] },
            response: { data: 7 },
          },
          {
            headers: {
              [MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER]: MANATOS_API_DIAGNOSTICS_ENVELOPE_VERSION,
            },
          },
        ),
      async () => {
        const result = await api.request({ method: 'GET', path: '/api/v1/transactions/%ZZ' });
        assert.deepEqual(result.body, { data: 7 });
      },
    );
    const entry = history.entries()[0];
    assert.equal(entry.state, 'completed');
    assert.equal(entry.transactionId, undefined);
    assert.equal(entry.diagnostics, undefined);
    assert.deepEqual(entry.responseBody, { data: 7 });
    await withFetch(
      async () => Response.json({ data: 8 }),
      async () => {
        await api.request({ method: 'GET', path: '/api/v1/transactions/tx%2D1' });
      },
    );
    assert.equal(history.entries().at(-1).transactionId, 'tx-1');
  } finally {
    unsubscribe();
  }
});

test('Q1 failed Surface recording preserves Save, authoritative rejection and unknown outcome', async () => {
  const request = {
    kind: 'sysbo.entry-save',
    entityKey: 'sys-applications',
    payload: { recordId: null },
  };
  let mutations = 0;
  let hints = 0;
  const unsubscribe = subscribeUiConnectivityFailure(() => ++hints);
  apiTrafficHistory.clear();
  try {
    for (const stage of ['begin', 'complete', 'fail']) {
      const original = apiTrafficHistory[stage];
      apiTrafficHistory[stage] = () => {
        throw new Error(secret);
      };
      try {
        const port = (respond) =>
          createUiBrowserSurfaceResourcePort(async (url) => {
            if (url.endsWith('/csrf')) return Response.json({ data: { csrfToken: 'csrf' } });
            ++mutations;
            return respond();
          });
        assert.deepEqual(
          await port(() => Response.json({ success: true, data: { recordId: ID } })).request(
            request,
          ),
          { recordId: ID },
        );
        await assert.rejects(
          port(() =>
            Response.json(
              { success: false, error: { code: 'FORBIDDEN', execution: 'rejected' } },
              { status: 403 },
            ),
          ).request(request),
          { code: 'FORBIDDEN', status: 403, execution: 'rejected' },
        );
        assert.equal(hints, 0);
        await assert.rejects(port(unavailable).request(request), {
          code: 'UI_HOST_UNAVAILABLE',
          execution: 'unknown',
        });
        assert.equal(hints, 1);
        hints = 0;
        assert.ok(apiTrafficHistory.entries().every((entry) => entry.state !== 'pending'));
      } finally {
        apiTrafficHistory[stage] = original;
      }
    }
    assert.equal(mutations, 9);
  } finally {
    unsubscribe();
    apiTrafficHistory.clear();
  }
});

test('Q1 malformed upstream diagnostics do not block later traces or the Surface response', async () => {
  apiTrafficHistory.clear();
  try {
    const port = createUiBrowserSurfaceResourcePort(async () =>
      Response.json({
        success: true,
        data: { value: 7 },
        [UI_SURFACE_UPSTREAM_TRACE]: [
          {
            method: 'GET',
            path: '/api/v1/transactions/%ZZ',
            status: 200,
            diagnostics: { requestId: ID, logs: [null] },
          },
          { method: 'GET', path: '/api/v1/SysUsers', status: 200 },
        ],
      }),
    );
    assert.deepEqual(
      await port.request({ kind: 'sysbo.entry', entityKey: 'sys-users', recordId: ID }),
      { value: 7 },
    );
    const entries = apiTrafficHistory.entries();
    assert.equal(entries.length, 3);
    assert.ok(entries.every((entry) => entry.state === 'completed'));
    assert.equal(entries[1].diagnostics, undefined);
    assert.equal(entries[2].path, '/api/v1/SysUsers');
  } finally {
    apiTrafficHistory.clear();
  }
});

test('browser authentication and administration retain domain contracts and safe transport causes', async () => {
  const auth = new UiBrowserAuthClient();
  const admin = new UiBrowserAdministrationClient();
  for (const fetcher of [unavailable, async () => brokenBody()]) {
    await withFetch(fetcher, async () => {
      await assert.rejects(auth.session(), (error) => {
        assert.equal(error.code, 'UI_HOST_UNAVAILABLE');
        assert.equal(error.status, 503);
        assert.ok(error.cause instanceof UiTransportFailure);
        return true;
      });
      await assert.rejects(admin.configurations(), (error) => {
        assert.equal(error.code, 'HOST_UNAVAILABLE');
        assert.equal(error.status, 503);
        assert.ok(error.cause instanceof UiTransportFailure);
        return true;
      });
    });
  }
  await withFetch(
    async () => Response.json({ success: false, error: { code: 'FORBIDDEN' } }, { status: 403 }),
    async () => {
      await assert.rejects(auth.session(), { code: 'FORBIDDEN', status: 403 });
      await assert.rejects(admin.configurations(), { code: 'FORBIDDEN', status: 403 });
    },
  );
  await withFetch(
    async () => new Response('invalid'),
    async () => {
      await assert.rejects(auth.session(), { code: 'INVALID_RESPONSE', status: 502 });
      await assert.rejects(admin.configurations(), { code: 'INVALID_RESPONSE', status: 502 });
    },
  );
  await withFetch(
    async () => {
      throw new DOMException(secret, 'AbortError');
    },
    async () => {
      await assert.rejects(auth.session(), { name: 'AbortError', code: 'REQUEST_ABORTED' });
      await assert.rejects(admin.configurations(), { name: 'AbortError', code: 'REQUEST_ABORTED' });
    },
  );
});

test('COM-08 session reads are bounded across headers and body and retain safe transport causes', async () => {
  let phase = 'headers';
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    if (phase === 'headers') return;
    response.writeHead(200, { 'content-type': 'application/json' });
    if (phase === 'body') response.write('{"success":true,');
    else response.end(JSON.stringify({ success: true, data: { status: 'anonymous' } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const auth = new UiBrowserAuthClient(`http://127.0.0.1:${server.address().port}/auth`, 1000);
    for (const [mode, read, path] of [
      ['headers', () => auth.session(), '/auth/session'],
      ['body', () => auth.verifySession(), '/auth/session?view=session'],
    ]) {
      phase = mode;
      const previous = requests.length;
      await assert.rejects(read(), (error) => {
        assert.equal(error.code, 'UI_HOST_UNAVAILABLE');
        assert.equal(error.status, 503);
        assert.ok(error.cause instanceof UiTransportFailure);
        assert.equal(error.cause.diagnostic.kind, 'timeout');
        assert.equal(
          error.cause.diagnostic.phase,
          mode === 'headers' ? 'request' : 'response-body',
        );
        assert.equal(error.cause.diagnostic.responseStatus, mode === 'headers' ? null : 200);
        return true;
      });
      assert.deepEqual(requests.slice(previous), [path]);
    }
    phase = 'healthy';
    assert.deepEqual(await auth.session(), { status: 'anonymous' });
    assert.deepEqual(await auth.verifySession(), { status: 'anonymous' });
    assert.equal(requests.length, 4);
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
});

test('COM-08 recovery Sign Out bounds CSRF and POST without replaying an uncertain mutation', async () => {
  let phase = 'csrf';
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    if (request.url === '/auth/csrf') {
      if (phase === 'csrf') return;
      response.end(JSON.stringify({ success: true, data: { csrfToken: 'csrf' } }));
      return;
    }
    if (phase === 'post') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"success":true,');
      return;
    }
    if (phase === 'malformed') {
      response.end(JSON.stringify({ success: true, data: {} }));
      return;
    }
    response.end(JSON.stringify({ success: true, data: { status: 'anonymous' } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const auth = new UiBrowserAuthClient(`http://127.0.0.1:${server.address().port}/auth`, 1000);
    await assert.rejects(auth.signOut(), { code: 'UI_HOST_UNAVAILABLE', status: 503 });
    assert.deepEqual(requests, ['/auth/csrf']);
    phase = 'post';
    await assert.rejects(auth.signOut(), (error) => {
      assert.equal(error.code, 'UI_HOST_UNAVAILABLE');
      assert.equal(error.cause.diagnostic.kind, 'timeout');
      assert.equal(error.cause.diagnostic.phase, 'response-body');
      return true;
    });
    assert.deepEqual(requests, ['/auth/csrf', '/auth/csrf', '/auth/signout']);
    phase = 'malformed';
    await assert.rejects(auth.signOut(), { code: 'INVALID_RESPONSE', status: 502 });
    assert.deepEqual(requests, ['/auth/csrf', '/auth/csrf', '/auth/signout', '/auth/signout']);
    phase = 'healthy';
    await auth.signOut();
    assert.equal(requests.length, 5);
    assert.equal(requests.at(-1), '/auth/signout');
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
});

test('COM-08 tracked Sign In is bounded and CSRF retry requires an authoritative pre-dispatch rejection', async () => {
  const auth = new UiBrowserAuthClient('/_manatos/auth', 100);
  const requests = [];
  let phase = 'timeout';
  await withFetch(
    async (url, init) => {
      requests.push(url);
      if (url.endsWith('/csrf'))
        return Response.json({ success: true, data: { csrfToken: 'csrf' } });
      assert.equal(init.method, 'POST');
      if (phase === 'timeout') {
        return new Promise((resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
        });
      }
      if (phase === 'uncertain-csrf')
        return Response.json({ success: false, error: { code: 'CSRF_INVALID' } }, { status: 503 });
      return Response.json({
        success: true,
        data: {
          user: { id: ID, name: 'Owner', role: 'User' },
          csrfToken: 'new-csrf',
        },
      });
    },
    async () => {
      await assert.rejects(auth.signIn('Owner', 'secret'), (error) => {
        assert.equal(error.code, 'UI_HOST_UNAVAILABLE');
        assert.equal(error.cause.diagnostic.kind, 'timeout');
        return true;
      });
      assert.deepEqual(
        requests.map((url) => url.split('/').at(-1)),
        ['csrf', 'signin'],
      );
      phase = 'uncertain-csrf';
      await assert.rejects(auth.signIn('Owner', 'secret'), { code: 'CSRF_INVALID', status: 503 });
      assert.deepEqual(
        requests.map((url) => url.split('/').at(-1)),
        ['csrf', 'signin', 'csrf', 'signin'],
      );
      phase = 'healthy';
      assert.deepEqual(await auth.signIn('Owner', 'secret'), {
        id: ID,
        name: 'Owner',
        role: 'User',
      });
      assert.equal(requests.length, 6);
    },
  );
});

test('COM-08 both session read views reject malformed success documents without inferring expiry', async () => {
  const auth = new UiBrowserAuthClient();
  const valid = {
    status: 'authenticated',
    user: { id: ID, name: 'Owner', role: 'User' },
    authMethod: 'password',
    expiresAt: Date.now() + 60_000,
  };
  for (const invalid of [
    null,
    {},
    { status: 'unknown' },
    { ...valid, user: { name: 'Owner', role: 'User' } },
    { ...valid, user: { ...valid.user, role: null } },
    { ...valid, authMethod: undefined },
    { ...valid, authMethod: 'unknown' },
    { ...valid, expiresAt: null },
    { ...valid, expiresAt: String(valid.expiresAt) },
    ...[0, -1, NaN, Infinity, valid.expiresAt + 0.5, 8_640_000_000_000_001].map((expiresAt) => ({
      ...valid,
      expiresAt,
    })),
  ]) {
    await withFetch(
      async () => Response.json({ success: true, data: invalid }),
      async () => {
        await assert.rejects(auth.session(), { code: 'INVALID_RESPONSE', status: 502 });
        await assert.rejects(auth.verifySession(), { code: 'INVALID_RESPONSE', status: 502 });
      },
    );
  }
  // Valid, explicitly expired evidence remains distinct from malformed evidence.
  for (const session of [valid, { ...valid, expiresAt: 1 }, { ...valid, authMethod: null }]) {
    await withFetch(
      async () => Response.json({ success: true, data: session }),
      async () => {
        assert.deepEqual(await auth.session(), session);
        assert.deepEqual(await auth.verifySession(), session);
      },
    );
  }
});

test('surface transport distinguishes CSRF pre-dispatch failure from unknown Save outcome without retries', async () => {
  const request = {
    kind: 'sysbo.entry-save',
    entityKey: 'sys-applications',
    payload: { recordId: null },
  };
  let calls = 0;
  const missingCsrf = createUiBrowserSurfaceResourcePort(async () => {
    ++calls;
    throw disconnected();
  });
  await assert.rejects(missingCsrf.request(request), {
    status: 503,
    code: 'CSRF_UNAVAILABLE',
    execution: 'rejected-before-dispatch',
  });
  assert.equal(calls, 1);
  for (const fetcher of [unavailable, async () => brokenBody()]) {
    calls = 0;
    const port = createUiBrowserSurfaceResourcePort(async (url, init) => {
      ++calls;
      if (url.endsWith('/csrf')) return Response.json({ data: { csrfToken: 'csrf' } });
      return fetcher(url, init);
    });
    await assert.rejects(port.request(request), (error) => {
      assert.equal(error.status, 503);
      assert.equal(error.code, 'UI_HOST_UNAVAILABLE');
      assert.equal(error.execution, 'unknown');
      assert.equal(error.recoverableSessionExpiry, false);
      assert.ok(error.cause instanceof UiTransportFailure);
      return true;
    });
    assert.equal(calls, 2);
  }
});

test('host authentication and business resources log only safe correlated transport failures', async () => {
  await withHostLogs(async (logs) => {
    const auth = new UiHostAuthApi('http://api.invalid', 'secret', undefined, 'ManatOS NG1');
    await withFetch(unavailable, async () => {
      await assert.rejects(auth.currentUser(secret), { status: 503, code: 'API_UNAVAILABLE' });
    });
    assert.equal(logs.length, 1);
    assert.equal(logs[0][1].source, 'host-auth');
    assert.equal(logs[0][1].path, '/api/v1/auth/me');
    assert.equal(logs[0][1].responseStatus, null);
    assert.ok(!JSON.stringify(logs).includes(secret));
    await withFetch(
      async () => Response.json({ error: { code: 'INVALID_ACCESS_TOKEN' } }, { status: 401 }),
      async () => {
        await assert.rejects(auth.currentUser(secret), {
          status: 401,
          code: 'INVALID_ACCESS_TOKEN',
        });
      },
    );
    assert.equal(logs.length, 1);
    await withFetch(
      async () => brokenBody(),
      async () => {
        await assert.rejects(auth.currentUser(secret), { status: 503, code: 'API_UNAVAILABLE' });
      },
    );
    assert.equal(logs.at(-1)[1].responseStatus, 200);
    const locals = {};
    const observe = createUiSurfaceResponseTrace(locals);
    await withFetch(
      async (url) => (url.endsWith('ui-bootstrap') ? Response.json({ data: {} }) : brokenBody()),
      async () => {
        await assert.rejects(
          requestAuthenticatedSysBOList('http://api.invalid', secret, 'sys-users', {}, observe),
          { status: 503, code: 'API_UNAVAILABLE' },
        );
      },
    );
    const exchange = locals[UI_SURFACE_UPSTREAM_TRACE].at(-1);
    assert.equal(exchange.status, 200);
    assert.equal(exchange.transportFailureKind, 'unavailable');
    assert.equal(exchange.requestHeaders['x-request-id'], logs.at(-1)[1].requestId);
    assert.equal(logs.at(-1)[1].responseStatus, 200);
    assert.ok(!JSON.stringify(logs).includes(secret));
  });
});

test('host Save remains uncertain after dispatch or response body loss, while proven 401 remains pre-dispatch', async () => {
  await withHostLogs(async () => {
    const save = () =>
      requestAuthenticatedSysBOEntrySave(
        'http://api.invalid',
        secret,
        'sys-applications',
        {
          recordId: null,
          revision: null,
          submissionId: ID,
          record: { name: 'Test' },
        },
        undefined,
        'protocrm',
      );
    for (const fetcher of [unavailable, async () => brokenBody()]) {
      let calls = 0;
      await withFetch(
        async (...args) => {
          ++calls;
          return fetcher(...args);
        },
        async () => {
          await assert.rejects(save(), {
            status: 503,
            code: 'API_UNAVAILABLE',
            execution: 'unknown',
          });
        },
      );
      assert.equal(calls, 1);
    }
    await withFetch(
      async () =>
        Response.json({ success: false, error: { code: 'INVALID_ACCESS_TOKEN' } }, { status: 401 }),
      async () => {
        await assert.rejects(save(), {
          status: 401,
          code: 'INVALID_ACCESS_TOKEN',
          execution: 'rejected-before-dispatch',
        });
      },
    );
  });
});

test('upstream failed response is represented as failed browser history, not a successful HTTP exchange', async () => {
  apiTrafficHistory.clear();
  const port = createUiBrowserSurfaceResourcePort(async () =>
    Response.json(
      {
        success: false,
        error: { code: 'API_UNAVAILABLE' },
        [UI_SURFACE_UPSTREAM_TRACE]: [
          { method: 'GET', path: '/api/v1/SysUsers', status: 0, transportFailureKind: 'timeout' },
          {
            method: 'GET',
            path: '/api/v1/SysUsers',
            status: 200,
            transportFailureKind: 'unavailable',
          },
        ],
      },
      { status: 503 },
    ),
  );
  try {
    await assert.rejects(port.request({ kind: 'sysbo.list', entityKey: 'sys-users', query: {} }), {
      status: 503,
      code: 'API_UNAVAILABLE',
    });
    const upstream = apiTrafficHistory
      .entries()
      .filter((entry) => entry.source === 'surface-upstream');
    assert.equal(upstream.length, 2);
    assert.equal(upstream[0].status, null);
    assert.equal(upstream[0].error, 'Request timed out.');
    assert.equal(upstream[1].status, 200);
    assert.ok(upstream.every((entry) => entry.state === 'failed' && !entry.ok));
  } finally {
    apiTrafficHistory.clear();
  }
});

test('real loopback HTTP response interruption is classified after headers, with correlated request ID', async () => {
  let pending;
  let requestId;
  const server = createServer((request, response) => {
    requestId = request.headers['x-request-id'];
    pending = response;
    response.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' });
    response.write('{"data":');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const exchange = await fetchUiTransport(
      'host-resource',
      `http://127.0.0.1:${server.address().port}/api/v1/SysUsers`,
      {},
    );
    assert.equal(exchange.response.status, 200);
    assert.equal(exchange.requestId, requestId);
    assert.ok(pending);
    pending.destroy();
    await assert.rejects(
      exchange.read((response) => response.json()),
      (error) => {
        assert.ok(error instanceof UiTransportFailure);
        assert.equal(error.diagnostic.responseStatus, 200);
        assert.equal(error.diagnostic.phase, 'response-body');
        assert.equal(error.diagnostic.kind, 'unavailable');
        return true;
      },
    );
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('single and collection pictures use the same authenticated binary transport and reject lost bodies', async () => {
  await withHostLogs(async (logs) => {
    const single = () =>
      requestAuthenticatedSysBOPicture(
        'http://api.invalid',
        secret,
        'sys-users',
        ID,
        'photo',
        'thumbnail',
        'protocrm',
      );
    const item = () =>
      requestAuthenticatedSysBOPictureItem(
        'http://api.invalid',
        secret,
        'sys-applications',
        ID,
        'pictures',
        ID,
        'protocrm',
      );
    await withFetch(
      async (_url, init) => {
        assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${secret}`);
        assert.equal(new Headers(init.headers).get('x-manatos-platform-id'), 'protocrm');
        return new Response(new Uint8Array([1, 2, 3]), {
          headers: { 'content-type': 'image/png', 'x-manatos-image-variant': 'thumbnail' },
        });
      },
      async () => {
        assert.deepEqual(await single(), {
          bytes: Buffer.from([1, 2, 3]),
          contentType: 'image/png',
          actualVariant: 'thumbnail',
        });
        assert.deepEqual(await item(), { bytes: Buffer.from([1, 2, 3]), contentType: 'image/png' });
      },
    );
    await withFetch(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(disconnected());
            },
          }),
          { headers: { 'content-type': 'image/png' } },
        ),
      async () => {
        await assert.rejects(single(), { status: 503, code: 'API_UNAVAILABLE' });
        await assert.rejects(item(), { status: 503, code: 'API_UNAVAILABLE' });
      },
    );
    assert.equal(logs.length, 2);
    assert.ok(logs.every((entry) => entry[1].phase === 'response-body'));
  });
});

const pictureIdentity = { id: ID, name: 'Picture owner', role: 'User' };

function pendingPictureChecks(sessions = new BrowserAuthSessions()) {
  const checks = [];
  const loggedOut = [];
  const workflows = new AuthWorkflows(
    {
      currentUser(token, identityOnly) {
        return new Promise((resolve, reject) =>
          checks.push({ token, identityOnly, resolve, reject }),
        );
      },
      async logout(token) {
        loggedOut.push(token);
      },
    },
    sessions,
  );
  return { workflows, checks, loggedOut };
}

test('only overlapping picture preflights of the exact same live session share a check', async () => {
  const { workflows, checks } = pendingPictureChecks();
  const a = workflows.sessions.establish(null, ID, secret, Date.now() + 60_000).cookieValue;
  // Even identical user and API token must not share across browser sessions.
  const b = workflows.sessions.establish(null, ID, secret, Date.now() + 60_000).cookieValue;
  const pictures = Array.from({ length: 8 }, () => workflows.restorePictureSession(a));
  assert.equal(checks.length, 1);
  const other = workflows.restorePictureSession(b);
  const verify = workflows.restore(a, true);
  const account = workflows.restore(a);
  assert.equal(checks.length, 4);
  assert.deepEqual(
    checks.map((check) => check.identityOnly),
    [true, true, true, false],
  );
  assert.deepEqual(await workflows.restorePictureSession(null), { status: 'anonymous' });
  assert.deepEqual(await workflows.restorePictureSession(a + 'invalid'), { status: 'anonymous' });
  assert.equal(checks.length, 4);
  for (const check of checks) check.resolve(pictureIdentity);
  for (const result of await Promise.all([...pictures, other, verify, account])) {
    assert.equal(result.status, 'authenticated');
    assert.equal(result.user.id, ID);
  }
  // Never reuse a completed identity result, even in the same event-loop turn.
  const next = workflows.restorePictureSession(a);
  assert.equal(checks.length, 5);
  checks.at(-1).resolve(pictureIdentity);
  assert.equal((await next).status, 'authenticated');
});

test('waiting picture checks cannot resurrect a signed-out, rotated or expired session', async () => {
  for (const retirement of ['signout', 'rotation', 'expiry']) {
    let now = Date.now();
    const sessions = new BrowserAuthSessions(() => now);
    const { workflows, checks, loggedOut } = pendingPictureChecks(sessions);
    const old = sessions.establish(null, ID, secret, now + 60_000).cookieValue;
    const waiting = [workflows.restorePictureSession(old), workflows.restorePictureSession(old)];
    assert.equal(checks.length, 1);
    let replacement;
    if (retirement === 'signout') {
      await workflows.signOut(old);
      assert.deepEqual(loggedOut, [secret]);
    } else if (retirement === 'rotation') {
      replacement = sessions.establish(old, ID, 'replacement-token', now + 60_000).cookieValue;
    } else {
      now += 60_000;
    }
    assert.deepEqual(await workflows.restorePictureSession(old), { status: 'anonymous' });
    const fresh = replacement ? workflows.restorePictureSession(replacement) : null;
    assert.equal(checks.length, fresh ? 2 : 1);
    checks[0].resolve(pictureIdentity);
    assert.deepEqual(await Promise.all(waiting), [
      { status: 'anonymous' },
      { status: 'anonymous' },
    ]);
    if (fresh) {
      assert.equal(checks[1].token, 'replacement-token');
      checks[1].resolve(pictureIdentity);
      assert.equal((await fresh).status, 'authenticated');
    }
  }
});

test('independent session verification can revoke a session while picture checks are pending', async () => {
  const { workflows, checks } = pendingPictureChecks();
  const cookie = workflows.sessions.establish(null, ID, secret, Date.now() + 60_000).cookieValue;
  const waiting = [
    workflows.restorePictureSession(cookie),
    workflows.restorePictureSession(cookie),
  ];
  const verification = workflows.restore(cookie, true);
  assert.equal(checks.length, 2);
  checks[1].reject(new AuthApiFailure(401, 'INVALID_ACCESS_TOKEN', 'Expired'));
  assert.deepEqual(await verification, { status: 'anonymous' });
  checks[0].resolve(pictureIdentity);
  assert.deepEqual(await Promise.all(waiting), [{ status: 'anonymous' }, { status: 'anonymous' }]);
  assert.equal(workflows.sessions.read(cookie), null);
});

test('COM-08 malformed upstream session identity cannot revoke a valid host cookie', async () => {
  const { workflows, checks } = pendingPictureChecks();
  const cookie = workflows.sessions.establish(null, ID, secret, Date.now() + 60_000).cookieValue;
  for (const malformed of [
    null,
    {},
    { ...pictureIdentity, id: null },
    { ...pictureIdentity, id: '' },
    { ...pictureIdentity, name: null },
  ]) {
    const pending = workflows.restore(cookie, true);
    checks.at(-1).resolve(malformed);
    await assert.rejects(pending, { code: 'INVALID_API_RESPONSE', status: 502 });
    assert.ok(workflows.sessions.read(cookie));
  }
  const recovered = workflows.restore(cookie);
  checks.at(-1).resolve(pictureIdentity);
  assert.equal((await recovered).status, 'authenticated');
  const mismatched = workflows.restore(cookie, true);
  checks.at(-1).resolve({ ...pictureIdentity, id: 'another-owner' });
  assert.deepEqual(await mismatched, { status: 'anonymous' });
  assert.equal(workflows.sessions.read(cookie), null);
});

test('shared picture check failures preserve authoritative rejection and allow fresh recovery', async () => {
  const { workflows, checks } = pendingPictureChecks();
  const cookie = workflows.sessions.establish(null, ID, secret, Date.now() + 60_000).cookieValue;
  for (const [status, code] of [
    [503, 'API_UNAVAILABLE'],
    [403, 'FORBIDDEN'],
    [429, 'AUTH_RATE_LIMITED'],
  ]) {
    const count = checks.length;
    const wait = Promise.allSettled([
      workflows.restorePictureSession(cookie),
      workflows.restorePictureSession(cookie),
    ]);
    assert.equal(checks.length, count + 1);
    const error = new AuthApiFailure(status, code, 'Rejected', status === 429 ? 10 : undefined);
    checks.at(-1).reject(error);
    assert.deepEqual(await wait, [
      { status: 'rejected', reason: error },
      { status: 'rejected', reason: error },
    ]);
    assert.ok(workflows.sessions.read(cookie));
  }
  const fresh = workflows.restorePictureSession(cookie);
  checks.at(-1).resolve(pictureIdentity);
  assert.equal((await fresh).status, 'authenticated');
  const denied = [workflows.restorePictureSession(cookie), workflows.restorePictureSession(cookie)];
  checks.at(-1).reject(new AuthApiFailure(401, 'INVALID_ACCESS_TOKEN', 'Expired'));
  assert.deepEqual(await Promise.all(denied), [{ status: 'anonymous' }, { status: 'anonymous' }]);
  assert.equal(workflows.sessions.read(cookie), null);
  const mismatch = workflows.sessions.establish(null, ID, secret, Date.now() + 60_000).cookieValue;
  const bad = [
    workflows.restorePictureSession(mismatch),
    workflows.restorePictureSession(mismatch),
  ];
  checks.at(-1).resolve({ ...pictureIdentity, id: 'other-user' });
  assert.deepEqual(await Promise.all(bad), [{ status: 'anonymous' }, { status: 'anonymous' }]);
  assert.equal(workflows.sessions.read(mismatch), null);
});

test('real concurrent HTTP picture burst shares identity only, retaining each resource authorization and platform', async () => {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push({
      path: request.url,
      token: request.headers.authorization,
      platform: request.headers['x-manatos-platform-id'],
    });
    if (request.url === '/api/v1/auth/me?view=session') {
      response.setHeader('content-type', 'application/json');
      setTimeout(() => response.end(JSON.stringify({ success: true, data: pictureIdentity })), 25);
    } else if (request.url.includes('$pictures/')) {
      response.writeHead(403, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { code: 'FORBIDDEN' } }));
    } else {
      response.writeHead(200, {
        'content-type': 'image/png',
        'x-manatos-image-variant': 'thumbnail',
      });
      response.end(Buffer.from([1, 2, 3]));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const api = new UiHostAuthApi(base, '', undefined, 'test');
    const workflows = new AuthWorkflows(api);
    const cookie = workflows.sessions.establish(null, ID, secret, Date.now() + 60_000).cookieValue;
    // Same sequence as the three protected picture routes on each host.
    const read = async (fetchPicture) => {
      const restored = await workflows.restorePictureSession(cookie);
      const session = workflows.sessions.read(cookie);
      assert.equal(restored.status, 'authenticated');
      assert.ok(session?.apiAccessToken);
      return fetchPicture(session.apiAccessToken, restored.user.id);
    };
    const results = await Promise.allSettled([
      read((token, id) => api.userPhoto(token, id, 'common')),
      read((token) =>
        requestAuthenticatedSysBOPicture(
          base,
          token,
          'sys-users',
          ID,
          'photo',
          'thumbnail',
          'panoptes',
        ),
      ),
      read((token) =>
        requestAuthenticatedSysBOPictureItem(
          base,
          token,
          'sys-applications',
          ID,
          'pictures',
          ID,
          'protocrm',
        ),
      ),
    ]);
    assert.equal(requests.filter((r) => r.path.startsWith('/api/v1/auth/me')).length, 1);
    const resourceRequests = requests.filter((r) => !r.path.startsWith('/api/v1/auth/me'));
    assert.equal(resourceRequests.length, 3);
    assert.deepEqual(resourceRequests.map((r) => r.platform).sort(), [
      'common',
      'panoptes',
      'protocrm',
    ]);
    assert.ok(requests.every((r) => r.token === `Bearer ${secret}`));
    assert.deepEqual(
      results.slice(0, 2).map((r) => r.status),
      ['fulfilled', 'fulfilled'],
    );
    assert.equal(results[2].status, 'rejected');
    assert.equal(results[2].reason.status, 403);
    assert.equal((await workflows.restorePictureSession(cookie)).status, 'authenticated');
    assert.equal(requests.filter((r) => r.path.startsWith('/api/v1/auth/me')).length, 2);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('both modern hosts opt in only the three picture GET routes, not verification or mutations', () => {
  for (const path of [
    '../../../ui.EJS1/src/auth-router.ts',
    '../../../ui.NG1/src/host/auth-router.ts',
  ]) {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8');
    const routes = [
      "router.get('/resources/picture/",
      "router.get('/resources/pictures/",
      "router.get('/photo'",
    ];
    assert.equal(source.match(/workflows\.restorePictureSession\(/g)?.length, routes.length);
    for (const route of routes) {
      const start = source.indexOf(route);
      assert.ok(start >= 0);
      const block = source.slice(start, source.indexOf('\n  });', start));
      assert.match(block, /workflows\.restorePictureSession\(cookie\)/);
      assert.match(block, /workflows\.sessions\.read\(cookie\)/);
      assert.doesNotMatch(block, /api\.currentUser\(/);
      assert.match(block, /uiPictureResourceFailure\(error\)/);
      assert.match(block, /res\.set\('Retry-After', String\(failure\.retryAfterSeconds\)\)/);
    }
    assert.match(source, /workflows\.restore\(cookie, req\.query\.view === 'session'\)/);
  }
});

test('picture failures preserve authoritative preflight and resource status across both hosts', async () => {
  for (const status of [403, 429, 503]) {
    const code =
      status === 503 ? 'API_UNAVAILABLE' : status === 429 ? 'AUTH_RATE_LIMITED' : 'FORBIDDEN';
    const failure = uiPictureResourceFailure(
      new AuthApiFailure(status, code, 'Safe message.', status === 429 ? 10 : undefined),
    );
    assert.equal(failure.status, status);
    assert.equal(failure.code, code);
    assert.equal(failure.retryAfterSeconds, status === 429 ? 10 : undefined);
  }
  assert.equal(
    uiPictureResourceFailure(new UiSysBOResourceFailure(401, 'Picture unavailable.')).status,
    401,
  );
  assert.equal(
    uiPictureResourceFailure(
      new UiSysBOResourceFailure(503, 'Picture unavailable.', 'API_UNAVAILABLE'),
    ).code,
    'API_UNAVAILABLE',
  );
  assert.deepEqual(uiPictureResourceFailure(new Error(secret)), {
    status: 503,
    code: 'RESOURCE_UNAVAILABLE',
    message: 'Picture resource unavailable.',
  });
  const api = new UiHostAuthApi('https://api.example.invalid', 'test-secret', undefined, 'test');
  for (const status of [401, 429, 503]) {
    await withFetch(
      async () => new Response(null, { status }),
      async () => {
        await assert.rejects(
          api.userPhoto('token', ID),
          (error) => uiPictureResourceFailure(error).status === status,
        );
      },
    );
  }
  const reads = [
    () => api.userPhoto('token', ID),
    () =>
      requestAuthenticatedSysBOPicture(
        'http://api.invalid',
        secret,
        'sys-users',
        ID,
        'photo',
        'thumbnail',
        'protocrm',
      ),
    () =>
      requestAuthenticatedSysBOPictureItem(
        'http://api.invalid',
        secret,
        'sys-applications',
        ID,
        'pictures',
        ID,
        'protocrm',
      ),
  ];
  for (const read of reads) {
    for (const [status, header, expected] of [
      [429, '17', 17],
      [429, '0', undefined],
      [429, '-1', undefined],
      [429, '1.5', undefined],
      [429, 'invalid', undefined],
      [429, null, undefined],
      [503, '17', undefined],
    ]) {
      await withFetch(
        async () =>
          new Response(null, {
            status,
            headers: header === null ? {} : { 'Retry-After': header },
          }),
        async () => {
          await assert.rejects(read(), (error) => {
            const failure = uiPictureResourceFailure(error);
            assert.equal(failure.status, status);
            assert.equal(failure.retryAfterSeconds, expected);
            return true;
          });
        },
      );
    }
  }
  // Preserve the established profile-picture masking of missing/forbidden images.
  for (const status of [403, 404]) {
    await withFetch(
      async () => new Response(null, { status }),
      async () => {
        assert.equal(await api.userPhoto('token', ID), null);
      },
    );
  }
});

test('real HTTP picture throttling retains the retry interval from identity and binary resource responses', async () => {
  let throttleIdentity = false;
  const server = createServer((request, response) => {
    const identity = request.url === '/api/v1/auth/me?view=session';
    if (identity && !throttleIdentity) {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ success: true, data: pictureIdentity }));
      return;
    }
    response.writeHead(429, { 'content-type': 'application/json', 'Retry-After': '17' });
    response.end(JSON.stringify({ error: { code: 'AUTH_RATE_LIMITED' } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const api = new UiHostAuthApi(base, '', undefined, 'test');
    const workflows = new AuthWorkflows(api);
    const cookie = workflows.sessions.establish(null, ID, secret, Date.now() + 60_000).cookieValue;
    const expectThrottle = (error) => {
      const failure = uiPictureResourceFailure(error);
      assert.equal(failure.status, 429);
      assert.equal(failure.retryAfterSeconds, 17);
      return true;
    };
    assert.equal((await workflows.restorePictureSession(cookie)).status, 'authenticated');
    const reads = [
      () => api.userPhoto(secret, ID),
      () =>
        requestAuthenticatedSysBOPicture(
          base,
          secret,
          'sys-users',
          ID,
          'photo',
          'thumbnail',
          'protocrm',
        ),
      () =>
        requestAuthenticatedSysBOPictureItem(
          base,
          secret,
          'sys-applications',
          ID,
          'pictures',
          ID,
          'protocrm',
        ),
    ];
    for (const read of reads) await assert.rejects(read(), expectThrottle);
    throttleIdentity = true;
    await assert.rejects(workflows.restorePictureSession(cookie), expectThrottle);
    assert.ok(workflows.sessions.read(cookie));
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

const trafficInput = (requestId) => ({ requestId, method: 'GET', path: '/api/v1/SysUsers' });
const trafficResult = { status: 200, ok: true, responseBody: { privateValue: 'owner-only' } };

test('Q2 suspension hides history and paused details but retains failed exchanges', () => {
  const history = new ApiTrafficHistory();
  let scope = { ownerGeneration: 1, access: 'active' };
  const unregister = history.registerScope(() => scope);
  try {
    const generation = history.captureGeneration();
    const first = history.record(trafficInput('completed'));
    first.complete(trafficResult);
    const pending = history.record(trafficInput('failed'));
    const selectedId = history.entries()[0].id;
    const paused = toggleApiTrafficPause(history, { pausedSnapshot: null, selectedId });
    assert.equal(paused.pausedSnapshot.entries.length, 2);
    history.synchronizeScope();
    assert.strictEqual(reconcileApiTrafficView(history, paused, generation), paused);
    scope = { ...scope, access: 'suspended' };
    history.synchronizeScope();
    assert.equal(history.snapshot().available, false);
    assert.deepEqual(history.entries(), []);
    assert.equal(history.get(selectedId), null);
    assert.deepEqual(reconcileApiTrafficView(history, paused, generation), {
      pausedSnapshot: null,
      selectedId: null,
    });
    const unverified = history.record(trafficInput('unverified'));
    const hiddenDirect = history.begin(trafficInput('hidden-direct'));
    history.complete(hiddenDirect, trafficResult);
    pending.fail(disconnected());
    scope = { ...scope, access: 'active' };
    history.synchronizeScope();
    unverified.complete(trafficResult);
    assert.equal(history.captureGeneration(), generation);
    assert.deepEqual(
      history.entries().map(({ requestId, state }) => [requestId, state]),
      [
        ['completed', 'completed'],
        ['failed', 'failed'],
      ],
    );
  } finally {
    unregister();
  }
});

test('Q2 retired generations cannot repopulate history or survive a paused selection', () => {
  const history = new ApiTrafficHistory();
  let scope = { ownerGeneration: 1, access: 'active' };
  const read = () => scope;
  const unregister = history.registerScope(read);
  const old = history.record(trafficInput('old-account'));
  const generation = history.captureGeneration();
  const paused = toggleApiTrafficPause(history, {
    pausedSnapshot: null,
    selectedId: history.entries()[0].id,
  });
  scope = { ownerGeneration: 2, access: 'active' };
  history.synchronizeScope();
  old.complete(trafficResult);
  history.record(trafficInput('late-upstream'), generation).complete(trafficResult);
  assert.deepEqual(history.entries(), []);
  assert.deepEqual(reconcileApiTrafficView(history, paused, generation), {
    pausedSnapshot: null,
    selectedId: null,
  });
  const current = history.record(trafficInput('new-account'));
  current.complete(trafficResult);
  scope = { ...scope, access: 'retired' };
  history.synchronizeScope();
  assert.deepEqual(history.entries(), []);
  scope = { ...scope, access: 'active' };
  history.synchronizeScope();
  assert.deepEqual(history.entries(), []);
  const replacement = history.registerScope(read);
  unregister();
  history.record(trafficInput('replacement')).complete(trafficResult);
  assert.equal(history.entries()[0].requestId, 'replacement');
  replacement();
  assert.equal(history.captureGeneration(), null);
  assert.deepEqual(history.entries(), []);
});

test('Q2 clear and reentrant retirement cannot publish prepared diagnostic data', () => {
  const history = new ApiTrafficHistory();
  let scope = { ownerGeneration: 1, access: 'active' };
  const unregister = history.registerScope(() => scope);
  try {
    const generation = history.captureGeneration();
    const first = history.record(trafficInput('first'));
    history.clear();
    first.complete(trafficResult);
    history.record(trafficInput('stale'), generation).complete(trafficResult);
    assert.deepEqual(history.entries(), []);
    const body = new Proxy(
      { value: 'old-account' },
      {
        ownKeys(target) {
          scope = { ownerGeneration: 2, access: 'active' };
          history.synchronizeScope();
          return Reflect.ownKeys(target);
        },
      },
    );
    history.record({ ...trafficInput('reentrant-begin'), requestBody: body });
    assert.deepEqual(history.entries(), []);
    const current = history.record(trafficInput('reentrant-complete'));
    current.complete({
      status: 200,
      ok: true,
      responseBody: new Proxy(
        { value: 'old-account' },
        {
          ownKeys(target) {
            scope = { ownerGeneration: 3, access: 'active' };
            history.synchronizeScope();
            history.record(trafficInput('new-owner')).complete(trafficResult);
            return Reflect.ownKeys(target);
          },
        },
      ),
    });
    assert.deepEqual(
      history.entries().map((entry) => entry.requestId),
      ['new-owner'],
    );
  } finally {
    unregister();
  }
});

test('Q2 delayed API response preserves business result but not the old trace', async () => {
  const history = new ApiTrafficHistory();
  let scope = { ownerGeneration: 1, access: 'active' };
  const unregister = history.registerScope(() => scope);
  try {
    let deliver;
    await withFetch(
      () => new Promise((resolve) => (deliver = resolve)),
      async () => {
        const pending = new BrowserApiTransport({ trafficHistory: history }).request({
          method: 'GET',
          path: '/api/v1/SysUsers',
        });
        assert.equal(history.entries().length, 1);
        scope = { ownerGeneration: 2, access: 'active' };
        history.synchronizeScope();
        deliver(Response.json({ owner: 'old-account' }));
        assert.deepEqual((await pending).body, { owner: 'old-account' });
        assert.deepEqual(history.entries(), []);
      },
    );
  } finally {
    unregister();
  }
});

test('Q2 delayed Surface responses and CSRF never capture into a successor scope', async () => {
  let scope = { ownerGeneration: 1, access: 'active' };
  const unregister = apiTrafficHistory.registerScope(() => scope);
  const payload = {
    success: true,
    data: { value: 7 },
    [UI_SURFACE_UPSTREAM_TRACE]: [
      { method: 'GET', path: '/api/v1/SysUsers', status: 200, responseBody: { old: true } },
    ],
  };
  try {
    let deliver;
    const port = createUiBrowserSurfaceResourcePort(
      () => new Promise((resolve) => (deliver = resolve)),
    );
    const pending = port.request({ kind: 'sysbo.entry', entityKey: 'sys-users', recordId: ID });
    assert.equal(apiTrafficHistory.entries().length, 1);
    scope = { ownerGeneration: 2, access: 'active' };
    apiTrafficHistory.synchronizeScope();
    deliver(Response.json(payload));
    assert.deepEqual(await pending, { value: 7 });
    assert.deepEqual(apiTrafficHistory.entries(), []);

    let releaseCsrf;
    const expressionPort = createUiBrowserSurfaceResourcePort(async (url) =>
      url.endsWith('/csrf')
        ? new Promise((resolve) => (releaseCsrf = resolve))
        : Response.json(payload),
    );
    const expression = expressionPort.request({
      kind: 'sysbo.expression-function',
      functionName: 'probe',
      args: [],
    });
    scope = { ownerGeneration: 3, access: 'active' };
    apiTrafficHistory.synchronizeScope();
    releaseCsrf(Response.json({ data: { csrfToken: 'csrf' } }));
    assert.deepEqual(await expression, { value: 7 });
    assert.deepEqual(apiTrafficHistory.entries(), []);

    const currentPort = createUiBrowserSurfaceResourcePort(async () => Response.json(payload));
    assert.deepEqual(
      await currentPort.request({ kind: 'sysbo.entry', entityKey: 'sys-users', recordId: ID }),
      { value: 7 },
    );
    assert.equal(apiTrafficHistory.entries().length, 2);
  } finally {
    unregister();
  }
});

test('Q4 diagnostic projection is detached, bounded in bytes and never evaluates accessors', async () => {
  const { sanitizeApiTrafficBody, sanitizedTrafficPath } =
    await import('../../dist/debugger/api-traffic-history.js');
  const { DIAGNOSTIC_LIMITS, diagnosticJsonBytes } = await import('@manatos/shared/modern');
  let accessed = 0;
  const raw = {
    nested: { value: 7 },
    password: 'secret',
    get hostile() {
      accessed++;
      throw Error('getter');
    },
  };
  Object.defineProperty(raw, '__proto__', { value: { marker: true }, enumerable: true });
  const safe = sanitizeApiTrafficBody(raw);
  raw.nested.value = 8;
  assert.equal(accessed, 0);
  assert.equal(safe.nested.value, 7);
  assert.equal(safe.password, '[REDACTED]');
  assert.equal(safe.hostile, '[Accessor]');
  assert.equal(Object.getPrototypeOf(safe), Object.prototype);
  assert.equal(safe.__proto__.marker, true);
  assert.ok(Object.isFrozen(safe.nested));
  assert.match(sanitizeApiTrafficBody('α'.repeat(DIAGNOSTIC_LIMITS.itemBytes)), /omitted/i);
  assert.match(sanitizeApiTrafficBody(new Array(100_000_000)), /omitted/i);
  assert.ok(diagnosticJsonBytes(sanitizeApiTrafficBody({ dataBase64: 'A'.repeat(100_000) })) < 100);
  assert.match(sanitizeApiTrafficBody({ text: '\\'.repeat(40_000) }), /omitted/i);
  const path = sanitizedTrafficPath('/api/v1/test?token=secret1&token=secret2&password=secret3');
  assert.ok(!path.includes('secret'));
});

test('Q4 entire diagnostic envelope is bounded before history retention and retains truncation', async () => {
  const { DIAGNOSTIC_LIMITS, diagnosticJsonBytes } = await import('@manatos/shared/modern');
  const { captureApiTrafficDiagnostics } =
    await import('../../dist/debugger/api-traffic-history.js');
  const raw = {
    requestId: ID,
    capturedAt: '2026-12-14T20:00:00Z',
    apiContext: { path: 'api', ctx: { huge: 'α'.repeat(100_000) } },
    storageContexts: Array.from({ length: 100 }, (_, i) => ({
      path: `storage-${i}`,
      ctx: { value: i },
    })),
    logs: Array.from({ length: 200 }, () => ({
      requestId: ID,
      timestamp: 'now',
      level: 'info',
      message: 'α'.repeat(4000),
    })),
  };
  const result = captureApiTrafficDiagnostics(raw);
  assert.equal(result.truncated, true);
  assert.equal(result.apiContext.ctx, '[Truncated]');
  assert.equal(result.storageContexts.length, DIAGNOSTIC_LIMITS.requestContexts);
  assert.ok(result.logs.length > 0 && result.logs.length < DIAGNOSTIC_LIMITS.requestLogs);
  assert.ok(diagnosticJsonBytes(result) <= DIAGNOSTIC_LIMITS.requestBytes);
  assert.deepEqual(captureApiTrafficDiagnostics(result), result);
});

test('Q4 byte eviction bounds live and paused revisions independently of entry count', async () => {
  const { diagnosticJsonBytes, DIAGNOSTIC_LIMITS } = await import('@manatos/shared/modern');
  const history = new ApiTrafficHistory(500, 8192);
  const add = (i) => {
    const id = history.begin({
      requestId: `r${i}`,
      method: 'GET',
      path: '/api/v1/test',
      requestHeaders: { authorization: 'secret', oversized: 'x'.repeat(50_000) },
    });
    history.complete(id, { status: 200, ok: true, responseBody: { content: 'α'.repeat(1000) } });
  };
  for (let i = 0; i < 10; i++) add(i);
  const paused = toggleApiTrafficPause(history, {
    pausedSnapshot: null,
    selectedId: null,
  }).pausedSnapshot;
  const pausedIds = paused.entries.map((entry) => entry.id);
  for (let i = 10; i < 50; i++) add(i);
  assert.ok(history.entries().length < 10);
  assert.equal(history.entries().at(-1).requestId, 'r49');
  assert.ok(diagnosticJsonBytes(history.entries()) <= history.maxBytes);
  assert.ok(diagnosticJsonBytes(paused.entries) <= history.maxBytes);
  assert.deepEqual(
    paused.entries.map((entry) => entry.id),
    pausedIds,
  );
  assert.ok(
    diagnosticJsonBytes(history.entries().at(-1).requestHeaders) <= DIAGNOSTIC_LIMITS.headerBytes,
  );
  assert.ok(!JSON.stringify(history.entries()).includes('secret'));
});

const q7Diagnostics = {
  requestId: ID,
  capturedAt: '2026-12-14T00:00:00Z',
  apiContext: null,
  storageContexts: [],
  logs: [],
};

function q7Response(body, marker, status = 200) {
  return Response.json(body, {
    status,
    headers: marker === null ? {} : { [MANATOS_API_DIAGNOSTICS_ENVELOPE_HEADER]: marker },
  });
}

test('Q7 browser transport uses only the explicit version, unwraps exactly once and independently validates diagnostics', async () => {
  const collision = { response: { data: 7 }, $manatosDiagnostics: q7Diagnostics };
  const history = new ApiTrafficHistory();
  const api = new BrowserApiTransport({ trafficHistory: history });
  const request = { method: 'GET', path: '/api/v1/test' };
  const version = MANATOS_API_DIAGNOSTICS_ENVELOPE_VERSION;
  for (const marker of [null, '2', '1, 1']) {
    await withFetch(
      async () => q7Response(collision, marker),
      async () => {
        assert.deepEqual((await api.request(request)).body, collision);
        assert.equal(history.entries().at(-1).diagnostics, undefined);
      },
    );
  }
  for (const mode of [true, 'compressed', false]) {
    const transport = new BrowserApiTransport({ trafficHistory: history, diagnosticsMode: mode });
    await withFetch(
      async () =>
        q7Response({ response: collision, $manatosDiagnostics: q7Diagnostics }, version, 403),
      async () => {
        const result = await transport.request(request);
        assert.equal(result.status, 403);
        assert.deepEqual(result.body, collision);
        assert.equal(Boolean(history.entries().at(-1).diagnostics), mode !== false);
      },
    );
  }
  for (const response of [null, false, 0, '', [], { data: 7 }]) {
    await withFetch(
      async () => q7Response({ response, $manatosDiagnostics: null }, version),
      async () => {
        assert.deepEqual((await api.request(request)).body, response);
        assert.equal(history.entries().at(-1).diagnostics, undefined);
      },
    );
  }
  await withFetch(
    async () => q7Response({ data: 7 }, version),
    async () => {
      assert.deepEqual((await api.request(request)).body, { data: 7 });
    },
  );
});

test('Q7 host resource uses the same explicit version with or without a diagnostic observer', async () => {
  const ordinary = { success: true, data: { providers: [] } };
  const collision = {
    ...ordinary,
    response: { success: true, data: { providers: [{ provider: 'nested', scope: [] }] } },
    $manatosDiagnostics: q7Diagnostics,
  };
  const version = MANATOS_API_DIAGNOSTICS_ENVELOPE_VERSION;
  for (const allowed of [undefined, false, true]) {
    const locals = {};
    const observe = allowed === undefined ? undefined : createUiSurfaceResponseTrace(locals);
    if (observe) observe.diagnosticsAllowed = allowed;
    for (const [body, marker, expectedCapture] of [
      [collision, null, false],
      [collision, '2', false],
      [{ response: ordinary, $manatosDiagnostics: null }, version, false],
      [{ response: collision, $manatosDiagnostics: q7Diagnostics }, version, allowed === true],
    ]) {
      await withFetch(
        async () => q7Response(body, marker),
        async () => {
          assert.deepEqual(
            await requestAuthenticatedProviderDefinitions('http://api.invalid', secret, observe),
            { providers: [] },
          );
          if (observe)
            assert.equal(
              Boolean(locals[UI_SURFACE_UPSTREAM_TRACE].at(-1).diagnostics),
              expectedCapture,
            );
        },
      );
    }
  }
});

test('Q final diagnostic context metadata cannot invalidate the native viewer or business response', async () => {
  const history = new ApiTrafficHistory();
  const api = new BrowserApiTransport({ trafficHistory: history });
  const request = { method: 'GET', path: '/api/v1/test' };
  const version = MANATOS_API_DIAGNOSTICS_ENVELOPE_VERSION;
  const ordinary = { success: true, data: { providers: [] } };
  const locals = {};
  const observe = createUiSurfaceResponseTrace(locals);
  observe.diagnosticsAllowed = true;
  const cases = [
    { path: 'storage', ctx: {}, levelIds: 'not-an-array' },
    { path: 'storage', ctx: {}, levelIds: [null, 1] },
    { path: 'storage', ctx: {}, subsystem: { unexpected: true } },
  ];
  for (const context of cases) {
    for (const storage of [false, true]) {
      const diagnostics = {
        ...q7Diagnostics,
        apiContext: storage ? null : context,
        storageContexts: storage ? [context] : [],
      };
      await withFetch(
        async () => q7Response({ response: ordinary, $manatosDiagnostics: diagnostics }, version),
        async () => {
          assert.deepEqual((await api.request(request)).body, ordinary);
          assert.equal(history.entries().at(-1).state, 'completed');
          assert.equal(history.entries().at(-1).diagnostics, undefined);
          assert.deepEqual(
            await requestAuthenticatedProviderDefinitions('http://api.invalid', secret, observe),
            ordinary.data,
          );
          assert.equal(locals[UI_SURFACE_UPSTREAM_TRACE].at(-1).diagnostics, undefined);
        },
      );
    }
  }
  const context = { path: 'storage', ctx: {}, subsystem: 'storage', levelIds: ['a', 'b'] };
  const diagnostics = { ...q7Diagnostics, apiContext: context, storageContexts: [context] };
  await withFetch(
    async () => q7Response({ response: ordinary, $manatosDiagnostics: diagnostics }, version),
    async () => {
      assert.deepEqual((await api.request(request)).body, ordinary);
      assert.deepEqual(history.entries().at(-1).diagnostics, diagnostics);
      assert.deepEqual(
        await requestAuthenticatedProviderDefinitions('http://api.invalid', secret, observe),
        ordinary.data,
      );
      assert.deepEqual(locals[UI_SURFACE_UPSTREAM_TRACE].at(-1).diagnostics, diagnostics);
    },
  );
});

test('reconnection immediately blocks foreground actions, follows retries and hands off to capture', () => {
  const busy = new UiBusyRuntime(60_000);
  assert.equal(busy.updateReconnection(true, true, 1), true);
  assert.equal(busy.snapshot().visible, true);
  assert.equal(
    resolveUiBusyCopy(busy.snapshot().presentation, 'EN').message,
    'Checking the connection. Attempt 1/3.',
  );
  busy.updateReconnection(true, true, 2);
  assert.match(resolveUiBusyCopy(busy.snapshot().presentation, 'EN').message, /2\/3/);
  assert.match(resolveUiBusyCopy(busy.snapshot().presentation, 'EL').message, /2\/3/);
  busy.updateReconnection(true, false, 0);
  assert.equal(busy.snapshot().visible, true);
  assert.equal(
    resolveUiBusyCopy(busy.snapshot().presentation, 'EN').message,
    'Checking the connection and your session.',
  );
  const finish = busy.begin({ title: '@CM.CapturingWorkspace' });
  assert.equal(busy.snapshot().presentation.title, '@CM.Reconnecting');
  assert.equal(busy.updateReconnection(false, true, 3), false);
  assert.equal(busy.snapshot().visible, true);
  assert.equal(busy.snapshot().presentation.title, '@CM.CapturingWorkspace');
  finish();
  assert.equal(busy.snapshot().visible, false);
  assert.equal(busy.updateReconnection(true, false, 0), false);
  assert.equal(busy.updateReconnection(false, true, 1), false);
  busy.updateReconnection(true, true, 1);
  busy.updateReconnection(false, false, 0);
  assert.equal(busy.snapshot().visible, false);
});

test('busy copy resolves recovery keys and preserves literal captions', () => {
  for (const language of ['EN', 'EL']) {
    const capture = resolveUiBusyCopy({ title: '@CM.CapturingWorkspace' }, language);
    const recovery = resolveUiBusyCopy({ title: '@CM.RecoveringWorkspace' }, language);
    assert.ok(!capture.title.startsWith('@CM.'));
    assert.ok(!recovery.title.startsWith('@CM.'));
    assert.notEqual(capture.title, recovery.title);
    assert.equal(
      resolveUiBusyCopy({ title: 'Literal title', message: 'Literal message' }, language).message,
      'Literal message',
    );
  }
});
