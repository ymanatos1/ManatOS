/** F1: queued expression warnings belong to their exact EJS Popup instance. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot, SIGN_IN_POPUP } from '@manatos/shared-ui';
import { ContextTreeRuntime } from '@manatos/shared';
import { EjsUiSurfaceManager } from '../dist/components/surfaces/EjsUiSurfaceManager.js';
import { createEjsPopupOwner } from '../dist/components/surfaces/PopupPresenterRuntime.js';

const documentStub = () => {
  const create = () => ({
    style: {},
    children: [],
    open: false,
    setAttribute() {},
    addEventListener() {},
    append(...items) {
      this.children.push(...items);
    },
    remove() {},
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
  });
  return { body: create(), createElement: create, addEventListener() {}, removeEventListener() {} };
};
const withDocument = async (run) => {
  const prior = globalThis.document;
  globalThis.document = documentStub();
  try {
    await run();
  } finally {
    globalThis.document = prior;
  }
};
class FixturePopup {
  constructor(invocation, host) {
    this.invocation = invocation;
    this.host = host;
    this.owner = null;
    this.nativeSurface = null;
  }
  get levelPath() {
    return this.owner?.runtime.levelPath ?? null;
  }
  open() {
    this.owner = createEjsPopupOwner(this.host, SIGN_IN_POPUP, this.invocation);
    this.nativeSurface = this.owner.nativeSurface;
    return {
      name: 'auth.signin',
      instanceId: this.owner.runtime.instanceId,
      levelPath: this.levelPath,
      isOpen: () => this.owner.runtime.isActive ?? true,
      onEvent: this.owner.onEvent,
      setBusy: (value) => this.owner.runtime.setBusy(value),
      setNotice: (value) => this.owner.runtime.setNotice(value),
      setResource: (key, value) => this.owner.runtime.setResource(key, value),
      setResourceStatus: (key, status, error) =>
        this.owner.runtime.setResourceStatus(key, status, error),
      readSignInCredentials: () => null,
      readRegisterCredentials: () => null,
      readResetPasswordCredentials: () => null,
      readChangePasswordCredentials: () => null,
      close: (reason = 'flow', id = null) => this.host.requestClose(reason, id),
    };
  }
  refreshDebuggerControls() {}
  refreshLanguage() {}
  dispose(reason = 'host', actionId = null) {
    if (!this.owner) return;
    try {
      if (this.nativeSurface?.isActive !== false)
        this.owner.runtime.setClosingResult(reason, actionId);
      this.owner.runtime.dispose();
    } finally {
      this.host.closed();
    }
  }
}
const createManager = (owner, alerts) => {
  const args = [owner, () => 'EN'];
  const host =
    owner instanceof Ctx2UiRoot
      ? new EjsUiSurfaceManager(
          ...args,
          undefined,
          undefined,
          undefined,
          () => 100,
          undefined,
          () => false,
          undefined,
          undefined,
          () => null,
          () => [],
          () => ({}),
          { pageContext: () => ({ company: { platforms: [] } }) },
        )
      : new EjsUiSurfaceManager(...args);
  host.definitions.set('auth.signin', (i, h) => new FixturePopup(i, h));
  host.definitions.set('message.alert', (i, h) => {
    alerts.push(i.params?.text);
    return new FixturePopup(i, h);
  });
  return host;
};
const root = () => new Ctx2UiRoot({ clientKind: 'EJS1', clientVersion: '1', runtimeMode: 'test' });
const nativeErrors = (root, handle) =>
  root.context.getNode(`${handle.levelPath}.state.expressionErrors`);

// This fails on unmodified B4: path existence allows the queued A warning under B.
test('F1 native closed A warning never reaches replacement Popup B at the same path', () =>
  withDocument(async () => {
    const native = root(),
      alerts = [];
    let host;
    try {
      host = createManager(native, alerts);
      const a = host.open('auth.signin');
      const oldOwner = host.entries[0].popup.nativeSurface.level;
      nativeErrors(native, a).setValue({ same: 'failure' });
      a.close('host');
      const b = host.open('auth.signin');
      assert.equal(b.levelPath, a.levelPath);
      assert.notStrictEqual(native.context.getNode(b.levelPath), oldOwner);
      await Promise.resolve();
      assert.equal(alerts.length, 0, 'stale A warning must be dropped');
      nativeErrors(native, b).setValue({ same: 'failure' });
      await Promise.resolve();
      assert.equal(alerts.length, 1, 'legitimate B warning must not be poisoned by canceled A');
    } finally {
      host?.destroy();
      native.dispose();
    }
  }));

test('F1 native current warning is shown once despite duplicate event emissions', () =>
  withDocument(async () => {
    const native = root(),
      alerts = [];
    let host;
    try {
      host = createManager(native, alerts);
      const a = host.open('auth.signin');
      const errors = nativeErrors(native, a);
      errors.setValue({ same: 'failure' });
      errors.setValue({ same: 'failure' });
      await Promise.resolve();
      assert.equal(alerts.length, 1);
    } finally {
      host?.destroy();
      native.dispose();
    }
  }));

test('F1 native externally retired owner cannot warn from a reused physical path', () =>
  withDocument(async () => {
    const native = root(),
      alerts = [];
    let host;
    let replacement;
    try {
      host = createManager(native, alerts);
      const a = host.open('auth.signin');
      const old = host.entries[0].popup.nativeSurface.level;
      nativeErrors(native, a).setValue({ same: 'failure' });
      old.delete(); // manager's original entry can still exist in its registry.
      replacement = createEjsPopupOwner({ nativeRoot: native }, SIGN_IN_POPUP, {});
      const open = host.open.bind(host);
      let staleAttempts = 0;
      host.open = (name, ...args) => {
        if (name === 'message.alert') staleAttempts++;
        return open(name, ...args);
      };
      assert.equal(replacement.runtime.levelPath, a.levelPath);
      assert.notStrictEqual(replacement.nativeSurface.level, old);
      await Promise.resolve();
      assert.equal(staleAttempts, 0, 'retired physical owner must not even attempt a stale alert');
      assert.equal(alerts.length, 0);
    } finally {
      replacement?.runtime.dispose();
      try {
        host?.destroy();
      } catch {
        // Teardown is best-effort; preserve the original failure and continue cleanup.
      }
      native.dispose();
    }
  }));

test('F1 live EJS warning manager refuses a legacy tree; historical owner retains its own observer', () =>
  withDocument(async () => {
    const legacy = new ContextTreeRuntime({ ui: {} }),
      alerts = [];
    assert.throws(() => createManager(legacy, alerts), /CTX2 root|owner-bound/i);
    const { observePopupExpressionErrors } = await import('@manatos/shared-ui/legacy-oracle');
    const owner = createEjsPopupOwner({ context: legacy }, SIGN_IN_POPUP, {});
    try {
      const stop = observePopupExpressionErrors(legacy, owner.runtime.levelPath, (w) =>
        alerts.push(w),
      );
      try {
        legacy.set(`${owner.runtime.levelPath}.state.expressionErrors`, { same: 'failure' });
        assert.equal(alerts.length, 1);
      } finally {
        stop();
      }
    } finally {
      owner.runtime.dispose();
    }
  }));

test('F1 failed Alert opening does not consume deduplication for the live warning', () =>
  withDocument(async () => {
    const native = root(),
      alerts = [];
    let host;
    try {
      host = createManager(native, alerts);
      let attempts = 0;
      host.definitions.set('message.alert', () => {
        attempts++;
        throw new Error('temporarily unavailable');
      });
      const a = host.open('auth.signin');
      const errors = nativeErrors(native, a);
      errors.setValue({ same: 'failure' });
      await Promise.resolve();
      assert.equal(attempts, 1);
      assert.equal(host.entries.length, 1);
      host.definitions.set('message.alert', (i, h) => {
        alerts.push(i.params?.text);
        return new FixturePopup(i, h);
      });
      errors.setValue({ same: 'failure' });
      await Promise.resolve();
      assert.equal(alerts.length, 1);
    } finally {
      host?.destroy();
      native.dispose();
    }
  }));
