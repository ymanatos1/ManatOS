import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';

function fixture(n) {
  const ctx = new Ctx2(),
    rows = ctx.getRoot().addChild('rows');
  rows.populate([], false, undefined, 'Id');
  const nodes = Array.from({ length: n }, (_, i) => rows.addChild(`R${i}`, i));
  return { ctx, rows, nodes };
}
function verify(ctx, rows, nodes) {
  assert.deepEqual(rows.getChildren(), nodes);
  for (const [i, node] of nodes.entries()) {
    assert.equal(rows.getChild(i), node);
    assert.equal(rows.getChild(node.getName()), node);
    assert.equal(ctx.getNode(`ctx.rows[${i}]`), node);
    assert.equal(ctx.getNode(node.getPath()), node);
  }
  assert.equal(rows.getChild(nodes.length), null);
}

test('front removal, compaction, append and middle removal preserve all routes', () => {
  const { ctx, rows, nodes } = fixture(12);
  for (let i = 0; i < 3; i++) nodes[i].delete();
  verify(ctx, rows, nodes.slice(3));
  const extra = rows.addChild('extra');
  nodes[7].delete();
  verify(ctx, rows, [...nodes.slice(3, 7), ...nodes.slice(8), extra]);
  for (let i = 3; i < 7; i++) nodes[i].delete();
  verify(ctx, rows, [...nodes.slice(8), extra]);
  const next = rows.addChild('next');
  verify(ctx, rows, [...nodes.slice(8), extra, next]);
});

test('named population reorders the live suffix, not the consumed prefix', () => {
  const { ctx, rows, nodes } = fixture(10);
  nodes[0].delete();
  nodes[1].delete();
  rows.populate([{ Id: 'R9' }, { Id: 'R4' }]);
  verify(ctx, rows, [nodes[9], nodes[4], nodes[2], nodes[3], ...nodes.slice(5, 9)]);
  rows.getChild(0).delete();
  verify(ctx, rows, [nodes[4], nodes[2], nodes[3], ...nodes.slice(5, 9)]);
});

test('positional events use logical ordinals before and after compaction', () => {
  const { ctx, nodes } = fixture(8);
  const events = [];
  ctx.subscribe('ctx.rows[0]', 'change', (e) => events.push(e), { includeDescendants: false });
  for (let i = 0; i < 7; i++) {
    nodes[i].delete();
    const e = events.at(-1);
    assert.equal(e.action, 'deleted');
    assert.equal(e.path, `ctx.rows.R${i}`);
    assert.equal(e.structure.position, 0);
    assert.equal(
      e.structure.bindings.find((b) => b.path === 'ctx.rows[0]').currentPath,
      `ctx.rows.R${i + 1}`,
    );
    nodes[i + 1].setValue(100 + i);
    assert.equal(events.at(-1).path, `ctx.rows.R${i + 1}`);
  }
  assert.equal(events.length, 14);
});

test('reentrant sibling deletion maintains the deleting node slot and captured route', () => {
  const { ctx, rows, nodes } = fixture(10);
  nodes[0].delete();
  nodes[1].delete();
  const events = [];
  ctx.subscribe((e) => {
    if (e.action === 'deleted') events.push([e.path, e.structure?.position]);
  });
  nodes[5].subscribe('deleting', () => {
    nodes[2].delete();
    nodes[3].delete();
    nodes[4].delete();
  });
  assert.equal(nodes[5].delete(), true);
  assert.deepEqual(events, [
    ['ctx.rows.R2', 0],
    ['ctx.rows.R3', 0],
    ['ctx.rows.R4', 0],
    ['ctx.rows.R5', 0],
  ]);
  verify(ctx, rows, nodes.slice(6));
});

test('reset removes requested child first, then live order, and permits reuse', () => {
  const { ctx, rows, nodes } = fixture(12);
  nodes[0].delete();
  nodes[1].delete();
  const names = [];
  rows.subscribe('deleted', (e) => names.push(e.path));
  assert.equal(rows.resetChildren(null, 'R8'), true);
  assert.deepEqual(names, [
    'ctx.rows.R8',
    ...nodes
      .slice(2)
      .filter((n) => n !== nodes[8])
      .map((n) => `ctx.rows.${n.getName()}`),
  ]);
  verify(ctx, rows, []);
  const a = rows.addChild('new');
  verify(ctx, rows, [a]);
  rows.populate({ x: 1 }, true);
  assert.equal(rows.getChild(0), null);
  assert.equal(rows.getChild('x').getValue(), 1);
});

test('large teardown visits each child exactly once in order and releases identities', () => {
  const { ctx, rows, nodes } = fixture(8192);
  let deleting = 0,
    deleted = 0;
  const failures = [];
  rows.subscribe('deleting', (e) => {
    if (e.path === 'ctx.rows') return;
    try {
      assert.equal(e.path, `ctx.rows.R${deleting}`);
      assert.equal(rows.getChild(0), nodes[deleting]);
    } catch (error) {
      failures.push(error);
    }
    deleting++;
  });
  rows.subscribe('deleted', (e) => {
    if (e.path === 'ctx.rows') return;
    try {
      assert.equal(e.path, `ctx.rows.R${deleted}`);
      assert.equal(e.structure.position, 0);
      assert.equal(nodes[deleted].getParent(), null);
    } catch (error) {
      failures.push(error);
    }
    deleted++;
  });
  assert.equal(rows.delete(), true);
  assert.equal(deleting, nodes.length);
  assert.equal(deleted, nodes.length);
  assert.equal(failures.length, 0, failures[0]?.stack);
  assert.equal(ctx.getRoot().getChild('rows'), null);
  assert.equal(rows.getChildren().length, 0);
});

test('middle removals after a consumed prefix preserve lookup, append and events', () => {
  const { ctx, rows, nodes } = fixture(20);
  for (let i = 0; i < 8; i++) nodes[i].delete();
  for (let i = 19; i >= 10; i--) {
    nodes[i].delete();
    verify(ctx, rows, nodes.slice(8, i));
  }
  const events = [];
  ctx.subscribe('ctx.rows[1]', 'change', (e) => events.push(e), { includeDescendants: false });
  nodes[9].setValue(99);
  assert.equal(events.at(-1).path, 'ctx.rows.R9');
  const extra = rows.addChild('new');
  verify(ctx, rows, [nodes[8], nodes[9], extra]);
  nodes[8].delete();
  verify(ctx, rows, [nodes[9], extra]);
  assert.equal(
    events.at(-1).structure.bindings.find((b) => b.path === 'ctx.rows[1]').currentPath,
    'ctx.rows.new',
  );
});
