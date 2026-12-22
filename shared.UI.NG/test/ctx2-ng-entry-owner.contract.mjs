/** G3B2A: Angular Entry mounts the one existing native Entry business owner. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  Ctx2UiRoot,
  Ctx2UiEntryPageRuntime,
  Ctx2UiSurfaceRuntime,
} from '../../shared.UI/dist/index.js';
const source = (p) => readFileSync(new URL('../src/' + p, import.meta.url), 'utf8');
const opts = { clientKind: 'ng-entry-native', clientVersion: '1', runtimeMode: 'test' };
const ID = '123e4567-e89b-42d3-a456-426614174000';
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function mounted(
  root,
  { parent, host = 'page', entityKey = 'sys-applications', mode = 'edit' } = {},
) {
  const calls = [];
  const runtime = new Ctx2UiEntryPageRuntime(root, entityKey, undefined, {
    invocation: { purpose: mode, recordId: ID },
    host,
    parent,
    enableUpdate: true,
    permissions: { update: true },
    resourcePort: {
      async request(req) {
        calls.push(req);
        if (req.kind === 'sysbo.entry')
          return {
            id: ID,
            name: 'NG Entry',
            enabled: true,
            __surfaceCapabilities: { update: true },
          };
        if (req.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
        throw Error('Unexpected ' + req.kind);
      },
    },
  });
  for (let i = 0; i < 100 && runtime.level.state.entry.loading; i++) await tick();
  assert.equal(runtime.level.state.entry.loading, false, String(runtime.level.state.entry.error));
  return { runtime, calls };
}

test('G3B2A EntryContext has native physical owner, exact parent and one business-runtime binding', () => {
  const t = source('components/sys-bo/entry/EntryContext.ts');
  assert.match(t, /bindNative\(/);
  assert.match(t, /runtime\.content/);
  assert.match(t, /root\.context\.getNode\(runtime\.levelPath\)\s*!==\s*runtime\.surface\.level/);
  assert.match(t, /parent\.level\.getChild\('level'\)\s*===\s*runtime\.surface\.level/);
  assert.match(t, /root\.context\.subscribe\(\s*runtime\.surface\.level,\s*'deleting'/);
  assert.match(t, /this\.releasePresentation\(\)/);
  assert.match(t, /get presentationExpressionContext\(/);
  assert.doesNotMatch(
    t,
    /\bUiEntryPageRuntime\b/,
    'native Entry must not import the old Page owner',
  );
  assert.doesNotMatch(t, /new\s+ContextTreeRuntime\s*\(/);
});

test('R8 semantic Entry links opt into the existing page router only for page-target invocations', () => {
  const context = source('components/sys-bo/entry/EntryContext.ts');
  const field = source('components/sys-bo/entry/EntryLayoutFieldComponent.html');
  const collection = source('components/sys-bo/entry/EntryLayoutCollectionComponent.ts');
  const owner = readFileSync(
    new URL('../../ui.NG1/src/app/ng-native-page-owner.ts', import.meta.url),
    'utf8',
  );
  const app = readFileSync(
    new URL('../../ui.NG1/src/app/app.component.ts', import.meta.url),
    'utf8',
  );
  assert.match(
    field,
    /\(click\)="entry\.followEntryLink\(\$event, target\.entityKey, target\.id, field\.field\)"/,
  );
  const follow = context.slice(
    context.indexOf('  followEntryLink('),
    context.indexOf('  viewRelatedEntry('),
  );
  assert.match(follow, /control\.invocation\.presentation\.entryLinkTarget === 'page'/);
  assert.match(follow, /!this\.nativeCurrent\(\)/);
  assert.match(follow, /!this\.surfaces\?\.canReadEntity\(entityKey\)/);
  assert.match(
    follow,
    /return;\s*\}\s*event\.preventDefault\(\);\s*this\.viewRelatedEntry\(entityKey, recordId, \{\s*callerField:\s*field\s*\}\)/,
  );
  assert.match(collection, /this\.entry\.viewRelatedEntry\(/);
  assert.match(
    owner,
    /ownAccount\s*\?\s*\{\s*fieldToolsVisible: false,\s*entryLinkTarget: 'page' as const\s*\}/,
  );
  assert.match(owner, /ownAccount\s*\?\s*\{\s*accountRecord: true\s*\}/);
  assert.match(
    app,
    /!event\.defaultPrevented[\s\S]*?this\.navigateUiPage\(`\$\{url\.pathname\}\$\{url\.search\}\$\{url\.hash\}`\)/,
  );
});

test('R1 related-collection Inspect reaches only the physical node through authorized NG1 debugger', () => {
  const entry = source('components/sys-bo/entry/EntryContext.ts');
  assert.match(entry, /uiEntryRelatedCollectionsInspectPath\(this\.runtime\.levelPath\)/);
  assert.match(entry, /this\.nativeCurrent\(\)/);
  assert.match(entry, /this\.inspectorAllowed\(\)/);
  const app = readFileSync(
    new URL('../../ui.NG1/src/app/app.component.ts', import.meta.url),
    'utf8',
  );
  const handler = app.match(
    /protected inspectEntryField\(event: Event\): void \{([\s\S]*?)\n {2}\}/,
  )?.[1];
  assert.ok(handler, 'NG1 authorized inspect event handler exists');
  assert.match(handler, /!this\.debuggerAllowed\(\)/);
  const regex = handler.match(/!\/(\^ctx[^\n]*?)\/\.test\(\s*path,?\s*\)/)?.[1];
  assert.ok(regex, 'NG1 path allowlist is present');
  const allowed = new RegExp(regex);
  assert.equal(allowed.test('ctx.ui.level.data.relatedCollections'), true);
  assert.equal(allowed.test('ctx.ui.level.level.data.relatedCollections'), true);
  assert.equal(allowed.test('ctx.ui.level.data.current.name'), true);
  assert.equal(allowed.test('ctx.ui.level.state.fields.name'), true);
  assert.equal(allowed.test('ctx.ui.level.data.relatedCollections.licenses'), false);
  assert.equal(allowed.test('ctx.ui.level.data.referenceCatalogueStatus'), false);
  assert.equal(allowed.test('ctx.api.foo.data.relatedCollections'), false);
});

test('R1 related List icon-only Refresh exposes localized tooltip and accessible name', () => {
  const html = source('components/sys-bo/entry/EntryLayoutCollectionComponent.html');
  const refresh = html.match(
    /<button\s+[\s\S]*?class="manatos-list-btn manatos-entry-related-refresh"[\s\S]*?<\/button>/,
  )?.[0];
  assert.ok(refresh, 'related List refresh button must exist');
  assert.match(
    source('components/sys-bo/entry/EntryLayoutCollectionComponent.ts'),
    /language = injectEntryPresentationLanguage\(\)/,
  );
  assert.match(refresh, /\[attr\.title\]="uiText\('EntryRefreshRelatedEntries', language\(\)\)"/);
  assert.match(
    refresh,
    /\[attr\.aria-label\]="uiText\('EntryRefreshRelatedEntries', language\(\)\)"/,
  );
  assert.doesNotMatch(html, /data-entry-related-empty-refresh/);
  assert.match(html, /\[hidden\]="hideEmptyViews\(\)"/);
});

test('Related collection header separates the centered mode from the trailing tool group', () => {
  const html = source('components/sys-bo/entry/EntryLayoutCollectionComponent.html');
  const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
  const tools = header.slice(header.indexOf('class="manatos-entry-related-tools"'));
  assert.ok(header.indexOf('<strong>') < header.indexOf('#modeSelector'));
  assert.ok(
    header.indexOf('#modeSelector') < header.indexOf('class="manatos-entry-related-tools"'),
  );
  assert.doesNotMatch(tools, /#modeSelector/);
  assert.ok(
    tools.indexOf('manatos-entry-related-refresh') < tools.indexOf('manatos-entry-related-views'),
  );
  assert.ok(
    tools.indexOf('manatos-entry-related-views') < tools.indexOf('data-entry-related-inspect'),
  );
  const css = readFileSync(
    new URL('../../shared.UI/src/pages/entities/StatusPresentation.css', import.meta.url),
    'utf8',
  );
  assert.match(
    css,
    /\.manatos-entry-related-tools\s*\{[^}]*flex: none;[^}]*margin-inline-start: auto;/,
  );
  assert.match(
    css,
    /\.manatos-entry-related-header > \.manatos-multi-view-selector\s*\{[^}]*flex: 1 1 auto;[^}]*justify-content: center;[^}]*margin-inline-start: 0;/,
  );
});

test('Angular collection presenter reuses canonical keyboard/outside policy and starts expanded', () => {
  const t = source('components/sys-bo/entry/EntryLayoutCollectionEditorComponent.ts');
  assert.match(t, /expanded = signal\(true\)/);
  assert.doesNotMatch(t, /expanded\.set\(true\)/);
  assert.match(t, /uiCollectionEditorKeyboardAction\(event, element, draft\.canAccept\)/);
  assert.match(t, /uiCollectionEditorShouldCancelOutside\(event, element, draft\.modified,/);
  assert.match(t, /this\.overlays\.owns\(element, target\)/);
  assert.match(
    t,
    /if \(draft\?\.isConnected && this\.model\(\)\?\.draft\) focusUiCollectionItem\(draft\)/,
  );
  assert.match(
    source('components/sys-bo/entry/EntryPopupHost.ts'),
    /if \(uiCollectionEditorOwnsKey\(event\)\) return/,
  );
  assert.match(
    source('components/sys-bo/fields/FormField.html'),
    /manatos-form-field-issues text-danger/,
  );
});

test('Round2 Angular EntryPageHost requires one genuine physical CTX2 owner', () => {
  const t = source('components/sys-bo/entry/EntryPageHost.ts');
  assert.match(t, /nativeRoot\s*=\s*input/);
  assert.match(t, /nativeRuntime\s*=\s*input/);
  assert.match(t, /nativeParent\s*=\s*input/);
  assert.match(t, /if\s*\(!root\s*\|\|\s*!runtime\)/);
  assert.match(t, /this\.entry\.bindNative\(/);
  assert.doesNotMatch(t, /this\.entry\.open\(/);
  assert.match(t, /parent\.levelPath\s*!==\s*this\.parentLevelPath\(\)/);
});

test('G3B2A Angular Entry renders real native expression context, not raw legacy CTX mirror', () => {
  const context = source('components/sys-bo/entry/EntryContext.ts');
  const field = source('components/sys-bo/entry/EntryLayoutFieldComponent.ts');
  assert.match(context, /this\.runtime\.presentationExpressionContext/);
  assert.match(context, /expressionContext:\s*this\.presentationExpressionContext/);
  assert.match(field, /this\.entry\.presentationExpressionContext/);
  assert.doesNotMatch(field, /this\.entry\.contextTree/);
});

test('G3C native nested operations and live startup require exact physical owners', () => {
  const t = source('components/sys-bo/entry/EntryContext.ts');
  const m = source('runtime/surfaces/uiSurfaceManager.ts');
  assert.match(t, /nativePictureOwner\(\)/);
  assert.match(t, /isNativeSurfaceCurrent\(root, runtime\.surface\)/);
  assert.match(t, /owner\.acceptCreatedReference\(field, entityKey, record\)/);
  assert.match(m, /new Ctx2UiEntryPageRuntime\(/);
  assert.match(m, /bindNgNativeSemanticPopupOwner/);
  const startup = readFileSync(
    new URL('../../ui.NG1/src/app/app.component.ts', import.meta.url),
    'utf8',
  );
  assert.match(startup, /new\s+Ctx2ApplicationState\(/);
  assert.doesNotMatch(startup, /new\s+ApplicationState\(/);
});

test('A2 Angular page and popup use one existing CTX2 Save runtime', () => {
  const host = source('components/sys-bo/entry/EntryPageHost.ts');
  const ctx = source('components/sys-bo/entry/EntryContext.ts');
  assert.match(
    ctx,
    /save\(handoff\?: UiEntrySaveHandoff\):\s*Promise[^\n]*\{\s*const runtime = this\.actionRuntime\(\);\s*if \(runtime\) return runtime\.save\(handoff\)/,
  );
  assert.match(
    ctx,
    /resumeSave\(handoff\?: UiEntrySaveHandoff\):\s*Promise[^\n]*\{\s*const runtime = this\.actionRuntime\(\);\s*if \(runtime\) return runtime\.resumeSave\(handoff\)/,
  );
  assert.match(
    host,
    /const complete = \(record:[\s\S]*?await \(resume \? this\.entry\.resumeSave\(complete\) : this\.entry\.save\(complete\)\)/,
  );
  assert.doesNotMatch(host, /await this\.entry\.create\(\)/);
  assert.match(host, /this\.pendingSaveClose = action === 'save-close'/);
  assert.match(host, /const close = this\.pendingSaveClose/);
  assert.match(
    host,
    /if \(!record\) \{[\s\S]*?return;[\s\S]*?else if \(close\) this\.dismissed\.emit\('saved'\)/,
  );
  assert.match(host, /resume && this\.hostKind\(\) === 'page' && this\.recordId\(\) === 'new'/);
});

test('G3B2A genuine native Entry has physical original/current typed Field owner and business actions', async () => {
  const root = new Ctx2UiRoot(opts);
  let page;
  try {
    ({ runtime: page } = await mounted(root));
    assert.strictEqual(root.context.getNode(page.levelPath), page.surface.level);
    assert.equal(page.surface.level.getKind(), 'ui-level');
    const original = root.context.getNode(`${page.levelPath}.data.original`);
    const current = root.context.getNode(`${page.levelPath}.data.current`);
    assert.ok(original && current);
    const name = current.getChild('name');
    assert.equal(name.getKind(), 'field');
    assert.notStrictEqual(name, original.getChild('name'));
    await page.setField('name', 'Changed');
    assert.equal(name.getValue(), 'Changed');
    assert.equal(original.getChild('name').getValue(), 'NG Entry');
    assert.equal(page.level.data.current.name, 'Changed');
    assert.equal(page.level.state.fields.name?.dirty, true); // Existing Entry history policy is out of migration scope.
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('G3B2A same-path native replacement has a new owner and stale disposal cannot remove it', async () => {
  const root = new Ctx2UiRoot(opts);
  let first, second;
  try {
    first = (await mounted(root)).runtime;
    const old = first.surface.level;
    first.dispose();
    second = (await mounted(root)).runtime;
    assert.equal(first.levelPath, second.levelPath);
    assert.notStrictEqual(second.surface.level, old);
    first.dispose();
    assert.equal(second.isActive, true);
    assert.strictEqual(root.context.getNode(second.levelPath), second.surface.level);
  } finally {
    first?.dispose();
    second?.dispose();
    root.dispose();
  }
});

test('G3B2A physical parent node owns nested Popup Entry and closes child-first', async () => {
  const root = new Ctx2UiRoot(opts);
  let parent, page;
  try {
    parent = new Ctx2UiSurfaceRuntime(
      root,
      { host: 'page', kind: 'ng-test-parent', instanceId: 'ng-entry-parent' },
      ({ control, state, data }) => {
        control.addChild('invocation', undefined, null, 'ui-invocation').addChild('params', {});
        control.addChild('result', undefined, null, 'ui-result');
        state.addChild('value', 0);
        data.addChild('value', 0);
      },
    );
    page = (await mounted(root, { parent, host: 'popup' })).runtime;
    assert.strictEqual(parent.level.getChild('level'), page.surface.level);
    parent.dispose();
    assert.equal(parent.isActive, true);
    page.dispose();
    assert.equal(root.context.getNode(parent.levelPath), null);
  } finally {
    page?.dispose();
    parent?.dispose();
    root.dispose();
  }
});

test('G3B2A root disposal prevents late async Entry response from reattaching a retired owner', async () => {
  const root = new Ctx2UiRoot(opts);
  let resolve;
  const page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
    invocation: { purpose: 'edit', recordId: ID },
    resourcePort: { request: () => new Promise((done) => (resolve = done)) },
  });
  const path = page.levelPath;
  root.dispose();
  resolve({ id: ID, name: 'Late', enabled: true });
  await tick();
  await tick();
  assert.equal(page.isActive, false);
  assert.equal(root.context.getNode(path), null);
  page.dispose();
});

test('G3B2A foreign roots with identical semantic Entry paths remain physically distinct', async () => {
  const a = new Ctx2UiRoot(opts),
    b = new Ctx2UiRoot(opts);
  let pa, pb;
  try {
    pa = (await mounted(a)).runtime;
    pb = (await mounted(b)).runtime;
    assert.equal(pa.levelPath, pb.levelPath);
    assert.notStrictEqual(pa.surface.level, pb.surface.level);
    assert.notStrictEqual(a.context.getNode(pa.levelPath), pb.surface.level);
    assert.notStrictEqual(b.context.getNode(pb.levelPath), pa.surface.level);
    a.dispose();
    assert.equal(pb.isActive, true);
  } finally {
    pa?.dispose();
    pb?.dispose();
    a.dispose();
    b.dispose();
  }
});

test('G3B2A native create route retains separate Create mode and default-denied admission', async () => {
  const root = new Ctx2UiRoot(opts);
  const requests = [];
  const page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
    invocation: { purpose: 'create', recordId: 'new' },
    permissions: { create: true },
    resourcePort: {
      async request(req) {
        requests.push(req);
        if (req.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
        throw new Error('No create grant');
      },
    },
  });
  try {
    assert.equal(page.level.state.entry.mode, 'create');
    assert.equal(page.level.control.invocation.purpose, 'create');
    assert.equal(page.level.control.invocation.recordId, 'new');
    assert.equal(await page.create(), null);
    assert.equal(
      requests.some((req) => req.kind === 'sysbo.entry-save'),
      false,
      'Create requires explicit native and API grants',
    );
  } finally {
    page.dispose();
    root.dispose();
  }
});

test('R3 NG Entry split Save uses the shared footer policy and native action dispatch', () => {
  const host = source('components/sys-bo/entry/EntryPageHost.ts');
  const html = source('components/surfaces/SurfaceActions.html');
  assert.match(host, /uiEntryFooterActions\(/);
  assert.match(html, /data-surface-action="save-close"[^>]*requestSave\('save-close'\)/);
  assert.match(html, /data-surface-action="save"[^>]*requestSave\('save'\)/);
  assert.match(html, /\[manatosTransientMenu\]="saveAnchor"/);
});

test('R4 Angular Create handoff preserves the requested close or stay choice unless a notice requires attention', () => {
  const host = source('components/sys-bo/entry/EntryPageHost.ts');
  const popup = source('components/sys-bo/entry/EntryPopupHost.html');
  const manager = source('runtime/surfaces/uiSurfaceManager.ts');
  assert.match(
    host,
    /if \(creating\) \{\s*const notice = this\.entry\.level\(\)\?\.state\.entry\.saveNotice;\s*this\.saved\.emit\(\{ record, close: close && !notice, \.\.\.\(notice \? \{ notice \} : \{\}\) \}\);/,
  );
  assert.match(host, /this\.pendingSaveClose = action === 'save-close'/);
  assert.match(host, /const close = this\.pendingSaveClose;/);
  assert.match(popup, /\(saved\)="created\.emit\(\$event\)"/);
  assert.match(manager, /created\.subscribe\(\(\{ record, close \}\)/);
  assert.match(manager, /if \(accepted\) \{\s*if \(close\) dispose\(\)/);
});
