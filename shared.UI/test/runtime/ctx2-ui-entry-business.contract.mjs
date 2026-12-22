/** Step 15E3B RED/GREEN: actual existing Entry business runtime on native typed host. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { createRuntimeUserContext } from '@manatos/shared/modern';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
const ID = '123e4567-e89b-42d3-a456-426614174000';
const create = () =>
  new Ctx2UiRoot({ clientKind: 'native-entry-content', clientVersion: '1', runtimeMode: 'test' });
async function settle(page) {
  for (let i = 0; i < 80 && page.content?.level.state.entry.loading; i++)
    await new Promise((r) => setImmediate(r));
  assert.equal(page.content?.level.state.entry.loading, false);
}
test('15E3B real GET mounts authoritative Entry content with physical typed record and no raw mirror', async () => {
  const root = create();
  let page;
  const requests = [];
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      host: 'page',
      invocation: { purpose: 'view', recordId: ID },
      resourcePort: {
        async request(q) {
          requests.push(q);
          return {
            id: ID,
            name: 'Alice',
            email: 'a@example.com',
            role: 'user',
            firstName: 'Alice',
            lastName: 'A',
          };
        },
      },
    });
    assert.ok(page.content);
    await settle(page);
    assert.equal(requests[0].kind, 'sysbo.entry');
    assert.equal(page.content.level.data.current.name, 'Alice');
    assert.equal(page.records.field('current', 'name').getValue(), 'Alice');
    assert.equal(page.records.field('current', 'name').getKind(), 'field');
    assert.equal(page.records.branch('current').getValue(), undefined);
    const snap = page.content.level.data.current;
    assert.strictEqual(
      page.content.level.data.current,
      snap,
      'unrelated reads must preserve current reference',
    );
    page.content.selectTab('general');
    assert.strictEqual(
      page.content.level.data.current,
      snap,
      'state-only changes cannot invalidate source identity',
    );
    assert.equal(page.content.level.state.entry.loading, false);
  } finally {
    page?.dispose();
    root.dispose();
  }
});
test('15E3B native owner accepts existing business field admission/history and external edits with one typed change', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      permissions: { update: true },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          return { id: ID, name: 'Alice', enabled: true, __surfaceCapabilities: { update: true } };
        },
      },
    });
    await settle(page);
    const before = page.records.field('current', 'name');
    await page.content.setField('name', 'Bob');
    assert.strictEqual(page.records.field('current', 'name'), before);
    assert.equal(page.content.level.data.current.name, 'Bob');
    assert.equal(page.content.level.state.fields.name.dirty, true);
    page.records.writeCurrent('name', 'External');
    assert.equal(page.content.level.data.current.name, 'External');
    assert.equal(page.content.level.state.fields.name.dirty, true);
    assert.equal(page.content.level.state.entry.saveReady, false);
  } finally {
    page?.dispose();
    root.dispose();
  }
});
test('15E3B draft loading preserves canonical calculated-Create safety barrier until native scheduler proven', async () => {
  const root = create();
  let page;
  let creates = 0;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      host: 'popup',
      invocation: { purpose: 'create', recordId: 'new' },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry-save') {
            creates++;
            return { id: ID };
          }
          return {
            __surfaceCapabilities: { create: true },
            name: 'New',
            email: 'new@example.com',
            firstName: 'New',
            lastName: 'User',
          };
        },
      },
    });
    await settle(page);
    assert.equal(page.content.level.data.current.name, 'New');
    assert.equal(page.content.level.state.entry.saveReady, false);
    assert.equal(await page.content.create(), null);
    assert.equal(creates, 0);
  } finally {
    page?.dispose();
    root.dispose();
  }
});
test('15E3B late GET after owner retirement never recreates old typed Field or overwrites new owner', async () => {
  const root = create();
  let page, next;
  let resolve;
  try {
    const pending = new Promise((r) => {
      resolve = r;
    });
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { recordId: ID },
      resourcePort: {
        request() {
          return pending;
        },
      },
    });
    page.dispose();
    next = new Ctx2UiEntryPageRuntime(root, 'sys-users', {
      original: { name: 'Next' },
      current: { name: 'Next' },
    });
    resolve({ id: ID, name: 'Late' });
    await new Promise((r) => setImmediate(r));
    assert.equal(next.records.snapshot('current').name, 'Next');
    assert.equal(page.isActive, false);
  } finally {
    page?.dispose();
    next?.dispose();
    root.dispose();
  }
});

test('15E3B calculated Entry rejects writes absent native dependency scheduler', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      permissions: { update: true },
      resourcePort: {
        async request() {
          return {
            id: ID,
            name: 'Alice',
            email: 'a@example.com',
            firstName: 'A',
            lastName: 'B',
            __surfaceCapabilities: { update: true },
          };
        },
      },
    });
    await settle(page);
    await page.content.setField('name', 'Unsafe');
    assert.equal(page.records.snapshot('current').name, 'Alice');
    assert.equal(page.content.level.state.entry.saveReady, false);
    assert.equal(page.content.level.state.fields.name.editable, false);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3B tab-only state publication preserves the loaded record identity and typed Field node', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          return { id: ID, name: 'Alice', enabled: true, __surfaceCapabilities: { update: true } };
        },
      },
    });
    await settle(page);
    const current = page.content.level.data.current;
    const field = page.records.field('current', 'name');
    page.content.selectTab('details');
    assert.equal(page.content.level.state.entry.activeTab, 'details');
    assert.strictEqual(page.content.level.data.current, current);
    assert.strictEqual(page.records.field('current', 'name'), field);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3B authorized GET failure is explicit and retry uses unchanged physical owner', async () => {
  const root = create();
  root.selectPlatform({ id: 'panoptes' });
  let page;
  let requests = 0;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-guards', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      resourcePort: {
        async request() {
          requests++;
          if (requests === 1) throw new Error('Offline');
          return { id: ID, name: 'Restored', enabled: true };
        },
      },
    });
    await settle(page);
    assert.equal(page.content.level.data.current, null);
    assert.match(page.content.level.state.entry.error, /Offline/);
    const owner = page.surface.nodes.level;
    await page.content.load();
    assert.strictEqual(page.surface.nodes.level, owner);
    assert.equal(page.content.level.data.current.name, 'Restored');
    assert.equal(page.records.field('current', 'name').getType(), 'string');
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3B GET related collection uses existing resource policy and native leaf, no resource mirror', async () => {
  const root = create();
  let page;
  let related = 0;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.related') {
            related++;
            return { rows: [], references: {}, total: 0, complete: true };
          }
          return { id: ID, name: 'App', enabled: true };
        },
      },
    });
    await settle(page);
    for (let i = 0; i < 50 && page.content.level.data.relatedCollections?.licenses?.loading; i++)
      await new Promise((r) => setImmediate(r));
    assert.ok(related > 0);
    assert.equal(page.content.level.data.relatedCollections?.licenses?.error, null);
    assert.equal(
      page.surface.nodes.data
        .getChild('relatedCollections')
        .getChild('licenses')
        .getChild('loading')
        .getValue(),
      false,
    );
    assert.equal(page.records.branch('current').getValue(), undefined);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3B malformed GET Field cannot partially overwrite original/current or grant Save', async () => {
  const root = create();
  root.selectPlatform({ id: 'panoptes' });
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-guards', undefined, {
      invocation: { recordId: ID },
      resourcePort: {
        async request() {
          return { id: ID, name: 'Rejected', forbidden: 'x' };
        },
      },
    });
    await settle(page);
    assert.equal(page.content.level.data.current, null);
    assert.equal(page.records.branch('current').getChildren().length, 0);
    assert.equal(page.content.level.state.entry.saveReady, false);
    assert.match(page.content.level.state.entry.error, /Unknown|unsafe/i);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3B view switch cannot enter unimplemented native renderer protocol', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      resourcePort: {
        async request() {
          return { id: ID, name: 'Alice', email: 'a@example.com' };
        },
      },
    });
    await settle(page);
    assert.throws(() => page.content.selectUIView('quickView'), /renderer acknowledgement/i);
    assert.equal(page.content.pendingUIViewTransition(), null);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3B API permission, not caller option, is final business edit admission', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      permissions: { update: true },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          return { id: ID, name: 'Locked', enabled: true };
        },
      },
    });
    await settle(page);
    const field = page.records.field('current', 'name');
    const before = root.context.getRevision();
    await page.content.setField('name', 'Rejected');
    assert.strictEqual(page.records.field('current', 'name'), field);
    assert.equal(page.records.field('current', 'name').getValue(), 'Locked');
    assert.equal(root.context.getRevision(), before);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3B invalid opt-in record identity refuses publication and leaves root free', () => {
  const root = create();
  try {
    assert.throws(
      () =>
        new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
          invocation: { recordId: 'bad' },
          resourcePort: {
            async request() {
              return {};
            },
          },
        }),
      /valid record ID/i,
    );
    assert.equal(root.context.getNode('ctx.ui.level'), null);
    const page = new Ctx2UiEntryPageRuntime(root, 'sys-users');
    assert.equal(page.isActive, true);
    page.dispose();
  } finally {
    root.dispose();
  }
});

test('15E3B native formula-free edit emits exactly one physical Field change, not parent record replacement', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          return { id: ID, name: 'A', enabled: true, __surfaceCapabilities: { update: true } };
        },
      },
    });
    await settle(page);
    const original = page.records.field('original', 'name');
    const current = page.records.field('current', 'name');
    let count = 0;
    const unsub = current.subscribe('change', () => count++, { includeDescendants: false });
    await page.content.setField('name', 'B');
    assert.equal(count, 1);
    assert.strictEqual(page.records.field('current', 'name'), current);
    assert.strictEqual(page.records.field('original', 'name'), original);
    assert.equal(original.getValue(), 'A');
    assert.equal(current.getValue(), 'B');
    unsub();
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3B formula-free native draft still cannot call Create without approved renderer/calculation gate', async () => {
  const root = create();
  let page;
  let creates = 0;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { recordId: 'new' },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry-save') {
            creates++;
            return { id: ID };
          }
          if (q.kind === 'sysbo.entry-draft')
            return { __surfaceCapabilities: { create: true }, name: 'Draft', enabled: true };
          return { rows: [], total: 0, complete: true };
        },
      },
    });
    await settle(page);
    assert.equal(page.content.level.state.entry.mode, 'create');
    assert.equal(page.records.field('current', 'name').getValue(), 'Draft');
    await page.content.setField('name', 'Changed');
    assert.equal(page.records.field('current', 'name').getValue(), 'Changed');
    assert.equal(page.content.level.state.entry.saveReady, false);
    assert.equal(await page.content.create(), null);
    assert.equal(creates, 0);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

// Regression: collection-level update is false by contract; only the record
// GET's API capability envelope may admit an existing Entry edit request.
test('existing native Page resolves edit intent using only record-level API capabilities', async () => {
  for (const { intent, grants, expectedMode } of [
    { intent: 'edit', grants: { read: true, update: true }, expectedMode: 'edit' },
    { intent: 'edit', grants: { read: true, update: false }, expectedMode: 'view' },
    { intent: 'edit', grants: { read: true }, expectedMode: 'view' },
    { intent: 'edit', grants: undefined, expectedMode: 'view' },
    { intent: 'view', grants: { read: true, update: true }, expectedMode: 'view' },
  ]) {
    const root = create();
    let page;
    try {
      const response = {
        id: ID,
        name: 'Example',
        fullName: 'Example Application',
        version: '1.0',
        enabled: true,
        ...(grants ? { __surfaceCapabilities: grants } : {}),
      };
      page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
        host: 'page',
        invocation: { purpose: intent, recordId: ID },
        permissions: { read: true, update: false }, // collection scope
        resourcePort: {
          async request(request) {
            if (request.kind === 'sysbo.entry') return response;
            if (request.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
            throw Error('Unexpected request: ' + request.kind);
          },
        },
      });
      await settle(page);
      assert.equal(page.content.level.state.entry.mode, expectedMode);
      assert.equal(
        page.records.surface.nodes.state.getChild('entry').getChild('mode').getValue(),
        expectedMode,
      );
      assert.equal(
        page.content.level.state.entry.permissions.update === true,
        grants?.update === true,
      );
      assert.equal(
        page.content.level.state.fields.name?.editable === true,
        expectedMode === 'edit',
      );
      assert.equal(
        page.content.level.state.entry.saveReady,
        false,
        'Page Save remains separately gated',
      );
      assert.equal(
        await page.save(),
        null,
        'record grants do not bypass Page persistence admission',
      );
    } finally {
      page?.dispose();
      root.dispose();
    }
  }
});

test('existing Page reauthorizes each reload without losing the original view/edit intent', async () => {
  const root = create();
  let page;
  let update = true;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'page',
      invocation: { purpose: 'edit', recordId: ID },
      permissions: { read: true, update: false },
      resourcePort: {
        async request(request) {
          if (request.kind === 'sysbo.entry')
            return {
              id: ID,
              name: 'Example',
              enabled: true,
              __surfaceCapabilities: { read: true, update },
            };
          if (request.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          throw Error('Unexpected request: ' + request.kind);
        },
      },
    });
    await settle(page);
    const physical = page.surface.level;
    assert.equal(page.content.level.state.entry.mode, 'edit');
    update = false;
    await page.content.load();
    assert.equal(page.content.level.state.entry.mode, 'view');
    assert.equal(page.content.level.state.fields.name?.editable, false);
    update = true;
    await page.content.load();
    assert.equal(page.content.level.state.entry.mode, 'edit');
    assert.strictEqual(
      page.surface.level,
      physical,
      'same physical CTX2 owner survives reauthorization',
    );
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('record capability explicitly denying read cannot render stale Entry data', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'page',
      invocation: { purpose: 'edit', recordId: ID },
      permissions: { read: true },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry')
            return {
              id: ID,
              name: 'Confidential',
              __surfaceCapabilities: { read: false, update: true },
            };
          throw Error('Unexpected request: ' + q.kind);
        },
      },
    });
    await settle(page);
    assert.match(String(page.content.level.state.entry.error), /read permission denied/);
    assert.equal(page.content.level.state.entry.blocked, true);
    assert.equal(page.content.level.data.current, null);
    assert.deepEqual(page.content.level.state.fields, {});
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('Account page uses the cached authorized record and resolves selected references separately', async () => {
  const root = create();
  const identity = { id: ID, name: 'Alice', role: 'Admin' };
  const principalId = '123e4567-e89b-42d3-a456-426614174001';
  const account = (email) =>
    createRuntimeUserContext(identity, undefined, 'sys', {
      email,
      firstName: 'Alice',
      lastName: 'Test',
      principalId,
      hasPassword: true,
    });
  const requests = [];
  let page;
  let resolveReferences;
  const references = new Promise((resolve) => {
    resolveReferences = resolve;
  });
  const options = {
    host: 'page',
    invocation: {
      recordId: ID,
      purpose: 'view',
      presentation: { view: 'quickView', entryLinkTarget: 'page' },
    },
    accountRecord: true,
    resourcePort: {
      async request(q) {
        requests.push(q);
        if (q.kind === 'sysbo.references') return references;
        if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
        if (q.kind === 'sysbo.entry') return { ...identity, email: 'ordinary@example.test' };
        throw new Error(`Unexpected resource: ${q.kind}`);
      },
    },
  };
  try {
    root.setUser(account('cached@example.test'), 'password');
    assert.throws(
      () =>
        new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
          ...options,
          invocation: { ...options.invocation, recordId: principalId },
        }),
      /Cached Account/,
    );
    assert.throws(
      () =>
        new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
          ...options,
          invocation: { ...options.invocation, purpose: 'edit' },
        }),
      /Cached Account/,
    );
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, options);
    await settle(page);
    assert.equal(page.content.level.state.entry.error, null);
    assert.equal(page.level.control.invocation.presentation.entryLinkTarget, 'page');
    assert.equal(page.content.level.data.current.email, 'cached@example.test');
    assert.equal(page.content.level.state.entry.saveReady, false);
    assert.ok(!requests.some((q) => q.kind === 'sysbo.entry'));
    // The pending reference read cannot delay the Account fields.
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(requests.some((q) => q.kind === 'sysbo.references'));
    resolveReferences({
      'sys-principals': { [principalId]: { id: principalId, name: 'Alice Principal' } },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      page.content.level.data.references['sys-principals']?.[0]?.name,
      'Alice Principal',
    );
    root.refreshAccountFields(account('refreshed@example.test'), root.userGeneration);
    for (
      let i = 0;
      i < 80 && page.content.level.data.current?.email !== 'refreshed@example.test';
      i++
    )
      await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.content.level.data.current.email, 'refreshed@example.test');
    assert.ok(!requests.some((q) => q.kind === 'sysbo.entry'));
    // Account has independent authorized $user Fields, not ordinary record Read.
    const accountOnly = account('account-only@example.test');
    root.setUser({
      ...accountOnly,
      permissions: {
        ...accountOnly.permissions,
        entityOperationScopes: {
          [root.currentPlatformId ?? 'common']: {
            'sys-users': {
              read: 'none',
              create: 'none',
              update: 'none',
              delete: 'none',
            },
          },
        },
      },
    });
    assert.equal(page.isActive, true);
    for (
      let i = 0;
      i < 80 && page.content.level.data.current?.email !== 'account-only@example.test';
      i++
    )
      await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.content.level.data.current.email, 'account-only@example.test');
    assert.ok(!requests.some((q) => q.kind === 'sysbo.entry'));
    page.dispose();
    root.setUser(account('refreshed@example.test'));
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      ...options,
      accountRecord: false,
      invocation: { ...options.invocation, presentation: { view: 'quickView' } },
    });
    await settle(page);
    assert.equal(page.content.level.data.current.email, 'ordinary@example.test');
    assert.equal(page.level.control.invocation.presentation.entryLinkTarget, undefined);
    assert.ok(requests.some((q) => q.kind === 'sysbo.entry'));
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('PERM-06 both initial and standalone permission reports reject inconsistent scopes', async () => {
  for (const initial of [true, false]) {
    for (const valid of [true, false]) {
      const root = create();
      let page;
      try {
        const report = {
          rows: [
            {
              id: 'common',
              platformName: '@CM.PermissionCommon',
              execution: null,
              inspection: null,
              modification: null,
              administration: valid ? null : 'full',
              principalsAndLicenses: null,
              entities: [],
              __fieldExplanations: {},
            },
          ],
          total: 1,
          complete: true,
        };
        page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
          invocation: { purpose: 'view', recordId: ID },
          resourcePort: {
            async request(q) {
              if (q.kind === 'sysbo.related') return report;
              return {
                id: ID,
                name: 'Alice',
                role: 'Admin',
                ...(initial ? { relatedCollections: { platformPermissions: report } } : {}),
              };
            },
          },
        });
        await settle(page);
        page.content.selectTab('permissions');
        for (let i = 0; i < 80; i++) {
          const resource = page.content.level.data.relatedCollections?.platformPermissions;
          if (resource && !resource.loading) break;
          await new Promise((resolve) => setImmediate(resolve));
        }
        const resource = page.content.level.data.relatedCollections?.platformPermissions;
        assert.ok(resource, `missing resource (initial=${initial})`);
        assert.equal(resource.complete, valid);
        assert.equal(resource.rows.length, valid ? 1 : 0);
        assert.equal(resource.error === null, valid);
        if (valid) {
          page.content.setRelatedPage('platformPermissions', 'sort', 'platformName');
          const after = page.content.level.data.relatedCollections.platformPermissions;
          assert.deepEqual(after, resource);
          assert.equal(after.sortField, undefined);
        }
      } finally {
        page?.dispose();
        root.dispose();
      }
    }
  }
});

test('WR-03 independent Entry owner recovery preserves the original and modified Field values', async () => {
  const root = create();
  const request = async (q) => {
    if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
    assert.equal(q.kind, 'sysbo.entry');
    return {
      id: ID,
      name: 'Before',
      enabled: true,
      __recordRevision: 'initial',
      __surfaceCapabilities: { read: true, update: true },
    };
  };
  const open = (parent, port = { request }) =>
    new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      ...(parent ? { parent: parent.surface, host: 'popup' } : { host: 'page' }),
      invocation: { purpose: 'edit', recordId: ID },
      enableUpdate: true,
      resourcePort: port,
    });
  let parent, child, next, nextChild;
  try {
    parent = open();
    await settle(parent);
    await parent.setField('name', 'Parent change');
    child = open(parent);
    await settle(child);
    await child.setField('name', 'Child change');
    // Unknown data from an older adapter must not suppress the valid draft.
    parent.surface.nodes.data.getChild('current').addChild('unrecoverableField', 'omit this');
    const childSnapshot = await child.surface.captureRecovery();
    const parentSnapshot = await parent.surface.captureRecovery();
    assert.equal(childSnapshot.status, 'captured');
    assert.equal(parentSnapshot.status, 'captured');
    assert.equal(parentSnapshot.snapshot.hasChanges, true);
    assert.equal(parentSnapshot.snapshot.state.partial, true);
    assert.equal(
      parentSnapshot.snapshot.state.fields.some((item) => item.field === 'unrecoverableField'),
      false,
    );
    assert.equal(childSnapshot.snapshot.hasChanges, true);
    assert.ok(!JSON.stringify(childSnapshot.snapshot).includes('ctx.ui'));
    assert.equal(
      childSnapshot.snapshot.state.fields.find((item) => item.field === 'name').after,
      'Child change',
    );
    assert.equal(
      parentSnapshot.snapshot.state.fields.find((item) => item.field === 'name').after,
      'Parent change',
    );
    child.dispose();
    parent.dispose();
    next = open();
    await settle(next);
    await next.surface.restoreRecovery(parentSnapshot.snapshot);
    nextChild = open(next);
    await settle(nextChild);
    await nextChild.surface.restoreRecovery(childSnapshot.snapshot);
    assert.equal(next.level.data.original.name, 'Before');
    assert.equal(next.level.data.current.name, 'Parent change');
    assert.equal(nextChild.level.data.original.name, 'Before');
    assert.equal(nextChild.level.data.current.name, 'Child change');
    assert.equal(next.level.state.entry.dirty, true);
    assert.equal(nextChild.level.state.entry.dirty, true);
    nextChild.dispose();
    next.dispose();
    const changed = open(undefined, {
      async request(q) {
        return { ...(await request(q)), __recordRevision: 'different' };
      },
    });
    try {
      await settle(changed);
      await assert.rejects(
        changed.surface.restoreRecovery({
          ...parentSnapshot.snapshot,
          invocation: { ...parentSnapshot.snapshot.invocation, recordId: 'other' },
        }),
        /invocation/i,
      );
      assert.equal(changed.level.data.current.name, 'Before');
      await assert.rejects(changed.surface.restoreRecovery(parentSnapshot.snapshot), /baseline/);
      assert.equal(changed.level.data.current.name, 'Before');
    } finally {
      changed.dispose();
    }
  } finally {
    nextChild?.dispose();
    next?.dispose();
    child?.dispose();
    parent?.dispose();
    root.dispose();
  }
});

test('WR-03 private picture bytes are validated and retained without entering current record', async () => {
  const { PicturePendingResources, pendingPictureDescriptor } =
    await import('../../dist/components/picture/PictureEditor.js');
  const data = { contentType: 'image/png', dataBase64: 'YWJj', size: 3 };
  const descriptor = pendingPictureDescriptor(data, 'pending:abc');
  const resources = new PicturePendingResources();
  resources.add(descriptor, data);
  const captured = resources.recoveryResources([[descriptor]]);
  assert.deepEqual(captured, { 'pending:abc': data });
  const fresh = new PicturePendingResources();
  fresh.restoreRecoveryResources(captured);
  assert.deepEqual(fresh.recoveryResources([descriptor]), captured);
  assert.throws(
    () => fresh.restoreRecoveryResources({ 'pending:bad': { ...data, size: 4 } }),
    /bytes/,
  );
  fresh.remove(descriptor.id);
  assert.throws(() => fresh.recoveryResources([descriptor]), /unavailable/);
});
