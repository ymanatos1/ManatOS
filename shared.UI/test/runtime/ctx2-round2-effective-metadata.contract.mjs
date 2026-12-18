import test from 'node:test';
import assert from 'node:assert/strict';
import { MANATOS_COMPANY, resolvePlatform } from '@manatos/shared/modern';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import {
  uiListResolvedColumns,
  uiListAvailableViews,
} from '../../dist/components/list/ListMetadata.js';
import { uiEntryUIViewOptions } from '../../dist/components/entry/EntryViews.js';
import { uiEntryRelatedCollection } from '../../dist/components/entry/EntrySections.js';

const options = { clientKind: 'round2-contract', clientVersion: '1.0', runtimeMode: 'test' };
const platform = (key) => resolvePlatform(MANATOS_COMPANY, key);

test('native UI readers use the selected physical runtime for BO, UI, views and related collections', () => {
  const root = new Ctx2UiRoot(options);
  root.selectPlatform(platform('protocrm'));
  assert.equal(root.entityMetadata('sys-applications')?.key, 'sys-applications');
  assert.equal(root.entityUIMetadata('sys-applications')?.key, 'sys-applications');
  assert.equal(root.entityMetadata('sys-guards'), null);
  assert.equal(root.entityUIMetadata('sys-guards'), null);
  assert.equal(root.entityUIMetadata('does-not-exist'), null);
  assert.ok(uiListResolvedColumns('sys-applications', 'main', 'EN', root).length > 0);
  assert.deepEqual(uiListResolvedColumns('sys-guards', 'main', 'EN', root), []);
  assert.deepEqual(uiListAvailableViews('sys-guards', 'EN', root), []);
  assert.deepEqual(uiEntryUIViewOptions('sys-guards', 'main', 'view', 'EN', root), []);
  assert.equal(uiEntryRelatedCollection('sys-guards', 'unavailable', 'main', root), null);
  const proto = root.entityMetadata('sys-principals');
  assert.equal(Object.hasOwn(proto.fieldDefinition, 'companyRole'), false);

  root.selectPlatform(platform('panoptes'));
  assert.equal(root.entityMetadata('sys-applications'), null);
  assert.equal(root.entityUIMetadata('sys-applications'), null);
  assert.equal(root.entityUIMetadata('sys-guards')?.key, 'sys-guards');
  assert.ok(uiListResolvedColumns('sys-guards', 'main', 'EN', root).length > 0);
  const panoptes = root.entityMetadata('sys-principals');
  assert.ok(panoptes.fieldDefinition.companyRole);
  assert.equal(root.entityUIMetadata('sys-principals')?.key, 'sys-principals');

  root.selectPlatform(null);
  assert.equal(root.entityUIMetadata('sys-guards'), null);
  assert.equal(root.entityUIMetadata('sys-applications'), null);
});
