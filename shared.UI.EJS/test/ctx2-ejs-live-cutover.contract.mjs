import { userWithGrants } from '../../test/fixtures/native-user.mjs';
/** Step15G2B2D: EJS1 must run ONE native CTX2 root, including its actual
 * browser Page -> List -> Entry, Popup and Flow ownership call sites.
 * Entry Save policy remains the existing, explicitly incomplete CTX2 path.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import {
  Ctx2ApplicationState,
  Ctx2UiListRuntime,
  Ctx2UiEntryPageRuntime,
  uiEntryOpeningPurpose,
  createMemoryUiStateRuntime,
  runtimeUserWithoutPlatform,
} from '@manatos/shared-ui';
import { Ctx2 } from '@manatos/shared/context2';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../');
const browser = readFileSync(resolve(repo, 'ui.EJS1/src/browser.ts'), 'utf8');
const ID = '123e4567-e89b-42d3-a456-426614174000';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const app = () => new Ctx2ApplicationState('EJS', '1', createMemoryUiStateRuntime());
const calls = [];
const port = {
  async request(q) {
    calls.push(q);
    if (q.kind === 'sysbo.list')
      return {
        items: [{ id: ID, name: 'Alice' }],
        paging: { total: 1, page: 1, pageSize: 10, totalPages: 1 },
        references: {},
        imageVariants: {},
      };
    if (q.kind === 'sysbo.entry')
      return {
        id: ID,
        name: 'Alice',
        enabled: true,
        __surfaceCapabilities: { read: true, update: true },
      };
    if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
    throw Error('Unexpected ' + q.kind);
  },
};
async function loaded(page) {
  for (let i = 0; i < 60 && page.level.state.entry.loading; i++) await tick();
  assert.equal(page.level.state.entry.loading, false, String(page.level.state.entry.error));
}

// Inspect the *running browser* rather than counting retained shared legacy
// constructors, which are still needed by NG1 and dual-mode Host APIs.
test('one live EJS1 owner for root, Flow, Popups, List and Entry; no legacy fallback', () => {
  assert.match(
    browser,
    /const state = new Ctx2ApplicationState\(\s*'EJS',\s*'1',\s*uiState,\s*document\.documentElement\.dataset\.uiEnvironment/,
  );
  assert.match(browser, /new EjsUiSurfaceManager\(\s*state\.nativeRoot\s*,/);
  assert.match(browser, /new FlowRunner\(state\.nativeRoot\s*,/);
  assert.match(browser, /mountCtx2ListPageHost\(document, state\.nativeRoot,/);
  assert.match(browser, /new Ctx2UiEntryPageRuntime\(state\.nativeRoot,/);
  assert.match(browser, /mountCtx2EntryPageHost\(\s*document,\s*state\.nativeRoot,\s*candidate,/);
  assert.match(browser, /pageParent:\s*\(\)\s*=>\s*mountedNativeEntryPage/);
  assert.doesNotMatch(browser, /new ApplicationState\(|new ContextTreeRuntime\s*[<(]/);
  assert.doesNotMatch(browser, /(?:mountEntryPageHost|mountListPageHost)\(document,/);
  assert.doesNotMatch(browser, /new FlowRunner\(state\.context\s*,/);
});

test('real native app owns List -> edit Entry physical children; no raw CTX mirror', async () => {
  const state = app();
  let list, entry;
  try {
    assert.ok(state.context instanceof Ctx2);
    assert.strictEqual(state.context, state.nativeRoot.context);
    const user = runtimeUserWithoutPlatform(
      { id: 'ejs-user', name: 'Alice', role: 'Admin' },
      state.currentPlatformId,
    );
    state.setRuntimeUser(
      userWithGrants(user, { 'sys-applications': { read: true, create: true, update: true } }),
    );
    list = new Ctx2UiListRuntime(state.nativeRoot, 'sys-applications', port, { host: 'page' });
    await tick();
    await tick();
    assert.equal(list.levelPath, 'ctx.ui.level');
    assert.strictEqual(state.context.getNode('ctx.ui.level'), list.surface.level);
    entry = new Ctx2UiEntryPageRuntime(state.nativeRoot, 'sys-applications', undefined, {
      host: 'page',
      parent: list.surface,
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: port,
      permissions: { read: true, create: true, update: true },
      enableUpdate: true,
      enableCreate: true,
      enableUIViewTransitions: true,
    });
    await loaded(entry);
    assert.equal(entry.level.state.entry.mode, 'edit');
    assert.strictEqual(state.context.getNode('ctx.ui.level.level'), entry.surface.level);
    assert.strictEqual(entry.surface.level.getParent(), list.surface.level);
    assert.equal(list.surface.hasChild(), true);
    assert.ok(state.context.getNode('ctx.ui.level.level.data.current.name'));
    assert.equal(state.context.getNode('ctx.ui.level.level.data.current').getValue(), undefined);
    entry.dispose();
    entry = null;
    assert.equal(list.isActive, true);
    assert.equal(state.context.getNode('ctx.ui.level.level'), null);
  } finally {
    entry?.dispose();
    list?.dispose();
    state.destroy();
  }
});

test('edit and Create route modes use native fields; Save remains governed by existing CTX2 business', async () => {
  for (const mode of ['edit', 'create']) {
    const recordId = mode === 'create' ? 'new' : ID;
    const state = app();
    let entry;
    try {
      entry = new Ctx2UiEntryPageRuntime(state.nativeRoot, 'sys-applications', undefined, {
        host: 'page',
        invocation: { purpose: uiEntryOpeningPurpose(recordId), recordId },
        resourcePort: port,
        permissions: { read: true, create: true, update: true },
        enableCreate: true,
        enableUpdate: true,
      });
      if (mode === 'edit') await loaded(entry);
      assert.equal(entry.level.state.entry.mode, mode);
      assert.ok(entry.records.branch('current'));
      assert.strictEqual(state.context.getNode(entry.levelPath), entry.surface.level);
    } finally {
      entry?.dispose();
      state.destroy();
    }
  }
  assert.equal(uiEntryOpeningPurpose(ID, 'view'), 'view');
  assert.match(
    browser,
    /\buiEntryOpeningPurpose\s*\(/,
    'browser delegates Entry opening intent to the shared policy',
  );
  assert.match(
    browser,
    /nextEntry\.path === '\/account'\s*\?\s*\{\s*presentation:\s*\{\s*view: 'quickView',\s*fieldToolsVisible: false,\s*entryLinkTarget: 'page',?\s*\},?\s*\}\s*:\s*\{\}/,
  );
  assert.doesNotMatch(
    browser,
    /enableUpdate: permissions\.update === true/,
    'record Page Update cannot be admitted by collection-level capabilities',
  );
  assert.match(
    browser,
    /enableCreate: nextEntry\.path !== '\/account' && permissions\.create === true/,
  );
});

test('principal/session changes cannot reuse native Page UI owners or stale pending translations', () => {
  assert.match(browser, /function retirePageForSessionChange\(force = false\): void/);
  assert.match(browser, /generation === pageSessionGeneration/);
  assert.match(
    browser,
    /\+\+pagePresentationRevision; \/\/ Cancel presentation begun under the previous session/,
  );
  assert.match(browser, /state\.context\.getNode\(owningPage\.levelPath\) === owningPage\.level/);
  assert.match(browser, /mountedEntryPage\?\.destroy\(\)/);
  assert.match(browser, /mountedListPage\?\.destroy\(\)/);
  assert.match(browser, /case 'runtime':\s*retirePageForSessionChange\(\)/);
});

test('platform notification retires the old EJS Page before same-route presentation', async () => {
  const platformCase = browser.slice(
    browser.indexOf("case 'platform':"),
    browser.indexOf("case 'platformLock':"),
  );
  const retirement = platformCase.indexOf('retirePageForSessionChange()');
  assert.ok(retirement >= 0);
  assert.ok(retirement < platformCase.indexOf('renderPlatform()'));
  assert.ok(retirement < platformCase.indexOf('refreshPagePresentation()'));

  const state = app();
  let list;
  try {
    state.selectPlatform('protocrm');
    list = new Ctx2UiListRuntime(state.nativeRoot, 'sys-applications', port, { host: 'page' });
    const generation = state.nativeRoot.sessionGeneration;
    const changes = [];
    const stop = state.subscribe((change) => {
      if (change !== 'platform' && change !== 'runtime') return;
      changes.push(change);
      assert.equal(state.nativeRoot.sessionGeneration, generation + 1);
      assert.equal(list.isActive, false);
      assert.equal(state.context.getNode('ctx.ui.level'), null);
    });
    try {
      state.selectPlatform('panoptes');
      assert.deepEqual(changes, ['platform', 'runtime']);
    } finally {
      stop();
    }
    await tick();
    assert.equal(state.nativeRoot.sessionGeneration, generation + 1);
  } finally {
    list?.dispose();
    state.destroy();
  }
});

test('root retirement disposes nested List/Entry, including physical Field nodes', async () => {
  const state = app();
  let list, entry;
  try {
    list = new Ctx2UiListRuntime(state.nativeRoot, 'sys-applications', port);
    entry = new Ctx2UiEntryPageRuntime(state.nativeRoot, 'sys-applications', undefined, {
      host: 'page',
      parent: list.surface,
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: port,
    });
    await loaded(entry);
    const old = entry.surface.level;
    state.destroy();
    assert.equal(state.context.getNode('ctx.ui.level'), null);
    assert.equal(old.getParent(), null);
    assert.equal(entry.isActive, false);
    assert.equal(list.isActive, false);
  } finally {
    entry?.dispose();
    list?.dispose();
    state.destroy();
  }
});

test('failed native List EJS Host mount cannot leave a physical Page behind', async () => {
  const state = app();
  const previous = globalThis.ResizeObserver;
  const doc = {};
  const host = { dataset: {}, ownerDocument: doc };
  const scope = {
    querySelector: (selector) => (selector === '[data-list-page-host]' ? host : null),
  };
  globalThis.ResizeObserver = class {
    constructor() {
      throw Error('forced late EJS mount failure');
    }
  };
  try {
    const { mountCtx2ListPageHost } = await import('../dist/components/list/Ctx2ListPageHost.js');
    assert.throws(
      () => mountCtx2ListPageHost(scope, state.nativeRoot, 'sys-applications'),
      /forced late EJS mount failure/,
    );
    assert.equal(state.context.getNode('ctx.ui.level'), null);
    // A later Page must be able to take the same path without inheriting
    // async presentation callbacks from the rejected mount.
    const replacement = new Ctx2UiListRuntime(state.nativeRoot, 'sys-applications', port);
    assert.strictEqual(state.context.getNode('ctx.ui.level'), replacement.surface.level);
    await tick();
    await tick();
    assert.equal(replacement.isActive, true);
    replacement.dispose();
  } finally {
    globalThis.ResizeObserver = previous;
    state.destroy();
  }
});

// Source guard for reentrant app-root retirement: old handles are revoked
// before invoking cleanup callbacks, never read from mutable globals after.
test('authorization replacement clears old owner handles before releasing them', () => {
  const fn = browser.slice(
    browser.indexOf('function retirePageForSessionChange(force = false): void'),
    browser.indexOf(
      'let mountedEntryViewSelector:',
      browser.indexOf('function retirePageForSessionChange(force = false): void'),
    ),
  );
  assert.match(fn, /const previousEntry = mountedEntryPage;/);
  assert.match(fn, /const previousList = mountedListPage;/);
  assert.ok(fn.indexOf('mountedEntryPage = null') < fn.indexOf("release('entry',"));
  assert.ok(fn.indexOf('mountedListPage = null') < fn.indexOf("release('list',"));
  assert.match(fn, /state\.context\.getNode\(owningPage\.levelPath\) === owningPage\.level/);
  assert.match(fn, /reportDiagnostic\(\{ kind: 'page-session-retirement'/);
});

test('failed native Entry mount cleans only its locally created owner', () => {
  const start = browser.indexOf('let openedHost: MountedEntryPageHost | null = null;');
  const end = browser.indexOf('if (nextEntry && mountedEntryPage)', start);
  const block = browser.slice(start, end);
  assert.ok(start > 0 && end > start);
  assert.match(block, /openedHost = mountCtx2EntryPageHost\(/);
  assert.match(block, /openedHost\?\.destroy\(\)/);
  assert.doesNotMatch(block, /mountedEntryPage\?\.destroy\(\)/);
  assert.match(block, /mountedEntryPage\s*\|\|\s*mountedNativeEntryPage/);
});

test('retired List presentation ignores queued renders, observer and native events before destroy', async () => {
  const state = app();
  const { mountListPageHostWithRuntime } =
    await import('../dist/components/list/ListPresentationHost.js');
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalElement = globalThis.Element;
  const originalNode = globalThis.Node;
  const originalQueueMicrotask = globalThis.queueMicrotask;
  const pending = [];
  const listeners = new Map();
  const doc = new EventTarget();
  let resize;
  let list;
  let replacement;
  let mounted;
  let cancellations = 0;
  class ElementFixture {
    dataset = { listRowIndex: '0', surfaceAction: 'cancel' };
    closest(selector) {
      return selector === '[data-list-row-index]' || selector === '[data-surface-action]'
        ? this
        : null;
    }
  }
  const target = new ElementFixture();
  const panel = { closest: () => ({}), querySelectorAll: () => [] };
  const element = {
    dataset: {},
    ownerDocument: doc,
    querySelector: (selector) => (selector === '[data-list-filter-panel]' ? panel : null),
    querySelectorAll: () => [],
    contains: (node) => node === target,
    addEventListener(type, listener) {
      const handlers = listeners.get(type) ?? new Set();
      handlers.add(listener);
      listeners.set(type, handlers);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };
  const scope = { querySelector: () => element };
  globalThis.ResizeObserver = class {
    constructor(callback) {
      resize = callback;
    }
    observe() {}
    disconnect() {}
  };
  globalThis.Element = ElementFixture;
  globalThis.Node = ElementFixture;
  try {
    list = new Ctx2UiListRuntime(state.nativeRoot, 'sys-applications', port, {
      host: 'page',
      invocation: { behavior: { selection: 'single' } },
    });
    await tick();
    await tick();
    // Capture the real activity microtask scheduled during Host mounting.
    globalThis.queueMicrotask = (callback) => pending.push(callback);
    try {
      mounted = mountListPageHostWithRuntime(
        scope,
        'sys-applications',
        'EN',
        {
          onCancel: () => ++cancellations,
        },
        () => list,
      );
    } finally {
      globalThis.queueMicrotask = originalQueueMicrotask;
    }
    assert.ok(pending.length > 0);
    assert.equal(typeof resize, 'function');
    const old = list.surface.level;
    list.dispose();
    replacement = new Ctx2UiListRuntime(state.nativeRoot, 'sys-applications', port);
    assert.equal(list.isActive, false);
    assert.notStrictEqual(replacement.surface.level, old);
    assert.doesNotThrow(() => mounted.updateLanguage('EN'));
    assert.doesNotThrow(() => resize());
    for (const callback of pending) assert.doesNotThrow(callback);
    const event = { target, key: 'Enter', preventDefault() {}, stopPropagation() {} };
    for (const type of ['click', 'dblclick', 'keydown']) {
      for (const listener of listeners.get(type) ?? [])
        assert.doesNotThrow(() => listener({ ...event, type }));
    }
    assert.equal(cancellations, 0);
    mounted.destroy();
    assert.equal(replacement.isActive, true);
    assert.strictEqual(state.context.getNode('ctx.ui.level'), replacement.surface.level);
    assert.ok([...listeners.values()].every((handlers) => handlers.size === 0));
  } finally {
    mounted?.destroy();
    replacement?.dispose();
    list?.dispose();
    globalThis.ResizeObserver = originalResizeObserver;
    globalThis.Element = originalElement;
    globalThis.Node = originalNode;
    globalThis.queueMicrotask = originalQueueMicrotask;
    state.destroy();
  }
});

test('EJS page reuse requires the live physical List, not merely its entity key', () => {
  const block = browser.slice(
    browser.indexOf('const keepParentList ='),
    browser.indexOf('const nextAdmin ='),
  );
  assert.match(block, /mountedListPage\?\.nativeSurface\?\.isActive\s*&&/);
  assert.match(
    block,
    /!mountedListPage\.nativeSurface\?\.isActive \|\| mountedListPage\.entityKey !== nextEntityKey/,
  );
  assert.ok(block.indexOf('mountedListPage = null;') < block.indexOf('previousList.destroy()'));
  assert.match(
    block,
    /if \(previousList\.nativeSurface\?\.isActive\)\s*authSurfaceHost\.closeDescendants\(previousList\.nativeSurface\.levelPath\)/,
  );
});
