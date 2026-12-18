/** G2D2 — caller-bound native List child Popup, with the existing EJS manager. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot, Ctx2UiSurfaceRuntime, Ctx2UiListRuntime } from '@manatos/shared-ui';
import { EjsUiSurfaceManager } from '../dist/components/surfaces/EjsUiSurfaceManager.js';
import { ListPopupHost } from '../dist/components/list/ListPopupHost.js';

const newRoot = () =>
  new Ctx2UiRoot({ clientKind: 'EJS1-native-child', clientVersion: '1', runtimeMode: 'test' });
let sequence = 0;
const newPage = (root) =>
  new Ctx2UiSurfaceRuntime(
    root,
    { host: 'page', kind: 'test-owner', instanceId: `child-parent-${++sequence}` },
    (nodes) => nodes.control.addChild('invocation', undefined, null, 'ui-invocation').populate({}),
  );
function makeDocument() {
  const create = () => ({
    style: {},
    children: [],
    append(...items) {
      this.children.push(...items);
    },
    addEventListener() {},
    remove() {},
    setAttribute() {},
    showModal() {},
    close() {},
  });
  return { body: create(), createElement: create, addEventListener() {}, removeEventListener() {} };
}
const withDocument = async (fn) => {
  const previous = globalThis.document;
  globalThis.document = makeDocument();
  try {
    return await fn();
  } finally {
    globalThis.document = previous;
  }
};
const createManager = (root, parentCallback) =>
  new EjsUiSurfaceManager(
    root,
    () => 'EN',
    undefined,
    undefined,
    undefined,
    () => 100,
    undefined,
    () => false,
    undefined,
    undefined,
    () => null,
    () => [],
    () => ({}),
    { pageContext: () => ({ company: { platforms: [] } }), pageParent: parentCallback },
  );
async function withFakeRenderer(work) {
  const open = ListPopupHost.prototype.open,
    dispose = ListPopupHost.prototype.dispose;
  ListPopupHost.prototype.open = function () {
    if (!(this.tree instanceof Ctx2UiRoot))
      throw new Error('native root not passed to existing List popup');
    if (!this.nativeParent) throw new Error('physical List parent missing');
    this._testList = new Ctx2UiListRuntime(this.tree, this.entityKey, undefined, {
      host: 'popup',
      parent: this.nativeParent,
      invocation: this.invocation,
    });
    this.mounted = { nativeSurface: this._testList.surface };
    if (this.nativeSurface.levelPath !== this.levelPath)
      throw new Error('List path projection mismatch');
  };
  ListPopupHost.prototype.dispose = function () {
    this._testList?.dispose();
  };
  try {
    return await work();
  } finally {
    ListPopupHost.prototype.open = open;
    ListPopupHost.prototype.dispose = dispose;
  }
}

test('G2D2 native EJS List selector mounts one physical child of registered native Page', () =>
  withDocument(() =>
    withFakeRenderer(() => {
      const root = newRoot(),
        page = newPage(root),
        manager = createManager(root, () => page);
      try {
        const invocation = {
          purpose: 'select',
          behavior: { selection: 'single' },
          rules: { query: { exclude: ['excluded'] } },
        };
        const handle = manager.openListSelector(
          'sys-users',
          page.levelPath,
          async () => true,
          invocation,
        );
        const list = manager.listSelectors[0];
        assert.deepEqual(list._testList.level.control.invocation.rules.query.exclude, ['excluded']);
        assert.equal(list.nativeSurface.levelPath, `${page.levelPath}.level`);
        assert.strictEqual(root.context.getNode(list.levelPath), list.nativeSurface.level);
        assert.strictEqual(list.nativeSurface.nodes.level.getParent(), page.level);
        assert.equal(handle.isOpen(), true);
        handle.close();
        assert.equal(handle.isOpen(), false);
        assert.equal(root.context.getNode(`${page.levelPath}.level`), null);
      } finally {
        manager.destroy();
        page.dispose();
        root.dispose();
      }
    }),
  ));

test('G2D2 List parent resolution never accepts arbitrary physical path or foreign Page', () =>
  withDocument(() =>
    withFakeRenderer(() => {
      const root = newRoot(),
        foreign = newRoot(),
        page = newPage(root),
        foreignPage = newPage(foreign);
      const missing = createManager(root, () => null),
        other = createManager(root, () => foreignPage);
      try {
        assert.throws(
          () => missing.openListSelector('sys-users', page.levelPath, async () => true),
          /parent|registered|owner/i,
        );
        assert.throws(
          () => other.openListSelector('sys-users', page.levelPath, async () => true),
          /parent|foreign|owner/i,
        );
        assert.equal(root.context.getNode(`${page.levelPath}.level`), null);
      } finally {
        missing.destroy();
        other.destroy();
        page.dispose();
        foreignPage.dispose();
        root.dispose();
        foreign.dispose();
      }
    }),
  ));

test('G2D2 native List selection cannot commit after selector closed', () =>
  withDocument(() =>
    withFakeRenderer(async () => {
      const root = newRoot(),
        page = newPage(root),
        manager = createManager(root, () => page);
      let accept;
      const pending = new Promise((resolve) => {
        accept = resolve;
      });
      const selections = [];
      try {
        const handle = manager.openListSelector(
          'sys-users',
          page.levelPath,
          async (id, canCommit) => {
            selections.push(id);
            await pending;
            return canCommit();
          },
        );
        const popup = manager.listSelectors[0];
        const operation = popup.onSelected(['00000000-0000-4000-8000-000000000001']);
        handle.close();
        accept(true);
        assert.equal(await operation, false);
        assert.deepEqual(selections, [['00000000-0000-4000-8000-000000000001']]);
      } finally {
        manager.destroy();
        page.dispose();
        root.dispose();
      }
    }),
  ));

test('G2D2 Page disposal defers until manager closes physical child List', () =>
  withDocument(() =>
    withFakeRenderer(() => {
      const root = newRoot(),
        page = newPage(root),
        manager = createManager(root, () => page);
      try {
        const handle = manager.openListSelector('sys-users', page.levelPath, async () => true);
        const popup = manager.listSelectors[0];
        page.dispose();
        assert.equal(
          popup.nativeSurface.isActive,
          true,
          'child remains authoritative until host closes it',
        );
        handle.close();
        assert.equal(manager.listSelectors.length, 0);
        assert.equal(
          root.context.getNode(page.levelPath),
          null,
          'Page closes after child deletion',
        );
      } finally {
        manager.destroy();
        root.dispose();
      }
    }),
  ));

test('G2D2 List popup parent with occupied physical child rejects a second List before publishing', () =>
  withDocument(() =>
    withFakeRenderer(() => {
      const root = newRoot(),
        page = newPage(root),
        manager = createManager(root, () => page);
      try {
        const first = manager.openListSelector('sys-users', page.levelPath, async () => true);
        assert.throws(
          () => manager.openListSelector('sys-users', page.levelPath, async () => true),
          /child|occup|parent|already/i,
        );
        assert.equal(manager.listSelectors.length, 1);
        first.close();
      } finally {
        manager.destroy();
        page.dispose();
        root.dispose();
      }
    }),
  ));

// Reuse the already accepted native Popup business owner for an actual EJS
// manager parent; the child List has its own physical owner, not a copied CTX.
test('G2D2 closing a native semantic Popup closes its nested List DOM owner first', () =>
  withDocument(() =>
    withFakeRenderer(() => {
      const root = newRoot(),
        manager = createManager(root, () => null);
      class SemanticFixture {
        constructor(invocation, host) {
          this.invocation = invocation;
          this.host = host;
          this.node = null;
        }
        get nativeSurface() {
          return this.node;
        }
        get levelPath() {
          return this.node?.levelPath ?? null;
        }
        open() {
          this.node = new Ctx2UiSurfaceRuntime(
            root,
            { host: 'popup', kind: 'message.alert', instanceId: 'p' },
            (nodes) => {
              nodes.control
                .addChild('invocation', undefined, null, 'ui-invocation')
                .populate({ params: {} });
              nodes.control.addChild('result', undefined, null, 'ui-result').populate({});
              nodes.state.addChild('expressionErrors', {});
            },
          );
          return {
            levelPath: this.node.levelPath,
            onEvent: (cb) => this.node.onEvent(cb),
            close: (reason = 'host') => this.host.requestClose(reason, null),
            isOpen: () => this.node.isActive,
          };
        }
        refreshDebuggerControls() {}
        refreshLanguage() {}
        dispose() {
          this.node?.dispose();
          this.host.closed();
        }
      }
      manager.definitions.set(
        'auth.signin',
        (invocation, host) => new SemanticFixture(invocation, host),
      );
      try {
        const parent = manager.open('auth.signin');
        const child = manager.openListSelector('sys-users', parent.levelPath, async () => true);
        assert.equal(child.isOpen(), true);
        parent.close('host');
        assert.equal(child.isOpen(), false);
        assert.equal(manager.listSelectors.length, 0);
        assert.equal(root.context.getNode('ctx.ui.level'), null);
      } finally {
        manager.destroy();
        root.dispose();
      }
    }),
  ));

test('G2D2 native Entry child still denies missing read grant without legacy fallback', () =>
  withDocument(() =>
    withFakeRenderer(() => {
      const root = newRoot(),
        page = newPage(root),
        manager = createManager(root, () => page);
      try {
        assert.throws(
          () =>
            manager.openEntryViewer(
              'sys-users',
              page.levelPath,
              '00000000-0000-4000-8000-000000000001',
            ),
          /authorized/i,
        );
        assert.equal(root.context.getNode(`${page.levelPath}.level`), null);
      } finally {
        manager.destroy();
        page.dispose();
        root.dispose();
      }
    }),
  ));

test('G2D2 retired CTX2 root invalidates List selection callbacks even before host cleanup', () =>
  withDocument(() =>
    withFakeRenderer(async () => {
      const root = newRoot(),
        page = newPage(root),
        manager = createManager(root, () => page);
      let resolve;
      const pending = new Promise((done) => (resolve = done));
      try {
        const handle = manager.openListSelector(
          'sys-users',
          page.levelPath,
          async (_id, canCommit) => {
            await pending;
            return canCommit();
          },
        );
        const operation = manager.listSelectors[0].onSelected([
          '00000000-0000-4000-8000-000000000001',
        ]);
        root.dispose();
        resolve();
        assert.equal(await operation, false);
        assert.equal(handle.isOpen(), false);
        handle.close();
        assert.equal(manager.listSelectors.length, 0);
      } finally {
        manager.destroy();
      }
    }),
  ));

test('R3 EJS manager accepts multiple selection, preserves the owner and returns the complete result', () =>
  withDocument(() =>
    withFakeRenderer(async () => {
      const root = newRoot(),
        page = newPage(root),
        manager = createManager(root, () => page);
      const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
      const selections = [];
      try {
        const handle = manager.openListSelector(
          'sys-users',
          page.levelPath,
          async (selected, canCommit) => {
            selections.push([...selected]);
            return selections.length > 1 && canCommit();
          },
          { purpose: 'select', behavior: { selection: 'multiple' }, initialSelection: ids },
        );
        const popup = manager.listSelectors[0];
        assert.equal(popup._testList.level.control.invocation.behavior.selection, 'multiple');
        assert.strictEqual(root.context.getNode(popup.levelPath), popup.nativeSurface.level);
        assert.equal(await popup.onSelected(ids), false);
        assert.equal(handle.isOpen(), true, 'rejection preserves the selector');
        assert.equal(await popup.onSelected(ids), true);
        assert.equal(handle.isOpen(), false, 'accepted selection retires only this popup');
        assert.deepEqual(selections, [ids, ids]);
        assert.equal(root.context.getNode(page.levelPath), page.level);
      } finally {
        manager.destroy();
        page.dispose();
        root.dispose();
      }
    }),
  ));

test('clearable selector commits an explicit empty result and Cancel commits nothing', () =>
  withDocument(() =>
    withFakeRenderer(async () => {
      const root = newRoot(),
        page = newPage(root),
        manager = createManager(root, () => page);
      const selections = [];
      const invocation = { purpose: 'select', behavior: { selection: 'single', allowClear: true } };
      const open = () =>
        manager.openListSelector(
          'sys-users',
          page.levelPath,
          async (ids, canCommit) => {
            selections.push([...ids]);
            return canCommit();
          },
          invocation,
        );
      try {
        const cancelled = open();
        cancelled.close();
        assert.deepEqual(selections, []);
        const cleared = open();
        const popup = manager.listSelectors[0];
        assert.equal(await popup.onSelected([]), true);
        assert.deepEqual(selections, [[]]);
        assert.equal(cleared.isOpen(), false);
        assert.equal(root.context.getNode(page.levelPath), page.level);
      } finally {
        manager.destroy();
        page.dispose();
        root.dispose();
      }
    }),
  ));

test('List popup uses physical invocation closure flags and rejects non-backdrop clicks', () =>
  withDocument(() =>
    withFakeRenderer(() => {
      const root = newRoot(),
        page = newPage(root),
        manager = createManager(root, () => page);
      try {
        for (const [opening, expectedX, expectedBackdrop] of [
          [{}, true, false],
          [{ allowXClosure: false, allowBackdropClosure: false }, false, false],
          [{ allowXClosure: false, allowBackdropClosure: true }, false, true],
          [{ allowXClosure: true, allowBackdropClosure: true }, true, true],
        ]) {
          const handle = manager.openListSelector('sys-users', page.levelPath, async () => true, {
            purpose: 'select',
            behavior: { selection: 'single' },
            ...opening,
          });
          const popup = manager.listSelectors[0];
          const backdrop = {};
          popup.element = backdrop;
          popup.modal = { isTopmost: () => true };
          assert.equal(popup.allowsClosure('allowXClosure'), expectedX);
          popup.onBackdrop({ target: {} });
          assert.equal(handle.isOpen(), true);
          popup.onBackdrop({ target: backdrop });
          assert.equal(handle.isOpen(), !expectedBackdrop);
          if (handle.isOpen()) handle.close();
          assert.equal(handle.isOpen(), false);
          assert.equal(popup.allowsClosure('allowXClosure'), false);
        }
      } finally {
        manager.destroy();
        page.dispose();
        root.dispose();
      }
    }),
  ));
