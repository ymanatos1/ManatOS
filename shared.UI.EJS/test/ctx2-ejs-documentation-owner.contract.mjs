import { ApplicationState } from '@manatos/shared-ui/legacy-oracle';
/** G2B2 preparatory contract: detached Documentation consumes either one app owner. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Ctx2ApplicationState, createMemoryUiStateRuntime } from '@manatos/shared-ui';
import { DocumentationPopupManager } from '../dist/components/documentation/DocumentationPopupManager.js';

const source = (name) =>
  readFileSync(new URL(`../src/components/documentation/${name}`, import.meta.url), 'utf8');

test('detached Documentation Host is typed for native CTX2 application owners', () => {
  for (const name of ['DocumentationPopup.ts', 'DocumentationPopupManager.ts']) {
    const text = source(name);
    assert.match(text, /type Ctx2ApplicationState/);
    assert.match(text, /state: Ctx2ApplicationState;/);
    assert.doesNotMatch(text, /state: ApplicationState \|/);
    assert.doesNotMatch(text, /new ContextTreeRuntime|\.context\.root\(/);
  }
});

for (const Cls of [ApplicationState, Ctx2ApplicationState]) {
  test(`${Cls.name} Documentation retains original language, saved-page and preference owner APIs`, () => {
    const state = new Cls('EJS', '1', createMemoryUiStateRuntime());
    const manager = new DocumentationPopupManager({
      mainWindow: {},
      windowNamePrefix: 'doc-test',
      state,
      attachRequested: () => {},
    });
    const changes = [];
    const stop = state.subscribe((change) => changes.push(change));
    try {
      assert.strictEqual(manager.options.state, state);
      assert.equal(state.company.name.length > 0, true);
      assert.equal(typeof state.versionLabel, 'string');
      state.selectLanguage('EL');
      assert.equal(state.currentLanguage.id, 'el');
      state.rememberDocumentationPage({ path: 'doc/reference', anchor: 'intro' });
      assert.equal(state.documentationRememberedPages[0]?.path, 'doc/reference');
      state.saveDocumentationWindowPlacement(null);
      assert.ok(changes.includes('language'));
    } finally {
      stop();
      manager.destroy();
      state.destroy();
    }
  });
}

test('a retired native Documentation owner cannot retain an active CTX2 root', () => {
  const state = new Ctx2ApplicationState('EJS', '1', createMemoryUiStateRuntime());
  const root = state.nativeRoot;
  const manager = new DocumentationPopupManager({
    mainWindow: {},
    windowNamePrefix: 'doc-test',
    state,
    attachRequested: () => {},
  });
  assert.strictEqual(state.context, root.context);
  manager.destroy();
  state.destroy();
  assert.throws(() => root.currentPlatformId, /disposed|retired|closed/i);
});
