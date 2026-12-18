/** Phase4B2: preserve original EJS Popup purpose, remove native owner dependency on legacy Popup. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Ctx2UiRoot, SIGN_IN_POPUP } from '@manatos/shared-ui';
import { ContextTreeRuntime } from '@manatos/shared';
import { createEjsPopupOwner } from '../dist/components/surfaces/PopupPresenterRuntime.js';
import { createNativeEjsPopupOwner } from '../dist/components/surfaces/NativePopupOwner.js';
const source = (name) =>
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../src/components/surfaces', name),
    'utf8',
  );
const root = () =>
  new Ctx2UiRoot({ clientKind: 'phase4b2', clientVersion: '1', runtimeMode: 'test' });

test('4B2 native-only Popup factory exists and never imports legacy CTX/UiPopupRuntime', () => {
  const native = source('NativePopupOwner.ts');
  const types = source('PopupPresentationContracts.ts');
  assert.match(native, /createNativeEjsPopupOwner/);
  assert.doesNotMatch(
    native + types,
    /\bContextTreeRuntime\b|\bUiPopupRuntime\b|application-state/,
  );
  assert.match(types, /Pick<\s*Ctx2UiPopupRuntime/);
});

test('4B2 dual compatibility factory delegates only the native branch to the native factory', () => {
  const facade = source('PopupPresenterRuntime.ts');
  assert.match(facade, /createNativeEjsPopupOwner\(/);
  assert.match(facade, /new UiPopupRuntime\(/);
  assert.match(facade, /hasLegacy === hasNative/);
});

test('4B2 native-only factory owns one physical root Popup and never stores credential values', () => {
  const ctx = root();
  let popup;
  try {
    popup = createNativeEjsPopupOwner(ctx, SIGN_IN_POPUP, { events: { signin: 'submitted' } });
    assert.strictEqual(popup.nativeSurface?.level, ctx.context.getNode('ctx.ui.level'));
    assert.equal(popup.runtime.levelPath, 'ctx.ui.level');
    popup.runtime.setFieldValue('identity', 'ada', true);
    popup.runtime.setSensitiveFacts('password', { valid: true, present: true, length: 9 });
    assert.equal(popup.runtime.level.state.actions.signin, true);
    assert.equal(popup.runtime.level.data.fields.password.value, undefined);
    assert.equal(ctx.context.getNode('ctx.ui.level.data.fields.password.value'), null);
  } finally {
    popup?.runtime.dispose();
    ctx.dispose();
  }
});

test('4B2 native-only factory preserves exact nested parent, foreign-root rejection and child-first disposal', () => {
  const ctx = root(),
    foreign = root();
  let parent, child;
  try {
    parent = createNativeEjsPopupOwner(ctx, SIGN_IN_POPUP, {});
    assert.throws(
      () => createNativeEjsPopupOwner(foreign, SIGN_IN_POPUP, {}, parent.nativeSurface),
      /foreign|different|belongs/i,
    );
    child = createNativeEjsPopupOwner(ctx, SIGN_IN_POPUP, {}, parent.nativeSurface);
    assert.strictEqual(ctx.context.getNode('ctx.ui.level.level'), child.nativeSurface.level);
    assert.throws(() => parent.runtime.dispose(), /child|nested/i);
    child.runtime.dispose();
    parent.runtime.dispose();
    assert.equal(ctx.context.getNode('ctx.ui.level'), null);
  } finally {
    if (child?.nativeSurface?.isActive) child.runtime.dispose();
    if (parent?.nativeSurface?.isActive) parent.runtime.dispose();
    ctx.dispose();
    foreign.dispose();
  }
});

test('4B2 original Flow event and disposal semantics remain unchanged on native-only factory', () => {
  const ctx = root();
  let owner;
  try {
    owner = createNativeEjsPopupOwner(ctx, SIGN_IN_POPUP, { events: { signin: 'submitted' } });
    const events = [];
    owner.onEvent((name, path, level) =>
      events.push({ name, path, reason: level.control.result.reason }),
    );
    owner.runtime.notifyShown();
    owner.runtime.setFieldValue('identity', 'ada', true);
    owner.runtime.setSensitiveFacts('password', { valid: true, present: true });
    owner.runtime.requestAction('signin');
    owner.runtime.setClosingResult('flow');
    owner.runtime.dispose();
    assert.deepEqual(
      events.map((x) => x.name),
      ['shown', 'submitted', 'disposing'],
    );
    assert.ok(events.every((x) => x.path === 'ctx.ui.level'));
    assert.deepEqual(
      events.map((x) => x.reason),
      [null, 'action', 'flow'],
    );
    assert.equal(ctx.context.getNode('ctx.ui.level'), null);
  } finally {
    if (owner?.nativeSurface?.isActive) owner.runtime.dispose();
    ctx.dispose();
  }
});

test('4B2 original EJS facade legacy branch preserves its own raw owner and exact-root exclusion', () => {
  const context = new ContextTreeRuntime({ ui: {} }),
    ctx = root();
  try {
    assert.throws(() => createEjsPopupOwner({}, SIGN_IN_POPUP, {}), /exactly one/i);
    assert.throws(
      () => createEjsPopupOwner({ context, nativeRoot: ctx }, SIGN_IN_POPUP, {}),
      /exactly one/i,
    );
    assert.equal(ctx.context.getNode('ctx.ui.level'), null);
    const legacy = createEjsPopupOwner({ context }, SIGN_IN_POPUP, {});
    assert.strictEqual(context.get('ctx.ui.level'), legacy.runtime.level);
    assert.equal(legacy.nativeSurface, null);
    legacy.runtime.dispose();
    assert.equal(context.get('ctx.ui.level'), undefined);
  } finally {
    ctx.dispose();
  }
});
