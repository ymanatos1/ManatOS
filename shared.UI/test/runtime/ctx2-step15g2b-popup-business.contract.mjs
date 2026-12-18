/** Step15G2B: the existing popup business policy on ONE native CTX2 surface. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiPopupRuntime } from '../../dist/popups/ctx2-popup-runtime.js';
import { UiPopupRuntime } from '../../dist/popups/popup-runtime.js';
import { SIGN_IN_POPUP, REGISTER_POPUP } from '../../dist/popups/auth/definitions.js';
import { UNSAVED_CHANGES_POPUP } from '../../dist/popups/unsaved-changes-definition.js';
import { ContextTreeRuntime } from '@manatos/shared';

const newRoot = () =>
  new Ctx2UiRoot({ clientKind: 'g2b-popup-test', clientVersion: '1', runtimeMode: 'test' });
const legacy = (definition) => new UiPopupRuntime(new ContextTreeRuntime({ ui: {} }), definition);
const close = (root, ...popups) => {
  for (const popup of popups.reverse())
    try {
      popup?.dispose();
    } catch {
      // Continue cleanup of the remaining fixture owners.
    }
  root.dispose();
};

test('15G2B one native popup publishes original fields, views and semantic component layout on physical nodes', () => {
  const root = newRoot();
  let popup;
  try {
    popup = new Ctx2UiPopupRuntime(root, SIGN_IN_POPUP);
    assert.equal(popup.surface.level.getValue(), undefined);
    assert.equal(popup.levelPath, 'ctx.ui.level');
    assert.strictEqual(root.context.getNode(popup.levelPath), popup.surface.level);
    assert.equal(popup.activeTab.id, 'signin');
    assert.equal(popup.level.state.rules.canSubmit, false);
    assert.equal(popup.level.data.fields.identity.value, '');
    assert.equal(
      root.context.getNode(popup.levelPath + '.data.fields.password').getKind(),
      'field',
    );
    assert.ok(root.context.getNode(popup.levelPath + '.layout.tabs.signin'));
    assert.ok(root.context.getNode(popup.levelPath + '.layout.tabs.passwordReminder'));
    assert.ok(root.context.getNode(popup.levelPath + '.layout.title'));
  } finally {
    close(root, popup);
  }
});

test('15G2B true native dependency/credential policy matches legacy Auth without saving secret bytes', () => {
  const root = newRoot(),
    old = legacy(SIGN_IN_POPUP);
  let popup;
  try {
    popup = new Ctx2UiPopupRuntime(root, SIGN_IN_POPUP);
    popup.setFieldValue('identity', 'ada', true);
    old.setFieldValue('identity', 'ada', true);
    assert.equal(popup.level.state.rules.canSubmit, old.level.state.rules.canSubmit);
    assert.equal(popup.level.state.actions.signin, old.level.state.actions.signin);
    popup.setSensitiveFacts('password', {
      present: true,
      valid: true,
      length: 12,
      lengthValid: true,
      hasAlpha: true,
    });
    old.setSensitiveFacts('password', {
      present: true,
      valid: true,
      length: 12,
      lengthValid: true,
      hasAlpha: true,
    });
    assert.equal(popup.level.state.rules.canSubmit, old.level.state.rules.canSubmit);
    assert.equal(popup.level.state.actions.signin, old.level.state.actions.signin);
    const text = JSON.stringify(root.context.getRoot().getNode('.ui').getValue() ?? popup.level);
    assert.ok(!text.includes('my-private-password'));
    assert.equal(popup.level.data.fields.password.value, undefined);
    assert.equal(popup.level.data.current.password.value, undefined);
    assert.throws(
      () => popup.setSensitiveFacts('password', { value: 'my-private-password', valid: true }),
      /sensitive|value/i,
    );
    assert.throws(() => popup.setFieldValue('password', 'my-private-password', true), /sensitive/i);
  } finally {
    old.dispose();
    close(root, popup);
  }
});

test('15G2B native tabs, invalidation and action projection preserve original popup policy', () => {
  const root = newRoot(),
    old = legacy(SIGN_IN_POPUP);
  let popup;
  try {
    popup = new Ctx2UiPopupRuntime(root, SIGN_IN_POPUP);
    popup.requestAction('showPasswordReminder');
    old.requestAction('showPasswordReminder');
    assert.equal(popup.activeTab.id, old.activeTab.id);
    popup.setFieldValue('recoveryIdentity', 'ada', true);
    old.setFieldValue('recoveryIdentity', 'ada', true);
    assert.equal(
      popup.level.state.actions.sendInstructions,
      old.level.state.actions.sendInstructions,
    );
    popup.requestAction('back');
    old.requestAction('back');
    assert.equal(popup.activeTab.id, 'signin');
    assert.equal(popup.surface.level.getChild('level'), null);
  } finally {
    old.dispose();
    close(root, popup);
  }
});

test('15G2B native Popup explicit event order, final result and reentrant removal', () => {
  const root = newRoot();
  let popup;
  try {
    popup = new Ctx2UiPopupRuntime(root, SIGN_IN_POPUP, {
      invocation: { events: { signin: 'credentials-submitted' } },
    });
    const seen = [];
    popup.onSurfaceEvent((name, path, node) =>
      seen.push([name, path, node.getNode('.control.result.reason')?.getValue()]),
    );
    popup.notifyShown();
    popup.notifyShown();
    popup.setFieldValue('identity', 'ada', true);
    popup.setSensitiveFacts('password', { present: true, valid: true });
    popup.requestAction('signin');
    assert.equal(popup.level.control.result.actionId, 'signin');
    popup.setClosingResult('flow');
    popup.dispose();
    assert.deepEqual(
      seen.map((x) => x[0]),
      ['shown', 'credentials-submitted', 'disposing'],
    );
    assert.equal(seen[1][2], 'action');
    assert.equal(seen[2][2], 'flow');
    assert.equal(root.context.getNode('ctx.ui.level'), null);
    assert.throws(() => popup.requestAction('signin'), /retired|disposed/i);
  } finally {
    close(root, popup);
  }
});

test('15G2B native resource publications use only registered embedded resource names', () => {
  const root = newRoot();
  let popup;
  try {
    popup = new Ctx2UiPopupRuntime(root, SIGN_IN_POPUP);
    assert.equal(popup.level.state.externalAuthProviders.status, 'idle');
    popup.setResourceStatus('externalAuthProviders', 'ready');
    popup.setResource('externalAuthProviders', [{ provider: 'example', label: 'Example' }]);
    assert.equal(popup.level.state.externalAuthProviders.status, 'ready');
    assert.equal(popup.level.data.resources.runtime.externalAuthProviders[0].provider, 'example');
    assert.throws(() => popup.setResource('undeclaredResource', []), /unknown|undeclared/i);
  } finally {
    close(root, popup);
  }
});

test('15G2B native owner is identity-bound to parent and rejects malformed/foreign popup', () => {
  const a = newRoot(),
    b = newRoot();
  let first, child;
  try {
    assert.throws(
      () => new Ctx2UiPopupRuntime(a, { ...SIGN_IN_POPUP, initialTab: 'missing' }),
      /invalid/i,
    );
    assert.equal(a.context.getNode('ctx.ui'), null);
    first = new Ctx2UiPopupRuntime(a, REGISTER_POPUP);
    assert.throws(
      () => new Ctx2UiPopupRuntime(b, SIGN_IN_POPUP, { parent: first.surface }),
      /foreign|different|belongs/i,
    );
    child = new Ctx2UiPopupRuntime(a, SIGN_IN_POPUP, { parent: first.surface });
    assert.equal(child.levelPath, first.levelPath + '.level');
    assert.throws(() => first.dispose(), /child|nested/i);
    child.dispose();
    first.dispose();
    assert.equal(a.context.getNode('ctx.ui.level'), null);
  } finally {
    close(a, child, first);
    b.dispose();
  }
});

const storageDefinition = {
  id: 'administration.storage',
  initialTab: 'configuration',
  showLanguageSelection: true,
  allowDebugger: true,
  allowFontScale: true,
  fields: [
    { id: 'adapterId', label: 'Adapter', type: 'text', autocomplete: 'off', required: false },
  ],
  rules: [],
  tabs: [
    {
      id: 'configuration',
      title: { title: 'Configuration', subtitle: '', icon: '' },
      content: [
        {
          id: 'configuration-body',
          kind: 'feature-content',
          children: [
            {
              id: 'adapter-variant',
              kind: 'feature-content',
              variantField: 'adapterId',
              variants: {
                json: [{ id: 'json-file-path', kind: 'feature-content' }],
                sqlserver: [{ id: 'sql-server-name', kind: 'feature-content' }],
              },
            },
          ],
        },
      ],
      actions: [],
    },
    {
      id: 'files',
      title: { title: 'Files', subtitle: '', icon: '' },
      content: [],
      actions: [],
      visibleWhen: "#data.current.adapterId == 'json'",
      requiredWhen: "#data.current.adapterId == 'json'",
      invalidateOn: ['adapterId'],
    },
    {
      id: 'connection',
      title: { title: 'Connection', subtitle: '', icon: '' },
      content: [],
      actions: [],
      visibleWhen: "#data.current.adapterId == 'sqlserver'",
      enabledWhen: "#data.current.adapterId == 'sqlserver'",
    },
  ],
};

test('15G2B reactive storage tabs and provider subtrees use original policies and real hyphenated native components', () => {
  const root = newRoot(),
    old = legacy(storageDefinition);
  let popup;
  try {
    popup = new Ctx2UiPopupRuntime(root, storageDefinition);
    assert.equal(popup.tabVisible('files'), old.tabVisible('files'));
    popup.setFieldValue('adapterId', 'json', true);
    old.setFieldValue('adapterId', 'json', true);
    assert.equal(popup.tabVisible('files'), old.tabVisible('files'));
    assert.equal(popup.tabRequired('files'), old.tabRequired('files'));
    assert.equal(popup.tabInvalidated('files'), old.tabInvalidated('files'));
    popup.selectTab('files');
    old.selectTab('files');
    assert.equal(popup.activeTab.id, old.activeTab.id);
    popup.acknowledgeTab('files');
    old.acknowledgeTab('files');
    assert.equal(popup.tabInvalidated('files'), false);
    popup.setFieldValue('adapterId', 'sqlserver', true);
    old.setFieldValue('adapterId', 'sqlserver', true);
    assert.equal(popup.activeTab.id, old.activeTab.id);
    assert.equal(popup.tabVisible('connection'), old.tabVisible('connection'));
    assert.ok(
      root.context.getNode(popup.levelPath + '.layout.tabs.configuration["configuration-body"]'),
    );
    assert.ok(
      root.context.getNode(
        popup.levelPath + '.layout.tabs.configuration["configuration-body"]["adapter-variant"]',
      ),
    );
    assert.ok(
      root.context.getNode(
        popup.levelPath +
          '.layout.tabs.configuration["configuration-body"]["adapter-variant"]["sql-server-name"]',
      ),
    );
  } finally {
    old.dispose();
    close(root, popup);
  }
});

test('15G2B provider resources update the original embedded semantic layout without opening new popup owners', () => {
  const root = newRoot();
  let popup;
  try {
    popup = new Ctx2UiPopupRuntime(root, SIGN_IN_POPUP);
    const base = popup.levelPath + '.layout.tabs.signin.column0["signin-providers"]';
    const resource = [
      { provider: 'contoso', label: 'Contoso', registered: true, enabled: true, configured: true },
    ];
    popup.setResource('externalAuthProviders', resource);
    popup.setResourceStatus('externalAuthProviders', 'ready');
    assert.equal(root.context.getNode(popup.levelPath + '.level'), null);
    assert.equal(popup.level.state.externalAuthProviders.status, 'ready');
    assert.ok(
      root.context.getNode(base + '.providerList["contoso"]') ||
        root.context.getNode(base + '.providerList.contoso'),
      'registered provider should have physical semantic action',
    );
  } finally {
    close(root, popup);
  }
});

test('15G2B popup-wide actions use same declarative rule and root semantic action rather than Auth tab footer', () => {
  const definition = {
    ...storageDefinition,
    actions: [
      { id: 'cancel', label: 'Cancel', type: 'button' },
      { id: 'save', label: 'Save', type: 'submit', enabledWhen: '#data.fields.adapterId.valid' },
    ],
  };
  const root = newRoot(),
    old = legacy(definition);
  let popup;
  try {
    popup = new Ctx2UiPopupRuntime(root, definition);
    const requests = [];
    popup.onAction((item) => requests.push(item.actionId));
    assert.equal(popup.level.state.actions.save, old.level.state.actions.save);
    popup.requestAction('save');
    assert.deepEqual(requests, []);
    popup.setFieldValue('adapterId', 'json', true);
    old.setFieldValue('adapterId', 'json', true);
    assert.equal(popup.level.state.actions.save, old.level.state.actions.save);
    popup.requestAction('save');
    assert.deepEqual(requests, ['save']);
    assert.equal(popup.level.control.result.actionId, 'save');
    assert.ok(root.context.getNode(popup.levelPath + '.layout.actions.save'));
  } finally {
    old.dispose();
    close(root, popup);
  }
});

test('unsaved-changes Save eligibility resolves from physical params without warnings', () => {
  const root = newRoot();
  let parent;
  try {
    // The decision is nested beneath an existing UI surface.
    parent = new Ctx2UiPopupRuntime(root, SIGN_IN_POPUP);
    for (const allowSaving of [false, true]) {
      const popup = new Ctx2UiPopupRuntime(root, UNSAVED_CHANGES_POPUP, {
        parent: parent.surface,
        invocation: { params: { allowSaving } },
      });
      try {
        const base = popup.levelPath;
        assert.equal(popup.level.state.actions.save, allowSaving);
        assert.equal(popup.level.state.expressionErrors['action.save'], undefined);
        assert.equal(
          root.context.getNode(base + '.control.invocation.params.allowSaving')?.getValue(),
          allowSaving,
        );
        assert.equal(root.context.getNode(base + '.data.content.allowSaving'), null);
      } finally {
        popup.dispose();
      }
    }
  } finally {
    close(root, parent);
  }
});

test('15G2B malformed rule produces physical expression error and fails closed', () => {
  const root = newRoot();
  let popup;
  try {
    popup = new Ctx2UiPopupRuntime(root, {
      ...storageDefinition,
      rules: [{ id: 'bad', expression: 'undeclaredPopupLexical === true' }],
    });
    assert.equal(popup.level.state.rules.bad, false);
    assert.ok(String(popup.level.state.expressionErrors['rule.bad']).length > 0);
  } finally {
    close(root, popup);
  }
});

test('15G2B non-auth static single-view popup retains no artificial tab owner', () => {
  const root = newRoot();
  let popup;
  try {
    popup = new Ctx2UiPopupRuntime(root, {
      id: 'test.message',
      showLanguageSelection: false,
      allowFontScale: false,
      allowDebugger: false,
      fields: [],
      rules: [],
      view: {
        id: 'only',
        title: { title: 'Title', subtitle: '', icon: '' },
        content: [{ id: 'info-note', kind: 'note', icon: '', text: 'Message' }],
        actions: [{ id: 'done', label: 'Done', type: 'button' }],
      },
    });
    assert.equal(popup.hasTabs, false);
    assert.equal(popup.activeTab.id, 'only');
    assert.equal(root.context.getNode(popup.levelPath + '.state.tab'), null);
    assert.equal(root.context.getNode(popup.levelPath + '.layout.tabs'), null);
    assert.ok(root.context.getNode(popup.levelPath + '.layout.content'));
    const requests = [];
    popup.onAction((x) => requests.push(x.actionId));
    popup.requestAction('done');
    assert.deepEqual(requests, ['done']);
  } finally {
    close(root, popup);
  }
});

test('15G2B retired native owner cannot publish credentials, action or resources', () => {
  const root = newRoot();
  let popup;
  try {
    popup = new Ctx2UiPopupRuntime(root, SIGN_IN_POPUP);
    const old = popup.surface.level.getNode('.data.current.identity');
    popup.dispose();
    assert.equal(root.context.getNode('ctx.ui.level'), null);
    for (const operation of [
      () => popup.setFieldValue('identity', 'x', true),
      () => popup.setSensitiveFacts('password', { present: true, valid: true }),
      () => popup.requestAction('signin'),
      () => popup.setResourceStatus('externalAuthProviders', 'ready'),
    ])
      assert.throws(operation, /retired|disposed/i);
    assert.throws(() => old.setValue('x'), /deleted|attached|tree/i);
  } finally {
    close(root, popup);
  }
});

test('15G2B thrown disposing observer must not strand physical popup or credential fact watchers', () => {
  const root = newRoot();
  let popup;
  try {
    popup = new Ctx2UiPopupRuntime(root, SIGN_IN_POPUP);
    popup.onSurfaceEvent((event) => {
      if (event === 'disposing') throw new Error('renderer-disposal-fault');
    });
    assert.throws(() => popup.dispose(), /renderer-disposal-fault/);
    assert.equal(
      root.context.getNode('ctx.ui.level'),
      null,
      'a throwing presentation observer must not leave the surface attached',
    );
  } finally {
    close(root, popup);
  }
});

test('15G2B action callback can dispose popup without later stale action notification', () => {
  const root = newRoot();
  let popup;
  try {
    popup = new Ctx2UiPopupRuntime(root, SIGN_IN_POPUP, {
      invocation: { events: { signin: 'submitted' } },
    });
    popup.setFieldValue('identity', 'ada', true);
    popup.setSensitiveFacts('password', { present: true, valid: true });
    let businessCalls = 0;
    popup.onAction(() => businessCalls++);
    popup.onSurfaceEvent((event) => {
      if (event === 'submitted') popup.dispose();
    });
    popup.requestAction('signin');
    assert.equal(businessCalls, 0);
    assert.equal(root.context.getNode('ctx.ui.level'), null);
  } finally {
    close(root, popup);
  }
});

test('15G2B sensitive facts are physical and no raw credential is reachable anywhere under native Popup', () => {
  const root = newRoot();
  let popup;
  try {
    popup = new Ctx2UiPopupRuntime(root, SIGN_IN_POPUP);
    popup.setSensitiveFacts('password', {
      valid: true,
      present: true,
      length: 17,
      hasAlpha: true,
      hasNumber: true,
    });
    const all = [];
    function visit(node) {
      all.push(JSON.stringify(node.getValue()));
      for (const child of node.getChildren()) visit(child);
    }
    visit(popup.surface.level);
    assert.ok(!all.some((x) => String(x).includes('secret-user-pass')));
    assert.equal(
      root.context.getNode(popup.levelPath + '.data.fields.password.present').getValue(),
      true,
    );
    assert.equal(root.context.getNode(popup.levelPath + '.data.fields.password.value'), null);
    assert.equal(popup.level.data.fields.password.value, undefined);
  } finally {
    close(root, popup);
  }
});

test('15G2B native Popup reconciliation restores an absent static semantic child without remounting its owner', () => {
  const root = newRoot();
  let popup;
  try {
    popup = new Ctx2UiPopupRuntime(root, SIGN_IN_POPUP);
    const path = popup.levelPath + '.layout.tabs.signin["signin-intro"].body';
    const original = root.context.getNode(path);
    assert.ok(original, 'original intro child exists');
    const physicalIntro = root.context.getNode(
      popup.levelPath + '.layout.tabs.signin["signin-intro"]',
    );
    original.delete();
    assert.equal(root.context.getNode(path), null);
    popup.reconcileTabLayout('signin');
    assert.ok(
      root.context.getNode(path),
      'native reconcile re-publishes missing static layout child',
    );
    assert.strictEqual(
      root.context.getNode(physicalIntro.getPath()),
      physicalIntro,
      'preserve mounted component parent identity',
    );
    popup.reconcileTabLayout('signin');
    assert.strictEqual(
      root.context.getNode(physicalIntro.getPath()),
      physicalIntro,
      'idempotent reconciliation',
    );
  } finally {
    close(root, popup);
  }
});

test('15G2B single-view Reset and Change Password reuse the original sensitive-rule definitions', async () => {
  const [{ RESET_PASSWORD_POPUP }, { CHANGE_PASSWORD_POPUP }] = await Promise.all([
    import('../../dist/popups/auth/reset-password-definition.js'),
    import('../../dist/popups/auth/change-password-definition.js'),
  ]);
  for (const definition of [RESET_PASSWORD_POPUP, CHANGE_PASSWORD_POPUP]) {
    const root = newRoot(),
      old = legacy(definition);
    let popup;
    try {
      popup = new Ctx2UiPopupRuntime(root, definition);
      assert.equal(popup.hasTabs, false);
      assert.equal(popup.activeTab.id, old.activeTab.id);
      assert.deepEqual(Object.keys(popup.level.state.rules), Object.keys(old.level.state.rules));
      popup.setSensitiveFacts('password', {
        present: true,
        valid: true,
        length: 12,
        lengthValid: true,
        hasAlpha: true,
        hasNumber: true,
        hasSymbol: true,
      });
      popup.setSensitiveFacts('confirmPassword', { present: true, valid: true, matches: true });
      old.setSensitiveFacts('password', {
        present: true,
        valid: true,
        length: 12,
        lengthValid: true,
        hasAlpha: true,
        hasNumber: true,
        hasSymbol: true,
      });
      old.setSensitiveFacts('confirmPassword', { present: true, valid: true, matches: true });
      const rule = definition.id === 'auth.resetPassword' ? 'canReset' : 'canChange';
      assert.equal(popup.level.state.rules[rule], old.level.state.rules[rule]);
      popup.reconcileTabLayout(popup.activeTab.id);
      assert.ok(root.context.getNode(popup.levelPath + '.layout.content'));
    } finally {
      old.dispose();
      close(root, popup);
    }
  }
});

test('15G2B owner retirement by native root invalidates popup and prevents credential facts from surviving', () => {
  const root = newRoot();
  const popup = new Ctx2UiPopupRuntime(root, SIGN_IN_POPUP);
  popup.setSensitiveFacts('password', { present: true, valid: true, length: 9 });
  const level = popup.surface.level;
  root.dispose();
  assert.equal(popup.isActive, false);
  assert.throws(
    () => popup.setSensitiveFacts('password', { present: true, valid: true }),
    /retired|disposed/i,
  );
  assert.throws(() => popup.level, /retired|disposed/i);
  assert.equal(level.getChildren().length, 0);
  popup.dispose();
});

test('native Auth Popup layout includes root, title, tabs, credentials and actions with scoped selectors', () => {
  const root = newRoot();
  const popup = new Ctx2UiPopupRuntime(root, SIGN_IN_POPUP);
  try {
    const layout = popup.surface.nodes.layout;
    assert.equal(layout.getKind(), 'ui-layout');
    assert.equal(layout.getValue().domSelector, '[data-popup-layout-id="layout"]');
    assert.equal(
      layout.getChild('title').getValue().domSelector,
      '[data-popup-layout-id="popup-title"]',
    );
    assert.equal(layout.getChild('tabs').getValue().domSelector, '[data-popup-tab]');
    assert.equal(
      layout.getChild('tabs').getChild('signin').getValue().domSelector,
      '[data-popup-tab="signin"]',
    );
    const signin = layout.getChild('tabs').getChild('signin');
    const selectors = [];
    const walk = (node) => {
      const selector = node.getValue()?.domSelector;
      if (selector) selectors.push(selector);
      for (const child of node.getChildren()) walk(child);
    };
    walk(signin);
    assert.ok(selectors.some((selector) => selector.includes('data-popup-layout-id')));
    assert.ok(selectors.some((selector) => selector.includes('signin')));
    assert.ok(
      !selectors.some((selector) => selector.includes('data-popup-layout-id="[')),
      'already authored popup CSS selectors must never be wrapped a second time',
    );
    assert.equal(
      layout
        .getChild('tabs')
        .getChild('signin')
        .getChild('column0')
        .getChild('signin-providers')
        .getChild('providerList')
        .getValue().domSelector,
      '[data-popup-layout-id="signin-provider-list"]',
    );
    assert.equal(
      layout.getChild('title').getChild('caption').getValue().domSelector,
      '[data-popup-layout-id="popup-title"]',
    );
    assert.equal(
      layout
        .getChild('tabs')
        .getChild('signin')
        .getChild('signin-intro')
        .getChild('body')
        .getValue().domSelector,
      '[data-popup-layout-id="signin-intro"]',
    );
  } finally {
    close(root, popup);
  }
});

test('all Auth/Message/Storage popup layout descendants publish resolvable CSS selectors', async () => {
  const [{ RESET_PASSWORD_POPUP }, { CHANGE_PASSWORD_POPUP }, { createMessagePopupDefinition }] =
    await Promise.all([
      import('../../dist/popups/auth/reset-password-definition.js'),
      import('../../dist/popups/auth/change-password-definition.js'),
      import('../../dist/popups/messages/definitions.js'),
    ]);
  const variants = [
    SIGN_IN_POPUP,
    REGISTER_POPUP,
    RESET_PASSWORD_POPUP,
    CHANGE_PASSWORD_POPUP,
    createMessagePopupDefinition('message.alert', 'Notice', [{ id: 'close', label: 'Close' }]),
    createMessagePopupDefinition('message.error', 'Error', [
      { id: 'retry', label: 'Retry' },
      { id: 'cancel', label: 'Cancel' },
    ]),
    storageDefinition,
  ];
  for (const definition of variants) {
    const root = newRoot();
    let popup;
    try {
      popup = new Ctx2UiPopupRuntime(root, definition);
      const layout = popup.surface.nodes.layout;
      let count = 0;
      const visit = (node) => {
        const selector = node.getValue()?.domSelector;
        assert.equal(
          typeof selector,
          'string',
          `${definition.id}: ${node.getPath()} selector missing`,
        );
        assert.ok(selector.length > 0, `${definition.id}: ${node.getPath()} selector empty`);
        assert.ok(
          !/^[a-z][\w-]*$/i.test(selector),
          `${definition.id}: plain id left as CSS element tag: ${selector}`,
        );
        assert.ok(
          !selector.includes('data-popup-layout-id="['),
          `${definition.id}: authored selector double wrapped: ${selector}`,
        );
        count++;
        for (const child of node.getChildren()) visit(child);
      };
      visit(layout);
      assert.ok(count >= 10, `${definition.id}: popup layout unexpectedly incomplete`);
      assert.equal(root.context.getNode(layout.getPath()), layout);
    } finally {
      close(root, popup);
    }
  }
});

test('page templates accept formatter-wrapped block directives', async () => {
  const { renderUiPageTemplate } = await import('../../dist/runtime/content/template.js');
  const template =
    '{{#if\n show}}{{#each\n items as item}}{{#if\n item.visible}}{{ item.text }}{{/if}}{{/each}}{{/if}}';
  const items = [
    { visible: true, text: '<safe>' },
    { visible: false, text: 'hidden' },
  ];
  assert.equal(renderUiPageTemplate(template, { show: true, items }), '&lt;safe&gt;');
  assert.equal(renderUiPageTemplate(template, { show: false, items }), '');
});

test('R3 shared reset popup has a localized read-only identity without altering credential fields or rules', async () => {
  const {
    RESET_PASSWORD_POPUP,
    createResetPasswordPopupDefinition,
    passwordRecoveryIdentityText,
    passwordRecoveryRequestIdentityText,
  } = await import('../../dist/popups/auth/reset-password-definition.js');
  const { renderUiPageTemplate } = await import('../../dist/runtime/content/template.js');
  const { resolvePopupTextParts, resolvePopupMessageValue } =
    await import('../../dist/popups/popup-definition.js');
  const { readFile } = await import('node:fs/promises');
  const identity = {
    accountName: '<script>Account</script>',
    username: 'example',
    email: 'account@example.test',
  };
  const definition = createResetPasswordPopupDefinition(identity);
  assert.equal(definition.fields, RESET_PASSWORD_POPUP.fields);
  assert.equal(definition.rules, RESET_PASSWORD_POPUP.rules);
  assert.deepEqual(
    definition.view.actions.map((action) => action.id),
    ['resetPassword'],
  );
  const section = definition.view.content.find((item) => item.id === 'reset-password-section');
  const note = section.children[0];
  assert.equal(note.kind, 'note');
  assert.equal(note.id, 'recovery-account');
  assert.deepEqual(note.text, passwordRecoveryIdentityText(identity));
  const english = resolvePopupTextParts(note.text, 'EN');
  const greek = resolvePopupTextParts(note.text, 'EL');
  assert.match(
    english.map((part) => part.text).join(''),
    /Account:.*Username: example.*Email: account@example.test/,
  );
  assert.match(greek.map((part) => part.text).join(''), /Λογαριασμός:.*Όνομα χρήστη: example/);
  assert.deepEqual(
    english.filter((part) => part.bold).map((part) => part.text),
    [identity.accountName, identity.username],
  );
  assert.deepEqual(
    english.filter((part) => part.italic).map((part) => part.text),
    [identity.email],
  );
  assert.equal(createResetPasswordPopupDefinition(null), RESET_PASSWORD_POPUP);
  const root = newRoot();
  const popup = new Ctx2UiPopupRuntime(root, definition, {
    invocation: { params: { accountIdentity: identity } },
  });
  try {
    assert.equal(popup.level.data.content.accountIdentity.email, identity.email);
    assert.equal(Object.keys(popup.level.data.fields).length, 2);
    const findNote = (node) =>
      node.getName() === 'recovery-account' || node.getChildren().some(findNote);
    assert.ok(findNote(popup.surface.nodes.layout));
  } finally {
    close(root, popup);
  }
  const template = await readFile(
    new URL('../../src/pages/messages/Alert.html', import.meta.url),
    'utf8',
  );
  for (const language of ['EN', 'EL']) {
    const html = renderUiPageTemplate(template, {
      $message: { text: 'Result', accountIdentity: resolvePopupMessageValue(note.text, language) },
    });
    assert.match(html, /&lt;script&gt;Account&lt;\/script&gt;/);
    assert.doesNotMatch(html, /<script>/);
    assert.ok(html.includes('<strong>&lt;script&gt;Account&lt;/script&gt;</strong>'));
    assert.ok(html.includes('<strong>example</strong>'));
    assert.match(html, /<em>account@example\.test<\/em\s*>/);
    for (const [submitted, expected] of [
      ['<user>', /<strong>&lt;user&gt;<\/strong>/],
      ['submitted@example.test', /<em>submitted@example\.test<\/em\s*>/],
    ]) {
      const requestHtml = renderUiPageTemplate(template, {
        $message: {
          text: 'Result',
          accountIdentity: resolvePopupMessageValue(
            passwordRecoveryRequestIdentityText(submitted),
            language,
          ),
        },
      });
      assert.match(requestHtml, expected);
      assert.ok(!requestHtml.includes(identity.email));
    }
  }
  assert.doesNotMatch(
    renderUiPageTemplate(template, { $message: { text: 'Invalid' } }),
    /account@example.test/,
  );
});

test('shared message pages render ordinary and formatted messages safely in both languages', async () => {
  const { resolvePopupMessageContent } = await import('../../dist/popups/popup-definition.js');
  const { renderUiPageTemplate } = await import('../../dist/runtime/content/template.js');
  const { readFile } = await import('node:fs/promises');
  for (const name of ['Alert', 'ErrorInfo']) {
    const template = await readFile(
      new URL('../../src/pages/messages/' + name + '.html', import.meta.url),
      'utf8',
    );
    for (const language of ['EN', 'EL']) {
      const plain = { EN: 'Ordinary <message>', EL: 'Απλό <μήνυμα>' };
      const format = {
        kind: 'formatted-text',
        parts: [
          { style: 'plain', text: plain },
          { style: 'bold', text: '<img src=x onerror=alert(1)>' },
          { style: 'italic', text: 'email@example.test' },
        ],
      };
      const html = renderUiPageTemplate(template, {
        $message: resolvePopupMessageContent({ text: format }, language),
      });
      assert.match(html, /<strong\s*>&lt;img src=x onerror=alert\(1\)&gt;<\/strong\s*>/);
      assert.match(html, /<em\s*>email@example\.test<\/em\s*>/);
      assert.ok(!html.includes('<img') && !html.includes('[object Object]'));
      const normal = renderUiPageTemplate(template, {
        $message: resolvePopupMessageContent({ text: plain }, language),
      });
      assert.ok(
        normal.includes(language === 'EN' ? 'Ordinary &lt;message&gt;' : 'Απλό &lt;μήνυμα&gt;'),
      );
      assert.doesNotMatch(normal, /<(?:strong|em)\s*>/);
    }
  }
});

test('message body owns its padding across the dynamically mounted Angular and EJS presenters', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (path) => readFile(new URL('../../../' + path, import.meta.url), 'utf8');
  const ng = await read('shared.UI.NG/src/components/common/popups/MessagePopupContent.css');
  const ejs = await read('ui.EJS1/public/styles/popup.css');
  assert.match(ng, /:host\s*\{[^}]*padding:\s*1\.25rem 1\.4rem;/);
  assert.match(
    ejs,
    /\.error-dialog \.ejs-semantic-popup-message-content\s*\{[^}]*padding:\s*1\.25rem 1\.4rem;/,
  );
});

test('F3 registration verification reservation permits retry after failure, never competing or repeated completion', async () => {
  const { AuthActionTokens } = await import('../../dist/node/auth/action-tokens.js');
  let now = 0;
  const tokens = new AuthActionTokens(() => now);
  const token = tokens.issue('account', 'verify-email', 'original@example.test');
  const reservation = tokens.reserve(token, 'verify-email');
  assert.equal(reservation.status, 'valid');
  assert.equal(reservation.email, 'original@example.test');
  assert.equal(tokens.reserve(token, 'verify-email').status, 'invalid');
  reservation.finish(false);
  const retry = tokens.reserve(token, 'verify-email');
  assert.equal(retry.status, 'valid');
  retry.finish(true);
  retry.finish(false);
  assert.equal(tokens.reserve(token, 'verify-email').status, 'invalid');
  const expiring = tokens.issue('account', 'verify-email');
  const pending = tokens.reserve(expiring, 'verify-email');
  now += 24 * 60 * 60_000;
  pending.finish(false);
  assert.equal(tokens.reserve(expiring, 'verify-email').status, 'invalid');
});

test('F4 registration sends trusted key with creation and classifies rejection without a second request', async () => {
  const { UiHostAuthApi } = await import('../../dist/node/auth/host-auth-api.js');
  const before = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async (url, init) => {
      calls++;
      assert.equal(url, 'https://api.example.test/api/v1/auth/register');
      assert.equal(new Headers(init.headers).get('x-internal-api-key'), 'incorrect-key');
      return Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 });
    };
    const missing = new UiHostAuthApi('https://api.example.test', 'a'.repeat(64), undefined, 'NG1');
    await assert.rejects(
      missing.registerGuest('User', 'user@example.test', 'Pass1!', '127.0.0.1'),
      {
        code: 'REGISTRATION_NOT_CONFIGURED',
      },
    );
    assert.equal(calls, 0);
    const wrong = new UiHostAuthApi(
      'https://api.example.test',
      'a'.repeat(64),
      'incorrect-key',
      'NG1',
    );
    await assert.rejects(wrong.registerGuest('User', 'user@example.test', 'Pass1!', '127.0.0.1'), {
      code: 'REGISTRATION_NOT_CONFIGURED',
    });
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = before;
  }
});

test('F5 shared fallback retains localized confirmation and identity as plain text in both hosts', async () => {
  const { resolvePopupMessageContent } = await import('../../dist/popups/popup-definition.js');
  const params = {
    text: {
      kind: 'formatted-text',
      parts: [
        { text: { EN: 'Delete ', EL: 'Διαγραφή ' }, style: 'plain' },
        { text: '<Entry & name>', style: 'bold' },
      ],
    },
    accountIdentity: {
      kind: 'formatted-text',
      parts: [{ text: 'account@example.test', style: 'italic' }],
    },
  };
  assert.equal(
    resolvePopupMessageContent(params, 'EN').plainText,
    'Delete <Entry & name>\naccount@example.test',
  );
  assert.equal(
    resolvePopupMessageContent(params, 'EL').plainText,
    'Διαγραφή <Entry & name>\naccount@example.test',
  );
  assert.equal(
    resolvePopupMessageContent({ text: 'Ordinary message' }, 'EN').plainText,
    'Ordinary message',
  );
});

test('current UIS email origin is independent of env, but never trusts arbitrary Host or Origin', async () => {
  const { resolveUiEmailOrigin } = await import('../../dist/node/auth/email-origin.js');
  const addresses = ['100.109.95.76', '192.168.1.40', '::ffff:192.168.1.40', 'fd7a:115c:a1e0::12'];
  const resolve = (origin, port, fallback, host = new URL(origin).host, extra = {}) =>
    resolveUiEmailOrigin(new Headers({ origin, host, ...extra }), port, fallback, addresses);
  for (const [origin, port] of [
    ['http://100.109.95.76:3002', 3002],
    ['http://100.109.95.76:3003', 3003],
    ['http://192.168.1.40:3002', 3002],
    ['http://[fd7a:115c:a1e0::12]:3003', 3003],
    ['https://192.168.1.40', 443],
  ]) {
    assert.equal(resolve(origin, port), origin);
    assert.equal(resolve(origin, port, 'http://localhost:3003'), origin);
    assert.equal(resolve(origin, port, 'https://configured.example.test'), origin);
  }
  for (const origin of [
    'http://localhost:3002',
    'http://127.0.0.1:3002',
    'http://0.0.0.0:3002',
    'http://100.109.95.77:3002',
    'http://100.109.95.76:3004',
    'http://evil.example.test:3002',
    'http://100.109.95.76:3002/path',
    'http://user@100.109.95.76:3002',
  ]) {
    assert.equal(resolve(origin, 3002), undefined);
    assert.equal(
      resolve(origin, 3002, 'https://configured.example.test'),
      'https://configured.example.test',
    );
  }
  const origin = 'http://100.109.95.76:3002';
  assert.equal(resolve(origin, 3002, undefined, 'evil.example.test:3002'), undefined);
  assert.equal(
    resolve(origin, 3002, undefined, new URL(origin).host, { 'sec-fetch-site': 'cross-site' }),
    undefined,
  );
  assert.equal(resolveUiEmailOrigin(new Headers(), 3002), undefined);
  assert.equal(
    resolveUiEmailOrigin(new Headers({ 'x-forwarded-host': new URL(origin).host }), 3002),
    undefined,
  );
  assert.equal(resolveUiEmailOrigin(new Headers(), 3002, 'http://localhost:3003'), undefined);
});

test('registration and recovery transport use the same validated current NG1 and EJS1 origin', async () => {
  const { resolveUiEmailOrigin } = await import('../../dist/node/auth/email-origin.js');
  const { UiHostAuthApi } = await import('../../dist/node/auth/host-auth-api.js');
  const previous = globalThis.fetch;
  const deliveries = [];
  try {
    globalThis.fetch = async (url, init) => {
      deliveries.push({ url, body: JSON.parse(init.body), headers: new Headers(init.headers) });
      return Response.json({ success: true, data: null });
    };
    for (const [host, port] of [
      ['NG1', 3002],
      ['EJS1', 3003],
    ]) {
      const address = '100.109.95.76';
      const origin = `http://${address}:${port}`;
      const current = resolveUiEmailOrigin(
        new Headers({ origin, host: new URL(origin).host }),
        port,
        undefined,
        [address],
      );
      assert.equal(current, origin);
      const api = new UiHostAuthApi(
        'https://api.example.test',
        'a'.repeat(64),
        'trusted-key',
        host,
      );
      await api.sendRegistrationEmail(
        'account',
        `${current}/_manatos/auth/verify-email?token=example`,
        'user@example.test',
      );
      await api.requestPasswordRecovery('user@example.test', current);
      const [registration, recovery] = deliveries.splice(0);
      assert.equal(new URL(registration.body.verificationUrl).origin, origin);
      assert.equal(recovery.body.uiOrigin, origin);
      for (const delivery of [registration, recovery]) {
        assert.equal(delivery.headers.get('x-internal-api-key'), 'trusted-key');
      }
    }
  } finally {
    globalThis.fetch = previous;
  }
});
