/** Permanent host-level complete-publication and lifecycle contracts. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2Host } from '../dist/context2/ctx2-host.js';
const options = { clientKind: 'ctx2-test', clientVersion: '1', runtimeMode: 'test' };
const control = { host: 'page', kind: 'list' };
const popup = { host: 'popup', kind: 'entry' };
const exact = { includeDescendants: false };
const names = (node) => node.getChildren().map((n) => n.getName());
const message = (fn) => {
  try {
    fn();
    return null;
  } catch (e) {
    return e.message;
  }
};
function fixture() {
  const host = new Ctx2Host();
  host.initializeUiRoot(options);
  return { host, ctx: host.getContext() };
}
function ready(level) {
  return (
    !!level &&
    ['control', 'state', 'layout', 'data'].every((k) => !!level.getChild(k)) &&
    level.getNode('#') === level
  );
}

for (const kind of ['Ui', 'Api'])
  test(`standalone ${kind} root is published complete and only once`, () => {
    const host = new Ctx2Host(),
      ctx = host.getContext(),
      seen = [];
    ctx.subscribe((e) =>
      seen.push({
        action: e.action,
        names: names(host.getRoot()),
        runtime: !!ctx.getNode('ctx.runtime.user'),
        api: !!ctx.getNode('ctx.api'),
        flow: !!ctx.getNode('ctx.flow'),
        paths: e.paths,
      }),
    );
    assert.equal(host[`initialize${kind}Root`](options), host.getRoot());
    assert.equal(seen.length, 1);
    assert.equal(seen[0].action, 'batch');
    assert.deepEqual(
      seen[0].names,
      kind === 'Ui' ? ['system', 'company', 'runtime', 'flow'] : ['system', 'company', 'api'],
    );
    assert.equal(seen[0].runtime, kind === 'Ui');
    assert.equal(seen[0].flow, kind === 'Ui');
    assert.equal(seen[0].api, kind === 'Api');
    assert.ok(seen[0].paths.includes('ctx.system.client.kind'));
  });

test('root reservation rejects competing initialization, UI and Flow creation during publication', () => {
  const host = new Ctx2Host(),
    ctx = host.getContext(),
    seen = [];
  const stop = ctx.subscribe(
    'ctx.runtime',
    'add',
    (e) =>
      seen.push([
        e.action,
        message(() => host.initializeApiRoot(options)),
        message(() => host.createUiLevel(control)),
        message(() => host.createFlow('f', '1')),
        host.closeFlow(),
      ]),
    exact,
  );
  host.initializeUiRoot(options);
  stop();
  assert.deepEqual(seen, [
    [
      'batch',
      'CTX2 host construction in progress',
      'CTX2 host construction in progress',
      'CTX2 host construction in progress',
      false,
    ],
  ]);
  assert.equal(ctx.getNode('ctx.ui'), null);
  assert.equal(ctx.getNode('ctx.flow').getValue(), null);
  assert.ok(ready(host.createUiLevel(control)));
  assert.ok(host.createFlow('f', '1'));
});

test('UI level add observer sees complete level; competing close/create cannot detach the return', () => {
  const { host, ctx } = fixture(),
    seen = [];
  const stop = ctx.subscribe(
    'ctx.ui.level',
    'add',
    (e) => {
      const page = ctx.getNode('ctx.ui.level');
      seen.push([
        e.action,
        ready(page),
        host.closeUiLevel(page),
        message(() => host.createUiLevel(popup, page)),
      ]);
    },
    exact,
  );
  const page = host.createUiLevel(control);
  stop();
  assert.deepEqual(seen, [['batch', true, false, 'CTX2 host construction in progress']]);
  assert.strictEqual(ctx.getNode('ctx.ui.level'), page);
  assert.ok(ready(page));
  assert.equal(page.getChild('level'), null);
  assert.ok(ready(host.createUiLevel(popup, page)));
});

test('nested construction protects ancestor and child, allows independent Flow and data updates', () => {
  const { host, ctx } = fixture(),
    page = host.createUiLevel(control),
    field = page.getChild('data').addChild('value', 0),
    seen = [];
  const stop = ctx.subscribe(
    'ctx.ui.level.level',
    'add',
    () => {
      const child = page.getChild('level');
      const closes = [host.closeUiLevel(page), host.closeUiLevel(child)];
      // These are explicitly unrelated host/data operations, not consequences of any one batch member.
      ctx.withoutCausalContext(() => {
        field.setValue(1);
        const flow = host.createFlow('f', '1');
        seen.push([ready(child), closes, flow.getNode('control.name').getValue()]);
      });
    },
    exact,
  );
  const child = host.createUiLevel(popup, page);
  stop();
  assert.deepEqual(seen, [[true, [false, false], 'f']]);
  assert.strictEqual(page.getChild('level'), child);
  assert.equal(field.getValue(), 1);
  assert.equal(host.closeFlow(), true);
  assert.equal(host.closeUiLevel(child), true);
  assert.equal(host.closeUiLevel(page), true);
});

test('explicit individual scope rejects all host constructors before any mutation', () => {
  const host = new Ctx2Host(),
    ctx = host.getContext(),
    seen = [];
  ctx.subscribe((e) => seen.push(e));
  ctx.mutate('individual', () => {
    assert.throws(() => host.initializeUiRoot(options), /Conflicting CTX2/);
    assert.throws(() => host.initializeApiRoot(options), /Conflicting CTX2/);
  });
  assert.deepEqual(names(host.getRoot()), []);
  assert.deepEqual(seen, []);
  host.initializeUiRoot(options);
  seen.length = 0;
  ctx.mutate('individual', () =>
    assert.throws(() => host.createUiLevel(control), /Conflicting CTX2/),
  );
  assert.equal(ctx.getNode('ctx.ui'), null);
  assert.deepEqual(seen, []);
  assert.ok(ready(host.createUiLevel(control)));
});

test('invalid parent and control do not create lazy UI branch', () => {
  const { host, ctx } = fixture(),
    foreign = fixture().host.createUiLevel(control),
    seen = [];
  ctx.subscribe((e) => seen.push(e));
  assert.throws(() => host.createUiLevel(popup, foreign), /active UI chain/);
  assert.throws(() => host.createUiLevel({ ...control, instanceId: 42 }), /Invalid UI/);
  assert.equal(ctx.getNode('ctx.ui'), null);
  assert.deepEqual(seen, []);
});

test('factory option getter cannot reenter initialization before construction', () => {
  const host = new Ctx2Host(),
    seen = [];
  const opts = {
    ...options,
    get company() {
      seen.push(message(() => host.initializeApiRoot(options)));
      return undefined;
    },
  };
  host.initializeUiRoot(opts);
  assert.ok(seen.length);
  assert.ok(seen.every((m) => m === 'CTX2 host construction in progress'));
  assert.ok(host.getContext().getNode('ctx.runtime'));
});

test('failed root construction rolls back owned branches, blocks callbacks and permits retry', () => {
  const host = new Ctx2Host(),
    ctx = host.getContext(),
    root = host.getRoot(),
    seen = [];
  root.setValue('preserved');
  const original = root.addChild;
  root.addChild = function (key, ...args) {
    if (key === 'flow') throw Error('injected root failure');
    return original.call(this, key, ...args);
  };
  const stop = ctx.subscribe(
    'ctx.runtime',
    'deleted',
    () =>
      seen.push([
        message(() => host.initializeUiRoot(options)),
        message(() => host.createUiLevel(control)),
        message(() => host.createFlow('intruder', '1')),
      ]),
    exact,
  );
  try {
    assert.throws(() => host.initializeUiRoot(options), /injected root failure/);
  } finally {
    delete root.addChild;
    stop();
  }
  assert.deepEqual(seen, [Array(3).fill('CTX2 host construction in progress')]);
  assert.deepEqual(names(root), []);
  assert.equal(root.getValue(), 'preserved');
  assert.strictEqual(host.initializeUiRoot(options), root);
});

for (const existingUi of [false, true])
  test(`failed level construction rolls back owned nodes (${existingUi ? 'existing UI' : 'lazy UI'})`, () => {
    const { host, ctx } = fixture();
    let ui = null;
    if (existingUi) {
      const page = host.createUiLevel(control);
      host.closeUiLevel(page);
      ui = ctx.getNode('ctx.ui');
    }
    const proto = Object.getPrototypeOf(host.getRoot()),
      original = proto.addChild,
      seen = [];
    proto.addChild = function (key, ...args) {
      if (this.getKind() === 'ui-level' && key === 'data') throw Error('injected level failure');
      return original.call(this, key, ...args);
    };
    const stop = ctx.subscribe(
      'ctx.ui.level',
      'deleted',
      () => seen.push(message(() => host.createUiLevel(control))),
      exact,
    );
    try {
      assert.throws(() => host.createUiLevel(control), /injected level failure/);
    } finally {
      proto.addChild = original;
      stop();
    }
    assert.deepEqual(seen, ['CTX2 host construction in progress']);
    assert.equal(ctx.getNode('ctx.ui'), ui);
    assert.equal(ctx.getNode('ctx.ui.level'), null);
    assert.ok(ready(host.createUiLevel(control)));
  });

test('nested construction rollback preserves original parent and unrelated data', () => {
  const { host, ctx } = fixture(),
    page = host.createUiLevel(control),
    value = page.getChild('data').addChild('value', 9),
    proto = Object.getPrototypeOf(page),
    original = proto.addChild;
  proto.addChild = function (key, ...args) {
    if (this.getKind() === 'ui-level' && key === 'layout') throw Error('injected nested failure');
    return original.call(this, key, ...args);
  };
  try {
    assert.throws(() => host.createUiLevel(popup, page), /injected nested failure/);
  } finally {
    proto.addChild = original;
  }
  assert.strictEqual(ctx.getNode('ctx.ui.level'), page);
  assert.strictEqual(page.getChild('level'), null);
  assert.equal(value.getValue(), 9);
  assert.ok(ready(host.createUiLevel(popup, page)));
});

test('caller-owned consolidated publication permits owner preparation and later lifecycle', () => {
  const host = new Ctx2Host(),
    ctx = host.getContext(),
    seen = [];
  let page;
  const stop = ctx.subscribe(
    'ctx.ui.level',
    'add',
    (e) => {
      seen.push([
        e.action,
        ready(page),
        page.getNode('.data.current.Name')?.getValue(),
        ctx.withoutCausalContext(() => host.closeUiLevel(page)),
      ]);
    },
    exact,
  );
  ctx.mutate('consolidated', () => {
    host.initializeUiRoot(options);
    page = host.createUiLevel(control);
    page.getChild('data').populate({ current: { Name: 'initial' } });
    assert.deepEqual(seen, []);
  });
  stop();
  assert.deepEqual(seen, [['batch', true, 'initial', true]]);
  assert.equal(ctx.getNode('ctx.ui.level'), null);
});

test('exact completed child deletion can close parent; stale handles cannot close replacement', () => {
  const { host, ctx } = fixture(),
    page = host.createUiLevel(control),
    child = host.createUiLevel(popup, page),
    seen = [];
  const stop = ctx.subscribe(
    'ctx.ui.level.level',
    'deleted',
    () => {
      seen.push([page.getChild('level'), host.closeUiLevel(page)]);
    },
    exact,
  );
  assert.equal(host.closeUiLevel(child), true);
  stop();
  assert.deepEqual(seen, [[null, true]]);
  const replacement = host.createUiLevel(control);
  assert.equal(host.closeUiLevel(page), false);
  assert.equal(ctx.getNode('ctx.ui.level'), replacement);
});
