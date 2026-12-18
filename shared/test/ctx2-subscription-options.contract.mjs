/** Permanent Step 8A: explicit observation target and descendant scope. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
const fixture = () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot();
  const a = root.addChild('a', 0),
    b = a.addChild('b', 0),
    deep = b.addChild('deep', 0);
  return { ctx, root, a, b, deep };
};
const tick = () => new Promise((resolve) => queueMicrotask(resolve));

for (const api of ['node', 'tree-node', 'tree-path']) {
  for (const targetType of [undefined, 'node', 'path']) {
    for (const includeDescendants of [undefined, false, true]) {
      test(`subscription options: ${api}, ${targetType ?? 'default'}, descendants=${includeDescendants ?? 'default'}`, () => {
        const { ctx, root, a, b, deep } = fixture();
        const seen = [];
        const options = { targetType, includeDescendants };
        const cb = (e) => seen.push(e.path);
        const off =
          api === 'node'
            ? a.subscribe('change', cb, options)
            : ctx.subscribe(api === 'tree-node' ? a : '$.a', 'change', cb, options);
        const effectiveType = targetType ?? (api === 'tree-path' ? 'path' : 'node');
        assert.deepEqual(
          ctx.subscriptionInfo().map(({ targetType, includeDescendants, target }) => ({
            targetType,
            includeDescendants,
            target,
          })),
          [
            {
              targetType: effectiveType,
              includeDescendants: includeDescendants ?? true,
              target: 'ctx.a',
            },
          ],
        );
        root.setValue(1);
        a.setValue(1);
        b.setValue(1);
        deep.setValue(1);
        assert.deepEqual(
          seen,
          includeDescendants === false ? ['ctx.a'] : ['ctx.a', 'ctx.a.b', 'ctx.a.b.deep'],
        );
        a.delete();
        const next = root.addChild('a', 0);
        next.setValue(2);
        next.addChild('b', 0).setValue(2);
        const count =
          (includeDescendants === false ? 1 : 3) +
          (effectiveType === 'path' ? (includeDescendants === false ? 1 : 2) : 0);
        assert.equal(seen.length, count);
        assert.equal(ctx.subscriptionInfo().length, effectiveType === 'path' ? 1 : 0);
        off();
        off();
        assert.deepEqual(ctx.subscriptionInfo(), []);
      });
    }
  }
}

test('subscription options: reject unresolved identity, invalid options and foreign or detached targets before registration', () => {
  const { ctx, a } = fixture(),
    other = new Ctx2(),
    cb = () => {};
  const rev = ctx.getRevision();
  assert.throws(
    () => ctx.subscribe('ctx.missing', 'change', cb, { targetType: 'node' }),
    /not found/,
  );
  assert.throws(() => a.subscribe('change', cb, { targetType: 'bad' }), /targetType/);
  assert.throws(
    () => ctx.subscribe('ctx.a', 'change', cb, { includeDescendants: 1 }),
    /includeDescendants/,
  );
  assert.throws(
    () => ctx.subscribe(other.getRoot(), 'change', cb, { targetType: 'path' }),
    /not in this/,
  );
  assert.throws(() => ctx.subscribe(cb, { includeDescendants: false }), /entire tree/);
  assert.throws(() => ctx.subscribe(cb, { targetType: 'path' }), /entire tree/);
  assert.deepEqual(ctx.subscriptionInfo(), []);
  assert.equal(ctx.getRevision(), rev);
  ctx.subscribe('ctx.missing', 'change', cb);
  assert.equal(ctx.subscriptionInfo()[0].id, 1);
  a.delete();
  assert.throws(() => ctx.subscribe(a, 'change', cb, { targetType: 'path' }), /not in this/);
});

test('subscription options: canonical alias, escaped key and numeric/string distinction in conversion', () => {
  const { ctx, root } = fixture();
  const n = root.addChild('a.b', 0),
    x = n.addChild(0, 0),
    y = n.addChild('0', 0);
  const seen = [];
  ctx.subscribe('$["a.b"][0]', 'change', (e) => seen.push(e.path), { targetType: 'node' });
  y.subscribe('change', (e) => seen.push(e.path), { targetType: 'path' });
  x.setValue(1);
  y.setValue(1);
  assert.deepEqual(seen, [x.getPath(), y.getPath()]);
  assert.deepEqual(
    ctx.subscriptionInfo().map((i) => i.target),
    [x.getPath(), y.getPath()],
  );
});

test('subscription options: exact scope for add/delete and recursive pre-delete', () => {
  const { ctx, a, b } = fixture();
  const seen = [];
  a.subscribe('add', () => seen.push('wrong add'), { includeDescendants: false });
  a.subscribe('deleting', (e) => seen.push(e.path), { includeDescendants: false });
  ctx.subscribe('ctx.a', 'deleting', (e) => seen.push('path:' + e.path), {
    includeDescendants: false,
  });
  b.addChild('new');
  b.delete();
  assert.deepEqual(seen, []);
  a.delete();
  assert.deepEqual(seen, ['ctx.a', 'path:ctx.a']);
  assert.equal(ctx.subscriptionInfo().length, 1);
});

test('subscription options: exact batch matching is per mutation source and action', () => {
  const { ctx, a, b, deep } = fixture();
  const seen = [];
  a.subscribe('change', (e) => seen.push(['change', e.action]), { includeDescendants: false });
  ctx.subscribe('ctx.a', 'batch', (e) => seen.push(['batch', e.action]), {
    includeDescendants: false,
  });
  a.subscribe('add', () => seen.push('wrong'), { includeDescendants: false });
  ctx.mutate('consolidated', () => {
    b.setValue(1);
    deep.setValue(1);
    b.addChild('new');
  });
  assert.deepEqual(seen, []);
  ctx.mutate('consolidated', () => {
    b.setValue(2);
    a.setValue(2);
  });
  assert.deepEqual(seen, [
    ['change', 'batch'],
    ['batch', 'batch'],
  ]);
  seen.length = 0;
  ctx.setMembers(a, { b: 3 });
  assert.deepEqual(seen, []);
});

test('subscription options: callback dedup and independent unsubscribe across mixed scopes', async () => {
  const { ctx, a, b } = fixture();
  const seen = [];
  const cb = (e) => seen.push(e.path);
  const offExact = a.subscribe('change', cb, { includeDescendants: false });
  const offPath = ctx.subscribe('ctx.a', 'change', cb, { targetType: 'path', async: true });
  a.setValue(1);
  b.setValue(1);
  await tick();
  assert.deepEqual(seen, ['ctx.a', 'ctx.a.b']);
  offPath();
  b.setValue(2);
  a.setValue(2);
  await tick();
  assert.deepEqual(seen, ['ctx.a', 'ctx.a.b', 'ctx.a']);
  offExact();
});

test('subscription options: async cancellation follows effective target, not entry API', async () => {
  const { ctx, a, root } = fixture();
  const seen = [];
  ctx.subscribe('ctx.a', 'change', () => seen.push('identity'), {
    targetType: 'node',
    async: true,
  });
  a.subscribe('change', (e) => seen.push(e.path), {
    targetType: 'path',
    async: true,
    includeDescendants: false,
  });
  a.setValue(1);
  a.delete();
  root.addChild('a', 0).setValue(2);
  await tick();
  assert.deepEqual(seen, ['ctx.a', 'ctx.a']);
  assert.deepEqual(
    ctx.subscriptionInfo().map((i) => i.targetType),
    ['path'],
  );
});

test('subscription options: diagnostics exclude exact-only ancestors but include subtree registrations', () => {
  const { ctx, root, a, b } = fixture();
  const cb = () => {};
  root.subscribe('change', cb, { includeDescendants: false, label: 'root exact' });
  a.subscribe('change', cb, { includeDescendants: false, label: 'a exact' });
  b.subscribe('change', cb, { includeDescendants: false, label: 'b exact' });
  ctx.subscribe('ctx.a', 'change', cb, { label: 'a subtree' });
  ctx.subscribe(cb, { label: 'global' });
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.a.b').map((i) => i.label),
    ['b exact', 'a subtree', 'global'],
  );
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.a').map((i) => i.label),
    ['a exact', 'b exact', 'a subtree', 'global'],
  );
});
