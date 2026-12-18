/**
 * Phase 05: contextual functions navigate live CTX2 structural children, never
 * collection/row own-value snapshots. Unprojected results are EXACT Ctx2Node
 * identities. The shared evaluator and function registry remain unchanged for
 * plain JavaScript record evaluation.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2, Ctx2Node, ctx2EvalEnvironment } from '../dist/context2/index.js';
import {
  evaluateExpression,
  evaluateExpressionAsync,
  ExpressionEvaluationError,
} from '../dist/index.js';

const caller = { source: 'test', purpose: 'Phase05 CTX2-native contextual function contracts' };
const opts = { environment: ctx2EvalEnvironment };
const make = () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  return { ctx, root };
};
const sync = (root, expression, scope = root) =>
  evaluateExpression(expression, root, scope, caller, opts);
const asyncEval = (root, expression, extra = {}, scope = root) =>
  evaluateExpressionAsync(
    expression,
    {
      owner: 'phase05',
      root,
      scope,
      capabilities: ['ctx', ...(extra.entityResolver ? ['entityResolver'] : [])],
      ...extra,
    },
    caller,
    opts,
  );
async function same(root, expression, expected, scope = root) {
  assert.equal(sync(root, expression, scope), expected, `sync ${expression}`);
  assert.equal(await asyncEval(root, expression, {}, scope), expected, `async ${expression}`);
}
function customersFixture() {
  const { ctx, root } = make();
  const customers = root.addChild('customers');
  const john = customers.addChild(0);
  john.addChild('id', 'A');
  john.addChild('name', 'John');
  john.addChild('status', undefined);
  const mary = customers.addChild(1);
  mary.addChild('id', 'B');
  mary.addChild('name', 'Mary');
  mary.addChild('status', 'ACTIVE');
  return { ctx, root, customers, john, mary };
}

test('FirstCtx navigates actual structural children; no-projection returns exact live row node', async () => {
  const { ctx, root, customers, john } = customersFixture();
  customers.setValue([{ name: 'OBSOLETE' }]);
  john.setValue({ name: 'ALSO OBSOLETE' });
  const revision = ctx.getRevision();
  await same(root, "FirstCtx(customers,'name')", 'John');
  await same(root, 'FirstCtx(customers)', john);
  assert.ok(sync(root, 'FirstCtx(customers)') instanceof Ctx2Node);
  john.getChild('name').setValue('Jonathan');
  await same(root, "FirstCtx(customers,'name')", 'Jonathan');
  assert.equal(sync(root, 'FirstCtx(customers)').getChild('name').getValue(), 'Jonathan');
  assert.equal(ctx.getRevision(), revision + 1, 'function evaluation never writes CTX');
});

test('FirstCtx empty and missing projection, grouping/conditional/absolute alias; pure expressions stay scalar', async () => {
  const { root, john } = customersFixture();
  root.addChild('empty');
  root.addChild('flag', true);
  root.addChild('other');
  await same(root, 'FirstCtx(empty)', null);
  await same(root, "FirstCtx(customers,'missing')", null);
  await same(root, "FirstCtx((customers),'name')", 'John');
  await same(root, "FirstCtx(flag ? customers : other,'name')", 'John');
  await same(root, "FirstCtx(customers ?? other,'name')", 'John');
  await same(root, "FirstCtx(flag && customers,'name')", 'John');
  await same(root, "FirstCtx($.customers,'name')", 'John');
  await same(root, 'FirstCtx(flag ? customers : other)', john);
  await same(root, "FirstCtx(customers,'name') + '!'", 'John!');
  await same(root, '3 * 7', 21);
  // Outside the contextual function's structural argument position, the
  // collection's own undefined value still has ordinary scalar semantics.
  await same(root, 'customers == null', true);
  assert.throws(() => sync(root, 'customers + 1'), ExpressionEvaluationError);
  // A contextual function result is still a genuine structured value for the
  // neutral evaluator, not a legacy object projection.
  await same(root, 'FirstCtx(customers) == null', false);
  assert.throws(() => sync(root, 'FirstCtx(customers) == FirstCtx(customers)'), /arrays\/objects/);
});

test('nested contextual functions preserve native node identity without special-case wrappers', async () => {
  const { root } = customersFixture();
  const groups = root.addChild('groups');
  const group = groups.addChild('group');
  const row = group.addChild(0);
  row.addChild('name', 'Zoe');
  row.addChild('id', 'Z');
  await same(root, 'FirstCtx(groups)', group);
  await same(root, "FirstCtx(FirstCtx(groups),'name')", 'Zoe');
  await same(root, "FindCtx(FirstCtx(groups),'id','Z')", row);
});

test('FindCtx matches direct child values, preserves strict equality, first match and missing/undefined', async () => {
  const { ctx, root, customers, john, mary } = customersFixture();
  await same(root, "FindCtx(customers,'id','B','name')", 'Mary');
  await same(root, "FindCtx(customers,'id','B')", mary);
  await same(root, "FindCtx(customers,'id','Z')", null);
  await same(root, "FindCtx(customers,'id','A','missing')", null);
  root.addChild('needle', undefined);
  await same(root, "FindCtx(customers,'status',needle)", john);
  const orphan = customers.addChild(2);
  orphan.addChild('id', 2);
  orphan.addChild('name', 'Numeric');
  await same(root, "FindCtx(customers,'id','2','name')", null);
  await same(root, "FindCtx(customers,'id',2,'name')", 'Numeric');
  const revision = ctx.getRevision();
  await same(root, "FindCtx(customers,'id',2,'name')", 'Numeric');
  assert.equal(ctx.getRevision(), revision);
});

test('named collections respect authoritative order and return identical node objects', async () => {
  const { root } = make();
  const rows = root.addChild('rows');
  rows.populate(
    [
      { Id: 'A', name: 'John' },
      { Id: 'B', name: 'Mary' },
    ],
    false,
    undefined,
    'Id',
  );
  const a = rows.getChild('A'),
    b = rows.getChild('B');
  await same(root, "FirstCtx(rows,'name')", 'John');
  await same(root, 'FirstCtx(rows)', a);
  rows.populate([
    { Id: 'B', name: 'Mary' },
    { Id: 'A', name: 'John' },
  ]);
  await same(root, "FirstCtx(rows,'name')", 'Mary');
  await same(root, 'FirstCtx(rows)', b);
  await same(root, "FindCtx(rows,'Id','A')", a);
  assert.equal(rows.getChild(0), b);
});

test('FirstCtx selects the actual first child of a sparse numeric collection in O(1)', async () => {
  const { root } = make();
  const rows = root.addChild('rows');
  const a = rows.addChild(7);
  a.addChild('name', 'First');
  const b = rows.addChild(3);
  b.addChild('name', 'Second');
  assert.equal(rows.getChild(0), null);
  assert.equal(rows.getFirstChild(), a);
  await same(root, 'FirstCtx(rows)', a);
  await same(root, "FirstCtx(rows,'name')", 'First');
  a.delete();
  assert.equal(rows.getFirstChild(), b);
  await same(root, 'FirstCtx(rows)', b);
});

test('TraverseCtx walks keyed child row nodes and keeps parent cycle/depth errors', async () => {
  const { root } = make();
  const rows = root.addChild('entries');
  const a = rows.addChild('A');
  a.addChild('id', 'A');
  a.addChild('parent', null);
  const b = rows.addChild('B');
  b.addChild('id', 'B');
  b.addChild('parent', 'A');
  const c = rows.addChild('C');
  c.addChild('id', 'C');
  c.addChild('parent', 'B');
  await same(root, "TraverseCtx('C',entries,'parent','id')", 'A');
  await same(root, "TraverseCtx('C',entries,'parent')", a);
  await same(root, "TraverseCtx('missing',entries,'parent')", null);
  await same(root, "TraverseCtx('',entries,'parent')", null);
  a.getChild('parent').setValue('C');
  assert.throws(() => sync(root, "TraverseCtx('C',entries,'parent')"), /parent cycle/);
  await assert.rejects(asyncEval(root, "TraverseCtx('C',entries,'parent')"), /parent cycle/);
});

test('TraverseCtx resolves numeric physical keys without interpreting named ordinals as IDs', async () => {
  const { root } = make();
  const numeric = root.addChild('numeric');
  const a = numeric.addChild(1);
  a.addChild('parent', null);
  a.addChild('name', 'Numeric root');
  const b = numeric.addChild(2);
  b.addChild('parent', 1);
  b.addChild('name', 'Child');
  await same(root, "TraverseCtx(2,numeric,'parent','name')", 'Numeric root');
  await same(root, "TraverseCtx('2',numeric,'parent')", a);

  const named = root.addChild('named');
  named.populate(
    [
      { Id: 'A', parent: null },
      { Id: 'B', parent: 'A' },
    ],
    false,
    undefined,
    'Id',
  );
  await same(root, "TraverseCtx('B',named,'parent')", named.getChild('A'));
  // Ordinal 1 is B, but key 1 does not exist in this named collection.
  await same(root, "TraverseCtx(1,named,'parent')", null);
});

test('CurrentUiLevel and TraverseUiLevels return real global UI nodes, not lexical #level or raw values', async () => {
  const { root } = make();
  await same(root, 'CurrentUiLevel()', null);
  assert.deepEqual(sync(root, 'TraverseUiLevels()'), []);
  assert.deepEqual(await asyncEval(root, 'TraverseUiLevels()'), []);
  const ui = root.addChild('ui');
  const outer = ui.addChild('level');
  const middle = outer.addChild('level');
  const inner = middle.addChild('level');
  outer.setValue('WRONG');
  middle.setValue({ level: 'WRONG' });
  const elsewhere = root.addChild('elsewhere');
  await same(root, 'CurrentUiLevel()', inner, elsewhere);
  assert.deepEqual(sync(root, 'TraverseUiLevels()', elsewhere), [outer, middle, inner]);
  assert.deepEqual(await asyncEval(root, 'TraverseUiLevels()', {}, elsewhere), [
    outer,
    middle,
    inner,
  ]);
  assert.equal(sync(root, 'TraverseUiLevels()', elsewhere)[1], middle);
});

test('UI and parent traversal retain the original 256-depth protection', async () => {
  const { root } = make();
  const ui = root.addChild('ui');
  let level = ui.addChild('level');
  for (let i = 1; i < 256; i++) level = level.addChild('level');
  await same(root, 'CurrentUiLevel()', level);
  assert.equal(sync(root, 'TraverseUiLevels()').length, 256);
  level.addChild('level');
  assert.throws(() => sync(root, 'CurrentUiLevel()'), /maximum UI nesting depth of 256/);
  await assert.rejects(asyncEval(root, 'TraverseUiLevels()'), /maximum UI nesting depth of 256/);

  const entries = root.addChild('entries');
  for (let i = 0; i <= 256; i++)
    entries.addChild(String(i)).addChild('parent', i === 256 ? null : String(i + 1));
  assert.throws(
    () => sync(root, "TraverseCtx('0',entries,'parent')"),
    /maximum traversal depth of 256/,
  );
  await assert.rejects(
    asyncEval(root, "TraverseCtx('0',entries,'parent')"),
    /maximum traversal depth of 256/,
  );
});

test('contextual functions preserve capability denial and argument validation', async () => {
  const { root } = customersFixture();
  assert.throws(() => sync(root, 'FirstCtx()'), /expects/);
  assert.throws(() => sync(root, "FindCtx(customers,5,'A')"), /argument 2 must be string/);
  await assert.rejects(
    evaluateExpressionAsync(
      'FirstCtx(customers)',
      { owner: 'no-ctx', root, scope: root, capabilities: [] },
      caller,
      opts,
    ),
    /requires local capability 'ctx'/,
  );
});

function deferred() {
  let release;
  const signal = new Promise((resolve) => {
    release = resolve;
  });
  let entered;
  const seen = new Promise((resolve) => {
    entered = resolve;
  });
  const resolver = {
    getById: async () => {
      entered();
      await signal;
      return { parent: null, id: 'X' };
    },
  };
  return { resolver, seen, release };
}
test('async contextual leaf changes invalidate only reached reads; unrelated writes do not', async () => {
  const { root, john } = customersFixture();
  const one = deferred();
  const source = "FirstCtx(customers,'name') + TraverseEntity('X','records','parent','id')";
  const task = asyncEval(root, source, { entityResolver: one.resolver });
  await one.seen;
  john.getChild('name').setValue('Jonathan');
  one.release();
  await assert.rejects(task, /(read value changed|structural read|changed while awaiting)/);
  const two = deferred();
  const next = asyncEval(root, source, { entityResolver: two.resolver });
  await two.seen;
  root.addChild('unrelated', 11);
  two.release();
  assert.equal(await next, 'JonathanX');
});

test('async contextual reads ignore unrelated own values of structural collection nodes', async () => {
  const { root, customers, john } = customersFixture();
  const one = deferred();
  const expression = "FirstCtx(customers,'name') + TraverseEntity('X','records','parent','id')";
  const task = asyncEval(root, expression, { entityResolver: one.resolver });
  await one.seen;
  customers.setValue('IRRELEVANT OWN VALUE');
  john.setValue({ name: 'IRRELEVANT ROW SNAPSHOT' });
  one.release();
  assert.equal(await task, 'JohnX');
});

test('async FirstCtx observes initially empty -> nonempty selection, but not later unrelated siblings', async () => {
  const { root, customers } = customersFixture();
  const empty = root.addChild('empty');
  const one = deferred();
  const expression = "FirstCtx(empty,'name') ?? TraverseEntity('X','records','parent','id')";
  const task = asyncEval(root, expression, { entityResolver: one.resolver });
  await one.seen;
  empty.addChild('new').addChild('name', 'LATE');
  one.release();
  await assert.rejects(task, /(first child changed|structural read|changed while awaiting)/);

  const two = deferred();
  const existing = "FirstCtx(customers,'name') + TraverseEntity('X','records','parent','id')";
  const next = asyncEval(root, existing, { entityResolver: two.resolver });
  await two.seen;
  customers.addChild(2).addChild('name', 'New Last Child');
  two.release();
  assert.equal(await next, 'JohnX');
});

test('CTX2 context functions must not delegate node references to a remote ctx capability', async () => {
  const { root } = customersFixture();
  let sent = 0;
  const delegate = {
    capabilities: ['ctx'],
    async evaluateFunction() {
      sent++;
      return 'INCORRECT';
    },
  };
  await assert.rejects(
    evaluateExpressionAsync(
      'FirstCtx(customers)',
      { owner: 'remote', root, scope: root, capabilities: [], capabilityDelegate: delegate },
      caller,
      opts,
    ),
    /requires local capability 'ctx'/,
  );
  assert.equal(sent, 0);
});

test('context navigation is not allocated for scalar expressions or unreachable lazy branches', async () => {
  const { root } = customersFixture();
  let allocated = 0;
  const environment = {
    ...ctx2EvalEnvironment,
    createContextNavigation(...args) {
      allocated++;
      return ctx2EvalEnvironment.createContextNavigation(...args);
    },
  };
  const options = { environment };
  assert.equal(evaluateExpression('2 + 3', root, root, caller, options), 5);
  assert.equal(
    evaluateExpression('false ? FirstCtx(customers) : 5', root, root, caller, options),
    5,
  );
  assert.equal(
    await evaluateExpressionAsync(
      'false && FirstCtx(customers)',
      { owner: 'phase05', root, scope: root, capabilities: [] },
      caller,
      options,
    ),
    false,
  );
  assert.equal(allocated, 0);
  assert.equal(
    evaluateExpression('FirstCtx(customers)', root, root, caller, options),
    root.getChild('customers').getFirstChild(),
  );
  assert.equal(allocated, 1);
});

test('async contextual selection rejects reordered named collection and newly earlier FindCtx match', async () => {
  const { root } = make();
  const rows = root.addChild('rows');
  rows.populate(
    [
      { Id: 'A', name: 'John', status: 'active' },
      { Id: 'B', name: 'Mary', status: 'inactive' },
    ],
    false,
    undefined,
    'Id',
  );
  const source = "FirstCtx(rows,'name') + TraverseEntity('X','records','parent','id')";
  const one = deferred();
  const task = asyncEval(root, source, { entityResolver: one.resolver });
  await one.seen;
  rows.populate([
    { Id: 'B', name: 'Mary', status: 'inactive' },
    { Id: 'A', name: 'John', status: 'active' },
  ]);
  one.release();
  await assert.rejects(task, /(collection|structural|selection|changed while awaiting)/);
  const find =
    "FindCtx(rows,'status','active','name') + TraverseEntity('X','records','parent','id')";
  const two = deferred();
  const second = asyncEval(root, find, { entityResolver: two.resolver });
  await two.seen;
  rows.getChild('B').getChild('status').setValue('active');
  two.release();
  await assert.rejects(second, /(read value changed|collection|selection|changed while awaiting)/);
});
