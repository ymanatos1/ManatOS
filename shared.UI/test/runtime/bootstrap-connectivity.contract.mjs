import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import {
  fetchUiTransport,
  subscribeUiConnectivityFailure,
} from '../../dist/api/transport-failure.js';
import { BrowserApiTransport } from '../../dist/api/browser-api-transport.js';
import { ApiTrafficHistory } from '../../dist/debugger/api-traffic-history.js';
import {
  UiBootstrapRuntime,
  uiBootstrapConnectionBlocked,
  uiBootstrapHeaderStatus,
  uiBootstrapOutageCaption,
  uiBootstrapRecoveryTransition,
  uiTransportSessionSuspension,
  uiMutationDispatchGeneration,
} from '../../dist/bootstrap/ui-bootstrap-runtime.js';
import { UiBootstrapClient } from '../../dist/bootstrap/ui-bootstrap.js';
import { ManatosApiClient } from '../../dist/api/api-client.js';
import { BrowserUiPageContentSource } from '../../dist/pages/source.js';
import {
  createUiBrowserSurfaceResourcePort,
  registerUiBrowserSessionRecovery,
} from '../../dist/browser/surface-resource-port.js';

const bootstrap = {
  server: { alive: true, implementationVersion: 'test' },
  api: { version: 'test' },
  ui: {
    pageSizeOptions: [2, 5, 10, 20, 50, 100],
    defaultPageSize: 10,
    showTechnicalErrorDetails: false,
    sessionErrorLogMaxEntries: 20,
    donationsShow: false,
  },
};
const healthy = { alive: true, implementationVersion: 'test' };
const unavailable = { ...healthy, alive: false };
const defer = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
async function until(predicate) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await delay(5);
  }
  assert.fail('Connectivity transition did not complete');
}
const requestFailure = (
  source = 'browser-resource',
  path = '/_manatos/auth/resources/list/sys-users',
) =>
  assert.rejects(
    fetchUiTransport(
      source,
      path,
      {},
      {
        fetcher: async () => {
          throw new TypeError('fetch failed');
        },
      },
    ),
    { code: 'API_UNAVAILABLE' },
  );
async function reply(status, payload, source = 'browser-auth') {
  const exchange = await fetchUiTransport(
    source,
    '/_manatos/auth/session',
    {},
    {
      fetcher: async () => Response.json(payload, { status }),
    },
  );
  return exchange.read((response) => response.json());
}

test('only browser connectivity failures report hints; probes, cancellations and application rejections do not', async () => {
  let hints = 0;
  const unsubscribe = subscribeUiConnectivityFailure(() => hints++);
  try {
    await requestFailure('host-auth');
    await requestFailure('browser-api', '/health');
    await requestFailure('browser-api', 'http://api.example/api/v1/public/ui-bootstrap');
    await assert.rejects(
      fetchUiTransport(
        'browser-api',
        '/api/v1/test',
        {},
        {
          fetcher: async () => {
            throw new DOMException('cancelled', 'AbortError');
          },
        },
      ),
      { code: 'REQUEST_ABORTED' },
    );
    await reply(401, { error: { code: 'SESSION_EXPIRED' } });
    await reply(403, { error: { code: 'FORBIDDEN' } });
    await reply(503, { error: { code: 'ADMIN_API_UNAVAILABLE' } });
    assert.equal(hints, 0);
    await requestFailure();
    await reply(503, { error: { code: 'API_UNAVAILABLE' } });
    await reply(502, { error: { code: 'UI_HOST_UNAVAILABLE' } });
    const gateway = await fetchUiTransport(
      'browser-resource',
      '/_manatos/auth/resources/list/sys-users',
      {},
      { fetcher: async () => new Response('Bad Gateway', { status: 502 }) },
    );
    await assert.rejects(
      gateway.read((response) => response.json()),
      SyntaxError,
    );
    const bodyLost = await fetchUiTransport(
      'browser-resource',
      '/_manatos/auth/resources/list/sys-users',
      {},
      {
        fetcher: async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.error(new TypeError('lost body'));
              },
            }),
            { status: 200 },
          ),
      },
    );
    await assert.rejects(
      bodyLost.read((response) => response.json()),
      { code: 'API_UNAVAILABLE' },
    );
    assert.equal(hints, 5);
    // The direct API transport reads text to preserve its existing envelope handling.
    const previous = globalThis.fetch;
    try {
      globalThis.fetch = async () =>
        Response.json({ error: { code: 'API_UNAVAILABLE' } }, { status: 503 });
      const result = await new BrowserApiTransport().request({
        method: 'GET',
        path: '/api/v1/test',
      });
      assert.equal(result.status, 503);
      assert.equal(hints, 6);
    } finally {
      globalThis.fetch = previous;
    }
  } finally {
    unsubscribe();
  }
  await requestFailure();
  assert.equal(hints, 6);
});

test('concurrent transport hints share one probe; only three failed checks latch outage; explicit Retry requires health and bootstrap', async () => {
  let checks = 0;
  let loads = 0;
  let alive = false;
  let bootstrapAlive = true;
  const first = defer();
  const client = {
    health: async () => {
      checks++;
      return checks === 1 ? first.promise : alive ? healthy : unavailable;
    },
    load: async () => {
      loads++;
      return bootstrapAlive ? bootstrap : { ...bootstrap, server: { alive: false } };
    },
  };
  const runtime = new UiBootstrapRuntime(client, { heartbeatMilliseconds: 60_000 });
  try {
    await runtime.start();
    assert.equal(uiBootstrapHeaderStatus(runtime.snapshot()), 'online');
    await Promise.all(Array.from({ length: 10 }, () => requestFailure()));
    assert.equal(checks, 1);
    assert.equal(runtime.snapshot().consecutiveFailures, 0);
    assert.equal(runtime.snapshot().suspect, true);
    assert.equal(uiBootstrapConnectionBlocked(runtime.snapshot()), true);
    first.resolve(unavailable);
    await until(() => runtime.snapshot().consecutiveFailures === 1);
    assert.equal(uiBootstrapHeaderStatus(runtime.snapshot()), 'retrying');
    await Promise.all(Array.from({ length: 5 }, () => requestFailure()));
    assert.equal(checks, 1);
    assert.equal(await runtime.retry(), false);
    assert.equal(runtime.snapshot().consecutiveFailures, 2);
    assert.equal(await runtime.retry(), false);
    assert.equal(runtime.snapshot().unavailable, true);
    assert.equal(uiBootstrapHeaderStatus(runtime.snapshot()), 'offline');
    await requestFailure();
    assert.equal(checks, 3);
    alive = true;
    bootstrapAlive = false;
    assert.equal(await runtime.retry(), false);
    assert.equal(runtime.snapshot().unavailable, false);
    assert.equal(runtime.snapshot().serverAlive, true);
    assert.equal(runtime.snapshot().ready, false);
    assert.equal(runtime.snapshot().consecutiveFailures, 0);
    assert.equal(uiBootstrapConnectionBlocked(runtime.snapshot()), true);
    assert.equal(uiBootstrapHeaderStatus(runtime.snapshot()), 'online');
    bootstrapAlive = true;
    assert.equal(await runtime.retry(), true);
    assert.equal(runtime.snapshot().unavailable, false);
    assert.equal(runtime.snapshot().consecutiveFailures, 0);
    assert.equal(runtime.snapshot().suspect, false);
    assert.equal(loads, 3);
  } finally {
    runtime.stop();
  }
});

test('a previously started successful check cannot clear a later hint; host failures cannot create an immediate probe loop', async () => {
  let checks = 0;
  let loads = 0;
  const first = defer();
  const second = defer();
  const runtime = new UiBootstrapRuntime(
    {
      health: async () => {
        checks++;
        return checks === 1 ? first.promise : checks === 2 ? second.promise : healthy;
      },
      load: async () => {
        loads++;
        return bootstrap;
      },
    },
    { heartbeatMilliseconds: 60_000 },
  );
  try {
    await runtime.start();
    const old = runtime.retry();
    await requestFailure();
    first.resolve(healthy);
    assert.equal(await old, false);
    await until(() => checks === 2);
    assert.equal(runtime.snapshot().suspect, true);
    second.resolve(healthy);
    await until(() => !uiBootstrapConnectionBlocked(runtime.snapshot()));
    assert.equal(loads, 3);
    await requestFailure();
    assert.equal(runtime.snapshot().suspect, true);
    assert.equal(checks, 2); // one hint-driven check per heartbeat interval
    assert.equal(await runtime.retry(), true);
    assert.equal(checks, 3);
    assert.equal(uiBootstrapConnectionBlocked(runtime.snapshot()), false);
  } finally {
    runtime.stop();
  }
});

test('heartbeat detects and automatically recovers from outages, and ignores retired startup results', async () => {
  let checks = 0;
  let alive = true;
  let first = true;
  const old = defer();
  let oldSignal;
  const runtime = new UiBootstrapRuntime(
    {
      health: async () => {
        checks++;
        return alive ? healthy : unavailable;
      },
      load: async (signal) => {
        if (first) {
          first = false;
          oldSignal = signal;
          return old.promise;
        }
        return bootstrap;
      },
    },
    { heartbeatMilliseconds: 15 },
  );
  try {
    const started = runtime.start();
    runtime.stop();
    assert.equal(oldSignal.aborted, true);
    await runtime.start();
    old.resolve({ ...bootstrap, server: { alive: false } });
    await started;
    assert.equal(runtime.snapshot().consecutiveFailures, 0);
    alive = false;
    await until(() => runtime.snapshot().consecutiveFailures === 1);
    alive = true;
    await until(() => runtime.snapshot().serverAlive);
    alive = false;
    await until(() => runtime.snapshot().unavailable);
    const latchedChecks = checks;
    alive = true;
    await until(() => !runtime.snapshot().unavailable);
    assert.ok(checks > latchedChecks);
    assert.equal(runtime.snapshot().serverAlive, true);
  } finally {
    runtime.stop();
  }
});

// A controlled EventTarget browser environment exercises the real shared owner
// without relying on browser-specific background throttling or actual OS sleep.
function browserEnvironment({ hidden = false, online = true } = {}) {
  const descriptors = new Map(
    ['window', 'document', 'navigator'].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  const view = new EventTarget();
  const document = Object.assign(new EventTarget(), { hidden });
  const navigator = { onLine: online };
  for (const [key, value] of Object.entries({ window: view, document, navigator }))
    Object.defineProperty(globalThis, key, { configurable: true, value });
  return {
    visibility(value) {
      document.hidden = value;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    network(value) {
      navigator.onLine = value;
      view.dispatchEvent(new Event(value ? 'online' : 'offline'));
    },
    page(type) {
      view.dispatchEvent(new Event(type));
    },
    lifecycle(type) {
      document.dispatchEvent(new Event(type));
    },
    restore() {
      for (const [key, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    },
  };
}

test('COM-03 hidden startup defers probes; visibility retires obsolete ownership and resumes once', async () => {
  const environment = browserEnvironment({ hidden: true });
  const retired = defer();
  let checks = 0;
  let loads = 0;
  let retiredSignal;
  const runtime = new UiBootstrapRuntime(
    {
      health: async (signal) => {
        checks++;
        if (checks === 2) {
          retiredSignal = signal;
          return retired.promise;
        }
        return healthy;
      },
      load: async () => {
        loads++;
        return bootstrap;
      },
    },
    { heartbeatMilliseconds: 60_000 },
  );
  try {
    await runtime.start();
    assert.equal(checks, 0);
    assert.equal(loads, 0);
    assert.equal(await runtime.retry(), false);
    environment.visibility(false);
    environment.page('pageshow');
    await until(() => runtime.snapshot().ready);
    assert.equal(checks, 1);
    assert.equal(loads, 1);
    const pending = runtime.retry();
    assert.equal(checks, 2);
    environment.visibility(true);
    assert.equal(retiredSignal.aborted, true);
    environment.visibility(false);
    environment.network(true);
    await until(() => checks === 3);
    retired.resolve(unavailable);
    assert.equal(await pending, false);
    assert.equal(runtime.snapshot().consecutiveFailures, 0);
    assert.equal(runtime.snapshot().serverAlive, true);
    assert.equal(runtime.snapshot().suspect, false);
    runtime.stop();
    environment.visibility(true);
    environment.visibility(false);
    environment.network(true);
    assert.equal(checks, 3);
    await runtime.start();
    assert.equal(loads, 2);
    environment.visibility(true);
    environment.visibility(false);
    await until(() => checks === 4);
    assert.equal(checks, 4);
  } finally {
    runtime.stop();
    environment.restore();
  }
});

test('COM-03 offline and suspended pages defer checks without counting failures', async () => {
  const environment = browserEnvironment();
  let checks = 0;
  let alive = true;
  const runtime = new UiBootstrapRuntime(
    {
      health: async () => {
        checks++;
        return alive ? healthy : unavailable;
      },
      load: async () => bootstrap,
    },
    { heartbeatMilliseconds: 60_000, failureThreshold: 1 },
  );
  try {
    await runtime.start();
    environment.network(false);
    assert.equal(runtime.snapshot().suspect, true);
    assert.equal(await runtime.retry(), false);
    environment.page('pagehide');
    environment.lifecycle('freeze');
    environment.network(true);
    environment.lifecycle('resume');
    assert.equal(checks, 0);
    environment.page('pageshow');
    environment.visibility(false);
    await until(() => !uiBootstrapConnectionBlocked(runtime.snapshot()));
    assert.equal(checks, 1);
    assert.equal(runtime.snapshot().consecutiveFailures, 0);
    alive = false;
    assert.equal(await runtime.retry(), false);
    assert.equal(runtime.snapshot().unavailable, true);
    environment.visibility(true);
    environment.network(false);
    environment.visibility(false);
    assert.equal(checks, 2);
    alive = true;
    environment.network(true);
    await until(() => !runtime.snapshot().unavailable);
    assert.equal(checks, 3);
  } finally {
    runtime.stop();
    environment.restore();
  }
});

test('COM-03 stale scheduling retires overdue probes without suspending a healthy session', async () => {
  const environment = browserEnvironment();
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  let checks = 0;
  const old = defer();
  const replacement = defer();
  let oldSignal;
  const blockedStates = [];
  const runtime = new UiBootstrapRuntime(
    {
      health: async (signal) => {
        checks++;
        if (checks === 1) {
          oldSignal = signal;
          return old.promise;
        }
        if (checks === 2) return replacement.promise;
        return healthy;
      },
      load: async () => bootstrap,
    },
    { heartbeatMilliseconds: 30_000 },
  );
  const unsubscribe = runtime.subscribe((state) => {
    if (uiBootstrapConnectionBlocked(state)) blockedStates.push(state);
  });
  try {
    await runtime.start();
    const online = runtime.snapshot();
    const pending = runtime.retry();
    now += 60_001;
    old.resolve(unavailable);
    assert.equal(await pending, false);
    assert.equal(runtime.snapshot().consecutiveFailures, 0);
    assert.strictEqual(runtime.snapshot(), online);
    assert.equal(checks, 2);
    // The completed obsolete request released its own deadline; it must not
    // be retroactively aborted or allowed to overwrite fresh state.
    assert.equal(oldSignal.aborted, false);
    const fresh = runtime.retry();
    replacement.resolve(healthy);
    assert.equal(await fresh, true);
    assert.strictEqual(runtime.snapshot(), online);
    environment.visibility(true);
    now += 60_001;
    environment.visibility(false);
    assert.strictEqual(runtime.snapshot(), online);
    assert.equal(checks, 3);
    assert.equal(await runtime.retry(), true);
    assert.strictEqual(runtime.snapshot(), online);
    assert.equal(runtime.snapshot().consecutiveFailures, 0);
    assert.deepEqual(blockedStates, []);
  } finally {
    unsubscribe();
    runtime.stop();
    Date.now = originalNow;
    environment.restore();
  }
});

test('browser visibility, freeze and page suspension only schedule probes; genuine resumed failures still suspend access', async () => {
  const environment = browserEnvironment();
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  let checks = 0;
  let response = defer();
  const blockedStates = [];
  const runtime = new UiBootstrapRuntime(
    {
      health: async () => {
        checks++;
        return response.promise;
      },
      load: async () => bootstrap,
    },
    { heartbeatMilliseconds: 30_000 },
  );
  const unsubscribe = runtime.subscribe((state) => {
    if (uiBootstrapConnectionBlocked(state)) blockedStates.push(state);
  });
  try {
    await runtime.start();
    const online = runtime.snapshot();
    for (const [pause, resume] of [
      [() => environment.visibility(true), () => environment.visibility(false)],
      [() => environment.lifecycle('freeze'), () => environment.lifecycle('resume')],
      [() => environment.page('pagehide'), () => environment.page('pageshow')],
    ]) {
      const previousChecks = checks;
      response = defer();
      pause();
      now += 600_000;
      assert.strictEqual(runtime.snapshot(), online);
      assert.equal(await runtime.retry(), false);
      assert.equal(checks, previousChecks);
      resume();
      assert.equal(checks, previousChecks + 1);
      assert.strictEqual(runtime.snapshot(), online);
      const pending = runtime.retry();
      response.resolve(healthy);
      assert.equal(await pending, true);
      assert.strictEqual(runtime.snapshot(), online);
    }
    assert.deepEqual(blockedStates, []);
    environment.visibility(true);
    now += 600_000;
    response = defer();
    environment.visibility(false);
    assert.strictEqual(runtime.snapshot(), online);
    const pending = runtime.retry();
    response.resolve(unavailable);
    assert.equal(await pending, false);
    const failed = runtime.snapshot();
    assert.equal(failed.consecutiveFailures, 1);
    assert.equal(failed.serverAlive, false);
    assert.equal(
      uiBootstrapRecoveryTransition(online, failed, false, 'authenticated'),
      'suspend-transport',
    );
    assert.equal(blockedStates.length, 1);
    response = defer();
    const recovery = runtime.retry();
    response.resolve(healthy);
    assert.equal(await recovery, true);
    assert.equal(uiBootstrapConnectionBlocked(runtime.snapshot()), false);
    assert.equal(
      uiBootstrapRecoveryTransition(failed, runtime.snapshot(), false, 'unverified'),
      'reverify',
    );
  } finally {
    unsubscribe();
    runtime.stop();
    Date.now = originalNow;
    environment.restore();
  }
});

test('COM-03 heartbeat and hints remain quiet while hidden or offline and stop cleans up', async () => {
  const environment = browserEnvironment();
  let checks = 0;
  const runtime = new UiBootstrapRuntime(
    {
      health: async () => (checks++, healthy),
      load: async () => bootstrap,
    },
    { heartbeatMilliseconds: 15 },
  );
  try {
    await runtime.start();
    environment.visibility(true);
    await requestFailure();
    await delay(60);
    assert.equal(checks, 0);
    assert.equal(runtime.snapshot().consecutiveFailures, 0);
    environment.network(false);
    environment.visibility(false);
    await delay(60);
    assert.equal(checks, 0);
    environment.network(true);
    await until(() => !uiBootstrapConnectionBlocked(runtime.snapshot()));
    assert.ok(checks >= 1);
    runtime.stop();
    const stoppedChecks = checks;
    await requestFailure();
    environment.visibility(true);
    environment.visibility(false);
    await delay(60);
    assert.equal(checks, stoppedChecks);
  } finally {
    runtime.stop();
    environment.restore();
  }
});

test('real bootstrap client propagates probe timeout and disposal to its transport', async () => {
  const requests = [];
  const api = new ManatosApiClient({
    request: async (request) => {
      requests.push(request);
      await new Promise((_, reject) => {
        if (request.signal.aborted) reject(request.signal.reason);
        else
          request.signal.addEventListener('abort', () => reject(request.signal.reason), {
            once: true,
          });
      });
    },
  });
  const runtime = new UiBootstrapRuntime(new UiBootstrapClient(api), {
    heartbeatMilliseconds: 60_000,
    probeTimeoutMilliseconds: 10,
  });
  try {
    const starting = runtime.start();
    // COM-01: an execution pause can delay delivery of the deadline beyond its
    // nominal duration. This models scheduler delay in Node, not browser sleep.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    assert.equal(requests[0].signal.aborted, false);
    await starting;
    assert.equal(requests[0].path, '/api/v1/public/ui-bootstrap');
    assert.equal(requests[0].signal.reason.name, 'TimeoutError');
    assert.equal(runtime.snapshot().consecutiveFailures, 0);
    const failure = runtime.snapshot().lastProbeFailure;
    assert.deepEqual(failure, { stage: 'bootstrap', kind: 'timeout' });
    const pending = runtime.retry();
    runtime.stop();
    assert.equal(requests[1].path, '/health');
    assert.equal(requests[1].signal.aborted, true);
    assert.equal(await pending, false);
    assert.equal(runtime.snapshot().consecutiveFailures, 0);
    assert.equal(runtime.snapshot().lastProbeFailure, failure);
  } finally {
    runtime.stop();
  }
});

// COM-01 real HTTP characterization, updated in COM-02 for independent request
// deadlines and bounded failure evidence, with COM-05 independent liveness/readiness.
test('COM-02 real HTTP distinguishes stalled headers, stalled bodies and a healthy API with stalled bootstrap', async () => {
  let scenario = 'healthy';
  const requests = [];
  const server = createServer((request, response) => {
    const health = request.url === '/health';
    requests.push(request.url);
    if (health && scenario === 'headers') return;
    response.setHeader('content-type', 'application/json');
    if (health && scenario === 'body') {
      response.write('{"success":true,');
      return;
    }
    if (!health && scenario === 'bootstrap') return;
    const data = health ? { status: 'ok', version: 'test' } : bootstrap;
    response.end(JSON.stringify({ success: true, data }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const history = new ApiTrafficHistory();
  const transport = new BrowserApiTransport({
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    trafficHistory: history,
  });
  const signals = [];
  const api = new ManatosApiClient({
    request: (request) => {
      signals.push(request.signal);
      return transport.request(request);
    },
  });
  const runtime = new UiBootstrapRuntime(new UiBootstrapClient(api), {
    heartbeatMilliseconds: 60_000,
    probeTimeoutMilliseconds: 2_000,
  });
  try {
    await runtime.start();
    assert.equal(runtime.snapshot().serverAlive, true);

    const retainedBootstrap = runtime.snapshot().bootstrap;
    scenario = 'bootstrap';
    assert.equal(await runtime.retry(), false);
    assert.deepEqual(requests.slice(-2), ['/health', '/api/v1/public/ui-bootstrap']);
    assert.notEqual(signals[1], signals[2]);
    assert.equal(signals[1].aborted, false);
    assert.equal(signals[2].reason.name, 'TimeoutError');
    assert.equal(runtime.snapshot().serverAlive, true);
    assert.equal(runtime.snapshot().ready, false);
    assert.equal(runtime.snapshot().consecutiveFailures, 0);
    assert.equal(runtime.snapshot().unavailable, false);
    assert.equal(uiBootstrapConnectionBlocked(runtime.snapshot()), true);
    assert.equal(uiBootstrapHeaderStatus(runtime.snapshot()), 'online');
    assert.equal(runtime.snapshot().bootstrap, retainedBootstrap);
    const entries = history.entries();
    const completedHealth = entries.find((entry) => entry.path === '/health');
    assert.equal(completedHealth.status, 200);
    assert.equal(completedHealth.state, 'completed');
    const bootstrapFailure = entries.find((entry) => entry.state === 'failed');
    assert.equal(bootstrapFailure.path, '/api/v1/public/ui-bootstrap');
    assert.equal(bootstrapFailure.transportFailure.kind, 'timeout');
    assert.equal(bootstrapFailure.transportFailure.phase, 'request');
    assert.equal(bootstrapFailure.transportFailure.responseStatus, null);
    assert.deepEqual(runtime.snapshot().lastProbeFailure, {
      stage: 'bootstrap',
      kind: 'timeout',
      transport: bootstrapFailure.transportFailure,
    });

    for (const [phase, responseStatus, failureCount] of [
      ['request', null, 1],
      ['response-body', 200, 2],
    ]) {
      scenario = phase === 'request' ? 'headers' : 'body';
      assert.equal(await runtime.retry(), false);
      assert.equal(requests.at(-1), '/health');
      assert.equal(runtime.snapshot().consecutiveFailures, failureCount);
      const failure = history
        .entries()
        .find(
          (entry) =>
            entry.state === 'failed' &&
            entry.path === '/health' &&
            entry.transportFailure.phase === phase,
        );
      assert.equal(failure.transportFailure.kind, 'timeout');
      assert.equal(failure.transportFailure.phase, phase);
      assert.equal(failure.transportFailure.responseStatus, responseStatus);
      assert.deepEqual(runtime.snapshot().lastProbeFailure, {
        stage: 'health',
        kind: 'timeout',
        transport: failure.transportFailure,
      });
    }
    assert.equal(runtime.snapshot().unavailable, false);
    assert.equal(uiBootstrapConnectionBlocked(runtime.snapshot()), true);
    scenario = 'healthy';
    assert.equal(await runtime.retry(), true);
    assert.equal(runtime.snapshot().unavailable, false);
    assert.equal(runtime.snapshot().consecutiveFailures, 0);
    assert.equal(runtime.snapshot().lastProbeFailure, undefined);
  } finally {
    runtime.stop();
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
});

test('COM-02 retains only safe latest probe failure evidence and rejects malformed liveness replies', async () => {
  let body = { success: true, data: { server: { alive: 'true' } } };
  let status = 200;
  const api = new ManatosApiClient({
    request: async () => ({ ok: status === 200, status, statusText: '', body }),
  });
  const runtime = new UiBootstrapRuntime(new UiBootstrapClient(api), {
    heartbeatMilliseconds: 60_000,
  });
  try {
    await runtime.start();
    assert.deepEqual(runtime.snapshot().lastProbeFailure, {
      stage: 'bootstrap',
      kind: 'invalid-response',
    });
    status = 503;
    body = { success: false, error: { code: 'PRIVATE', message: 'PRIVATE' } };
    assert.equal(await runtime.retry(), false);
    assert.deepEqual(runtime.snapshot().lastProbeFailure, { stage: 'health', kind: 'http' });
    status = 200;
    body = { success: true, data: { status: 'error' } };
    assert.equal(await runtime.retry(), false);
    assert.deepEqual(runtime.snapshot().lastProbeFailure, { stage: 'health', kind: 'not-alive' });
    assert.equal(runtime.snapshot().unavailable, false);
    body = { success: true, data: { status: true } };
    assert.equal(await runtime.retry(), false);
    assert.deepEqual(runtime.snapshot().lastProbeFailure, {
      stage: 'health',
      kind: 'invalid-response',
    });
    assert.equal(runtime.snapshot().unavailable, true);
  } finally {
    runtime.stop();
  }
});

test('COM-08 malformed bootstrap documents cannot publish readiness or invalidate verified health', async () => {
  let current = bootstrap;
  const api = new ManatosApiClient({
    request: async ({ path }) => ({
      ok: true,
      status: 200,
      statusText: '',
      body: {
        success: true,
        data: path === '/health' ? { status: 'ok', version: 'test' } : current,
      },
    }),
  });
  const runtime = new UiBootstrapRuntime(new UiBootstrapClient(api), {
    heartbeatMilliseconds: 60_000,
  });
  try {
    await runtime.start();
    assert.equal(runtime.snapshot().ready, true);
    for (const malformed of [
      { server: bootstrap.server },
      { ...bootstrap, api: {} },
      { ...bootstrap, ui: {} },
      { ...bootstrap, ui: { ...bootstrap.ui, pageSizeOptions: ['20'] } },
      { ...bootstrap, ui: { ...bootstrap.ui, defaultPageSize: null } },
      { ...bootstrap, ui: { ...bootstrap.ui, sessionErrorLogMaxEntries: null } },
      { ...bootstrap, ui: { ...bootstrap.ui, donationsShow: 'false' } },
    ]) {
      current = malformed;
      assert.equal(await runtime.retry(), false);
      const state = runtime.snapshot();
      assert.equal(state.serverAlive, true);
      assert.equal(state.ready, false);
      assert.equal(state.unavailable, false);
      assert.equal(state.consecutiveFailures, 0);
      assert.equal(state.bootstrap, bootstrap);
      assert.equal(uiBootstrapConnectionBlocked(state), true);
      assert.deepEqual(state.lastProbeFailure, { stage: 'bootstrap', kind: 'invalid-response' });
    }
    current = bootstrap;
    assert.equal(await runtime.retry(), true);
    assert.equal(runtime.snapshot().ready, true);
    assert.equal(runtime.snapshot().lastProbeFailure, undefined);
  } finally {
    runtime.stop();
  }
});

test('an actual interrupted mutation triggers one connectivity probe and is never retried during recovery', async () => {
  let alive = true;
  let mutations = 0;
  let checks = 0;
  const server = createServer((request, response) => {
    if (request.url === '/api/v1/test-mutation') {
      mutations++;
      request.socket.destroy();
      return;
    }
    if (request.url === '/health') checks++;
    response.setHeader('content-type', 'application/json');
    if (!alive) {
      response.statusCode = 503;
      response.end(JSON.stringify({ error: { code: 'API_UNAVAILABLE' } }));
      return;
    }
    const data = request.url === '/health' ? { status: 'ok', version: 'test' } : bootstrap;
    response.end(JSON.stringify({ success: true, data }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const api = new ManatosApiClient(
    new BrowserApiTransport({
      baseUrl: `http://127.0.0.1:${server.address().port}`,
    }),
  );
  const runtime = new UiBootstrapRuntime(new UiBootstrapClient(api), {
    heartbeatMilliseconds: 60_000,
  });
  try {
    await runtime.start();
    assert.equal(runtime.snapshot().serverAlive, true);
    alive = false;
    await assert.rejects(api.post('/api/v1/test-mutation', { value: 'test' }), {
      code: 'API_UNAVAILABLE',
    });
    await until(() => runtime.snapshot().consecutiveFailures === 1);
    assert.equal(checks, 1);
    assert.equal(mutations, 1);
    alive = true;
    assert.equal(await runtime.retry(), true);
    assert.equal(checks, 2);
    assert.equal(mutations, 1);
    assert.equal(uiBootstrapConnectionBlocked(runtime.snapshot()), false);
  } finally {
    runtime.stop();
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
});

test('canonical host transition distinguishes transient failure, confirmed outage and interrupted recovery', () => {
  const online = {
    ready: true,
    serverAlive: true,
    bootstrap,
    consecutiveFailures: 0,
    unavailable: false,
    suspect: false,
  };
  const suspect = { ...online, suspect: true };
  const failed = { ...online, serverAlive: false, consecutiveFailures: 1 };
  const outage = { ...failed, consecutiveFailures: 3, unavailable: true };
  const notReady = { ...online, ready: false };
  assert.equal(uiBootstrapOutageCaption(outage), 'ManatOsUnresponsive');
  assert.equal(uiBootstrapOutageCaption(notReady), 'BootstrapUnavailable');
  assert.equal(uiBootstrapOutageCaption(online), 'ManatOsRecoveryPending');
  for (const [previous, current, latched, status, expected] of [
    [online, suspect, false, 'authenticated', 'suspend-transport'],
    [suspect, failed, false, 'unverified', null],
    [failed, outage, false, 'unverified', 'suspend-outage'],
    [outage, outage, true, 'unverified', null],
    [online, notReady, false, 'authenticated', 'suspend-transport'],
    [outage, notReady, true, 'unverified', 'refresh-outage'],
    [notReady, online, false, 'unverified', 'reverify'],
    [outage, online, true, 'unverified', 'refresh-outage'],
    [online, suspect, true, 'interrupted', 'suspend-outage'],
    [online, suspect, true, 'unverified', 'suspend-outage'],
    [suspect, online, false, 'unverified', 'reverify'],
    [failed, online, false, 'interrupted', null],
    [suspect, suspect, false, 'unverified', null],
    [online, online, false, 'authenticated', null],
  ])
    assert.equal(uiBootstrapRecoveryTransition(previous, current, latched, status), expected);
  assert.equal(
    uiBootstrapRecoveryTransition(outage, online, true, 'unverified', true),
    'recover-outage',
  );
  assert.equal(
    uiBootstrapRecoveryTransition(online, online, true, 'unverified', true),
    'recover-outage',
  );
  assert.equal(uiBootstrapRecoveryTransition(online, online, true, 'interrupted', true), null);
  assert.equal(uiBootstrapRecoveryTransition(online, online, false, 'authenticated', true), null);
  assert.equal(
    uiBootstrapRecoveryTransition(online, suspect, true, 'anonymous', false),
    'suspend-outage',
  );
  for (const status of [
    'anonymous',
    'restoring',
    'authenticated',
    'interrupted',
    'unverified',
    'signing-out',
  ]) {
    assert.equal(
      uiMutationDispatchGeneration(online, status, false, false, 5, true),
      status === 'authenticated' ? 5 : null,
    );
    assert.equal(uiMutationDispatchGeneration(online, status, false, false, 5, false), null);
    assert.equal(uiMutationDispatchGeneration(online, status, true, false, 5, true), null);
    assert.equal(uiMutationDispatchGeneration(online, status, false, true, 5, true), null);
    for (const blocked of [suspect, failed, outage, notReady])
      assert.equal(uiMutationDispatchGeneration(blocked, status, false, false, 5, true), null);
    assert.equal(uiTransportSessionSuspension(status, true, false), null);
    assert.equal(uiTransportSessionSuspension(status, false, true), null);
    assert.equal(
      uiTransportSessionSuspension(status, false, false),
      status === 'interrupted'
        ? 'invalidate'
        : ['authenticated', 'restoring'].includes(status)
          ? 'suspend'
          : null,
    );
  }
});

test('a suspended host cannot dispatch a new Save or Entry action, even after its delayed CSRF resolves', async () => {
  const probe = defer();
  const runtime = new UiBootstrapRuntime(
    { health: () => probe.promise, load: async () => bootstrap },
    { heartbeatMilliseconds: 60_000 },
  );
  let generation = 1;
  let status = 'authenticated';
  let previous = runtime.snapshot();
  const unsubscribe = runtime.subscribe((state) => {
    const transition = uiBootstrapRecoveryTransition(previous, state, false, status);
    previous = state;
    if (transition === 'suspend-transport') {
      generation++;
      status = 'unverified';
    }
  });
  let recoveryCount = 0;
  const unregister = registerUiBrowserSessionRecovery(
    async (intent) => {
      if (intent !== 'interrupted-operation' || status === 'interrupted') recoveryCount++;
      return false;
    },
    () => uiMutationDispatchGeneration(runtime.snapshot(), status, false, false, generation, true),
  );
  const save = {
    kind: 'sysbo.entry-save',
    entityKey: 'sys-applications',
    payload: { recordId: null },
  };
  const action = {
    kind: 'sysbo.entry-action',
    entityKey: 'sys-applications',
    recordId: 'id',
    intent: { kind: 'delete' },
  };
  const cancelled = { code: 'SAVE_CONTINUATION_CANCELLED', execution: 'rejected-before-dispatch' };
  const csrf = defer();
  let csrfCalls = 0;
  let mutations = 0;
  const port = createUiBrowserSurfaceResourcePort(async (url) => {
    if (url.endsWith('/csrf')) {
      csrfCalls++;
      return csrf.promise;
    }
    mutations++;
    return Response.json({ success: true, data: {} });
  });
  try {
    await runtime.start();
    const pending = port.request(save, { shouldContinue: () => true });
    assert.equal(csrfCalls, 1);
    await requestFailure();
    assert.equal(runtime.snapshot().suspect, true);
    await assert.rejects(port.request(action), cancelled);
    assert.equal(csrfCalls, 1);
    // Even a later verified session must not release this earlier pending attempt.
    probe.resolve(healthy);
    await until(() => !uiBootstrapConnectionBlocked(runtime.snapshot()));
    status = 'authenticated';
    generation++;
    csrf.resolve(Response.json({ data: { csrfToken: 'token' } }));
    await assert.rejects(pending, cancelled);
    assert.equal(mutations, 0);
    assert.equal(recoveryCount, 0);
    // An explicit new operation with its own CSRF is still allowed.
    const newPort = createUiBrowserSurfaceResourcePort(async (url) => {
      if (url.endsWith('/csrf')) return Response.json({ data: { csrfToken: 'new-token' } });
      mutations++;
      return Response.json({ success: true, data: 'saved' });
    });
    assert.equal(await newPort.request(save), 'saved');
    assert.equal(mutations, 1);
  } finally {
    unregister();
    unsubscribe();
    runtime.stop();
  }
});

test('confirmed pre-dispatch 401 recovery starts a new verified attempt, not a delayed-CSRF replay', async () => {
  const online = {
    ready: true,
    serverAlive: true,
    bootstrap,
    consecutiveFailures: 0,
    unavailable: false,
    suspect: false,
  };
  let generation = 1;
  let status = 'authenticated';
  let recoveries = 0;
  let csrfCalls = 0;
  let posts = 0;
  const unregister = registerUiBrowserSessionRecovery(
    async () => {
      recoveries++;
      status = 'interrupted';
      generation++;
      await Promise.resolve();
      status = 'authenticated';
      generation++;
      return true;
    },
    () => uiMutationDispatchGeneration(online, status, false, false, generation, true),
  );
  try {
    const port = createUiBrowserSurfaceResourcePort(async (url) => {
      if (url.endsWith('/csrf')) {
        csrfCalls++;
        if (csrfCalls === 1)
          return Response.json({ error: { code: 'SESSION_EXPIRED' } }, { status: 401 });
        return Response.json({ data: { csrfToken: 'token' } });
      }
      posts++;
      return Response.json({ success: true, data: 'saved' });
    });
    const save = {
      kind: 'sysbo.entry-save',
      entityKey: 'sys-applications',
      payload: { recordId: null },
    };
    assert.equal(await port.request(save, { shouldContinue: () => true }), 'saved');
    assert.equal(recoveries, 1);
    assert.equal(csrfCalls, 2);
    assert.equal(posts, 1);
  } finally {
    unregister();
  }
});

test('retiring a registered host cancels an Entry action awaiting CSRF even with unchanged generation', async () => {
  const unregister = registerUiBrowserSessionRecovery(
    async () => false,
    () => 1,
  );
  const csrf = defer();
  let requests = 0;
  const port = createUiBrowserSurfaceResourcePort(async (url) => {
    requests++;
    if (url.endsWith('/csrf')) return csrf.promise;
    assert.fail('Retired host attempted mutation dispatch');
  });
  try {
    const pending = port.request({
      kind: 'sysbo.entry-action',
      entityKey: 'sys-applications',
      recordId: 'id',
      intent: { kind: 'delete' },
    });
    unregister();
    csrf.resolve(Response.json({ data: { csrfToken: 'retired' } }));
    await assert.rejects(pending, {
      code: 'SAVE_CONTINUATION_CANCELLED',
      execution: 'rejected-before-dispatch',
    });
    assert.equal(requests, 1);
  } finally {
    unregister();
  }
});

const rejectedSession = () =>
  Response.json(
    {
      success: false,
      error: { code: 'SESSION_EXPIRED', execution: 'rejected-before-dispatch' },
    },
    { status: 401 },
  );

const recoverySave = {
  kind: 'sysbo.entry-save',
  entityKey: 'sys-applications',
  payload: { recordId: null },
};
const recoveryAction = {
  kind: 'sysbo.entry-action',
  entityKey: 'sys-applications',
  recordId: 'id',
  intent: { kind: 'delete' },
};
const recoveryRead = { kind: 'sysbo.entry', entityKey: 'sys-applications', recordId: 'id' };
const activeOperation = { shouldContinue: () => true };

for (const [label, request, rejectionStage] of [
  ['Save CSRF', recoverySave, 'csrf'],
  ['Entry action CSRF', recoveryAction, 'csrf'],
  ['Save resource', recoverySave, 'resource'],
  ['Entry action resource', recoveryAction, 'resource'],
  ['Entry read', recoveryRead, 'resource'],
]) {
  for (const nextGeneration of [null, 3]) {
    test(`F7 stale ${label} 401 cannot start recovery during ${nextGeneration === null ? 'suspension' : 'a newer verified generation'}`, async () => {
      let generation = 1;
      let recoveries = 0;
      let requests = 0;
      const rejected = defer();
      const unregister = registerUiBrowserSessionRecovery(
        async () => {
          recoveries++;
          return true;
        },
        () => generation,
      );
      try {
        const port = createUiBrowserSurfaceResourcePort(async (url) => {
          requests++;
          const stage = url.endsWith('/csrf') ? 'csrf' : 'resource';
          if (stage === rejectionStage) return rejected.promise;
          return Response.json({ data: { csrfToken: 'token' } });
        });
        const pending = port.request(request, activeOperation);
        const expected = rejectionStage === 'resource' && request !== recoveryRead ? 2 : 1;
        await until(() => requests === expected);
        generation = nextGeneration;
        rejected.resolve(rejectedSession());
        await assert.rejects(pending, {
          code: 'SESSION_EXPIRED',
          execution: 'rejected-before-dispatch',
        });
        assert.equal(recoveries, 0);
        assert.equal(requests, expected);
      } finally {
        unregister();
      }
    });
  }
}

test('F7 concurrent failures from the same verified generation join only its pending ReSignIn', async () => {
  let generation = 1;
  let recoveries = 0;
  let csrfCalls = 0;
  let readCalls = 0;
  let posts = 0;
  const first = defer();
  const second = defer();
  const late = defer();
  const verification = defer();
  const unregister = registerUiBrowserSessionRecovery(
    () => {
      recoveries++;
      generation = null;
      return verification.promise;
    },
    () => generation,
  );
  try {
    const port = createUiBrowserSurfaceResourcePort(async (url) => {
      if (url.endsWith('/csrf')) {
        if (++csrfCalls === 1) return first.promise;
        return Response.json({ data: { csrfToken: 'fresh' } });
      }
      if (url.includes('/entry/')) {
        if (++readCalls === 1) return second.promise;
        if (readCalls === 2) return late.promise;
        return Response.json({ success: true, data: 'read' });
      }
      posts++;
      return Response.json({ success: true, data: 'saved' });
    });
    const save = port.request(recoverySave, activeOperation);
    const read = port.request(recoveryRead, activeOperation);
    const retired = port.request(recoveryRead, activeOperation);
    const retiredRejection = assert.rejects(retired, { code: 'SESSION_EXPIRED' });
    first.resolve(rejectedSession());
    await until(() => recoveries === 1);
    second.resolve(rejectedSession());
    await delay(0);
    generation = 2;
    verification.resolve(true);
    assert.deepEqual(await Promise.all([save, read]), ['saved', 'read']);
    late.resolve(rejectedSession());
    await retiredRejection;
    assert.equal(recoveries, 1);
    assert.equal(csrfCalls, 2);
    assert.equal(readCalls, 3);
    assert.equal(posts, 1);
  } finally {
    unregister();
  }
});

test('passive read expiry interrupts the owner without requesting ReSignIn', async () => {
  let generation = 1;
  const intents = [];
  let reads = 0;
  const unregister = registerUiBrowserSessionRecovery(
    async (intent) => {
      intents.push(intent);
      generation = null;
      return false;
    },
    () => generation,
  );
  try {
    const port = createUiBrowserSurfaceResourcePort(async () => {
      reads++;
      return rejectedSession();
    });
    await assert.rejects(port.request(recoveryRead, activeOperation), { code: 'SESSION_EXPIRED' });
    assert.deepEqual(intents, ['passive-expiry']);
    assert.equal(generation, null);
    assert.equal(reads, 1);
    // Subsequent passive reads cannot demand authentication either.
    await assert.rejects(port.request(recoveryRead, activeOperation), { code: 'SESSION_EXPIRED' });
    assert.deepEqual(intents, ['passive-expiry']);
  } finally {
    unregister();
  }
});

for (const superseded of [false, true]) {
  test(`F7 retried read: ${superseded ? 'stale rejection' : 'passive expiry'}`, async () => {
    let generation = 1;
    const intents = [];
    let reads = 0;
    let csrfCalls = 0;
    let posts = 0;
    const firstWrite = defer();
    const firstRead = defer();
    const verification = defer();
    const retriedRead = defer();
    const unregister = registerUiBrowserSessionRecovery(
      async (intent) => {
        intents.push(intent);
        generation = null;
        if (intent === 'passive-expiry') return false;
        return verification.promise;
      },
      () => generation,
    );
    try {
      const port = createUiBrowserSurfaceResourcePort(async (url) => {
        if (url.endsWith('/csrf')) {
          if (++csrfCalls === 1) return firstWrite.promise;
          return Response.json({ data: { csrfToken: 'fresh' } });
        }
        if (url.includes('/entry/')) {
          if (++reads === 1) return firstRead.promise;
          return retriedRead.promise;
        }
        posts++;
        return Response.json({ success: true, data: 'saved' });
      });
      const write = port.request(recoverySave, activeOperation);
      const read = port.request(recoveryRead, activeOperation);
      const rejectedRead = assert.rejects(read, { code: 'SESSION_EXPIRED' });
      firstWrite.resolve(rejectedSession());
      await until(() => intents.length === 1);
      firstRead.resolve(rejectedSession());
      await delay(0);
      generation = 2;
      verification.resolve(true);
      await until(() => reads === 2);
      assert.equal(await write, 'saved');
      if (superseded) generation = 3;
      retriedRead.resolve(rejectedSession());
      await rejectedRead;
      assert.deepEqual(
        intents,
        superseded ? ['requested-expiry'] : ['requested-expiry', 'passive-expiry'],
      );
      assert.equal(reads, 2);
      assert.equal(posts, 1);
    } finally {
      unregister();
    }
  });
}

test('a new expired-session mutation requests ReSignIn without replay', async () => {
  let generation = null;
  const intents = [];
  let requests = 0;
  const verification = defer();
  const unregister = registerUiBrowserSessionRecovery(
    (intent) => {
      intents.push(intent);
      return verification.promise;
    },
    () => generation,
  );
  try {
    const port = createUiBrowserSurfaceResourcePort(async (url) => {
      requests++;
      if (url.endsWith('/csrf')) return Response.json({ data: { csrfToken: 'fresh' } });
      return Response.json({ success: true, data: 'saved' });
    });
    const cancelled = {
      code: 'SAVE_CONTINUATION_CANCELLED',
      execution: 'rejected-before-dispatch',
    };
    await assert.rejects(port.request(recoverySave, { shouldContinue: () => false }), cancelled);
    assert.deepEqual(intents, []);
    await assert.rejects(port.request(recoverySave, activeOperation), cancelled);
    assert.deepEqual(intents, ['interrupted-operation']);
    assert.equal(requests, 0);
    generation = 2;
    verification.resolve(true);
    await delay(0);
    assert.equal(requests, 0);
    assert.equal(await port.request(recoverySave, activeOperation), 'saved');
    assert.equal(requests, 2);
  } finally {
    unregister();
  }
});

test('F7 cancelled or retired recovery cannot dispatch a waiting Save', async () => {
  for (const retired of [false, true]) {
    let generation = 1;
    let recoveries = 0;
    let requests = 0;
    const verification = defer();
    const unregister = registerUiBrowserSessionRecovery(
      () => {
        recoveries++;
        generation = null;
        return verification.promise;
      },
      () => generation,
    );
    try {
      const port = createUiBrowserSurfaceResourcePort(async () => {
        requests++;
        return rejectedSession();
      });
      const pending = port.request(recoverySave, activeOperation);
      await until(() => recoveries === 1);
      if (retired) unregister();
      generation = 2;
      verification.resolve(retired);
      await assert.rejects(pending, { code: 'SESSION_EXPIRED' });
      assert.equal(requests, 1);
      assert.equal(recoveries, 1);
    } finally {
      unregister();
    }
  }
});

test('COM-04 outage heartbeat has bounded backoff and manual Retry joins one active probe', async () => {
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  let checks = 0;
  let loads = 0;
  let alive = false;
  let response = null;
  const runtime = new UiBootstrapRuntime(
    {
      health: async () => {
        checks++;
        return response ? response.promise : alive ? healthy : unavailable;
      },
      load: async () => {
        loads++;
        return bootstrap;
      },
    },
    { heartbeatMilliseconds: 10, failureThreshold: 1 },
  );
  try {
    await runtime.start();
    assert.equal(await runtime.retry(), false);
    assert.equal(runtime.snapshot().unavailable, true);
    assert.equal(checks, 1);
    now += 19;
    await delay(35);
    assert.equal(checks, 1);
    now += 1;
    await until(() => runtime.snapshot().consecutiveFailures === 2);
    assert.equal(checks, 2);
    now += 39;
    await delay(35);
    assert.equal(checks, 2);
    now += 1;
    await until(() => runtime.snapshot().consecutiveFailures === 3);
    assert.equal(checks, 3);
    // Backoff is capped, not progressively unbounded.
    now += 40;
    response = defer();
    await until(() => checks === 4);
    const one = runtime.retry();
    const two = runtime.retry();
    assert.strictEqual(one, two);
    assert.equal(checks, 4);
    response.resolve(healthy);
    assert.equal(await one, true);
    assert.equal(await two, true);
    assert.equal(loads, 2); // recovery always refreshes bootstrap
    assert.equal(runtime.snapshot().unavailable, false);
    assert.equal(runtime.snapshot().consecutiveFailures, 0);
  } finally {
    runtime.stop();
    Date.now = originalNow;
  }
});

test('COM-04 a retired joined verification settles promptly and cannot publish obsolete success', async () => {
  const environment = browserEnvironment();
  const retired = defer();
  let checks = 0;
  const runtime = new UiBootstrapRuntime(
    {
      health: async () => (++checks === 1 ? retired.promise : healthy),
      load: async () => bootstrap,
    },
    { heartbeatMilliseconds: 60_000 },
  );
  try {
    await runtime.start();
    const one = runtime.retry();
    const two = runtime.retry();
    assert.strictEqual(one, two);
    environment.visibility(true);
    assert.equal(await one, false);
    assert.equal(await two, false);
    assert.equal(runtime.snapshot().consecutiveFailures, 0);
    environment.visibility(false);
    const current = runtime.retry();
    assert.equal(await current, true);
    retired.resolve(unavailable);
    await delay(0);
    assert.equal(checks, 2);
    assert.equal(runtime.snapshot().serverAlive, true);
    assert.equal(runtime.snapshot().consecutiveFailures, 0);
  } finally {
    runtime.stop();
    environment.restore();
  }
});

test('COM-04 completed verifications trigger the existing host recovery, including incomplete host recovery, not dismissed ReSignIn', async () => {
  let alive = true;
  let hostOutage = false;
  let session = 'unverified';
  let recoveryAttempts = 0;
  let checks = 0;
  const runtime = new UiBootstrapRuntime(
    {
      health: async () => {
        checks++;
        return alive ? healthy : unavailable;
      },
      load: async () => bootstrap,
    },
    { heartbeatMilliseconds: 15, failureThreshold: 1 },
  );
  let previous = runtime.snapshot();
  const unsubscribe = runtime.subscribe((state, verified) => {
    const transition = uiBootstrapRecoveryTransition(
      previous,
      state,
      hostOutage,
      session,
      verified,
    );
    previous = state;
    if (transition === 'suspend-outage') {
      hostOutage = true;
      session = 'unverified';
    } else if (transition === 'recover-outage') {
      recoveryAttempts++;
      // Simulate an incomplete first host recovery and a retained owner on the next.
      if (recoveryAttempts === 2) session = 'interrupted';
    }
  });
  try {
    await runtime.start();
    alive = false;
    assert.equal(await runtime.retry(), false);
    assert.equal(hostOutage, true);
    alive = true;
    await until(() => recoveryAttempts === 2);
    assert.equal(session, 'interrupted');
    const afterRecovery = checks;
    await until(() => checks >= afterRecovery + 2);
    assert.equal(recoveryAttempts, 2);
    assert.equal(hostOutage, true); // no release before verified ReSignIn
    assert.equal(
      uiMutationDispatchGeneration(runtime.snapshot(), session, hostOutage, false, 1, true),
      null,
    );
    alive = false;
    assert.equal(await runtime.retry(), false);
    assert.equal(session, 'unverified');
    alive = true;
    assert.equal(await runtime.retry(), true);
    assert.equal(recoveryAttempts, 3);
  } finally {
    unsubscribe();
    runtime.stop();
  }
});

test('COM-04 UI host page reads have a disposable deadline across locale fallback and body', async () => {
  const originalFetch = globalThis.fetch;
  const source = new BrowserUiPageContentSource(100);
  const page = { folder: 'Home', name: 'Home' };
  const calls = [];
  let mode = 'body';
  globalThis.fetch = async (url, options) => {
    calls.push({ url, signal: options.signal });
    if (url.endsWith('-EL.html')) return new Response(null, { status: 404 });
    if (mode === 'ok') return new Response('Home');
    return new Response(
      new ReadableStream({
        start(controller) {
          options.signal.addEventListener('abort', () => controller.error(options.signal.reason), {
            once: true,
          });
        },
      }),
    );
  };
  try {
    await assert.rejects(source.readPage(page, 'el'), { name: 'TimeoutError' });
    assert.equal(calls.length, 2);
    assert.strictEqual(calls[0].signal, calls[1].signal);
    assert.equal(calls[1].signal.aborted, true);
    mode = 'ok';
    assert.equal(await source.readPage(page), 'Home');
    const completed = calls.at(-1).signal;
    await delay(120);
    assert.equal(completed.aborted, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
