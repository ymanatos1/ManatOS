/** Step 15G2D — existing EJS manager with ONE native owner, no live frontend cutover. */
import test from 'node:test';
import { verificationTimeouts } from '../../shared/test/support/verification-timeouts.mjs';
import assert from 'node:assert/strict';
import {
  Ctx2UiRoot,
  Ctx2UiSurfaceRuntime,
  SIGN_IN_POPUP,
  FlowRunner,
  runtimeUserWithoutPlatform,
} from '@manatos/shared-ui';
import { ContextTreeRuntime } from '@manatos/shared';
import { EjsUiSurfaceManager } from '../dist/components/surfaces/EjsUiSurfaceManager.js';
import { createEjsPopupOwner } from '../dist/components/surfaces/PopupPresenterRuntime.js';

const root = () => new Ctx2UiRoot({ clientKind: 'EJS1', clientVersion: '1', runtimeMode: 'test' });
const documentStub = () => {
  const create = () => ({
    style: {},
    children: [],
    open: false,
    setAttribute() {},
    addEventListener() {},
    append(...xs) {
      this.children.push(...xs);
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
const withDocument = async (fn) => {
  const prior = globalThis.document;
  globalThis.document = documentStub();
  try {
    return await fn();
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
    this.credentials = null;
  }
  get levelPath() {
    return this.owner?.runtime.levelPath ?? null;
  }
  open() {
    this.owner = createEjsPopupOwner(this.host, SIGN_IN_POPUP, this.invocation);
    this.nativeSurface = this.owner.nativeSurface;
    if (this.invocation.params?.injectWarning) {
      const ctx = this.host.nativeRoot?.context;
      if (ctx)
        ctx
          .getNode(this.levelPath + '.state.expressionErrors')
          ?.setValue({ failed: 'expected warning' });
    }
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
      readSignInCredentials: () => this.credentials,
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
      if (this.owner.runtime.isActive) this.owner.runtime.setClosingResult(reason, actionId);
      this.owner.runtime.dispose();
    } finally {
      this.host.closed();
    }
  }
}
function manager(native, extra = {}) {
  const owner = new EjsUiSurfaceManager(
    native,
    () => 'EN',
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
    { pageContext: () => ({ company: { platforms: [] } }), ...extra },
  );
  owner.definitions.set('auth.signin', (invocation, host) => new FixturePopup(invocation, host));
  return owner;
}

test('15G2D native EJS manager uses the actual root exclusively, not legacy ContextTreeRuntime', () =>
  withDocument(() => {
    const native = root();
    let host;
    try {
      host = manager(native);
      const surface = host.open('auth.signin', { events: { signin: 'submitted' } });
      assert.strictEqual(
        native.context.getNode('ctx.ui.level'),
        host.entries[0].popup.nativeSurface.level,
      );
      assert.equal(surface.levelPath, 'ctx.ui.level');
      assert.equal(host.context, native);
      surface.close('host');
      assert.equal(native.context.getNode('ctx.ui.level'), null);
    } finally {
      host?.destroy();
      native.dispose();
    }
  }));

test('15G2D native EJS manager rejects missing native page context before DOM or root publication', () =>
  withDocument(() => {
    const native = root();
    try {
      assert.throws(
        () => new EjsUiSurfaceManager(native, () => 'EN'),
        /page context|native.*context/i,
      );
      assert.equal(native.context.getNode('ctx.ui.level'), null);
    } finally {
      native.dispose();
    }
  }));

test('15G2D native manager preserves nested physical ownership and child-first host close', () =>
  withDocument(() => {
    const native = root();
    let host;
    try {
      host = manager(native);
      const outer = host.open('auth.signin');
      const inner = host.open('auth.signin');
      assert.strictEqual(
        native.context.getNode('ctx.ui.level.level'),
        host.entries[1].popup.nativeSurface.level,
      );
      assert.throws(() => outer.close('x'), /nested|ancestor|close/i);
      assert.equal(inner.isOpen(), true);
      outer.close('host');
      assert.equal(native.context.getNode('ctx.ui.level'), null);
      assert.equal(host.entries.length, 0);
    } finally {
      host?.destroy();
      native.dispose();
    }
  }));

test('15G2D native manager retains the synchronous Flow event and disposing projection', () =>
  withDocument(() => {
    const native = root();
    let host;
    try {
      host = manager(native);
      const handle = host.open('auth.signin', { events: { signin: 'submitted' } });
      const events = [];
      handle.onEvent((event, path, level) => {
        events.push([event, path, level.control.result.reason]);
      });
      const popup = host.entries[0].popup.owner.runtime;
      popup.notifyShown();
      popup.setFieldValue('identity', 'ada', true);
      popup.setSensitiveFacts('password', { valid: true, present: true });
      popup.requestAction('signin');
      handle.close('flow');
      assert.deepEqual(
        events.map((x) => x[0]),
        ['shown', 'submitted', 'disposing'],
      );
      assert.ok(events.every((x) => x[1] === 'ctx.ui.level'));
      assert.equal(events.at(-1)[2], 'flow');
    } finally {
      host?.destroy();
      native.dispose();
    }
  }));

test('15G2D native manager denies ungranted Entry Create without mounting', () =>
  withDocument(() => {
    const native = root();
    let host;
    try {
      host = manager(native);
      const handle = host.open('auth.signin');
      assert.throws(
        () => host.openEntryCreator('sys-users', handle.levelPath, async () => true),
        /authorized/i,
      );
      assert.equal(native.context.getNode('ctx.ui.level.level'), null);
      handle.close('host');
    } finally {
      host?.destroy();
      native.dispose();
    }
  }));

test('15G2D native expression errors use the existing native physical observer', () =>
  withDocument(() => {
    const native = root();
    let host;
    try {
      host = manager(native);
      const warnings = [];
      host.showExpressionWarning = (x) => warnings.push(x);
      const surface = host.open('auth.signin');
      const errors = native.context.getNode(`${surface.levelPath}.state.expressionErrors`);
      errors.setValue({ 'failed-condition': 'expected diagnostic' });
      assert.ok(
        warnings.some((x) => x.key === 'failed-condition' && x.message === 'expected diagnostic'),
      );
      surface.close('host');
      assert.equal(native.context.getNode(surface.levelPath), null);
    } finally {
      host?.destroy();
      native.dispose();
    }
  }));

test('15G2D native manager and FlowRunner can share one CTX2 root without an extra tree', () =>
  withDocument(async () => {
    const native = root();
    let host;
    try {
      host = manager(native);
      const flow = new FlowRunner(native, host, {}, {});
      flow.register('test.empty', () => ({ steps: () => [] }));
      await flow.run('test.empty');
      assert.equal(native.context.getNode('ctx.ui.flow'), null);
      assert.equal(native.context.getNode('ctx.ui.level'), null);
      assert.strictEqual(host.context, native);
    } finally {
      host?.destroy();
      native.dispose();
    }
  }));

test('15G2D live EJS manager refuses legacy CTX, with or without native options', () =>
  withDocument(() => {
    const legacy = new ContextTreeRuntime({ ui: {} });
    assert.throws(
      () =>
        new EjsUiSurfaceManager(
          legacy,
          () => 'EN',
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
          { pageContext: () => ({}) },
        ),
      /CTX2 root|owner-bound/i,
    );
    assert.throws(() => new EjsUiSurfaceManager(legacy, () => 'EN'), /CTX2 root|owner-bound/i);
    assert.equal(legacy.get('ctx.ui.level'), undefined);
  }));

test('15G2D thrown initial warning cannot strand native popup or manager registry', () =>
  withDocument(() => {
    const native = root();
    let host;
    try {
      host = manager(native);
      host.showExpressionWarning = () => {
        throw new Error('warning observer failed');
      };
      assert.throws(
        () => host.open('auth.signin', { params: { injectWarning: true } }),
        /warning observer failed/,
      );
      assert.equal(native.context.getNode('ctx.ui.level'), null);
      assert.equal(host.entries.length, 0);
    } finally {
      host?.destroy();
      native.dispose();
    }
  }));

test('15G2D manager accepts a physical Page parent but rejects foreign or retired parent', () =>
  withDocument(() => {
    const native = root(),
      foreign = root();
    let host;
    let page;
    try {
      page = new Ctx2UiSurfaceRuntime(
        native,
        { host: 'page', kind: 'native-page', instanceId: 'p1' },
        (nodes) =>
          nodes.control.addChild('invocation', undefined, null, 'ui-invocation').populate({}),
      );
      const options = { pageParent: () => page };
      host = manager(native, options);
      const popup = host.open('auth.signin');
      assert.strictEqual(
        native.context.getNode('ctx.ui.level.level'),
        host.entries[0].popup.nativeSurface.level,
      );
      popup.close('host');
      page.dispose();
      assert.throws(() => host.open('auth.signin'), /retired|parent|not active/i);
      const foreignPage = new Ctx2UiSurfaceRuntime(
        foreign,
        { host: 'page', kind: 'foreign-page', instanceId: 'other' },
        (nodes) =>
          nodes.control.addChild('invocation', undefined, null, 'ui-invocation').populate({}),
      );
      options.pageParent = () => foreignPage;
      assert.throws(() => host.open('auth.signin'), /foreign|different|parent/i);
      assert.equal(native.context.getNode('ctx.ui.level'), null);
    } finally {
      host?.destroy();
      page?.dispose();
      native.dispose();
      foreign.dispose();
    }
  }));

test('15G2D native manager teardown retires warning observers and surface entries', () =>
  withDocument(() => {
    const native = root();
    let host;
    try {
      host = manager(native);
      host.open('auth.signin');
      host.open('auth.signin');
      host.destroy();
      assert.equal(host.entries.length, 0);
      assert.equal(native.context.getNode('ctx.ui.level'), null);
      assert.throws(() => host.open('auth.signin'), /destroyed/);
    } finally {
      native.dispose();
    }
  }));

test(
  '15G2D existing real SignInFlow uses native Flow storage and the native EJS Popup manager',
  { timeout: verificationTimeouts.test },
  () =>
    withDocument(async () => {
      const native = root();
      let host;
      try {
        host = manager(native);
        const api = {
          execute: async (work) => work(),
          get: async () => ({ providers: [] }),
          externalHostAvailability: async () => ({ enabled: false }),
        };
        const flow = new FlowRunner(native, host, api, { signedIn: async () => {} });
        const operation = flow.run('auth.signin');
        for (let i = 0; i < 20 && !host.entries.length; i++) await Promise.resolve();
        assert.equal(host.entries.length, 1);
        assert.strictEqual(
          native.context.getNode('ctx.ui.level'),
          host.entries[0].popup.nativeSurface.level,
        );
        assert.ok(native.context.getNode('ctx.flow'));
        host.entries[0].popup.owner.runtime.notifyShown();
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(
          host.entries[0].popup.owner.runtime.level.data.resources.runtime.externalAuthProviders
            .length,
          0,
        );
        host.entries[0].popup.host.requestClose('flow', null);
        await operation;
        assert.equal(native.context.getNode('ctx.flow.control'), null); // canonical Flow namespace survives
        assert.equal(native.context.getNode('ctx.ui.level'), null);
        assert.equal(host.entries.length, 0);
      } finally {
        host?.destroy();
        native.dispose();
      }
    }),
);

test('EJS native principal transition closes the registered modal and emits disposing only once', () =>
  withDocument(() => {
    const native = root();
    let host;
    try {
      host = manager(native);
      const handle = host.open('auth.signin');
      const events = [];
      handle.onEvent((event) => events.push(event));
      assert.equal(host.entries.length, 1);
      native.setUser(
        runtimeUserWithoutPlatform(
          { id: 'signed-in', name: 'Signed In', role: 'Admin' },
          native.currentPlatformId,
        ),
      );
      assert.equal(native.context.getNode('ctx.ui.level'), null);
      assert.equal(
        host.entries.length,
        0,
        'EJS modal registry must be released when CTX owner retires',
      );
      assert.deepEqual(
        events.filter((event) => event === 'disposing'),
        ['disposing'],
      );
    } finally {
      host?.destroy();
      native.dispose();
    }
  }));

test('EJS nested popups retire deepest first on principal transition with one disposing each', () =>
  withDocument(() => {
    const native = root();
    let host;
    try {
      host = manager(native);
      const outer = host.open('auth.signin');
      const inner = host.open('auth.signin');
      const observed = [];
      outer.onEvent((event) => {
        if (event === 'disposing') observed.push('outer');
      });
      inner.onEvent((event) => {
        if (event === 'disposing') observed.push('inner');
      });
      native.setUser(
        runtimeUserWithoutPlatform(
          { id: 'user', name: 'User', role: 'Admin' },
          native.currentPlatformId,
        ),
      );
      assert.deepEqual(observed, ['inner', 'outer']);
      assert.equal(host.entries.length, 0);
      assert.equal(native.context.getNode('ctx.ui.level'), null);
      assert.equal(outer.isOpen(), false);
      assert.equal(inner.isOpen(), false);
    } finally {
      host?.destroy();
      native.dispose();
    }
  }));

test(
  'EJS native SignIn Flow completes when successful session retires its busy popup',
  { timeout: verificationTimeouts.test },
  () =>
    withDocument(async () => {
      const native = root();
      let host;
      try {
        host = manager(native);
        host.definitions.set('auth.signin', (invocation, owner) => {
          const popup = new FixturePopup(invocation, owner);
          popup.credentials = { identity: 'Admin', password: 'PRIVATE_CREDENTIAL' };
          return popup;
        });
        let requests = 0;
        let sessions = 0;
        const flow = new FlowRunner(
          native,
          host,
          {
            signIn: async (identity, password) => {
              assert.equal(identity, 'Admin');
              assert.equal(password, 'PRIVATE_CREDENTIAL');
              requests++;
              return { id: 'authenticated', name: 'Admin', role: 'Admin' };
            },
          },
          {
            signedIn: async (user) => {
              sessions++;
              native.setUser(runtimeUserWithoutPlatform(user, native.currentPlatformId));
            },
          },
        );
        const run = flow.run('auth.signin');
        for (let i = 0; i < 30 && !host.entries.length; i++) await Promise.resolve();
        assert.equal(host.entries.length, 1);
        const runtime = host.entries[0].popup.owner.runtime;
        runtime.setFieldValue('identity', 'Admin', true);
        runtime.setSensitiveFacts('password', { valid: true, present: true });
        assert.equal(runtime.level.state.rules.canSubmit, true);
        runtime.requestAction('signin');
        await run;
        assert.equal(requests, 1);
        assert.equal(sessions, 1);
        assert.equal(host.entries.length, 0, 'successful sign-in must not leave the busy modal');
        assert.equal(native.context.getNode('ctx.ui.level'), null);
        assert.equal(native.context.getNode('$user.fields.id.value')?.getValue(), 'authenticated');
      } finally {
        host?.destroy();
        native.dispose();
      }
    }),
);

test('EJS same-principal grant refresh preserves the modal; sign-out retires it', () =>
  withDocument(() => {
    const native = root();
    let host;
    try {
      const user = runtimeUserWithoutPlatform(
        { id: 'existing', name: 'Existing', role: 'Admin' },
        native.currentPlatformId,
      );
      native.setUser(user);
      host = manager(native);
      const popup = host.open('auth.signin');
      let disposals = 0;
      popup.onEvent((event) => {
        if (event === 'disposing') disposals++;
      });
      native.setUser(user);
      assert.equal(host.entries.length, 1, 'same-principal refresh must not close an owned popup');
      assert.equal(popup.isOpen(), true);
      assert.equal(disposals, 0);
      native.setUser(null);
      assert.equal(host.entries.length, 0, 'principal removal must close the EJS popup');
      assert.equal(popup.isOpen(), false);
      assert.equal(disposals, 1);
    } finally {
      host?.destroy();
      native.dispose();
    }
  }));

test('EJS externally deleted popup releases old registry and permits a fresh owner', () =>
  withDocument(async () => {
    const native = root();
    let host;
    try {
      host = manager(native);
      const old = host.open('auth.signin');
      const observed = [];
      old.onEvent((event) => observed.push(event));
      const physical = host.entries[0].popup.nativeSurface.level;
      assert.equal(physical.delete(), true);
      await Promise.resolve();
      assert.deepEqual(
        observed.filter((event) => event === 'disposing'),
        ['disposing'],
      );
      assert.equal(old.isOpen(), false);
      assert.equal(host.entries.length, 0, 'deleted physical CTX must not leave an EJS modal');
      const next = host.open('auth.signin');
      assert.equal(next.isOpen(), true);
      assert.notStrictEqual(host.entries[0].popup.nativeSurface.level, physical);
      await Promise.resolve();
      assert.equal(next.isOpen(), true, 'old deletion cleanup must not retire a new owner');
      next.close('host');
    } finally {
      host?.destroy();
      native.dispose();
    }
  }));
