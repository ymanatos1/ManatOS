/** Step13: two incremental whole-tree indicators, not JavaScript heap accounting. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { Ctx2Host } from '../dist/context2/ctx2-host.js';
import { createCtx2EntryFields } from '../dist/context2/ctx2-entry-fields.js';
import { sysBOUsersMetadata } from '../dist/metadata/bo/manatos/auth/bo-users.js';

// Independent structural oracle for tests ONLY: the implementation may never scan the tree.
const measureValue = (v) =>
  v === undefined
    ? 0
    : v === null
      ? 4
      : typeof v === 'string'
        ? v.length * 2
        : typeof v === 'boolean'
          ? 1
          : typeof v === 'number' || typeof v === 'bigint'
            ? 8
            : 8;
const measureKey = (k) => (k === null ? 0 : typeof k === 'string' ? k.length * 2 : 8);
function oracle(ctx) {
  const stack = [ctx.getRoot()],
    result = { nodes: 0, bytes: 0 };
  while (stack.length) {
    const node = stack.pop();
    result.nodes++;
    result.bytes += measureKey(node.getName()) + measureValue(node.getValue());
    stack.push(...node.getChildren());
  }
  return result;
}
function matches(ctx) {
  assert.deepEqual(ctx.statistics(), oracle(ctx));
}
const options = { clientKind: 'test', clientVersion: '1', runtimeMode: 'test' };

test('one root, frozen independent snapshots, deterministic logical size convention', () => {
  const tree = new Ctx2();
  assert.deepEqual(tree.statistics(), { nodes: 1, bytes: 0 });
  const snapshot = tree.statistics();
  assert.ok(Object.isFrozen(snapshot));
  const leaf = tree.getRoot().addChild('abc', 'John');
  assert.deepEqual(tree.statistics(), { nodes: 2, bytes: 6 + 8 });
  assert.deepEqual(snapshot, { nodes: 1, bytes: 0 });
  leaf.setValue('George');
  assert.deepEqual(tree.statistics(), { nodes: 2, bytes: 6 + 12 });
  matches(tree);
});

test('root constructor measures all scalar and opaque own-value categories without projection', () => {
  const values = [
    [undefined, 0],
    [null, 4],
    [true, 1],
    [false, 1],
    [3.5, 8],
    [12n, 8],
    ['🙂', 4],
    ['', 0],
    [Symbol('x'), 8],
    [() => 3, 8],
    [{ a: 'long value' }, 8],
    [new Array(1000), 8],
  ];
  for (const [value, bytes] of values) {
    const ctx = new Ctx2(value, 'custom', 'root');
    assert.deepEqual(ctx.statistics(), { nodes: 1, bytes });
    matches(ctx);
  }
});

test('physical named and numeric keys count once; aliases and ordinal navigation are not nodes', () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot();
  root.addChild(0, 'a');
  root.addChild('0', 'b');
  root.addChild('', undefined);
  assert.deepEqual(ctx.statistics(), { nodes: 4, bytes: 8 + 2 + 2 + 2 });
  for (let i = 0; i < 30; i++) {
    assert.strictEqual(ctx.getNode('ctx[0]'), root.getChild(0));
    matches(ctx);
  }
  assert.equal(ctx.getNode('$'), root);
  matches(ctx);
});

test('all setValue categories account only value deltas; Object.is no-op preserves revision and totals', () => {
  const ctx = new Ctx2(),
    f = ctx.getRoot().addChild('f', 'a');
  let changes = 0;
  ctx.subscribe((e) => {
    if (e.action === 'set') {
      changes++;
      matches(ctx);
    }
  });
  const values = [
    'abcdefgh',
    '🙂🙂',
    null,
    undefined,
    0,
    -0,
    NaN,
    NaN,
    true,
    false,
    Symbol('x'),
    3n,
    [],
    {},
    '',
  ];
  for (const v of values) {
    const rev = ctx.getRevision(),
      old = f.getValue();
    f.setValue(v);
    assert.equal(ctx.getRevision(), rev + (Object.is(old, v) ? 0 : 1));
    matches(ctx);
  }
  assert.equal(changes, values.length - 1); // NaN -> NaN is suppressed
});

test('shared, cyclic and accessor-hostile object references never traverse or coerce their contents', () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot(),
    shared = {};
  shared.self = shared;
  const guarded = new Proxy(shared, {
    get() {
      throw Error('get trap');
    },
    getPrototypeOf() {
      throw Error('prototype trap');
    },
    ownKeys() {
      throw Error('keys trap');
    },
  });
  const a = root.addChild('a', guarded),
    b = root.addChild('b', guarded);
  assert.equal(ctx.statistics().bytes, 2 + 8 + 2 + 8);
  matches(ctx);
  a.setValue(shared);
  matches(ctx);
  b.setValue(guarded);
  matches(ctx);
  assert.equal(root.getChildren().length, 2);
});

test('add, set, pre-delete and post-delete listeners see exact live whole-tree statistics', () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot(),
    seen = [];
  ctx.subscribe((e) => {
    seen.push(e.action + ':' + e.path);
    matches(ctx);
  });
  const branch = root.addChild('branch');
  const x = branch.addChild('x', 'hi');
  x.setValue('long');
  branch.subscribe('deleting', (e) => {
    assert.equal(e.action, 'deleting');
    assert.equal(ctx.statistics().nodes, 3);
    matches(ctx);
  });
  x.subscribe('deleting', () => {
    assert.equal(ctx.statistics().nodes, 3);
    matches(ctx);
  });
  x.subscribe('deleted', () => {
    assert.equal(ctx.statistics().nodes, 2);
    matches(ctx);
  });
  branch.subscribe('deleted', () => {
    assert.equal(ctx.statistics().nodes, 1);
    matches(ctx);
  });
  assert.equal(branch.delete(), true);
  assert.deepEqual(ctx.statistics(), { nodes: 1, bytes: 0 });
  assert.equal(branch.delete(), false);
  matches(ctx);
  assert.ok(seen.includes('deleting:ctx.branch') && seen.includes('deleted:ctx.branch'));
});

test('resetChildren adjusts direct parent value and recursively detaches children exactly once', () => {
  const ctx = new Ctx2(),
    node = ctx.getRoot().addChild('container', 'long old value');
  node.addChild('first', 'a').addChild('inside', 'b');
  node.addChild('other', true);
  ctx.subscribe(() => matches(ctx));
  assert.equal(node.resetChildren('short', 'first'), true);
  assert.equal(node.getChildren().length, 0);
  assert.equal(node.getValue(), 'short');
  matches(ctx);
  const rev = ctx.getRevision(),
    stats = ctx.statistics();
  assert.equal(node.resetChildren('short'), true);
  assert.equal(ctx.getRevision(), rev);
  assert.deepEqual(ctx.statistics(), stats);
  const ref = node.addChild('again', { opaque: 1 });
  ref.setValue('x');
  assert.equal(node.resetChildren(undefined), true);
  matches(ctx);
});

test('ordinary failed changes, duplicate keys and forbidden root deletion preserve statistics', () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot(),
    node = root.addChild('valid', 3),
    before = ctx.statistics();
  assert.throws(() => root.addChild('valid', 9), /already exists/);
  assert.throws(() => root.addChild(-1, 9), /Invalid child key/);
  assert.equal(root.delete(), false);
  assert.deepEqual(ctx.statistics(), before);
  node.delete();
  const after = ctx.statistics();
  assert.throws(() => node.setValue('anything'), /deleted/i);
  assert.deepEqual(ctx.statistics(), after);
});

test('consolidated and individual mutation sessions expose current totals, not stale cached batches', () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot(),
    events = [];
  ctx.subscribe((e) => {
    events.push(e.action);
    matches(ctx);
  });
  ctx.mutate('consolidated', () => {
    const x = root.addChild('x', 'a');
    root.addChild('y', 20);
    matches(ctx);
    x.setValue('longer');
    matches(ctx);
  });
  assert.deepEqual(events, ['batch']);
  ctx.mutate('individual', () => {
    root.getChild('x').setValue('new');
    matches(ctx);
  });
  assert.deepEqual(events, ['batch', 'set']);
});

test('reentrant subscriber can mutate another live branch while metrics stay physically exact', () => {
  const ctx = new Ctx2(),
    r = ctx.getRoot(),
    a = r.addChild('a', 1),
    b = r.addChild('b', 'short');
  let nested = 0;
  a.subscribe('change', () => {
    b.setValue('longer');
    nested++;
    matches(ctx);
  });
  ctx.subscribe(() => matches(ctx));
  a.setValue(2);
  assert.equal(nested, 1);
  matches(ctx);
});

test('populate merge/replace and named reorder update only actual attached nodes', () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot();
  root.populate(
    {
      people: [
        { id: 'a', n: 'A' },
        { id: 'b', n: 'B' },
      ],
    },
    false,
  );
  matches(ctx);
  const list = root.getChild('people');
  list.populate(
    [
      { id: 'a', n: 'A' },
      { id: 'b', n: 'B' },
    ],
    true,
    undefined,
    'id',
  );
  matches(ctx);
  const before = ctx.statistics();
  list.populate(
    [
      { id: 'b', n: 'B' },
      { id: 'a', n: 'A' },
    ],
    false,
    undefined,
    'id',
  );
  assert.deepEqual(ctx.statistics(), before, 'order-only update does not add nodes');
  matches(ctx);
  list.populate(
    [
      { id: 'b', n: 'B2' },
      { id: 'c', n: 'C' },
    ],
    true,
    undefined,
    'id',
  );
  matches(ctx);
  root.populate({ people: [] }, true);
  matches(ctx);
});

test('cyclic projection preflight rejects without changing metrics, shared leaf values remain opaque', () => {
  const ctx = new Ctx2(),
    r = ctx.getRoot(),
    value = {};
  value.loop = value;
  const before = ctx.statistics();
  assert.throws(() => r.populate(value), /cyclic/i);
  assert.deepEqual(ctx.statistics(), before);
  matches(ctx);
  r.addChild('object', value);
  matches(ctx);
});

test('real UI root and nested level/Flow lifecycle agree with structural oracle', () => {
  const host = new Ctx2Host(),
    ctx = host.getContext();
  host.initializeUiRoot(options);
  matches(ctx);
  const page = host.createUiLevel({ host: 'page', kind: 'list' });
  matches(ctx);
  const popup = host.createUiLevel({ host: 'popup', kind: 'entry' }, page);
  matches(ctx);
  assert.equal(host.closeUiLevel(popup), true);
  matches(ctx);
  assert.equal(host.closeUiLevel(page), true);
  matches(ctx);
  const flow = host.createFlow('test', 'f1');
  matches(ctx);
  const step = host.createFlowStep('validate');
  matches(ctx);
  assert.equal(host.deleteFlowStep(step), true);
  matches(ctx);
  assert.equal(host.closeFlow(), true);
  matches(ctx);
  assert.equal(flow.getValue(), null);
});

test('real typed BO record construction and edit/deletion preserve exact statistics', () => {
  const host = new Ctx2Host(),
    ctx = host.getContext();
  host.initializeUiRoot(options);
  const level = host.createUiLevel({ host: 'page', kind: 'entry' });
  const data = createCtx2EntryFields(ctx, level, sysBOUsersMetadata, {
    original: { firstName: 'a' },
    current: { firstName: 'John', role: 2 },
  });
  matches(ctx);
  assert.equal(data.current.getChild('role').getType(), 'enum.SysBOUserRole');
  data.current.getChild('firstName').setValue('George');
  matches(ctx);
  assert.equal(host.closeUiLevel(level), true);
  matches(ctx);
});

test('statistics O(1) read does not invoke any node traversal or value/getter methods', () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot();
  for (let i = 0; i < 5000; i++) root.addChild(i, 'abc');
  const expected = ctx.statistics();
  root.getChildren = () => {
    throw Error('statistics must never traverse');
  };
  root.getValue = () => {
    throw Error('statistics must never read values');
  };
  root.getName = () => {
    throw Error('statistics must never read names');
  };
  try {
    for (let i = 0; i < 1000; i++) assert.deepEqual(ctx.statistics(), expected);
  } finally {
    delete root.getChildren;
    delete root.getValue;
    delete root.getName;
  }
  matches(ctx);
});

test('bounded randomized add/set/delete sequence always equals independent physical oracle', () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot(),
    refs = [];
  let seed = 0xabcdef01;
  const random = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
  for (let i = 0; i < 1500; i++) {
    const action = random() % 3;
    if (action === 0 || refs.length === 0) {
      const parent = refs.length && random() % 2 ? refs[random() % refs.length] : root;
      const node = parent.addChild('n' + i, '🙂'.repeat(random() % 8));
      refs.push(node);
    } else if (action === 1) {
      const node = refs[random() % refs.length];
      node.setValue(random() % 2 ? random() : 'abc'.repeat(random() % 8));
    } else {
      const node = refs[random() % refs.length];
      node.delete();
      for (let j = refs.length - 1; j >= 0; j--) {
        if (refs[j].getParent() === null) refs.splice(j, 1);
      }
    }
    matches(ctx);
  }
});

test('setMembers sequential writes and snapshot reads preserve revisions and accounting integrity', () => {
  const ctx = new Ctx2(),
    p = ctx.getRoot().addChild('values');
  const a = p.addChild('a', 'a'),
    b = p.addChild('b', 'b');
  const events = [],
    off = ctx.subscribe((e) => {
      events.push(e);
      matches(ctx);
    });
  ctx.setMembers(p, { a: 'longer', b: null });
  assert.equal(events.length, 2);
  matches(ctx);
  const rev = ctx.getRevision(),
    stat = ctx.statistics();
  for (let i = 0; i < 50; i++) assert.deepEqual(ctx.statistics(), stat);
  assert.equal(ctx.getRevision(), rev);
  assert.strictEqual(p.getChild('a'), a);
  assert.strictEqual(p.getChild('b'), b);
  off();
});

test('internal accounting cannot be forged by public callers without a private token', () => {
  const ctx = new Ctx2(),
    initial = ctx.statistics();
  assert.throws(() => ctx.accountNodeStatistics(undefined, 'add', 'forged', 100), /internal/i);
  assert.throws(() => ctx.accountValueStatistics(undefined, 0, 'forged'), /internal/i);
  assert.deepEqual(ctx.statistics(), initial);
});
