import { userWithGrants } from '../../../test/fixtures/native-user.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiSurfaceRuntime } from '../../dist/runtime/surface/ctx2-surface-runtime.js';
import { Ctx2UiListRuntime } from '../../dist/components/list/Ctx2ListRuntime.js';
import { runtimeUserWithoutPlatform } from '../../dist/authorization/ui-authorization.js';

const ROOT = { clientKind: 'w1-r1-r2-regression', clientVersion: '1', runtimeMode: 'test' };
const ID = '00000000-0000-4000-8000-000000000111';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const createUser = (root, id) =>
  runtimeUserWithoutPlatform({ id, name: id, role: 'Admin' }, root.currentPlatformId);
let seq = 0;
function makeSurface(root, host = 'page', parent = null, release = () => {}) {
  return new Ctx2UiSurfaceRuntime(
    root,
    { host, kind: 'audit', instanceId: `w1-${++seq}` },
    ({ control, state, data }) => {
      control.addChild('invocation', undefined, null, 'ui-invocation').addChild('params', {});
      control.addChild('result', undefined, null, 'ui-result');
      state.addChild('value', 1);
      data.addChild('value', 1);
    },
    parent,
    release,
  );
}
function pending() {
  const requests = [];
  return {
    requests,
    port: {
      request(request) {
        let resolve, reject;
        const promise = new Promise((yes, no) => {
          resolve = yes;
          reject = no;
        });
        requests.push({ request, resolve, reject });
        return promise;
      },
    },
  };
}
const result = (items) => ({
  items,
  paging: { total: items.length, page: 1, pageSize: 10, totalPages: 1 },
  references: {},
  imageVariants: {},
});

test('W1 same-principal authorization refresh retains active Page and List without stuck owner', () => {
  const root = new Ctx2UiRoot(ROOT);
  root.setUser(userWithGrants(createUser(root, 'alice'), { 'sys-users': { read: true } }));
  const page = makeSurface(root);
  const prior = root.authorizationGeneration;
  root.setUser(userWithGrants(createUser(root, 'alice'), { 'sys-users': { read: true } }));
  assert.ok(root.authorizationGeneration > prior);
  assert.equal(page.isActive, true);
  page.set('state.value', 4);
  assert.equal(page.nodes.state.getChild('value').getValue(), 4);
  page.dispose();
  const list = new Ctx2UiListRuntime(root, 'sys-users');
  root.setUser(userWithGrants(createUser(root, 'alice'), { 'sys-users': { read: true } }));
  assert.equal(list.isActive, true);
  assert.equal(list.surface.isActive, true);
  list.dispose();
  root.dispose();
});

test('W1 logout retires physical Page and nested Popup, releases child first, permits new owner', () => {
  const root = new Ctx2UiRoot(ROOT);
  root.setUser(createUser(root, 'alice'));
  const releases = [];
  const page = makeSurface(root, 'page', null, () => releases.push('page'));
  const popup = makeSurface(root, 'popup', page, () => releases.push('popup'));
  root.setUser(null);
  assert.equal(page.isActive, false);
  assert.equal(popup.isActive, false);
  assert.equal(root.context.getNode('ctx.ui.level'), null);
  assert.deepEqual(releases, ['popup', 'page']);
  assert.throws(() => page.set('state.value', 9), /retired|active/i);
  const replacement = makeSurface(root);
  assert.equal(replacement.isActive, true);
  replacement.dispose();
  root.dispose();
});

test('W1 user A to B with inflight List removes rows and accepts a replacement List', async () => {
  const root = new Ctx2UiRoot(ROOT);
  root.setUser(createUser(root, 'alice'));
  const remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  assert.equal(remote.requests.length, 1);
  root.setUser(createUser(root, 'bob'));
  assert.equal(list.isActive, false);
  assert.equal(list.surface.isActive, false);
  assert.equal(root.context.getNode('ctx.ui.level'), null);
  remote.requests[0].resolve(result([{ id: ID, name: 'stale' }]));
  await tick();
  await tick();
  const next = new Ctx2UiListRuntime(root, 'sys-users');
  assert.equal(next.level.data.list.length, 0);
  next.dispose();
  list.dispose();
  root.dispose();
});

test('R1 failed coordinated publication retires partial Page, but ordinary leaf edit stays usable', () => {
  const root = new Ctx2UiRoot(ROOT),
    page = makeSurface(root);
  page.set('state.value', 2);
  assert.equal(page.isActive, true);
  assert.throws(
    () =>
      page.publish((state, data) => {
        state.getChild('value').setValue(3);
        data.addChild('partial', 123);
        throw new Error('simulated failed publish');
      }),
    /simulated failed publish/,
  );
  assert.equal(page.isActive, false);
  assert.equal(root.context.getNode('ctx.ui.level'), null);
  const replacement = makeSurface(root);
  assert.equal(replacement.isActive, true);
  replacement.dispose();
  root.dispose();
});

test('R2 sensitive sys-users metadata Field never reaches physical List row', async () => {
  const root = new Ctx2UiRoot(ROOT),
    remote = pending();
  const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  remote.requests[0].resolve(result([{ id: ID, name: 'User', passwordHash: 'fake-hash' }]));
  await tick();
  await tick();
  assert.equal(root.context.getNode(`ctx.ui.level.data.list.${ID}.passwordHash`), null);
  assert.equal(
    list.isActive,
    false,
    'unexpected sensitive API payload must be rejected, not published',
  );
  list.dispose();
  root.dispose();
});

test('R2 legitimate API hasPassword projection and ordinary extensible row fields remain available', async () => {
  const root = new Ctx2UiRoot(ROOT),
    remote = pending();
  const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  remote.requests[0].resolve(
    result([{ id: ID, name: 'User', hasPassword: true, displayOnly: 'ok' }]),
  );
  await tick();
  await tick();
  assert.equal(list.isActive, true);
  assert.equal(list.level.data.list[0].hasPassword, true);
  assert.equal(list.level.data.list[0].displayOnly, 'ok');
  list.dispose();
  root.dispose();
});

test('W1 same-principal read-permission revocation retires List and rejects inflight rows', async () => {
  const root = new Ctx2UiRoot(ROOT);
  const user = createUser(root, 'alice');
  root.setUser(userWithGrants(user, { 'sys-users': { read: true } }));
  const remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  root.setUser(userWithGrants(createUser(root, 'alice'), { 'sys-users': { read: false } }));
  assert.equal(list.isActive, false);
  assert.equal(root.context.getNode('ctx.ui.level'), null);
  remote.requests[0].resolve(result([{ id: ID, name: 'should not publish' }]));
  await tick();
  await tick();
  const other = makeSurface(root);
  assert.equal(other.isActive, true);
  other.dispose();
  list.dispose();
  root.dispose();
});

test('W1 revoking a nested List read grant preserves unrelated owning Page', () => {
  const root = new Ctx2UiRoot(ROOT);
  root.setUser(userWithGrants(createUser(root, 'alice'), { 'sys-users': { read: true } }));
  const page = makeSurface(root);
  const list = new Ctx2UiListRuntime(root, 'sys-users', undefined, { host: 'popup', parent: page });
  root.setUser(userWithGrants(createUser(root, 'alice'), { 'sys-users': { read: false } }));
  assert.equal(list.isActive, false);
  assert.equal(page.isActive, true);
  page.set('state.value', 5);
  assert.equal(root.context.getNode(page.levelPath + '.level'), null);
  page.dispose();
  list.dispose();
  root.dispose();
});

test('R1 failed coordinated publication retires nested Popup and its Page only if owning Page fails', () => {
  const root = new Ctx2UiRoot(ROOT),
    released = [];
  const page = makeSurface(root, 'page', null, () => released.push('page'));
  const popup = makeSurface(root, 'popup', page, () => released.push('popup'));
  assert.throws(
    () =>
      page.publish((state, data) => {
        data.addChild('partial', 1);
        throw new Error('nested failed publish');
      }),
    /nested failed publish/,
  );
  assert.equal(page.isActive, false);
  assert.equal(popup.isActive, false);
  assert.equal(root.context.getNode('ctx.ui.level'), null);
  assert.deepEqual(released, ['popup', 'page']);
  const replacement = makeSurface(root);
  replacement.dispose();
  root.dispose();
});

test('W1 platform transition retires Page; another CTX2 root stays independent', () => {
  const first = new Ctx2UiRoot(ROOT),
    second = new Ctx2UiRoot(ROOT);
  first.setUser(createUser(first, 'alice'));
  second.setUser(createUser(second, 'bob'));
  const old = makeSurface(first),
    other = makeSurface(second);
  first.selectPlatform(null);
  assert.equal(old.isActive, false);
  assert.equal(first.context.getNode('ctx.ui.level'), null);
  assert.equal(other.isActive, true);
  other.set('data.value', 11);
  assert.equal(other.nodes.data.getChild('value').getValue(), 11);
  const replacement = makeSurface(first);
  assert.equal(replacement.isActive, true);
  replacement.dispose();
  other.dispose();
  first.dispose();
  second.dispose();
});

test('W1 same-user refresh retains pending authorized List result when Read grant is unchanged', async () => {
  const root = new Ctx2UiRoot(ROOT);
  root.setUser(
    userWithGrants(createUser(root, 'alice'), { 'sys-users': { read: true, update: false } }),
  );
  const remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  root.setUser(
    userWithGrants(createUser(root, 'alice'), { 'sys-users': { read: true, update: true } }),
  );
  assert.equal(list.isActive, true);
  remote.requests[0].resolve(result([{ id: ID, name: 'valid' }]));
  await tick();
  await tick();
  assert.equal(list.level.data.list[0].name, 'valid');
  list.dispose();
  root.dispose();
});

test('R2 a sensitive field in a later List row rejects the entire result before publication', async () => {
  const root = new Ctx2UiRoot(ROOT),
    remote = pending();
  const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  remote.requests[0].resolve(
    result([
      { id: ID, name: 'permitted' },
      {
        id: '00000000-0000-4000-8000-000000000222',
        name: 'sensitive',
        passwordHash: 'must not enter CTX',
      },
    ]),
  );
  await tick();
  await tick();
  assert.equal(root.context.getNode('ctx.ui.level'), null);
  assert.equal(list.isActive, false);
  list.dispose();
  root.dispose();
});
