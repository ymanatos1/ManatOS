import { userWithGrants } from '../../test/fixtures/native-user.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { NgNativePageOwner } from '../dist-ctx2/app/ng-native-page-owner.js';
import { Ctx2UiRoot } from '@manatos/shared-ui';
import { runtimeUserWithoutPlatform } from '@manatos/shared-ui';

const identity = { id: 'native-ng1', name: 'NG1', role: 'Admin' };
function setup() {
  const root = new Ctx2UiRoot({ clientKind: 'Angular', clientVersion: '1', runtimeMode: 'test' });
  const owners = new Map();
  const events = [];
  const hooks = {
    register(surface) {
      const key = surface.levelPath;
      if (owners.has(key)) throw Error('duplicate physical parent');
      const physical = surface.level;
      assert.strictEqual(root.context.getNode(key), physical);
      owners.set(key, surface);
      events.push('register:' + key);
      return () => {
        if (owners.get(key) === surface) owners.delete(key);
      };
    },
    closeChildren(surface) {
      if (surface.hasChild()) throw Error('test expected no unowned physical child');
      events.push('children:' + surface.levelPath);
    },
  };
  const page = new NgNativePageOwner(root, hooks);
  return {
    root,
    page,
    owners,
    events,
    close: () => {
      page.dispose();
      root.dispose();
    },
  };
}

test('G3C real shell Page publishes actual four namespaces and registered popup parent', () => {
  const s = setup();
  try {
    s.page.sync({ kind: 'ordinary' });
    const page = s.page.activeSurface;
    assert.strictEqual(s.owners.get('ctx.ui.level'), page);
    assert.equal(page.nodes.control.getChild('kind').getValue(), 'page');
    assert.equal(page.recoveryPolicy, 'recoverable');
    assert.ok(page.nodes.control.getChild('invocation'));
    assert.strictEqual(s.root.context.getNode('ctx.ui.level'), page.level);
    s.page.sync({ kind: 'ordinary' });
    assert.strictEqual(s.page.activeSurface, page);
  } finally {
    s.close();
  }
});

test('G3C no-op auth refresh preserves Page identity and owner registration', () => {
  const s = setup();
  try {
    s.page.sync({ kind: 'ordinary' });
    const old = s.page.activeSurface,
      oldNode = old.level;
    s.root.setUser(null);
    s.page.sync({ kind: 'ordinary' });
    assert.strictEqual(s.page.activeSurface, old);
    assert.strictEqual(s.root.context.getNode('ctx.ui.level'), oldNode);
    assert.strictEqual(s.owners.get('ctx.ui.level'), s.page.activeSurface);
  } finally {
    s.close();
  }
});

test('G3C native List Page is sole root Page and retains exact identity across list route', () => {
  const s = setup();
  try {
    s.root.setUser(
      userWithGrants(runtimeUserWithoutPlatform(identity, s.root.currentPlatformId), {
        'sys-users': { read: true, create: true, update: true },
      }),
    );
    s.page.sync({ kind: 'ordinary' });
    const old = s.page.activeSurface;
    s.page.sync({ kind: 'list', entityKey: 'sys-users' });
    assert.equal(old.isActive, false);
    const list = s.page.listRuntime;
    assert.ok(list?.isActive);
    assert.strictEqual(s.page.activeSurface, list.surface);
    assert.strictEqual(s.owners.get(list.levelPath), list.surface);
    s.page.sync({ kind: 'list', entityKey: 'sys-users' });
    assert.strictEqual(s.page.listRuntime, list);
  } finally {
    s.close();
  }
});

test('G3C denies foreign/retired route access and cannot resurrect disposed Page', () => {
  const s = setup();
  try {
    assert.throws(
      () =>
        s.page.sync({ kind: 'entry', entityKey: 'sys-users', recordId: 'new', retainList: false }),
      /not authorized/,
    );
    s.page.sync({ kind: 'ordinary' });
    s.page.dispose();
    assert.throws(() => s.page.sync({ kind: 'ordinary' }), /retired/);
  } finally {
    s.root.dispose();
  }
});

test('G3C retained List is actual parent of nested Entry Page; back to List preserves it', () => {
  const s = setup();
  try {
    s.root.setUser(
      userWithGrants(runtimeUserWithoutPlatform(identity, s.root.currentPlatformId), {
        'sys-users': { read: true, create: true, update: true },
      }),
    );
    s.page.sync({ kind: 'list', entityKey: 'sys-users' });
    const list = s.page.listRuntime,
      path = list.levelPath;
    s.page.sync({ kind: 'entry', entityKey: 'sys-users', recordId: 'new', retainList: true });
    const entry = s.page.entryRuntime;
    assert.ok(entry?.isActive);
    assert.strictEqual(list.surface.level.getChild('level'), entry.surface.level);
    assert.equal(entry.level.control.host, 'page');
    assert.equal(entry.levelPath, path + '.level');
    assert.strictEqual(s.page.entryParent, list.surface);
    s.page.sync({ kind: 'list', entityKey: 'sys-users' });
    assert.strictEqual(s.page.listRuntime, list);
    assert.equal(s.page.entryRuntime, null);
    assert.equal(list.surface.hasChild(), false);
  } finally {
    s.close();
  }
});

test('G3C failed child-first cleanup preserves original Page handle for retry', () => {
  const root = new Ctx2UiRoot({ clientKind: 'Angular', clientVersion: '1', runtimeMode: 'test' });
  let blocked = true;
  let registrations = 0;
  const page = new NgNativePageOwner(root, {
    register() {
      registrations++;
      return () => {};
    },
    closeChildren() {
      if (blocked) throw Error('held child');
    },
  });
  try {
    root.setUser(
      userWithGrants(runtimeUserWithoutPlatform(identity, root.currentPlatformId), {
        'sys-users': { read: true },
      }),
    );
    page.sync({ kind: 'ordinary' });
    const first = page.activeSurface;
    assert.throws(() => page.sync({ kind: 'list', entityKey: 'sys-users' }), /held child/);
    assert.strictEqual(page.activeSurface, first);
    assert.strictEqual(root.context.getNode(first.levelPath), first.level);
    blocked = false;
    page.sync({ kind: 'ordinary' });
    assert.strictEqual(page.activeSurface, first);
    assert.equal(registrations, 1);
  } finally {
    blocked = false;
    page.dispose();
    root.dispose();
  }
});

test('G3C native List Create forwards original dynamic authorization and application navigation', () => {
  const root = new Ctx2UiRoot({ clientKind: 'Angular', clientVersion: '1', runtimeMode: 'test' });
  root.setUser(
    userWithGrants(runtimeUserWithoutPlatform(identity, root.currentPlatformId), {
      'sys-users': { read: true, create: true, update: true },
    }),
  );
  let allowed = false;
  const requested = [];
  const page = new NgNativePageOwner(root, {
    register() {
      return () => {};
    },
    closeChildren() {},
    canCreate: (entityKey) => allowed && entityKey === 'sys-users',
    onCreateRequested: (entityKey) => requested.push(entityKey),
  });
  try {
    page.sync({ kind: 'list', entityKey: 'sys-users' });
    page.listRuntime.requestCreate();
    assert.deepEqual(requested, []);
    allowed = true;
    page.listRuntime.requestCreate();
    assert.deepEqual(requested, ['sys-users']);
    allowed = false;
    page.listRuntime.requestCreate();
    assert.deepEqual(requested, ['sys-users']);
  } finally {
    page.dispose();
    root.dispose();
  }
});

test('G3C failed disposal remains retryable and does not forget the only real Page owner', () => {
  const root = new Ctx2UiRoot({ clientKind: 'Angular', clientVersion: '1', runtimeMode: 'test' });
  let blocked = true;
  const page = new NgNativePageOwner(root, {
    register() {
      return () => {};
    },
    closeChildren() {
      if (blocked) throw Error('held child');
    },
  });
  try {
    page.sync({ kind: 'ordinary' });
    const original = page.activeSurface;
    assert.throws(() => page.dispose(), /held child/);
    assert.strictEqual(page.activeSurface, original);
    blocked = false;
    page.dispose();
    assert.equal(root.context.getNode('ctx.ui.level'), null);
    assert.throws(() => page.sync({ kind: 'ordinary' }), /retired/);
  } finally {
    blocked = false;
    page.dispose();
    root.dispose();
  }
});

test('G3C denied List and nested Entry cannot retire existing unprivileged Page', () => {
  const s = setup();
  try {
    s.page.sync({ kind: 'ordinary' });
    const physical = s.page.activeSurface,
      node = physical.level;
    assert.throws(() => s.page.sync({ kind: 'list', entityKey: 'sys-users' }), /not authorized/);
    assert.throws(
      () =>
        s.page.sync({ kind: 'entry', entityKey: 'sys-users', recordId: 'new', retainList: true }),
      /not authorized/,
    );
    assert.strictEqual(s.page.activeSurface, physical);
    assert.strictEqual(s.root.context.getNode('ctx.ui.level'), node);
  } finally {
    s.close();
  }
});

test('G3C List read grant cannot be bypassed by Entry Create permissions', () => {
  const s = setup();
  try {
    s.root.setUser(
      userWithGrants(runtimeUserWithoutPlatform(identity, s.root.currentPlatformId), {
        'sys-users': { create: true, read: false, update: true },
      }),
    );
    assert.throws(
      () =>
        s.page.sync({ kind: 'entry', entityKey: 'sys-users', recordId: 'new', retainList: true }),
      /not authorized/,
    );
    s.page.sync({ kind: 'entry', entityKey: 'sys-users', recordId: 'new', retainList: false });
    assert.equal(s.page.entryRuntime.isActive, true);
  } finally {
    s.close();
  }
});

test('G3C stale List actions fail closed immediately after authorization generation change', () => {
  const root = new Ctx2UiRoot({ clientKind: 'Angular', clientVersion: '1', runtimeMode: 'test' });
  const calls = [];
  const page = new NgNativePageOwner(root, {
    register() {
      return () => {};
    },
    closeChildren() {},
    canCreate: () => true,
    onCreateRequested: (id) => calls.push(id),
  });
  try {
    root.setUser(
      userWithGrants(runtimeUserWithoutPlatform(identity, root.currentPlatformId), {
        'sys-users': { read: true, create: true },
      }),
    );
    page.sync({ kind: 'list', entityKey: 'sys-users' });
    const list = page.listRuntime;
    list.requestCreate();
    assert.deepEqual(calls, ['sys-users']);
    root.setUser(null); // The native owner retires before stale Angular DOM callbacks.
    assert.equal(list.surface.isActive, false);
    assert.equal(root.context.getNode(list.levelPath), null);
    list.requestCreate();
    assert.deepEqual(
      calls,
      ['sys-users'],
      'old List must not dispatch Create after revoked session',
    );
    page.sync({ kind: 'ordinary' });
    assert.equal(list.surface.isActive, false);
    assert.equal(page.activeSurface.levelPath, 'ctx.ui.level');
  } finally {
    page.dispose();
    root.dispose();
  }
});

test('existing NG1 Entry never equates collection update=false with record read-only', () => {
  const s = setup();
  try {
    s.root.setUser(
      userWithGrants(runtimeUserWithoutPlatform(identity, s.root.currentPlatformId), {
        'sys-applications': { read: true, create: false, update: false },
      }),
    );
    const recordId = '123e4567-e89b-42d3-a456-426614174000';
    s.page.sync({ kind: 'entry', entityKey: 'sys-applications', recordId, retainList: false });
    const entry = s.page.entryRuntime;
    assert.ok(entry?.isActive);
    assert.equal(entry.content.level.state.entry.mode, 'edit', 'edit intent awaits record grant');
    assert.equal(entry.content.level.state.entry.permissions.update, false);
    assert.equal(entry.content.level.state.entry.loading, true);
    assert.equal(entry.content.level.state.entry.saveReady, false);
  } finally {
    s.close();
  }
});

test('R2 Account-only native Page admits only its own read-only Account without a collection grant', () => {
  const s = setup();
  try {
    s.root.selectPlatform(null);
    const account = { ...identity, id: '98dbbaca-405f-48de-a824-335893c43237' };
    s.root.setUser(runtimeUserWithoutPlatform(account));
    const route = {
      kind: 'entry',
      entityKey: 'sys-users',
      recordId: account.id,
      retainList: false,
      viewKey: 'quickView',
    };
    assert.throws(() => s.page.sync({ ...route, recordId: 'other' }), /not authorized/);
    assert.throws(() => s.page.sync({ ...route, retainList: true }), /not authorized/);
    assert.throws(() => s.page.sync({ ...route, viewKey: undefined }), /not authorized/);
    s.page.sync(route);
    assert.ok(s.page.entryRuntime?.isActive);
    assert.equal(s.page.entryRuntime.level.state.entry.mode, 'view');
    assert.equal(s.page.entryRuntime.level.control.invocation.presentation.entryLinkTarget, 'page');
    assert.deepEqual(s.root.entityCapabilitiesFor('sys-users'), {});
  } finally {
    s.close();
  }
});

test('R8 Account links open ordinary User and Principal pages without inheriting Account behavior', () => {
  const s = setup();
  const account = { ...identity, id: '98dbbaca-405f-48de-a824-335893c43237' };
  const principalId = '123e4567-e89b-42d3-a456-426614174001';
  try {
    s.root.setUser(
      userWithGrants(runtimeUserWithoutPlatform(account, s.root.currentPlatformId), {
        'sys-users': { read: true, update: true },
        'sys-principals': { read: true, update: true },
      }),
    );
    const accountRoute = {
      kind: 'entry',
      entityKey: 'sys-users',
      recordId: account.id,
      retainList: false,
      viewKey: 'quickView',
    };
    s.page.sync(accountRoute);
    const first = s.page.entryRuntime;
    assert.equal(first.level.control.invocation.presentation.entryLinkTarget, 'page');
    s.page.sync({ kind: 'entry', entityKey: 'sys-users', recordId: account.id, retainList: false });
    const user = s.page.entryRuntime;
    assert.equal(first.isActive, false);
    assert.equal(user.level.control.host, 'page');
    assert.equal(user.level.control.invocation.presentation.entryLinkTarget, undefined);
    assert.equal(user.level.control.invocation.purpose, 'edit');
    assert.equal(s.page.entryParent, null);
    s.page.sync({
      kind: 'entry',
      entityKey: 'sys-principals',
      recordId: principalId,
      retainList: false,
    });
    const principal = s.page.entryRuntime;
    assert.equal(user.isActive, false);
    assert.equal(principal.level.control.host, 'page');
    assert.equal(principal.level.control.invocation.entityName, 'sysPrincipals');
    assert.equal(principal.level.control.invocation.presentation.entryLinkTarget, undefined);
    assert.equal(principal.levelPath, 'ctx.ui.level');
    s.page.sync(accountRoute);
    assert.equal(principal.isActive, false);
    assert.equal(s.page.entryRuntime.level.control.invocation.presentation.entryLinkTarget, 'page');
    assert.equal(s.page.entryRuntime.level.control.invocation.purpose, 'view');
  } finally {
    s.close();
  }
});

test('NG1 changed Create handoff preserves the notice on only the replacement Entry', async () => {
  const s = setup();
  const previous = globalThis.fetch;
  const recordId = '123e4567-e89b-42d3-a456-426614174000';
  const notice = 'The Save committed, but the record has changed since that submission.';
  const record = {
    name: 'Latest record',
    fullName: 'Latest Application',
    version: '0.0.1',
    enabled: true,
  };
  try {
    globalThis.fetch = async (url) => {
      if (String(url).includes('/entry-draft/'))
        return Response.json({
          success: true,
          data: { ...record, __surfaceCapabilities: { create: true } },
        });
      if (String(url).includes('/entry/'))
        return Response.json({
          success: true,
          data: {
            ...record,
            id: recordId,
            __recordRevision: 'later',
            __surfaceCapabilities: { read: true, update: true },
          },
        });
      if (String(url).includes('/related/'))
        return Response.json({ success: true, data: { rows: [], total: 0, complete: true } });
      throw Error('Unexpected request');
    };
    s.root.setUser(
      userWithGrants(runtimeUserWithoutPlatform(identity, s.root.currentPlatformId), {
        'sys-applications': { read: true, create: true, update: true },
      }),
    );
    const route = { kind: 'entry', entityKey: 'sys-applications', retainList: false };
    s.page.sync({ ...route, recordId: 'new' });
    const original = s.page.entryRuntime;
    s.page.sync({ ...route, recordId, initialSaveNotice: notice });
    const restored = s.page.entryRuntime;
    assert.equal(original.isActive, false);
    assert.notEqual(restored, original);
    for (let i = 0; i < 80 && restored.level.state.entry.loading; i++)
      await new Promise((resolve) => setImmediate(resolve));
    assert.equal(restored.level.data.original?.id, recordId);
    assert.equal(restored.level.state.entry.saveNotice, notice);
    assert.equal(restored.level.state.entry.dirty, false);
    s.page.sync({ kind: 'ordinary' });
    s.page.sync({ ...route, recordId });
    const reopened = s.page.entryRuntime;
    for (let i = 0; i < 80 && reopened.level.state.entry.loading; i++)
      await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reopened.level.state.entry.saveNotice, null);
  } finally {
    globalThis.fetch = previous;
    s.close();
  }
});
