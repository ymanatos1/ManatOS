/** Step15E3D3 native semantic Entry view + explicit renderer ACK; no auto-renderer. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
const ID = '123e4567-e89b-42d3-a456-426614174000';
const create = () =>
  new Ctx2UiRoot({ clientKind: '15E3D3', clientVersion: '1', runtimeMode: 'test' });
const tick = () => new Promise((resolve) => setImmediate(resolve));
const port = () => ({
  async request(q) {
    if (q.kind === 'sysbo.entry')
      return {
        id: ID,
        name: 'Ada',
        firstName: 'Ada',
        lastName: 'B',
        email: 'test@example.com',
        hasPassword: true,
      };
    if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
    throw Error('Unexpected ' + q.kind);
  },
});
async function loaded(page) {
  for (let i = 0; i < 80 && page.content?.level.state.entry.loading; i++) await tick();
  assert.equal(
    page.content?.level.state.entry.loading,
    false,
    String(page.content?.level.state.entry.error),
  );
}

test('15E3D3 canonical physical Entry wrapper belongs to native semantic layout', () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users');
    const layout = page.surface.nodes.layout;
    const entry = layout.getChild('Entry');
    assert.ok(entry, 'physical Entry root MUST exist');
    assert.ok(entry.getChild('EntryTabs')?.getChild('generalTab'));
    assert.equal(layout.getChild('EntryTabs'), null, 'flattened layout is forbidden');
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D3 renderer opt-in is default-denied and cannot fake a native renderer ACK', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      resourcePort: port(),
    });
    await loaded(page);
    assert.throws(
      () => page.content.selectUIView('quickView'),
      /renderer acknowledgement is not mounted/i,
    );
    assert.equal(page.content.level.state.entry.uiViewKey, 'main');
    assert.equal(page.content.pendingUIViewTransition(), null);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D3 opted-in native transition requires matching renderer generation and physical semantic tabs', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      resourcePort: port(),
      enableUIViewTransitions: true,
    });
    await loaded(page);
    const promise = page.content.selectUIView('quickView');
    const pending = page.content.pendingUIViewTransition();
    assert.ok(pending, 'transition must remain pending until renderer acknowledges');
    assert.equal(pending.viewKey, 'quickView');
    assert.ok(page.surface.nodes.layout.getChild('Entry')?.getChild('EntryTabs'));
    page.content.acknowledgeUIViewRendered(pending.generation + 100, 'quickView');
    assert.deepEqual(
      page.content.pendingUIViewTransition(),
      pending,
      'stale renderer ACK cannot settle',
    );
    page.content.acknowledgeUIViewRendered(pending.generation, 'main');
    assert.deepEqual(
      page.content.pendingUIViewTransition(),
      pending,
      'wrong view ACK cannot settle',
    );
    page.content.acknowledgeUIViewRendered(pending.generation, 'quickView');
    await promise;
    assert.equal(page.content.level.state.entry.uiViewKey, 'quickView');
    assert.equal(page.content.level.state.entry.switching, false);
    assert.equal(page.content.pendingUIViewTransition(), null);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D3 renderer error rolls back to previous physical view only after recovery ACK', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      resourcePort: port(),
      enableUIViewTransitions: true,
    });
    await loaded(page);
    const promise = page.content.selectUIView('quickView');
    const active = page.content.pendingUIViewTransition();
    assert.ok(active);
    assert.equal(page.content.reportUIViewRenderError(new Error('Renderer failed')), true);
    const recovering = page.content.pendingUIViewTransition();
    assert.ok(recovering);
    assert.equal(recovering.viewKey, 'main');
    assert.equal(recovering.generation, active.generation);
    page.content.acknowledgeUIViewRendered(active.generation, 'quickView');
    assert.deepEqual(page.content.pendingUIViewTransition(), recovering);
    page.content.acknowledgeUIViewRendered(recovering.generation, 'main');
    await assert.rejects(promise, /Renderer failed/);
    assert.equal(page.content.level.state.entry.uiViewKey, 'main');
    assert.equal(page.content.level.state.entry.recoveryFailed, false);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D3 successive view switches keep one semantic owner and preserve typed Field identity', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      resourcePort: port(),
      enableUIViewTransitions: true,
    });
    await loaded(page);
    const field = page.records.field('current', 'name');
    const entry = page.surface.nodes.layout.getChild('Entry');
    assert.ok(entry);
    const initialTabs = entry.getChild('EntryTabs');
    assert.ok(initialTabs);
    for (const next of ['quickView', 'main', 'quickView']) {
      const switching = page.content.selectUIView(next);
      const ack = page.content.pendingUIViewTransition();
      assert.ok(ack);
      assert.throws(
        () => page.content.selectUIView(next === 'main' ? 'quickView' : 'main'),
        /already in progress/i,
      );
      assert.strictEqual(
        page.surface.nodes.layout.getChild('Entry'),
        entry,
        'semantic Entry root identity persists',
      );
      assert.ok(entry.getChild('EntryTabs'), 'physical tabs exist at each transition');
      page.content.acknowledgeUIViewRendered(ack.generation, ack.viewKey);
      await switching;
      assert.equal(page.content.level.state.entry.uiViewKey, next);
      assert.equal(page.content.level.state.entry.switching, false);
      assert.strictEqual(
        page.records.field('current', 'name'),
        field,
        'typed Field identity survives multiple layout remounts',
      );
    }
    assert.notStrictEqual(
      entry.getChild('EntryTabs'),
      initialTabs,
      'view switch remounts semantic children under stable Entry root',
    );
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D3 disposing during a view switch rejects pending renderer promise and retires semantic owner', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      resourcePort: port(),
      enableUIViewTransitions: true,
    });
    await loaded(page);
    const switching = page.content.selectUIView('quickView');
    const pending = page.content.pendingUIViewTransition();
    assert.ok(pending);
    page.dispose();
    await assert.rejects(switching, /disposed during view switching/i);
    assert.equal(page.isActive, false);
    assert.equal(page.embedded.isDisposed, true);
    assert.equal(page.content.pendingUIViewTransition(), null);
    page.content.acknowledgeUIViewRendered(pending.generation, pending.viewKey);
    assert.equal(page.surface.isActive, false);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D3 retired renderer ACK cannot resolve replacement owner generation', async () => {
  const root = create();
  let first, second;
  try {
    first = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      resourcePort: port(),
      enableUIViewTransitions: true,
    });
    await loaded(first);
    const oldPromise = first.content.selectUIView('quickView');
    const oldAck = first.content.pendingUIViewTransition();
    assert.ok(oldAck);
    first.dispose();
    await assert.rejects(oldPromise, /disposed/);
    second = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      resourcePort: port(),
      enableUIViewTransitions: true,
    });
    await loaded(second);
    const nextPromise = second.content.selectUIView('quickView');
    const next = second.content.pendingUIViewTransition();
    assert.ok(next);
    first.content.acknowledgeUIViewRendered(oldAck.generation, oldAck.viewKey);
    assert.deepEqual(
      second.content.pendingUIViewTransition(),
      next,
      'retired ACK not applied to new owner',
    );
    second.content.acknowledgeUIViewRendered(next.generation, next.viewKey);
    await nextPromise;
    assert.equal(second.content.level.state.entry.uiViewKey, 'quickView');
  } finally {
    first?.dispose();
    second?.dispose();
    root.dispose();
  }
});

test('R2 authorization invalidation interrupts view activation without restoring stale authority', async () => {
  const root = create();
  let page;
  let release;
  try {
    const resourcePort = port();
    const originalRequest = resourcePort.request;
    let delay = false;
    resourcePort.request = async (q) => {
      if (delay && q.kind === 'sysbo.entry')
        await new Promise((resolve) => {
          release = resolve;
        });
      return originalRequest(q);
    };
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      resourcePort,
      enableUIViewTransitions: true,
    });
    await loaded(page);
    const switching = page.content.selectUIView('quickView');
    const rejected = assert.rejects(switching, /Authorization changed/);
    const pending = page.content.pendingUIViewTransition();
    assert.ok(pending);
    delay = true;
    page.content.invalidateRecords(true);
    await rejected;
    assert.equal(page.content.pendingUIViewTransition(), null);
    assert.equal(page.level.state.entry.uiViewKey, 'main');
    assert.equal(page.level.state.entry.authorizationRefreshPending, true);
    assert.deepEqual(page.level.state.entry.permissions, {});
    page.content.acknowledgeUIViewRendered(pending.generation, pending.viewKey);
    assert.equal(page.level.state.entry.authorizationRefreshPending, true);
    for (let i = 0; i < 80 && !release; i++) await tick();
    assert.equal(typeof release, 'function');
    delay = false;
    release();
    await loaded(page);
    assert.equal(page.level.state.entry.authorizationRefreshPending, false);
    assert.equal(page.level.state.entry.recoveryFailed, false);
    assert.equal(page.level.state.entry.uiViewKey, 'main');
  } finally {
    release?.();
    page?.dispose();
    root.dispose();
  }
});
