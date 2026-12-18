import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const hosts = ['../../ui.NG1/src/app/app.component.ts', '../../ui.EJS1/src/browser.ts'];

for (const path of hosts) {
  test(`${path} defers explicit logout until the shared decision`, () => {
    const text = source(path);
    const signOut = text.slice(
      text.indexOf('function signOut(') >= 0
        ? text.indexOf('function signOut(')
        : text.indexOf('async signOut('),
    );
    const guard = signOut.indexOf('if (!approved &&');
    const continuation = signOut.indexOf('dirtyClose.requestExit(');
    const mutate = signOut.indexOf(
      path.includes('ui.NG1') ? 'this.pendingLogout = true' : 'accountSession.signOut()',
    );
    assert.ok(guard > -1);
    assert.ok(continuation > guard);
    assert.ok(mutate > continuation);
  });
}

for (const path of hosts) {
  test(`${path} delegates native unload and internal host navigation to the same coordinator`, () => {
    const text = source(path);
    assert.match(text, /dirtyClose\.requestHostNavigation\(/);
    assert.match(text, /dirtyClose\.protectUnload\(/);
    assert.doesNotMatch(text, /approvedHostUnload/);
    assert.match(
      text,
      /anchor\.matches\('\.brand\[href="\/"\]'\)[\s\S]{0,250}navigateHostRoute\(url\.href\)/,
    );
  });
  test(`${path} confirms a platform switch before mutating platform selection`, () => {
    const text = source(path);
    const start = text.indexOf('selectPlatform(platformId: string | null, approved = false)');
    assert.ok(start >= 0);
    const end = text.indexOf(path.includes('ui.NG1') ? '\n  }\n' : '\n}\n', start);
    assert.ok(end > start);
    const method = text.slice(start, end);
    const mutation = method.indexOf('state.selectPlatform(platformId)');
    const guard = method.indexOf('dirtyClose.requestExit(');
    assert.ok(guard >= 0 && mutation > guard);
    const samePlatform = method.indexOf('currentPlatformId');
    assert.ok(samePlatform >= 0 && samePlatform < guard);
  });
}

for (const path of hosts) {
  test(`${path} supplies the effective runtime to the shared dirty-close report`, () => {
    const owner = path.includes('ui.NG1') ? 'this.state.nativeRoot' : 'state.nativeRoot';
    const page = path.includes('ui.NG1') ? 'this.nativeEntryRuntime()' : 'mountedNativeEntryPage';
    const text = source(path);
    assert.ok(text.includes(`const page = ${page};`));
    assert.ok(
      text.replace(/\s/g, '').includes(`entryPageDirtyClosePresentation(${owner},language,page,`),
    );
    assert.match(text, /entryPageDirtyClosePresentation\([\s\S]{0,500}openSavedEntryPage\(/);
  });
}

test('Page dirty-close presentation uses the owning runtime for the current report', () => {
  const helper = source('../../shared.UI/src/runtime/surface/entry-dirty-level.ts');
  assert.match(helper, /entryDirtyClosePresentation\(level, language, root, current\)/);
  assert.match(helper, /entryDirtyClosePresentation\(current\(\), language, root\)/);
});

test('Entry Popup managers supply the owning CTX2 root to the shared dirty-close report', () => {
  const ng = source('../../shared.UI.NG/src/runtime/surfaces/uiSurfaceManager.ts');
  const ejs = source('../../shared.UI.EJS/src/components/surfaces/EjsUiSurfaceManager.ts');
  assert.match(
    ng,
    /entryDirtyClosePresentation\(\s*level,\s*config\.currentLanguage\?\.id\?\.toLowerCase\(\) === 'el' \? 'EL' : 'EN',\s*root,/,
  );
  assert.match(ejs, /entryDirtyClosePresentation\(current, this\.language\(\), this\.context,/);
});

for (const path of hosts) {
  test(`${path} reconciles the exact committed Create directly to its requested destination`, () => {
    const text = source(path);
    const ng = path.includes('ui.NG1');
    const start = text.indexOf(
      ng ? 'protected openSavedEntryPage(' : 'function openSavedEntryPage(',
    );
    assert.ok(start >= 0);
    const end = text.indexOf(
      ng ? '\n  protected closeEntryPage(' : '\nfunction dirtyEntryPresentation(',
      start,
    );
    assert.ok(end > start);
    const handoff = text.slice(start, end);
    assert.match(handoff, ng ? /!this\.signedIn\(\)/ : /!accountSession\.authenticated/);
    assert.match(handoff, /!page\?\.isActive/);
    assert.match(handoff, /route(?:\?)?\.recordId !== 'new'/);
    assert.match(handoff, /route\.entityKey !== entityKey/);
    assert.match(handoff, /entryRestoredCreate\(page\.level, true\)\?\.record\.id !== record\.id/);
    const reconcile = handoff.indexOf('navigateUiPage(path, true, false, true, notice)');
    assert.ok(reconcile > -1, 'same authorized record needs no redundant session verification');
    assert.match(
      handoff,
      /const path = close && !notice \? listPath : `\$\{listPath\}\/\$\{encodeURIComponent\(record\.id\)\}`;/,
    );
    assert.equal(
      (handoff.match(/navigateUiPage\(/g) ?? []).length,
      1,
      'one navigation; never mount a replacement Entry before Save and Close',
    );
    if (ng) {
      assert.match(
        source('../../ui.NG1/src/app/app.component.html'),
        /\(saved\)="\s*openSavedEntryPage\(route\.entityKey, \$event\.record, \$event\.notice, \$event\.close\)\s*"/,
      );
      assert.match(
        source('../../shared.UI.NG/src/components/sys-bo/entry/EntryPageHost.ts'),
        /if \(creating\) \{\s*const notice = this\.entry\.level\(\)\?\.state\.entry\.saveNotice;\s*this\.saved\.emit\(\{ record, close: close && !notice, \.\.\.\(notice \? \{ notice \} : \{\}\) \}\);/,
      );
    } else {
      assert.match(
        text,
        /onCreated: \(record, close, notice\) => \{\s*if \(candidate\.isActive\) openSavedEntryPage\(nextEntry\.entityKey, record, notice, close\)/,
      );
    }
  });
}

test('EJS1 dirty-close captures the presented Entry during browser history navigation', () => {
  const text = source('../../ui.EJS1/src/browser.ts');
  const start = text.indexOf('function dirtyEntryPresentation()');
  const end = text.indexOf('\nfunction entryHasUnsavedChanges()', start);
  assert.ok(start >= 0 && end > start);
  const presentation = text.slice(start, end);
  assert.match(presentation, /resolveUiPageRoute\(presentedPagePath, state\.company\)/);
  assert.match(presentation, /page === mountedNativeEntryPage/);
  assert.match(presentation, /window\.location\.pathname === route\.path/);
});

for (const path of hosts) {
  test(`${path} carries only explicit Discard approval into delayed navigation`, () => {
    const text = source(path);
    const ng = path.includes('ui.NG1');
    const start = text.indexOf(ng ? 'private navigateUiPage(' : 'function navigateUiPage(');
    const end = text.indexOf(
      ng ? '\n  private requestProtectedSignIn(' : '\n/** Open Sign In on demand',
      start,
    );
    assert.ok(start >= 0 && end > start);
    const navigation = text.slice(start, end);
    const guard = navigation.indexOf('!exitApproved &&');
    const verification = navigation.indexOf('await verifyUiProtectedNavigationSession(');
    assert.ok(guard >= 0 && verification > guard);
    assert.match(
      navigation,
      /const exitApproved = typeof approved === 'function' \? approved\(\) : approved;/,
    );
    assert.match(
      text,
      /captureDiscardApproval: \(\) => \{[\s\S]{0,200}captureEntryDiscardApproval\(/,
    );
    assert.match(
      navigation,
      /\(_discarded, approval, committed\) =>\s*(?:this\.)?navigateUiPage\(\s*url,\s*replace,\s*approval \?\? false,\s*committed === true,\s*initialSaveNotice,\s*historyMove,?\s*\)/,
    );
    assert.match(
      navigation,
      /navigateUiPage\(url, replace, approved, true, initialSaveNotice, historyMove\)/,
    );
    assert.match(
      navigation,
      /acceptingHistoryMove = \{[\s\S]{0,500}discardApproval: typeof approved === 'function' \? approved : undefined,/,
    );
    assert.match(
      text,
      /(?:this\.)?navigateUiPage\(destination, false, false, false, undefined, \{/,
    );
    assert.match(text, /(?:this\.)?signOut\(approval\?\.\(\) === true\)/);
    assert.match(text, /(?:this\.)?selectPlatform\(platformId, approval\?\.\(\) === true\)/);
  });
}

test('EJS1 releases an authorized departing Entry before awaiting destination or error markup', () => {
  const text = source('../../ui.EJS1/src/browser.ts');
  const refresh = text.slice(
    text.indexOf('async function refreshPagePresentation('),
    text.indexOf('\nfunction findNavigationItem('),
  );
  assert.match(
    refresh,
    /committedNavigation &&\s*revision === pagePresentationRevision &&\s*requestedPath === window\.location\.pathname &&\s*requestedPath !== presentedPagePath &&\s*mountedEntryPage/,
  );
  assert.match(refresh, /retireMountedEntryPage\(\);\s*renderSystemOutage\(\);/);
  assert.match(refresh, /if \(!immediateRenderer\) retireDepartingEntry\(\);/);
  assert.ok(
    refresh.indexOf('if (!immediateRenderer) retireDepartingEntry();') <
      refresh.indexOf('await renderUiPage(pageContentSource, page, pageContext)'),
  );
  assert.match(
    refresh,
    /retireDepartingEntry\(\);\s*try \{\s*html = await renderUiPage\(pageContentSource, UI_ERROR_PAGE,/,
  );
  assert.match(
    refresh,
    /revision !== pagePresentationRevision \|\|\s*requestedPath !== window\.location\.pathname/,
  );
  assert.match(
    text,
    /commitUiHistory\(target\.pathname \+ target\.search \+ target\.hash, replace\);[\s\S]{0,180}refreshPagePresentation\(false, initialSaveNotice, true\)/,
  );
  const retire = text.slice(
    text.indexOf('function retireMountedEntryPage('),
    text.indexOf('/** The same Page title-actions slot'),
  );
  assert.ok(
    retire.indexOf('mountedNativeEntryPage = null;') <
      retire.indexOf('authSurfaceHost.closeDescendants('),
  );
  assert.ok(
    retire.indexOf('authSurfaceHost.closeDescendants(') < retire.indexOf('previousEntry.destroy()'),
  );
});

test('EJS1 never exposes a retired Entry template and remounts on history return or verified recovery', () => {
  const text = source('../../ui.EJS1/src/browser.ts');
  assert.match(
    text,
    /!mountedNativeEntryPage\?\.isActive &&\s*document\.querySelector\('\[data-manatos-page\] \[data-entry-page-host\]'\) !== null/,
  );
  assert.match(text, /systemOutage \|\|\s*suspended \|\|\s*hasRetiredEntryPresentation\(\) \|\|/);
  assert.match(
    text,
    /if \(!leaving\) return;\s*void refreshPagePresentation\(false, undefined, true\)/,
  );
  assert.match(
    text,
    /onClosed: \(\) => \{[\s\S]{0,1400}if \(!accountSession\.authenticated \|\| restoringHistoryMove \|\| acceptingHistoryMove\) return;\s*if \(window\.location\.pathname !== presentedPagePath \|\| hasRetiredEntryPresentation\(\)\)\s*void refreshPagePresentation\(false, undefined, true\)/,
  );
});

for (const path of hosts) {
  test(`${path} validates navigation and authentication ownership before processing session verification`, () => {
    const text = source(path);
    const ng = path.includes('ui.NG1');
    const start = text.indexOf(ng ? 'private navigateUiPage(' : 'function navigateUiPage(');
    const end = text.indexOf(
      ng ? '\n  private requestProtectedSignIn(' : '\n/** Open Sign In on demand',
      start,
    );
    const navigation = text.slice(start, end);
    const verification = navigation.indexOf('await verifyUiProtectedNavigationSession(');
    const interrupt = navigation.indexOf(
      ng ? 'this.interruptSession()' : 'accountSession.interrupt()',
      verification,
    );
    assert.ok(verification > 0 && interrupt > verification);
    const guard = navigation.slice(verification, interrupt);
    assert.match(guard, /!ownsNavigation\(\)/);
    assert.match(
      guard,
      /(?:this\.authGeneration|accountSession\.verificationGeneration) !== authGeneration/,
    );
    const suspension = guard.indexOf(
      ng
        ? 'this.blockForTransportFailure(verification.error)'
        : 'accountSession.blockForTransportFailure(verification.error)',
    );
    assert.ok(suspension > guard.indexOf('!== authGeneration'));
    assert.match(
      guard,
      /verification\.status === 'unverified'\) \{[\s\S]*?blockForTransportFailure\(verification\.error\);\s*return;\s*\}/,
    );
    assert.match(guard, /verification\.status === 'interrupted'/);
    assert.match(navigation, /state\.nativeRoot\.sessionGeneration === sessionGeneration/);
    assert.match(
      navigation,
      /if \(!ownsNavigation\(\) \|\| !(?:this\.signedIn\(\)|accountSession\.authenticated)\) return;/,
    );
    assert.match(
      navigation,
      /if \(ownsNavigation\(\) && (?:this\.authGeneration|accountSession\.verificationGeneration) === authGeneration\)/,
    );
  });
}

for (const path of hosts) {
  const ng = path.includes('ui.NG1');
  const text = source(path);
  const history = text.slice(
    text.indexOf('handlePopState(): void {'),
    text.indexOf(
      ng
        ? '\n  /**\n   * Header and recovery entry point.'
        : "\nwindow.addEventListener('popstate', handlePopState)",
    ),
  );
  const navigation = text.slice(
    text.indexOf(ng ? 'private navigateUiPage(' : 'function navigateUiPage('),
    text.indexOf(ng ? '\n  private requestProtectedSignIn(' : '\n/** Open Sign In on demand'),
  );
  test(`${path} restores the cursor before submitting protected history to the ordinary navigation gate`, () => {
    assert.match(history, /restoring\.index !== targetIndex/);
    assert.match(history, /restoring\.revision === (?:this\.)?protectedNavigationRevision/);
    assert.match(history, /restoring\.resume\(restoring\.offset\);/);
    assert.match(history, /restoring\.offset \+= step;[\s\S]{0,150}window\.history\.go\(step\)/);
    assert.match(
      history,
      /const guarded =[\s\S]{0,450}isUiProtectedPageRoute\(resolveUiPageRoute\(/,
    );
    assert.match(
      history,
      /const resume = \(offset: number\) => \{[\s\S]{0,700}navigateUiPage\(destination, false, false, false, undefined, \{/,
    );
    assert.match(
      history,
      /restoringHistoryMove = \{ index: sourceIndex, revision, offset: delta, resume \};\s*window\.history\.go\(delta\)/,
    );
    assert.doesNotMatch(history, /dirtyClose\.requestExit\(/);
    assert.match(navigation, /historyMove\.sourceIndex !== (?:this\.)?uiHistoryIndex/);
    assert.match(
      navigation,
      /historyMove\.sessionGeneration !== (?:this\.)?state\.nativeRoot\.sessionGeneration/,
    );
    assert.match(
      navigation,
      /protectedRoute \|\|\s*\(historyMove !== undefined && (?:this\.sessionStatus\(\)|accountSession\.status) === 'interrupted'\)/,
    );
    assert.match(
      navigation,
      /acceptingHistoryMove = \{[\s\S]{0,500}window\.history\.go\(historyMove\.offset\)/,
    );
    const departure = history.lastIndexOf(
      ng ? 'this.reconcileListEntryNavigation(' : 'void refreshPagePresentation(',
    );
    assert.ok(departure > history.indexOf('if (guarded)'));
  });
  test(`${path} accepts a history replay only for its exact verified owner, target and current exit state`, () => {
    const replay = history.slice(
      history.indexOf('const matchesReplay ='),
      history.indexOf('const revision ='),
    );
    assert.match(replay, /accepted\.index === targetIndex/);
    assert.match(replay, /accepted\.destination === destination/);
    assert.match(replay, /accepted\.revision === (?:this\.)?protectedNavigationRevision/);
    assert.match(
      replay,
      /accepted\.sessionGeneration === (?:this\.)?state\.nativeRoot\.sessionGeneration/,
    );
    assert.match(
      replay,
      /accepted\.authGeneration === (?:this\.authGeneration|accountSession\.verificationGeneration)/,
    );
    assert.match(replay, /(?:this\.sessionStatus\(\)|accountSession\.status) === 'authenticated'/);
    assert.match(replay, /!entrySaveBlocksClose\(/);
    assert.match(replay, /ownsReplay &&\s*!accepted\.resume/);
    assert.match(history, /if \(abandonReplay\) \{\s*accepted\.resume\?\.\(\);\s*return;/);
    assert.match(
      replay,
      /accepted\.discardApproval\?\.\(\) === true \|\| !(?:this\.)?entryHasUnsavedChanges\(\)/,
    );
    assert.match(
      text,
      /onClosed: \(\) => \{[\s\S]{0,250}restoringHistoryMove\.resume = \(\) => \{\}/,
    );
  });
}
