/** Stage B: async CTX2 alias/selector selection remains valid through completion.
 * Read-safety observes actual selected node identities, not whole-tree revisions.
 * Intentional ABA/final-state equality and later reactive publication are separate.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2, Ctx2Host, ctx2EvalEnvironment } from '../dist/context2/index.js';
import {
  evaluateExpression,
  evaluateExpressionAsync,
  recordEvalEnvironment,
} from '../dist/index.js';

const caller = { source: 'ctx2-stageb-selections' };
const FETCH = "TraverseEntity('B', 'records', 'parent', 'id')";
const evaluate = (root, scope, source, getById, additional = {}) =>
  evaluateExpressionAsync(
    source,
    {
      owner: 'ctx2-selection',
      root,
      scope,
      capabilities: ['entityResolver'],
      entityResolver: { getById },
      ...additional,
    },
    caller,
    { environment: ctx2EvalEnvironment },
  );
const rejectedStale = (promise) =>
  assert.rejects(promise, /CTX2.*(?:selection|changed|rebound|invalid|stale)/i);
const result = (id) => ({ id, parent: null });

function flowFixture() {
  const ctx = new Ctx2();
  const host = new Ctx2Host(ctx);
  const root = ctx.getRoot();
  const flow = root.addChild('flow', null);
  host.createFlow('TestFlow', 'session');
  const stepA = host.createFlowStep('A');
  const stepB = host.createFlowStep('B');
  stepA.getChild('data').addChild('amount', 7);
  stepB.getChild('data').addChild('amount', 99);
  const pointer = flow.getNode('control.currentStep');
  return { ctx, root, host, flow, stepA, stepB, pointer };
}
const selectStep = (pointer, step) => pointer.setValue({ kind: 'pointer', value: step.getPath() });

test('a missing $user alias that appears while awaiting invalidates the earlier fallback', async () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot();
  const runtime = root.addChild('runtime');
  const before = ctx.getRevision();
  await rejectedStale(
    evaluate(root, root, `$user?.name ?? ${FETCH}`, async () => {
      runtime.addChild('user').addChild('name', 'present');
      return result('Z');
    }),
  );
  assert.equal(root.getNode('$user.name').getValue(), 'present');
  assert.ok(ctx.getRevision() > before, 'only the callback changes CTX2');
});

test('an unchanged missing alias and unrelated mutation preserve a valid fallback', async () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot();
  root.addChild('runtime');
  assert.equal(
    await evaluate(root, root, `$user?.name ?? ${FETCH}`, async () => {
      root.addChild('unrelated', 37);
      return result('Z');
    }),
    'Z',
  );
});

test('switching #flowstep from A to B invalidates a read even while A stays attached', async () => {
  const { root, stepA, stepB, pointer } = flowFixture();
  selectStep(pointer, stepA);
  assert.equal(root.getNode('#flowstep.data.amount').getValue(), 7);
  await rejectedStale(
    evaluate(root, root, `#flowstep.data.amount + ${FETCH}`, async () => {
      selectStep(pointer, stepB);
      assert.equal(stepA.getParent() !== null, true);
      return result('Z');
    }),
  );
  assert.equal(root.getNode('#flowstep.data.amount').getValue(), 99);
});

test('an initially unselected #flowstep that becomes active invalidates optional fallback', async () => {
  const { root, stepA, pointer } = flowFixture();
  assert.equal(root.getNode('#flowstep'), null);
  await rejectedStale(
    evaluate(root, root, `#flowstep?.data.amount ?? ${FETCH}`, async () => {
      selectStep(pointer, stepA);
      return result('Z');
    }),
  );
});

test('an unchanged #flowstep survives unrelated mutation while async work is pending', async () => {
  const { root, stepA, pointer } = flowFixture();
  selectStep(pointer, stepA);
  assert.equal(
    await evaluate(root, root, `#flowstep.data.amount + ${FETCH}`, async () => {
      root.addChild('unrelated', 5);
      return result('Z');
    }),
    '7Z',
  );
});

test('same-final-selection ABA remains allowed under the selected end-state contract', async () => {
  const { root, stepA, stepB, pointer } = flowFixture();
  selectStep(pointer, stepA);
  assert.equal(
    await evaluate(root, root, `#flowstep.data.amount + ${FETCH}`, async () => {
      selectStep(pointer, stepB);
      selectStep(pointer, stepA);
      return result('Z');
    }),
    '7Z',
  );
});

test('concurrent evaluations keep independent alias/selector observations', async () => {
  const { root, stepA, stepB, pointer } = flowFixture();
  const runtime = root.addChild('runtime');
  selectStep(pointer, stepA);
  const changeAlias = evaluate(root, root, `$user?.name ?? ${FETCH}`, async () => {
    runtime.addChild('user').addChild('name', 'live');
    return result('X');
  });
  const unchangedFlow = evaluate(root, root, `#flowstep.data.amount + ${FETCH}`, async () =>
    result('Y'),
  );
  const results = await Promise.allSettled([changeAlias, unchangedFlow]);
  assert.equal(results[0].status, 'rejected');
  assert.deepEqual(results[1], { status: 'fulfilled', value: '7Y' });
  assert.equal(pointer.getValue().value, stepA.getPath());
  assert.equal(stepB.getParent() !== null, true);
});

test('selection failures surface one evaluator diagnostic and preserve record semantics', async () => {
  const root = new Ctx2().getRoot();
  const runtime = root.addChild('runtime');
  const diagnostics = [];
  await assert.rejects(
    evaluateExpressionAsync(
      `$user?.name ?? ${FETCH}`,
      {
        owner: 'ctx2-selection',
        root,
        scope: root,
        capabilities: ['entityResolver'],
        entityResolver: {
          getById: async () => {
            runtime.addChild('user');
            return result('Z');
          },
        },
      },
      caller,
      { environment: ctx2EvalEnvironment, diagnosticSink: (d) => diagnostics.push(d) },
    ),
    /CTX2.*(?:selection|changed|rebound|invalid|stale)/i,
  );
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].phase, 'evaluate');
  const record = { ctx: { amount: 17 } };
  assert.equal(
    evaluateExpression('ctx.amount', record, record, caller, {
      environment: recordEvalEnvironment,
    }),
    17,
  );
});

test('stable alias and selector evaluation never writes CTX2', async () => {
  const { ctx, root, stepA, pointer } = flowFixture();
  root.addChild('runtime').addChild('user').addChild('name', 'stable');
  selectStep(pointer, stepA);
  const before = ctx.getRevision();
  const seen = [];
  const stop = ctx.subscribe((event) => seen.push(event));
  try {
    assert.equal(
      await evaluate(root, root, `$user.name + #flowstep.data.amount + ${FETCH}`, async () =>
        result('Q'),
      ),
      'stable7Q',
    );
    assert.equal(ctx.getRevision(), before);
    assert.equal(seen.length, 0);
  } finally {
    stop();
  }
});
