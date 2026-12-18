/**
 * Permanent CTX2 subscription diagnostics contract (Step 7).
 * These tests use actual Ctx2Nodes and registry operations, not fake registries.
 * Independent run after shared build:
 *   node --test test/ctx2-diagnostics.contract.mjs
 * Legacy checks compare only genuinely shared observable metadata.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { Ctx2Host } from '../dist/context2/ctx2-host.js';
import { ContextTreeRuntime } from '../dist/context/context-tree-runtime.js';

const fresh = () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const a = root.addChild('a');
  const b = a.addChild('b');
  return { ctx, root, a, b };
};
const noOp = () => {};

test('diagnostics: each registration gets a stable monotonic ID; callback dedup does not merge registrations', () => {
  const { ctx, a, b } = fresh();
  const cb = () => {};
  const one = a.subscribe('change', cb);
  const two = a.subscribe('change', cb);
  const three = b.subscribe('deleting', cb);
  const info = ctx.subscriptionInfo();
  assert.deepEqual(
    info.map((x) => x.id),
    [1, 2, 3],
  );
  assert.deepEqual(
    info.map((x) => x.label),
    ['subscriber-1', 'subscriber-2', 'subscriber-3'],
  );
  one();
  one();
  assert.deepEqual(
    ctx.subscriptionInfo().map((x) => x.id),
    [2, 3],
  );
  const four = ctx.subscribe('ctx.unborn', 'add', cb);
  assert.deepEqual(
    ctx.subscriptionInfo().map((x) => x.id),
    [2, 3, 4],
  );
  two();
  three();
  four();
});

test('diagnostics: node, path, global registrations expose actual event type, target type and mode', () => {
  const { ctx, b } = fresh();
  const offNode = b.subscribe('change', noOp, { label: ' Field  B ' });
  const offPath = ctx.subscribe('$.a.b', 'deleting', noOp, { label: 'Path observer', async: true });
  const offGlobal = ctx.subscribe(noOp, { label: 'all' });
  assert.deepEqual(ctx.subscriptionInfo(), [
    {
      id: 1,
      label: 'Field  B',
      target: 'ctx.a.b',
      targetType: 'node',
      eventType: 'change',
      async: false,
      includeDescendants: true,
    },
    {
      id: 2,
      label: 'Path observer',
      target: 'ctx.a.b',
      targetType: 'path',
      eventType: 'deleting',
      async: true,
      includeDescendants: true,
    },
    {
      id: 3,
      label: 'all',
      target: 'ctx',
      targetType: 'node',
      eventType: '*',
      async: false,
      includeDescendants: true,
    },
  ]);
  offGlobal();
  offPath();
  offNode();
});

test('diagnostics: invalid labels reject registration atomically, blank label receives default', () => {
  const { ctx, a } = fresh();
  const rev = ctx.getRevision();
  assert.throws(() => a.subscribe('change', noOp, { label: 42 }), /label/);
  assert.deepEqual(ctx.subscriptionInfo(), []);
  const off = a.subscribe('change', noOp, { label: '   ' });
  assert.equal(ctx.subscriptionInfo()[0].label, 'subscriber-1');
  assert.equal(ctx.getRevision(), rev);
  off();
});

test('diagnostics: returned record and array are deeply immutable snapshots with no callbacks', () => {
  const { ctx, a } = fresh();
  const off = a.subscribe('change', noOp, { label: 'before' });
  const snapshot = ctx.subscriptionInfo();
  assert.ok(Object.isFrozen(snapshot));
  assert.ok(Object.isFrozen(snapshot[0]));
  assert.throws(() => snapshot.push('fake'), TypeError);
  assert.throws(() => {
    snapshot[0].label = 'changed';
  }, TypeError);
  assert.ok(!('listener' in snapshot[0]));
  assert.ok(!('queue' in snapshot[0]));
  off();
  assert.deepEqual(ctx.subscriptionInfo(), []);
  assert.equal(snapshot.length, 1);
  assert.equal(snapshot[0].label, 'before');
});

test('diagnostics: path inspection includes ancestor and descendant observers, excludes siblings', () => {
  const { ctx, root, a, b } = fresh();
  const c = root.addChild('ab');
  const d = b.addChild('deep');
  const off = [
    root.subscribe('change', noOp, { label: 'root' }),
    a.subscribe('change', noOp, { label: 'a' }),
    b.subscribe('deleting', noOp, { label: 'b' }),
    d.subscribe('change', noOp, { label: 'deep' }),
    c.subscribe('change', noOp, { label: 'ab' }),
  ];
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.a.b').map((x) => x.label),
    ['root', 'a', 'b', 'deep'],
  );
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.ab').map((x) => x.label),
    ['root', 'ab'],
  );
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.a').map((x) => x.label),
    ['root', 'a', 'b', 'deep'],
  );
  off.forEach((f) => f());
});

test('diagnostics: alias filters canonicalize and inspect unborn paths', () => {
  const ctx = new Ctx2();
  const off = ctx.subscribe('$enums.Status', 'change', noOp, { label: 'enum' });
  assert.deepEqual(
    ctx.subscriptionInfo('$enums.Status').map((x) => x.target),
    ['ctx.runtime.enums.Status'],
  );
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.runtime.enums').map((x) => x.label),
    ['enum'],
  );
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.other').map((x) => x.label),
    [],
  );
  assert.throws(() => ctx.subscriptionInfo('relative.path'), /absolute|alias/i);
  assert.throws(() => ctx.subscriptionInfo('#data.current'), /alias|absolute/i);
  off();
});

test('diagnostics: bracketed property and numeric child are distinguished by target path', () => {
  const ctx = new Ctx2();
  const offA = ctx.subscribe('ctx[0]', 'change', noOp, { label: 'index' });
  const offB = ctx.subscribe('ctx["0"]', 'change', noOp, { label: 'string' });
  const offC = ctx.subscribe('ctx["a.b"]', 'change', noOp, { label: 'quoted' });
  assert.deepEqual(
    ctx.subscriptionInfo('ctx[0]').map((x) => x.label),
    ['index'],
  );
  assert.deepEqual(
    ctx.subscriptionInfo('ctx["0"]').map((x) => x.label),
    ['string'],
  );
  assert.deepEqual(
    ctx.subscriptionInfo('ctx["a.b"]').map((x) => x.label),
    ['quoted'],
  );
  offA();
  offB();
  offC();
});

test('diagnostics: node-bound registration retires on deletion; path-bound remains across recreation', () => {
  const { ctx, a, b } = fresh();
  const offNode = b.subscribe('deleting', noOp, { label: 'identity' });
  const offPath = ctx.subscribe('ctx.a.b', 'deleting', noOp, { label: 'persistent' });
  const snapshots = [];
  const predelete = ctx.subscribe('ctx.a.b', 'deleting', () =>
    snapshots.push(ctx.subscriptionInfo('ctx.a.b').map((x) => x.label)),
  );
  b.delete();
  assert.ok(snapshots[0].includes('identity'));
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.a.b').map((x) => x.label),
    ['persistent', 'subscriber-3'],
  );
  a.addChild('b');
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.a.b').map((x) => x.label),
    ['persistent', 'subscriber-3'],
  );
  offNode();
  offPath();
  predelete();
});

test('diagnostics: deleting parent retires every descendant identity registration', () => {
  const { ctx, a, b } = fresh();
  const deep = b.addChild('deep');
  const offA = a.subscribe('change', noOp, { label: 'a' });
  const offB = b.subscribe('change', noOp, { label: 'b' });
  const offDeep = deep.subscribe('change', noOp, { label: 'deep' });
  const offPath = ctx.subscribe('ctx.a.b.deep', 'change', noOp, { label: 'path' });
  a.delete();
  assert.deepEqual(
    ctx.subscriptionInfo().map((x) => x.label),
    ['path'],
  );
  offA();
  offB();
  offDeep();
  offPath();
});

test('diagnostics: async registration is inspectable and unsubscribes before pending delivery', async () => {
  const { ctx, b } = fresh();
  const received = [];
  const off = b.subscribe('change', (e) => received.push(e.revision), {
    async: true,
    label: 'deferred',
  });
  b.setValue(5);
  assert.equal(ctx.subscriptionInfo()[0].async, true);
  off();
  assert.deepEqual(ctx.subscriptionInfo(), []);
  await Promise.resolve();
  assert.deepEqual(received, []);
});

test('diagnostics: global registration matches every inspected path without exposing callback', () => {
  const { ctx } = fresh();
  const off = ctx.subscribe(noOp, { label: 'global' });
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.not.created.deep').map((x) => x.label),
    ['global'],
  );
  assert.equal(ctx.subscriptionInfo()[0].targetType, 'node');
  assert.equal(ctx.subscriptionInfo()[0].eventType, '*');
  off();
});

test('diagnostics: repeated inspection does not alter mutation revision or event delivery', () => {
  const { ctx, b } = fresh();
  let count = 0;
  b.subscribe(
    'change',
    () => {
      count += 1;
    },
    { label: 'watched' },
  );
  const before = ctx.getRevision();
  for (let i = 0; i < 8; i++) ctx.subscriptionInfo('ctx.a.b');
  assert.equal(ctx.getRevision(), before);
  b.setValue(15);
  assert.equal(count, 1);
  assert.equal(ctx.getRevision(), before + 1);
});

test('diagnostics: explicitly consolidated batch emits one event; inspection does not change target registrations', () => {
  const { ctx, a } = fresh();
  const c = a.addChild('c', 0);
  const seen = [];
  a.subscribe('change', (e) => seen.push(e.paths), { label: 'batch' });
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.a.b').map((x) => x.label),
    ['batch'],
  );
  assert.equal(
    ctx.mutate('consolidated', () => ctx.setMembers(a, { b: 10, c: 11 })),
    true,
  );
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], ['ctx.a.b', 'ctx.a.c']);
  assert.equal(ctx.subscriptionInfo('ctx.a.c')[0].label, 'batch');
  assert.equal(c.getValue(), 11);
});

test('diagnostics: nested UI host subscriptions are visible at surface and child paths', () => {
  const host = new Ctx2Host();
  host.initializeUiRoot({});
  const page = host.createUiLevel({ host: 'page', kind: 'list' });
  const leaf = page.getChild('data').addChild('interesting');
  leaf.subscribe('change', noOp, { label: 'leaf' });
  page.subscribe('deleting', noOp, { label: 'surface' });
  const ctx = host.getContext();
  assert.deepEqual(
    ctx.subscriptionInfo(page.getPath()).map((x) => x.label),
    ['leaf', 'surface'],
  );
  assert.deepEqual(
    ctx.subscriptionInfo(leaf.getPath()).map((x) => x.label),
    ['leaf', 'surface'],
  );
  host.closeUiLevel(page);
  assert.equal(ctx.subscriptionInfo().length, 0);
});

test('diagnostics parity: registration IDs and default/explicit labels agree with legacy CTX', () => {
  const ctx = new Ctx2();
  const legacy = new ContextTreeRuntime({ value: 1 });
  const off1 = ctx.subscribe(noOp, { label: ' all ' });
  const old1 = legacy.subscribe(noOp, { label: ' all ' });
  const off2 = ctx.subscribe('ctx.value', 'change', noOp);
  const old2 = legacy.subscribe(noOp, { path: 'ctx.value' });
  assert.deepEqual(
    ctx.subscriptionInfo().map((x) => [x.id, x.label]),
    legacy.subscriptionInfo().map((x) => [x.id, x.label]),
  );
  off1();
  off2();
  old1();
  old2();
});

test('diagnostics parity: global and path-filtered introspection select the same labels as legacy', () => {
  const ctx = new Ctx2();
  const legacy = new ContextTreeRuntime({ a: { b: 1 }, ab: 3 });
  const offs = [
    ctx.subscribe(noOp, { label: 'all' }),
    ctx.subscribe('ctx.a', 'change', noOp, { label: 'ancestor' }),
    ctx.subscribe('ctx.a.b', 'change', noOp, { label: 'descendant' }),
    ctx.subscribe('ctx.ab', 'change', noOp, { label: 'sibling' }),
  ];
  const olds = [
    legacy.subscribe(noOp, { label: 'all' }),
    legacy.subscribe(noOp, { path: 'ctx.a', label: 'ancestor' }),
    legacy.subscribe(noOp, { path: 'ctx.a.b', label: 'descendant' }),
    legacy.subscribe(noOp, { path: 'ctx.ab', label: 'sibling' }),
  ];
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.a.b').map((x) => x.label),
    legacy.subscriptionInfo('ctx.a.b').map((x) => x.label),
  );
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.ab').map((x) => x.label),
    legacy.subscriptionInfo('ctx.ab').map((x) => x.label),
  );
  offs.forEach((f) => f());
  olds.forEach((f) => f());
});

test('diagnostics parity: unsubscribed registrations disappear in both engines', () => {
  const ctx = new Ctx2();
  const legacy = new ContextTreeRuntime({ a: 1 });
  const off = ctx.subscribe('ctx.a', 'change', noOp, { label: 'remove' });
  const old = legacy.subscribe(noOp, { path: 'ctx.a', label: 'remove' });
  off();
  old();
  assert.deepEqual(
    ctx.subscriptionInfo().map((x) => x.label),
    legacy.subscriptionInfo().map((x) => x.label),
  );
});

test('diagnostics: reentrant registration and removal produce fresh snapshot without callback delivery changes', () => {
  const { ctx, b } = fresh();
  const seen = [];
  let removeLate = null;
  const offFirst = b.subscribe(
    'change',
    () => {
      seen.push('first');
      removeLate?.();
      const snapshot = ctx.subscriptionInfo('ctx.a.b');
      assert.deepEqual(
        snapshot.map((x) => x.label),
        ['first'],
      );
      b.subscribe('change', () => seen.push('new'), { label: 'new' });
    },
    { label: 'first' },
  );
  removeLate = b.subscribe('change', () => seen.push('removed'), { label: 'late' });
  b.setValue('changed');
  assert.deepEqual(seen, ['first']);
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.a.b').map((x) => x.label),
    ['first', 'new'],
  );
  offFirst();
  removeLate();
});

test('diagnostics: duplicate sync/async callback registrations have separate metadata but one invocation', async () => {
  const { ctx, b } = fresh();
  const seen = [];
  const cb = (e) => seen.push(e.revision);
  const offAsync = b.subscribe('change', cb, { async: true, label: 'async copy' });
  const offSync = b.subscribe('change', cb, { label: 'sync copy' });
  assert.deepEqual(
    ctx.subscriptionInfo().map((x) => [x.id, x.label, x.async]),
    [
      [1, 'async copy', true],
      [2, 'sync copy', false],
    ],
  );
  b.setValue('new');
  assert.equal(seen.length, 1);
  await Promise.resolve();
  assert.equal(seen.length, 1);
  offAsync();
  offSync();
});

test('diagnostics: bracket special names cannot be confused with path prefix lookalikes', () => {
  const ctx = new Ctx2();
  const offs = [
    ctx.subscribe('ctx["a.b"]', 'change', noOp, { label: 'quoted' }),
    ctx.subscribe('ctx.a.b', 'change', noOp, { label: 'nested' }),
    ctx.subscribe('ctx[""]', 'change', noOp, { label: 'empty' }),
    ctx.subscribe('ctx["a[b]"]', 'change', noOp, { label: 'brackets' }),
  ];
  for (const [path, expected] of [
    ['ctx["a.b"]', 'quoted'],
    ['ctx.a.b', 'nested'],
    ['ctx[""]', 'empty'],
    ['ctx["a[b]"]', 'brackets'],
  ]) {
    assert.deepEqual(
      ctx.subscriptionInfo(path).map((x) => x.label),
      [expected],
    );
  }
  offs.forEach((f) => f());
});
