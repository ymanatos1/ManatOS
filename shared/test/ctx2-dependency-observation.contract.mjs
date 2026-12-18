import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { Ctx2Host } from '../dist/context2/ctx2-host.js';
import { observeCtx2ExpressionDependencies as observe } from '../dist/context2/ctx2-dependencies.js';

const fixture = () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot(),
    host = new Ctx2Host(ctx);
  root.addChild('runtime');
  const level = host.createUiLevel({ host: 'page', kind: 'entry' }),
    data = level.getChild('data');
  data.populate({ current: { Price: 10, Quantity: 2, selectedId: 'A' } });
  return { ctx, root, host, level, data, scope: data.getNode('current') };
};
const tick = () => new Promise((resolve) => queueMicrotask(resolve));

test('Step9 observation: direct change, exact scope, and batch dedup', () => {
  const { ctx, root, scope } = fixture(),
    seen = [];
  const observer = observe(
    ctx,
    scope,
    '#data.current.Price + #data.current.Price + #data.current.Quantity',
    (e) => seen.push([e.revision, e.action]),
  );
  const initial = ctx.getRevision();
  assert.equal(observer.getPlan().diagnostics.length, 0);
  assert.equal(ctx.getRevision(), initial);
  root.addChild('unrelated', 0).setValue(3);
  assert.equal(seen.length, 0);
  scope.getChild('Price').setValue(11);
  assert.equal(seen.length, 1);
  ctx.mutate('consolidated', () => ctx.setMembers(scope, { Price: 12, Quantity: 4 }));
  assert.equal(seen.length, 2);
  assert.equal(seen[1][1], 'batch');
  assert.ok(observer.getPlan().dependencies.includes('ctx.ui.level.data.current.Price'));
  observer.dispose();
  observer.dispose();
  scope.getChild('Price').setValue(13);
  assert.equal(seen.length, 2);
  assert.equal(observer.isDisposed(), true);
});

test('Step9 observation: missing absolute branch materializes and can disappear/reappear', () => {
  const { ctx, root, scope } = fixture(),
    seen = [];
  const observer = observe(ctx, scope, '$.newBranch.Amount', (e) => seen.push([e.action, e.path]));
  assert.ok(
    observer.getPlan().watches.some((w) => w.path === 'ctx.newBranch' && w.eventType === 'add'),
  );
  const branch = root.addChild('newBranch');
  assert.equal(seen.length, 1);
  const amount = branch.addChild('Amount', 5);
  assert.equal(seen.length, 2);
  amount.setValue(9);
  assert.equal(seen.length, 3);
  branch.delete();
  assert.ok(seen.some(([kind, path]) => kind === 'deleted' && path === 'ctx.newBranch'));
  const fresh = root.addChild('newBranch');
  fresh.addChild('Amount', 6).setValue(7);
  assert.ok(seen.length >= 6);
  assert.equal(observer.getPlan().diagnostics.length, 0);
  observer.dispose();
});

test('Step9 observation: lexical shadowing follows the nearest present node', () => {
  const { ctx, scope } = fixture(),
    field = scope.addChild('Total', 0),
    seen = [];
  const observer = observe(ctx, field, 'Price', (e) => seen.push([e.action, e.path]));
  const price = scope.getChild('Price');
  price.setValue(15);
  assert.equal(seen.length, 1);
  const shadow = field.addChild('Price', undefined);
  assert.equal(seen.length, 2);
  assert.deepEqual(observer.getPlan().dependencies, [shadow.getPath()]);
  price.setValue(20);
  assert.equal(seen.length, 2);
  shadow.setValue(4);
  assert.equal(seen.length, 3);
  shadow.delete();
  assert.equal(seen.length, 4);
  assert.deepEqual(observer.getPlan().dependencies, [price.getPath()]);
  price.setValue(25);
  assert.equal(seen.length, 5);
});

test('Step9 observation: unresolved lexical diagnostic clears upon local addition', () => {
  const { ctx, scope } = fixture(),
    seen = [];
  const observer = observe(ctx, scope, 'Unknown', (_e, p) =>
    seen.push(p.diagnostics.map((d) => d.variable)),
  );
  assert.equal(observer.getPlan().dependencies.length, 0);
  assert.equal(observer.getPlan().diagnostics[0].variable, 'Unknown');
  const n = scope.addChild('Unknown', undefined);
  assert.deepEqual(seen, [[]]);
  n.setValue(1);
  assert.deepEqual(seen, [[], []]);
  n.delete();
  assert.deepEqual(seen.at(-1), ['Unknown']);
  observer.dispose();
});

test('Step9 observation: named path follows record, indexed path follows position', () => {
  const { ctx, root, scope } = fixture(),
    rows = root.addChild('rows');
  rows.populate(
    [
      { Id: 'A', Amount: 8 },
      { Id: 'B', Amount: 8 },
    ],
    false,
    'consolidated',
    'Id',
  );
  const named = [],
    indexed = [];
  const observeNamed = observe(ctx, scope, '$.rows.A.Amount', (e) =>
    named.push([e.action, e.path]),
  );
  const observeIndexed = observe(ctx, scope, '$.rows[0].Amount', (e) =>
    indexed.push([e.action, e.path]),
  );
  rows.populate(
    [
      { Id: 'B', Amount: 8 },
      { Id: 'A', Amount: 8 },
    ],
    false,
    'consolidated',
    'Id',
  );
  assert.equal(named.length, 0);
  assert.equal(indexed.length, 1);
  rows.getChild('A').getChild('Amount').setValue(9);
  assert.equal(named.length, 1);
  assert.equal(indexed.length, 1);
  rows.getChild('B').getChild('Amount').setValue(10);
  assert.equal(named.length, 1);
  assert.equal(indexed.length, 2);
  rows.getChild('B').delete();
  assert.ok(indexed.length >= 3);
  assert.equal(observeIndexed.getPlan().dependencies[0], 'ctx.rows[0].Amount');
  observeNamed.dispose();
  observeIndexed.dispose();
});

test('Step9 observation: dynamic-key expression watches bounded subtree and selector', () => {
  const { ctx, root, scope } = fixture(),
    rows = root.addChild('rows');
  rows.populate(
    [
      { Id: 'A', Amount: 3 },
      { Id: 'B', Amount: 4 },
    ],
    false,
    'consolidated',
    'Id',
  );
  const seen = [];
  const o = observe(ctx, scope, '$.rows.(#data.current.selectedId).Amount', (e) =>
    seen.push(e.path),
  );
  assert.ok(o.getPlan().watches.some((w) => w.path === 'ctx.rows' && w.includeDescendants));
  root.addChild('other').setValue(3);
  assert.equal(seen.length, 0);
  scope.getChild('selectedId').setValue('B');
  assert.equal(seen.length, 1);
  rows.getChild('A').getChild('Amount').setValue(6);
  assert.equal(seen.length, 2); // intentionally conservative
  rows.populate(
    [
      { Id: 'B', Amount: 4 },
      { Id: 'A', Amount: 6 },
    ],
    false,
    'consolidated',
    'Id',
  );
  assert.ok(seen.length >= 3);
  o.dispose();
});

test('Step9 observation: owner deletion retires every dependency and cancels queued callbacks', async () => {
  const { ctx, scope } = fixture(),
    owner = scope.addChild('Total', 0),
    seen = [];
  const o = observe(ctx, owner, 'Price', (e) => seen.push(e.revision), {
    async: true,
    label: 'Step9-total',
  });
  const registered = ctx.subscriptionInfo();
  assert.ok(registered.length > 1);
  scope.getChild('Price').setValue(15);
  owner.delete();
  await tick();
  await tick();
  assert.deepEqual(seen, []);
  assert.equal(o.isDisposed(), true);
  assert.ok(!ctx.subscriptionInfo().some((x) => x.label === 'Step9-total'));
  scope.getChild('Price').setValue(17);
  await tick();
  assert.deepEqual(seen, []);
});

test('Step9 observation: distinct lexical scope deletion disposes even when owner survives', () => {
  const { ctx, root, scope } = fixture(),
    owner = root.addChild('calculated', 0),
    seen = [];
  const o = observe(ctx, owner, 'Price', (e) => seen.push(e.action), { scope });
  scope.getChild('Price').setValue(12);
  assert.equal(seen.length, 1);
  scope.delete();
  assert.equal(o.isDisposed(), true);
  assert.equal(ctx.subscriptionInfo().length, 0);
});

test('Step9 observation: immutable plans, no source writes, and clean explicit disposal', () => {
  const { ctx, scope } = fixture();
  const rev = ctx.getRevision();
  const o = observe(ctx, scope, 'CurrentUiLevel() + $.missing.Amount', () => {});
  assert.equal(ctx.getRevision(), rev);
  assert.equal(o.getPlan().diagnostics.length, 0);
  assert.ok(Object.isFrozen(o.getPlan()));
  assert.ok(Object.isFrozen(o.getPlan().dependencies));
  assert.ok(Object.isFrozen(o.getPlan().watches));
  assert.throws(() => o.getPlan().watches.push(123), TypeError);
  o.dispose();
  assert.equal(ctx.getRevision(), rev);
  assert.equal(ctx.subscriptionInfo().length, 0);
});

test('Step9 observation: #flowstep reacts to active currentStep pointer changes without root subscription', () => {
  const { ctx, root, host, scope } = fixture(),
    flow = root.addChild('flow', null);
  host.createFlow('UnitFlow', 'i-1');
  const A = host.createFlowStep('A'),
    B = host.createFlowStep('B');
  const pointer = flow.getNode('control.currentStep');
  pointer.setValue({ kind: 'pointer', value: A.getPath() });
  const seen = [];
  const o = observe(ctx, scope, '#flowstep.control.status', (e, p) =>
    seen.push([e.path, p.dependencies]),
  );
  assert.ok(o.getPlan().dependencies.includes(`${A.getPath()}.control.status`));
  assert.ok(o.getPlan().watches.some((w) => w.path === 'ctx.flow' && w.includeDescendants));
  pointer.setValue({ kind: 'pointer', value: B.getPath() });
  assert.ok(o.getPlan().dependencies.includes(`${B.getPath()}.control.status`));
  const count = seen.length;
  A.getNode('control.status').setValue('running');
  assert.equal(seen.length, count + 1); // conservative flow scope
  B.getNode('control.status').setValue('running');
  assert.equal(seen.length, count + 2);
  host.closeFlow();
  assert.ok(o.getPlan().dependencies.includes('ctx.flow'));
  o.dispose();
});

test('Step9 observation: existing CTX2 cascade origin protection remains authoritative', () => {
  const { ctx, scope } = fixture(),
    price = scope.getChild('Price'),
    amount = scope.addChild('Amount', 10);
  const o = observe(ctx, scope, '#data.current.Price', (event) => {
    ctx.withOriginPath(event.originPath ?? event.path, () => {
      amount.setValue(price.getValue() * 2);
      price.setValue(999);
    });
  });
  const rev = ctx.getRevision();
  price.setValue(12);
  assert.equal(price.getValue(), 12);
  assert.equal(amount.getValue(), 24);
  assert.equal(ctx.getRevision(), rev + 2);
  o.dispose();
});

test('Step9 observation: escaped keys and optional missing roots stay bounded', () => {
  const { ctx, root, scope } = fixture(),
    weird = root.addChild('part.with.dot'),
    leaf = weird.addChild('a"b', 0);
  const seen = [];
  const o = observe(ctx, scope, '$["part.with.dot"]["a\\"b"]', (e) => seen.push(e.path));
  assert.deepEqual(o.getPlan().dependencies, [leaf.getPath()]);
  leaf.setValue(1);
  assert.deepEqual(seen, [leaf.getPath()]);
  o.dispose();
});

test('Step9 observation: CTX function implicit subtree dependency sees nested UI creation', () => {
  const { ctx, host, level } = fixture(),
    seen = [];
  const observer = observe(ctx, level, 'CurrentUiLevel()', (e) => seen.push(e.action));
  assert.ok(
    observer
      .getPlan()
      .watches.some(
        (w) => w.path === 'ctx.ui.level' && w.eventType === 'add' && w.includeDescendants,
      ),
  );
  const popup = host.createUiLevel({ host: 'popup', kind: 'confirm' }, level);
  assert.equal(seen.length, 1); // one consolidated publication, no partial level exposure
  host.closeUiLevel(popup);
  assert.ok(seen.length >= 2);
  observer.dispose();
});

test('Step9 observation: optional lexical path appears without reporting a false error', () => {
  const { ctx, scope } = fixture(),
    seen = [];
  const o = observe(ctx, scope, 'Maybe?.Amount', (_e, p) =>
    seen.push([p.dependencies, p.diagnostics]),
  );
  assert.equal(o.getPlan().diagnostics.length, 0);
  const maybe = scope.addChild('Maybe');
  maybe.addChild('Amount', 7);
  assert.deepEqual(o.getPlan().dependencies, [`${maybe.getPath()}.Amount`]);
  assert.deepEqual(o.getPlan().diagnostics, []);
  o.dispose();
});

test('Step9 observation: cannot register during owner deleting after its terminal notification began', () => {
  const { ctx, scope } = fixture(),
    owner = scope.addChild('Total', 0),
    errors = [];
  const before = ctx.subscriptionInfo().length;
  owner.subscribe(
    'deleting',
    () => {
      assert.throws(() => observe(ctx, owner, 'Price', () => {}), /deleted|deleting|owning/i);
      errors.push(ctx.subscriptionInfo().length);
    },
    { includeDescendants: false },
  );
  assert.equal(owner.delete(), true);
  assert.equal(ctx.subscriptionInfo().length, 0);
  assert.deepEqual(errors, [before + 1]);
});

test('Step9 observation: registering against a separate scope already deleting leaves no registrations', () => {
  const { ctx, root, scope } = fixture(),
    owner = root.addChild('independent-owner');
  scope.subscribe(
    'deleting',
    () => {
      const count = ctx.subscriptionInfo().length;
      assert.throws(
        () => observe(ctx, owner, 'Price', () => {}, { scope }),
        /deleted|deleting|owning/i,
      );
      assert.equal(ctx.subscriptionInfo().length, count);
    },
    { includeDescendants: false },
  );
  scope.delete();
  assert.equal(ctx.subscriptionInfo().length, 0);
});

test('Step9 correction: $entity observes dynamic entity data and lexical selection', () => {
  const { ctx, root, scope } = fixture(),
    entities = root.addChild('entities');
  const customers = entities.addChild('Customers'),
    suppliers = entities.addChild('Suppliers');
  const a = customers.addChild('Name', 'Customer A'),
    b = suppliers.addChild('Name', 'Supplier B');
  const selected = scope.addChild('entityName', 'Customers'),
    seen = [];
  const o = observe(ctx, scope, '$entity.Name', (event, plan) =>
    seen.push([event.path, plan.dependencies]),
  );
  assert.ok(o.getPlan().dependencies.includes('ctx.entities'));
  a.setValue('Customer A2');
  assert.equal(seen.length, 1);
  selected.setValue('Suppliers');
  assert.equal(seen.length, 2);
  b.setValue('Supplier B2');
  assert.equal(seen.length, 3);
  assert.ok(!o.getPlan().diagnostics.length);
  o.dispose();
  a.setValue('Customer A3');
  assert.equal(seen.length, 3);
});

test('Step9 correction: root-dynamic observation detects selected child and topology', () => {
  const { ctx, root, scope } = fixture(),
    seen = [];
  const o = observe(ctx, scope, '$.(#data.current.selectedId).Name', (event) =>
    seen.push([event.action, event.path]),
  );
  assert.equal(o.getPlan().diagnostics.length, 0);
  const a = root.addChild('A'),
    name = a.addChild('Name', 'Alpha');
  assert.ok(seen.length >= 2);
  const before = seen.length;
  name.setValue('Alpha2');
  assert.equal(seen.length, before + 1);
  a.delete();
  assert.ok(seen.length > before + 1);
  const count = seen.length;
  o.dispose();
  root.addChild('A');
  assert.equal(seen.length, count);
});

test('Step9 correction: declared root dependency observes all descendants without leaking owner registrations', () => {
  const { ctx, root, scope } = fixture(),
    owner = scope.addChild('Total'),
    seen = [];
  const functions = {
    RootCtx: {
      name: 'RootCtx',
      capability: 'ctx',
      rootDependencies: ['ctx'],
      signature: { text: 'RootCtx()', minArguments: 0, maxArguments: 0 },
      evaluate: () => null,
    },
  };
  const o = observe(ctx, owner, 'RootCtx()', (e) => seen.push(e.path), { functions });
  root.addChild('anything').addChild('nested', 0).setValue(1);
  assert.ok(seen.length >= 3);
  owner.delete();
  assert.equal(o.isDisposed(), true);
  assert.equal(ctx.subscriptionInfo().length, 0);
  const count = seen.length;
  root.addChild('after');
  assert.equal(seen.length, count);
});
