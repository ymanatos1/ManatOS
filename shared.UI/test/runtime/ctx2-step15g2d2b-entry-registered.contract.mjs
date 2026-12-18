import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiSurfaceRuntime } from '../../dist/runtime/surface/ctx2-surface-runtime.js';
import { Ctx2UiEmbeddedRuntime } from '../../dist/runtime/surface/ctx2-embedded-runtime.js';
import { UiEmbeddedComponentRegistry } from '../../dist/runtime/component.js';
import { createUiSemanticLayoutNode } from '../../dist/runtime/layout/node.js';

function fixture() {
  const root = new Ctx2UiRoot({
    clientKind: 'ctx2-ui-test',
    clientVersion: '1.0',
    runtimeMode: 'test',
  });
  const surface = new Ctx2UiSurfaceRuntime(
    root,
    { host: 'popup', kind: 'generic', instanceId: 'entry-contract' },
    (nodes) => {
      nodes.control.addChild('invocation', undefined, null, 'ui-invocation');
      nodes.control.addChild('result', undefined, null, 'ui-result');
      nodes.data.addChild('value', 0);
    },
  );
  const registry = new UiEmbeddedComponentRegistry();
  let calls = 0;
  registry.register('entry-field', {
    dataPath: 'data.value',
    create: () => ({
      bindContext() {},
      populateLayout() {},
      handleAction(event) {
        calls++;
        return { type: 'field-copy', field: 'name', text: event.action };
      },
    }),
  });
  const embedded = new Ctx2UiEmbeddedRuntime(root.context, surface.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'field', '#field'),
  });
  root.context.mutate('consolidated', () =>
    embedded.mountRoot({ kind: 'entry-field', id: 'name' }),
  );
  embedded.attach(surface);
  return {
    root,
    surface,
    embedded,
    get calls() {
      return calls;
    },
    close() {
      embedded.dispose();
      surface.dispose();
      root.dispose();
    },
  };
}

test('G2D2B registered Field identity and action use only the real native owner', () => {
  const t = fixture();
  const path = t.embedded.findComponentPath((d) => d.kind === 'entry-field');
  assert.equal(path, t.surface.levelPath + '.layout');
  assert.equal(t.embedded.definitionAt(path)?.id, 'name');
  assert.equal(
    t.embedded.findComponentPath((d) => d.kind === 'missing'),
    null,
  );
  assert.equal(t.embedded.definitionAt(path + '.not-registered'), undefined);
  assert.deepEqual(
    t.embedded.dispatchAction({ type: 'action', action: 'copy' }, (d) => d.kind === 'entry-field'),
    [{ type: 'field-copy', field: 'name', text: 'copy' }],
  );
  assert.equal(t.calls, 1);
  assert.deepEqual(
    t.embedded.dispatchAction({ type: 'action', action: 'copy' }, (d) => d.kind === 'other'),
    [],
  );
  assert.equal(t.calls, 1);
  t.close();
  assert.equal(t.embedded.definitionAt(path), undefined);
  assert.throws(() => t.embedded.findComponentPath(() => true), /disposed|retired/i);
  assert.throws(
    () => t.embedded.dispatchAction({ type: 'action', action: 'copy' }, () => true),
    /disposed|retired/i,
  );
});

test('G2D2B native registered owner cannot outlive external CTX2 deletion', () => {
  const t = fixture();
  const path = t.embedded.findComponentPath(() => true);
  t.surface.dispose();
  assert.equal(t.embedded.definitionAt(path), undefined);
  assert.throws(
    () => t.embedded.dispatchAction({ type: 'action', action: 'copy' }, () => true),
    /disposed|retired/i,
  );
  assert.equal(t.calls, 0);
  t.root.dispose();
});
