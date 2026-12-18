import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { Ctx2Host } from '../dist/context2/ctx2-host.js';
const host = () => {
  const h = new Ctx2Host();
  h.initializeUiRoot({ clientKind: 'ctx2-test', clientVersion: '0.1.0', runtimeMode: 'test' });
  return h;
};
const tick = () => Promise.resolve();

test('reentrant closeFlow rejects overlapping step deletion without partial closure', () => {
  const h = host(),
    f = h.createFlow('f', '1'),
    a = h.createFlowStep('A'),
    b = h.createFlowStep('B');
  let result;
  a.subscribe(
    'deleting',
    () => {
      result = h.closeFlow();
    },
    { includeDescendants: false },
  );
  assert.equal(a.delete(), true);
  assert.equal(result, false);
  assert.equal(f.getChild('steps').getChild('B'), b);
  assert.ok(f.getChild('control'));
  assert.equal(h.closeFlow(), true);
  assert.equal(f.getValue(), null);
  assert.equal(f.getChildren().length, 0);
  assert.equal(h.createFlow('next', '2'), f);
});
test('compound Flow teardown protects its subtree but leaves unrelated branches writable', () => {
  const h = host(),
    f = h.createFlow('f', '1'),
    a = h.createFlowStep('A'),
    other = h.getRoot().addChild('other', 0);
  let observed;
  a.subscribe(
    'deleting',
    () => {
      const errors = [];
      for (const fn of [
        () => h.createFlowStep('B'),
        () => f.addChild('unexpected'),
        () => f.setValue('bad'),
      ]) {
        try {
          fn();
        } catch (e) {
          errors.push(e.message);
        }
      }
      observed = [h.closeFlow(), f.delete(), errors.length, a.getNode('#flow') === f];
      other.setValue(1);
    },
    { includeDescendants: false },
  );
  assert.equal(h.closeFlow(), true);
  assert.deepEqual(observed, [false, false, 3, true]);
  assert.equal(other.getValue(), 1);
  assert.equal(f.getChildren().length, 0);
  assert.equal(f.getValue(), null);
});
test('nested named projection preflight rejects deleting targets before any ancestor write', () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot(),
    rows = root.addChild('rows'),
    a = { Id: 'A', V: 1 },
    b = { Id: 'B', V: 2 };
  rows.populate([a, b], false, undefined, 'Id');
  let result;
  rows.getChild('A').subscribe(
    'deleting',
    () => {
      let error;
      try {
        root.populate({ other: 9, rows: [b] });
      } catch (e) {
        error = e.message;
      }
      result = [
        error,
        root.getValue(),
        root.getChild('other'),
        rows.getChildren().map((n) => n.getName()),
      ];
    },
    { includeDescendants: false },
  );
  rows.getChild('A').delete();
  assert.match(result[0], /deleting named subtree/);
  assert.deepEqual(result.slice(1), [undefined, null, ['A', 'B']]);
});
test('completed deletion uses captured canonical route and preserves node/path lifetime', async () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot(),
    a = root.addChild('A'),
    b = a.addChild('B', 1);
  const seen = [],
    deferred = [];
  let terminal;
  ctx.subscribe((e) => seen.push([e.action, e.path]));
  a.subscribe(
    'deleted',
    (e) => {
      terminal = [
        e.path,
        a.getParent(),
        root.getChild('A'),
        a.getChildren().length,
        ctx.subscriptionInfo().length,
      ];
    },
    { includeDescendants: false },
  );
  a.subscribe('deleted', () => deferred.push('node'), { async: true, includeDescendants: false });
  ctx.subscribe('ctx.A', 'deleted', (e) => deferred.push(e.path), {
    async: true,
    includeDescendants: false,
  });
  a.delete();
  assert.deepEqual(seen, [
    ['deleting', 'ctx.A'],
    ['deleting', 'ctx.A.B'],
    ['deleted', 'ctx.A.B'],
    ['deleted', 'ctx.A'],
  ]);
  assert.deepEqual(terminal, ['ctx.A', null, null, 0, 2]);
  assert.equal(b.getParent(), null);
  await tick();
  assert.deepEqual(deferred, ['ctx.A']);
  root.addChild('A').delete();
  await tick();
  assert.deepEqual(deferred, ['ctx.A', 'ctx.A']);
});
test('one completed removal event delivers structure and positional rebinding with old path', () => {
  const ctx = new Ctx2(),
    rows = ctx.getRoot().addChild('rows');
  rows.populate([{ Id: 'A' }, { Id: 'B' }], false, undefined, 'Id');
  const A = rows.getChild('A'),
    B = rows.getChild('B'),
    events = [];
  const cb = (e) => events.push([e, rows.getChild(0)]);
  A.subscribe('deleted', cb, { includeDescendants: false });
  rows.subscribe('structure', cb, { includeDescendants: false });
  ctx.subscribe('ctx.rows[0]', 'change', cb, { includeDescendants: false });
  A.delete();
  assert.equal(events.length, 1);
  const [event, occupant] = events[0];
  assert.equal(event.action, 'deleted');
  assert.equal(event.path, 'ctx.rows.A');
  assert.equal(occupant, B);
  assert.equal(event.structure.operation, 'remove');
  assert.equal(event.structure.bindings[0].currentPath, 'ctx.rows.B');
});
test('post-removal callback may close an actual surviving parent and recreate named path', () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot(),
    parent = root.addChild('parent'),
    child = parent.addChild('child');
  let result;
  ctx.subscribe(
    'ctx.parent.child',
    'deleted',
    () => {
      result = parent.delete();
    },
    { includeDescendants: false },
  );
  child.delete();
  assert.equal(result, true);
  assert.equal(root.getChild('parent'), null);
  assert.ok(root.addChild('parent'));
});
