/** Step 15E3: native semantic Entry composition and physical record ownership. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
import { uiEntryRelatedCollectionsInspectPath } from '../../dist/components/entry/EntrySections.js';

const create = () =>
  new Ctx2UiRoot({ clientKind: 'entry-page-test', clientVersion: '1', runtimeMode: 'test' });
test('15E3 native Entry semantic tree is mounted on its typed record owner', () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(
      root,
      'sys-users',
      {
        original: { name: 'Alice' },
        current: { name: 'Alice' },
      },
      { invocation: { purpose: 'edit' }, permissions: { update: true } },
    );
    assert.equal(page.isActive, true);
    assert.equal(page.records.field('current', 'name').getKind(), 'field');
    assert.equal(page.surface.nodes.layout.getKind(), 'ui-layout');
    assert.equal(page.surface.nodes.layout.getChild('Entry').getValue().kind, 'component');
    assert.equal(
      page.surface.nodes.layout.getChild('Entry').getChild('EntryTabs').getKind(),
      'ui-layout-node',
    );
    assert.ok(
      page.surface.nodes.layout.getChild('Entry').getChild('EntryTabs').getChild('generalTab'),
    );
    page.records.writeCurrent('name', 'Bob');
    assert.equal(page.records.snapshot('current').name, 'Bob');
  } finally {
    page?.dispose();
    root.dispose();
  }
});
test('15E3 embedded Entry parent owns nested popup cleanup without retiring parent', () => {
  const root = create();
  let parent, child;
  try {
    parent = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'edit' },
      permissions: { update: true },
    });
    child = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      host: 'popup',
      parent: parent.surface,
    });
    assert.equal(child.surface.levelPath, parent.surface.levelPath + '.level');
    assert.equal(child.isActive, true);
    child.dispose();
    assert.equal(parent.isActive, true);
  } finally {
    child?.dispose();
    parent?.dispose();
    root.dispose();
  }
});
test('15E3 published Entry uses the real registered typed field and actions, no raw model owner', () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(
      root,
      'sys-users',
      {
        original: { name: 'Original', role: 'user' },
        current: { name: 'Current', role: 'user' },
      },
      { invocation: { purpose: 'edit' }, permissions: { update: true } },
    );
    const layout = page.surface.nodes.layout;
    const general = layout.getChild('Entry')?.getChild('EntryTabs')?.getChild('generalTab');
    assert.equal(general?.getChild('name')?.getValue().kind, 'field-string');
    assert.equal(general?.getChild('role')?.getValue().kind, 'field-enum');
    assert.equal(
      layout.getChild('Entry')?.getChild('actions')?.getChild('save')?.getValue().kind,
      'action',
    );
    assert.equal(page.records.branch('current').getValue(), undefined);
    assert.equal(page.records.field('original', 'name').getValue(), 'Original');
    assert.equal(page.records.field('current', 'name').getValue(), 'Current');
    assert.equal(
      page.surface.nodes.state.getChild('fields').getChild('name').getKind(),
      'ui-field-state',
    );
  } finally {
    page?.dispose();
    root.dispose();
  }
});
test('15E3 repeated native owner rejects without changing first Entry graph', () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users');
    const level = page.surface.nodes.level;
    assert.throws(() => new Ctx2UiEntryPageRuntime(root, 'sys-users'), /occupied|already active/i);
    assert.strictEqual(root.context.getNode(page.surface.levelPath), level);
    assert.equal(page.isActive, true);
  } finally {
    page?.dispose();
    root.dispose();
  }
});
test('15E3 forbidden metadata and invalid records fail without publishing a root', () => {
  const root = create();
  try {
    assert.throws(() => new Ctx2UiEntryPageRuntime(root, '__proto__'), /Unknown/i);
    assert.throws(
      () =>
        new Ctx2UiEntryPageRuntime(root, 'sys-users', {
          original: { name: 'A' },
          current: { injected: 'bad' },
        }),
      /Unknown|unsafe/i,
    );
    assert.equal(root.context.getNode('ctx.ui.level'), null);
    const page = new Ctx2UiEntryPageRuntime(root, 'sys-users');
    assert.equal(page.isActive, true);
    page.dispose();
  } finally {
    root.dispose();
  }
});
test('15E3 physical owner retirement disposes embedded and blocks stale current writes', () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', {
      original: { name: 'A' },
      current: { name: 'A' },
    });
    const current = page.records.field('current', 'name');
    page.surface.nodes.level.delete();
    assert.equal(page.isActive, false);
    assert.equal(page.embedded.isDisposed, true);
    assert.throws(() => current.setValue('stale'), /retir|delet/i);
    assert.throws(() => page.records.writeCurrent('name', 'stale'), /retir/i);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('native Entry embedded owners retain real DOM selectors for tabs, actions and their layouts', () => {
  const root = create();
  const page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
    invocation: { purpose: 'edit' },
  });
  try {
    const entry = page.surface.nodes.layout.getChild('Entry');
    assert.equal(entry.getValue().domSelector, '[data-entry-layout="Entry"]');
    assert.equal(entry.getChild('EntryTabs').getValue().domSelector, '[data-entry-layout="Tabs"]');
    assert.equal(entry.getChild('actions').getValue().domSelector, '[data-entry-layout="Actions"]');
    const tab = entry.getChild('EntryTabs').getChild('generalTab');
    assert.equal(tab.getValue().domSelector, '[data-entry-tab-index="0"]');
    const firstField = tab
      .getChildren()
      .find((node) => node.getValue()?.domSelector?.startsWith('[data-entry-layout-id='));
    assert.ok(firstField, 'registered Entry layout items have physical selectors');
    assert.equal(firstField.getKind(), 'ui-layout-node');
  } finally {
    page.dispose();
    root.dispose();
  }
});

test('Entry Page header publishes visible Page chrome and its tools; Popup status ownership stays internal', () => {
  const root = create();
  let page;
  let popup;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, { host: 'page' });
    const header = page.surface.nodes.layout.getChild('Entry').getChild('header');
    const chrome = '.page-main > .page-title';
    assert.equal(header.getValue().domSelector, chrome);
    assert.equal(header.getChild('title').getValue().domSelector, `${chrome} .surface-title-copy`);
    const tools = header.getChild('tools');
    assert.equal(tools.getValue().domSelector, `${chrome} .surface-title-actions`);
    assert.equal(
      tools.getChild('view').getValue().domSelector,
      `${chrome} .manatos-entry-ui-view-selector`,
    );
    assert.match(tools.getChild('debugger').getValue().domSelector, /popup-debugger-pair/);
    assert.match(tools.getChild('debugger').getValue().domSelector, /surface-title-debugger-tools/);
    assert.equal(header.getChild('status').getValue().domSelector, '[data-entry-layout="Header"]');
    assert.equal(
      page.surface.nodes.layout.getChild('Entry').getChild('EntryTabs').getKind(),
      'ui-layout-node',
    );
    popup = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      host: 'popup',
      parent: page.surface,
    });
    const popupHeader = popup.surface.nodes.layout.getChild('Entry').getChild('header');
    assert.equal(popupHeader.getValue().domSelector, '[data-entry-layout="Header"]');
    assert.equal(popupHeader.getChildren().length, 0, 'Popup remains in its own chrome');
  } finally {
    popup?.dispose();
    page?.dispose();
    root.dispose();
  }
});

// Each related collection is a value member, not a CTX2 child. Both modern
// inspect actions must select this one real node for pages and nested popups.
test('R1 inspection identifies the business Entry physical collection node, never a phantom key child', async () => {
  const root = create();
  let page;
  let popup;
  const recordId = '123e4567-e89b-42d3-a456-426614174000';
  const port = {
    async request(req) {
      if (req.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
      if (req.kind === 'sysbo.entry')
        return { id: recordId, name: 'Parent', principalType: 'Person' };
      throw new Error(`Unexpected request: ${req.kind}`);
    },
  };
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
      invocation: { purpose: 'view', recordId },
      resourcePort: port,
    });
    popup = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
      invocation: { purpose: 'view', recordId },
      host: 'popup',
      parent: page.surface,
      resourcePort: port,
    });
    for (const entry of [page, popup]) {
      const path = uiEntryRelatedCollectionsInspectPath(entry.levelPath);
      const node = root.context.getNode(path);
      assert.ok(node, 'Inspect must resolve an existing physical CTX2 node');
      assert.strictEqual(node, entry.surface.nodes.data.getChild('relatedCollections'));
      assert.equal(root.context.getNode(`${path}.licenses`), null);
    }
  } finally {
    popup?.dispose();
    page?.dispose();
    root.dispose();
  }
});

test('R1 related List expression retains recovery for incomplete, loading, and failed collections', async () => {
  const { uiEntryHideEmptyRelatedToolbarActions } =
    await import('../../dist/components/entry/EntrySections.js');
  const base = { complete: true, loading: false, error: null, rows: [] };
  assert.equal(uiEntryHideEmptyRelatedToolbarActions(base), true);
  for (const resource of [
    { ...base, loading: true },
    { ...base, complete: false },
    { ...base, error: 'unavailable' },
    { ...base, rows: [{ id: 'x' }] },
    null,
  ])
    assert.equal(uiEntryHideEmptyRelatedToolbarActions(resource), false);
});
