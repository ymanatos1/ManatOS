import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { Ctx2Host } from '../dist/context2/ctx2-host.js';
import { analyzeCtx2ExpressionDependencies as analyze } from '../dist/context2/ctx2-dependencies.js';
import { compileExpression } from '../dist/expressions/parser.js';

const fixture = () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot();
  const page = new Ctx2Host(ctx);
  root.addChild('runtime').addChild('entities').addChild('Customers');
  root.getChild('runtime').addChild('enums');
  root.addChild('entities').addChild('Customers');
  const level = page.createUiLevel({ host: 'page', kind: 'entry' });
  const data = level.getChild('data');
  data.populate({ current: { Quantity: 2, Price: 10, selectedId: 'A' } });
  return { ctx, root, page, level, data, scope: data.getNode('current') };
};
const paths = (p) => p.dependencies;
const hasWatch = (p, path, type, desc = false) =>
  p.watches.some((w) => w.path === path && w.eventType === type && w.includeDescendants === desc);

test('Step9 analysis: exact UI selectors and known static dependencies', () => {
  const { ctx, scope } = fixture();
  const p = analyze(ctx, scope, '#data.current.Quantity * #data.current.Price');
  assert.deepEqual(paths(p), [
    'ctx.ui.level.data.current.Quantity',
    'ctx.ui.level.data.current.Price',
  ]);
  assert.equal(p.diagnostics.length, 0);
  assert.ok(hasWatch(p, 'ctx.ui.level.data.current.Price', 'change'));
  assert.ok(hasWatch(p, 'ctx.ui.level.data.current', 'deleted'));
  assert.ok(!p.watches.some((w) => w.path === 'ctx' && w.includeDescendants));
});

test('Step9 analysis: source-sensitive root alias versus literal root member', () => {
  const { ctx, scope } = fixture();
  const p = analyze(ctx, scope, '$entities.Customers + $.entities.Customers');
  assert.deepEqual(paths(p), ['ctx.runtime.entities.Customers', 'ctx.entities.Customers']);
  assert.ok(hasWatch(p, 'ctx.runtime.entities.Customers', 'change'));
  assert.ok(hasWatch(p, 'ctx.entities.Customers', 'change'));
  const q = analyze(ctx, scope, '$["entities"].Customers');
  assert.deepEqual(paths(q), ['ctx.entities.Customers']);
});

test('Step9 analysis: dynamic selector observes bounded prefix and selector AST', () => {
  const { ctx, root, scope } = fixture();
  const rows = root.addChild('rows');
  rows.populate(
    [
      { Id: 'A', Amount: 7 },
      { Id: 'B', Amount: 9 },
    ],
    false,
    'consolidated',
    'Id',
  );
  const p = analyze(ctx, scope, '$.rows.(#data.current.selectedId).Amount');
  assert.deepEqual(paths(p), ['ctx.rows', 'ctx.ui.level.data.current.selectedId']);
  assert.ok(hasWatch(p, 'ctx.rows', 'change', true));
  assert.ok(hasWatch(p, 'ctx.rows', 'structure', true));
  assert.equal(p.diagnostics.length, 0);
});

test('Step9 analysis: name/index and quoted number remain separate', () => {
  const { ctx, root, scope } = fixture();
  const rows = root.addChild('rows');
  rows.populate(
    [
      { Id: '0', Amount: 10 },
      { Id: 'A', Amount: 20 },
    ],
    false,
    'consolidated',
    'Id',
  );
  const p = analyze(ctx, scope, '$.rows[0].Amount + $.rows["0"].Amount');
  assert.deepEqual(paths(p), ['ctx.rows[0].Amount', 'ctx.rows["0"].Amount']);
  assert.equal(p.diagnostics.length, 0);
});

test('Step9 analysis: lexical fallback watches nearer missing shadow and present undefined', () => {
  const { ctx, scope } = fixture();
  const field = scope.addChild('Total', 0),
    p = analyze(ctx, field, 'Price + Quantity');
  assert.deepEqual(paths(p), [
    'ctx.ui.level.data.current.Price',
    'ctx.ui.level.data.current.Quantity',
  ]);
  assert.ok(hasWatch(p, `${field.getPath()}.Price`, 'add'));
  field.addChild('Price', undefined);
  const q = analyze(ctx, field, 'Price');
  assert.deepEqual(paths(q), [`${field.getPath()}.Price`]);
  assert.equal(q.diagnostics.length, 0);
});

test('Step9 analysis: missing static prefixes are observed, unknown bare variables diagnosed', () => {
  const { ctx, scope } = fixture();
  const p = analyze(ctx, scope, '$.newBranch.Missing');
  assert.deepEqual(paths(p), ['ctx.newBranch.Missing']);
  assert.ok(hasWatch(p, 'ctx.newBranch', 'add'));
  assert.equal(p.diagnostics.length, 0);
  const q = analyze(ctx, scope, 'CompletelyUnknown');
  assert.deepEqual(q.dependencies, []);
  assert.ok(q.diagnostics[0].message.includes('CompletelyUnknown'));
  assert.ok(q.diagnostics[0].message.includes('expression'));
  assert.ok(!q.watches.some((w) => w.includeDescendants));
});

test('Step9 analysis: ctx-capable functions declare explicit implicit paths', () => {
  const { ctx, scope } = fixture();
  const p = analyze(ctx, scope, 'CurrentUiLevel()');
  assert.deepEqual(paths(p), ['ctx.ui.level']);
  assert.ok(hasWatch(p, 'ctx.ui.level', 'change', true));
});

test('Step9 analysis: compiled AST, foreign owner, unresolved selector', () => {
  const { ctx, scope } = fixture(),
    compiled = compileExpression('#data.current.Price');
  assert.deepEqual(paths(analyze(ctx, scope, compiled)), ['ctx.ui.level.data.current.Price']);
  assert.throws(() => analyze(new Ctx2(), scope, '$.a'), /this tree/);
  const outsider = ctx.getRoot().addChild('outside');
  const unresolved = analyze(ctx, outsider, '#data.value');
  assert.equal(unresolved.dependencies.length, 0);
  assert.ok(unresolved.diagnostics[0].message.includes('#data.value'));
});

test('Step9 API: public shared context2 entry exposes original nodes and dependency bridge', async () => {
  const api = await import('@manatos/shared/context2');
  assert.strictEqual(api.Ctx2, Ctx2);
  assert.equal(typeof api.Ctx2Host, 'function');
  assert.strictEqual(api.analyzeCtx2ExpressionDependencies, analyze);
  assert.equal(typeof api.observeCtx2ExpressionDependencies, 'function');
});

test('Step9 analysis: optional unresolved lexical first member is not an error', () => {
  const { ctx, scope } = fixture(),
    p = analyze(ctx, scope, 'Maybe?.Amount');
  assert.equal(p.diagnostics.length, 0);
  assert.deepEqual(p.dependencies, []);
  assert.ok(p.watches.some((w) => w.path === `${scope.getPath()}.Maybe` && w.eventType === 'add'));
});

test('Step9 analysis: custom ctx-capable AST requires its declared function registry', () => {
  const { ctx, scope } = fixture();
  const functions = {
    CustomCtx: {
      name: 'CustomCtx',
      capability: 'ctx',
      rootDependencies: ['ctx.ui.level.data'],
      signature: { text: 'CustomCtx()', minArguments: 0, maxArguments: 0 },
      evaluate: () => null,
    },
  };
  const compiled = compileExpression('CustomCtx()', { functions });
  assert.throws(() => analyze(ctx, scope, compiled), /compilation registry/);
  const p = analyze(ctx, scope, compiled, { functions });
  assert.deepEqual(p.dependencies, ['ctx.ui.level.data']);
  assert.ok(p.watches.some((w) => w.path === 'ctx.ui.level.data' && w.includeDescendants));
});

test('Step9 correction: synthetic entity expansion follows AST, not a false $entity shorthand', () => {
  const { ctx, root, scope, level } = fixture();
  root
    .getChild('entities')
    .getChild('Customers')
    .populate({
      Name: 'Customer Name',
      metadata: { fieldDefinition: { Name: { label: 'Customer' } } },
    });
  scope.addChild('entityName', 'Customers');
  level.getChild('control').addChild('entityName', 'Customers');
  const cases = [
    ['$entity.Name', 'ctx.ui.level.data.current.entityName'],
    ['$entity-fields.Name', 'ctx.ui.level.data.current.entityName'],
    ['$level-entity.Name', 'ctx.ui.level.control.entityName'],
    ['$level-entity-fields.Name', 'ctx.ui.level.control.entityName'],
  ];
  for (const [expression, selector] of cases) {
    const p = analyze(ctx, scope, expression);
    assert.ok(
      p.dependencies.includes('ctx.entities'),
      `${expression}: ${JSON.stringify(p.dependencies)}`,
    );
    assert.ok(p.dependencies.includes(selector), `${expression}: selector dependency`);
    assert.ok(
      hasWatch(p, 'ctx.entities', 'change', true),
      `${expression}: watches entities subtree`,
    );
    assert.equal(p.diagnostics.length, 0, `${expression}: ${JSON.stringify(p.diagnostics)}`);
    assert.ok(
      !p.watches.some((w) => w.path === 'ctx.entity'),
      `${expression}: no erroneous singular root`,
    );
  }
  assert.deepEqual(paths(analyze(ctx, scope, '$entities.Customers')), [
    'ctx.runtime.entities.Customers',
  ]);
  assert.deepEqual(paths(analyze(ctx, scope, '$.entities.Customers')), ['ctx.entities.Customers']);
});

test('Step9 correction: explicit dynamic root requires an intentional subtree observation', () => {
  const { ctx, scope } = fixture();
  const p = analyze(ctx, scope, '$.(#data.current.selectedId).Name');
  assert.deepEqual(paths(p), ['ctx', 'ctx.ui.level.data.current.selectedId']);
  assert.equal(p.diagnostics.length, 0);
  for (const type of ['change', 'add', 'deleted', 'structure'])
    assert.ok(hasWatch(p, 'ctx', type, true), `root ${type}`);
  const unknown = analyze(ctx, scope, 'SomeUnknownVariable');
  assert.ok(unknown.diagnostics.some((d) => d.variable === 'SomeUnknownVariable'));
  assert.ok(!unknown.watches.some((w) => w.path === 'ctx' && w.includeDescendants));
});

test('Step9 correction: explicit CTX function rootDependencies ctx creates real root watch', () => {
  const { ctx, scope } = fixture();
  const functions = {
    RootCtx: {
      name: 'RootCtx',
      capability: 'ctx',
      rootDependencies: ['ctx'],
      signature: { text: 'RootCtx()', minArguments: 0, maxArguments: 0 },
      evaluate: () => null,
    },
  };
  const p = analyze(ctx, scope, 'RootCtx()', { functions });
  assert.deepEqual(paths(p), ['ctx']);
  assert.equal(p.diagnostics.length, 0);
  for (const type of ['change', 'add', 'deleted', 'structure'])
    assert.ok(hasWatch(p, 'ctx', type, true));
});
