/** Step15G2D2B3: presentation expressions read one physical CTX2 Entry owner. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
import { runtimeUserWithoutPlatform } from '../../dist/authorization/ui-authorization.js';
import {
  uiEntryTabs,
  uiEntryResolveLayout,
  uiEntryFooterActions,
} from '../../dist/components/entry/EntryMetadata.js';
import { compileExpression } from '@manatos/shared/modern';
const opts = { clientKind: 'g2d2b3-entry-expression', clientVersion: '1', runtimeMode: 'test' };
const caller = {
  source: 'renderer',
  sourcePath: 'entry.test',
  purpose: 'verify native presentation',
};
const open = (
  entity = 'sys-users',
  current = { id: 'alice', name: 'Alice', hasPassword: true },
) => {
  const root = new Ctx2UiRoot(opts);
  root.setUser(
    runtimeUserWithoutPlatform(
      { id: 'alice', name: 'Alice', role: 'Admin' },
      root.currentPlatformId,
    ),
  );
  const page = new Ctx2UiEntryPageRuntime(root, entity, { original: current, current });
  return {
    root,
    page,
    close() {
      page.dispose();
      root.dispose();
    },
  };
};
const scope = (record, mode = 'edit', permissions = { create: true }) => ({
  ...record,
  mode,
  permissions,
  fields: {},
});

test('15G2D2B3: native physical id and $user are evaluated together by the shared evaluator', () => {
  const x = open();
  try {
    const ctx = x.page.presentationExpressionContext;
    assert.equal(
      ctx.evaluateExpression('id === $user.fields.id.value', scope({ id: 'forged' }), caller),
      true,
    );
    assert.equal(ctx.evaluateExpression('#state.entry.mode === "view"', scope({}), caller), true);
    assert.equal(
      ctx.evaluateExpression('ctx.company.currentPlatform != null', scope({}), caller),
      true,
    );
    x.page.records.writeCurrent('id', 'bob');
    assert.equal(
      ctx.evaluateExpression('id === $user.fields.id.value', scope({ id: 'alice' }), caller),
      false,
    );
    x.root.setUser(
      runtimeUserWithoutPlatform(
        { id: 'bob', name: 'Bob', role: 'Admin' },
        x.root.currentPlatformId,
      ),
    );
    assert.throws(
      () => ctx.evaluateExpression('id === $user.fields.id.value', scope({}), caller),
      /retired|active/i,
      'a former principal must not read through an attached Entry owner',
    );
    const replacement = new Ctx2UiEntryPageRuntime(x.root, 'sys-users', {
      original: { id: 'bob', name: 'Bob' },
      current: { id: 'bob', name: 'Bob' },
    });
    try {
      assert.equal(
        replacement.presentationExpressionContext.evaluateExpression(
          'id === $user.fields.id.value',
          scope({}),
          caller,
        ),
        true,
      );
    } finally {
      replacement.dispose();
    }
  } finally {
    x.close();
  }
});

test('15G2D2B3: record-only mode and permissions preserve lexical presentation policy', () => {
  const x = open();
  try {
    const ctx = x.page.presentationExpressionContext;
    assert.equal(
      ctx.evaluateExpression(
        "mode !== 'create' && permissions.create === true",
        scope({}, 'edit', { create: true }),
        caller,
      ),
      true,
    );
    assert.equal(
      ctx.evaluateExpression(
        "mode !== 'create' && permissions.create === true",
        scope({}, 'create', { create: true }),
        caller,
      ),
      false,
    );
    assert.equal(
      ctx.evaluateExpression(
        'fields.name.value == null',
        { ...scope({}, 'edit', {}), fields: { name: { value: 'Alice' } } },
        caller,
      ),
      false,
    );
  } finally {
    x.close();
  }
});

test('15G2D2B3: existing Entry layout spans read the injected native presentation capability', () => {
  const x = open();
  try {
    const tabs = uiEntryResolveLayout(
      [{ kind: 'field', field: 'name', span: { expression: 'mode === "edit" ? 6 : 12' } }],
      { fieldDefinition: { name: { type: 'string' } } },
      {
        path: 'entry.native.test',
        expressionScope: scope({ name: 'Alice' }),
        expressionContext: x.page.presentationExpressionContext,
      },
    );
    assert.equal(tabs[0].span, 6);
    const next = uiEntryResolveLayout(
      [{ kind: 'field', field: 'name', span: { expression: 'mode === "edit" ? 6 : 12' } }],
      { fieldDefinition: { name: { type: 'string' } } },
      {
        path: 'entry.native.test',
        expressionScope: scope({ name: 'Alice' }, 'view'),
        expressionContext: x.page.presentationExpressionContext,
      },
    );
    assert.equal(next[0].span, 12);
  } finally {
    x.close();
  }
});

test('15G2D2B3: Entry action policy cannot elevate a denied permission via native adapter', () => {
  const x = open();
  try {
    const action = {
      kind: 'flow',
      flow: 'test-flow',
      label: 'Test',
      visible: { expression: 'permissions.create === true' },
      enabled: { expression: 'id === $user.fields.id.value' },
    };
    const layout = (permissions) =>
      uiEntryResolveLayout(
        [{ kind: 'action', action: 'x' }],
        { fieldDefinition: {} },
        {
          path: 'entry.native.action',
          actions: { x: action },
          expressionScope: scope({ id: 'alice' }, 'edit', permissions),
          expressionContext: x.page.presentationExpressionContext,
        },
      );
    assert.equal(layout({ create: true }).length, 1);
    assert.equal(layout({ create: true })[0].enabled, true);
    assert.equal(layout({ create: false }).length, 0);
    x.page.records.writeCurrent('id', 'not-alice');
    assert.equal(layout({ create: true })[0].enabled, false);
  } finally {
    x.close();
  }
});

test('15G2D2B3: real metadata Entry tabs preserve record-only legacy visibility and layout parity', () => {
  const x = open('sys-principals', {
    id: 'alice',
    principalType: 'Person',
    firstName: 'Alice',
    lastName: 'Test',
  });
  try {
    for (const mode of ['view', 'edit', 'create']) {
      const inputs = {
        mode,
        permissions: { create: true, delete: false },
        record: { id: 'alice', principalType: 'Person', firstName: 'Alice', lastName: 'Test' },
      };
      assert.deepEqual(
        uiEntryTabs('sys-principals', 'EN', {
          ...inputs,
          expressionContext: x.page.presentationExpressionContext,
        }),
        uiEntryTabs('sys-principals', 'EN', inputs),
      );
    }
  } finally {
    x.close();
  }
});

test('15G2D2B3: mixed native CTX and lexical Entry facts evaluate without shadowing permissions', () => {
  const x = open();
  const ctx = x.page.presentationExpressionContext;
  try {
    assert.equal(
      ctx.evaluateExpression('mode === "edit" && $user.fields.id.value != null', scope({}), caller),
      true,
    );
    assert.equal(
      ctx.evaluateExpression('mode === "view" && $user.fields.id.value != null', scope({}), caller),
      false,
    );
    assert.equal(
      ctx.evaluateExpression(
        'permissions.create === true && #state.entry.mode === "view"',
        scope({}, 'edit', { create: true }),
        caller,
      ),
      true,
    );
    const action = {
      kind: 'flow',
      flow: 'test-flow',
      label: 'Test',
      visible: {
        expression:
          'mode === "edit" && permissions.create === true && $user.fields.id.value != null',
      },
    };
    const layout = (permissions) =>
      uiEntryResolveLayout(
        [{ kind: 'action', action: 'x' }],
        { fieldDefinition: {} },
        {
          path: 'entry.native.mixed',
          actions: { x: action },
          expressionScope: scope({}, 'edit', permissions),
          expressionContext: ctx,
        },
      );
    assert.equal(layout({ create: true }).length, 1);
    assert.equal(layout({ create: false }).length, 0);
    assert.equal(
      ctx.evaluateExpression(
        'id === $user.fields.id.value && mode === "edit"',
        scope({ id: 'forged' }),
        caller,
      ),
      true,
      'physical record fields must not be shadowed by supplied lexical record values',
    );
    // Field policy uses the compiled form of the same expression contract.
    const compiled = compileExpression(
      'permissions.create === true && mode === "edit" && $user.fields.id.value != null',
    );
    assert.equal(
      x.page.policyExpressionContext.evaluateCompiledExpression(
        compiled,
        scope({}, 'edit', { create: true }),
        caller,
      ),
      true,
    );
    assert.equal(
      x.page.policyExpressionContext.evaluateCompiledExpression(
        compiled,
        scope({}, 'edit', { create: false }),
        caller,
      ),
      false,
    );
  } finally {
    x.close();
  }
  assert.throws(
    () => ctx.evaluateExpression('1 === 1', scope({}), caller),
    /retired|disposed|active/i,
  );
});

test('15G2D2B3: native presentation refuses reads during partial user publication', () => {
  const x = open();
  let checks = 0;
  try {
    const ctx = x.page.presentationExpressionContext;
    const unsubscribe = x.root.context.subscribe((event) => {
      if (event.action === 'deleting' || x.root.isReady) return;
      checks++;
      assert.throws(() => ctx.evaluateExpression('1 === 1', scope({}), caller), /not ready/i);
    });
    try {
      x.root.setUser(
        runtimeUserWithoutPlatform(
          { id: 'bob', name: 'Bob', role: 'Admin' },
          x.root.currentPlatformId,
        ),
      );
    } finally {
      unsubscribe();
    }
    assert.ok(checks > 0, 'native publication did not expose its readiness gate to a callback');
    assert.throws(
      () => ctx.evaluateExpression('1 === 1', scope({}), caller),
      /retired|active/i,
      'the previous Entry must retire after a real principal switch',
    );
  } finally {
    x.close();
  }
});

test('15G2D2B3: native presentation evaluation is observational, not another CTX writer', () => {
  const x = open();
  try {
    const before = x.page.records
      .branch('current')
      .getChildren()
      .map((node) => [node.getName(), node.getValue()]);
    const level = x.page.surface.nodes.level;
    const ctx = x.page.presentationExpressionContext;
    for (let i = 0; i < 5; i++) {
      assert.equal(ctx.evaluateExpression('id === $user.fields.id.value', scope({}), caller), true);
      assert.equal(
        ctx.evaluateExpression(
          'permissions.create === true',
          scope({}, 'view', { create: true }),
          caller,
        ),
        true,
      );
      uiEntryTabs('sys-users', 'EN', {
        mode: 'view',
        permissions: {},
        record: { id: 'alice', name: 'Alice', hasPassword: true },
        expressionContext: ctx,
      });
    }
    assert.strictEqual(x.page.surface.nodes.level, level);
    assert.deepEqual(
      x.page.records
        .branch('current')
        .getChildren()
        .map((node) => [node.getName(), node.getValue()]),
      before,
    );
  } finally {
    x.close();
  }
});

test('R3 footer resolves actual User metadata, capabilities and live CTX2 visibility', () => {
  const root = new Ctx2UiRoot({
    ...opts,
    clientFeatures: { allowAdminEmailVerification: true },
  });
  root.setUser(
    runtimeUserWithoutPlatform(
      { id: 'alice', name: 'Alice', role: 'Admin' },
      root.currentPlatformId,
    ),
  );
  const current = { id: 'bob', name: 'Bob', emailVerified: false };
  const page = new Ctx2UiEntryPageRuntime(root, 'sys-users', { original: current, current });
  try {
    const context = {
      mode: 'edit',
      record: current,
      permissions: { update: true, delete: true },
      expressionContext: page.presentationExpressionContext,
      runtime: root,
    };
    const actions = (override = {}, language = 'EN') =>
      uiEntryFooterActions('sys-users', language, { ...context, ...override });
    assert.deepEqual(
      actions().map((a) => [a.key, a.placement, a.tone, a.emphasis, a.enabled]),
      [
        ['verifyEmail', 'footer-leading', 'success', 'solid', true],
        ['delete', 'footer-leading', 'danger', 'solid', true],
        ['save', 'footer-trailing', 'primary', 'solid', true],
      ],
    );
    assert.notEqual(actions({}, 'EL')[2].label, actions()[2].label);
    page.records.writeCurrent('emailVerified', true);
    assert.deepEqual(
      actions().map((a) => a.key),
      ['delete', 'save'],
    );
    page.records.writeCurrent('id', 'alice');
    assert.equal(actions()[0].enabled, false);
    assert.match(actions()[0].disabledReason, /own user account/i);
    assert.deepEqual(
      actions({ mode: 'create', permissions: { create: true } }).map((a) => a.key),
      ['save'],
    );
    assert.deepEqual(actions({ mode: 'view' }), []);
    assert.deepEqual(actions({ permissions: {} }), []);
  } finally {
    page.dispose();
    root.dispose();
  }
});

test('R3 compact Entry preserves canonical Save with sparse Update capability', () => {
  const context = {
    mode: 'edit',
    record: { id: 'phone' },
    permissions: { update: true },
    viewKey: 'compact',
  };
  assert.deepEqual(
    uiEntryFooterActions('sys-telephone-numbers', 'EN', context).map((a) => a.kind),
    ['save'],
  );
  assert.deepEqual(
    uiEntryFooterActions('sys-telephone-numbers', 'EN', { ...context, permissions: {} }),
    [],
  );
});
