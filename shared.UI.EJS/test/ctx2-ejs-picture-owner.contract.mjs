import { UiHostLevelRuntime } from '@manatos/shared-ui/legacy-oracle';
/** G2D2B7 — one physical native PictureEditor child; no legacy CTX mirror. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot, Ctx2UiSurfaceRuntime, createUiSurfaceInvocation } from '@manatos/shared-ui';
import { ContextTreeRuntime } from '@manatos/shared';
import { createPictureEditorSurface } from '../dist/components/entry/picture/PictureEditorPopup.js';

let sequence = 0;
const root = () =>
  new Ctx2UiRoot({ clientKind: 'picture-native', clientVersion: '1', runtimeMode: 'test' });
const page = (owner) =>
  new Ctx2UiSurfaceRuntime(
    owner,
    { host: 'page', kind: 'entry', instanceId: `parent-${++sequence}` },
    (nodes) => {
      nodes.control
        .addChild('invocation', undefined, null, 'ui-invocation')
        .populate({ params: {} });
    },
  );
const create = (owner, parent, closed = () => {}) =>
  createPictureEditorSurface(owner, parent.levelPath, 'picture', 2, parent, closed);

test('native editor is one typed physical child, with data/private resources kept separate', () => {
  const owner = root(),
    parent = page(owner);
  let child;
  try {
    child = create(owner, parent);
    assert.equal(child.levelPath, `${parent.levelPath}.level`);
    assert.strictEqual(child.level.getParent(), parent.level);
    assert.equal(child.nodes.control.getChild('kind').getValue(), 'picture-editor');
    assert.equal(child.recoveryPolicy, 'recoverable');
    assert.equal(child.nodes.data.getChild('field').getValue(), 'picture');
    assert.equal(child.nodes.data.getChild('totalFiles').getValue(), 2);
    assert.equal(child.nodes.state.getChild('busy').getValue(), false);
    assert.equal(child.nodes.control.getChild('result')?.getKind(), 'ui-result');
    assert.equal(child.nodes.layout.getChild('editor')?.getKind(), 'ui-layout-node');
    assert.equal(child.nodes.data.getChild('prepared'), null);
  } finally {
    child?.dispose();
    parent.dispose();
    owner.dispose();
  }
});

test('native editor rejects missing, foreign, mismatched and occupied physical parent', () => {
  const owner = root(),
    other = root(),
    parent = page(owner),
    foreign = page(other);
  try {
    assert.throws(
      () => createPictureEditorSurface(owner, parent.levelPath, 'picture', 1, undefined),
      /parent|native/i,
    );
    assert.throws(
      () => createPictureEditorSurface(owner, parent.levelPath, 'picture', 1, foreign),
      /foreign|parent|owner/i,
    );
    assert.throws(
      () => createPictureEditorSurface(owner, 'ctx.ui.level.level', 'picture', 1, parent),
      /path|parent/i,
    );
    assert.equal(parent.hasChild(), false);
    const first = create(owner, parent);
    try {
      assert.throws(() => create(owner, parent), /parent|child|active|already/i);
    } finally {
      first.dispose();
    }
    assert.equal(parent.hasChild(), false);
  } finally {
    parent.dispose();
    foreign.dispose();
    owner.dispose();
    other.dispose();
  }
});

test('external deletion releases exact native child once, never a same-path replacement', () => {
  const owner = root(),
    parent = page(owner);
  let released = 0;
  let child;
  try {
    child = create(owner, parent, () => released++);
    const old = child.level;
    old.delete();
    assert.equal(released, 1);
    assert.equal(child.isActive, false);
    const replacement = create(owner, parent);
    try {
      assert.notStrictEqual(replacement.level, old);
      child.dispose();
      assert.equal(replacement.isActive, true);
    } finally {
      replacement.dispose();
    }
    assert.equal(released, 1);
  } finally {
    parent.dispose();
    owner.dispose();
  }
});

test('native parent close defers until the picture editor child is retired', () => {
  const owner = root(),
    parent = page(owner),
    child = create(owner, parent);
  try {
    parent.dispose();
    assert.equal(child.isActive, true);
    child.dispose();
    assert.equal(owner.context.getNode(parent.levelPath), null);
  } finally {
    owner.dispose();
  }
});

// Lightweight EJS DOM shell for lifecycle checks; canvas/real image decode are
// deliberately not mocked as a successful image-processing result.
import { PictureEditorPopup } from '../dist/components/entry/picture/PictureEditorPopup.js';
import { EntryPictures } from '../dist/components/entry/picture/EntryPictures.js';
import { PopupTitle } from '../dist/components/surfaces/PopupTitle.js';
import { pictureEditorPolicy, Ctx2UiEntryPageRuntime } from '@manatos/shared-ui';

async function withEditorDOM(run) {
  const prior = {
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    raf: globalThis.requestAnimationFrame,
    caf: globalThis.cancelAnimationFrame,
    createURL: URL.createObjectURL,
    revokeURL: URL.revokeObjectURL,
    mount: PopupTitle.mount,
  };
  const urls = [],
    revoked = [],
    elements = [];
  class FakeElement {
    constructor(tag, doc) {
      this.tag = tag;
      this.ownerDocument = doc;
      this.style = {};
      this.dataset = {};
      this.children = [];
      this.classList = { toggle() {} };
      this.isConnected = true;
      this.textContent = '';
    }
    append(...items) {
      this.children.push(...items);
    }
    remove() {
      this.isConnected = false;
      this.removed = true;
    }
    setAttribute() {}
    removeAttribute() {}
    addEventListener() {}
    removeEventListener() {}
    querySelector() {
      return null;
    }
    querySelectorAll() {
      return [];
    }
    focus() {}
    contains() {
      return false;
    }
    closest() {
      return null;
    }
    getClientRects() {
      return [{ width: 1 }];
    }
  }
  const doc = {
    addEventListener() {},
    removeEventListener() {},
    activeElement: null,
    querySelector(selector) {
      const name = /^template\[data-uis-component-template="([A-Za-z][A-Za-z0-9]*)"\]$/.exec(
        selector,
      )?.[1];
      if (name === 'PictureEditor') return { innerHTML: '<div data-picture-editor></div>' };
      if (name === 'PictureEditorPopup') return { innerHTML: '<main><!-- UIS:Editor --></main>' };
      return null;
    },
    createElement(tag) {
      const element = new FakeElement(tag, doc);
      elements.push(element);
      return element;
    },
  };
  doc.body = new FakeElement('body', doc);
  globalThis.HTMLElement = FakeElement;
  globalThis.document = doc;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  URL.createObjectURL = () => {
    const url = `blob:fixture-${urls.length + 1}`;
    urls.push(url);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    revoked.push(url);
  };
  PopupTitle.mount = () => ({
    updateTitle() {},
    updateLanguage() {},
    updateDebugger() {},
    dispose() {},
  });
  try {
    return await run({ urls, revoked, elements, doc });
  } finally {
    globalThis.document = prior.document;
    globalThis.HTMLElement = prior.HTMLElement;
    globalThis.requestAnimationFrame = prior.raf;
    globalThis.cancelAnimationFrame = prior.caf;
    URL.createObjectURL = prior.createURL;
    URL.revokeObjectURL = prior.revokeURL;
    PopupTitle.mount = prior.mount;
  }
}
const fakeFile = () => ({ size: 120, type: 'image/png' });
const picturePopup = (owner, parent, onAccept = async () => {}, onClose = () => {}) =>
  new PictureEditorPopup(
    owner,
    parent.levelPath,
    'picture',
    [fakeFile()],
    false,
    pictureEditorPolicy('sys-users', 'picture'),
    'EN',
    onAccept,
    onClose,
    () => false,
    () => {},
    () => false,
    () => null,
    () => [],
    () => {},
    () => 100,
    parent,
  );

test('native editor external node deletion releases modal DOM and private preview URL once', () =>
  withEditorDOM(({ urls, revoked }) => {
    const owner = root(),
      parent = page(owner);
    let closed = 0;
    const popup = picturePopup(
      owner,
      parent,
      async () => {},
      () => closed++,
    );
    try {
      popup.open();
      const old = popup.surface.level;
      assert.equal(urls.length, 1);
      assert.equal(popup.dialog?.dataset.uiLevelPath, `${parent.levelPath}.level`);
      old.delete();
      assert.equal(closed, 1);
      assert.equal(popup.dialog, null);
      assert.deepEqual(revoked, urls);
      popup.dispose();
      assert.equal(closed, 1);
      assert.deepEqual(revoked, urls);
    } finally {
      popup.dispose();
      parent.dispose();
      owner.dispose();
    }
  }));

test('late prepared image cannot commit or overwrite a replacement after owner deletion', () =>
  withEditorDOM(async ({ urls, revoked }) => {
    const owner = root(),
      parent = page(owner);
    let release,
      accepted = 0;
    const popup = picturePopup(
      owner,
      parent,
      async () => {
        accepted++;
      },
      () => {},
    );
    try {
      popup.open();
      popup.loaded = true;
      popup.prepareCurrent = () =>
        new Promise((resolve) => {
          release = resolve;
        });
      const pending = popup.apply();
      const old = popup.surface.level;
      old.delete();
      const replacement = create(owner, parent);
      try {
        release();
        await pending;
        assert.equal(accepted, 0);
        assert.equal(replacement.isActive, true);
        assert.deepEqual(revoked, urls);
      } finally {
        replacement.dispose();
      }
    } finally {
      popup.dispose();
      parent.dispose();
      owner.dispose();
    }
  }));

const UUID = '123e4567-e89b-42d3-a456-426614174000';
const loaded = () => ({
  id: UUID,
  name: 'Sample',
  pictures: [],
  enabled: true,
  __surfaceCapabilities: { update: true },
});
async function mountedEntry() {
  const owner = root();
  let runtime;
  try {
    runtime = new Ctx2UiEntryPageRuntime(owner, 'sys-applications', undefined, {
      invocation: { purpose: 'edit', recordId: UUID },
      resourcePort: {
        async request(req) {
          if (req.kind === 'sysbo.entry') return loaded();
          if (req.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          return {};
        },
      },
    });
    for (let i = 0; i < 100 && runtime.level.state.entry.loading; i++)
      await new Promise((resolve) => setImmediate(resolve));
    assert.equal(runtime.level.state.entry.loading, false, String(runtime.level.state.entry.error));
    return {
      owner,
      runtime,
      dispose() {
        runtime.dispose();
        owner.dispose();
      },
    };
  } catch (error) {
    runtime?.dispose();
    owner.dispose();
    throw error;
  }
}
test('EntryPictures native owner retires pending byte resources on external Entry deletion', async () => {
  const t = await mountedEntry();
  const element = {
    setAttribute() {},
    querySelectorAll() {
      return [];
    },
  };
  let pictures;
  try {
    pictures = new EntryPictures(t.owner, t.runtime, element, 'sys-applications', () => 'EN');
    pictures.resources.add(
      {
        id: 'pending:abc',
        revision: 'pending:abc',
        pending: true,
        contentType: 'image/png',
        size: 10,
      },
      { contentType: 'image/png', dataBase64: 'PRIVATE', size: 10 },
    );
    assert.equal(pictures.resources.ids().length, 1);
    t.runtime.surface.level.delete();
    assert.equal(pictures.resources.ids().length, 0);
    assert.equal(pictures.isActive, false);
    pictures.dispose();
  } finally {
    pictures?.dispose();
    t.dispose();
  }
});

test('native Entry picture Choose opens one owned editor and external Entry retirement cleans it', () =>
  withEditorDOM(async ({ urls, revoked }) => {
    const t = await mountedEntry();
    const element = {
      setAttribute() {},
      querySelectorAll() {
        return [];
      },
    };
    let pictures;
    try {
      assert.equal(t.runtime.level.state.fields.pictures?.editable, true);
      pictures = new EntryPictures(t.owner, t.runtime, element, 'sys-applications', () => 'EN');
      await pictures.handle({
        detail: { field: 'pictures', action: 'choose', files: [fakeFile()], collection: true },
      });
      assert.ok(pictures.popup, 'existing EJS picture editor was not opened');
      assert.equal(pictures.popup.surface.levelPath, `${t.runtime.levelPath}.level`);
      assert.strictEqual(pictures.popup.surface.level.getParent(), t.runtime.surface.level);
      const popup = pictures.popup;
      t.runtime.surface.level.delete();
      assert.equal(pictures.isActive, false);
      assert.equal(pictures.popup, null);
      assert.equal(popup.dialog, null);
      assert.deepEqual(revoked, urls);
    } finally {
      pictures?.dispose();
      t.dispose();
    }
  }));

test('native picture approval stores only pending descriptors in CTX, with bytes privately owned', () =>
  withEditorDOM(async () => {
    const t = await mountedEntry();
    const element = {
      setAttribute() {},
      querySelectorAll() {
        return [];
      },
    };
    let pictures;
    try {
      pictures = new EntryPictures(t.owner, t.runtime, element, 'sys-applications', () => 'EN');
      await pictures.handle({
        detail: { field: 'pictures', action: 'choose', files: [fakeFile()], collection: true },
      });
      assert.ok(pictures.popup);
      await pictures.popup.onAccept([
        { contentType: 'image/png', dataBase64: 'PRIVATE-DATA', size: 25 },
      ]);
      const chosen = t.runtime.level.data.current.pictures;
      assert.equal(chosen.length, 1);
      assert.match(chosen[0].id, /^pending:/);
      assert.equal(chosen[0].dataBase64, undefined);
      const field = t.owner.context.getNode(`${t.runtime.levelPath}.data.current.pictures`);
      assert.equal(field.getValue(), undefined, 'collection has no opaque array value');
      assert.equal(field.getChildren().length, 1);
      const pictureNode = field.getChild(chosen[0].id);
      assert.ok(pictureNode, 'picture is addressable by its stable ID');
      assert.equal(pictureNode.getChild('id')?.getValue(), chosen[0].id);
      assert.equal(pictureNode.getChild('dataBase64'), null, 'private bytes are not in CTX');
      assert.equal(pictures.resources.get(chosen[0].id).dataBase64, 'PRIVATE-DATA');
    } finally {
      pictures?.dispose();
      t.dispose();
    }
  }));

test('legacy picture owner remains an independent oracle but cannot enter modern EJS editor', () => {
  const legacy = new ContextTreeRuntime({ ui: {} });
  const parent = new UiHostLevelRuntime(
    legacy,
    {
      host: 'page',
      kind: 'entry',
      instanceId: 'legacy-pic',
      invocation: createUiSurfaceInvocation({}),
    },
    () => ({ state: {}, data: {}, layout: {} }),
  );
  try {
    assert.equal(legacy.get(parent.levelPath)?.control?.kind, 'entry');
    assert.throws(
      () => createPictureEditorSurface(legacy, parent.levelPath, 'picture', 2),
      /physical parent/,
    );
    assert.equal(legacy.get(`${parent.levelPath}.level`), undefined);
  } finally {
    parent.dispose();
  }
});

test('late encoded image is discarded rather than retained after native editor retirement', () =>
  withEditorDOM(async () => {
    const owner = root(),
      parent = page(owner),
      popup = picturePopup(owner, parent);
    let release;
    try {
      popup.open();
      popup.loaded = true;
      popup.image = {};
      popup.edited = true;
      popup.prepare = () => new Promise((resolve) => (release = resolve));
      const pending = popup.prepareCurrent();
      parent.level.delete();
      release({ contentType: 'image/png', dataBase64: 'SENSITIVE', size: 100 });
      await pending;
      assert.deepEqual(popup.prepared, [null]);
      assert.equal(popup.image, null);
    } finally {
      popup.dispose();
      parent.dispose();
      owner.dispose();
    }
  }));

test('modern EJS picture popup rejects legacy input without opening a modal or retaining URLs', () =>
  withEditorDOM(({ urls, revoked }) => {
    const legacy = new ContextTreeRuntime({ ui: {} });
    const parent = new UiHostLevelRuntime(
      legacy,
      {
        host: 'page',
        kind: 'entry',
        instanceId: 'legacy-editor',
        invocation: createUiSurfaceInvocation({}),
      },
      () => ({ state: {}, data: {}, layout: {} }),
    );
    try {
      assert.throws(
        () =>
          new PictureEditorPopup(
            legacy,
            parent.levelPath,
            'picture',
            [fakeFile()],
            false,
            pictureEditorPolicy('sys-users', 'picture'),
            'EN',
            async () => {},
            () => {},
            () => false,
            () => {},
            () => false,
            () => null,
            () => [],
            () => {},
            () => 100,
          ),
        /physical parent|retired/,
      );
      assert.equal(legacy.get(`${parent.levelPath}.level`), undefined);
      assert.deepEqual(urls, []);
      assert.deepEqual(revoked, []);
    } finally {
      parent.dispose();
    }
  }));

test('native root disposal retires open editor DOM, pending bytes and exact physical ownership', () =>
  withEditorDOM(async ({ urls, revoked }) => {
    const t = await mountedEntry(),
      element = {
        setAttribute() {},
        querySelectorAll() {
          return [];
        },
      };
    let pictures;
    try {
      pictures = new EntryPictures(t.owner, t.runtime, element, 'sys-applications', () => 'EN');
      await pictures.handle({
        detail: { field: 'pictures', action: 'choose', files: [fakeFile()], collection: true },
      });
      assert.ok(pictures.popup);
      pictures.resources.add(
        {
          id: 'pending:abc',
          revision: 'pending:abc',
          pending: true,
          contentType: 'image/png',
          size: 10,
        },
        { contentType: 'image/png', dataBase64: 'PRIVATE', size: 10 },
      );
      const popup = pictures.popup;
      t.owner.dispose();
      assert.equal(pictures.popup, null);
      assert.equal(pictures.resources.ids().length, 0);
      assert.equal(popup.dialog, null);
      assert.deepEqual(revoked, urls);
      assert.equal(t.owner.context.getNode('ctx.ui.level'), null);
    } finally {
      pictures?.dispose();
      t.dispose();
    }
  }));

test('crop choice buttons belong only to Crop area and preserve the selected choice', () =>
  withEditorDOM(() => {
    const owner = root(),
      parent = page(owner),
      popup = picturePopup(owner, parent);
    try {
      popup.open();
      popup.loaded = true;
      popup.policy = { ...popup.policy, cropModes: ['proportional', 'free'] };
      const button = (dataset) => ({ dataset, classList: { toggle() {} } });
      const controls = [
        button({ pictureTool: 'move' }),
        button({ pictureTool: 'crop' }),
        button({ pictureCropmode: 'proportional' }),
        button({ pictureCropmode: 'free' }),
      ];
      popup.dialog.querySelectorAll = () => controls;
      popup.refresh();
      assert.deepEqual(
        controls.map((control) => control.hidden),
        [false, false, true, true],
      );
      popup.mode = 'crop';
      popup.refresh();
      assert.deepEqual(
        controls.map((control) => control.hidden),
        [false, false, false, false],
      );
      popup.cropMode = 'free';
      popup.mode = 'move';
      popup.refresh();
      assert.equal(controls[3].hidden, true);
      popup.mode = 'crop';
      popup.refresh();
      assert.equal(popup.cropMode, 'free');
      assert.equal(controls[3].hidden, false);
      popup.policy = { ...popup.policy, cropModes: ['free'] };
      popup.refresh();
      assert.equal(controls[2].hidden, true);
      assert.equal(controls[3].hidden, true);
    } finally {
      popup.dispose();
      parent.dispose();
      owner.dispose();
    }
  }));
