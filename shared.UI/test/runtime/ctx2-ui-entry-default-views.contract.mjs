/** Step15E consolidated parity: canonical metadata Entry UIView selection is shared by legacy/native owners. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allSysBOMetadata,
  allSysBOUIMetadata,
  resolveSysBOUIView,
} from '../../../shared/dist/index.js';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryRecordsRuntime } from '../../dist/components/entry/Ctx2EntryRecordsRuntime.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';

const create = () =>
  new Ctx2UiRoot({ clientKind: 'step15e-parity', clientVersion: '1', runtimeMode: 'test' });
const compact = ['sys-email-addresses', 'sys-telephone-numbers', 'sys-addresses'];
const GUID = '123e4567-e89b-42d3-a456-426614174000';
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('15E parity: every metadata-backed Entry defaults to its canonical record UIView', () => {
  for (const [entityKey, ui] of Object.entries(allSysBOUIMetadata)) {
    if (!Object.hasOwn(allSysBOMetadata, entityKey)) continue;
    const root = create();
    let page;
    try {
      const expected = resolveSysBOUIView(ui).key;
      if (entityKey === 'sys-licenses') {
        assert.equal(resolveSysBOUIView(ui).key, 'main');
        assert.equal(expected, 'main');
      }
      // The selected physical runtime, not the global registry, owns entity availability.
      if (!root.entityMetadata(entityKey)) root.selectPlatform({ id: 'panoptes' });
      assert.ok(root.entityMetadata(entityKey), entityKey);
      page = new Ctx2UiEntryPageRuntime(root, entityKey);
      assert.equal(
        page.surface.nodes.state.getChild('entry').getChild('uiViewKey').getValue(),
        expected,
        entityKey,
      );
      assert.equal(
        page.surface.nodes.layout.getChild('Entry').getKind(),
        'ui-layout-node',
        entityKey,
      );
    } finally {
      page?.dispose();
      root.dispose();
    }
  }
});

test('15E parity: compact contact Entries match canonical metadata without an explicit viewKey', () => {
  for (const entityKey of compact) {
    const root = create();
    let page;
    try {
      assert.equal(resolveSysBOUIView(allSysBOUIMetadata[entityKey]).key, 'compact');
      page = new Ctx2UiEntryPageRuntime(root, entityKey);
      assert.equal(
        page.records.surface.nodes.state.getChild('entry').getChild('uiViewKey').getValue(),
        'compact',
      );
      assert.ok(
        page.surface.nodes.layout.getChild('Entry').getChild('EntryTabs').getChildren().length,
      );
    } finally {
      page?.dispose();
      root.dispose();
    }
  }
});

test('15E parity: contact Entry business GET uses the same default UIView and retains one typed record', async () => {
  for (const entityKey of compact) {
    const root = create();
    let page;
    const requests = [];
    try {
      page = new Ctx2UiEntryPageRuntime(root, entityKey, undefined, {
        invocation: { purpose: 'view', recordId: GUID },
        resourcePort: {
          async request(q) {
            requests.push(q);
            if (q.kind === 'sysbo.entry') return { id: GUID };
            if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
            throw Error('Unexpected ' + q.kind);
          },
        },
      });
      for (let n = 0; n < 50 && page.content.level.state.entry.loading; n++) await tick();
      assert.equal(page.content.level.state.entry.loading, false, entityKey);
      assert.equal(page.content.level.state.entry.uiViewKey, 'compact', entityKey);
      assert.equal(
        page.surface.nodes.control
          .getChild('invocation')
          .getChild('presentation')
          .getChild('view')
          .getValue(),
        'compact',
        entityKey,
      );
      assert.equal(requests[0].kind, 'sysbo.entry', entityKey);
      assert.equal(page.content.level.data.current?.id, GUID, entityKey);
      assert.equal(page.records.field('current', 'id').getValue(), GUID, entityKey);
    } finally {
      page?.dispose();
      root.dispose();
    }
  }
});

test('15E parity: explicitly invalid UIView is rejected before creating any native owner', () => {
  for (const entityKey of compact) {
    const root = create();
    try {
      assert.throws(
        () =>
          new Ctx2UiEntryPageRuntime(root, entityKey, undefined, {
            invocation: { presentation: { view: 'does-not-exist' } },
          }),
        /Unknown UI view/i,
        entityKey,
      );
      assert.equal(root.context.getNode('ctx.ui.level'), null, entityKey);
      const page = new Ctx2UiEntryPageRuntime(root, entityKey, undefined, {
        invocation: { presentation: { view: 'compact' } },
      });
      assert.equal(
        page.surface.nodes.state.getChild('entry').getChild('uiViewKey').getValue(),
        'compact',
      );
      page.dispose();
    } finally {
      root.dispose();
    }
  }
});

test('15E parity: records-only BO without Entry UI metadata keeps its prior default', () => {
  const root = create();
  let records;
  try {
    assert.equal(Object.hasOwn(allSysBOUIMetadata, 'sys-principal-email-addresses'), false);
    records = new Ctx2UiEntryRecordsRuntime(root, 'sys-principal-email-addresses');
    assert.equal(
      records.surface.nodes.state.getChild('entry').getChild('uiViewKey').getValue(),
      'main',
    );
  } finally {
    records?.dispose();
    root.dispose();
  }
});

test('15E parity: explicit alternative view remains authoritative for Popup and persisted business invocation', async () => {
  const root = create();
  let page;
  try {
    const entityKey = 'sys-applications';
    assert.equal(resolveSysBOUIView(allSysBOUIMetadata[entityKey], 'quickView').key, 'quickView');
    page = new Ctx2UiEntryPageRuntime(root, entityKey, undefined, {
      host: 'popup',
      invocation: { purpose: 'view', recordId: GUID, presentation: { view: 'quickView' } },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry') return { id: GUID, name: 'Existing', enabled: true };
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          throw Error('Unexpected ' + q.kind);
        },
      },
    });
    for (let n = 0; n < 50 && page.content.level.state.entry.loading; n++) await tick();
    assert.equal(page.content.level.state.entry.loading, false);
    assert.equal(page.content.level.state.entry.uiViewKey, 'quickView');
    assert.equal(
      page.surface.nodes.control
        .getChild('invocation')
        .getChild('presentation')
        .getChild('view')
        .getValue(),
      'quickView',
    );
    assert.equal(page.records.branch('current').getValue(), undefined);
    assert.equal(page.records.field('current', 'id').getValue(), GUID);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E parity: explicit non-existent main view of compact contact entity fails closed', () => {
  for (const entityKey of compact) {
    const root = create();
    try {
      assert.throws(
        () =>
          new Ctx2UiEntryRecordsRuntime(root, entityKey, undefined, {
            invocation: { presentation: { view: 'main' } },
          }),
        /Unknown UI view/,
      );
      assert.equal(root.context.getNode('ctx.ui.level'), null);
      const page = new Ctx2UiEntryPageRuntime(root, entityKey);
      assert.equal(
        page.records.surface.nodes.state.getChild('entry').getChild('uiViewKey').getValue(),
        'compact',
      );
      page.dispose();
    } finally {
      root.dispose();
    }
  }
});
