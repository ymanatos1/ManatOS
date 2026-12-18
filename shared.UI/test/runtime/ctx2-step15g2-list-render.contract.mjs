/** G2A EJS renderer handoff — actual native/legacy List business projection parity. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiListRuntime } from '../../dist/components/list/Ctx2ListRuntime.js';
import { UiListPageRuntime } from '../../dist/components/list/ListPageRuntime.js';
import { ContextTreeRuntime } from '@manatos/shared';
import {
  allManatOSObjectMetadata,
  entryPresentationFieldKeys,
  entryRepresentationRuntime,
  MANATOS_COMPANY,
  resolveEntryRepresentation,
} from '@manatos/shared/modern';
import { createUiFieldBehavior } from '../../dist/components/fields/registry.js';
import { registerUiBrowserPlatformReader } from '../../dist/browser/ui-platform-request.js';
import { uiListResolvedColumns } from '../../dist/components/list/ListMetadata.js';

const root = () =>
  new Ctx2UiRoot({ clientKind: 'G2-EJS', clientVersion: '1', runtimeMode: 'test' });

test('15G2 native List exposes the exact field formatter requested by the existing EJS renderer', () => {
  const nativeRoot = root();
  const legacyTree = new ContextTreeRuntime({ ui: {} });
  const native = new Ctx2UiListRuntime(nativeRoot, 'sys-users');
  const legacy = new UiListPageRuntime(legacyTree, 'sys-users');
  try {
    assert.equal(typeof native.fieldBehaviorForColumn, 'function');
    const view = native.level.state.list.view;
    assert.equal(view, legacy.level.state.list.view);
    for (let i = 0; i < 10; i++) {
      const expected = legacy.fieldBehaviorForColumn(i);
      const observed = native.fieldBehaviorForColumn(i);
      assert.equal(Boolean(observed), Boolean(expected), `column ${i} availability`);
      if (expected)
        assert.equal(observed?.constructor, expected.constructor, `column ${i} formatter type`);
    }
    assert.equal(native.fieldBehaviorForColumn(999), undefined);
  } finally {
    legacy.dispose();
    native.dispose();
    nativeRoot.dispose();
  }
});

test('15G2 native renderer receives one physical owner and no legacy context when subscribing', () => {
  const nativeRoot = root();
  const native = new Ctx2UiListRuntime(nativeRoot, 'sys-users');
  const owner = native.surface.nodes.level;
  let calls = 0;
  const unsubscribe = native.subscribe(() => calls++);
  try {
    assert.strictEqual(nativeRoot.context.getNode(native.levelPath), owner);
    assert.equal(owner.getValue(), undefined, 'no raw mirrored List surface');
    assert.equal(native.level.control.kind, 'list');
    assert.equal(native.level.data.listModel.selectedIds.length, 0);
    native.setFiltersVisible(true);
    assert.equal(native.level.state.list.filtersVisible, true);
    assert.ok(calls > 0, 'native EJS presentation can subscribe to List owner');
    assert.strictEqual(native.surface.nodes.level, owner);
  } finally {
    unsubscribe();
    native.dispose();
    nativeRoot.dispose();
  }
});

for (const view of [undefined, 'simple']) {
  test(`R1 List opening view agrees across invocation, state and query descriptor: ${view ?? 'main'}`, () => {
    const nativeRoot = root();
    const legacyTree = new ContextTreeRuntime({ ui: {} });
    const resourcePort = { request: () => new Promise(() => {}) };
    const invocation = view ? { presentation: { view } } : {};
    const expected = view ?? 'main';
    let native;
    let legacy;
    let popup;
    try {
      native = new Ctx2UiListRuntime(nativeRoot, 'sys-users', resourcePort, { invocation });
      legacy = new UiListPageRuntime(legacyTree, 'sys-users', resourcePort, { invocation });
      popup = new Ctx2UiListRuntime(nativeRoot, 'sys-users', resourcePort, {
        host: 'popup',
        parent: native.surface,
        invocation: { ...invocation, behavior: { selection: 'single' } },
      });
      for (const list of [native, legacy, popup]) {
        assert.equal(list.level.control.invocation.presentation.view, expected);
        assert.equal(list.level.state.list.view, expected);
        assert.equal(list.level.data.listModel.definition.viewKey, expected);
        assert.deepEqual(
          list.level.data.listModel.definition.columns.map((column) => column.field),
          uiListResolvedColumns('sys-users', expected).map((column) => column.field),
        );
      }
      assert.equal(
        native.surface.nodes.control.getNode('.invocation.presentation.view').getValue(),
        expected,
      );
      native.setView(expected === 'main' ? 'simple' : 'main');
      assert.equal(native.level.control.invocation.presentation.view, expected);
      assert.equal(native.level.data.listModel.definition.viewKey, native.level.state.list.view);
    } finally {
      popup?.dispose();
      legacy?.dispose();
      native?.dispose();
      nativeRoot.dispose();
    }
  });
}

test('R1 invalid opening view rejects before mounting a List', () => {
  const nativeRoot = root();
  const legacyTree = new ContextTreeRuntime({ ui: {} });
  const invocation = { presentation: { view: 'missing-view' } };
  try {
    assert.throws(
      () => new Ctx2UiListRuntime(nativeRoot, 'sys-users', undefined, { invocation }),
      /Unknown list UI view/,
    );
    assert.equal(nativeRoot.context.getNode('ctx.ui.level'), null);
    assert.throws(
      () => new UiListPageRuntime(legacyTree, 'sys-users', undefined, { invocation }),
      /Unknown list UI view/,
    );
  } finally {
    nativeRoot.dispose();
  }
});

const ownId = '11111111-1111-4111-8111-111111111111';
const referenceId = '22222222-2222-4222-8222-222222222222';
const image = (revision) => ({ revision, contentType: 'image/png' });

for (const platform of MANATOS_COMPANY.platforms) {
  test(`Entry prefixes use the active metadata on ${platform.id} List pages and selectors`, () => {
    const nativeRoot = root();
    const unregister = registerUiBrowserPlatformReader(() => nativeRoot.currentPlatformId);
    let list;
    try {
      nativeRoot.selectPlatform(platform);
      for (const entityKey of ['sys-users', 'sys-principals']) {
        const users = entityKey === 'sys-users';
        list = new Ctx2UiListRuntime(nativeRoot, entityKey);
        const primary = nativeRoot.entityMetadata(entityKey).primaryField;
        const columns = uiListResolvedColumns(
          entityKey,
          list.level.state.list.view,
          'EN',
          nativeRoot,
        );
        const behavior = list.fieldBehaviorForColumn(
          columns.findIndex((column) => column.field === primary),
        );
        assert.ok(behavior?.isPrimaryField);
        const row = {
          id: ownId,
          name: '<own label>',
          fullName: 'Different display name',
          role: 'Superuser',
          principalType: 'Company',
          photo: image('own revision'),
        };
        for (const language of ['EN', 'EL']) {
          const normal = behavior.formatHtml(row.name, language, row, {}, true);
          const selector = behavior.formatSelectorHtml(row.name, language, row);
          for (const html of [normal, selector]) {
            assert.match(html, /&lt;own label&gt;/);
            assert.doesNotMatch(html, /Different display name/);
            assert.ok(html.includes(`/picture/${entityKey}/${ownId}/photo?`));
            assert.match(html, /variant=thumbnail/);
            assert.match(html, /revision=own\+revision/);
            assert.ok(html.includes(`platformId=${platform.id}`));
            const icons = html.match(/<i\b[^>]*>/g) ?? [];
            assert.equal(icons.length, users ? 1 : 2);
            assert.ok(html.lastIndexOf('<i ') < html.indexOf('<img '));
            assert.ok(html.indexOf('<img ') < html.indexOf('&lt;own label&gt;'));
          }
          assert.ok(normal.includes(`href="/bo/${entityKey}/${ownId}"`));
          assert.match(normal, /data-uis-entry-own-link/);
          assert.doesNotMatch(selector, /<a\b/);
          const ordinary = createUiFieldBehavior(entityKey, 'description', nativeRoot);
          assert.equal(ordinary.formatHtml('plain', language, row), 'plain');
          for (const photo of [null, { pending: true }, 'javascript:alert(1)', '//other.test/a']) {
            assert.doesNotMatch(
              behavior.formatHtml(row.name, language, { ...row, photo }, {}, true),
              /<img\b/,
            );
          }
        }
        if (!users) {
          const reference = createUiFieldBehavior(entityKey, 'parentId', nativeRoot);
          const related = {
            id: referenceId,
            name: 'Parent',
            principalType: 'Company',
            photo: image('target'),
          };
          const references = { [entityKey]: [related] };
          const html = reference.formatHtml(referenceId, 'EN', row, references);
          assert.ok(html.includes(`/picture/${entityKey}/${referenceId}/photo?`));
          assert.ok(html.includes(`href="/bo/${entityKey}/${referenceId}"`));
          assert.doesNotMatch(html, /own revision|data-uis-entry-own-link/);
          assert.equal((html.match(/<i\b[^>]*>/g) ?? []).length, 2);
          assert.match(html, /Parent/);
        }
        list.dispose();
        list = undefined;
      }
    } finally {
      list?.dispose();
      unregister();
      nativeRoot.dispose();
    }
  });
}

test('Entry prefix declarations control the primary Field, image and runtime classification without conventions', () => {
  const nativeRoot = root();
  try {
    const original = nativeRoot.entityMetadata('sys-users');
    const metadata = {
      ...original,
      primaryField: 'fullName',
      entry: { ...original.entry, image: { field: 'portrait' }, type: { field: 'role' } },
      fieldDefinition: {
        ...original.fieldDefinition,
        portrait: { ...original.fieldDefinition.photo, key: 'portrait' },
      },
    };
    const runtime = {
      entityMetadata: (key) => (key === 'sys-users' ? metadata : nativeRoot.entityMetadata(key)),
      entityUIMetadata: (key) => nativeRoot.entityUIMetadata(key),
      enumItems: (key) =>
        nativeRoot.enumItems(key)?.map((item) => ({ ...item, icon: 'star-fill' })) ?? null,
    };
    const row = {
      id: ownId,
      name: 'Username',
      fullName: 'Display name',
      role: 'Superuser',
      photo: image('wrong'),
      portrait: image('right'),
    };
    const primary = createUiFieldBehavior('sys-users', 'fullName', runtime);
    assert.equal(primary.isPrimaryField, true);
    const formatted = primary.formatHtml(row.fullName, 'EN', row, {}, true);
    assert.match(formatted, /bi-star-fill/);
    assert.match(formatted, /portrait\?variant=thumbnail&amp;revision=right/);
    assert.doesNotMatch(formatted, /photo\?|revision=wrong/);
    assert.match(formatted, /Display name/);
    const nonPrimary = createUiFieldBehavior('sys-users', 'name', runtime);
    assert.equal(nonPrimary.isPrimaryField, false);
    assert.equal(nonPrimary.formatHtml(row.name, 'EN', row), 'Username');
    const reference = createUiFieldBehavior('sys-principals', 'userId', runtime);
    const linked = reference.formatHtml(ownId, 'EN', { id: referenceId }, { 'sys-users': [row] });
    assert.match(linked, /bi-star-fill/);
    assert.match(linked, /portrait\?variant=thumbnail&amp;revision=right/);
    assert.match(linked, /Display name/);
    assert.doesNotMatch(linked, /data-uis-entry-own-link/);
    runtime.enumItems = () => null;
    const missing = createUiFieldBehavior('sys-users', 'fullName', runtime);
    assert.equal(
      (missing.formatHtml(row.fullName, 'EN', row, {}, true).match(/<i\b[^>]*>/g) ?? []).length,
      1,
    );
  } finally {
    nativeRoot.dispose();
  }
});

test('Entry type metadata is opt-in in resolution and runtime projection, including legacy callers', () => {
  const users = allManatOSObjectMetadata['sys-users'];
  const metadata = {
    ...users,
    fieldDefinition: {
      ...users.fieldDefinition,
      type: { ...users.fieldDefinition.role, key: 'type' },
    },
  };
  const row = { id: ownId, name: 'User', type: 'Superuser' };
  const representation = resolveEntryRepresentation(metadata, null, row);
  assert.equal(representation.typeIcon, null);
  assert.equal(entryRepresentationRuntime(metadata, null).type, null);
  assert.ok(!entryPresentationFieldKeys(metadata).includes('type'));
});
