import { UiEntryPageRuntime } from '@manatos/shared-ui/legacy-oracle';
/** G2B2C: original EJS Save action dispatches native CTX2 Entry modes only.
 * This does NOT establish complete Entry Save/persistence acceptance. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectComponentTemplates } from './support/component-template-fixtures.mjs';
import {
  Ctx2UiRoot,
  Ctx2UiEntryPageRuntime,
  entryPageDirtyClosePresentation,
  UiSurfaceResourceFailure,
} from '@manatos/shared-ui';
import { ContextTreeRuntime } from '@manatos/shared';
import {
  mountCtx2EntryPageHost,
  updateEntryOpeningActions,
} from '../dist/components/entry/EntryPageHost.js';
import { entryFieldComponents } from '../dist/components/entry/fields/FieldComponents.js';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const templates = collectComponentTemplates(
  join(dirname(fileURLToPath(import.meta.url)), '../src/components'),
);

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
    this.disabled = false;
  }
  get innerHTML() {
    return this._markup;
  }
  set innerHTML(markup) {
    this._markup = markup;
    this.fieldSlot = new FakeElement(this.ownerDocument, { entryTypedField: 'string' });
  }
  querySelector() {
    return null;
  }
  querySelectorAll(selector) {
    return selector === '[data-entry-typed-field]' && this.fieldSlot ? [this.fieldSlot] : [];
  }
  setAttribute(name, value) {
    if (name === 'data-entry-record-id') this.dataset.entryRecordId = value;
  }
  removeAttribute() {}
  append() {}
  prepend() {}
  remove() {}
  focus() {}
  getClientRects() {
    return [];
  }
  contains(node) {
    return node === this || node === this.fieldSlot || node?.parent === this;
  }
  closest() {
    return null;
  }
  matches() {
    return false;
  }
  addEventListener(kind, fn) {
    this.listeners.set(kind, [...(this.listeners.get(kind) ?? []), fn]);
  }
  removeEventListener(kind, fn) {
    this.listeners.set(
      kind,
      (this.listeners.get(kind) ?? []).filter((x) => x !== fn),
    );
  }
  emit(kind, event) {
    for (const fn of this.listeners.get(kind) ?? []) fn(event);
  }
}
async function withFakeDOM(run) {
  const globals = {
    document: globalThis.document,
    Element: globalThis.Element,
    Node: globalThis.Node,
    HTMLElement: globalThis.HTMLElement,
    HTMLButtonElement: globalThis.HTMLButtonElement,
  };
  const doc = {
    querySelector(selector) {
      const match = /^template\[data-uis-component-template="([A-Za-z][A-Za-z0-9]*)"\]$/.exec(
        selector,
      );
      return match && templates.has(match[1]) ? { innerHTML: templates.get(match[1]) } : null;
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
  Object.assign(globalThis, {
    document: doc,
    Element: FakeElement,
    Node: FakeElement,
    HTMLElement: FakeElement,
    HTMLButtonElement: FakeElement,
  });
  const original = entryFieldComponents.get('string');
  class StubField {
    mount() {}
    attachControl() {}
    dispose() {}
  }
  entryFieldComponents.set('string', StubField);
  const saveClick = (action = 'save') => {
    const recovery = action === 'resume';
    const target = new FakeElement(
      doc,
      recovery ? { saveRecoveryAction: action } : { surfaceAction: action },
    );
    target.parent = element;
    target.closest = (selector) =>
      selector === (recovery ? '[data-save-recovery-action]' : '[data-surface-action]')
        ? target
        : null;
    element.emit('click', { target });
  };
  try {
    return await run({ element, scope, saveClick });
  } finally {
    if (original) entryFieldComponents.set('string', original);
    else entryFieldComponents.delete('string');
    Object.assign(globalThis, globals);
  }
}
const root = () =>
  new Ctx2UiRoot({ clientKind: 'g2b2c-save', clientVersion: '1', runtimeMode: 'test' });
const phone = (number = '6944386714', update = true) => ({
  id: ID,
  __recordRevision: 'loaded-revision',
  name: 'Phone',
  enabled: true,
  countryCode: '+30',
  number,
  fullNumber: '+30' + number,
  __surfaceCapabilities: { update },
});
function updatePort(options = {}) {
  const requests = [];
  return {
    requests,
    async request(q) {
      requests.push(q);
      if (q.kind === 'sysbo.entry') return phone('6944386714', options.granted !== false);
      if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
      if (q.kind === 'sysbo.entry-save')
        return options.save ? options.save(q) : phone(q.payload.record.number);
      throw Error('Unexpected ' + q.kind);
    },
  };
}
async function loaded(page) {
  for (let i = 0; i < 100 && page.level.state.entry.loading; i++) await tick();
  assert.equal(page.level.state.entry.loading, false, String(page.level.state.entry.error));
  for (let i = 0; i < 80 && page.level.state.entry.calcsPending; i++) await tick();
}
const updates = (p) => p.requests.filter((x) => x.kind === 'sysbo.entry-save');
async function openPhone(r, p, mode = 'edit') {
  const page = new Ctx2UiEntryPageRuntime(r, 'sys-telephone-numbers', undefined, {
    host: 'popup',
    invocation: { purpose: mode, recordId: ID, presentation: { view: 'compact' } },
    enableUpdate: true,
    resourcePort: p,
  });
  await loaded(page);
  return page;
}

test('Edit Save click uses native physical CTX2 Entry Save, not Create or onCreated', () =>
  withFakeDOM(async ({ scope, saveClick }) => {
    const r = root(),
      api = updatePort();
    let page,
      host,
      created = 0;
    try {
      page = await openPhone(r, api);
      host = mountCtx2EntryPageHost(scope, r, page, 'sys-telephone-numbers', ID, 'EN', {
        host: 'popup',
        mode: 'edit',
        onCreated: () => created++,
      });
      const physical = page.records.field('current', 'number');
      await page.setField('number', '6999999999');
      await tick();
      assert.equal(page.level.state.entry.saveReady, true);
      saveClick();
      for (let i = 0; i < 40 && !updates(api).length; i++) await tick();
      assert.equal(updates(api).length, 1, 'Edit click did not reach CTX2 Update');
      assert.deepEqual(Object.entries(updates(api)[0].payload.record), [['number', '6999999999']]);
      for (let i = 0; i < 40 && page.level.state.entry.saving; i++) await tick();
      assert.equal(page.level.state.entry.mode, 'edit');
      assert.equal(created, 0, 'Update must not invoke the Create selection callback');
      assert.strictEqual(page.records.field('current', 'number'), physical);
    } finally {
      host?.destroy();
      page?.dispose();
      r.dispose();
    }
  }));

test('Edit double click while native Save pending emits only one request', () =>
  withFakeDOM(async ({ scope, saveClick }) => {
    const r = root();
    let resolve;
    const deferred = new Promise((done) => {
      resolve = done;
    });
    const api = updatePort({ save: () => deferred });
    let page,
      host,
      created = 0;
    try {
      page = await openPhone(r, api);
      host = mountCtx2EntryPageHost(scope, r, page, 'sys-telephone-numbers', ID, 'EN', {
        host: 'popup',
        mode: 'edit',
        onCreated: () => created++,
      });
      await page.setField('number', '6999999999');
      await tick();
      saveClick();
      saveClick();
      assert.equal(updates(api).length, 1);
      assert.equal(page.level.state.entry.saving, true);
      resolve(phone('6999999999'));
      await tick();
      assert.equal(updates(api).length, 1);
      assert.equal(created, 0);
    } finally {
      resolve?.(phone());
      host?.destroy();
      page?.dispose();
      r.dispose();
    }
  }));

test('View or denied native Update cannot dispatch a forged Save click', () =>
  withFakeDOM(async ({ scope, saveClick }) => {
    for (const [mode, granted] of [
      ['view', true],
      ['edit', false],
    ]) {
      const r = root(),
        api = updatePort({ granted });
      let page, host;
      try {
        page = await openPhone(r, api, mode);
        host = mountCtx2EntryPageHost(scope, r, page, 'sys-telephone-numbers', ID, 'EN', {
          host: 'popup',
          mode,
        });
        if (mode === 'edit') await page.setField('number', '6999999999');
        await tick();
        assert.equal(page.level.state.entry.saveReady, false);
        saveClick();
        await tick();
        assert.equal(updates(api).length, 0);
      } finally {
        host?.destroy();
        page?.dispose();
        r.dispose();
      }
    }
  }));

test('Late click on retired native EJS Host cannot Update replacement owner', () =>
  withFakeDOM(async ({ scope, saveClick }) => {
    const r = root(),
      api = updatePort();
    let a, b, oldHost;
    try {
      a = await openPhone(r, api);
      oldHost = mountCtx2EntryPageHost(scope, r, a, 'sys-telephone-numbers', ID, 'EN', {
        host: 'popup',
        mode: 'edit',
      });
      await a.setField('number', '6999999999');
      await tick();
      a.surface.level.delete();
      b = await openPhone(r, api);
      saveClick();
      await tick();
      assert.equal(updates(api).length, 0);
      assert.equal(b.records.field('current', 'number').getValue(), '6944386714');
    } finally {
      oldHost?.destroy();
      a?.dispose();
      b?.dispose();
      r.dispose();
    }
  }));

for (const [hostKind, close] of [
  ['popup', false],
  ['popup', true],
  ['page', false],
  ['page', true],
])
  test(`Create ${close ? 'Save and Close' : 'Save and Stay'} passes closure to the native ${hostKind} callback`, () =>
    withFakeDOM(async ({ scope, saveClick }) => {
      const r = root(),
        requests = [],
        created = [];
      let page, host;
      const draft = {
        name: 'Draft',
        fullName: 'Draft Application',
        version: '0.0.1',
        enabled: true,
        __surfaceCapabilities: { create: true },
      };
      const api = {
        async request(q) {
          requests.push(q);
          if (q.kind === 'sysbo.entry-draft') return draft;
          if (q.kind === 'sysbo.entry-save')
            return {
              id: ID,
              __recordRevision: 'created-revision',
              name: 'Ready',
              fullName: 'Draft Application',
              version: '0.0.1',
              enabled: true,
            };
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          throw Error('Unexpected ' + q.kind);
        },
      };
      try {
        page = new Ctx2UiEntryPageRuntime(r, 'sys-applications', undefined, {
          host: hostKind,
          invocation: { purpose: 'create', recordId: 'new' },
          resourcePort: api,
          enableCreate: true,
        });
        await loaded(page);
        host = mountCtx2EntryPageHost(scope, r, page, 'sys-applications', 'new', 'EN', {
          host: hostKind,
          mode: 'create',
          onCreated: (record, close) => created.push({ record, close }),
          onCancel: () => assert.fail('Create must hand off before closing'),
        });
        await page.setField('name', 'Ready');
        await tick();
        assert.equal(page.level.state.entry.saveReady, true);
        saveClick(close ? 'save-close' : 'save');
        for (let i = 0; i < 40 && !created.length; i++) await tick();
        assert.equal(requests.filter((x) => x.kind === 'sysbo.entry-save').length, 1);
        assert.equal(
          requests.filter((x) => x.kind === 'sysbo.entry-save' && x.payload.recordId !== null)
            .length,
          0,
        );
        assert.equal(created[0]?.record.id, ID);
        assert.equal(created[0]?.close, close);
      } finally {
        host?.destroy();
        page?.dispose();
        r.dispose();
      }
    }));

for (const abandonedClose of [false, true]) {
  test(`Create recovery from Pending Changes navigates to the saved record (abandoned close: ${abandonedClose})`, () =>
    withFakeDOM(async ({ scope, saveClick }) => {
      const r = root();
      const requests = [];
      const created = [];
      let closed = 0;
      let page, host;
      const draft = {
        name: 'Draft',
        fullName: 'Draft Application',
        version: '0.0.1',
        enabled: true,
      };
      const api = {
        async request(q) {
          if (q.kind === 'sysbo.entry-draft')
            return { ...draft, __surfaceCapabilities: { create: true } };
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          if (q.kind !== 'sysbo.entry-save') throw Error('Unexpected ' + q.kind);
          requests.push(q);
          if (abandonedClose && requests.length === 1)
            throw new UiSurfaceResourceFailure(422, 'Invalid draft');
          if (!q.payload.recover) throw Error('Lost Save response');
          return {
            ...draft,
            id: ID,
            name: 'Ready',
            __recordRevision: 'created-revision',
            __surfaceCapabilities: { read: true, update: true },
          };
        },
      };
      try {
        page = new Ctx2UiEntryPageRuntime(r, 'sys-applications', undefined, {
          host: 'page',
          invocation: { purpose: 'create', recordId: 'new' },
          resourcePort: api,
          enableCreate: true,
          enableUpdate: true,
        });
        await loaded(page);
        host = mountCtx2EntryPageHost(scope, r, page, 'sys-applications', 'new', 'EN', {
          host: 'page',
          mode: 'create',
          onCreated: (record, close) => created.push({ record, close }),
          onCancel: () => closed++,
        });
        if (abandonedClose) {
          await page.setField('name', 'First attempt');
          await tick();
          saveClick('save-close');
          for (let i = 0; i < 80 && page.level.state.entry.saving; i++) await tick();
          await tick();
          assert.equal(requests.length, 1);
          assert.equal(page.level.state.entry.saveRecoveryAction ?? null, null);
        }
        await page.setField('name', 'Ready');
        await tick();
        const decision = entryPageDirtyClosePresentation(r, 'EN', page);
        assert.equal(await decision.save(), false);
        assert.equal(page.level.state.entry.saveRecoveryAction, 'recover');
        assert.equal(created.length, 0);
        assert.equal(closed, 0);
        saveClick('resume');
        for (let i = 0; i < 80 && !created.length; i++) await tick();
        assert.equal(created.length, 1);
        assert.equal(created[0].record.id, ID);
        assert.equal(created[0].close, false);
        assert.equal(closed, 0);
        assert.equal(requests.length, abandonedClose ? 3 : 2);
        assert.deepEqual(requests.at(-1).payload, {
          submissionId: requests.at(-2).payload.submissionId,
          recover: true,
        });
        assert.equal(page.level.state.entry.mode, 'edit');
        assert.equal(page.level.state.entry.dirty, false);
      } finally {
        host?.destroy();
        page?.dispose();
        r.dispose();
      }
    }));
}

for (const [hostKind, fromPendingChanges, refreshRequired] of [
  ['page', false, false],
  ['page', false, true],
  ['page', true, false],
  ['page', true, true],
  ['popup', false, false],
]) {
  test(`Changed Create receipt preserves the restored record (host: ${hostKind}, pending: ${fromPendingChanges}, refresh: ${refreshRequired})`, () =>
    withFakeDOM(async ({ scope, saveClick }) => {
      const r = root();
      const requests = [];
      const created = [];
      let closed = 0;
      let page, host;
      const draft = {
        name: 'Draft',
        fullName: 'Draft Application',
        version: '0.0.1',
        enabled: true,
      };
      const api = {
        async request(q) {
          if (q.kind === 'sysbo.entry-draft')
            return { ...draft, __surfaceCapabilities: { create: true } };
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          if (q.kind === 'sysbo.entry')
            return {
              ...draft,
              id: ID,
              name: 'Latest record',
              __recordRevision: 'changed-revision',
              __surfaceCapabilities: { read: true, update: true },
            };
          if (q.kind !== 'sysbo.entry-save') throw Error('Unexpected ' + q.kind);
          requests.push(q);
          if (!q.payload.recover) throw Error('Lost Save response');
          return {
            ...draft,
            id: ID,
            name: 'Latest record',
            __recordRevision: 'changed-revision',
            __recordSavingReplayChanged: true,
            ...(refreshRequired ? { __saveRefreshRequired: true } : {}),
            __surfaceCapabilities: { read: true, update: true },
          };
        },
      };
      try {
        page = new Ctx2UiEntryPageRuntime(r, 'sys-applications', undefined, {
          host: hostKind,
          invocation: { purpose: 'create', recordId: 'new' },
          resourcePort: api,
          enableCreate: true,
          enableUpdate: true,
        });
        await loaded(page);
        host = mountCtx2EntryPageHost(scope, r, page, 'sys-applications', 'new', 'EN', {
          host: hostKind,
          mode: 'create',
          onCreated: (record, close, notice) => created.push({ record, close, notice }),
          onCancel: () => closed++,
        });
        await page.setField('name', 'Ready');
        await tick();
        if (fromPendingChanges) {
          const decision = entryPageDirtyClosePresentation(r, 'EN', page);
          assert.equal(await decision.save(), false);
        } else {
          saveClick('save-close');
          for (let i = 0; i < 80 && page.level.state.entry.saving; i++) await tick();
          await tick();
        }
        assert.equal(page.level.state.entry.saveRecoveryAction, 'recover');
        assert.equal(created.length, 0);
        assert.equal(closed, 0);
        saveClick('resume');
        for (let i = 0; i < 80 && page.level.state.entry.saving; i++) await tick();
        await tick();
        if (refreshRequired) {
          assert.equal(page.level.state.entry.saveRecoveryAction, 'refresh');
          assert.equal(created.length, 0);
          saveClick('resume');
        }
        for (let i = 0; i < 80 && page.level.state.entry.saveRecoveryAction; i++) await tick();
        await tick();
        if (hostKind === 'page') {
          assert.equal(created.length, 1);
          assert.equal(created[0].record.id, ID);
          assert.equal(created[0].close, false);
          assert.match(created[0].notice, /changed since/);
          assert.equal(created[0].record.name, 'Latest record');
        } else {
          assert.equal(created.length, 0, 'changed receipt must not complete a reference popup');
        }
        assert.match(page.level.state.entry.saveNotice, /changed since/);
        assert.equal(closed, 0);
        assert.equal(requests.length, 2);
        assert.deepEqual(requests.at(-1).payload, {
          submissionId: requests.at(-2).payload.submissionId,
          recover: true,
        });
        assert.equal(page.level.state.entry.mode, 'edit');
        assert.equal(page.level.state.entry.dirty, false);
      } finally {
        host?.destroy();
        page?.dispose();
        r.dispose();
      }
    }));
}

test('Uncertain native Edit outcome remains business-blocked and cannot silently retry', () =>
  withFakeDOM(async ({ scope, saveClick }) => {
    const r = root(),
      api = updatePort({
        save: () => {
          throw Error('PATCH outcome unknown');
        },
      });
    let page, host;
    try {
      page = await openPhone(r, api);
      host = mountCtx2EntryPageHost(scope, r, page, 'sys-telephone-numbers', ID, 'EN', {
        host: 'popup',
        mode: 'edit',
      });
      await page.setField('number', '6999999999');
      await tick();
      saveClick();
      for (let i = 0; i < 40 && !page.level.state.entry.blocked; i++) await tick();
      assert.equal(updates(api).length, 1);
      assert.equal(page.level.state.entry.blocked, true);
      assert.match(String(page.level.state.entry.error), /uncertain|reload/i);
      assert.equal(page.records.field('current', 'number').getValue(), '6999999999');
      saveClick();
      await tick();
      assert.equal(updates(api).length, 1);
    } finally {
      host?.destroy();
      page?.dispose();
      r.dispose();
    }
  }));

test('Shared EJS legacy runtime Save facade delegates to existing business, not Create', async () => {
  const tree = new ContextTreeRuntime({ ui: {} });
  let page;
  const port = {
    async request(req) {
      if (req.kind === 'sysbo.entry') return { id: ID, name: 'Alice', enabled: true };
      if (req.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
      throw Error('Unexpected ' + req.kind);
    },
  };
  try {
    page = new UiEntryPageRuntime(tree, 'sys-applications', ID, port, {
      host: 'popup',
      mode: 'edit',
      permissions: { update: true },
    });
    for (let i = 0; i < 100 && page.level.state.entry.loading; i++) await tick();
    assert.equal(page.level.state.entry.loading, false, String(page.level.state.entry.error));
    let saves = 0;
    page.content.save = async () => {
      saves++;
      return null;
    };
    page.content.create = async () => {
      throw Error('Edit dispatched Create');
    };
    assert.equal(await page.save(), null);
    assert.equal(saves, 1);
  } finally {
    page?.dispose();
  }
});

test('EJS mount validates immutable requested mode, not record-downgraded presentation mode', () =>
  withFakeDOM(async ({ scope }) => {
    const r = root();
    let page, host;
    try {
      page = await openPhone(r, updatePort({ granted: false }), 'edit');
      assert.equal(page.level.state.entry.mode, 'view', 'API denies editing this record');
      assert.equal(page.level.control.invocation.purpose, 'edit', 'opening intent survives');
      assert.throws(
        () =>
          mountCtx2EntryPageHost(scope, r, page, 'sys-telephone-numbers', ID, 'EN', {
            host: 'popup',
            mode: 'view',
          }),
        /mode mismatch/,
        'host may not forge the original requested mode',
      );
      host = mountCtx2EntryPageHost(scope, r, page, 'sys-telephone-numbers', ID, 'EN', {
        host: 'popup',
        mode: 'edit',
      });
      assert.ok(host);
      assert.equal(
        page.level.state.entry.mode,
        'view',
        'renderer must respect resolved read-only mode',
      );
    } finally {
      host?.destroy();
      page?.dispose();
      r.dispose();
    }
  }));

test('Entry exit actions remain unavailable only while a write is in flight or uncertain', () => {
  const close = { disabled: false };
  const cancel = { disabled: false };
  const element = {
    querySelector: () => null,
    querySelectorAll: (selector) =>
      selector === 'button[data-surface-action="close"], button[data-surface-action="cancel"]'
        ? [close, cancel]
        : [],
  };
  for (const [saving, saveRecoveryAction, blocked] of [
    [true, null, true],
    [false, 'recover', true],
    [true, 'recover', true],
    [false, 'confirm', false],
    [false, 'reload', false],
    [false, 'refresh', false],
    [false, null, false],
  ]) {
    updateEntryOpeningActions(element, { saving, saveRecoveryAction }, false, false);
    assert.equal(close.disabled, blocked);
    assert.equal(cancel.disabled, blocked);
  }
});

test('R3 primary Save closes only after the existing native Update commits', () =>
  withFakeDOM(async ({ scope, saveClick }) => {
    const r = root();
    let release;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    const api = updatePort({ save: () => pending });
    let page,
      host,
      closed = 0;
    try {
      page = await openPhone(r, api);
      host = mountCtx2EntryPageHost(scope, r, page, 'sys-telephone-numbers', ID, 'EN', {
        host: 'popup',
        mode: 'edit',
        onCancel: () => closed++,
      });
      await page.setField('number', '6999999999');
      await tick();
      saveClick('save-close');
      assert.equal(updates(api).length, 1);
      assert.equal(closed, 0);
      release(phone('6999999999'));
      for (let i = 0; i < 80 && !closed; i++) await tick();
      assert.equal(closed, 1);
      assert.equal(updates(api).length, 1);
    } finally {
      release?.(phone());
      host?.destroy();
      page?.dispose();
      r.dispose();
    }
  }));

test('R1/R2 native recovery reconciles presentation and removes unconfirmed record controls', () =>
  withFakeDOM(async ({ element, scope }) => {
    const r = root();
    const api = updatePort();
    const originalRequest = api.request;
    let unavailable = false;
    let writable = true;
    api.request = async (q) => {
      if (q.kind === 'sysbo.entry' && unavailable)
        throw new UiSurfaceResourceFailure(503, 'Unavailable');
      if (q.kind === 'sysbo.entry' && !writable)
        return {
          ...phone('6944386714', false),
          __surfaceCapabilities: { read: true, update: false },
        };
      return originalRequest(q);
    };
    let page, host;
    try {
      page = await openPhone(r, api);
      host = mountCtx2EntryPageHost(scope, r, page, 'sys-telephone-numbers', ID, 'EN', {
        host: 'popup',
        mode: 'edit',
      });
      const originalQuery = element.querySelector.bind(element);
      let paints = 0;
      element.querySelector = (selector) => {
        if (/^\[data-entry-tab-index="\d+"\]$/.test(selector)) paints++;
        return originalQuery(selector);
      };
      await page.setField('number', '6999999999');
      unavailable = true;
      const before = paints;
      page.content.invalidateRecords();
      for (let i = 0; i < 80 && page.level.state.entry.saveRecoveryAction !== 'retry'; i++)
        await tick();
      assert.equal(page.level.state.entry.saveRecoveryAction, 'retry');
      assert.ok(
        paints > before,
        'failed refresh must repaint its current projection during recovery',
      );
      unavailable = false;
      await page.content.resumeSave();
      assert.equal(page.level.state.entry.recoveryFailed, false);
      unavailable = true;
      page.content.invalidateRecords(true);
      assert.equal(page.level.state.entry.authorizationRefreshPending, true);
      assert.equal(element.innerHTML, '', 'old mounted Field controls must be removed immediately');
      assert.equal(element.dataset.entryRecordId, undefined);
      for (let i = 0; i < 80 && page.level.state.entry.saveRecoveryAction !== 'retry'; i++)
        await tick();
      assert.equal(page.level.state.entry.saveRecoveryAction, 'retry');
      assert.equal(element.innerHTML, '');
      assert.equal(page.level.data.current.number, '6999999999', 'draft is not discarded');
      unavailable = false;
      writable = false;
      await page.content.resumeSave();
      assert.equal(page.level.state.entry.authorizationRefreshPending, false);
      assert.equal(page.level.state.entry.mode, 'view');
      assert.equal(page.level.state.entry.saveRecoveryAction, 'reload');
      assert.match(
        element.innerHTML,
        /data-entry-layout="Entry"/,
        'confirmed read remounts authorized recovery presentation',
      );
      assert.equal(element.dataset.entryRecordId, ID);
      assert.equal(updates(api).length, 0);
    } finally {
      host?.destroy();
      page?.dispose();
      r.dispose();
    }
  }));
