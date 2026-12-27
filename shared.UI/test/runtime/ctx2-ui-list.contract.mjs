import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiSurfaceRuntime } from '../../dist/runtime/surface/ctx2-surface-runtime.js';
import { Ctx2UiListRuntime } from '../../dist/components/list/Ctx2ListRuntime.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
import { requestAuthenticatedSysBOList } from '../../dist/node/resources/sysbo-list.js';
import { UiSurfaceResourceFailure } from '../../dist/runtime/surface/resource-port.js';
import {
  uiListClearAllowed,
  uiListConfirmableSelection,
  uiListHideEmptyToolbarActions,
} from '../../dist/components/list/ListContentRuntime.js';
import {
  uiListSuperFilterGroups,
  uiReferencePlatformExceptions,
  uiListSuperFilterExceptions,
  uiListSuperFilterPresentation,
  toggleUiListSuperFilter,
} from '../../dist/components/list/ListSuperFilters.js';
import { runtimeUserWithoutPlatform } from '../../dist/authorization/ui-authorization.js';
import {
  MANATOS_COMPANY,
  compileExpression,
  evaluateCompiledExpressionScoped,
  recordEvalEnvironment,
  createRuntimeUserContext,
  createRuntimeUserPermissions,
  resolveMetadataText,
  resolveSysBOUIListView,
} from '@manatos/shared/modern';

const ROOT = { clientKind: 'list-native-test', clientVersion: '1', runtimeMode: 'test' };
const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const C = '00000000-0000-4000-8000-000000000003';
const row = (id, name, extra = {}) => ({ id, name, ...extra });
const page = (items, p = 1, total = items.length, size = 10) => ({
  items,
  paging: { total, page: p, pageSize: size, totalPages: Math.max(1, Math.ceil(total / size)) },
  references: { r: [{ id: 'reference' }] },
  imageVariants: { i: 'src' },
});
const tick = () => new Promise((resolve) => setImmediate(resolve));
const owner = () => new Ctx2UiRoot(ROOT);
let seq = 0;
function parentSurface(root) {
  return new Ctx2UiSurfaceRuntime(
    root,
    { host: 'page', kind: 'test-parent', instanceId: `parent-${++seq}` },
    ({ control, state, data }) => {
      control.addChild('invocation', undefined, null, 'ui-invocation').addChild('params', {});
      control.addChild('result', undefined, null, 'ui-result');
      state.addChild('value', 0);
      data.addChild('value', 0);
    },
  );
}
function pending() {
  const requests = [];
  const port = {
    request(request) {
      let resolve, reject;
      const promise = new Promise((yes, no) => {
        resolve = yes;
        reject = no;
      });
      requests.push({ request, resolve, reject });
      return promise;
    },
  };
  return { port, requests };
}
function close(root, ...owned) {
  for (const item of owned.reverse())
    try {
      item.dispose();
    } catch {
      // Continue disposing remaining fixture owners.
    }
  root.dispose();
}

// These are actual compiled native surface and list query/embedded components;
// there is no mock Ctx2, mocked List engine or EJS/NG view.
test('15D root List initial content and typed layout are fully published before shown', () => {
  const root = owner(),
    events = [];
  const stop = root.context.subscribe((e) => {
    if (e.action === 'batch' && e.paths.some((p) => p.startsWith('ctx.ui'))) {
      events.push({
        state: root.context.getNode('ctx.ui.level.state.list.page')?.getValue(),
        data: root.context.getNode('ctx.ui.level.data.list'),
        layout: root.context.getNode('ctx.ui.level.layout'),
      });
    }
  });
  const list = new Ctx2UiListRuntime(root, 'sys-users');
  assert.equal(list.levelPath, 'ctx.ui.level');
  assert.equal(list.surface.nodes.level.getKind(), 'ui-level');
  assert.equal(list.surface.nodes.data.getChild('list').getKind(), 'ui-list-rows');
  assert.equal(list.surface.nodes.state.getChild('list').getKind(), 'ui-list-state');
  assert.equal(list.surface.nodes.layout.getValue().kind, 'list');
  assert.equal(list.level.control.kind, 'list');
  assert.equal(list.level.control.invocation.entityName, 'sysUsers');
  assert.equal(list.level.state.list.pageSize, 10);
  assert.deepEqual(list.level.data.list, []);
  assert.ok(
    events.some((e) => e.state === 1 && e.data && e.layout),
    'first publication is coherent',
  );
  stop();
  close(root, list);
});

test('R1 canonical selector invocation is physical, complete and detached from caller inputs', () => {
  const root = owner();
  const parent = new Ctx2UiListRuntime(root, 'sys-users');
  const remote = pending();
  const opening = {
    purpose: 'select',
    rules: { query: { filter: "principalType === 'Person'", exclude: [A] } },
    behavior: { selection: 'single' },
    initialSelection: [],
  };
  let child;
  try {
    child = new Ctx2UiListRuntime(root, 'sys-principals', remote.port, {
      host: 'popup',
      parent: parent.surface,
      invocation: opening,
    });
    const invocation = child.level.control.invocation;
    assert.equal(invocation.entityName, 'sysPrincipals');
    assert.equal(invocation.purpose, 'select');
    assert.deepEqual(invocation.caller, { surfaceRef: parent.levelPath, entityName: 'sysUsers' });
    assert.equal(invocation.presentation.layout, 'list');
    assert.deepEqual(invocation.rules.values, {});
    assert.deepEqual(invocation.rules.fields, {});
    assert.deepEqual(invocation.initialSelection, []);
    assert.equal(invocation.behavior.selection, 'single');
    assert.equal(Object.hasOwn(invocation, 'params'), false);
    const node = child.surface.nodes.control.getChild('invocation');
    assert.equal(node.getNode('.rules.query.filter').getValue(), opening.rules.query.filter);
    opening.rules.query.exclude.push(B);
    assert.deepEqual(child.level.control.invocation.rules.query.exclude, [A]);
    assert.equal(
      excluded(remote.requests[0].request.query.listExceptions, { principalType: 'Person' }),
      false,
    );
    assert.equal(
      excluded(remote.requests[0].request.query.listExceptions, { principalType: 'Company' }),
      true,
    );
  } finally {
    close(root, parent, child);
  }
});

test('R1 empty List actions respond to successful empty, refresh, rows and failures', async () => {
  const root = owner();
  const remote = pending();
  const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  try {
    assert.equal(uiListHideEmptyToolbarActions(list.level), false, 'initial unknown/loading');
    remote.requests[0].resolve(page([]));
    await tick();
    await tick();
    assert.equal(uiListHideEmptyToolbarActions(list.level), true, 'successful empty result');
    list.refresh();
    assert.equal(
      uiListHideEmptyToolbarActions(list.level),
      false,
      'refreshing must retain recovery',
    );
    remote.requests[1].resolve(page([row(A, 'Recovered')]));
    await tick();
    await tick();
    assert.equal(uiListHideEmptyToolbarActions(list.level), false, 'populated response');
    list.refresh();
    remote.requests[2].reject(new Error('Network failure'));
    await tick();
    await tick();
    assert.equal(
      uiListHideEmptyToolbarActions(list.level),
      false,
      'failed refresh must retain recovery',
    );
  } finally {
    close(root, list);
  }
});

test('15D live initial resource uses same EntityListRuntime and canonical query params', async () => {
  const root = owner(),
    remote = pending();
  const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port, {
    invocation: { behavior: { selection: 'multiple' } },
  });
  assert.equal(remote.requests.length, 1);
  assert.equal(remote.requests[0].request.kind, 'sysbo.list');
  assert.equal(remote.requests[0].request.query.preferSavedPageSize, 'true');
  assert.equal(list.level.state.list.loading, true);
  remote.requests[0].resolve(page([row(A, 'Alpha'), row(B, 'Beta')], 1, 2));
  await tick();
  await tick();
  assert.equal(list.level.state.list.loading, false);
  assert.deepEqual(
    list.level.data.list.map((r) => r.id),
    [A, B],
  );
  assert.equal(list.level.data.listModel.paging.total, 2);
  assert.equal(list.level.data.references.r[0].id, 'reference');
  assert.equal(list.level.data.imageVariants.i, 'src');
  assert.equal(
    list.surface.nodes.data.getChild('list').getValue(),
    undefined,
    'no stored mirror array',
  );
  close(root, list);
});

test('15D physical named rows and leaf identities survive reorder, content refresh, and positional rebind', async () => {
  const root = owner(),
    remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  remote.requests[0].resolve(page([row(A, 'A'), row(B, 'B')], 1, 2));
  await tick();
  await tick();
  const rows = list.surface.nodes.data.getChild('list');
  const nodeA = rows.getChild(A),
    nameA = nodeA.getChild('name');
  assert.strictEqual(rows.getChild(0), nodeA);
  list.refresh();
  assert.equal(remote.requests.length, 2);
  remote.requests[1].resolve(page([row(B, 'B2'), row(A, 'A2')], 1, 2));
  await tick();
  await tick();
  assert.strictEqual(rows.getChild(A), nodeA);
  assert.strictEqual(rows.getChild(1), nodeA);
  assert.strictEqual(nodeA.getChild('name'), nameA);
  assert.equal(nameA.getValue(), 'A2');
  assert.equal(list.level.data.list[0].name, 'B2');
  assert.equal(rows.getValue(), undefined);
  assert.equal(nodeA.getValue(), undefined);
  assert.strictEqual(root.context.getNode(`${rows.getPath()}[1].name`), nameA);
  close(root, list);
});

test('15D named row deletion/recreation retires stale handles and removes disappeared record fields', async () => {
  const root = owner(),
    remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  remote.requests[0].resolve(page([row(A, 'first', { obsolete: 'yes' }), row(B, 'other')]));
  await tick();
  await tick();
  const rows = list.surface.nodes.data.getChild('list');
  const originalA = rows.getChild(A);
  list.refresh();
  remote.requests[1].resolve(page([row(A, 'second')], 1, 1));
  await tick();
  await tick();
  assert.strictEqual(rows.getChild(A), originalA);
  assert.equal(originalA.getChild('obsolete'), null);
  assert.equal(rows.getChild(B), null);
  list.refresh();
  remote.requests[2].resolve(page([row(B, 'new B')]));
  await tick();
  await tick();
  assert.equal(rows.getChild(A), null);
  assert.throws(() => originalA.addChild('late', 1), /delet|retir/i);
  close(root, list);
});

test('15D selection stays session-scoped across pages and visible UUID gating is enforced', async () => {
  const root = owner(),
    remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port, {
      invocation: { behavior: { selection: 'multiple' } },
    });
  remote.requests[0].resolve(page([row(A, 'A')], 1, 20, 10));
  await tick();
  await tick();
  assert.equal(list.selectRow(B), false);
  assert.equal(list.selectRow('bad'), false);
  assert.equal(list.selectRow(A), true);
  assert.deepEqual(list.level.data.listModel.selectedIds, [A]);
  list.setPage(2);
  assert.equal(remote.requests.length, 2);
  remote.requests[1].resolve(page([row(B, 'B')], 2, 20, 10));
  await tick();
  await tick();
  assert.deepEqual(list.level.data.listModel.selectedIds, [A]);
  assert.equal(list.selectRow(B), true);
  assert.deepEqual(new Set(list.level.data.listModel.selectedIds), new Set([A, B]));
  list.deselect(A);
  assert.deepEqual(list.level.data.listModel.selectedIds, [B]);
  list.clearSelection();
  assert.deepEqual(list.level.data.listModel.selectedIds, []);
  close(root, list);
});

test('15D filter/search/controlled views and panel toggles retain existing business policy', async () => {
  const root = owner(),
    remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  remote.requests[0].resolve(page([row(A, 'A')]));
  await tick();
  await tick();
  list.setFiltersVisible(true);
  assert.equal(list.level.state.list.filtersVisible, true);
  list.setViewsOpen(true);
  assert.equal(list.level.state.list.filtersVisible, false);
  assert.equal(list.level.state.list.viewsOpen, true);
  list.setFiltersDocked(true);
  assert.equal(list.level.state.list.filtersDocked, true);
  assert.equal(list.level.state.list.viewsOpen, false);
  list.setSearch('Ada');
  assert.equal(remote.requests.length, 2);
  assert.equal(list.level.data.filters.search, 'Ada');
  assert.deepEqual(list.level.data.list, [], 'changed query cannot display old records');
  assert.equal(
    remote.requests[1].request.query['filter.id'] !== undefined ||
      Object.keys(remote.requests[1].request.query).some((k) => k.startsWith('filter.')),
    true,
  );
  remote.requests[1].resolve(page([row(B, 'B')]));
  await tick();
  await tick();
  list.setPageSize(5);
  assert.equal(remote.requests.length, 3);
  assert.equal(remote.requests[2].request.query.rememberPageSize, 'true');
  remote.requests[2].resolve(page([row(A, 'A')], 1, 1, 5));
  await tick();
  await tick();
  assert.equal(list.level.state.list.pageSize, 5);
  close(root, list);
});

test('15D stale async query result never replaces newer search result', async () => {
  const root = owner(),
    remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  list.setSearch('first');
  list.setSearch('second');
  assert.equal(remote.requests.length, 3);
  remote.requests[2].resolve(page([row(C, 'new')]));
  await tick();
  await tick();
  const physical = list.surface.nodes.data.getChild('list').getChild(C);
  remote.requests[0].resolve(page([row(A, 'initial old')]));
  remote.requests[1].resolve(page([row(B, 'late old')]));
  await tick();
  await tick();
  assert.deepEqual(
    list.level.data.list.map((r) => r.id),
    [C],
  );
  assert.strictEqual(list.surface.nodes.data.getChild('list').getChild(C), physical);
  close(root, list);
});

test('15D same-query refresh retains visible rows through loading, changed query clears', async () => {
  const root = owner(),
    remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  remote.requests[0].resolve(page([row(A, 'old')]));
  await tick();
  await tick();
  list.refresh();
  assert.deepEqual(
    list.level.data.list.map((r) => r.id),
    [A],
  );
  remote.requests[1].resolve(page([row(B, 'new')]));
  await tick();
  await tick();
  assert.deepEqual(
    list.level.data.list.map((r) => r.id),
    [B],
  );
  list.setSearch('new-query');
  assert.deepEqual(list.level.data.list, []);
  remote.requests[2].resolve(page([row(C, 'C')]));
  await tick();
  await tick();
  close(root, list);
});

test('15D recoverable refresh failure retains visible rows and selection; authorization failure clears both', async () => {
  const root = owner(),
    remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port, {
      invocation: { behavior: { selection: 'multiple' } },
    });
  remote.requests[0].resolve(page([row(A, 'old')]));
  await tick();
  await tick();
  list.selectRow(A);
  list.refresh();
  remote.requests[1].reject(new Error('network'));
  await tick();
  await tick();
  assert.deepEqual(
    list.level.data.list.map((r) => r.id),
    [A],
  );
  assert.deepEqual(list.level.data.listModel.selectedIds, [A]);
  assert.equal(list.level.state.list.error, 'network');
  list.refresh();
  remote.requests[2].reject(new UiSurfaceResourceFailure(403, 'forbidden'));
  await tick();
  await tick();
  assert.deepEqual(list.level.data.list, []);
  assert.deepEqual(list.level.data.listModel.selectedIds, []);
  assert.equal(list.level.state.list.error, 'forbidden');
  close(root, list);
});

test('15D rejects duplicate or missing row IDs without publishing unauthorized partial rows', async () => {
  const root = owner(),
    remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  remote.requests[0].resolve(page([row(A, 'A'), row(A, 'duplicate')]));
  await tick();
  await tick();
  assert.equal(
    list.surface.isActive,
    false,
    'failed native structural publication retires surface',
  );
  assert.equal(root.context.getNode('ctx.ui.level'), null);
  close(root, list);
});

test('15D nested selector Popup owns only its Page child, and disposal follows native committed deletion', () => {
  const root = owner(),
    parent = parentSurface(root);
  const list = new Ctx2UiListRuntime(root, 'sys-users', undefined, {
    host: 'popup',
    parent,
    invocation: { behavior: { selection: 'single' } },
  });
  assert.equal(list.levelPath, parent.levelPath + '.level');
  assert.equal(list.surface.nodes.control.getChild('host').getValue(), 'popup');
  assert.equal(list.surface.nodes.control.getChild('result').getKind(), 'ui-result');
  parent.dispose();
  assert.equal(parent.isActive, true);
  list.dispose();
  assert.equal(parent.isActive, false);
  assert.equal(root.context.getNode(parent.levelPath), null);
  root.dispose();
});

test('15D direct native owner deletion invalidates stale List and async resource results', async () => {
  const root = owner(),
    remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  assert.equal(list.surface.level.delete(), true);
  remote.requests[0].resolve(page([row(A, 'late')]));
  await tick();
  await tick();
  assert.equal(root.context.getNode('ctx.ui.level'), null);
  assert.equal(list.isActive, false);
  assert.throws(() => list.level, /retir/i);
  close(root, list);
});

test('15D session-generation change invalidates an inflight query without corrupting new owner state', async () => {
  const root = owner(),
    remote = pending();
  root.setUser(
    runtimeUserWithoutPlatform(
      { id: 'alice', name: 'Alice', role: 'Admin' },
      root.currentPlatformId,
    ),
  );
  const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  root.setUser(null);
  remote.requests[0].resolve(page([row(A, 'late')]));
  await tick();
  await tick();
  assert.equal(list.isActive, false);
  assert.equal(
    root.context.getNode('ctx.ui.level'),
    null,
    'old List physical owner must also retire',
  );
  list.dispose();
  root.dispose();
});

test('15D no separate List engine, registry, or query-side row mirror is instantiated', () => {
  const root = owner(),
    list = new Ctx2UiListRuntime(root, 'sys-users');
  assert.equal(list.surface.nodes.data.getChild('list').getValue(), undefined);
  assert.equal(list.surface.nodes.data.getChild('list').getChildren().length, 0);
  assert.equal(list.level.data.list.length, 0);
  assert.equal(list.embedded.isDisposed, false);
  assert.ok(list.surface.nodes.layout.getChildren().length > 0);
  close(root, list);
});

test('15D existing mounted List semantic controls dispatch original effects to native live leaves', async () => {
  const root = owner(),
    remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  remote.requests[0].resolve(page([row(A, 'A')], 1, 11, 10));
  await tick();
  await tick();
  const layout = list.surface.nodes.layout;
  assert.equal(layout.getChild('rows').getChildren().length, 1);
  const toggled = list.dispatchInteraction('list-filter', { type: 'action', action: 'toggle' });
  assert.equal(toggled.handled, true);
  assert.equal(list.level.state.list.filtersVisible, true);
  list.dispatchControl('list-search', 'Ada');
  assert.equal(list.level.data.filters.search, 'Ada');
  assert.equal(remote.requests.length, 2);
  remote.requests[1].resolve(page([row(B, 'B')], 1, 11, 10));
  await tick();
  await tick();
  assert.equal(layout.getChild('rows').getChildren().length, 1);
  const next = list.dispatchInteraction('list-pagination', { type: 'action', action: 'next' });
  assert.equal(next.handled, true);
  assert.equal(remote.requests.length, 3);
  remote.requests[2].resolve(page([row(C, 'C')], 2, 11, 10));
  await tick();
  await tick();
  assert.equal(list.level.state.list.page, 2);
  assert.equal(list.surface.nodes.layout.getChild('rows').getChildren().length, 1);
  assert.deepEqual(
    list.level.data.list.map((r) => r.id),
    [C],
  );
  close(root, list);
});

test('15D sort/filter/view validation comes from legacy List policy, not a second adapter switch', async () => {
  const root = owner();
  const entityUIMetadata = root.entityUIMetadata.bind(root);
  root.entityUIMetadata = (key) => {
    const ui = entityUIMetadata(key);
    if (!ui || key !== 'sys-users') return ui;
    return {
      ...ui,
      superFilters: [],
      list: {
        common: { ...ui.list.common, sortableFields: ['name'], filterFields: ['role'] },
        views: {
          main: { label: 'Fixture main', visibleFields: ['name', 'role'] },
          simple: { label: 'Fixture simple', visibleFields: ['name'] },
        },
      },
    };
  };
  const remote = pending();
  const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  remote.requests[0].resolve(page([row(A, 'A')]));
  await tick();
  await tick();
  list.dispatchAction('list-column-header', 'sort', 'does-not-exist');
  assert.equal(remote.requests.length, 1);
  list.setFilter('does-not-exist', 'x');
  assert.equal(remote.requests.length, 1);
  list.setPage(500);
  assert.equal(remote.requests.length, 1);
  list.dispatchAction('list-column-header', 'sort', 'name');
  assert.equal(remote.requests.length, 2);
  assert.equal(remote.requests[1].request.query.sort, 'name');
  assert.equal(remote.requests[1].request.query.direction, 'asc');
  remote.requests[1].resolve(page([row(A, 'A')]));
  await tick();
  await tick();
  list.dispatchAction('list-column-header', 'sort', 'name');
  assert.equal(remote.requests.length, 3);
  assert.equal(remote.requests[2].request.query.direction, 'desc');
  remote.requests[2].resolve(page([row(A, 'A')]));
  await tick();
  await tick();
  list.dispatchControl('list-filter-field', 'Admin', 'role');
  assert.equal(remote.requests.length, 4);
  assert.equal(remote.requests[3].request.query['filter.role'], 'Admin');
  remote.requests[3].resolve(page([row(A, 'A')]));
  await tick();
  await tick();
  list.setView('invalid');
  assert.equal(list.level.state.list.view, 'main');
  list.setView('simple');
  assert.equal(list.level.state.list.view, 'simple');
  assert.equal(remote.requests.length, 4, 'view is presentation-only and must not re-query');
  list.dispatchAction('list-column-header', 'sort', 'name');
  assert.equal(remote.requests.length, 5, 'replaced view headers must still dispatch');
  assert.equal(remote.requests[4].request.query.sort, 'name');
  assert.equal(remote.requests[4].request.query.direction, 'asc');
  close(root, list);
});

test('15D native List subscriptions are scoped to own state/data, not nested Popup', () => {
  const root = owner(),
    list = new Ctx2UiListRuntime(root, 'sys-users'),
    events = [];
  const stop = list.subscribe((level) => events.push({ page: level.state.list.page }));
  const nested = new Ctx2UiSurfaceRuntime(
    root,
    { host: 'popup', kind: 'nested', instanceId: `nested-${++seq}` },
    ({ control, state, data }) => {
      control.addChild('invocation', undefined, null, 'ui-invocation');
      control.addChild('result', undefined, null, 'ui-result');
      state.addChild('n', 0);
      data.addChild('n', 0);
    },
    list.surface,
  );
  nested.set('data.n', 1);
  assert.equal(events.length, 0);
  list.setViewsOpen(true);
  assert.ok(events.length >= 1);
  stop();
  nested.dispose();
  close(root, list);
});

test('15D a malformed List refresh is fail-closed, even if the old rows were visible', async () => {
  const root = owner(),
    remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  remote.requests[0].resolve(page([row(A, 'valid')]));
  await tick();
  await tick();
  const rows = list.surface.nodes.data.getChild('list');
  const stale = rows.getChild(A).getChild('name');
  list.refresh();
  remote.requests[1].resolve(page([row(A, 'duplicate'), row(A, 'again')]));
  await tick();
  await tick();
  assert.equal(list.isActive, false);
  assert.throws(() => stale.setValue('late'), /delet|retir/i);
  assert.equal(root.context.getNode('ctx.ui.level'), null);
  close(root, list);
});

test('15D initial invalid runtime input fails without publishing a new Page', () => {
  const root = owner();
  assert.throws(() => new Ctx2UiListRuntime(root, 'bad!'), /invalid native list/i);
  assert.equal(root.context.getNode('ctx.ui'), null);
  const valid = new Ctx2UiListRuntime(root, 'sys-users');
  assert.equal(valid.isActive, true);
  close(root, valid);
});

test('15D the shared effect dispatcher keeps request-create permissions identical for Page and Popup', () => {
  const root = owner();
  let requested = 0;
  const list = new Ctx2UiListRuntime(root, 'sys-users', undefined, {
    canCreate: () => true,
    onCreateRequested: () => {
      requested++;
    },
  });
  list.requestCreate();
  assert.equal(requested, 1);
  close(root, list);
  const popupRoot = owner();
  const popup = new Ctx2UiListRuntime(popupRoot, 'sys-users', undefined, {
    host: 'popup',
    canCreate: () => true,
    onCreateRequested: () => {
      requested++;
    },
  });
  popup.requestCreate();
  assert.equal(requested, 1, 'selector Popups never create records through Page controls');
  close(popupRoot, popup);
});

test('15D row order and semantic cell binding update on native reorder and named-node replacement', async () => {
  const root = owner(),
    remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  remote.requests[0].resolve(page([row(A, 'A'), row(B, 'B')], 1, 2));
  await tick();
  await tick();
  const rows = list.surface.nodes.data.getChild('list');
  const layout = list.surface.nodes.layout.getChild('rows');
  assert.deepEqual(
    layout.getChildren().map((n) => n.getName()),
    ['ListRow0', 'ListRow1'],
  );
  assert.equal(rows.getChild(0).getChild('name').getValue(), 'A');
  const old = rows.getChild(B);
  list.refresh();
  remote.requests[1].resolve(page([row(B, 'B2'), row(A, 'A2')], 1, 2));
  await tick();
  await tick();
  assert.equal(rows.getChild(0), old);
  assert.equal(rows.getChild(0).getChild('name').getValue(), 'B2');
  assert.deepEqual(
    layout.getChildren().map((n) => n.getName()),
    ['ListRow0', 'ListRow1'],
  );
  assert.equal(
    list.surface.nodes.state.getChild('embeddedErrors').getValue() &&
      Object.keys(list.surface.nodes.state.getChild('embeddedErrors').getValue()).length,
    0,
  );
  close(root, list);
});

test('15D directly removed mandatory native List row namespace retires its content owner', () => {
  const root = owner(),
    list = new Ctx2UiListRuntime(root, 'sys-users');
  const rows = list.surface.nodes.data.getChild('list');
  assert.equal(rows.delete(), true);
  assert.equal(list.isActive, false);
  assert.equal(root.context.getNode('ctx.ui.level'), null);
  close(root, list);
});

test('15D reentrant native observer deletion during result publish retires its owner without stale rows', async () => {
  const root = owner(),
    remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  let removed = false;
  const stop = root.context.subscribe((event) => {
    if (
      !removed &&
      event.action === 'batch' &&
      event.paths.some((path) => path.includes('.data.list'))
    ) {
      removed = true;
      list.surface.level.delete();
    }
  });
  remote.requests[0].resolve(page([row(A, 'A')]));
  await tick();
  await tick();
  assert.equal(removed, true);
  assert.equal(list.isActive, false);
  assert.equal(root.context.getNode('ctx.ui.level'), null);
  stop();
  close(root, list);
});

test('15D row-refresh presentation reconciles once despite native per-row committed deletes', async () => {
  const root = owner(),
    remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  const rows = (offset) =>
    Array.from({ length: 7 }, (_, i) =>
      row(`00000000-0000-4000-8000-${String(i + offset).padStart(12, '0')}`, `record-${i}`),
    );
  remote.requests[0].resolve(page(rows(0)));
  await tick();
  await tick();
  let nativeDeletes = 0,
    layoutAdds = 0;
  const stop = root.context.subscribe((event) => {
    if (event.action === 'deleted' && event.path.startsWith(list.levelPath + '.data.list'))
      nativeDeletes++;
    if (event.action === 'add' && event.path.includes('.layout.rows.ListRow0')) layoutAdds++;
  });
  const presentations = [];
  const unlisten = list.subscribe((level) => presentations.push(level.data.list.map((r) => r.id)));
  list.refresh();
  remote.requests[1].resolve(page(rows(10)));
  await tick();
  await tick();
  assert.ok(nativeDeletes >= 7, 'native CTX2 deletion notifications remain untouched');
  assert.ok(layoutAdds <= 15, `semantic row layout remounted ${layoutAdds} times`);
  assert.ok(presentations.length >= 1, 'new result presented');
  assert.ok(
    presentations.every((ids) => ids.length === 7),
    'renderer cannot receive a partly deleted row collection during a coordinated result',
  );
  assert.deepEqual(
    list.level.data.list.map((r) => r.id),
    rows(10).map((r) => r.id),
  );
  assert.deepEqual(list.surface.nodes.state.getChild('embeddedErrors').getValue(), {});
  unlisten();
  stop();
  close(root, list);
});

test('15D throwing List render subscriber cannot roll back an already committed query', async () => {
  const root = owner(),
    remote = pending(),
    list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  const stop = list.subscribe(() => {
    throw new Error('broken List renderer');
  });
  remote.requests[0].resolve(page([row(A, 'A')]));
  await tick();
  await tick();
  assert.equal(list.isActive, true);
  assert.deepEqual(
    list.level.data.list.map((r) => r.id),
    [A],
  );
  assert.equal(list.level.state.list.error, null);
  stop();
  close(root, list);
});

test('native List embedded owners publish their authored DOM selectors (header, columns, rows, pagination)', () => {
  const root = owner();
  const list = new Ctx2UiListRuntime(root, 'sys-users');
  try {
    const layout = list.surface.nodes.layout;
    const selector = (name) => layout.getChild(name)?.getValue()?.domSelector;
    assert.equal(layout.getValue().domSelector, '[data-list-layout="List"]');
    assert.equal(selector('ListHeader'), '[data-list-layout="ListHeader"]');
    assert.equal(selector('ListColumnsRow'), '[data-list-layout="ListColumnsRow"]');
    assert.equal(selector('ListPagination'), '[data-list-layout="ListPagination"]');
    assert.equal(
      layout.getChild('ListHeader').getChild('controls').getValue().domSelector,
      '[data-list-controls]',
    );
    assert.equal(
      layout.getChild('ListHeader').getChild('entryCount').getValue().domSelector,
      '.manatos-list-count',
    );
    assert.equal(
      layout.getChild('ListColumnsRow').getChild('ListColumnHeader0').getValue().domSelector,
      '[data-list-layout="ListColumnHeader"][data-list-column-index="0"]',
    );
    const rows = layout.getChild('rows');
    assert.equal(rows.getValue().domSelector, '.manatos-list-rows');
    assert.equal(rows.getKind(), 'ui-layout-node');
  } finally {
    close(root, list);
  }
});

test('R1 shared UIS expression hides only successful empty List toolbar actions', () => {
  const base = {
    state: { list: { loadSucceeded: true, loading: false, error: null, total: 0 } },
    data: { list: [] },
  };
  assert.equal(uiListHideEmptyToolbarActions(base), true);
  for (const changed of [
    { state: { list: { ...base.state.list, loading: true } }, data: base.data },
    { state: { list: { ...base.state.list, error: 'network failure' } }, data: base.data },
    { state: { list: { ...base.state.list, loadSucceeded: false } }, data: base.data },
    { state: { list: { ...base.state.list, total: 1 } }, data: base.data },
    { state: base.state, data: { list: [{ id: 'kept' }] } },
  ])
    assert.equal(uiListHideEmptyToolbarActions(changed), false);
});

test('D2: a scope-only refresh rejects late List results and permits a fresh projection', async () => {
  const root = owner();
  const remote = pending();
  const actor = { id: 'd2-actor', name: 'D2', role: 'Superuser' };
  const defaults = createRuntimeUserPermissions(
    actor.role,
    { panoptes: { platformAccess: true } },
    { 'sys-users': { read: true } },
  );
  const user = (revision) =>
    createRuntimeUserContext(actor, {
      ...defaults,
      platformRecordScopeRevisions: { panoptes: revision.repeat(64) },
    });
  let oldList, newList;
  try {
    root.selectPlatform(MANATOS_COMPANY.platforms.find((p) => p.id === 'panoptes'));
    root.setUser(user('a'));
    oldList = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
    assert.equal(remote.requests.length, 1);
    assert.equal(root.refreshAccountFields(user('b'), root.userGeneration, true), true);
    assert.equal(oldList.isActive, false);
    newList = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
    assert.equal(remote.requests.length, 2);
    remote.requests[1].resolve(page([row(B, 'Authorized')], 1, 1));
    await tick();
    remote.requests[0].resolve(page([row(A, 'Old scope')], 1, 1));
    await tick();
    assert.equal(newList.isActive, true);
    assert.deepEqual(
      newList.level.data.list.map(({ id }) => id),
      [B],
    );
    assert.throws(() => oldList.level, /retir/i);
  } finally {
    close(root, ...[oldList, newList].filter(Boolean));
  }
});

function superFilterUser(platforms) {
  const actor = { id: 'super-filter-actor', name: 'Actor', role: 'Admin' };
  return createRuntimeUserContext(
    actor,
    createRuntimeUserPermissions(
      actor.role,
      Object.fromEntries(platforms.map((id) => [id, { platformAccess: true }])),
      { 'sys-users': { read: true }, 'sys-principals': { read: true } },
    ),
  );
}

test('List reference filters use an authorized selector and submit the selected ID', async () => {
  const root = owner();
  const source = pending();
  const candidates = pending();
  root.selectPlatform(MANATOS_COMPANY.platforms.find((platform) => platform.id === 'panoptes'));
  root.setUser(superFilterUser(['panoptes']));
  const list = new Ctx2UiListRuntime(root, 'sys-principals', source.port);
  let picker;
  let select;
  try {
    list.browseFilterReference('parentId', (key, path, onSelected, invocation) => {
      assert.equal(path, list.levelPath);
      assert.equal(key, 'sys-principals');
      assert.equal(invocation.behavior.allowClear, true);
      select = onSelected;
      picker = new Ctx2UiListRuntime(root, key, candidates.port, {
        host: 'popup',
        parent: list.surface,
        invocation,
      });
    });
    assert.ok(picker);
    candidates.requests[0].resolve(page([row(A, 'Parent')]));
    await tick();
    assert.equal(await select([B]), false);
    assert.equal(await select([A]), true);
    assert.equal(source.requests.at(-1).request.query['filter.parentId'], A);
    assert.equal(list.level.data.references['sys-principals'][0].id, A);
    assert.equal(await select([]), true);
    assert.equal(list.level.data.filters.parentId, '');
    assert.equal(source.requests.at(-1).request.query['filter.parentId'], undefined);
  } finally {
    close(root, list, ...[picker].filter(Boolean));
  }
});

test('List docking preference survives navigation and resets with the principal', () => {
  const root = owner();
  root.selectPlatform(MANATOS_COMPANY.platforms.find((platform) => platform.id === 'panoptes'));
  root.setUser(superFilterUser(['panoptes']));
  const first = new Ctx2UiListRuntime(root, 'sys-users');
  first.setFiltersDocked(true);
  first.dispose();
  const second = new Ctx2UiListRuntime(root, 'sys-principals');
  try {
    assert.equal(second.level.state.list.filtersDocked, true);
    assert.equal(second.level.state.list.filtersVisible, false);
    root.setUser(null);
    assert.equal(root.listFiltersDocked, false);
  } finally {
    close(root, second);
  }
});

function superFilterRoot(platforms = ['protocrm', 'panoptes']) {
  const root = owner();
  root.selectPlatform(MANATOS_COMPANY.platforms.find((p) => p.id === 'panoptes'));
  root.setUser(superFilterUser(platforms));
  const enumItems = root.enumItems.bind(root);
  root.enumItems = (key) => {
    const items = enumItems(key);
    if (key !== 'SysPlatform' || !items) return items;
    return ['protocrm', 'panoptes'].flatMap((value) =>
      items.filter((item) => item.value === value),
    );
  };
  // These scenarios exercise explicit fixture declarations, not the current
  // designer's choice of which production fields are super-filters.
  const entityUIMetadata = root.entityUIMetadata.bind(root);
  root.entityUIMetadata = (key) => {
    const ui = entityUIMetadata(key);
    if (!ui) return ui;
    if (key === 'sys-users')
      return {
        ...ui,
        superFilters: ['role'],
        list: { ...ui.list, common: { ...ui.list.common, filterFields: ['name'] } },
      };
    if (key === 'sys-principals') {
      return {
        ...ui,
        superFilters: [
          'principalType',
          { field: 'companyRole', activeWhen: { field: 'principalType', value: 'Company' } },
        ],
      };
    }
    return ui;
  };
  return root;
}
function excluded(source, record) {
  if (!source) return false;
  return (
    evaluateCompiledExpressionScoped(
      typeof source === 'string' ? compileExpression(source) : source,
      record,
      record,
      { source: 'other', purpose: 'super-filter contract' },
      { environment: recordEvalEnvironment },
    ) === true
  );
}

test('super-filter presentation preserves localized tooltip labels and always supplies an icon', () => {
  const root = superFilterRoot();
  try {
    const platform = uiListSuperFilterGroups('sys-users', root);
    const group = uiListSuperFilterPresentation(platform, 'EN').find(
      (item) => item.id === 'platform',
    );
    const declared = platform.find((item) => item.id === 'platform');
    for (const [index, option] of declared.options.entries()) {
      const presented = group.options.find((item) => item.action === `platform:${index}`);
      assert.equal(presented.label, resolveMetadataText(option.label, 'EN'));
      assert.ok(presented.icon);
      assert.equal(presented.selected, option.value === root.currentPlatformId);
    }
    const additional = uiListSuperFilterGroups('sys-users', root, [
      {
        id: 'enabled',
        field: 'enabled',
        options: [
          { value: true, label: { EN: 'Enabled', EL: 'Ενεργός' } },
          { value: false, label: 'Disabled', icon: 'invalid icon', selected: false },
        ],
      },
    ]);
    const [other] = uiListSuperFilterPresentation(additional, 'EL');
    assert.equal(other.options[0].label, 'Ενεργός');
    assert.ok(other.options.every((option) => option.icon === 'bi bi-funnel'));
    assert.equal(other.options[1].selected, false);
  } finally {
    root.dispose();
  }
});

test('entity super-filters use the effective runtime Enum catalogue even with a single platform', () => {
  const root = superFilterRoot(['panoptes']);
  try {
    for (const [entityKey, field] of [
      ['sys-users', 'role'],
      ['sys-principals', 'principalType'],
    ]) {
      const metadata = root.entityMetadata(entityKey);
      const groups = uiListSuperFilterGroups(entityKey, root);
      assert.deepEqual(
        groups.map((group) => group.id),
        entityKey === 'sys-principals' ? ['platform', field, 'companyRole'] : ['platform', field],
      );
      assert.equal(groups[0].visible, false);
      const group = groups[1];
      assert.equal(group.visible, true);
      assert.deepEqual(
        group.options.map(({ value, label, icon }) => ({ value, label, icon })),
        root.enumItems(metadata.fieldDefinition[field].enum).map((item) => ({
          value: item.value,
          label: item.pluralLabel ?? item.label ?? String(item.value),
          icon: item.icon,
        })),
      );
      assert.ok(group.options.length > 1);
      assert.ok(group.options.every((option) => option.selected));
      const presentation = uiListSuperFilterPresentation(groups, 'EL');
      assert.deepEqual(
        presentation.map((item) => item.id),
        [field],
      );
      assert.ok(presentation[0].options.every((option) => option.icon && option.label));
      for (const language of ['EN', 'EL']) {
        const presented = uiListSuperFilterPresentation(groups, language).find(
          (item) => item.id === field,
        );
        assert.deepEqual(
          presented.options.map((option) => option.label),
          group.options.map((option) => resolveMetadataText(option.label, language)),
        );
      }
    }
  } finally {
    close(root);
  }
});

test('plural Enum SuperFilter labels survive platform changes without changing filter identity', () => {
  const root = superFilterRoot();
  try {
    const check = () => {
      for (const [entityKey, field] of [
        ['sys-users', 'role'],
        ['sys-principals', 'principalType'],
      ]) {
        const groups = uiListSuperFilterGroups(entityKey, root);
        const group = groups.find((item) => item.id === field);
        const presented = uiListSuperFilterPresentation(groups, 'EN').find(
          (item) => item.id === field,
        );
        assert.deepEqual(
          presented.options.map((option) => [option.action, option.label]),
          group.options.map((option, index) => [
            `${field}:${index}`,
            resolveMetadataText(option.label, 'EN'),
          ]),
        );
      }
    };
    check();
    root.selectPlatform(MANATOS_COMPANY.platforms.find((platform) => platform.id === 'protocrm'));
    assert.equal(root.currentPlatformId, 'protocrm');
    check();
  } finally {
    close(root);
  }
});

test('ordered entity metadata supports several independent Enum groups without duplicate or invalid fields', () => {
  const root = superFilterRoot();
  try {
    const entityKey = 'sys-principals';
    const runtime = {
      entityMetadata: (key) => root.entityMetadata(key),
      entityUIMetadata: (key) => ({
        ...root.entityUIMetadata(key),
        superFilters: [
          'companyRole',
          'principalType',
          'companyRole',
          'enabled',
          'missing',
          'platformId',
        ],
      }),
      enumItems: (key) => root.enumItems(key),
      allowedPlatformIds: root.allowedPlatformIds,
      currentPlatformId: root.currentPlatformId,
    };
    let groups = uiListSuperFilterGroups(entityKey, runtime);
    assert.deepEqual(
      groups.map((group) => group.id),
      ['platform', 'companyRole', 'principalType'],
    );
    const roleItems = root.enumItems(
      root.entityMetadata(entityKey).fieldDefinition.companyRole.enum,
    );
    assert.ok(roleItems.every((item) => item.pluralLabel === undefined));
    assert.deepEqual(
      groups[1].options.map((option) => option.label),
      roleItems.map((item) => item.label ?? String(item.value)),
    );
    const company = groups[1].options[0].value;
    const principal = groups[2].options[0].value;
    const record = { platformId: 'panoptes', companyRole: company, principalType: principal };
    assert.equal(excluded(uiListSuperFilterExceptions(groups), record), false);
    groups = toggleUiListSuperFilter(groups, 'companyRole', 0);
    assert.equal(excluded(uiListSuperFilterExceptions(groups), record), true);
    groups = toggleUiListSuperFilter(groups, 'companyRole', 0);
    groups = toggleUiListSuperFilter(groups, 'principalType', 0);
    assert.equal(excluded(uiListSuperFilterExceptions(groups), record), true);
  } finally {
    close(root);
  }
});

test('entity super-filter actions compose with platform and popup restrictions', async () => {
  const root = superFilterRoot();
  const remote = pending();
  const parent = parentSurface(root);
  const base = compileExpression(`id == "${C}"`);
  const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port, {
    host: 'popup',
    parent,
    invocation: {
      behavior: { selection: 'multiple' },
      rules: { query: { filter: `!(${base.source})` } },
    },
  });
  try {
    const role = list.level.state.list.superFilters.find((group) => group.id === 'role');
    assert.ok(role);
    const index = role.options.findIndex((option) => option.value === 'Admin');
    assert.ok(index >= 0);
    assert.equal(
      list.dispatchInteraction('list-super-filters', {
        type: 'action',
        action: 'role:' + index,
      }).handled,
      true,
    );
    const predicate = remote.requests.at(-1).request.query.listExceptions;
    assert.equal(excluded(predicate, { id: A, platformId: 'panoptes', role: 'User' }), false);
    assert.equal(excluded(predicate, { id: A, platformId: 'panoptes', role: 'Admin' }), true);
    assert.equal(excluded(predicate, { id: A, platformId: 'protocrm', role: 'User' }), true);
    assert.equal(excluded(predicate, { id: C, platformId: 'panoptes', role: 'User' }), true);
    assert.equal(
      list.level.state.list.superFilters.find((group) => group.id === 'role').options[index]
        .selected,
      false,
    );
    remote.requests.at(-1).resolve(page([]));
    await tick();
    assert.equal(list.level.state.list.loadSucceeded, true);
  } finally {
    close(root, parent, list);
  }
});

test('super-filters compose independent groups with a pre-existing exclusion', () => {
  const root = superFilterRoot();
  root.selectPlatform(null);
  try {
    const platform = uiListSuperFilterGroups('sys-users', root).filter(
      (group) => group.id === 'platform',
    );
    assert.equal(platform.length, 1);
    assert.equal(platform[0].visible, true);
    assert.equal(uiListSuperFilterExceptions(platform), undefined);
    const additional = uiListSuperFilterGroups('sys-users', root, [
      {
        id: 'enabled',
        field: 'enabled',
        options: [
          { value: true, label: 'Enabled' },
          { value: false, label: 'Disabled' },
        ],
      },
      {
        id: 'role',
        field: 'role',
        options: [
          { value: 'User', label: 'User' },
          { value: 'Admin', label: 'Admin' },
        ],
      },
      {
        id: 'other-entity',
        field: 'enabled',
        entityKeys: ['sys-principals'],
        options: [{ value: true, label: 'Enabled' }],
      },
    ]);
    assert.equal(additional.length, 2);
    let groups = [...platform, ...additional];
    groups = toggleUiListSuperFilter(groups, 'platform', 0);
    groups = toggleUiListSuperFilter(groups, 'enabled', 1);
    groups = toggleUiListSuperFilter(groups, 'role', 1);
    const base = compileExpression('id == "excluded"');
    const predicate = uiListSuperFilterExceptions(groups, base);
    const record = { id: A, platformId: 'panoptes', enabled: true, role: 'User' };
    assert.equal(excluded(predicate, record), false);
    for (const change of [
      { id: 'excluded' },
      { platformId: 'protocrm' },
      { enabled: false },
      { role: 'Admin' },
    ])
      assert.equal(excluded(predicate, { ...record, ...change }), true);
    for (const platformId of [null, '', undefined])
      assert.equal(excluded(predicate, { ...record, platformId }), false);
    groups = toggleUiListSuperFilter(groups, 'platform', 1);
    const none = uiListSuperFilterExceptions(groups, base);
    assert.equal(excluded(none, record), true);
    assert.equal(excluded(none, { ...record, platformId: null }), false);
    assert.equal(toggleUiListSuperFilter(groups, 'missing', 0), null);
    assert.equal(toggleUiListSuperFilter(groups, 'platform', 99), null);
  } finally {
    close(root);
  }
});

test('super-filters apply single-platform scope silently and retain shared records', async () => {
  const root = superFilterRoot(['panoptes']);
  const remote = pending();
  const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  try {
    const group = list.level.state.list.superFilters[0];
    assert.equal(group.visible, false);
    const query = remote.requests[0].request.query;
    assert.equal(excluded(query.listExceptions, { platformId: 'protocrm' }), true);
    assert.equal(excluded(query.listExceptions, { platformId: 'panoptes' }), false);
    assert.equal(excluded(query.listExceptions, { platformId: null }), false);
    assert.equal(
      list.dispatchInteraction('list-super-filters', {
        type: 'action',
        action: 'platform:0',
      }).handled,
      false,
    );
    assert.equal(remote.requests.length, 1);
  } finally {
    close(root, list);
  }
});

test('super-filters keep popup restrictions, reset paging and selection, and discard stale results', async () => {
  const root = superFilterRoot();
  root.selectPlatform(null);
  const parent = parentSurface(root);
  const remote = pending();
  const base = compileExpression(`id == "${C}"`);
  const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port, {
    host: 'popup',
    parent,
    invocation: {
      behavior: { selection: 'multiple' },
      rules: { query: { filter: `!(${base.source})` } },
    },
  });
  try {
    const baseException = remote.requests[0].request.query.listExceptions;
    assert.equal(excluded(baseException, { id: C }), true);
    assert.equal(excluded(baseException, { id: B }), false);
    remote.requests[0].resolve(page([row(A, 'A', { platformId: 'protocrm' })], 1, 21));
    await tick();
    assert.equal(list.selectRow(A), true);
    list.setPage(2);
    remote.requests[1].resolve(page([row(B, 'B')], 2, 21));
    await tick();
    assert.equal(list.level.state.list.page, 2);
    const first = list.dispatchInteraction('list-super-filters', {
      type: 'action',
      action: 'platform:0',
    });
    assert.equal(first.handled, true);
    assert.equal(list.level.state.list.superFilters[0].options[0].selected, false);
    assert.deepEqual(list.level.data.listModel.selectedIds, []);
    assert.equal(remote.requests[2].request.query.page, '1');
    const exception = remote.requests[2].request.query.listExceptions;
    assert.equal(excluded(exception, { id: C, platformId: 'panoptes' }), true);
    assert.equal(excluded(exception, { id: B, platformId: 'protocrm' }), true);
    assert.equal(excluded(exception, { id: B, platformId: 'panoptes' }), false);
    list.setSearch('New');
    assert.equal(remote.requests[3].request.query.listExceptions, exception);
    assert.ok(
      Object.keys(remote.requests[3].request.query).some((key) => key.startsWith('filter.')),
    );
    list.dispatchInteraction('list-super-filters', { type: 'action', action: 'platform:0' });
    assert.equal(remote.requests[4].request.query.listExceptions, baseException);
    remote.requests[4].resolve(page([row(B, 'New')], 1, 1));
    await tick();
    remote.requests[2].resolve(page([row(A, 'Old')], 1, 1));
    remote.requests[3].resolve(page([row(A, 'Older')], 1, 1));
    await tick();
    assert.deepEqual(
      list.level.data.list.map(({ id }) => id),
      [B],
    );
    assert.equal(list.level.state.list.total, 1);
  } finally {
    close(root, parent, list);
  }
});

test('super-filter selections belong to each List owner and entitlement changes retire old Lists', () => {
  const root = superFilterRoot();
  const remote = pending();
  const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port);
  let popup;
  try {
    list.dispatchInteraction('list-super-filters', { type: 'action', action: 'platform:0' });
    assert.ok(list.level.state.list.superFilters[0].options.every((option) => option.selected));
    popup = new Ctx2UiListRuntime(root, 'sys-principals', remote.port, {
      host: 'popup',
      parent: list.surface,
      invocation: { behavior: { selection: 'single' } },
    });
    assert.deepEqual(
      popup.level.state.list.superFilters[0].options.map((option) => option.selected),
      [false, true],
    );
    const exception = remote.requests.at(-1).request.query.listExceptions;
    assert.equal(excluded(exception, { platformId: 'protocrm' }), true);
    assert.equal(excluded(exception, { platformId: 'panoptes' }), false);
    root.setUser(superFilterUser(['panoptes']));
    assert.equal(list.isActive, false);
    assert.equal(popup.isActive, false);
  } finally {
    close(root, list, ...[popup].filter(Boolean));
  }
});

test('super-filter query reaches the API through the shared authenticated List transport', async () => {
  const previous = globalThis.fetch;
  const seen = [];
  const expression = '(platformId != null && !(platformId IN ["panoptes"])) || id == "excluded"';
  try {
    globalThis.fetch = async (input, init) => {
      const url = new URL(input);
      seen.push({ url, headers: new Headers(init.headers) });
      if (url.pathname.endsWith('/ui-bootstrap'))
        return Response.json({ data: { ui: { pageSizeOptions: [5, 10] } } });
      return Response.json({ data: page([], 1, 0, 5) });
    };
    await requestAuthenticatedSysBOList(
      'http://localhost:3000',
      'test-token',
      'sys-users',
      { page: '1', pageSize: '5', 'filter.name': 'abc', listExceptions: expression },
      undefined,
      'panoptes',
    );
    assert.equal(seen.length, 2);
    assert.equal(seen[1].url.searchParams.get('listExceptions'), expression);
    assert.equal(seen[1].url.searchParams.get('filter.name'), 'abc');
    assert.equal(seen[1].url.searchParams.get('pageSize'), '5');
    assert.equal(seen[1].headers.get('x-manatos-platform-id'), 'panoptes');
    assert.equal(seen[1].headers.get('authorization'), 'Bearer test-token');
  } finally {
    globalThis.fetch = previous;
  }
});

test('new Lists select only the active platform, or all authorized platforms for None', () => {
  const root = superFilterRoot();
  try {
    for (const [platform, expected] of [
      ['panoptes', [false, true]],
      ['protocrm', [true, false]],
      [null, [true, true]],
    ]) {
      root.selectPlatform(MANATOS_COMPANY.platforms.find((p) => p.id === platform) ?? null);
      const groups = uiListSuperFilterGroups('sys-users', root);
      assert.deepEqual(
        groups[0].options.map((option) => option.selected),
        expected,
      );
      const exception = uiListSuperFilterExceptions(groups);
      for (const value of ['panoptes', 'protocrm', null, '', undefined])
        assert.equal(
          excluded(exception, { platformId: value }),
          !!platform && !!value && value !== platform,
        );
    }
  } finally {
    root.dispose();
  }
});

test('R3 explicit invocation keeps the active platform mandatory independently of the caller', async () => {
  const root = superFilterRoot();
  const parent = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
    invocation: { purpose: 'create' },
    permissions: { create: true },
  });
  const remote = pending();
  const scope = uiReferencePlatformExceptions('sys-users', root);
  const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port, {
    host: 'popup',
    parent: parent.surface,
    invocation: {
      purpose: 'select',
      behavior: { selection: 'single' },
      rules: { query: { filter: `!(id == "${C}") && !(${scope.source})` } },
    },
  });
  try {
    assert.equal(
      list.level.state.list.superFilters.some((group) => group.id === 'platform'),
      true,
    );
    const exception = remote.requests[0].request.query.listExceptions;
    assert.equal(excluded(exception, { id: C, platformId: 'panoptes' }), true);
    assert.equal(excluded(exception, { id: A, platformId: 'protocrm' }), true);
    assert.equal(excluded(exception, { id: A, platformId: 'panoptes' }), false);
    assert.equal(excluded(exception, { id: A, platformId: null }), false);
    list.dispatchInteraction('list-super-filters', { type: 'action', action: 'platform:0' });
    list.setSearch('Person');
    const changed = remote.requests.at(-1).request.query.listExceptions;
    assert.equal(excluded(changed, { id: A, platformId: 'protocrm' }), true);
    assert.equal(excluded(changed, { id: C, platformId: 'panoptes' }), true);
    remote.requests.at(-1).resolve(page([row(A, 'Person', { platformId: 'panoptes' })]));
    await tick();
    assert.equal(list.level.state.list.total, 1);
  } finally {
    close(root, parent, list);
  }
});

test('R3 invocation excludes visible rows from selection, but preserves the initial selection', async () => {
  const root = owner();
  const parent = parentSurface(root);
  const remote = pending();
  const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port, {
    host: 'popup',
    parent,
    invocation: {
      purpose: 'select',
      behavior: { selection: 'single' },
      rules: { query: { exclude: [A, B] } },
      initialSelection: [A],
    },
  });
  try {
    assert.deepEqual(list.level.data.listModel.selectedIds, [A]);
    remote.requests[0].resolve(
      page([row(A, 'Initial'), row(B, 'Unavailable'), row(C, 'Available')]),
    );
    await tick();
    assert.equal(list.level.data.list.length, 3);
    assert.equal(list.selectRow(B), false);
    assert.equal(list.content.select(B), false);
    assert.deepEqual(list.level.data.listModel.selectedIds, [A]);
    assert.equal(list.selectRow(C), true);
    assert.equal(list.selectRow(A), true);
    assert.deepEqual(list.level.data.listModel.selectedIds, [A]);
  } finally {
    close(root, parent, list);
  }
});

test('R3 multiple selector toggles rows and confirms the complete session selection across pages', async () => {
  const root = owner();
  const parent = parentSurface(root);
  const remote = pending();
  const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port, {
    host: 'popup',
    parent,
    invocation: {
      purpose: 'select',
      behavior: { selection: 'multiple' },
      rules: { query: { exclude: [A, C] } },
      initialSelection: [A],
    },
  });
  try {
    assert.equal(
      uiListConfirmableSelection(list.level),
      null,
      'cannot confirm during initial load',
    );
    remote.requests[0].resolve(page([row(A, 'Initial'), row(C, 'Unavailable')], 1, 20));
    await tick();
    assert.deepEqual(uiListConfirmableSelection(list.level), [A]);
    assert.equal(list.selectRow(C), false);
    assert.equal(list.selectRow(A), true);
    assert.equal(uiListConfirmableSelection(list.level), null, 'deselect by clicking again');
    assert.equal(list.selectRow(A), true, 'initial selection remains exempt');
    list.setPage(2);
    assert.equal(uiListConfirmableSelection(list.level), null, 'cannot confirm while paging');
    remote.requests[1].resolve(page([row(B, 'Available')], 2, 20));
    await tick();
    assert.equal(list.selectRow(B), true);
    const confirmed = uiListConfirmableSelection(list.level);
    assert.deepEqual(confirmed, [A, B]);
    assert.equal(list.selectRow(B), true);
    assert.deepEqual(uiListConfirmableSelection(list.level), [A]);
    assert.deepEqual(confirmed, [A, B], 'submitted selection is detached from subsequent edits');
    list.refresh();
    remote.requests[2].reject(new Error('Network failure'));
    await tick();
    assert.equal(uiListConfirmableSelection(list.level), null);
  } finally {
    close(root, parent, list);
  }
});

test('R3 initial multiple selection is validated against applicability, including off-page IDs', async () => {
  const root = owner();
  const parent = parentSurface(root);
  const remote = pending();
  const list = new Ctx2UiListRuntime(root, 'sys-principals', remote.port, {
    host: 'popup',
    parent,
    invocation: {
      purpose: 'select',
      behavior: { selection: 'multiple' },
      rules: { query: { filter: "principalType === 'Person'", exclude: [A, B] } },
      initialSelection: [A, B, C],
    },
  });
  try {
    remote.requests[0].resolve(page([row(A, 'Initial', { principalType: 'Person' })], 1, 20));
    await tick();
    assert.equal(uiListConfirmableSelection(list.level), null);
    const request = remote.requests[1].request;
    const predicate = request.query.listExceptions;
    assert.equal(excluded(predicate, { id: A, principalType: 'Person' }), true);
    assert.equal(excluded(predicate, { id: B, principalType: 'Person' }), false);
    assert.equal(excluded(predicate, { id: C, principalType: 'Company' }), true);
    remote.requests[1].resolve(page([row(B, 'Off-page Person', { principalType: 'Person' })]));
    await tick();
    assert.deepEqual(uiListConfirmableSelection(list.level), [A, B]);
    assert.deepEqual(
      list.level.data.list.map((r) => r.id),
      [A],
    );
    assert.equal(list.level.state.list.total, 20);
    assert.equal(list.level.control.invocation.initialSelection.length, 3);
  } finally {
    close(root, parent, list);
  }
});

test('R3 failed initial selection verification blocks confirmation and can be retried', async () => {
  const root = owner();
  const parent = parentSurface(root);
  const remote = pending();
  const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port, {
    host: 'popup',
    parent,
    invocation: {
      purpose: 'select',
      behavior: { selection: 'multiple' },
      initialSelection: [A, B],
    },
  });
  try {
    remote.requests[0].resolve(page([row(A, 'Initial')]));
    await tick();
    remote.requests[1].reject(new Error('Verification unavailable'));
    await tick();
    assert.equal(uiListConfirmableSelection(list.level), null);
    list.refresh();
    remote.requests[2].resolve(page([row(A, 'Initial')]));
    await tick();
    remote.requests[3].resolve(page([]));
    await tick();
    assert.deepEqual(uiListConfirmableSelection(list.level), [A]);
  } finally {
    close(root, parent, list);
  }
});

test('R3 retired initial selection verification cannot modify a newer List query', async () => {
  const root = owner();
  const parent = parentSurface(root);
  const remote = pending();
  const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port, {
    host: 'popup',
    parent,
    invocation: {
      purpose: 'select',
      behavior: { selection: 'multiple' },
      initialSelection: [A, B],
    },
  });
  try {
    remote.requests[0].resolve(page([row(A, 'Initial')]));
    await tick();
    list.setSearch('New query');
    remote.requests[2].resolve(page([row(A, 'Initial')]));
    await tick();
    remote.requests[1].resolve(page([row(B, 'Obsolete result')]));
    await tick();
    assert.equal(uiListConfirmableSelection(list.level), null);
    remote.requests[3].resolve(page([]));
    await tick();
    assert.deepEqual(uiListConfirmableSelection(list.level), [A]);
  } finally {
    close(root, parent, list);
  }
});

test('R3 single selector still selects idempotently and confirms only a visible eligible row', async () => {
  const root = owner();
  const parent = parentSurface(root);
  const remote = pending();
  const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port, {
    host: 'popup',
    parent,
    invocation: {
      purpose: 'select',
      behavior: { selection: 'single' },
      rules: { query: { exclude: [C] } },
    },
  });
  try {
    remote.requests[0].resolve(page([row(A, 'Available'), row(C, 'Unavailable')], 1, 20));
    await tick();
    assert.equal(list.selectRow(A), true);
    assert.equal(list.selectRow(A), true);
    assert.equal(list.selectRow(C), false);
    assert.deepEqual(uiListConfirmableSelection(list.level), [A]);
    list.setPage(2);
    remote.requests[1].resolve(page([row(B, 'Available')], 2, 20));
    await tick();
    assert.equal(uiListConfirmableSelection(list.level), null);
    assert.equal(list.selectRow(B), true);
    assert.deepEqual(uiListConfirmableSelection(list.level), [B]);
  } finally {
    close(root, parent, list);
  }
});

test('R5 Company Role group is effective only for exclusive Company selection', async () => {
  const root = superFilterRoot(['panoptes']);
  const remote = pending();
  const list = new Ctx2UiListRuntime(root, 'sys-principals', remote.port);
  try {
    const groups = () => list.level.state.list.superFilters;
    const group = (id) => groups().find((item) => item.id === id);
    const toggle = (id, index) =>
      list.dispatchInteraction('list-super-filters', {
        type: 'action',
        action: id + ':' + index,
      });
    const query = () => remote.requests.at(-1).request.query.listExceptions;
    const company = (companyRole) => ({
      principalType: 'Company',
      platformId: 'panoptes',
      companyRole,
    });
    const person = { principalType: 'Person', platformId: 'panoptes', companyRole: null };
    const type = group('principalType');
    assert.deepEqual(
      new Set(type.options.map((option) => option.value)),
      new Set(['Company', 'Group', 'Person', 'System']),
    );
    const personIndex = type.options.findIndex((option) => option.value === 'Person');
    const roleLayout = () =>
      root.context.getNode(list.levelPath + '.layout.ListHeader.ListSuperFilters.companyRole');
    assert.equal(group('companyRole').visible, false);
    assert.equal(roleLayout(), null);
    const count = remote.requests.length;
    toggle('companyRole', 0);
    assert.equal(remote.requests.length, count);
    for (const [index, option] of type.options.entries()) {
      if (option.value !== 'Company') toggle('principalType', index);
    }
    assert.equal(group('companyRole').visible, true);
    assert.ok(roleLayout());
    assert.ok(group('companyRole').options.every((option) => option.selected));
    assert.equal(excluded(query(), company(null)), false);
    const role = group('companyRole').options[0].value;
    toggle('companyRole', 0);
    assert.equal(excluded(query(), company(role)), true);
    assert.equal(excluded(query(), company(group('companyRole').options[1].value)), false);
    toggle('principalType', personIndex);
    assert.equal(group('companyRole').visible, false);
    assert.equal(roleLayout(), null);
    assert.equal(excluded(query(), company(role)), false);
    assert.equal(excluded(query(), person), false);
    toggle('principalType', personIndex);
    assert.equal(group('companyRole').visible, true);
    assert.equal(excluded(query(), company(role)), true);
    remote.requests.at(-1).resolve(page([]));
    await tick();
    assert.equal(list.level.state.list.loadSucceeded, true);
  } finally {
    close(root, list);
  }
  const other = superFilterRoot();
  try {
    other.selectPlatform(MANATOS_COMPANY.platforms.find((p) => p.id === 'protocrm'));
    assert.ok(
      !uiListSuperFilterGroups('sys-principals', other).some((g) => g.id === 'companyRole'),
    );
    other.selectPlatform(null);
    assert.ok(
      !uiListSuperFilterGroups('sys-principals', other).some((g) => g.id === 'companyRole'),
    );
  } finally {
    close(other);
  }
});

test('R5 invocation predicate itself constrains and locks the relevant SuperFilter', () => {
  const root = superFilterRoot();
  const parent = parentSurface(root);
  const remote = pending();
  const filter =
    '(principalType === "Person") && !(platformId != null && platformId !== "" && !(platformId IN ["panoptes"]))';
  const list = new Ctx2UiListRuntime(root, 'sys-principals', remote.port, {
    host: 'popup',
    parent,
    invocation: {
      purpose: 'select',
      behavior: { selection: 'single' },
      rules: { query: { filter } },
    },
  });
  try {
    const groups = list.level.state.list.superFilters;
    const type = groups.find((group) => group.id === 'principalType');
    assert.ok(
      type.options.every(
        (option) => option.disabled && option.selected === (option.value === 'Person'),
      ),
    );
    assert.equal(groups.find((group) => group.id === 'companyRole').visible, false);
    const platform = groups.find((group) => group.id === 'platform');
    assert.ok(
      platform.options.every(
        (option) => option.disabled && option.selected === (option.value === 'panoptes'),
      ),
    );
    const count = remote.requests.length;
    for (const index of type.options.keys()) {
      assert.equal(toggleUiListSuperFilter(groups, 'principalType', index), null);
      list.dispatchInteraction('list-super-filters', {
        type: 'action',
        action: 'principalType:' + index,
      });
    }
    assert.equal(remote.requests.length, count);
    const query = remote.requests[0].request.query.listExceptions;
    assert.equal(excluded(query, { principalType: 'Person', platformId: 'panoptes' }), false);
    assert.equal(excluded(query, { principalType: 'Company', platformId: 'panoptes' }), true);
    assert.equal(excluded(query, { principalType: 'Person', platformId: 'protocrm' }), true);
    const display = uiListSuperFilterPresentation(groups, 'EN').find(
      (group) => group.id === 'principalType',
    );
    assert.ok(display.options.every((option) => option.disabled));
    const complex = uiListSuperFilterGroups(
      'sys-principals',
      root,
      undefined,
      "principalType === 'Person' || name === 'Company'",
    );
    assert.ok(
      complex
        .find((group) => group.id === 'principalType')
        .options.every((option) => option.selected && !option.disabled),
    );
    const disjunction = uiListSuperFilterGroups(
      'sys-principals',
      root,
      undefined,
      "principalType === 'Person' || principalType === 'Company'",
    );
    assert.ok(
      disjunction
        .find((group) => group.id === 'principalType')
        .options.every(
          (option) => option.selected === ['Person', 'Company'].includes(option.value),
        ),
    );
    const negated = uiListSuperFilterGroups(
      'sys-principals',
      root,
      undefined,
      "principalType !== 'Company'",
    );
    assert.ok(
      negated
        .find((group) => group.id === 'principalType')
        .options.every((option) => option.selected === (option.value !== 'Company')),
    );
    const multiple = uiListSuperFilterGroups(
      'sys-principals',
      root,
      undefined,
      "principalType IN ['Person', 'Company']",
    );
    const options = multiple.find((group) => group.id === 'principalType').options;
    assert.ok(
      options.every((option) => option.selected === ['Person', 'Company'].includes(option.value)),
    );
    assert.ok(
      options.every(
        (option) => !!option.disabled === !['Person', 'Company'].includes(option.value),
      ),
    );
    const mandatory = compileExpression("!(principalType IN ['Person', 'Company'])");
    const changed = toggleUiListSuperFilter(
      multiple,
      'principalType',
      options.findIndex((option) => option.value === 'Person'),
    );
    assert.equal(changed.find((group) => group.id === 'companyRole').visible, true);
    assert.equal(
      excluded(uiListSuperFilterExceptions(changed, mandatory), {
        principalType: 'Person',
        platformId: 'panoptes',
      }),
      true,
    );
    assert.equal(
      excluded(uiListSuperFilterExceptions(changed, mandatory), {
        principalType: 'Company',
        platformId: 'panoptes',
      }),
      false,
    );
  } finally {
    close(root, parent, list);
  }
});

for (const selection of ['single', 'multiple']) {
  for (const allowClear of [true, false]) {
    test(`selector Clear policy: ${selection}, allowed=${allowClear}`, async () => {
      const root = owner();
      const parent = parentSurface(root);
      const remote = pending();
      const list = new Ctx2UiListRuntime(root, 'sys-users', remote.port, {
        host: 'popup',
        parent,
        invocation: {
          purpose: 'select',
          behavior: { selection, allowClear },
          initialSelection: [A],
        },
      });
      try {
        assert.equal(!!list.surface.nodes.layout.getNode('.actions.clear'), allowClear);
        assert.equal(uiListClearAllowed(list.level), false, 'loading cannot clear');
        remote.requests[0].resolve(page([row(A, 'Initial')]));
        await tick();
        assert.equal(uiListClearAllowed(list.level), allowClear);
        assert.deepEqual(uiListConfirmableSelection(list.level), [A]);
        assert.deepEqual(
          list.level.data.listModel.selectedIds,
          [A],
          'clear is an explicit result, not a second selection state',
        );
        list.refresh();
        assert.equal(uiListClearAllowed(list.level), false);
        remote.requests[1].reject(new Error('Failed'));
        await tick();
        assert.equal(uiListClearAllowed(list.level), false);
        list.refresh();
        remote.requests[2].resolve(page([]));
        await tick();
        assert.equal(uiListClearAllowed(list.level), allowClear, 'successful empty List may clear');
      } finally {
        close(root, parent, list);
      }
    });
  }
}

test('walkthrough: generic List counts and Principal column order use canonical metadata', async () => {
  const { uiListCountLabel, uiListResolvedColumns } =
    await import('../../dist/components/list/ListMetadata.js');
  const { uiEntryExitCaption } = await import('../../dist/components/entry/EntryMetadata.js');
  for (const language of ['EN', 'EL']) {
    assert.equal(uiListCountLabel(1, language), resolveMetadataText('@CM.EntryCountOne', language));
    for (const count of [0, 2, 100])
      assert.equal(
        uiListCountLabel(count, language),
        resolveMetadataText('@CM.EntryCountMany', language),
      );
    for (const host of ['page', 'popup']) {
      assert.equal(
        uiEntryExitCaption('view', false, host, language),
        resolveMetadataText('@CM.Close', language),
      );
      assert.equal(
        uiEntryExitCaption('edit', true, host, language),
        resolveMetadataText('@CM.Cancel', language),
      );
      assert.equal(
        uiEntryExitCaption('create', false, host, language),
        resolveMetadataText('@CM.Close', language),
      );
    }
  }
  const root = owner();
  try {
    for (const platform of MANATOS_COMPANY.platforms.filter((item) => item.enabled)) {
      root.selectPlatform(platform);
      assert.deepEqual(
        uiListResolvedColumns('sys-principals', 'main', 'EN', root).map((column) => column.field),
        resolveSysBOUIListView(
          root.entityUIMetadata('sys-principals'),
          'main',
        ).metadata.visibleFields.filter((field) =>
          Object.hasOwn(root.entityMetadata('sys-principals').fieldDefinition, field),
        ),
      );
    }
  } finally {
    root.dispose();
  }
});

test('WR-03 List recovery preserves query, selected IDs, filters and clean state without old rows', async () => {
  const root = owner();
  const calls = [];
  const port = {
    async request(request) {
      calls.push(request);
      const size = Number(request.query.pageSize ?? 10);
      const p = Number(request.query.page ?? 1);
      return page([row(A, 'Alice'), row(B, 'Bob')], p, 60, size);
    },
  };
  let original, restored;
  try {
    original = new Ctx2UiListRuntime(root, 'sys-users', port, {
      host: 'popup',
      invocation: { purpose: 'select', behavior: { selection: 'multiple' } },
    });
    await tick();
    original.setSearch('Alice');
    await tick();
    original.setPageSize(20);
    await tick();
    original.setPage(2);
    await tick();
    original.setFiltersVisible(true);
    original.setFiltersDocked(true);
    assert.equal(original.selectRow(B), true);
    const captured = await original.surface.captureRecovery();
    assert.equal(captured.status, 'captured');
    assert.equal(captured.snapshot.hasChanges, false);
    assert.equal(captured.snapshot.state.filters.search, 'Alice');
    assert.deepEqual(captured.snapshot.state.selectedIds, [B]);
    assert.equal(captured.snapshot.state.page, 2);
    assert.ok(!JSON.stringify(captured.snapshot).includes('Bob'));
    original.dispose();
    restored = new Ctx2UiListRuntime(root, 'sys-users', port, {
      host: 'popup',
      invocation: { purpose: 'select', behavior: { selection: 'multiple' } },
    });
    await tick();
    await assert.rejects(
      restored.surface.restoreRecovery({
        ...captured.snapshot,
        invocation: { ...captured.snapshot.invocation, initialSelection: [A] },
      }),
      /invocation/i,
    );
    assert.equal((await restored.surface.captureRecovery('replay')).status, 'captured');
    await restored.surface.restoreRecovery(captured.snapshot);
    assert.equal(restored.level.state.list.page, 2);
    assert.equal(restored.level.state.list.pageSize, 20);
    assert.equal(restored.level.data.filters.search, 'Alice');
    assert.deepEqual(restored.level.data.listModel.selectedIds, [B]);
    assert.equal(calls.at(-1).query.rememberPageSize, undefined);
    assert.deepEqual(await restored.surface.captureRecovery(), captured);
  } finally {
    close(root, original, restored);
  }
});

test('WR-03 recovery blocks a selector with no semantic source for caller restrictions', async () => {
  const root = owner();
  let original;
  try {
    original = new Ctx2UiListRuntime(
      root,
      'sys-users',
      {
        async request() {
          return page([row(A, 'Alice')], 1, 1, 10);
        },
      },
      {
        host: 'popup',
        invocation: {
          purpose: 'select',
          behavior: { selection: 'single' },
          rules: { query: { exclude: [A] } },
        },
      },
    );
    await tick();
    assert.deepEqual(await original.surface.captureRecovery(), {
      status: 'blocked',
      reason: 'incomplete-state',
    });
    assert.equal(original.surface.isActive, true);
  } finally {
    close(root, original);
  }
});

test('WR-03 a List captures newly requested paging before an interrupted query returns, and restores a closed filter panel', async () => {
  const root = owner();
  let unblock, original, restored;
  const port = {
    async request(request) {
      const number = Number(request.query.page ?? 1);
      if (number === 2)
        await new Promise((resolve) => {
          unblock = resolve;
        });
      return page([row(A, 'Alice')], number, 60, Number(request.query.pageSize ?? 10));
    },
  };
  try {
    original = new Ctx2UiListRuntime(root, 'sys-users', port);
    await tick();
    original.setFiltersDocked(true);
    original.setFiltersVisible(false);
    original.setPage(2);
    assert.equal(original.level.state.list.loading, true);
    const captured = await original.surface.captureRecovery();
    assert.equal(captured.status, 'captured');
    assert.equal(captured.snapshot.state.page, 2);
    assert.deepEqual(await original.surface.captureRecovery('replay'), {
      status: 'blocked',
      reason: 'not-ready',
    });
    assert.equal(captured.snapshot.state.filtersVisible, false);
    original.dispose();
    unblock?.();
    restored = new Ctx2UiListRuntime(root, 'sys-users', {
      async request(request) {
        return page(
          [row(A, 'Alice')],
          Number(request.query.page ?? 1),
          60,
          Number(request.query.pageSize ?? 10),
        );
      },
    });
    await tick();
    assert.equal((await restored.surface.captureRecovery('replay')).status, 'captured');
    const panelVisibility = [];
    const unsubscribe = restored.subscribe((level) => {
      panelVisibility.push(level.state.list.filtersVisible);
    });
    try {
      await restored.surface.restoreRecovery(captured.snapshot);
    } finally {
      unsubscribe();
    }
    assert.ok(panelVisibility.length > 0);
    assert.ok(panelVisibility.every((visible) => visible === false));
    assert.equal(restored.level.state.list.page, 2);
    assert.equal(restored.level.state.list.filtersVisible, false);
    assert.equal(restored.level.state.list.filtersDocked, true);
  } finally {
    unblock?.();
    close(root, original, restored);
  }
});
