import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2, Ctx2Node } from '../dist/context2/ctx2.js';
import { Ctx2Host } from '../dist/context2/ctx2-host.js';
const fixture = () => {
  const ctx = new Ctx2();
  const rows = ctx.getRoot().addChild('rows');
  return { ctx, rows };
};
const row = (Id, Name = String(Id)) => ({ Id, Name });
const names = (rows) => rows.getChildren().map((n) => n.getName());
test('named population reconciles stable instances and canonical paths in source order', () => {
  const { ctx, rows } = fixture();
  rows.populate([row('A'), row('B'), row('C')], false, undefined, 'Id');
  const [a, b, c] = rows.getChildren();
  const name = a.getChild('Name');
  let seen = 0;
  name.subscribe('change', () => seen++);
  rows.populate([row('C'), row('A', 'updated')]);
  assert.deepEqual(rows.getChildren(), [c, a, b]);
  assert.equal(rows.getChild(1), a);
  assert.equal(rows.getChild('A'), a);
  assert.equal(ctx.getNode('ctx.rows[1].Name'), name);
  assert.equal(name.getPath(), 'ctx.rows.A.Name');
  assert.equal(seen, 1);
});
test('quoted numeric names are distinct from positions and special names roundtrip', () => {
  const { ctx, rows } = fixture();
  rows.populate([row('A'), row(0), row('a.b[0]'), row('__proto__')], false, undefined, 'Id');
  assert.equal(rows.getChild(0).getName(), 'A');
  assert.equal(rows.getChild('0'), rows.getChild(1));
  for (const n of rows.getChildren()) assert.equal(ctx.getNode(n.getPath()), n);
  assert.equal(ctx.getNode('ctx.rows["0"]'), rows.getChild(1));
  assert.equal(rows.getChild(-1), null);
  assert.equal(rows.getChild(1.2), null);
});
test('ordinary sparse numeric keys remain keys, named sparse input compacts', () => {
  const { rows } = fixture();
  const sparse = [];
  sparse[2] = row('C');
  rows.populate(sparse);
  assert.equal(rows.getChild(0), null);
  assert.equal(rows.getChild(2).getName(), 2);
  rows.populate(sparse, true, undefined, 'Id');
  assert.equal(rows.getChild(0).getName(), 'C');
  assert.equal(rows.getChild(2), null);
});
for (const input of [
  [row('A'), row('A')],
  [row(1), row('1')],
  [{}],
  [row('')],
  [row(null)],
  [row(1.2)],
  [row({})],
  [null],
])
  test('invalid names reject complete population ' + JSON.stringify(input), () => {
    const { ctx, rows } = fixture();
    rows.populate([row('A')], false, undefined, 'Id');
    const old = rows.getValue(),
      a = rows.getChild(0),
      rev = ctx.getRevision();
    assert.throws(() => rows.populate(input));
    assert.equal(rows.getValue(), old);
    assert.equal(rows.getChild(0), a);
    assert.equal(ctx.getRevision(), rev);
  });
test('named mode independent of value; direct insertion/deletion and ordering', () => {
  const { rows } = fixture();
  rows.populate([row('A'), row('B')], false, undefined, 'Id');
  rows.setValue(9);
  assert.equal(rows.getChild(1).getName(), 'B');
  assert.throws(() => rows.addChild(2));
  const c = rows.addChild('C');
  rows.getChild('A').delete();
  assert.equal(rows.getChild(1), c);
  assert.deepEqual(names(rows), ['B', 'C']);
});
test('replace retains target, deletes old identities and can change configuration', () => {
  const { rows } = fixture();
  rows.populate([row('A')], false, undefined, 'Id');
  const a = rows.getChild(0);
  rows.populate([{ Code: 'X' }], true, undefined, 'Code');
  assert.equal(a.getParent(), null);
  assert.equal(rows.getChild(0).getName(), 'X');
  rows.populate({ foo: 1 }, true);
  assert.equal(rows.getChild(0), null);
  assert.equal(rows.getChild('foo').getValue(), 1);
});
test('reject incompatible merge without mutation; root and host facades forward field', () => {
  const { ctx, rows } = fixture();
  rows.populate([row('A')]);
  const rev = ctx.getRevision();
  assert.throws(() => rows.populate([row('B')], false, undefined, 'Id'));
  assert.equal(ctx.getRevision(), rev);
  const host = new Ctx2Host(ctx);
  host.populate(rows, [row('B')], true, undefined, 'Id');
  assert.equal(rows.getChild(0).getName(), 'B');
  const other = new Ctx2();
  other.populate([row('C')], false, undefined, 'Id');
  assert.equal(other.getRoot().getChild(0).getName(), 'C');
});
test('nested configured collection retains names and preflights nested validation', () => {
  const { ctx, rows } = fixture();
  rows.populate([{ Id: 'A', Accounts: [] }], false, undefined, 'Id');
  const a = rows.getChild(0);
  const accounts = a.getChild('Accounts');
  accounts.populate([{ Code: 'X' }, { Code: 'Y' }], false, undefined, 'Code');
  const x = accounts.getChild(0);
  rows.populate([{ Id: 'A', Accounts: [{ Code: 'Y' }, { Code: 'X' }] }]);
  assert.equal(accounts.getChild(1), x);
  const rev = ctx.getRevision();
  assert.throws(() => rows.populate([{ Id: 'A', Accounts: [{}] }]));
  assert.equal(ctx.getRevision(), rev);
});
test('setMembers resolves both addresses, rejects duplicate physical target atomically', () => {
  const { ctx, rows } = fixture();
  rows.populate([row('A'), row('B')], false, undefined, 'Id');
  const a = rows.getChild(0),
    old = a.getValue(),
    rev = ctx.getRevision();
  assert.throws(() =>
    ctx.setMembers(
      rows,
      new Map([
        [0, 2],
        ['A', 3],
      ]),
    ),
  );
  assert.equal(a.getValue(), old);
  assert.equal(ctx.getRevision(), rev);
  assert.equal(
    ctx.setMembers(
      rows,
      new Map([
        [0, 2],
        ['B', 3],
      ]),
    ),
    true,
  );
  assert.equal(a.getValue(), 2);
});

test('structural reconciliation stores only leaves and preserves empty containers and sparse arrays', () => {
  const { ctx, rows } = fixture();
  const sparse = new Array(4);
  sparse[1] = { flag: false };
  const input = {
    object: {},
    array: [],
    nested: [{ number: 0, missing: undefined, nil: null }, ['x', {}]],
    sparse,
  };
  rows.reconcile(input);
  assert.deepEqual(rows.snapshotValue(), input);
  assert.equal(rows.getValue(), undefined);
  assert.equal(rows.getType(), 'object');
  assert.equal(rows.getChild('object').getType(), 'object');
  assert.equal(rows.getChild('array').getType(), 'array');
  assert.equal(rows.getChild('sparse').getChildren().length, 1);
  assert.equal(rows.getChild('nested').getChild(0).getValue(), undefined);
  assert.equal(ctx.getNode('ctx.rows.nested[0].number').getValue(), 0);
  assert.equal(ctx.getNode('ctx.rows.nested[0].missing').getValue(), undefined);
  assert.equal(ctx.getNode('ctx.rows.nested[0].nil').getValue(), null);
  const copy = rows.snapshotValue();
  copy.nested[0].number = 9;
  input.nested[0].number = 10;
  assert.equal(ctx.getNode('ctx.rows.nested[0].number').getValue(), 0);
  ctx.getNode('ctx.rows.nested[0].number').setValue(12);
  assert.equal(rows.snapshotValue().nested[0].number, 12);
});

test('structural reconciliation preserves matching nodes and removes absent members on replacement', () => {
  const { ctx, rows } = fixture();
  rows.reconcile({ a: { x: 1, removed: true }, b: [] });
  const a = rows.getChild('a');
  const x = a.getChild('x');
  const b = rows.getChild('b');
  rows.reconcile({ a: { x: 2 }, b: {} });
  assert.equal(rows.getChild('a'), a);
  assert.equal(a.getChild('x'), x);
  assert.equal(a.getChild('removed'), null);
  assert.equal(rows.getChild('b'), b);
  assert.equal(b.getType(), 'object');
  assert.deepEqual(rows.snapshotValue(), { a: { x: 2 }, b: {} });
  const revision = ctx.getRevision();
  rows.reconcile({ a: { x: 2 }, b: {} });
  assert.equal(ctx.getRevision(), revision);
  rows.reconcile(null);
  assert.equal(rows.getChildren().length, 0);
  assert.equal(rows.snapshotValue(), null);
  rows.reconcile([{}, []]);
  assert.deepEqual(rows.snapshotValue(), [{}, []]);
  rows.reconcile(undefined);
  assert.equal(rows.snapshotValue(), undefined);
  assert.equal(rows.getChildren().length, 0);
});

test('structural empty-container shape transitions are observable and direct value writes remain independent', () => {
  const { ctx, rows } = fixture();
  const typed = rows.addChild('typed', undefined, 'picture', 'field');
  const events = [];
  const off = typed.subscribe('change', (event) => events.push(event));
  typed.reconcile({});
  typed.reconcile([]);
  assert.equal(events.length, 2);
  assert.equal(typed.getValue(), undefined);
  assert.equal(typed.getType(), 'picture');
  assert.equal(typed.getJSType(), 'undefined');
  assert.deepEqual(typed.snapshotValue(), []);
  typed.reconcile({ id: 'P' });
  const id = typed.getChild('id');
  typed.setValue(undefined);
  assert.equal(typed.getChild('id'), id);
  assert.equal(typed.snapshotValue(), undefined);
  typed.reconcile({});
  assert.deepEqual(typed.snapshotValue(), {});
  typed.resetChildren(undefined);
  assert.equal(typed.snapshotValue(), undefined);
  const legacy = { name: 'legacy' };
  typed.populate(legacy);
  assert.equal(typed.getValue(), legacy);
  assert.equal(typed.getChild('name').getValue(), 'legacy');
  off();
  assert.ok(ctx.getRevision() > 0);
});

test('structural named reconciliation uses live ordered children, including nested empty arrays', () => {
  const { ctx, rows } = fixture();
  rows.reconcile(
    [
      { Id: 'A', Items: [], Meta: {} },
      { Id: 'B', Items: [1] },
    ],
    'Id',
  );
  const a = rows.getChild('A');
  const items = a.getChild('Items');
  rows.reconcile(
    [
      { Id: 'B', Items: [] },
      { Id: 'A', Items: [{ x: 1 }], Meta: {} },
    ],
    'Id',
  );
  assert.equal(rows.getChild(1), a);
  assert.equal(a.getChild('Items'), items);
  assert.deepEqual(rows.snapshotValue(), [
    { Id: 'B', Items: [] },
    { Id: 'A', Items: [{ x: 1 }], Meta: {} },
  ]);
  rows.getChild('B').delete();
  assert.deepEqual(rows.snapshotValue(), [{ Id: 'A', Items: [{ x: 1 }], Meta: {} }]);
  const rev = ctx.getRevision();
  assert.throws(() => rows.reconcile([{ Id: 'A' }, { Id: 'A' }], 'Id'), /duplicate/i);
  assert.equal(ctx.getRevision(), rev);
  rows.reconcile([], 'Id');
  assert.equal(rows.getValue(), undefined);
  assert.deepEqual(rows.snapshotValue(), []);
});

test('structural validation rejects cycles, throwing getters and opaque objects before writes', () => {
  const { ctx, rows } = fixture();
  rows.reconcile({ a: 1 });
  const cycle = {};
  cycle.self = cycle;
  const rev = ctx.getRevision();
  for (const input of [
    { a: 2, bad: cycle },
    { a: 2, bad: new Map() },
    {
      a: 2,
      get bad() {
        throw new Error('getter failed');
      },
    },
  ]) {
    assert.throws(() => rows.reconcile(input));
    assert.throws(() => Ctx2Node.validateReconciliation(input));
    assert.equal(ctx.getRevision(), rev);
    assert.deepEqual(rows.snapshotValue(), { a: 1 });
  }
});

test('structural shape replacement retains the old valid snapshot during deletion notifications', () => {
  const { rows } = fixture();
  rows.reconcile({ old: { id: 'old' } });
  const snapshots = [];
  rows.getChild('old').subscribe('deleting', () => snapshots.push(rows.snapshotValue()), {
    includeDescendants: false,
  });
  rows.reconcile([{ id: 'new' }]);
  assert.deepEqual(snapshots, [{ old: { id: 'old' } }]);
  assert.deepEqual(rows.snapshotValue(), [{ id: 'new' }]);
});

test('causally suppressed structural shape changes do not leave incompatible children', () => {
  const { ctx, rows } = fixture();
  rows.reconcile({ old: 1 });
  const revision = ctx.getRevision();
  ctx.withOriginPath(rows.getPath(), () => rows.reconcile([2]));
  assert.equal(ctx.getRevision(), revision);
  assert.deepEqual(rows.snapshotValue(), { old: 1 });
  assert.equal(rows.getChild(0), null);
});

test('structural array child keys are validated before mutation without affecting named or ordinary nodes', () => {
  const { ctx, rows } = fixture();
  rows.reconcile([1]);
  const first = rows.getChild(0);
  const revision = ctx.getRevision();
  const events = [];
  rows.subscribe('change', (event) => events.push(event));
  for (const key of ['bad', '1', '', -1, 1.5, NaN, Infinity, 0xffffffff]) {
    assert.throws(() => rows.addChild(key, 2), /Invalid structural CTX2 array child/);
    assert.equal(ctx.getRevision(), revision);
    assert.deepEqual(rows.getChildren(), [first]);
    assert.deepEqual(rows.snapshotValue(), [1]);
  }
  assert.deepEqual(events, []);
  rows.addChild(2, 3);
  const expected = [1];
  expected[2] = 3;
  assert.deepEqual(rows.snapshotValue(), expected);
  rows.getChild(2).delete();
  assert.deepEqual(rows.snapshotValue(), [1]);

  const named = ctx
    .getRoot()
    .addChild('named')
    .reconcile([{ Id: 'A' }], 'Id');
  named.addChild('B').reconcile({ Id: 'B' });
  assert.deepEqual(named.snapshotValue(), [{ Id: 'A' }, { Id: 'B' }]);
  assert.throws(() => named.addChild(2), /nonempty string names/);
  const ordinary = ctx.getRoot().addChild('ordinary', []);
  ordinary.addChild('label', 'ordinary');
  assert.equal(ordinary.getChild('label').getValue(), 'ordinary');
});

test('structural objects cannot introduce ambiguous numeric keys in their snapshot', () => {
  const { ctx, rows } = fixture();
  rows.reconcile({ 0: 'string' });
  const revision = ctx.getRevision();
  assert.throws(() => rows.addChild(0, 'numeric'), /Invalid structural CTX2 object child/);
  assert.equal(ctx.getRevision(), revision);
  assert.deepEqual(rows.snapshotValue(), { 0: 'string' });
  assert.equal(rows.getChildren().length, 1);
});

test('structural shape transitions never publish incompatible keys inserted by deletion observers', () => {
  const { rows } = fixture();
  rows.reconcile({ old: 1 });
  rows.getChild('old').subscribe('deleting', () => rows.addChild('late', 2));
  assert.throws(() => rows.reconcile([3]), /Invalid structural CTX2 array child/);
  assert.equal(rows.getStructuralShape(), 'object');
  assert.deepEqual(rows.snapshotValue(), { late: 2 });
  rows.reconcile([3]);
  assert.deepEqual(rows.snapshotValue(), [3]);
  rows.getChild(0).subscribe('deleting', () => rows.addChild(1, 4));
  assert.throws(() => rows.reconcile({ next: 5 }), /Invalid structural CTX2 object child/);
  assert.equal(rows.getType(), 'array');
  const expected = [];
  expected[1] = 4;
  assert.deepEqual(rows.snapshotValue(), expected);
  rows.reconcile({ next: 5 });
  assert.deepEqual(rows.snapshotValue(), { next: 5 });
});
