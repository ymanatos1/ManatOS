/** G3B3C native related Entry popup lifecycle and ownership. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  Ctx2UiRoot,
  Ctx2UiSurfaceRuntime,
  Ctx2UiEntryPageRuntime,
} from '../../shared.UI/dist/index.js';
import { bindNgNativeEntryPopupOwner } from '../dist/runtime/surfaces/ng-native-entry-popup-owner.js';
const opts = { clientKind: 'NG', clientVersion: '1', runtimeMode: 'test' };
const ID = '123e4567-e89b-42d3-a456-426614174000';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const source = (p) => readFileSync(new URL('../src/' + p, import.meta.url), 'utf8');
function owner(root = new Ctx2UiRoot(opts)) {
  const parent = new Ctx2UiSurfaceRuntime(
    root,
    { host: 'page', kind: 'parent', instanceId: 'ng-entry-parent' },
    (nodes) => {
      nodes.control.addChild('invocation', undefined, null, 'ui-invocation').addChild('params', {});
      nodes.control.addChild('result', undefined, null, 'ui-result');
    },
  );
  return { root, parent };
}
async function nested(f, { mode = 'view', entityKey = 'sys-applications' } = {}) {
  const id = mode === 'create' ? 'new' : ID;
  const runtime = new Ctx2UiEntryPageRuntime(f.root, entityKey, undefined, {
    parent: f.parent,
    host: 'popup',
    invocation: { purpose: mode, recordId: id },
    permissions: { read: true, create: true, update: true },
    enableCreate: true,
    enableUpdate: true,
    enableUIViewTransitions: true,
    resourcePort: {
      async request(req) {
        if (req.kind === 'sysbo.entry')
          return {
            id: ID,
            name: 'Nested Entry',
            enabled: true,
            __surfaceCapabilities: { read: true, update: true },
          };
        if (req.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
        if (req.kind === 'sysbo.entry-save')
          return { id: ID, name: 'New Entry', enabled: true, __recordRevision: 'saved-revision' };
        throw new Error('Unexpected operation ' + req.kind);
      },
    },
  });
  for (let i = 0; i < 120 && runtime.level.state.entry.loading; i++) await tick();
  assert.equal(runtime.level.state.entry.loading, false, String(runtime.level.state.entry.error));
  return runtime;
}
function bind(f, entry, onRetired = () => {}) {
  return bindNgNativeEntryPopupOwner(
    f.root,
    entry,
    f.parent,
    {
      entityKey: 'sys-applications',
      parentLevelPath: f.parent.levelPath,
      recordId: ID,
      mode: 'view',
    },
    onRetired,
  );
}
test('G3B3C genuine CTX2 nested Entry uses same physical Field and parent owner', async () => {
  const f = owner();
  let child;
  try {
    child = await nested(f);
    const stop = bind(f, child);
    assert.strictEqual(f.parent.level.getChild('level'), child.surface.level);
    assert.strictEqual(f.root.context.getNode(child.levelPath), child.surface.level);
    assert.equal(child.level.control.host, 'popup');
    assert.equal(child.level.control.kind, 'entry');
    assert.ok(f.root.context.getNode(child.levelPath + '.data.current.name'));
    stop();
  } finally {
    child?.dispose();
    f.parent.dispose();
    f.root.dispose();
  }
});
test('G3B3C foreign root or parent, entity, mode and record cannot bind', async () => {
  const a = owner(),
    b = owner();
  let child;
  try {
    child = await nested(a);
    assert.equal(a.parent.levelPath, b.parent.levelPath);
    const expected = {
      entityKey: 'sys-applications',
      parentLevelPath: a.parent.levelPath,
      recordId: ID,
      mode: 'view',
    };
    assert.throws(() => bindNgNativeEntryPopupOwner(b.root, child, a.parent, expected, () => {}));
    assert.throws(() => bindNgNativeEntryPopupOwner(a.root, child, b.parent, expected, () => {}));
    for (const mismatch of [
      { entityKey: 'sys-users' },
      { recordId: 'new' },
      { mode: 'edit' },
      { parentLevelPath: 'ctx.ui.level.level' },
    ])
      assert.throws(() =>
        bindNgNativeEntryPopupOwner(
          a.root,
          child,
          a.parent,
          { ...expected, ...mismatch },
          () => {},
        ),
      );
  } finally {
    child?.dispose();
    a.parent.dispose();
    b.parent.dispose();
    a.root.dispose();
    b.root.dispose();
  }
});
test('G3B3C child deletion retires Angular owner once, after CTX deletion, not inside', async () => {
  const f = owner();
  let child,
    count = 0,
    sawDetached = false;
  try {
    child = await nested(f);
    const physical = child.surface.level;
    const stop = bind(f, child, () => {
      count++;
      sawDetached = f.root.context.getNode(child.levelPath) !== physical;
    });
    child.dispose();
    assert.equal(count, 0, 'Angular cleanup is deferred, not invoked in deleting');
    await tick();
    assert.equal(count, 1);
    assert.equal(sawDetached, true);
    stop();
    stop();
    await tick();
    assert.equal(count, 1);
  } finally {
    child?.dispose();
    f.parent.dispose();
    f.root.dispose();
  }
});
test('G3B3C old Entry watcher cannot retire a new Entry reusing same path', async () => {
  const f = owner();
  let old,
    next,
    count = 0;
  try {
    old = await nested(f);
    const stop = bind(f, old, () => count++);
    old.dispose();
    // Create replacement SYNCHRONOUSLY before the deferred old-owner callback.
    next = new Ctx2UiEntryPageRuntime(f.root, 'sys-applications', undefined, {
      parent: f.parent,
      host: 'popup',
      invocation: { purpose: 'view', recordId: ID },
      permissions: { read: true },
      resourcePort: {
        async request(req) {
          if (req.kind === 'sysbo.entry') return { id: ID, name: 'Replacement', enabled: true };
          if (req.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          throw Error('Unexpected ' + req.kind);
        },
      },
    });
    const nextLevel = next.surface.level;
    stop();
    await tick();
    assert.equal(count, 0);
    assert.equal(next.isActive, true);
    assert.strictEqual(f.root.context.getNode(next.levelPath), nextLevel);
  } finally {
    old?.dispose();
    next?.dispose();
    f.parent.dispose();
    f.root.dispose();
  }
});
test('G3B3C parent retirement is child-first and no new Page is attached', async () => {
  const f = owner();
  let child;
  try {
    child = await nested(f);
    const stop = bind(f, child);
    f.parent.dispose();
    assert.equal(f.parent.isActive, true);
    child.dispose();
    assert.equal(f.root.context.getNode(f.parent.levelPath), null);
    stop();
  } finally {
    child?.dispose();
    f.parent.dispose();
    f.root.dispose();
  }
});
test('G3B3C source: exclusive Angular owner and manager creates one native business runtime', () => {
  const popup = source('components/sys-bo/entry/EntryPopupHost.ts');
  const markup = source('components/sys-bo/entry/EntryPopupHost.html');
  const manager = source('runtime/surfaces/uiSurfaceManager.ts');
  const ctx = source('components/sys-bo/entry/EntryContext.ts');
  assert.match(popup, /bindNgNativeEntryPopupOwner/);
  assert.match(markup, /\[nativeRoot\]="nativeRoot\(\)"/);
  assert.match(markup, /\[nativeRuntime\]="nativeRuntime\(\)"/);
  assert.match(manager, /new Ctx2UiEntryPageRuntime\(/);
  assert.match(manager, /this\.nativeParents\?\.requireAvailable\(parentLevelPath\)/);
  assert.match(manager, /this\.entryClose\.requestExit\(/);
  assert.match(manager, /closeNativeChildren\(root, created\.runtime\.surface\)/);
  assert.match(ctx, /owner\.acceptCreatedReference\(field, entityKey, record\)/);
  assert.doesNotMatch(manager, /new\s+ContextTreeRuntime\s*\(/);
  assert.doesNotMatch(ctx, /new\s+Ctx2UiRoot\s*\(/);
});
test('G3C NG1 startup uses native CTX; generic semantic Popups require a physical native parent', () => {
  const startup = readFileSync(
    new URL('../../ui.NG1/src/app/app.component.ts', import.meta.url),
    'utf8',
  );
  const manager = source('runtime/surfaces/uiSurfaceManager.ts');
  assert.match(startup, /new\s+Ctx2ApplicationState\(/);
  assert.doesNotMatch(startup, /new\s+ApplicationState\(/);
  assert.match(manager, /bindNgNativeSemanticPopupOwner/);
});

test('G3B3C native Entry rejects UI mutations on authorization generation changes', async () => {
  const f = owner();
  let child;
  try {
    child = await nested(f);
    const before = f.root.authorizationGeneration;
    const physical = child.surface.level;
    f.root.setUser(null);
    assert.ok(f.root.authorizationGeneration > before);
    assert.strictEqual(
      f.root.context.getNode(child.levelPath),
      physical,
      'old physical Entry can remain attached across session epoch change',
    );
    const component = source('components/sys-bo/entry/EntryContext.ts');
    const host = source('components/sys-bo/entry/EntryPopupHost.ts');
    assert.match(component, /root\.sessionGeneration === this\.nativeGeneration/);
    assert.match(component, /private actionRuntime\(\)/);
    assert.match(
      component,
      /private actionRuntime\(\):[^\n]*\{\s*return this\.nativeCurrent\(\) \? this\.runtime : null;/,
    );
    assert.match(
      component,
      /save\(handoff\?: UiEntrySaveHandoff\):\s*Promise[^\n]*\{\s*const runtime = this\.actionRuntime\(\);\s*if \(runtime\) return runtime\.save\(handoff\)/,
    );
    assert.match(component, /this\.actionRuntime\(\)\?\.setField\(field, value\)/);
    assert.match(component, /this\.actionRuntime\(\)\?\.dispatchFieldInteraction/);
    assert.match(component, /const openingGeneration = root\.authorizationGeneration/);
    assert.match(component, /root\.authorizationGeneration !== openingGeneration/);
    assert.match(host, /root\.sessionGeneration === this\.nativeGeneration/);
  } finally {
    child?.dispose();
    f.parent.dispose();
    f.root.dispose();
  }
});
