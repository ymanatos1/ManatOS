import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiSurfaceRuntime } from '../../dist/runtime/surface/ctx2-surface-runtime.js';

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
