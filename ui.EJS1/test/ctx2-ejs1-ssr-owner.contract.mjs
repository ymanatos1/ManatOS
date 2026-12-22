/**
 * Phase 3 characterization for the EJS1 anonymous SSR owner.
 * This runs the ORIGINAL shared shell/rendering functions against both state
 * implementations. Express/EJS HTTP integration remains a separate gate.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
  Ctx2ApplicationState,
  createTransientUiStateRuntime,
  createUiPageContext,
  getUiPlatforms,
  isUiEntityPageRoute,
  resolveUiPageRoute,
  uiPageStylesheetUrl,
  uiPageTitle,
  UI_NOT_FOUND_PAGE,
  UI_NOT_FOUND_PAGE_PRESENTATION,
  renderUiPage,
  resolveUiPlatformIdentity,
} from '../../shared.UI/dist/index.js';
import { ApplicationState } from '../../shared.UI/dist/legacy-oracle.js';
import { NodeUiPageContentSource } from '../../shared.UI/dist/node/index.js';
import {
  renderPage as renderPageComponent,
  renderPageHost,
  renderPlatformSelector,
  renderPrimaryNavigation,
  renderWorkspaceNavigation,
  renderHeader,
  renderHeaderStatus,
  renderFooter,
  renderShell,
  renderWorkspace,
  renderDebugger,
} from '../../shared.UI.EJS/dist/index.js';

function oldState() {
  return new ApplicationState('EJS', '1', createTransientUiStateRuntime());
}
function nativeState() {
  return new Ctx2ApplicationState('EJS', '1', createTransientUiStateRuntime());
}
const language = (state) => state.currentLanguageId.toUpperCase();

function resolveSsrRoute(state, pathname) {
  const requested = resolveUiPageRoute(pathname, state.company, language(state));
  // The original EJS1 SSR policy: no protected business/admin screen pre-auth.
  const route =
    isUiEntityPageRoute(requested) || requested?.kind === 'administration'
      ? resolveUiPageRoute('/', state.company)
      : requested;
  return { requested, route };
}

async function renderOriginalFragments(state, pathname) {
  const { requested, route } = resolveSsrRoute(state, pathname);
  const page = route?.page ?? UI_NOT_FOUND_PAGE;
  const presentation = route?.presentation ?? UI_NOT_FOUND_PAGE_PRESENTATION;
  const context = Object.freeze({
    ...(route
      ? createUiPageContext(route, state.company, language(state))
      : {
          company: state.company,
          requestPath: pathname,
        }),
    auth: { anonymous: false },
  });
  const pageHtml = route
    ? await renderUiPage(new NodeUiPageContentSource(), page, context)
    : '<section class="not-found">Page not found</section>';
  const platform =
    state.currentPlatformId === null
      ? null
      : resolveUiPlatformIdentity(state.currentPlatformId, language(state));
  const pageMarkup = renderPageComponent({
    language: language(state),
    presentation,
    content: renderPageHost({ html: pageHtml }),
  });
  const shell = renderShell({
    language: language(state),
    header: renderHeader({
      versionLabel: state.versionLabel,
      status: renderHeaderStatus({
        uiLabel: 'EJS UI',
        versionLabel: state.versionLabel,
        apiStatus: 'checking',
      }),
      actions: renderPlatformSelector({
        current: platform,
        platforms: getUiPlatforms(language(state)),
        navigation: state.platformNavigation,
      }),
    }),
    primaryNavigation: renderPrimaryNavigation({
      items: state.primaryNavigation,
      languages: state.languages,
      developerItems: state.debugMenu,
      currentLanguage: state.currentLanguage,
      fontScalePercent: state.preferences.fontScalePercent,
      debuggerAllowed: false,
    }),
    workspaceNavigation: renderWorkspaceNavigation({
      items: state.workspaceNavigation,
      pathname,
      language: language(state) === 'EL' ? 'EL' : 'EN',
    }),
    workspaceNavigationAvailable: false,
    workspace: renderWorkspace({ content: pageMarkup }),
    debugger: renderDebugger(),
    footer: renderFooter({
      language: language(state),
      companyShortName: state.company.shortName,
      companyName: state.company.name,
      versionLabel: state.versionLabel,
    }),
  });
  return {
    status: requested ? 200 : 404,
    route: route?.path ?? null,
    title: route ? uiPageTitle(route) : 'Page not found',
    stylesheet: uiPageStylesheetUrl(page),
    context,
    pageHtml,
    shell,
  };
}

test('EJS1 SSR production factory selects only the native CTX2 owner', () => {
  const app = readFileSync(fileURLToPath(new URL('../src/app.ts', import.meta.url)), 'utf8');
  assert.match(
    app,
    /function createInitialApplicationState\(runtimeMode: string\): Ctx2ApplicationState\s*\{/,
  );
  assert.match(
    app,
    /return new Ctx2ApplicationState\('EJS', '1', createTransientUiStateRuntime\(\), runtimeMode\)/,
  );
  assert.doesNotMatch(app, /\bnew\s+ApplicationState\s*\(/);
  assert.match(app, /const state = createInitialApplicationState\(uiEnvironment\)/);
  assert.match(app, /finally\s*\{\s*state\.destroy\(\)/);
  assert.match(app, /auth:\s*\{\s*anonymous:\s*false\s*\}/);
  assert.match(app, /workspaceNavigationAvailable:\s*false/);
});

test('native request-local SSR owner preserves all observed shell getters', () => {
  const old = oldState();
  const native = nativeState();
  try {
    for (const property of [
      'company',
      'versionLabel',
      'tagline',
      'currentLanguageId',
      'currentLanguage',
      'currentPlatformId',
      'currentPlatform',
      'languages',
      'preferences',
      'platformNavigation',
      'primaryNavigation',
      'workspaceNavigation',
      'debugMenu',
    ])
      assert.deepStrictEqual(native[property], old[property], property);
    assert.equal(native.nativeRoot.context, native.context);
    assert.notEqual(native.context, old.context);
  } finally {
    old.destroy();
    native.destroy();
  }
});

test('canonical anonymous SSR routes and rendered original shell HTML match', async () => {
  const old = oldState();
  const native = nativeState();
  try {
    for (const path of [
      '/',
      '/company',
      '/privacy',
      '/terms',
      '/documentation',
      '/platform',
      '/platform/protocrm',
      '/platform/panoptes',
      '/bo/sys-users',
      '/bo/sys-users/new',
      '/configuration',
      '/system-settings',
      '/not-found',
    ]) {
      const before = await renderOriginalFragments(old, path);
      const after = await renderOriginalFragments(native, path);
      assert.deepStrictEqual(after, before, `SSR policy/render mismatch at ${path}`);
      if (path === '/not-found') assert.equal(after.status, 404);
      if (path.startsWith('/bo/') || path === '/configuration' || path === '/system-settings') {
        assert.equal(after.status, 200, 'existing protected route retains HTTP status');
        assert.equal(after.route, '/', 'existing protected route SSRs anonymous Home');
        assert.equal(after.context.auth.anonymous, false);
      }
      assert.doesNotMatch(after.shell, /accessToken|refreshToken|Bearer [a-z]/i);
    }
  } finally {
    old.destroy();
    native.destroy();
  }
});

test('two simultaneous request states own distinct roots and isolated transitions', () => {
  const a = nativeState();
  const b = nativeState();
  try {
    assert.notEqual(a, b);
    assert.notEqual(a.context, b.context);
    assert.notEqual(a.nativeRoot, b.nativeRoot);
    a.selectLanguage('EL');
    assert.equal(a.currentLanguageId.toUpperCase(), 'EL');
    assert.equal(b.currentLanguageId.toUpperCase(), 'EN');
    a.destroy();
    assert.throws(() => a.currentPlatformId, /disposed/i);
    assert.equal(b.currentLanguageId.toUpperCase(), 'EN');
    assert.ok(b.primaryNavigation.length);
  } finally {
    a.destroy();
    b.destroy();
  }
});

test('failed SSR work can release native request owner in finally', async () => {
  let state;
  await assert.rejects(async () => {
    state = nativeState();
    try {
      throw Error('simulated template error');
    } finally {
      state.destroy();
    }
  }, /simulated template error/);
  assert.throws(() => state.currentPlatformId, /disposed/i);
});
