/** Round 2: modern NG production is entirely native CTX2; no legacy CTX owner compatibility. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Ctx2UiRoot,
  Ctx2UiSurfaceRuntime,
  Ctx2UiEntryPageRuntime,
  Ctx2UiListRuntime,
  Ctx2UiPopupRuntime,
  SIGN_IN_POPUP,
} from '../../shared.UI/dist/index.js';

const directory = fileURLToPath(new URL('../src/', import.meta.url));
const ng1 = fileURLToPath(new URL('../../ui.NG1/src/', import.meta.url));
const source = (path) => readFileSync(join(directory, path), 'utf8');
function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    const p = join(dir, item.name);
    return item.isDirectory() ? files(p) : /\.(?:ts|html)$/.test(p) ? [p] : [];
  });
}

test('Round2 all Angular production TS and templates reject legacy CTX owner names', () => {
  const legacy =
    /\b(?:ContextTreeRuntime|UiHostLevelRuntime|UiEntryPageRuntime|UiListPageRuntime|UiPopupRuntime)\b|\bcontextTree\b/;
  for (const full of [...files(directory), ...files(ng1)]) {
    const text = readFileSync(full, 'utf8');
    assert.doesNotMatch(text, legacy, relative(directory, full));
  }
});

test('Round2 original Angular Entry and List hosts bind only preexisting physical owners', () => {
  for (const [path, method] of [
    ['components/sys-bo/entry/EntryPageHost.ts', 'entry'],
    ['components/sys-bo/list/ListPageHost.ts', 'listContext'],
  ]) {
    const text = source(path);
    assert.match(text, /if\s*\(!(?:root|nativeRoot)\s*\|\|\s*!(?:runtime|nativeRuntime)\)/);
    assert.match(text, new RegExp(`this\\.${method}\\.bindNative\\(`));
    assert.doesNotMatch(text, /\.open\(tree|new\s+Ui\w+Runtime\(/);
  }
  assert.match(source('components/sys-bo/entry/EntryContext.ts'), /authorizationGeneration/);
  assert.match(
    source('components/sys-bo/list/ListContext.ts'),
    /subscribe\(\s*runtime\.surface\.level,\s*'deleting'/,
  );
});

test('Round2 Popup and picture hosts construct only physical CTX2 owners', () => {
  const popup = source('components/common/popups/PopupBase.ts');
  const picture = source('components/sys-bo/entry/picture/PictureEditorPopup.ts');
  assert.match(popup, /new Ctx2UiPopupRuntime\(/);
  assert.match(popup, /if \(!root \|\| !parent \|\| !binder\)/);
  assert.match(picture, /createNgNativePictureEditorSurface\(/);
  assert.match(picture, /if \(!native\) throw/);
  assert.match(picture, /'deleting'/);
});

test('Round2 manager uses actual parent registrations, not semantic-path fallbacks', () => {
  const manager = source('runtime/surfaces/uiSurfaceManager.ts');
  assert.match(manager, /requireDeepestAvailable\(\)/);
  assert.match(manager, /requireAvailable\(parentLevelPath\)/);
  assert.match(manager, /closeNativeChildren\(root: Ctx2UiRoot, parent: Ctx2UiSurfaceRuntime\)/);
  assert.match(manager, /nativeParent === parent/);
  assert.doesNotMatch(manager, /closeDescendants\(/);
  assert.match(
    source('runtime/ng-debugger-context.ts'),
    /NgApplicationOwner = Ctx2ApplicationState/,
  );
});

test('Round2 native popup ownership remains identity-based across path reuse', () => {
  const root = new Ctx2UiRoot({
    clientKind: 'angular-round2',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  let parent, old, successor;
  try {
    parent = new Ctx2UiSurfaceRuntime(
      root,
      { host: 'page', kind: 'round2', instanceId: 'p' },
      ({ control, state, data }) => {
        control.addChild('invocation', undefined, null, 'ui-invocation').addChild('params', {});
        control.addChild('result', undefined, null, 'ui-result');
        state.addChild('value', 0);
        data.addChild('value', 0);
      },
    );
    old = new Ctx2UiPopupRuntime(root, SIGN_IN_POPUP, { parent });
    const oldLevel = old.surface.level;
    old.dispose();
    successor = new Ctx2UiPopupRuntime(root, SIGN_IN_POPUP, { parent });
    assert.notStrictEqual(successor.surface.level, oldLevel);
    old.dispose();
    assert.equal(successor.isActive, true);
    assert.strictEqual(parent.level.getChild('level'), successor.surface.level);
  } finally {
    successor?.dispose();
    old?.dispose();
    parent?.dispose();
    root.dispose();
  }
});

test('Round2 List and Entry still use original native business types', () => {
  const root = new Ctx2UiRoot({
    clientKind: 'angular-round2',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  let list, entry;
  try {
    list = new Ctx2UiListRuntime(root, 'sys-users');
    assert.strictEqual(root.context.getNode(list.levelPath), list.surface.level);
    list.dispose();
    entry = new Ctx2UiEntryPageRuntime(root, 'sys-users');
    assert.strictEqual(root.context.getNode(entry.levelPath), entry.surface.level);
  } finally {
    entry?.dispose();
    list?.dispose();
    root.dispose();
  }
});
