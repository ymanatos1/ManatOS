/** Round 5 NG1 application Flow ownership regression (actual native runtime + source callsite). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Ctx2ApplicationState } from '../../shared.UI/dist/runtime/ctx2-application-state.js';
import { createMemoryUiStateRuntime } from '../../shared.UI/dist/state/ui-state-runtime.js';
import { FlowRunner } from '../../shared.UI/dist/flows/flowRunner.js';

const ngApp = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');

test('NG1 authentication Flows are wired to the physical CTX2 UI root, never raw Ctx2', () => {
  assert.match(ngApp, /new FlowRunner\(this\.state\.nativeRoot,\s*this\.surfaces,\s*this\.flowApi/);
  assert.doesNotMatch(ngApp, /new FlowRunner\(this\.state\.context\s*,/);
});

test('NG1 application native owner executes, publishes and retires a physical Flow', async () => {
  const state = new Ctx2ApplicationState('Angular', '1', createMemoryUiStateRuntime());
  const observations = [];
  try {
    assert.strictEqual(state.context, state.nativeRoot.context);
    const runner = new FlowRunner(state.nativeRoot, {}, {}, {});
    runner.register('round5.ng1.wiring', () => ({
      steps: () => [
        {
          id: 'physical',
          run: () => {
            observations.push(
              state.context.getNode('ctx.flow.steps.physical.control.status')?.getValue(),
            );
            assert.equal(state.context.getNode('ctx.flow.control.kind')?.getValue(), 'flow');
          },
        },
      ],
    }));
    await runner.run('round5.ng1.wiring');
    assert.deepEqual(observations, ['running']);
    assert.equal(state.context.getNode('ctx.flow')?.getValue(), null);
  } finally {
    state.destroy();
  }
});
