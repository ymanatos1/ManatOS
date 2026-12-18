/** G3B3B physical parent registration and manager cutover boundary. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Ctx2UiRoot, Ctx2UiSurfaceRuntime, Ctx2UiListRuntime } from '../../shared.UI/dist/index.js';
import { NgNativePopupParents } from '../dist/runtime/surfaces/ng-native-popup-parents.js';
import { runtimeUserWithoutPlatform } from '../../shared.UI/dist/authorization/ui-authorization.js';
const opts = { clientKind: 'NG', clientVersion: '1', runtimeMode: 'test' };
const source = (p) => readFileSync(new URL('../src/' + p, import.meta.url), 'utf8');
function fixture() {
  const root = new Ctx2UiRoot(opts);
  const parent = new Ctx2UiSurfaceRuntime(
    root,
    { host: 'page', kind: 'test-parent', instanceId: 'manager-parent' },
    (nodes) => {
      nodes.control.addChild('invocation', undefined, null, 'ui-invocation').addChild('params', {});
      nodes.control.addChild('result', undefined, null, 'ui-result');
    },
  );
  return {
    root,
    parent,
    done() {
      parent.dispose();
      root.dispose();
    },
  };
}
test('G3B3B physical parent registry is one original CTX2 ownership authority', () => {
  const x = fixture(),
    reg = new NgNativePopupParents(x.root);
  try {
    const stop = reg.register(x.parent);
    assert.equal(reg.requireAvailable(x.parent.levelPath), x.parent);
    assert.equal(reg.isCurrent(x.parent), true);
    assert.throws(() => reg.register(x.parent));
    stop();
    stop();
    assert.throws(() => reg.requireAvailable(x.parent.levelPath));
  } finally {
    reg.dispose();
    x.done();
  }
});
test('G3B3B foreign root/path and absent physical parents fail closed', () => {
  const a = fixture(),
    b = fixture(),
    reg = new NgNativePopupParents(a.root);
  try {
    assert.equal(a.parent.levelPath, b.parent.levelPath);
    assert.throws(() => reg.register(b.parent));
    assert.throws(() => reg.requireAvailable(a.parent.levelPath));
    assert.throws(() => reg.requireAvailable('ctx.ui.level.fake'));
  } finally {
    reg.dispose();
    a.done();
    b.done();
  }
});
test('G3B3B parent with a physical child cannot open a second List Popup', () => {
  const x = fixture(),
    reg = new NgNativePopupParents(x.root);
  let child;
  try {
    reg.register(x.parent);
    child = new Ctx2UiListRuntime(x.root, 'sys-users', undefined, {
      host: 'popup',
      parent: x.parent,
      invocation: { behavior: { selection: 'single' } },
    });
    assert.throws(() => reg.requireAvailable(x.parent.levelPath));
    assert.equal(x.parent.hasChild(), true);
    child.dispose();
    assert.equal(reg.requireAvailable(x.parent.levelPath), x.parent);
  } finally {
    child?.dispose();
    reg.dispose();
    x.done();
  }
});
test('G3B3B deleting revokes registered parent before physical detach, without CTX writes', () => {
  const x = fixture(),
    reg = new NgNativePopupParents(x.root);
  const original = x.parent.level;
  try {
    reg.register(x.parent);
    let checked = false;
    const stop = x.root.context.subscribe(
      original,
      'deleting',
      () => {
        checked = true;
        assert.equal(reg.isCurrent(x.parent), false);
        assert.equal(x.root.context.getNode(x.parent.levelPath), original);
      },
      { includeDescendants: false },
    );
    x.parent.dispose();
    assert.equal(checked, true);
    stop();
    assert.throws(() => reg.requireAvailable(x.parent.levelPath));
  } finally {
    reg.dispose();
    x.done();
  }
});
test('G3B3B same-path replacement cannot be revoked by an old stop handle', () => {
  const x = fixture(),
    reg = new NgNativePopupParents(x.root);
  let next;
  try {
    const old = reg.register(x.parent);
    x.parent.dispose();
    next = new Ctx2UiSurfaceRuntime(
      x.root,
      { host: 'page', kind: 'test-parent', instanceId: 'replacement' },
      (nodes) => {
        nodes.control
          .addChild('invocation', undefined, null, 'ui-invocation')
          .addChild('params', {});
        nodes.control.addChild('result', undefined, null, 'ui-result');
      },
    );
    assert.equal(next.levelPath, x.parent.levelPath);
    reg.register(next);
    old();
    assert.equal(reg.requireAvailable(next.levelPath), next);
  } finally {
    next?.dispose();
    reg.dispose();
    x.done();
  }
});
test('G3B3B session transition invalidates native parent despite identical node path', () => {
  const x = fixture(),
    reg = new NgNativePopupParents(x.root);
  try {
    reg.register(x.parent);
    x.root.setUser(
      runtimeUserWithoutPlatform(
        { id: 'alice', name: 'Alice', role: 'Admin' },
        x.root.currentPlatformId,
      ),
    );
    assert.equal(reg.isCurrent(x.parent), false);
    assert.throws(() => reg.requireAvailable(x.parent.levelPath));
  } finally {
    reg.dispose();
    x.done();
  }
});
test('G3B3B registry dispose cancels ownership without touching CTX', () => {
  const x = fixture(),
    reg = new NgNativePopupParents(x.root);
  try {
    reg.register(x.parent);
    const before = x.root.context.getRevision();
    reg.dispose();
    reg.dispose();
    assert.equal(x.root.context.getRevision(), before);
    assert.equal(x.parent.isActive, true);
    assert.throws(() => reg.requireAvailable(x.parent.levelPath));
  } finally {
    x.done();
  }
});
test('G3B3B Angular manager uses the physical registry, not legacy path fallback', () => {
  const m = source('runtime/surfaces/uiSurfaceManager.ts');
  assert.match(m, /NgNativePopupParents/);
  assert.match(m, /requireAvailable\(parentLevelPath\)/);
  assert.match(m, /new Ctx2UiListRuntime/);
  assert.match(m, /nativeRuntime'/);
  assert.match(m, /nativeParent'/);
  assert.match(m, /ownerRetired/);
  assert.match(m, /entityCapabilitiesFor\?\.\(entityKey\)\?\.read !== true/);
  assert.match(m, /bindNgNativeSemanticPopupOwner/);
  assert.doesNotMatch(m, /closeDescendants\(/, 'path-only descendant closure must be absent');
  assert.doesNotMatch(m, /\bContextTreeRuntime\b/);
  assert.match(m, /closeNativeChildren\(root: Ctx2UiRoot, parent: Ctx2UiSurfaceRuntime\)/);
  assert.match(m, /entry\.nativeParent === parent/);
});
test('G3C NG1 startup becomes native, Entry Save unchanged, Angular templates external', () => {
  const app = readFileSync(
    new URL('../../ui.NG1/src/app/app.component.ts', import.meta.url),
    'utf8',
  );
  const host = source('runtime/surfaces/SurfacesHost.ts');
  assert.match(app, /new\s+Ctx2ApplicationState\s*\(/);
  assert.match(host, /nativeRoot/);
  assert.match(source('components/sys-bo/list/ListPopupHost.html'), /manatos-list-page-host/);
});

test('G3B3B an open native selector must retire before its Entry parent can physically close', () => {
  const x = fixture(),
    reg = new NgNativePopupParents(x.root);
  let child;
  try {
    reg.register(x.parent);
    child = new Ctx2UiListRuntime(x.root, 'sys-users', undefined, {
      host: 'popup',
      parent: x.parent,
      invocation: { behavior: { selection: 'single' } },
    });
    const childNode = child.surface.level;
    x.parent.dispose();
    assert.equal(
      x.parent.isActive,
      true,
      'CTX2 correctly defers parent close while child is attached',
    );
    assert.equal(x.root.context.getNode(child.levelPath), childNode);
    child.dispose();
    assert.equal(x.root.context.getNode(x.parent.levelPath), null);
    assert.equal(x.parent.isActive, false);
  } finally {
    child?.dispose();
    reg.dispose();
    x.done();
  }
  const entry = source('components/sys-bo/entry/EntryContext.ts');
  assert.match(entry, /this\.surfaces\.closeNativeChildren\(nativeRoot, runtime\.surface\)/);
});

test('NG popup actions capture a non-null context without weakening retirement rollback', () => {
  const base = source('components/common/popups/PopupBase.ts');
  assert.match(base, /const activePopup = new PopupContext\(/);
  assert.match(base, /popup = activePopup;/);
  assert.match(base, /unsubscribe = activePopup\.onAction\(/);
  assert.match(base, /this\.onPopupAction\(activePopup, request\.actionId\)/);
  assert.match(base, /if \(popup\) this\.retireNativeOwner\(popup\)/);
  assert.doesNotMatch(base, /popup!\./);
});

test('NG surface registry carries stable depth paths for all three child owner kinds', () => {
  const manager = source('runtime/surfaces/uiSurfaceManager.ts');
  const surfaceEntry = manager.match(/type SurfaceEntry = \{([\s\S]*?)\};/)?.[1];
  assert.ok(surfaceEntry);
  assert.match(surfaceEntry, /readonly levelPath: string;/);
  assert.match(manager, /entry = \{\s*ref,\s*popup,\s*levelPath: popup\.levelPath,/);
  assert.match(manager, /\.\.\.this\.listSelectors\.filter\(/);
  assert.match(manager, /\.\.\.this\.entryCreators\.filter\(/);
  assert.match(manager, /\.\.\.this\.entries\.filter\(/);
  assert.match(manager, /\.sort\(\(a, b\) => b\.levelPath\.length - a\.levelPath\.length\)/);
});

test('NG1 native List/Entry popup requests use the current CTX2 platform', () => {
  const manager = source('runtime/surfaces/uiSurfaceManager.ts');
  const expected = 'createUiBrowserSurfaceResourcePort(fetch, () => root.currentPlatformId)';
  assert.equal(manager.split(expected).length - 1, 2);
});
