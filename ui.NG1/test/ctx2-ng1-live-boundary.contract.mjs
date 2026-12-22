/** Source contract for the otherwise Angular-only startup seam. Real AOT/browser
 * acceptance remains separate; these assertions prevent silent legacy fallback. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const app = source('../src/app/app.component.ts');
const html = source('../src/app/app.component.html');
const storage = source('../../shared.UI.NG/src/components/administration/StoragePageHost.ts');
const storageHtml = source('../../shared.UI.NG/src/components/administration/StoragePageHost.html');
const manager = source('../../shared.UI.NG/src/runtime/surfaces/uiSurfaceManager.ts');
const entry = source('../../shared.UI.NG/src/components/sys-bo/entry/EntryContext.ts');
const entryHost = source('../../shared.UI.NG/src/components/sys-bo/entry/EntryPageHost.ts');

test('NG1 application instantiates exactly one native CTX authority and original FlowRunner', () => {
  assert.match(app, /new Ctx2ApplicationState\(/);
  assert.doesNotMatch(app, /new ApplicationState\(|new ContextTreeRuntime\(/);
  assert.match(app, /new FlowRunner\(this\.state\.nativeRoot, this\.surfaces, this\.flowApi/);
  assert.match(app, /new NgNativePageOwner\(this\.state\.nativeRoot/);
  assert.doesNotMatch(html, /\[contextTree\]="state\.context"/);
});

test('original NG1 popup outlet receives exactly the native root and Page registration precedes auth Flow', () => {
  assert.match(html, /<manatos-surfaces-host\s+\[nativeRoot\]="state\.nativeRoot"/);
  assert.match(
    app,
    /register:\s*\(surface\)\s*=>\s*this\.surfaces\.registerNativeSurface\(this\.state\.nativeRoot,\s*surface\)/,
  );
  assert.match(app, /afterNextRender\(\s*\(\)\s*=>\s*\{\s*this\.syncNativePage\(\);/);
  assert.match(
    app,
    /this\.nativePageReady = true;[\s\S]*?this\.requestProtectedSignIn\(\);\s*if \(resetToken !== null\)/,
  );
  assert.match(
    app,
    /if \(change === 'runtime' \|\| change === 'platform'\) \{\s*apiTrafficHistory\.synchronizeScope\(\);\s*this\.queueNativePageSync\(\)/,
  );
});

test('NG1 template passes exact physical Page/List/Entry owners, never a legacy sibling', () => {
  assert.match(
    html,
    /@if \(displayedListRuntime\(\); as listRuntime\)\s*\{\s*@for \(ownedList of \[listRuntime\]; track ownedList\)[\s\S]*?<manatos-list-page-host[\s\S]*?\[nativeRoot\]="state\.nativeRoot"[\s\S]*?\[nativeRuntime\]="ownedList"/,
  );
  assert.match(
    html,
    /@if \(displayedEntryRuntime\(\); as entryRuntime\)\s*\{\s*@for \(ownedEntry of \[entryRuntime\]; track ownedEntry\)[\s\S]*?<manatos-entry-page-host[\s\S]*?\[nativeRuntime\]="ownedEntry"[\s\S]*?\[nativeParent\]="nativeEntryParent\(\)"/,
  );
  assert.match(
    app,
    /displayedListRuntime = computed\([\s\S]*?runtime\?\.isActive[\s\S]*?uiInvocationEntityKey\(runtime\.level\.control\.invocation\.entityName\) === entityKey[\s\S]*?root\.context\.getNode\(runtime\.levelPath\) === runtime\.surface\.level/,
  );
  assert.match(
    app,
    /displayedEntryRuntime = computed\([\s\S]*?runtime\?\.isActive[\s\S]*?runtime\.level\.control\.invocation\.recordId === route\.recordId[\s\S]*?root\.context\.getNode\(runtime\.levelPath\) === runtime\.surface\.level/,
  );
  assert.match(entryHost, /this\.entry\.bindNative\(root, runtime/);
  assert.match(entry, /parent\.level\.getChild\('level'\) === runtime\.surface\.level/);
  assert.match(
    entry,
    /parent\.level\.getChild\('control'\)\?\.getChild\('kind'\)\?\.getValue\(\) === 'list'/,
  );
});

test('Storage feature Popup captures manager-owned native binding only once per opening', () => {
  assert.match(
    storage,
    /this\.wizardOwner\.set\(root \? this\.surfaces\.nativePopupBinding\(root\) : null\)/,
  );
  assert.match(storage, /protected closeWizard\(\): void/);
  assert.match(storageHtml, /\[nativeParent\]="nativePopupBinding\(\)\?\.parent \?\? null"/);
  assert.match(storageHtml, /\[nativeOwnerBinder\]="nativePopupBinding\(\)\?\.bind \?\? null"/);
  assert.match(
    storageHtml,
    /\[nativeCloseChildren\]="nativePopupBinding\(\)\?\.closeChildren \?\? null"/,
  );
  assert.match(manager, /nativePopupBinding\(root: Ctx2UiRoot\)/);
  assert.match(manager, /const parent = parents\.requireDeepestAvailable\(\)/);
});

test('NG1 Page route checks effective API grants; no grant-independent Create or stale List projection', () => {
  assert.match(app, /grants\.read !== true/);
  assert.match(app, /grants\.create !== true/);
  assert.match(app, /nativeListRuntime\(\)\?\.isActive === true/);
  assert.match(app, /canCreate:\s*\(entityKey\)\s*=>\s*this\.canCreateEntry\(entityKey\)/);
  assert.match(
    app,
    /onCreateRequested:\s*\(entityKey\)\s*=>\s*this\.createEntryFromList\(entityKey\)/,
  );
  assert.match(app, /loadUiPlatformAuthorization\(/);
  assert.match(app, /this\.state\.applyPlatformAuthorization\(authorization\)/);
});

test('NG1 session restoration cannot open protected Sign In before the first physical Page', () => {
  assert.match(app, /private nativePageReady = false/);
  assert.match(app, /!this\.nativePageReady \|\|/);
  assert.match(app, /this\.nativePages\.activeSurface\?\.isActive !== true/);
  assert.match(app, /this\.surfaces\.isNativeOwner\(this\.state\.nativeRoot\)/);
  assert.match(app, /this\.nativePageReady = false;\s*this\.nativePages\.dispose\(\)/);
});

test('P4 NG1 localized navigation shares a projection and a hidden List retains its presented language', () => {
  assert.match(
    app,
    /visibleNavigation = computed\(\(\) => \{\s*this\.navigationRevision\(\);\s*this\.languageRevision\(\);/,
  );
  assert.match(
    app,
    /displayedListLanguage = linkedSignal[\s\S]*?this\.listPageEntityKey\(\)[\s\S]*?language \?\? previous\?\.value/,
  );
  assert.match(html, /<manatos-list-page-host[\s\S]*?\[language\]="displayedListLanguage\(\)"/);
});

test('P12 NG1 consumes the canonical connectivity status and retains but blocks unverified workspace presentation', () => {
  assert.match(app, /uiBootstrapHeaderStatus\(this\.bootstrap\(\)\)/);
  assert.match(
    app,
    /uiBootstrapRecoveryTransition\(\s*previous,\s*state,\s*this\.systemOutage\(\),\s*this\.sessionStatus\(\),\s*verified,?\s*\)/,
  );
  assert.match(
    app,
    /this\.setSessionStatus\('unverified'\);\s*this\.state\.setUserSession\('unverified'\)/,
  );
  assert.match(app, /this\.workspaceSuspended\(\) && this\.sessionStatus\(\) !== 'interrupted'/);
  assert.match(app, /this\.busy\.updateReconnection\(/);
  assert.match(html, /<manatos-shell\s+\[attr\.inert\]="reconnecting\(\) \? '' : null"/);
  assert.match(
    app,
    /workspacePresentationLanguage = linkedSignal[\s\S]*?this\.workspaceVerificationPending\(\) \? null : this\.currentLanguage\(\)/,
  );
  assert.match(
    html,
    /<manatos-surfaces-host[\s\S]*?\[currentLanguage\]="workspacePresentationLanguage\(\)"/,
  );
  assert.equal(
    (html.match(/\[attr\.inert\]="workspaceVerificationPending\(\) \? '' : null"/g) ?? []).length,
    2,
  );
  assert.equal(
    (
      html.match(
        /\[style\.display\]="workspaceVerificationPending\(\) && !reconnecting\(\) \? 'none' : null"/g,
      ) ?? []
    ).length,
    2,
  );
});

test('WR-07 NG1 retires the captured Page owners before fresh Sign In', () => {
  assert.doesNotMatch(html, /} @else \{\s*<manatos-page\s/);
  assert.doesNotMatch(html, /outageReSignInReady/);
  assert.match(app, /this\.workspaceRecovery\.captureOutage\(\)/);
  const outage = app.slice(
    app.indexOf('private enterSystemOutage('),
    app.indexOf('async retrySystemOutage('),
  );
  assert.doesNotMatch(outage, /setRuntimeUser\(null\)/);
  assert.match(app, /this\.workspaceRecovery\.finishOutage\(\)/);
  assert.match(app, /if \(transition === 'suspend-outage'\) \{\s*this\.enterSystemOutage\(\)/);
  assert.match(app, /await verifyUiReSignIn\(/);
});

test('F6 NG1 title follows the current canonical outage translation without rebuilding the workspace', () => {
  assert.match(app, /effect\(\(\) => this\.applyPageTitle\(\)\)/);
  assert.match(
    app,
    /private applyPageTitle\(\): void \{[\s\S]*?this\.systemOutage\(\)[\s\S]*?this\.multilingual\(\)\.SystemUnavailableTitle[\s\S]*?if \(document\.title !== title\) document\.title = title/,
  );
  const outage = app.slice(
    app.indexOf('private enterSystemOutage('),
    app.indexOf('async retrySystemOutage('),
  );
  assert.match(outage, /this\.applyPageTitle\(\)/);
  assert.doesNotMatch(outage, /document\.title\s*=/);
  assert.match(app, /await verifyUiProtectedNavigationSession\(/);
  const auth = source('../../shared.UI/src/browser/auth-client.ts');
  assert.match(
    auth,
    /matchesBrowserSession\(session, owner, method\) && isUiBrowserSessionFresh\(session\.expiresAt\)/,
  );
  assert.match(app, /registerUiBrowserSessionRecovery\([\s\S]*?uiMutationDispatchGeneration\(/);
});

test('F1 NG1 uses the existing interruption callback and native validity at mutation admission', () => {
  assert.match(
    app,
    /configureAccountRefresh\(\s*\(\) => this\.browserAuth\.session\(\),\s*\(\) => this\.interruptSession\(\)/,
  );
  assert.match(
    app,
    /uiMutationDispatchGeneration\([\s\S]*?this\.authGeneration,\s*this\.state\.hasVerifiedSession,/,
  );
});

test('Q2 NG1 diagnostic scope controls recording, debugger and detached CLI eligibility', () => {
  assert.match(app, /apiTrafficHistory\.registerScope\(/);
  assert.match(app, /uiBrowserDiagnosticScope\(/);
  assert.match(app, /return this\.diagnosticScope\(\)\.access === 'active'/);
  assert.match(app, /this\.setSessionStatus\('interrupted'\);\s*apiTrafficHistory\.clear\(\)/);
  assert.match(app, /this\.unregisterDiagnosticScope\(\)/);
  assert.match(html, /<manatos-debugger[\s\S]*?\[allowed\]="debuggerAllowed\(\)"/);
});

test('COM-04 NG1 automatic and manual outage recovery share the guarded host action', () => {
  assert.match(app, /transition === 'recover-outage'\) \{\s*void this\.retrySystemOutage\(true\)/);
  assert.match(
    app,
    /async retrySystemOutage\(verified = false\)[\s\S]*?if \(!this\.systemOutage\(\) \|\| this\.systemRetrying\(\)\) return;[\s\S]*?if \(!verified && !\(await this\.bootstrapRuntime\.retry\(\)\)\)/,
  );
  assert.match(
    app,
    /const pendingSignOut = this\.pendingSignOut;\s*if \(pendingSignOut\) await pendingSignOut;/,
  );
  assert.match(app, /if \(this\.pendingLogout \|\| this\.sessionStatus\(\) !== 'anonymous'\)/);
  assert.match(html, /OutageAccessSuspended/);
});

test('WR-07 NG1 confirmed outage uses capture then ordinary Sign In; transient recovery still verifies retained session', () => {
  const recovery = app.slice(
    app.indexOf('async retrySystemOutage('),
    app.indexOf('private readonly unsubscribeState'),
  );
  assert.match(
    recovery,
    /await this\.workspaceRecovery\.captureOutage\(\)[\s\S]*?await this\.browserAuth\.signOut\(\)[\s\S]*?this\.workspaceRecovery\.finishOutage\(\)[\s\S]*?this\.openSignIn\(\)/,
  );
  assert.doesNotMatch(recovery, /verifyReSignIn\(/);
  assert.doesNotMatch(app, /resumeLiveWorkspace|resumeSystemOutageWorkspace/);
  assert.match(app, /sessionRetired: async \(\) => \{[\s\S]*?await this\.signOut\(true, true\)/);
  assert.match(
    app,
    /await recoverUiRetainedSession\(\s*\(\) => this\.verifyReSignIn\(session, isCurrent, 'restoring'\)/,
  );
  assert.match(app, /uiBootstrapOutageCaption\(this\.bootstrap\(\)\)/);
  assert.match(html, /multilingual\(\)\[bootstrapOutageCaption\(\)\]/);
});

test('NG1 passive expiry and restore do not request ReSignIn; explicit actions do', () => {
  const interrupt = app.slice(
    app.indexOf('private interruptSession()'),
    app.indexOf('private tryOpenReSignInPopup()'),
  );
  const restore = app.slice(
    app.indexOf('private async restoreSession('),
    app.indexOf('private sessionFailureNotice('),
  );
  assert.doesNotMatch(interrupt + restore, /(?:tryOpen|open)ReSignInPopup\(|awaitReSignIn\(/);
  assert.match(restore, /this\.sessionStatus\(\) === 'interrupted' \|\|/);
  assert.match(app, /if \(this\.reSignInWait === waiting\) this\.tryOpenReSignInPopup\(\)/);
  assert.match(
    app,
    /intent === 'passive-expiry' \? Promise\.resolve\(false\) : this\.awaitReSignIn\(\)/,
  );
  assert.match(
    app,
    /protected navigateAccount\(\)[\s\S]*?this\.sessionStatus\(\) === 'interrupted'[\s\S]*?this\.tryOpenReSignInPopup\(\)/,
  );
});

test('WR-07 NG1 reconstructs the native Page navigation history, not a Popup substitute', () => {
  const op = app.slice(
    app.indexOf('private async openRecoveryPage('),
    app.indexOf('private beginWorkspaceDiscovery('),
  );
  assert.match(op, /this\.commitUiHistory\(path, true\)/);
  assert.match(op, /this\.workspaceRecovery\.recordPage\(path\)/);
  assert.match(op, /this\.reconcileListEntryNavigation\(path\)/);
  assert.match(op, /this\.syncNativePage\(undefined, true\)/);
});
