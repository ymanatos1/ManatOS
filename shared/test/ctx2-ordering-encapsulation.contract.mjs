import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { Ctx2Ordering } from '../dist/context2/ctx2-ordering.js';

const fixture = () => {
  const ctx = new Ctx2();
  const rows = ctx.getRoot().addChild('rows');
  rows.populate([], false, undefined, 'Id');
  return { ctx, rows };
};

// The ordering helper is an implementation detail, not a public context2 barrel export.
test('ordering helper derives both directions from one array without child slots', () => {
  const { rows } = fixture();
  const a = rows.addChild('A'),
    b = rows.addChild('B'),
    c = rows.addChild('C');
  const ordering = new Ctx2Ordering('Id');
  assert.equal(ordering.nameField, 'Id');
  ordering.append(a);
  ordering.append(b);
  ordering.append(c);
  assert.equal(ordering.getAt(1), b);
  assert.equal(ordering.ordinalOf(b), 1);
  assert.deepEqual(ordering.children(), [a, b, c]);
  ordering.remove(a);
  assert.equal(ordering.getAt(0), b);
  assert.equal(ordering.ordinalOf(b), 0);
  ordering.reorder([c, b]);
  assert.equal(ordering.ordinalOf(c), 0);
  assert.equal(ordering.ordinalOf(a), null);
});

test('named CTX2 nodes preserve identity and correct indexed route through reorder', () => {
  const { ctx, rows } = fixture();
  rows.populate(
    [
      { Id: 'A', n: 1 },
      { Id: 'B', n: 2 },
      { Id: 'C', n: 3 },
    ],
    false,
    undefined,
    'Id',
  );
  const [a, b, c] = rows.getChildren();
  const seen = [];
  ctx.subscribe('ctx.rows[0].n', 'change', (e) => seen.push(e.path), { includeDescendants: false });
  rows.populate([
    { Id: 'C', n: 3 },
    { Id: 'A', n: 1 },
  ]);
  assert.deepEqual(rows.getChildren(), [c, a, b]);
  assert.equal(rows.getChild(0), c);
  c.getChild('n').setValue(9);
  assert.deepEqual(seen, ['ctx.rows', 'ctx.rows.C.n']);
  assert.equal(ctx.getNode('ctx.rows[1].n'), a.getChild('n'));
});

test('nested named collections retain independently derived ordinal paths', () => {
  const { ctx, rows } = fixture();
  rows.populate([{ Id: 'A', other: [] }], false, undefined, 'Id');
  const nested = rows.getChild(0).getChild('other');
  nested.populate([{ Code: 'X' }, { Code: 'Y' }, { Code: 'Z' }], false, undefined, 'Code');
  nested.getChild('X').delete();
  assert.equal(ctx.getNode('ctx.rows[0].other[0]'), nested.getChild('Y'));
  nested.populate([{ Code: 'Z' }, { Code: 'Y' }]);
  assert.equal(ctx.getNode('ctx.rows[0].other[0]'), nested.getChild('Z'));
});

test('reentrant deletion and slot compaction preserve positional notifications', () => {
  const { ctx, rows } = fixture();
  const nodes = Array.from({ length: 40 }, (_, i) => rows.addChild(`R${i}`, i));
  const seen = [];
  ctx.subscribe('ctx.rows[0]', 'change', (e) =>
    seen.push([e.action, e.structure?.position, e.path]),
  );
  for (let i = 0; i < 25; i++) nodes[i].delete();
  assert.equal(rows.getChild(0), nodes[25]);
  assert.equal(seen.filter((x) => x[0] === 'deleted').length, 25);
  assert.equal(
    seen.filter((x) => x[0] === 'deleted').every((x) => x[1] === 0),
    true,
  );
  nodes[25].setValue(100);
  assert.equal(seen.at(-1)[2], nodes[25].getPath());
});

test('transition named collection to regular object removes positional indexing', () => {
  const { rows } = fixture();
  rows.addChild('A', 7);
  rows.addChild('B', 8);
  rows.populate({ hello: 3 }, true);
  assert.equal(rows.getChild(0), null);
  assert.equal(rows.getChild('hello').getValue(), 3);
  assert.equal(rows.getChildren().length, 1);
});

test('statistics follow named reorder, removal and completion without extra physical nodes', () => {
  const { ctx, rows } = fixture();
  rows.populate([{ Id: 'A' }, { Id: 'B' }, { Id: 'C' }], false, undefined, 'Id');
  const before = ctx.statistics();
  rows.populate([{ Id: 'C' }, { Id: 'A' }, { Id: 'B' }]);
  assert.equal(ctx.statistics().nodes, before.nodes);
  const b = rows.getChild('B');
  b.delete();
  assert.equal(ctx.statistics().nodes, before.nodes - 2);
  assert.deepEqual(
    rows.getChildren().map((n) => n.getName()),
    ['C', 'A'],
  );
});

test('ordinal lookup never scans the order vector, including after front and middle removal', () => {
  const { rows } = fixture();
  const nodes = Array.from({ length: 64 }, (_, i) => rows.addChild(`R${i}`));
  const ordering = new Ctx2Ordering('Id');
  for (const node of nodes) ordering.append(node);
  for (let i = 0; i < 35; i++) ordering.remove(nodes[i]);
  ordering.remove(nodes[40]); // middle: remaining slots shift
  const original = Array.prototype.indexOf;
  Array.prototype.indexOf = () => {
    throw new Error('linear ordinal scan');
  };
  try {
    assert.equal(ordering.ordinalOf(nodes[36]), 1);
    assert.equal(ordering.ordinalOf(nodes[41]), 5);
    assert.equal(ordering.ordinalOf(nodes[40]), null);
    assert.equal(ordering.getAt(5), nodes[41]);
  } finally {
    Array.prototype.indexOf = original;
  }
});

test('reverse index stays exact through append, arbitrary deletion, compaction and reorder', () => {
  const { rows } = fixture();
  const nodes = Array.from({ length: 100 }, (_, i) => rows.addChild(`N${i}`));
  const ordering = new Ctx2Ordering('Id');
  const model = [];
  for (const node of nodes) {
    ordering.append(node);
    model.push(node);
  }
  function compare() {
    assert.deepEqual(ordering.children(), model);
    assert.equal(ordering.first(), model[0]);
    model.forEach((node, i) => {
      assert.equal(ordering.getAt(i), node);
      assert.equal(ordering.ordinalOf(node), i);
    });
    assert.equal(ordering.getAt(model.length), undefined);
  }
  compare();
  for (let i = 0; i < 90; i++) {
    const index = i % 4 === 0 ? model.length - 1 : i % 3 === 0 ? Math.floor(model.length / 2) : 0;
    const [node] = model.splice(index, 1);
    ordering.remove(node);
    assert.equal(ordering.ordinalOf(node), null);
    compare();
  }
  ordering.reorder([...model].reverse());
  model.reverse();
  compare();
  assert.throws(() => ordering.append(model[0]), /already present/);
  assert.throws(() => ordering.reorder([model[0], model[0]]), /Duplicate/);
  compare();
});

test('pre-delete positional watchers and post-delete rebinding use map ordinals', () => {
  const { ctx, rows } = fixture();
  rows.populate(
    [
      { Id: 'A', v: 1 },
      { Id: 'B', v: 2 },
      { Id: 'C', v: 3 },
    ],
    false,
    undefined,
    'Id',
  );
  const a = rows.getChild('A'),
    b = rows.getChild('B');
  const snapshots = [];
  ctx.subscribe('ctx.rows[0]', 'change', (e) =>
    snapshots.push({
      action: e.action,
      path: e.path,
      operation: e.structure?.operation,
      position: e.structure?.position,
    }),
  );
  a.delete();
  b.getChild('v').setValue(7);
  assert.equal(rows.getChild(0), b);
  assert.ok(snapshots.some((e) => e.action === 'deleted' && e.position === 0));
  assert.ok(snapshots.some((e) => e.action === 'set' && e.path === 'ctx.rows.B.v'));
});
