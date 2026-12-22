/**
 * Step 15G0 — permanent first-party caller inventory and future cutover gate.
 *
 * These are actual EJS1/NG1 *live browser host* files, not EJS0 or tests.
 * EJS and NG1 may independently cut over. A per-frontend, explicit
 * REQUIRE flag makes this suite RED until that frontend's atomic native
 * owner/Popup/Flow/Entry/List wiring is implemented. Do not mock it green.
 *
 * A source inventory is only a guardrail; actual business and owner behavior
 * is tested in the companion 15G0 runtime contract suite. This test does not
 * claim Angular, DOM, SSR or authenticated HTTP acceptance.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../');
const file = (path) => readFileSync(resolve(repo, path), 'utf8');
const contains = (source, expression, what) =>
  assert.match(source, expression, `Missing active first-party ${what} contract`);

function detectWiring(kind) {
  const main = file(kind === 'ejs' ? 'ui.EJS1/src/browser.ts' : 'ui.NG1/src/app/app.component.ts');
  const entry = file(
    kind === 'ejs'
      ? 'shared.UI.EJS/src/components/entry/EntryPageHost.ts'
      : 'shared.UI.NG/src/components/sys-bo/entry/EntryContext.ts',
  );
  const list = file(
    kind === 'ejs'
      ? 'shared.UI.EJS/src/components/list/ListPageHost.ts'
      : 'shared.UI.NG/src/components/sys-bo/list/ListContext.ts',
  );
  const popup = file(
    kind === 'ejs'
      ? 'shared.UI.EJS/src/components/common/popups/PopupBase.ts'
      : 'shared.UI.NG/src/components/common/popups/PopupBase.ts',
  );
  // EJS PopupBase can render either owner after G2C; only the LIVE manager
  // invocation establishes which tree the running browser actually uses.
  const root = file('shared.UI/src/runtime/ctx2-application-state.ts');
  const nativeList = file('shared.UI.EJS/src/components/list/Ctx2ListPageHost.ts');
  // NG1 can contain both compile-time compatibility branches in its library.
  // Only the LIVE app template + Page coordinator identify active runtime authority.
  const mainHtml = kind === 'ng' ? file('ui.NG1/src/app/app.component.html') : '';
  const ngPage = kind === 'ng' ? file('ui.NG1/src/app/ng-native-page-owner.ts') : '';
  const ngRoot = /new\s+Ctx2ApplicationState\s*\(/.test(main);
  return {
    kind,
    main,
    entry,
    list,
    popup,
    root,
    legacy: {
      root: /new\s+ApplicationState\s*\(/.test(main),
      flow: /new\s+FlowRunner\s*\(\s*(?:this\.)?state\.context\s*,/.test(main),
      entry:
        kind === 'ejs'
          ? /mountEntryPageHost\s*\(/.test(main)
          : /<manatos-entry-page-host[\s\S]*?\[contextTree\]="state\.context"/.test(mainHtml),
      list:
        kind === 'ejs'
          ? /mountListPageHost\s*\(/.test(main)
          : /<manatos-list-page-host[\s\S]*?\[contextTree\]="state\.context"/.test(mainHtml),
      popup:
        kind === 'ejs'
          ? // The manager now supports both owners, but LIVE browser startup selects
            // only the legacy context until the coordinated frontend cutover.
            /new\s+EjsUiSurfaceManager\s*\(\s*state\.context\s*,/.test(main)
          : /<manatos-surfaces-host[\s\S]*?\[contextTree\]="state\.context"/.test(mainHtml),
    },
    native: {
      root: /new\s+Ctx2ApplicationState\s*\(/.test(main),
      flow:
        kind === 'ng'
          ? ngRoot && /new\s+FlowRunner\s*\(\s*this\.state\.nativeRoot\s*,/.test(main)
          : /new\s+FlowRunner\s*\(\s*(?:this\.)?state\.(?:nativeRoot|ctx2Root)\s*,/.test(main),
      entry:
        kind === 'ejs'
          ? /new\s+Ctx2UiEntryPageRuntime\s*\(/.test(main) &&
            /mountCtx2EntryPageHost\s*\(/.test(main)
          : /new\s+Ctx2UiEntryPageRuntime\s*\(/.test(ngPage) &&
            /displayedEntryRuntime\s*=\s*computed\([\s\S]*?this\.nativeEntryRuntime\(\)[\s\S]*?runtime\?\.isActive[\s\S]*?root\.context\.getNode\(runtime\.levelPath\) === runtime\.surface\.level/.test(
              main,
            ) &&
            /@if \(displayedEntryRuntime\(\); as entryRuntime\)\s*\{\s*@for \(ownedEntry of \[entryRuntime\]; track ownedEntry\)\s*\{\s*<manatos-entry-page-host[^>]*\[nativeRuntime\]="ownedEntry"/.test(
              mainHtml,
            ),
      list:
        kind === 'ejs'
          ? /mountCtx2ListPageHost\s*\(/.test(main) &&
            /new\s+Ctx2UiListRuntime\s*\(/.test(nativeList)
          : /new\s+Ctx2UiListRuntime\s*\(/.test(ngPage) &&
            /displayedListRuntime\s*=\s*computed\([\s\S]*?this\.nativeListRuntime\(\)[\s\S]*?runtime\?\.isActive[\s\S]*?root\.context\.getNode\(runtime\.levelPath\) === runtime\.surface\.level/.test(
              main,
            ) &&
            /@if \(displayedListRuntime\(\); as listRuntime\)\s*\{\s*@for \(ownedList of \[listRuntime\]; track ownedList\)[\s\S]*?<manatos-list-page-host[^>]*\[nativeRuntime\]="ownedList"/.test(
              mainHtml,
            ),
      popup:
        kind === 'ejs'
          ? /new\s+EjsUiSurfaceManager\s*\(\s*state\.(?:nativeRoot|ctx2Root)\s*,/.test(main)
          : /<manatos-surfaces-host\s+\[nativeRoot\]="state\.nativeRoot"/.test(mainHtml) &&
            /new\s+Ctx2UiPopupRuntime\s*\(/.test(popup),
    },
  };
}

for (const [kind, name] of [
  ['ejs', 'EJS1'],
  ['ng', 'NG1'],
]) {
  test(`15G0 ${name} live boot, Flow and five first-party host boundaries are inventoried`, () => {
    const x = detectWiring(kind);
    contains(
      x.main,
      /new\s+(?:ApplicationState|Ctx2ApplicationState)\s*\(/,
      `${name} application boot`,
    );
    contains(x.main, /new\s+FlowRunner\s*\(/, `${name} authentication Flow`);
    contains(x.main, /dirtyEntryInUiChain\s*\(/, `${name} dirty-close consumer`);
    contains(x.entry, /acknowledgeUIViewRendered\s*\(/, `${name} real renderer acknowledgement`);
    for (const area of ['root', 'flow', 'entry', 'list', 'popup']) {
      assert.notEqual(
        x.legacy[area],
        x.native[area],
        `${name} ${area}: must have one identifiable legacy/native owner, never both or neither`,
      );
    }
    if (kind === 'ejs' && /createEjsPopupOwner\s*\(/.test(x.popup)) {
      // The SAME manager may prepare both owner types, but each call takes one
      // exclusive runtime branch. It cannot supply a legacy CTX shadow to CTX2.
      const manager = file('shared.UI.EJS/src/components/surfaces/EjsUiSurfaceManager.ts');
      contains(
        manager,
        /context\s+instanceof\s+Ctx2UiRoot/,
        'exclusive native EJS manager selection',
      );
      contains(
        manager,
        /context:\s*this\.legacyContext\(\)/,
        'exclusive legacy EJS manager selection',
      );
      contains(manager, /nativeRoot\s*,\s*nativeParent/, 'physical EJS Popup parent selection');
    }
    // Before its coherent cutover, the active application must NOT combine a
    // native Flow with legacy popups or a native app root with legacy renderer.
    const first = x.native.root;
    assert.ok(
      ['flow', 'entry', 'list', 'popup'].every((area) => x.native[area] === first),
      `${name} contains a mixed CTX2/legacy authority; stop before cutover`,
    );
  });
  test(`15G0 ${name} opt-in RED native cutover acceptance`, () => {
    const x = detectWiring(kind);
    const enabled = process.env[`MANATOS_CTX2_G0_REQUIRE_${name}`] === '1';
    if (!enabled) {
      // No browser-AOT acceptance implied; this is strictly a source guard.
      // Verify inventory without asserting production migration completed.
      assert.equal(Object.keys(x.legacy).length, 5);
      return;
    }
    assert.ok(
      Object.values(x.native).every(Boolean),
      `${name} is not yet atomically connected to Ctx2UiRoot + native Flow/Entry/List/Popup (Step 15G2/G3)`,
    );
  });
}

test('15G0 shared source exposes one native owner, native inspection and native Flow storage without building a second engine', () => {
  const root = file('shared.UI/src/runtime/ctx2-ui-root.ts');
  const inspect = file('shared.UI/src/debugger/ctx-inspection.ts');
  const flow = file('shared.UI/src/flows/flowRunner.ts');
  contains(root, /export\s+class\s+Ctx2UiRoot\b/, 'already-built native root');
  contains(
    inspect,
    /export\s+function\s+createCtx2DebuggerContext\s*\(/,
    'already-built native debugger',
  );
  contains(flow, /NativeFlowStorage/, 'existing native Flow storage');
  contains(flow, /Ctx2UiRoot/, 'existing Flow native dispatch');
});
