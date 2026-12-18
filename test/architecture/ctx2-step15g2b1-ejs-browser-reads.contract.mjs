/** Step 15G2B1: EJS1 first-party *read-only* migration, without live root cutover. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ApplicationState } from '../../shared.UI/dist/application-state.js';
import { Ctx2ApplicationState } from '../../shared.UI/dist/runtime/ctx2-application-state.js';
import { createMemoryUiStateRuntime } from '../../shared.UI/dist/state/ui-state-runtime.js';
import { runtimeUserWithoutPlatform } from '../../shared.UI/dist/authorization/ui-authorization.js';
import {
  uiApplicationContextPathExists,
  uiApplicationUserRole,
  uiApplicationDeveloperMode,
  uiApplicationFlowDebuggerPath,
} from '../../shared.UI/dist/runtime/ui-application-context-reads.js';

const create = (Cls) => new Cls('EJS', '1', createMemoryUiStateRuntime());
const identity = { id: 'g2b-owner', name: 'B owner', role: 'Admin' };

for (const Cls of [ApplicationState, Ctx2ApplicationState]) {
  const ownerName = Cls.name;
  test(`${ownerName}: anonymous browser reads are read-only and conservative`, () => {
    const state = create(Cls);
    const revision = state.context.getRevision?.();
    try {
      assert.equal(
        uiApplicationDeveloperMode(state),
        Cls === Ctx2ApplicationState
          ? state.context.getNode('ctx.system.runtime.developerMode')?.getValue() === true
          : state.context.get('ctx.system.runtime.developerMode') === true,
      );
      assert.equal(uiApplicationUserRole(state), null);
      assert.equal(uiApplicationFlowDebuggerPath(state), null);
      assert.equal(uiApplicationContextPathExists(state, 'ctx.system'), true);
      assert.equal(uiApplicationContextPathExists(state, 'ctx.nonexistent'), false);
      assert.equal(state.context.getRevision?.(), revision, 'reading cannot publish CTX changes');
    } finally {
      state.destroy();
    }
  });
  test(`${ownerName}: same Admin and logout projection as EJS1 legacy`, () => {
    const state = create(Cls);
    try {
      state.setRuntimeUser(runtimeUserWithoutPlatform(identity, state.currentPlatformId));
      assert.equal(uiApplicationUserRole(state), 'Admin');
      assert.equal(
        uiApplicationDeveloperMode(state),
        Cls === Ctx2ApplicationState
          ? state.context.getNode('ctx.system.runtime.developerMode')?.getValue() === true
          : state.context.get('ctx.system.runtime.developerMode') === true,
      );
      state.setRuntimeUser(null);
      assert.equal(uiApplicationUserRole(state), null);
    } finally {
      state.destroy();
    }
  });
}

test('Native existence is physical: present undefined node differs from absent path', () => {
  const native = create(Ctx2ApplicationState),
    legacy = create(ApplicationState);
  try {
    const node = native.context.getNode('ctx.system').addChild('browserReadProbe', undefined);
    assert.equal(uiApplicationContextPathExists(native, node.getPath()), true);
    assert.equal(uiApplicationContextPathExists(native, 'ctx.system.noSuchProbe'), false);
    assert.equal(uiApplicationContextPathExists(legacy, 'ctx.system.browserReadProbe'), false);
    assert.equal(node.getValue(), undefined);
  } finally {
    native.destroy();
    legacy.destroy();
  }
});

test('Native reads use actual developerMode leaf and not parent own-value object', () => {
  const native = create(Ctx2ApplicationState),
    legacy = create(ApplicationState);
  try {
    const value = native.context.getNode('ctx.system.runtime.developerMode');
    assert.ok(value);
    value.setValue(true);
    legacy.context.set('ctx.system.runtime.developerMode', true);
    assert.equal(uiApplicationDeveloperMode(native), true);
    assert.equal(uiApplicationDeveloperMode(legacy), true);
    value.setValue(false);
    assert.equal(uiApplicationDeveloperMode(native), false);
  } finally {
    native.destroy();
    legacy.destroy();
  }
});

test('Native active Flow debugger uses ctx.flow; completed Flow has no active title', () => {
  const native = create(Ctx2ApplicationState);
  try {
    assert.equal(uiApplicationFlowDebuggerPath(native), null);
    native.nativeRoot.host.createFlow('g2b-read', 'flow-1');
    assert.equal(uiApplicationFlowDebuggerPath(native), 'ctx.flow');
    assert.equal(
      uiApplicationFlowDebuggerPath(native, 'ctx.ui.level.level'),
      'ctx.flow',
      'native Flow is never a synthetic child under the Entry Page',
    );
    native.nativeRoot.host.closeFlow();
    assert.equal(uiApplicationFlowDebuggerPath(native), null);
  } finally {
    native.destroy();
  }
});

test('Browser helper does not confuse separate native owners or stale user after logout', () => {
  const a = create(Ctx2ApplicationState),
    b = create(Ctx2ApplicationState);
  try {
    a.setRuntimeUser(runtimeUserWithoutPlatform(identity, a.currentPlatformId));
    assert.equal(uiApplicationUserRole(a), 'Admin');
    assert.equal(uiApplicationUserRole(b), null);
    a.setRuntimeUser(null);
    assert.equal(uiApplicationUserRole(a), null);
    assert.equal(uiApplicationUserRole(b), null);
  } finally {
    a.destroy();
    b.destroy();
  }
});

test('EJS1 first-party browser reads do not call the legacy raw-tree API directly', () => {
  const source = readFileSync(new URL('../../ui.EJS1/src/browser.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\bstate\.context\.(?:get|root)\s*\(/);
});

test('Native browser privilege/path reads deny access throughout in-progress user publication', () => {
  const state = create(Ctx2ApplicationState);
  let interim = 0;
  const stop = state.context.subscribe(() => {
    if (state.nativeRoot.isReady) return;
    interim++;
    assert.equal(uiApplicationUserRole(state), null);
    assert.equal(uiApplicationDeveloperMode(state), false);
    assert.equal(uiApplicationContextPathExists(state, 'ctx.system'), false);
    assert.equal(uiApplicationFlowDebuggerPath(state), null);
  });
  try {
    state.setRuntimeUser(runtimeUserWithoutPlatform(identity, state.currentPlatformId));
    state.setRuntimeUser(null);
    assert.ok(interim > 0, 'real user structural publication must exercise readiness gate');
  } finally {
    stop();
    state.destroy();
  }
});

test('EJS1 Page Flow-reveal uses native Flow ownership, not a constructed legacy path', () => {
  const source = readFileSync(new URL('../../ui.EJS1/src/browser.ts', import.meta.url), 'utf8');
  assert.match(source, /data-surface-action="reveal-page-flow"/);
  const handler = source.slice(source.indexOf('data-surface-action="reveal-page-flow"'));
  assert.match(handler, /uiApplicationFlowDebuggerPath\(/);
  assert.doesNotMatch(handler.slice(0, 350), /\.level`\.flow|\}\.flow`/);
});
