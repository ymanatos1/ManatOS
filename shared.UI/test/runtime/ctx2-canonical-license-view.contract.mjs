import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
import { allSysBOUIMetadata } from '@manatos/shared/modern';

test('all clients share the same canonical main License view', () => {
  const ui = allSysBOUIMetadata['sys-licenses'];
  assert.equal(ui.defaultUIView, 'main');
  assert.deepEqual(
    ui.record.tabs
      .find((tab) => tab.id === 'contents')
      .content.slice(0, 4)
      .map((item) => item.kind),
    ['field', 'field', 'field', 'break'],
  );
  assert.equal(Object.hasOwn(ui.uiViews, 'canonical'), false);
  const root = new Ctx2UiRoot({
    clientKind: 'canonical-field-test',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  const entry = new Ctx2UiEntryPageRuntime(root, 'sys-licenses');
  try {
    assert.equal(
      entry.surface.nodes.state.getChild('entry')?.getChild('uiViewKey')?.getValue(),
      'main',
    );
  } finally {
    entry.dispose();
    root.dispose();
  }
});
