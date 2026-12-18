/**
 * Permanent adversarial CTX2 integration contracts.
 * Intentionally combine path resolution, immutable Type/Kind, host population,
 * selectors, atomic writes, revisions, deletion, and sync/async subscriptions.
 * Real legacy comparisons assert only the overlapping observable semantics;
 * CTX2's intentional object/value and deletion differences are not disguised.
 * Run independently after build: node --test test/ctx2-adversarial.contract.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { Ctx2Host } from '../dist/context2/ctx2-host.js';
import { ContextTreeRuntime } from '../dist/context/context-tree-runtime.js';
import { observeCtx2DerivedNode } from '../dist/context2/ctx2-propagation.js';

const flush = () => new Promise((resolve) => queueMicrotask(resolve));
const uiOpts = { clientKind: 'ctx2-test', clientVersion: '0.1.0', runtimeMode: 'test' };

function fixture() {
  const ctx = new Ctx2();
  const area = ctx.getRoot().addChild('area');
  const a = area.addChild('a', 1, 'enum.Status', 'field');
  const b = area.addChild('b', 2, null, 'field');
  return { ctx, area, a, b };
}

// Path roundtrips are especially important after moving from the legacy
// whole-path parser to recursive fragment extraction.
test('adversarial: string, numeric, escaped and alias-like child paths roundtrip', () => {
  const { ctx, area } = fixture();
  for (const key of [
    '',
    'a.b',
    'ctx',
    '$enums',
    '#data',
    '0',
    'a"b',
    "a'b",
    '\\',
    '\n',
    '\0',
    '☃',
  ]) {
    if (key === 'a.b' || key === '#data' || key === '$enums') {
      // These names must not become implicit aliases after the first fragment.
    }
    const child = area.addChild(key, key);
    assert.strictEqual(ctx.getNode(child.getPath()), child, child.getPath());
    assert.strictEqual(area.getNode(child.getPath().slice('ctx.area'.length)), child);
  }
  for (const index of [0, 7, 123, Number.MAX_SAFE_INTEGER]) {
    const child = area.addChild(index, index);
    assert.strictEqual(ctx.getNode(child.getPath()), child);
  }
  assert.strictEqual(area.getNode('.ctx'), area.getChild('ctx'));
  assert.strictEqual(area.getNode('.$enums'), area.getChild('$enums'));
  assert.strictEqual(area.getNode('.#data'), area.getChild('#data'));
});

test('adversarial: path subscriptions distinguish quoted numeric and numeric nodes', () => {
  const ctx = new Ctx2();
  const area = ctx.getRoot().addChild('area');
  const number = area.addChild(0, 1);
  const string = area.addChild('0', 1);
  const seen = [];
  ctx.subscribe('ctx.area[0]', 'change', (event) => seen.push('N:' + event.path));
  ctx.subscribe('ctx.area["0"]', 'change', (event) => seen.push('S:' + event.path));
  number.setValue(2);
  string.setValue(2);
  assert.deepEqual(seen, ['N:ctx.area[0]', 'S:ctx.area["0"]']);
});

test('adversarial: aliases, raw properties and path subscriptions never re-alias later fragments', () => {
  const ctx = new Ctx2();
  const runtime = ctx.getRoot().addChild('runtime');
  const enums = runtime.addChild('enums');
  const status = enums.addChild('Status', 0);
  const literal = runtime.addChild('$enums');
  const literalChild = literal.addChild('Status', 8);
  const received = [];
  ctx.subscribe('$enums.Status', 'change', (event) => received.push(event.path));
  status.setValue(1);
  literalChild.setValue(9);
  assert.deepEqual(received, ['ctx.runtime.enums.Status']);
  assert.strictEqual(runtime.getNode('.$enums.Status'), literalChild);
  assert.strictEqual(runtime.getNode('$enums.Status'), status);
});

test('adversarial: nested UI selectors survive projection, value writes and local shadow names', () => {
  const host = new Ctx2Host();
  host.initializeUiRoot(uiOpts);
  const page = host.createUiLevel({ host: 'page', kind: 'list' });
  const popup = host.createUiLevel({ host: 'popup', kind: 'entry' }, page);
  const data = popup.getChild('data');
  host.populate(data, { current: { Name: 'old', '#data': 'literal' } }, false);
  const name = data.getNode('.current.Name');
  const shadow = data.getNode('.current["#data"]');
  assert.strictEqual(name.getNode('#'), popup);
  assert.strictEqual(name.getNode('#level'), popup);
  assert.strictEqual(name.getNode('#data.current.Name'), name);
  assert.strictEqual(name.getNode('#.data.current.Name'), name);
  assert.strictEqual(name.getNode('#state'), popup.getChild('state'));
  assert.strictEqual(shadow.getNode('#'), popup);
  assert.strictEqual(shadow.getNode('ctx.ui.level'), page);
  name.setValue('new');
  assert.strictEqual(name.getNode('#data.current.Name'), name);
  assert.equal(name.getValue(), 'new');
});

test('adversarial: Flow selectors remain distinct from UI selectors during mixed activity', () => {
  const host = new Ctx2Host();
  host.initializeUiRoot(uiOpts);
  const page = host.createUiLevel({ host: 'page', kind: 'entry' });
  const flow = host.createFlow('audit', 'flow-1');
  const step = host.createFlowStep('one');
  const nested = host.createFlowStep('two', step);
  const pageData = page.getChild('data').addChild('value', 'x');
  const stepData = nested.getChild('data').addChild('result', 'ok');
  assert.strictEqual(pageData.getNode('#'), page);
  assert.strictEqual(pageData.getNode('#flow'), flow);
  assert.strictEqual(stepData.getNode('#flow'), flow);
  assert.strictEqual(stepData.getNode('#flowstep'), nested);
  assert.strictEqual(stepData.getNode('#'), null);
  host.closeFlow();
  assert.strictEqual(pageData.getNode('#flow'), null);
  assert.strictEqual(pageData.getNode('#'), page);
});

test('adversarial: populate merge keeps identities while value arrays remain separate', () => {
  const host = new Ctx2Host();
  const ctx = host.getContext();
  const target = ctx.getRoot().addChild('target');
  host.populate(target, { items: [10, 20], nested: { a: 1 } }, false);
  const items = target.getChild('items');
  const numeric = items.getChild(0);
  const a = target.getNode('.nested.a');
  const originalArray = items.getValue();
  items.setValue([999]);
  assert.strictEqual(items.getChild(0), numeric);
  assert.equal(numeric.getValue(), 10);
  assert.notStrictEqual(items.getValue(), originalArray);
  host.populate(target, { nested: { a: 2, b: 3 } }, false);
  assert.strictEqual(target.getNode('.nested.a'), a);
  assert.strictEqual(target.getChild('items'), items);
  assert.equal(a.getValue(), 2);
});

test('adversarial: populate replacement changes child identity but retains target and metadata', () => {
  const host = new Ctx2Host();
  const ctx = host.getContext();
  const target = ctx.getRoot().addChild('t', 'own', 'dict', 'record');
  host.populate(target, { one: 1 }, false);
  const old = target.getChild('one');
  const seen = [];
  ctx.subscribe('ctx.t.one', 'deleting', (event) => seen.push(event.path));
  host.populate(target, { one: 2 }, true);
  assert.notStrictEqual(target.getChild('one'), old);
  assert.equal(target.getChild('one').getValue(), 2);
  assert.equal(target.getType(), 'dict');
  assert.equal(target.getKind(), 'record');
  assert.deepEqual(seen, ['ctx.t.one']);
});

test('adversarial: cyclic input is rejected before both value and child mutations', () => {
  const host = new Ctx2Host();
  const target = host.getRoot().addChild('t', 'before');
  target.addChild('existing', 9);
  const events = [];
  host.getContext().subscribe((event) => events.push(event));
  const cycle = { newMember: {} };
  cycle.newMember.self = cycle;
  assert.throws(() => host.populate(target, cycle, true), /Cyclic/);
  assert.equal(target.getValue(), 'before');
  assert.equal(target.getChild('existing').getValue(), 9);
  assert.equal(target.getChild('newMember'), null);
  assert.deepEqual(events, []);
});

test('adversarial: explicitly consolidated changes publish one revision after every value is committed', () => {
  const { ctx, area, a, b } = fixture();
  const seen = [];
  area.subscribe('change', (event) => seen.push([event, a.getValue(), b.getValue()]));
  const before = ctx.getRevision();
  assert.equal(
    ctx.mutate('consolidated', () =>
      ctx.setMembers(
        area,
        new Map([
          ['a', 3],
          ['b', 4],
        ]),
      ),
    ),
    true,
  );
  assert.equal(ctx.getRevision(), before + 1);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].slice(1), [3, 4]);
  assert.deepEqual(seen[0][0].paths, ['ctx.area.a', 'ctx.area.b']);
  assert.equal(a.getType(), 'enum.Status');
  assert.equal(a.getKind(), 'field');
});

test('adversarial: an invalid member rejects all updates with no event or revision', () => {
  const { ctx, area, a, b } = fixture();
  const prior = ctx.getRevision();
  const events = [];
  ctx.subscribe((event) => events.push(event));
  assert.throws(() => ctx.setMembers(area, { a: 12, z: 99, b: 13 }), /does not exist/);
  assert.equal(a.getValue(), 1);
  assert.equal(b.getValue(), 2);
  assert.equal(ctx.getRevision(), prior);
  assert.deepEqual(events, []);
});

test('adversarial: async batch event remains frozen, ordered and carries original path', async () => {
  const { ctx, area, a } = fixture();
  const seen = [];
  ctx.subscribe('ctx.area', 'change', (event) => seen.push(event), { async: true });
  ctx.withOriginPath('ctx.origin', () =>
    ctx.mutate('consolidated', () => ctx.setMembers(area, { a: 8, b: 9 })),
  );
  a.setValue(10);
  assert.deepEqual(seen, []);
  await flush();
  assert.deepEqual(
    seen.map((e) => e.paths),
    [['ctx.area.a', 'ctx.area.b'], ['ctx.area.a']],
  );
  assert.equal(seen[0].originPath, 'ctx.origin');
  assert.equal(seen[1].originPath, null); // Independent write is not a derived cascade.
  assert.equal(seen[1].revision, seen[0].revision + 1);
  assert.ok(seen.every((e) => Object.isFrozen(e) && Object.isFrozen(e.paths)));
});

test('adversarial: duplicate async registrations retain queued delivery if one unsubscribes', async () => {
  const { area, a } = fixture();
  const seen = [];
  const callback = (e) => seen.push(e.revision);
  const offA = area.subscribe('change', callback, { async: true });
  const offB = a.subscribe('change', callback, { async: true });
  a.setValue(11);
  offB(); // Cancels exactly this registration; other match is still active.
  await flush();
  assert.equal(seen.length, 1);
  a.setValue(12);
  await flush();
  assert.equal(seen.length, 2);
  offA();
});

test('adversarial: async duplicates sharing parent and child receive each batch only once', async () => {
  const { ctx, area, a, b } = fixture();
  const seen = [];
  const callback = (e) => seen.push([e.revision, ...e.paths]);
  area.subscribe('change', callback, { async: true });
  a.subscribe('change', callback, { async: true });
  b.subscribe('change', callback, { async: true });
  ctx.mutate('consolidated', () => ctx.setMembers(area, { a: 3, b: 4 }));
  ctx.mutate('consolidated', () => ctx.setMembers(area, { a: 5, b: 6 }));
  await flush();
  assert.equal(seen.length, 2);
  assert.deepEqual(
    seen.map((e) => e.slice(1)),
    [
      ['ctx.area.a', 'ctx.area.b'],
      ['ctx.area.a', 'ctx.area.b'],
    ],
  );
  assert.equal(seen[1][0], seen[0][0] + 1);
});

test('adversarial: synchronous callback retains priority when duplicate async also matches', async () => {
  const { area, a } = fixture();
  const seen = [];
  const callback = (event) => seen.push(event.revision);
  area.subscribe('change', callback, { async: true });
  a.subscribe('change', callback); // Synchronous should win for this event.
  a.setValue(2);
  assert.equal(seen.length, 1);
  await flush();
  assert.equal(seen.length, 1);
});

test('adversarial: cancelled sync registration permits other matching async registration', async () => {
  const { area, a } = fixture();
  const received = [];
  let offSync;
  a.subscribe('change', () => offSync()); // Runs before our shared callback.
  const callback = (event) => received.push(event.path);
  area.subscribe('change', callback, { async: true });
  offSync = a.subscribe('change', callback);
  a.setValue(2);
  assert.deepEqual(received, []);
  await flush();
  assert.deepEqual(received, ['ctx.area.a']);
});

test('adversarial: cancelling all matching async registrations cancels the shared event', async () => {
  const { area, a } = fixture();
  const received = [];
  const callback = (event) => received.push(event.path);
  const offA = area.subscribe('change', callback, { async: true });
  const offB = a.subscribe('change', callback, { async: true });
  a.setValue(2);
  offA();
  offB();
  await flush();
  assert.deepEqual(received, []);
});

test('adversarial: cascade origin survives nested async and stops return to its source', async () => {
  const { ctx, a, b } = fixture();
  const seen = [];
  const derivedB = observeCtx2DerivedNode(
    ctx,
    b,
    '$.area.a',
    (cause) => {
      seen.push(cause.originPath);
      b.setValue(5);
    },
    { async: true },
  );
  const derivedA = observeCtx2DerivedNode(
    ctx,
    a,
    '$.area.b',
    () => {
      seen.push('invalid-A');
      a.setValue(99);
    },
    { async: true },
  );
  a.setValue(4);
  await flush();
  assert.equal(a.getValue(), 4); // A->B->A rejected BEFORE recalculation.
  assert.equal(b.getValue(), 5);
  assert.deepEqual(seen, ['ctx.area.a']);
  derivedA.dispose();
  derivedB.dispose();
});

test('adversarial: deleting a subtree blocks writes from its pre-delete listeners', () => {
  const { ctx, area, a } = fixture();
  const seen = [];
  ctx.subscribe('ctx.area.a', 'deleting', (event) => {
    seen.push(event.path);
    assert.strictEqual(ctx.getNode('ctx.area.a'), a); // Inspectable.
    assert.throws(() => a.setValue(100), /deleted|being deleted/);
    assert.throws(() => area.addChild('new'), /deleted|being deleted/);
  });
  area.delete();
  assert.deepEqual(seen, ['ctx.area.a']);
  assert.equal(ctx.getNode('ctx.area.a'), null);
});

test('adversarial: path subscription survives recreate while old identity subscription retires', async () => {
  const { ctx, area, a } = fixture();
  const events = [];
  a.subscribe('change', (e) => events.push('old:' + e.path), { async: true });
  ctx.subscribe('ctx.area.a', 'change', (e) => events.push('path:' + e.path), { async: true });
  a.setValue(9);
  a.delete();
  const replacement = area.addChild('a', 0, 'new-type', 'new-kind');
  replacement.setValue(7);
  await flush();
  assert.deepEqual(events, ['path:ctx.area.a', 'path:ctx.area.a']);
  assert.equal(replacement.getType(), 'new-type');
  assert.equal(replacement.getKind(), 'new-kind');
});

test('adversarial: seeded sequence of scalar commits preserves revisions and event paths', () => {
  const { ctx, area, a, b } = fixture();
  const received = [];
  const off = ctx.subscribe((e) => received.push(e));
  let expected = ctx.getRevision();
  let rng = 0x12345678;
  const rand = () => {
    rng ^= rng << 13;
    rng ^= rng >>> 17;
    rng ^= rng << 5;
    return rng >>> 0;
  };
  const nodes = [a, b];
  for (let i = 0; i < 180; i++) {
    const chosen = nodes[rand() % 2];
    const value = rand() % 11;
    const before = chosen.getValue();
    chosen.setValue(value);
    if (!Object.is(before, value)) {
      expected++;
      const last = received.at(-1);
      assert.equal(last.revision, expected);
      assert.deepEqual(last.paths, [chosen.getPath()]);
      assert.equal(last.originPath, null); // Independent root event; source is last.paths[0].
    }
    assert.equal(ctx.getRevision(), expected);
  }
  off();
  assert.ok(received.length > 100);
  assert.equal(area.getChild('a'), a);
  assert.equal(area.getChild('b'), b);
});

// Differential tests here compare ONLY the contracts common to both engines.
test('legacy parity: scalar edits, no-op writes and ancestor path subscriptions', () => {
  const ctx = new Ctx2();
  const area = ctx.getRoot().addChild('area');
  const a = area.addChild('a', 1);
  const legacy = new ContextTreeRuntime({ area: { a: 1 } });
  const n = [],
    o = [];
  ctx.subscribe('ctx.area', 'change', (e) => n.push([e.action, e.path]));
  legacy.subscribe((e) => o.push([e.kind, e.path]), { path: 'ctx.area', recursive: true });
  for (const v of [2, 2, 3, 3, 4]) {
    a.setValue(v);
    legacy.set('ctx.area.a', v);
  }
  assert.deepEqual(n, o);
  assert.equal(a.getValue(), legacy.get('ctx.area.a'));
});

test('legacy parity: explicitly consolidated value batches publish exact changed paths once', () => {
  const { ctx, area, a, b } = fixture();
  const legacy = new ContextTreeRuntime({ area: { a: 1, b: 2 } });
  const n = [],
    o = [];
  ctx.subscribe((e) => {
    if (e.action === 'batch') n.push(e.paths);
  });
  legacy.subscribe((e) => {
    if (e.kind === 'set') o.push(e.paths);
  });
  ctx.mutate('consolidated', () => ctx.setMembers(area, { a: 3, b: 4 }));
  legacy.setMembers('ctx.area', { a: 3, b: 4 });
  assert.deepEqual(n, o);
  assert.deepEqual(
    [a.getValue(), b.getValue()],
    [legacy.get('ctx.area.a'), legacy.get('ctx.area.b')],
  );
});

test('legacy parity: async path callbacks are deferred and ordered', async () => {
  const ctx = new Ctx2();
  const a = ctx.getRoot().addChild('a', 1);
  const legacy = new ContextTreeRuntime({ a: 1 });
  const n = [],
    o = [];
  ctx.subscribe('ctx.a', 'change', (e) => n.push(e.path), { async: true });
  legacy.subscribe((e) => o.push(e.path), { path: 'ctx.a', async: true });
  for (const v of [2, 3, 4]) {
    a.setValue(v);
    legacy.set('ctx.a', v);
  }
  assert.deepEqual(n, []);
  assert.deepEqual(o, []);
  await flush();
  assert.deepEqual(n, o);
  assert.deepEqual(n, ['ctx.a', 'ctx.a', 'ctx.a']);
});
