/** Step15G3B1: Angular List binding must attach only a preexisting genuine CTX2 List. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Ctx2UiRoot, Ctx2UiListRuntime, Ctx2UiSurfaceRuntime } from '../../shared.UI/dist/index.js';
const src = (p) => readFileSync(new URL('../src/' + p, import.meta.url), 'utf8');
const opts = { clientKind: 'ng-list-native', clientVersion: '1', runtimeMode: 'test' };
const id = '00000000-0000-4000-8000-000000000001';
const tick = () => new Promise((r) => setImmediate(r));
function mock() {
  let resolve;
  const calls = [];
  const port = {
    request: (request) => {
      calls.push(request);
      return new Promise((done) => (resolve = done));
    },
  };
  return {
    port,
    calls,
    complete: (rows) =>
      resolve({
        items: rows,
        paging: { page: 1, pageSize: 10, total: rows.length, totalPages: 1 },
        references: {},
        imageVariants: {},
      }),
  };
}

test('G3B1 Angular ListContext accepts exact native runtime rather than constructing legacy CTX', () => {
  const t = src('components/sys-bo/list/ListContext.ts');
  assert.match(t, /bindNative\(/);
  assert.match(t, /Ctx2UiListRuntime/);
  assert.match(
    t,
    /nativeRoot\.context\.getNode\(runtime\.levelPath\)\s*!==\s*runtime\.surface\.level/,
  );
  assert.match(t, /nativeRoot\.context\.subscribe\(\s*runtime\.surface\.level,\s*'deleting'/);
  assert.doesNotMatch(t, /\bUiListPageRuntime\b/, 'native List must not import the old Page owner');
  assert.doesNotMatch(t, /new\s+ContextTreeRuntime\s*\(/);
});

test('G3B1 Angular Host takes exclusive native root+owned List inputs, no fallback tree', () => {
  const t = src('components/sys-bo/list/ListPageHost.ts');
  assert.match(t, /nativeRoot\s*=\s*input/);
  assert.match(t, /nativeRuntime\s*=\s*input/);
  assert.match(t, /this\.listContext\.bindNative\(/);
  assert.doesNotMatch(
    t,
    /this\.listContext\.open\(/,
    'legacy List owner must no longer be constructed',
  );
  assert.match(
    t,
    /requires a physical CTX2 root and owned runtime/,
    'missing native owner must fail closed',
  );
});

test('G3B1 live native List has exactly one typed physical owner and query engine', async () => {
  const root = new Ctx2UiRoot(opts),
    api = mock();
  let list;
  try {
    list = new Ctx2UiListRuntime(root, 'sys-users', api.port, {
      invocation: { behavior: { selection: 'single' } },
    });
    assert.equal(api.calls.length, 1);
    assert.equal(api.calls[0].kind, 'sysbo.list');
    const node = root.context.getNode(list.levelPath);
    assert.strictEqual(node, list.surface.level);
    assert.equal(node.getKind(), 'ui-level');
    api.complete([{ id, name: 'Ng One' }]);
    await tick();
    await tick();
    assert.equal(list.level.data.list[0].id, id);
    const rows = list.surface.nodes.data.getChild('list');
    assert.strictEqual(rows.getChild(id).getParent(), rows);
    assert.equal(rows.getValue(), undefined);
    assert.equal(list.selectRow(id), true);
    assert.equal(list.level.data.listModel.selectedIds[0], id);
  } finally {
    list?.dispose();
    root.dispose();
  }
});

test('G3B1 physical owner identity cannot be confused with same-path replacement', () => {
  const root = new Ctx2UiRoot(opts);
  let a, b;
  try {
    a = new Ctx2UiListRuntime(root, 'sys-users');
    const oldNode = a.surface.level;
    a.dispose();
    b = new Ctx2UiListRuntime(root, 'sys-users');
    assert.equal(a.isActive, false);
    assert.notStrictEqual(b.surface.level, oldNode);
    assert.strictEqual(root.context.getNode(b.levelPath), b.surface.level);
    a.dispose();
    assert.equal(b.isActive, true);
  } finally {
    a?.dispose();
    b?.dispose();
    root.dispose();
  }
});

test('G3B1 external native root retirement invalidates live List and callbacks', async () => {
  const root = new Ctx2UiRoot(opts),
    api = mock();
  const list = new Ctx2UiListRuntime(root, 'sys-users', api.port);
  root.dispose();
  api.complete([{ id, name: 'late' }]);
  await tick();
  await tick();
  assert.equal(list.isActive, false);
  assert.equal(root.context.getNode(list.levelPath), null);
  list.dispose();
});

test('G3C NG1 live startup now uses one native CTX with original FlowRunner', () => {
  const t = readFileSync(new URL('../../ui.NG1/src/app/app.component.ts', import.meta.url), 'utf8');
  assert.match(t, /new\s+Ctx2ApplicationState\s*\(/);
  assert.doesNotMatch(t, /new\s+ApplicationState\s*\(/);
  assert.match(t, /new\s+FlowRunner\(this\.state\.nativeRoot/);
});

test('G3B1 native List cannot be attached to a foreign root with identical path', () => {
  const a = new Ctx2UiRoot(opts),
    b = new Ctx2UiRoot(opts);
  const listA = new Ctx2UiListRuntime(a, 'sys-users');
  const listB = new Ctx2UiListRuntime(b, 'sys-users');
  try {
    assert.equal(listA.levelPath, listB.levelPath);
    assert.notStrictEqual(a.context.getNode(listA.levelPath), b.context.getNode(listB.levelPath));
    assert.notStrictEqual(b.context.getNode(listA.levelPath), listA.surface.level);
  } finally {
    listA.dispose();
    listB.dispose();
    a.dispose();
    b.dispose();
  }
});

test('G3B1 nested List Popup uses exact physical parent and child-first retirement', () => {
  const root = new Ctx2UiRoot(opts);
  let parent, child;
  try {
    parent = new Ctx2UiSurfaceRuntime(
      root,
      { host: 'page', kind: 'test-parent', instanceId: 'ng-g3b1-parent' },
      ({ control, state, data }) => {
        control.addChild('invocation', undefined, null, 'ui-invocation').addChild('params', {});
        control.addChild('result', undefined, null, 'ui-result');
        state.addChild('value', 0);
        data.addChild('value', 0);
      },
    );
    child = new Ctx2UiListRuntime(root, 'sys-users', undefined, {
      host: 'popup',
      parent,
      invocation: { behavior: { selection: 'single' } },
    });
    assert.strictEqual(parent.level.getChild('level'), child.surface.level);
    assert.strictEqual(root.context.getNode(child.levelPath), child.surface.level);
    parent.dispose();
    assert.equal(parent.isActive, true, 'parent cannot vanish before child');
    child.dispose();
    assert.equal(root.context.getNode(parent.levelPath), null);
  } finally {
    child?.dispose();
    parent?.dispose();
    root.dispose();
  }
});

test('G3B1 physical deletion is delivered exactly to the original owner before detachment', () => {
  const root = new Ctx2UiRoot(opts);
  const list = new Ctx2UiListRuntime(root, 'sys-users');
  const owner = list.surface.level;
  const observations = [];
  const stop = root.context.subscribe(
    owner,
    'deleting',
    (event) => {
      observations.push({
        owner: event.path,
        attached: root.context.getNode(list.levelPath) === owner,
      });
    },
    { includeDescendants: false, label: 'ng-list-retirement-test' },
  );
  try {
    assert.equal(owner.delete(), true);
    assert.deepEqual(observations, [{ owner: list.levelPath, attached: true }]);
    assert.equal(list.isActive, false);
    const next = new Ctx2UiListRuntime(root, 'sys-users');
    try {
      assert.notStrictEqual(next.surface.level, owner);
      list.dispose();
      assert.equal(next.isActive, true);
    } finally {
      next.dispose();
    }
  } finally {
    stop();
    list.dispose();
    root.dispose();
  }
});

test('G3B1 native Popup presentation never uses a mismatched legacy parent path', () => {
  const host = src('components/sys-bo/list/ListPageHost.ts');
  assert.match(host, /nativeParent\.levelPath\s*!==\s*this\.parentLevelPath\(\)/);
});

test('expandable related rows are a metadata-selected composition, not a second List owner', () => {
  const list = src('components/sys-bo/list/List.html');
  const row = src('components/sys-bo/list/ExpandableListRow.html');
  const rowOwner = src('components/sys-bo/list/ExpandableListRow.ts');
  const collection = src('components/sys-bo/entry/EntryLayoutCollectionComponent.html');
  assert.ok(
    collection.includes('[embeddedRowTemplate]="definition.nestedRows ? expandableRow : null"'),
  );
  assert.match(list, /@if\s*\(embeddedRowTemplate\(\);\s*as rowTemplate\)/);
  assert.ok(list.includes('ngTemplateOutlet'));
  assert.ok(row.includes('@if (child(); as nested)'));
  assert.ok(row.includes('<manatos-list-row'));
  assert.ok(row.includes('<manatos-list\n'));
  assert.ok(rowOwner.includes('uiNestedListProjection'));
  assert.ok(!rowOwner.includes('new Ctx2UiListRuntime'));
  assert.ok(!rowOwner.includes('resourcePort'));
});
