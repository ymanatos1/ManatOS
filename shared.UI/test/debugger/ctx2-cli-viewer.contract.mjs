/** Permanent Step14B tests: existing CLI/viewer contracts consuming the live CTX2 source. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2Host } from '@manatos/shared/context2';
import { ContextTreeRuntime } from '@manatos/shared';
import {
  createCtx2DebuggerContext,
  projectCtxChildren,
  projectCtxNode,
  projectCtxNodeProperties,
  visitCtxTree,
  searchCtx,
  nearestExistingCtxPath,
  formatCtxValue,
} from '../../dist/debugger/ctx-inspection.js';
import { executeCtxCliCommand } from '../../dist/debugger/cli/ctx-cli-engine.js';
import { executeLegacyCtxCliCommand } from '../../dist/debugger/cli/legacy-ctx-cli.js';

const setup = () => {
  const host = new Ctx2Host();
  host.initializeUiRoot({ clientKind: 'step14b', clientVersion: '1', runtimeMode: 'test' });
  const ctx2 = host.getContext();
  const level = host.createUiLevel({ host: 'page', kind: 'list' });
  const state = level.getChild('state');
  state.addChild('mode', 'view');
  const current = level.getChild('data').addChild('current');
  current.addChild('a', 4);
  current.addChild('b', 6);
  current.addChild('undefinedValue');
  return { host, ctx2, level, current, state, context: createCtx2DebuggerContext(ctx2) };
};
const cli = (context, path, source) =>
  (context instanceof ContextTreeRuntime ? executeLegacyCtxCliCommand : executeCtxCliCommand)({
    context,
    currentPath: path,
    source,
  });

test('native CLI evaluates scalar expression on live Ctx2Node with explicit native environment', async () => {
  const { context, current } = setup();
  const result = await cli(context, current.getPath(), 'a + b');
  assert.equal(result.output, '10');
  assert.equal(result.currentPath, current.getPath());
});
test('native CLI cd and ls recognize existing undefined-valued node and actual children', async () => {
  const { context, current } = setup();
  const cd = await cli(context, current.getPath(), 'cd undefinedValue');
  assert.equal(cd.currentPath, `${current.getPath()}.undefinedValue`);
  assert.equal(
    (await cli(context, current.getPath(), 'ls')).output.includes('undefinedValue'),
    true,
  );
  const up = await cli(context, cd.currentPath, '..');
  assert.equal(up.currentPath, current.getPath());
});
test('native CLI recognizes live aliases and host-owned selectors (not legacy shorthand)', async () => {
  const { context, current, state } = setup();
  assert.equal((await cli(context, current.getPath(), 'cd #state')).currentPath, state.getPath());
  assert.equal(
    (await cli(context, current.getPath(), 'cd $enums')).currentPath,
    'ctx.runtime.enums',
  );
  const aliases = (await cli(context, current.getPath(), 'aliases')).output;
  assert.match(aliases, /#flowstep/);
  assert.match(aliases, /Nearest enclosing UI level/);
  assert.match(aliases, /\$enums\s+ctx\.runtime\.enums/);
});
test('native CLI expression can read #state and never uses implicit legacy environment', async () => {
  const { context, current } = setup();
  assert.equal((await cli(context, current.getPath(), '#state.mode')).output, 'view');
});
test('native CLI must reject removed scope before execution rather than evaluating from a foreign root', async () => {
  const { context, current } = setup();
  const path = current.getPath();
  current.delete();
  await assert.rejects(cli(context, path, '1 + 1'), /execution context not found/);
});
test('native subscription gives existing viewer mutation shape, consistent revision and origin', () => {
  const { context, current } = setup();
  const events = [];
  const off = context.subscribe((e) => events.push(e), { label: 'CtxViewer:test', path: 'ctx.ui' });
  const a = current.getChild('a');
  a.setValue(12);
  current.addChild('c', 99);
  current.getChild('b').delete();
  off();
  assert.deepEqual(
    events.map((e) => e.kind),
    ['set', 'add', 'delete'],
  );
  assert.ok(events.every((e) => e.revision > 0 && Object.isFrozen(e) && Object.isFrozen(e.paths)));
  assert.equal(context.revision, events.at(-1).revision);
  assert.equal(
    context.ctx2.subscriptionInfo().some((e) => e.label === 'CtxViewer:test'),
    false,
  );
});
test('native viewer subscription filters unrelated branches and ignores uncommitted deleting notification', () => {
  const { context, current } = setup();
  const events = [];
  const off = context.subscribe((e) => events.push(e), { path: 'ctx.ui', label: 'viewer-only' });
  context.ctx2.getNode('ctx.company').addChild('not-ui', 5);
  current.getChild('a').delete();
  off();
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'delete');
});
test('native grouped mutations preserve one revision and expose affected physical paths', () => {
  const { context, current } = setup();
  const events = [];
  const off = context.subscribe((e) => events.push(e), { path: 'ctx.ui' });
  context.ctx2.mutate('consolidated', () => {
    current.getChild('a').setValue(40);
    current.getChild('b').setValue(60);
  });
  off();
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'set-root-members');
  assert.ok(events[0].paths.includes(current.getChild('a').getPath()));
  assert.ok(events[0].paths.includes(current.getChild('b').getPath()));
});
test('native viewer projection remains incremental and reads undefined structural children', () => {
  const { context, current } = setup();
  const start = context.revision;
  assert.equal(projectCtxNode(context, current.getPath()).childCount, 3);
  assert.deepEqual(
    projectCtxChildren(context, current.getPath()).map((n) => n.key),
    ['a', 'b', 'undefinedValue'],
  );
  assert.equal(searchCtx(context, current.getPath(), 'undefinedValue', { mode: 'key' }).length, 1);
  assert.equal(
    nearestExistingCtxPath(context, `${current.getPath()}.undefinedValue`),
    `${current.getPath()}.undefinedValue`,
  );
  assert.equal(context.revision, start);
});
test('native debugger property inspection shows authoritative CTX2 subscriptions', () => {
  const { context, current } = setup();
  const off = context.subscribe(() => {}, { label: 'CtxViewer:fields', path: 'ctx.ui' });
  const rows = projectCtxNodeProperties(context, current.getPath());
  assert.ok(rows.subscribers.some((x) => x.label === 'CtxViewer:fields'));
  off();
});
test('legacy CLI expression, navigation and alias help are unchanged', async () => {
  const legacy = new ContextTreeRuntime({ company: { value: 4 }, system: {}, runtime: {} });
  const before = legacy.revision;
  const a = await cli(legacy, 'ctx.company', 'value + 2');
  assert.equal(a.output, '6');
  assert.equal((await cli(legacy, 'ctx.company', 'cd $system')).currentPath, 'ctx.system');
  assert.match((await cli(legacy, 'ctx', 'aliases')).output, /Parent of the current context/);
  assert.equal(legacy.revision, before);
});
test('native CLI does not mutate CTX2 when handling help, aliases, expressions, cd and ls', async () => {
  const { context, current } = setup();
  const rev = context.revision;
  for (const text of ['help', 'aliases', 'cd $runtime', 'ls', '#state.mode', 'a + b']) {
    await (async () => {
      try {
        await cli(context, current.getPath(), text);
      } catch {
        assert.ok(text !== 'help' && text !== 'aliases');
      }
    })();
  }
  assert.equal(context.revision, rev);
});
test('native full CLI command traverses bounded physical descendants, not raw object values', async () => {
  const { context, current } = setup();
  const out = (await cli(context, current.getPath(), 'full')).output;
  assert.match(out, /a \(number\)\s+4/);
  assert.match(out, /b \(number\)\s+6/);
  assert.match(out, /undefinedValue \(undefined\)\s+undefined/);
  assert.equal(out, (await cli(context, current.getPath(), '. full')).output);
});
test('native physical reorder reports structural invalidation without fabricating a second event source', () => {
  const { context } = setup();
  const rows = context.ctx2.getRoot().addChild('rows');
  rows.populate(
    [
      { code: 'A', x: 1 },
      { code: 'B', x: 2 },
    ],
    false,
    undefined,
    'code',
  );
  const events = [];
  const stop = context.subscribe((e) => events.push(e), { path: 'ctx.rows' });
  rows.populate(
    [
      { code: 'B', x: 2 },
      { code: 'A', x: 1 },
    ],
    false,
    undefined,
    'code',
  );
  stop();
  assert.deepEqual(
    projectCtxChildren(context, 'ctx.rows').map((x) => x.key),
    ['B', 'A'],
  );
  assert.ok(events.some((e) => e.nativeStructure === true && e.path === 'ctx.rows'));
  assert.equal(context.ctx2.subscriptionInfo().length, 0);
});
test('native CLI continues to use actual Type/Kind and physical paths after reorder', async () => {
  const { context } = setup();
  const rows = context.ctx2.getRoot().addChild('rows');
  rows.populate(
    [
      { code: 'A', x: 1 },
      { code: 'B', x: 2 },
    ],
    false,
    undefined,
    'code',
  );
  rows.populate(
    [
      { code: 'B', x: 3 },
      { code: 'A', x: 1 },
    ],
    false,
    undefined,
    'code',
  );
  const selected = await cli(context, 'ctx', 'cd ctx.rows.B');
  assert.equal(selected.currentPath, 'ctx.rows.B');
  const full = (await cli(context, selected.currentPath, 'full')).output;
  assert.match(full, /x \(number\)\s+3/);
});
test('consolidated native addition refreshes already-visible parent without whole-tree scan', () => {
  const { context, current } = setup();
  const changes = [];
  const off = context.subscribe((e) => changes.push(e), { path: 'ctx.ui' });
  context.ctx2.mutate('consolidated', () => current.addChild('batchAdded', 7));
  off();
  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'set-root-members');
  assert.ok(
    changes[0].paths.includes(current.getPath()),
    'opened parent must be in viewer refresh paths',
  );
});

test('positional viewer subscription follows named ordinal change and rebind using CTX2 authority', () => {
  const { context } = setup();
  const rows = context.ctx2.getRoot().addChild('rows');
  rows.populate(
    [
      { code: 'A', x: 1 },
      { code: 'B', x: 2 },
    ],
    false,
    undefined,
    'code',
  );
  const native = [];
  const viewer = [];
  const stopNative = context.ctx2.subscribe('ctx.rows[0]', 'change', (e) => native.push(e));
  const stopViewer = context.subscribe((e) => viewer.push(e), { path: 'ctx.rows[0]' });
  rows.getChild('A').getChild('x').setValue(3);
  rows.getChild('A').delete();
  stopNative();
  stopViewer();
  assert.equal(native.length, 2);
  // The broader Viewer sees the source change AND the committed recursive
  // child deletions. Each native committed event is forwarded exactly once.
  assert.equal(viewer.filter((e) => e.kind === 'set' && e.path === 'ctx.rows.A.x').length, 1);
  assert.equal(viewer.filter((e) => e.kind === 'delete' && e.path === 'ctx.rows.A').length, 1);
  assert.equal(new Set(viewer.map((e) => e.revision)).size, viewer.length);
  assert.ok(
    viewer.every(
      (e) =>
        e.nativeStructure ||
        e.paths.some(
          (path) =>
            path === 'ctx.rows[0]' ||
            path.startsWith('ctx.rows[0].') ||
            path.startsWith('ctx.rows[0]['),
        ),
    ),
  );
  assert.equal(context.ctx2.subscriptionInfo().length, 0);
});

test('nonrecursive native viewer watcher honors exact CTX2 binding and not descendants', () => {
  const { context } = setup();
  const rows = context.ctx2.getRoot().addChild('rows');
  rows.populate(
    [
      { code: 'A', x: 1 },
      { code: 'B', x: 2 },
    ],
    false,
    undefined,
    'code',
  );
  const changes = [];
  const off = context.subscribe((e) => changes.push(e), { path: 'ctx.rows[0]', recursive: false });
  rows.getChild('A').getChild('x').setValue(4);
  assert.equal(changes.length, 0);
  rows.getChild('A').setValue('new root value');
  assert.equal(changes.length, 1);
  rows.getChild('A').delete();
  assert.ok(changes.length >= 2, 'ordinal rebinding must be delivered');
  off();
});

test('native named additions/deletions carry structural invalidation for opened branches', () => {
  const { context } = setup();
  const rows = context.ctx2.getRoot().addChild('rows');
  rows.populate([{ code: 'A', x: 1 }], false, undefined, 'code');
  const changes = [];
  const off = context.subscribe((e) => changes.push(e), { path: 'ctx.rows' });
  rows.addChild('B', undefined, undefined, undefined);
  rows.getChild('A').delete();
  off();
  assert.ok(
    changes.some((e) => e.kind === 'add' && e.nativeStructure),
    'named add needs structural refresh',
  );
  assert.ok(
    changes.some((e) => e.kind === 'delete' && e.nativeStructure),
    'named delete needs structural refresh',
  );
});

test('native preview tolerates revoked array and throwing property reflection', () => {
  const { context } = setup();
  const revoked = Proxy.revocable([], {});
  revoked.revoke();
  const root = context.ctx2.getRoot();
  root.addChild('hostile', revoked.proxy, 'test');
  assert.doesNotThrow(() => projectCtxNode(context, 'ctx.hostile'));
  assert.doesNotThrow(() => projectCtxChildren(context, 'ctx'));
  assert.match(projectCtxNode(context, 'ctx.hostile').preview, /Unavailable|unavailable/);
});

test('native CLI limits full, ls and expression text even for giant scalar values', async () => {
  const { context, current } = setup();
  current.addChild('giant', 'x'.repeat(250000));
  assert.ok((await cli(context, `${current.getPath()}.giant`, 'full')).output.length <= 16384);
  assert.ok((await cli(context, current.getPath(), 'ls')).output.length <= 16384);
  assert.ok((await cli(context, current.getPath(), 'giant')).output.length <= 16384);
  assert.match((await cli(context, `${current.getPath()}.giant`, 'full')).output, /truncated|…/);
});

test('reentrant native events can arrive newest first; authoritative revision stays current', () => {
  const { context, current } = setup();
  const a = current.getChild('a'),
    b = current.getChild('b');
  const offA = context.ctx2.subscribe(a, 'change', () => b.setValue(61));
  const events = [];
  const off = context.subscribe((e) => events.push(e), { path: current.getPath() });
  a.setValue(41);
  off();
  offA();
  assert.equal(events.length, 2);
  assert.ok(
    events[0].revision > events[1].revision,
    'reentrant delivery must be tested, not assumed ordered',
  );
  assert.equal(context.revision, events[0].revision);
});

test('native indexed facade subscription keeps one delivery per source revision after reorder', () => {
  const { context } = setup();
  const rows = context.ctx2.getRoot().addChild('rows');
  rows.populate(
    [
      { code: 'A', x: 1 },
      { code: 'B', x: 2 },
    ],
    false,
    undefined,
    'code',
  );
  const events = [];
  const stop = context.subscribe((e) => events.push(e), { path: 'ctx.rows[0]' });
  rows.populate(
    [
      { code: 'B', x: 2 },
      { code: 'A', x: 1 },
    ],
    false,
    undefined,
    'code',
  );
  rows.getChild('B').getChild('x').setValue(7);
  stop();
  assert.ok(events.length >= 2);
  assert.equal(events.filter((e) => e.path === 'ctx.rows.B.x').length, 1);
  assert.equal(new Set(events.map((e) => e.revision)).size, events.length);
  assert.equal(context.ctx2.subscriptionInfo().length, 0);
});

test('native CLI serializes only a bounded number of nested object members', async () => {
  const { context, current } = setup();
  const huge = Object.fromEntries(
    Array.from({ length: 800 }, (_, n) => ['field' + n, 'v'.repeat(100)]),
  );
  current.addChild('opaque', huge);
  const output = (await cli(context, `${current.getPath()}.opaque`, 'full')).output;
  assert.ok(output.length <= 16384);
  assert.match(output, /truncated|Unavailable/i);
});

test('native layout projection remains read-only when renderer metadata getter throws', () => {
  const { context, level } = setup();
  const layout = level.getChild('layout');
  const hostile = new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key === 'symbol') throw new Error('blocked metadata');
        return undefined;
      },
    },
  );
  const node = layout.addChild('hostile', hostile);
  const before = context.revision;
  assert.doesNotThrow(() => projectCtxNode(context, node.getPath()));
  assert.equal(context.revision, before);
});

test('native copy/display formatting never crashes on revoked opaque values', () => {
  const value = Proxy.revocable([], {});
  value.revoke();
  assert.doesNotThrow(() => formatCtxValue(value.proxy));
  assert.match(formatCtxValue(value.proxy), /Unavailable/);
});

test('native facade does not reinterpret an invalid empty path as global subscription', () => {
  const { context } = setup();
  assert.throws(
    () => context.subscribe(() => {}, { path: '' }),
    /Subscription path must be absolute/,
  );
});

test('native indexed subtree keeps parent and descendant paths in one logical viewer branch across rebinding', () => {
  const { ctx2, context } = setup();
  const rows = ctx2.getRoot().addChild('rows');
  rows.populate(
    [
      { Id: 'A', code: 'A', nested: { score: 12 } },
      { Id: 'B', code: 'B', nested: { score: 24 } },
    ],
    false,
    undefined,
    'Id',
  );
  const a = rows.getChild('A');
  const b = rows.getChild('B');
  const logical = 'ctx.rows[0]';
  const belongsTo = (path, ancestor) =>
    path === ancestor || path.startsWith(ancestor + '.') || path.startsWith(ancestor + '[');
  const projectedRoot = projectCtxNode(context, logical);
  assert.equal(projectedRoot.path, logical);
  const direct = projectCtxChildren(context, logical);
  assert.deepEqual(
    direct.map((item) => item.path),
    [logical + '.Id', logical + '.code', logical + '.nested'],
  );
  assert.ok(
    direct.every((item) => belongsTo(item.path, logical)),
    'both tree renderers must be able to collapse the indexed root',
  );
  assert.equal(
    ctx2.getNode(direct[1].path),
    a.getChild('code'),
    'viewer alias must resolve to original physical node',
  );
  const nested = projectCtxChildren(context, logical + '.nested');
  assert.deepEqual(
    nested.map((item) => item.path),
    [logical + '.nested.score'],
  );
  assert.equal(ctx2.getNode(nested[0].path), a.getChild('nested').getChild('score'));
  assert.ok(nested.every((item) => belongsTo(item.path, logical)));
  a.delete();
  assert.equal(projectCtxNode(context, logical).key, 'B');
  const rebound = projectCtxChildren(context, logical);
  assert.deepEqual(
    rebound.map((item) => item.path),
    [logical + '.Id', logical + '.code', logical + '.nested'],
  );
  assert.equal(ctx2.getNode(rebound[1].path), b.getChild('code'), 'same position now targets B');
  assert.equal(
    ctx2.getNode(projectCtxChildren(context, logical + '.nested')[0].path),
    b.getChild('nested').getChild('score'),
  );
  // A native physical root must retain physical naming; no legacy path rewrite.
  assert.deepEqual(
    projectCtxChildren(context, 'ctx.rows.B').map((item) => item.path),
    ['ctx.rows.B.Id', 'ctx.rows.B.code', 'ctx.rows.B.nested'],
  );
});

test('native positional subscriber is direct for its current physical occupant, not dependent', () => {
  const { ctx2, context } = setup();
  const rows = ctx2.getRoot().addChild('rows');
  rows.populate(
    [
      { Id: 'A', x: 1 },
      { Id: 'B', x: 2 },
    ],
    false,
    undefined,
    'Id',
  );
  const a = rows.getChild('A');
  const b = rows.getChild('B');
  const stop = context.subscribe(() => {}, { path: 'ctx.rows[0]', label: 'indexed-direct' });
  const ancestor = context.subscribe(() => {}, { path: 'ctx.rows', label: 'ancestor' });
  const global = context.subscribe(() => {}, { label: 'global' });
  const inspect = () => projectCtxNodeProperties(context, 'ctx.rows[0]').subscriberRegistrations;
  assert.ok(inspect().some((item) => item.label === 'indexed-direct' && item.match === 'direct'));
  assert.ok(inspect().some((item) => item.label === 'ancestor' && item.match === 'dependent'));
  assert.ok(inspect().some((item) => item.label === 'global' && item.match === 'global'));
  a.delete();
  assert.equal(ctx2.getNode('ctx.rows[0]'), b);
  assert.ok(
    inspect().some((item) => item.label === 'indexed-direct' && item.match === 'direct'),
    'direct classification must follow the current ordinal binding',
  );
  stop();
  ancestor();
  global();
  assert.deepEqual(ctx2.subscriptionInfo(), []);
});

test('native indexed subtree preserves quoted member syntax and visitor paths for both renderers', () => {
  const { ctx2, context } = setup();
  const rows = ctx2.getRoot().addChild('rows');
  rows.populate(
    [
      { Id: '0', 'a.b': { 'quoted[child]': 7 } },
      { Id: '1', 'a.b': { 'quoted[child]': 8 } },
    ],
    false,
    undefined,
    'Id',
  );
  const root = 'ctx.rows[0]';
  const childPath = root + '["a.b"]';
  const grandchildPath = childPath + '["quoted[child]"]';
  const visited = [];
  visitCtxTree(context, root, (node, depth) => {
    visited.push([node.path, depth]);
  });
  assert.deepEqual(visited, [
    [root, 0],
    [root + '.Id', 1],
    [childPath, 1],
    [grandchildPath, 2],
  ]);
  assert.equal(ctx2.getNode(grandchildPath)?.getValue(), 7);
  assert.equal(projectCtxNode(context, root)?.path, root);
  assert.equal(ctx2.getNode('ctx.rows["0"]["a.b"]["quoted[child]"]'), ctx2.getNode(grandchildPath));
  rows.getChild('0').delete();
  assert.equal(ctx2.getNode(grandchildPath)?.getValue(), 8);
  const rebinding = [];
  visitCtxTree(context, root, (node) => {
    rebinding.push(node.path);
  });
  assert.deepEqual(
    rebinding,
    visited.map((entry) => entry[0]),
  );
});

test('indexed viewer watches project ordinary value changes to logical descendants without false structural redraw', () => {
  const { ctx2, context } = setup();
  const rows = ctx2.getRoot().addChild('rows');
  rows.populate(
    [
      { Id: 'A', x: 1, nested: { y: 2 } },
      { Id: 'B', x: 4 },
    ],
    false,
    undefined,
    'Id',
  );
  const a = rows.getChild('A');
  const events = [];
  const stop = context.subscribe((event) => events.push(event), { path: 'ctx.rows[0]' });
  a.getChild('x').setValue(11);
  assert.ok(
    events.some(
      (event) =>
        event.kind === 'set' && event.paths.includes('ctx.rows[0].x') && !event.nativeStructure,
    ),
    'ordinary change must update the visible indexed child, not redraw all opened branches',
  );
  events.length = 0;
  a.getChild('nested').getChild('y').setValue(23);
  assert.ok(
    events.some(
      (event) =>
        event.kind === 'set' &&
        event.paths.includes('ctx.rows[0].nested.y') &&
        !event.nativeStructure,
    ),
  );
  events.length = 0;
  a.setValue('own scalar');
  assert.ok(
    events.some(
      (event) =>
        event.kind === 'set' && event.paths.includes('ctx.rows[0]') && !event.nativeStructure,
    ),
  );
  events.length = 0;
  a.delete();
  assert.ok(
    events.some((event) => event.nativeStructure),
    'a true named-position rebind must still invalidate opened branches',
  );
  assert.equal(ctx2.getNode('ctx.rows[0]').getChild('x').getValue(), 4);
  stop();
  assert.deepEqual(ctx2.subscriptionInfo(), []);
});

test('native UI control badges use canonical invocation entity identity', () => {
  const { host, ctx2, level, context } = setup();
  const invocation = level
    .getChild('control')
    .addChild('invocation', undefined, null, 'ui-invocation');
  invocation.addChild('entityName', 'sysUsers');
  const entry = host.createUiLevel({ host: 'page', kind: 'entry' }, level);
  entry
    .getChild('control')
    .addChild('invocation', undefined, null, 'ui-invocation')
    .addChild('entityName', 'sysUsers');
  const data = entry.getChild('data');
  const record = data.addChild('record');
  record.addChild('control').populate({ host: 'page', kind: 'entry', entityKey: 'untrusted' });
  const revision = ctx2.getRevision();
  assert.equal(projectCtxNode(context, level.getPath()).badge, 'PAGE · LIST · sys-users');
  assert.equal(projectCtxNode(context, entry.getPath()).badge, 'PAGE · ENTRY · sys-users');
  assert.equal(projectCtxNode(context, record.getPath()).badge, undefined);
  assert.equal(ctx2.getRevision(), revision);
});

test('native Flow and Step badges follow live status even when control is collapsed', () => {
  const { host, context, current } = setup();
  assert.equal(projectCtxNode(context, 'ctx.flow').badge, undefined);
  const flow = host.createFlow('auth.resetPassword', 'instance');
  const step = host.createFlowStep('validate');
  const path = step.getPath();
  const status = step.getChild('control').getChild('status');
  assert.equal(
    projectCtxNode(context, flow.getPath()).badge,
    'FLOW · AUTH.RESETPASSWORD · RUNNING',
  );
  assert.equal(projectCtxNode(context, path).badge, 'STEP · VALIDATE · PENDING');
  const events = [];
  const stop = context.subscribe((event) => events.push(event));
  try {
    status.setValue('running');
    assert.ok(events.at(-1).paths.includes(path));
    assert.equal(projectCtxNode(context, path).badge, 'STEP · VALIDATE · RUNNING');
    current.getChild('a').setValue(12);
    assert.deepEqual(events.at(-1).paths, [current.getChild('a').getPath()]);
    status.delete();
    assert.equal(events.at(-1).nativeStructure, true);
    assert.ok(!events.at(-1).paths.includes(path), 'surviving Step must not be deleted');
    assert.equal(projectCtxNode(context, path).badge, 'STEP · VALIDATE');
  } finally {
    stop();
    host.closeFlow();
  }
  assert.equal(projectCtxNode(context, 'ctx.flow').badge, undefined);
});
