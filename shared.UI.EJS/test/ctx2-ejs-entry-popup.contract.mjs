/** G2D2B9 — real native Entry Popup mount through the existing EJS manager/chrome. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectComponentTemplates } from './support/component-template-fixtures.mjs';
import {
  Ctx2UiRoot,
  Ctx2UiSurfaceRuntime,
  Ctx2UiListRuntime,
  observeUiPopupTrigger,
  placeUiPopupAtTrigger,
} from '@manatos/shared-ui';
import { ListPopupHost } from '../dist/components/list/ListPopupHost.js';
import { EjsUiSurfaceManager } from '../dist/components/surfaces/EjsUiSurfaceManager.js';
import { entryFieldComponents } from '../dist/components/entry/fields/FieldComponents.js';

const UUID = '123e4567-e89b-42d3-a456-426614174000';
const templates = collectComponentTemplates(
  join(dirname(fileURLToPath(import.meta.url)), '../src/components'),
);
class FakeElement {
  constructor(doc) {
    this.ownerDocument = doc;
    this.dataset = {};
    this.children = [];
    this.parent = null;
    this.style = { setProperty() {}, overflow: '' };
    this.listeners = new Map();
    this.attributes = new Map();
    this.classList = {
      toggle() {},
      contains() {
        return false;
      },
    };
    this.hidden = false;
    this.isConnected = true;
    this._markup = '';
    this.entryHost = null;
    this.fieldSlot = null;
  }
  set innerHTML(text) {
    this._markup = text;
    if (text.includes('data-entry-page-host')) {
      this.entryHost = new FakeElement(this.ownerDocument);
      this.entryHost.parent = this;
      this.entryHost.innerHTML = '';
      this.children.push(this.entryHost);
    }
  }
  get innerHTML() {
    return this._markup;
  }
  append(...nodes) {
    for (const x of nodes) {
      this.children.push(x);
      if (x && typeof x === 'object') x.parent = this;
    }
  }
  prepend(...nodes) {
    this.children.unshift(...nodes);
    for (const x of nodes) if (x && typeof x === 'object') x.parent = this;
  }
  insertBefore(node, anchor) {
    if (node === anchor) return node;
    if (node.parent) node.parent.children = node.parent.children.filter((child) => child !== node);
    const index = anchor === null ? this.children.length : this.children.indexOf(anchor);
    if (index < 0) throw new Error('Insertion anchor is not a child.');
    this.children.splice(index, 0, node);
    node.parent = this;
    return node;
  }
  before() {}
  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    this.isConnected = false;
    if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this);
  }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
  }
  getAttribute(k) {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k) {
    this.attributes.delete(k);
  }
  getClientRects() {
    // The test's modal is displayed; its other controls intentionally have no layout.
    return this.getAttribute('role') === 'dialog' && !this.hidden && this.isConnected ? [{}] : [];
  }
  getBoundingClientRect() {
    return { left: 0, width: 0 };
  }
  addEventListener(k, fn) {
    this.listeners.set(k, [...(this.listeners.get(k) ?? []), fn]);
  }
  removeEventListener(k, fn) {
    this.listeners.set(
      k,
      (this.listeners.get(k) ?? []).filter((x) => x !== fn),
    );
  }
  emit(k, event) {
    for (const fn of this.listeners.get(k) ?? []) fn(event);
  }
  querySelector(sel) {
    if (sel === '[data-entry-page-host]') return this.entryHost;
    if (sel === '[data-entry-tab-index]:not([hidden])') return null;
    if (sel.includes('data-entry-reference-selector')) return null;
    return null;
  }
  querySelectorAll(sel) {
    if (sel === '[data-entry-typed-field]' && this.fieldSlot) return [this.fieldSlot];
    return [];
  }
  contains(el) {
    return el === this || this.children.some((x) => x?.contains?.(el));
  }
  closest() {
    return null;
  }
  matches() {
    return false;
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
  get listenerCount() {
    return [...this.listeners.values()].reduce((n, v) => n + v.length, 0);
  }
}
async function withFakeDOM(fn) {
  const previous = {
    document: globalThis.document,
    Element: globalThis.Element,
    Node: globalThis.Node,
    HTMLElement: globalThis.HTMLElement,
    HTMLButtonElement: globalThis.HTMLButtonElement,
    fetch: globalThis.fetch,
  };
  const doc = {
    listeners: new Map(),
    documentElement: { clientWidth: 1280 },
    defaultView: null,
    activeElement: null,
    createElement() {
      return new FakeElement(this);
    },
    createTextNode(text) {
      const node = new FakeElement(this);
      node.textContent = text;
      return node;
    },
    querySelector(selector) {
      const name = /^template\[data-uis-component-template="([A-Za-z][A-Za-z0-9]*)"\]$/.exec(
        selector,
      )?.[1];
      return name && templates.has(name) ? { innerHTML: templates.get(name) } : null;
    },
    addEventListener(k, fn) {
      this.listeners.set(k, [...(this.listeners.get(k) ?? []), fn]);
    },
    removeEventListener(k, fn) {
      this.listeners.set(
        k,
        (this.listeners.get(k) ?? []).filter((x) => x !== fn),
      );
    },
  };
  doc.body = new FakeElement(doc);
  doc.activeElement = doc.body;
  globalThis.document = doc;
  globalThis.Element = FakeElement;
  globalThis.Node = FakeElement;
  globalThis.HTMLElement = FakeElement;
  globalThis.HTMLButtonElement = FakeElement;
  globalThis.fetch = async (path) =>
    new Response(
      JSON.stringify({
        success: true,
        data: String(path).includes('/resources/related/')
          ? { rows: [], total: 0, complete: true }
          : {
              id: UUID,
              name: 'Alice',
              enabled: true,
              __surfaceCapabilities: { read: true, update: true, create: true },
            },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  const prior = entryFieldComponents.get('string');
  let controls = [];
  class Field {
    constructor(slot) {
      this.slot = slot;
      this.disposed = false;
    }
    mount() {}
    attachControl(fn) {
      this.fn = fn;
      controls.push(this);
    }
    dispose() {
      this.disposed = true;
    }
  }
  entryFieldComponents.set('string', Field);
  try {
    return await fn({ doc, controls });
  } finally {
    if (prior) entryFieldComponents.set('string', prior);
    else entryFieldComponents.delete('string');
    Object.assign(globalThis, previous);
  }
}
const root = () =>
  new Ctx2UiRoot({ clientKind: 'b9-popup', clientVersion: '1', runtimeMode: 'test' });
let serial = 0;
const page = (owner) =>
  new Ctx2UiSurfaceRuntime(
    owner,
    { host: 'page', kind: 'list', instanceId: `b9-page-${++serial}` },
    (nodes) => {
      nodes.control
        .addChild('invocation', undefined, null, 'ui-invocation')
        .populate({ params: {} });
    },
  );
function manager(owner, pageOwner, caps = { read: true, update: true, create: true }) {
  return new EjsUiSurfaceManager(
    owner,
    () => 'EN',
    undefined,
    () => {},
    undefined,
    () => 100,
    undefined,
    () => false,
    () => {},
    () => {},
    () => null,
    () => [],
    () => caps,
    { pageContext: () => ({ company: { platforms: [] } }), pageParent: () => pageOwner },
  );
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
const backdropCount = (doc) =>
  doc.body.children.filter((x) => String(x.className).includes('popup-backdrop')).length;

test('real native Entry Popup owns one physical child and releases DOM on close', () =>
  withFakeDOM(async ({ doc }) => {
    const owner = root(),
      parent = page(owner),
      host = manager(owner, parent);
    let handle;
    try {
      handle = host.openEntryViewer('sys-applications', parent.levelPath, UUID);
      const popup = host.entryCreators[0];
      assert.ok(popup);
      assert.strictEqual(popup.nativeSurface.level.getParent(), parent.level);
      assert.strictEqual(owner.context.getNode(popup.levelPath), popup.nativeSurface.level);
      assert.equal(handle.isOpen(), true);
      await tick();
      assert.equal(popup.currentLevel?.state.entry.loading, false);
      assert.equal(popup.currentLevel?.state.entry.mode, 'view');
      assert.equal(backdropCount(doc), 1);
      handle.close();
      assert.equal(handle.isOpen(), false);
      assert.equal(owner.context.getNode(parent.levelPath + '.level'), null);
      assert.equal(backdropCount(doc), 0);
    } finally {
      host.destroy();
      parent.dispose();
      owner.dispose();
    }
  }));

test('native Entry denies missing grant, spoofed parent, and occupied parent before DOM', () =>
  withFakeDOM(async ({ doc }) => {
    const owner = root(),
      other = root(),
      parent = page(owner),
      foreign = page(other);
    const host = manager(owner, parent, { read: true, update: false, create: false });
    try {
      // Collection read grants admit opening; the actual Record decides editability.
      const edit = host.openEntry('sys-applications', parent.levelPath, 'edit', UUID);
      edit.close();
      assert.throws(
        () => host.openEntryCreator('sys-applications', parent.levelPath, async () => true),
        /authorized/i,
      );
      const foreignManager = manager(owner, foreign, { read: true, update: false, create: false });
      try {
        assert.throws(
          () => foreignManager.openEntryViewer('sys-applications', foreign.levelPath, UUID),
          /parent|registered/i,
        );
      } finally {
        foreignManager.destroy();
      }
      const active = host.openEntryViewer('sys-applications', parent.levelPath, UUID);
      assert.throws(
        () => host.openEntryViewer('sys-applications', parent.levelPath, UUID),
        /child|already/i,
      );
      active.close();
      assert.equal(backdropCount(doc), 0);
    } finally {
      host.destroy();
      parent.dispose();
      foreign.dispose();
      owner.dispose();
      other.dispose();
    }
  }));

test('native physical Entry deletion unregisters Popup chrome without deleting replacement', () =>
  withFakeDOM(async ({ doc }) => {
    const owner = root(),
      parent = page(owner),
      host = manager(owner, parent);
    let first, second;
    try {
      first = host.openEntryViewer('sys-applications', parent.levelPath, UUID);
      host.entryCreators[0].nativeSurface.level.delete();
      assert.equal(first.isOpen(), false);
      await tick();
      assert.equal(host.entryCreators.length, 0);
      assert.equal(backdropCount(doc), 0);
      second = host.openEntryViewer('sys-applications', parent.levelPath, UUID);
      await tick();
      assert.equal(second.isOpen(), true);
      first.close();
      assert.equal(second.isOpen(), true);
    } finally {
      host.destroy();
      parent.dispose();
      owner.dispose();
    }
  }));

test('native Entry close releases physical owner even if UIView selector disposal throws', () =>
  withFakeDOM(async ({ doc }) => {
    const owner = root(),
      parent = page(owner),
      host = manager(owner, parent);
    try {
      const opened = host.openEntryViewer('sys-applications', parent.levelPath, UUID);
      const popup = host.entryCreators[0];
      const original = popup.viewSelector.dispose;
      popup.viewSelector.dispose = () => {
        original();
        throw Error('injected selector cleanup failure');
      };
      assert.throws(() => opened.close(), /selector cleanup failure/);
      assert.equal(owner.context.getNode(parent.levelPath + '.level'), null);
      assert.equal(backdropCount(doc), 0);
      assert.equal(host.entryCreators.length, 0);
    } finally {
      host.destroy();
      parent.dispose();
      owner.dispose();
    }
  }));

test('nested native Entry closes child before parent and keeps same root authority', () =>
  withFakeDOM(async ({ doc }) => {
    const owner = root(),
      parent = page(owner),
      host = manager(owner, parent);
    try {
      const outer = host.openEntryViewer('sys-applications', parent.levelPath, UUID);
      const first = host.entryCreators[0],
        child = host.openEntryViewer('sys-applications', first.levelPath, UUID);
      const nested = host.entryCreators[1];
      assert.strictEqual(nested.nativeSurface.level.getParent(), first.nativeSurface.level);
      assert.equal(backdropCount(doc), 2);
      outer.close();
      assert.equal(child.isOpen(), false);
      assert.equal(outer.isOpen(), false);
      assert.equal(host.entryCreators.length, 0);
      assert.equal(parent.hasChild(), false);
      assert.equal(backdropCount(doc), 0);
    } finally {
      host.destroy();
      parent.dispose();
      owner.dispose();
    }
  }));

test('native dirty close delegates the live Entry business state to the original coordinator', () =>
  withFakeDOM(async () => {
    const owner = root(),
      parent = page(owner),
      host = manager(owner, parent);
    try {
      const handle = host.openEntryViewer('sys-applications', parent.levelPath, UUID, {
        callerCollection: 'applications',
      });
      const popup = host.entryCreators[0];
      for (let i = 0; i < 100 && popup.currentLevel?.state.entry.loading; i++) await tick();
      assert.equal(popup.currentLevel.state.entry.mode, 'edit');
      assert.equal(popup.titleModel().subtitle, 'Edit related entry');
      await popup.nativeRuntime.setField('name', 'Bob');
      assert.equal(popup.currentLevel.state.entry.dirty, true);
      let observed = 0;
      host.entryClose.requestExit = (dirty, close, managerArg, presentation) => {
        observed++;
        assert.strictEqual(managerArg, host);
        assert.equal(dirty(), true);
        assert.ok(presentation);
        close();
      };
      host.requestEntryCreatorClose(popup, handle.close);
      assert.equal(observed, 1);
      assert.equal(handle.isOpen(), false);
    } finally {
      host.destroy();
      parent.dispose();
      owner.dispose();
    }
  }));

test('external native session retirement clears Entry and nested modal chrome', () =>
  withFakeDOM(async ({ doc }) => {
    const owner = root(),
      parent = page(owner),
      host = manager(owner, parent);
    try {
      const outer = host.openEntryViewer('sys-applications', parent.levelPath, UUID);
      const inner = host.openEntryViewer('sys-applications', host.entryCreators[0].levelPath, UUID);
      assert.equal(backdropCount(doc), 2);
      owner.dispose();
      await tick();
      assert.equal(outer.isOpen(), false);
      assert.equal(inner.isOpen(), false);
      assert.equal(host.entryCreators.length, 0);
      assert.equal(backdropCount(doc), 0);
    } finally {
      host.destroy();
      parent.dispose();
      owner.dispose();
    }
  }));

test('failed native Entry Popup chrome mount rolls back exact physical child and registry', () =>
  withFakeDOM(async ({ doc }) => {
    const { PopupTitle } = await import('../dist/components/surfaces/PopupTitle.js');
    const mount = PopupTitle.mount;
    const owner = root(),
      parent = page(owner),
      host = manager(owner, parent);
    try {
      PopupTitle.mount = () => {
        throw Error('injected Popup title failure');
      };
      assert.throws(
        () => host.openEntryViewer('sys-applications', parent.levelPath, UUID),
        /title failure/,
      );
      assert.equal(owner.context.getNode(parent.levelPath + '.level'), null);
      assert.equal(host.entryCreators.length, 0);
      assert.equal(backdropCount(doc), 0);
    } finally {
      PopupTitle.mount = mount;
      host.destroy();
      parent.dispose();
      owner.dispose();
    }
  }));

test('granted native Entry Creator prepares the original business draft under a physical popup', () =>
  withFakeDOM(async () => {
    const owner = root(),
      parent = page(owner),
      host = manager(owner, parent);
    try {
      const handle = host.openEntryCreator('sys-applications', parent.levelPath, async () => true);
      const popup = host.entryCreators[0];
      assert.equal(popup.currentLevel.state.entry.mode, 'create');
      assert.strictEqual(popup.nativeSurface.level.getParent(), parent.level);
      for (let i = 0; i < 100 && popup.currentLevel?.state.entry.loading; i++) await tick();
      assert.equal(popup.currentLevel?.state.entry.error, null);
      assert.equal(popup.currentLevel?.state.entry.permissions.create, true);
      handle.close();
      assert.equal(parent.hasChild(), false);
    } finally {
      host.destroy();
      parent.dispose();
      owner.dispose();
    }
  }));

for (const close of [false, true])
  test(`nested Create ${close ? 'Save and Close' : 'Save and Stay'} hands off the record without unwanted closure`, () =>
    withFakeDOM(async ({ doc }) => {
      const owner = root(),
        parent = page(owner),
        host = manager(owner, parent);
      let writes = 0;
      const selected = [];
      globalThis.fetch = async (path, init) => {
        const url = String(path);
        if (url.endsWith('/csrf'))
          return Response.json({ success: true, data: { csrfToken: 'test-csrf' } });
        if (url.includes('/resources/related/'))
          return Response.json({ success: true, data: { rows: [], total: 0, complete: true } });
        if (url.includes('/resources/entry-draft/'))
          return Response.json({
            success: true,
            data: {
              name: 'Draft',
              fullName: 'Draft Application',
              version: '0.0.1',
              enabled: true,
              __surfaceCapabilities: { create: true },
            },
          });
        if (url.includes('/resources/entry-save/')) {
          writes++;
          assert.equal(JSON.parse(init.body).recordId, null);
          return Response.json({
            success: true,
            data: {
              id: UUID,
              __recordRevision: 'created-revision',
              name: 'Ready',
              fullName: 'Draft Application',
              version: '0.0.1',
              enabled: true,
              __surfaceCapabilities: { read: true, update: true },
            },
          });
        }
        throw Error('Unexpected resource ' + url);
      };
      try {
        const handle = host.openEntryCreator(
          'sys-applications',
          parent.levelPath,
          async (record) => {
            selected.push(record.id);
            return true;
          },
        );
        const popup = host.entryCreators[0];
        for (let i = 0; i < 100 && popup.currentLevel.state.entry.loading; i++) await tick();
        await popup.nativeRuntime.setField('name', 'Ready');
        for (let i = 0; i < 80 && popup.currentLevel.state.entry.calcsPending; i++) await tick();
        assert.equal(popup.currentLevel.state.entry.saveReady, true);
        const scope = doc.body.children.find((el) =>
          String(el.className).includes('popup-backdrop'),
        ).children[0].entryHost;
        // A ready, rendered draft must be interactive without presentation delays.
        assert.equal(scope.getAttribute('aria-busy'), 'false');
        const target = new FakeElement(doc);
        target.dataset.surfaceAction = close ? 'save-close' : 'save';
        target.closest = (selector) => (selector === '[data-surface-action]' ? target : null);
        scope.append(target);
        scope.emit('click', { target });
        for (let i = 0; i < 100 && !selected.length; i++) await tick();
        await tick();
        assert.deepEqual(selected, [UUID]);
        assert.equal(writes, 1);
        assert.equal(handle.isOpen(), !close);
        assert.equal(parent.hasChild(), !close);
        if (!close) {
          assert.equal(popup.currentLevel.data.current.id, UUID);
          assert.equal(popup.currentLevel.state.entry.mode, 'edit');
          handle.close();
        }
        assert.equal(parent.hasChild(), false);
      } finally {
        host.destroy();
        parent.dispose();
        owner.dispose();
      }
    }));

async function withNativeListPopup(fn) {
  const open = ListPopupHost.prototype.open,
    dispose = ListPopupHost.prototype.dispose;
  ListPopupHost.prototype.open = function () {
    assert.ok(this.nativeParent?.isActive, 'native List parent missing');
    this._b9List = new Ctx2UiListRuntime(this.tree, this.entityKey, undefined, {
      host: 'popup',
      parent: this.nativeParent,
      invocation: { behavior: { selection: 'single' } },
    });
    this.mounted = { nativeSurface: this._b9List.surface };
  };
  ListPopupHost.prototype.dispose = function () {
    this._b9List?.dispose();
  };
  try {
    return await fn();
  } finally {
    ListPopupHost.prototype.open = open;
    ListPopupHost.prototype.dispose = dispose;
  }
}

test('registered native Entry can own a nested List selector, closed child-first', () =>
  withFakeDOM(() =>
    withNativeListPopup(() => {
      const owner = root(),
        parent = page(owner),
        host = manager(owner, parent);
      try {
        const entry = host.openEntryViewer('sys-applications', parent.levelPath, UUID);
        const popup = host.entryCreators[0];
        const list = host.openListSelector('sys-users', popup.levelPath, async () => true);
        const child = host.listSelectors[0];
        assert.strictEqual(child.nativeSurface.level.getParent(), popup.nativeSurface.level);
        assert.equal(list.isOpen(), true);
        entry.close();
        assert.equal(list.isOpen(), false);
        assert.equal(host.listSelectors.length, 0);
        assert.equal(owner.context.getNode(parent.levelPath + '.level'), null);
      } finally {
        host.destroy();
        parent.dispose();
        owner.dispose();
      }
    }),
  ));

test('throwing nested List disposer cannot strand native Entry parent', () =>
  withFakeDOM(() =>
    withNativeListPopup(() => {
      const owner = root(),
        parent = page(owner),
        host = manager(owner, parent);
      try {
        const entry = host.openEntryViewer('sys-applications', parent.levelPath, UUID);
        const popup = host.entryCreators[0];
        host.openListSelector('sys-users', popup.levelPath, async () => true);
        const child = host.listSelectors[0],
          real = child.dispose;
        child.dispose = function () {
          real.call(this);
          throw Error('injected child cleanup failure');
        };
        assert.throws(() => entry.close(), /child cleanup failure/);
        assert.equal(host.entryCreators.length, 0);
        assert.equal(host.listSelectors.length, 0);
        assert.equal(owner.context.getNode(parent.levelPath + '.level'), null);
      } finally {
        host.destroy();
        parent.dispose();
        owner.dispose();
      }
    }),
  ));

test('retired Popup A cannot close a new Popup B descendant at the same physical path', () =>
  withFakeDOM(async () => {
    const owner = root(),
      parent = page(owner),
      host = manager(owner, parent);
    try {
      const a = host.openEntryViewer('sys-applications', parent.levelPath, UUID);
      host.entryCreators[0].nativeSurface.level.delete();
      const b = host.openEntryViewer('sys-applications', parent.levelPath, UUID);
      const child = host.openEntryViewer(
        'sys-applications',
        host.entryCreators.at(-1).levelPath,
        UUID,
      );
      await tick();
      assert.equal(a.isOpen(), false);
      assert.equal(b.isOpen(), true);
      assert.equal(child.isOpen(), true, 'A pending retirement closed B nested Entry');
      assert.equal(host.entryCreators.length, 2);
    } finally {
      host.destroy();
      parent.dispose();
      owner.dispose();
    }
  }));

test('retired A cleans only its captured List, not replacement B selector at reused paths', () =>
  withFakeDOM(() =>
    withNativeListPopup(async () => {
      const owner = root(),
        parent = page(owner),
        host = manager(owner, parent);
      try {
        const a = host.openEntryViewer('sys-applications', parent.levelPath, UUID);
        const aList = host.openListSelector(
          'sys-users',
          host.entryCreators[0].levelPath,
          async () => true,
        );
        host.entryCreators[0].nativeSurface.level.delete();
        const b = host.openEntryViewer('sys-applications', parent.levelPath, UUID);
        const bList = host.openListSelector(
          'sys-users',
          host.entryCreators.at(-1).levelPath,
          async () => true,
        );
        await tick();
        assert.equal(a.isOpen(), false);
        assert.equal(aList.isOpen(), false);
        assert.equal(b.isOpen(), true);
        assert.equal(bList.isOpen(), true);
        assert.equal(host.listSelectors.length, 1);
        assert.equal(host.entryCreators.length, 1);
      } finally {
        host.destroy();
        parent.dispose();
        owner.dispose();
      }
    }),
  ));

test('stale close handle for retired A cannot close B descendants before cleanup microtask', () =>
  withFakeDOM(async () => {
    const owner = root(),
      parent = page(owner),
      host = manager(owner, parent);
    try {
      const a = host.openEntryViewer('sys-applications', parent.levelPath, UUID);
      host.entryCreators[0].nativeSurface.level.delete();
      const b = host.openEntryViewer('sys-applications', parent.levelPath, UUID);
      const child = host.openEntryViewer(
        'sys-applications',
        host.entryCreators.at(-1).levelPath,
        UUID,
      );
      a.close(); // stale owner callback can be invoked before its queued retirement cleanup
      assert.equal(b.isOpen(), true);
      assert.equal(child.isOpen(), true, 'stale A close traversed B descendants');
      await tick();
      assert.equal(child.isOpen(), true);
    } finally {
      host.destroy();
      parent.dispose();
      owner.dispose();
    }
  }));

test('ordinary popup close cannot dispose an unresolved descendant Save', () =>
  withFakeDOM(async () => {
    const owner = root(),
      parent = page(owner),
      host = manager(owner, parent);
    try {
      const outer = host.openEntryViewer('sys-applications', parent.levelPath, UUID);
      const outerPopup = host.entryCreators[0];
      const inner = host.openEntryViewer('sys-applications', outerPopup.levelPath, UUID);
      const innerPopup = host.entryCreators[1];
      for (let i = 0; i < 100 && innerPopup.currentLevel?.state.entry.loading; i++) await tick();
      const state = innerPopup.nativeSurface.nodes.state.getChild('entry');
      const action = state.getChild('saveRecoveryAction');
      if (action) action.setValue('recover');
      else state.addChild('saveRecoveryAction', 'recover');
      host.requestEntryCreatorClose(innerPopup, inner.close);
      host.requestEntryCreatorClose(outerPopup, outer.close);
      assert.equal(inner.isOpen(), true);
      assert.equal(outer.isOpen(), true);
      state.getChild('saveRecoveryAction').setValue(null);
      host.requestEntryCreatorClose(innerPopup, inner.close);
      assert.equal(inner.isOpen(), false);
      host.requestEntryCreatorClose(outerPopup, outer.close);
      assert.equal(outer.isOpen(), false);
    } finally {
      host.destroy();
      parent.dispose();
      owner.dispose();
    }
  }));

test('R4 semantic confirmation attaches to the exact nested Entry owner', () =>
  withFakeDOM(async () => {
    const owner = root(),
      parent = page(owner),
      host = manager(owner, parent);
    try {
      const handle = host.openEntry('sys-applications', parent.levelPath, 'edit', UUID);
      await tick();
      const entry = host.entryCreators[0].nativeSurface;
      const confirmation = host.open('message.alert', {
        params: {
          caption: 'Delete',
          text: 'Confirm deletion',
          buttons: [{ id: 'dismiss', label: 'Cancel' }],
        },
      });
      assert.strictEqual(owner.context.getNode(confirmation.levelPath).getParent(), entry.level);
      confirmation.close('button');
      assert.equal(entry.hasChild(), false);
      assert.equal(handle.isOpen(), true);
      handle.close();
    } finally {
      host.destroy();
      parent.dispose();
      owner.dispose();
    }
  }));

test('Entry popup honors invocation title and compact density', () =>
  withFakeDOM(async ({ doc }) => {
    const owner = root(),
      parent = page(owner),
      host = manager(owner, parent);
    try {
      const handle = host.openEntry('sys-applications', parent.levelPath, 'view', UUID, undefined, {
        presentation: { title: 'Caller title', entryDensity: 'compact' },
      });
      const popup = host.entryCreators[0];
      assert.equal(popup.titleModel().title, 'Caller title');
      const backdrop = doc.body.children.find((x) =>
        String(x.className).includes('popup-backdrop'),
      );
      assert.equal(backdrop.children[0].dataset.entryDensity, 'compact');
      await tick();
      handle.close();
    } finally {
      host.destroy();
      parent.dispose();
      owner.dispose();
    }
  }));

test('trigger geometry is consumed only by the exact calling page', () =>
  withFakeDOM(async ({ doc }) => {
    const owner = {},
      replacement = {};
    const tracker = observeUiPopupTrigger(doc, (path) => (path === 'ctx.ui.level' ? owner : null));
    const button = doc.createElement();
    const pageElement = doc.createElement();
    pageElement.setAttribute('data-ui-level-path', 'ctx.ui.level');
    button.closest = (selector) => (selector === '[data-ui-level-path]' ? pageElement : button);
    button.getBoundingClientRect = () => ({ left: 850, width: 30, bottom: 700, height: 20 });
    const dispatch = () => doc.listeners.get('click').forEach((fn) => fn({ target: button }));
    try {
      dispatch();
      assert.equal(tracker.take(replacement), null);
      assert.equal(tracker.take(owner), null);
      dispatch();
      assert.deepEqual(tracker.take(owner), { left: 850, width: 30, bottom: 700 });
      assert.equal(tracker.take(owner), null);
    } finally {
      tracker.dispose();
    }
    assert.equal(doc.listeners.get('click').length, 0);
  }));

test('trigger placement fits the available backdrop and releases its resize listener', () => {
  const listeners = new Map();
  const view = {
    getComputedStyle: () => ({
      paddingLeft: '16px',
      paddingRight: '16px',
      paddingTop: '16px',
      paddingBottom: '16px',
    }),
    addEventListener: (key, fn) => listeners.set(key, fn),
    removeEventListener: (key) => listeners.delete(key),
  };
  const dialog = {
    ownerDocument: { defaultView: view },
    parentElement: { getBoundingClientRect: () => ({ left: 0, right: 1000, top: 0, bottom: 800 }) },
    isConnected: true,
    style: { translate: '' },
    getBoundingClientRect() {
      const [x = 0, y = 0] = this.style.translate.split(' ').map((v) => parseFloat(v) || 0);
      return { left: 300 + x, top: 200 + y, width: 400, height: 400 };
    },
  };
  const stop = placeUiPopupAtTrigger(dialog, { left: 850, width: 30, bottom: 700 });
  assert.equal(dialog.style.translate, '284px 184px');
  listeners.get('resize')();
  assert.equal(dialog.style.translate, '284px 184px');
  stop();
  assert.equal(dialog.style.translate, '');
  assert.equal(listeners.size, 0);
});

test('Entry popup enforces invocation closure flags without restricting owner closure', () =>
  withFakeDOM(async ({ doc }) => {
    const owner = root(),
      parent = page(owner),
      host = manager(owner, parent);
    const findClose = (element) =>
      element.className === 'ejs-semantic-popup-x'
        ? element
        : element.children.map(findClose).find(Boolean);
    try {
      for (const [opening, expectedX, expectedBackdrop] of [
        [{}, true, false],
        [{ allowXClosure: false, allowBackdropClosure: false }, false, false],
        [{ allowXClosure: false, allowBackdropClosure: true }, false, true],
        [{ allowXClosure: true, allowBackdropClosure: true }, true, true],
      ]) {
        const handle = host.openEntry(
          'sys-applications',
          parent.levelPath,
          'view',
          UUID,
          undefined,
          opening,
        );
        await tick();
        const backdrop = doc.body.children.find((element) =>
          String(element.className).includes('popup-backdrop'),
        );
        const close = findClose(backdrop);
        assert.equal(close.hidden, !expectedX);
        // A click inside the dialog is never a backdrop dismissal.
        backdrop.emit('click', { target: backdrop.children[0] });
        assert.equal(handle.isOpen(), true);
        if (!expectedX) {
          close.emit('click', {});
          assert.equal(handle.isOpen(), true);
        }
        backdrop.emit('click', { target: backdrop });
        assert.equal(handle.isOpen(), !expectedBackdrop);
        if (handle.isOpen() && expectedX) {
          close.emit('click', {});
          assert.equal(handle.isOpen(), false);
        }
        if (handle.isOpen()) handle.close();
        assert.equal(handle.isOpen(), false);
        assert.equal(backdropCount(doc), 0);
      }
    } finally {
      host.destroy();
      parent.dispose();
      owner.dispose();
    }
  }));
