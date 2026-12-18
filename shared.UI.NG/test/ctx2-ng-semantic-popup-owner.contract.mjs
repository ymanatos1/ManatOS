import test from 'node:test';
import {
  awaitVerificationStep,
  verificationTimeouts,
} from '../../shared/test/support/verification-timeouts.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  Ctx2UiRoot,
  Ctx2UiSurfaceRuntime,
  Ctx2UiPopupRuntime,
  FlowRunner,
  SIGN_IN_POPUP,
} from '../../shared.UI/dist/index.js';
import { NgNativePopupParents } from '../dist/runtime/surfaces/ng-native-popup-parents.js';
import {
  bindNgNativeSemanticPopupOwner,
  nativePopupPresentationValue,
  disposeRetiredNgNativeSemanticPopup,
} from '../dist/runtime/surfaces/ng-native-semantic-popup-owner.js';
import { runtimeUserWithoutPlatform } from '../../shared.UI/dist/authorization/ui-authorization.js';
const opts = { clientKind: 'NG', clientVersion: '1', runtimeMode: 'test' };
const source = (p) => readFileSync(new URL('../src/' + p, import.meta.url), 'utf8');
const tick = () => new Promise((resolve) => queueMicrotask(resolve));
function fixture() {
  const root = new Ctx2UiRoot(opts);
  const parent = new Ctx2UiSurfaceRuntime(
    root,
    { host: 'page', kind: 'test-page', instanceId: 'page' },
    (nodes) => {
      nodes.control
        .addChild('invocation', undefined, null, 'ui-invocation')
        .populate({ params: {}, events: {}, allowXClosure: true, allowBackdropClosure: false });
      nodes.control.addChild('result', undefined, null, 'ui-result');
    },
  );
  const parents = new NgNativePopupParents(root);
  const stopParent = parents.register(parent);
  return {
    root,
    parent,
    parents,
    done() {
      stopParent();
      parents.dispose();
      parent.dispose();
      root.dispose();
    },
  };
}
test('G3B3D exact physical popup, same-root child, and idempotent registration', () => {
  const x = fixture();
  let popup;
  let owner;
  try {
    assert.equal(x.parents.requireDeepestAvailable(), x.parent);
    popup = new Ctx2UiPopupRuntime(x.root, SIGN_IN_POPUP, { parent: x.parent });
    let retired = 0;
    owner = bindNgNativeSemanticPopupOwner(x.root, x.parent, popup, x.parents, () => retired++);
    assert.equal(owner.isCurrent(), true);
    assert.equal(x.parents.isCurrent(popup.surface), true);
    assert.equal(popup.levelPath, x.parent.levelPath + '.level');
    assert.equal(x.parents.requireDeepestAvailable(), popup.surface);
    assert.throws(() =>
      bindNgNativeSemanticPopupOwner(x.root, x.parent, popup, x.parents, () => {}),
    );
    assert.equal(retired, 0);
  } finally {
    owner?.stop();
    popup?.dispose();
    x.done();
  }
});
test('G3B3D rejects unregistered and foreign physical owners without adding native nodes', () => {
  const a = fixture(),
    b = fixture();
  let popup;
  try {
    popup = new Ctx2UiPopupRuntime(a.root, SIGN_IN_POPUP, { parent: a.parent });
    assert.throws(() =>
      bindNgNativeSemanticPopupOwner(b.root, b.parent, popup, b.parents, () => {}),
    );
    a.parents.dispose();
    assert.throws(() =>
      bindNgNativeSemanticPopupOwner(a.root, a.parent, popup, a.parents, () => {}),
    );
  } finally {
    popup?.dispose();
    a.done();
    b.done();
  }
});
test('G3B3D pre-delete only schedules cleanup; old owner does not revoke replacement', async () => {
  const x = fixture();
  let popup, owner, successor, successorOwner;
  let retired = 0;
  let inDelete = false;
  try {
    popup = new Ctx2UiPopupRuntime(x.root, SIGN_IN_POPUP, { parent: x.parent });
    owner = bindNgNativeSemanticPopupOwner(x.root, x.parent, popup, x.parents, () => {
      assert.equal(inDelete, false);
      retired++;
    });
    const stop = x.root.context.subscribe(
      popup.surface.level,
      'deleting',
      () => {
        inDelete = true;
        inDelete = false;
      },
      { includeDescendants: false },
    );
    popup.dispose();
    stop();
    await tick();
    await tick();
    assert.equal(retired, 1);
    assert.equal(owner.isCurrent(), false);
    successor = new Ctx2UiPopupRuntime(x.root, SIGN_IN_POPUP, { parent: x.parent });
    successorOwner = bindNgNativeSemanticPopupOwner(
      x.root,
      x.parent,
      successor,
      x.parents,
      () => {},
    );
    owner.stop();
    assert.equal(successorOwner.isCurrent(), true);
  } finally {
    successorOwner?.stop();
    successor?.dispose();
    owner?.stop();
    popup?.dispose();
    x.done();
  }
});
test('G3B3D same-principal refresh preserves an attached native Popup', async () => {
  const x = fixture();
  let popup, owner;
  let retired = 0;
  try {
    popup = new Ctx2UiPopupRuntime(x.root, SIGN_IN_POPUP, { parent: x.parent });
    owner = bindNgNativeSemanticPopupOwner(x.root, x.parent, popup, x.parents, () => retired++);
    assert.equal(owner.isCurrent(), true);
    x.root.setUser(null);
    assert.equal(x.root.context.getNode(popup.levelPath), popup.surface.level);
    assert.equal(owner.isCurrent(), true);
    await tick();
    await tick();
    assert.equal(retired, 0, 'same-principal refresh does not retire a live Popup');
  } finally {
    owner?.stop();
    popup?.dispose();
    x.done();
  }
});
test('G3B3D real native FlowRunner -> native Popup owner -> presentation events -> Flow disposal', async () => {
  const x = fixture();
  let popup = null;
  let owner = null;
  let disposedEvents = 0;
  const api = {
    execute: async (fn) => fn(),
    get: async () => ({ providers: [] }),
    externalHostAvailability: async () => ({ enabled: false }),
  };
  const surfaces = {
    open(name, invocation) {
      assert.equal(name, 'auth.signin');
      assert.equal(
        x.root.context.getNode('ctx.flow.steps.openSignInPopup.control.status')?.getValue(),
        'running',
      );
      popup = new Ctx2UiPopupRuntime(x.root, SIGN_IN_POPUP, {
        parent: x.parents.requireDeepestAvailable(),
        invocation,
      });
      owner = bindNgNativeSemanticPopupOwner(x.root, x.parent, popup, x.parents, () => {});
      return {
        name,
        levelPath: popup.levelPath,
        instanceId: popup.instanceId,
        onEvent: (fn) =>
          popup.onPresentationEvent((event, path, level) => {
            if (event === 'disposing') disposedEvents++;
            fn(event, path, level);
          }),
        isOpen: () => owner.isCurrent(),
        setBusy: (value) => {
          if (owner.isCurrent()) popup.setBusy(value);
        },
        setNotice: (value) => {
          if (owner.isCurrent()) popup.setNotice(value);
        },
        setResource: (key, value) => {
          if (owner.isCurrent()) popup.setResource(key, value);
        },
        setResourceStatus: (key, status, error) => {
          if (owner.isCurrent()) popup.setResourceStatus(key, status, error);
        },
        readSignInCredentials: () => null,
        readRegisterCredentials: () => null,
        readResetPasswordCredentials: () => null,
        readChangePasswordCredentials: () => null,
        close: (reason) => {
          if (!owner.isCurrent()) return;
          popup.setClosingResult(reason ?? 'flow');
          popup.dispose();
          owner.stop();
        },
      };
    },
    withBusy: async (fn) => fn(),
  };
  const flow = new FlowRunner(x.root, surfaces, api, {});
  try {
    const running = flow.run('auth.signin');
    for (let n = 0; n < 12 && !popup; n++) await tick();
    assert.ok(popup);
    const physical = popup.surface.level;
    assert.strictEqual(x.root.context.getNode(popup.levelPath), physical);
    popup.notifyShown();
    for (let n = 0; n < 12; n++) await tick();
    assert.equal(
      x.root.context.getNode('ctx.flow.steps.openSignInPopup.control.status')?.getValue(),
      'waiting',
    );
    assert.deepEqual(popup.level.data.resources.runtime.externalAuthProviders, []);
    assert.equal(popup.level.state.externalAuthProviders.status, 'ready');
    popup.setClosingResult('flow');
    popup.dispose();
    owner.stop();
    await running;
    assert.ok(disposedEvents >= 1);
    assert.equal(x.root.context.getNode('ctx.flow')?.getValue(), null);
    assert.equal(x.root.context.getNode(popup.levelPath), null);
  } finally {
    owner?.stop();
    popup?.dispose();
    x.done();
  }
});
test('G3B3D original Angular popup and Flow integration cannot instantiate the legacy CTX on native path', () => {
  const manager = source('runtime/surfaces/uiSurfaceManager.ts');
  const base = source('components/common/popups/PopupBase.ts');
  const adapter = source('components/surfaces/PopupContext.ts');
  assert.match(manager, /bindNgNativeSemanticPopupOwner/);
  assert.match(manager, /requireDeepestAvailable\(/);
  assert.match(manager, /observeCtx2PopupExpressionErrors/);
  assert.match(manager, /nativeParent === parent/);
  assert.match(base, /new Ctx2UiPopupRuntime/);
  assert.match(base, /nativeOwnerBinder/);
  assert.match(adapter, /onPresentationEvent/);
  assert.match(base, /requestFlowDebugger/);
  assert.doesNotMatch(manager, /closeDescendants\(/);
  assert.doesNotMatch(base, /\bUiPopupRuntime\b/);
  assert.doesNotMatch(adapter, /\bUiPopupRuntime\b/);
  assert.match(source('components/common/popups/Popup.html'), /manatos-popup-body-outlet/);
  assert.match(
    readFileSync(new URL('../../ui.NG1/src/app/app.component.ts', import.meta.url), 'utf8'),
    /new\s+Ctx2ApplicationState\s*\(/,
  );
});

test('G3B3D actual CTX2 company static presentation retains live array shape and current platform', () => {
  const x = fixture();
  try {
    const physical = x.root.context.getNode('ctx.company');
    const projected = nativePopupPresentationValue(physical);
    assert.ok(Array.isArray(projected.platforms));
    assert.ok(Array.isArray(projected.primaryNavigation));
    assert.ok(Array.isArray(projected.navigation));
    assert.ok(Array.isArray(projected.subsystems));
    assert.ok(projected.platforms.find((item) => item.id === projected.currentPlatform));
    assert.equal(projected.currentPlatform, x.root.currentPlatformId);
    assert.notStrictEqual(projected.platforms, physical.getNode('.platforms').getValue());
    assert.match(
      source('components/common/popups/PopupBase.ts'),
      /nativePopupPresentationValue\(\s*native\.context/,
    );
  } finally {
    x.done();
  }
});
test('G3B3D real user projection asynchronously retires original Angular owner without CTX mutation in observer', async () => {
  const x = fixture();
  let popup,
    owner,
    retired = 0;
  try {
    popup = new Ctx2UiPopupRuntime(x.root, SIGN_IN_POPUP, { parent: x.parent });
    owner = bindNgNativeSemanticPopupOwner(x.root, x.parent, popup, x.parents, () => {
      retired++;
    });
    const formerLevel = popup.surface.level;
    x.root.setUser(
      runtimeUserWithoutPlatform(
        { id: 'identity', name: 'User', role: 'Admin' },
        x.root.currentPlatformId,
      ),
    );
    assert.equal(owner.isCurrent(), false);
    assert.equal(
      x.root.context.getNode(popup.levelPath),
      null,
      'old session must not leave a live Popup',
    );
    assert.equal(formerLevel.getParent(), null);
    await tick();
    await tick();
    assert.equal(retired, 1);
  } finally {
    owner?.stop();
    popup?.dispose();
    x.done();
  }
});

test('G3B3D expired generation removes exact physical native owner only after notification', async () => {
  const x = fixture();
  let popup, owner;
  let events = 0;
  try {
    popup = new Ctx2UiPopupRuntime(x.root, SIGN_IN_POPUP, { parent: x.parent });
    popup.onPresentationEvent((event) => {
      if (event === 'disposing') events++;
    });
    owner = bindNgNativeSemanticPopupOwner(x.root, x.parent, popup, x.parents, () =>
      disposeRetiredNgNativeSemanticPopup(x.root, x.parent, popup, () => {}),
    );
    const formerLevel = popup.surface.level;
    x.root.setUser(
      runtimeUserWithoutPlatform(
        { id: 'new', name: 'New', role: 'Admin' },
        x.root.currentPlatformId,
      ),
    );
    assert.equal(owner.isCurrent(), false);
    assert.equal(
      x.root.context.getNode(popup.levelPath),
      null,
      'physical session must retire synchronously',
    );
    assert.equal(formerLevel.getParent(), null);
    await tick();
    await tick();
    assert.equal(events, 1, 'FlowRunner observes exactly one original disposing event');
  } finally {
    owner?.stop();
    popup?.dispose();
    x.done();
  }
});
test('G3B3D child-first retired nested semantic popup cleanup is physical and exactly once', async () => {
  const x = fixture();
  let outer, inner, outerOwner, innerOwner;
  let events = [];
  try {
    outer = new Ctx2UiPopupRuntime(x.root, SIGN_IN_POPUP, { parent: x.parent });
    outerOwner = bindNgNativeSemanticPopupOwner(x.root, x.parent, outer, x.parents, () =>
      disposeRetiredNgNativeSemanticPopup(x.root, x.parent, outer, () =>
        disposeRetiredNgNativeSemanticPopup(x.root, outer.surface, inner, () => {}),
      ),
    );
    inner = new Ctx2UiPopupRuntime(x.root, SIGN_IN_POPUP, { parent: outer.surface });
    innerOwner = bindNgNativeSemanticPopupOwner(x.root, outer.surface, inner, x.parents, () =>
      disposeRetiredNgNativeSemanticPopup(x.root, outer.surface, inner, () => {}),
    );
    outer.onPresentationEvent((event) => {
      if (event === 'disposing') events.push('outer');
    });
    inner.onPresentationEvent((event) => {
      if (event === 'disposing') events.push('inner');
    });
    x.root.setUser(
      runtimeUserWithoutPlatform(
        { id: 'new', name: 'New', role: 'Admin' },
        x.root.currentPlatformId,
      ),
    );
    await tick();
    await tick();
    await tick();
    assert.deepEqual(events, ['inner', 'outer']);
    assert.equal(x.root.context.getNode(outer.levelPath), null);
    assert.equal(x.root.context.getNode(inner.levelPath), null);
  } finally {
    innerOwner?.stop();
    outerOwner?.stop();
    inner?.dispose();
    outer?.dispose();
    x.done();
  }
});
test('G3B3D original sign-in Flow completes when session changes before popup close', async () => {
  const x = fixture();
  let popup = null,
    owner = null;
  let disposed = 0;
  const user = runtimeUserWithoutPlatform(
    { id: 'new', name: 'New', role: 'Admin' },
    x.root.currentPlatformId,
  );
  const api = {
    execute: async (fn) => fn(),
    get: async () => ({ providers: [] }),
    externalHostAvailability: async () => ({ enabled: false }),
    signIn: async () => user,
  };
  const session = { signedIn: async (value) => x.root.setUser(value) };
  const surfaces = {
    open(name, invocation) {
      assert.equal(name, 'auth.signin');
      popup = new Ctx2UiPopupRuntime(x.root, SIGN_IN_POPUP, { parent: x.parent, invocation });
      owner = bindNgNativeSemanticPopupOwner(x.root, x.parent, popup, x.parents, () =>
        disposeRetiredNgNativeSemanticPopup(x.root, x.parent, popup, () => {}),
      );
      return {
        name,
        levelPath: popup.levelPath,
        instanceId: popup.instanceId,
        onEvent: (fn) =>
          popup.onPresentationEvent((event, path, level) => {
            if (event === 'disposing') disposed++;
            fn(event, path, level);
          }),
        isOpen: () => owner.isCurrent(),
        setBusy: (value) => {
          if (owner.isCurrent()) popup.setBusy(value);
        },
        setNotice: (value) => {
          if (owner.isCurrent()) popup.setNotice(value);
        },
        setResource: (key, value) => {
          if (owner.isCurrent()) popup.setResource(key, value);
        },
        setResourceStatus: (key, status, error) => {
          if (owner.isCurrent()) popup.setResourceStatus(key, status, error);
        },
        readSignInCredentials: () =>
          owner.isCurrent() ? { identity: 'new', password: 'private' } : null,
        readRegisterCredentials: () => null,
        readResetPasswordCredentials: () => null,
        readChangePasswordCredentials: () => null,
        close: (reason) => {
          if (!owner.isCurrent()) return;
          popup.setClosingResult(reason ?? 'flow');
          popup.dispose();
          owner.stop();
        },
      };
    },
    withBusy: async (fn) => fn(),
  };
  const flow = new FlowRunner(x.root, surfaces, api, session);
  try {
    const running = flow.run('auth.signin');
    for (let n = 0; n < 20 && !popup; n++) await tick();
    assert.ok(popup);
    popup.setFieldValue('identity', 'new', true);
    popup.setSensitiveFacts('password', {
      valid: true,
      present: true,
      length: 7,
      lengthValid: true,
      hasAlpha: true,
      hasNumber: true,
      hasSymbol: true,
      matches: true,
    });
    assert.equal(popup.level.state.rules.canSubmit, true);
    popup.notifyShown();
    for (let n = 0; n < 15; n++) await tick();
    popup.requestSurfaceAction('signin');
    await awaitVerificationStep(
      running,
      'Sign-in Flow blocked after session switch',
      verificationTimeouts.test,
    );
    assert.equal(disposed, 1);
    assert.equal(x.root.context.getNode(popup.levelPath), null);
    assert.equal(x.root.context.getNode('ctx.flow')?.getValue(), null);
  } finally {
    owner?.stop();
    popup?.dispose();
    x.done();
  }
});

test('G3B3D late retirement cleanup never deletes a successor at the same CTX path', () => {
  const x = fixture();
  let old, successor, oldOwner, newOwner;
  try {
    old = new Ctx2UiPopupRuntime(x.root, SIGN_IN_POPUP, { parent: x.parent });
    oldOwner = bindNgNativeSemanticPopupOwner(x.root, x.parent, old, x.parents, () => {});
    old.dispose();
    successor = new Ctx2UiPopupRuntime(x.root, SIGN_IN_POPUP, { parent: x.parent });
    newOwner = bindNgNativeSemanticPopupOwner(x.root, x.parent, successor, x.parents, () => {});
    assert.equal(
      disposeRetiredNgNativeSemanticPopup(x.root, x.parent, old, () => {
        throw new Error('old child cleanup invoked');
      }),
      false,
    );
    assert.strictEqual(x.root.context.getNode(successor.levelPath), successor.surface.level);
    assert.equal(newOwner.isCurrent(), true);
  } finally {
    newOwner?.stop();
    successor?.dispose();
    oldOwner?.stop();
    old?.dispose();
    x.done();
  }
});
