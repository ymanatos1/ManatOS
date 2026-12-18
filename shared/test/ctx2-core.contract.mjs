/**
 * Permanent CTX2 core regression tests.
 * Scope: ONLY features implemented in src/context2/ctx2.ts (including root
 * aliases, recursive paths and node/path/type subscriptions; no conversions,
 * semantic collection keys or transactions).
 * Run after compiling shared: node --test shared/test/ctx2-core.contract.mjs
 * Differential cases exercise only the shared observable legacy CTX contract.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2, Ctx2Node } from '../dist/context2/ctx2.js';
import { ContextTreeRuntime } from '../dist/context/context-tree-runtime.js';

function tree() {
  const ctx = new Ctx2();
  const ui = ctx.getRoot().addChild('ui');
  const level = ui.addChild('level');
  const data = level.addChild('data');
  const current = data.addChild('current');
  const status = current.addChild('status', 'Active', 'enum.Status', 'field');
  const id = current.addChild('id', 'id-001', 'guid', 'field');
  const pictures = current.addChild('pictures', [{ id: 'a' }, { id: 'b' }], 'pictures', 'field');
  const rows = data.addChild('list').addChild('rows');
  const row0 = rows.addChild(0);
  row0.addChild('name', 'Alice');
  const row1 = rows.addChild(1);
  row1.addChild('name', 'Bob');
  return { ctx, ui, level, data, current, status, id, pictures, rows, row0, row1 };
}

function legacyFixture() {
  const data = {
    ui: {
      level: {
        data: {
          current: { status: 'Active', id: 'id-001', pictures: [{ id: 'a' }, { id: 'b' }] },
          list: { rows: [{ name: 'Alice' }, { name: 'Bob' }] },
        },
      },
    },
  };
  const ctx = new ContextTreeRuntime(data);
  ctx.registerDeclaredType('ctx.ui.level.data.current.status', 'enum.Status');
  ctx.registerDeclaredType('ctx.ui.level.data.current.id', 'guid');
  ctx.registerDeclaredType('ctx.ui.level.data.current.pictures', 'pictures');
  ctx.registerSemanticKind('ctx.ui.level.data.current.status', 'field');
  ctx.registerSemanticKind('ctx.ui.level.data.current.id', 'field');
  ctx.registerSemanticKind('ctx.ui.level.data.current.pictures', 'field');
  return ctx;
}

test('own values retain all JavaScript value categories exactly, independently of children', () => {
  const { current } = tree();
  const fn = () => 42;
  const object = { a: 1 };
  const array = [1, undefined, null];
  const date = new Date('2026-11-09T00:00:00Z');
  const cycle = {};
  cycle.self = cycle;
  const values = [
    undefined,
    null,
    '',
    'hello',
    0,
    -1,
    NaN,
    Infinity,
    -Infinity,
    true,
    false,
    12n,
    Symbol('status'),
    object,
    array,
    [],
    {},
    date,
    /a+/gi,
    new Map([['a', 1]]),
    new Set([1, 2]),
    new Uint8Array([1, 2]),
    fn,
    cycle,
  ];
  const own = current.getValue();
  const children = current.getChildren();
  for (const value of values) {
    current.setValue(value);
    assert.ok(Object.is(current.getValue(), value));
    assert.equal(current.getChildren().length, children.length);
    for (let i = 0; i < children.length; i++) assert.equal(current.getChildren()[i], children[i]);
  }
  current.setValue(own);
});

test('type, JS type, Kind, value changes and persistent identity', () => {
  const { ctx, status, current, pictures } = tree();
  assert.equal(status.getType(), 'enum.Status');
  assert.equal(status.getJSType(), 'string');
  assert.equal(status.getKind(), 'field');
  assert.equal(status.getValue(), 'Active');
  status.setValue(1);
  assert.equal(status.getJSType(), 'number');
  assert.equal(status.getType(), 'enum.Status');
  assert.equal(ctx.getNode('ctx.ui.level.data.current.status'), status);
  assert.equal(ctx.getNode('ui.level.data.current'), current);
  assert.equal(pictures.getJSType(), 'array');
  assert.equal(pictures.getChild(0), null); // value array is NOT a node collection
  assert.equal(ctx.getRoot().getType(), 'undefined');
  assert.equal(ctx.getRoot().getJSType(), 'undefined');
  assert.equal(ctx.getRoot().getKind(), null);
  assert.equal(current.getValue(), undefined);
  assert.equal(current.getChildren().length, 3);
});

test('root Type and Kind are assigned during construction and remain fixed', () => {
  const value = { session: 'initial' };
  const ctx = new Ctx2(value, 'ctx.Root', 'context-root');
  const root = ctx.getRoot();
  assert.strictEqual(root.getValue(), value);
  assert.equal(root.getType(), 'ctx.Root');
  assert.equal(root.getKind(), 'context-root');
  assert.equal(root.getJSType(), 'object');
  assert.equal(root.getParent(), null);
  assert.equal(root.getPath(), 'ctx');
  const notifications = [];
  ctx.subscribe((change) => notifications.push({ ...change }));
  root.setValue(null);
  assert.equal(root.getType(), 'ctx.Root');
  assert.equal(root.getKind(), 'context-root');
  assert.equal(root.getJSType(), 'null');
  root.addChild('child', 4);
  assert.equal(root.getType(), 'ctx.Root');
  assert.equal(root.getKind(), 'context-root');
  assert.deepEqual(
    notifications.map(({ action, path }) => ({ action, path })),
    [
      { action: 'set', path: 'ctx' },
      { action: 'add', path: 'ctx.child' },
    ],
  );
});

test('omitted declared Type follows live JavaScript Type while explicit Kind stays fixed', () => {
  const ctx = new Ctx2(undefined, null, 'context-root');
  const root = ctx.getRoot();
  assert.equal(root.getType(), 'undefined');
  assert.equal(root.getKind(), 'context-root');
  for (const [value, jsType] of [
    [null, 'null'],
    [[1, 2], 'array'],
    [0, 'number'],
    ['hi', 'string'],
    [false, 'boolean'],
    [() => 1, 'function'],
  ]) {
    root.setValue(value);
    assert.equal(root.getJSType(), jsType);
    assert.equal(root.getType(), jsType);
    assert.equal(root.getKind(), 'context-root');
  }
  const child = root.addChild('node', undefined, null, 'field');
  assert.equal(child.getType(), 'undefined');
  child.setValue({ ready: true });
  assert.equal(child.getType(), 'object');
  assert.equal(child.getKind(), 'field');
});

test('declared child metadata survives value and child changes without replacement', () => {
  const ctx = new Ctx2();
  const parent = ctx.getRoot().addChild('current');
  const field = parent.addChild('Status', 'Active', 'enum.Status', 'field');
  const initialPath = field.getPath();
  const nested = field.addChild('inner', 123);
  field.setValue({ changed: true });
  nested.setValue(null);
  nested.delete();
  assert.strictEqual(ctx.getNode(initialPath), field);
  assert.equal(field.getType(), 'enum.Status');
  assert.equal(field.getKind(), 'field');
  assert.equal(field.getJSType(), 'object');
  assert.equal(field.getChild('inner'), null);
  assert.strictEqual(field.getParent(), parent);
});

test('node replacement uses new construction-time metadata, never stale declarations', () => {
  const ctx = new Ctx2();
  const parent = ctx.getRoot().addChild('current');
  const original = parent.addChild('Status', 1, 'enum.Old', 'field');
  assert.equal(original.delete(), true);
  const replacement = parent.addChild('Status', 'new', 'enum.New', 'calculated');
  assert.notStrictEqual(replacement, original);
  assert.strictEqual(ctx.getNode('ctx.current.Status'), replacement);
  assert.equal(replacement.getType(), 'enum.New');
  assert.equal(replacement.getKind(), 'calculated');
  assert.equal(replacement.getJSType(), 'string');
  assert.equal(original.delete(), false);
});

test('Type and Kind are observable during add notification with no metadata setters', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const seen = [];
  ctx.subscribe((change) => {
    seen.push({
      ...change,
      type: ctx.getNode(change.path)?.getType(),
      kind: ctx.getNode(change.path)?.getKind(),
    });
  });
  const child = root.addChild('Phone', undefined, 'telephone', 'field');
  assert.deepEqual(
    seen.map(({ action, path, type, kind }) => ({ action, path, type, kind })),
    [{ action: 'add', path: 'ctx.Phone', type: 'telephone', kind: 'field' }],
  );
  assert.equal(typeof child.setType, 'undefined');
  assert.equal(typeof child.setKind, 'undefined');
  assert.equal(typeof ctx.registerDeclaredType, 'undefined');
  assert.equal(typeof ctx.registerSemanticKind, 'undefined');
  assert.deepEqual(Object.getOwnPropertyNames(child), []);
  assert.equal(child.getType(), 'telephone');
  assert.equal(child.getKind(), 'field');
});

test('parent, names, child identity, copied child list and insertion order', () => {
  const { ctx, current, status, id, pictures } = tree();
  assert.equal(ctx.getRoot().getName(), null);
  assert.equal(ctx.getRoot().getParent(), null);
  assert.equal(current.getName(), 'current');
  assert.equal(status.getParent(), current);
  assert.equal(status.getName(), 'status');
  assert.equal(current.getChild('status'), status);
  assert.equal(current.getChild('missing'), null);
  assert.deepEqual(current.getChildren(), [status, id, pictures]);
  const copy = current.getChildren();
  copy.pop();
  assert.equal(current.getChildren().length, 3);
  assert.ok(current.getChild('pictures') === pictures);
  assert.ok(status instanceof Ctx2Node);
});

test('empty, special, numeric and quoted keys; getPath round trips', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const keys = [
    '',
    'a.b',
    'a]b',
    'hello world',
    'quote"',
    "single'",
    'line\nbreak',
    'λ',
    '0',
    'ctx',
    '$',
    0,
    1,
    123,
  ];
  for (const key of keys) {
    const child = root.addChild(key, `key:${String(key)}`);
    assert.equal(ctx.getNode(child.getPath()), child, `path round-trip: ${String(key)}`);
    assert.equal(child.getName(), key);
  }
  assert.notEqual(root.getChild('0'), root.getChild(0));
  assert.equal(ctx.getNode('ctx["0"]'), root.getChild('0'));
  assert.equal(ctx.getNode('ctx[0]'), root.getChild(0));
  assert.equal(ctx.getNode('$["a.b"]'), root.getChild('a.b'));
  assert.equal(ctx.getNode("$['a.b']"), root.getChild('a.b'));
});

test('absolute roots and relative traversal; invalid/missing paths return null', () => {
  const { ctx, current, status, rows, row1 } = tree();
  assert.equal(ctx.getNode('ctx'), ctx.getRoot());
  assert.equal(ctx.getNode('$'), ctx.getRoot());
  assert.equal(ctx.getNode('status', current), status);
  assert.equal(ctx.getNode('.status', current), status);
  assert.equal(ctx.getNode('ctx.ui.level.data.current.status', row1), status);
  assert.equal(ctx.getNode('$.ui.level.data.current.status'), status);
  assert.equal(ctx.getNode('ctx.ui.level.data.list.rows[1]'), row1);
  assert.equal(ctx.getNode('[1]', rows), row1);
  for (const invalid of [
    ' ',
    '.',
    'ctx.',
    '$.',
    'ctx..ui',
    'ctx.ui.',
    'ctx.ui..level',
    'ctx[',
    'ctx[-1]',
    'ctx[1.5]',
    'ctx[NaN]',
    'ctx[9007199254740992]',
    'ctx["unterminated]',
    'ctx["bad\\x"]',
    'ctx["ui"]extra',
    'ctx.ui.level.data.current.notFound',
    'ctx.ui.level.data.missing.status',
  ]) {
    assert.equal(ctx.getNode(invalid), null, `should not resolve ${JSON.stringify(invalid)}`);
  }
  assert.equal(ctx.getNode('ctx.ui[0]'), null);
  assert.equal(ctx.getNode('ctx.ui.level.data.current.status.missing'), null);
});

test('single-quoted escapes and numeric boundaries in existing path grammar', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const name = "a\n\t\\'\u00E9";
  const child = root.addChild(name, 'v');
  assert.equal(ctx.getNode("ctx['a\\n\\t\\\\\\'\\u00e9']"), child);
  assert.equal(ctx.getNode('ctx["a\\n\\t\\\\\'é"]'), child);
  for (const path of ["ctx['\\z']", "ctx['\\u12']", "ctx['\\xQ1']", "ctx['unterminated]"]) {
    assert.equal(ctx.getNode(path), null);
  }
  assert.equal(ctx.getNode('ctx[9007199254740991]'), null); // valid index, absent child
});

test('reject duplicate numeric or string keys without replacing existing nodes', () => {
  const { ctx, current, status } = tree();
  assert.throws(() => current.addChild('status', 'new'), /already exists/);
  assert.equal(current.getChild('status'), status);
  for (const invalid of [-1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => current.addChild(invalid), /Invalid child key/);
  }
  const child = current.addChild('', undefined);
  assert.ok(child);
  assert.equal(current.getChild(''), child);
  assert.equal(ctx.getNode(child.getPath()), child);
});

test('synchronous add/set notifications, unsubscribe, paths, action ordering', () => {
  const ctx = new Ctx2();
  const events = [];
  const unsubscribe = ctx.subscribe((change) => events.push({ ...change }));
  const a = ctx.getRoot().addChild('a');
  const b = a.addChild('b', 1);
  b.setValue(2);
  assert.deepEqual(
    events.map(({ action, path }) => ({ action, path })),
    [
      { action: 'add', path: 'ctx.a' },
      { action: 'add', path: 'ctx.a.b' },
      { action: 'set', path: 'ctx.a.b' },
    ],
  );
  unsubscribe();
  b.setValue(3);
  assert.equal(events.length, 3);
  assert.equal(b.getValue(), 3);
});

test('listener exceptions do not interrupt add/set; outside callers cannot emit events', () => {
  const ctx = new Ctx2();
  const observed = [];
  const failure = new Error('observer');
  ctx.subscribe(() => {
    throw failure;
  });
  ctx.subscribe((change) => observed.push(change.action));
  ctx.subscribe(() => {
    throw 'second failure';
  });
  assert.throws(() => ctx.notify({ action: 'set', path: 'ctx' }), /internal/);
  assert.throws(() => ctx.notify(Symbol('fake'), { action: 'set', path: 'ctx' }), /internal/);
  assert.deepEqual(observed, []);
  const a = ctx.getRoot().addChild('a', 1);
  a.setValue(2);
  assert.deepEqual(observed, ['add', 'set']);
  assert.equal(a.getValue(), 2);
});

test('deletion notifies parent first, then children, and physically removes descendants first', () => {
  const { ctx, current, status, id, pictures } = tree();
  const seen = [];
  ctx.subscribe((change) => {
    if (change.action !== 'deleting') return;
    seen.push(change.path);
    // Node remains reachable during its own before-delete notification.
    const node = ctx.getNode(change.path);
    assert.ok(node);
    assert.equal(node.getPath(), change.path); // Still addressable during pre-delete notice.
  });
  assert.equal(current.delete(), true);
  assert.deepEqual(seen, [
    'ctx.ui.level.data.current',
    'ctx.ui.level.data.current.status',
    'ctx.ui.level.data.current.id',
    'ctx.ui.level.data.current.pictures',
  ]);
  assert.equal(ctx.getNode('ctx.ui.level.data.current'), null);
  assert.equal(current.getParent(), null);
  assert.equal(current.getChildren().length, 0); // descendants physically removed
  for (const deleted of [current, status, id, pictures]) {
    assert.throws(() => deleted.getPath(), /deleted/);
    assert.equal(deleted.delete(), false);
    assert.throws(() => deleted.setValue('invalid'), /deleted/);
    assert.throws(() => deleted.addChild('invalid'), /deleted/);
  }
});

test('subscriber failures cannot interrupt complete recursive deletion', () => {
  const { ctx, data, current } = tree();
  const paths = [];
  ctx.subscribe((change) => {
    if (change.action === 'deleting') throw new Error('subscriber failure');
  });
  ctx.subscribe((change) => {
    if (change.action === 'deleting') paths.push(change.path);
  });
  assert.equal(data.delete(), true);
  assert.equal(ctx.getNode('ctx.ui.level.data'), null);
  assert.equal(paths[0], 'ctx.ui.level.data');
  assert.ok(paths.includes('ctx.ui.level.data.current.status'));
  assert.ok(paths.includes('ctx.ui.level.data.list.rows[1].name'));
  assert.equal(current.delete(), false);
});

test('root deletion returns false; unrelated tree and deleted starting nodes rejected', () => {
  const { ctx, current } = tree();
  assert.equal(ctx.getRoot().delete(), false);
  assert.equal(ctx.getNode('ctx'), ctx.getRoot());
  const alien = new Ctx2().getRoot().addChild('current');
  assert.equal(ctx.getNode('status', alien), null);
  assert.equal(ctx.getNode('status', current), current.getChild('status'));
  current.delete();
  assert.equal(ctx.getNode('status', current), null);
});

test('legacy CTX parity: real Entry-shaped values, declared Types and supported paths', () => {
  const old = legacyFixture();
  const { ctx } = tree();
  const paths = [
    'ctx.ui.level.data.current.status',
    'ctx.ui.level.data.current.id',
    'ctx.ui.level.data.current.pictures',
    'ctx.ui.level.data.list.rows[0].name',
    'ctx.ui.level.data.list.rows[1].name',
  ];
  for (const path of paths) {
    const oldNode = old.describe(path);
    const newNode = ctx.getNode(path);
    assert.ok(oldNode && newNode, path);
    assert.deepEqual(newNode.getValue(), old.get(path), path);
    assert.equal(newNode.getType(), oldNode.type, `Type ${path}`);
    assert.equal(newNode.getJSType(), oldNode.javascriptType, `JS Type ${path}`);
    // Explicit registration parity only: implicit structural Kind is a later stage.
    if (path.includes('current.')) assert.equal(newNode.getKind(), oldNode.kind, path);
  }
  assert.equal(ctx.getNode('ctx.ui.level.data.current.missing'), null);
  assert.equal(old.describe('ctx.ui.level.data.current.missing'), null);
});

test('legacy CTX parity: core set/add/delete values and paths', () => {
  const old = legacyFixture();
  const { ctx, current } = tree();
  const path = 'ctx.ui.level.data.current.status';
  old.set(path, 'Inactive');
  ctx.getNode(path).setValue('Inactive');
  assert.equal(ctx.getNode(path).getValue(), old.get(path));
  old.add('ctx.ui.level.data.current', 'newField', 42);
  current.addChild('newField', 42);
  assert.equal(
    ctx.getNode('ctx.ui.level.data.current.newField').getValue(),
    old.get('ctx.ui.level.data.current.newField'),
  );
  old.delete('ctx.ui.level.data.current.newField');
  assert.equal(ctx.getNode('ctx.ui.level.data.current.newField').delete(), true);
  assert.equal(old.describe('ctx.ui.level.data.current.newField'), null);
  assert.equal(ctx.getNode('ctx.ui.level.data.current.newField'), null);
});

test('root own value, subtree children and array values remain independent', () => {
  const initial = ['root value', 1];
  const ctx = new Ctx2(initial);
  const root = ctx.getRoot();
  assert.equal(root.getValue(), initial);
  assert.equal(root.getJSType(), 'array');
  assert.equal(root.getChildren().length, 0);
  const arrayValue = ['x', 'y'];
  const child = root.addChild('items', arrayValue);
  const grandchild = child.addChild(0, 'not an array element');
  assert.equal(child.getValue(), arrayValue);
  assert.equal(child.getJSType(), 'array');
  assert.equal(child.getChildren().length, 1);
  assert.equal(child.getChild(0), grandchild);
  assert.equal(child.getValue()[0], 'x');
  assert.equal(ctx.getNode('ctx.items[0]'), grandchild);
  root.setValue(null);
  assert.equal(root.getValue(), null);
  assert.equal(root.getChild('items'), child);
});

test('deletion removes only the target subtree, retaining sibling identity', () => {
  const { ctx, current, status, id, pictures } = tree();
  assert.equal(status.delete(), true);
  assert.equal(current.getChild('status'), null);
  assert.deepEqual(current.getChildren(), [id, pictures]);
  assert.equal(ctx.getNode('ctx.ui.level.data.current.id'), id);
  assert.equal(id.getType(), 'guid');
  assert.equal(id.getValue(), 'id-001');
  assert.equal(status.delete(), false);
});

test('notifications on delete allow inspection before removal and prohibit reentrant deletion', () => {
  const ctx = new Ctx2();
  const parent = ctx.getRoot().addChild('parent');
  const child = parent.addChild('child', 1);
  const results = [];
  ctx.subscribe((change) => {
    if (change.action !== 'deleting') return;
    if (change.path === 'ctx.parent') {
      results.push(parent.delete());
      assert.throws(() => parent.setValue(5), /deleted/);
      assert.equal(ctx.getNode('ctx.parent.child'), child);
    } else if (change.path === 'ctx.parent.child') {
      results.push(child.delete());
    }
  });
  assert.equal(parent.delete(), true);
  assert.deepEqual(results, [false, false]);
  assert.equal(ctx.getNode('ctx.parent'), null);
});

test('getType fallback follows JS value changes, without changing semantic Type', () => {
  const ctx = new Ctx2();
  const inferred = ctx.getRoot().addChild('inferred', false);
  const named = ctx.getRoot().addChild('named', false, 'boolean');
  assert.equal(inferred.getType(), 'boolean');
  inferred.setValue(new Date('2026-01-01T00:00:00Z'));
  assert.equal(inferred.getType(), 'object');
  inferred.setValue(null);
  assert.equal(inferred.getType(), 'null');
  named.setValue('yes');
  assert.equal(named.getType(), 'boolean');
  assert.equal(named.getJSType(), 'string');
});

test('constructor is module-owned; invalid manual node creation is rejected', () => {
  const ctx = new Ctx2();
  assert.throws(() => new Ctx2Node(ctx, null, null), /internal/);
  assert.throws(() => new Ctx2Node(Symbol('fake'), ctx, null, null), /internal/);
  const child = ctx.getRoot().addChild('valid');
  assert.equal(child.getParent(), ctx.getRoot());
  assert.equal(child.getPath(), 'ctx.valid');
});

test('key validation occurs at construction, including negative zero normalization', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  assert.equal(root.addChild('', 1).getName(), '');
  const zero = root.addChild(-0, 2);
  assert.equal(Object.is(zero.getName(), 0), true);
  assert.equal(ctx.getNode('ctx[0]'), zero);
  for (const bad of [
    null,
    undefined,
    -1,
    0.5,
    NaN,
    Infinity,
    -Infinity,
    2 ** 53,
    {},
    Symbol('bad'),
  ]) {
    assert.throws(() => root.addChild(bad), /Invalid child key/);
  }
  assert.deepEqual(root.getChildren(), [root.getChild(''), zero]);
});

test('node value initialization is silent and later explicit setValue emits one event', () => {
  const ctx = new Ctx2('root value');
  const changes = [];
  ctx.subscribe((change) => changes.push({ ...change }));
  const raw = [1, 2];
  const child = ctx.getRoot().addChild('array', raw, 'pictures', 'field');
  assert.equal(child.getValue(), raw);
  assert.equal(child.getType(), 'pictures');
  assert.deepEqual(
    changes.map(({ action, path }) => ({ action, path })),
    [{ action: 'add', path: 'ctx.array' }],
  );
  child.setValue(undefined);
  assert.equal(child.getValue(), undefined);
  assert.deepEqual(
    changes.map(({ action, path }) => ({ action, path })),
    [
      { action: 'add', path: 'ctx.array' },
      { action: 'set', path: 'ctx.array' },
    ],
  );
});

/** Actual CTX2 nodes at every published fixed-alias target, plus shadow names. */
function aliasTree() {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const company = root.addChild('company');
  const system = root.addChild('system');
  const runtime = root.addChild('runtime');
  const entities = runtime.addChild('entities');
  const customer = entities.addChild('Customer');
  customer.addChild('id', 7);
  const enums = runtime.addChild('enums');
  const status = enums.addChild('Status');
  status.addChild('Active', 1);
  const user = runtime.addChild('user');
  user.addChild('id', 'u-001');
  const ui = root.addChild('ui');
  const flow = root.addChild('flow');
  const name = root.addChild('name', 'root name');
  const nested = root.addChild('nested');
  const localEnums = nested.addChild('$enums');
  const localStatus = localEnums.addChild('Status', 'local status');
  nested.addChild('ctx', 'local ctx');
  nested.addChild('$', 'local dollar');
  const literalEnums = root.addChild('$enums');
  const literalStatus = literalEnums.addChild('Status', 'literal root status');
  const literalUser = root.addChild('$user');
  literalUser.addChild('id', 'literal user');
  status.addChild('$user', 'literal descendant');
  return {
    ctx,
    root,
    company,
    system,
    runtime,
    entities,
    enums,
    user,
    ui,
    flow,
    name,
    nested,
    localStatus,
    literalStatus,
    status,
  };
}

test('recursive getNode works on both Ctx2 and Ctx2Node; empty returns the starting node', () => {
  const { ctx, root, nested, status } = aliasTree();
  const a = nested.addChild('Address');
  const city = a.addChild('City', 'Athens');
  assert.equal(ctx.getNode(''), root);
  assert.equal(ctx.getNode('', a), a);
  assert.equal(root.getNode(''), root);
  assert.equal(a.getNode(''), a);
  assert.equal(nested.getNode('Address.City'), city);
  assert.equal(nested.getNode('.Address.City'), city);
  assert.equal(nested.getNode('Address').getNode('.City'), city);
  assert.equal(ctx.getNode('Address.City', nested), city);
  assert.equal(ctx.getNode('.Address.City', nested), city);
  assert.equal(city.getNode('ctx.runtime.enums.Status'), status);
  assert.equal(city.getNode('$.runtime.enums.Status'), status);
});

test('all published fixed aliases resolve to the same existing nodes', () => {
  const { ctx, root, nested } = aliasTree();
  for (const { name, path } of ctx.getAliases()) {
    // `$name` is an advertised example of the generic root-member shorthand.
    const expected = ctx.getNode(path);
    assert.ok(expected, `fixture has ${path}`);
    assert.strictEqual(ctx.resolveAlias(name), expected, `resolveAlias ${name}`);
    assert.strictEqual(ctx.getNode(name), expected, `ctx.getNode ${name}`);
    assert.strictEqual(nested.getNode(name), expected, `node.getNode ${name}`);
    assert.strictEqual(ctx.getNode(name, nested), expected, `absolute ${name} ignores start`);
  }
  assert.strictEqual(
    ctx.getNode('$enums.Status.Active'),
    root.getNode('ctx.runtime.enums.Status.Active'),
  );
  assert.strictEqual(
    nested.getNode('$entities.Customer.id'),
    root.getNode('ctx.runtime.entities.Customer.id'),
  );
  assert.strictEqual(nested.getNode('$user.id'), root.getNode('ctx.runtime.user.id'));
});

test('a leading dot disables aliases; every recursive dot segment is a literal child', () => {
  const { ctx, root, nested, status, localStatus, literalStatus } = aliasTree();
  assert.strictEqual(nested.getNode('$enums.Status'), status);
  assert.strictEqual(nested.getNode('.$enums.Status'), localStatus);
  assert.strictEqual(ctx.getNode('.$enums.Status', nested), localStatus);
  assert.strictEqual(nested.getNode('.ctx'), nested.getChild('ctx'));
  assert.strictEqual(nested.getNode('.$'), nested.getChild('$'));
  assert.strictEqual(nested.getNode('ctx'), root);
  assert.strictEqual(nested.getNode('$'), root);
  assert.strictEqual(root.getNode('ctx.$enums.Status'), literalStatus);
  assert.strictEqual(root.getNode('ctx["$enums"].Status'), literalStatus);
  assert.strictEqual(root.getNode('ctx.$user.id'), root.getChild('$user').getChild('id'));
  assert.strictEqual(root.getNode('ctx.runtime.enums.Status.$user'), status.getChild('$user'));
  assert.strictEqual(
    root.getNode('ctx.runtime.enums.Status.$user'),
    root.getNode('$enums.Status.$user'),
  );
  assert.strictEqual(nested.getNode('["$enums"].Status'), localStatus);
  assert.strictEqual(nested.getNode('.["$enums"].Status'), localStatus);
});

test('generic $name shorthand resolves root members dynamically, not $-named literals', () => {
  const { ctx, root, nested } = aliasTree();
  const custom = root.addChild('custom');
  const member = custom.addChild('value', 42);
  const literal = root.addChild('$custom');
  literal.addChild('value', 99);
  assert.strictEqual(nested.getNode('$custom.value'), member);
  assert.strictEqual(ctx.getNode('$custom.value'), member);
  assert.strictEqual(ctx.resolveAlias('$custom'), custom);
  assert.strictEqual(root.getNode('ctx.$custom.value'), literal.getChild('value'));
  assert.strictEqual(root.getNode('["$custom"].value'), literal.getChild('value'));
  assert.strictEqual(root.getNode('ctx.custom.value'), member);
  assert.equal(ctx.resolveAlias('$notThere'), null);
  assert.equal(nested.getNode('$notThere.value'), null);
  assert.equal(ctx.resolveAlias('notAnAlias'), null);
});

test('alias discovery exposes immutable definitions for evaluator and CLI help', () => {
  const { ctx } = aliasTree();
  const aliases = ctx.getAliases();
  assert.strictEqual(ctx.getAliases(), aliases);
  assert.ok(Object.isFrozen(aliases));
  assert.ok(aliases.every((alias) => Object.isFrozen(alias)));
  assert.deepEqual(
    aliases.find((alias) => alias.name === 'ctx'),
    { name: 'ctx', path: 'ctx' },
  );
  assert.deepEqual(
    aliases.find((alias) => alias.name === '$'),
    { name: '$', path: 'ctx' },
  );
  for (const name of [
    '$company',
    '$system',
    '$runtime',
    '$entities',
    '$enums',
    '$user',
    '$ui',
    '$flow',
    '$name',
  ]) {
    assert.ok(
      aliases.find((alias) => alias.name === name),
      name,
    );
  }
  assert.deepEqual(
    aliases.find((alias) => alias.name === '$enums'),
    { name: '$enums', path: 'ctx.runtime.enums' },
  );
  assert.deepEqual(
    aliases.find((alias) => alias.name === '$entities'),
    { name: '$entities', path: 'ctx.runtime.entities' },
  );
  assert.deepEqual(
    aliases.find((alias) => alias.name === '$user'),
    { name: '$user', path: 'ctx.runtime.user' },
  );
  assert.throws(() => {
    aliases[0].path = 'forged';
  }, TypeError);
  assert.throws(() => {
    aliases.push({ name: '$forged', path: 'ctx' });
  }, TypeError);
  assert.deepEqual(ctx.getAliases(), aliases);
});

test('dot recursion retains numeric, quoted and escaped path segments', () => {
  const { ctx, root, nested } = aliasTree();
  const list = nested.addChild('list');
  const item = list.addChild(0);
  const nestedName = item.addChild('name.with.dot', 'value');
  const spaced = item.addChild('space name', 2);
  const escaped = item.addChild('a\n\t\\"é', 3);
  assert.strictEqual(nested.getNode('list[0]["name.with.dot"]'), nestedName);
  assert.strictEqual(ctx.getNode('ctx.nested.list[0]["space name"]'), spaced);
  assert.strictEqual(nested.getNode('.list[0]["name.with.dot"]'), nestedName);
  assert.strictEqual(item.getNode('["name.with.dot"]'), nestedName);
  assert.strictEqual(ctx.getNode('ctx.nested.list[0]["a\\n\\t\\\\\\"é"]'), escaped);
  assert.strictEqual(ctx.getNode(escaped.getPath()), escaped);
  assert.strictEqual(root.getNode('ctx.nested.list[0]'), item);
});

test('invalid paths and foreign starts stay rejected under public recursion', () => {
  const { ctx, nested, root } = aliasTree();
  for (const invalid of [
    ' ',
    '.',
    '..ctx',
    '.ctx.',
    'ctx.',
    '$.',
    'ctx..ui',
    'ctx.runtime.',
    'ctx.[0]',
    'nested..ctx',
    'nested[',
    'nested[1.5]',
    'nested[-1]',
    'ctx["bad\\x"]',
    'ctx["unterminated]',
    'ctx.runtime]junk',
  ]) {
    assert.strictEqual(ctx.getNode(invalid), null, invalid);
    assert.strictEqual(nested.getNode(invalid), null, invalid);
  }
  const foreign = new Ctx2().getRoot().addChild('external');
  assert.equal(ctx.getNode('.ctx', foreign), null);
  assert.equal(ctx.getNode('', foreign), null);
  assert.strictEqual(ctx.getNode('ctx.runtime', foreign), root.getChild('runtime'));
  assert.strictEqual(
    ctx.getNode('$enums.Status', foreign),
    root.getNode('ctx.runtime.enums.Status'),
  );
  const removed = nested.addChild('removed');
  assert.equal(removed.delete(), true);
  assert.equal(removed.getNode(''), null);
  assert.equal(removed.getNode('ctx'), null);
  assert.equal(ctx.getNode('.ctx', removed), null);
});

test('alias resolution follows node deletion and recreation without cached targets', () => {
  const { ctx, runtime, enums } = aliasTree();
  const oldStatus = enums.getChild('Status');
  assert.strictEqual(ctx.getNode('$enums.Status'), oldStatus);
  const seen = [];
  ctx.subscribe((change) => {
    if (change.action === 'deleting' && change.path === 'ctx.runtime.enums') {
      seen.push(ctx.getNode(change.path));
      seen.push(ctx.getNode('$enums'));
      seen.push(ctx.getNode('$enums.Status'));
    }
  });
  assert.equal(enums.delete(), true);
  assert.deepEqual(seen, [enums, enums, oldStatus]);
  assert.equal(ctx.getNode('$enums'), null);
  assert.equal(ctx.getNode('$enums.Status'), null);
  assert.equal(oldStatus.getNode(''), null);
  const recreated = runtime.addChild('enums');
  const newStatus = recreated.addChild('Status', 3);
  assert.notStrictEqual(newStatus, oldStatus);
  assert.strictEqual(ctx.getNode('$enums'), recreated);
  assert.strictEqual(ctx.getNode('$enums.Status'), newStatus);
});

test('legacy CTX parity for historical modern-root aliases and literal $ members', () => {
  const { ctx, root } = aliasTree();
  const legacyRoot = {
    runtime: {
      entities: { Customer: { id: 7 } },
      enums: { Status: { Active: 1 } },
      user: { id: 'u-001' },
    },
    $user: { id: 'literal user' },
  };
  const legacy = new ContextTreeRuntime(legacyRoot);
  for (const path of [
    '$entities.Customer.id',
    '$enums.Status.Active',
    '$user.id',
    'ctx.$user.id',
    'ctx.runtime.entities.Customer.id',
    'ctx.runtime.enums.Status.Active',
    'ctx.runtime.user.id',
  ]) {
    const node = ctx.getNode(path);
    assert.ok(node, path);
    assert.deepEqual(node.getValue(), legacy.get(path), path);
    assert.equal(node.getPath(), legacy.canonicalPath(path), path);
  }
  assert.strictEqual(root.getNode('ctx.$user.id'), root.getChild('$user').getChild('id'));
});

test('setValue Object.is no-ops preserve identity and suppress notifications', () => {
  const ctx = new Ctx2();
  const parent = ctx.getRoot().addChild('parent', undefined, 'record', 'parent');
  const field = parent.addChild('field', undefined, 'enum.Status', 'field');
  const child = field.addChild('inner', 42);
  const events = [];
  ctx.subscribe((change) => events.push(change));
  for (const value of [undefined, null, NaN, -0, +0, 'A', 1]) {
    field.setValue(value);
    const afterFirst = events.length;
    field.setValue(value);
    assert.equal(events.length, afterFirst, `Object.is no-op ${String(value)}`);
  }
  const ref = { a: 1 };
  field.setValue(ref);
  const afterObject = events.length;
  field.setValue(ref);
  assert.equal(events.length, afterObject);
  field.setValue({ a: 1 }); // A different object reference is a change.
  assert.equal(events.length, afterObject + 1);
  assert.deepEqual(
    events.filter((e) => e.path === field.getPath()).map((e) => e.action),
    Array(events.length).fill('set'),
  );
  assert.strictEqual(parent.getChild('field'), field);
  assert.strictEqual(field.getChild('inner'), child);
  assert.equal(field.getType(), 'enum.Status');
  assert.equal(field.getKind(), 'field');
  const originalCount = events.length;
  parent.addChild('new', undefined);
  assert.equal(events.length, originalCount + 1); // Creating undefined is not a no-op.
  assert.equal(events.at(-1).action, 'add');
});

test('pre-delete subtree may be inspected but cannot be externally mutated', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const parent = root.addChild('parent');
  const child = parent.addChild('child', 10);
  const grandchild = child.addChild('grandchild', 20);
  const sibling = root.addChild('sibling', 30);
  const events = [];
  ctx.subscribe((change) => {
    events.push(`${change.action}:${change.path}`);
    if (change.action === 'deleting' && change.path === 'ctx.parent') {
      assert.equal(child.getValue(), 10);
      assert.equal(grandchild.getValue(), 20);
      assert.strictEqual(grandchild.getNode('ctx.parent.child'), child);
      assert.throws(() => child.setValue(11), /delet/);
      assert.throws(() => grandchild.setValue(21), /delet/);
      assert.throws(() => child.addChild('late', 99), /delet/);
      assert.equal(child.delete(), false);
      assert.equal(grandchild.delete(), false);
    }
    if (change.action === 'deleting' && change.path === 'ctx.parent.child') {
      assert.throws(() => grandchild.setValue(23), /delet/);
      assert.equal(grandchild.delete(), false);
    }
  });
  assert.equal(parent.delete(), true);
  assert.deepEqual(events, [
    'deleting:ctx.parent',
    'deleting:ctx.parent.child',
    'deleting:ctx.parent.child.grandchild',
    'deleted:ctx.parent.child.grandchild',
    'deleted:ctx.parent.child',
    'deleted:ctx.parent',
  ]);
  assert.strictEqual(root.getChild('sibling'), sibling);
  assert.equal(sibling.getValue(), 30);
  assert.equal(root.getChild('parent'), null);
});

// ---------------------------------------------------------------------------
// Step 07: permanent node/path/type subscription contracts.
// ---------------------------------------------------------------------------

test('node subscriptions propagate changes upward to all ancestors once', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const parent = root.addChild('parent');
  const data = parent.addChild('data');
  const value = data.addChild('value', 1);
  const calls = [];
  root.subscribe('change', (event) => calls.push(['root', event.action, event.path]));
  parent.subscribe('change', (event) => calls.push(['parent', event.action, event.path]));
  data.subscribe('change', (event) => calls.push(['data', event.action, event.path]));
  value.subscribe('change', (event) => calls.push(['value', event.action, event.path]));

  value.setValue(2);
  assert.deepEqual(calls, [
    ['value', 'set', 'ctx.parent.data.value'],
    ['data', 'set', 'ctx.parent.data.value'],
    ['parent', 'set', 'ctx.parent.data.value'],
    ['root', 'set', 'ctx.parent.data.value'],
  ]);
  calls.length = 0;
  data.setValue(7);
  assert.deepEqual(
    calls.map(([owner]) => owner),
    ['data', 'parent', 'root'],
  );
  calls.length = 0;
  value.setValue(2); // Object.is no-op: no propagation whatsoever.
  assert.deepEqual(calls, []);
});

test('subscription event types distinguish value changes, adds and deletions', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const calls = [];
  for (const type of ['change', 'add', 'deleting']) {
    root.subscribe(type, (event) => calls.push(`${type}:${event.action}:${event.path}`));
  }
  const a = root.addChild('a', 1);
  a.setValue(2);
  a.delete();
  assert.deepEqual(calls, ['add:add:ctx.a', 'change:set:ctx.a', 'deleting:deleting:ctx.a']);
});

test('path observers work before creation and survive deletion and recreation', () => {
  const ctx = new Ctx2();
  const events = [];
  ctx.subscribe('ctx.area.value', 'change', (event) => events.push(event.path));
  ctx.subscribe('ctx.area.value', 'deleting', (event) => events.push(`deleted:${event.path}`));
  const root = ctx.getRoot();
  const area = root.addChild('area');
  const value = area.addChild('value', 1);
  value.setValue(2);
  value.delete();
  const replacement = area.addChild('value', 9);
  replacement.setValue(10);
  assert.deepEqual(events, ['ctx.area.value', 'deleted:ctx.area.value', 'ctx.area.value']);
});

test('ancestor path observers see descendant events, not prefix siblings', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const a = root.addChild('a');
  const ab = root.addChild('ab');
  const child = a.addChild('child');
  const unrelated = ab.addChild('child');
  const seen = [];
  ctx.subscribe('ctx.a', 'change', (event) => seen.push(event.path));
  unrelated.setValue(10);
  child.setValue(20);
  a.setValue(30);
  assert.deepEqual(seen, ['ctx.a.child', 'ctx.a']);
});

test('absolute path subscriptions normalize aliases and quoted/indexed segments', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const runtime = root.addChild('runtime');
  const enums = runtime.addChild('enums');
  const status = enums.addChild('Status');
  const special = root.addChild('key.with.dot');
  const indexed = root.addChild('items').addChild(0);
  const calls = [];
  const watcher = (event) => calls.push(event.path);
  ctx.subscribe('$enums.Status', 'change', watcher);
  ctx.subscribe('ctx.runtime.enums["Status"]', 'change', watcher);
  ctx.subscribe('ctx["key.with.dot"]', 'change', watcher);
  ctx.subscribe('$items[0]', 'change', watcher);
  status.setValue(1);
  special.setValue(2);
  indexed.setValue(3);
  assert.deepEqual(calls, ['ctx.runtime.enums.Status', 'ctx["key.with.dot"]', 'ctx.items[0]']);
});

test('unsubscribing removes only its registration and is idempotent', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const a = root.addChild('a');
  let count = 0;
  const listener = () => {
    count++;
  };
  const offA = a.subscribe('change', listener);
  const offB = a.subscribe('change', listener);
  a.setValue(1); // Once per unique callback, not twice per registration.
  assert.equal(count, 1);
  offA();
  offA();
  a.setValue(2);
  assert.equal(count, 2); // Second registration remains active.
  offB();
  offB();
  a.setValue(3);
  assert.equal(count, 2);
});

test('same callback at multiple ancestors and global receives one event', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const parent = root.addChild('parent');
  const child = parent.addChild('child');
  const observed = [];
  const listener = (event) => observed.push(event.path);
  root.subscribe('change', listener);
  parent.subscribe('change', listener);
  ctx.subscribe('ctx.parent.child', 'change', listener);
  const offGlobal = ctx.subscribe(listener);
  child.setValue(4);
  assert.deepEqual(observed, ['ctx.parent.child']);
  offGlobal();
  child.setValue(5);
  assert.deepEqual(observed, ['ctx.parent.child', 'ctx.parent.child']);
});

test('deletion notifies node and ancestors before detachment, retires node watchers', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const parent = root.addChild('parent');
  const child = parent.addChild('child');
  const grandchild = child.addChild('grandchild');
  const nodeEvents = [];
  const pathEvents = [];
  const off = parent.subscribe('deleting', (event) => {
    nodeEvents.push(event.path);
    assert.ok(ctx.getNode(event.path)); // Pre-delete inspection is retained.
  });
  ctx.subscribe('ctx.parent', 'deleting', (event) => pathEvents.push(event.path));
  assert.equal(parent.delete(), true);
  assert.deepEqual(nodeEvents, ['ctx.parent', 'ctx.parent.child', 'ctx.parent.child.grandchild']);
  assert.deepEqual(pathEvents, nodeEvents);
  off();
  off(); // Safe even after the instance registrations were retired.
  assert.equal(grandchild.getParent(), null);
  const replacement = root.addChild('parent');
  replacement.addChild('child').delete();
  assert.equal(nodeEvents.length, 3); // Old instance watcher is gone.
  assert.deepEqual(pathEvents.slice(3), ['ctx.parent.child']); // Path watcher survives.
});

test('registrations reject foreign nodes, deleted nodes and invalid paths/types', () => {
  const ctx = new Ctx2();
  const foreign = new Ctx2().getRoot().addChild('foreign');
  assert.throws(() => ctx.subscribe(foreign, 'change', () => {}), /not in this CTX2/);
  const child = ctx.getRoot().addChild('child');
  child.delete();
  assert.throws(() => ctx.subscribe(child, 'deleting', () => {}), /not in this CTX2/);
  assert.throws(() => child.subscribe('change', () => {}), /deleted/);
  for (const invalid of [
    'child',
    '.child',
    '#data',
    'ctx..child',
    'ctx.child.',
    'ctx[4.5]',
    'ctx["unterminated]',
    'ctx[99999999999999999]',
  ]) {
    assert.throws(
      () => ctx.subscribe(invalid, 'change', () => {}),
      /Subscription path|Invalid subscription path/,
    );
  }
  assert.throws(() => ctx.subscribe('ctx', 'unknown', () => {}), /subscription type/);
  assert.throws(() => ctx.subscribe('ctx', 'change', null), /listener required/);
});

test('callback failures are isolated, and unsubscribe during delivery takes effect', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const child = root.addChild('child');
  const calls = [];
  child.subscribe('change', () => {
    calls.push('failed');
    throw new Error('observer');
  });
  let off;
  child.subscribe('change', () => {
    calls.push('remover');
    off();
  });
  off = root.subscribe('change', () => calls.push('removed'));
  root.subscribe('change', () => calls.push('survivor'));
  child.setValue(1);
  assert.deepEqual(calls, ['failed', 'remover', 'survivor']);
  assert.equal(child.getValue(), 1);
});

test('subscriptions created during a dispatch begin with the next event', () => {
  const ctx = new Ctx2();
  const node = ctx.getRoot().addChild('value');
  let count = 0;
  let registered = false;
  node.subscribe('change', () => {
    if (!registered) {
      registered = true;
      node.subscribe('change', () => count++);
    }
  });
  node.setValue(1);
  assert.equal(count, 0);
  node.setValue(2);
  assert.equal(count, 1);
});

test('numeric and quoted-string child keys have distinct subscription paths', () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const numeric = root.addChild(0);
  const string = root.addChild('0');
  const events = [];
  ctx.subscribe('ctx[0]', 'change', (event) => events.push(`number:${event.path}`));
  ctx.subscribe('ctx["0"]', 'change', (event) => events.push(`string:${event.path}`));
  numeric.setValue('numeric');
  string.setValue('quoted');
  assert.deepEqual(events, ['number:ctx[0]', 'string:ctx["0"]']);
});

test('unborn path add observers receive creation and can unsubscribe independently', () => {
  const ctx = new Ctx2();
  const events = [];
  const off = ctx.subscribe('$.future', 'add', (event) => events.push(event.path));
  const first = ctx.getRoot().addChild('future');
  assert.deepEqual(events, ['ctx.future']);
  first.delete();
  ctx.getRoot().addChild('future');
  assert.deepEqual(events, ['ctx.future', 'ctx.future']);
  off();
  off();
  ctx.getRoot().getChild('future').delete();
  ctx.getRoot().addChild('future');
  assert.equal(events.length, 2);
});
