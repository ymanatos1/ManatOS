import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MANATOS_COMPANY,
  createRuntimeUserContext,
  createRuntimeUserPermissions,
  resolvePlatform,
} from '@manatos/shared/modern';
import { Ctx2ApplicationState } from '../../dist/runtime/ctx2-application-state.js';
import { createMemoryUiStateRuntime } from '../../dist/state/ui-state-runtime.js';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { uiListResolvedColumns } from '../../dist/components/list/ListMetadata.js';
import { uiEntryRelatedCollection } from '../../dist/components/entry/EntrySections.js';

const entities = [
  'sys-projects',
  'sys-project-locations',
  'sys-posts',
  'sys-guards',
  'sys-guard-scheduling-availabilities',
  'sys-guard-shift-assignments',
  'sys-guard-shift-exceptions',
];
const related = {
  'sys-guards': ['availabilities', 'assignments'],
  'sys-projects': ['locations', 'posts'],
  'sys-project-locations': ['posts'],
  'sys-posts': ['assignments'],
  'sys-guard-shift-assignments': ['exceptions'],
};

test('native NG1/EJS1 UI readers discover all seven only from the selected Panoptes runtime', () => {
  const root = new Ctx2UiRoot({
    clientKind: 'panoptes-entities-contract',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  try {
    root.selectPlatform(resolvePlatform(MANATOS_COMPANY, 'panoptes'));
    for (const key of entities) {
      assert.equal(root.entityMetadata(key)?.key, key);
      assert.equal(root.entityUIMetadata(key)?.key, key);
      assert.ok(uiListResolvedColumns(key, 'main', 'EL', root).length > 0);
      for (const collection of related[key] ?? []) {
        assert.ok(uiEntryRelatedCollection(key, collection, 'main', root), `${key}.${collection}`);
      }
    }
    root.selectPlatform(resolvePlatform(MANATOS_COMPANY, 'protocrm'));
    for (const key of entities) {
      assert.equal(root.entityMetadata(key), null, key);
      assert.equal(root.entityUIMetadata(key), null, key);
      assert.deepEqual(uiListResolvedColumns(key, 'main', 'EN', root), []);
    }
  } finally {
    root.dispose();
  }
});

test('native workspace preserves canonical Panoptes order with full and partial grants', () => {
  const state = new Ctx2ApplicationState(
    'panoptes-navigation-contract',
    '1',
    createMemoryUiStateRuntime(),
  );
  const identity = { id: 'admin', name: 'Admin', role: 'Admin' };
  const keys = ['sys-users', 'sys-principals', ...entities, 'sys-licenses'];
  try {
    for (const visible of [keys, keys.filter((key) => key !== 'sys-project-locations')]) {
      state.setRuntimeUser(
        createRuntimeUserContext(
          identity,
          createRuntimeUserPermissions(
            identity.role,
            { panoptes: { platformAccess: true } },
            Object.fromEntries(visible.map((key) => [key, { read: true }])),
          ),
        ),
      );
      state.selectPlatform('panoptes');
      const administration = state.workspaceNavigation.find((item) => item.id === 'administration');
      assert.deepEqual(
        administration?.children.map(({ entityKey }) => entityKey),
        visible,
      );
    }
  } finally {
    state.destroy();
  }
});
