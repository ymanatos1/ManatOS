/** Round 1 regression gates for the real EJS1 browser's one native owner. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createRuntimeUserPermissions } from '@manatos/shared/modern';

const sessionPermissions = (role, ids, entities = {}) =>
  createRuntimeUserPermissions(
    role,
    Object.fromEntries(ids.map((id) => [id, { platformAccess: true }])),
    entities,
  );
import {
  Ctx2ApplicationState,
  createTransientUiStateRuntime,
  isUiEntryPageRoute,
  isUiListPageRoute,
  resolveUiAccountEntryRoute,
  resolveUiPageRoute,
} from '../../shared.UI/dist/index.js';

const source = (name) =>
  readFileSync(fileURLToPath(new URL(`../src/${name}`, import.meta.url)), 'utf8');

test('EJS1 session binds only to an actual Ctx2ApplicationState', () => {
  const session = source('session-browser.ts');
  assert.match(session, /private readonly state: Ctx2ApplicationState\s*,/);
  assert.doesNotMatch(session, /\btype ApplicationState\b|\bApplicationState\s*\|/);
});

test('EJS1 Entry constructor never passes an undefined optional physical parent', () => {
  const browser = source('browser.ts');
  assert.match(browser, /\.\.\.\(parent\s*\?\s*\{\s*parent\s*\}\s*:\s*\{\s*\}\)/);
  assert.doesNotMatch(browser, /\{\s*parent,\s*host:\s*'page'/);
  assert.match(browser, /state\.context\.getNode\(parent\.levelPath\) !== parent\.level/);
});

test('EJS1 Account never retains a Users List as its physical parent', () => {
  // Exercise the real browser decision without bootstrapping its entire DOM.
  const browser = source('browser.ts');
  const start = browser.indexOf('  const nextEntry =');
  const end = browser.indexOf('  // Teardown is child-first', start);
  assert.ok(start >= 0 && end > start);
  const decision = browser.slice(start, end);
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const account = resolveUiAccountEntryRoute(resolveUiPageRoute('/account'), id);
  const edit = resolveUiPageRoute(`/bo/sys-users/${id}`);
  const create = resolveUiPageRoute('/bo/sys-users/new');
  const list = resolveUiPageRoute('/bo/sys-users');
  const principal = resolveUiPageRoute(`/bo/sys-principals/${id}`);
  assert.equal(account.entityKey, edit.entityKey);
  assert.equal(account.recordId, edit.recordId);
  assert.equal(account.path, '/account');
  const users = { entityKey: 'sys-users', nativeSurface: { isActive: true } };
  const inactive = { ...users, nativeSurface: { isActive: false } };
  for (const [route, mountedListPage, expectedRetention, expectedList] of [
    [account, users, false, null],
    [account, null, false, null],
    [edit, users, true, 'sys-users'],
    [create, users, true, 'sys-users'],
    [list, users, false, 'sys-users'],
    [principal, users, false, null],
    [edit, inactive, false, null],
    [edit, null, false, null],
  ]) {
    const result = runInNewContext(`${decision}\n({ keepParentList, nextEntityKey })`, {
      displayedPage: route.page,
      page: route.page,
      route,
      mountedListPage,
      isUiEntryPageRoute,
      isUiListPageRoute,
    });
    assert.equal(result.keepParentList, expectedRetention, route.path);
    assert.equal(result.nextEntityKey, expectedList, route.path);
  }
});

test('EJS1 browser and server construct only native application owners', () => {
  const browser = source('browser.ts');
  const app = source('app.ts');
  assert.match(
    browser,
    /new Ctx2ApplicationState\(\s*'EJS',\s*'1',\s*uiState,\s*document\.documentElement\.dataset\.uiEnvironment/,
  );
  assert.match(browser, /new EjsUiSurfaceManager\(\s*state\.nativeRoot\s*,/);
  assert.match(browser, /new Ctx2UiEntryPageRuntime\(state\.nativeRoot/);
  assert.match(
    app,
    /new Ctx2ApplicationState\('EJS', '1', createTransientUiStateRuntime\(\), runtimeMode\)/,
  );
  assert.doesNotMatch(
    browser + app,
    /\bnew\s+(ApplicationState|ContextTreeRuntime|UiEntryPageRuntime|UiListPageRuntime|UiPopupRuntime|UiHostLevelRuntime)\s*\(/,
  );
});

test('a native EJS1 session is backed by one physical CTX2 root', () => {
  const state = new Ctx2ApplicationState('EJS', '1', createTransientUiStateRuntime());
  try {
    assert.strictEqual(state.context, state.nativeRoot.context);
    assert.equal(state.nativeRoot.isReady, true);
  } finally {
    state.destroy();
  }
});

test('EJS1 production source contains no legacy CTX owner references', () => {
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const walk = (path) =>
    readdirSync(path, { withFileTypes: true }).flatMap((item) =>
      item.isDirectory()
        ? walk(`${path}/${item.name}`)
        : item.name.endsWith('.ts')
          ? [`${path}/${item.name}`]
          : [],
    );
  const legacy =
    /\b(?:ContextTreeRuntime|UiEntryPageRuntime|UiListPageRuntime|UiPopupRuntime|UiHostLevelRuntime|ApplicationState)\b/;
  for (const path of walk(root)) assert.doesNotMatch(readFileSync(path, 'utf8'), legacy, path);
});

test('COM-03 cached-page suspension preserves the live EJS1 session recovery owner', () => {
  const browser = source('browser.ts');
  const teardown = browser.slice(browser.indexOf('const onPageHide ='));
  assert.match(
    teardown,
    /if \(event\.persisted\) return;\s*unregisterSessionRecovery\(\);\s*settleReSignIn\(false\);/,
  );
  assert.equal((browser.match(/unregisterSessionRecovery\(\)/g) ?? []).length, 1);
});

test('EJS1 uncertain transport retains a dirty Entry and item draft until fresh same-owner verification', async () => {
  const { Ejs1BrowserSession } = await import('../dist/session-browser.js');
  const state = new Ctx2ApplicationState('EJS', '1', createTransientUiStateRuntime());
  const user = {
    id: 'outage-user',
    name: 'Outage User',
    role: 'Admin',
    permissions: sessionPermissions(
      'Admin',
      state.availablePlatforms.map((platform) => platform.id),
    ),
  };
  let connected = true;
  let verifiedUser = user;
  let verifiedMethod = 'password';
  let expired = false;
  let checks = 0;
  const auth = {
    settlePendingSignIn: async () => {},
    authorization: async () => {
      throw new Error('Obsolete authorization endpoint called');
    },
    session: async () => {
      checks++;
      return expired
        ? { status: 'anonymous' }
        : {
            status: 'authenticated',
            user: verifiedUser,
            authMethod: verifiedMethod,
            expiresAt: Date.now() + 60_000,
          };
    },
  };
  const session = new Ejs1BrowserSession(
    state,
    () => {},
    auth,
    () => connected,
  );
  try {
    await session.signedIn(user, 'password');
    assert.equal(session.authenticated, true);
    const generation = state.nativeRoot.sessionGeneration;
    const { Ctx2UiEntryPageRuntime } =
      await import('../../shared.UI/dist/components/entry/Ctx2EntryPageRuntime.js');
    let saves = 0;
    const record = {
      id: '123e4567-e89b-42d3-a456-426614174000',
      name: 'Owner Company',
      principalType: 'Company',
      parentId: null,
      rootId: null,
      enabled: true,
      __recordRevision: 'loaded',
      __surfaceCapabilities: { read: true, update: true },
      relatedCollections: {
        emailAddresses: {
          rows: [],
          total: 0,
          complete: true,
          writeAllowed: true,
          references: {},
          error: null,
        },
      },
    };
    const page = new Ctx2UiEntryPageRuntime(state.nativeRoot, 'sys-principals', undefined, {
      invocation: { purpose: 'edit', recordId: record.id },
      enableUpdate: true,
      enableCreate: true,
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry') return record;
          if (q.kind === 'sysbo.expression-function') return { value: null };
          if (q.kind === 'sysbo.entry-save') {
            saves++;
            throw new Error('Lost Save response');
          }
          throw new Error('Unexpected request: ' + q.kind);
        },
      },
    });
    for (
      let i = 0;
      i < 80 && (page.level.state.entry.loading || page.level.state.entry.calcsPending);
      i++
    )
      await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.level.state.entry.loading, false);
    await page.content.setField('enabled', false);
    assert.equal(page.content.beginCollectionItem('emailAddresses'), true);
    assert.equal(page.content.setCollectionItemField('address', 'pending@example.test'), true);
    const before = JSON.stringify(page.level.data);
    const observed = [];
    const unsubscribe = state.subscribe((change) => {
      if (change === 'runtime') observed.push(session.status);
    });
    try {
      connected = false;
      session.blockForTransportFailure();
      assert.ok(observed.length > 0);
      assert.ok(observed.every((status) => status === 'unverified'));
      assert.equal(session.authenticated, false);
      assert.equal(state.context.getNode('$user.fields.id.value').getValue(), user.id);
      assert.equal(page.isActive, true);
      assert.equal(session.preservesWorkspace, true);
      assert.equal(page.level.state.entry.dirty, true);
      assert.equal(JSON.stringify(page.level.data), before);
      await session.restore();
      assert.equal(session.status, 'unverified');
      connected = true;
      await session.restore();
      assert.equal(session.authenticated, true);
      assert.equal(state.nativeRoot.sessionGeneration, generation);
      assert.equal(JSON.stringify(page.level.data), before);
      assert.equal(page.level.state.entry.dirty, true);
      assert.equal(saves, 0);
      session.blockForTransportFailure();
      expired = true;
      await session.restore();
      assert.equal(session.status, 'interrupted');
      expired = false;
      assert.equal(session.authenticated, false);
      verifiedUser = { ...user, id: 'other-user' };
      await assert.rejects(session.verifyReSignIn(), /original account/);
      verifiedUser = user;
      verifiedMethod = 'google';
      await assert.rejects(session.verifyReSignIn(), /original account/);
      verifiedMethod = 'password';
      assert.equal(session.authenticated, false);
      assert.equal(page.isActive, true);
      const previousChecks = checks;
      await session.restore();
      assert.equal(session.status, 'interrupted');
      assert.equal(checks, previousChecks, 'a previously expired owner still needs ReSignIn');
      await assert.rejects(
        session.verifyReSignIn(undefined, () => false),
        /changed/,
      );
      assert.equal(session.authenticated, false);
      await session.verifyReSignIn();
      assert.equal(session.authenticated, true);
      assert.equal(state.nativeRoot.sessionGeneration, generation);
      assert.equal(page.isActive, true);
      assert.equal(JSON.stringify(page.level.data), before);
      assert.equal(page.level.state.entry.dirty, true);
      assert.ok(checks >= 4);
      assert.equal(page.content.cancelCollectionItem(), true);
      assert.equal(await page.save(), null);
      assert.equal(saves, 1);
      assert.equal(page.level.state.entry.blocked, true);
      session.blockForTransportFailure();
      await session.restore();
      assert.equal(session.authenticated, true);
      assert.equal(page.isActive, true);
      assert.equal(page.level.state.entry.dirty, true);
      assert.equal(await page.save(), null);
      assert.equal(saves, 1, 'recovery never replays an uncertain mutation');
      page.dispose();
    } finally {
      unsubscribe();
    }
  } finally {
    session.destroy();
    state.destroy();
  }
});

test('COM-05 EJS1 keeps uncertain or superseded session recovery blocked and refreshes the actual grants', async () => {
  const { Ejs1BrowserSession } = await import('../dist/session-browser.js');
  const { UiBrowserAuthError } = await import('../../shared.UI/dist/browser/auth-client.js');
  const state = new Ctx2ApplicationState('EJS', '1', createTransientUiStateRuntime());
  const user = { id: 'recovery-user', name: 'Owner', role: 'User' };
  let mode = 'healthy';
  let canRead = true;
  let finish;
  const snapshot = () => ({
    status: 'authenticated',
    user: {
      ...user,
      permissions: sessionPermissions('User', ['protocrm'], { 'sys-users': { read: canRead } }),
    },
    authMethod: 'password',
    expiresAt:
      mode === 'expired'
        ? Date.now() - 1
        : mode === 'malformed-expiry'
          ? Date.now() + 60_000.5
          : Date.now() + 60_000,
  });
  const auth = {
    settlePendingSignIn: async () => {},
    session: async () => {
      if (mode === 'unavailable')
        throw new UiBrowserAuthError('UI_HOST_UNAVAILABLE', 'Unavailable', 503);
      if (mode === 'invalid') return { ...snapshot(), user: { ...user, permissions: null } };
      if (mode === 'deferred')
        return new Promise((resolve) => {
          finish = resolve;
        });
      return snapshot();
    },
  };
  const session = new Ejs1BrowserSession(state, () => {}, auth);
  try {
    await session.signedIn(user);
    assert.equal(state.entityCapabilitiesFor('sys-users').read, true);
    session.blockForTransportFailure();
    mode = 'invalid';
    await session.restore();
    assert.equal(session.status, 'unverified');
    assert.equal(session.preservesWorkspace, true);
    mode = 'healthy';
    await session.restore();
    assert.equal(session.authenticated, true);
    session.blockForTransportFailure();
    mode = 'unavailable';
    await session.restore();
    assert.equal(session.status, 'unverified');
    assert.equal(session.preservesWorkspace, true);
    mode = 'deferred';
    const stale = session.restore();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(typeof finish, 'function');
    session.blockForTransportFailure();
    finish(snapshot());
    await stale;
    assert.equal(session.status, 'unverified');
    const before = state.nativeRoot.authorizationGeneration;
    const priorExpiry = state.nativeRoot.userSessionExpiresAt;
    const priorGrants = state.context.getNode('$user.permissions');
    mode = 'malformed-expiry';
    canRead = false;
    await session.restore();
    assert.equal(session.status, 'unverified');
    assert.equal(session.preservesWorkspace, true);
    assert.equal(state.nativeRoot.authorizationGeneration, before);
    assert.equal(state.nativeRoot.userSessionExpiresAt, priorExpiry);
    assert.strictEqual(state.context.getNode('$user.permissions'), priorGrants);
    mode = 'healthy';
    await session.restore();
    assert.equal(session.authenticated, true);
    assert.notEqual(state.entityCapabilitiesFor('sys-users').read, true);
    session.blockForTransportFailure();
    mode = 'expired';
    await session.restore();
    assert.equal(session.status, 'interrupted');
    assert.equal(session.authenticated, false);
    mode = 'healthy';
    await session.verifyReSignIn();
    assert.equal(session.authenticated, true);
  } finally {
    session.destroy();
    state.destroy();
  }
});

test('R4 EJS1 navigation uncertainty suspends the retained owner and requires fresh permissions to resume', async () => {
  const { Ejs1BrowserSession } = await import('../dist/session-browser.js');
  const { UiBrowserAuthError, verifyUiProtectedNavigationSession } =
    await import('../../shared.UI/dist/browser/auth-client.js');
  const { uiMutationDispatchGeneration } =
    await import('../../shared.UI/dist/bootstrap/ui-bootstrap-runtime.js');
  const state = new Ctx2ApplicationState('EJS', '1', createTransientUiStateRuntime());
  const user = { id: 'navigation-owner', name: 'Owner', role: 'User' };
  let canRead = true;
  let unavailable = false;
  const snapshot = () => ({
    status: 'authenticated',
    user: {
      ...user,
      permissions: sessionPermissions('User', ['protocrm'], { 'sys-users': { read: canRead } }),
    },
    authMethod: 'password',
    expiresAt: Date.now() + 60_000,
  });
  const auth = {
    session: async () => {
      if (unavailable) throw new UiBrowserAuthError('API_UNAVAILABLE', 'Unavailable', 503);
      return snapshot();
    },
    verifySession: async () => {
      throw new UiBrowserAuthError('API_UNAVAILABLE', 'Unavailable', 503);
    },
  };
  const session = new Ejs1BrowserSession(state, () => {}, auth);
  try {
    await session.signedIn(user);
    assert.equal(session.authenticated, true);
    assert.equal(state.entityCapabilitiesFor('sys-users').read, true);
    const generation = session.verificationGeneration;
    const ownerGeneration = state.nativeRoot.sessionGeneration;
    const result = await verifyUiProtectedNavigationSession(
      auth,
      session.identity,
      state.authenticationMethod,
    );
    assert.equal(result.status, 'unverified');
    session.blockForTransportFailure(result.error);
    assert.equal(session.authenticated, false);
    assert.equal(session.status, 'unverified');
    assert.equal(session.preservesWorkspace, true);
    assert.equal(session.verificationGeneration, generation + 1);
    assert.equal(state.nativeRoot.sessionGeneration, ownerGeneration);
    assert.equal(state.context.getNode('$user.session.status').getValue(), 'unverified');
    // Retain the old projection for the physical owner, but never admit its mutations.
    assert.equal(state.entityCapabilitiesFor('sys-users').read, true);
    const online = {
      ready: true,
      serverAlive: true,
      bootstrap: null,
      consecutiveFailures: 0,
      unavailable: false,
      suspect: false,
    };
    const dispatch = () =>
      uiMutationDispatchGeneration(
        online,
        session.status,
        false,
        session.logoutPending,
        session.verificationGeneration,
        state.hasVerifiedSession,
      );
    assert.equal(dispatch(), null);
    assert.equal(session.notice.retry, true);
    assert.match(session.notice.message, /API authentication service/);
    unavailable = true;
    await session.restore();
    assert.equal(session.status, 'unverified');
    assert.equal(session.preservesWorkspace, true);
    unavailable = false;
    canRead = false;
    await session.restore();
    assert.equal(session.authenticated, true);
    assert.equal(state.nativeRoot.sessionGeneration, ownerGeneration);
    assert.equal(state.entityCapabilitiesFor('sys-users').read, false);
    assert.equal(state.context.getNode('$user.session.status').getValue(), 'active');
    assert.equal(dispatch(), session.verificationGeneration);
    assert.equal(session.notice, null);
  } finally {
    session.destroy();
    state.destroy();
  }
});

test('EJS1 outage suppresses ordinary page work until styled Home recovery succeeds', () => {
  const browser = source('browser.ts');
  const retry = browser.slice(
    browser.indexOf('async function retrySystemOutage('),
    browser.indexOf('function revealPopupDebuggerPath('),
  );
  assert.ok(
    retry.indexOf('await workspaceRecovery!.captureOutage()') <
      retry.indexOf('await accountSession.revokeAfterOutage()'),
  );
  assert.ok(retry.indexOf('await refreshPagePresentation(true)') > -1);
  assert.ok(
    retry.indexOf('systemOutage = false') > retry.indexOf('await refreshPagePresentation(true)'),
  );
  assert.ok(retry.indexOf(".run('auth.signin')") > retry.indexOf('systemOutage = false'));
  const refresh = browser.slice(
    browser.indexOf('async function refreshPagePresentation('),
    browser.indexOf('function findNavigationItem('),
  );
  assert.match(refresh, /systemOutage && !requirePage/);
  // Required presentation applies to the actual requested Page, not just Home.
  assert.match(refresh, /requestedPath !== window\.location\.pathname/);
  assert.doesNotMatch(refresh, /window\.location\.pathname !== ['"]\/['"]/);
  assert.match(refresh, /!accountSession\.authenticated && accountSession\.status !== 'anonymous'/);
  assert.match(
    refresh,
    /if \(requirePage\) await pageContentHost\.waitUntilStyled\(displayedPage\)/,
  );
  assert.ok(
    refresh.indexOf('waitUntilStyled(displayedPage)') < refresh.indexOf('pageContentHost.present('),
  );
  assert.match(
    browser,
    /uiBootstrapRecoveryTransition\(\s*previousBootstrap,\s*bootstrap,\s*systemOutage,\s*accountSession\.status,\s*verified,?\s*\)/,
  );
  const latch = browser.slice(browser.indexOf("if (transition === 'suspend-outage')"));
  assert.ok(
    latch.indexOf('++pagePresentationRevision') <
      latch.indexOf('workspaceRecovery!.captureOutage()'),
  );
  assert.ok(
    latch.indexOf('systemOutage = true') < latch.indexOf('workspaceRecovery!.captureOutage()'),
  );
});

test('R2 real EJS1 session selects first authorized platform, preserves it on restore, and falls back on reauthentication', async () => {
  const { Ejs1BrowserSession } = await import('../dist/session-browser.js');
  const state = new Ctx2ApplicationState('EJS', '1', createTransientUiStateRuntime());
  const user = { id: 'scoped-user', name: 'Scoped', role: 'User' };
  let allowedPlatformIds = ['panoptes'];
  let sessionRequests = 0;
  const auth = {
    session: async () => {
      sessionRequests++;
      return {
        status: 'authenticated',
        user: { ...user, permissions: sessionPermissions(user.role, allowedPlatformIds) },
        authMethod: 'password',
        expiresAt: Date.now() + 60_000,
      };
    },
    authorization: async () => {
      throw new Error('Obsolete authorization endpoint called');
    },
  };
  const session = new Ejs1BrowserSession(state, () => {}, auth);
  try {
    state.selectPlatform('protocrm');
    await session.signedIn(user);
    assert.equal(session.authenticated, true);
    assert.equal(state.currentPlatformId, 'panoptes');
    assert.equal(sessionRequests, 1);
    const generation = state.nativeRoot.sessionGeneration;
    await session.restore();
    assert.equal(state.nativeRoot.sessionGeneration, generation);
    assert.equal(state.currentPlatformId, 'panoptes');
    session.interrupt();
    allowedPlatformIds = ['protocrm'];
    await session.verifyReSignIn();
    assert.equal(session.authenticated, true);
    assert.equal(state.currentPlatformId, 'protocrm');
    assert.ok(state.nativeRoot.sessionGeneration > generation);
    session.interrupt();
    allowedPlatformIds = [];
    await session.verifyReSignIn();
    assert.equal(session.authenticated, true);
    assert.equal(state.currentPlatformId, null);
    assert.equal(state.accountOnly, true);
    assert.equal(sessionRequests, 4);
  } finally {
    session.destroy();
    state.destroy();
  }
});

test('R2 EJS selector has no unauthorized or None option and is locked for zero or one platform', async () => {
  const { renderPlatformSelector } = await import('@manatos/shared-ui-ejs');
  const state = new Ctx2ApplicationState('EJS', '1', createTransientUiStateRuntime());
  try {
    const platforms = state.availablePlatforms;
    for (const available of [[], platforms.slice(0, 1)]) {
      const html = renderPlatformSelector({
        current: available[0] ?? null,
        platforms: available,
        navigation: null,
        allowNone: false,
      });
      assert.match(html, /disabled\s+data-platform-toggle/);
      assert.doesNotMatch(html, /data-platform-menu|data-platform-none|data-platform-id/);
    }
    const html = renderPlatformSelector({
      current: platforms[0],
      platforms,
      navigation: null,
      allowNone: false,
    });
    assert.doesNotMatch(html, /disabled\s+data-platform-toggle|data-platform-none/);
    for (const platform of platforms) assert.ok(html.includes(`data-platform-id="${platform.id}"`));
  } finally {
    state.destroy();
  }
});

test('platform changes reuse the session projection and stale reauthentication cannot replace it', async () => {
  const { Ejs1BrowserSession } = await import('../dist/session-browser.js');
  const state = new Ctx2ApplicationState('EJS', '1', createTransientUiStateRuntime());
  const user = { id: 'scoped-user', name: 'Scoped', role: 'User' };
  let requests = 0;
  let resolveSession;
  let deferred = false;
  const snapshot = () => ({
    status: 'authenticated',
    user: {
      ...user,
      permissions: sessionPermissions(user.role, ['protocrm', 'panoptes'], {
        'sys-users': { read: true },
        'sys-applications': { read: true },
        'sys-guards': { read: true },
      }),
    },
    authMethod: 'password',
    expiresAt: Date.now() + 60_000,
  });
  const auth = {
    session: async () => {
      requests++;
      return deferred
        ? new Promise((resolve) => {
            resolveSession = resolve;
          })
        : snapshot();
    },
    authorization: async () => {
      throw new Error('Obsolete authorization endpoint called');
    },
  };
  const session = new Ejs1BrowserSession(state, () => {}, auth);
  try {
    await session.signedIn(user);
    assert.equal(state.currentPlatformId, 'protocrm');
    const permissions = state.context.getNode('$user.permissions');
    assert.equal(state.entityCapabilitiesFor('sys-users').read, true);
    assert.equal(state.entityCapabilitiesFor('sys-applications').read, true);
    assert.deepEqual(state.entityCapabilitiesFor('sys-guards'), {});
    state.selectPlatform('panoptes');
    assert.equal(state.entityCapabilitiesFor('sys-users').read, true);
    assert.equal(state.entityCapabilitiesFor('sys-guards').read, true);
    assert.deepEqual(state.entityCapabilitiesFor('sys-applications'), {});
    state.selectLanguage('EL');
    state.selectPlatform('protocrm');
    assert.strictEqual(state.context.getNode('$user.permissions'), permissions);
    assert.equal(requests, 1);
    assert.equal(session.authenticated, true);
    session.interrupt();
    deferred = true;
    const stale = session.verifyReSignIn();
    state.selectPlatform('panoptes');
    state.selectPlatform('protocrm');
    resolveSession(snapshot());
    await assert.rejects(stale, /interrupted session has changed/i);
    assert.equal(session.status, 'interrupted');
    assert.strictEqual(state.context.getNode('$user.permissions'), permissions);
    deferred = false;
    await session.verifyReSignIn();
    assert.equal(session.authenticated, true);
    assert.equal(state.entityCapabilitiesFor('sys-users').read, true);
  } finally {
    session.destroy();
    state.destroy();
  }
});

test('P4 EJS1 language and Account menu paths do not invoke session refresh', () => {
  const browser = source('browser.ts');
  const language = browser.slice(
    browser.indexOf("case 'language':"),
    browser.indexOf("case 'uiState':"),
  );
  assert.match(language, /refreshAccountHeaderLanguage\(\)/);
  assert.equal((language.match(/renderNavigation\(\)/g) ?? []).length, 1);
  assert.equal((language.match(/refreshPagePresentation\(\)/g) ?? []).length, 1);
  assert.doesNotMatch(browser, /accountSession\.refreshPresentation\(/);
  const header = browser.slice(
    browser.indexOf('function refreshAccountHeaderLanguage('),
    browser.indexOf('function renderAccountHeader('),
  );
  assert.doesNotMatch(
    header,
    /replaceChildren|createElement|\.src\s*=|setUserSession|refreshPagePresentation/,
  );
  assert.match(header, /!accountMenuOpen && control\.closest/);
  const identity = browser.slice(
    browser.indexOf('const identity = JSON.stringify({'),
    browser.indexOf('if (renderedHeaderIdentity === identity'),
  );
  assert.doesNotMatch(identity, /language/i);
  assert.match(
    browser,
    /mountedListPage\?\.nativeSurface\?\.isActive && listRouteKey\)\s*mountedListPage\.updateLanguage/,
  );
});

test('P12 a transient failure suspends, rather than retires, the same native user and requires fresh verification', async () => {
  const { Ejs1BrowserSession } = await import('../dist/session-browser.js');
  const state = new Ctx2ApplicationState('EJS', '1', createTransientUiStateRuntime());
  const user = { id: 'connectivity-owner', name: 'Owner', role: 'Admin' };
  let connected = true;
  let requests = 0;
  const auth = {
    session: async () => {
      requests++;
      return {
        status: 'authenticated',
        user: {
          ...user,
          permissions: sessionPermissions(
            'Admin',
            state.availablePlatforms.map((p) => p.id),
          ),
        },
        authMethod: 'password',
        expiresAt: Date.now() + 60_000,
      };
    },
  };
  const session = new Ejs1BrowserSession(
    state,
    () => {},
    auth,
    () => connected,
  );
  try {
    await session.signedIn(user);
    const generation = state.nativeRoot.sessionGeneration;
    const permissions = state.context.getNode('$user.permissions');
    connected = false;
    session.blockForTransportFailure();
    assert.equal(session.status, 'unverified');
    assert.equal(session.authenticated, false);
    assert.equal(session.preservesWorkspace, true);
    assert.equal(state.context.getNode('$user.session.status').getValue(), 'unverified');
    assert.equal(state.context.getNode('$user.fields.id.value').getValue(), user.id);
    assert.equal(state.nativeRoot.sessionGeneration, generation);
    assert.strictEqual(state.context.getNode('$user.permissions'), permissions);
    await session.restore();
    assert.equal(requests, 1);
    assert.equal(session.status, 'unverified');
    connected = true;
    await session.restore();
    assert.equal(requests, 2);
    assert.equal(session.authenticated, true);
    assert.equal(state.nativeRoot.sessionGeneration, generation);
    assert.equal(state.context.getNode('$user.session.status').getValue(), 'active');
  } finally {
    session.destroy();
    state.destroy();
  }
});

test('P12 modern EJS shell blocks retained unverified surfaces and visually preserves reconnection', () => {
  const browser = source('browser.ts');
  const guard = browser.slice(
    browser.indexOf('function renderSystemOutage()'),
    browser.indexOf('async function retrySystemOutage('),
  );
  assert.match(
    guard,
    /const suspended = systemOutage \|\| \(sessionProtected && !sessionInterrupted\)/,
  );
  assert.match(guard, /systemOutage \|\|\s*suspended/);
  assert.match(guard, /busyRuntime\.updateReconnection\(/);
  assert.match(guard, /blocked && \(!reconnecting \|\| hasRetiredEntryPresentation\(\)\)/);
  assert.match(guard, /page\.toggleAttribute\('inert', blocked\)/);
  assert.match(guard, /classList\.toggle\('session-verification-pending', suspended\)/);
  assert.match(guard, /EjsTransientMenus\.forDocument\(document\)\.close\(\)/);
  assert.match(browser, /uiBootstrapHeaderStatus\(bootstrap\)/);
  assert.match(browser, /transition === 'reverify'/);
  assert.match(source('session-browser.ts'), /await verifyUiReSignIn\(/);
  assert.match(
    browser,
    /function refreshVisibleSurfaceLanguage\(\): void \{[\s\S]*?if \(sessionProtected && !sessionInterrupted\) return;/,
  );
  assert.match(
    browser,
    /sessionProtected = accountSession\.preservesWorkspace;\s*refreshVisibleSurfaceLanguage\(\)/,
  );
  const css = readFileSync(new URL('../public/styles/popup.css', import.meta.url), 'utf8');
  assert.match(
    css,
    /body\.session-verification-pending:not\(\.session-reconnecting\) > \.ejs-semantic-popup-backdrop[\s\S]*?\.ejs-picture-editor-backdrop[\s\S]*?display: none !important/,
  );
});

test('P12 an in-flight session verification started before a connectivity interruption cannot release old grants', async () => {
  const { Ejs1BrowserSession } = await import('../dist/session-browser.js');
  const state = new Ctx2ApplicationState('EJS', '1', createTransientUiStateRuntime());
  const user = { id: 'connectivity-race', name: 'Owner', role: 'Admin' };
  let connected = true;
  let resolveSession;
  let delayed = false;
  const snapshot = () => ({
    status: 'authenticated',
    user: {
      ...user,
      permissions: sessionPermissions(
        'Admin',
        state.availablePlatforms.map((p) => p.id),
      ),
    },
    authMethod: 'password',
    expiresAt: Date.now() + 60_000,
  });
  const auth = {
    session: async () =>
      delayed
        ? new Promise((resolve) => {
            resolveSession = resolve;
          })
        : snapshot(),
  };
  const session = new Ejs1BrowserSession(
    state,
    () => {},
    auth,
    () => connected,
  );
  try {
    await session.signedIn(user);
    delayed = true;
    const old = session.restore();
    assert.equal(session.status, 'restoring');
    connected = false;
    session.blockForTransportFailure();
    connected = true;
    resolveSession(snapshot());
    await old;
    assert.equal(session.status, 'unverified');
    delayed = false;
    await session.restore();
    assert.equal(session.authenticated, true);
    session.interrupt();
    delayed = true;
    const stale = session.verifyReSignIn();
    connected = false;
    session.blockForTransportFailure();
    connected = true;
    resolveSession(snapshot());
    await assert.rejects(stale, /interrupted session has changed/i);
    assert.equal(session.status, 'interrupted');
    delayed = false;
    await session.verifyReSignIn();
    assert.equal(session.authenticated, true);
  } finally {
    session.destroy();
    state.destroy();
  }
});

test('outage and authentication notice localization retains existing native controls', () => {
  const browser = source('browser.ts');
  const notice = browser.slice(
    browser.indexOf('function renderAuthNotice('),
    browser.indexOf('function hasRetiredEntryPresentation('),
  );
  const outage = browser.slice(
    browser.indexOf('function renderSystemOutage('),
    browser.indexOf('async function retrySystemOutage('),
  );
  assert.doesNotMatch(notice, /replaceChildren|innerHTML|renderedAuthNoticeSignature/);
  assert.doesNotMatch(outage, /replaceChildren|innerHTML/);
  assert.match(notice, /if \(!container\) \{[\s\S]*?container\.append\(message, close\)/);
  assert.match(notice, /if \(!retry\) \{[\s\S]*?container\.insertBefore\(retry, close\)/);
  assert.match(outage, /if \(!overlay\) \{[\s\S]*?overlay\.append\(body\)/);
  assert.match(
    outage,
    /if \(retry\.textContent !== labels\.Retry\) retry\.textContent = labels\.Retry/,
  );
});

test('F4/F5 EJS1 uses canonical freshness and mutation-dispatch guards', () => {
  const browser = source('browser.ts');
  assert.match(browser, /await verifyUiProtectedNavigationSession\(/);
  const auth = source('../../shared.UI/src/browser/auth-client.ts');
  assert.match(
    auth,
    /matchesBrowserSession\(session, owner, method\) && isUiBrowserSessionFresh\(session\.expiresAt\)/,
  );
  assert.match(browser, /registerUiBrowserSessionRecovery\([\s\S]*?uiMutationDispatchGeneration\(/);
});

test('F4 EJS1 rejects expired session snapshots without releasing the original owner', async () => {
  const { Ejs1BrowserSession } = await import('../dist/session-browser.js');
  const state = new Ctx2ApplicationState('EJS', '1', createTransientUiStateRuntime());
  const user = { id: 'expired-owner', name: 'Owner', role: 'Admin' };
  const permissions = sessionPermissions(
    'Admin',
    state.availablePlatforms.map((p) => p.id),
  );
  let expiresAt = Date.now() - 1;
  const auth = {
    session: async () => ({
      status: 'authenticated',
      user: { ...user, permissions },
      authMethod: 'password',
      expiresAt,
    }),
  };
  const session = new Ejs1BrowserSession(state, () => {}, auth);
  try {
    await assert.rejects(session.signedIn(user), { code: 'SESSION_EXPIRED' });
    assert.equal(session.authenticated, false);
    assert.equal(state.nativeRoot.preferenceOwnerId, null);
    expiresAt = Date.now() + 60_000;
    await session.signedIn(user);
    session.interrupt();
    const owner = state.nativeRoot.preferenceOwnerId;
    expiresAt = Date.now() - 1;
    await assert.rejects(session.verifyReSignIn(), { code: 'SESSION_EXPIRED' });
    assert.equal(session.authenticated, false);
    assert.equal(session.status, 'interrupted');
    assert.equal(state.nativeRoot.preferenceOwnerId, owner);
    expiresAt = Date.now() + 60_000;
    await session.verifyReSignIn();
    assert.equal(session.authenticated, true);
  } finally {
    session.destroy();
    state.destroy();
  }
});

test('F1 natural expiry interrupts the existing owner and blocks both new and pending mutations', async (t) => {
  const { Ejs1BrowserSession } = await import('../dist/session-browser.js');
  const { uiMutationDispatchGeneration } =
    await import('../../shared.UI/dist/bootstrap/ui-bootstrap-runtime.js');
  const { createUiBrowserSurfaceResourcePort, registerUiBrowserSessionRecovery } =
    await import('../../shared.UI/dist/browser/surface-resource-port.js');
  let now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const state = new Ctx2ApplicationState('EJS', '1', createTransientUiStateRuntime());
  const user = { id: 'natural-expiry-owner', name: 'Owner', role: 'Admin' };
  const permissions = sessionPermissions(
    'Admin',
    state.availablePlatforms.map((p) => p.id),
  );
  let expiresAt = now + 2_000;
  let checks = 0;
  const auth = {
    session: async () => {
      checks++;
      return {
        status: 'authenticated',
        user: { ...user, permissions },
        authMethod: 'password',
        expiresAt,
      };
    },
  };
  const statuses = [];
  const session = new Ejs1BrowserSession(state, () => statuses.push(session.status), auth);
  const online = {
    ready: true,
    serverAlive: true,
    bootstrap: null,
    consecutiveFailures: 0,
    unavailable: false,
    suspect: false,
  };
  const dispatch = () =>
    uiMutationDispatchGeneration(
      online,
      session.status,
      false,
      session.logoutPending,
      session.verificationGeneration,
      state.hasVerifiedSession,
    );
  const unregister = registerUiBrowserSessionRecovery(async () => false, dispatch);
  let csrfCalls = 0;
  let posts = 0;
  let resolveCsrf;
  const csrf = new Promise((resolve) => {
    resolveCsrf = resolve;
  });
  const port = createUiBrowserSurfaceResourcePort(async (url) => {
    if (url.endsWith('/csrf')) {
      csrfCalls++;
      return csrfCalls === 1 ? csrf : Response.json({ data: { csrfToken: 'new-token' } });
    }
    posts++;
    return Response.json({ success: true, data: 'saved' });
  });
  const save = {
    kind: 'sysbo.entry-save',
    entityKey: 'sys-applications',
    payload: { recordId: null },
  };
  const rejected = { code: 'SAVE_CONTINUATION_CANCELLED', execution: 'rejected-before-dispatch' };
  try {
    await session.signedIn(user);
    const generation = session.verificationGeneration;
    const ownerGeneration = state.nativeRoot.sessionGeneration;
    const permissionNode = state.context.getNode('$user.permissions');
    assert.equal(dispatch(), generation);
    const pending = port.request(save);
    assert.equal(csrfCalls, 1);
    // Wall time advances, but the browser timer has not yet been delivered.
    now = expiresAt;
    assert.equal(session.authenticated, true);
    assert.equal(dispatch(), null);
    await assert.rejects(port.request(save), rejected);
    resolveCsrf(Response.json({ data: { csrfToken: 'token' } }));
    await assert.rejects(pending, rejected);
    assert.equal(csrfCalls, 1);
    assert.equal(posts, 0);
    // The existing timer now reaches the same interruption path as host expiry.
    t.mock.timers.tick(2_001);
    assert.equal(session.status, 'interrupted');
    assert.equal(session.verificationGeneration, generation + 1);
    assert.equal(session.preservesWorkspace, true);
    assert.equal(state.nativeRoot.sessionGeneration, ownerGeneration);
    assert.strictEqual(state.context.getNode('$user.permissions'), permissionNode);
    assert.equal(state.context.getNode('$user.session.status').getValue(), 'expired');
    assert.equal(statuses.filter((status) => status === 'interrupted').length, 1);
    assert.equal(dispatch(), null);
    const checked = checks;
    await session.restore();
    session.retry();
    await Promise.resolve();
    assert.equal(checks, checked, 'passive restoration of a known expired owner is unnecessary');
    assert.equal(session.status, 'interrupted');
    assert.equal(session.verificationGeneration, generation + 1);
    // Fresh same-owner verification is the only release of the retained workspace.
    expiresAt = now + 5_000;
    await session.verifyReSignIn();
    assert.equal(session.authenticated, true);
    assert.equal(state.nativeRoot.sessionGeneration, ownerGeneration);
    assert.equal(dispatch(), session.verificationGeneration);
    assert.equal(await port.request(save), 'saved');
    assert.equal(posts, 1);
  } finally {
    unregister();
    session.destroy();
    state.destroy();
    t.mock.timers.reset();
    clock.mock.restore();
  }
});

test('Q2 EJS1 browser uses the canonical diagnostic scope, not the SSR application owner', () => {
  const browser = source('browser.ts');
  assert.match(browser, /apiTrafficHistory\.registerScope\(diagnosticScope\)/);
  assert.match(browser, /return diagnosticScope\(\)\.access === 'active'/);
  assert.match(browser, /if \(retireDiagnostics\) apiTrafficHistory\.clear\(\)/);
  assert.match(
    browser,
    /if \(event\.persisted\) return;\s*unregisterSessionRecovery\(\);\s*settleReSignIn\(false\);\s*unregisterDiagnosticScope\(\)/,
  );
  assert.doesNotMatch(source('app.ts'), /apiTrafficHistory|registerScope\(diagnosticScope\)/);
});

test('fresh callback Sign In remains pending until verified, then is consumed once', async () => {
  const { Ejs1BrowserSession } = await import('../dist/session-browser.js');
  const state = new Ctx2ApplicationState('EJS', '1', createTransientUiStateRuntime());
  const user = { id: 'fresh-callback', name: 'Owner', role: 'Admin' };
  const platformIds = state.availablePlatforms.map((p) => p.id);
  let connected = false;
  let anonymous = false;
  const auth = {
    session: async () =>
      anonymous
        ? { status: 'anonymous' }
        : {
            status: 'authenticated',
            user: {
              ...user,
              permissions: sessionPermissions('Admin', platformIds),
            },
            authMethod: 'password',
            expiresAt: Date.now() + 60_000,
          },
  };
  const session = new Ejs1BrowserSession(
    state,
    () => {},
    auth,
    () => connected,
  );
  try {
    await session.restore(true);
    assert.equal(session.consumeFreshSignIn(), false);
    connected = true;
    await session.restore();
    assert.equal(session.authenticated, true);
    assert.equal(session.consumeFreshSignIn(), true);
    assert.equal(session.consumeFreshSignIn(), false);
    await session.restore();
    assert.equal(session.consumeFreshSignIn(), false);
  } finally {
    state.destroy();
  }

  const otherState = new Ctx2ApplicationState('EJS', '1', createTransientUiStateRuntime());
  const other = new Ejs1BrowserSession(
    otherState,
    () => {},
    auth,
    () => connected,
  );
  try {
    anonymous = true;
    await other.restore(true);
    assert.equal(other.consumeFreshSignIn(), false);
    anonymous = false;
    await other.restore();
    assert.equal(other.authenticated, true);
    assert.equal(other.consumeFreshSignIn(), false);
  } finally {
    otherState.destroy();
  }
});

test('COM-04 EJS1 automatic and manual outage recovery share the guarded host action', () => {
  const browser = source('browser.ts');
  assert.match(browser, /transition === 'recover-outage'\) \{\s*void retrySystemOutage\(true\)/);
  assert.match(
    browser,
    /async function retrySystemOutage\(verified = false\)[\s\S]*?if \(!systemOutage \|\| systemRetrying\) return;[\s\S]*?if \(!verified && !\(await bootstrapRuntime\.retry\(\)\)\)/,
  );
  assert.match(
    browser,
    /await pageContentHost\.waitUntilStyled\(home\.page\);\s*assertCurrent\(\);[\s\S]*?await accountSession\.revokeAfterOutage\(\)/,
  );
  assert.match(browser, /OutageAccessSuspended/);
});

test('COM-04 EJS1 outage recovery joins an existing Sign Out without issuing a second logout', async () => {
  const { Ejs1BrowserSession } = await import('../dist/session-browser.js');
  const state = new Ctx2ApplicationState('EJS', '1', createTransientUiStateRuntime());
  let calls = 0;
  let finish;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  const auth = {
    settlePendingSignIn: async () => {},
    signOut: async () => {
      calls++;
      await pending;
    },
  };
  const session = new Ejs1BrowserSession(state, () => {}, auth);
  try {
    const logout = session.signOut();
    session.blockForOutage();
    const recovery = session.revokeAfterOutage();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(calls, 1);
    finish();
    await logout;
    await recovery;
    assert.equal(calls, 1);
    session.unblockAfterRecovery();
    assert.equal(session.status, 'anonymous');
  } finally {
    finish();
    session.destroy();
    state.destroy();
  }
});

test('EJS1 passive session presentation never requests ReSignIn; manual actions do', () => {
  const browser = source('browser.ts');
  const presentation = browser.slice(
    browser.indexOf('const accountSession = new Ejs1BrowserSession('),
    browser.indexOf('const unregisterDiagnosticScope'),
  );
  assert.doesNotMatch(presentation, /(?:tryEnsure|ensure)ReSignInPopup\(|awaitReSignIn\(/);
  assert.match(browser, /if \(reSignInWait === waiting\) tryEnsureReSignInPopup\(\)/);
  assert.match(
    browser,
    /intent === 'passive-expiry' \? Promise\.resolve\(false\) : awaitReSignIn\(\)/,
  );
  assert.match(
    browser,
    /account-details[\s\S]*?accountSession\.status === 'interrupted'[\s\S]*?tryEnsureReSignInPopup\(\)/,
  );
});

test('WR-07 EJS1 reconstructs the native Page navigation history, not a Popup substitute', () => {
  const b = source('browser.ts');
  const op = b.slice(
    b.indexOf('async function openRecoveryPage('),
    b.indexOf('function beginWorkspaceDiscovery('),
  );
  assert.match(op, /commitUiHistory\(path, true\)/);
  assert.match(op, /await refreshPagePresentation\(true\)/);
  assert.match(op, /workspaceRecovery!\.recordPage\(path\)/);
});
