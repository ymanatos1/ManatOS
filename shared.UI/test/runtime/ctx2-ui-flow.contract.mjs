/** Permanent Step15F actual native/legacy Flow consumer regressions. No second Flow engine. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { FlowRunner } from '../../dist/flows/flowRunner.js';
import { UiBrowserAuthError } from '../../dist/browser/auth-client.js';
import { openReSignInPopup } from '../../dist/browser/re-signin-popup.js';
import {
  passwordRecoveryIdentityText,
  passwordRecoveryRequestIdentityText,
} from '../../dist/popups/auth/reset-password-definition.js';
import { LegacyFlowRunner } from '../../dist/flows/legacy-flow-runner.js';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { runtimeUserWithoutPlatform } from '../../dist/authorization/ui-authorization.js';
import { ContextTreeRuntime } from '@manatos/shared';

const recoveryIdentity = {
  accountName: 'Recovery User',
  username: 'recovery',
  email: 'recovery@example.test',
};
const options = { clientKind: 'ctx2-flow-native-test', clientVersion: '1', runtimeMode: 'test' };
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
function fixture(kind = 'native', surfaces = {}) {
  const owner =
    kind === 'native'
      ? new Ctx2UiRoot(options)
      : new ContextTreeRuntime({ runtime: { user: null }, flow: null });
  const runner =
    kind === 'native'
      ? new FlowRunner(owner, surfaces, {}, {})
      : new LegacyFlowRunner(owner, surfaces, {}, {});
  const value = (path) =>
    kind === 'native' ? owner.context.getNode(path)?.getValue() : owner.get(path);
  const close = () => {
    if (kind === 'native') owner.dispose();
  };
  return { kind, owner, runner, value, close };
}
const kinds = ['native', 'legacy'];

class Surface {
  constructor(name, invocation) {
    this.name = name;
    this.invocation = invocation;
    this.levelPath = 'ctx.ui.synthetic';
    this.instanceId = 'synthetic';
    this.listeners = new Set();
    this.open = true;
    this.busy = [];
    this.notice = null;
  }
  setNotice(value, tone = 'info') {
    this.notice = value;
    this.noticeTone = tone;
  }
  isOpen() {
    return this.open;
  }
  onEvent(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit(name, level = { state: { rules: {} }, data: { fields: {}, resources: { runtime: {} } } }) {
    for (const fn of [...this.listeners]) fn(name, this.levelPath, level);
  }
  close() {
    if (!this.open) return;
    this.emit('disposing');
    this.open = false;
  }
  setBusy(value) {
    this.busy.push(value);
  }
  readSignInCredentials() {
    return { identity: 'user@example.test', password: 'PRIVATE_PASSWORD' };
  }
  readRegisterCredentials() {
    return {
      name: 'Person',
      email: 'user@example.test',
      password: 'PRIVATE_PASSWORD',
      confirmation: 'PRIVATE_PASSWORD',
    };
  }
  readResetPasswordCredentials() {
    return { password: 'PRIVATE_PASSWORD', confirmation: 'PRIVATE_PASSWORD' };
  }
  readChangePasswordCredentials() {
    return {
      currentPassword: 'OLD_SECRET',
      password: 'PRIVATE_PASSWORD',
      confirmation: 'PRIVATE_PASSWORD',
    };
  }
  setResource() {}
  setResourceStatus() {}
}
function surfaceManager() {
  const opened = [];
  return {
    opened,
    open(name, invocation) {
      const s = new Surface(name, invocation);
      opened.push(s);
      return s;
    },
    withBusy: async (fn) => fn(),
  };
}

// The original F1 test is retained and strengthened with type/owner/selector checks.
test('15F native Flow publishes a complete typed hierarchy, selectors and persistent inactive root', async () => {
  const { owner, runner, value, close } = fixture();
  const gate = deferred();
  const seen = [];
  const unsub = owner.context.subscribe((e) => {
    if (e.action === 'batch' && owner.context.getNode('ctx.flow.control') && seen.length === 0)
      seen.push([
        value('ctx.flow.steps.first.control.status'),
        value('ctx.flow.steps.second.control.status'),
        value('ctx.flow.steps.first.steps.nested.control.status'),
      ]);
  });
  runner.register('audit.native', () => ({
    steps: () => [
      { id: 'first', children: ['nested'], run: () => gate.promise },
      {
        id: 'second',
        run: () => assert.equal(value('ctx.flow.steps.second.control.status'), 'running'),
      },
    ],
  }));
  try {
    const p = runner.run('audit.native');
    const root = owner.context.getNode('ctx.flow');
    assert.equal(root.getValue(), undefined);
    assert.equal(root.getNode('control').getKind(), 'flow-control');
    assert.equal(root.getNode('control.instanceId').getValue(), 'audit.native-1');
    const first = root.getNode('steps.first');
    assert.equal(first.getKind(), 'flow-step');
    assert.equal(first.getNode('steps.nested').getKind(), 'flow-step');
    assert.strictEqual(
      owner.host.resolveSelector('#flowstep', first.getNode('steps.nested.data')),
      first.getNode('steps.nested'),
    );
    assert.deepEqual(seen, [['pending', 'pending', 'pending']]);
    assert.equal(value('ctx.flow.steps.first.control.status'), 'running');
    assert.deepEqual(value('ctx.flow.control.currentStep'), {
      kind: 'pointer',
      value: 'ctx.flow.steps.first',
    });
    gate.resolve();
    await p;
    assert.equal(root.getValue(), null);
    assert.equal(root.getChild('control'), null);
  } finally {
    gate.resolve();
    unsub();
    close();
  }
});

for (const kind of kinds) {
  test(`15F ${kind} reserves the exact competing Promise before executing factory`, async () => {
    const { runner, close } = fixture(kind);
    const gate = deferred();
    let observed,
      innerRun = 0;
    runner.register('other', () => ({
      steps: () => [
        {
          id: 'other',
          run: () => {
            innerRun++;
          },
        },
      ],
    }));
    runner.register('first', () => {
      observed = runner.run('other');
      return { steps: () => [{ id: 'open', run: () => gate.promise }] };
    });
    try {
      const outer = runner.run('first');
      assert.strictEqual(observed, outer);
      assert.equal(innerRun, 0);
      gate.resolve();
      await outer;
    } finally {
      gate.resolve();
      close();
    }
  });
  test(`15F ${kind} starts a NEW operation from its prior Promise completion handler`, async () => {
    const { runner, close, value } = fixture(kind);
    let second = 0;
    runner.register('first', () => ({ steps: () => [{ id: 'one', run: () => {} }] }));
    runner.register('second', () => ({
      steps: () => [
        {
          id: 'two',
          run: () => {
            second++;
          },
        },
      ],
    }));
    try {
      const first = runner.run('first');
      const next = first.then(() => runner.run('second'));
      await next; // The callback must actually execute the second Flow.
      assert.equal(second, 1, 'completion callbacks must not receive the old already-settled Flow');
      assert.equal(value('ctx.flow'), null);
    } finally {
      close();
    }
  });
  for (const order of ['A-B', 'B-A']) {
    test(`15F ${kind} nested live activation remains correct on ${order} asynchronous completion`, async () => {
      const { runner, value, close } = fixture(kind);
      const a = deferred(),
        b = deferred();
      const ready = deferred();
      runner.register('overlap', () => ({
        steps: () => [
          {
            id: 'parent',
            children: ['A', 'B'],
            run: async (e) => {
              const one = e.runSubstep('parent', 'A', () => a.promise);
              const two = e.runSubstep('parent', 'B', () => b.promise);
              ready.resolve();
              await Promise.all([one, two]);
              assert.deepEqual(value('ctx.flow.control.currentStep'), {
                kind: 'pointer',
                value: 'ctx.flow.steps.parent',
              });
            },
          },
        ],
      }));
      try {
        const run = runner.run('overlap');
        await ready.promise;
        assert.deepEqual(value('ctx.flow.control.currentStep'), {
          kind: 'pointer',
          value: 'ctx.flow.steps.parent.steps.B',
        });
        if (order === 'A-B') {
          a.resolve();
          await settle();
          assert.deepEqual(value('ctx.flow.control.currentStep'), {
            kind: 'pointer',
            value: 'ctx.flow.steps.parent.steps.B',
          });
          assert.equal(value('ctx.flow.steps.parent.steps.A.control.status'), 'completed');
          b.resolve();
        } else {
          b.resolve();
          await settle();
          assert.deepEqual(value('ctx.flow.control.currentStep'), {
            kind: 'pointer',
            value: 'ctx.flow.steps.parent.steps.A',
          });
          assert.equal(value('ctx.flow.steps.parent.steps.B.control.status'), 'completed');
          a.resolve();
        }
        await run;
        assert.equal(value('ctx.flow'), null);
      } finally {
        a.resolve();
        b.resolve();
        close();
      }
    });
  }
  test(`15F ${kind} invalid and duplicate definitions reject without active Flow`, async () => {
    const { runner, value, close } = fixture(kind);
    runner.register('invalid', () => ({
      steps: () => [{ id: 'ok', children: ['A', 'A'], run: () => {} }],
    }));
    try {
      await assert.rejects(runner.run('invalid'), /Duplicate Flow substep/);
      assert.equal(value('ctx.flow'), null);
    } finally {
      close();
    }
  });
  test(`15F ${kind} failed step cleans up and permits a fresh retry`, async () => {
    const { runner, value, close } = fixture(kind);
    let attempts = 0;
    runner.register('fail-once', () => ({
      steps: () => [
        {
          id: 'step',
          run: () => {
            if (++attempts === 1) throw Error('expected-failure');
          },
        },
      ],
    }));
    try {
      await assert.rejects(runner.run('fail-once'), /expected-failure/);
      assert.equal(value('ctx.flow'), null);
      await runner.run('fail-once');
      assert.equal(attempts, 2);
    } finally {
      close();
    }
  });
}

test('15F native concurrent reentry from initial publication sees same Promise and complete graph', async () => {
  const { owner, runner, close } = fixture();
  const gate = deferred();
  let competing,
    observations = 0;
  runner.register('outer', () => ({
    steps: () => [{ id: 'root', children: ['child'], run: () => gate.promise }],
  }));
  runner.register('intruder', () => ({
    steps: () => [
      {
        id: 'intruder',
        run: () => {
          throw Error('must not run');
        },
      },
    ],
  }));
  const off = owner.context.subscribe(() => {
    if (observations || !owner.context.getNode('ctx.flow.control')) return;
    observations++;
    assert.equal(
      owner.context.getNode('ctx.flow.steps.root.steps.child.control.status').getValue(),
      'pending',
    );
    competing = runner.run('intruder');
  });
  try {
    const original = runner.run('outer');
    assert.strictEqual(competing, original);
    assert.equal(observations, 1);
    gate.resolve();
    await original;
  } finally {
    off();
    gate.resolve();
    close();
  }
});

test('15F native initial-publication owner replacement does not destroy an intruder', async () => {
  const { owner, runner, value, close } = fixture();
  let replaced = false,
    called = 0;
  runner.register('original', () => ({ steps: () => [{ id: 'a', run: () => called++ }] }));
  const off = owner.context.subscribe(() => {
    if (replaced || !owner.context.getNode('ctx.flow.control')) return;
    replaced = true;
    assert.equal(owner.host.closeFlow(), true);
    owner.context.withoutCausalContext(() =>
      owner.host.createFlow('successor', 'another-instance'),
    );
  });
  try {
    await assert.rejects(runner.run('original'), /retired/i);
    assert.equal(called, 0);
    assert.equal(value('ctx.flow.control.instanceId'), 'another-instance');
    assert.equal(value('ctx.flow.control.name'), 'successor');
  } finally {
    off();
    owner.host.closeFlow();
    close();
  }
});

test('15F native step retirement during a running-status callback prevents stale work', async () => {
  const { owner, runner, value, close } = fixture();
  let replaced = false,
    called = 0;
  runner.register('original', () => ({ steps: () => [{ id: 'a', run: () => called++ }] }));
  const off = owner.context.subscribe(() => {
    if (replaced || value('ctx.flow.steps.a.control.status') !== 'running') return;
    replaced = true;
    owner.host.closeFlow();
    owner.context.withoutCausalContext(() => owner.host.createFlow('successor', 'replacement-id'));
  });
  try {
    await assert.rejects(runner.run('original'), /inactive|retired|step/i);
    assert.equal(called, 0, 'a deleted owner must not run a stale work callback');
    assert.equal(value('ctx.flow.control.instanceId'), 'replacement-id');
  } finally {
    off();
    owner.host.closeFlow();
    close();
  }
});

test('15F native logout/user projection gives sign-in and register the same signed-in decision', async () => {
  const manager = surfaceManager();
  const owner = new Ctx2UiRoot(options);
  const runner = new FlowRunner(owner, manager, {}, {});
  try {
    owner.setUser(
      runtimeUserWithoutPlatform(
        { id: 'person', name: 'Person', role: 'Admin' },
        owner.currentPlatformId,
      ),
    );
    await runner.run('auth.signin');
    await runner.run('auth.register');
    assert.equal(manager.opened.length, 0);
    owner.setUser(null);
    const first = runner.run('auth.signin');
    await settle();
    const popup = manager.opened.at(-1);
    assert.equal(popup.name, 'auth.signin');
    popup.close();
    await first;
    const second = runner.run('auth.register');
    await settle();
    const register = manager.opened.at(-1);
    assert.equal(register.name, 'auth.register');
    register.close();
    await second;
  } finally {
    owner.dispose();
  }
});

test('15F native surface event subscription is retired when owning execution ends', async () => {
  const { runner, close } = fixture();
  const surface = new Surface('synthetic');
  let hits = 0;
  runner.register('surface', () => ({
    steps: () => [
      {
        id: 'parent',
        children: ['child'],
        run: (e) => {
          e.bindSurfaceEvents(surface, 'parent', {
            selected: { step: 'child', run: () => hits++ },
          });
        },
      },
    ],
  }));
  try {
    await runner.run('surface');
    assert.equal(surface.listeners.size, 0, 'the Flow must release listeners on disposal');
    surface.emit('selected');
    await settle();
    assert.equal(hits, 0);
  } finally {
    close();
  }
});

test('15F native reset token and credentials never become a Flow/CTX value', async () => {
  const manager = surfaceManager();
  const owner = new Ctx2UiRoot(options);
  const api = {
    inspectPasswordRecovery: async (token) => {
      assert.equal(token, 'PRIVATE_RESET_TOKEN');
      return { valid: true, identity: recoveryIdentity };
    },
  };
  const runner = new FlowRunner(owner, manager, api, {});
  try {
    const p = runner.run('auth.resetPassword', { token: 'PRIVATE_RESET_TOKEN' });
    await settle();
    const popup = manager.opened.at(-1);
    assert.equal(popup.name, 'auth.resetPassword');
    assert.deepEqual(popup.invocation.params.accountIdentity, recoveryIdentity);
    const root = owner.context.getNode('ctx.flow');
    const walk = (n) => [String(n.getValue()), ...n.getChildren().flatMap(walk)];
    const snapshot = walk(root).join('|');
    assert.doesNotMatch(snapshot, /PRIVATE_RESET_TOKEN|PRIVATE_PASSWORD/);
    popup.close();
    await p;
  } finally {
    owner.dispose();
  }
});

test('15F native password-change surface cancellation does not invoke API', async () => {
  const manager = surfaceManager();
  let called = 0;
  const owner = new Ctx2UiRoot(options);
  const runner = new FlowRunner(
    owner,
    manager,
    {
      changePassword: async () => {
        called++;
      },
    },
    {},
  );
  try {
    const p = runner.run('auth.changePassword');
    const popup = manager.opened.at(-1);
    assert.equal(popup.name, 'auth.changePassword');
    popup.close();
    await p;
    assert.equal(called, 0);
  } finally {
    owner.dispose();
  }
});

async function waitFor(predicate, why) {
  for (let i = 0; i < 120; i++) {
    if (predicate()) return;
    await Promise.resolve();
  }
  assert.fail(`Timed out waiting for ${why}`);
}
const clickable = {
  state: { rules: { canSubmit: true, canCreateAccount: true, canReset: true, canChange: true } },
  data: { fields: {}, resources: { runtime: {} } },
};

for (const kind of kinds) {
  test(`15F ${kind} real SignInFlow shows failure IN SAME popup and retries on next user action`, async () => {
    const manager = surfaceManager();
    const { owner, close } = fixture(kind);
    let requests = 0,
      sessionCalls = 0,
      completionCalls = 0;
    const api = {
      signIn: async (identity, password) => {
        assert.equal(identity, 'user@example.test');
        assert.equal(password, 'PRIVATE_PASSWORD');
        if (++requests === 1)
          throw new UiBrowserAuthError('EMAIL_NOT_VERIFIED', 'first attempt fails', 403);
        return { id: 'signed-in' };
      },
    };
    const session = {
      signedIn: async (user) => {
        assert.equal(user.id, 'signed-in');
        sessionCalls++;
      },
      afterSignIn: () => {
        assert.equal(manager.opened[0].isOpen(), false);
        assert.equal(manager.opened[0].listeners.size, 0);
        if (kind === 'native') assert.equal(owner.context.getNode('ctx.flow.control'), null);
        else assert.equal(owner.get('ctx.flow'), null);
        completionCalls++;
      },
    };
    const runner = new (kind === 'native' ? FlowRunner : LegacyFlowRunner)(
      owner,
      manager,
      api,
      session,
    );
    try {
      const run = runner.run('auth.signin');
      await waitFor(() => manager.opened[0]?.name === 'auth.signin', 'sign-in popup');
      const popup = manager.opened[0];
      assert.deepEqual(popup.invocation.flow.events, {
        externalProvider: 'auth.signin.externalProviderClicked',
        signin: 'auth.signin.signInClicked',
        sendInstructions: 'auth.signin.sendInstructionsClicked',
      });
      popup.emit('auth.signin.signInClicked', clickable);
      await waitFor(() => popup.notice === 'first attempt fails', 'inline Sign In error');
      assert.equal(popup.isOpen(), true);
      assert.equal(popup.noticeTone, 'danger');
      assert.equal(requests, 1, 'never auto-retry a failed password');
      assert.equal(sessionCalls, 0);
      assert.equal(completionCalls, 0);
      assert.equal(manager.opened.length, 1, 'no second error popup');
      popup.emit('auth.signin.signInClicked', clickable);
      await waitFor(() => sessionCalls === 1, 'successful manual retry');
      await run;
      assert.equal(requests, 2);
      assert.equal(completionCalls, 1);
      assert.equal(popup.isOpen(), false);
      assert.equal(popup.listeners.size, 0);
      assert.equal(manager.opened.length, 1);
    } finally {
      close();
    }
  });
  test(`15F ${kind} real SignInFlow Cancel closes SAME popup after failure, without retry`, async () => {
    const manager = surfaceManager();
    const { owner, close } = fixture(kind);
    let requests = 0,
      sessionCalls = 0;
    const runner = new (kind === 'native' ? FlowRunner : LegacyFlowRunner)(
      owner,
      manager,
      {
        signIn: async () => {
          requests++;
          throw new UiBrowserAuthError('INVALID_CREDENTIALS', 'denied', 401);
        },
      },
      {
        signedIn: async () => {
          sessionCalls++;
        },
        afterSignIn: () => assert.fail('Cancelled Sign In must not navigate'),
      },
    );
    try {
      const run = runner.run('auth.signin');
      await waitFor(() => manager.opened[0]?.name === 'auth.signin', 'sign-in');
      const popup = manager.opened[0];
      popup.emit('auth.signin.signInClicked', clickable);
      await waitFor(() => popup.notice === 'denied', 'inline Sign In failure');
      assert.equal(manager.opened.length, 1, 'no second error popup');
      popup.close();
      await run;
      assert.equal(requests, 1);
      assert.equal(sessionCalls, 0);
      assert.equal(popup.listeners.size, 0);
    } finally {
      close();
    }
  });
  test(`${kind} technical Sign In failure opens ErrorInfo without replaying authentication`, async () => {
    const manager = surfaceManager();
    const { owner, close } = fixture(kind);
    let requests = 0;
    const runner = new (kind === 'native' ? FlowRunner : LegacyFlowRunner)(
      owner,
      manager,
      {
        signIn: async () => {
          requests++;
          throw new UiBrowserAuthError('AUTH_UNAVAILABLE', 'Unavailable', 503);
        },
      },
      {},
    );
    try {
      const run = runner.run('auth.signin');
      await waitFor(() => manager.opened[0]?.name === 'auth.signin', 'sign-in');
      const popup = manager.opened[0];
      popup.emit('auth.signin.signInClicked', clickable);
      await waitFor(() => manager.opened[1]?.name === 'message.error', 'ErrorInfo');
      assert.equal(popup.noticeTone, 'danger');
      assert.equal(popup.notice, 'Unavailable');
      assert.deepEqual(manager.opened[1].invocation.params.contentPage, {
        folder: 'messages',
        name: 'ErrorInfo',
      });
      assert.equal(manager.opened[1].invocation.params.errorInfo.retryable, false);
      manager.opened[1].close();
      assert.equal(popup.isOpen(), true);
      assert.equal(requests, 1);
      popup.close();
      await run;
    } finally {
      close();
    }
  });
  test(`${kind} password recovery confirmation identifies only the submitted identity`, async () => {
    for (const identity of ['Pentagonos', 'user@example.test', '<unknown>']) {
      const manager = surfaceManager();
      const { owner, close } = fixture(kind);
      let requested = 0;
      const runner = new (kind === 'native' ? FlowRunner : LegacyFlowRunner)(
        owner,
        manager,
        {
          requestPasswordRecovery: async (submitted) => {
            assert.equal(submitted, identity);
            requested++;
            return { requested: true };
          },
        },
        {},
      );
      try {
        const run = runner.run('auth.signin');
        await waitFor(() => manager.opened[0]?.name === 'auth.signin', 'sign-in');
        manager.opened[0].emit('auth.signin.sendInstructionsClicked', {
          state: { rules: { canRequestRecovery: true } },
          data: { fields: { recoveryIdentity: { value: '  ' + identity + '  ' } } },
        });
        await waitFor(() => manager.opened[1]?.name === 'message.alert', 'confirmation');
        const alert = manager.opened[1];
        assert.deepEqual(
          alert.invocation.params.accountIdentity,
          passwordRecoveryRequestIdentityText(identity),
        );
        assert.equal(
          alert.invocation.params.accountIdentity.parts[1].style,
          identity.includes('@') ? 'italic' : 'bold',
        );
        assert.match(alert.invocation.params.text.EN, /^If an eligible account matches,/);
        alert.close();
        await run;
        assert.equal(requested, 1);
        assert.equal(manager.opened[0].isOpen(), false);
      } finally {
        close();
      }
    }
  });
  test(`${kind} recovery configuration failure is non-retryable`, async () => {
    const manager = surfaceManager();
    const { owner, close } = fixture(kind);
    let requests = 0;
    const runner = new (kind === 'native' ? FlowRunner : LegacyFlowRunner)(
      owner,
      manager,
      {
        requestPasswordRecovery: async () => {
          requests++;
          throw new UiBrowserAuthError(
            'RECOVERY_NOT_CONFIGURED',
            'Password recovery is not configured.',
            503,
          );
        },
      },
      {},
    );
    try {
      const run = runner.run('auth.signin');
      await waitFor(() => manager.opened[0]?.name === 'auth.signin', 'sign-in');
      manager.opened[0].emit('auth.signin.sendInstructionsClicked', {
        state: { rules: { canRequestRecovery: true } },
        data: { fields: { recoveryIdentity: { value: 'someone@example.test' } } },
      });
      await waitFor(() => manager.opened[1]?.name === 'message.error', 'configuration error');
      const error = manager.opened[1];
      assert.equal(error.invocation.params.errorInfo.retryable, false);
      assert.deepEqual(
        error.invocation.params.buttons.map((button) => button.id),
        ['ok'],
      );
      error.emit('auth.error.retryClicked');
      assert.equal(error.isOpen(), true);
      error.close();
      await run;
      assert.equal(requests, 1);
    } finally {
      close();
    }
  });
  test(`15F ${kind} real RegisterFlow success observes its confirmation and never signs in`, async () => {
    const manager = surfaceManager();
    const { owner, close } = fixture(kind);
    let registered = 0;
    const runner = new (kind === 'native' ? FlowRunner : LegacyFlowRunner)(
      owner,
      manager,
      {
        register: async (name, email, password, confirmation) => {
          assert.equal(name, 'Person');
          assert.equal(email, 'user@example.test');
          assert.equal(password, confirmation);
          assert.equal(password, 'PRIVATE_PASSWORD');
          registered++;
          return { emailSent: true };
        },
      },
      {},
    );
    try {
      const run = runner.run('auth.register');
      await waitFor(() => manager.opened[0]?.name === 'auth.register', 'registration popup');
      manager.opened[0].emit('auth.register.createAccountClicked', clickable);
      await waitFor(
        () => manager.opened.some((s) => s.name === 'message.alert'),
        'registration confirmation',
      );
      manager.opened.find((s) => s.name === 'message.alert').close();
      await run;
      assert.equal(registered, 1);
      assert.equal(manager.opened[0].isOpen(), false);
    } finally {
      close();
    }
  });
}

test('successful external Sign In completes once after the physical Flow and popup retire', async () => {
  const manager = surfaceManager();
  const { owner, close } = fixture();
  const events = [];
  const runner = new FlowRunner(
    owner,
    manager,
    {
      startExternalSignIn: async (provider) => {
        assert.equal(provider, 'google');
        return { user: { id: 'signed-in' }, authMethod: 'google' };
      },
    },
    {
      signedIn: async (user, method) => {
        assert.equal(user.id, 'signed-in');
        assert.equal(method, 'google');
        events.push('authenticated');
      },
      afterSignIn: () => {
        assert.equal(manager.opened[0].isOpen(), false);
        assert.equal(owner.context.getNode('ctx.flow.control'), null);
        events.push('completed');
      },
    },
  );
  try {
    const run = runner.run('auth.signin');
    await waitFor(() => manager.opened[0]?.name === 'auth.signin', 'sign-in');
    manager.opened[0].emit('auth.signin.externalProviderClicked', {
      state: { rules: {} },
      data: {
        selection: { externalProviderId: 'google' },
        resources: {
          runtime: {
            externalAuthProviders: [
              { provider: 'google', registered: true, enabled: true, configured: true },
            ],
          },
        },
      },
    });
    await run;
    assert.deepEqual(events, ['authenticated', 'completed']);
  } finally {
    close();
  }
});

test('15F native real RegisterFlow failure allows cancellation after ErrorInfo, no implicit retry', async () => {
  const manager = surfaceManager();
  const owner = new Ctx2UiRoot(options);
  let called = 0;
  const runner = new FlowRunner(
    owner,
    manager,
    {
      register: async () => {
        called++;
        throw Error('register denied');
      },
    },
    {},
  );
  try {
    const run = runner.run('auth.register');
    await waitFor(() => manager.opened[0]?.name === 'auth.register', 'register');
    manager.opened[0].emit('auth.register.createAccountClicked', clickable);
    await waitFor(
      () => manager.opened.some((s) => s.name === 'message.error'),
      'register ErrorInfo',
    );
    manager.opened.find((s) => s.name === 'message.error').close();
    await waitFor(
      () => manager.opened.find((s) => s.name === 'message.error').isOpen() === false,
      'ErrorInfo closed',
    );
    manager.opened[0].close();
    await run;
    assert.equal(called, 1);
  } finally {
    owner.dispose();
  }
});

test('15F native real ResetPasswordFlow submits ephemeral credentials and closes after alert', async () => {
  const manager = surfaceManager();
  const owner = new Ctx2UiRoot(options);
  let inspected = 0,
    completed = 0;
  const runner = new FlowRunner(
    owner,
    manager,
    {
      inspectPasswordRecovery: async (token) => {
        assert.equal(token, 'PRIVATE_RESET_TOKEN');
        inspected++;
        return { valid: true, identity: recoveryIdentity };
      },
      completePasswordRecovery: async (token, password) => {
        assert.equal(token, 'PRIVATE_RESET_TOKEN');
        assert.equal(password, 'PRIVATE_PASSWORD');
        completed++;
      },
    },
    {},
  );
  try {
    const run = runner.run('auth.resetPassword', { token: 'PRIVATE_RESET_TOKEN' });
    await waitFor(() => manager.opened[0]?.name === 'auth.resetPassword', 'reset password');
    manager.opened[0].emit('auth.resetPassword.submitted', clickable);
    await waitFor(
      () => manager.opened.some((s) => s.name === 'message.alert'),
      'password reset confirmation',
    );
    const confirmation = manager.opened.find((s) => s.name === 'message.alert');
    assert.deepEqual(
      confirmation.invocation.params.accountIdentity,
      passwordRecoveryIdentityText(recoveryIdentity),
    );
    confirmation.close();
    await run;
    assert.equal(inspected, 1);
    assert.equal(completed, 1);
    assert.equal(owner.context.getNode('ctx.flow').getValue(), null);
  } finally {
    owner.dispose();
  }
});

test('R3 invalid or malformed recovery inspection does not display account identity', async () => {
  for (const result of [
    { valid: false },
    { valid: true },
    { valid: true, identity: { username: 'incomplete' } },
  ]) {
    const manager = surfaceManager();
    const owner = new Ctx2UiRoot(options);
    const runner = new FlowRunner(
      owner,
      manager,
      { inspectPasswordRecovery: async () => result },
      {},
    );
    try {
      const run = runner.run('auth.resetPassword', { token: 'PRIVATE_RESET_TOKEN' });
      await waitFor(() => manager.opened.length === 1, 'invalid recovery alert');
      const alert = manager.opened[0];
      assert.equal(alert.name, 'message.alert');
      assert.equal(alert.invocation.params.accountIdentity, undefined);
      assert.ok(alert.invocation.params.caption.EL);
      alert.close();
      await run;
      assert.equal(manager.opened.length, 1);
    } finally {
      owner.dispose();
    }
  }
});

test('R3 recovery failure retains the validated identity; expired link retires the form', async () => {
  for (const code of ['PASSWORD_POLICY', 'INVALID_RESET_TOKEN', 'RECOVERY_UNAVAILABLE']) {
    const manager = surfaceManager();
    const owner = new Ctx2UiRoot(options);
    const runner = new FlowRunner(
      owner,
      manager,
      {
        inspectPasswordRecovery: async () => ({ valid: true, identity: recoveryIdentity }),
        completePasswordRecovery: async () => {
          throw new UiBrowserAuthError(
            code,
            'Rejected',
            code === 'RECOVERY_UNAVAILABLE' ? 503 : 400,
          );
        },
      },
      {},
    );
    try {
      const run = runner.run('auth.resetPassword', { token: 'PRIVATE_RESET_TOKEN' });
      await waitFor(() => manager.opened[0]?.name === 'auth.resetPassword', 'reset password');
      const form = manager.opened[0];
      form.emit('auth.resetPassword.submitted', clickable);
      const kind = code === 'RECOVERY_UNAVAILABLE' ? 'message.error' : 'message.alert';
      await waitFor(() => manager.opened[1]?.name === kind, 'failure presentation');
      const alert = manager.opened[1];
      if (code === 'INVALID_RESET_TOKEN') {
        assert.equal(form.isOpen(), false);
        assert.equal(alert.invocation.params.accountIdentity, undefined);
      } else {
        assert.equal(form.isOpen(), true);
        assert.deepEqual(
          alert.invocation.params.accountIdentity,
          passwordRecoveryIdentityText(recoveryIdentity),
        );
      }
      alert.close();
      if (form.isOpen()) form.close();
      await run;
      assert.equal(owner.context.getNode('ctx.flow').getValue(), null);
    } finally {
      owner.dispose();
    }
  }
});

test('15F native real ChangePasswordFlow submits ephemeral credentials and closes after alert', async () => {
  const manager = surfaceManager();
  const owner = new Ctx2UiRoot(options);
  let changed = 0;
  const runner = new FlowRunner(
    owner,
    manager,
    {
      changePassword: async (previous, password) => {
        assert.equal(previous, 'OLD_SECRET');
        assert.equal(password, 'PRIVATE_PASSWORD');
        changed++;
      },
    },
    {},
  );
  try {
    const run = runner.run('auth.changePassword');
    await waitFor(() => manager.opened[0]?.name === 'auth.changePassword', 'password change');
    manager.opened[0].emit('auth.changePassword.submitted', clickable);
    await waitFor(
      () => manager.opened.some((s) => s.name === 'message.alert'),
      'password change confirmation',
    );
    manager.opened.find((s) => s.name === 'message.alert').close();
    await run;
    assert.equal(changed, 1);
  } finally {
    owner.dispose();
  }
});

test('15F native disposing an active SignIn popup aborts its external provider request', async () => {
  const manager = surfaceManager();
  const owner = new Ctx2UiRoot(options);
  let aborted = false;
  const runner = new FlowRunner(
    owner,
    manager,
    {
      execute: async (fn) => fn(),
      get: async (_url, { signal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener(
            'abort',
            () => {
              aborted = true;
              reject(Error('expected abort'));
            },
            { once: true },
          ),
        ),
    },
    {},
  );
  try {
    const run = runner.run('auth.signin');
    await waitFor(() => manager.opened[0]?.name === 'auth.signin', 'sign-in popup');
    const popup = manager.opened[0];
    popup.emit('shown');
    await waitFor(
      () => popup.busy.length === 0 && popup.listeners.size === 1,
      'provider loading subscriber',
    );
    popup.close();
    await run;
    assert.equal(aborted, true);
  } finally {
    owner.dispose();
  }
});

test('15F native failed child factory is closed only if still owned, and a clean retry succeeds', async () => {
  const { owner, runner, value, close } = fixture();
  const original = owner.host.createFlowStep.bind(owner.host);
  let blocked = true;
  owner.host.createFlowStep = (id, parent) => {
    if (blocked && id === 'B') throw Error('injected-child-failure');
    return original(id, parent);
  };
  runner.register('recoverable', () => ({
    steps: () => [
      { id: 'A', children: ['B'], run: () => {} },
      { id: 'C', run: () => {} },
    ],
  }));
  try {
    await assert.rejects(runner.run('recoverable'), /injected-child-failure/);
    assert.equal(value('ctx.flow'), null);
    assert.equal(owner.context.getNode('ctx.flow.steps'), null);
    blocked = false;
    await runner.run('recoverable');
    assert.equal(value('ctx.flow'), null);
  } finally {
    owner.host.createFlowStep = original;
    close();
  }
});

test('15F cleanup never leaves an owned Flow active if surface unsubscription throws', async () => {
  const { owner, runner, value, close } = fixture();
  const hostileSurface = {
    onEvent: () => () => {
      throw Error('hostile-unsubscribe');
    },
  };
  runner.register('faulty-dispose', () => ({
    steps: () => [
      {
        id: 'parent',
        children: ['substep'],
        run: (e) => {
          e.bindSurfaceEvents(hostileSurface, 'parent', {
            click: { step: 'substep', run: () => {} },
          });
        },
      },
    ],
  }));
  try {
    await assert.rejects(runner.run('faulty-dispose'), /hostile-unsubscribe/);
    assert.equal(value('ctx.flow'), null, 'a failed resource release may not leak the owner');
    assert.equal(owner.context.getNode('ctx.flow.control'), null);
  } finally {
    owner.host.closeFlow();
    close();
  }
});

test('15F Flow releases all surface subscriptions even when one unsubscriber fails', async () => {
  const { owner, runner, value, close } = fixture();
  const released = [];
  const first = {
    onEvent: () => () => {
      released.push('first');
      throw Error('bad-first');
    },
  };
  const second = {
    onEvent: () => () => {
      released.push('second');
    },
  };
  runner.register('two-surfaces', () => ({
    steps: () => [
      {
        id: 'parent',
        children: ['substep'],
        run: (e) => {
          e.bindSurfaceEvents(first, 'parent', {});
          e.bindSurfaceEvents(second, 'parent', {});
        },
      },
    ],
  }));
  try {
    await assert.rejects(runner.run('two-surfaces'), /bad-first/);
    assert.deepEqual(released, ['first', 'second']);
    assert.equal(value('ctx.flow'), null);
  } finally {
    owner.host.closeFlow();
    close();
  }
});

test('ReSignIn expected failure stays inline and technical failure opens ErrorInfo without replay', async () => {
  for (const status of [403, 503]) {
    const manager = surfaceManager();
    let requests = 0;
    let verified = 0;
    let attempt;
    const popup = openReSignInPopup(
      manager,
      {
        signIn: async () => {
          requests++;
          throw new UiBrowserAuthError('AUTH_TEST', 'Rejected', status);
        },
      },
      {
        username: 'user@example.test',
        method: 'password',
        verify: async () => {
          verified++;
        },
        onPasswordAttempt: (operation) => {
          attempt = operation;
        },
      },
    );
    popup.emit('auth.resignin.submit', clickable);
    await attempt;
    assert.equal(popup.notice, 'Rejected');
    assert.equal(popup.noticeTone, 'danger');
    assert.equal(popup.isOpen(), true);
    assert.equal(requests, 1);
    assert.equal(verified, 0);
    assert.equal(manager.opened.length, status === 503 ? 2 : 1);
    if (status === 503) {
      assert.equal(manager.opened[1].name, 'message.error');
      manager.opened[1].close();
    }
    assert.equal(popup.isOpen(), true);
    popup.close();
  }
});

test('outage ReSignIn failure remains in the existing visible recovery popup', async () => {
  const manager = surfaceManager();
  let attempt;
  const popup = openReSignInPopup(
    manager,
    {
      signIn: async () => {
        throw new UiBrowserAuthError('API_UNAVAILABLE', 'Unavailable', 503);
      },
    },
    {
      username: 'user@example.test',
      method: 'password',
      outageRecovery: true,
      verify: async () => assert.fail('Failed authentication cannot verify the owner'),
      onPasswordAttempt: (operation) => {
        attempt = operation;
      },
    },
  );
  popup.emit('auth.resignin.submit', clickable);
  await attempt;
  assert.equal(popup.notice, 'Unavailable');
  assert.equal(manager.opened.length, 1);
  popup.close();
});

test('retired recovery prompt cannot verify a late password response', async () => {
  const manager = surfaceManager();
  let resolveSignIn, attempt;
  const popup = openReSignInPopup(
    manager,
    {
      signIn: () =>
        new Promise((resolve) => {
          resolveSignIn = resolve;
        }),
    },
    {
      username: 'user@example.test',
      method: 'password',
      outageRecovery: true,
      verify: async () => assert.fail('Retired popup cannot release protected work'),
      onPasswordAttempt: (operation) => {
        attempt = operation;
      },
    },
  );
  popup.emit('auth.resignin.submit', clickable);
  popup.close();
  resolveSignIn();
  await attempt;
  assert.equal(popup.isOpen(), false);
});
