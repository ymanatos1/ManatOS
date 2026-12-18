/**
 * Permanent Step14A native CTX2 projection acceptance.
 * Build shared and shared.UI first, then:
 *   node --test shared.UI/test/debugger/ctx2-inspection.contract.mjs
 * Only existing CTX2 and debugger contracts; no browser/CLI implementation claim.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { UiSurfaceLayoutHighlight } from '../../dist/debugger/layout/UiSurfaceLayoutHighlight.js';
import { Ctx2 } from '@manatos/shared/context2';
import { ContextTreeRuntime } from '@manatos/shared';
import {
  createCtx2TreeSource,
  projectCtxChildren,
  projectCtxNode,
  projectCtxNodeProperties,
  visitCtxTree,
  ctxCliRootPath,
  nearestExistingCtxPath,
} from '../../dist/debugger/ctx-inspection.js';

function fixture() {
  const ctx2 = new Ctx2();
  const root = ctx2.getRoot();
  const ui = root.addChild('ui');
  const level = ui.addChild('level');
  const current = level.addChild('data').addChild('current');
  const status = current.addChild('status', undefined, 'enum.Status', 'field');
  const values = current.addChild('values', [1, 2], 'array-value', 'field');
  return { ctx2, root, ui, level, current, status, values, source: createCtx2TreeSource(ctx2) };
}

test('native inspection preserves existing undefined-valued nodes and their independent children', () => {
  const { source, current, status } = fixture();
  assert.equal(current.getValue(), undefined);
  assert.equal(status.getValue(), undefined);
  assert.equal(source.get('ctx.ui.level.data.current'), undefined);
  const parent = projectCtxNode(source, 'ctx.ui.level.data.current');
  assert.equal(parent?.hasChildren, true);
  assert.equal(parent?.childCount, 2);
  assert.equal(parent?.javascriptType, 'undefined');
  const children = projectCtxChildren(source, 'ctx.ui.level.data.current');
  assert.deepEqual(
    children.map((x) => x.key),
    ['status', 'values[]'],
  );
  assert.equal(children[0].path, 'ctx.ui.level.data.current.status');
  assert.equal(children[0].value, undefined);
  assert.equal(children[0].type, 'enum.Status');
  assert.equal(children[0].kind, 'field');
  assert.equal(projectCtxNode(source, 'ctx.ui.level.data.current.missing'), null);
});

test('native root presentation uses historical known-key order without rewriting CTX2 identity or sibling order', () => {
  const ctx2 = new Ctx2();
  const root = ctx2.getRoot();
  const physicalOrder = ['system', 'unknownA', 'runtime', 'company', 'unknownB'];
  for (const key of physicalOrder) root.addChild(key);
  const system = root.getChild('system');
  const revision = ctx2.getRevision();
  const source = createCtx2TreeSource(ctx2);
  const expected = ['company', 'system', 'runtime', 'unknownA', 'unknownB'];

  assert.deepEqual(
    projectCtxChildren(source, 'ctx').map((n) => n.key),
    expected,
  );
  const visited = [];
  visitCtxTree(source, 'ctx', (node, depth) => {
    if (depth === 1) visited.push(node.key);
    return depth === 0 ? 'continue' : 'skip';
  });
  assert.deepEqual(visited, expected);
  assert.deepEqual(
    root.getChildren().map((node) => node.getName()),
    physicalOrder,
  );
  assert.equal(root.getChild('system'), system);
  assert.equal(ctx2.getRevision(), revision);

  // Only the visible root is ordered: descendants retain their physical order.
  root.getChild('company').addChild('z');
  root.getChild('company').addChild('a');
  assert.deepEqual(
    projectCtxChildren(source, 'ctx.company').map((n) => n.key),
    ['z', 'a'],
  );
});

test('historical CTX root projection keeps the same presentation order as native CTX2', () => {
  const context = new ContextTreeRuntime({
    system: {},
    unknownA: {},
    runtime: {},
    company: {},
    unknownB: {},
  });
  const expected = ['company', 'system', 'runtime', 'unknownA', 'unknownB'];
  assert.deepEqual(
    projectCtxChildren(context, 'ctx').map((node) => node.key),
    expected,
  );
});

test('native own arrays and objects are not projected as structural children', () => {
  const { source, values, current } = fixture();
  assert.deepEqual(projectCtxChildren(source, values.getPath()), []);
  const value = { arbitrary: true, another: { nested: 1 } };
  current.setValue(value);
  assert.equal(projectCtxChildren(source, current.getPath()).length, 2);
  assert.equal(projectCtxNode(source, current.getPath()).childCount, 2);
  assert.strictEqual(source.get(current.getPath()), value);
});

test('native Type/Kind stay declared while JavaScript type follows live value', () => {
  const { source, status } = fixture();
  status.setValue(2);
  assert.equal(projectCtxNode(source, status.getPath()).type, 'enum.Status');
  assert.equal(projectCtxNode(source, status.getPath()).javascriptType, 'number');
  assert.equal(projectCtxNode(source, status.getPath()).kind, 'field');
});

test('named collection children preserve native identity, names and order', () => {
  const { ctx2, source } = fixture();
  const rows = ctx2.getRoot().addChild('rows');
  rows.populate(
    [
      { code: 'A', qty: 1 },
      { code: 'B', qty: 2 },
    ],
    false,
    undefined,
    'code',
  );
  let children = projectCtxChildren(source, 'ctx.rows');
  assert.deepEqual(
    children.map((n) => n.key),
    ['A', 'B'],
  );
  assert.deepEqual(
    children.map((n) => n.path),
    ['ctx.rows.A', 'ctx.rows.B'],
  );
  const b = rows.getChild('B');
  assert.equal(projectCtxNode(source, b.getPath()).childCount, 2);
  rows.populate(
    [
      { code: 'B', qty: 3 },
      { code: 'A', qty: 1 },
    ],
    false,
    undefined,
    'code',
  );
  children = projectCtxChildren(source, 'ctx.rows');
  assert.deepEqual(
    children.map((n) => n.path),
    ['ctx.rows.B', 'ctx.rows.A'],
  );
  assert.strictEqual(rows.getChild('B'), b);
});

test('native traversal visits children even when parent values are undefined or scalar', () => {
  const { source, level } = fixture();
  level.setValue('scalar parent');
  const visited = [];
  visitCtxTree(source, 'ctx', (n) => {
    visited.push(n.path);
  });
  assert.ok(visited.includes('ctx.ui.level.data.current.status'));
  assert.ok(visited.includes('ctx.ui.level.data.current.values'));
  assert.equal(new Set(visited).size, visited.length);
});

test('native nearest-path and CLI root use physical presence instead of undefined own value', () => {
  const { source } = fixture();
  assert.equal(
    nearestExistingCtxPath(source, 'ctx.ui.level.data.current.status'),
    'ctx.ui.level.data.current.status',
  );
  assert.equal(
    nearestExistingCtxPath(source, 'ctx.ui.level.data.current.nope'),
    'ctx.ui.level.data.current',
  );
  assert.equal(
    ctxCliRootPath(source, 'ctx.ui.level.data.current.status'),
    'ctx.ui.level.data.current',
  );
  assert.equal(ctxCliRootPath(source, 'ctx.ui.level.data.current'), 'ctx.ui.level.data.current');
});

test('native properties report true revision, logical statistics and subscriptions without mutation', () => {
  const { ctx2, status, source } = fixture();
  const unsubscribe = status.subscribe('change', () => {}, { label: 'status watcher' });
  const before = ctx2.getRevision();
  const stats = ctx2.statistics();
  const root = projectCtxNodeProperties(source, 'ctx');
  const main = Object.fromEntries(root.main.map(({ name, value }) => [name, value]));
  assert.equal(main['Revision'], String(before));
  assert.equal(main['Logical nodes'], String(stats.nodes));
  assert.equal(main['Logical bytes (estimate)'], String(stats.bytes));
  const detail = projectCtxNodeProperties(source, status.getPath());
  assert.ok(
    detail.subscriberRegistrations.some(
      (r) => r.label === 'status watcher' && r.targetType === 'node' && r.eventType === 'change',
    ),
  );
  assert.equal(ctx2.getRevision(), before);
  assert.deepEqual(ctx2.statistics(), stats);
  assert.equal(detail.main.find((x) => x.name === 'Watchable').value, 'yes');
  unsubscribe();
  assert.equal(
    projectCtxNodeProperties(source, status.getPath()).subscriberRegistrations.length,
    0,
  );
});

test('native subtree deletion removes nodes from projections without resurrecting values', () => {
  const { source, current, status } = fixture();
  assert.equal(status.delete(), true);
  assert.equal(projectCtxNode(source, 'ctx.ui.level.data.current.status'), null);
  assert.deepEqual(
    projectCtxChildren(source, current.getPath()).map((n) => n.key),
    ['values[]'],
  );
  assert.equal(
    nearestExistingCtxPath(source, 'ctx.ui.level.data.current.status'),
    current.getPath(),
  );
});

test('native preview guards hostile own value introspection without running getters', () => {
  const { source, current } = fixture();
  let invoked = 0;
  const value = Object.defineProperty({}, 'value', {
    enumerable: true,
    get() {
      invoked++;
      throw Error('getter');
    },
  });
  current.setValue(value);
  assert.equal(projectCtxNode(source, current.getPath()).preview, '{2}');
  assert.equal(invoked, 0);
});

test('legacy CTX projection behaviour remains unchanged for raw objects', () => {
  const context = new ContextTreeRuntime({ company: { id: 'A' }, runtime: {} });
  assert.deepEqual(
    projectCtxChildren(context, 'ctx.company').map((x) => x.key),
    ['id'],
  );
  assert.equal(projectCtxNode(context, 'ctx.company.id').value, 'A');
  assert.equal(projectCtxNode(context, 'ctx.company.missing'), null);
});

test('native projection uses actual node keys for quoted names and numeric paths', () => {
  const { source, root } = fixture();
  const special = root.addChild('name.with.dot', undefined, 'text', 'field');
  const numeric = root.addChild('position').addChild(0, 'first');
  assert.equal(projectCtxNode(source, special.getPath()).key, 'name.with.dot');
  assert.equal(projectCtxNode(source, special.getPath()).path, 'ctx["name.with.dot"]');
  assert.equal(projectCtxNode(source, numeric.getPath()).key, '[0]');
  assert.deepEqual(
    projectCtxChildren(source, 'ctx.position').map((n) => n.path),
    ['ctx.position[0]'],
  );
});

test('native global subscriptions remain distinguishable from direct subscriptions', () => {
  const { ctx2, source, status } = fixture();
  const stop = ctx2.subscribe(() => {}, { label: 'all events' });
  const stopDirect = status.subscribe('change', () => {}, { label: 'direct event' });
  const registrations = projectCtxNodeProperties(source, status.getPath()).subscriberRegistrations;
  assert.equal(registrations.find((x) => x.label === 'all events')?.match, 'global');
  assert.equal(registrations.find((x) => x.label === 'direct event')?.match, 'direct');
  stop();
  stopDirect();
});

// The production highlighter must consume CTX2's node own-value descriptors,
// not only the non-enumerable metadata of the frozen legacy CTX.
function nativeLayoutFixture(layoutName, selector, subSelector) {
  const context = new Ctx2();
  const level = context.getRoot().addChild('ui').addChild('level');
  const layout = level.addChild('layout', undefined, null, 'ui-layout');
  const component = layout.addChild(
    layoutName,
    {
      kind: 'component',
      key: layoutName,
      rendererRef: `${layoutName === 'List' ? 'list' : 'entry'}:${layoutName}`,
      domSelector: selector,
      traverseChildren: true,
    },
    null,
    'ui-layout-node',
  );
  const child = component.addChild(
    'Item',
    { kind: 'field-string', key: 'Item', rendererRef: 'entry:Field0', domSelector: subSelector },
    null,
    'ui-layout-node',
  );
  const fakeData = level.addChild('data');
  fakeData.addChild(
    'fake',
    { kind: 'component', key: 'fake', rendererRef: 'list:List', domSelector: selector },
    null,
    'field',
  );
  const rect = { left: 12, top: 15, right: 110, bottom: 75 };
  const overlays = [];
  const original = {};
  const targets = new Map();
  const root = {
    dataset: { uiLevelPath: 'ctx.ui.level' },
    isConnected: true,
    getClientRects: () => [rect],
    matches: () => false,
    querySelectorAll: (query) => targets.get(query) ?? [],
  };
  const makeTarget = () => ({
    getClientRects: () => [rect],
    getBoundingClientRect: () => rect,
    closest: (query) => (query === '[data-ui-level-path]' ? root : null),
  });
  const target = makeTarget(),
    nested = makeTarget();
  targets.set(selector, [target]);
  targets.set(subSelector, [nested]);
  const doc = {
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelectorAll: (query) => (query === '[data-ui-level-path]' ? [root] : []),
    createElement: () => {
      const node = {
        style: {},
        className: '',
        setAttribute: () => {},
        remove() {
          const index = overlays.indexOf(node);
          if (index >= 0) overlays.splice(index, 1);
        },
      };
      return node;
    },
    body: { appendChild: (element) => overlays.push(element) },
  };
  return {
    context,
    layout,
    component,
    child,
    source: createCtx2TreeSource(context),
    root,
    overlays,
    doc,
    targets,
    selector,
    subSelector,
    original,
  };
}

test('native CTX2 List #layout hover resolves its actual rendered host and traversable descendants', () => {
  const { context, component, child, source, doc, overlays, targets, selector } =
    nativeLayoutFixture('List', '[data-list-layout="List"]', '[data-list-layout="ListHeader"]');
  const revision = context.getRevision();
  const highlighter = new UiSurfaceLayoutHighlight(doc);
  assert.equal(projectCtxNode(source, component.getPath())?.tooltipTitle, 'List');
  highlighter.select(component.getPath(), source);
  assert.equal(overlays.length, 0, 'selection is never a hover substitute');
  // Even if the parent has no own rendered rectangle, a traversable native
  // descendant still supplies the exact correlated area.
  targets.set(selector, []);
  highlighter.enter(component.getPath(), source);
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].style.width, '98px');
  assert.equal(source.get(child.getPath()).domSelector, '[data-list-layout="ListHeader"]');
  assert.equal(context.getRevision(), revision, 'highlight is read-only');
  highlighter.leave(component.getPath());
  assert.equal(overlays.length, 0);
  highlighter.dispose();
});

test('native CTX2 Entry #layout child highlights by DOM layout id; unrelated data never does', () => {
  const { context, child, source, doc, overlays } = nativeLayoutFixture(
    'Entry',
    '[data-entry-layout="Entry"]',
    '[data-entry-layout-id="0"]',
  );
  const highlighter = new UiSurfaceLayoutHighlight(doc);
  highlighter.enter(child.getPath(), source);
  assert.equal(overlays.length, 1);
  highlighter.leave(child.getPath());
  assert.equal(overlays.length, 0);
  highlighter.enter('ctx.ui.level.data.fake', source);
  assert.equal(overlays.length, 0, 'a forged metadata-like data value is not a layout node');
  assert.equal(context.getNode(child.getPath()), child, 'hover never replaces a node');
  highlighter.dispose();
});

test('native CTX2 #layout does not highlight an ambiguous, detached or hidden owner', () => {
  const { component, source, root, doc, overlays, targets, selector, subSelector } =
    nativeLayoutFixture('List', '[data-list-layout="List"]', '[data-list-layout="ListHeader"]');
  const highlight = new UiSurfaceLayoutHighlight(doc);
  root.isConnected = false;
  highlight.enter(component.getPath(), source);
  assert.equal(overlays.length, 0);
  root.isConnected = true;
  const target = targets.get(selector)[0];
  target.getClientRects = () => [];
  targets.get(subSelector)[0].getClientRects = () => [];
  highlight.enter(component.getPath(), source);
  assert.equal(overlays.length, 0, 'hidden matches must not be highlighted');
  target.getClientRects = () => [{ left: 0, top: 0, right: 4, bottom: 4 }];
  doc.querySelectorAll = () => [root, { ...root }];
  highlight.enter(component.getPath(), source);
  assert.equal(overlays.length, 0, 'multiple roots for one identity fail closed');
  highlight.dispose();
});

test('CTX2 containers always preview their physical child count, independently of own value', () => {
  const { source, current, status, values } = fixture();
  assert.equal(projectCtxNode(source, current.getPath()).preview, '{2}');
  assert.equal(projectCtxNode(source, status.getPath()).preview, 'undefined');
  assert.equal(
    projectCtxNode(source, values.getPath()).preview,
    '{0}',
    'array length is not children',
  );
  for (const ownValue of [null, false, 0, '', { unrelated: 1 }, [1, 2, 3]]) {
    current.setValue(ownValue);
    assert.equal(projectCtxNode(source, current.getPath()).preview, '{2}');
  }
  const plainLeaf = current.addChild('plainLeaf', null);
  assert.equal(projectCtxNode(source, plainLeaf.getPath()).preview, 'null');
  const declaredEmpty = current.addChild('declaredEmpty', undefined, 'array');
  assert.equal(projectCtxNode(source, declaredEmpty.getPath()).preview, '{0}');
  const objectLeaf = current.addChild('objectLeaf', { a: 1, b: 2 });
  assert.equal(projectCtxNode(source, objectLeaf.getPath()).preview, '{0}');
  const declaredContext = current.addChild('declaredContext', null, null, 'flow-context');
  assert.equal(projectCtxNode(source, declaredContext.getPath()).preview, '{0}');
  assert.equal(projectCtxNode(source, current.getPath()).preview, '{6}');
  assert.equal(current.getValue().length, 3, 'viewer never rewrites node values');
});

// Native List, Entry and Popup all resolve through this one host-scoped DOM
// highlighter. Containers aggregate their own and descendant visible areas.
test('native #layout containers include ALL visible descendant areas without traverseChildren flag', () => {
  const ctx = new Ctx2();
  const level = ctx.getRoot().addChild('ui').addChild('level');
  const layout = level.addChild('layout', undefined, null, 'ui-layout');
  const make = (parent, id, selector) =>
    parent.addChild(
      id,
      {
        kind: 'region',
        key: id,
        rendererRef: `list:${id}`,
        domSelector: selector,
      },
      null,
      'ui-layout-node',
    );
  const list = make(layout, 'List', '[data-list-layout="List"]');
  const header = make(list, 'ListHeader', '[data-list-layout="ListHeader"]');
  make(header, 'entryCount', '[data-list-count]');
  make(header, 'controls', '[data-list-controls]');
  const rows = make(list, 'rows', '.manatos-list-rows');
  make(rows, 'ListRow0', '[data-list-row-index="0"]');
  const pagination = make(list, 'ListPagination', '[data-list-layout="ListPagination"]');
  const popup = make(layout, 'popupTest', '[data-popup-layout-id="missing-popup-wrapper"]');
  make(popup, 'title', '[data-popup-layout-id="popup-title"]');
  const tab = make(popup, 'tabs', '[data-popup-tab]');
  make(tab, 'hiddenTab', '[data-popup-layout-id="hidden-content"]');
  const foreign = make(layout, 'foreign', '[data-popup-layout-id="foreign"]');
  const rect = (l, t, r, b) => ({ left: l, top: t, right: r, bottom: b });
  const hostRect = rect(10, 5, 400, 350);
  const overlays = [];
  const host = {
    dataset: { uiLevelPath: 'ctx.ui.level' },
    isConnected: true,
    getClientRects: () => [hostRect],
    getBoundingClientRect: () => hostRect,
    matches: (selector) => selector === '[data-ui-level-path]',
    closest: (selector) => (selector === '[data-ui-level-path]' ? host : null),
    querySelectorAll: (selector) => targets.get(selector) ?? [],
  };
  const otherHost = { dataset: { uiLevelPath: 'ctx.ui.other' }, getClientRects: () => [hostRect] };
  const target = (bounds, hidden = false, differentOwner = false) => ({
    getClientRects: () => [bounds],
    getBoundingClientRect: () => bounds,
    closest: (selector) =>
      selector === '[data-ui-level-path]'
        ? differentOwner
          ? otherHost
          : host
        : selector === '[hidden]' && hidden
          ? {}
          : null,
  });
  const targets = new Map([
    ['[data-list-layout="List"]', [target(rect(80, 100, 150, 120))]],
    ['[data-list-layout="ListHeader"]', [target(rect(20, 20, 150, 60))]],
    ['[data-list-count]', [target(rect(25, 25, 65, 40))]],
    ['[data-list-controls]', [target(rect(170, 25, 220, 55))]],
    ['.manatos-list-rows', [target(rect(25, 90, 190, 250))]],
    ['[data-list-row-index="0"]', [target(rect(30, 110, 180, 170))]],
    ['[data-list-layout="ListPagination"]', [target(rect(20, 260, 240, 295))]],
    ['[data-popup-layout-id="popup-title"]', [target(rect(30, 35, 350, 65))]],
    ['[data-popup-tab]', [target(rect(30, 70, 330, 220))]],
    ['[data-popup-layout-id="hidden-content"]', [target(rect(-200, 0, 900, 400), true)]],
    ['[data-popup-layout-id="foreign"]', [target(rect(-500, -500, 2000, 2000), false, true)]],
  ]);
  const doc = {
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll: (selector) => (selector === '[data-ui-level-path]' ? [host] : []),
    createElement: () => {
      const overlay = {
        style: {},
        className: '',
        setAttribute() {},
        remove() {
          const at = overlays.indexOf(overlay);
          if (at >= 0) overlays.splice(at, 1);
        },
      };
      return overlay;
    },
    body: { appendChild: (element) => overlays.push(element) },
  };
  const highlighter = new UiSurfaceLayoutHighlight(doc);
  const source = createCtx2TreeSource(ctx);
  const revision = ctx.getRevision();
  highlighter.enter(header.getPath(), source);
  assert.equal(overlays[0]?.style.left, '20px');
  assert.equal(overlays[0]?.style.width, '200px', 'header includes its separated controls');
  highlighter.enter(list.getPath(), source);
  assert.equal(overlays[0]?.style.left, '20px');
  assert.equal(overlays[0]?.style.top, '20px');
  assert.equal(overlays[0]?.style.width, '220px');
  assert.equal(overlays[0]?.style.height, '275px');
  highlighter.enter(pagination.getPath(), source);
  assert.equal(overlays[0]?.style.top, '260px');
  highlighter.enter(popup.getPath(), source);
  assert.equal(
    overlays[0]?.style.width,
    '320px',
    'popup container falls back to visible descendants',
  );
  assert.equal(overlays[0]?.style.height, '185px', 'hidden popup tab excluded');
  highlighter.enter(layout.getPath(), source);
  assert.equal(overlays[0]?.style.width, '390px', '#layout root highlights exact owning host');
  assert.equal(ctx.getRevision(), revision, 'highlight is read-only');
  highlighter.leave(layout.getPath());
  assert.equal(overlays.length, 0, 'hover must clear');
  highlighter.dispose();
  void foreign;
});

// Entry title chrome is a sibling of EntryPageHost in both EJS1 and NG1.
// The sole external scope is the exact Page containing the physical Entry.
for (const renderer of ['EJS1', 'NG1']) {
  test(`Entry ${renderer} header hover highlights external title, View and debugger without escaping its Page`, () => {
    const ctx = new Ctx2();
    const level = ctx.getRoot().addChild('ui').addChild('level');
    // Also exercise an Entry nested under a retained List owner.
    const owner = renderer === 'NG1' ? level.addChild('level') : level;
    const layout = owner.addChild('layout', undefined, null, 'ui-layout');
    const add = (parent, name, selector) =>
      parent.addChild(
        name,
        { kind: 'region', key: name, rendererRef: `entry:${name}`, domSelector: selector },
        null,
        'ui-layout-node',
      );
    const chrome = '.page-main > .page-title';
    const entry = add(layout, 'Entry', '[data-entry-layout="Entry"]');
    const header = add(entry, 'header', chrome);
    const heading = add(header, 'title', `${chrome} .surface-title-copy`);
    const tools = add(header, 'tools', `${chrome} .surface-title-actions`);
    const view = add(tools, 'view', `${chrome} .manatos-entry-ui-view-selector`);
    const debuggerNode = add(
      tools,
      'debugger',
      `${chrome} .popup-debugger-pair, ${chrome} .surface-title-debugger-tools`,
    );
    add(header, 'status', '[data-entry-layout="Header"]');

    const bounds = (left, top, right, bottom) => ({ left, top, right, bottom });
    const targetRect = bounds(40, 30, 400, 100);
    const main = {
      querySelector: (query) => (query === ':scope > .page-title' ? title : null),
      querySelectorAll: (query) => {
        if (query === ':scope > .page-title') return [title];
        const result = [];
        for (const part of query.split(',')) result.push(...(targets.get(part.trim()) ?? []));
        return result;
      },
    };
    const pageContent = { parentElement: null };
    if (renderer === 'EJS1') pageContent.parentElement = main;
    else pageContent.parentElement = { tagName: 'MANATOS-PAGE-CONTENT', parentElement: main };
    const host = {
      dataset: { uiLevelPath: owner.getPath() },
      isConnected: true,
      getClientRects: () => [targetRect],
      closest: (query) =>
        query === '.page-main'
          ? main
          : query === '.page-content'
            ? pageContent
            : query === '[data-ui-level-path]'
              ? host
              : null,
      matches: () => false,
      querySelectorAll: () => [],
    };
    const make = (rectangle, titleElement = false) => ({
      getClientRects: () => [rectangle],
      getBoundingClientRect: () => rectangle,
      closest: (query) =>
        query === '.page-title'
          ? title
          : query === '.page-main'
            ? main
            : query === '[data-ui-level-path]'
              ? titleElement
                ? null
                : host
              : null,
    });
    const title = make(bounds(20, 20, 500, 90), true);
    title.isConnected = true;
    const copy = make(bounds(24, 24, 215, 75), true);
    const actions = make(bounds(250, 26, 490, 80), true);
    const selector = make(bounds(268, 28, 352, 65), true);
    const debug = make(bounds(430, 28, 465, 65), true);
    const targets = new Map([
      [chrome, [title]],
      [`${chrome} .surface-title-copy`, [copy]],
      [`${chrome} .surface-title-actions`, [actions]],
      [`${chrome} .manatos-entry-ui-view-selector`, [selector]],
      [`${chrome} .popup-debugger-pair`, renderer === 'NG1' ? [debug] : []],
      [`${chrome} .surface-title-debugger-tools`, renderer === 'EJS1' ? [debug] : []],
    ]);
    const overlays = [];
    const doc = {
      addEventListener() {},
      removeEventListener() {},
      querySelectorAll: (query) => (query === '[data-ui-level-path]' ? [host] : []),
      createElement: () => {
        const overlay = {
          style: {},
          setAttribute() {},
          remove() {
            const position = overlays.indexOf(overlay);
            if (position !== -1) overlays.splice(position, 1);
          },
        };
        return overlay;
      },
      body: { appendChild: (node) => overlays.push(node) },
    };
    const source = createCtx2TreeSource(ctx);
    const highlighter = new UiSurfaceLayoutHighlight(doc);
    const revision = ctx.getRevision();
    highlighter.enter(header.getPath(), source);
    assert.equal(overlays.length, 1);
    assert.equal(overlays[0].style.left, '20px');
    assert.equal(overlays[0].style.width, '480px', 'header encloses its title and tools');
    highlighter.enter(heading.getPath(), source);
    assert.equal(overlays[0].style.left, '24px');
    highlighter.enter(view.getPath(), source);
    assert.equal(overlays[0].style.left, '268px');
    highlighter.enter(debuggerNode.getPath(), source);
    assert.equal(overlays[0].style.left, '430px');
    highlighter.enter(tools.getPath(), source);
    assert.equal(overlays[0].style.left, '250px');
    assert.equal(overlays[0].style.width, '240px');
    assert.equal(ctx.getRevision(), revision, 'hover remains read-only');
    // A duplicated title during page transition is ambiguous: do not guess.
    const queryTitles = main.querySelectorAll;
    main.querySelectorAll = (query) =>
      query === ':scope > .page-title' ? [title, title] : queryTitles(query);
    highlighter.enter(header.getPath(), source);
    assert.equal(overlays.length, 0, 'ambiguous Page title must not be highlighted');
    main.querySelectorAll = queryTitles;
    // A hidden/retired owner may not highlight another Page's title.
    host.getClientRects = () => [];
    highlighter.enter(header.getPath(), source);
    assert.equal(overlays.length, 0);
    host.getClientRects = () => [targetRect];
    pageContent.parentElement = {};
    highlighter.enter(header.getPath(), source);
    assert.equal(overlays.length, 0, 'foreign page chrome must fail closed');
    highlighter.dispose();
  });
}
