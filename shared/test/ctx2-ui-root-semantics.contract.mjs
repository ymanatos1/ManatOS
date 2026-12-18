import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { Ctx2Host } from '../dist/context2/ctx2-host.js';

const options = { clientKind: 'ctx2-native-ui', clientVersion: '1', runtimeMode: 'test' };

test('15A native UI root assigns immutable UI semantics to actual physical nodes', () => {
  const ctx = new Ctx2(undefined, null, 'context-root');
  const host = new Ctx2Host(ctx);
  host.initializeUiRoot(options);
  for (const [path, kind] of Object.entries({
    ctx: 'context-root',
    'ctx.system': 'system-context',
    'ctx.company': 'company-context',
    'ctx.runtime': 'runtime-context',
    'ctx.runtime.subsystems': 'subsystems-context',
    'ctx.runtime.enums': 'enums-context',
    'ctx.runtime.entities': 'entities-context',
    'ctx.runtime.user': 'user-context',
  }))
    assert.equal(ctx.getNode(path)?.getKind(), kind, path);
  for (const [collection, kind] of [
    ['subsystems', 'subsystem'],
    ['entities', 'entity'],
    ['enums', 'enum'],
  ]) {
    const nodes = ctx.getNode('ctx.runtime.' + collection).getChildren();
    assert.ok(nodes.length > 0, collection);
    for (const node of nodes) assert.equal(node.getKind(), kind, node.getPath());
  }
  assert.deepEqual(
    ctx
      .getRoot()
      .getChildren()
      .map((node) => node.getName()),
    ['system', 'company', 'runtime', 'flow'],
  );
  assert.equal(ctx.getNode('ctx.ui'), null);
  assert.strictEqual(ctx.getNode('$user'), ctx.getNode('ctx.runtime.user'));
  assert.strictEqual(ctx.getNode('$entities'), ctx.getNode('ctx.runtime.entities'));
  assert.strictEqual(ctx.getNode('$enums'), ctx.getNode('ctx.runtime.enums'));
});

test('15A native UI metadata change does not silently alter API root construction', () => {
  const host = new Ctx2Host();
  host.initializeApiRoot({ ...options, clientKind: 'api' });
  const ctx = host.getContext();
  assert.deepEqual(
    ctx
      .getRoot()
      .getChildren()
      .map((node) => node.getName()),
    ['system', 'company', 'api'],
  );
  assert.equal(ctx.getNode('ctx.runtime.user'), null);
  assert.equal(ctx.getNode('ctx.system').getKind(), null);
  assert.equal(ctx.getNode('$entities'), null);
});
