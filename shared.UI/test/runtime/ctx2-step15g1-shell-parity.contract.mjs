/** Real first-party ApplicationState shell surface; G1 does not switch live frontends. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ApplicationState } from '../../dist/application-state.js';
import { Ctx2ApplicationState } from '../../dist/runtime/ctx2-application-state.js';
import { createMemoryUiStateRuntime } from '../../dist/state/ui-state-runtime.js';
import { uiRetainNavigationDescription, uiPictureCollectionCount } from '../../dist/index.js';

const make = (Cls) => new Cls('g1-shell', '1', createMemoryUiStateRuntime());
const capture = (app) => ({
  versionLabel: app.versionLabel,
  tagline: app.tagline,
  languages: app.languages,
  currentLanguage: app.currentLanguage,
  workspaceNavigationCollapsed: app.workspaceNavigationCollapsed,
  debuggerVisible: app.debuggerVisible,
  debugDiagnosticsVisible: app.debugDiagnosticsVisible,
  debugMenu: app.debugMenu,
  debuggerActiveView: app.debuggerActiveView,
  developerToolsWidth: app.developerToolsWidth,
  globalCliDetached: app.globalCliDetached,
  globalCliFontScalePercent: app.globalCliFontScalePercent,
  globalCliWindowPlacement: app.globalCliWindowPlacement,
  debuggerWindowPlacement: app.debuggerWindowPlacement,
  documentationWindowPlacement: app.documentationWindowPlacement,
  documentationPopupEndurance: app.documentationPopupEndurance,
  documentationRememberedPages: app.documentationRememberedPages,
  cliHistory: app.cliHistory.entries,
  preferences: app.preferences,
});

test('15G1 native application owner exposes the existing shell getters without allocating legacy CTX', () => {
  const a = make(ApplicationState),
    b = make(Ctx2ApplicationState);
  try {
    assert.ok(b.debuggerState, 'existing debugger state is still the only developer UI owner');
    assert.deepEqual(capture(b), capture(a));
    assert.strictEqual(b.context, b.nativeRoot.context);
  } finally {
    a.destroy();
    b.destroy();
  }
});

test('P4 native shell preserves preferences/font/debug projections with one language event', () => {
  const a = make(ApplicationState),
    b = make(Ctx2ApplicationState),
    e1 = [],
    e2 = [];
  const sa = a.subscribe((event) => e1.push(event)),
    sb = b.subscribe((event) => e2.push(event));
  try {
    a.savePreferences('darker');
    b.savePreferences('darker');
    a.setFontScalePercent(110);
    b.setFontScalePercent(110);
    a.adjustFontScale(10);
    b.adjustFontScale(10);
    a.selectLanguage('EL');
    b.selectLanguage('EL');
    a.setDebuggerVisible(true);
    b.setDebuggerVisible(true);
    a.setDebugDiagnosticsVisible(true);
    b.setDebugDiagnosticsVisible(true);
    a.selectDebuggerView('ctx');
    b.selectDebuggerView('ctx');
    a.saveDeveloperToolsWidth(460);
    b.saveDeveloperToolsWidth(460);
    assert.deepEqual(
      e2,
      e1.filter((event) => event !== 'navigation'),
    );
    assert.deepEqual(capture(b), capture(a));
    assert.deepEqual(b.navigation, a.navigation);
  } finally {
    sa();
    sb();
    a.destroy();
    b.destroy();
  }
});

test('15G1 native shell retains existing CLI/window/documentation state and dispatch rules', () => {
  const a = make(ApplicationState),
    b = make(Ctx2ApplicationState),
    e1 = [],
    e2 = [];
  const sa = a.subscribe((event) => e1.push(event)),
    sb = b.subscribe((event) => e2.push(event));
  try {
    a.saveGlobalCliDetached(true);
    b.saveGlobalCliDetached(true);
    a.saveGlobalCliFontScalePercent(115);
    b.saveGlobalCliFontScalePercent(115);
    a.saveGlobalCliWindowPlacement(null);
    b.saveGlobalCliWindowPlacement(null);
    a.saveDebuggerWindowPlacement(null);
    b.saveDebuggerWindowPlacement(null);
    a.saveDocumentationPopupEndurance(null);
    b.saveDocumentationPopupEndurance(null);
    a.rememberDocumentationPage({ path: '/guide', anchor: 'intro' });
    b.rememberDocumentationPage({ path: '/guide', anchor: 'intro' });
    a.rememberDocumentationPage({ path: '/guide', anchor: 'second' });
    b.rememberDocumentationPage({ path: '/guide', anchor: 'second' });
    assert.deepEqual(e2, e1);
    assert.deepEqual(capture(b), capture(a));
  } finally {
    sa();
    sb();
    a.destroy();
    b.destroy();
  }
});

// Both hosts retain their own shell markup and styles, with the same sizing contract.
test('modern Account menus size to their identity without wrapping the username', () => {
  const source = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
  for (const [file, menuSelector, nameSelector] of [
    [
      'shared.UI.NG/src/components/shell/Header.css',
      '.header .header-account-menu',
      '.header .header-account-name',
    ],
    [
      'ui.EJS1/public/styles/app.css',
      '.ejs1-account-menu',
      '.ejs1-account-person .header-account-name',
    ],
  ]) {
    const css = source(file);
    const rule = (selector) => css.split(`${selector} {`)[1].split('}')[0];
    assert.match(rule(menuSelector), /width: max-content;/);
    assert.match(rule(menuSelector), /max-width: calc\(100vw - 2rem\);/);
    assert.match(rule(nameSelector), /white-space: nowrap;/);
    assert.match(rule(nameSelector), /text-overflow: ellipsis;/);
    assert.doesNotMatch(rule(nameSelector), /overflow-wrap: anywhere;/);
  }
  assert.match(
    source('shared.UI.NG/src/components/shell/Header.html'),
    /\[title\]="accountName\(\)"/,
  );
  assert.match(source('ui.EJS1/src/browser.ts'), /name\.title = user\.name \|\| user\.id;/);
});

test('P5 completion retains only matching hidden navigation descriptions and uses current descriptions on reveal', () => {
  const item = {
    id: 'users',
    label: 'Χρήστες',
    tooltip: 'Περιγραφή',
    url: '/bo/sys-users',
    children: [],
    order: 0,
    separatorBefore: false,
    dockBottom: false,
  };
  const previous = { id: 'users', label: 'Users', tooltip: 'Description' };
  assert.deepEqual(uiRetainNavigationDescription(item, false, previous), previous);
  assert.deepEqual(uiRetainNavigationDescription(item, true, previous), {
    id: 'users',
    label: 'Χρήστες',
    tooltip: 'Περιγραφή',
  });
  assert.deepEqual(
    uiRetainNavigationDescription(
      { ...item, id: 'principals', tooltip: undefined },
      false,
      previous,
    ),
    { id: 'principals', label: 'Χρήστες' },
  );
  assert.equal(Object.hasOwn(uiRetainNavigationDescription(item, true, previous), 'url'), false);
  assert.deepEqual(
    uiRetainNavigationDescription(item, false, { ...previous, url: '/old' }),
    previous,
  );
});

test('P5 completion shares singular and plural picture collection captions in both locales', () => {
  assert.equal(uiPictureCollectionCount(0, 'EN'), '0 pictures.');
  assert.equal(uiPictureCollectionCount(1, 'EN'), '1 picture.');
  assert.equal(uiPictureCollectionCount(2, 'EN'), '2 pictures.');
  assert.equal(uiPictureCollectionCount(0, 'EL'), '0 φωτογραφίες.');
  assert.equal(uiPictureCollectionCount(1, 'EL'), '1 φωτογραφία.');
  assert.equal(uiPictureCollectionCount(2, 'EL'), '2 φωτογραφίες.');
});

test('EJS1 recovery statuses use the canonical English and Greek dictionary', async () => {
  const { multilingual } = await import('../../dist/multilingual/ui-language.js');
  for (const message of [
    'Checking EJS1 page resources…',
    'EJS1 recovery is incomplete. Retry when the UI host is available.',
  ]) {
    assert.equal(multilingual('EN', []).status(message), message);
    assert.notEqual(multilingual('EL', []).status(message), message);
  }
});
