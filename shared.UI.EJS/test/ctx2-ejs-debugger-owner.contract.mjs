import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Ctx2ApplicationState, createTransientUiStateRuntime } from '../../shared.UI/dist/index.js';
import { ApplicationState } from '@manatos/shared-ui/legacy-oracle';
import { resolveEjsDebuggerContext } from '../dist/components/debugger/Debugger.js';

function native() {
  return new Ctx2ApplicationState('EJS', '1', createTransientUiStateRuntime());
}
function legacy() {
  return new ApplicationState('EJS', '1', createTransientUiStateRuntime());
}

test('G2: native EJS debugger resolves the exact owner CTX2, not a legacy copy', () => {
  const state = native();
  try {
    const viewer = resolveEjsDebuggerContext(state);
    assert.equal(viewer.ctx2, state.context);
    assert.equal(viewer.revision, state.context.getRevision());
    assert.equal(viewer.describe('ctx')?.kind, 'context-root');
    assert.equal(viewer.describe('ctx.company')?.kind, 'company-context');
    assert.equal(viewer.get('ctx.company.currentPlatform'), state.currentPlatformId);
    assert.equal(viewer.ctx2.getNode('ctx'), state.nativeRoot.context.getNode('ctx'));
  } finally {
    state.destroy();
  }
});

test('G2: native debugger uses the single CTX2 event authority and retains live identity', () => {
  const state = native();
  try {
    const viewer = resolveEjsDebuggerContext(state);
    const events = [];
    const stop = viewer.subscribe((change) => events.push(change), {
      path: 'ctx.system.auditProbe',
      recursive: false,
    });
    const system = state.context.getNode('ctx.system');
    const probe = system.addChild('auditProbe', 1);
    assert.equal(viewer.get('ctx.system.auditProbe'), 1);
    probe.setValue(2);
    assert.equal(viewer.get('ctx.system.auditProbe'), 2);
    assert.equal(viewer.describe('ctx.system.auditProbe')?.path, probe.getPath());
    assert.ok(events.some((e) => e.paths.includes('ctx.system.auditProbe')));
    const count = events.length;
    stop();
    probe.setValue(3);
    assert.equal(events.length, count);
  } finally {
    state.destroy();
  }
});

test('G2: EJS production debugger rejects the historical application owner', () => {
  const state = legacy();
  try {
    assert.throws(() => resolveEjsDebuggerContext(state), /CTX2|native/i);
    // Legacy context remains available to independent historical differential tests.
    assert.equal(state.context.get('ctx.company.currentPlatform'), state.currentPlatformId);
  } finally {
    state.destroy();
  }
});

test('G2: two native browser owners remain isolated on teardown', () => {
  const a = native(),
    b = native();
  try {
    const va = resolveEjsDebuggerContext(a);
    const vb = resolveEjsDebuggerContext(b);
    assert.notEqual(va.ctx2, vb.ctx2);
    a.context.getNode('ctx.system').addChild('onlyA', 'A');
    assert.equal(va.get('ctx.system.onlyA'), 'A');
    assert.equal(vb.get('ctx.system.onlyA'), undefined);
    a.destroy();
    assert.equal(b.nativeRoot.isReady, true);
    assert.equal(vb.get('ctx.company.currentPlatform'), b.currentPlatformId);
  } finally {
    a.destroy();
    b.destroy();
  }
});

test('G2: modern EJS Vitest debugger fixtures use the native owner, not the historical oracle', () => {
  for (const filename of ['debugger-parity.test.ts', 'debugger.test.ts']) {
    const source = readFileSync(new URL(`./${filename}`, import.meta.url), 'utf8');
    assert.match(source, /new Ctx2ApplicationState\(/, filename);
    assert.doesNotMatch(
      source,
      /new ApplicationState\(|new ContextTreeRuntime\s*[<(]|Object\.defineProperty\(state,\s*['"]context/,
      filename,
    );
  }
});
