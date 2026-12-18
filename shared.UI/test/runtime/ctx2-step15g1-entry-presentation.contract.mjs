/** Step15G1B: delegate the existing Entry business presentation, never mirror Field state. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { uiEntryPanelLanguage } from '../../dist/components/entry/EntryMetadata.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
const ID = '123e4567-e89b-42d3-a456-426614174000';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const root = () =>
  new Ctx2UiRoot({ clientKind: 'g1-entry', clientVersion: '1', runtimeMode: 'test' });
const port = {
  async request(q) {
    if (q.kind === 'sysbo.entry')
      return { id: ID, name: 'Ada', enabled: true, __surfaceCapabilities: { update: true } };
    if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
    throw Error('Unexpected ' + q.kind);
  },
};
async function loaded(page) {
  for (let i = 0; i < 80 && page.content?.level.state.entry.loading; i++) await tick();
  assert.equal(
    page.content?.level.state.entry.loading,
    false,
    String(page.content?.level.state.entry.error),
  );
}

test('15G1 native Entry page exposes live business level/levelPath without a second record authority', async () => {
  const owner = root();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(owner, 'sys-applications', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: port,
      permissions: { update: true },
    });
    await loaded(page);
    assert.equal(page.levelPath, page.surface.levelPath);
    assert.equal(page.level.data.current.name, 'Ada');
    assert.deepEqual(page.level.state.entry, page.content.level.state.entry);
    const field = page.records.field('current', 'name');
    await page.setField('name', 'Grace');
    assert.strictEqual(page.records.field('current', 'name'), field);
    assert.equal(page.level.data.current.name, 'Grace');
    assert.equal(page.content.level.data.current.name, 'Grace');
    assert.equal(page.records.branch('current').getValue(), undefined);
  } finally {
    page?.dispose();
    owner.dispose();
  }
});

test('15G1 native Entry renderer subscriptions are owner-bound and stop on disposal', async () => {
  const owner = root();
  let page,
    next,
    stop = () => {};
  let updates = 0;
  try {
    page = new Ctx2UiEntryPageRuntime(owner, 'sys-applications', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: port,
      permissions: { update: true },
    });
    await loaded(page);
    stop = page.subscribe((level) => {
      if (level.data.current?.name === 'Changed') updates++;
    });
    await page.setField('name', 'Changed');
    assert.ok(updates > 0);
    page.dispose();
    const before = updates;
    next = new Ctx2UiEntryPageRuntime(owner, 'sys-applications', {
      original: { name: 'Next' },
      current: { name: 'Next' },
    });
    next.records.writeCurrent('name', 'Later');
    assert.equal(updates, before);
    assert.throws(() => page.level, /retired|disposed|active/i);
  } finally {
    stop();
    page?.dispose();
    next?.dispose();
    owner.dispose();
  }
});

test('15G1 Entry page forwards tab and renderer acknowledgements to original business owner', async () => {
  const owner = root();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(owner, 'sys-users', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      enableUIViewTransitions: true,
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry')
            return { id: ID, name: 'Ada', firstName: 'Ada', lastName: 'B', hasPassword: true };
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          throw Error('Unexpected request');
        },
      },
    });
    await loaded(page);
    page.selectTab('general');
    const promise = page.selectUIView('quickView');
    const pending = page.pendingUIViewTransition();
    assert.ok(pending);
    page.acknowledgeUIViewRendered(pending.generation + 1, pending.viewKey);
    assert.deepEqual(page.pendingUIViewTransition(), pending);
    page.acknowledgeUIViewRendered(pending.generation, pending.viewKey);
    await promise;
    assert.equal(page.level.state.entry.uiViewKey, 'quickView');
  } finally {
    page?.dispose();
    owner.dispose();
  }
});

test('15G1 structural Entry without business does not pretend to provide a renderer business owner', () => {
  const owner = root();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(owner, 'sys-users');
    assert.throws(() => page.level, /business|presentation|unavailable/i);
    assert.throws(() => page.subscribe(() => {}), /business|presentation|unavailable/i);
  } finally {
    page?.dispose();
    owner.dispose();
  }
});

test('15G1 Entry page facade does not bypass disabled renderer and edit permissions', async () => {
  const owner = root();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(owner, 'sys-applications', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      resourcePort: port,
      permissions: { update: false },
    });
    await loaded(page);
    const original = page.records.field('current', 'name');
    await page.setField('name', 'Forbidden');
    assert.strictEqual(page.records.field('current', 'name'), original);
    assert.equal(page.level.data.current.name, 'Ada');
    assert.throws(() => page.selectUIView('quickView'), /renderer acknowledgement is not mounted/i);
    assert.equal(page.pendingUIViewTransition(), null);
    assert.equal(page.level.state.entry.saveReady, false);
  } finally {
    page?.dispose();
    owner.dispose();
  }
});

test('P5 mounted hidden tabs defer only language until activation', () => {
  assert.equal(uiEntryPanelLanguage('EL', false, 'EN'), 'EN');
  assert.equal(uiEntryPanelLanguage('EL', true, 'EN'), 'EL');
  assert.equal(uiEntryPanelLanguage('EN', false, 'EL'), 'EL');
  assert.equal(uiEntryPanelLanguage('EN', true, 'EL'), 'EN');
  assert.equal(uiEntryPanelLanguage('EL', false), 'EL');
});
