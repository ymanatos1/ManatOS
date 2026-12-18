/** Step15G1A: native-only ApplicationState caller contract. G2/G3 do NOT run here. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ApplicationState } from '../../dist/application-state.js';
import { Ctx2ApplicationState } from '../../dist/runtime/ctx2-application-state.js';
import { uiBrowserDiagnosticScope } from '../../dist/runtime/ctx2-application-context-reads.js';
import { ApiTrafficHistory } from '../../dist/debugger/api-traffic-history.js';
import { Ctx2UiSurfaceRuntime } from '../../dist/runtime/surface/ctx2-surface-runtime.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
import { createMemoryUiStateRuntime } from '../../dist/state/ui-state-runtime.js';
import {
  loadUiPlatformAuthorization,
  UiBrowserAuthError,
  verifyUiReSignIn,
  recoverUiRetainedSession,
  verifyUiProtectedNavigationSession,
} from '../../dist/browser/auth-client.js';
import {
  MANATOS_COMPANY,
  createRuntimeUserContext,
  createRuntimeUserPermissions,
} from '@manatos/shared/modern';
import { Ctx2 } from '@manatos/shared/context2';

const create = (Cls) => new Cls('g1-owner', '1', createMemoryUiStateRuntime());
const identity = { id: 'g1-a', name: 'Ada', role: 'Admin' };
const grants = {
  'sys-users': { read: true, create: false, update: false, delete: false },
  'sys-principals': { read: false, create: false, update: false, delete: false },
};
const permissions = (ids, rights = grants) =>
  createRuntimeUserPermissions(
    identity.role,
    Object.fromEntries(ids.map((id) => [id, { platformAccess: true }])),
    rights,
  );
const user = (
  ids = MANATOS_COMPANY.platforms.filter((p) => p.enabled).map((p) => p.id),
  rights = grants,
) => createRuntimeUserContext(identity, permissions(ids, rights));

function trace(StateClass) {
  const state = create(StateClass),
    events = [];
  const cancel = state.subscribe((change) => events.push(change));
  try {
    const initial = { platform: state.currentPlatformId, navigation: state.navigation };
    if (StateClass === ApplicationState) state.setRuntimeUser(user(), grants);
    else state.setRuntimeUser(user());
    const signedIn = {
      navigation: state.navigation,
      grants: { ...state.entityCapabilitiesFor('sys-users') },
    };
    state.setRuntimeUser(null);
    const signedOut = {
      navigation: state.navigation,
      grants: { ...state.entityCapabilitiesFor('sys-users') },
    };
    return { events, initial, signedIn, signedOut };
  } finally {
    cancel();
    state.destroy();
  }
}

test('15G1 native-only app owns exactly one physical CTX2 root and the same guest/login/logout events', () => {
  assert.deepEqual(trace(Ctx2ApplicationState), trace(ApplicationState));
  const state = create(Ctx2ApplicationState);
  try {
    assert.ok(state.context instanceof Ctx2);
    assert.strictEqual(state.context, state.nativeRoot.context);
    assert.equal(state.context.getNode('$user').getKind(), 'user-context');
    assert.equal(state.context.getNode('ctx.ui'), null);
  } finally {
    state.destroy();
  }
});

test('native app preserves platform-selection event order, retains Common grants and rejects stale session responses', () => {
  const old = create(ApplicationState),
    native = create(Ctx2ApplicationState);
  const oldEvents = [],
    newEvents = [];
  const stopOld = old.subscribe((change) => oldEvents.push(change));
  const stopNative = native.subscribe((change) => newEvents.push(change));
  try {
    old.setRuntimeUser(user(), grants);
    native.setRuntimeUser(user());
    oldEvents.length = 0;
    newEvents.length = 0;
    const previousGeneration = native.nativeRoot.authorizationGeneration;
    const newPlatform = MANATOS_COMPANY.platforms.find(
      (p) => p.enabled && p.id !== old.currentPlatformId,
    );
    assert.ok(newPlatform);
    old.selectPlatform(newPlatform.id);
    native.selectPlatform(newPlatform.id);
    assert.deepEqual(newEvents, oldEvents);
    assert.equal(native.currentPlatformId, old.currentPlatformId);
    assert.equal(native.entityCapabilitiesFor('sys-users').read, true);
    assert.equal(old.entityCapabilitiesFor('sys-users').read, undefined);
    assert.throws(() => native.applyAuthorizationContext(user(), previousGeneration), /stale/i);
    const currentGeneration = native.nativeRoot.authorizationGeneration;
    native.applyAuthorizationContext(user(), currentGeneration);
    assert.equal(native.entityCapabilitiesFor('sys-users').read, true);
  } finally {
    stopNative();
    stopOld();
    native.destroy();
    old.destroy();
  }
});

test('15G1 session method is read from $user, retained across grants, and cleared on Sign Out', () => {
  const state = create(Ctx2ApplicationState);
  try {
    assert.equal(state.authenticationMethod, null);
    state.setRuntimeUser(user(), 'password');
    assert.equal(state.authenticationMethod, 'password');
    assert.equal(state.context.getNode('$user.authenticationMethod').getValue(), 'password');
    state.applyAuthorizationContext(user());
    assert.equal(state.authenticationMethod, 'password');
    state.selectPlatform(null);
    assert.equal(state.authenticationMethod, 'password');
    state.setRuntimeUser(null);
    assert.equal(state.authenticationMethod, null);
    assert.equal(state.context.getNode('$user.authenticationMethod'), null);
  } finally {
    state.destroy();
  }
});

test('P4 native language publishes once, retains legacy presentation parity without context mirrors', () => {
  const legacy = create(ApplicationState),
    native = create(Ctx2ApplicationState);
  const a = [],
    b = [];
  const sa = legacy.subscribe((e) => a.push(e)),
    sb = native.subscribe((e) => b.push(e));
  try {
    legacy.selectLanguage('EL');
    native.selectLanguage('EL');
    assert.deepEqual(native.navigation, legacy.navigation);
    assert.equal(native.currentLanguageId, 'el');
    legacy.setWorkspaceNavigationCollapsed(true);
    native.setWorkspaceNavigationCollapsed(true);
    assert.deepEqual(a, ['language', 'navigation', 'uiState']);
    assert.deepEqual(b, ['language', 'uiState']);
  } finally {
    sa();
    sb();
    legacy.destroy();
    native.destroy();
  }
});

test('P4 language changes preserve session, physical surface, permissions and diagnostics', () => {
  const state = create(Ctx2ApplicationState);
  try {
    state.setRuntimeUser(user(), 'password');
    const expiry = Date.now() + 60_000;
    state.setUserSession('active', expiry);
    state.setDebugDiagnosticsVisible(true);
    state.diagnostics.reportExpressionDiagnostic({
      phase: 'evaluate',
      timestamp: new Date().toISOString(),
      message: 'Test navigation diagnostic',
      caller: { source: 'navigation', sourcePath: 'test-navigation' },
    });
    const diagnostics = state.diagnostics.entries;
    const root = state.nativeRoot;
    const permissions = state.context.getNode('$user.permissions');
    const session = state.context.getNode('$user.session');
    const surface = new Ctx2UiSurfaceRuntime(
      root,
      { host: 'page', kind: 'entry', instanceId: 'language-presentation' },
      ({ control }) => control.addChild('invocation', undefined, null, 'ui-invocation'),
    );
    const generation = root.authorizationGeneration;
    const events = [];
    const stop = state.subscribe((change) => events.push(change));
    try {
      state.selectLanguage('EL');
      state.selectLanguage('EL');
      state.selectLanguage('EN');
      assert.deepEqual(events, ['language', 'language']);
      assert.equal(root.authorizationGeneration, generation);
      assert.equal(root.userSessionExpiresAt, expiry);
      assert.equal(state.context.getNode('$user.session.status').getValue(), 'active');
      assert.strictEqual(state.context.getNode('$user.session'), session);
      assert.strictEqual(state.context.getNode('$user.permissions'), permissions);
      assert.strictEqual(state.context.getNode(surface.levelPath), surface.level);
      assert.equal(surface.isActive, true);
      assert.deepEqual(state.diagnostics.entries, diagnostics);
    } finally {
      stop();
      surface.dispose();
    }
  } finally {
    state.destroy();
  }
});

test('15G1 disposed native app retires owner and no longer processes state events', () => {
  const state = create(Ctx2ApplicationState);
  const root = state.nativeRoot;
  state.destroy();
  assert.equal(root.isReady, false);
  assert.throws(() => state.setRuntimeUser(null), /disposed|retired/i);
  assert.throws(() => state.selectPlatform(null), /disposed|retired/i);
  assert.equal(root.context.getNode('ctx.runtime'), null);
});

test('15G1 retained grant snapshots cannot mutate the native session; A→B→A responses stay stale', () => {
  const native = create(Ctx2ApplicationState);
  const initial = native.currentPlatformId;
  const alternative = MANATOS_COMPANY.platforms.find((p) => p.enabled && p.id !== initial);
  try {
    const requested = { 'sys-users': { read: true } };
    native.setRuntimeUser(user(undefined, requested));
    const snapshot = native.entityCapabilitiesFor('sys-users');
    assert.ok(Object.isFrozen(snapshot));
    requested['sys-users'].read = false;
    assert.equal(snapshot.read, true);
    assert.throws(() => {
      snapshot.read = false;
    }, TypeError);
    const generation = native.nativeRoot.authorizationGeneration;
    native.selectPlatform(alternative.id);
    native.selectPlatform(initial);
    assert.throws(() => native.applyAuthorizationContext(user(), generation), /stale/i);
    assert.equal(native.entityCapabilitiesFor('sys-users').read, true);
  } finally {
    native.destroy();
  }
});

function platformAuth(ids, rights = grants) {
  const calls = [];
  const session = {
    status: 'authenticated',
    user: { ...identity, permissions: permissions(ids, rights) },
    authMethod: 'password',
    expiresAt: Date.now() + 60_000,
    clientFeatures: { allowAdminEmailVerification: false },
  };
  return {
    calls,
    session: async () => {
      calls.push('session');
      return session;
    },
    authorization: async () => {
      throw new Error('Obsolete authorization endpoint called');
    },
  };
}

for (const [ids, preferred, expected] of [
  [['panoptes'], 'protocrm', 'panoptes'],
  [['panoptes', 'protocrm'], undefined, 'protocrm'],
  [['panoptes', 'protocrm'], null, null],
  [['panoptes'], null, 'panoptes'],
  [['panoptes', 'protocrm'], 'panoptes', 'panoptes'],
  [[], 'panoptes', null],
]) {
  test(`session permission platform selection: ${JSON.stringify(ids)} / ${preferred}`, async () => {
    const auth = platformAuth(ids);
    const result = await loadUiPlatformAuthorization(auth, identity, 'password', preferred);
    assert.equal(result.platformId, expected);
    assert.deepEqual(auth.calls, ['session']);
    await loadUiPlatformAuthorization(auth, identity, 'password', preferred, result.session);
    assert.deepEqual(auth.calls, ['session'], 'already verified session is reused');
  });
}

test('session verification failure does not create an Account-only fallback', async () => {
  const unavailable = new UiBrowserAuthError('API_UNAVAILABLE', 'Unavailable', 503);
  await assert.rejects(
    loadUiPlatformAuthorization(
      {
        session: async () => {
          throw unavailable;
        },
      },
      identity,
      'password',
      null,
    ),
    (error) => error === unavailable,
  );
});

test('never accepts anonymous, foreign, wrong-method, malformed or role-mismatched sessions', async () => {
  const auth = platformAuth(['panoptes']);
  const session = await auth.session();
  for (const invalid of [
    { status: 'anonymous' },
    { ...session, user: { ...session.user, id: 'foreign' } },
    { ...session, authMethod: 'google' },
    { ...session, user: { ...identity } },
    { ...session, user: { ...session.user, role: 'User' } },
    {
      ...session,
      user: { ...session.user, permissions: { userRole: identity.role, platforms: {} } },
    },
  ]) {
    await assert.rejects(loadUiPlatformAuthorization(auth, identity, 'password', null, invalid));
  }
  assert.deepEqual(auth.calls, ['session']);
});

test('R2 native owner accepts only authorized selection, repairs stale persisted selectors and clears restriction on logout', async () => {
  const state = create(Ctx2ApplicationState);
  try {
    state.selectPlatform('protocrm');
    const auth = platformAuth(['panoptes']);
    const result = await loadUiPlatformAuthorization(
      auth,
      identity,
      'password',
      state.currentPlatformId,
    );
    const during = [];
    const stop = state.subscribe((change) => {
      if (change === 'platform')
        during.push(
          state.context
            .getNode('$user.permissions.platforms.panoptes.capabilities.platformAccess')
            ?.getValue(),
        );
    });
    state.applyPlatformAuthorization(result);
    stop();
    assert.deepEqual(during, [true]);
    assert.equal(state.currentPlatformId, 'panoptes');
    assert.deepEqual(
      state.availablePlatforms.map((p) => p.id),
      ['panoptes'],
    );
    assert.equal(state.allowNonePlatformSelection, false);
    assert.equal(state.entityCapabilitiesFor('sys-users').read, true);
    state.selectPlatform('protocrm');
    state.selectPlatform(null);
    state.uiState.updateSeedable((current) => ({ ...current, platformId: 'protocrm' }));
    assert.equal(state.currentPlatformId, 'panoptes');
    assert.equal(state.uiState.tab.platformId, 'panoptes');
    state.setRuntimeUser(null);
    assert.equal(state.allowNonePlatformSelection, true);
    assert.equal(state.availablePlatforms.length, 2);
    state.selectPlatform('protocrm');
    assert.equal(state.currentPlatformId, 'protocrm');
  } finally {
    state.destroy();
  }
});

test('Account-only is authenticated with Common self-service grants and no authorized platform', async () => {
  const state = create(Ctx2ApplicationState);
  try {
    state.applyPlatformAuthorization(
      await loadUiPlatformAuthorization(platformAuth([]), identity, 'password', null),
    );
    assert.equal(state.accountOnly, true);
    assert.equal(state.currentPlatformId, null);
    assert.equal(state.context.getNode('$user.fields.id.value').getValue(), identity.id);
    assert.equal(state.authenticationMethod, 'password');
    assert.deepEqual(state.availablePlatforms, []);
    assert.equal(state.entityCapabilitiesFor('sys-users').read, true);
    assert.equal(state.entityCapabilitiesFor('sys-users').create, false);
    assert.deepEqual(state.entityCapabilitiesFor('sys-applications'), {});
    assert.equal(
      state.context.getNode('$system.client.features.allowAdminEmailVerification').getValue(),
      false,
    );
    assert.deepEqual(
      state.workspaceNavigation.map((item) => item.id),
      ['account', 'preferences', 'logout'],
    );
    state.selectPlatform('panoptes');
    assert.equal(state.currentPlatformId, null);
  } finally {
    state.destroy();
  }
});

test('None is an explicit restorable selection only for multi-platform sessions', async () => {
  const state = create(Ctx2ApplicationState);
  try {
    const auth = platformAuth(['protocrm', 'panoptes']);
    state.applyPlatformAuthorization(
      await loadUiPlatformAuthorization(auth, identity, 'password', undefined),
    );
    assert.equal(state.currentPlatformId, 'protocrm');
    assert.equal(state.allowNonePlatformSelection, true);
    const grants = state.context.getNode('$user.permissions');
    state.selectPlatform(null);
    assert.equal(state.currentPlatformId, null);
    assert.equal(state.uiState.tab.platformId, null);
    assert.strictEqual(state.context.getNode('$user.permissions'), grants);
    assert.equal(state.entityCapabilitiesFor('sys-users').read, true);
    assert.deepEqual(state.entityCapabilitiesFor('sys-guards'), {});
    assert.equal(state.nativeRoot.entityMetadata('sys-guards'), null);
    state.applyPlatformAuthorization(
      await loadUiPlatformAuthorization(auth, identity, 'password', state.currentPlatformId),
    );
    assert.equal(state.currentPlatformId, null);
    state.applyPlatformAuthorization(
      await loadUiPlatformAuthorization(platformAuth(['panoptes']), identity, 'password', null),
    );
    assert.equal(state.currentPlatformId, 'panoptes');
    assert.equal(state.allowNonePlatformSelection, false);
    state.selectPlatform(null);
    assert.equal(state.currentPlatformId, 'panoptes');
  } finally {
    state.destroy();
  }
});

test('Account refresh reconciles only public Fields and discards retired session responses', async () => {
  const state = create(Ctx2ApplicationState);
  const nextTick = () => new Promise((resolve) => setImmediate(resolve));
  const scope = permissions(MANATOS_COMPANY.platforms.filter((p) => p.enabled).map((p) => p.id));
  const session = (fields) => ({
    status: 'authenticated',
    user: { ...identity, permissions: scope, ...fields },
    authMethod: 'password',
    expiresAt: Date.now() + 60_000,
  });
  let response = session({ email: 'old@example.test', passwordHash: 'secret' });
  let invalid = 0;
  let reads = 0;
  let changed = 0;
  try {
    state.configureAccountRefresh(
      async () => {
        reads++;
        return response;
      },
      () => invalid++,
      () => changed++,
    );
    state.applyPlatformAuthorization({ session: response, platformId: state.currentPlatformId });
    const root = state.nativeRoot;
    const permissionNode = state.context.getNode('$user.permissions');
    const emailNode = state.context.getNode('$user.fields.email.value');
    assert.equal(emailNode.getValue(), 'old@example.test');
    assert.equal(state.context.getNode('$user.fields.passwordHash'), null);
    assert.equal(state.context.getNode('$user.fields.permissions'), null);
    assert.throws(() => root.accountRecord('another-user'), /owner mismatch/);
    response = session({
      email: 'new@example.test',
      principalId: 'linked-principal',
      photo: { id: 'photo', width: 100 },
    });
    const notify = (entityKey, recordId, kind = 'update') =>
      root.notifyRecordCommitted({}, root.sessionGeneration, root.userSessionGeneration, {
        entityKey,
        recordId,
        kind,
      });
    notify('sys-principals', identity.id);
    notify('sys-users', 'another-user');
    notify('sys-users', identity.id, 'create');
    notify('sys-users', identity.id, 'delete');
    await nextTick();
    assert.equal(reads, 0, 'unrelated commits do not reload Account');
    notify('sys-users', identity.id);
    await nextTick();
    assert.equal(reads, 1);
    assert.equal(changed, 1);
    assert.strictEqual(state.context.getNode('$user.permissions'), permissionNode);
    assert.strictEqual(state.context.getNode('$user.fields.email.value'), emailNode);
    assert.equal(emailNode.getValue(), 'new@example.test');
    assert.equal(state.context.getNode('$user.fields.photo.value.width').getValue(), 100);
    assert.deepEqual(root.accountRecord(identity.id).photo, { id: 'photo', width: 100 });
    assert.equal(
      state.context.getNode('$user.fields.principalId.value').getValue(),
      'linked-principal',
    );
    state.refreshAccount();
    await nextTick();
    assert.equal(changed, 1, 'unchanged records do not republish Fields');
    let releaseSwitch;
    response = new Promise((resolve) => {
      releaseSwitch = resolve;
    });
    const readsBeforeSwitch = reads;
    state.refreshAccount();
    await nextTick();
    const before = state.currentPlatformId;
    state.selectPlatform(before === 'panoptes' ? 'protocrm' : 'panoptes');
    state.selectPlatform(null);
    state.selectPlatform(before);
    releaseSwitch(session({ email: 'after-switch@example.test' }));
    await nextTick();
    assert.equal(root.accountRecord(identity.id).email, 'after-switch@example.test');
    assert.equal(
      reads,
      readsBeforeSwitch + 1,
      'platform switches do not restart an Account refresh',
    );
    assert.strictEqual(state.context.getNode('$user.permissions'), permissionNode);
    // A committed response queued before platform retirement must still refresh
    // the Account; a platform-owned listener must not be called in its successor.
    const source = new Ctx2UiSurfaceRuntime(
      root,
      { host: 'page', kind: 'entry', instanceId: 'account-commit-source' },
      ({ control }) => {
        control.addChild('invocation', undefined, null, 'ui-invocation');
      },
    );
    const ownCommit = { entityKey: 'sys-users', recordId: identity.id, kind: 'update' };
    const oldUser = root.userSessionGeneration;
    const beforeQueuedCommit = reads;
    let retiredNotifications = 0;
    root.registerRecordChangeListener({}, () => retiredNotifications++);
    response = session({ email: 'queued-before-switch@example.test' });
    source.notifyRecordCommitted(ownCommit);
    state.selectPlatform(null);
    assert.equal(source.isActive, false);
    await nextTick();
    assert.equal(root.accountRecord(identity.id).email, 'queued-before-switch@example.test');
    assert.equal(reads, beforeQueuedCommit + 1);
    assert.equal(retiredNotifications, 0);
    // A response confirmed after its original platform surface retired belongs
    // to the same user, including same-user reauthentication. Do not refresh
    // unrelated resources of the new platform.
    const reauthenticated = session({ email: 'queued-before-switch@example.test' });
    const previousProjection = root.userGeneration;
    state.applyPlatformAuthorization({
      session: reauthenticated,
      platformId: state.currentPlatformId,
    });
    assert.notEqual(root.userGeneration, previousProjection);
    assert.equal(root.userSessionGeneration, oldUser);
    let successorNotifications = 0;
    const stop = root.registerRecordChangeListener({}, () => successorNotifications++);
    response = session({ email: 'committed-after-switch@example.test' });
    source.notifyRecordCommitted(ownCommit);
    await nextTick();
    assert.equal(root.accountRecord(identity.id).email, 'committed-after-switch@example.test');
    assert.equal(reads, beforeQueuedCommit + 2);
    assert.equal(successorNotifications, 0);
    stop();
    let release;
    response = new Promise((resolve) => {
      release = resolve;
    });
    state.refreshAccount();
    await nextTick();
    state.setRuntimeUser(null);
    const current = session({ email: 'current@example.test' });
    state.applyPlatformAuthorization({ session: current, platformId: state.currentPlatformId });
    response = session({ email: 'new-session@example.test' });
    state.refreshAccount();
    await nextTick();
    assert.equal(root.accountRecord(identity.id).email, 'new-session@example.test');
    release(session({ email: 'stale@example.test' }));
    await nextTick();
    assert.equal(root.accountRecord(identity.id).email, 'new-session@example.test');
    const readsBeforeStaleCommit = reads;
    source.notifyRecordCommitted(ownCommit);
    await nextTick();
    assert.equal(
      reads,
      readsBeforeStaleCommit,
      'retired authentication cannot refresh its successor',
    );
    assert.equal(invalid, 0);
    response = { status: 'anonymous' };
    state.refreshAccount();
    await nextTick();
    assert.equal(invalid, 1);
    state.setRuntimeUser(null);
    assert.equal(state.context.getNode('$user.fields'), null);
  } finally {
    state.destroy();
  }
});

test('Account verification and image requests use the lightweight session and explicit platform', async () => {
  const { UiBrowserAuthClient } = await import('../../dist/browser/auth-client.js');
  const { UiHostAuthApi } = await import('../../dist/node/auth/host-auth-api.js');
  const { AuthWorkflows } = await import('../../dist/node/auth/workflows.js');
  const { uiPlatformImageUrl, registerUiBrowserPlatformReader } =
    await import('../../dist/browser/ui-platform-request.js');
  const { imageResourcePlatform } = await import('../../dist/node/resources/sysbo-list.js');
  let platform = null;
  const unregister = registerUiBrowserPlatformReader(() => platform);
  const previous = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (input, init) => {
    requests.push({ path: String(input), headers: new Headers(init?.headers) });
    if (String(input).includes('$picture/'))
      return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } });
    const data = String(input).startsWith('/_manatos/')
      ? {
          status: 'authenticated',
          user: identity,
          authMethod: 'password',
          expiresAt: Date.now() + 60_000,
        }
      : identity;
    return Response.json({ success: true, data });
  };
  try {
    const verified = await new UiBrowserAuthClient().verifySession();
    assert.equal(verified.status, 'authenticated');
    assert.deepEqual(verified.user, identity);
    assert.equal(requests.at(-1).path, '/_manatos/auth/session?view=session');
    assert.equal(requests.at(-1).headers.get('x-manatos-platform-id'), 'common');
    const api = new UiHostAuthApi('https://api.example.test', '', undefined, 'test');
    const workflows = new AuthWorkflows(api);
    const issued = workflows.sessions.establish(
      null,
      identity.id,
      'trusted-token',
      Date.now() + 60000,
    );
    assert.equal((await workflows.restore(issued.cookieValue, true)).status, 'authenticated');
    assert.equal(requests.at(-1).path, 'https://api.example.test/api/v1/auth/me?view=session');
    await workflows.restore(issued.cookieValue);
    assert.equal(requests.at(-1).path, 'https://api.example.test/api/v1/auth/me');
    for (const url of [
      '/_manatos/auth/photo?v=1',
      '/_manatos/auth/resources/picture/sys-users/id/photo?variant=thumbnail&revision=r',
      '/_manatos/auth/resources/pictures/sys-users/id/photos/item?revision=r',
    ]) {
      platform = null;
      const common = uiPlatformImageUrl(url);
      assert.equal(
        new URL(common, 'https://ui.example.test').searchParams.get('platformId'),
        'common',
      );
      platform = 'panoptes';
      const switched = uiPlatformImageUrl(common);
      assert.equal(
        new URL(switched, 'https://ui.example.test').searchParams.get('platformId'),
        'panoptes',
      );
      assert.equal(
        new URL(switched, 'https://ui.example.test').searchParams.getAll('platformId').length,
        1,
      );
    }
    assert.equal(
      uiPlatformImageUrl('https://other.example.test/image.png'),
      'https://other.example.test/image.png',
    );
    assert.equal(uiPlatformImageUrl('/assets/logo.svg'), '/assets/logo.svg');
    assert.equal(imageResourcePlatform(undefined, 'common'), 'common');
    assert.equal(imageResourcePlatform('panoptes', undefined), 'panoptes');
    assert.throws(() => imageResourcePlatform('panoptes', 'common'), /Invalid image platform/);
    assert.throws(
      () => imageResourcePlatform(undefined, ['common', 'panoptes']),
      /Invalid image platform/,
    );
    const image = await api.userPhoto('trusted-token', identity.id, 'common');
    assert.equal(image.contentType, 'image/png');
    assert.equal(requests.at(-1).headers.get('x-manatos-platform-id'), 'common');
  } finally {
    unregister();
    globalThis.fetch = previous;
  }
});

test('debugger tab persistence during ReSignIn publishes shell state only after the root is ready', async () => {
  const state = create(Ctx2ApplicationState);
  state.setRuntimeUser(user(['panoptes']), 'password');
  state.selectPlatform('panoptes');
  state.setUserSession('expired');
  const errors = [];
  const readiness = [];
  let writes = 0;
  const stopState = state.subscribe((change) => {
    if (change === 'uiState') {
      readiness.push(state.nativeRoot.isReady);
      void state.availablePlatforms;
    }
  });
  const stopContext = state.context.subscribe(() => {
    if (state.nativeRoot.isReady) return;
    writes++;
    try {
      state.debuggerState.updateCtxView('ctx', {
        expandedPaths: writes % 2 ? ['ctx', 'ctx.runtime'] : ['ctx'],
      });
    } catch (error) {
      errors.push(error);
    }
  });
  try {
    const auth = platformAuth(['panoptes']);
    state.applyPlatformAuthorization(
      await loadUiPlatformAuthorization(auth, identity, 'password', 'panoptes'),
    );
    state.setUserSession('active', Date.now() + 60_000);
    await Promise.resolve();
    assert.ok(writes > 1, 'ReSignIn performs structural publication');
    assert.deepEqual(errors, []);
    assert.ok(readiness.length > 0);
    assert.ok(readiness.every(Boolean), 'no shell reads during incomplete publication');
    assert.equal(state.currentPlatformId, 'panoptes');
    assert.deepEqual(state.nativeRoot.allowedPlatformIds, ['panoptes']);
    assert.equal(state.context.getNode('$user.session.status').getValue(), 'active');
    assert.deepEqual(
      state.debuggerState.ctxView('ctx').expandedPaths,
      writes % 2 ? ['ctx', 'ctx.runtime'] : ['ctx'],
    );
  } finally {
    stopContext();
    stopState();
    state.destroy();
  }
});

test('password ReSignIn obtains a fresh CSRF token before posting after browser session expiry', async () => {
  const { UiBrowserAuthClient } = await import('../../dist/browser/auth-client.js');
  const { BrowserAuthSessions } = await import('../../dist/node/auth/browser-sessions.js');
  let now = Date.now();
  const sessions = new BrowserAuthSessions(() => now);
  let cookie = null;
  let denied = 0;
  let expireBeforePost = false;
  let rejectCredentials = false;
  const requests = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const path = String(input).split('/').at(-1);
    requests.push(path);
    if (path === 'csrf') {
      if (!cookie || !sessions.read(cookie)) cookie = sessions.createAnonymous().cookieValue;
      return Response.json({ success: true, data: { csrfToken: sessions.read(cookie).csrfToken } });
    }
    assert.equal(path, 'signin');
    if (expireBeforePost) {
      expireBeforePost = false;
      now += 60_001;
    }
    const existing = cookie && sessions.read(cookie);
    if (!existing || new Headers(init.headers).get('x-manatos-csrf') !== existing.csrfToken) {
      denied++;
      return Response.json({ success: false, error: { code: 'CSRF_INVALID' } }, { status: 403 });
    }
    if (rejectCredentials) {
      return Response.json(
        { success: false, error: { code: 'INVALID_CREDENTIALS' } },
        { status: 401 },
      );
    }
    cookie = sessions.establish(cookie, identity.id, 'trusted-token', now + 60_000).cookieValue;
    return Response.json({
      success: true,
      data: { user: identity, csrfToken: sessions.read(cookie).csrfToken },
    });
  };
  try {
    const client = new UiBrowserAuthClient();
    assert.deepEqual(await client.signIn('Ada', 'test-password'), identity);
    now += 60_001;
    assert.equal(sessions.read(cookie), null);
    assert.deepEqual(await client.signIn('Ada', 'test-password'), identity);
    assert.equal(denied, 0);
    assert.deepEqual(requests, ['csrf', 'signin', 'csrf', 'signin']);

    // Expiry between the fresh CSRF read and POST still permits one safe retry.
    requests.length = 0;
    expireBeforePost = true;
    assert.deepEqual(await client.signIn('Ada', 'test-password'), identity);
    assert.equal(denied, 1);
    assert.deepEqual(requests, ['csrf', 'signin', 'csrf', 'signin']);

    // Invalid credentials must not be retried as a CSRF failure.
    requests.length = 0;
    rejectCredentials = true;
    await assert.rejects(
      client.signIn('Ada', 'wrong-password'),
      (error) => error instanceof UiBrowserAuthError && error.status === 401,
    );
    assert.deepEqual(requests, ['csrf', 'signin']);
  } finally {
    globalThis.fetch = previous;
  }
});

test('debugger persistence cannot reenter platform selection during Entry retirement', async () => {
  const state = create(Ctx2ApplicationState);
  state.setRuntimeUser(user(), 'password');
  state.selectPlatform('protocrm');
  const root = state.nativeRoot;
  const page = new Ctx2UiSurfaceRuntime(
    root,
    { host: 'page', kind: 'entry', instanceId: 'switch-retirement' },
    ({ control }) => control.addChild('invocation', undefined, null, 'ui-invocation'),
  );
  const errors = [];
  let writes = 0;
  const stop = state.context.subscribe(
    page.levelPath,
    'deleting',
    () => {
      writes++;
      try {
        state.debuggerState.updateCtxView('ctx', { expandedPaths: ['ctx', 'ctx.runtime'] });
      } catch (error) {
        errors.push(error);
      }
    },
    { includeDescendants: false },
  );
  try {
    state.selectPlatform('panoptes');
    await Promise.resolve();
    assert.equal(writes, 1);
    assert.deepEqual(errors, []);
    assert.equal(root.isReady, true);
    assert.equal(state.currentPlatformId, 'panoptes');
    assert.equal(page.isActive, false);
    assert.deepEqual(state.debuggerState.ctxView('ctx').expandedPaths, ['ctx', 'ctx.runtime']);
  } finally {
    stop();
    state.destroy();
  }
});

test('debugger persistence cannot change platform during old-user Entry retirement', async () => {
  const state = create(Ctx2ApplicationState);
  state.setRuntimeUser(user(), 'password');
  state.selectPlatform('protocrm');
  const root = state.nativeRoot;
  const page = new Ctx2UiSurfaceRuntime(
    root,
    { host: 'page', kind: 'entry', instanceId: 'identity-retirement' },
    ({ control }) => control.addChild('invocation', undefined, null, 'ui-invocation'),
  );
  const errors = [];
  let writes = 0;
  const stop = state.context.subscribe(
    page.levelPath,
    'deleting',
    () => {
      writes++;
      try {
        state.debuggerState.updateCtxView('ctx', { expandedPaths: ['ctx', 'ctx.runtime'] });
      } catch (error) {
        errors.push(error);
      }
    },
    { includeDescendants: false },
  );
  try {
    const nextIdentity = { ...identity, id: 'g1-b', role: 'User' };
    state.applyAuthorizationContext(
      createRuntimeUserContext(
        nextIdentity,
        createRuntimeUserPermissions('User', { panoptes: { platformAccess: true } }, grants),
      ),
      root.authorizationGeneration,
      'password',
      undefined,
      'panoptes',
    );
    await Promise.resolve();
    assert.equal(writes, 1);
    assert.deepEqual(errors, []);
    assert.equal(root.isReady, true);
    assert.equal(state.currentPlatformId, 'panoptes');
    assert.equal(root.preferenceOwnerId, nextIdentity.id);
    assert.equal(page.isActive, false);
  } finally {
    stop();
    state.destroy();
  }
});

test('C1: native owner refreshes policy deltas on platform entry and committed hierarchy changes', async () => {
  const state = create(Ctx2ApplicationState);
  const actor = { id: 'c1-user', name: 'C1', role: 'Superuser' };
  const base = createRuntimeUserPermissions(
    actor.role,
    { panoptes: { platformAccess: true }, protocrm: { platformAccess: true } },
    { 'sys-users': { read: true }, 'sys-principals': { read: true } },
  );
  const session = (granted, defaults = base) => ({
    status: 'authenticated',
    user: {
      ...actor,
      permissions: granted
        ? { ...defaults, platformEntityOverrides: { panoptes: { 'sys-users': { create: true } } } }
        : defaults,
    },
    authMethod: 'password',
    expiresAt: Date.now() + 60_000,
  });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  let response = session(true);
  let reads = 0;
  let invalid = 0;
  try {
    state.configureAccountRefresh(
      async () => {
        reads++;
        return response;
      },
      () => invalid++,
      () => {},
    );
    state.applyPlatformAuthorization({ session: response, platformId: 'protocrm' });
    const root = state.nativeRoot;
    const node = state.context.getNode('$user.permissions');
    const hasCreate = () => state.entityCapabilitiesFor('sys-users').create;
    assert.equal(hasCreate(), false);
    response = session(false);
    state.selectPlatform('panoptes');
    await tick();
    assert.equal(reads, 1);
    assert.equal(hasCreate(), false);
    assert.strictEqual(state.context.getNode('$user.permissions'), node);
    response = session(true);
    root.notifyRecordCommitted({}, root.sessionGeneration, root.userSessionGeneration, {
      entityKey: 'sys-principals',
      recordId: 'changed-principal',
      kind: 'update',
    });
    await tick();
    assert.equal(reads, 2);
    assert.equal(hasCreate(), true);
    let release;
    response = new Promise((resolve) => {
      release = resolve;
    });
    state.refreshAccount();
    await tick();
    state.selectPlatform('protocrm');
    assert.equal(hasCreate(), false);
    state.selectPlatform('panoptes');
    response = session(false);
    release(session(true));
    await tick();
    assert.equal(hasCreate(), false);
    assert.equal(reads, 4);
    state.selectPlatform('protocrm');
    assert.equal(hasCreate(), false);
    state.selectPlatform('panoptes');
    response = session(true);
    await tick();
    assert.equal(hasCreate(), true);
    assert.equal(base.platforms.common.entities['sys-users'].create, false);
    assert.equal(invalid, 0);
    const changedBase = createRuntimeUserPermissions(
      actor.role,
      { panoptes: { platformAccess: true } },
      { 'sys-users': { read: true, create: true } },
    );
    response = session(false, changedBase);
    state.refreshAccount();
    await tick();
    assert.equal(invalid, 1, 'a policy refresh cannot replace default authority');
    assert.strictEqual(state.context.getNode('$user.permissions'), node);
  } finally {
    state.destroy();
  }
});

test('platform selection follows the editable Entry chain, including nested popups and tab state updates', async () => {
  const state = create(Ctx2ApplicationState);
  const events = [];
  const stop = state.subscribe((change) => {
    if (change === 'platformLock') events.push(state.platformSelectionLocked);
  });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  let page;
  let child;
  let nested;
  try {
    state.setRuntimeUser(user());
    state.selectPlatform('panoptes');
    page = new Ctx2UiEntryPageRuntime(state.nativeRoot, 'sys-principals', undefined, {
      invocation: { purpose: 'view' },
    });
    assert.equal(state.platformSelectionLocked, false);
    child = new Ctx2UiEntryPageRuntime(state.nativeRoot, 'sys-users', undefined, {
      host: 'popup',
      parent: page.surface,
      invocation: { purpose: 'edit' },
      permissions: { update: true },
    });
    assert.equal(state.platformSelectionLocked, true);
    await tick();
    assert.deepEqual(events, [true]);
    state.selectPlatform('protocrm');
    assert.equal(state.currentPlatformId, 'panoptes');
    state.uiState.updateSeedable((tab) => ({ ...tab, platformId: 'protocrm' }));
    await tick();
    assert.equal(state.currentPlatformId, 'panoptes');
    assert.equal(state.uiState.tab.platformId, 'panoptes');
    assert.equal(child.isActive, true);
    nested = new Ctx2UiEntryPageRuntime(state.nativeRoot, 'sys-principals', undefined, {
      host: 'popup',
      parent: child.surface,
      invocation: { purpose: 'create' },
      permissions: { create: true },
    });
    await tick();
    assert.deepEqual(events, [true]);
    nested.dispose();
    await tick();
    assert.equal(state.platformSelectionLocked, true);
    assert.deepEqual(events, [true]);
    child.dispose();
    await tick();
    assert.equal(state.platformSelectionLocked, false);
    assert.deepEqual(events, [true, false]);
    assert.equal(page.isActive, true);
    state.selectPlatform(null);
    assert.equal(state.currentPlatformId, null);
    assert.equal(page.isActive, false);
  } finally {
    nested?.dispose();
    child?.dispose();
    page?.dispose();
    stop();
    state.destroy();
  }
});

test('an editable root Entry locks platform selection even before its fields are loaded', async () => {
  const state = create(Ctx2ApplicationState);
  let page;
  try {
    state.setRuntimeUser(user());
    state.selectPlatform('panoptes');
    page = new Ctx2UiEntryPageRuntime(state.nativeRoot, 'sys-principals', undefined, {
      invocation: { purpose: 'create' },
      permissions: { create: true },
    });
    assert.equal(state.platformSelectionLocked, true);
    state.selectPlatform(null);
    assert.equal(state.currentPlatformId, 'panoptes');
    page.dispose();
    assert.equal(state.platformSelectionLocked, false);
    state.selectPlatform('protocrm');
    assert.equal(state.currentPlatformId, 'protocrm');
  } finally {
    page?.dispose();
    state.destroy();
  }
});

test('shared ReSignIn verification commits only current same-owner grants, without another session read', async () => {
  const auth = platformAuth(['panoptes']);
  const state = { currentPlatformId: 'panoptes', nativeRoot: { authorizationGeneration: 1 } };
  const lifecycle = {
    generation: 1,
    status: 'interrupted',
    logoutPending: false,
    connectivityVerified: true,
  };
  let current = true;
  const commits = [];
  const options = {
    auth,
    state,
    owner: identity,
    method: 'password',
    lifecycle: () => lifecycle,
    isCurrent: () => current,
    commit: (value) => commits.push(value),
  };
  const verify = (session) => verifyUiReSignIn({ ...options, checkedSession: session });
  const session = await auth.session();
  await verify(session);
  assert.equal(commits.length, 1);
  assert.equal(commits[0].platformId, 'panoptes');
  assert.deepEqual(auth.calls, ['session']);
  for (const invalid of [
    { status: 'anonymous' },
    { ...session, authMethod: 'google' },
    { ...session, user: { ...session.user, id: 'foreign' } },
  ])
    await assert.rejects(verify(invalid), /original account/);
  current = false;
  await assert.rejects(verify(), /changed/);
  current = true;
  for (const [key, value] of [
    ['status', 'authenticated'],
    ['logoutPending', true],
    ['connectivityVerified', false],
  ]) {
    const original = lifecycle[key];
    lifecycle[key] = value;
    await assert.rejects(verify(session), /changed/);
    lifecycle[key] = original;
  }
  let finish;
  const pending = verifyUiReSignIn({
    ...options,
    auth: {
      session: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    },
    checkedSession: undefined,
  });
  ++state.nativeRoot.authorizationGeneration;
  finish(session);
  await assert.rejects(pending, /changed/);
  const stalePlatform = verify(session);
  state.currentPlatformId = 'protocrm';
  await assert.rejects(stalePlatform, /changed/);
  const staleGeneration = verify(session);
  ++lifecycle.generation;
  await assert.rejects(staleGeneration, /changed/);
  const cancelled = verify(session);
  current = false;
  await assert.rejects(cancelled, /changed/);
  assert.equal(commits.length, 1);
});

test('expired or invalid session snapshots cannot publish authorization at either verification boundary', async () => {
  const state = create(Ctx2ApplicationState);
  const auth = platformAuth(['panoptes']);
  const session = await auth.session();
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  try {
    for (const expiresAt of [
      now - 1,
      now,
      NaN,
      Infinity,
      undefined,
      'invalid',
      0,
      -1,
      now + 60_000.5,
      8_640_000_000_000_001,
      Number.MAX_SAFE_INTEGER,
    ]) {
      const expected =
        expiresAt === now - 1 || expiresAt === now
          ? { code: 'SESSION_EXPIRED', status: 401 }
          : { code: 'INVALID_RESPONSE', status: 502 };
      await assert.rejects(
        loadUiPlatformAuthorization(auth, identity, 'password', null, { ...session, expiresAt }),
        expected,
      );
    }
    const short = { ...session, expiresAt: now + 1 };
    const authorization = await loadUiPlatformAuthorization(
      auth,
      identity,
      'password',
      null,
      short,
    );
    const generation = state.nativeRoot.authorizationGeneration;
    now++;
    assert.throws(() => state.applyPlatformAuthorization(authorization), {
      code: 'SESSION_EXPIRED',
      status: 401,
    });
    assert.equal(state.nativeRoot.authorizationGeneration, generation);
    assert.equal(state.nativeRoot.preferenceOwnerId, null);
    let committed = false;
    const pending = verifyUiReSignIn({
      auth,
      state,
      owner: identity,
      method: 'password',
      lifecycle: () => ({
        generation: 1,
        status: 'interrupted',
        logoutPending: false,
        connectivityVerified: true,
      }),
      isCurrent: () => true,
      commit: () => {
        committed = true;
      },
      checkedSession: { ...session, expiresAt: now + 1 },
    });
    now++;
    await assert.rejects(pending, { code: 'SESSION_EXPIRED', status: 401 });
    assert.equal(committed, false);
    assert.equal(state.nativeRoot.preferenceOwnerId, null);
  } finally {
    Date.now = originalNow;
    state.destroy();
  }
});

test('COM-05 retained-session verifier distinguishes automatic recovery from confirmed interruption', async () => {
  const auth = platformAuth(['panoptes']);
  const state = { currentPlatformId: 'panoptes', nativeRoot: { authorizationGeneration: 1 } };
  const lifecycle = {
    generation: 1,
    status: 'unverified',
    logoutPending: false,
    connectivityVerified: true,
  };
  const commits = [];
  const options = {
    auth,
    state,
    owner: identity,
    method: 'password',
    lifecycle: () => lifecycle,
    isCurrent: () => true,
    commit: (value) => commits.push(value),
    checkedSession: undefined,
    expectedStatus: 'unverified',
  };
  await verifyUiReSignIn(options);
  assert.equal(commits.length, 1);
  for (const checkedSession of [
    { status: 'anonymous' },
    { ...commits[0].session, expiresAt: Date.now() - 1 },
    { ...commits[0].session, authMethod: 'google' },
  ])
    await assert.rejects(verifyUiReSignIn({ ...options, checkedSession }), {
      code: 'SESSION_EXPIRED',
      status: 401,
    });
  await assert.rejects(
    verifyUiReSignIn({
      ...options,
      checkedSession: { ...commits[0].session, user: { ...identity, permissions: null } },
    }),
    /Invalid session permission projection/,
  );
  for (const checkedSession of [
    { status: 'unknown' },
    { ...commits[0].session, user: { ...identity, id: null } },
    { ...commits[0].session, authMethod: undefined },
    { ...commits[0].session, expiresAt: null },
  ]) {
    let interrupted = false;
    await assert.rejects(
      recoverUiRetainedSession(
        () => verifyUiReSignIn({ ...options, checkedSession }),
        options.isCurrent,
        () => {
          interrupted = true;
        },
      ),
      { code: 'INVALID_RESPONSE', status: 502 },
    );
    assert.equal(interrupted, false);
  }
  lifecycle.status = 'interrupted';
  await assert.rejects(verifyUiReSignIn(options), /changed/);
  lifecycle.status = 'restoring';
  await verifyUiReSignIn({ ...options, expectedStatus: 'restoring' });
  assert.equal(commits.length, 2);
});

test('COM-05 canonical recovery only requests ReSignIn for confirmed expiry or an already interrupted owner', async () => {
  let current = true;
  let verifies = 0;
  let interruptions = 0;
  const isCurrent = () => current;
  const interrupt = () => {
    interruptions++;
  };
  const expired = new UiBrowserAuthError('SESSION_EXPIRED', 'Expired', 401);
  const unavailable = new UiBrowserAuthError('API_UNAVAILABLE', 'Unavailable', 503);
  const verify = async () => {
    verifies++;
  };
  assert.equal(await recoverUiRetainedSession(verify, isCurrent, interrupt), true);
  assert.equal(await recoverUiRetainedSession(verify, isCurrent, interrupt, true), false);
  assert.equal(verifies, 1);
  assert.equal(interruptions, 1);
  assert.equal(
    await recoverUiRetainedSession(
      async () => {
        throw expired;
      },
      isCurrent,
      interrupt,
    ),
    false,
  );
  assert.equal(interruptions, 2);
  await assert.rejects(
    recoverUiRetainedSession(
      async () => {
        throw unavailable;
      },
      isCurrent,
      interrupt,
    ),
    { code: 'API_UNAVAILABLE' },
  );
  const uncertain = new UiBrowserAuthError('SESSION_EXPIRED', 'Uncertain', 503);
  await assert.rejects(
    recoverUiRetainedSession(
      async () => {
        throw uncertain;
      },
      isCurrent,
      interrupt,
    ),
    { code: 'SESSION_EXPIRED', status: 503 },
  );
  await assert.rejects(
    recoverUiRetainedSession(
      async () => {
        current = false;
        throw expired;
      },
      isCurrent,
      interrupt,
    ),
    /changed/,
  );
  await assert.rejects(recoverUiRetainedSession(verify, isCurrent, interrupt, true), /changed/);
  assert.equal(interruptions, 2);
  assert.equal(verifies, 1);
});

test('R4 protected navigation distinguishes verified identity, confirmed interruption and uncertain verification', async () => {
  const owner = { id: 'navigation-owner', name: 'Owner', role: 'User' };
  const session = {
    status: 'authenticated',
    user: owner,
    authMethod: 'password',
    expiresAt: Date.now() + 60_000,
  };
  let response = session;
  const auth = { verifySession: async () => response };
  const verify = () => verifyUiProtectedNavigationSession(auth, owner, 'password');
  assert.deepEqual(await verify(), { status: 'verified' });
  for (const invalidated of [
    { status: 'anonymous' },
    { ...session, user: { ...owner, id: 'other-owner' } },
    { ...session, authMethod: null },
    { ...session, expiresAt: Date.now() - 1 },
  ]) {
    response = invalidated;
    assert.deepEqual(await verify(), { status: 'interrupted' });
  }
  for (const malformed of [
    null,
    { ...session, expiresAt: Date.now() + 60_000.5 },
    { ...session, user: { ...owner, id: null } },
    { ...session, authMethod: undefined },
  ]) {
    response = malformed;
    const result = await verify();
    assert.equal(result.status, 'unverified');
    assert.equal(result.error.code, 'INVALID_RESPONSE');
    assert.equal(result.error.status, 502);
  }
  for (const error of [
    new UiBrowserAuthError('UI_HOST_UNAVAILABLE', 'Unavailable', 503),
    new UiBrowserAuthError('SESSION_EXPIRED', 'Uncertain', 503),
    new UiBrowserAuthError('AUTH_FAILED', 'Uncertain', 401),
    new Error('Uncertain verification'),
  ]) {
    auth.verifySession = async () => {
      throw error;
    };
    assert.deepEqual(await verify(), { status: 'unverified', error });
  }
  auth.verifySession = async () => {
    throw new UiBrowserAuthError('SESSION_EXPIRED', 'Expired', 401);
  };
  assert.deepEqual(await verify(), { status: 'interrupted' });
});

test('Q2 diagnostic authority follows real CTX2 owner, expiry and debugger eligibility', () => {
  const state = create(Ctx2ApplicationState);
  state.context.getNode('ctx.system.runtime.developerMode').setValue(false);
  const history = new ApiTrafficHistory();
  let status = 'anonymous';
  let blocked = false;
  let logoutPending = false;
  const scope = () => uiBrowserDiagnosticScope(state, status, blocked, logoutPending);
  const unregister = history.registerScope(scope);
  const stop = state.subscribe(() => history.synchronizeScope());
  try {
    assert.equal(scope().access, 'retired');
    state.context.getNode('ctx.system.runtime.developerMode').setValue(true);
    assert.equal(scope().access, 'active');
    const guest = history.record({ requestId: 'guest', method: 'GET', path: '/guest' });
    guest.complete({ status: 200, ok: true });
    status = 'restoring';
    history.synchronizeScope();
    assert.equal(scope().access, 'suspended');
    assert.deepEqual(history.entries(), []);
    state.setRuntimeUser(user(), 'password');
    status = 'authenticated';
    state.setUserSession('active', Date.now() + 60_000);
    history.synchronizeScope();
    assert.equal(scope().access, 'active');
    assert.deepEqual(history.entries(), []);
    const generation = history.captureGeneration();
    history.record({ requestId: 'admin', method: 'GET', path: '/admin' }).complete({
      status: 200,
      ok: true,
    });
    state.applyAuthorizationContext(user());
    assert.equal(history.captureGeneration(), generation);
    assert.equal(history.entries().length, 1);
    for (const suspended of ['restoring', 'unverified', 'interrupted']) {
      status = suspended;
      history.synchronizeScope();
      assert.equal(scope().access, 'suspended');
      assert.deepEqual(history.entries(), []);
      status = 'authenticated';
      history.synchronizeScope();
      assert.equal(history.entries().length, 1);
    }
    blocked = true;
    history.synchronizeScope();
    assert.equal(scope().access, 'suspended');
    blocked = false;
    history.synchronizeScope();
    assert.equal(history.entries().length, 1);
    state.setUserSession('active', Date.now() - 1);
    assert.equal(scope().access, 'retired');
    assert.deepEqual(history.entries(), []);
    state.setUserSession('active', Date.now() + 60_000);
    history.record({ requestId: 'new-session', method: 'GET', path: '/admin' }).complete({
      status: 200,
      ok: true,
    });
    logoutPending = true;
    history.synchronizeScope();
    assert.equal(scope().access, 'retired');
    assert.deepEqual(history.entries(), []);
    state.setRuntimeUser(null);
    logoutPending = false;
    status = 'anonymous';
    history.synchronizeScope();
    assert.equal(scope().access, 'active');
    assert.deepEqual(history.entries(), []);
    const ordinary = { ...identity, role: 'User' };
    state.setRuntimeUser(
      createRuntimeUserContext(ordinary, createRuntimeUserPermissions('User', {}, grants)),
      'password',
    );
    status = 'authenticated';
    state.setUserSession('active', Date.now() + 60_000);
    history.synchronizeScope();
    assert.equal(scope().access, 'active');
    history.record({ requestId: 'developer', method: 'GET', path: '/developer' }).complete({
      status: 200,
      ok: true,
    });
    state.context.getNode('ctx.system.runtime.developerMode').setValue(false);
    history.synchronizeScope();
    assert.equal(scope().access, 'retired');
    assert.deepEqual(history.entries(), []);
  } finally {
    stop();
    unregister();
    state.destroy();
  }
});

test('PERM-04 owner collection admission changes refresh resources but explanation-only changes do not', () => {
  const state = create(Ctx2ApplicationState);
  try {
    const root = state.nativeRoot;
    const base = permissions(['panoptes', 'protocrm']);
    const decision = (scope, code) => ({ scope, explanations: [{ code }] });
    const path = (scope, code) => ({
      collectionKey: 'emailAddresses',
      sourceEntityKey: 'sys-principal-email-addresses',
      targetEntityKey: 'sys-email-addresses',
      resolveOrCreate: true,
      read: decision('scoped', 'ownerCollectionRead'),
      initial: decision('none', 'ownerCollectionInitial'),
      edit: decision(scope, code),
    });
    const snapshot = (scope, code = 'ownerCollectionEdit') =>
      createRuntimeUserContext(identity, {
        ...base,
        ownerCollectionPermissions: Object.fromEntries(
          ['common', 'panoptes', 'protocrm'].map((key) => [
            key,
            { 'sys-principals': [path(scope, code)] },
          ]),
        ),
      });
    state.setRuntimeUser(snapshot('scoped'));
    let notifications = 0;
    const stop = root.registerRecordChangeListener(
      {},
      () => {},
      true,
      () => notifications++,
    );
    const generation = root.authorizationGeneration;
    assert.equal(
      root.refreshAccountFields(
        snapshot('scoped', 'ownerCollectionRead'),
        root.userGeneration,
        true,
      ),
      true,
    );
    assert.equal(notifications, 0);
    assert.equal(root.authorizationGeneration, generation);
    assert.equal(root.refreshAccountFields(snapshot('none'), root.userGeneration, true), true);
    assert.equal(notifications, 1);
    assert.equal(root.authorizationGeneration, generation + 1);
    root.setUser(snapshot('scoped'));
    assert.equal(notifications, 2);
    const invalid = snapshot('invalid');
    assert.throws(() => root.setUser(invalid));
    assert.equal(notifications, 2);
    stop();
  } finally {
    state.destroy();
  }
});

test('R1 verified authorization publishes expiry with grants; malformed replacements preserve the owner and timer', async (t) => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const state = create(Ctx2ApplicationState);
  const auth = platformAuth(['panoptes']);
  const original = { ...(await auth.session()), expiresAt: now + 2_000 };
  const observed = [];
  const stop = state.subscribe(() => {
    if (state.nativeRoot.isReady && state.nativeRoot.preferenceOwnerId) {
      observed.push({
        expiry: state.nativeRoot.userSessionExpiresAt,
        status: state.context.getNode('$user.session.status').getValue(),
      });
    }
  });
  try {
    state.applyPlatformAuthorization({ session: original, platformId: 'panoptes' });
    assert.ok(observed.length > 0);
    assert.ok(
      observed.every((value) => value.expiry === original.expiresAt && value.status === 'active'),
    );
    const generation = state.nativeRoot.authorizationGeneration;
    const permissionNode = state.context.getNode('$user.permissions');
    for (const expiresAt of [0, -1, NaN, Infinity, now + 500.5, 8_640_000_000_000_001]) {
      const malformed = { ...original, expiresAt };
      assert.throws(
        () => state.applyPlatformAuthorization({ session: malformed, platformId: 'panoptes' }),
        { code: 'INVALID_RESPONSE', status: 502 },
      );
      assert.throws(
        () => state.setUserSession('active', expiresAt),
        /invalid UI session expiration/i,
      );
      assert.throws(
        () =>
          state.nativeRoot.applyAuthorization(user(), generation, 'password', undefined, expiresAt),
        /invalid UI session expiration/i,
      );
      assert.equal(state.nativeRoot.authorizationGeneration, generation);
      assert.strictEqual(state.context.getNode('$user.permissions'), permissionNode);
      assert.equal(state.nativeRoot.userSessionExpiresAt, original.expiresAt);
      assert.equal(state.context.getNode('$user.session.status').getValue(), 'active');
    }
    t.mock.timers.tick(2_001);
    assert.equal(state.context.getNode('$user.session.status').getValue(), 'expired');
    assert.equal(state.nativeRoot.userSessionExpiresAt, original.expiresAt);
  } finally {
    stop();
    state.destroy();
    t.mock.timers.reset();
  }
});

test('R1 capped timers recheck absolute expiry and replaced owners cannot expire a newer session', async (t) => {
  const now = Date.now();
  let wallTime = now;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clock = t.mock.method(Date, 'now', () => wallTime);
  const state = create(Ctx2ApplicationState);
  const auth = platformAuth(['panoptes']);
  const cap = 2_147_483_647;
  try {
    const original = { ...(await auth.session()), expiresAt: now + cap + 2_000 };
    state.applyPlatformAuthorization({ session: original, platformId: 'panoptes' });
    // The monotonic timer fires even if the wall clock moved backwards.
    wallTime += cap - 1_000;
    t.mock.timers.tick(cap);
    assert.equal(state.context.getNode('$user.session.status').getValue(), 'active');
    assert.equal(state.nativeRoot.userSessionExpiresAt, original.expiresAt);
    const replacement = { ...original, expiresAt: original.expiresAt + 5_000 };
    state.applyPlatformAuthorization({ session: replacement, platformId: 'panoptes' });
    wallTime += 3_001;
    t.mock.timers.tick(3_001);
    assert.equal(state.context.getNode('$user.session.status').getValue(), 'active');
    assert.equal(state.nativeRoot.userSessionExpiresAt, replacement.expiresAt);
    wallTime += 5_000;
    t.mock.timers.tick(5_000);
    assert.equal(state.context.getNode('$user.session.status').getValue(), 'expired');
    state.setRuntimeUser(null);
    t.mock.timers.tick(cap);
    assert.equal(state.context.getNode('$user.session'), null);
    assert.equal(state.nativeRoot.userSessionExpiresAt, null);
  } finally {
    state.destroy();
    t.mock.timers.reset();
    clock.mock.restore();
  }
});

test('R1 publication cannot release an expired or synchronously superseded verified snapshot', async (t) => {
  let now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now);
  const state = create(Ctx2ApplicationState);
  const auth = platformAuth(['panoptes']);
  const original = { ...(await auth.session()), expiresAt: now + 60_000 };
  try {
    const first = { ...original, expiresAt: now + 1 };
    const expire = state.subscribe(() => {
      if (state.nativeRoot.preferenceOwnerId) now = first.expiresAt;
    });
    try {
      assert.throws(
        () => state.applyPlatformAuthorization({ session: first, platformId: 'panoptes' }),
        { code: 'SESSION_EXPIRED', status: 401 },
      );
      assert.equal(state.context.getNode('$user.session.status').getValue(), 'expired');
    } finally {
      expire();
    }
    const successor = { ...original, expiresAt: now + 120_000 };
    let replaced = false;
    const replace = state.subscribe(() => {
      if (replaced) return;
      replaced = true;
      state.applyPlatformAuthorization({ session: successor, platformId: 'panoptes' });
    });
    try {
      assert.throws(
        () => state.applyPlatformAuthorization({ session: original, platformId: 'panoptes' }),
        /authentication session has changed/i,
      );
      assert.equal(state.nativeRoot.userSessionExpiresAt, successor.expiresAt);
      assert.equal(state.context.getNode('$user.session.status').getValue(), 'active');
    } finally {
      replace();
    }
  } finally {
    state.destroy();
    clock.mock.restore();
  }
});
