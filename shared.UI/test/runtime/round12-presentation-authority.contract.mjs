import test from 'node:test';
import assert from 'node:assert/strict';
import { MANATOS_COMPANY, resolvePlatform } from '@manatos/shared/modern';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { createUiFieldBehavior } from '../../dist/components/fields/registry.js';
import { pictureEditorPolicy } from '../../dist/components/picture/PictureEditor.js';
import {
  uiReadonlyObjectRows,
  uiReadonlyObjectPopupDefinition,
} from '../../dist/components/entry/ReadonlyObject.js';

const options = { clientKind: 'round12-audit', clientVersion: '1.0', runtimeMode: 'test' };
const platform = (key) => resolvePlatform(MANATOS_COMPANY, key);

test('only the canonical physical ui-metadata exists after platform transitions', () => {
  const root = new Ctx2UiRoot(options);
  for (const selected of [platform('protocrm'), platform('panoptes'), null]) {
    root.selectPlatform(selected);
    for (const entity of root.context.getNode('ctx.runtime.entities').getChildren()) {
      assert.equal(entity.getChild('uiMetadata'), null);
      if (root.entityUIMetadata(entity.getChild('key').getValue())) {
        assert.ok(entity.getChild('ui-metadata'));
      }
    }
  }
  root.dispose();
});

test('field behavior reads both BO and presentation from its owner, rejecting absent platform entities', () => {
  const root = new Ctx2UiRoot(options);
  root.selectPlatform(platform('protocrm'));
  assert.ok(createUiFieldBehavior('sys-applications', 'name', root));
  assert.throws(
    () => createUiFieldBehavior('sys-guards', 'name', root),
    /Unknown or unavailable Field/,
  );
  root.selectPlatform(platform('panoptes'));
  assert.ok(createUiFieldBehavior('sys-guards', 'name', root));
  assert.throws(
    () => createUiFieldBehavior('sys-applications', 'name', root),
    /Unknown or unavailable Field/,
  );
  root.dispose();
});

test('value-object popup and picture policies depend on the effective runtime, not static fallback', () => {
  const root = new Ctx2UiRoot(options);
  root.selectPlatform(platform('panoptes'));
  assert.ok(
    uiReadonlyObjectRows('external-identities', { id: 'a', provider: 'Google' }, 'EN', root),
  );
  assert.ok(uiReadonlyObjectPopupDefinition('external-identities', root));
  const noUi = {
    entityMetadata: (key) => root.entityMetadata(key),
    entityUIMetadata: () => null,
    enumItems: (key) => root.enumItems(key),
  };
  assert.deepEqual(uiReadonlyObjectRows('external-identities', { id: 'a' }, 'EN', noUi), []);
  const normal = pictureEditorPolicy('sys-users', 'photo', root);
  const custom = {
    entityUIMetadata: (key) => ({
      ...root.entityUIMetadata(key),
      record: {
        ...root.entityUIMetadata(key).record,
        fieldOverrides: { photo: { presentation: { pictureEditor: { maxSourceBytes: 12345 } } } },
      },
    }),
  };
  assert.equal(pictureEditorPolicy('sys-users', 'photo', custom).maxSourceBytes, 12345);
  assert.ok(normal.maxSourceBytes >= 12345);
  root.dispose();
});
