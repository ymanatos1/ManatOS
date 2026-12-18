/**
 * Permanent CTX2 subscription contract: one central registry, scoped node and
 * canonical-path registrations, ancestor propagation, and two primary event
 * types (change and delete). `add` and the legacy global observer are retained.
 *
 * Independent command (after `npm run build` in shared):
 *   node --test test/ctx2-subscriptions.contract.mjs
 *
 * Differential cases exercise ONLY behaviors genuinely shared with production
 * ContextTreeRuntime. Differences are documented explicitly, never mistaken
 * for missing parity (pre-delete vs post-delete, callback deduplication, etc.).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { ContextTreeRuntime } from '../dist/context/context-tree-runtime.js';

function fixture() {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const area = root.addChild('area');
  const data = area.addChild('data');
  const field = data.addChild('field', 'original', 'string', 'field');
  const other = area.addChild('other', 'old');
  return { ctx, root, area, data, field, other };
}

function record(action, path) {
  return `${action}:${path}`;
}

/** Flatten only the operation and path that both CTX engines expose. */
function comparableCtx2(event) {
  return record(event.action, event.path);
}
function comparableLegacy(event) {
  return record(event.kind, event.path);
}

test('subscription core: change reaches affected node and each ancestor once, not siblings', () => {
  const { ctx, root, area, data, field, other } = fixture();
  const deliveries = [];
  const listener = (owner) => (event) => deliveries.push([owner, event]);
  field.subscribe('change', listener('field'));
  data.subscribe('change', listener('data'));
  area.subscribe('change', listener('area'));
  root.subscribe('change', listener('root'));
  other.subscribe('change', listener('sibling'));
  field.setValue('new');
  assert.deepEqual(
    deliveries.map(([owner]) => owner),
    ['field', 'data', 'area', 'root'],
  );
  assert.ok(deliveries.every(([, event]) => event === deliveries[0][1]));
  assert.deepEqual(
    { action: deliveries[0][1].action, path: deliveries[0][1].path },
    { action: 'set', path: 'ctx.area.data.field' },
  );
  assert.strictEqual(ctx.getNode('ctx.area.data.field'), field);
});

test('subscription core: add/change/delete are filtered, with unchanged values silent', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const received = [];
  for (const type of ['change', 'deleting', 'add']) {
    root.subscribe(type, (event) => received.push(`${type}/${comparableCtx2(event)}`));
  }
  const value = root.addChild('v', 10);
  value.setValue(10);
  value.setValue(20);
  value.setValue(20);
  value.delete();
  assert.deepEqual(received, ['add/add:ctx.v', 'change/set:ctx.v', 'deleting/deleting:ctx.v']);
});

test('subscription core: Object.is uses NaN equality, signed-zero difference and object identity', () => {
  const { field } = fixture();
  const seen = [];
  field.subscribe('change', (event) => seen.push(event.path));
  const object = { status: 'active' };
  const equivalent = { status: 'active' };
  for (const v of [NaN, NaN, +0, -0, object, object, equivalent, equivalent]) field.setValue(v);
  assert.equal(seen.length, 5); // first NaN, +0, -0, object, distinct object
  assert.strictEqual(field.getValue(), equivalent);
});

test('subscription core: changing own JS object/array value never changes child-node subscriptions', () => {
  const { area, field } = fixture();
  const events = [];
  area.subscribe('change', (event) => events.push(event.path));
  const childIdentity = field;
  area.setValue({ field: 'not the child' });
  area.setValue([1, 2, 3]);
  field.setValue('real child');
  assert.strictEqual(area.getChild('data').getChild('field'), childIdentity);
  assert.deepEqual(events, ['ctx.area', 'ctx.area', 'ctx.area.data.field']);
  assert.deepEqual(area.getValue(), [1, 2, 3]);
});

test('subscription core: explicit node API and Ctx2(node,type) observe the same identity', () => {
  const { ctx, area, field } = fixture();
  const seen = [];
  const offNode = area.subscribe('change', () => seen.push('node-api'));
  const offTree = ctx.subscribe(area, 'change', () => seen.push('tree-api'));
  field.setValue(1);
  assert.deepEqual(seen, ['node-api', 'tree-api']);
  offNode();
  offTree();
  field.setValue(2);
  assert.deepEqual(seen, ['node-api', 'tree-api']);
});

test('subscription core: path watchers accept unborn descendants and survive replacement', () => {
  const ctx = new Ctx2();
  const seen = [];
  ctx.subscribe('ctx.future.entry', 'add', (event) => seen.push(comparableCtx2(event)));
  ctx.subscribe('ctx.future.entry', 'change', (event) => seen.push(comparableCtx2(event)));
  ctx.subscribe('ctx.future.entry', 'deleting', (event) => seen.push(comparableCtx2(event)));
  const future = ctx.getRoot().addChild('future');
  const original = future.addChild('entry', 1);
  original.setValue(2);
  original.delete();
  const replacement = future.addChild('entry', 3);
  replacement.setValue(4);
  assert.notStrictEqual(original, replacement);
  assert.deepEqual(seen, [
    'add:ctx.future.entry',
    'set:ctx.future.entry',
    'deleting:ctx.future.entry',
    'add:ctx.future.entry',
    'set:ctx.future.entry',
  ]);
});

test('subscription core: canonical aliases and literal quoted keys do not cross-match', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const runtime = root.addChild('runtime');
  const enums = runtime.addChild('enums');
  const status = enums.addChild('Status');
  const literal = root.addChild('$enums');
  const weird = root.addChild('a.b[0]');
  const seen = [];
  ctx.subscribe('$enums.Status', 'change', (event) => seen.push('fixed:' + event.path));
  ctx.subscribe('ctx.runtime.enums.Status', 'change', (event) =>
    seen.push('canonical:' + event.path),
  );
  ctx.subscribe('ctx["$enums"]', 'change', (event) => seen.push('literal:' + event.path));
  ctx.subscribe('ctx["a.b[0]"]', 'change', (event) => seen.push('weird:' + event.path));
  status.setValue(1);
  literal.setValue(2);
  weird.setValue(3);
  assert.deepEqual(seen, [
    'fixed:ctx.runtime.enums.Status',
    'canonical:ctx.runtime.enums.Status',
    'literal:ctx.$enums',
    'weird:ctx["a.b[0]"]',
  ]);
});

test('subscription core: numeric and quoted-numeric target paths remain distinct', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const nr = root.addChild(3, 'index');
  const str = root.addChild('3', 'property');
  const seen = [];
  ctx.subscribe('ctx[3]', 'change', (event) => seen.push('numeric:' + event.path));
  ctx.subscribe('ctx["3"]', 'change', (event) => seen.push('quoted:' + event.path));
  nr.setValue(10);
  str.setValue(11);
  assert.deepEqual(seen, ['numeric:ctx[3]', 'quoted:ctx["3"]']);
});

test('subscription core: exact path boundaries exclude same-prefix siblings', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const a = root.addChild('a');
  const ab = root.addChild('ab');
  const aa = a.addChild('part');
  const abab = ab.addChild('part');
  const seen = [];
  ctx.subscribe('ctx.a', 'change', (event) => seen.push(event.path));
  abab.setValue(1);
  aa.setValue(2);
  ab.setValue(3);
  a.setValue(4);
  assert.deepEqual(seen, ['ctx.a.part', 'ctx.a']);
});

test('subscription core: independent unsubscribe closures are idempotent', () => {
  const { field } = fixture();
  let calls = 0;
  const callback = () => calls++;
  const off1 = field.subscribe('change', callback);
  const off2 = field.subscribe('change', callback);
  field.setValue(1); // Deduped by callback identity for one event.
  assert.equal(calls, 1);
  off1();
  off1();
  field.setValue(2); // Second independent registration is still active.
  assert.equal(calls, 2);
  off2();
  off2();
  field.setValue(3);
  assert.equal(calls, 2);
});

test('subscription core: same callback at node, path and ancestor fires once per event', () => {
  const { ctx, root, area, field } = fixture();
  const seen = [];
  const callback = (event) => seen.push(comparableCtx2(event));
  field.subscribe('change', callback);
  area.subscribe('change', callback);
  ctx.subscribe('ctx.area.data', 'change', callback);
  ctx.subscribe(callback); // Old global form.
  field.setValue(13);
  assert.deepEqual(seen, ['set:ctx.area.data.field']);
  root.setValue(1);
  assert.deepEqual(seen, ['set:ctx.area.data.field', 'set:ctx']);
});

test('subscription core: new registrations wait until next event; unsubscribe is immediate', () => {
  const { field, area } = fixture();
  const seen = [];
  let installed = false;
  let offSecond = () => {};
  field.subscribe('change', () => {
    seen.push('first');
    if (!installed) {
      installed = true;
      offSecond = area.subscribe('change', () => seen.push('new'));
    }
  });
  const offPrior = area.subscribe('change', () => seen.push('prior'));
  field.subscribe('change', () => {
    seen.push('remover');
    offPrior();
  });
  field.setValue(1);
  assert.deepEqual(seen, ['first', 'remover']);
  field.setValue(2);
  assert.deepEqual(seen, ['first', 'remover', 'first', 'remover', 'new']);
  offSecond();
  field.setValue(3);
  assert.deepEqual(seen, ['first', 'remover', 'first', 'remover', 'new', 'first', 'remover']);
});

test('subscription core: subscriber exceptions do not abort delivery or committed value', () => {
  const { field, area } = fixture();
  let observed = null;
  field.subscribe('change', () => {
    throw new Error('observer failure');
  });
  area.subscribe('change', (event) => {
    observed = event;
  });
  assert.doesNotThrow(() => field.setValue(5));
  assert.deepEqual(
    { action: observed.action, path: observed.path },
    { action: 'set', path: 'ctx.area.data.field' },
  );
  assert.equal(field.getValue(), 5);
});

test('subscription core: deletion is preorder, inspectable, and retires identity watchers', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const parent = root.addChild('parent');
  const child = parent.addChild('child');
  const grandchild = child.addChild('grandchild');
  const seen = [];
  const idWatcher = (event) => {
    seen.push(event.path);
    assert.ok(ctx.getNode(event.path), 'node remains reachable during its own delete event');
    if (event.path === 'ctx.parent') {
      assert.strictEqual(ctx.getNode('ctx.parent.child.grandchild'), grandchild);
    }
  };
  parent.subscribe('deleting', idWatcher);
  assert.equal(parent.delete(), true);
  assert.deepEqual(seen, ['ctx.parent', 'ctx.parent.child', 'ctx.parent.child.grandchild']);
  assert.equal(root.getChild('parent'), null);
  assert.equal(grandchild.getParent(), null);
  const replacement = root.addChild('parent');
  replacement.addChild('child').delete();
  assert.equal(seen.length, 3); // The old node identity is no longer subscribed.
});

test('subscription core: path registrations survive delete/recreate while node ones retire', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const n = root.addChild('n');
  const seen = [];
  const offOld = n.subscribe('deleting', (e) => seen.push('old:' + e.path));
  ctx.subscribe('ctx.n', 'deleting', (e) => seen.push('path:' + e.path));
  n.delete();
  const newer = root.addChild('n');
  newer.delete();
  assert.deepEqual(seen, ['old:ctx.n', 'path:ctx.n', 'path:ctx.n']);
  offOld();
  offOld();
});

test('subscription core: invalid target, type, path and deleted node are rejected', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const otherRoot = new Ctx2().getRoot();
  assert.throws(() => ctx.subscribe(otherRoot, 'change', () => {}), /not in this CTX2 tree/);
  for (const badPath of ['', 'relative.path', '.x', '#data', 'ctx.bad.', 'ctx..bad', 'ctx[3.1]']) {
    assert.throws(() => ctx.subscribe(badPath, 'change', () => {}));
  }
  assert.throws(() => ctx.subscribe('ctx.x', 'other', () => {}), /Invalid CTX2 subscription type/);
  const disposed = root.addChild('disposed');
  disposed.delete();
  assert.throws(() => disposed.subscribe('change', () => {}), /deleted/);
});

test('subscription core: global one-argument API continues to observe add, set and delete', () => {
  const ctx = new Ctx2();
  const seen = [];
  const off = ctx.subscribe((event) => seen.push(comparableCtx2(event)));
  const n = ctx.getRoot().addChild('n', 1);
  n.setValue(2);
  n.delete();
  off();
  off();
  ctx.getRoot().addChild('again');
  assert.deepEqual(seen, ['add:ctx.n', 'set:ctx.n', 'deleting:ctx.n', 'deleted:ctx.n']);
});

// ---------------------------------------------------------------------------
// Real legacy ContextTreeRuntime differential tests: common contracts only.
// ---------------------------------------------------------------------------

test('legacy parity: recursive ancestor value-change subscription and Object.is no-op', () => {
  const v2 = new Ctx2();
  const sub = v2.getRoot().addChild('area');
  const leaf = sub.addChild('value', 1);
  const old = new ContextTreeRuntime({ area: { value: 1 } });
  const newerEvents = [];
  const olderEvents = [];
  v2.subscribe('ctx.area', 'change', (event) => newerEvents.push(comparableCtx2(event)));
  old.subscribe((event) => olderEvents.push(comparableLegacy(event)), {
    path: 'ctx.area',
    recursive: true,
  });
  leaf.setValue(2);
  old.set('ctx.area.value', 2);
  leaf.setValue(2);
  old.set('ctx.area.value', 2);
  sub.setValue('container own value');
  old.set('ctx.area', 'container own value');
  assert.deepEqual(newerEvents, olderEvents);
  assert.deepEqual(newerEvents, ['set:ctx.area.value', 'set:ctx.area']);
});

test('legacy parity: path watchers subscribe before target exists and remain after recreation', () => {
  const newer = new Ctx2();
  const older = new ContextTreeRuntime({});
  const newEvents = [];
  const oldEvents = [];
  newer.subscribe('ctx.item', 'add', (e) => newEvents.push(comparableCtx2(e)));
  newer.subscribe('ctx.item', 'change', (e) => newEvents.push(comparableCtx2(e)));
  newer.subscribe('ctx.item', 'deleted', (e) => newEvents.push(record('delete', e.path)));
  older.subscribe((e) => oldEvents.push(comparableLegacy(e)), {
    path: 'ctx.item',
    recursive: true,
  });
  const first = newer.getRoot().addChild('item', 1);
  older.set('ctx.item', 1);
  first.setValue(2);
  older.set('ctx.item', 2);
  first.delete();
  older.delete('ctx.item');
  const replacement = newer.getRoot().addChild('item', 3);
  older.set('ctx.item', 3);
  replacement.setValue(4);
  older.set('ctx.item', 4);
  assert.deepEqual(newEvents, oldEvents);
  assert.deepEqual(newEvents, [
    'add:ctx.item',
    'set:ctx.item',
    'delete:ctx.item',
    'add:ctx.item',
    'set:ctx.item',
  ]);
});

test('legacy parity: exact matching prevents prefix collisions for ordinary descendants', () => {
  const newer = new Ctx2();
  const root = newer.getRoot();
  const a = root.addChild('a');
  const ab = root.addChild('ab');
  const leafA = a.addChild('x', 1);
  const leafAb = ab.addChild('x', 1);
  const older = new ContextTreeRuntime({ a: { x: 1 }, ab: { x: 1 } });
  const newEvents = [];
  const oldEvents = [];
  newer.subscribe('ctx.a', 'change', (e) => newEvents.push(e.path));
  older.subscribe((e) => oldEvents.push(e.path), { path: 'ctx.a', recursive: true });
  leafAb.setValue(2);
  older.set('ctx.ab.x', 2);
  leafA.setValue(2);
  older.set('ctx.a.x', 2);
  assert.deepEqual(newEvents, ['ctx.a.x']);
  assert.deepEqual(newEvents, oldEvents);
});

test('legacy parity: rooted fixed aliases canonicalize to the same runtime path', () => {
  const root = { runtime: { user: { name: 'Original' }, entities: {}, enums: {} } };
  const old = new ContextTreeRuntime(root);
  const newer = new Ctx2();
  const runtime = newer.getRoot().addChild('runtime');
  runtime.addChild('user').addChild('name', 'Original');
  runtime.addChild('entities');
  runtime.addChild('enums');
  const leaf = newer.getNode('ctx.runtime.user.name');
  const newEvents = [];
  const oldEvents = [];
  newer.subscribe('$user.name', 'change', (e) => newEvents.push(e.path));
  old.subscribe((e) => oldEvents.push(e.path), { path: '$user.name', recursive: true });
  leaf.setValue('New');
  old.set('ctx.runtime.user.name', 'New');
  assert.deepEqual(newEvents, oldEvents);
  assert.deepEqual(newEvents, ['ctx.runtime.user.name']);
});

test('legacy parity: unsubscribing a scoped observer ends further delivery', () => {
  const newer = new Ctx2();
  const node = newer.getRoot().addChild('n', 1);
  const older = new ContextTreeRuntime({ n: 1 });
  const newEvents = [];
  const oldEvents = [];
  const offNew = newer.subscribe('ctx.n', 'change', (e) => newEvents.push(e.path));
  const offOld = older.subscribe((e) => oldEvents.push(e.path), { path: 'ctx.n' });
  node.setValue(2);
  older.set('ctx.n', 2);
  offNew();
  offNew();
  offOld();
  offOld();
  node.setValue(3);
  older.set('ctx.n', 3);
  assert.deepEqual(newEvents, ['ctx.n']);
  assert.deepEqual(newEvents, oldEvents);
});

// The following differences are deliberately tested, not labelled parity.
test('legacy contrast: subtree deletion timing and event count intentionally differ', () => {
  const newer = new Ctx2();
  const parent = newer.getRoot().addChild('parent');
  parent.addChild('child', 1);
  const older = new ContextTreeRuntime({ parent: { child: 1 } });
  const newEvents = [];
  const oldEvents = [];
  newer.subscribe('ctx.parent', 'deleting', (e) => {
    newEvents.push([e.path, !!newer.getNode(e.path)]);
  });
  older.subscribe(
    (e) => {
      if (e.kind === 'delete') oldEvents.push([e.path, older.get(e.path)]);
    },
    { path: 'ctx.parent' },
  );
  parent.delete();
  older.delete('ctx.parent');
  assert.deepEqual(newEvents, [
    ['ctx.parent', true],
    ['ctx.parent.child', true],
  ]);
  assert.deepEqual(oldEvents, [['ctx.parent', undefined]]);
});

test('legacy contrast: legacy recursively observes ancestor replacement; CTX2 propagates only upwards', () => {
  const newer = new Ctx2();
  const parent = newer.getRoot().addChild('parent');
  parent.addChild('child', 1);
  const older = new ContextTreeRuntime({ parent: { child: 1 } });
  const newEvents = [];
  const oldEvents = [];
  newer.subscribe('ctx.parent.child', 'change', (e) => newEvents.push(e.path));
  older.subscribe((e) => oldEvents.push(e.path), { path: 'ctx.parent.child', recursive: true });
  parent.setValue({ child: 2 });
  older.set('ctx.parent', { child: 2 });
  assert.deepEqual(newEvents, []); // Parent mutation is not a child mutation.
  assert.deepEqual(oldEvents, ['ctx.parent']);
});

test('legacy contrast: duplicate callback registrations are coalesced only by CTX2', () => {
  const newer = new Ctx2();
  const leaf = newer.getRoot().addChild('v', 1);
  const older = new ContextTreeRuntime({ v: 1 });
  let newCount = 0;
  let oldCount = 0;
  const newListener = () => newCount++;
  const oldListener = () => oldCount++;
  const offA = newer.subscribe('ctx.v', 'change', newListener);
  const offB = newer.subscribe('ctx.v', 'change', newListener);
  const offLegacyA = older.subscribe(oldListener, { path: 'ctx.v' });
  const offLegacyB = older.subscribe(oldListener, { path: 'ctx.v' });
  leaf.setValue(2);
  older.set('ctx.v', 2);
  assert.equal(newCount, 1);
  assert.equal(oldCount, 2);
  offA();
  offB();
  offLegacyA();
  offLegacyB();
});

test('subscription core: one listener cannot rewrite the original event for later listeners', () => {
  const { field, area } = fixture();
  const seen = [];
  let frozen = false;
  field.subscribe('change', (event) => {
    // CtxChange is declared Readonly in TypeScript. Its immutable delivery
    // contract must also protect runtime JavaScript listeners.
    frozen = Object.isFrozen(event);
    try {
      event.path = 'ctx.spoofed';
    } catch {
      /* strict ESM assignment throws */
    }
    try {
      event.action = 'deleting';
    } catch {
      /* likewise */
    }
  });
  area.subscribe('change', (event) => seen.push([event.action, event.path]));
  field.setValue(42);
  assert.equal(frozen, true);
  assert.deepEqual(seen, [['set', 'ctx.area.data.field']]);
});
