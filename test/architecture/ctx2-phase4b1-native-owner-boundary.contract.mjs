/** Phase 4B1: native content/shell contracts must not depend on legacy owners. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Ctx2ApplicationState } from '../../shared.UI/dist/runtime/ctx2-application-state.js';
import { ApplicationState } from '../../shared.UI/dist/application-state.js';
import { createMemoryUiStateRuntime } from '../../shared.UI/dist/state/ui-state-runtime.js';
import { runtimeUserWithoutPlatform } from '../../shared.UI/dist/authorization/ui-authorization.js';
import {
  uiApplicationContextPathExists,
  uiApplicationUserRole,
  uiApplicationDeveloperMode,
  uiApplicationFlowDebuggerPath,
} from '../../shared.UI/dist/runtime/ui-application-context-reads.js';
import {
  ctx2ApplicationContextPathExists,
  ctx2ApplicationUserRole,
  ctx2ApplicationDeveloperMode,
  ctx2ApplicationFlowDebuggerPath,
} from '../../shared.UI/dist/runtime/ctx2-application-context-reads.js';

const source = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const newOwner = () => new Ctx2ApplicationState('EJS', '1', createMemoryUiStateRuntime());

function matches(owner) {
  assert.equal(
    ctx2ApplicationContextPathExists(owner, 'ctx.system'),
    uiApplicationContextPathExists(owner, 'ctx.system'),
  );
  assert.equal(
    ctx2ApplicationContextPathExists(owner, 'ctx.nonexistent'),
    uiApplicationContextPathExists(owner, 'ctx.nonexistent'),
  );
  assert.equal(ctx2ApplicationUserRole(owner), uiApplicationUserRole(owner));
  assert.equal(ctx2ApplicationDeveloperMode(owner), uiApplicationDeveloperMode(owner));
  assert.equal(ctx2ApplicationFlowDebuggerPath(owner), uiApplicationFlowDebuggerPath(owner));
}

test('neutral Surface content contract is independent of legacy host owner', () => {
  const code = source('../../shared.UI/src/runtime/surface/content-contract.ts');
  assert.match(code, /export interface UiSurfaceContentContext/);
  assert.doesNotMatch(code, /ContextTreeRuntime|UiHostLevelRuntime|UiSurfaceHostRuntime/);
  for (const file of [
    'components/entry/EntryContentRuntime.ts',
    'components/entry/NativeEntryContentHost.ts',
    'components/list/ListContentRuntime.ts',
    'components/list/Ctx2ListRuntime.ts',
  ]) {
    const owner = source(`../../shared.UI/src/${file}`);
    assert.match(owner, /runtime\/surface\/content-contract\.js/);
    assert.doesNotMatch(owner, /from .*runtime\/surface\/host-level-runtime\.js/);
  }
});

test('neutral shell contracts do not import legacy ApplicationState owner', () => {
  const code = source('../../shared.UI/src/runtime/application-contracts.ts');
  assert.match(code, /export interface UiMenuItem/);
  assert.match(code, /export type ApplicationStateChange/);
  assert.doesNotMatch(code, /ContextTreeRuntime|from .*application-state/);
  assert.match(
    source('../../shared.UI/src/runtime/ctx2-application-state.ts'),
    /from '\.\/application-contracts\.js'/,
  );
  assert.doesNotMatch(
    source('../../shared.UI/src/runtime/ctx2-application-state.ts'),
    /from '\.\.\/application-state\.js'/,
  );
});

test('EJS1 browser uses native-only reader functions; historical dual facade remains for oracles', () => {
  const browser = source('../../ui.EJS1/src/browser.ts');
  const native = source('../../shared.UI/src/runtime/ctx2-application-context-reads.ts');
  assert.match(browser, /ctx2ApplicationFlowDebuggerPath as uiApplicationFlowDebuggerPath/);
  assert.match(browser, /ctx2ApplicationContextPathExists as uiApplicationContextPathExists/);
  assert.doesNotMatch(
    native,
    /ApplicationState\s*\||ContextTreeRuntime|from .*ui-application-context-reads/,
  );
  const dual = source('../../shared.UI/src/runtime/ui-application-context-reads.ts');
  assert.match(dual, /ApplicationState/);
});

test('native helper preserves physical presence and observed user/developer semantics', () => {
  const state = newOwner();
  try {
    matches(state);
    const leaf = state.context
      .getNode('ctx.system')
      .addChild('phase4b1PresentUndefined', undefined);
    assert.equal(ctx2ApplicationContextPathExists(state, leaf.getPath()), true);
    assert.equal(ctx2ApplicationContextPathExists(state, 'ctx.system.noSuchPath'), false);
    state.setRuntimeUser(
      runtimeUserWithoutPlatform(
        { id: 'phase4b1', name: 'Phase4B1', role: 'Admin' },
        state.currentPlatformId,
      ),
    );
    matches(state);
    assert.equal(ctx2ApplicationUserRole(state), 'Admin');
    state.setRuntimeUser(null);
    matches(state);
    assert.equal(ctx2ApplicationUserRole(state), null);
  } finally {
    state.destroy();
  }
});

test('native Flow inspection remains physically owned, including after closure and disposal', () => {
  const state = newOwner();
  try {
    matches(state);
    state.nativeRoot.host.createFlow('phase4b1-flow', 'phase4b1-1');
    matches(state);
    assert.equal(ctx2ApplicationFlowDebuggerPath(state), 'ctx.flow');
    assert.equal(
      ctx2ApplicationFlowDebuggerPath(state, 'ctx.ui.level.level'),
      'ctx.flow',
      'native Flow identity must not depend on a caller-supplied legacy Page path',
    );
    state.nativeRoot.host.closeFlow();
    matches(state);
    assert.equal(ctx2ApplicationFlowDebuggerPath(state), null);
  } finally {
    state.destroy();
  }
  assert.equal(ctx2ApplicationContextPathExists(state, 'ctx.system'), false);
  assert.equal(ctx2ApplicationUserRole(state), null);
  assert.equal(ctx2ApplicationDeveloperMode(state), false);
  assert.equal(ctx2ApplicationFlowDebuggerPath(state), null);
});

test('existing legacy application read semantics remain intact for isolated oracles', () => {
  const legacy = new ApplicationState('EJS', '1', createMemoryUiStateRuntime());
  try {
    assert.equal(uiApplicationContextPathExists(legacy, 'ctx.system'), true);
    assert.equal(uiApplicationContextPathExists(legacy, 'ctx.nonexistent'), false);
    assert.equal(uiApplicationUserRole(legacy), null);
    assert.equal(uiApplicationFlowDebuggerPath(legacy), null);
    legacy.setRuntimeUser(
      runtimeUserWithoutPlatform(
        { id: 'legacy-4b1', name: 'Legacy', role: 'Admin' },
        legacy.currentPlatformId,
      ),
    );
    assert.equal(uiApplicationUserRole(legacy), 'Admin');
  } finally {
    legacy.destroy();
  }
});
