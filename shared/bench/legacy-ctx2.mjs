/**
 * Opt-in, DIAGNOSTIC microbenchmarks for real legacy CTX and CTX2 APIs.
 * Run: npm run bench:ctx2:legacy [-- --quick] [-- --json]
 * p95 is the 95th percentile of repeated BATCH-AVERAGE timings, not
 * individual-operation tail latency. Multiple process runs are recommended.
 * No absolute timing gates: these are JIT/GC-sensitive synthetic workloads,
 * NOT an end-to-end UIS latency or deployment memory acceptance test.
 * Build shared/dist before running; the npm script does that automatically.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { ContextTreeRuntime } from '../dist/context/context-tree-runtime.js';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { ctx2EvalEnvironment } from '../dist/context2/ctx2-eval-environment.js';
import { compileExpression } from '../dist/expressions/parser.js';
import { evaluateCompiledExpression } from '../dist/expressions/evaluator.js';

const quick = process.argv.includes('--quick');
const asJson = process.argv.includes('--json');
const sampleCount = quick ? 3 : 7;
const warmupCount = 3;
const caller = { source: 'benchmark', purpose: 'legacy vs CTX2 diagnostic comparison' };
const samples = [];
const dataSeed = (size) => Array.from({ length: size }, (_, id) => ({ id, name: `Name${id}` }));
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const p95 = (values) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
const rounded = (value) => Math.round(value * 100) / 100;

function measure(fn, repetitions) {
  // Consume every result so constant-work elimination cannot erase the loop.
  let digest = 0;
  const start = performance.now();
  for (let i = 0; i < repetitions; i++) {
    const result = fn(i);
    digest += typeof result === 'number' ? result : typeof result === 'string' ? result.length : 1;
  }
  const duration = performance.now() - start;
  assert.ok(Number.isFinite(digest));
  return (duration * 1e6) / repetitions;
}

function compare(name, repetitions, legacy, native, check, extra = {}) {
  check();
  const timings = { legacy: [], ctx2: [] };
  const runs = warmupCount + sampleCount;
  for (let run = 0; run < runs; run++) {
    const order = run % 2 ? ['ctx2', 'legacy'] : ['legacy', 'ctx2'];
    for (const side of order) {
      const elapsed = measure(side === 'legacy' ? legacy : native, repetitions);
      if (run >= warmupCount) timings[side].push(elapsed);
    }
    check();
  }
  const old = median(timings.legacy);
  const neo = median(timings.ctx2);
  samples.push({
    name,
    repetitions,
    samples: sampleCount,
    legacyMedianNs: rounded(old),
    ctx2MedianNs: rounded(neo),
    legacyP95Ns: rounded(p95(timings.legacy)),
    ctx2P95Ns: rounded(p95(timings.ctx2)),
    ratioCtx2ToLegacy: rounded(neo / old),
    ...extra,
  });
}

const rows = dataSeed(200);
const old = new ContextTreeRuntime({ counter: 0, rows });
const neo = new Ctx2();
const root = neo.getRoot();
root.populate({ counter: 0, rows });
const counterNode = root.getChild('counter');
assert.ok(counterNode);
const scalar = compileExpression('counter + 1');
const first = compileExpression('FirstCtx(rows,"name")');
const evaluateOld = (expression) => old.evaluateCompiledExpression(expression, old.root(), caller);
const evaluateNew = (expression) =>
  evaluateCompiledExpression(expression, root, root, caller, { environment: ctx2EvalEnvironment });
const equalCounters = () => assert.equal(old.get('ctx.counter'), counterNode.getValue());

compare(
  'path read (same address)',
  quick ? 10000 : 35000,
  () => old.get('ctx.counter'),
  () => neo.getNode('ctx.counter')?.getValue(),
  equalCounters,
);
compare(
  'cached value read (raw property vs native handle)',
  quick ? 20000 : 80000,
  () => old.root().counter,
  () => counterNode.getValue(),
  equalCounters,
  { note: 'Different public access styles; near timer/JIT resolution' },
);
compare(
  'path write (both resolve a path)',
  quick ? 1200 : 5000,
  (i) => {
    old.set('ctx.counter', i);
    return i;
  },
  (i) => {
    neo.getNode('ctx.counter').setValue(i);
    return i;
  },
  equalCounters,
);
compare(
  'write (legacy path vs cached CTX2 node)',
  quick ? 1200 : 5000,
  (i) => {
    old.set('ctx.counter', i);
    return i;
  },
  (i) => {
    counterNode.setValue(i);
    return i;
  },
  equalCounters,
  { note: 'Different public access styles, not a strict like-for-like comparison' },
);
compare(
  'compiled scalar expression',
  quick ? 800 : 3000,
  () => evaluateOld(scalar),
  () => evaluateNew(scalar),
  () => assert.equal(evaluateOld(scalar), evaluateNew(scalar)),
);
compare(
  'FirstCtx first field, 200 rows',
  quick ? 400 : 1500,
  () => evaluateOld(first),
  () => evaluateNew(first),
  () => {
    assert.equal(evaluateOld(first), 'Name0');
    assert.equal(evaluateNew(first), 'Name0');
  },
);

for (const subscriberCount of [0, 1, 100]) {
  const baseline = new ContextTreeRuntime({ counter: 0 });
  const candidate = new Ctx2();
  const node = candidate.getRoot().addChild('counter', 0);
  let oldEvents = 0,
    newEvents = 0;
  const oldStops = Array.from({ length: subscriberCount }, () =>
    baseline.subscribe(() => oldEvents++, { path: 'ctx.counter', recursive: false }),
  );
  const newStops = Array.from({ length: subscriberCount }, () =>
    node.subscribe('change', () => newEvents++, { targetType: 'node', includeDescendants: false }),
  );
  const check = () => {
    assert.equal(baseline.get('ctx.counter'), node.getValue());
    assert.equal(oldEvents, newEvents);
  };
  compare(
    `write with ${subscriberCount} exact subscriber(s)`,
    quick ? (subscriberCount === 100 ? 100 : 900) : subscriberCount === 100 ? 400 : 3500,
    (i) => {
      baseline.set('ctx.counter', i);
      return i;
    },
    (i) => {
      node.setValue(i);
      return i;
    },
    check,
  );
  oldStops.forEach((stop) => stop());
  newStops.forEach((stop) => stop());
}

for (const size of quick ? [100, 1000] : [100, 1000, 5000]) {
  const entries = dataSeed(size);
  const legacy = new ContextTreeRuntime({ entries });
  const ctx2 = new Ctx2();
  const current = ctx2.getRoot();
  current.populate({ entries });
  const candidates = [
    ['early', 0],
    ['middle', Math.floor(size / 2)],
    ['last', size - 1],
    ['miss', size + 1],
  ];
  for (const [position, wanted] of candidates) {
    const expression = compileExpression(`FindCtx(entries,"id",${wanted},"name")`);
    const oldFind = () => legacy.evaluateCompiledExpression(expression, legacy.root(), caller);
    const newFind = () =>
      evaluateCompiledExpression(expression, current, current, caller, {
        environment: ctx2EvalEnvironment,
      });
    const expected = wanted >= size ? null : `Name${wanted}`;
    compare(
      `FindCtx ${position}, ${size} rows`,
      quick ? (size >= 1000 ? 40 : 120) : size >= 5000 ? 45 : size >= 1000 ? 100 : 400,
      oldFind,
      newFind,
      () => {
        assert.equal(oldFind(), expected);
        assert.equal(newFind(), expected);
      },
      { rows: size, position },
    );
  }
}

// Screen-SHAPED synthetic calculation workload, NOT a real UI mount/renderer.
const form = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`f${index}`, index]));
const legacyForm = new ContextTreeRuntime({ form });
const nativeForm = new Ctx2();
nativeForm.getRoot().populate({ form });
const input = nativeForm.getNode('ctx.form.f0');
const formulae = Array.from({ length: 12 }, (_, i) =>
  compileExpression(`form.f${i} + form.f${(i + 1) % 12} * 2`),
);
const legacyCompute = (iteration) => {
  legacyForm.set('ctx.form.f0', iteration);
  return formulae.reduce(
    (sum, expression) =>
      sum + legacyForm.evaluateCompiledExpression(expression, legacyForm.root(), caller),
    0,
  );
};
const nativeCompute = (iteration) => {
  input.setValue(iteration);
  return formulae.reduce(
    (sum, expression) =>
      sum +
      evaluateCompiledExpression(expression, nativeForm.getRoot(), nativeForm.getRoot(), caller, {
        environment: ctx2EvalEnvironment,
      }),
    0,
  );
};
compare(
  'synthetic 12-formula screen-shaped update',
  quick ? 50 : 200,
  legacyCompute,
  nativeCompute,
  () => {
    const marker = input.getValue();
    assert.equal(legacyCompute(marker), nativeCompute(marker));
  },
  { note: 'Calculation-only, no DOM, real metadata, or reactive subscriber comparison' },
);

// Memory must be measured in separate child processes to avoid cross-case GC.
const worker = fileURLToPath(new URL('./memory-worker.mjs', import.meta.url));
const memoryRows = quick ? 2500 : 20000;
const memorySamples = quick ? 2 : 3;
const memory = { legacy: [], ctx2: [] };
for (let iteration = 0; iteration < memorySamples; iteration++) {
  for (const side of iteration % 2 ? ['ctx2', 'legacy'] : ['legacy', 'ctx2']) {
    const stdout = execFileSync(
      process.execPath,
      ['--expose-gc', worker, side, String(memoryRows)],
      { encoding: 'utf8' },
    );
    const data = JSON.parse(stdout.trim());
    assert.equal(data.rows, memoryRows);
    assert.ok(data.heapDeltaBytes > 0);
    memory[side].push(data.heapDeltaBytes);
  }
}
const memOld = median(memory.legacy);
const memNew = median(memory.ctx2);
const report = {
  kind: 'diagnostic-legacy-ctx2-comparison',
  node: process.version,
  platform: process.platform,
  samples: sampleCount,
  warmupRounds: warmupCount,
  performance: samples,
  memory: {
    rows: memoryRows,
    samples: memorySamples,
    legacyMedianBytes: memOld,
    ctx2MedianBytes: memNew,
    ratioCtx2ToLegacy: rounded(memNew / memOld),
    legacyPerRowBytes: rounded(memOld / memoryRows),
    ctx2PerRowBytes: rounded(memNew / memoryRows),
  },
  limits:
    'p95 is across batch averages, not per-call tail latency; synthetic Node microbenchmark, not UIS acceptance.',
};
if (asJson) console.log(JSON.stringify(report, null, 2));
else {
  console.log(
    'Diagnostic benchmark — median ns/op; p95 across batch averages (NOT individual-call p95)',
  );
  console.table(
    samples.map(
      ({ name, legacyMedianNs, ctx2MedianNs, legacyP95Ns, ctx2P95Ns, ratioCtx2ToLegacy }) => ({
        name,
        legacyMedianNs,
        ctx2MedianNs,
        legacyP95Ns,
        ctx2P95Ns,
        ratioCtx2ToLegacy,
      }),
    ),
  );
  console.log('Isolated retained heap, same synthetic data:', report.memory);
  console.log(report.limits);
}
