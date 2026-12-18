/** Permanent host Flow lifecycle regressions; no legacy consumer or generic CTX changes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2Host } from '../dist/context2/ctx2-host.js';

function fixture() {
  const host = new Ctx2Host();
  host.initializeUiRoot({ clientKind: 'ctx2-test', clientVersion: '0.1.0', runtimeMode: 'test' });
  const ctx = host.getContext();
  return { host, ctx, flow: ctx.getNode('ctx.flow') };
}
const exact = { includeDescendants: false };
function inactive(flow) {
  assert.equal(flow.getValue(), null);
  assert.deepEqual(flow.getChildren(), []);
}
function active(flow, name) {
  assert.equal(flow.getValue(), undefined);
  assert.equal(flow.getNode('control.name').getValue(), name);
  assert.ok(flow.getChild('steps'));
  assert.equal(flow.getNode('#flow'), flow);
}

test('Flow activation publishes complete structure and rejects reentrant creation', () => {
  const { host, flow } = fixture();
  const observations = [];
  flow.subscribe(
    'change',
    (event) => {
      let error;
      try {
        host.createFlow('inner', '2');
      } catch (e) {
        error = e.message;
      }
      observations.push([
        event.action,
        flow.getNode('control.name')?.getValue(),
        !!flow.getChild('steps'),
        error,
        host.closeFlow(),
      ]);
    },
    exact,
  );
  assert.equal(host.createFlow('outer', '1'), flow);
  active(flow, 'outer');
  assert.deepEqual(observations, [
    ['batch', 'outer', true, 'Flow lifecycle transition in progress', false],
  ]);
});

test('origin-suppressed activation rejects before writing any children or events', () => {
  const { host, ctx, flow } = fixture();
  const events = [];
  ctx.subscribe((e) => events.push(e));
  assert.throws(
    () => ctx.withOriginPath('ctx.flow', () => host.createFlow('blocked', '1')),
    /origin protection/,
  );
  inactive(flow);
  assert.deepEqual(events, []);
  assert.equal(host.createFlow('allowed', '2'), flow);
  active(flow, 'allowed');
});

test('standalone step construction publishes complete step and blocks competing lifecycle operations', () => {
  const { host, ctx, flow } = fixture();
  host.createFlow('outer', '1');
  const observations = [];
  ctx.subscribe(
    'ctx.flow.steps.A',
    'add',
    (e) => {
      const step = ctx.getNode('ctx.flow.steps.A');
      let error;
      try {
        host.createFlowStep('B');
      } catch (err) {
        error = err.message;
      }
      observations.push([
        e.action,
        step.getNode('control.status')?.getValue(),
        !!step.getChild('data'),
        host.deleteFlowStep(step),
        host.closeFlow(),
        error,
      ]);
    },
    exact,
  );
  const step = host.createFlowStep('A');
  assert.equal(flow.getNode('steps.A'), step);
  assert.deepEqual(observations, [
    ['batch', 'pending', true, false, false, 'Flow lifecycle transition in progress'],
  ]);
  assert.ok(host.createFlowStep('B'));
});

test('caller consolidated session publishes complete initial nested hierarchy once', () => {
  const { host, ctx, flow } = fixture();
  const events = [],
    states = [];
  ctx.subscribe((e) => {
    events.push(e);
    states.push(ctx.getNode('ctx.flow.steps.A.steps.B.control.status')?.getValue());
  });
  ctx.mutate('consolidated', () => {
    host.createFlow('outer', '1');
    const a = host.createFlowStep('A');
    const b = host.createFlowStep('B', a);
    assert.equal(b.getNode('#flowstep'), b);
    assert.equal(events.length, 0);
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].action, 'batch');
  assert.deepEqual(states, ['pending']);
  active(flow, 'outer');
});

test('explicit individual session rejects compound construction before writes and releases reservation', () => {
  const { host, ctx, flow } = fixture();
  assert.throws(
    () => ctx.mutate('individual', () => host.createFlow('blocked', '1')),
    /Conflicting CTX2 notification mode/,
  );
  inactive(flow);
  host.createFlow('outer', '2');
  assert.throws(
    () => ctx.mutate('individual', () => host.createFlowStep('A')),
    /Conflicting CTX2 notification mode/,
  );
  assert.equal(flow.getNode('steps.A'), null);
  assert.ok(host.createFlowStep('A'));
});

test('failed Flow construction rolls back only its own tree and protects rollback callbacks', () => {
  const { host, ctx, flow } = fixture();
  const original = flow.addChild;
  const observations = [];
  // Inject a failure after the control is fully built, not in production code.
  flow.addChild = function (key, ...args) {
    if (key === 'steps') throw new Error('injected construction failure');
    return original.call(this, key, ...args);
  };
  const stop = ctx.subscribe(
    'ctx.flow.control',
    'deleted',
    () => {
      let error;
      try {
        host.createFlow('intruder', 'x');
      } catch (e) {
        error = e.message;
      }
      observations.push([error, host.closeFlow()]);
    },
    exact,
  );
  try {
    assert.throws(() => host.createFlow('failed', '1'), /injected construction failure/);
  } finally {
    delete flow.addChild;
    stop();
  }
  inactive(flow);
  assert.deepEqual(observations, [['Flow lifecycle transition in progress', false]]);
  active(host.createFlow('retry', '2'), 'retry');
});

test('failed nested step creation removes only newly owned folder and preserves existing siblings', () => {
  const { host, flow } = fixture();
  host.createFlow('outer', '1');
  const a = host.createFlowStep('A'),
    sibling = host.createFlowStep('Sibling');
  const proto = Object.getPrototypeOf(a),
    original = proto.addChild;
  proto.addChild = function (key, ...args) {
    if (this.getName() === 'B' && key === 'data') throw new Error('injected step failure');
    return original.call(this, key, ...args);
  };
  try {
    assert.throws(() => host.createFlowStep('B', a), /injected step failure/);
  } finally {
    proto.addChild = original;
  }
  assert.equal(a.getChild('steps'), null);
  assert.equal(flow.getNode('steps.Sibling'), sibling);
  assert.equal(host.createFlowStep('B', a).getNode('#flow'), flow);
});

test('inactive root containing unexpected state is rejected without deleting it', () => {
  const { host, flow } = fixture();
  const extra = flow.addChild('unexpected');
  assert.throws(() => host.createFlow('blocked', '1'), /not inactive/);
  assert.equal(flow.getChild('unexpected'), extra);
  assert.equal(flow.getValue(), null);
  extra.delete();
  active(host.createFlow('allowed', '2'), 'allowed');
});

test('single step deletion permits safe sibling operations and completed closure', () => {
  const { host, flow } = fixture();
  host.createFlow('outer', '1');
  const a = host.createFlowStep('A'),
    b = host.createFlowStep('B');
  let siblingDeleted, closed;
  a.subscribe(
    'deleting',
    () => {
      siblingDeleted = host.deleteFlowStep(b);
    },
    exact,
  );
  a.subscribe(
    'deleted',
    () => {
      closed = host.closeFlow();
    },
    exact,
  );
  assert.equal(host.deleteFlowStep(a), true);
  assert.equal(siblingDeleted, true);
  assert.equal(closed, true);
  inactive(flow);
});

test('unrelated branch changes remain allowed during Flow construction publication', () => {
  const { host, ctx, flow } = fixture();
  const other = ctx.getRoot().addChild('other', 0);
  flow.subscribe('change', () => ctx.withoutCausalContext(() => other.setValue(1)), exact); // Explicitly independent test operation.
  host.createFlow('outer', '1');
  assert.equal(other.getValue(), 1);
  active(flow, 'outer');
});

test('closing under Flow origin restores inactive marker and rejects reentrant activation', () => {
  const { host, ctx, flow } = fixture();
  host.createFlow('outer', '1');
  host.createFlowStep('A');
  const seen = [];
  flow.subscribe(
    'change',
    () => {
      let error;
      try {
        host.createFlow('intruder', '2');
      } catch (e) {
        error = e.message;
      }
      seen.push([flow.getValue(), flow.getChildren().length, error]);
    },
    exact,
  );
  assert.equal(
    ctx.withOriginPath('ctx.flow', () => host.closeFlow()),
    true,
  );
  inactive(flow);
  assert.deepEqual(seen, [[null, 0, 'Flow lifecycle transition in progress']]);
  active(host.createFlow('retry', '3'), 'retry');
});

test('failed step construction in existing folder preserves sibling and folder identity', () => {
  const { host, flow } = fixture();
  host.createFlow('outer', '1');
  const a = host.createFlowStep('A'),
    steps = flow.getChild('steps');
  const proto = Object.getPrototypeOf(a),
    original = proto.addChild;
  proto.addChild = function (key, ...args) {
    if (this.getName() === 'B' && key === 'data') throw new Error('injected step failure');
    return original.call(this, key, ...args);
  };
  try {
    assert.throws(() => host.createFlowStep('B'), /injected step failure/);
  } finally {
    proto.addChild = original;
  }
  assert.equal(flow.getChild('steps'), steps);
  assert.deepEqual(steps.getChildren(), [a]);
  assert.ok(host.createFlowStep('B'));
});

test('outer consolidated publication occurs after completed host reservation and can close Flow', () => {
  const { host, ctx, flow } = fixture();
  let observed;
  const stop = flow.subscribe(
    'change',
    () => {
      stop();
      observed = [
        flow.getNode('steps.A.control.status')?.getValue(),
        ctx.withoutCausalContext(() => host.closeFlow()),
      ];
    },
    exact,
  );
  ctx.mutate('consolidated', () => {
    host.createFlow('outer', '1');
    host.createFlowStep('A');
  });
  assert.deepEqual(observed, ['pending', true]);
  inactive(flow);
});
