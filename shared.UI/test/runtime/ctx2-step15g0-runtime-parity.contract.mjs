import { runtimeUserFromAuthorization } from '../../dist/authorization/ui-authorization.js';
import { userWithGrants } from '../../../test/fixtures/native-user.mjs';
/**
 * Step 15G0 — executable caller-boundary parity probes, using real compiled
 * legacy ApplicationState/Popup and the real preparatory native root/surfaces.
 *
 * No frontend is cut over here. These tests freeze EXISTING UIS behavior and
 * demonstrate the required ownership/renderer contract before Step15G1–G3.
 * A synthetic DOM/Angular host is intentionally NOT called browser acceptance.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ApplicationState } from '../../dist/application-state.js';
import { createMemoryUiStateRuntime } from '../../dist/state/ui-state-runtime.js';
import { runtimeUserWithoutPlatform } from '../../dist/authorization/ui-authorization.js';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiSurfaceRuntime } from '../../dist/runtime/surface/ctx2-surface-runtime.js';
import { Ctx2UiListRuntime } from '../../dist/components/list/Ctx2ListRuntime.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
import { FlowRunner } from '../../dist/flows/flowRunner.js';
import { UiPopupRuntime } from '../../dist/popups/popup-runtime.js';
import { SIGN_IN_POPUP } from '../../dist/popups/auth/definitions.js';
import { ContextTreeRuntime, MANATOS_COMPANY } from '@manatos/shared';

const rootOptions = { clientKind: 'step15g0-test', clientVersion: '1', runtimeMode: 'test' };
const newRoot = () => new Ctx2UiRoot(rootOptions);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const ID = '123e4567-e89b-42d3-a456-426614174000';
let nextId = 0;
function surface(root, host = 'page', parent = null, released = () => {}) {
  const id = `g0-${++nextId}`;
  return new Ctx2UiSurfaceRuntime(
    root,
    { host, kind: host === 'page' ? 'list' : 'auth.signin', instanceId: id },
    ({ control, state, data }) => {
      control
        .addChild('invocation', undefined, null, 'ui-invocation')
        .addChild('params', undefined)
        .populate({ origin: 'caller' });
      const result = control.addChild('result', undefined, null, 'ui-result');
      result.addChild('reason', null);
      result.addChild('actionId', null);
      result.addChild('value', null);
      state.addChild('busy', false);
      data.addChild('selected', null);
    },
    parent,
    released,
  );
}
function close(root, ...surfaces) {
  for (const s of surfaces)
    try {
      s?.dispose();
    } catch {
      // Best-effort fixture cleanup: still retire the owning root.
    }
  root.dispose();
}

// The actual running ApplicationState, not a reconstructed navigation oracle,
// must agree with the already built native owner on observable UIS behavior.
test('15G0 live ApplicationState and native root agree on guest, login/grants and logout navigation', () => {
  const legacy = new ApplicationState('integration-contract', '1', createMemoryUiStateRuntime());
  const native = newRoot();
  const grants = { 'sys-users': { read: true }, 'sys-principals': { read: false } };
  try {
    assert.equal(legacy.currentPlatformId, native.currentPlatformId);
    assert.deepEqual(legacy.navigation, native.navigation);
    const user = runtimeUserWithoutPlatform(
      { id: 'person-g0', name: 'Ada', role: 'Admin' },
      legacy.currentPlatformId,
    );
    legacy.setRuntimeUser(user, grants);
    native.setUser(userWithGrants(user, grants));
    assert.deepEqual(legacy.navigation, native.navigation);
    assert.equal(
      legacy.context.root().runtime.user.fields.id.value,
      native.context.getNode('$user.fields.id.value').getValue(),
    );
    legacy.setRuntimeUser(null);
    native.setUser(null);
    assert.deepEqual(legacy.navigation, native.navigation);
    assert.equal(legacy.context.root().runtime.user, null);
    assert.equal(native.context.getNode('$user').getValue(), null);
  } finally {
    native.dispose();
  }
});

test('native platform transition preserves Common grants without promoting an unauthorized platform', () => {
  const legacy = new ApplicationState('integration-contract', '1', createMemoryUiStateRuntime());
  const native = newRoot();
  const selected = MANATOS_COMPANY.platforms.find((p) => p.id === legacy.currentPlatformId);
  const other = MANATOS_COMPANY.platforms.find((p) => p.enabled && p.id !== selected.id);
  const user = runtimeUserWithoutPlatform(
    { id: 'platform-g0', name: 'Ada', role: 'Admin' },
    selected.id,
  );
  try {
    legacy.setRuntimeUser(user, { 'sys-users': { read: true } });
    native.setUser(userWithGrants(user, { 'sys-users': { read: true } }));
    assert.deepEqual(legacy.navigation, native.navigation);
    const generation = native.platformGeneration;
    legacy.selectPlatform(other.id);
    native.selectPlatform(other);
    assert.notEqual(native.platformGeneration, generation);
    assert.equal(native.entityCapabilitiesFor('sys-users').read, true);
    assert.equal(legacy.entityCapabilitiesFor('sys-users').read, undefined);
    assert.throws(
      () =>
        native.applyAuthorization(
          runtimeUserFromAuthorization({
            platformId: selected.id,
            user: { id: 'platform-g0', name: 'Ada', role: 'Admin' },
            platformCapabilities: { platformAccess: true },
            entities: { 'sys-users': { read: true } },
          }),
          generation,
        ),
      /stale/i,
    );
    assert.equal(
      native.context
        .getNode('$user.permissions.platforms.' + other.id + '.capabilities.platformAccess')
        ?.getValue(),
      undefined,
    );
  } finally {
    native.dispose();
  }
});

test('15G0 actual legacy Popup and native Popup share explicit shown/action/disposing ordering, not payload shape', () => {
  const legacyTree = new ContextTreeRuntime({ ui: {} });
  const legacy = new UiPopupRuntime(legacyTree, SIGN_IN_POPUP, null, {
    events: { selected: 'accepted' },
  });
  const nativeRoot = newRoot();
  const native = surface(nativeRoot, 'popup');
  const legacyEvents = [],
    nativeEvents = [];
  const oldOff = legacy.onSurfaceEvent((event, path, level) =>
    legacyEvents.push({ event, path, kind: level.control.kind }),
  );
  const newOff = native.onEvent((event, path, level) =>
    nativeEvents.push({ event, path, kind: level.getNode('.control.kind').getValue() }),
  );
  try {
    assert.deepEqual(legacyEvents, []);
    assert.deepEqual(nativeEvents, []);
    assert.equal(native.nodes.control.getChild('kind').getValue(), 'auth.signin');
    legacy.notifyShown();
    native.emit('shown');
    legacy.requestSurfaceAction('selected');
    native.nodes.control.getChild('result').getChild('reason').setValue('action');
    native.nodes.control.getChild('result').getChild('actionId').setValue('ok');
    native.emit('accepted');
    legacy.setClosingResult('host');
    native.nodes.control.getChild('result').getChild('reason').setValue('host');
    // The DOM host must be the one to emit the business disposing event.
    native.emit('disposing');
    legacy.dispose();
    assert.deepEqual(
      legacyEvents.map((e) => e.event),
      ['shown', 'accepted', 'disposing'],
    );
    assert.deepEqual(
      nativeEvents.map((e) => e.event),
      legacyEvents.map((e) => e.event),
    );
    assert.equal(legacyEvents[1].path, 'ctx.ui.level');
    assert.equal(nativeEvents[1].path, 'ctx.ui.level');
    assert.ok(legacyEvents.every((e) => e.kind === 'auth.signin'));
    assert.ok(nativeEvents.every((e) => e.kind === 'auth.signin'));
    assert.strictEqual(nativeRoot.context.getNode('ctx.ui.level'), native.level);
    assert.equal(legacyTree.get('ctx.ui.level'), undefined);
    assert.equal(
      native.level.getValue(),
      undefined,
      'native level is physical, not a raw-object mirror',
    );
  } finally {
    oldOff();
    newOff();
    legacy.dispose();
    close(nativeRoot, native);
  }
});

test('15G0 native Page -> Popup -> Popup preserves instance-owned event callbacks and child-first disposal', () => {
  const root = newRoot(),
    released = [];
  let page, popup, nested;
  try {
    page = surface(root, 'page', null, () => released.push('page'));
    popup = surface(root, 'popup', page, () => released.push('popup'));
    nested = surface(root, 'popup', popup, () => released.push('nested'));
    let hit = 0;
    const stop = nested.onEvent((name, path, level) => {
      assert.strictEqual(level, root.context.getNode(path));
      assert.equal(level.getKind(), 'ui-level');
      hit++;
    });
    assert.equal(page.hasChild(), true);
    assert.equal(popup.hasChild(), true);
    assert.equal(root.context.getNode(nested.levelPath), nested.level);
    page.dispose(); // delayed until descendants actually close
    assert.equal(page.isActive, true);
    nested.emit('shown');
    assert.equal(hit, 1);
    nested.dispose();
    stop();
    assert.equal(popup.isActive, true);
    popup.dispose();
    assert.equal(root.context.getNode('ctx.ui.level'), null);
    assert.deepEqual(released, ['nested', 'popup', 'page']);
    assert.throws(() => nested.emit('stale'), /retired|active|disposed/i);
  } finally {
    close(root, nested, popup, page);
  }
});

test('15G0 one native root owns both Flow storage and physical mounted Popup without legacy ContextTreeRuntime', async () => {
  const root = newRoot();
  let popup;
  const mgr = {
    open() {
      throw Error('Flow must not invent a second popup');
    },
    withBusy: async (job) => job(),
  };
  const runner = new FlowRunner(root, mgr, {}, {});
  try {
    popup = surface(root, 'popup');
    runner.register('g0.owner', () => ({
      steps: () => [
        {
          id: 'verify',
          run: () => {
            assert.equal(root.context.getNode('ctx.flow.control.name').getValue(), 'g0.owner');
            assert.strictEqual(root.context.getNode(popup.levelPath), popup.level);
          },
        },
      ],
    }));
    await runner.run('g0.owner');
    assert.equal(root.context.getNode('ctx.flow').getValue(), null);
    assert.strictEqual(root.context.getNode(popup.levelPath), popup.level);
  } finally {
    close(root, popup);
  }
});

test('15G0 native List parent and Entry Popup use one typed root; the retained parent survives child close', async () => {
  const root = newRoot();
  let list, entry;
  try {
    list = new Ctx2UiListRuntime(root, 'sys-users');
    entry = new Ctx2UiEntryPageRuntime(
      root,
      'sys-users',
      { original: { name: 'Old' }, current: { name: 'Old' } },
      {
        host: 'popup',
        parent: list.surface,
        invocation: { purpose: 'edit' },
        permissions: { update: true },
      },
    );
    assert.equal(entry.surface.levelPath, list.surface.levelPath + '.level');
    assert.strictEqual(root.context.getNode(entry.surface.levelPath), entry.surface.level);
    assert.equal(entry.records.field('current', 'name').getKind(), 'field');
    entry.records.writeCurrent('name', 'Changed');
    assert.equal(entry.records.field('current', 'name').getValue(), 'Changed');
    entry.dispose();
    assert.equal(list.surface.isActive, true);
    assert.strictEqual(root.context.getNode(list.surface.levelPath), list.surface.level);
  } finally {
    entry?.dispose();
    list?.dispose();
    root.dispose();
  }
});

test('15G0 native Entry UIView requires real renderer acknowledgement; retired owners cannot use old transition', async () => {
  const root = newRoot();
  let entry;
  try {
    const port = {
      async request(q) {
        if (q.kind === 'sysbo.entry')
          return {
            id: ID,
            name: 'Ada',
            firstName: 'Ada',
            lastName: 'Lovelace',
            hasPassword: true,
            email: 'a@example.test',
          };
        if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
        throw Error('Unexpected ' + q.kind);
      },
    };
    entry = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      resourcePort: port,
      enableUIViewTransitions: true,
    });
    for (let n = 0; n < 80 && entry.content.level.state.entry.loading; n++) await tick();
    assert.equal(
      entry.content.level.state.entry.loading,
      false,
      String(entry.content.level.state.entry.error),
    );
    const field = entry.records.field('current', 'name');
    const changing = entry.content.selectUIView('quickView');
    const ack = entry.content.pendingUIViewTransition();
    assert.ok(ack);
    assert.equal(ack.viewKey, 'quickView');
    entry.content.acknowledgeUIViewRendered(ack.generation + 1, ack.viewKey);
    assert.deepEqual(entry.content.pendingUIViewTransition(), ack);
    entry.content.acknowledgeUIViewRendered(ack.generation, ack.viewKey);
    await changing;
    assert.strictEqual(entry.records.field('current', 'name'), field);
    entry.dispose();
    assert.equal(entry.isActive, false);
    assert.equal(root.context.getNode('ctx.ui.level'), null);
  } finally {
    entry?.dispose();
    root.dispose();
  }
});

test('15G0 current ApplicationState emits the existing ordered UI notifications on login, platform and logout', () => {
  const legacy = new ApplicationState('integration-contract', '1', createMemoryUiStateRuntime());
  const events = [];
  const stop = legacy.subscribe((change) => events.push(change));
  try {
    const first = legacy.currentPlatformId;
    legacy.setRuntimeUser(
      runtimeUserWithoutPlatform({ id: 'notice-g0', name: 'Ada', role: 'Admin' }, first),
    );
    assert.deepEqual(events, ['uiState', 'runtime', 'navigation']);
    events.length = 0;
    const other = MANATOS_COMPANY.platforms.find((p) => p.enabled && p.id !== first);
    legacy.selectPlatform(other.id);
    assert.deepEqual(events, ['platform', 'runtime', 'navigation', 'uiState']);
    events.length = 0;
    legacy.setRuntimeUser(null);
    assert.deepEqual(events, ['uiState', 'runtime', 'navigation']);
  } finally {
    stop();
    legacy.destroy();
  }
});

test('15G0 actual native viewer observes live Ctx2 nodes without a shadow ContextTreeRuntime', async () => {
  const { createCtx2DebuggerContext, projectCtxNode } =
    await import('../../dist/debugger/ctx-inspection.js');
  const root = newRoot();
  let page;
  try {
    page = surface(root, 'page');
    const debuggerContext = createCtx2DebuggerContext(root.context);
    const field = page.nodes.state.getChild('busy');
    assert.equal(debuggerContext.get(field.getPath()), false);
    assert.equal(projectCtxNode(debuggerContext, field.getPath()).kind, 'unspecified');
    const events = [];
    const un = debuggerContext.subscribe((mutation) => events.push(mutation), {
      path: field.getPath(),
    });
    field.setValue(true);
    assert.equal(debuggerContext.get(field.getPath()), true);
    assert.ok(events.some((event) => event.paths.some((path) => path === field.getPath())));
    assert.equal(debuggerContext.ctx2, root.context);
    un();
  } finally {
    close(root, page);
  }
});
