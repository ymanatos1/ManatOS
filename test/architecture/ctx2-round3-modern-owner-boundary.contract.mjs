import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '../..');
const sharedUi = resolve(src, 'shared.UI/dist/index.js');
const ejs = resolve(src, 'shared.UI.EJS/dist/index.js');
const shared = resolve(src, 'shared/dist/index.js');
const modernShared = resolve(src, 'shared/dist/modern.js');
const sharedContext2 = resolve(src, 'shared/dist/context2/index.js');
const forbiddenFiles = [
  /\/legacy-oracle\.js$/,
  /\/legacy-reactivity\.js$/,
  /\/legacy-popup-reactivity\.js$/,
  /\/application-state\.js$/,
  /\/components\/entry\/EntryRuntime\.js$/,
  /\/components\/list\/ListPageRuntime\.js$/,
  /\/popups\/popup-runtime\.js$/,
  /\/runtime\/surface\/host-(?:level-)?runtime\.js$/,
  /\/components\/list\/ListPageHost\.js$/,
  /\/components\/surfaces\/PopupPresenterRuntime\.js$/,
  /\/shared\/dist\/context\/context-tree-runtime\.js$/,
  /\/shared\/dist\/context\/ctx-eval-environment\.js$/,
  /\/shared\/dist\/expressions\/evaluator\.js$/,
];
const importPattern = /(?:\bfrom\s*|\bimport\s*\(|\bimport\s*)['"]([^'"]+)['"]/g;
function moduleDeps(file) {
  const contents = readFileSync(file, 'utf8');
  const refs = [...contents.matchAll(importPattern)].map((m) => m[1]);
  return refs.flatMap((ref) => {
    if (ref.startsWith('.')) return [resolve(dirname(file), ref)];
    if (ref === '@manatos/shared-ui') return [sharedUi];
    if (ref === '@manatos/shared') return [shared];
    if (ref === '@manatos/shared/modern') return [modernShared];
    if (ref === '@manatos/shared/context2') return [sharedContext2];
    if (ref === '@manatos/shared-ui-ejs') return [ejs];
    if (ref === '@manatos/shared-ui/legacy-oracle')
      return [resolve(src, 'shared.UI/dist/legacy-oracle.js')];
    return [];
  });
}
function reachable(entry) {
  const visited = new Set(),
    pending = [entry];
  while (pending.length) {
    const path = pending.pop();
    if (visited.has(path)) continue;
    visited.add(path);
    for (const next of moduleDeps(path)) pending.push(next);
  }
  return visited;
}

test('modern Shared.UI entrypoint exposes native owners but not historical owner values', async () => {
  const mod = await import('../../shared.UI/dist/index.js');
  for (const symbol of [
    'Ctx2ApplicationState',
    'Ctx2UiEntryPageRuntime',
    'Ctx2UiListRuntime',
    'Ctx2UiPopupRuntime',
    'Ctx2UiSurfaceRuntime',
  ])
    assert.equal(typeof mod[symbol], 'function', symbol);
  for (const symbol of [
    'ApplicationState',
    'UiEntryPageRuntime',
    'UiListPageRuntime',
    'UiPopupRuntime',
    'UiHostLevelRuntime',
    'UiReactivityRuntime',
    'PopupReactivity',
  ])
    assert.equal(Object.hasOwn(mod, symbol), false, symbol);
});
test('old CTX owners remain importable only via explicit historical oracle', async () => {
  const mod = await import('../../shared.UI/dist/legacy-oracle.js');
  for (const symbol of [
    'ApplicationState',
    'UiEntryPageRuntime',
    'UiListPageRuntime',
    'UiPopupRuntime',
    'UiHostLevelRuntime',
    'UiReactivityRuntime',
    'PopupReactivity',
    'observePopupExpressionErrors',
  ])
    assert.equal(typeof mod[symbol], 'function', symbol);
});
test('modern Shared.UI graph excludes old UI CTX owners (shared core isolated in Round 4)', () => {
  const got = reachable(sharedUi);
  assert.ok(got.size > 180, `expected compiled graph, got ${got.size}`);
  for (const file of got)
    assert.ok(
      !forbiddenFiles.some((pattern) => pattern.test(file.replaceAll('\\', '/'))),
      `legacy module reachable: ${file}`,
    );
});
test('modern EJS graph excludes old UI CTX owners (shared core isolated in Round 4)', () => {
  const got = reachable(ejs);
  assert.ok(got.size > 300, `expected compiled graph, got ${got.size}`);
  for (const file of got)
    assert.ok(
      !forbiddenFiles.some((pattern) => pattern.test(file.replaceAll('\\', '/'))),
      `legacy module reachable: ${file}`,
    );
});
test('legacy EJS factory modules are not exported from the modern EJS barrel', () => {
  const index = readFileSync(resolve(src, 'shared.UI.EJS/src/index.ts'), 'utf8');
  assert.doesNotMatch(
    index,
    /['"]\.\/components\/(?:list\/ListPageHost|surfaces\/PopupPresenterRuntime)\.js['"]/,
  );
  assert.match(index, /ListPresentationHost\.js/);
});
test('native Popup declaration policy and historical Popup observer are separate', () => {
  const modern = readFileSync(resolve(src, 'shared.UI/src/popups/popup-reactivity.ts'), 'utf8');
  const old = readFileSync(resolve(src, 'shared.UI/src/popups/legacy-popup-reactivity.ts'), 'utf8');
  assert.match(modern, /popupReactiveExpressions/);
  assert.doesNotMatch(
    modern,
    /UiReactivityRuntime|\bContextTreeRuntime\b|observePopupExpressionErrors/,
  );
  assert.match(old, /class PopupReactivity|observePopupExpressionErrors/);
});
test('modern EJS owners require physical CTX2 roots and do not instantiate old owners', () => {
  for (const rel of [
    'components/surfaces/EjsUiSurfaceManager.ts',
    'components/common/popups/PopupBase.ts',
    'components/entry/EntryPopupHost.ts',
    'components/entry/EntryPageHost.ts',
    'components/entry/picture/PictureEditorPopup.ts',
    'components/list/ListPopupHost.ts',
  ]) {
    const code = readFileSync(resolve(src, 'shared.UI.EJS/src', rel), 'utf8');
    assert.doesNotMatch(
      code,
      /new (?:UiEntryPageRuntime|UiListPageRuntime|UiPopupRuntime|UiHostLevelRuntime|ContextTreeRuntime)\b/,
      rel,
    );
    assert.match(code, /Ctx2/, rel);
  }
});
