import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiSurfaceRuntime } from '../../dist/runtime/surface/ctx2-surface-runtime.js';
import { Ctx2UiEmbeddedRuntime } from '../../dist/runtime/surface/ctx2-embedded-runtime.js';
import {
  Ctx2UiReactivityRuntime,
  observeCtx2PopupExpressionErrors,
} from '../../dist/runtime/ctx2-reactivity.js';
import { UiEmbeddedComponentRegistry } from '../../dist/runtime/component.js';
import { createUiSemanticLayoutNode } from '../../dist/runtime/layout/node.js';
import { popupReactiveExpressions } from '../../dist/popups/popup-reactivity.js';

const rootOptions = { clientKind: 'ctx2-ui-test', clientVersion: '1.0', runtimeMode: 'test' };
let nextId = 0;
function setup(prepare = () => {}) {
  const owner = new Ctx2UiRoot(rootOptions);
  const surface = new Ctx2UiSurfaceRuntime(
    owner,
    { host: 'popup', kind: 'generic', instanceId: `s${++nextId}` },
    (nodes) => {
      nodes.control.addChild('invocation', undefined, null, 'ui-invocation');
      nodes.control.addChild('result', undefined, null, 'ui-result');
      const errors = nodes.state.addChild('expressionErrors', {});
      const active = nodes.data.addChild('active', false);
      const value = nodes.data.addChild('value', 0);
      for (const group of [
        'rules',
        'visibleTabs',
        'requiredTabs',
        'enabledTabs',
        'actions',
        'visibleActions',
      ])
        nodes.state.addChild(group, undefined, null, 'ui-state-group');
      prepare({ ...nodes, errors, active, value, owner });
    },
  );
  return {
    owner,
    surface,
    ctx: owner.context,
    nodes: surface.nodes,
    errors: surface.nodes.state.getChild('expressionErrors'),
    close() {
      surface.dispose();
      owner.dispose();
    },
  };
}

const expression = (s, k, path, e) => ({
  key: k,
  outputPath: `${s.levelPath}.state.${path}`,
  expression: e,
});

test('15C bootstrap and exact native dependency reevaluation, scoped to physical owner', () => {
  const t = setup(({ state }) => state.getChild('rules').addChild('allow', false));
  const expressions = [expression(t.surface, 'allow', 'rules.allow', '#data.active === true')];
  const count = [];
  const stop = t.ctx.subscribe((e) => {
    if (e.paths.includes(expressions[0].outputPath)) count.push(e);
  });
  const r = new Ctx2UiReactivityRuntime(t.ctx, t.nodes.level, expressions, t.errors);
  assert.equal(t.ctx.getNode(expressions[0].outputPath).getValue(), false);
  t.nodes.data.getChild('active').setValue(true);
  assert.equal(t.ctx.getNode(expressions[0].outputPath).getValue(), true);
  assert.equal(count.length, 1);
  t.nodes.data.getChild('value').setValue(1);
  assert.equal(count.length, 1);
  r.dispose();
  t.nodes.data.getChild('active').setValue(false);
  assert.equal(t.ctx.getNode(expressions[0].outputPath).getValue(), true);
  stop();
  t.close();
});

test('15C real popups reuse existing declaration policy for tabs/rules/actions', () => {
  const definition = {
    id: 'test.popup',
    showLanguageSelection: false,
    allowFontScale: false,
    allowDebugger: false,
    fields: [],
    rules: [{ id: 'allow', expression: '#data.active === true' }],
    view: {
      id: 'main',
      title: { title: 'Test', subtitle: '', icon: '' },
      content: [],
      actions: [{ id: 'save', label: 'Save', enabledWhen: '#data.active === true' }],
      visibleWhen: '#data.active === true',
      requiredWhen: '#data.active === true',
    },
  };
  const t = setup(({ state }) => {
    state.getChild('rules').addChild('allow', false);
    state.getChild('visibleTabs').addChild('main', false);
    state.getChild('requiredTabs').addChild('main', false);
    state.getChild('enabledTabs').addChild('main', false);
    state.getChild('actions').addChild('save', false);
    state.getChild('visibleActions').addChild('save', false);
  });
  const expected = popupReactiveExpressions(definition, t.surface.levelPath);
  assert.equal(expected.length, 6);
  const r = new Ctx2UiReactivityRuntime(t.ctx, t.nodes.level, expected, t.errors);
  assert.equal(t.ctx.getNode(`${t.surface.levelPath}.state.requiredTabs.main`).getValue(), false);
  t.nodes.data.getChild('active').setValue(true);
  for (const key of [
    'rules.allow',
    'visibleTabs.main',
    'requiredTabs.main',
    'enabledTabs.main',
    'actions.save',
    'visibleActions.save',
  ])
    assert.equal(t.ctx.getNode(`${t.surface.levelPath}.state.${key}`).getValue(), true, key);
  r.dispose();
  t.close();
});

test('15C missing dependencies rebind on addition and output stays physical', () => {
  const t = setup(({ state }) => state.getChild('rules').addChild('optional', false));
  const r = new Ctx2UiReactivityRuntime(
    t.ctx,
    t.nodes.level,
    [expression(t.surface, 'optional', 'rules.optional', '#data.later === true')],
    t.errors,
  );
  assert.equal(t.nodes.state.getNode('.rules.optional').getValue(), false);
  t.nodes.data.addChild('later', true);
  assert.equal(t.nodes.state.getNode('.rules.optional').getValue(), true);
  t.nodes.data.getChild('later').delete();
  assert.equal(t.nodes.state.getNode('.rules.optional').getValue(), false);
  r.dispose();
  t.close();
});

test('15C evaluation errors stay fail-closed and warn via initial + exact changes', () => {
  const t = setup(({ state }) => state.getChild('rules').addChild('bad', true));
  const notices = [];
  const stop = observeCtx2PopupExpressionErrors(t.ctx, t.nodes.level, (w) => notices.push(w));
  const r = new Ctx2UiReactivityRuntime(
    t.ctx,
    t.nodes.level,
    [expression(t.surface, 'bad', 'rules.bad', 'notValid(')],
    t.errors,
  );
  assert.equal(t.nodes.state.getNode('.rules.bad').getValue(), false);
  assert.ok(notices.some((n) => n.key === 'bad' && n.levelPath === t.surface.levelPath));
  const initial = notices.length;
  stop();
  t.errors.setValue({ bad: 'new failure' });
  assert.equal(notices.length, initial);
  r.dispose();
  t.close();
});

test('15C disposing native surface retires dependency watchers and rejects stale writes', () => {
  const t = setup(({ state }) => state.getChild('rules').addChild('allow', false));
  const r = new Ctx2UiReactivityRuntime(
    t.ctx,
    t.nodes.level,
    [expression(t.surface, 'allow', 'rules.allow', '#data.active')],
    t.errors,
  );
  const old = t.nodes.state.getNode('.rules.allow');
  t.surface.dispose();
  assert.equal(r.isDisposed, true);
  assert.throws(() => old.setValue(true), /deleted|tree|attached/i);
  r.dispose();
  t.owner.dispose();
});

test('15C mounts actual embedded component via native typed layout and parent-first lifecycle', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  const phases = [];
  registry.register('demo', {
    dataPath: 'data.value',
    create: (def) => ({
      bindContext(binding) {
        this.binding = binding;
        phases.push('bind:' + def.id);
      },
      populateLayout(node, writer) {
        writer.add(node, 'label', 'text', 'demo-label');
        phases.push('populate:' + def.id);
      },
      onAttached() {
        phases.push('attached:' + def.id);
        assert.equal(this.binding.readData(), 0);
      },
      onDataChanged(paths) {
        phases.push('changed:' + paths.length);
      },
      dispose() {
        phases.push('dispose:' + def.id);
      },
    }),
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', `#${id}`),
  });
  t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'demo', id: 'main' }));
  embedded.attach(t.surface);
  assert.equal(t.ctx.getNode(t.surface.levelPath + '.layout.label').getKind(), 'ui-layout-node');
  assert.equal(t.ctx.getNode(t.surface.levelPath + '.layout.label').getValue().kind, 'text');
  assert.deepEqual(phases.slice(0, 3), ['bind:main', 'populate:main', 'attached:main']);
  t.nodes.data.getChild('value').setValue(2);
  assert.ok(phases.some((x) => x.startsWith('changed:')));
  embedded.dispose();
  assert.equal(phases.at(-1), 'dispose:main');
  t.close();
});

test('15C declaration-order independent calculations use native causality and avoid origin return', () => {
  const t = setup(({ state, data }) => {
    state.getChild('rules').addChild('second', false);
    state.getChild('rules').addChild('first', false);
    data.addChild('firstInput', true);
  });
  const events = [];
  const stop = t.ctx.subscribe((event) => {
    if (event.action === 'set') events.push(event);
  });
  const r = new Ctx2UiReactivityRuntime(
    t.ctx,
    t.nodes.level,
    [
      expression(t.surface, 'second', 'rules.second', '#state.rules.first === true'),
      expression(t.surface, 'first', 'rules.first', '#data.firstInput === true'),
    ],
    t.errors,
  );
  assert.equal(t.nodes.state.getNode('.rules.first').getValue(), true);
  assert.equal(t.nodes.state.getNode('.rules.second').getValue(), true);
  const input = t.nodes.data.getChild('firstInput');
  input.setValue(false);
  assert.equal(t.nodes.state.getNode('.rules.second').getValue(), false);
  const outputEvents = events.filter(
    (e) => e.path.endsWith('.rules.first') || e.path.endsWith('.rules.second'),
  );
  assert.ok(outputEvents.length >= 2);
  const recent = outputEvents.at(-1);
  assert.equal(recent.originPath, input.getPath());
  stop();
  r.dispose();
  t.close();
});

test('15C warning reads individual physical error children as well as an aggregate leaf', () => {
  const t = setup();
  const records = [];
  t.errors.addChild('access', 'denied');
  const stop = observeCtx2PopupExpressionErrors(t.ctx, t.nodes.level, (e) => records.push(e));
  assert.equal(records.at(-1).key, 'access');
  t.errors.getChild('access').setValue('updated');
  assert.equal(records.at(-1).message, 'updated');
  stop();
  t.close();
});

test('15C supports nested embedded component services, semantic actions, and child-first cleanup', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  const release = [],
    attached = [],
    events = [];
  const token = Symbol('test-service');
  registry.register('parent', {
    dataPath: 'data.value',
    create: () => ({
      bindContext(binding) {
        this.binding = binding;
      },
      provideServices() {
        return new Map([[token, 'parent-value']]);
      },
      populateLayout(node, writer) {
        writer.mount(node, { kind: 'child', id: 'nested' }, []);
      },
      onAttached() {
        attached.push('parent');
      },
      handleEvent() {
        events.push('parent');
        return { handled: true };
      },
      dispose() {
        release.push('parent');
      },
    }),
  });
  registry.register('child', {
    dataPath: 'data.value',
    create: () => ({
      bindContext(binding) {
        assert.equal(binding.services.resolve({ id: token, label: 'test' }), 'parent-value');
      },
      populateLayout(node, writer) {
        writer.add(node, 'text', 'text', 'nested-label');
      },
      onAttached() {
        attached.push('child');
      },
      handleEvent() {
        events.push('child');
        return { consume: true, handled: true, effects: [{ type: 'child-action' }] };
      },
      dispose() {
        release.push('child');
      },
    }),
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', `#${id}`),
  });
  t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'parent', id: 'main' }));
  embedded.attach(t.surface);
  assert.deepEqual(attached, ['parent', 'child']);
  const path = t.surface.levelPath + '.layout.nested.text';
  assert.ok(t.ctx.getNode(path));
  const result = embedded.dispatchEvent(path, { type: 'action', action: 'go' });
  assert.deepEqual(events, ['child']);
  assert.deepEqual(result.effects, [{ type: 'child-action' }]);
  embedded.dispose();
  assert.deepEqual(release, ['child', 'parent']);
  t.close();
});

test('15C post-mount semantic writer inserts physical layout child and does not mirror raw data', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  let writer;
  let facade;
  registry.register('dynamic', {
    dataPath: 'data.value',
    create: () => ({
      bindContext(binding) {
        this.binding = binding;
      },
      populateLayout(node, w) {
        writer = w;
        facade = node;
      },
      onDataChanged() {
        if (!t.ctx.getNode(t.surface.levelPath + '.layout.updated'))
          writer.add(facade, 'updated', 'text', 'upd');
      },
    }),
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
  });
  t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'dynamic', id: 'main' }));
  embedded.attach(t.surface);
  t.nodes.data.getChild('value').setValue(1);
  const physical = t.ctx.getNode(t.surface.levelPath + '.layout.updated');
  assert.equal(physical.getValue().kind, 'text');
  assert.equal(physical.getKind(), 'ui-layout-node');
  assert.equal(t.nodes.data.getValue(), undefined, 'data namespace has no raw-object mirror');
  embedded.dispose();
  t.close();
});

test('15C invalid embedded resource and owner cleanup do not alter unrelated surface', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  registry.register('resource', {
    dataPath: 'data.value',
    resource: { name: 'providers', initialValue: ['a'], initialStatus: 'idle' },
    create: () => ({ bindContext() {}, populateLayout() {}, dispose() {} }),
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
  });
  t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'resource', id: 'r' }));
  const status = t.ctx.getNode(t.surface.levelPath + '.state.providers');
  const value = t.ctx.getNode(t.surface.levelPath + '.data.resources.runtime.providers');
  assert.equal(status.getChild('status').getValue(), 'idle');
  assert.deepEqual(value.getValue(), ['a']);
  embedded.attach(t.surface);
  const live = t.nodes.data.getChild('active');
  t.surface.dispose();
  assert.equal(embedded.isDisposed, true);
  assert.throws(() => live.setValue(true), /deleted|tree|attached/i);
  t.owner.dispose();
});

test('15C malicious and foreign expression outputs are rejected without installation', () => {
  const t = setup(({ state }) => state.getChild('rules').addChild('allow', false));
  assert.throws(
    () =>
      new Ctx2UiReactivityRuntime(
        t.ctx,
        t.nodes.level,
        [{ key: 'bad', outputPath: 'ctx.runtime.user', expression: 'true' }],
        t.errors,
      ),
    /foreign|Missing/,
  );
  assert.throws(
    () =>
      new Ctx2UiReactivityRuntime(
        t.ctx,
        t.nodes.level,
        [
          expression(t.surface, 'a', 'rules.allow', 'true'),
          expression(t.surface, 'a', 'rules.allow', 'false'),
        ],
        t.errors,
      ),
    /Duplicate/,
  );
  t.close();
});

test('15C failed component population disposes exactly once and owns no lifecycle callback', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  let releases = 0;
  registry.register('broken', {
    dataPath: 'data.value',
    create: () => ({
      bindContext() {},
      populateLayout() {
        throw Error('bad layout');
      },
      dispose() {
        releases++;
      },
    }),
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
  });
  assert.throws(
    () => t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'broken', id: 'root' })),
    /bad layout/,
  );
  assert.equal(releases, 1);
  embedded.dispose();
  assert.equal(releases, 1);
  t.close();
});

test('15C parent service provider captures its services exactly once', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  let provided = 0;
  const token = Symbol('stable');
  registry.register('parent', {
    dataPath: 'data.value',
    create: () => ({
      bindContext() {},
      provideServices() {
        provided++;
        return new Map([[token, 'fixed']]);
      },
      populateLayout(n, w) {
        w.mount(n, { kind: 'child', id: 'child' }, []);
      },
    }),
  });
  registry.register('child', {
    dataPath: 'data.value',
    create: () => ({
      bindContext(binding) {
        assert.equal(binding.services.resolve({ id: token, label: 'stable' }), 'fixed');
      },
      populateLayout() {},
    }),
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
  });
  t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'parent', id: 'root' }));
  assert.equal(
    provided,
    1,
    'services must be provisioned once, not each time a child resolves a token',
  );
  embedded.dispose();
  t.close();
});

test('15C component data callback failures are reported into the real popup expression-errors node', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  registry.register('bad', {
    dataPath: 'data.value',
    create: () => ({
      bindContext() {},
      populateLayout() {},
      onDataChanged() {
        throw Error('component update failed');
      },
    }),
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
    errorsNode: t.errors,
  });
  t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'bad', id: 'root' }));
  embedded.attach(t.surface);
  t.nodes.data.getChild('value').setValue(5);
  assert.match(t.errors.getValue()[t.surface.levelPath + '.layout'], /component update failed/);
  embedded.dispose();
  t.close();
});

test('15C nested layout replacement retires old physical descendants and authoring handles', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  let writer, section;
  registry.register('replace', {
    dataPath: 'data.value',
    create: () => ({
      bindContext() {},
      populateLayout(node, w) {
        writer = w;
        section = w.add(node, 'section', 'section', 'section');
        w.add(section, 'old', 'text', 'old');
      },
      onDataChanged() {
        writer.replaceChildren(['section'], (next, w) => w.add(next, 'fresh', 'text', 'fresh'));
      },
    }),
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
  });
  t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'replace', id: 'root' }));
  embedded.attach(t.surface);
  const old = t.ctx.getNode(t.surface.levelPath + '.layout.section.old');
  t.nodes.data.getChild('value').setValue(8);
  assert.equal(t.ctx.getNode(t.surface.levelPath + '.layout.section.old'), null);
  assert.ok(t.ctx.getNode(t.surface.levelPath + '.layout.section.fresh'));
  assert.throws(() => old.setValue('late'), /deleted|tree|attached/i);
  assert.throws(() => writer.add(section, 'stale', 'text', 'stale'), /retired|stale|owned/i);
  assert.equal(t.ctx.getNode(t.surface.levelPath + '.layout.section.stale'), null);
  embedded.dispose();
  t.close();
});

test('15C owner deletion during attach cannot run later component attached hooks', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  const attached = [];
  registry.register('parent', {
    dataPath: 'data.value',
    create: () => ({
      bindContext() {},
      populateLayout(n, w) {
        w.mount(n, { kind: 'child', id: 'child' }, []);
      },
      onAttached() {
        attached.push('parent');
        t.surface.dispose();
      },
    }),
  });
  registry.register('child', {
    dataPath: 'data.value',
    create: () => ({
      bindContext() {},
      populateLayout() {},
      onAttached() {
        attached.push('child');
      },
    }),
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
  });
  t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'parent', id: 'root' }));
  assert.throws(() => embedded.attach(t.surface), /retired|disposed|detached/i);
  assert.deepEqual(attached, ['parent']);
  t.owner.dispose();
});

test('15C popup rule recalculation preserves unrelated embedded-component errors', () => {
  const t = setup(({ state }) => state.getChild('rules').addChild('allow', false));
  t.errors.setValue({ 'ctx.ui.level.layout': 'component refused data' });
  const r = new Ctx2UiReactivityRuntime(
    t.ctx,
    t.nodes.level,
    [expression(t.surface, 'allow', 'rules.allow', '#data.active === true')],
    t.errors,
  );
  t.nodes.data.getChild('active').setValue(true);
  assert.equal(t.errors.getValue()['ctx.ui.level.layout'], 'component refused data');
  r.dispose();
  t.close();
});

test('15C failed native embedded component initialization cannot leave attached partial layout', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  registry.register('bad', {
    dataPath: 'data.value',
    create: () => ({
      bindContext() {},
      populateLayout(node, w) {
        w.add(node, 'partial', 'text', 'partial');
        throw Error('bad build');
      },
    }),
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
  });
  assert.throws(
    () => t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'bad', id: 'root' })),
    /bad build/,
  );
  assert.equal(t.ctx.getNode(t.surface.levelPath + '.layout.partial'), null);
  assert.equal(embedded.isDisposed, true);
  t.close();
});

test('15C error reporting cannot mutate a node outside its own native State', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  const foreign = t.ctx.getNode('ctx.runtime.user');
  assert.throws(
    () =>
      new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
        createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
        errorsNode: foreign,
      }),
    /error owner|State|foreign/i,
  );
  t.close();
});

test('15C native consolidated multi-input publication attributes dependent output causality', () => {
  const t = setup(({ state }) => state.getChild('rules').addChild('allow', false));
  const r = new Ctx2UiReactivityRuntime(
    t.ctx,
    t.nodes.level,
    [expression(t.surface, 'allow', 'rules.allow', '#data.active === true && #data.value > 0')],
    t.errors,
  );
  const events = [];
  const stop = t.ctx.subscribe((e) => {
    if (e.paths.includes(t.surface.levelPath + '.state.rules.allow')) events.push(e);
  });
  t.surface.publish((_state, data) => {
    data.getChild('active').setValue(true);
    data.getChild('value').setValue(4);
  });
  assert.equal(t.nodes.state.getNode('.rules.allow').getValue(), true);
  assert.equal(events.at(-1).originPath, t.surface.levelPath + '.data.active');
  stop();
  r.dispose();
  t.close();
});

test('15C first observer of Page/Popup sees complete native layout and content in one outer publication', () => {
  const owner = new Ctx2UiRoot(rootOptions);
  const registry = new UiEmbeddedComponentRegistry();
  let embedded;
  let attached = 0;
  let cleaned = 0;
  const observations = [];
  registry.register('intro', {
    dataPath: 'data.value',
    create: () => ({
      bindContext() {},
      populateLayout(node, w) {
        w.add(node, 'headline', 'text', 'title');
      },
      onAttached() {
        attached++;
      },
      dispose() {
        cleaned++;
      },
    }),
  });
  const stop = owner.context.subscribe((event) => {
    if (event.action === 'batch' && event.paths.some((p) => p.includes('.ui.level'))) {
      observations.push({
        title: owner.context.getNode('ctx.ui.level.layout.headline')?.getValue()?.kind,
        data: owner.context.getNode('ctx.ui.level.data.value')?.getValue(),
        control: owner.context.getNode('ctx.ui.level.control.invocation')?.getKind(),
      });
    }
  });
  const surface = new Ctx2UiSurfaceRuntime(
    owner,
    { host: 'popup', kind: 'test', instanceId: 'bound' },
    (nodes) => {
      nodes.control.addChild('invocation', undefined, null, 'ui-invocation');
      nodes.control.addChild('result', undefined, null, 'ui-result');
      nodes.data.addChild('value', 19);
      nodes.state.addChild('expressionErrors', {});
      embedded = new Ctx2UiEmbeddedRuntime(owner.context, nodes, registry, {
        createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
      });
      embedded.mountRoot({ kind: 'intro', id: 'main' });
    },
    null,
    () => embedded?.dispose(),
  );
  assert.ok(observations.length);
  assert.ok(
    observations.every((x) => x.title === 'text' && x.data === 19 && x.control === 'ui-invocation'),
  );
  embedded.attach(surface);
  assert.equal(attached, 1);
  surface.dispose();
  assert.equal(cleaned, 1);
  assert.equal(owner.context.getNode('ctx.ui.level.layout.headline'), null);
  stop();
  owner.dispose();
});

test('15C rejects initial embedded mount outside coordinated native publication', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  registry.register('intro', {
    dataPath: 'data.value',
    create: () => ({ bindContext() {}, populateLayout() {} }),
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
  });
  assert.throws(() => embedded.mountRoot({ kind: 'intro', id: 'main' }), /consolidated/);
  assert.equal(t.nodes.layout.getChildren().length, 0);
  t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'intro', id: 'main' }));
  embedded.dispose();
  t.close();
});

test('15C physically retiring a rule output stops its owned dependency watch after path reuse', () => {
  const t = setup(({ state }) => state.getChild('rules').addChild('allow', false));
  const output = t.nodes.state.getNode('.rules.allow');
  const r = new Ctx2UiReactivityRuntime(
    t.ctx,
    t.nodes.level,
    [expression(t.surface, 'allow', 'rules.allow', '#data.active === true')],
    t.errors,
  );
  assert.equal(r.isDisposed, false);
  output.delete();
  t.nodes.state.getChild('rules').addChild('allow', false);
  t.nodes.data.getChild('active').setValue(true);
  assert.equal(
    t.nodes.state.getNode('.rules.allow').getValue(),
    false,
    'retired output cannot rebind to a new occupant',
  );
  assert.ok(!t.ctx.subscriptionInfo().some((s) => s.label === 'native-ui:reactivity:allow'));
  r.dispose();
  t.close();
});

test('15C failed reconciliation after a committed native delete retires partial layout and owner', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  let calls = 0;
  let writer;
  registry.register('reconcile', {
    dataPath: 'data.value',
    create: () => ({
      bindContext() {},
      populateLayout(node, w) {
        writer = w;
        w.add(node, 'section', 'section', 'section');
      },
      onDataChanged() {
        writer.replaceChildren(['section'], (next) => {
          Object.defineProperty(next, 'bad', {
            enumerable: true,
            get() {
              calls++;
              if (calls > 1) throw Error('late layout getter');
              return createUiSemanticLayoutNode('text', 'bad', 'r', '#bad');
            },
          });
        });
      },
    }),
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
  });
  t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'reconcile', id: 'main' }));
  embedded.attach(t.surface);
  t.nodes.data.getChild('value').setValue(7);
  assert.equal(embedded.isDisposed, true);
  assert.equal(t.nodes.layout.getChildren().length, 0);
  t.close();
});

test('15C replaces nested embedded components through staged declarations, not the retired physical subtree', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  let writer,
    version = 0;
  const attached = [],
    released = [];
  registry.register('row', {
    dataPath: 'data.value',
    create: (definition) => ({
      bindContext() {},
      populateLayout(node, w) {
        w.add(node, 'name', 'text', 'name');
      },
      onAttached() {
        attached.push(definition.id);
      },
      dispose() {
        released.push(definition.id);
      },
    }),
  });
  registry.register('grid', {
    dataPath: 'data.value',
    create: () => ({
      bindContext() {},
      populateLayout(root, w) {
        writer = w;
        w.add(root, 'rows', 'region', 'rows');
        w.mount(root.rows, { kind: 'row', id: 'r0' }, ['rows']);
      },
      onDataChanged() {
        version++;
        writer.replaceChildren(['rows'], (rows, w) =>
          w.mount(rows, { kind: 'row', id: 'r' + version }, ['rows']),
        );
      },
    }),
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
  });
  t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'grid', id: 'main' }));
  embedded.attach(t.surface);
  assert.deepEqual(attached, ['r0']);
  const initial = t.ctx.getNode(t.surface.levelPath + '.layout.rows.r0');
  t.nodes.data.getChild('value').setValue(1);
  assert.deepEqual(attached, ['r0', 'r1']);
  assert.deepEqual(released, ['r0']);
  assert.equal(t.ctx.getNode(t.surface.levelPath + '.layout.rows.r0'), null);
  assert.equal(t.ctx.getNode(t.surface.levelPath + '.layout.rows.r1.name').getValue().kind, 'text');
  assert.throws(() => initial.setValue('stale'), /deleted|tree|attached/i);
  t.nodes.data.getChild('value').setValue(2);
  assert.deepEqual(attached, ['r0', 'r1', 'r2']);
  assert.deepEqual(released, ['r0', 'r1']);
  assert.ok(t.ctx.getNode(t.surface.levelPath + '.layout.rows.r2.name'));
  embedded.dispose();
  assert.deepEqual(released, ['r0', 'r1', 'r2']);
  t.close();
});

test('15C failed nested component replacement restores the prior published owner', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  let writer;
  let causeFailure = true;
  let disposed = 0;
  registry.register('child', {
    dataPath: 'data.value',
    create: (definition) => ({
      bindContext() {
        if (definition.id === 'new' && causeFailure) throw Error('new child rejected');
      },
      populateLayout() {},
      dispose() {
        disposed++;
      },
    }),
  });
  registry.register('parent', {
    dataPath: 'data.value',
    create: () => ({
      bindContext() {},
      populateLayout(node, w) {
        writer = w;
        w.add(node, 'rows', 'region', 'rows');
        w.mount(node.rows, { kind: 'child', id: 'old' }, ['rows']);
      },
      onDataChanged() {
        writer.replaceChildren(['rows'], (rows, w) =>
          w.mount(rows, { kind: 'child', id: 'new' }, ['rows']),
        );
      },
    }),
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
    errorsNode: t.errors,
  });
  t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'parent', id: 'root' }));
  embedded.attach(t.surface);
  const original = t.ctx.getNode(t.surface.levelPath + '.layout.rows.old');
  t.nodes.data.getChild('value').setValue(1);
  assert.strictEqual(t.ctx.getNode(t.surface.levelPath + '.layout.rows.old'), original);
  assert.equal(t.ctx.getNode(t.surface.levelPath + '.layout.rows.new'), null);
  assert.equal(embedded.isDisposed, false);
  assert.ok(disposed > 0, 'rejected child must be disposed during rollback');
  causeFailure = false;
  t.nodes.data.getChild('value').setValue(2);
  assert.equal(t.ctx.getNode(t.surface.levelPath + '.layout.rows.old'), null);
  assert.ok(t.ctx.getNode(t.surface.levelPath + '.layout.rows.new'));
  embedded.dispose();
  t.close();
});

test('15C staged nested replacement rolls back all new component owners on later failure', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  let writer;
  let fail = true;
  const released = [];
  registry.register('row', {
    dataPath: 'data.value',
    create: (definition) => ({
      bindContext() {
        if (definition.id === 'bad' && fail) throw Error('bad row');
      },
      populateLayout() {},
      dispose() {
        released.push(definition.id);
      },
    }),
  });
  registry.register('grid', {
    dataPath: 'data.value',
    create: () => ({
      bindContext() {},
      populateLayout(root, w) {
        writer = w;
        w.add(root, 'rows', 'region', 'rows');
        w.mount(root.rows, { kind: 'row', id: 'old' }, ['rows']);
      },
      onDataChanged() {
        writer.replaceChildren(['rows'], (rows, w) => {
          w.mount(rows, { kind: 'row', id: 'first' }, ['rows']);
          w.mount(rows, { kind: 'row', id: 'bad' }, ['rows']);
        });
      },
    }),
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
    errorsNode: t.errors,
  });
  t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'grid', id: 'root' }));
  embedded.attach(t.surface);
  const original = t.ctx.getNode(t.surface.levelPath + '.layout.rows.old');
  t.nodes.data.getChild('value').setValue(1);
  assert.strictEqual(t.ctx.getNode(t.surface.levelPath + '.layout.rows.old'), original);
  assert.equal(t.ctx.getNode(t.surface.levelPath + '.layout.rows.first'), null);
  assert.equal(released.filter((x) => x === 'first').length, 1);
  assert.equal(embedded.isDisposed, false);
  fail = false;
  t.nodes.data.getChild('value').setValue(2);
  assert.equal(t.ctx.getNode(t.surface.levelPath + '.layout.rows.old'), null);
  assert.ok(t.ctx.getNode(t.surface.levelPath + '.layout.rows.first'));
  assert.ok(t.ctx.getNode(t.surface.levelPath + '.layout.rows.bad'));
  embedded.dispose();
  t.close();
});

test('15C reentrant missing-input repair during error publication eventually recalculates the output', () => {
  const t = setup(({ state }) => {
    state.getChild('rules').addChild('ready', false);
  });
  const stop = t.ctx.subscribe(
    t.errors,
    'change',
    () => {
      if (!t.nodes.data.getChild('flag')) t.nodes.data.addChild('flag', true);
    },
    { label: 'repair-missing-field' },
  );
  const r = new Ctx2UiReactivityRuntime(
    t.ctx,
    t.nodes.level,
    [expression(t.surface, 'ready', 'rules.ready', '#data.flag === true')],
    t.errors,
  );
  assert.equal(t.nodes.data.getChild('flag').getValue(), true);
  assert.equal(
    t.nodes.state.getNode('.rules.ready').getValue(),
    true,
    'a native synchronous input change must not be lost during evaluation',
  );
  stop();
  r.dispose();
  t.close();
});

test('15C native warning observer rebinds when logical expression-errors node is replaced', () => {
  const t = setup();
  const warnings = [];
  const stop = observeCtx2PopupExpressionErrors(t.ctx, t.nodes.level, (w) => warnings.push(w));
  t.errors.setValue({ before: 'first' });
  assert.ok(warnings.some((w) => w.key === 'before'));
  t.errors.delete();
  t.nodes.state.addChild('expressionErrors', { after: 'replacement' });
  assert.ok(
    warnings.some((w) => w.key === 'after'),
    'a path-owned popup warning watch must survive replacement at the same canonical address',
  );
  stop();
  t.close();
});

test('15C native reactive error publisher follows recreated logical error aggregate', () => {
  const t = setup(({ state }) => state.getChild('rules').addChild('ready', false));
  const r = new Ctx2UiReactivityRuntime(
    t.ctx,
    t.nodes.level,
    [expression(t.surface, 'ready', 'rules.ready', '#data.optional === true')],
    t.errors,
  );
  assert.equal(typeof t.errors.getValue().ready, 'string');
  t.errors.delete();
  const replacement = t.nodes.state.addChild('expressionErrors', {});
  t.nodes.data.addChild('optional', true);
  assert.equal(t.nodes.state.getNode('.rules.ready').getValue(), true);
  t.nodes.data.getChild('optional').delete();
  assert.equal(t.nodes.state.getNode('.rules.ready').getValue(), false);
  assert.equal(
    typeof replacement.getValue().ready,
    'string',
    'errors must be recorded in the live expressionErrors leaf, not a deleted node',
  );
  r.dispose();
  t.close();
});

test('15C reentrant output deletion during error update retires reactive ownership safely', () => {
  const t = setup(({ state, data }) => {
    state.getChild('rules').addChild('ready', false);
    data.getChild('active').setValue(true);
  });
  const output = t.nodes.state.getNode('.rules.ready');
  t.errors.setValue({ ready: 'stale' });
  const stop = t.ctx.subscribe(t.errors, 'change', () => output.delete(), {
    label: 'retire-output',
  });
  assert.throws(
    () =>
      new Ctx2UiReactivityRuntime(
        t.ctx,
        t.nodes.level,
        [expression(t.surface, 'ready', 'rules.ready', '#data.active === true')],
        t.errors,
      ),
    /deleted|being deleted/i,
    'initialization must fail closed on reentrant owner retirement',
  );
  assert.equal(t.nodes.state.getNode('.rules.ready'), null);
  assert.equal(
    t.ctx.subscriptionInfo().filter((x) => x.label?.includes('native-ui:reactivity')).length,
    0,
    'failed bootstrap must not leave native dependency subscriptions',
  );
  stop();
  t.close();
});

test('15C popup warning observer releases registrations if the initial report throws', () => {
  const t = setup();
  t.errors.setValue({ fatal: 'initial warning' });
  assert.throws(
    () =>
      observeCtx2PopupExpressionErrors(t.ctx, t.nodes.level, () => {
        throw Error('consumer rejected warning');
      }),
    /consumer rejected warning/,
  );
  assert.equal(
    t.ctx.subscriptionInfo().filter((x) => x.label?.startsWith('native-ui:popup-errors')).length,
    0,
    'failed initial notification must not leak owned native subscriptions',
  );
  t.close();
});

test('15C same-path replacement keeps strict parent, service inheritance, and finite focus bubbling', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  const service = Symbol('ancestor-service');
  const events = [];
  const bindings = [];
  const disposed = [];
  let writer;
  let nextVersion = 0;
  registry.register('root', {
    dataPath: 'data.value',
    create: () => ({
      bindContext() {},
      provideServices: () => new Map([[service, 'from-root']]),
      populateLayout(node, w) {
        writer = w;
        const rows = w.add(node, 'rows', 'region', 'rows');
        w.mount(rows, { kind: 'field', id: 'same-name' }, ['rows']);
      },
      onDataChanged() {
        writer.replaceChildren(['rows'], (rows, w) =>
          w.mount(rows, { kind: 'field', id: 'same-name' }, ['rows']),
        );
      },
      handleEvent() {
        events.push('root');
        return { handled: true, effects: [{ type: 'root-effect' }] };
      },
    }),
  });
  registry.register('field', {
    dataPath: 'data.value',
    create: () => {
      const version = ++nextVersion;
      return {
        bindContext(binding) {
          bindings.push({ version, binding });
          assert.equal(binding.services.resolve({ id: service, label: 'test' }), 'from-root');
        },
        populateLayout(node, w) {
          w.add(node, 'caption', 'text', 'field-caption');
        },
        handleEvent(event) {
          events.push(`field:${version}:${event.type}`);
          if (event.type === 'stop') return { handled: true, consume: true };
          return { handled: true, effects: [{ type: 'field-effect' }] };
        },
        dispose() {
          disposed.push(version);
        },
      };
    },
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
  });
  t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'root', id: 'main' }));
  embedded.attach(t.surface);
  const rootPath = t.surface.levelPath + '.layout';
  const fieldPath = rootPath + '.rows["same-name"]';
  assert.equal(bindings[0].binding.parentLayoutPath, rootPath);
  for (const version of [2, 3]) {
    t.nodes.data.getChild('value').setValue(version);
    assert.equal(bindings.length, version);
    assert.equal(bindings.at(-1).binding.layoutPath, fieldPath);
    assert.equal(
      bindings.at(-1).binding.parentLayoutPath,
      rootPath,
      'replacement at the same path must not become its own parent',
    );
    assert.ok(t.ctx.getNode(fieldPath + '.caption'));
    events.length = 0;
    assert.deepEqual(embedded.dispatchEvent(fieldPath, { type: 'focusin' }), {
      handled: true,
      consumed: false,
      preventDefault: false,
      effects: [{ type: 'field-effect' }, { type: 'root-effect' }],
    });
    assert.deepEqual(events, [`field:${version}:focusin`, 'root']);
  }
  events.length = 0;
  assert.equal(embedded.dispatchEvent(fieldPath, { type: 'stop' }).consumed, true);
  assert.deepEqual(events, ['field:3:stop'], 'consumed event must not bubble');
  assert.deepEqual(disposed, [1, 2]);
  embedded.dispose();
  assert.deepEqual(disposed, [1, 2, 3]);
  t.close();
});

test('15C replacement during an event cannot bubble through retired registrations', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  const events = [];
  let writer;
  let generation = 0;
  registry.register('root', {
    dataPath: 'data.value',
    create: () => ({
      bindContext() {},
      populateLayout(node, w) {
        writer = w;
        const rows = w.add(node, 'rows', 'region', 'rows');
        w.mount(rows, { kind: 'field', id: 'same' }, ['rows']);
      },
      onDataChanged() {
        writer.replaceChildren(['rows'], (rows, w) =>
          w.mount(rows, { kind: 'field', id: 'same' }, ['rows']),
        );
      },
      handleEvent() {
        events.push('root');
        return { handled: true };
      },
    }),
  });
  registry.register('field', {
    dataPath: 'data.value',
    create: () => {
      const version = ++generation;
      return {
        bindContext() {},
        populateLayout() {},
        handleEvent(event) {
          events.push(`field:${version}`);
          if (event.type === 'replace') t.nodes.data.getChild('value').setValue(version + 1);
          return { handled: true, effects: [{ type: `effect:${version}` }] };
        },
      };
    },
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
  });
  t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'root', id: 'main' }));
  embedded.attach(t.surface);
  const fieldPath = t.surface.levelPath + '.layout.rows.same';
  const result = embedded.dispatchEvent(fieldPath, { type: 'replace' });
  assert.deepEqual(events, ['field:1'], 'retired field must not bubble to a new registration');
  assert.deepEqual(result.effects, [{ type: 'effect:1' }]);
  assert.equal(generation, 2);
  events.length = 0;
  embedded.dispatchEvent(fieldPath, { type: 'focusin' });
  assert.deepEqual(events, ['field:2', 'root'], 'later events use the new registration');
  embedded.dispose();
  t.close();
});

test('15C failed same-path replacement restores original routing and service owner', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  const service = Symbol('parent');
  let writer;
  let fail = true;
  const events = [];
  registry.register('root', {
    dataPath: 'data.value',
    create: () => ({
      bindContext() {},
      provideServices: () => new Map([[service, 'original']]),
      populateLayout(node, w) {
        writer = w;
        const rows = w.add(node, 'rows', 'region', 'rows');
        w.mount(rows, { kind: 'field', id: 'same' }, ['rows']);
      },
      onDataChanged() {
        writer.replaceChildren(['rows'], (rows, w) => {
          w.mount(rows, { kind: 'field', id: 'same' }, ['rows']);
          if (fail) throw new Error('draft rejected');
        });
      },
      handleEvent() {
        events.push('root');
      },
    }),
  });
  let generation = 0;
  registry.register('field', {
    dataPath: 'data.value',
    create: () => {
      const version = ++generation;
      return {
        bindContext(binding) {
          assert.equal(binding.services.resolve({ id: service, label: 'parent' }), 'original');
          assert.equal(binding.parentLayoutPath, t.surface.levelPath + '.layout');
        },
        populateLayout() {},
        handleEvent() {
          events.push(`field:${version}`);
        },
      };
    },
  });
  const embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
    errorsNode: t.errors,
  });
  t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'root', id: 'main' }));
  embedded.attach(t.surface);
  const fieldPath = t.surface.levelPath + '.layout.rows.same';
  const original = t.ctx.getNode(fieldPath);
  t.nodes.data.getChild('value').setValue(1);
  assert.strictEqual(t.ctx.getNode(fieldPath), original);
  assert.equal(embedded.isDisposed, false);
  events.length = 0;
  embedded.dispatchEvent(fieldPath, { type: 'focusin' });
  assert.deepEqual(events, ['field:1', 'root']);
  fail = false;
  t.nodes.data.getChild('value').setValue(2);
  assert.equal(embedded.isDisposed, false);
  events.length = 0;
  embedded.dispatchEvent(fieldPath, { type: 'focusin' });
  assert.deepEqual(events, ['field:3', 'root']);
  embedded.dispose();
  t.close();
});

test('15C synchronous retirement skips legacy control fallback on the retired component', () => {
  const t = setup();
  const registry = new UiEmbeddedComponentRegistry();
  let fallbacks = 0;
  let embedded;
  registry.register('field', {
    dataPath: 'data.value',
    create: () => ({
      bindContext() {},
      populateLayout() {},
      handleEvent() {
        embedded.dispose();
        return null;
      },
      handleControl() {
        fallbacks++;
        return { type: 'must-not-run' };
      },
    }),
  });
  embedded = new Ctx2UiEmbeddedRuntime(t.ctx, t.nodes, registry, {
    createNode: (kind, id) => createUiSemanticLayoutNode(kind, id, 'r', '#' + id),
  });
  t.ctx.mutate('consolidated', () => embedded.mountRoot({ kind: 'field', id: 'root' }));
  embedded.attach(t.surface);
  const result = embedded.dispatchEvent(t.surface.levelPath + '.layout', {
    type: 'control-input',
    control: 'text',
    value: 'a',
  });
  assert.equal(fallbacks, 0);
  assert.deepEqual(result.effects, []);
  t.close();
});
