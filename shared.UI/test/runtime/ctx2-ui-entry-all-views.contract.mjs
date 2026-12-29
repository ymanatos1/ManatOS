import test from 'node:test';
import assert from 'node:assert/strict';
import { allSysBOMetadata, allSysBOUIMetadata, resolveSysBOUIView } from '@manatos/shared/modern';
import { uiEntryTabs } from '../../dist/components/entry/EntryMetadata.js';
import { uiEntryUIViewOptions } from '../../dist/components/entry/EntryViews.js';

/** Every offered Entry view must resolve without a renderer-specific legacy adapter. */
test('all declared Entry views resolve their layouts for every Entry mode', () => {
  let checked = 0;
  for (const [entityKey, metadata] of Object.entries(allSysBOUIMetadata)) {
    if (
      !Object.hasOwn(allSysBOMetadata, entityKey) ||
      allSysBOMetadata[entityKey].exposure === 'internal'
    )
      continue;
    const defaultView = resolveSysBOUIView(metadata).key;
    assert.ok(metadata.uiViews?.[defaultView], `${entityKey}: missing default view`);
    for (const mode of ['view', 'edit', 'create']) {
      for (const option of uiEntryUIViewOptions(entityKey, defaultView, mode)) {
        assert.doesNotThrow(
          () =>
            uiEntryTabs(entityKey, 'EN', {
              mode,
              viewKey: option.key,
              permissions: { read: true, update: true, create: true },
              record: {},
            }),
          `${entityKey}:${option.key}:${mode}`,
        );
        checked++;
      }
    }
  }
  assert.ok(checked > 0);
});
