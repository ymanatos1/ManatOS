import { runtimeUserFromAuthorization } from '../../dist/authorization/ui-authorization.js';
import { userWithGrants } from '../../../test/fixtures/native-user.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiSurfaceRuntime } from '../../dist/runtime/surface/ctx2-surface-runtime.js';
import { runtimeUserWithoutPlatform } from '../../dist/authorization/ui-authorization.js';
import { createLegacyUiNavigationState } from '../../dist/navigation/legacy-ui-navigation.js';
import {
  ContextTreeRuntime,
  MANATOS_COMPANY,
  createHostSystemContext,
  createRuntimeCompanyContext,
  createEffectiveRuntimeContext,
  createRuntimeSemanticContext,
  createRuntimeUserContext,
  createRuntimeUserPermissions,
} from '@manatos/shared';

const options = { clientKind: 'ctx2-ui-test', clientVersion: '1.0', runtimeMode: 'test' };
const identity = { id: 'one', name: 'Person', role: 'Administrator' };

test('protoCRM execution navigation does not require administrative Application reads', () => {
  const owner = new Ctx2UiRoot(options);
  try {
    owner.selectPlatform(MANATOS_COMPANY.platforms.find((p) => p.id === 'protocrm'));
    for (const [role, access] of [
      ['User', true],
      ['Superuser', true],
      ['Admin', true],
      ['Guest', false],
      ['User', false],
    ]) {
      owner.applyAuthorization(
        runtimeUserFromAuthorization({
          platformId: 'protocrm',
          user: { ...identity, role },
          platformCapabilities: { platformAccess: access },
          entities: { 'sys-applications': { read: false } },
        }),
        owner.authorizationGeneration,
      );
      assert.equal(
        owner.navigation.primary.some((item) => item.id === 'app-playground'),
        access,
      );
      assert.equal(
        owner.navigation.workspace.some((item) => item.id === 'app-playground'),
        access,
      );
      assert.equal(
        owner.navigation.workspace.some((item) =>
          item.children.some((child) => child.id === 'applications'),
        ),
        false,
      );
    }
  } finally {
    owner.dispose();
  }
});

test('same-user same-platform role change retires the old physical workspace and replay epoch', () => {
  const owner = new Ctx2UiRoot(options);
  try {
    const admin = runtimeUserWithoutPlatform(
      { ...identity, role: 'Admin' },
      owner.currentPlatformId,
    );
    owner.setUser(admin, 'password');
    const page = new Ctx2UiSurfaceRuntime(
      owner,
      { host: 'page', kind: 'page', instanceId: 'role-change' },
      ({ control, data }) => {
        control.addChild('invocation', undefined, null, 'ui-invocation');
        data.addChild('privileged', true);
      },
    );
    const epoch = owner.sessionGeneration;
    owner.setUser(admin);
    assert.equal(owner.sessionGeneration, epoch);
    assert.equal(page.isActive, true);
    owner.setUser(
      runtimeUserWithoutPlatform({ ...identity, role: 'User' }, owner.currentPlatformId),
    );
    assert.notEqual(owner.sessionGeneration, epoch);
    assert.equal(page.isActive, false);
    assert.equal(owner.context.getNode('ctx.ui.level'), null);
    assert.equal(owner.authenticationMethod, 'password');
  } finally {
    owner.dispose();
  }
});
const walk = (root, fn) => {
  fn(root);
  for (const child of root.getChildren()) walk(child, fn);
};
function legacy(platform, user = null) {
  return new ContextTreeRuntime({
    system: createHostSystemContext({ ...options, currentPlatform: platform }),
    company: createRuntimeCompanyContext(MANATOS_COMPANY, platform),
    runtime: createEffectiveRuntimeContext(
      MANATOS_COMPANY,
      platform,
      user,
      createRuntimeSemanticContext(MANATOS_COMPANY, platform),
    ),
    flow: null,
  });
}

test('15A native owner is isolated from production legacy runtime and initializes matching navigation', () => {
  const owner = new Ctx2UiRoot(options);
  const baseline = legacy(undefined);
  assert.deepEqual(owner.navigation, createLegacyUiNavigationState(baseline, undefined, {}, 'EN'));
  assert.equal(owner.context.getNode('ctx.ui'), null);
  assert.equal(owner.context.getNode('ctx.runtime.user').getValue(), null);
  assert.equal(owner.context.getNode('ctx').getKind(), 'context-root');
});

test('15A anonymous navigation does not emit false missing-user diagnostics', () => {
  const diagnostics = [];
  const owner = new Ctx2UiRoot(options, (diagnostic) => diagnostics.push(diagnostic));
  const first = owner.navigation;
  assert.ok(first.primary.some((item) => item.id === 'home'));
  assert.equal(first.workspace.length, 0);
  assert.deepEqual(diagnostics, [], 'anonymous metadata optional navigation is not an error');
  for (const platform of MANATOS_COMPANY.platforms.filter((candidate) => candidate.enabled)) {
    owner.selectPlatform(platform);
    assert.ok(owner.navigation.primary.some((item) => item.id === 'home'));
    assert.deepEqual(diagnostics, [], `${platform.id} anonymous navigation must not emit errors`);
  }

  owner.setUser(
    runtimeUserWithoutPlatform({ id: 'u1', name: 'User', role: 'Admin' }, owner.currentPlatformId),
  );
  assert.ok(owner.navigation.workspace.some((item) => item.id === 'administration'));
  assert.deepEqual(diagnostics, [], 'authenticated evaluation resolves real permissions');
  owner.setUser(null);
  assert.equal(owner.navigation.workspace.length, 0);
  assert.deepEqual(diagnostics, [], 'logout must not generate missing-user diagnostics');
});

test('absent platform permission scope denies navigation without expression diagnostics', () => {
  const diagnostics = [];
  const owner = new Ctx2UiRoot(options, (diagnostic) => diagnostics.push(diagnostic));
  try {
    owner.selectPlatform(MANATOS_COMPANY.platforms.find((p) => p.id === 'protocrm'));
    owner.setUser(
      createRuntimeUserContext(
        { ...identity, role: 'User' },
        createRuntimeUserPermissions('User', { panoptes: { platformAccess: true } }),
      ),
    );
    assert.equal(
      owner.navigation.primary.some((item) => item.id === 'app-playground'),
      false,
    );
    assert.equal(
      owner.navigation.workspace.some((item) => item.id === 'app-playground'),
      false,
    );
    assert.deepEqual(diagnostics, []);
  } finally {
    owner.dispose();
  }
});

test('15A user projection constructs typed physical children; logout retires them and does not expose credentials', () => {
  const owner = new Ctx2UiRoot(options);
  const userNode = owner.context.getNode('$user');
  owner.setUser(runtimeUserWithoutPlatform(identity, owner.currentPlatformId));
  assert.strictEqual(owner.context.getNode('$user'), userNode);
  assert.equal(owner.context.getNode('$user.fields').getKind(), 'fields');
  assert.equal(owner.context.getNode('$user.fields.id').getKind(), 'field');
  assert.equal(owner.context.getNode('$user.fields.id.value').getValue(), 'one');
  assert.equal(
    owner.context
      .getNode(
        '$user.permissions.platforms.' + owner.currentPlatformId + '.capabilities.platformAccess',
      )
      .getValue(),
    false,
  );
  owner.setUser(null);
  assert.strictEqual(owner.context.getNode('$user'), userNode);
  assert.equal(owner.context.getNode('$user.fields'), null);
  assert.equal(owner.context.getNode('$user').getValue(), null);
  walk(userNode, (node) => assert.doesNotMatch(String(node.getName()), /bearer|password|token/i));
});

test('authenticated method has one canonical $user member across authorization, platform and owner changes', () => {
  const owner = new Ctx2UiRoot(options);
  const originalUserNode = owner.context.getNode('$user');
  const alice = runtimeUserWithoutPlatform(identity, owner.currentPlatformId);
  assert.equal(owner.authenticationMethod, null);
  assert.equal(owner.context.getNode('$user.authenticationMethod'), null);

  owner.setUser(alice, 'password');
  assert.strictEqual(owner.context.getNode('$user'), originalUserNode);
  assert.equal(owner.context.getNode('$user.authenticationMethod').getValue(), 'password');
  const originalSessionGeneration = owner.sessionGeneration;

  owner.setUser(userWithGrants(alice, { 'sys-users': { read: true } }));
  assert.equal(owner.authenticationMethod, 'password', 'grant refresh retains method');
  assert.equal(owner.sessionGeneration, originalSessionGeneration);
  const projection = {
    platformId: owner.currentPlatformId,
    user: identity,
    platformCapabilities: { platformAccess: true },
    entities: { 'sys-users': { read: true } },
  };
  owner.applyAuthorization(runtimeUserFromAuthorization(projection), owner.authorizationGeneration);
  assert.equal(owner.authenticationMethod, 'password', 'API authorization refresh retains method');

  const platform = MANATOS_COMPANY.platforms.find((candidate) => candidate.enabled);
  owner.selectPlatform(null);
  assert.equal(owner.authenticationMethod, 'password', 'selecting no platform retains method');
  owner.selectPlatform(platform);
  assert.equal(owner.authenticationMethod, 'password', 'changing platform retains method');

  owner.setUser(runtimeUserWithoutPlatform(identity, owner.currentPlatformId), 'google');
  assert.equal(owner.authenticationMethod, 'google', 'verified same-user provider sets method');
  assert.throws(
    () => owner.setUser(alice, 'invalid-provider'),
    /Invalid UI session authentication method/,
  );
  assert.equal(owner.authenticationMethod, 'google', 'invalid method cannot mutate session');

  owner.setUser(runtimeUserWithoutPlatform({ id: 'other', name: 'Other', role: 'User' }));
  assert.equal(owner.authenticationMethod, null, 'new principal cannot inherit old method');
  assert.equal(owner.context.getNode('$user.authenticationMethod').getValue(), null);
  owner.setUser(runtimeUserWithoutPlatform(identity), 'microsoft');
  assert.equal(owner.authenticationMethod, 'microsoft');
  assert.throws(() => owner.setUser(null, 'password'), /Unauthenticated/);
  assert.equal(owner.authenticationMethod, 'microsoft');
  owner.setUser(null);
  assert.equal(owner.authenticationMethod, null);
  assert.equal(owner.context.getNode('$user.authenticationMethod'), null);
  assert.strictEqual(owner.context.getNode('$user'), originalUserNode);
});

test('15A selects platform with physical selectors and catalogues, denies stale grants and leaves shared containers owned', () => {
  const owner = new Ctx2UiRoot(options);
  const available = MANATOS_COMPANY.platforms.filter((p) => p.enabled);
  assert.ok(available.length > 0);
  const entities = owner.context.getNode('$entities'),
    enums = owner.context.getNode('$enums'),
    user = owner.context.getNode('$user');
  owner.setUser(runtimeUserWithoutPlatform(identity, owner.currentPlatformId));
  owner.selectPlatform(null);
  assert.equal(owner.currentPlatformId, null);
  assert.equal(owner.context.getNode('ctx.company.currentPlatform').getValue(), null);
  assert.equal(owner.context.getNode('ctx.company.currentPlatformIndex').getValue(), -1);
  owner.selectPlatform(available[0]);
  assert.equal(owner.currentPlatformId, available[0].id);
  assert.strictEqual(owner.context.getNode('$entities'), entities);
  assert.strictEqual(owner.context.getNode('$enums'), enums);
  assert.strictEqual(owner.context.getNode('$user'), user);
  assert.equal(owner.context.getNode('$user.fields.id.value').getValue(), 'one');
  assert.equal(
    owner.context
      .getNode('$user.permissions.platforms.' + available[0].id + '.capabilities.platformAccess')
      .getValue(),
    false,
  );
  assert.deepEqual(
    owner.navigation,
    createLegacyUiNavigationState(
      legacy(available[0], runtimeUserWithoutPlatform(identity, available[0].id)),
      undefined,
      {},
      'EN',
    ),
  );
  assert.throws(() => owner.selectPlatform({ id: 'nonexistent', enabled: true }), /platform/i);
});

test('15A navigation reads physical child values rather than stale parent own-object values', () => {
  const owner = new Ctx2UiRoot(options);
  const company = owner.context.getNode('ctx.company');
  const initial = company.getValue().currentPlatform;
  owner.selectPlatform(null);
  assert.equal(owner.currentPlatformId, null);
  assert.equal(company.getValue().currentPlatform, initial);
  assert.deepEqual(
    owner.navigation,
    createLegacyUiNavigationState(legacy(null), undefined, {}, 'EN'),
  );
});

test('15A navigation parity for guest, authenticated role and API read grants in both languages', () => {
  const owner = new Ctx2UiRoot(options);
  const platform = MANATOS_COMPANY.platforms.find((p) => p.enabled);
  const user = runtimeUserWithoutPlatform(
    { id: 'person-2', name: 'Second Person', role: 'Admin' },
    platform.id,
  );
  const grants = {
    'sys-users': { read: true },
    'sys-principals': { read: false },
    'sys-configurations': { read: true },
  };
  owner.setUser(userWithGrants(user, grants));
  assert.deepEqual(
    owner.navigation,
    createLegacyUiNavigationState(legacy(platform, user), undefined, grants, 'EN'),
  );
  owner.setLanguage('EL');
  assert.deepEqual(
    owner.navigation,
    createLegacyUiNavigationState(legacy(platform, user), undefined, grants, 'EL'),
  );
  const admin = owner.navigation.workspace.find((item) => item.id === 'administration');
  assert.ok(admin);
  assert.ok(admin.children.some((item) => item.id === 'users' && item.url?.startsWith('/bo/')));
  assert.ok(!admin.children.some((item) => item.id === 'principals'));
});

test('15A authorization requires matching platform generation, including A to B to A', () => {
  const owner = new Ctx2UiRoot(options);
  const original = MANATOS_COMPANY.platforms.find((p) => p.id === owner.currentPlatformId);
  const other = MANATOS_COMPANY.platforms.find((p) => p.enabled && p.id !== original.id);
  const oldGeneration = owner.platformGeneration;
  const projection = {
    platformId: original.id,
    user: identity,
    platformCapabilities: { platformAccess: true },
    entities: { 'sys-users': { read: true } },
  };
  owner.selectPlatform(other);
  assert.throws(
    () => owner.applyAuthorization(runtimeUserFromAuthorization(projection), oldGeneration),
    /Stale authorization/,
  );
  owner.selectPlatform(original);
  assert.throws(
    () => owner.applyAuthorization(runtimeUserFromAuthorization(projection), oldGeneration),
    /Stale authorization/,
  );
  owner.applyAuthorization(runtimeUserFromAuthorization(projection), owner.platformGeneration);
  assert.equal(owner.context.getNode('$user.fields.id.value').getValue(), identity.id);
  assert.equal(
    owner.context
      .getNode('$user.permissions.platforms.' + original.id + '.capabilities.platformAccess')
      .getValue(),
    true,
  );
  owner.dispose();
  assert.throws(() => owner.setUser(null), /disposed/);
  assert.throws(() => owner.selectPlatform(null), /disposed/);
});

test('native publication observers never see partially updated permission projections during platform switch', () => {
  const owner = new Ctx2UiRoot(options);
  const user = runtimeUserWithoutPlatform(
    { id: 'third', name: 'Third', role: 'Admin' },
    owner.currentPlatformId,
  );
  owner.setUser(userWithGrants(user, { 'sys-users': { read: true } }));
  const granted = () =>
    owner.navigation.workspace.some((item) => item.children?.some((child) => child.id === 'users'));
  assert.equal(granted(), true);
  const events = [];
  const unsub = owner.context.subscribe((event) => {
    if (event.action === 'deleting') return;
    events.push({ revision: event.revision, ready: owner.isReady });
    assert.equal(owner.isReady, false);
    assert.throws(granted, /not ready/i);
  });
  owner.selectPlatform(
    MANATOS_COMPANY.platforms.find((p) => p.id !== owner.currentPlatformId && p.enabled),
  );
  unsub();
  assert.ok(events.length > 0);
  assert.ok(
    events.every((entry) => entry.ready === false),
    JSON.stringify(events),
  );
  assert.equal(granted(), true, 'Common grants survive a platform transition');
  assert.notEqual(
    owner.context
      .getNode('$user.permissions.platforms')
      .getChild(owner.currentPlatformId)
      ?.getNode('.capabilities.platformAccess')
      ?.getValue(),
    true,
  );
  owner.setUser(null);
  assert.equal(granted(), false);
});

test('15A platform projection preserves stable catalogue child identities on same-key transitions', () => {
  const owner = new Ctx2UiRoot(options);
  const collection = owner.context.getNode('ctx.runtime.entities');
  const before = new Map(collection.getChildren().map((child) => [child.getName(), child]));
  owner.selectPlatform(null);
  owner.selectPlatform(MANATOS_COMPANY.platforms.find((p) => p.id === 'protocrm'));
  for (const [name] of before) {
    const current = collection.getChild(name);
    if (current) {
      // Stable identities are preserved only when key stayed present through the transition.
      // A truly removed member must instead be reconstructed with its immutable Kind.
      assert.equal(current.getKind(), 'entity');
    }
  }
  assert.equal(collection.getKind(), 'entities-context');
});

test('15A native preference owner follows real id field across login, platform changes and logout', () => {
  const owner = new Ctx2UiRoot(options);
  assert.equal(owner.preferenceOwnerId, null);
  owner.setUser(runtimeUserWithoutPlatform(identity, owner.currentPlatformId));
  assert.equal(owner.preferenceOwnerId, identity.id);
  owner.selectPlatform(null);
  assert.equal(owner.preferenceOwnerId, identity.id);
  owner.setUser(null);
  assert.equal(owner.preferenceOwnerId, null);
  owner.setUser(runtimeUserWithoutPlatform({ ...identity, id: '  ' }, null));
  assert.equal(owner.preferenceOwnerId, null);
});

test('15A platform objects are canonicalized to company metadata before native projection', () => {
  const owner = new Ctx2UiRoot(options);
  const selected = MANATOS_COMPANY.platforms.find((platform) => platform.enabled);
  owner.selectPlatform(null);
  owner.selectPlatform({ id: selected.id, enabled: true, navigation: [], subsystems: [] });
  assert.equal(owner.currentPlatformId, selected.id);
  // Plain catalogue members are addressed by name. Retaining surviving node
  // identities intentionally takes priority over incidental insertion order.
  assert.deepEqual(
    owner.context
      .getNode('$entities')
      .getChildren()
      .map((node) => node.getName())
      .sort(),
    new Ctx2UiRoot({ ...options, currentPlatform: selected }).context
      .getNode('$entities')
      .getChildren()
      .map((node) => node.getName())
      .sort(),
  );
  assert.deepEqual(
    owner.navigation,
    createLegacyUiNavigationState(legacy(selected), undefined, {}, 'EN'),
  );
});

test('15A root owner withholds derived navigation during native deletion-flush segments', () => {
  const owner = new Ctx2UiRoot(options);
  assert.equal(owner.isReady, true);
  const observations = [];
  const stop = owner.context.subscribe((event) => {
    observations.push({ action: event.action, ready: owner.isReady });
    assert.equal(owner.isReady, false);
    assert.throws(() => owner.navigation, /not ready/i);
  });
  owner.selectPlatform(null);
  stop();
  assert.ok(observations.length > 1, 'structural deletion can flush several native event segments');
  assert.equal(owner.isReady, true);
  assert.deepEqual(
    owner.navigation,
    createLegacyUiNavigationState(legacy(null), undefined, {}, 'EN'),
  );
});

test('15A owner epoch invalidates same-platform authorization after logout, user switch and replay', () => {
  const owner = new Ctx2UiRoot(options);
  const platformId = owner.currentPlatformId;
  const responseA = {
    platformId,
    user: { id: 'alice', name: 'Alice', role: 'Admin' },
    platformCapabilities: { platformAccess: true },
    entities: { 'sys-users': { read: true } },
  };
  const staleBeforeLogout = owner.platformGeneration;
  owner.setUser(null);
  assert.notEqual(
    owner.platformGeneration,
    staleBeforeLogout,
    'logout must invalidate in-flight authorization',
  );
  assert.throws(
    () => owner.applyAuthorization(runtimeUserFromAuthorization(responseA), staleBeforeLogout),
    /stale/i,
  );
  assert.equal(owner.context.getNode('$user').getValue(), null);

  const staleBeforeSwitch = owner.platformGeneration;
  owner.setUser(runtimeUserWithoutPlatform({ id: 'bob', name: 'Bob', role: 'Admin' }, platformId));
  assert.notEqual(
    owner.platformGeneration,
    staleBeforeSwitch,
    'user switch must invalidate in-flight authorization',
  );
  assert.throws(
    () => owner.applyAuthorization(runtimeUserFromAuthorization(responseA), staleBeforeSwitch),
    /stale/i,
  );
  assert.equal(owner.preferenceOwnerId, 'bob');

  const current = owner.platformGeneration;
  owner.applyAuthorization(runtimeUserFromAuthorization(responseA), current);
  assert.equal(owner.preferenceOwnerId, 'alice');
  assert.notEqual(
    owner.platformGeneration,
    current,
    'accepted authorization must retire its request generation',
  );
  assert.throws(
    () => owner.applyAuthorization(runtimeUserFromAuthorization(responseA), current),
    /stale/i,
  );
  owner.dispose();
});

test('15A user and grant inputs must be fully safe before mutating native nodes', () => {
  const owner = new Ctx2UiRoot(options);
  const userA = runtimeUserWithoutPlatform(identity, owner.currentPlatformId);
  owner.setUser(userWithGrants(userA, { 'sys-users': { read: true } }));
  const originalUser = owner.context.getNode('$user');
  const originalId = owner.context.getNode('$user.fields.id.value');
  const originalGeneration = owner.platformGeneration;
  const before = owner.navigation;

  const broken = { ...userA };
  Object.defineProperty(broken, 'other', {
    enumerable: true,
    get() {
      throw new Error('unsafe user getter');
    },
  });
  assert.throws(() => owner.setUser(broken), /unsafe user getter|invalid user|getter/i);
  assert.equal(owner.isReady, true, 'preflight failures must not corrupt an attached owner');
  assert.strictEqual(owner.context.getNode('$user'), originalUser);
  assert.strictEqual(owner.context.getNode('$user.fields.id.value'), originalId);
  assert.equal(owner.platformGeneration, originalGeneration);
  assert.deepEqual(owner.navigation, before);

  const brokenNested = {
    ...userA,
    fields: {
      ...userA.fields,
      id: Object.defineProperty({}, 'value', {
        enumerable: true,
        get() {
          throw Error('unsafe nested getter');
        },
      }),
    },
  };
  assert.throws(() => owner.setUser(brokenNested), /unsafe nested getter|invalid user|getter/i);
  assert.equal(owner.isReady, true);
  assert.strictEqual(owner.context.getNode('$user.fields.id.value'), originalId);

  const grants = { 'sys-users': {} };
  Object.defineProperty(grants['sys-users'], 'read', {
    enumerable: true,
    get() {
      throw Error('unsafe grant getter');
    },
  });
  const invalidPermissions = {
    ...userA.permissions,
    platforms: { ...userA.permissions.platforms, common: { capabilities: {}, entities: grants } },
  };
  assert.throws(
    () => owner.setUser({ ...userA, permissions: invalidPermissions }),
    /unsafe grant getter|invalid grant|getter/i,
  );
  assert.deepEqual(owner.navigation, before);
  assert.equal(owner.platformGeneration, originalGeneration);

  assert.throws(
    () => owner.setUser({ ...userA, password: 'sensitive' }),
    /password|unsupported|unexpected|invalid/i,
  );
  assert.equal(owner.context.getNode('$user.password'), null);
  assert.throws(
    () => owner.setUser({ ...userA, permissions: { userRole: 'Guest', platforms: {} } }),
    /Invalid native UI user projection/i,
  );
  assert.equal(owner.isReady, true);
  owner.dispose();
});

test('15A a failed native publication is never marked ready and cannot be reused', () => {
  const owner = new Ctx2UiRoot(options);
  let once = false;
  const stop = owner.context.subscribe((event) => {
    if (
      !once &&
      event.action === 'batch' &&
      event.paths.some((path) => path.startsWith('ctx.runtime.user.fields'))
    ) {
      once = true;
      owner.context.getNode('$user')?.delete();
    }
  });
  assert.throws(
    () => owner.setUser(runtimeUserWithoutPlatform(identity, owner.currentPlatformId)),
    /detached|disposed|publication|root/i,
  );
  stop();
  assert.equal(once, true, 'exercise a reentrant removal during native publication');
  assert.equal(owner.isReady, false);
  assert.throws(() => owner.navigation, /disposed|not ready/i);
  assert.throws(
    () => owner.setUser(runtimeUserWithoutPlatform(identity, owner.currentPlatformId)),
    /disposed|not ready/i,
  );
  assert.equal(owner.context.getNode('ctx.runtime.user'), null);
});

test('15A disposing a root physically retires owned branches and stale node writer handles', () => {
  const owner = new Ctx2UiRoot(options);
  const independent = new Ctx2UiRoot(options);
  owner.setUser(runtimeUserWithoutPlatform(identity, owner.currentPlatformId));
  independent.setUser(
    runtimeUserWithoutPlatform(
      { id: 'independent', name: 'Other', role: 'Admin' },
      independent.currentPlatformId,
    ),
  );
  const idNode = owner.context.getNode('$user.fields.id.value');
  const initialRevision = owner.context.getRevision();
  let delivered = 0;
  const stop = owner.context.subscribe(() => delivered++);
  let nodeEvents = 0;
  owner.context.subscribe(idNode, 'change', () => nodeEvents++);
  owner.dispose();
  assert.equal(owner.isReady, false);
  assert.equal(owner.context.getNode('$user.fields.id.value'), null);
  assert.equal(owner.context.getNode('ctx.runtime'), null);
  assert.equal(owner.context.getRoot().getChildren().length, 0);
  assert.throws(() => idNode.setValue('stale'), /deleted|detached/i);
  assert.equal(nodeEvents, 0);
  assert.ok(delivered > 0, 'normal CTX2 deletion must remain observable');
  const afterDisposalRevision = owner.context.getRevision();
  assert.ok(afterDisposalRevision > initialRevision);
  owner.dispose();
  assert.equal(owner.context.getRevision(), afterDisposalRevision, 'repeat dispose is a no-op');
  stop();
  assert.equal(independent.preferenceOwnerId, 'independent', 'other roots remain independent');
  independent.dispose();
});

test('15A dispose during a pre-delete callback still retires all branches on unwind', () => {
  const owner = new Ctx2UiRoot(options);
  owner.setUser(runtimeUserWithoutPlatform(identity, owner.currentPlatformId));
  const captured = owner.context.getNode('$user.fields.id.value');
  let invoked = false;
  const stop = owner.context.subscribe((event) => {
    if (
      !invoked &&
      event.action === 'deleting' &&
      event.path === 'ctx.runtime.user.fields.id.value'
    ) {
      invoked = true;
      owner.dispose();
    }
  });
  assert.throws(
    () =>
      owner.setUser(
        runtimeUserWithoutPlatform(
          { id: 'two', name: 'Second', role: 'Admin' },
          owner.currentPlatformId,
        ),
      ),
    /disposed|detached/i,
  );
  stop();
  assert.equal(invoked, true);
  assert.equal(owner.isReady, false);
  assert.equal(owner.context.getRoot().getChildren().length, 0);
  assert.equal(owner.context.getNode('ctx.runtime.user'), null);
  assert.throws(() => captured.setValue('late'), /deleted|detached/i);
});

test('15A reentrant session changes during projection preflight cannot restore an old user', () => {
  const owner = new Ctx2UiRoot(options);
  const userA = runtimeUserWithoutPlatform(
    { id: 'alice', name: 'Alice', role: 'Admin' },
    owner.currentPlatformId,
  );
  const userB = runtimeUserWithoutPlatform(
    { id: 'bob', name: 'Bob', role: 'Admin' },
    owner.currentPlatformId,
  );
  let invoked = false;
  const reentrant = new Proxy(userA, {
    ownKeys(target) {
      if (!invoked) {
        invoked = true;
        owner.setUser(userB);
      }
      return Reflect.ownKeys(target);
    },
  });
  assert.throws(() => owner.setUser(reentrant), /stale|changed|authorization|session/i);
  assert.equal(invoked, true);
  assert.equal(owner.preferenceOwnerId, 'bob');
  owner.dispose();
});

test('15A accepted projections do not retain mutable caller-owned authorization records', () => {
  const owner = new Ctx2UiRoot(options);
  const user = runtimeUserWithoutPlatform(identity, owner.currentPlatformId);
  const grants = { 'sys-users': { read: true } };
  owner.setUser(userWithGrants(user, grants));
  assert.ok(
    owner.navigation.workspace.some((item) => item.children?.some((child) => child.id === 'users')),
  );
  grants['sys-users'].read = false;
  assert.ok(
    owner.navigation.workspace.some((item) => item.children?.some((child) => child.id === 'users')),
  );
  assert.equal(owner.context.getNode('$user.fields.id.value').getValue(), 'one');
  owner.dispose();
});

test('15A a reentrant observer removing a required native catalogue cannot leave owner ready', () => {
  const owner = new Ctx2UiRoot(options);
  let removed = false;
  const stop = owner.context.subscribe((event) => {
    if (
      !removed &&
      event.action === 'batch' &&
      event.paths.some((path) => path.startsWith('ctx.runtime.user.fields'))
    ) {
      removed = true;
      owner.context.getNode('ctx.runtime.entities')?.delete();
    }
  });
  assert.throws(
    () => owner.setUser(runtimeUserWithoutPlatform(identity, owner.currentPlatformId)),
    /root|publication|detached|disposed/i,
  );
  stop();
  assert.equal(removed, true);
  assert.equal(owner.isReady, false);
  assert.equal(owner.context.getRoot().getChildren().length, 0);
});

test('UI CTX2 session expiry is local display text backed by the exact trusted instant', () => {
  const owner = new Ctx2UiRoot(options);
  const initialUser = runtimeUserWithoutPlatform(identity, owner.currentPlatformId);
  owner.setUser(initialUser, 'password');
  const expiry = Date.parse('2026-11-30T21:30:22.121Z');
  const local = new Date(expiry);
  const pad = (value) => String(value).padStart(2, '0');
  const expected = `${pad(local.getHours())}:${pad(local.getMinutes())}:${pad(local.getSeconds())} ${pad(local.getDate())}/${pad(local.getMonth() + 1)}/${local.getFullYear()}`;
  assert.equal(owner.setUserSession('active', expiry), true);
  assert.equal(owner.context.getNode('$user.session.expiresAt').getValue(), expected);
  assert.equal(owner.userSessionExpiresAt, expiry, 'expiry checks keep the precise UTC instant');
  assert.equal(owner.context.getNode('$user.session.status').getValue(), 'active');
  owner.setUser(userWithGrants(initialUser, { 'sys-users': { read: true } }));
  assert.equal(owner.userSessionExpiresAt, expiry, 'grant refresh does not reset expiry');
  assert.equal(owner.context.getNode('$user.session.expiresAt').getValue(), expected);
  owner.setUserSession('expired', expiry);
  assert.equal(owner.userSessionExpiresAt, expiry);
  assert.equal(owner.context.getNode('$user.session.status').getValue(), 'expired');
  owner.setUser(runtimeUserWithoutPlatform({ id: 'other', name: 'Other', role: 'User' }));
  assert.equal(owner.userSessionExpiresAt, null, 'different principal retires the old deadline');
  assert.equal(owner.context.getNode('$user.session.expiresAt').getValue(), null);
  assert.equal(owner.context.getNode('$user.session.status').getValue(), 'unverified');
});

test('native runtime catalogue accessors consume physical metadata and enum traits only', () => {
  const owner = new Ctx2UiRoot(options);
  const before = owner.entityMetadata('sys-principals');
  assert.ok(before?.fieldDefinition.name);
  assert.equal(owner.entityMetadata('sys-guards'), null);
  const companyTrait = owner.context.getNode(
    'ctx.runtime.enums.SysBOPrincipalType.values.Company.canHaveParent',
  );
  assert.ok(companyTrait);
  companyTrait.setValue(true);
  assert.equal(
    owner.enumItems('SysBOPrincipalType').find((item) => item.value === 'Company')?.canHaveParent,
    true,
  );
  const fieldDefinitions = owner.context.getNode(
    'ctx.runtime.entities.sysPrincipals.metadata.fieldDefinition',
  );
  assert.ok(fieldDefinitions);
  fieldDefinitions
    .addChild('runtimeOnly', {
      key: 'runtimeOnly',
      label: 'Runtime only',
      type: 'string',
      required: false,
    })
    .populate({ key: 'runtimeOnly', label: 'Runtime only', type: 'string', required: false });
  assert.equal(owner.entityMetadata('sys-principals').fieldDefinition.runtimeOnly?.type, 'string');
  fieldDefinitions.getChild('runtimeOnly').delete();
  assert.equal(owner.entityMetadata('sys-principals').fieldDefinition.runtimeOnly, undefined);
  owner.selectPlatform(MANATOS_COMPANY.platforms.find((platform) => platform.id === 'panoptes'));
  assert.equal(owner.entityMetadata('sys-guards')?.key, 'sys-guards');
  assert.equal(owner.entityMetadata('sys-applications'), null);
});

test('native UI projects canonical Common and selected-platform permission nodes without duplicates', () => {
  const owner = new Ctx2UiRoot(options);
  try {
    const platform = MANATOS_COMPANY.platforms.find((p) => p.id === 'panoptes');
    owner.selectPlatform(platform);
    owner.applyAuthorization(
      runtimeUserFromAuthorization({
        platformId: platform.id,
        user: identity,
        platformCapabilities: { platformAccess: true },
        entities: {
          'sys-users': { read: true },
          'sys-principals': { read: true },
          'sys-guards': { read: true, create: true },
        },
      }),
      owner.authorizationGeneration,
    );
    const permissions = owner.context.getNode('$user.permissions');
    const common = permissions.getNode('platforms.common');
    const panoptes = permissions.getNode('platforms.panoptes');
    assert.equal(permissions.getValue(), undefined);
    assert.equal(common.getNode('entities["sys-users"].read').getValue(), true);
    assert.equal(common.getNode('entities["sys-principals"].read').getValue(), true);
    assert.equal(panoptes.getNode('entities["sys-guards"].create').getValue(), true);
    assert.equal(panoptes.getNode('entities["sys-users"]'), null);
    assert.equal(common.getNode('capabilities.platformAccess'), null);
    owner.selectPlatform(null);
    assert.deepEqual(
      Object.keys(owner.context.getNode('$user.permissions.platforms').snapshotValue()),
      ['common', 'panoptes'],
    );
    assert.strictEqual(owner.context.getNode('$user.permissions'), permissions);
    assert.strictEqual(permissions.getNode('platforms.panoptes'), panoptes);
    assert.deepEqual(owner.entityCapabilitiesFor('sys-guards'), {});
    assert.equal(owner.entityCapabilitiesFor('sys-users').read, true);
    owner.selectPlatform(platform);
    assert.equal(owner.entityCapabilitiesFor('sys-guards').create, true);
  } finally {
    owner.dispose();
  }
});

test('P1: authoritative deltas are recomposed from session defaults on every platform switch', () => {
  const owner = new Ctx2UiRoot(options);
  const panoptes = MANATOS_COMPANY.platforms.find((p) => p.id === 'panoptes');
  const protocrm = MANATOS_COMPANY.platforms.find((p) => p.id === 'protocrm');
  const identity = { id: 'p1-superuser', name: 'P1', role: 'Superuser' };
  const base = createRuntimeUserPermissions(
    identity.role,
    { panoptes: { platformAccess: true }, protocrm: { platformAccess: true } },
    {
      'sys-users': { read: true },
      'sys-principals': { read: true },
      'sys-guards': { read: true, create: true },
      'sys-applications': { read: true },
    },
  );
  const permissions = {
    ...base,
    platformCapabilityOverrides: { panoptes: { independentEndCustomerCreate: true } },
    platformEntityOverrides: {
      panoptes: {
        'sys-users': { create: true },
        'sys-principals': { update: true },
        'sys-guards': { create: false },
        'sys-applications': { create: true }, // Wrong platform: ignored.
        'sys-licenses': { create: true }, // Missing base grant: ignored.
      },
      protocrm: { 'sys-users': { delete: true } }, // Explicit API-resolved grant.
    },
  };
  const user = createRuntimeUserContext(identity, permissions);
  try {
    owner.selectPlatform(panoptes);
    owner.setUser(user, 'password');
    const node = owner.context.getNode('$user.permissions');
    assert.equal(node.getChild('platformEntityOverrides'), null);
    assert.equal(node.getChild('platformCapabilityOverrides'), null);
    assert.equal(owner.entryPolicySubject.independentEndCustomerCreate, true);
    assert.equal(owner.activePlatformPolicyId, 'panoptes');
    assert.equal(owner.entityCapabilitiesFor('sys-users').create, true);
    assert.equal(owner.entityCapabilitiesFor('sys-principals').update, true);
    assert.equal(owner.entityCapabilitiesFor('sys-guards').create, false);
    assert.deepEqual(owner.entityCapabilitiesFor('sys-licenses'), {});
    assert.equal(
      node.getNode('platforms.protocrm.entities["sys-applications"].create').getValue(),
      false,
    );
    for (const target of [protocrm, null, panoptes, protocrm, panoptes]) {
      owner.selectPlatform(target);
      const active = target === panoptes;
      assert.equal(owner.activePlatformPolicyId, active ? 'panoptes' : null);
      assert.equal(owner.entryPolicySubject?.independentEndCustomerCreate === true, active);
      assert.equal(owner.entityCapabilitiesFor('sys-users').create, active);
      assert.equal(owner.entityCapabilitiesFor('sys-principals').update, active);
      assert.equal(owner.entityCapabilitiesFor('sys-users').delete, target === protocrm);
      assert.strictEqual(owner.context.getNode('$user.permissions'), node);
    }
    assert.equal(base.platforms.common.entities['sys-users'].create, false);
    assert.equal(base.platforms.panoptes.entities['sys-guards'].create, true);
    const refreshedPermissions = {
      ...permissions,
      platformCapabilityOverrides: { panoptes: { independentEndCustomerCreate: false } },
    };
    assert.equal(
      owner.refreshAccountFields(
        createRuntimeUserContext(identity, refreshedPermissions),
        owner.userGeneration,
        true,
      ),
      true,
    );
    assert.equal(owner.entryPolicySubject.independentEndCustomerCreate, false);
    assert.equal(owner.entityCapabilitiesFor('sys-users').create, true);
    // An Account-only refresh cannot change a latent (currently inactive) policy delta.
    owner.selectPlatform(protocrm);
    assert.throws(
      () =>
        owner.refreshAccountFields(createRuntimeUserContext(identity, base), owner.userGeneration),
      /authorization mismatch/,
    );
    owner.setUser(createRuntimeUserContext(identity, base));
    owner.selectPlatform(panoptes);
    assert.equal(owner.entityCapabilitiesFor('sys-users').create, false);
    assert.equal(owner.entryPolicySubject.independentEndCustomerCreate, false);
    owner.setUser(null);
    assert.equal(owner.activePlatformPolicyId, null);
    owner.selectPlatform(protocrm);
    assert.deepEqual(owner.entityCapabilitiesFor('sys-users'), {});
  } finally {
    owner.dispose();
  }
});

test('P1: trusted API deltas compose for authorized platforms independently of role-specific Field policy', () => {
  const owner = new Ctx2UiRoot(options);
  const panoptes = MANATOS_COMPANY.platforms.find((p) => p.id === 'panoptes');
  try {
    owner.selectPlatform(panoptes);
    for (const [role, access, active] of [
      ['Admin', true, false],
      ['Guest', true, false],
      ['User', false, false],
      ['Superuser', false, false],
      ['User', true, true],
      ['Superuser', true, true],
    ]) {
      const identity = { id: 'p1-role', name: 'P1', role };
      const base = createRuntimeUserPermissions(
        role,
        { panoptes: { platformAccess: access } },
        { 'sys-users': { read: true } },
      );
      owner.setUser(
        createRuntimeUserContext(identity, {
          ...base,
          platformEntityOverrides: { panoptes: { 'sys-users': { create: true } } },
        }),
      );
      assert.equal(owner.activePlatformPolicyId, active ? 'panoptes' : null);
      assert.equal(owner.entityCapabilitiesFor('sys-users').create, access);
    }
    const generation = owner.authorizationGeneration;
    const before = owner.context.getNode('$user.permissions').snapshotValue();
    const invalid = createRuntimeUserContext(
      { id: 'invalid', name: 'Invalid', role: 'User' },
      {
        ...createRuntimeUserPermissions('User'),
        platformEntityOverrides: { panoptes: { 'sys-users': { create: 'yes' } } },
      },
    );
    assert.throws(() => owner.setUser(invalid), /Invalid native UI user projection/);
    assert.equal(owner.authorizationGeneration, generation);
    assert.deepEqual(owner.context.getNode('$user.permissions').snapshotValue(), before);
  } finally {
    owner.dispose();
  }
});

test('D2: verified scope changes retire active record projections even with identical grants', () => {
  const owner = new Ctx2UiRoot(options);
  const panoptes = MANATOS_COMPANY.platforms.find((p) => p.id === 'panoptes');
  const protocrm = MANATOS_COMPANY.platforms.find((p) => p.id === 'protocrm');
  const actor = { id: 'd2-actor', name: 'D2', role: 'Superuser' };
  const base = createRuntimeUserPermissions(
    actor.role,
    { panoptes: { platformAccess: true }, protocrm: { platformAccess: true } },
    { 'sys-users': { read: true }, 'sys-principals': { read: true } },
  );
  const user = (revision) =>
    createRuntimeUserContext(actor, {
      ...base,
      platformRecordScopeRevisions: { panoptes: revision.repeat(64) },
    });
  const surface = (kind, parent = null) =>
    new Ctx2UiSurfaceRuntime(
      owner,
      { host: parent ? 'popup' : 'page', kind, instanceId: `d2-${kind}` },
      ({ control, data }) => {
        const invocation = control.addChild('invocation', undefined, null, 'ui-invocation');
        invocation
          .addChild('params', { entityKey: 'sys-users' })
          .populate({ entityKey: 'sys-users' }, false);
        if (parent) control.addChild('result', undefined, null, 'ui-result');
        data.addChild('protected-record', 'old scope');
      },
      parent,
    );
  try {
    owner.selectPlatform(panoptes);
    owner.setUser(user('a'), 'password');
    const grants = owner.context.getNode('$user.permissions').snapshotValue();
    assert.equal(owner.context.getNode('$user.permissions.platformRecordScopeRevisions'), null);
    const page = surface('list');
    const popup = surface('entry', page);
    const before = owner.authorizationGeneration;
    const userEpoch = owner.userGeneration;
    assert.equal(owner.refreshAccountFields(user('a'), userEpoch, true), false);
    assert.throws(() => owner.refreshAccountFields(user('b'), userEpoch), /authorization mismatch/);
    assert.equal(page.isActive, true);
    assert.equal(popup.isActive, true);
    assert.equal(owner.refreshAccountFields(user('b'), userEpoch, true), true);
    assert.equal(page.isActive, false);
    assert.equal(popup.isActive, false);
    assert.equal(owner.context.getNode('ctx.ui.level'), null);
    assert.notEqual(owner.authorizationGeneration, before);
    assert.equal(
      owner.refreshAccountFields(user('a'), userEpoch, true),
      false,
      'late refresh cannot revive stale authority',
    );
    assert.deepEqual(owner.context.getNode('$user.permissions').snapshotValue(), grants);
    assert.equal(owner.authenticationMethod, 'password');
    owner.selectPlatform(protocrm);
    const other = surface('list');
    const otherEpoch = owner.authorizationGeneration;
    assert.equal(owner.refreshAccountFields(user('c'), owner.userGeneration, true), true);
    assert.equal(other.isActive, true);
    assert.equal(
      owner.authorizationGeneration,
      otherEpoch,
      'inactive policy changes do not expire current platform reads',
    );
    owner.selectPlatform(panoptes);
    const next = surface('entry');
    owner.setUser(user('c'));
    assert.equal(next.isActive, true);
    owner.setUser(user('d'));
    assert.equal(next.isActive, false);
    assert.equal(owner.context.getNode('ctx.ui.level'), null);
  } finally {
    owner.dispose();
  }
});

test('P2 permission explanations survive platform projection without granting authority', () => {
  const owner = new Ctx2UiRoot(options);
  const actor = { id: 'explanation-user', name: 'User', role: 'User' };
  const base = createRuntimeUserPermissions(
    actor.role,
    { panoptes: { platformAccess: true } },
    { 'sys-users': { read: true, create: false } },
  );
  const explanations = {
    panoptes: {
      'sys-users': {
        read: [{ code: 'selfRead' }],
        create: [{ code: 'roleCreateDenied' }],
        update: [{ code: 'selfUpdate' }],
        delete: [{ code: 'none' }],
      },
    },
  };
  const permissions = {
    ...base,
    entityOperationExplanations: explanations,
    platformRecordScopeRevisions: { panoptes: 'a'.repeat(64) },
  };
  try {
    owner.setUser(createRuntimeUserContext(actor, permissions));
    const platform = MANATOS_COMPANY.platforms.find((item) => item.id === 'panoptes');
    for (const selected of [platform, null, platform]) {
      owner.selectPlatform(selected);
      assert.deepEqual(
        owner.context.getNode('$user.permissions.entityOperationExplanations').snapshotValue(),
        explanations,
      );
      assert.equal(owner.entityCapabilitiesFor('sys-users').create, false);
    }
    const invalid = createRuntimeUserContext(actor, {
      ...permissions,
      entityOperationExplanations: {
        panoptes: {
          'sys-users': {
            ...explanations.panoptes['sys-users'],
            create: [{ code: 'unknown' }],
          },
        },
      },
    });
    assert.throws(() => owner.setUser(invalid), /Invalid native UI user projection/);
    assert.equal(owner.entityCapabilitiesFor('sys-users').create, false);
    const scopes = {
      panoptes: {
        'sys-users': { read: 'scoped', create: 'none', update: 'scoped', delete: 'none' },
      },
    };
    owner.setUser(
      createRuntimeUserContext(actor, { ...permissions, entityOperationScopes: scopes }),
    );
    const contradictory = {
      ...scopes,
      panoptes: { 'sys-users': { ...scopes.panoptes['sys-users'], create: 'full' } },
    };
    assert.throws(
      () =>
        owner.setUser(
          createRuntimeUserContext(actor, {
            ...permissions,
            entityOperationScopes: contradictory,
          }),
        ),
      /Invalid native UI user projection/,
    );
    assert.equal(owner.entityCapabilitiesFor('sys-users').create, false);
  } finally {
    owner.dispose();
  }
});
