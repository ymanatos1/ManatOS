/** Native API CTX2 diagnostic isolation, without HTTP transport dependencies. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiRequestDiagnosticsCollector } from '../dist/debug/request-diagnostics.js';
import {
  API_CONTEXT_SNAPSHOT_LIMITS,
  ApiContextSnapshotWriter,
  composeApiContextSnapshotCaptures,
} from '../dist/context/api-context-snapshot.js';
import { API_RUN_ID } from '../dist/context/api-run-id.js';
import { ApiContextRuntime, apiContextRuntime } from '../dist/context/api-context-runtime.js';
import { logger } from '../dist/logging/logger.js';

const request = (correlation, fn) =>
  apiContextRuntime.runRequest(correlation, { method: 'GET', path: '/diagnostic-test' }, fn);

test('collector partitions same-correlation concurrent logs by trusted native request owner', async () => {
  const collector = new ApiRequestDiagnosticsCollector();
  const outputs = await Promise.all(
    ['A', 'B'].map((marker) =>
      request('same-client-header', async () => {
        const internalId = apiContextRuntime.currentInternalRequestId();
        collector.begin(internalId, 'same-client-header');
        await new Promise((resolve) => setTimeout(resolve, marker === 'A' ? 12 : 2));
        logger.info('distinct request log', { marker, password: `${marker}-secret` });
        const result = collector.complete(internalId, () =>
          apiContextRuntime.currentRequestSnapshot(),
        );
        apiContextRuntime.endRequest();
        return { internalId, result };
      }),
    ),
  );
  assert.notEqual(outputs[0].internalId, outputs[1].internalId);
  for (const [index, output] of outputs.entries()) {
    assert.equal(output.result.requestId, 'same-client-header');
    assert.deepEqual(
      output.result.logs.filter((x) => x.marker).map((x) => x.marker),
      [index === 0 ? 'A' : 'B'],
    );
    assert.equal(output.result.logs.find((x) => x.marker).password, '[REDACTED]');
    assert.ok(!JSON.stringify(output.result).includes(`${index === 0 ? 'A' : 'B'}-secret`));
  }
  assert.equal(apiContextRuntime.tree().getChild('api').getChildren().length, 0);
});

test('snapshot writer uses internal owner ID for directories and sanitizes native context', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ctx2-api-owner-'));
  const writer = new ApiContextSnapshotWriter({
    settings: () => ({ enabled: true, outputDirectory: dir }),
    warn: () => {},
  });
  const results = await Promise.all(
    ['X', 'Y'].map((marker) =>
      request('reused/external-header', async () => {
        const own = apiContextRuntime.currentOwnership();
        const old = apiContextRuntime.currentRequestSnapshot();
        const snapshot = {
          ...old,
          context: { id: own.internalId, resources: { accessToken: `${marker}-private` }, marker },
        };
        const { context, ...target } = snapshot;
        writer.prepareRequest(target)(context);
        apiContextRuntime.endRequest();
        return { internalId: own.internalId, marker };
      }),
    ),
  );
  await writer.flush();
  assert.notEqual(results[0].internalId, results[1].internalId);
  for (const { internalId, marker } of results) {
    const content = JSON.parse(
      await readFile(
        join(dir, new Date().toISOString().slice(0, 10), API_RUN_ID, internalId, 'api.json'),
        'utf8',
      ),
    );
    assert.equal(content.snapshot.apiRunId, API_RUN_ID);
    assert.equal(content.snapshot.internalId, internalId);
    assert.equal(content.snapshot.callId, 'reused/external-header');
    assert.equal(content.ctx.marker, marker);
    assert.equal(content.ctx.resources.accessToken, '[REDACTED]');
    assert.ok(!JSON.stringify(content).includes(`${marker}-private`));
  }
  assert.equal(apiContextRuntime.tree().getChild('api').getChildren().length, 0);
});

test('Q4 concurrent collector admission is bounded and released on discard or completion', async () => {
  const { DIAGNOSTIC_LIMITS } = await import('@manatos/shared/modern');
  const collector = new ApiRequestDiagnosticsCollector();
  for (let i = 0; i < DIAGNOSTIC_LIMITS.activeRequests; i++)
    assert.equal(collector.begin(`owner-${i}`, 'same-correlation'), true);
  assert.equal(collector.begin('overflow', 'same-correlation'), false);
  collector.discard('owner-0');
  assert.equal(collector.begin('overflow', 'same-correlation'), true);
  assert.equal(collector.complete('overflow').requestId, 'same-correlation');
  assert.equal(collector.begin('next', 'same-correlation'), true);
  for (let i = 1; i < DIAGNOSTIC_LIMITS.activeRequests; i++) collector.discard(`owner-${i}`);
  collector.discard('next');
});

test('Q4 request capture bounds counts and UTF-8 bytes without limiting persistent logging', async () => {
  const { DIAGNOSTIC_LIMITS, diagnosticJsonBytes } = await import('@manatos/shared/modern');
  const collector = new ApiRequestDiagnosticsCollector();
  await request('bounded', async () => {
    const own = apiContextRuntime.currentOwnership();
    assert.equal(collector.begin(own.internalId, 'bounded'), true);
    let persisted = 0;
    const unsubscribe = logger.subscribe((entry) => {
      if (entry.message === 'Q4 capture') persisted++;
    });
    try {
      const snapshot = apiContextRuntime.currentRequestSnapshot();
      for (let i = 0; i < DIAGNOSTIC_LIMITS.requestContexts + 3; i++)
        collector.prepareLevel({
          callId: snapshot.callId,
          internalId: snapshot.internalId,
          callPath: snapshot.callPath,
          levelPath: `storage-${i}`,
          diagnosticGroup: 'storage',
          diagnosticLevelIds: [String(i)],
        })?.({ value: i });
      for (let i = 0; i < DIAGNOSTIC_LIMITS.requestLogs + 5; i++)
        logger.info('Q4 capture', { marker: i, password: 'PRIVATE', data: 'α'.repeat(1_500) });
      const result = collector.complete(own.internalId, () => snapshot);
      assert.equal(persisted, DIAGNOSTIC_LIMITS.requestLogs + 5);
      assert.equal(result.storageContexts.length, DIAGNOSTIC_LIMITS.requestContexts);
      assert.ok(result.logs.length > 0 && result.logs.length < DIAGNOSTIC_LIMITS.requestLogs);
      assert.equal(result.truncated, true);
      assert.ok(diagnosticJsonBytes(result) <= DIAGNOSTIC_LIMITS.requestBytes);
      assert.ok(!JSON.stringify(result).includes('PRIVATE'));
      assert.ok(Object.isFrozen(result.storageContexts[0].ctx));
    } finally {
      unsubscribe();
      apiContextRuntime.endRequest(own);
    }
  });
});

test('Q4 oversized contexts retain an explicit truncated tab and other independent captures', async () => {
  const collector = new ApiRequestDiagnosticsCollector();
  await request('large-context', async () => {
    const own = apiContextRuntime.currentOwnership();
    collector.begin(own.internalId, 'large-context');
    const root = apiContextRuntime.currentRequestSnapshot();
    const snapshot = { ...root, context: { enormous: '\\'.repeat(90_000) } };
    collector.prepareLevel({
      callId: root.callId,
      internalId: root.internalId,
      callPath: root.callPath,
      levelPath: 'storage',
      diagnosticGroup: 'storage',
      diagnosticLevelIds: ['1'],
    })(root.context);
    const result = collector.complete(own.internalId, () => snapshot);
    assert.equal(result.truncated, true);
    assert.equal(result.apiContext.ctx, '[Truncated]');
    assert.equal(result.storageContexts.length, 1);
    apiContextRuntime.endRequest(own);
  });
});

test('Q4 oversized rejected items also exhaust the bounded capture attempt allowance', async () => {
  const { ApiDiagnosticCapture, DIAGNOSTIC_LIMITS } = await import('@manatos/shared/modern');
  const capture = new ApiDiagnosticCapture('attempts', '2026-12-14T20:00:00Z');
  let calls = 0;
  const reject = () => {
    calls++;
    return null;
  };
  for (let i = 0; i < DIAGNOSTIC_LIMITS.requestLogs * 10; i++) capture.captureLog({}, reject);
  assert.equal(calls, DIAGNOSTIC_LIMITS.requestLogs);
  assert.equal(capture.complete().truncated, true);
  assert.deepEqual(capture.complete().logs, []);
});

/** Count only physical projection, not structural cleanup or ownership checks. */
function countProjection(node) {
  const original = node.getStructuralShape.bind(node);
  let count = 0;
  node.getStructuralShape = () => {
    count++;
    return original();
  };
  return () => count;
}

function runNativeRequest(api, fn) {
  return api.runRequest('q5-correlation', { method: 'GET', path: '/q5' }, async () => {
    const owner = api.currentOwnership();
    try {
      await fn(owner);
    } finally {
      api.endRequest(owner);
    }
  });
}

test('Q5 disabled writer and inactive HTTP collector skip physical traversal and still dispose', async () => {
  const writer = new ApiContextSnapshotWriter({
    settings: () => ({ enabled: false, outputDirectory: '' }),
  });
  const collector = new ApiRequestDiagnosticsCollector();
  const api = new ApiContextRuntime(
    undefined,
    composeApiContextSnapshotCaptures(writer, collector),
  );
  let rootCount;
  await runNativeRequest(api, async (owner) => {
    rootCount = countProjection(owner.requestNode);
    for (const diagnosticGroup of ['storage', 'calculation']) {
      let levelCount;
      assert.equal(
        await api.runLevel({ name: 'work', diagnosticGroup }, (node) => {
          levelCount = countProjection(node);
          return 'original result';
        }),
        'original result',
      );
      assert.equal(levelCount(), 0);
    }
    assert.equal(rootCount(), 0);
  });
  assert.equal(rootCount(), 0);
  assert.equal(api.tree().getChild('api').getChildren().length, 0);
  await writer.flush();
});

test('Q5 composition selects once, shares one projection, and isolates failing sinks', async () => {
  const contexts = [];
  const selected = [];
  const sink = (name, fail = false) => {
    const prepare = (target) => {
      selected.push([name, target.levelPath]);
      return (context) => {
        if (fail) throw new Error('injected sink failure');
        contexts.push({ name, target, context });
      };
    };
    return { prepareRequest: prepare, prepareLevel: prepare };
  };
  const bad = () => {
    throw new Error('injected eligibility failure');
  };
  const api = new ApiContextRuntime(
    undefined,
    composeApiContextSnapshotCaptures(
      { prepareRequest: bad, prepareLevel: bad },
      sink('first'),
      sink('failing', true),
      sink('last'),
      { prepareRequest: () => null, prepareLevel: () => null },
    ),
  );
  let rootCount;
  await runNativeRequest(api, async (owner) => {
    let levelCount;
    await api.runLevel({ name: 'storage', diagnosticGroup: 'storage', data: { x: 7 } }, (node) => {
      levelCount = countProjection(node);
    });
    assert.equal(levelCount(), 1);
    rootCount = countProjection(owner.requestNode);
  });
  assert.equal(rootCount(), 1);
  assert.equal(selected.length, 6);
  assert.deepEqual(
    contexts.map((entry) => entry.name),
    ['first', 'last', 'first', 'last'],
  );
  assert.strictEqual(contexts[0].context, contexts[1].context);
  assert.strictEqual(contexts[2].context, contexts[3].context);
  assert.equal(contexts[0].context.data.x, 7);
  assert.notStrictEqual(contexts[0].context, contexts[2].context);
  assert.equal(contexts[0].target.diagnosticGroup, 'storage');
  assert.equal(contexts[0].target.diagnosticLevelIds.length, 1);
  assert.equal('context' in contexts[0].target, false);
  assert.equal(api.tree().getChild('api').getChildren().length, 0);
});

test('Q5 active collector projects only admitted storage levels, not unrelated or exhausted captures', async () => {
  const { DIAGNOSTIC_LIMITS } = await import('@manatos/shared/modern');
  const collector = new ApiRequestDiagnosticsCollector();
  const api = new ApiContextRuntime(undefined, collector);
  let rootCount;
  await runNativeRequest(api, async (owner) => {
    collector.begin(owner.internalId, 'q5-correlation');
    const visit = async (group) => {
      let count;
      await api.runLevel({ name: 'work', diagnosticGroup: group }, (node) => {
        count = countProjection(node);
      });
      return count();
    };
    assert.equal(await visit('calculation'), 0);
    for (let i = 0; i < DIAGNOSTIC_LIMITS.requestContexts; i++)
      assert.equal(await visit('storage'), 1);
    assert.equal(await visit('storage'), 0);
    rootCount = countProjection(owner.requestNode);
    const result = collector.complete(owner.internalId, () => api.currentRequestSnapshot());
    assert.equal(result.storageContexts.length, DIAGNOSTIC_LIMITS.requestContexts);
    assert.equal(result.truncated, true);
    assert.ok(result.apiContext);
    assert.equal(rootCount(), 1);
    assert.equal(await visit('storage'), 0);
  });
  assert.equal(rootCount(), 1, 'HTTP collector does not request another root at disposal');
  assert.equal(api.tree().getChild('api').getChildren().length, 0);
});

test('Q5 HTTP completion never evaluates a retired or exhausted collector root', async (t) => {
  const { ApiDiagnosticCapture } = await import('@manatos/shared/modern');
  const collector = new ApiRequestDiagnosticsCollector();
  let reads = 0;
  const read = () => {
    reads++;
    return null;
  };
  collector.begin('retired', 'q5');
  collector.discard('retired');
  assert.equal(collector.complete('retired', read).apiContext, null);
  assert.equal(reads, 0);

  const exhausted = new ApiDiagnosticCapture('q5', new Date().toISOString(), 0);
  assert.equal(exhausted.canCaptureRootContext(), false);
  exhausted.captureRootContext({}, read);
  assert.equal(reads, 0);
  assert.equal(exhausted.complete().truncated, true);

  collector.begin('exhausted', 'q5');
  t.mock.method(ApiDiagnosticCapture.prototype, 'canCaptureRootContext', () => false);
  const result = collector.complete('exhausted', read);
  assert.equal(result.apiContext, null);
  assert.equal(result.truncated, true);
  assert.equal(reads, 0);
});

test('Q5 file and HTTP sinks preserve separate capture times and share storage traversal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ctx2-q5-'));
  const collector = new ApiRequestDiagnosticsCollector();
  const writer = new ApiContextSnapshotWriter({
    settings: () => ({ enabled: true, outputDirectory: dir }),
  });
  const api = new ApiContextRuntime(
    undefined,
    composeApiContextSnapshotCaptures(writer, collector),
  );
  let rootCount;
  let internalId;
  let storageId;
  try {
    await runNativeRequest(api, async (owner) => {
      internalId = owner.internalId;
      collector.begin(internalId, 'q5-correlation');
      let levelCount;
      await api.runLevel({ name: 'storage', diagnosticGroup: 'storage' }, (node) => {
        storageId = node.getChild('id').getValue();
        levelCount = countProjection(node);
      });
      assert.equal(levelCount(), 1);
      let otherCount;
      await api.runLevel({ name: 'calculation' }, (node) => {
        otherCount = countProjection(node);
      });
      assert.equal(otherCount(), 0);
      const marker = owner.requestNode.addChild('q5Marker', 'before-response');
      rootCount = countProjection(owner.requestNode);
      const result = collector.complete(internalId, () => api.currentRequestSnapshot());
      assert.equal(result.apiContext.ctx.q5Marker, 'before-response');
      assert.equal(result.storageContexts.length, 1);
      assert.equal(rootCount(), 1);
      marker.setValue('after-response');
    });
    assert.equal(rootCount(), 2);
    await writer.flush();
    const days = await readdir(dir);
    assert.equal(days.length, 1);
    const directory = join(dir, days[0], API_RUN_ID, internalId);
    const snapshot = JSON.parse(await readFile(join(directory, 'api.json'), 'utf8'));
    const storage = JSON.parse(
      await readFile(join(directory, 'storage', storageId, 'ctx.json'), 'utf8'),
    );
    assert.equal(snapshot.ctx.q5Marker, 'after-response');
    assert.equal(snapshot.snapshot.reason, 'request-dispose');
    assert.equal(storage.snapshot.reason, 'level-dispose');
    assert.equal(storage.snapshot.subsystem, 'storage');
  } finally {
    await writer.flush();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Q5 disabled mid-request writer releases its request date without projecting root', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ctx2-q5-disabled-'));
  let enabled = true;
  const writer = new ApiContextSnapshotWriter({
    settings: () => ({ enabled, outputDirectory: dir }),
  });
  const api = new ApiContextRuntime(undefined, writer);
  let rootCount;
  try {
    await runNativeRequest(api, async (owner) => {
      await api.runLevel({ name: 'storage', diagnosticGroup: 'storage' }, () => {});
      assert.equal(writer.requestDates.has(owner.internalId), true);
      enabled = false;
      rootCount = countProjection(owner.requestNode);
    });
    assert.equal(rootCount(), 0);
    assert.equal(writer.requestDates.size, 0);
  } finally {
    await writer.flush();
    await rm(dir, { recursive: true, force: true });
  }
});

const q6Target = (id) => ({
  callId: 'q6-correlation',
  internalId: id,
  callPath: `ctx.api.level-${id}`,
  levelPath: `ctx.api.level-${id}`,
});
const q6Storage = (id, level = 'storage') => ({
  ...q6Target(id),
  diagnosticGroup: 'storage',
  diagnosticLevelIds: [level],
});
async function q6Directory(dir, id) {
  for (const day of await readdir(dir)) {
    const run = join(dir, day, API_RUN_ID);
    const runs = await readdir(join(dir, day));
    if (runs.includes(API_RUN_ID) && (await readdir(run)).includes(id)) return join(run, id);
  }
  assert.fail('Expected snapshot directory');
}

test('Q6 pending write count is bounded; saturated writer skips CTX but HTTP still captures', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ctx2-q6-count-'));
  const warnings = [];
  const writer = new ApiContextSnapshotWriter({
    settings: () => ({ enabled: true, outputDirectory: dir }),
    warn: (message) => {
      warnings.push(message);
      throw new Error('injected warning failure');
    },
  });
  const collector = new ApiRequestDiagnosticsCollector();
  const api = new ApiContextRuntime(
    undefined,
    composeApiContextSnapshotCaptures(writer, collector),
  );
  try {
    // No yield to disk I/O: admission must be synchronously bounded.
    const late = writer.prepareRequest(q6Target('late'));
    for (let i = 0; i < API_CONTEXT_SNAPSHOT_LIMITS.pendingWrites; i++) {
      writer.prepareRequest(q6Target(`pending-${i}`))({ value: i });
    }
    assert.equal(writer.pending.size, API_CONTEXT_SNAPSHOT_LIMITS.pendingWrites);
    late({ value: 'must not enter an already full queue' });
    assert.equal(writer.prepareRequest(q6Target('overflow')), null);
    assert.equal(writer.prepareLevel(q6Storage('overflow')), null);
    assert.equal(writer.pending.size, API_CONTEXT_SNAPSHOT_LIMITS.pendingWrites);
    let rootCount;
    await runNativeRequest(api, async (owner) => {
      rootCount = countProjection(owner.requestNode);
      let levelCount;
      await api.runLevel({ name: 'storage', diagnosticGroup: 'storage' }, (node) => {
        levelCount = countProjection(node);
      });
      assert.equal(levelCount(), 0);
      collector.begin(owner.internalId, 'q5-correlation');
      await api.runLevel({ name: 'storage', diagnosticGroup: 'storage' }, (node) => {
        levelCount = countProjection(node);
      });
      assert.equal(levelCount(), 1);
      const trace = collector.complete(owner.internalId, () => api.currentRequestSnapshot());
      assert.equal(trace.storageContexts.length, 1);
      assert.equal(rootCount(), 1);
    });
    assert.equal(rootCount(), 1);
    assert.equal(api.tree().getChild('api').getChildren().length, 0);
    assert.equal(warnings.length, 1);
    await writer.flush();
    assert.equal(writer.pending.size, 0);
    assert.equal(writer.pendingBytes, 0);
    let stored = 0;
    for (const day of await readdir(dir)) {
      stored += (await readdir(join(dir, day, API_RUN_ID))).length;
    }
    assert.equal(stored, API_CONTEXT_SNAPSHOT_LIMITS.pendingWrites);
    writer.prepareRequest(q6Target('recovered'))({ value: 'ok' });
    await writer.flush();
    assert.deepEqual(await readdir(await q6Directory(dir, 'recovered')), ['api.json']);
  } finally {
    await writer.flush();
    await rm(dir, { recursive: true, force: true });
  }
});

function q6Nested(count, depth, value) {
  let nested = Array.from({ length: count }, () => value);
  for (let i = 0; i < depth; i++) nested = [nested];
  return nested;
}

test('Q6 pending bytes are bounded independently of file count and detached from live values', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ctx2-q6-bytes-'));
  const writer = new ApiContextSnapshotWriter({
    settings: () => ({ enabled: true, outputDirectory: dir }),
    warn: () => {},
  });
  try {
    let admitted = 0;
    const context = { data: { value: q6Nested(550, 45, 'Ω'.repeat(20)), marker: 'before' } };
    for (; admitted < API_CONTEXT_SNAPSHOT_LIMITS.pendingWrites; admitted++) {
      const consume = writer.prepareRequest(q6Target(`bytes-${admitted}`));
      if (!consume) break;
      consume(context);
    }
    assert.ok(admitted > 0 && admitted < API_CONTEXT_SNAPSHOT_LIMITS.pendingWrites);
    assert.equal(writer.pending.size, admitted);
    const pendingBytes = writer.pendingBytes;
    assert.ok(pendingBytes <= API_CONTEXT_SNAPSHOT_LIMITS.pendingBytes);
    assert.ok(
      pendingBytes >
        API_CONTEXT_SNAPSHOT_LIMITS.pendingBytes - API_CONTEXT_SNAPSHOT_LIMITS.fileBytes,
    );
    context.data.marker = 'after';
    await writer.flush();
    let diskBytes = 0;
    for (let i = 0; i < admitted; i++) {
      const directory = await q6Directory(dir, `bytes-${i}`);
      assert.deepEqual(await readdir(directory), ['api.json']);
      const payload = await readFile(join(directory, 'api.json'));
      assert.ok(payload.byteLength <= API_CONTEXT_SNAPSHOT_LIMITS.fileBytes);
      diskBytes += payload.byteLength;
      assert.equal(JSON.parse(payload.toString()).ctx.data.marker, 'before');
    }
    assert.equal(diskBytes, pendingBytes);
    assert.equal(writer.pendingBytes, 0);
    assert.equal(writer.pending.size, 0);
  } finally {
    await writer.flush();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Q6 compact fallback preserves bounded data without invoking control accessors', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ctx2-q6-file-'));
  const writer = new ApiContextSnapshotWriter({
    settings: () => ({ enabled: true, outputDirectory: dir }),
  });
  try {
    const value = q6Nested(2700, 55, 'x');
    const control = {
      get method() {
        return assert.fail('control accessor must not execute');
      },
      path: '/save',
    };
    const context = { control, data: { value, accessToken: 'secret' } };
    assert.ok(
      Buffer.byteLength(JSON.stringify(context.data, null, 2)) >
        API_CONTEXT_SNAPSHOT_LIMITS.fileBytes,
    );
    writer.prepareRequest(q6Target('compact'))(context);
    await writer.flush();
    const directory = await q6Directory(dir, 'compact');
    const payload = await readFile(join(directory, 'api.json'));
    assert.ok(payload.byteLength <= API_CONTEXT_SNAPSHOT_LIMITS.fileBytes);
    const document = JSON.parse(payload.toString());
    assert.deepEqual(document.ctx.data.value, value);
    assert.equal(document.ctx.data.accessToken, '[REDACTED]');
    assert.equal(document.ctx.control.method, '[Accessor]');
    assert.equal(document.snapshot.path, '/save');
  } finally {
    await writer.flush();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Q6 tracked request dates are bounded, retained across UTC midnight and released on disposal', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ctx2-q6-dates-'));
  let enabled = true;
  const writer = new ApiContextSnapshotWriter({
    settings: () => ({ enabled, outputDirectory: dir }),
  });
  try {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-14T23:59:59Z') });
    for (let i = 0; i < API_CONTEXT_SNAPSHOT_LIMITS.trackedRequests; i++) {
      writer.prepareLevel(q6Storage(`tracked-${i}`))({ data: { value: i } });
      await writer.flush();
    }
    assert.equal(writer.requestDates.size, API_CONTEXT_SNAPSHOT_LIMITS.trackedRequests);
    assert.equal(writer.prepareLevel(q6Storage('untracked')), null);
    t.mock.timers.setTime(new Date('2026-12-15T00:00:01Z').getTime());
    writer.prepareLevel(q6Storage('tracked-0', 'another'))({ data: { value: 'same day' } });
    writer.prepareRequest(q6Target('tracked-0'))({ data: { value: 'root' } });
    await writer.flush();
    const retained = join(dir, '2026-12-14', API_RUN_ID, 'tracked-0');
    assert.deepEqual((await readdir(retained)).sort(), ['api.json', 'storage']);
    assert.deepEqual((await readdir(join(retained, 'storage'))).sort(), ['another', 'storage']);
    assert.equal(writer.requestDates.size, API_CONTEXT_SNAPSHOT_LIMITS.trackedRequests - 1);
    writer.prepareLevel(q6Storage('untracked'))({ data: { value: 'now admitted' } });
    await writer.flush();
    assert.equal(writer.requestDates.size, API_CONTEXT_SNAPSHOT_LIMITS.trackedRequests);
    enabled = false;
    for (let i = 1; i < API_CONTEXT_SNAPSHOT_LIMITS.trackedRequests; i++) {
      assert.equal(writer.prepareRequest(q6Target(`tracked-${i}`)), null);
    }
    assert.equal(writer.prepareRequest(q6Target('untracked')), null);
    assert.equal(writer.requestDates.size, 0);
  } finally {
    t.mock.timers.reset();
    await writer.flush();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Q6 failed publication and warning failure release capacity and remove only owned temporary files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ctx2-q6-failure-'));
  const historical = join(dir, '2020-01-01', 'ApiRun-historical');
  const blocked = join(dir, new Date().toISOString().slice(0, 10), API_RUN_ID, 'blocked');
  await mkdir(historical, { recursive: true });
  await writeFile(join(historical, 'unrelated.log'), 'retain me');
  await mkdir(join(blocked, 'api.json'), { recursive: true });
  await writeFile(join(blocked, 'api.json', 'sentinel'), 'retain me too');
  const warnings = [];
  let settingsFailure = true;
  const writer = new ApiContextSnapshotWriter({
    settings: () => {
      if (settingsFailure) throw new Error('settings unavailable');
      return { enabled: true, outputDirectory: dir };
    },
    warn: (message) => {
      warnings.push(message);
      throw new Error('warning unavailable');
    },
  });
  try {
    assert.equal(writer.prepareRequest(q6Target('settings')), null);
    settingsFailure = false;
    writer.prepareRequest(q6Target('blocked'))({ value: 'cannot publish' });
    await writer.flush();
    assert.equal(writer.pending.size, 0);
    assert.equal(writer.pendingBytes, 0);
    assert.deepEqual(await readdir(blocked), ['api.json']);
    assert.equal(await readFile(join(blocked, 'api.json', 'sentinel'), 'utf8'), 'retain me too');
    assert.equal(await readFile(join(historical, 'unrelated.log'), 'utf8'), 'retain me');
    assert.deepEqual(warnings, [
      'API CTX snapshot settings could not be read',
      'API CTX snapshot could not be written',
    ]);
    writer.prepareRequest(q6Target('recovered'))({ value: 'ok' });
    await writer.flush();
    assert.equal(writer.pendingBytes, 0);
    const recovered = await q6Directory(dir, 'recovered');
    assert.deepEqual(await readdir(recovered), ['api.json']);
    assert.equal(JSON.parse(await readFile(join(recovered, 'api.json'), 'utf8')).ctx.value, 'ok');
  } finally {
    await writer.flush();
    await rm(dir, { recursive: true, force: true });
  }
});
