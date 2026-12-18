/** Native field policy must read the authenticated CTX2 user, not a record-only shadow. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
import { runtimeUserWithoutPlatform } from '../../dist/authorization/ui-authorization.js';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const record = {
  id: ID,
  principalType: 'Person',
  name: 'Guest Yiannis',
  firstName: 'Guest',
  lastName: 'Yiannis',
  userId: null,
  parentId: null,
  rootId: null,
  __surfaceCapabilities: { update: true },
};

async function open(role, update = true, mode = 'edit') {
  const root = new Ctx2UiRoot({
    clientKind: 'ctx2-admin-policy',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  if (role)
    root.setUser(
      runtimeUserWithoutPlatform({ id: 'alice', name: 'Alice', role }, root.currentPlatformId),
    );
  const page = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
    invocation: { purpose: mode, recordId: ID },
    resourcePort: {
      async request(q) {
        if (q.kind === 'sysbo.entry') return { ...record, __surfaceCapabilities: { update } };
        if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
        if (q.kind === 'sysbo.expression-function') return { value: null };
        throw Error('Unexpected request: ' + q.kind);
      },
    },
  });
  for (let i = 0; i < 100 && page.content.level.state.entry.loading; i++) await tick();
  assert.equal(
    page.content.level.state.entry.loading,
    false,
    String(page.content.level.state.entry.error),
  );
  for (let i = 0; i < 100 && page.content.level.state.entry.calcsPending; i++) await tick();
  return {
    root,
    page,
    close() {
      page.dispose();
      root.dispose();
    },
  };
}

test('authenticated Admin can edit Principal userId; ordinary field policies preserve legacy conditions', async () => {
  const a = await open('Admin');
  try {
    const fields = a.page.content.level.state.fields;
    assert.equal(fields.userId.visible, true);
    assert.equal(fields.userId.editable, true);
    assert.equal(fields.firstName.editable, true);
    assert.equal(fields.name.editable, false);
    assert.equal(a.page.content.level.state.entry.mode, 'edit');
    assert.equal(a.page.records.branch('current').getValue(), undefined);
    assert.equal(
      a.page.presentationExpressionContext.evaluateExpression(
        '$user.permissions.userRole === "Admin"',
        {},
        { source: 'renderer', sourcePath: 'test', purpose: 'test' },
      ),
      true,
    );
  } finally {
    a.close();
  }
});

test('non-Admin user cannot edit Principal userId; ordinary fields remain editable', async () => {
  const a = await open('User');
  try {
    assert.equal(a.page.content.level.state.fields.userId.editable, false);
    assert.equal(a.page.content.level.state.fields.firstName.editable, true);
  } finally {
    a.close();
  }
});

test('Admin metadata never overrides denied record-level update permission', async () => {
  const a = await open('Admin', false);
  try {
    assert.equal(a.page.content.level.state.fields.userId.editable, false);
    assert.equal(a.page.content.level.state.fields.firstName.editable, false);
  } finally {
    a.close();
  }
});

test('view-mode Admin does not gain editing access from the global user role', async () => {
  const a = await open('Admin', true, 'view');
  try {
    assert.equal(a.page.content.level.state.entry.mode, 'view');
    assert.equal(a.page.content.level.state.fields.userId.editable, false);
    assert.equal(a.page.content.level.state.fields.firstName.editable, false);
  } finally {
    a.close();
  }
});

test('missing authenticated principal fails closed without changing unrelated record policy', async () => {
  const a = await open(null);
  try {
    assert.equal(a.page.content.level.state.fields.userId.editable, false);
  } finally {
    a.close();
  }
});
