import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
const fixture = () => {
  const ctx = new Ctx2(),
    rows = ctx.getRoot().addChild('rows');
  const a = { Id: 'A', Name: 'same' },
    b = { Id: 'B', Name: 'same' },
    c = { Id: 'C', Name: 'same' };
  rows.populate([a, b, c], false, undefined, 'Id');
  return {
    ctx,
    rows,
    a,
    b,
    c,
    A: rows.getChild('A'),
    B: rows.getChild('B'),
    C: rows.getChild('C'),
  };
};
const tick = () => new Promise((resolve) => queueMicrotask(resolve));
test('pure reorder changes positional binding, not node or named value observation', () => {
  const { ctx, rows, a, b, c, A, B, C } = fixture();
  const seen = [];
  const structure = [];
  A.subscribe('change', () => seen.push('node'));
  ctx.subscribe('ctx.rows.A.Name', 'change', () => seen.push('named'));
  ctx.subscribe('ctx.rows[0].Name', 'change', (e) => seen.push(['index', e]));
  rows.subscribe('structure', (e) => structure.push(e), { includeDescendants: false });
  rows.populate([c, a, b]);
  assert.deepEqual(rows.getChildren(), [C, A, B]);
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0], 'index');
  const e = seen[0][1];
  assert.equal(e.action, 'structure');
  assert.equal(e.path, 'ctx.rows');
  assert.deepEqual(e.paths, ['ctx.rows']);
  assert.deepEqual(e.structure, {
    path: 'ctx.rows',
    operation: 'reorder',
    previousOrder: ['ctx.rows.A', 'ctx.rows.B', 'ctx.rows.C'],
    currentOrder: ['ctx.rows.C', 'ctx.rows.A', 'ctx.rows.B'],
    bindings: [
      { path: 'ctx.rows[0].Name', previousPath: 'ctx.rows.A.Name', currentPath: 'ctx.rows.C.Name' },
    ],
  });
  assert.ok(
    Object.isFrozen(e.structure) &&
      Object.isFrozen(e.structure.bindings) &&
      Object.isFrozen(e.structure.bindings[0]) &&
      Object.isFrozen(e.structure.currentOrder),
  );
  assert.deepEqual(structure, [e]);
  A.getChild('Name').setValue('A1');
  assert.deepEqual(seen.slice(1), ['named', 'node']);
  C.getChild('Name').setValue('C1');
  assert.equal(seen.at(-1)[0], 'index');
  assert.equal(seen.at(-1)[1].path, 'ctx.rows.C.Name');
});
test('node/path target modes and exact-only scopes respect actual source', () => {
  const { ctx, rows, a, b, c, A } = fixture();
  const seen = [];
  ctx.subscribe('ctx.rows[0]', 'change', () => seen.push('fixed'), {
    targetType: 'node',
    includeDescendants: false,
  });
  A.subscribe('change', () => seen.push('name'), { targetType: 'path', includeDescendants: false });
  ctx.subscribe('ctx.rows[0]', 'change', () => seen.push('index'), { includeDescendants: false });
  rows.populate([c, a, b]);
  assert.deepEqual(seen, ['index']);
  seen.length = 0;
  A.getChild('Name').setValue('other');
  assert.deepEqual(seen, []);
  A.setValue('new A');
  assert.deepEqual(seen, ['fixed', 'name']);
  seen.length = 0;
  rows.getChild(0).setValue('new C');
  assert.deepEqual(seen, ['index']);
});
test('nested mixed paths match without producing alternate canonical event paths', () => {
  const { ctx, A } = fixture();
  const accounts = A.addChild('Accounts');
  accounts.populate(
    [
      { Code: 'X', Balance: 1 },
      { Code: 'Y', Balance: 2 },
    ],
    false,
    undefined,
    'Code',
  );
  const seen = [];
  const paths = [
    'ctx.rows[0].Accounts.X.Balance',
    'ctx.rows.A.Accounts[0].Balance',
    'ctx.rows[0].Accounts[0].Balance',
    '$rows[0].Accounts[0].Balance',
    'ctx.rows.A.Accounts.X.Balance',
  ];
  for (const path of paths)
    ctx.subscribe(path, 'change', (e) => seen.push([path, e.path]), { includeDescendants: false });
  accounts.getChild('X').getChild('Balance').setValue(3);
  assert.equal(seen.length, 5);
  assert.ok(seen.every((x) => x[1] === 'ctx.rows.A.Accounts.X.Balance'));
});
test('quoted numeric names stay distinct from ordinal paths even in observers', () => {
  const ctx = new Ctx2(),
    rows = ctx.getRoot().addChild('rows');
  rows.populate(
    [
      { Id: '1', V: 1 },
      { Id: '0', V: 2 },
    ],
    false,
    undefined,
    'Id',
  );
  let named = 0,
    index = 0;
  ctx.subscribe('ctx.rows["0"].V', 'change', () => named++);
  ctx.subscribe('ctx.rows[0].V', 'change', () => index++);
  rows.getChild('0').getChild('V').setValue(4);
  assert.deepEqual([named, index], [1, 0]);
  rows.getChild(0).getChild('V').setValue(5);
  assert.deepEqual([named, index], [1, 1]);
});
test('deletion retains pre-delete visibility then rebinds indexed observers post-detach', () => {
  const { ctx, rows, A, B } = fixture();
  const seen = [];
  let dead = 0,
    persistent = 0;
  A.subscribe(
    'deleting',
    () => {
      assert.equal(A.getParent(), rows);
      assert.equal(rows.getChild(0), A);
      seen.push('pre');
    },
    { includeDescendants: false },
  );
  A.subscribe('change', () => dead++);
  ctx.subscribe('ctx.rows.A', 'change', () => persistent++);
  ctx.subscribe(
    'ctx.rows[0]',
    'change',
    (e) => {
      assert.equal(rows.getChild(0), B);
      seen.push(e.structure.bindings[0]);
    },
    { includeDescendants: false },
  );
  A.delete();
  assert.equal(A.getParent(), null);
  assert.deepEqual(seen, [
    'pre',
    { path: 'ctx.rows[0]', previousPath: 'ctx.rows.A', currentPath: 'ctx.rows.B' },
  ]);
  assert.equal(ctx.subscriptionInfo('ctx.rows.A').filter((x) => x.targetType === 'node').length, 0);
  const newA = rows.addChild('A');
  newA.setValue(3);
  assert.equal(dead, 0);
  assert.equal(persistent, 1);
});
test('deleting descendant in positional path reports disappearance and reappearance', () => {
  const { ctx, A } = fixture();
  const seen = [];
  ctx.subscribe('ctx.rows[0].Name', 'change', (e) => seen.push(e.structure.bindings[0]), {
    includeDescendants: false,
  });
  A.getChild('Name').delete();
  A.addChild('Name', 'new');
  assert.deepEqual(seen, [
    { path: 'ctx.rows[0].Name', previousPath: 'ctx.rows.A.Name', currentPath: null },
    { path: 'ctx.rows[0].Name', previousPath: null, currentPath: 'ctx.rows.A.Name' },
  ]);
});
test('insertion combines add, structural observation, and positional rebinding once', () => {
  const { ctx, rows } = fixture();
  const seen = [];
  const listener = (e) => seen.push(e);
  rows.subscribe('structure', listener, { includeDescendants: false });
  ctx.subscribe('ctx.rows[3]', 'add', listener);
  ctx.subscribe('ctx.rows[3]', 'change', listener);
  ctx.subscribe(listener);
  rows.addChild('D', 7);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].action, 'add');
  assert.equal(seen[0].path, 'ctx.rows.D');
  assert.deepEqual(seen[0].structure.bindings, [
    { path: 'ctx.rows[3]', previousPath: null, currentPath: 'ctx.rows.D' },
  ]);
});
test('consolidated source routes retained across reorder, even with final index elsewhere', () => {
  const { ctx, rows, a, b, c, A, B } = fixture();
  const hits = [];
  const global = [];
  ctx.subscribe((e) => global.push(e));
  // Same reference values avoid incidental member-value changes during reorder.
  ctx.subscribe('ctx.rows[0].Name', 'change', (e) => hits.push(e), { includeDescendants: false });
  ctx.subscribe('ctx.rows[1].Name', 'change', (e) => hits.push(e), { includeDescendants: false });
  ctx.mutate('consolidated', () => {
    A.getChild('Name').setValue('A1');
    rows.populate([c, a, b]);
    B.getChild('Name').setValue('B1');
  });
  assert.equal(global.length, 1);
  assert.equal(hits.length, 2);
  assert.ok(hits.every((e) => e === global[0]));
  const records = global[0].changes;
  assert.equal(records[0].path, 'ctx.rows.A.Name');
  assert.ok(records.some((x) => x.action === 'structure'));
  assert.equal(records.at(-1).path, 'ctx.rows.B.Name');
});
test('historical positional mutation matching independent of reorder binding events', () => {
  const { ctx, rows, a, b, c, A } = fixture();
  const seen = [];
  ctx.mutate('consolidated', () => {
    A.getChild('Name').setValue('first');
    rows.populate([b, c, a]);
    // Existing batch semantics match registrations present at flush; this late
    // observer has no recorded rebinding, but can see the earlier actual write.
    ctx.subscribe('ctx.rows[0].Name', 'change', (e) => seen.push(e), { includeDescendants: false });
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].action, 'batch');
});
test('async positional deliveries are FIFO historical events; instance cancellation persists', async () => {
  const { ctx, rows, a, b, c, A } = fixture();
  const seen = [];
  let dead = 0;
  ctx.subscribe('ctx.rows[0].Name', 'change', (e) => seen.push(e), { async: true });
  A.getChild('Name').subscribe('change', () => dead++, { async: true });
  A.getChild('Name').setValue('new');
  rows.populate([b, c, a]);
  A.delete();
  await tick();
  assert.equal(dead, 0);
  assert.ok(seen.length >= 2);
  assert.equal(seen[0].path, 'ctx.rows.A.Name');
  assert.ok(seen.some((e) => e.action === 'structure'));
  assert.ok(seen.every((e, i) => i === 0 || e.revision > seen[i - 1].revision));
});
test('canonical cascade origin follows original physical node despite reorder', () => {
  const { ctx, rows, a, b, c, A, B } = fixture();
  const seen = [];
  B.getChild('Name').subscribe('change', (e) => seen.push(e.originPath));
  ctx.withOriginPath('ctx.rows[0].Name', () => {
    rows.populate([b, c, a]);
    A.getChild('Name').setValue('blocked');
    B.getChild('Name').setValue('ok');
  });
  assert.equal(A.getChild('Name').getValue(), 'same');
  assert.equal(B.getChild('Name').getValue(), 'ok');
  assert.deepEqual(seen, ['ctx.rows.A.Name']);
});
test('diagnostics match positional and named addresses, retain registered target', () => {
  const { ctx, rows, a, b, c, A } = fixture();
  ctx.subscribe('ctx.rows[0]', 'change', () => {}, {
    label: 'position',
    includeDescendants: false,
  });
  A.subscribe('change', () => {}, { label: 'instance' });
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.rows.A').map((x) => x.label),
    ['position', 'instance'],
  );
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.rows.A.Name').map((x) => x.label),
    ['instance'],
  );
  rows.populate([b, c, a]);
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.rows.A').map((x) => x.label),
    ['instance'],
  );
  assert.equal(ctx.subscriptionInfo('ctx.rows.B')[0].target, 'ctx.rows[0]');
});
test('no-op order produces no structural event; ordinary numeric keys unchanged', () => {
  const { ctx, rows, a, b, c } = fixture();
  const order = [a, b, c];
  rows.populate(order);
  const rev = ctx.getRevision();
  let structure = 0;
  rows.subscribe('structure', () => structure++);
  rows.populate(order);
  assert.equal(ctx.getRevision(), rev);
  assert.equal(structure, 0);
  const ordinary = ctx.getRoot().addChild('ordinary');
  ordinary.addChild(2, 1);
  let hits = 0;
  ctx.subscribe('ctx.ordinary[0]', 'change', () => hits++);
  ordinary.getChild(2).setValue(2);
  ordinary.addChild(0, 3);
  assert.equal(hits, 0);
});
test('reentrant sibling deletion during pre-delete retains correct committed positional binding', () => {
  const { ctx, rows, A, B, C } = fixture();
  const seen = [];
  ctx.subscribe('ctx.rows[0]', 'change', (e) => seen.push(e.structure.bindings[0]));
  A.subscribe('deleting', () => B.delete(), { includeDescendants: false });
  A.delete();
  assert.equal(rows.getChild(0), C);
  assert.deepEqual(seen, [
    { path: 'ctx.rows[0]', previousPath: 'ctx.rows.A', currentPath: 'ctx.rows.C' },
  ]);
});
test('compact insertion/removal metadata and order index stay consistent across reorder and direct edits', () => {
  const { rows, a, b, c, A, B, C } = fixture();
  const events = [];
  rows.subscribe('structure', (e) => events.push(e), { includeDescendants: false });
  rows.populate([c, a, b]);
  const d = rows.addChild('D');
  B.delete();
  assert.deepEqual(rows.getChildren(), [C, A, d]);
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => rows.getChild(i)),
    [C, A, d, null],
  );
  assert.deepEqual(events[1].structure, {
    operation: 'insert',
    path: 'ctx.rows',
    childPath: 'ctx.rows.D',
    position: 3,
    bindings: [],
  });
  assert.deepEqual(events.at(-1).structure, {
    operation: 'remove',
    path: 'ctx.rows',
    childPath: 'ctx.rows.B',
    position: 2,
    bindings: [],
  });
  assert.equal(rows.getChild('B'), null);
});
test('diagnostics canonicalize a resolved positional prefix even when the leaf is missing', () => {
  const { ctx, A } = fixture();
  A.subscribe('change', () => {}, { label: 'ancestor' });
  ctx.subscribe('ctx.rows[0].Missing', 'change', () => {}, { label: 'future' });
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.rows.A.Missing').map((x) => x.label),
    ['ancestor', 'future'],
  );
  assert.deepEqual(
    ctx.subscriptionInfo('ctx.rows[0].Missing').map((x) => x.label),
    ['ancestor', 'future'],
  );
});
test('unresolved positional cascade origin fails rather than later following a different record', () => {
  const { ctx, rows } = fixture();
  const rev = ctx.getRevision();
  assert.throws(
    () => ctx.withOriginPath('ctx.rows[9].Name', () => rows.setValue(3)),
    /unresolved positional/,
  );
  assert.equal(ctx.getRevision(), rev);
  ctx.withOriginPath('ctx.future', () => rows.setValue(3));
  assert.equal(rows.getValue(), 3);
});
test('named collection teardown uses actual reordered child order, retires all indexes and observers', () => {
  const { ctx, rows, a, b, c, A, B, C } = fixture();
  rows.populate([c, a, b]);
  const deleted = [];
  for (const n of [A, B, C])
    n.subscribe('deleting', () => deleted.push(n.getName()), { includeDescendants: false });
  rows.delete();
  assert.deepEqual(deleted, ['C', 'A', 'B']);
  assert.equal(rows.getChildren().length, 0);
  assert.equal(ctx.getNode('ctx.rows'), null);
  assert.equal(ctx.subscriptionInfo().length, 0);
  assert.ok([A, B, C].every((n) => n.getParent() === null));
});
test('large named collections keep exact ordered lookup after repeated mutation', () => {
  const ctx = new Ctx2(),
    rows = ctx.getRoot().addChild('rows');
  const source = Array.from({ length: 1000 }, (_, i) => ({ Id: `R${i}`, V: i }));
  rows.populate(source, false, 'consolidated', 'Id');
  const original = rows.getChildren();
  rows.populate([...source].reverse(), false, 'consolidated');
  for (let i = 0; i < 1000; i++) assert.equal(rows.getChild(i), original[999 - i]);
  rows.getChild(500).delete();
  const newChild = rows.addChild('Extra');
  assert.equal(rows.getChild(999), newChild);
  assert.equal(rows.getChild(500), original[498]);
  assert.equal(rows.getChildren().length, 1000);
});
