/** G3B3C Angular Picture Editor uses one CTX2 physical child and private buffers. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  Ctx2UiRoot,
  Ctx2UiEntryPageRuntime,
  Ctx2UiSurfaceRuntime,
} from '../../shared.UI/dist/index.js';
import { createNgNativePictureEditorSurface } from '../dist/runtime/surfaces/ng-native-picture-editor-owner.js';
const opts = { clientKind: 'NG', clientVersion: '1', runtimeMode: 'test' };
const source = (p) => readFileSync(new URL('../src/' + p, import.meta.url), 'utf8');
const owner = () => {
  const root = new Ctx2UiRoot(opts);
  const entry = new Ctx2UiEntryPageRuntime(root, 'sys-applications');
  return {
    root,
    entry,
    close() {
      entry.dispose();
      root.dispose();
    },
  };
};
test('G3B3C native Picture Editor is a physical typed Entry child, not a second context', () => {
  const f = owner();
  let picture;
  try {
    picture = createNgNativePictureEditorSurface(f.root, f.entry.surface, 'logo', 2);
    assert.equal(picture.levelPath, f.entry.levelPath + '.level');
    assert.equal(picture.nodes.control.getChild('kind')?.getValue(), 'picture-editor');
    assert.equal(picture.recoveryPolicy, 'recoverable');
    assert.equal(picture.nodes.control.getChild('host')?.getValue(), 'popup');
    assert.equal(picture.nodes.control.getChild('invocation')?.getKind(), 'ui-invocation');
    assert.equal(picture.nodes.layout.getChild('editor')?.getKind(), 'ui-layout-node');
    assert.equal(picture.nodes.layout.getChild('actions')?.getKind(), 'ui-layout-node');
    assert.equal(picture.nodes.data.getChild('field')?.getValue(), 'logo');
    assert.equal(picture.nodes.data.getChild('totalFiles')?.getValue(), 2);
    assert.equal(picture.nodes.state.getChild('currentIndex')?.getValue(), 0);
    assert.equal(picture.nodes.state.getChild('busy')?.getValue(), false);
    assert.equal(picture.nodes.state.getChild('error')?.getValue(), null);
    assert.strictEqual(f.root.context.getNode(picture.levelPath), picture.level);
  } finally {
    picture?.dispose();
    f.close();
  }
});
test('G3B3C state updates use native Field leaf events, private pictures never CTX values', () => {
  const f = owner();
  let picture;
  try {
    picture = createNgNativePictureEditorSurface(f.root, f.entry.surface, 'logo', 1);
    const index = picture.nodes.state.getChild('currentIndex');
    const before = f.root.context.getRevision();
    picture.set('state.currentIndex', 3);
    assert.equal(index.getValue(), 3);
    assert.ok(f.root.context.getRevision() > before);
    assert.equal(picture.nodes.data.getChild('imageBytes'), null);
    assert.equal(picture.nodes.data.getChild('prepared'), null);
  } finally {
    picture?.dispose();
    f.close();
  }
});
test('G3B3C foreign root, occupied parent, wrong parent kind, invalid input fail closed', () => {
  const a = owner(),
    b = owner();
  let picture;
  try {
    assert.equal(a.entry.levelPath, b.entry.levelPath);
    assert.throws(() => createNgNativePictureEditorSurface(b.root, a.entry.surface, 'logo', 1));
    assert.throws(() => createNgNativePictureEditorSurface(a.root, a.entry.surface, '', 1));
    assert.throws(() => createNgNativePictureEditorSurface(a.root, a.entry.surface, 'logo', 0));
    picture = createNgNativePictureEditorSurface(a.root, a.entry.surface, 'logo', 1);
    assert.throws(() => createNgNativePictureEditorSurface(a.root, a.entry.surface, 'logo', 1));
    picture.dispose();
    const ordinary = new Ctx2UiSurfaceRuntime(
      b.root,
      { host: 'popup', kind: 'not-entry', instanceId: 'nonentry' },
      (nodes) => {
        nodes.control
          .addChild('invocation', undefined, null, 'ui-invocation')
          .addChild('params', {});
        nodes.control.addChild('result', undefined, null, 'ui-result');
      },
      b.entry.surface,
    );
    try {
      assert.throws(() => createNgNativePictureEditorSurface(b.root, ordinary, 'logo', 1));
    } finally {
      ordinary.dispose();
    }
  } finally {
    picture?.dispose();
    a.close();
    b.close();
  }
});
test('G3B3C deleting Entry while picture child exists is child-first', () => {
  const f = owner();
  let picture;
  try {
    picture = createNgNativePictureEditorSurface(f.root, f.entry.surface, 'logo', 1);
    const old = f.entry.surface.level;
    f.entry.dispose();
    assert.equal(
      f.entry.surface.isActive,
      true,
      'parent remains pending until physical child closes',
    );
    picture.dispose();
    assert.equal(f.root.context.getNode(f.entry.levelPath), null);
    assert.equal(old.getParent(), null);
  } finally {
    picture?.dispose();
    f.close();
  }
});
test('G3B3C physical same-path replacement does not share old image owner', () => {
  const f = owner();
  let picture, next;
  try {
    picture = createNgNativePictureEditorSurface(f.root, f.entry.surface, 'logo', 1);
    const old = picture.level;
    picture.dispose();
    next = createNgNativePictureEditorSurface(f.root, f.entry.surface, 'logo', 1);
    assert.equal(next.levelPath, picture.levelPath);
    assert.notStrictEqual(next.level, old);
    picture.dispose();
    assert.equal(next.isActive, true);
    assert.strictEqual(f.root.context.getNode(next.levelPath), next.level);
  } finally {
    picture?.dispose();
    next?.dispose();
    f.close();
  }
});
test('G3B3C Angular picture uses no raw mirror and drops late async image results', () => {
  const component = source('components/sys-bo/entry/picture/PictureEditorPopup.ts');
  const context = source('components/sys-bo/entry/EntryContext.ts');
  assert.match(component, /createNgNativePictureEditorSurface\(/);
  assert.match(
    component,
    /native\.root\.context\.subscribe\(\s*this\.surface\.level,\s*'deleting'/,
  );
  assert.match(
    component,
    /if \(!this\.stillOwned\(generation\)\) throw new Error\('Picture Editor owner retired'\)/,
  );
  assert.match(component, /this\.prepared\[position\] = prepared/);
  assert.match(component, /this\.releasePrivate\(\)/);
  assert.match(component, /URL\.revokeObjectURL\(url\)/);
  assert.match(component, /if \(!this\.stillOwned\(generation\)\) return/);
  assert.match(component, /this\.entry\.acceptPictureEdit\(/);
  assert.match(context, /nativePictureOwner\(\)/);
  assert.match(context, /this\.surfaces\?\.isNativeSurfaceCurrent\(root, runtime\.surface\)/);
  assert.doesNotMatch(component, /new\s+Ctx2UiRoot\(/);
  assert.doesNotMatch(component, /new\s+ContextTreeRuntime\(/);
});
test('G3B3C native image state remains private on root disposal', () => {
  const f = owner();
  let picture;
  try {
    picture = createNgNativePictureEditorSurface(f.root, f.entry.surface, 'logo', 1);
    f.root.dispose();
    assert.equal(f.root.context.getNode(picture.levelPath), null);
    assert.equal(picture.isActive, false);
    assert.throws(() => picture.set('state.busy', true));
  } finally {
    picture?.dispose();
    f.close();
  }
});
