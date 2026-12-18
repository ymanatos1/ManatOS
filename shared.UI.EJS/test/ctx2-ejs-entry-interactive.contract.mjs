/** G2D2B8 — one original EJS Entry interactive Host, native physical owner. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectComponentTemplates } from './support/component-template-fixtures.mjs';
import { Ctx2UiRoot, Ctx2UiEntryPageRuntime } from '@manatos/shared-ui';
import { mountCtx2EntryPageHost } from '../dist/components/entry/EntryPageHost.js';
import { mountCompositionLanguage } from '../dist/runtime/composition-language.js';
import { entryFieldComponents } from '../dist/components/entry/fields/FieldComponents.js';
import { renderNativeComponent } from '../dist/components/native-template.js';
import {
  cancelPristineCollectionEditorOutside,
  entryCollectionEditorOwnsKey,
} from '../dist/components/entry/EntryCollectionEditor.js';

const UUID = '123e4567-e89b-42d3-a456-426614174000';
const rootDir = join(dirname(fileURLToPath(import.meta.url)), '../src/components');
const templates = collectComponentTemplates(rootDir);

class FakeElement {
  constructor(doc, attrs = {}) {
    this.ownerDocument = doc;
    this.dataset = { ...attrs };
    this.style = {};
    this.listeners = new Map();
    this.classList = {
      toggle() {},
      contains() {
        return false;
      },
    };
    this.isConnected = true;
    this._markup = '';
    this.fieldSlot = null;
    this.hidden = false;
  }
  get innerHTML() {
    return this._markup;
  }
  set innerHTML(html) {
    this._markup = html;
    this.fieldSlot = new FakeElement(this.ownerDocument, { entryTypedField: 'string' });
  }
  querySelector() {
    return null;
  }
  querySelectorAll(selector) {
    return selector === '[data-entry-typed-field]' && this.fieldSlot ? [this.fieldSlot] : [];
  }
  setAttribute() {}
  removeAttribute() {}
  focus() {}
  contains(node) {
    return node === this || node === this.fieldSlot || node?.parent === this;
  }
  closest() {
    return null;
  }
  matches() {
    return false;
  }
  getClientRects() {
    return [];
  }
  addEventListener(kind, fn) {
    const list = this.listeners.get(kind) ?? [];
    list.push(fn);
    this.listeners.set(kind, list);
  }
  removeEventListener(kind, fn) {
    this.listeners.set(
      kind,
      (this.listeners.get(kind) ?? []).filter((x) => x !== fn),
    );
  }
  emit(kind, event) {
    for (const cb of this.listeners.get(kind) ?? []) cb(event);
  }
  get listenerCount() {
    return [...this.listeners.values()].reduce((n, v) => n + v.length, 0);
  }
}
async function withFakeDOM(run) {
  const original = {
    document: globalThis.document,
    Element: globalThis.Element,
    Node: globalThis.Node,
    HTMLElement: globalThis.HTMLElement,
    HTMLButtonElement: globalThis.HTMLButtonElement,
  };
  const doc = {
    querySelector(selector) {
      const name = /^template\[data-uis-component-template="([A-Za-z][A-Za-z0-9]*)"\]$/.exec(
        selector,
      )?.[1];
      return name && templates.has(name) ? { innerHTML: templates.get(name) } : null;
    },
    listeners: new Map(),
    addEventListener(k, fn) {
      this.listeners.set(k, [...(this.listeners.get(k) ?? []), fn]);
    },
    removeEventListener(k, fn) {
      this.listeners.set(
        k,
        (this.listeners.get(k) ?? []).filter((x) => x !== fn),
      );
    },
    createElement() {
      return new FakeElement(this);
    },
    body: null,
    activeElement: null,
  };
  doc.body = new FakeElement(doc);
  const element = new FakeElement(doc);
  const scope = {
    querySelector(selector) {
      return selector === '[data-entry-page-host]' ? element : null;
    },
  };
  globalThis.document = doc;
  globalThis.Element = FakeElement;
  globalThis.Node = FakeElement;
  globalThis.HTMLElement = FakeElement;
  globalThis.HTMLButtonElement = FakeElement;
  const old = entryFieldComponents.get('string');
  let captures = [];
  class NativeFieldFixture {
    constructor(slot) {
      this.slot = slot;
      this.disposed = false;
    }
    mount() {}
    attachControl(fn) {
      this.fn = fn;
      captures.push(this);
    }
    dispose() {
      this.disposed = true;
    }
  }
  entryFieldComponents.set('string', NativeFieldFixture);
  try {
    return await run({
      doc,
      element,
      scope,
      get fields() {
        return captures;
      },
    });
  } finally {
    if (old) entryFieldComponents.set('string', old);
    else entryFieldComponents.delete('string');
    Object.assign(globalThis, original);
  }
}
async function createNative(root, options = {}) {
  const requests = [];
  const page = new Ctx2UiEntryPageRuntime(
    root,
    options.entityKey ?? 'sys-applications',
    undefined,
    {
      invocation: { purpose: options.mode ?? 'edit', recordId: UUID },
      host: options.host ?? 'page',
      parent: options.parent,
      permissions: { update: true },
      enableUIViewTransitions: options.views === true,
      resourcePort: {
        async request(req) {
          requests.push(req);
          if (req.kind === 'sysbo.entry')
            return options.entityKey === 'sys-licenses'
              ? {
                  id: UUID,
                  name: 'License',
                  principalId: null,
                  applicationId: null,
                  validFrom: '2026-01-01',
                  validUntil: '2027-01-01',
                  validityDuration: { years: 1, months: 0, days: 0 },
                  status: 'Active',
                  quantity: 1,
                  __surfaceCapabilities: { update: true },
                }
              : { id: UUID, name: 'Alice', enabled: true, __surfaceCapabilities: { update: true } };
          if (req.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          if (req.kind === 'sysbo.reference-choice' && options.entityKey === 'sys-licenses')
            return { id: req.candidateId, __referenceFieldAvailability: { principalId: true } };
          throw Error('unexpected ' + req.kind);
        },
      },
    },
  );
  for (let i = 0; i < 100 && page.level.state.entry.loading; i++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(page.level.state.entry.loading, false, String(page.level.state.entry.error));
  return { page, requests };
}
const setup = () =>
  new Ctx2UiRoot({ clientKind: 'ejs-interactive', clientVersion: '1', runtimeMode: 'test' });

test('native mount rejects foreign, spoofed record/entity/host and path before DOM publication', () =>
  withFakeDOM(async ({ element, scope }) => {
    const root = setup(),
      foreign = setup();
    let native;
    try {
      native = (await createNative(root)).page;
      const attempt = (owner, entity, id, opts) =>
        assert.throws(
          () => mountCtx2EntryPageHost(scope, owner, native, entity, id, 'EN', opts),
          /native|owner|physical|mismatch|retired/i,
        );
      attempt(foreign, 'sys-applications', UUID, { mode: 'edit' });
      attempt(root, 'sys-users', UUID, { mode: 'edit' });
      attempt(root, 'sys-applications', 'new', { mode: 'edit' });
      attempt(root, 'sys-applications', UUID, { host: 'popup', mode: 'edit' });
      attempt(root, 'sys-applications', UUID, { parentLevelPath: 'ctx.ui.level', mode: 'edit' });
      attempt(root, 'sys-applications', UUID, { mode: 'view' });
      assert.equal(element.innerHTML, '');
      assert.equal(element.listenerCount, 0);
      assert.equal(root.context.getNode(native.levelPath), native.surface.level);
    } finally {
      native?.dispose();
      root.dispose();
      foreign.dispose();
    }
  }));

test('R1 related Inspect uses physical CTX2 node, requires authorization and a live collection', () =>
  withFakeDOM(async ({ element, scope }) => {
    const root = setup();
    let page, host;
    const revealed = [];
    let allowed = true;
    try {
      page = (await createNative(root)).page;
      for (let i = 0; i < 50 && !page.level.data.relatedCollections?.licenses; i++)
        await new Promise((resolve) => setImmediate(resolve));
      assert.ok(page.level.data.relatedCollections?.licenses);
      host = mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
        mode: 'edit',
        inspectorAllowed: () => allowed,
        inspectCtx: (path) => revealed.push(path),
      });
      const inspect = (key) =>
        element.emit(
          'manatos:entry-child-intent',
          new CustomEvent('manatos:entry-child-intent', {
            detail: { kind: 'related-inspect', key },
          }),
        );
      inspect('licenses');
      const physical = `${page.levelPath}.data.relatedCollections`;
      assert.deepEqual(revealed, [physical]);
      assert.strictEqual(
        root.context.getNode(physical),
        page.surface.nodes.data.getChild('relatedCollections'),
      );
      assert.strictEqual(
        root.context.getNode(`${physical}.licenses`),
        page.surface.nodes.data.getChild('relatedCollections').getChild('licenses'),
      );
      assert.ok(root.context.getNode(`${physical}.licenses`));
      inspect('unknown');
      assert.deepEqual(revealed, [physical], 'nonexistent collection must not be revealed');
      allowed = false;
      inspect('licenses');
      assert.deepEqual(revealed, [physical], 'disabled debugger must not be revealed');
      host.destroy();
      inspect('licenses');
      assert.deepEqual(revealed, [physical], 'retired host must not handle events');
    } finally {
      host?.destroy();
      page?.dispose();
      root.dispose();
    }
  }));

test('native mount reuses original EJS Entry markup, Field listener, picture and tab callbacks', () =>
  withFakeDOM(async ({ element, scope, fields }) => {
    const root = setup();
    let page, host;
    try {
      page = (await createNative(root)).page;
      host = mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
        mode: 'edit',
      });
      assert.equal(host.levelPath, page.levelPath);
      assert.equal(host.getEntryMode(), 'edit');
      assert.match(element.innerHTML, /data-entry-layout="Entry"/);
      assert.equal(fields.length, 1);
      assert.equal(typeof fields[0].fn, 'function');
      assert.ok(element.listenerCount >= 10);
      const value = page.records.branch('current').getChild('name');
      const result = fields[0].fn('name', { type: 'control-input', control: 'text', value: 'Bob' });
      assert.equal(typeof result.handled, 'boolean');
      for (let i = 0; i < 10 && value.getValue() !== 'Bob'; i++)
        await new Promise((resolve) => setImmediate(resolve));
      assert.equal(value.getValue(), 'Bob');
      assert.equal(host.getSelectedUIView(), page.level.state.entry.uiViewKey);
      host.updateLanguage('EL');
      assert.equal(host.getEntryMode(), 'edit');
      assert.equal(fields[0].disposed, false);
    } finally {
      host?.destroy();
      page?.dispose();
      root.dispose();
    }
  }));

test('P8 composition retains only the latest language selection', () =>
  withFakeDOM(async ({ element, scope }) => {
    const root = setup();
    let page, host;
    let paints = 0;
    try {
      page = (await createNative(root)).page;
      host = mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
        mode: 'edit',
        onUIViewStateChanged: () => paints++,
      });
      const start = () => element.emit('compositionstart', { target: element.fieldSlot });
      const end = () => element.emit('compositionend', {});
      const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
      const before = paints;
      start();
      host.updateLanguage('EL');
      host.updateLanguage('EN');
      end();
      await settle();
      assert.equal(paints, before, 'a reverted selection must not repaint');
      start();
      host.updateLanguage('EL');
      end();
      host.updateLanguage('EN');
      await settle();
      assert.equal(paints, before, 'a newer selection supersedes the queued composition update');
      start();
      host.updateLanguage('EL');
      end();
      await settle();
      assert.equal(paints, before + 1, 'the latest committed language repaints once');
    } finally {
      host?.destroy();
      page?.dispose();
      root.dispose();
    }
  }));

test('EJS collection adapter routes outside clicks to the actual Cancel control, not parent close', () =>
  withFakeDOM(async ({ element, doc }) => {
    const draft = new FakeElement(doc, { collectionDraftModified: 'false' });
    const outside = new FakeElement(doc);
    const inside = new FakeElement(doc);
    let cancelled = 0;
    draft.getClientRects = () => [{}];
    draft.querySelector = (selector) =>
      selector === '[data-collection-cancel]' ? { click: () => cancelled++ } : null;
    element.querySelector = (selector) =>
      selector === '[data-collection-draft]:not([hidden])' ? draft : null;
    inside.closest = (selector) =>
      selector === '.manatos-collection-draft:not([hidden])' ? draft : null;
    const pointer = (target, path) => ({ target, button: 0, composedPath: () => path });
    cancelPristineCollectionEditorOutside(element, pointer(inside, [inside, draft]));
    assert.equal(cancelled, 0);
    cancelPristineCollectionEditorOutside(element, pointer(outside, [outside]));
    assert.equal(cancelled, 1);
    draft.dataset.collectionDraftModified = 'true';
    cancelPristineCollectionEditorOutside(element, pointer(outside, [outside]));
    assert.equal(cancelled, 1);
    assert.equal(entryCollectionEditorOwnsKey(element, { key: 'Escape', target: inside }), true);
    assert.equal(entryCollectionEditorOwnsKey(element, { key: 'Escape', target: outside }), false);
  }));

test('physical native owner deletion tears down EJS listeners and Field instances once', () =>
  withFakeDOM(async ({ element, scope, fields, doc }) => {
    const root = setup();
    let page, host;
    try {
      page = (await createNative(root)).page;
      host = mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
        mode: 'edit',
      });
      assert.ok(element.listenerCount > 0);
      assert.equal(doc.listeners.get('pointerdown')?.length, 1);
      const count = fields.length;
      page.surface.level.delete();
      assert.equal(element.listenerCount, 0, 'retired owner retained live Host listeners');
      assert.equal(doc.listeners.get('keydown')?.length ?? 0, 0);
      assert.equal(doc.listeners.get('pointerdown')?.length ?? 0, 0);
      assert.equal(fields.filter((x) => x.disposed).length, count);
      assert.equal(element.dataset.uiLevelPath, undefined);
      assert.equal(
        element.innerHTML,
        '',
        'external owner retirement left sensitive Entry markup visible',
      );
      host.destroy();
      assert.equal(element.listenerCount, 0);
    } finally {
      host?.destroy();
      page?.dispose();
      root.dispose();
    }
  }));

test('native UIView transition ACK originates from successful Host physical rendering', () =>
  withFakeDOM(async ({ element, scope }) => {
    const root = setup();
    let page, host;
    try {
      page = (await createNative(root, { views: true, mode: 'view' })).page;
      host = mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
        mode: 'view',
      });
      const before = host.getSelectedUIView();
      const alt = host.getUIViewOptions('EN').find((x) => x.key !== before);
      assert.ok(alt, 'metadata fixture has no alternative UIView');
      await host.selectUIView(alt.key);
      assert.equal(host.getSelectedUIView(), alt.key);
      assert.equal(page.pendingUIViewTransition(), null);
      assert.match(element.innerHTML, /data-entry-layout="Entry"/);
    } finally {
      host?.destroy();
      page?.dispose();
      root.dispose();
    }
  }));

test('native Host close requests retain the manager-owned dirty policy; callbacks stop after disposal', () =>
  withFakeDOM(async ({ element, scope }) => {
    const root = setup();
    let page,
      host,
      requests = 0;
    try {
      page = (await createNative(root)).page;
      host = mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
        mode: 'edit',
        onCancel: () => requests++,
      });
      await page.setField('name', 'changed');
      assert.equal(page.level.state.entry.dirty, true);
      const target = new FakeElement(element.ownerDocument, { surfaceAction: 'cancel' });
      target.parent = element;
      target.closest = (selector) => (selector.includes('data-surface-action') ? target : null);
      element.emit('click', { target });
      assert.equal(requests, 1, 'Host must delegate dirty close to original manager callback');
      assert.ok(root.context.getNode(page.levelPath), 'Host must not directly close dirty Entry');
      host.destroy();
      element.emit('click', { target });
      assert.equal(requests, 1);
    } finally {
      host?.destroy();
      page?.dispose();
      root.dispose();
    }
  }));

test('native Host rejects a queued reference browse-check success after owner retirement', () =>
  withFakeDOM(async ({ element, scope }) => {
    const root = setup();
    let page, host, respond, verified;
    try {
      page = (await createNative(root)).page;
      host = mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
        mode: 'edit',
      });
      page.hasBrowsableRelatedEntries = () =>
        new Promise((resolve) => {
          respond = resolve;
        });
      element.emit(
        'manatos:reference-browse-check',
        new CustomEvent('manatos:reference-browse-check', {
          detail: {
            field: 'name',
            entityKey: 'sys-users',
            resolve: (result) => {
              verified = result;
            },
          },
        }),
      );
      assert.equal(typeof respond, 'function');
      page.surface.level.delete();
      respond(true);
      for (let i = 0; i < 4; i++) await Promise.resolve();
      assert.equal(verified, false);
    } finally {
      host?.destroy();
      page?.dispose();
      root.dispose();
    }
  }));

test('native Host can mount an actual nested physical Popup Entry without path fallback', () =>
  withFakeDOM(async ({ scope }) => {
    const { Ctx2UiSurfaceRuntime } = await import('@manatos/shared-ui');
    const root = setup();
    let parent, page, host;
    try {
      parent = new Ctx2UiSurfaceRuntime(
        root,
        { host: 'page', kind: 'list', instanceId: 'entry-parent' },
        (nodes) => {
          nodes.control
            .addChild('invocation', undefined, null, 'ui-invocation')
            .populate({ params: {} });
        },
      );
      page = (await createNative(root, { parent, host: 'popup', mode: 'view' })).page;
      host = mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
        host: 'popup',
        parentLevelPath: parent.levelPath,
        mode: 'view',
      });
      assert.equal(host.levelPath, parent.levelPath + '.level');
      assert.strictEqual(page.surface.level.getParent(), parent.level);
      assert.equal(parent.hasChild(), true);
    } finally {
      host?.destroy();
      page?.dispose();
      parent?.dispose();
      root.dispose();
    }
  }));

test('native Host reports physical UIView rendering failure through existing rollback coordinator', () =>
  withFakeDOM(async ({ element, scope, doc }) => {
    const root = setup();
    let page, host;
    try {
      page = (await createNative(root, { views: true, mode: 'view' })).page;
      host = mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
        mode: 'view',
      });
      const prior = host.getSelectedUIView();
      const alt = host.getUIViewOptions('EN').find((x) => x.key !== prior);
      assert.ok(alt);
      const originalLookup = doc.querySelector;
      let once = false;
      doc.querySelector = function (selector) {
        if (!once && selector.includes('EntryPanel')) {
          once = true;
          throw Error('injected renderer failure');
        }
        return originalLookup.call(this, selector);
      };
      try {
        await host.selectUIView(alt.key);
      } catch (error) {
        assert.match(String(error), /render|injected|recovery/i);
      }
      assert.equal(once, true, 'fixture never reached EJS renderer');
      assert.equal(page.pendingUIViewTransition(), null);
      assert.equal(
        host.getSelectedUIView(),
        prior,
        'failed DOM view must not ACK the requested view',
      );
      assert.equal(host.hasFailedUIViewRecovery(), false);
      assert.match(element.innerHTML, /data-entry-layout="Entry"/);
    } finally {
      host?.destroy();
      page?.dispose();
      root.dispose();
    }
  }));

test('reentrant native retirement during Entry caption callback cannot publish stale Host', () =>
  withFakeDOM(async ({ element, scope, fields, doc }) => {
    const root = setup();
    let page;
    try {
      page = (await createNative(root)).page;
      assert.throws(
        () =>
          mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
            mode: 'edit',
            onCaptionChanged: () => page.surface.level.delete(),
          }),
        /retired/i,
      );
      assert.equal(root.context.getNode(page.levelPath), null);
      assert.equal(element.listenerCount, 0);
      assert.equal(doc.listeners.get('keydown')?.length ?? 0, 0);
      assert.equal(
        fields.every((x) => x.disposed),
        true,
      );
      assert.equal(element.dataset.uiLevelPath, undefined);
    } finally {
      page?.dispose();
      root.dispose();
    }
  }));

test('native initial template failure releases only incomplete EJS resources; caller retains original CTX2 owner', () =>
  withFakeDOM(async ({ element, scope, doc }) => {
    const root = setup();
    let page, host;
    try {
      page = (await createNative(root)).page;
      const original = doc.querySelector;
      doc.querySelector = () => {
        throw Error('injected template failure');
      };
      assert.throws(
        () =>
          mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
            mode: 'edit',
          }),
        /injected template failure/,
      );
      assert.equal(element.listenerCount, 0);
      assert.equal(element.dataset.uiLevelPath, undefined);
      assert.strictEqual(root.context.getNode(page.levelPath), page.surface.level);
      doc.querySelector = original;
      host = mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
        mode: 'edit',
      });
      assert.equal(host.levelPath, page.levelPath);
    } finally {
      host?.destroy();
      page?.dispose();
      root.dispose();
    }
  }));

test('native same-path replacement does not inherit retired Host callbacks', () =>
  withFakeDOM(async ({ element, scope, fields }) => {
    const root = setup();
    let old, young, oldHost, newHost;
    try {
      old = (await createNative(root)).page;
      oldHost = mountCtx2EntryPageHost(scope, root, old, 'sys-applications', UUID, 'EN', {
        mode: 'edit',
      });
      const oldField = fields.at(-1);
      const oldDispatch = oldField.fn;
      const first = old.surface.level;
      first.delete();
      assert.equal(oldField.disposed, true);
      young = (await createNative(root)).page;
      newHost = mountCtx2EntryPageHost(scope, root, young, 'sys-applications', UUID, 'EN', {
        mode: 'edit',
      });
      assert.notStrictEqual(young.surface.level, first);
      assert.strictEqual(root.context.getNode(young.levelPath), young.surface.level);
      const before = young.records.branch('current').getChild('name').getValue();
      const stale = oldDispatch('name', { type: 'control-input', control: 'text', value: 'STALE' });
      assert.equal(stale.handled, false);
      oldHost.destroy();
      assert.strictEqual(root.context.getNode(young.levelPath), young.surface.level);
      assert.equal(young.records.branch('current').getChild('name').getValue(), before);
      assert.ok(element.listenerCount > 0);
    } finally {
      newHost?.destroy();
      oldHost?.destroy();
      old?.dispose();
      young?.dispose();
      root.dispose();
    }
  }));

test('old EJS Entry mount is not a modern production API; native Entry business remains authoritative', async () => {
  const host = await import('../dist/components/entry/EntryPageHost.js');
  assert.equal(host.mountEntryPageHost, undefined);
  assert.equal(typeof host.mountCtx2EntryPageHost, 'function');
  const source = readFileSync(
    new URL('../src/components/entry/EntryPageHost.ts', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(source, /new UiEntryPageRuntime\s*\(/);
  assert.doesNotMatch(source, /\bContextTreeRuntime\b/);
});

test('native retirement during early shell initialization leaves no stale DOM owner marker', () =>
  withFakeDOM(async ({ element, scope }) => {
    const root = setup();
    let page;
    try {
      page = (await createNative(root)).page;
      const toggle = element.classList.toggle;
      let retired = false;
      element.classList.toggle = (...args) => {
        if (!retired) {
          retired = true;
          page.surface.level.delete();
        }
        return toggle(...args);
      };
      assert.throws(
        () =>
          mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
            mode: 'edit',
          }),
        /retired|owner|active|missing/i,
      );
      assert.equal(retired, true);
      assert.equal(element.dataset.uiLevelPath, undefined);
      assert.equal(element.listenerCount, 0);
      assert.equal(root.context.getNode(page.levelPath), null);
    } finally {
      page?.dispose();
      root.dispose();
    }
  }));

test('a throwing Field disposer cannot retain native Entry DOM after physical retirement', () =>
  withFakeDOM(async ({ element, scope, fields, doc }) => {
    const root = setup();
    let page, host;
    try {
      page = (await createNative(root)).page;
      host = mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
        mode: 'edit',
      });
      fields.at(-1).dispose = () => {
        throw Error('injected Field dispose');
      };
      page.surface.level.delete(); // Ctx2 deletion isolates consumer callback failures.
      assert.equal(root.context.getNode(page.levelPath), null);
      assert.equal(element.innerHTML, '');
      assert.equal(element.dataset.uiLevelPath, undefined);
      assert.equal(element.listenerCount, 0);
      assert.equal(doc.listeners.get('keydown')?.length ?? 0, 0);
    } finally {
      host?.destroy();
      page?.dispose();
      root.dispose();
    }
  }));

test('partial typed Field mount failure releases EJS setup without retiring original native owner', () =>
  withFakeDOM(async ({ element, scope }) => {
    const root = setup();
    let page, host;
    const original = entryFieldComponents.get('string');
    let initializationClass = false;
    const priorToggle = element.classList.toggle;
    element.classList.toggle = (name, enabled) => {
      if (name === 'manatos-entry-initializing') initializationClass = enabled;
      return priorToggle(name, enabled);
    };
    try {
      page = (await createNative(root)).page;
      class FailingField {
        constructor(slot) {
          this.slot = slot;
        }
        mount() {
          throw Error('injected Field mount');
        }
        dispose() {}
        attachControl() {}
      }
      entryFieldComponents.set('string', FailingField);
      assert.throws(
        () =>
          mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
            mode: 'edit',
          }),
        /injected Field mount/,
      );
      assert.equal(element.dataset.uiLevelPath, undefined);
      assert.equal(element.listenerCount, 0);
      assert.equal(initializationClass, false, 'failed EJS mount must not leave panels hidden');
      assert.equal(element.innerHTML, '', 'failed EJS mount must release partial markup');
      assert.strictEqual(root.context.getNode(page.levelPath), page.surface.level);
      entryFieldComponents.set('string', original);
      host = mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
        mode: 'edit',
      });
      assert.equal(host.levelPath, page.levelPath);
    } finally {
      if (original) entryFieldComponents.set('string', original);
      host?.destroy();
      page?.dispose();
      root.dispose();
    }
  }));

test('full CTX2 root retirement retires the exact mounted Entry Host and clears its markup', () =>
  withFakeDOM(async ({ element, scope, fields, doc }) => {
    const root = setup();
    let page, host;
    try {
      page = (await createNative(root)).page;
      host = mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
        mode: 'edit',
      });
      assert.ok(element.innerHTML.length > 0);
      root.dispose();
      assert.equal(element.innerHTML, '');
      assert.equal(element.listenerCount, 0);
      assert.equal(doc.listeners.get('keydown')?.length ?? 0, 0);
      assert.equal(
        fields.every((x) => x.disposed),
        true,
      );
      host.destroy();
      assert.equal(element.dataset.uiLevelPath, undefined);
    } finally {
      host?.destroy();
      page?.dispose();
      root.dispose();
    }
  }));

test('existing EJS reference browse/create callbacks delegate to native server-verified selection', () =>
  withFakeDOM(async ({ element, scope }) => {
    const root = setup();
    let page, host, browse, creator;
    const CANDIDATE = '123e4567-e89b-42d3-a456-426614174001';
    try {
      const mounted = await createNative(root, { entityKey: 'sys-licenses' });
      page = mounted.page;
      host = mountCtx2EntryPageHost(scope, root, page, 'sys-licenses', UUID, 'EN', {
        mode: 'edit',
        canReadEntity: () => true,
        canCreateEntity: () => true,
        openReferenceList: (entity, parent, select, invocation) => {
          browse = { entity, parent, select, invocation };
        },
        openReferenceCreator: (entity, parent, accept) => {
          creator = { entity, parent, accept };
        },
      });
      element.emit(
        'manatos:reference-browse',
        new CustomEvent('manatos:reference-browse', {
          detail: { field: 'principalId' },
        }),
      );
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(browse?.entity, 'sys-principals');
      assert.equal(browse.invocation.purpose, 'select');
      assert.deepEqual(browse.invocation.initialSelection, []);
      assert.equal(browse.parent, page.levelPath);
      assert.equal(await browse.select([], () => true), false);
      assert.equal(await browse.select([CANDIDATE, UUID], () => true), false);
      assert.equal(await browse.select([CANDIDATE], () => true), true);
      assert.equal(page.level.data.current.principalId, CANDIDATE);
      assert.equal(mounted.requests.filter((x) => x.kind === 'sysbo.reference-choice').length, 1);
      element.emit(
        'manatos:reference-create',
        new CustomEvent('manatos:reference-create', {
          detail: { field: 'principalId' },
        }),
      );
      assert.equal(creator?.entity, 'sys-principals');
      assert.equal(await creator.accept({ id: CANDIDATE }), true);
      assert.equal(mounted.requests.filter((x) => x.kind === 'sysbo.reference-choice').length, 2);
    } finally {
      host?.destroy();
      page?.dispose();
      root.dispose();
    }
  }));

test('native EntryAction HTML attribute slots remain valid after HTML parser case normalization', () => {
  // An HTMLTemplateElement lowercases bare attribute-name placeholders.
  // This is the same normalization that caused disabled Entry actions to stay enabled.
  const markup = templates.get('EntryAction').replaceAll('__UIS_Disabled__', '__uis_disabled__');
  const previousDocument = globalThis.document;
  globalThis.document = {
    querySelector() {
      return { innerHTML: markup };
    },
  };
  try {
    const data = {
      Id: 'changePassword',
      Span: 12,
      Action: 'changePassword',
      Flow: 'auth.changePassword',
      Label: 'Change Password',
      Tone: 'primary',
      Emphasis: 'outline-',
    };
    const children = { Icon: '' };
    const disabled = renderNativeComponent(
      'EntryAction',
      { ...data, Disabled: 'disabled' },
      children,
    );
    const enabled = renderNativeComponent('EntryAction', { ...data, Disabled: '' }, children);
    assert.match(disabled, /\sdisabled\s/);
    assert.doesNotMatch(enabled, /\sdisabled\s/);
    assert.match(disabled, /data-entry-auth-flow="auth\.changePassword"/);
    assert.match(disabled, /class="btn btn-outline-primary btn-sm"/);
    assert.match(disabled, />\s*Change Password\s*<\/button>/);
    const withIcon = renderNativeComponent(
      'EntryAction',
      { ...data, Disabled: '' },
      {
        Icon: '<i class="bi bi-pencil-square me-1" aria-hidden="true"></i>',
      },
    );
    assert.match(
      withIcon,
      /<i class="bi bi-pencil-square me-1" aria-hidden="true"><\/i>Change Password/,
    );
    assert.throws(
      () => renderNativeComponent('EntryAction', { ...data, Disabled: '', disabled: '' }, children),
      /Ambiguous EntryAction data slot/,
    );
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test('EJS Entry loading cover follows readiness without timer or browser-frame waits', (t) => {
  // Freeze presentation time: neither a minimum-visible timer nor a browser
  // frame may be required to complete the loading transition.
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  return withFakeDOM(async ({ element, scope, doc }) => {
    const root = setup();
    let requestedFrames = 0;
    doc.visibilityState = 'visible';
    doc.defaultView = {
      requestAnimationFrame() {
        return ++requestedFrames;
      },
      cancelAnimationFrame() {},
    };
    const classes = new Set();
    const attributes = new Map();
    element.classList.toggle = (name, enabled) =>
      enabled ? classes.add(name) : classes.delete(name);
    element.classList.contains = (name) => classes.has(name);
    element.setAttribute = (name, value) => attributes.set(name, value);
    const assertCover = (expected) => {
      assert.equal(classes.has('manatos-entry-initializing'), expected);
      assert.equal(attributes.get('aria-busy'), String(expected));
      assert.equal(requestedFrames, 0);
    };
    try {
      // Cold opening, repeat opening, then failed opening on the same owner.
      for (const fail of [false, false, true]) {
        let release, reject;
        const pending = new Promise((resolve, rejectRequest) => {
          release = resolve;
          reject = rejectRequest;
        });
        let page, host;
        try {
          page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
            invocation: { purpose: 'edit', recordId: UUID },
            permissions: { update: true },
            resourcePort: {
              async request(req) {
                if (req.kind === 'sysbo.entry') return pending;
                if (req.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
                throw Error('unexpected ' + req.kind);
              },
            },
          });
          host = mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
            mode: 'edit',
          });
          assertCover(true);
          if (fail) reject(new Error('Entry unavailable'));
          else
            release({
              id: UUID,
              name: 'Alice',
              enabled: true,
              __surfaceCapabilities: { update: true },
            });
          for (let i = 0; i < 100 && page.level.state.entry.loading; i++)
            await new Promise((resolve) => setImmediate(resolve));
          assert.equal(page.level.state.entry.loading, false);
          assert.equal(!!page.level.state.entry.error, fail);
          assertCover(false);
          assert.equal(classes.has('manatos-entry-initialization-failed'), fail);
        } finally {
          release?.({});
          host?.destroy();
          page?.dispose();
        }
      }
      // A host mounted after the resource is ready also starts uncovered.
      const { page } = await createNative(root);
      let host;
      try {
        host = mountCtx2EntryPageHost(scope, root, page, 'sys-applications', UUID, 'EN', {
          mode: 'edit',
        });
        assertCover(false);
      } finally {
        host?.destroy();
        page.dispose();
      }
    } finally {
      root.dispose();
    }
  });
});

test('P9 shared composition owner retains the latest locale across restart and retirement', () =>
  withFakeDOM(async ({ element }) => {
    let owned = true;
    let language = 'EN';
    const applied = [];
    const policy = mountCompositionLanguage(
      element,
      () => owned,
      () => language,
      (next) => {
        language = next;
        applied.push(next);
      },
    );
    const start = () => element.emit('compositionstart', { target: element });
    const end = () => element.emit('compositionend', {});
    const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
    try {
      start();
      policy.request('EL');
      policy.request('EN');
      end();
      await settle();
      assert.deepEqual(applied, ['EN'], 'same-locale host refresh survives; stale locale does not');
      start();
      policy.request('EL');
      end();
      start();
      await settle();
      assert.deepEqual(applied, ['EN']);
      end();
      await settle();
      assert.deepEqual(applied, ['EN', 'EL']);
      start();
      policy.request('EN');
      end();
      policy.request('EL');
      await settle();
      assert.deepEqual(applied, ['EN', 'EL', 'EL']);
      start();
      policy.request('EN');
      end();
      owned = false;
      await settle();
      assert.deepEqual(applied, ['EN', 'EL', 'EL']);
    } finally {
      policy.dispose();
    }
    assert.equal(element.listenerCount, 0);
  }));

test('P12 retained hidden modal does not own Escape or focus until its native presentation is available', async () => {
  const { acquireEjsModal } = await import('../dist/runtime/modal-host.js');
  const previous = globalThis.HTMLElement;
  globalThis.HTMLElement = class {};
  let visible = true;
  const boundary = {
    isConnected: true,
    closest: () => null,
    getClientRects: () => (visible ? [{}] : []),
  };
  const document = {
    body: { style: { overflow: '' } },
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
  };
  const lease = acquireEjsModal(
    document,
    () => boundary,
    () => false,
  );
  try {
    assert.equal(lease.isTopmost(), true);
    visible = false;
    assert.equal(lease.isTopmost(), false);
    visible = true;
    assert.equal(lease.isTopmost(), true);
  } finally {
    lease.release();
    globalThis.HTMLElement = previous;
  }
  assert.equal(document.body.style.overflow, '');
});
