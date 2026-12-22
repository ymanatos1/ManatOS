import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiSurfaceRuntime } from '../../dist/runtime/surface/ctx2-surface-runtime.js';
import { cloneUiSurfaceRecoverySnapshot } from '../../dist/runtime/surface/recovery.js';
import { UiWorkspaceOutageRecovery } from '../../dist/runtime/surface/workspace-outage-recovery.js';
import { UiWorkspaceRecoveryReplay } from '../../dist/runtime/surface/workspace-recovery-replay.js';
import { Ctx2ApplicationState } from '../../dist/runtime/ctx2-application-state.js';
import { createMemoryUiStateRuntime } from '../../dist/state/ui-state-runtime.js';
import { Ctx2UiListRuntime } from '../../dist/components/list/Ctx2ListRuntime.js';
import { Ctx2UiEntryRecordsRuntime } from '../../dist/components/entry/Ctx2EntryRecordsRuntime.js';
import { Ctx2UiPopupRuntime } from '../../dist/popups/ctx2-popup-runtime.js';
import { SIGN_IN_POPUP, REGISTER_POPUP } from '../../dist/popups/auth/definitions.js';
import { CHANGE_PASSWORD_POPUP } from '../../dist/popups/auth/change-password-definition.js';
import { RESET_PASSWORD_POPUP } from '../../dist/popups/auth/reset-password-definition.js';
import { UNSAVED_CHANGES_POPUP } from '../../dist/popups/unsaved-changes-definition.js';
import {
  CHANGE_REPORT_POPUP,
  changeReportPopupDefinition,
} from '../../dist/components/common/change-report/popup-definition.js';
import { createMessagePopupDefinition } from '../../dist/popups/messages/definitions.js';
import {
  uiReadonlyObjectPopupDefinition,
  uiReadonlyObjectRecoveryCapability,
} from '../../dist/components/entry/ReadonlyObject.js';
import {
  pictureEditorRecoveryCapability,
  pictureRecoveryFiles,
  pictureEditorPolicy,
} from '../../dist/components/picture/PictureEditor.js';
import { UiStorageWorkflowController } from '../../dist/administration/storage-workflow.js';
import { uiOrdinaryPageRecovery } from '../../dist/pages/page-recovery.js';
import {
  uiConfigurationPageRecovery,
  uiStoragePageRecovery,
} from '../../dist/administration/page-recovery.js';
import { allManatOSValueObjectMetadata } from '@manatos/shared/modern';
import { runtimeUserWithoutPlatform } from '../../dist/authorization/ui-authorization.js';

const options = { clientKind: 'ctx2-ui-surface', clientVersion: '1.0', runtimeMode: 'test' };
const createOwner = () => new Ctx2UiRoot(options);
let sequence = 0;
function makeSurface(owner, host = 'page', parent = null, overrides = {}) {
  const id = `surface-${++sequence}`;
  const control = { host, kind: host === 'page' ? 'list' : 'signin', instanceId: id };
  return new Ctx2UiSurfaceRuntime(
    owner,
    control,
    ({ control, state, layout, data }) => {
      const invocation = control.addChild('invocation', undefined, null, 'ui-invocation');
      invocation.addChild('params', undefined).populate({ message: id });
      invocation.addChild('events', undefined).populate({ ok: 'success' });
      const result = control.addChild('result', undefined, null, 'ui-result');
      result.addChild('reason', null);
      result.addChild('actionId', null);
      result.addChild('value', null);
      state.addChild('busy', false);
      state.addChild('selected', 0);
      layout.addChild('heading', undefined, null, 'ui-layout-node').addChild('text', id);
      data.addChild('count', 1);
      data.addChild('name', id);
      overrides.prepare?.({ control, state, layout, data });
    },
    parent,
    overrides.release,
    overrides.recoveryPolicy,
  );
}

function destroy(owner, ...surfaces) {
  for (const surface of surfaces) {
    try {
      surface.dispose();
    } catch {
      // Continue disposal of other surfaces and the owner.
    }
  }
  owner.dispose();
}

test('15B complete Page initial publication includes real typed namespaces, control and data before observer', () => {
  const owner = createOwner();
  assert.equal(owner.context.getNode('ctx.ui'), null);
  const snapshots = [];
  const stop = owner.context.subscribe((event) => {
    if (event.action === 'batch' && event.paths.some((path) => path.includes('ctx.ui'))) {
      const level = owner.context.getNode('ctx.ui.level');
      if (level)
        snapshots.push({
          kind: level.getKind(),
          names: level.getChildren().map((n) => n.getName()),
          invocation: owner.context
            .getNode('ctx.ui.level.control.invocation.params.message')
            ?.getValue(),
          result: owner.context.getNode('ctx.ui.level.control.result.reason')?.getValue(),
          heading: owner.context.getNode('ctx.ui.level.layout.heading.text')?.getValue(),
          count: owner.context.getNode('ctx.ui.level.data.count')?.getValue(),
        });
    }
  });
  const page = makeSurface(owner);
  assert.equal(page.levelPath, 'ctx.ui.level');
  assert.equal(page.level.getKind(), 'ui-level');
  assert.equal(page.nodes.control.getKind(), 'ui-control');
  assert.equal(page.nodes.state.getKind(), 'ui-state');
  assert.equal(page.nodes.layout.getKind(), 'ui-layout');
  assert.equal(page.nodes.data.getKind(), 'ui-data');
  assert.equal(page.nodes.layout.getChild('heading').getKind(), 'ui-layout-node');
  assert.ok(snapshots.length >= 1, JSON.stringify(snapshots));
  for (const snap of snapshots) {
    assert.equal(snap.kind, 'ui-level');
    assert.deepEqual(snap.names, ['control', 'state', 'layout', 'data']);
    assert.ok(String(snap.invocation).startsWith('surface-'));
    assert.equal(snap.result, null);
    assert.ok(String(snap.heading).startsWith('surface-'));
    assert.equal(snap.count, 1);
  }
  assert.equal(page.level.getValue(), undefined, 'structural own-value is not a raw mirror');
  stop();
  destroy(owner, page);
});

test('15B standalone Popup and nested Page -> Popup -> Popup share one native tree and nearest selectors', () => {
  const owner = createOwner();
  const popupRoot = makeSurface(owner, 'popup');
  assert.equal(popupRoot.nodes.control.getChild('host').getValue(), 'popup');
  popupRoot.dispose();
  const page = makeSurface(owner, 'page');
  const popup = makeSurface(owner, 'popup', page);
  const nested = makeSurface(owner, 'popup', popup);
  assert.equal(popup.levelPath, 'ctx.ui.level.level');
  assert.equal(nested.levelPath, 'ctx.ui.level.level.level');
  assert.strictEqual(owner.context.getNode(nested.levelPath), nested.level);
  assert.strictEqual(owner.host.resolveSelector('#level', nested.nodes.data), nested.level);
  assert.strictEqual(owner.host.resolveSelector('#state', nested.nodes.data), nested.nodes.state);
  assert.strictEqual(
    owner.host.resolveSelector('#control', popup.nodes.state),
    popup.nodes.control,
  );
  assert.strictEqual(owner.context.getRoot(), page.level.getNode('ctx'));
  nested.dispose();
  popup.dispose();
  page.dispose();
  owner.dispose();
});

test('15B rejects duplicate roots, foreign parents, malformed controls and detached parents', () => {
  const one = createOwner(),
    two = createOwner();
  const page = makeSurface(one);
  assert.throws(() => makeSurface(one), /already|active|occupied/i);
  assert.throws(() => makeSurface(two, 'popup', page), /foreign|different|belongs|owner/i);
  assert.throws(
    () => new Ctx2UiSurfaceRuntime(one, { host: 'page', kind: ' ', instanceId: 'x' }, () => {}),
    /invalid|kind/i,
  );
  const popup = makeSurface(one, 'popup', page);
  assert.throws(() => makeSurface(one, 'popup', page), /already|active|occupied/i);
  popup.dispose();
  page.dispose();
  assert.throws(() => makeSurface(one, 'popup', page), /retired|active|detached|disposed/i);
  one.dispose();
  two.dispose();
});

test('15B business shown/disposing/action are explicit, separate from native mutation; dispose remains child-first', () => {
  const owner = createOwner();
  const releases = [],
    events = [];
  const page = makeSurface(owner, 'page', null, { release: () => releases.push('page') });
  const popup = makeSurface(owner, 'popup', page, { release: () => releases.push('popup') });
  page.onEvent((event, path, level) => events.push({ event, path, alive: level === page.level }));
  popup.onEvent((event, path, level) =>
    events.push({
      event,
      path,
      alive: level === popup.level,
      value: level.getNode('.control.result.value')?.getValue(),
    }),
  );
  assert.deepEqual(events, [], 'CTX native additions cannot synthesize business events');
  page.emit('shown');
  popup.emit('shown');
  popup.nodes.control.getNode('.result.value').setValue('answer');
  popup.emit('action');
  popup.emit('disposing');
  page.dispose();
  assert.equal(page.isActive, true, 'parent remains attached until child closes');
  assert.deepEqual(releases, []);
  popup.dispose();
  assert.deepEqual(releases, ['popup', 'page']);
  assert.equal(owner.context.getNode('ctx.ui.level'), null);
  assert.deepEqual(
    events.map((e) => e.event),
    ['shown', 'shown', 'action', 'disposing'],
  );
  assert.ok(events.every((e) => e.alive));
  assert.equal(events.find((e) => e.event === 'disposing').value, 'answer');
  assert.throws(() => page.emit('shown'), /retired|active|disposed/i);
  owner.dispose();
});

test('15B defers parent closure until *completed* exact child deletion, not deleting/grandchildren', () => {
  const owner = createOwner();
  const page = makeSurface(owner);
  const popup = makeSurface(owner, 'popup', page);
  const grand = makeSurface(owner, 'popup', popup);
  const observations = [];
  const parentNode = page.level;
  const stop = owner.context.subscribe((event) => {
    if (event.path === popup.levelPath && ['deleting', 'deleted'].includes(event.action)) {
      observations.push({
        action: event.action,
        pageStillPresent: owner.context.getNode(page.levelPath) === parentNode,
      });
    }
  });
  page.dispose();
  grand.dispose();
  assert.equal(
    page.isActive,
    true,
    'grandchild closure does not dispose Page whose direct child remains',
  );
  popup.dispose();
  assert.equal(page.isActive, false);
  assert.ok(observations.some((o) => o.action === 'deleting' && o.pageStillPresent));
  assert.ok(observations.some((o) => o.action === 'deleted'));
  stop();
  owner.dispose();
});

test('15B scoped render subscriptions react to own physical namespaces, not nested Popup changes', () => {
  const owner = createOwner();
  const page = makeSurface(owner);
  const events = [];
  const stop = page.subscribe((nodes, event) => {
    events.push({
      action: event.action,
      busy: nodes.state.getChild('busy').getValue(),
      count: nodes.data.getChild('count').getValue(),
    });
  }, 'page:render');
  page.set('state.busy', true);
  assert.equal(events.length, 1);
  assert.equal(events[0].action, 'set');
  const popup = makeSurface(owner, 'popup', page);
  popup.set('data.count', 7);
  assert.equal(events.length, 1, 'nested popup must not render parent');
  page.publish((state, data) => {
    state.getChild('busy').setValue(false);
    data.getChild('count').setValue(3);
  });
  assert.equal(events.length, 2, 'consolidated own state/data event deduplicates callback');
  assert.equal(events[1].action, 'batch');
  assert.equal(events[1].busy, false);
  assert.equal(events[1].count, 3);
  stop();
  page.set('data.count', 9);
  assert.equal(events.length, 2);
  popup.dispose();
  page.dispose();
  owner.dispose();
});

test('15B ordinary values keep per-field events; coordinated update has one explicitly consolidated publication', () => {
  const owner = createOwner();
  const page = makeSurface(owner);
  const original = page.nodes.data.getChild('count');
  const mutations = [];
  const stop = owner.context.subscribe((event) => {
    if (
      event.action === 'set' ||
      (event.action === 'batch' && event.paths.some((path) => path.startsWith(page.levelPath)))
    )
      mutations.push(event);
  });
  page.set('data.count', 2);
  page.set('state.selected', 1);
  assert.equal(mutations.length, 2);
  assert.ok(mutations.every((event) => event.action === 'set'));
  page.publish((state, data) => {
    state.getChild('selected').setValue(2);
    data.getChild('count').setValue(3);
  });
  assert.equal(mutations.length, 3);
  assert.equal(mutations[2].action, 'batch');
  assert.strictEqual(
    page.nodes.data.getChild('count'),
    original,
    'matching physical leaf retains identity',
  );
  stop();
  destroy(owner, page);
});

test('15B failed initialization rolls back only its level, preserving parent and healthy sibling paths', () => {
  const owner = createOwner();
  assert.throws(
    () =>
      new Ctx2UiSurfaceRuntime(
        owner,
        { host: 'page', kind: 'bad', instanceId: 'fail' },
        ({ data }) => {
          data.addChild('partial', 1);
          throw new Error('draft failed');
        },
      ),
    /draft failed/,
  );
  assert.equal(owner.context.getNode('ctx.ui.level'), null);
  assert.equal(
    owner.context.getNode('ctx.ui'),
    null,
    'remove only the lazy UI branch created by failed Page',
  );
  const page = makeSurface(owner);
  assert.throws(
    () =>
      new Ctx2UiSurfaceRuntime(
        owner,
        { host: 'popup', kind: 'bad', instanceId: 'fail' },
        () => {
          throw new Error('nested failure');
        },
        page,
      ),
    /nested failure/,
  );
  assert.strictEqual(owner.context.getNode(page.levelPath), page.level);
  assert.equal(page.hasChild(), false);
  page.dispose();
  owner.dispose();
});

test('15B reentrant native observer deleting the just-created level aborts opening safely', () => {
  const owner = createOwner();
  let once = false;
  const stop = owner.context.subscribe((event) => {
    if (!once && event.action === 'batch' && event.paths.some((p) => p.startsWith('ctx.ui'))) {
      once = true;
      owner.context.getNode('ctx.ui.level')?.delete();
    }
  });
  assert.throws(() => makeSurface(owner), /detached|retired|publication|owner|active/i);
  stop();
  assert.equal(once, true);
  assert.equal(owner.context.getNode('ctx.ui.level'), null);
  const retry = makeSurface(owner);
  assert.equal(retry.isActive, true);
  retry.dispose();
  owner.dispose();
});

test('15B stale/reoccupied surface path cannot be removed by old host cleanup', () => {
  const owner = createOwner();
  const old = makeSurface(owner);
  assert.equal(old.level.delete(), true);
  const newer = makeSurface(owner);
  assert.equal(old.isActive, false);
  old.dispose();
  assert.strictEqual(owner.context.getNode(newer.levelPath), newer.level);
  newer.dispose();
  owner.dispose();
});

test('15B disposed owner retires subscribers/resources and stale node writes, repeated close is harmless', () => {
  const owner = createOwner();
  let releaseCount = 0;
  const page = makeSurface(owner, 'page', null, { release: () => releaseCount++ });
  const count = page.nodes.data.getChild('count');
  let called = 0;
  page.subscribe(() => called++, 'reader');
  page.dispose();
  assert.equal(releaseCount, 1);
  assert.equal(page.isActive, false);
  assert.throws(() => count.setValue(8), /deleted|detached/i);
  page.dispose();
  assert.equal(releaseCount, 1);
  assert.equal(called, 0);
  owner.dispose();
});

test('15B resource cleanup continues when content release throws, and only its owned surface is deleted', () => {
  const owner = createOwner();
  const page = makeSurface(owner, 'page', null, {
    release: () => {
      throw new Error('release failed');
    },
  });
  assert.throws(() => page.dispose(), /release failed/);
  assert.equal(owner.context.getNode('ctx.ui.level'), null);
  assert.equal(owner.isReady, true);
  owner.dispose();
});

test('15B root owner disposal invalidates surface handles and does not affect an independent native owner', () => {
  const owner = createOwner(),
    other = createOwner();
  const page = makeSurface(owner);
  const foreign = makeSurface(other);
  const count = page.nodes.data.getChild('count');
  owner.dispose();
  assert.equal(page.isActive, false);
  assert.throws(() => page.set('data.count', 9), /retired|active|disposed/i);
  assert.throws(() => count.setValue(9), /deleted|detached/i);
  assert.equal(foreign.isActive, true);
  foreign.dispose();
  other.dispose();
});

test('15B deleting the native root also releases active Page/Popup resources and business subscriptions', () => {
  const owner = createOwner();
  const released = [];
  const page = makeSurface(owner, 'page', null, { release: () => released.push('page') });
  const popup = makeSurface(owner, 'popup', page, { release: () => released.push('popup') });
  const unsub = page.onEvent(() => assert.fail('disposed owner must not emit business event'));
  owner.dispose();
  assert.deepEqual(released, ['popup', 'page'], 'root teardown must release child resources first');
  assert.equal(page.isActive, false);
  assert.equal(popup.isActive, false);
  assert.equal(
    owner.context.subscriptionInfo().filter((item) => item.label.startsWith('native-ui:')).length,
    0,
    'root destruction must cancel all native surface-owned path and node subscriptions',
  );
  unsub();
  assert.throws(() => popup.emit('shown'), /retired|disposed|active/i);
  page.dispose();
  popup.dispose();
  assert.deepEqual(released.sort(), ['page', 'popup']);
});

test('15B direct external level deletion retires its owned resources exactly once', () => {
  const owner = createOwner();
  let released = 0;
  const page = makeSurface(owner, 'page', null, { release: () => released++ });
  let count = 0;
  page.subscribe(() => count++, 'subscriber');
  assert.equal(page.level.delete(), true);
  assert.equal(released, 1);
  assert.equal(page.isActive, false);
  page.dispose();
  assert.equal(released, 1);
  assert.equal(count, 0);
  owner.dispose();
});

test('15B failed prepared content releases resources, including when opening an inner Popup', () => {
  const owner = createOwner();
  const page = makeSurface(owner);
  let released = 0;
  assert.throws(
    () =>
      new Ctx2UiSurfaceRuntime(
        owner,
        { host: 'popup', kind: 'failure', instanceId: 'failed' },
        ({ data }) => {
          data.addChild('temporary', 42);
          throw new Error('prepare failed');
        },
        page,
        () => released++,
      ),
    /prepare failed/,
  );
  assert.equal(released, 1);
  assert.strictEqual(owner.context.getNode(page.levelPath), page.level);
  page.dispose();
  owner.dispose();
});

test('15B root session changing during synchronous content preparation aborts its stale new surface', () => {
  const owner = createOwner();
  const token = owner.authorizationGeneration;
  assert.throws(
    () =>
      new Ctx2UiSurfaceRuntime(
        owner,
        { host: 'page', kind: 'test', instanceId: 'stale' },
        ({ control, state, data }) => {
          control.addChild('invocation');
          state.addChild('busy', false);
          data.addChild('count', 2);
          owner.setUser(null); // legitimate concurrent root session transition, same platform
        },
      ),
    /stale|owner|changed|session/i,
  );
  assert.notEqual(owner.authorizationGeneration, token);
  assert.equal(owner.context.getNode('ctx.ui.level'), null);
  assert.equal(owner.isReady, true);
  const retry = makeSurface(owner);
  retry.dispose();
  owner.dispose();
});

test('15B externally deleting an essential namespace retires surface-owned resources and subscriptions', () => {
  const owner = createOwner();
  let released = 0;
  const page = makeSurface(owner, 'page', null, { release: () => released++ });
  let called = 0;
  page.subscribe(() => called++, 'render');
  assert.equal(page.nodes.data.delete(), true);
  assert.equal(page.isActive, false);
  assert.equal(released, 1);
  assert.equal(owner.context.getNode('ctx.ui.level'), null);
  page.dispose();
  assert.equal(released, 1);
  owner.dispose();
});

test('15B deferred close never mistakes a synchronously replaced child surface for the deleted original', () => {
  const owner = createOwner();
  const page = makeSurface(owner);
  const popup = makeSurface(owner, 'popup', page);
  let replacement = null;
  const stop = owner.context.subscribe(
    popup.levelPath,
    'deleted',
    (event) => {
      if (!replacement && event.path === popup.levelPath) {
        replacement = owner.host.createUiLevel(
          { host: 'popup', kind: 'replacement', instanceId: 'r' },
          page.level,
        );
      }
    },
    { includeDescendants: false },
  );
  page.dispose();
  popup.dispose();
  assert.ok(replacement, 'native callback reoccupied child slot');
  assert.equal(page.isActive, true, 'new occupant still prevents parent disposal');
  assert.strictEqual(owner.context.getNode(popup.levelPath), replacement);
  assert.equal(owner.host.closeUiLevel(replacement), true);
  assert.equal(page.isActive, false, 'parent closes only after actual current child deletion');
  stop();
  owner.dispose();
});

test('15B parent pending close refuses new owned nested Popups and repeated close installs one watcher', () => {
  const owner = createOwner();
  const parent = makeSurface(owner);
  const child = makeSurface(owner, 'popup', parent);
  parent.dispose();
  parent.dispose();
  assert.throws(() => makeSurface(owner, 'popup', parent), /closing|retired|active/i);
  const pending = owner.context
    .subscriptionInfo(child.levelPath)
    .filter((entry) => entry.label === 'native-ui:deferred-child-close');
  assert.equal(pending.length, 1, 'one pending exact path registration');
  child.dispose();
  assert.equal(parent.isActive, false);
  assert.equal(
    owner.context
      .subscriptionInfo(child.levelPath)
      .filter((entry) => entry.label === 'native-ui:deferred-child-close').length,
    0,
  );
  owner.dispose();
});

test('15B native rendering observes direct control/layout/data structural changes without extra global watchers', () => {
  const owner = createOwner();
  const page = makeSurface(owner);
  const observed = [];
  const off = page.subscribe(
    (_nodes, event) => observed.push({ action: event.action, paths: event.paths }),
    'Page scope only',
  );
  page.nodes.layout.addChild('footer', undefined, null, 'ui-layout-node');
  page.nodes.control.getChild('result').getChild('value').setValue('result');
  page.nodes.state.addChild('label', 'x');
  page.nodes.state.getChild('label').delete();
  assert.equal(observed.length, 4);
  assert.deepEqual(
    observed.map((event) => event.action),
    ['add', 'set', 'add', 'deleted'],
  );
  assert.ok(
    owner.context
      .subscriptionInfo(page.levelPath)
      .filter((info) => info.label === 'Page scope only')
      .every((info) => info.targetType === 'node'),
    'owned render registrations must use native node identities, not global paths',
  );
  off();
  page.dispose();
  owner.dispose();
});

test('15B incomplete control cannot publish a falsely ready Page/Popup', () => {
  const owner = createOwner();
  assert.throws(
    () =>
      new Ctx2UiSurfaceRuntime(
        owner,
        { host: 'popup', kind: 'test', instanceId: 'missing-result' },
        ({ control }) => {
          control.addChild('invocation');
        },
      ),
    /incomplete/i,
  );
  assert.equal(owner.context.getNode('ctx.ui.level'), null);
  assert.throws(
    () =>
      new Ctx2UiSurfaceRuntime(
        owner,
        { host: 'page', kind: 'test', instanceId: 'missing-invocation' },
        () => {},
      ),
    /incomplete/i,
  );
  assert.equal(owner.context.getNode('ctx.ui.level'), null);
  owner.dispose();
});

test('15B reentrant child opening during content release must not orphan an attached native parent', () => {
  const owner = createOwner();
  let page;
  let child = null;
  let released = 0;
  let capturedParent;
  page = makeSurface(owner, 'page', null, {
    release: () => {
      released++;
      child = owner.host.createUiLevel(
        { host: 'popup', kind: 'reentrant', instanceId: 'late-child' },
        capturedParent,
      );
    },
  });
  capturedParent = page.level;
  // No partially released Page may stay attached without a managed close.
  page.dispose();
  assert.equal(released, 1);
  assert.strictEqual(owner.context.getNode('ctx.ui.level'), capturedParent);
  assert.equal(owner.host.closeUiLevel(child), true);
  assert.equal(owner.context.getNode('ctx.ui.level'), null);
  owner.dispose();
});

// WR-02: exercise only the common owner contract. The fixture capabilities
// do not claim to implement real Entry/List/component recovery (WR-03).
const recoverySnapshot = (state = {}, hasChanges = false) => ({
  invocation: { kind: 'test' },
  state,
  hasChanges,
});
const recoveryProvider = (overrides = {}) => ({
  capture: () => ({ status: 'captured', snapshot: recoverySnapshot() }),
  apply: () => {},
  verify: () => true,
  ...overrides,
});
const recoverableSurface = (root, parent = null) =>
  makeSurface(root, parent ? 'popup' : 'page', parent, { recoveryPolicy: 'recoverable' });

test('WR-02 undeclared, excluded and unsupported owners never report successful empty capture', async () => {
  const root = createOwner();
  const page = makeSurface(root);
  const child = makeSurface(root, 'popup', page, { recoveryPolicy: 'excluded' });
  const leaf = recoverableSurface(root, child);
  try {
    assert.equal(page.recoveryPolicy, 'unclassified');
    assert.equal(child.recoveryPolicy, 'excluded');
    assert.equal(leaf.recoveryPolicy, 'recoverable');
    for (const surface of [page, child]) {
      assert.throws(() => surface.registerRecoveryCapability(recoveryProvider()), /classified/);
      await assert.rejects(surface.captureRecovery(), /classified/);
    }
    await assert.rejects(leaf.captureRecovery(), /unavailable/);
    await assert.rejects(leaf.restoreRecovery(recoverySnapshot()), /unavailable/);
    assert.throws(() => leaf.registerRecoveryCapability({ capture() {} }), /Incomplete/);
    leaf.registerRecoveryCapability(recoveryProvider());
    assert.throws(() => leaf.registerRecoveryCapability(recoveryProvider()), /already registered/);
    assert.equal((await leaf.captureRecovery()).snapshot.hasChanges, false);
    assert.ok(leaf.isActive && child.isActive && page.isActive);
  } finally {
    destroy(root, leaf, child, page);
  }
});

test('WR-02 independent physical owners preserve clean and changed snapshots, undefined and private bytes', async () => {
  const root = createOwner();
  const page = recoverableSurface(root);
  const popup = recoverableSurface(root, page);
  const source = recoverySnapshot(
    { value: undefined, nullable: null, picture: new Blob(['image']), edits: ['A'] },
    true,
  );
  try {
    page.registerRecoveryCapability(recoveryProvider());
    popup.registerRecoveryCapability(
      recoveryProvider({ capture: () => ({ status: 'captured', snapshot: source }) }),
    );
    const clean = await page.captureRecovery();
    const dirty = await popup.captureRecovery();
    source.state.edits.push('B');
    assert.equal(clean.snapshot.hasChanges, false);
    assert.equal(dirty.snapshot.hasChanges, true);
    assert.equal(Object.hasOwn(dirty.snapshot.state, 'value'), true);
    assert.equal(dirty.snapshot.state.value, undefined);
    assert.equal(dirty.snapshot.state.nullable, null);
    assert.deepEqual(dirty.snapshot.state.edits, ['A']);
    assert.equal(await dirty.snapshot.state.picture.text(), 'image');
    assert.notEqual(dirty.snapshot.state.picture, source.state.picture);
  } finally {
    destroy(root, popup, page);
  }
});

test('WR-02 blocked capture is explicit and cannot expose arbitrary private reason data', async () => {
  const root = createOwner();
  const page = recoverableSurface(root);
  let result = { status: 'blocked', reason: 'sensitive-input', secret: 'private' };
  try {
    page.registerRecoveryCapability(recoveryProvider({ capture: () => result }));
    assert.deepEqual(await page.captureRecovery(), {
      status: 'blocked',
      reason: 'sensitive-input',
    });
    for (const reason of ['operation-in-progress', 'not-ready', 'incomplete-state']) {
      result = { status: 'blocked', reason };
      assert.deepEqual(await page.captureRecovery(), result);
    }
    result = { status: 'blocked', reason: 'SECRET' };
    await assert.rejects(page.captureRecovery(), /Invalid UI Surface recovery capture result/);
    assert.ok(page.isActive);
  } finally {
    destroy(root, page);
  }
});

test('WR-02 rejects unsupported or lossy semantic data before persistence or apply', () => {
  const cyclic = {};
  cyclic.self = cyclic;
  const hidden = Object.defineProperty({}, 'hidden', { value: 1 });
  const getter = Object.defineProperty({}, 'value', {
    enumerable: true,
    get() {
      throw new Error('must not read');
    },
  });
  const blob = new Blob(['picture']);
  blob.extra = 'not a canonical Blob';
  const customArray = [1];
  customArray.extra = 2;
  const invalid = [
    cyclic,
    hidden,
    getter,
    blob,
    customArray,
    new Date(),
    new Map(),
    new Set(),
    new Uint8Array(1),
    () => {},
    Symbol(),
    NaN,
    Infinity,
    2n,
    new Array(2),
    { [Symbol()]: 'lost' },
    new File(['x'], 'x.jpg'),
  ];
  for (const value of invalid) {
    assert.throws(
      () => cloneUiSurfaceRecoverySnapshot(recoverySnapshot({ value })),
      /Invalid semantic recovery value/,
    );
  }
  for (const snapshot of [
    null,
    {},
    { ...recoverySnapshot(), hasChanges: 1 },
    { ...recoverySnapshot(), state: [] },
    { ...recoverySnapshot(), extra: true },
  ]) {
    assert.throws(
      () => cloneUiSurfaceRecoverySnapshot(snapshot),
      /Invalid semantic recovery value/,
    );
  }
});

test('WR-02 apply completes before independent verification, which sees original expectation', async () => {
  const root = createOwner();
  const page = recoverableSurface(root);
  let finishApply;
  const applying = new Promise((resolve) => {
    finishApply = resolve;
  });
  let actual;
  const steps = [];
  const snapshot = recoverySnapshot({ value: ['before'] }, true);
  try {
    page.registerRecoveryCapability(
      recoveryProvider({
        async apply(state) {
          steps.push('apply');
          await applying;
          actual = structuredClone(state);
          state.value.push('mutated input');
          steps.push('applied');
        },
        verify(expected) {
          steps.push('verify');
          assert.deepEqual(expected, actual);
          return true;
        },
      }),
    );
    const recovery = page.restoreRecovery(snapshot);
    assert.deepEqual(steps, ['apply']);
    finishApply();
    await recovery;
    assert.deepEqual(steps, ['apply', 'applied', 'verify']);
    assert.deepEqual(snapshot.state.value, ['before']);
  } finally {
    destroy(root, page);
  }
});

test('WR-02 failed apply or verification is never reported as successful recovery', async () => {
  const root = createOwner();
  const page = recoverableSurface(root);
  let failApply = true;
  let verifyCalls = 0;
  try {
    page.registerRecoveryCapability(
      recoveryProvider({
        apply() {
          if (failApply) throw new Error('apply failed');
        },
        verify() {
          verifyCalls++;
          return false;
        },
      }),
    );
    await assert.rejects(page.restoreRecovery(recoverySnapshot()), /apply failed/);
    assert.equal(verifyCalls, 0);
    failApply = false;
    await assert.rejects(page.restoreRecovery(recoverySnapshot()), /verification failed/);
    assert.equal(verifyCalls, 1);
    assert.ok(page.isActive);
  } finally {
    destroy(root, page);
  }
});

test('WR-02 async capture cannot succeed after retirement or replacement at the same path', async () => {
  const root = createOwner();
  const old = recoverableSurface(root);
  let finish;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  let replacement;
  try {
    old.registerRecoveryCapability(recoveryProvider({ capture: () => pending }));
    const capturing = old.captureRecovery();
    old.dispose();
    replacement = recoverableSurface(root);
    assert.equal(replacement.levelPath, old.levelPath);
    finish({ status: 'captured', snapshot: recoverySnapshot() });
    await assert.rejects(capturing, /retired|not active/);
    await assert.rejects(replacement.captureRecovery(), /unavailable/);
  } finally {
    destroy(root, replacement, old);
  }
});

test('WR-02 retired owner cannot apply or verify a replacement Surface', async () => {
  const root = createOwner();
  const old = recoverableSurface(root);
  let finish;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  let verified = false;
  let replacement;
  try {
    old.registerRecoveryCapability(
      recoveryProvider({
        apply: () => pending,
        verify: () => {
          verified = true;
          return true;
        },
      }),
    );
    const restoring = old.restoreRecovery(recoverySnapshot());
    old.dispose();
    replacement = recoverableSurface(root);
    finish();
    await assert.rejects(restoring, /retired|not active/);
    assert.equal(verified, false);
    assert.ok(replacement.isActive);
  } finally {
    destroy(root, replacement, old);
  }
});

test('WR-02 real Entry and List owners use the existing invocation recoverable flag', async () => {
  for (const recoverable of [true, false, undefined]) {
    const root = createOwner();
    let list;
    let entry;
    try {
      const invocation = { behavior: { recoverable } };
      list = new Ctx2UiListRuntime(root, 'sys-users', undefined, { invocation });
      entry = new Ctx2UiEntryRecordsRuntime(
        root,
        'sys-users',
        { original: {}, current: {} },
        { parent: list.surface, invocation },
      );
      const expected =
        recoverable === undefined ? 'unclassified' : recoverable ? 'recoverable' : 'excluded';
      assert.equal(list.surface.recoveryPolicy, expected);
      assert.equal(entry.surface.recoveryPolicy, expected);
      const error = recoverable ? /unavailable/ : /classified/;
      await assert.rejects(list.surface.captureRecovery(), error);
      await assert.rejects(entry.surface.captureRecovery(), error);
    } finally {
      entry?.dispose();
      list?.dispose();
      root.dispose();
    }
  }
});

test('WR-02 real generic popup definitions explicitly classify transient and meaningful business surfaces', async () => {
  const definitions = [
    SIGN_IN_POPUP,
    REGISTER_POPUP,
    RESET_PASSWORD_POPUP,
    CHANGE_PASSWORD_POPUP,
    UNSAVED_CHANGES_POPUP,
    CHANGE_REPORT_POPUP,
    createMessagePopupDefinition('message.alert', 'Notice', []),
    createMessagePopupDefinition('message.error', 'Error', []),
  ];
  const readonly = uiReadonlyObjectPopupDefinition(Object.keys(allManatOSValueObjectMetadata)[0]);
  for (const [definition, policy] of [
    ...definitions.map((def) => [def, 'excluded']),
    [readonly, 'recoverable'],
    [{ ...definitions[6], recovery: undefined }, 'unclassified'],
  ]) {
    const root = createOwner();
    let popup;
    try {
      popup = new Ctx2UiPopupRuntime(root, definition);
      assert.equal(popup.surface.recoveryPolicy, policy);
      await assert.rejects(
        popup.surface.captureRecovery(),
        policy === 'recoverable' ? /unavailable/ : /classified/,
      );
    } finally {
      popup?.dispose();
      root.dispose();
    }
  }
});

test('WR-02 same-owner authorization refresh invalidates async recovery without retiring the Surface', async () => {
  const root = createOwner();
  const user = runtimeUserWithoutPlatform(
    { id: 'recovery-user', name: 'Owner', role: 'Admin' },
    root.currentPlatformId,
  );
  root.setUser(user, 'password');
  const page = recoverableSurface(root);
  let finish;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  try {
    page.registerRecoveryCapability(recoveryProvider({ capture: () => pending }));
    const capturing = page.captureRecovery();
    root.setUser(user);
    assert.ok(page.isActive);
    finish({ status: 'captured', snapshot: recoverySnapshot() });
    await assert.rejects(capturing, /authorization changed/);
  } finally {
    destroy(root, page);
  }
});

test('WR-03 Storage wizard recovery uses its one draft authority, excludes secrets and invalidates live verification', async () => {
  const field = (key, secret = false) => ({
    key,
    label: key,
    type: secret ? 'password' : 'text',
    required: false,
    secret,
  });
  const host = field('host'),
    password = field('password', true),
    database = field('database');
  const adapter = {
    id: 'database',
    tabs: [
      { id: 'connection', fields: [host, password] },
      {
        id: 'database',
        fields: [database],
        retainWhenConfiguredBy: ['database'],
        requiresConnection: true,
      },
      { id: 'verified-only', fields: [], requiresConnection: true },
    ],
    targetWorkflow: { connectionTest: true, databaseDiscovery: true, databaseFieldKey: 'database' },
    capabilities: [],
  };
  const catalogue = { adapters: [adapter] };
  let requests = 0;
  const transport = {
    async storageTargetOperation() {
      requests++;
      return { ok: true };
    },
    async addStorageConfiguration() {
      throw Error('unexpected save');
    },
    async updateStorageConfiguration() {
      throw Error('unexpected save');
    },
  };
  const fresh = (configuration = null, readOnly = false) => {
    const root = createOwner();
    const surface = makeSurface(root, 'popup', null, { recoveryPolicy: 'recoverable' });
    const workflow = new UiStorageWorkflowController(catalogue, configuration, readOnly, transport);
    let tab = 'configuration';
    surface.registerRecoveryCapability(
      workflow.recoveryCapability({
        current: () => tab,
        select: (id) => {
          tab = id;
        },
      }),
    );
    return {
      root,
      surface,
      workflow,
      tab: (id) => {
        tab = id;
      },
      close: () => {
        workflow.dispose();
        destroy(root, surface);
      },
    };
  };
  const a = fresh(),
    b = fresh(),
    denied = fresh(null, true),
    unverified = fresh();
  try {
    const clean = await a.surface.captureRecovery();
    assert.equal(clean.status, 'captured');
    assert.equal(clean.snapshot.hasChanges, false);
    a.workflow.rename('Draft');
    a.workflow.edit(host, 'localhost');
    a.workflow.edit(password, 'do not persist');
    const withoutSecret = await a.surface.captureRecovery();
    assert.equal(withoutSecret.status, 'captured');
    assert.equal(withoutSecret.snapshot.hasChanges, true);
    assert.equal(JSON.stringify(withoutSecret).includes('do not persist'), false);
    a.workflow.edit(password, '');
    await a.workflow.operation('test-connection');
    a.workflow.selectDatabaseMode('existing');
    a.workflow.edit(database, 'ChosenDatabase');
    a.tab('database');
    const captured = await a.surface.captureRecovery();
    assert.equal(captured.status, 'captured');
    assert.equal(captured.snapshot.hasChanges, true);
    assert.equal(JSON.stringify(captured).includes('password'), false);
    assert.equal(JSON.stringify(captured).includes('verified'), false);
    await b.surface.restoreRecovery(captured.snapshot);
    assert.equal(b.workflow.connectionState, 'idle');
    assert.equal(b.workflow.draft.settings.database, 'ChosenDatabase');
    assert.equal(b.workflow.databaseMode, 'existing');
    assert.equal(b.workflow.hasUnsavedChanges(), true);
    assert.deepEqual(await b.surface.captureRecovery(), captured);
    await assert.rejects(denied.surface.restoreRecovery(captured.snapshot), /compatible baseline/);
    assert.equal(requests, 1);
    await assert.rejects(
      unverified.surface.restoreRecovery({
        ...captured.snapshot,
        state: { ...captured.snapshot.state, tab: 'verified-only' },
      }),
      /current verification/,
    );
    assert.equal(unverified.workflow.connectionState, 'idle');
    a.workflow.busy = true;
    assert.deepEqual(await a.surface.captureRecovery(), {
      status: 'blocked',
      reason: 'operation-in-progress',
    });
  } finally {
    a.close();
    b.close();
    denied.close();
    unverified.close();
  }
});

test('WR-03 readonly value-object viewer captures its parent collection identity, not stale record data', async () => {
  const root = createOwner();
  const row = { id: '123e4567-e89b-42d3-a456-426614174000', providerName: 'Private data' };
  const parent = makeSurface(root, 'page', null, {
    recoveryPolicy: 'recoverable',
    prepare: ({ control, state, data }) => {
      control.getChild('invocation').addChild('entityName', 'sysUsers');
      state.addChild('entry', undefined).populate({ uiViewKey: 'main' });
      data
        .addChild('relatedCollections', undefined)
        .populate({ externalIdentities: { rows: [row], loading: false, error: null } });
    },
  });
  let popup;
  try {
    popup = new Ctx2UiPopupRuntime(
      root,
      uiReadonlyObjectPopupDefinition('external-identities', root),
      {
        parent,
        invocation: {
          params: {
            objectKey: 'external-identities',
            collectionKey: 'externalIdentities',
            record: row,
          },
        },
      },
    );
    popup.surface.registerRecoveryCapability(
      uiReadonlyObjectRecoveryCapability(parent, () => popup.level.data.content, root),
    );
    const captured = await popup.surface.captureRecovery();
    assert.equal(captured.status, 'captured');
    assert.equal(captured.snapshot.hasChanges, false);
    assert.equal(JSON.stringify(captured).includes('Private data'), false);
    assert.deepEqual(captured.snapshot.invocation, {
      kind: 'semantic.readonlyObject',
      objectKey: 'external-identities',
      collectionKey: 'externalIdentities',
      recordId: row.id,
    });
    await popup.surface.restoreRecovery(captured.snapshot);
    popup.dispose();
    const freshRow = { ...row, providerName: 'Freshly authorized' };
    parent.nodes.data
      .getChild('relatedCollections')
      .getChild('externalIdentities')
      .setValue({ rows: [freshRow], loading: false, error: null });
    popup = new Ctx2UiPopupRuntime(
      root,
      uiReadonlyObjectPopupDefinition('external-identities', root),
      {
        parent,
        invocation: {
          params: {
            objectKey: 'external-identities',
            collectionKey: 'externalIdentities',
            record: freshRow,
          },
        },
      },
    );
    popup.surface.registerRecoveryCapability(
      uiReadonlyObjectRecoveryCapability(parent, () => popup.level.data.content, root),
    );
    await popup.surface.restoreRecovery(captured.snapshot);
    assert.deepEqual(await popup.surface.captureRecovery(), captured);
    parent.nodes.data
      .getChild('relatedCollections')
      .getChild('externalIdentities')
      .setValue({ rows: [], loading: false, error: 'unavailable' });
    assert.deepEqual(await popup.surface.captureRecovery(), {
      status: 'blocked',
      reason: 'incomplete-state',
    });
    await assert.rejects(popup.surface.restoreRecovery(captured.snapshot), /authorized parent row/);
  } finally {
    popup?.dispose();
    destroy(root, parent);
  }
});

test('WR-03 active picture recovery round trips private source bytes, staged batch and exact editor geometry without acceptance', async () => {
  const policy = pictureEditorPolicy('sys-users', 'picture');
  const files = [
    new File(['first'], 'first.png', { type: 'image/png', lastModified: 1 }),
    new File(['second'], 'second.png', { type: 'image/png', lastModified: 2 }),
  ];
  const initial = {
    canvasWidth: 560,
    canvasHeight: 560,
    imageWidth: 560,
    imageHeight: 560,
    scale: 1,
    origin: { x: 0, y: 0 },
    crop: null,
    tool: 'move',
    cropMode: 'proportional',
    edited: false,
  };
  const edited = {
    ...initial,
    scale: 2,
    origin: { x: -100, y: -200 },
    crop: { x: 10, y: 20, width: 100, height: 100 },
    tool: 'crop',
    edited: true,
  };
  const staged = { contentType: 'image/png', dataBase64: btoa('first'), size: 5 };
  function fresh(sources) {
    const root = createOwner();
    const surface = makeSurface(root, 'popup', null, { recoveryPolicy: 'recoverable' });
    const state = {
      index: 0,
      prepared: [null, null],
      transform: structuredClone(initial),
      busy: false,
      applied: 0,
    };
    surface.registerRecoveryCapability(
      pictureEditorRecoveryCapability({
        field: 'picture',
        collection: true,
        files: sources,
        policy,
        live: () => surface.isActive,
        busy: () => state.busy,
        index: () => state.index,
        prepared: () => state.prepared,
        transform: () => state.transform,
        apply: async (index, prepared, transform) => {
          state.index = index;
          state.prepared = prepared;
          state.transform = transform;
          state.applied++;
        },
      }),
    );
    return { surface, state, dispose: () => destroy(root, surface) };
  }
  const a = fresh(files);
  let b, wrong;
  try {
    Object.assign(a.state, { index: 1, prepared: [staged, null], transform: edited });
    const captured = await a.surface.captureRecovery();
    assert.equal(captured.status, 'captured');
    assert.equal(captured.snapshot.hasChanges, true);
    assert.equal(Object.getPrototypeOf(captured.snapshot.state.sources[0].bytes), Blob.prototype);
    const recreated = pictureRecoveryFiles(captured.snapshot.state, policy);
    assert.deepEqual(await Promise.all(recreated.map((f) => f.text())), ['first', 'second']);
    b = fresh(recreated);
    await b.surface.restoreRecovery(captured.snapshot);
    assert.equal(b.state.index, 1);
    assert.deepEqual(b.state.prepared, [staged, null]);
    assert.deepEqual(b.state.transform, edited);
    assert.equal(b.state.applied, 1);
    wrong = fresh([
      new File(['FIRST'], 'first.png', { type: 'image/png', lastModified: 1 }),
      recreated[1],
    ]);
    await assert.rejects(wrong.surface.restoreRecovery(captured.snapshot), /source changed/);
    assert.equal(wrong.state.applied, 0);
    const invalid = structuredClone(captured.snapshot);
    invalid.state.transform.crop.x = -100;
    await assert.rejects(b.surface.restoreRecovery(invalid), /Invalid recovery crop/);
    assert.equal(b.state.applied, 1);
    a.state.busy = true;
    assert.deepEqual(await a.surface.captureRecovery(), {
      status: 'blocked',
      reason: 'operation-in-progress',
    });
    a.state.busy = false;
    a.state.transform = { ...edited, scale: 8 };
    assert.deepEqual(await a.surface.captureRecovery(), {
      status: 'blocked',
      reason: 'incomplete-state',
    });
  } finally {
    a.dispose();
    b?.dispose();
    wrong?.dispose();
  }
});

test('WR-03 ordinary Configuration recovery admits all nonsecret edits against the fresh Page', async () => {
  const ready = () => true,
    busy = () => false;
  const setting = {
    id: 'size',
    value: '10',
    valueType: 'number',
    editable: true,
    enabled: true,
    sensitive: false,
  };
  const secret = { ...setting, id: 'secret', value: null, valueType: 'secret', sensitive: true };
  const create = (item = setting, readOnly = false) => {
    let drafts = new Map();
    const owner = uiConfigurationPageRecovery({
      ready,
      busy,
      readOnly: () => readOnly,
      element: () => ({ querySelectorAll: () => [] }),
      items: () => [item, secret],
      drafts: () => drafts,
      replace: (value) => {
        drafts = value;
      },
    });
    let route = { kind: 'administration', path: '/configuration' };
    const capability = uiOrdinaryPageRecovery(() => ({ route, content: owner }));
    return {
      capability,
      edit: (id, value) => drafts.set(id, value),
      drafts: () => drafts,
      route: (value) => {
        route = value;
      },
    };
  };
  const old = create();
  old.edit('size', '-3');
  old.edit('secret', 'private');
  assert.deepEqual(old.capability.capture(), { status: 'blocked', reason: 'sensitive-input' });
  old.edit('secret', '');
  const { snapshot } = old.capability.capture();
  assert.equal(snapshot.hasChanges, true);
  assert.equal(JSON.stringify(snapshot).includes('secret'), false);
  const fresh = create();
  await fresh.capability.apply(snapshot.state, snapshot.invocation);
  assert.equal(fresh.drafts().get('size'), '-3');
  assert.equal(fresh.capability.verify(snapshot.state, snapshot.invocation), true);
  for (const incompatible of [create({ ...setting, value: '20' }), create(setting, true)]) {
    await assert.rejects(
      incompatible.capability.apply(snapshot.state, snapshot.invocation),
      /setting changed/,
    );
    assert.equal(incompatible.drafts().size, 0);
  }
  const wrongPage = create();
  wrongPage.route({ kind: 'administration', path: '/system-settings' });
  await assert.rejects(
    wrongPage.capability.apply(snapshot.state, snapshot.invocation),
    /owner unavailable/,
  );
});

test('WR-03 ordinary Storage page draft requires fresh adapter admission', async () => {
  const base = {
    selectedConfigurationId: 'old',
    runningConfigurationId: 'old',
    debugging: { apiStorageContextEnabled: false, outputDirectory: '/old' },
    configurations: [
      { id: 'old', adapterId: 'a', status: 'ready' },
      { id: 'next', adapterId: 'a', status: 'ready' },
    ],
    adapters: [{ id: 'a', runtimeAvailable: true }],
  };
  const create = (snapshot = base, readOnly = false) => {
    let draft = { selected: 'old', debugEnabled: false, debugDirectory: '/old' };
    const owner = uiStoragePageRecovery({
      ready: () => true,
      busy: () => false,
      readOnly: () => readOnly,
      snapshot: () => snapshot,
      draft: () => draft,
      replace: (value) => {
        draft = value;
      },
    });
    const capability = uiOrdinaryPageRecovery(() => ({
      route: { kind: 'administration', path: '/system-settings' },
      content: owner,
    }));
    return {
      capability,
      draft: () => draft,
      edit: (value) => {
        draft = value;
      },
    };
  };
  const source = create(),
    fresh = create();
  source.edit({ selected: 'next', debugEnabled: true, debugDirectory: '/draft' });
  const { snapshot } = source.capability.capture();
  assert.equal(snapshot.hasChanges, true);
  await fresh.capability.apply(snapshot.state, snapshot.invocation);
  assert.deepEqual(fresh.draft(), source.draft());
  assert.equal(fresh.capability.verify(snapshot.state, snapshot.invocation), true);
  const unavailable = create({ ...base, adapters: [{ id: 'a', runtimeAvailable: false }] });
  await assert.rejects(
    unavailable.capability.apply(snapshot.state, snapshot.invocation),
    /selection unavailable/,
  );
  assert.equal(unavailable.draft().selected, 'old');
});

/** Actual CTX2 owners and canonical application session retirement. The
 * controllable persistence port models transaction completion; WR-04's native
 * Chromium suite separately exercises the real implementation of that port. */
function outageFixture(hostOverrides = {}, storeOverrides = {}) {
  const ui = new Ctx2ApplicationState('outage-test', '1', createMemoryUiStateRuntime());
  const root = ui.nativeRoot;
  const user = runtimeUserWithoutPlatform(
    { id: 'outage-user', name: 'Owner', role: 'Admin' },
    root.currentPlatformId,
  );
  ui.setRuntimeUser(user, 'password');
  ui.setUserSession('active', Date.now() + 60000);
  const events = [];
  let record = null,
    writes = 0,
    hostRetired = false;
  const store = {
    async write(capture, expected) {
      events.push('write');
      assert.equal(expected, record?.packageId ?? null);
      const next = {
        ...structuredClone(capture),
        userId: 'outage-user',
        host: host.host,
        version: 1,
        packageId: `generation-${++writes}`,
        capturedAt: 123,
      };
      // A test can defer completion or inject an abort at this exact boundary.
      await storeOverrides.beforeCommit?.(next, record);
      record = next;
      events.push('committed');
      return structuredClone(next);
    },
  };
  const host = {
    host: 'ng1',
    freeze() {
      events.push('freeze');
      hostOverrides.freeze?.();
    },
    ordinaryPage: hostOverrides.ordinaryPage,
    async retirePresentation() {
      events.push('presentation-retire');
      assert.equal(root.context.getNode('ctx.ui.level'), null);
      await hostOverrides.retirePresentation?.();
      hostRetired = true;
    },
    presentationRetired: () => hostRetired && (hostOverrides.presentationRetired?.() ?? true),
    ...(hostOverrides.host ? { host: hostOverrides.host } : {}),
  };
  const cycle = new UiWorkspaceOutageRecovery(ui, host, store);
  const surface = (
    name,
    parent = null,
    {
      policy = 'recoverable',
      dirty = false,
      capture,
      release,
      kind = parent ? 'popup' : 'page',
      register = true,
    } = {},
  ) => {
    const owner = makeSurface(root, kind, parent, {
      recoveryPolicy: policy,
      release: () => {
        events.push(`close:${name}`);
        release?.();
      },
    });
    if (policy === 'recoverable' && register)
      owner.registerRecoveryCapability(
        recoveryProvider({
          capture: () => {
            events.push(`capture:${name}`);
            return capture
              ? capture(owner)
              : {
                  status: 'captured',
                  snapshot: {
                    invocation: { name, host: kind },
                    state: { selection: name, absent: undefined },
                    hasChanges: dirty,
                  },
                };
          },
        }),
      );
    return owner;
  };
  return {
    ui,
    root,
    user,
    cycle,
    host,
    store,
    events,
    surface,
    get record() {
      return record;
    },
    get writes() {
      return writes;
    },
    cleanup() {
      ui.destroy();
    },
  };
}

function deferredOutage() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('Recovery report uses the standard Popup and only meaningful actions', () => {
  assert.equal(changeReportPopupDefinition(), CHANGE_REPORT_POPUP);
  const proposal = changeReportPopupDefinition({ recoveryReportKind: 'proposal' });
  assert.equal(proposal.id, 'semantic.workspaceRecovery');
  assert.equal(proposal.showLanguageSelection, true);
  assert.equal(proposal.allowDebugger, true);
  assert.deepEqual(
    proposal.view.actions.map((action) => action.id),
    ['forget', 'recover'],
  );
  assert.deepEqual(
    changeReportPopupDefinition({
      recoveryReportKind: 'proposal',
      recoveryMultiple: true,
    }).view.actions.map((action) => action.id),
    ['next', 'forget', 'recover'],
  );
  assert.deepEqual(
    changeReportPopupDefinition({ recoveryReportKind: 'success' }).view.actions.map(
      (action) => action.id,
    ),
    ['acknowledge'],
  );
});

test('WR-05 captures and closes deepest-first and writes the complete image once', async () => {
  const entered = deferredOutage(),
    commit = deferredOutage();
  const f = outageFixture(
    {},
    {
      beforeCommit: async () => {
        entered.resolve();
        await commit.promise;
      },
    },
  );
  const list = f.surface('list');
  const entry = f.surface('entry', list, { dirty: true });
  const transient = f.surface('transient', entry, { policy: 'excluded' });
  f.surface('child', transient, { dirty: true });
  try {
    const flight = f.cycle.captureAndRetire();
    assert.equal(f.cycle.captureAndRetire(), flight);
    await entered.promise;
    assert.deepEqual(f.events, [
      'freeze',
      'capture:child',
      'close:child',
      'close:transient',
      'capture:entry',
      'close:entry',
      'capture:list',
      'close:list',
      'presentation-retire',
      'write',
    ]);
    assert.equal(f.root.context.getNode('ctx.ui.level'), null);
    assert.equal(f.root.preferenceOwnerId, 'outage-user');
    commit.resolve();
    assert.equal((await flight).status, 'retired');
    assert.deepEqual(
      f.record.surfaces.map((s) => s.snapshot.invocation.name),
      ['child', 'entry', 'list'],
    );
    assert.deepEqual(
      f.record.surfaces.map((s) => s.parentId),
      [f.record.surfaces[1].surfaceId, f.record.surfaces[2].surfaceId, null],
    );
    assert.equal(f.root.preferenceOwnerId, null);
    assert.equal(f.writes, 1);
    assert.equal((await f.cycle.captureAndRetire()).status, 'retired');
    assert.equal(f.writes, 1);
  } finally {
    commit.resolve();
    f.cleanup();
  }
});

test('WR-05 unavailable middle surface omits dependent children and preserves recoverable Page', async () => {
  const f = outageFixture();
  const page = f.surface('page');
  const blocked = f.surface('blocked', page, {
    capture: () => ({ status: 'blocked', reason: 'sensitive-input' }),
  });
  f.surface('child', blocked);
  try {
    assert.equal((await f.cycle.captureAndRetire()).status, 'retired');
    assert.deepEqual(
      f.record.surfaces.map((s) => s.snapshot.invocation.name),
      ['page'],
    );
    assert.equal(f.root.context.getNode('ctx.ui.level'), null);
  } finally {
    f.cleanup();
  }
});

test('WR-05 storage failure still closes the workspace and retires the identity', async () => {
  const f = outageFixture(
    {},
    {
      beforeCommit: () => {
        throw Error('unavailable storage');
      },
    },
  );
  const page = f.surface('page', null, { dirty: true });
  try {
    assert.deepEqual(await f.cycle.captureAndRetire(), {
      status: 'retired',
      workspaceId: f.cycle.workspaceId,
      packageId: null,
    });
    assert.equal(page.isActive, false);
    assert.equal(f.record, null);
    assert.equal(f.root.preferenceOwnerId, null);
    assert.equal(f.events.filter((e) => e === 'write').length, 1);
  } finally {
    f.cleanup();
  }
});

test('WR-05 EJS ordinary Page is the real clean root beneath popup chain (or sole Page)', async () => {
  for (const popup of [false, true]) {
    const ordinary = recoveryProvider({
      capture: () => ({
        status: 'captured',
        snapshot: {
          invocation: { kind: 'page', path: '/configuration' },
          state: { view: 'settings' },
          hasChanges: false,
        },
      }),
    });
    const f = outageFixture({ host: 'ejs1', ordinaryPage: () => ordinary });
    if (popup) f.surface('popup', null, { kind: 'popup', dirty: true });
    try {
      assert.equal((await f.cycle.captureAndRetire()).status, 'retired');
      assert.equal(f.record.surfaces.length, popup ? 2 : 1);
      assert.equal(f.record.surfaces.at(-1).snapshot.invocation.path, '/configuration');
      assert.equal(f.record.surfaces.at(-1).parentId, null);
      assert.equal(f.record.surfaces.at(-1).snapshot.hasChanges, false);
    } finally {
      f.cleanup();
    }
  }
});

test('WR-05 post-commit presentation cleanup retries without recapturing or rewriting a partly retired workspace', async () => {
  let throws = true,
    verified = false;
  const f = outageFixture({
    retirePresentation: () => {
      if (throws) throw Error('renderer cleanup failed');
    },
    presentationRetired: () => verified,
  });
  f.surface('page', null, { dirty: true });
  try {
    assert.equal((await f.cycle.captureAndRetire()).phase, 'retirement');
    const packageId = f.record.packageId;
    assert.equal(f.root.preferenceOwnerId, null);
    assert.equal(f.root.context.getNode('ctx.ui.level'), null);
    assert.equal(f.root.workspaceOutageFrozen, true);
    throws = false;
    assert.equal((await f.cycle.captureAndRetire()).phase, 'retirement');
    verified = true;
    assert.equal((await f.cycle.captureAndRetire()).status, 'retired');
    assert.equal(f.writes, 1);
    assert.equal(f.record.packageId, packageId);
    assert.equal(f.events.filter((e) => e === 'close:page').length, 1);
    assert.equal(f.root.workspaceOutageFrozen, false);
  } finally {
    f.cleanup();
  }
});

test('WR-05 a throwing child release cannot orphan its parent after a durable commit', async () => {
  const f = outageFixture();
  const base = f.surface('base');
  f.surface('child', base, {
    dirty: true,
    release: () => {
      throw Error('renderer failed');
    },
  });
  try {
    const result = await f.cycle.captureAndRetire();
    assert.equal(result.status, 'retired');
    assert.equal(f.root.context.getNode('ctx.ui.level'), null);
    assert.deepEqual(
      f.events.filter((e) => e.startsWith('close:')),
      ['close:child', 'close:base'],
    );
    assert.equal(f.record.surfaces.length, 2);
  } finally {
    f.cleanup();
  }
});

test('WR-05 expired and unverified authenticated sessions follow the identical outage path', async () => {
  for (const status of ['expired', 'unverified']) {
    const f = outageFixture();
    f.ui.setUserSession(status);
    f.surface('page', null, { dirty: true });
    try {
      assert.equal((await f.cycle.captureAndRetire()).status, 'retired');
      assert.equal(f.record.userId, 'outage-user');
      assert.equal(f.record.surfaces.length, 1);
      assert.equal(f.events.filter((e) => e === 'freeze').length, 1);
    } finally {
      f.cleanup();
    }
  }
});

test('WR-05 failed host freeze never disposes the workspace and idempotent retry may finish', async () => {
  let failing = true;
  const f = outageFixture({
    freeze: () => {
      if (failing) throw Error('gate failed');
    },
  });
  const page = f.surface('page', null, { dirty: true });
  try {
    assert.equal((await f.cycle.captureAndRetire()).phase, 'retirement');
    assert.ok(page.isActive);
    assert.equal(f.root.workspaceOutageFrozen, true);
    assert.equal(f.ui.hasVerifiedSession, false);
    assert.equal(f.writes, 0);
    failing = false;
    assert.equal((await f.cycle.captureAndRetire()).status, 'retired');
    assert.equal(f.events.filter((e) => e === 'freeze').length, 2);
  } finally {
    f.cleanup();
  }
});

test('WR-05 cannot promote a recoverable Popup into a root when its actual Page is not recoverable', async () => {
  const f = outageFixture();
  const base = f.surface('base', null, { policy: 'excluded' });
  const popup = f.surface('popup', base, { dirty: true });
  try {
    assert.equal((await f.cycle.captureAndRetire()).status, 'retired');
    assert.equal(f.writes, 0);
    assert.equal(base.isActive || popup.isActive, false);
  } finally {
    f.cleanup();
  }
});

test('WR-05 retries the canonical application retirement if native identity cleared before preference-owner cleanup', async () => {
  const f = outageFixture();
  f.surface('page', null, { dirty: true });
  const retire = f.ui.setRuntimeUser.bind(f.ui);
  let interrupted = true;
  f.ui.setRuntimeUser = (user, ...args) => {
    if (user === null && interrupted) {
      interrupted = false;
      f.root.setUser(null);
      throw new Error('application preference cleanup interrupted');
    }
    return retire(user, ...args);
  };
  try {
    assert.equal((await f.cycle.captureAndRetire()).phase, 'retirement');
    assert.equal(f.root.preferenceOwnerId, null);
    assert.equal(f.ui.uiState.preferenceOwnerId, 'outage-user');
    assert.equal((await f.cycle.captureAndRetire()).status, 'retired');
    assert.equal(f.ui.uiState.preferenceOwnerId, null);
    assert.equal(f.writes, 1);
  } finally {
    f.cleanup();
  }
});

function replayFixture({ ordinary = false, retainedPage = false, ...overrides } = {}) {
  const ui = new Ctx2ApplicationState('replay-test', '1', createMemoryUiStateRuntime());
  const root = ui.nativeRoot;
  const user = runtimeUserWithoutPlatform(
    { id: 'replay-user', name: 'Owner', role: 'Admin' },
    root.currentPlatformId,
  );
  ui.setRuntimeUser(user, 'password');
  ui.setUserSession('active', Date.now() + 60000);
  const events = [];
  const surfaces = ['list', 'entry', 'related', 'deep']
    .map((name, index) => ({
      surfaceId: name,
      parentId: index ? ['list', 'entry', 'related', 'deep'][index - 1] : null,
      snapshot: {
        invocation: {
          name,
          host: index === 0 || (retainedPage && index === 1) ? 'page' : 'popup',
          presentation: { layout: index === 0 || index === 2 ? 'list' : 'entry' },
        },
        state: { value: index, absent: undefined },
        hasChanges: index % 2 === 1,
      },
    }))
    .reverse();
  const pkg = {
    version: 1,
    workspaceId: 'original-workspace',
    packageId: 'original-generation',
    userId: 'replay-user',
    host: ordinary ? 'ejs1' : 'ng1',
    capturedAt: 123,
    platformId: root.currentPlatformId,
    language: ui.currentLanguageId.toUpperCase(),
    surfaces,
  };
  let saved = pkg,
    ordinaryOwner = null,
    lists = 0,
    deletes = 0;
  let interactive = false;
  const owners = [],
    values = new Map();
  const host = {
    host: pkg.host,
    hold() {
      events.push('hold');
    },
    async prepareContext(platform, language, signal) {
      events.push('context');
      assert.equal(platform, root.currentPlatformId);
      assert.equal(language, pkg.language);
      await overrides.prepare?.(signal);
    },
    async open(snapshot, parent, signal) {
      const { name } = snapshot.invocation;
      events.push('open:' + name);
      assert.equal(parent, owners.at(-1) ?? null);
      if (parent) assert(values.has(surfaces.find((s) => s.surfaceId === name).parentId));
      const capability = recoveryProvider({
        apply(state, invocation) {
          events.push('apply:' + name);
          assert.deepEqual(invocation, snapshot.invocation);
          if (overrides.apply) overrides.apply(name);
          values.set(name, structuredClone(state));
        },
        verify(state) {
          events.push('verify:' + name);
          if (overrides.verify && !overrides.verify(name)) return false;
          return !!values.get(name) && assert.deepEqual(values.get(name), state) === undefined;
        },
        report: () =>
          ['entry', 'deep'].includes(name)
            ? {
                kind: 'entry',
                count: 1,
                summary: 'changed',
                nodes: [{ id: 'field', label: 'Fresh authorized detail' }],
              }
            : null,
      });
      let result;
      if (ordinary && !parent) {
        ordinaryOwner = capability;
        result = { ordinary: capability };
      } else {
        const owner = makeSurface(
          root,
          overrides.host?.(name) ?? snapshot.invocation.host,
          parent?.native ?? null,
          {
            recoveryPolicy: 'recoverable',
            release: () => events.push('close:' + name),
          },
        );
        owner.registerRecoveryCapability(capability);
        result = { native: owner };
      }
      owners.push(result);
      await overrides.open?.(name, result, signal);
      return result;
    },
    ordinaryPage: () => ordinaryOwner,
    async retirePresentation() {
      events.push('retire');
      ordinaryOwner = null;
      owners.length = 0;
      values.clear();
      await overrides.retire?.();
    },
    presentationRetired: () => ordinaryOwner === null && owners.length === 0,
    resume(recovered) {
      events.push('resume:' + recovered);
      interactive = true;
    },
  };
  const store = {
    async list() {
      lists++;
      return saved ? [structuredClone(saved)] : [];
    },
    async read(workspaceId, packageId) {
      return saved?.workspaceId === workspaceId && saved?.packageId === packageId
        ? structuredClone(saved)
        : null;
    },
    async remove(workspaceId, packageId, signal, admit) {
      deletes++;
      events.push('remove');
      await overrides.remove?.(signal);
      if (overrides.commitAfterAbort !== true) signal.throwIfAborted();
      if (saved?.workspaceId !== workspaceId || saved?.packageId !== packageId) return false;
      // The commit-wins scenario simulates admission having already happened
      // before cancellation/transaction completion.
      if (overrides.commitAfterAbort !== true) admit?.();
      saved = null;
      return true;
    },
  };
  const replay = new UiWorkspaceRecoveryReplay(ui, host, store);
  return {
    ui,
    root,
    user,
    pkg,
    replay,
    store,
    host,
    events,
    owners,
    values,
    replace: (replacement) => {
      saved = replacement;
    },
    get saved() {
      return saved;
    },
    get lists() {
      return lists;
    },
    get deletes() {
      return deletes;
    },
    get interactive() {
      return interactive;
    },
    cleanup: () => ui.destroy(),
  };
}

test('Recovery proposal formats field deltas from an image created before report persistence', async () => {
  const f = replayFixture();
  try {
    const entry = f.saved.surfaces.find((surface) => surface.surfaceId === 'entry');
    entry.snapshot.invocation.entityName = 'sysUsers';
    entry.snapshot.state.fields = [
      { field: 'name', beforePresent: true, before: 'Before', after: 'After' },
    ];
    const result = await f.replay.discover();
    assert.equal(result.status, 'offered');
    const report = result.offers[0].report;
    const en = report.localized.EN.nodes[1];
    const el = report.localized.EL.nodes[1];
    assert.equal(en.children[0].details[0].from.label, 'Before');
    assert.equal(el.children[0].details[0].to.label, 'After');
    assert.doesNotMatch(en.label, /@CM\./);
    assert.doesNotMatch(el.label, /@CM\./);
    await f.replay.interrupt();
  } finally {
    f.cleanup();
  }
});

for (const mode of ['native', 'ordinary', 'retained']) {
  const ordinary = mode === 'ordinary';
  const retainedPage = mode === 'retained';
  test(
    'WR-06 restores every level in order and acknowledges exact verified generation — ' + mode,
    async () => {
      const f = replayFixture({ ordinary, retainedPage });
      try {
        const offer = await f.replay.discover();
        assert.equal(offer.status, 'offered');
        assert.equal(offer.offers[0].report.nodes.length, 4);
        assert.equal(offer.offers[0].report.count, 2);
        assert.equal(offer.offers[0].report.nodes[1].children, undefined);
        assert.equal((await f.replay.discover()).status, 'offered');
        assert.equal(f.lists, 1);
        assert.equal(f.root.workspaceReplayProtected, true);
        assert.equal(f.ui.hasVerifiedSession, true);
        assert.throws(() => f.root.freezeWorkspaceForOutage({}), /outage capture/);
        assert.equal((await f.replay.recover({ ...f.pkg, packageId: 'wrong' })).status, 'blocked');
        const result = await f.replay.recover(f.pkg);
        assert.equal(result.status, 'verified');
        assert.equal(result.report.nodes[1].children[0].label, 'Fresh authorized detail');
        assert.deepEqual(
          f.events.filter((e) => /^(open|apply):/.test(e)),
          [
            'open:list',
            'apply:list',
            'open:entry',
            'apply:entry',
            'open:related',
            'apply:related',
            'open:deep',
            'apply:deep',
          ],
        );
        assert.equal(f.saved.packageId, f.pkg.packageId);
        assert.equal(f.deletes, 0);
        assert.equal(f.interactive, false);
        assert.equal((await f.replay.forget(f.pkg)).status, 'blocked');
        const acknowledged = await f.replay.acknowledge(f.pkg);
        assert.deepEqual(acknowledged, {
          status: 'complete',
          disposition: 'acknowledged',
          interactive: true,
        });
        assert.equal(f.saved, null);
        assert.equal(f.owners.length, 4);
        if (retainedPage)
          assert.deepEqual(
            f.owners.map((o) => o.native.nodes.control.getChild('host').getValue()),
            ['page', 'page', 'popup', 'popup'],
          );
        assert.equal(f.root.workspaceReplayProtected, false);
        assert.equal(f.interactive, true);
        assert.equal(f.deletes, 1);
      } finally {
        f.cleanup();
      }
    },
  );
}

test('WR-06 rejects a changed Page/Popup presentation without consuming the package', async () => {
  const f = replayFixture({
    retainedPage: true,
    host: (name) => (name === 'entry' ? 'popup' : undefined),
  });
  try {
    assert.equal((await f.replay.discover()).status, 'offered');
    assert.equal((await f.replay.recover(f.pkg)).status, 'blocked');
    assert.equal(f.saved.packageId, f.pkg.packageId);
    assert.equal(f.root.context.getNode('ctx.ui.level'), null);
    assert.equal(f.deletes, 0);
  } finally {
    f.cleanup();
  }
});

test('WR-06 denied context and foreign scope never open or delete', async () => {
  const f = replayFixture();
  try {
    f.replace({ ...f.pkg, userId: 'different-user' });
    assert.equal((await f.replay.discover()).status, 'blocked');
    f.replace({ ...f.pkg, platformId: 'not-authorized' });
    assert.equal((await f.replay.discover()).status, 'offered');
    assert.equal((await f.replay.recover(f.pkg)).phase, 'context');
    assert.equal(f.owners.length, 0);
    assert.equal(f.deletes, 0);
  } finally {
    f.cleanup();
  }
});

test('WR-06 failure at each depth retires child-first and allows fresh retry without consuming', async () => {
  for (const failed of ['list', 'entry', 'related', 'deep']) {
    let fail = true;
    const f = replayFixture({
      apply(name) {
        if (fail && name === failed) throw Error('fresh baseline changed');
      },
    });
    try {
      await f.replay.discover();
      assert.equal((await f.replay.recover(f.pkg)).phase, 'verification');
      assert.equal(f.root.context.getNode('ctx.ui.level'), null);
      assert.deepEqual(
        f.events.filter((e) => e.startsWith('close:')),
        ['list', 'entry', 'related', 'deep']
          .slice(0, ['list', 'entry', 'related', 'deep'].indexOf(failed) + 1)
          .reverse()
          .map((n) => 'close:' + n),
      );
      assert.equal(f.saved.packageId, f.pkg.packageId);
      assert.equal(f.deletes, 0);
      fail = false;
      assert.equal((await f.replay.recover(f.pkg)).status, 'verified');
      assert.equal((await f.replay.acknowledge(f.pkg)).status, 'complete');
    } finally {
      f.cleanup();
    }
  }
});

test('WR-06 stale exact generation obstructs replay and acknowledgement; explicit rediscovery/Forget', async () => {
  const f = replayFixture();
  try {
    await f.replay.discover();
    f.replace({ ...f.pkg, packageId: 'newer' });
    assert.equal((await f.replay.recover(f.pkg)).phase, 'decision');
    assert.equal((await f.replay.forget(f.pkg)).status, 'blocked');
    const offer = await f.replay.discover(true);
    assert.equal(offer.offers[0].packageId, 'newer');
    await f.replay.recover(offer.offers[0]);
    f.replace({ ...f.pkg, packageId: 'newest' });
    assert.equal((await f.replay.acknowledge(offer.offers[0])).phase, 'acknowledgement');
    assert.equal(f.saved.packageId, 'newest');
    assert.equal(f.owners.length, 0);
    const latest = await f.replay.discover(true);
    assert.equal((await f.replay.forget(latest.offers[0])).disposition, 'forgotten');
    assert.equal(f.saved, null);
    assert.equal(f.interactive, true);
  } finally {
    f.cleanup();
  }
});

test('WR-06 late changed ancestor fails complete verification before acknowledgement', async () => {
  let altered = false;
  const f = replayFixture({
    verify(name) {
      return !altered || name !== 'list';
    },
  });
  try {
    await f.replay.discover();
    assert.equal((await f.replay.recover(f.pkg)).status, 'verified');
    altered = true;
    assert.equal((await f.replay.acknowledge(f.pkg)).phase, 'acknowledgement');
    assert.equal(f.deletes, 0);
    assert.equal(f.saved.packageId, f.pkg.packageId);
    assert.equal(f.owners.length, 0);
  } finally {
    f.cleanup();
  }
});

test('WR-06 replaced authenticated owner is not retired by old attempt cleanup', async () => {
  const f = replayFixture();
  try {
    await f.replay.discover();
    await f.replay.recover(f.pkg);
    f.ui.setRuntimeUser(
      runtimeUserWithoutPlatform(
        { id: 'replacement', name: 'Replacement', role: 'Admin' },
        f.root.currentPlatformId,
      ),
      'password',
    );
    const replacement = makeSurface(f.root, 'page', null, { recoveryPolicy: 'recoverable' });
    assert.equal((await f.replay.interrupt()).status, 'interrupted');
    assert.equal(replacement.isActive, true);
    assert.equal(f.saved.packageId, f.pkg.packageId);
    assert.equal(f.root.workspaceReplayProtected, false);
  } finally {
    f.cleanup();
  }
});

test('WR-06 concurrent interruptions wait for cancelled in-flight opening before retirement', async () => {
  const f = replayFixture({
    open(name, owner, signal) {
      if (name === 'related')
        return new Promise((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', resolve, { once: true });
        });
    },
  });
  try {
    await f.replay.discover();
    const recovery = f.replay.recover(f.pkg);
    while (!f.events.includes('open:related'))
      await new Promise((resolve) => setImmediate(resolve));
    const a = f.replay.interrupt(),
      b = f.replay.interrupt();
    assert.equal(a, b);
    assert.equal((await recovery).status, 'blocked');
    assert.equal((await a).status, 'interrupted');
    assert.equal(f.owners.length, 0);
    assert.equal(f.root.workspaceReplayProtected, false);
    assert.equal(f.saved.packageId, f.pkg.packageId);
    assert.equal(f.events.includes('open:deep'), false);
  } finally {
    f.cleanup();
  }
});

for (const commitAfterAbort of [false, true]) {
  test(
    'WR-06 acknowledgement interruption preserves the correct authority — ' +
      (commitAfterAbort ? 'commit wins' : 'abort wins'),
    async () => {
      const f = replayFixture({
        commitAfterAbort,
        remove: (signal) =>
          new Promise((resolve) => {
            if (signal.aborted) resolve();
            else signal.addEventListener('abort', resolve, { once: true });
          }),
      });
      try {
        await f.replay.discover();
        await f.replay.recover(f.pkg);
        const ack = f.replay.acknowledge(f.pkg);
        while (!f.events.includes('remove')) await new Promise((resolve) => setImmediate(resolve));
        assert.throws(() => f.ui.setRuntimeUser(null), /frozen/);
        assert.throws(() => f.owners.at(-1).native.assertCloseAllowed(), /frozen/);
        f.ui.setUserSession('expired');
        const interrupt = f.replay.interrupt();
        const result = await ack;
        if (commitAfterAbort) {
          assert.deepEqual(result, {
            status: 'complete',
            disposition: 'acknowledged',
            interactive: false,
          });
          assert.equal((await interrupt).status, 'complete');
          assert.equal(f.saved, null);
          assert.equal(f.owners.length, 4);
        } else {
          assert.equal(result.status, 'blocked');
          assert.equal((await interrupt).status, 'interrupted');
          assert.equal(f.saved.packageId, f.pkg.packageId);
          assert.equal(f.owners.length, 0);
        }
        assert.equal(f.root.workspaceReplayProtected, false);
        assert.equal(f.interactive, false);
      } finally {
        f.cleanup();
      }
    },
  );
}

test('WR-06 no matching package resumes ordinary route without removal; competing cycle blocked', async () => {
  const f = replayFixture();
  try {
    f.replace(null);
    const second = new UiWorkspaceRecoveryReplay(f.ui, f.host, f.store);
    const discovery = f.replay.discover();
    assert.equal((await second.discover()).status, 'blocked');
    assert.deepEqual(await discovery, {
      status: 'complete',
      disposition: 'none',
      interactive: true,
    });
    assert.equal(f.deletes, 0);
    assert.equal(f.root.workspaceReplayProtected, false);
  } finally {
    f.cleanup();
  }
});

test('WR-06 interrupted host retirement is retried before a new opening', async () => {
  let fail = true,
    retirement = true;
  const f = replayFixture({
    apply(name) {
      if (fail && name === 'entry') throw Error('obstruction');
    },
    retire() {
      if (retirement) throw Error('renderer did not retire');
    },
  });
  try {
    await f.replay.discover();
    assert.equal((await f.replay.recover(f.pkg)).phase, 'retirement');
    assert.equal(f.root.workspaceReplayProtected, true);
    assert.equal(f.saved.packageId, f.pkg.packageId);
    assert.equal((await f.replay.discover(true)).status, 'blocked');
    fail = false;
    retirement = false;
    assert.equal((await f.replay.recover(f.pkg)).status, 'verified');
    assert.equal((await f.replay.acknowledge(f.pkg)).status, 'complete');
  } finally {
    f.cleanup();
  }
});

test('WR-06 a non-semantic extra owner prevents successful reconstruction', async () => {
  let f;
  f = replayFixture({
    open(name, owner) {
      if (name === 'related')
        makeSurface(f.root, 'popup', owner.native, { recoveryPolicy: 'unclassified' });
    },
  });
  try {
    await f.replay.discover();
    assert.equal((await f.replay.recover(f.pkg)).status, 'blocked');
    assert.equal(f.root.context.getNode('ctx.ui.level'), null);
    assert.equal(f.saved.packageId, f.pkg.packageId);
    assert.equal(f.deletes, 0);
    assert.equal(f.interactive, false);
  } finally {
    f.cleanup();
  }
});

test('WR-06 native changes before exact transaction admission retain the durable generation', async () => {
  let f;
  f = replayFixture({
    remove() {
      f.owners[0].native.nodes.state.addChild('late', 1);
    },
  });
  try {
    await f.replay.discover();
    await f.replay.recover(f.pkg);
    assert.equal((await f.replay.acknowledge(f.pkg)).phase, 'acknowledgement');
    assert.equal(f.saved.packageId, f.pkg.packageId);
    assert.equal(f.owners.length, 0);
    assert.equal(f.interactive, false);
  } finally {
    f.cleanup();
  }
});

test('WR-06 committed ownership is retained if context changes before promotion', async () => {
  let f;
  f = replayFixture({
    commitAfterAbort: true,
    remove() {
      f.ui.selectLanguage(f.pkg.language === 'EN' ? 'EL' : 'EN');
    },
  });
  try {
    await f.replay.discover();
    await f.replay.recover(f.pkg);
    assert.deepEqual(await f.replay.acknowledge(f.pkg), {
      status: 'complete',
      disposition: 'acknowledged',
      interactive: false,
    });
    assert.equal(f.saved, null);
    assert.equal(f.owners.length, 4);
    assert.equal(f.root.workspaceReplayProtected, false);
  } finally {
    f.cleanup();
  }
});
