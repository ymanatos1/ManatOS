/** Step 15G3B3A: Angular List-selector chrome binds only an existing native physical child. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Ctx2UiRoot, Ctx2UiListRuntime, Ctx2UiSurfaceRuntime } from '../../shared.UI/dist/index.js';
import { bindNgNativeListPopupOwner } from '../dist/runtime/surfaces/ng-native-list-popup-owner.js';
import { runtimeUserWithoutPlatform } from '../../shared.UI/dist/authorization/ui-authorization.js';

const source = (path) => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
const opts = { clientKind: 'NG', clientVersion: '1', runtimeMode: 'test' };
const tick = () => new Promise((resolve) => setImmediate(resolve));
function nested(root = new Ctx2UiRoot(opts), entity = 'sys-users') {
  const parent = new Ctx2UiSurfaceRuntime(
    root,
    { host: 'page', kind: 'test-parent', instanceId: 'ng-popup-parent' },
    (nodes) => {
      nodes.control.addChild('invocation', undefined, null, 'ui-invocation').addChild('params', {});
      nodes.control.addChild('result', undefined, null, 'ui-result');
      nodes.state.addChild('value', 0);
      nodes.data.addChild('value', 0);
    },
  );
  const list = new Ctx2UiListRuntime(root, entity, undefined, {
    host: 'popup',
    parent,
    invocation: { behavior: { selection: 'single' } },
  });
  return {
    root,
    parent,
    list,
    close() {
      list.dispose();
      parent.dispose();
      root.dispose();
    },
  };
}
function bind(n, retired = () => {}) {
  return bindNgNativeListPopupOwner(
    n.root,
    n.list,
    n.parent,
    { entityKey: 'sys-users', parentLevelPath: n.parent.levelPath },
    retired,
  );
}

test('G3B3A missing helper fails first; native binding has no legacy context authority', () => {
  const helper = source('runtime/surfaces/ng-native-list-popup-owner.ts');
  assert.match(helper, /bindNgNativeListPopupOwner/);
  assert.doesNotMatch(helper, /new\s+ContextTreeRuntime\s*\(/);
  assert.doesNotMatch(helper, /new\s+Ctx2UiListRuntime\s*\(/);
});

test('G3B3A real nested native List validates exact parent and subscription, not path only', () => {
  const n = nested();
  let count = 0;
  try {
    const stop = bind(n, () => count++);
    assert.strictEqual(n.root.context.getNode(n.list.levelPath), n.list.surface.level);
    assert.strictEqual(n.parent.level.getChild('level'), n.list.surface.level);
    assert.equal(n.list.level.control.host, 'popup');
    stop();
    assert.equal(count, 0);
  } finally {
    n.close();
  }
});

test('G3B3A reject foreign root with same path, wrong parent or entity', () => {
  const a = nested(),
    b = nested();
  try {
    assert.equal(a.list.levelPath, b.list.levelPath);
    assert.throws(() =>
      bindNgNativeListPopupOwner(
        b.root,
        a.list,
        a.parent,
        { entityKey: 'sys-users', parentLevelPath: a.parent.levelPath },
        () => {},
      ),
    );
    assert.throws(() =>
      bindNgNativeListPopupOwner(
        a.root,
        a.list,
        b.parent,
        { entityKey: 'sys-users', parentLevelPath: b.parent.levelPath },
        () => {},
      ),
    );
    assert.throws(() =>
      bindNgNativeListPopupOwner(
        a.root,
        a.list,
        a.parent,
        { entityKey: 'sys-licenses', parentLevelPath: a.parent.levelPath },
        () => {},
      ),
    );
    assert.throws(() =>
      bindNgNativeListPopupOwner(
        a.root,
        a.list,
        a.parent,
        { entityKey: 'sys-users', parentLevelPath: a.parent.levelPath + '.bad' },
        () => {},
      ),
    );
  } finally {
    a.close();
    b.close();
  }
});

test('G3B3A rejects page-owner List, wrong selection mode and retired owners', () => {
  const root = new Ctx2UiRoot(opts);
  const page = new Ctx2UiListRuntime(root, 'sys-users');
  try {
    assert.throws(() =>
      bindNgNativeListPopupOwner(
        root,
        page,
        null,
        { entityKey: 'sys-users', parentLevelPath: 'ctx.ui' },
        () => {},
      ),
    );
  } finally {
    page.dispose();
    root.dispose();
  }
  const n = nested();
  try {
    n.list.dispose();
    assert.throws(() => bind(n));
  } finally {
    n.close();
  }
  const mroot = new Ctx2UiRoot(opts);
  const mparent = new Ctx2UiSurfaceRuntime(
    mroot,
    { host: 'page', kind: 'test-parent', instanceId: 'm' },
    (nodes) => {
      nodes.control.addChild('invocation', undefined, null, 'ui-invocation').addChild('params', {});
      nodes.control.addChild('result', undefined, null, 'ui-result');
    },
  );
  const multi = new Ctx2UiListRuntime(mroot, 'sys-users', undefined, {
    host: 'popup',
    parent: mparent,
    invocation: { behavior: { selection: 'multiple' } },
  });
  try {
    const stop = bindNgNativeListPopupOwner(
      mroot,
      multi,
      mparent,
      { entityKey: 'sys-users', parentLevelPath: mparent.levelPath },
      () => {},
    );
    assert.equal(multi.level.state.list.selectionMode, 'multiple');
    stop();
    multi.dispose();
    const browse = new Ctx2UiListRuntime(mroot, 'sys-users', undefined, {
      host: 'popup',
      parent: mparent,
      invocation: { purpose: 'browse', behavior: { selection: 'none' } },
    });
    try {
      assert.throws(() =>
        bindNgNativeListPopupOwner(
          mroot,
          browse,
          mparent,
          { entityKey: 'sys-users', parentLevelPath: mparent.levelPath },
          () => {},
        ),
      );
    } finally {
      browse.dispose();
    }
  } finally {
    multi.dispose();
    mparent.dispose();
    mroot.dispose();
  }
});

test('G3B3A deleting original child queues retirement only after physical event completes', async () => {
  const n = nested();
  let count = 0,
    attachedOnCallback = false;
  const oldOwner = n.list.surface.level;
  const stop = bind(n, () => {
    count++;
    attachedOnCallback = n.root.context.getNode(n.list.levelPath) === oldOwner;
  });
  try {
    await tick();
    await tick();
    n.list.dispose();
    assert.equal(count, 0, 'no Angular cleanup inside a deleting notification');
    await tick();
    assert.equal(count, 1);
    assert.equal(attachedOnCallback, false);
    await tick();
    assert.equal(count, 1);
  } finally {
    stop();
    n.close();
  }
});

test('G3B3A old popup retirement does not bind successor at the same path', async () => {
  const n = nested();
  let oldCount = 0,
    newCount = 0;
  const stop = bind(n, () => oldCount++);
  let replacement, stopNext;
  try {
    const oldLevel = n.list.surface.level;
    n.list.dispose();
    replacement = new Ctx2UiListRuntime(n.root, 'sys-users', undefined, {
      host: 'popup',
      parent: n.parent,
      invocation: { behavior: { selection: 'single' } },
    });
    assert.notStrictEqual(replacement.surface.level, oldLevel);
    stopNext = bindNgNativeListPopupOwner(
      n.root,
      replacement,
      n.parent,
      { entityKey: 'sys-users', parentLevelPath: n.parent.levelPath },
      () => newCount++,
    );
    await tick();
    assert.equal(oldCount, 1);
    assert.equal(newCount, 0);
    assert.equal(replacement.isActive, true);
  } finally {
    stop();
    stopNext?.();
    replacement?.dispose();
    n.close();
  }
});

test('G3B3A unsubscribing cancels queued callback before a replacement', async () => {
  const n = nested();
  let count = 0;
  const stop = bind(n, () => count++);
  try {
    n.list.dispose();
    stop();
    await tick();
    assert.equal(count, 0);
  } finally {
    stop();
    n.close();
  }
});

test('G3B3A parent/root retirement is child-first and releases one exact popup observer', async () => {
  const n = nested();
  let count = 0;
  const stop = bind(n, () => count++);
  try {
    n.parent.dispose();
    assert.equal(n.parent.isActive, true, 'nested child still owns physical path');
    n.root.dispose();
    await tick();
    assert.equal(count, 1);
    assert.equal(n.list.isActive, false);
  } finally {
    stop();
    n.close();
  }
});

test('G3B3A Angular chrome uses existing ListPageHost with exclusive native inputs', () => {
  const host = source('components/sys-bo/list/ListPopupHost.ts');
  const html = source('components/sys-bo/list/ListPopupHost.html');
  assert.match(host, /nativeRoot\s*=\s*input/);
  assert.match(host, /nativeRuntime\s*=\s*input/);
  assert.match(host, /nativeParent\s*=\s*input/);
  assert.match(host, /bindNgNativeListPopupOwner/);
  assert.match(host, /ownerRetired\s*=\s*output/);
  assert.match(html, /\[nativeRoot\]="nativeRoot\(\)"/);
  assert.match(html, /\[nativeRuntime\]="nativeRuntime\(\)"/);
  assert.match(html, /\[nativeParent\]="nativeParent\(\)"/);
  assert.doesNotMatch(html, /\[contextTree\]/, 'List Popup must not forward a legacy context');
  assert.doesNotMatch(html, /selectionMode=/);
  assert.match(host, /uiModalHost\.acquire/);
});

test('G3B3A physical session retirement rejects late Chrome choices and dismissals', () => {
  const host = source('components/sys-bo/list/ListPopupHost.ts');
  assert.match(host, /private canInteract\(\): boolean/);
  assert.match(
    host,
    /return\s*\(\s*root\.isReady\s*&&\s*!!runtime\?\.isActive\s*&&\s*!!parent\?\.isActive/,
  );
  assert.match(host, /protected choose\([^)]+\): void \{\s*if \(!this\.canInteract\(\)/);
  assert.match(host, /protected dismiss\(\): void \{\s*if \(this\.canInteract\(\)/);
  assert.match(host, /protected inspect\(\): void \{\s*if \(this\.canInteract\(\)/);
  const n = nested();
  try {
    assert.equal(n.list.isActive, true);
    n.root.setUser(
      runtimeUserWithoutPlatform(
        { id: 'alice', name: 'Alice', role: 'Admin' },
        n.root.currentPlatformId,
      ),
    );
    assert.equal(n.list.isActive, false);
    assert.equal(n.root.context.getNode(n.list.levelPath), null);
  } finally {
    n.close();
  }
});

test('G3C NG1 starts native; Entry and semantic Popups still require physical owners', () => {
  const app = readFileSync(
    new URL('../../ui.NG1/src/app/app.component.ts', import.meta.url),
    'utf8',
  );
  const manager = source('runtime/surfaces/uiSurfaceManager.ts');
  assert.match(app, /new\s+Ctx2ApplicationState\s*\(/);
  assert.match(manager, /ref\.setInput\('nativeRuntime'/);
  assert.match(manager, /bindNgNativeSemanticPopupOwner/);
  assert.match(manager, /new Ctx2UiEntryPageRuntime/);
});

test('Angular List and Entry chrome consume invocation closure flags without blocking footer Cancel', () => {
  for (const path of ['list/ListPopupHost', 'entry/EntryPopupHost']) {
    const host = source('components/sys-bo/' + path + '.ts');
    const html = source('components/sys-bo/' + path + '.html');
    assert.match(html, /\[showCloseButton\]="allowXClosure\(\)"/);
    assert.match(html, /\(closeRequested\)="requestXClose\(\)"/);
    assert.match(host, /runtime\.level\.control\.invocation\.allowXClosure/);
    assert.match(host, /protected requestXClose\(\): void \{\s*if \([^)]*\([^)]*\)/);
    assert.match(
      host,
      /protected backdrop\(event: MouseEvent\): void \{[\s\S]*?invocation\.allowBackdropClosure/,
    );
    assert.match(
      host,
      /event\.target === event\.currentTarget\s*&&\s*this\.modal\?\.isTopmost\(\)/,
    );
  }
  assert.match(
    source('components/sys-bo/list/ListPopupHost.ts'),
    /if \(id === 'cancel'\) this\.dismiss\(\)/,
  );
  assert.match(
    source('components/sys-bo/entry/EntryPopupHost.html'),
    /\(dismissed\)="dismissed\.emit\(\)"/,
  );
});
