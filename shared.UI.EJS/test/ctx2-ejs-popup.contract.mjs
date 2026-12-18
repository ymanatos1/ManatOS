/** Step 15G2C — one EJS renderer-facing contract for legacy or CTX2 Popup owners.
 * This is a native source-level owner/event test, not a browser DOM or live EJS1 cutover. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { Ctx2UiRoot, SIGN_IN_POPUP } from '@manatos/shared-ui';
import { ContextTreeRuntime } from '@manatos/shared';
import { SignInPopup } from '../dist/components/auth/SignInPopup.js';
import { PopupBase } from '../dist/components/common/popups/PopupBase.js';
import { createEjsPopupOwner } from '../dist/components/surfaces/PopupPresenterRuntime.js';

const root = () =>
  new Ctx2UiRoot({ clientKind: 'ejs-popup-contract', clientVersion: '1', runtimeMode: 'test' });
const legacy = () => new ContextTreeRuntime({ ui: {} });

test('15G2C native popup presentation has one CTX2 owner with original renderer methods', () => {
  const native = root();
  let owner;
  try {
    owner = createEjsPopupOwner({ nativeRoot: native }, SIGN_IN_POPUP, {
      events: { signin: 'submitted' },
    });
    const p = owner.runtime;
    assert.equal(p.levelPath, 'ctx.ui.level');
    assert.strictEqual(native.context.getNode('ctx.ui.level'), owner.nativeSurface.level);
    assert.equal(p.level.state.actions.signin, false);
    p.setFieldValue('identity', 'ada', true);
    p.setSensitiveFacts('password', { valid: true, present: true, length: 9 });
    assert.equal(p.level.state.actions.signin, true);
    assert.equal(p.level.data.fields.password.value, undefined);
    assert.equal(native.context.getNode(p.levelPath + '.data.fields.password.value'), null);
    assert.equal(native.context.getNode('ctx.ui.level.level'), null);
  } finally {
    owner?.runtime.dispose();
    native.dispose();
  }
});

test('15G2C legacy EJS popup factory still builds the original Popup owner', () => {
  const context = legacy();
  const owner = createEjsPopupOwner({ context }, SIGN_IN_POPUP, {});
  try {
    assert.equal(owner.nativeSurface, null);
    assert.equal(owner.runtime.level.state.actions.signin, false);
    assert.strictEqual(context.get('ctx.ui.level'), owner.runtime.level);
  } finally {
    owner.runtime.dispose();
  }
});

test('15G2C EJS native Flow event passes legacy-compatible synchronous presentation for shown/action/disposing', () => {
  const native = root();
  let owner;
  try {
    owner = createEjsPopupOwner({ nativeRoot: native }, SIGN_IN_POPUP, {
      events: { signin: 'submitted' },
    });
    const events = [];
    owner.onEvent((name, path, level) =>
      events.push({ name, path, level, reason: level.control.result.reason }),
    );
    owner.runtime.notifyShown();
    owner.runtime.setFieldValue('identity', 'ada', true);
    owner.runtime.setSensitiveFacts('password', { valid: true, present: true });
    owner.runtime.requestAction('signin');
    owner.runtime.setClosingResult('flow');
    owner.runtime.dispose();
    assert.deepEqual(
      events.map((x) => x.name),
      ['shown', 'submitted', 'disposing'],
    );
    assert.ok(events.every((x) => x.path === 'ctx.ui.level'));
    assert.equal(events[1].reason, 'action');
    assert.equal(events[2].reason, 'flow');
    assert.equal(events[2].level.control.result.actionId, null); // setClosingResult('flow') resets action id as legacy does
    assert.equal(events[2].level.data.fields.password.value, undefined);
    assert.equal(native.context.getNode('ctx.ui.level'), null);
  } finally {
    if (owner?.runtime.levelPath && native.context.getNode('ctx.ui.level')) owner.runtime.dispose();
    native.dispose();
  }
});

test('15G2C EJS presentation rejects dual legacy+native owners and missing owner before CTX publication', () => {
  const native = root(),
    context = legacy();
  try {
    assert.throws(
      () => createEjsPopupOwner({ nativeRoot: native, context }, SIGN_IN_POPUP, {}),
      /exactly one|exclusive|owner/i,
    );
    assert.throws(() => createEjsPopupOwner({}, SIGN_IN_POPUP, {}), /exactly one|owner/i);
    assert.equal(native.context.getNode('ctx.ui.level'), null);
    assert.equal(context.get('ctx.ui.level'), undefined);
  } finally {
    native.dispose();
  }
});

test('15G2C EJS native event subscribers retire with Popup and never receive stale events', () => {
  const native = root();
  let owner;
  try {
    owner = createEjsPopupOwner({ nativeRoot: native }, SIGN_IN_POPUP, {});
    const events = [];
    const stop = owner.onEvent((event) => events.push(event));
    owner.runtime.notifyShown();
    owner.runtime.dispose();
    stop();
    assert.deepEqual(events, ['shown', 'disposing']);
    assert.throws(() => owner.runtime.notifyShown(), /retired|disposed/);
    assert.deepEqual(events, ['shown', 'disposing']);
  } finally {
    native.dispose();
  }
});

test('15G2C existing PopupBase DOM implementation consumes the common owner, not a second renderer', () => {
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../src/components/common/popups/PopupBase.ts'),
    'utf8',
  );
  assert.match(source, /createNativeEjsPopupOwner\(/);
  assert.doesNotMatch(source, /createEjsPopupOwner\(/);
  assert.equal((source.match(/class PopupBase/g) || []).length, 1);
  assert.match(source, /createPopupBodyRenderers/);
});

test('15G2C nested EJS native popup host uses exact physical parent and rejects foreign parent', () => {
  const native = root(),
    foreign = root();
  let first, child;
  try {
    first = createEjsPopupOwner({ nativeRoot: native }, SIGN_IN_POPUP, {});
    assert.strictEqual(first.nativeSurface.level, native.context.getNode('ctx.ui.level'));
    assert.throws(
      () =>
        createEjsPopupOwner(
          { nativeRoot: foreign, nativeParent: first.nativeSurface },
          SIGN_IN_POPUP,
          {},
        ),
      /foreign|different|belongs/i,
    );
    child = createEjsPopupOwner(
      { nativeRoot: native, nativeParent: first.nativeSurface },
      SIGN_IN_POPUP,
      {},
    );
    assert.strictEqual(native.context.getNode('ctx.ui.level.level'), child.nativeSurface.level);
    assert.throws(() => first.runtime.dispose(), /child|nested/i);
    child.runtime.dispose();
    first.runtime.dispose();
    assert.equal(native.context.getNode('ctx.ui.level'), null);
  } finally {
    if (child?.nativeSurface.isActive) child.runtime.dispose();
    if (first?.nativeSurface.isActive) first.runtime.dispose();
    native.dispose();
    foreign.dispose();
  }
});

test('15G2C EJS native dispose remains fail-clean with a throwing presentation event subscriber', () => {
  const native = root();
  let owner;
  try {
    owner = createEjsPopupOwner({ nativeRoot: native }, SIGN_IN_POPUP, {});
    owner.onEvent((event, _path, level) => {
      if (event === 'disposing') {
        assert.equal(level.control.result.reason, 'host');
        assert.equal(level.data.fields.password.value, undefined);
        throw new Error('EJS presentation failed during dispose');
      }
    });
    assert.throws(() => owner.runtime.dispose(), /EJS presentation failed during dispose/);
    assert.equal(native.context.getNode('ctx.ui.level'), null);
  } finally {
    native.dispose();
  }
});

test('15G2C native PopupBase validates its EJS-only presentation context before any physical mount', () => {
  const native = root();
  const host = {
    nativeRoot: native,
    language: () => 'EN',
    languages: () => [],
    initialFontScalePercent: () => 100,
    debuggerDockWidth: () => null,
    isDebuggerForeground: () => false,
    requestClose: () => {},
    opened: () => {},
    closed: () => {},
  };
  try {
    assert.throws(() => new SignInPopup({}, host), /page context callback/i);
    assert.equal(native.context.getNode('ctx.ui.level'), null);
  } finally {
    native.dispose();
  }
});

test('15G2C EJS Popup DOM preflight cannot strand a physical native surface', () => {
  const native = root();
  const previous = globalThis.document;
  const host = {
    nativeRoot: native,
    pageContext: () => ({}),
    language: () => 'EN',
    languages: () => [],
    initialFontScalePercent: () => 100,
    debuggerDockWidth: () => null,
    isDebuggerForeground: () => false,
    requestClose: () => {},
    opened: () => {},
    closed: () => {},
  };
  try {
    globalThis.document = {
      createElement: () => {
        throw new Error('DOM unavailable');
      },
    };
    const popup = new SignInPopup({}, host);
    assert.throws(() => popup.open(), /DOM unavailable/);
    assert.equal(native.context.getNode('ctx.ui.level'), null);
  } finally {
    globalThis.document = previous;
    native.dispose();
  }
});

test('standard non-authentication popup refresh does not access provider resources', async () => {
  const { ExternalProviders } =
    await import('../dist/components/auth/embedded/ExternalProviders.js');
  const providers = new ExternalProviders(() => 'EN');
  const ordinaryPopup = { level: { data: {}, state: {} } };
  const ordinaryRoot = { querySelectorAll: () => [] };
  assert.doesNotThrow(() => providers.update(ordinaryRoot, ordinaryPopup));
});

test('P9 popup localization targets the active panel and retains tab icon identity', () => {
  let language = 'EL';
  const views = ['first', 'second'].map((id) => ({
    id,
    title: { title: { EN: id, EL: `${id}-EL` } },
  }));
  const visible = new Set(views.map((view) => view.id));
  const allowed = new Set(visible);
  const runtime = {
    activeTab: views[0],
    views,
    definition: {},
    level: { state: { busy: false } },
    tabVisible: (id) => visible.has(id),
    canSelectTab: (id) => allowed.has(id),
  };
  const panels = views.map((view) => ({
    dataset: { ejsTabPanel: view.id, popupLanguage: 'EN' },
    label: view.id,
    getAttribute() {
      return this.label;
    },
    setAttribute(_name, value) {
      this.label = value;
    },
  }));
  const doc = {
    createElement() {
      return { className: '', setAttribute() {} };
    },
    createTextNode(value) {
      return { nodeType: 3, textContent: value };
    },
  };
  const buttons = views.map((view) => {
    const copy = doc.createTextNode(view.id);
    const icon = { className: 'bi bi-check me-1' };
    return {
      ownerDocument: doc,
      dataset: { ejsPopupTabButton: view.id },
      classList: { toggle() {} },
      setAttribute() {},
      firstChild: icon,
      lastChild: copy,
      querySelector: () => icon,
      append() {
        throw new Error('must retain existing tab text');
      },
      insertBefore() {
        throw new Error('must retain existing tab icon');
      },
      icon,
      copy,
    };
  });
  const dialog = { querySelectorAll: () => buttons, setAttribute() {} };
  const element = {
    querySelector(selector) {
      return selector === '[role="dialog"]'
        ? dialog
        : panels.find((panel) => selector.includes(`"${panel.dataset.ejsTabPanel}"`));
    },
  };
  const refreshes = [];
  const popup = Object.create(PopupBase.prototype);
  popup.host = { language: () => language, isDebuggerForeground: () => false };
  popup.tabStatusIcon = () => 'bi-check';
  popup.title = null;
  popup.actions = { update() {} };
  popup.bodyRenderers = {
    resolve: () => ({
      refreshLanguage: (panel, _runtime, locale) => refreshes.push([panel, locale]),
    }),
  };
  popup.mounted = { runtime, element, context: { reconcileTabLayout() {} } };
  const firstIcon = buttons[0].icon;
  const firstCopy = buttons[0].copy;
  visible.delete('second');
  allowed.delete('second');
  popup.refreshLanguage();
  assert.deepEqual(refreshes, [[panels[0], 'EL']]);
  assert.equal(panels[0].label, 'first-EL');
  assert.equal(panels[1].label, 'second');
  assert.equal(panels[1].dataset.popupLanguage, 'EN');
  assert.equal(buttons[0].icon, firstIcon);
  assert.equal(buttons[0].copy, firstCopy);
  assert.equal(buttons[0].copy.textContent, 'first-EL');
  assert.equal(buttons[1].copy.textContent, 'second');
  assert.equal(buttons[1].hidden, true);
  assert.equal(buttons[1].disabled, true);
  popup.refreshLanguage();
  assert.equal(refreshes.length, 1, 'same locale must not broadcast another body refresh');
  visible.add('second');
  allowed.add('second');
  runtime.activeTab = views[1];
  popup.updateTabNavigation(dialog, runtime);
  popup.refreshPanelLanguage(panels[1], runtime);
  assert.deepEqual(refreshes, [
    [panels[0], 'EL'],
    [panels[1], 'EL'],
  ]);
  assert.equal(buttons[1].copy.textContent, 'second-EL');
  assert.equal(buttons[1].hidden, false);
  assert.equal(buttons[1].disabled, false);
  language = 'EN';
  popup.refreshLanguage();
  assert.equal(panels[0].dataset.popupLanguage, 'EL');
  assert.equal(panels[1].dataset.popupLanguage, 'EN');
});
