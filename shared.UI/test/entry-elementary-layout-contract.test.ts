import { describe, expect, it } from 'vitest';
import {
  ContextTreeRuntime,
  evaluateExpression,
  type ManatOSRuntimeRootContext,
  type SysBOUITabContentMetadata,
} from '@manatos/shared';
import { uiEntryResolveLayout, uiEntryTabs } from '../src/components/entry/EntryMetadata.js';
import { uiEntryInformationPanel } from '../src/components/entry/EntryInformationPanel.js';
import { Ctx2UiRoot } from '../src/runtime/ctx2-ui-root.js';
import type { EntryTabEmbedded } from '../src/components/entry/embedded/Entry.js';
import { mountEntryLayoutItems } from '../src/components/entry/embedded/LayoutComposition.js';
import type { EntryDefinition } from '../src/components/entry/embedded/Entry.js';
import type {
  UiEmbeddedLayoutWriter,
  UiSemanticContentDefinition,
  UiComponentServiceToken,
  UiEmbeddedContextBinding,
} from '../src/runtime/component.js';
import { UI_COMPONENT_RUNTIME_CATALOGUE } from '../src/runtime/component.js';

const entity = { fieldDefinition: { name: {}, email: {} } };
const collections = { licenses: { label: 'Licenses', entityKey: 'sys-licenses' } };
const resolve = (content: readonly SysBOUITabContentMetadata[]) =>
  uiEntryResolveLayout(content, entity, {
    path: 'entry.test.general',
    collections,
    defaultRepresentation: 'summary',
  });

/** Exercise the real per-kind factory registry, without a second host/CTX authority. */
const mounted = (
  items: ReadonlyArray<ReturnType<typeof resolve>[number]>,
  entityKey = 'sys-users',
): UiSemanticContentDefinition[] => {
  const definitions: UiSemanticContentDefinition[] = [];
  const writer: UiEmbeddedLayoutWriter = {
    mount: (_parent, definition) => {
      definitions.push(definition);
      return {};
    },
    add: () => ({}),
    replaceChildren: () => {},
  };
  mountEntryLayoutItems(
    {},
    writer,
    {
      id: 'generalTab',
      kind: 'entry-tab',
      entityKey,
      selector: '[data-entry-tab-index="0"]',
      tabIndex: 0,
    } as EntryDefinition,
    items,
  );
  return definitions;
};

describe('elementary Entry composition — Step 1.3', () => {
  it('projects one canonical main License layout as elementary Fields and a row break', () => {
    const tab = uiEntryTabs('sys-licenses', 'EN', {
      mode: 'edit',
      permissions: {},
      viewKey: 'main',
    }).find((item) => item.id === 'contents');
    expect(tab?.layout.slice(0, 4)).toMatchObject([
      { kind: 'field', field: 'validFrom', span: 6 },
      { kind: 'field', field: 'validityDuration', span: 6 },
      { kind: 'field', field: 'validUntil', span: 6 },
      { kind: 'break', span: 12 },
    ]);
    expect(tab?.fields.slice(0, 3)).toEqual(['validFrom', 'validityDuration', 'validUntil']);
    expect(mounted(tab?.layout.slice(0, 4) ?? [], 'sys-licenses').map((item) => item.kind)).toEqual(
      ['field-date', 'field-duration', 'field-date', 'entry-layout-slot'],
    );
    expect(tab?.layout.slice(4).map((item) => item.kind)).toEqual(['field', 'field', 'field']);
  });

  it('keeps summary Reference Fields on their canonical selector unless explicitly represented', () => {
    // A designer-defined entity must receive the same behavior as sys-users.
    const source = {
      fieldDefinition: { principal: { type: 'reference' }, caption: { type: 'string' } },
    };
    const layout = uiEntryResolveLayout(
      [
        {
          kind: 'column',
          content: [
            { kind: 'field', field: 'principal' },
            { kind: 'field', field: 'caption' },
            { kind: 'field', field: 'principal', representation: 'entry-link' },
            { kind: 'field', field: 'principal', representation: 'summary' },
          ],
        },
      ],
      source,
      { path: 'entry.synthetic.summary', defaultRepresentation: 'summary' },
    );
    const column = layout[0];
    if (column?.kind !== 'column') throw new Error('Missing summary column');
    expect(column.content).toMatchObject([
      { kind: 'field', field: 'principal' },
      { kind: 'field', field: 'caption', representation: 'summary' },
      { kind: 'field', field: 'principal', representation: 'entry-link' },
      { kind: 'field', field: 'principal', representation: 'summary' },
    ]);
    expect('representation' in column.content[0]!).toBe(false);

    const userEntry = uiEntryTabs('sys-users', 'EN', {
      mode: 'edit',
      permissions: { update: true },
      viewKey: 'main',
    }).find((tab) => tab.id === 'authentication');
    const principal = userEntry?.layout.find(
      (item) => item.kind === 'field' && item.field === 'principalId',
    );
    expect(principal).toMatchObject({ kind: 'field', field: 'principalId' });
    expect(principal && 'representation' in principal).toBe(false);

    // Account Quick View explicitly requests a link and must stay read-only.
    const quickView = uiEntryTabs('sys-users', 'EN', {
      mode: 'view',
      permissions: {},
      viewKey: 'quickView',
    }).find((tab) => tab.id === 'authentication');
    const quickColumn = quickView?.layout[0];
    if (quickColumn?.kind !== 'column') throw new Error('Missing Account summary column');
    expect(quickColumn.content[0]).toMatchObject({
      kind: 'field',
      field: 'principalId',
      representation: 'entry-link',
    });
  });

  it('expands optional semantic composition while keeping unfinished components inert', () => {
    const providers = uiEntryTabs('sys-ext-auth-providers');
    const generalHelp = providers.find((tab) => tab.id === 'general')?.layout.at(-1);
    const secrets = providers.find((tab) => tab.id === 'secrets')?.layout;
    expect(generalHelp).toMatchObject({ kind: 'component', component: { key: 'contextual-help' } });
    expect(secrets?.map((item) => item.kind)).toEqual(['column', 'component']);
    const credentials = secrets?.[0];
    expect(credentials).toMatchObject({ kind: 'column', span: 12, layoutId: '0' });
    if (credentials?.kind !== 'column') throw new Error('Missing credential composition');
    expect(credentials.content).toMatchObject([
      { kind: 'component', component: { key: 'information-panel' }, span: 12 },
      {
        kind: 'component',
        span: 6,
        component: { key: 'workflow-input', options: { name: 'clientId', type: 'text' } },
      },
      {
        kind: 'component',
        span: 6,
        component: {
          key: 'workflow-input',
          options: { name: 'clientSecret', type: 'password', autocomplete: 'new-password' },
        },
      },
      { kind: 'inline' },
    ]);
    const actionsAndStatus = credentials.content[3];
    if (actionsAndStatus?.kind !== 'inline') throw new Error('Missing inline credential row');
    // Declarative authorization is independent of transient input validity;
    // the native workflow controls the latter without copying secrets to CTX.
    expect(actionsAndStatus.content).toMatchObject([
      {
        kind: 'action',
        action: 'changeCredentials',
        enabled: false,
        icon: 'pencil-square',
        tone: 'primary',
      },
      {
        kind: 'action',
        action: 'verifyCredentials',
        enabled: false,
        icon: 'check2-circle',
        tone: 'success',
      },
      {
        kind: 'action',
        action: 'removeCredentials',
        enabled: false,
        icon: 'key',
        tone: 'danger',
      },
      { kind: 'field', field: 'credentialsVerified', representation: 'badge' },
    ]);
    expect(secrets?.[1]).toMatchObject({
      kind: 'component',
      component: { key: 'contextual-help' },
    });
    expect(mounted(secrets ?? []).map((def) => def.kind)).toEqual([
      'entry-layout-group',
      'entry-layout-slot',
    ]);
    const contact = uiEntryTabs('sys-principals').find((tab) => tab.id === 'contact');
    expect(contact?.layout.map((item) => item.kind)).toEqual([
      'component',
      'component',
      'component',
    ]);
    expect(
      contact?.layout.map(
        (item) => item.kind === 'component' && item.component.options?.['sourceKey'],
      ),
    ).toEqual(['emailAddresses', 'telephoneNumbers', 'addresses']);
    const organization = uiEntryTabs('sys-principals', 'EN', {
      mode: 'edit',
      permissions: {},
      record: {},
    }).find((tab) => tab.id === 'organization');
    expect(organization?.layout).toMatchObject([
      { kind: 'component', component: { key: 'hierarchy-tree' } },
    ]);
    expect(mounted(organization?.layout ?? []).map((def) => def.kind)).toEqual([
      'entry-layout-slot',
    ]);
  });

  it('enables credential commands only for authorized, eligible record states', () => {
    const actionsFor = (
      mode: 'view' | 'edit' | 'create',
      permissions: Record<string, boolean>,
      record: Record<string, unknown>,
    ) => {
      const tab = uiEntryTabs('sys-ext-auth-providers', 'EN', {
        mode,
        permissions,
        record,
      }).find((item) => item.id === 'secrets');
      const composition = tab?.layout[0];
      if (composition?.kind !== 'column') throw new Error('Missing credential composition');
      const inline = composition.content[3];
      if (inline?.kind !== 'inline') throw new Error('Missing credential actions');
      return inline.content
        .map((item) => (item.kind === 'action' ? item.enabled : null))
        .slice(0, 3);
    };
    const pair = { clientId: 'client', hasClientSecret: true };
    expect(actionsFor('edit', { update: true }, pair)).toEqual([true, true, true]);
    expect(actionsFor('edit', { update: true }, { clientId: '', hasClientSecret: false })).toEqual([
      true,
      true,
      true,
    ]);
    expect(actionsFor('create', { create: true }, pair)).toEqual([true, true, false]);
    expect(actionsFor('create', { create: true }, {})).toEqual([true, true, false]);
    expect(actionsFor('edit', { update: false }, pair)).toEqual([false, false, false]);
    expect(actionsFor('view', { update: true }, pair)).toEqual([false, false, false]);
  });

  it('renders credential status from canonical values using the real evaluator', () => {
    const layout = uiEntryTabs('sys-ext-auth-providers').find(
      (tab) => tab.id === 'secrets',
    )?.layout;
    const outer = layout?.[0];
    if (outer?.kind !== 'column') throw new Error('Missing credential composition');
    const panel = outer.content[0];
    if (panel?.kind !== 'component') throw new Error('Missing information panel');
    const expressionContext = {
      evaluateExpression: (
        expression: string,
        record: unknown,
        caller: Parameters<typeof evaluateExpression>[3],
      ) => evaluateExpression(expression, record, record, caller),
    };
    const current = {
      clientId: 'client-id',
      hasClientSecret: true,
      credentialsVerified: true,
      credentialsVerifiedAt: '2026-09-01T12:05:38Z',
    };
    const project = (record: typeof current, mode = 'edit') =>
      uiEntryInformationPanel(panel.component, record, 'EN', expressionContext, mode, {});
    expect(project(current)).toMatchObject({ tone: 'success', title: 'Credentials verified' });
    expect(project(current)?.text).toContain(
      'The plaintext secret is intentionally never returned',
    );
    expect(project({ ...current, credentialsVerified: false })).toMatchObject({
      tone: 'warning',
      title: 'Credentials stored, not verified',
    });
    expect(
      project({ ...current, clientId: '', hasClientSecret: false, credentialsVerified: false }),
    ).toMatchObject({ tone: 'info', title: 'No credentials stored' });
    expect(project(current, 'create')).toBeNull();
    // Entry mode is a UI fact, not a persistent record Field.
    expect(Object.hasOwn(current, 'mode')).toBe(false);
    const recordWithConflictingMode = { ...current, mode: 'create' };
    expect(project(recordWithConflictingMode, 'edit')).toMatchObject({
      tone: 'success',
    });
  });

  it('keeps inline and column as structural group owners, never component slots', () => {
    const items = resolve([
      { kind: 'column', content: [{ kind: 'field', field: 'name' }] },
      { kind: 'inline', content: [{ kind: 'field', field: 'email' }] },
    ]);
    const groups = mounted(items) as EntryDefinition[];
    expect(groups.map((definition) => definition.kind)).toEqual([
      'entry-layout-group',
      'entry-layout-group',
    ]);
    expect(groups.map((definition) => definition.items?.[0]?.kind)).toEqual(['field', 'field']);
  });

  it('scopes component actions locally and fails closed for hidden unfinished Flows', () => {
    const localActions = {
      later: { kind: 'flow' as const, visible: false, label: 'Later', flow: 'not.registered' },
      preview: { kind: 'flow' as const, visible: true, label: 'Preview', flow: 'test.preview' },
    };
    const items = resolve([
      {
        kind: 'component',
        component: {
          key: 'provider-credentials',
          actions: localActions,
          composition: [
            { kind: 'field', field: 'name' },
            {
              kind: 'inline',
              content: [
                { kind: 'action', action: 'later' },
                { kind: 'action', action: 'preview' },
              ],
            },
          ],
        },
      },
    ]);
    expect(items[0]?.kind).toBe('column');
    if (items[0]?.kind !== 'column') throw new Error('Missing composed group');
    expect(items[0].content[1]).toMatchObject({
      kind: 'inline',
      content: [{ kind: 'action', action: 'preview', flow: 'test.preview' }],
    });
    expect(() => resolve([{ kind: 'action', action: 'preview' }])).toThrow(
      "Unknown Entry action 'preview'",
    );
  });

  it('rejects an unnecessary date-duration-range component instead of recreating its old editor', () => {
    expect(() =>
      resolve([{ kind: 'component', component: { key: 'date-duration-range' } }]),
    ).toThrow('Unregistered Entry component');
  });

  it('projects only the signed-in user’s appropriate password Flow action', () => {
    const self = 'd13f625a-55b5-48b1-a1ec-8affb1ce0878';
    const other = '48a381e7-97b8-4edb-b60f-256d91cd47ad';
    const root = {
      runtime: { entities: {}, enums: {}, user: { fields: { id: { value: self } } } },
    };
    const context = new ContextTreeRuntime(root as unknown as ManatOSRuntimeRootContext);
    const actions = (
      id: string,
      hasPassword: boolean,
      expressionContext: ContextTreeRuntime<ManatOSRuntimeRootContext>,
      viewKey = 'quickView',
    ) =>
      uiEntryTabs('sys-users', 'EN', {
        mode: 'view',
        permissions: { read: true },
        record: { id, hasPassword },
        viewKey,
        expressionContext,
      })
        .find((tab) => tab.id === 'authentication')
        ?.layout.flatMap((item) =>
          item.kind === 'column'
            ? item.content.flatMap((child) =>
                child.kind === 'inline'
                  ? child.content.filter((entry) => entry.kind === 'action')
                  : [],
              )
            : [],
        ) ?? [];
    expect(actions(self, false, context)).toMatchObject([
      { kind: 'action', action: 'setPassword', flow: 'auth.changePassword', enabled: true },
    ]);
    expect(actions(self, true, context)).toMatchObject([
      { kind: 'action', action: 'changePassword', flow: 'auth.changePassword', enabled: true },
    ]);
    expect(actions(other, true, context)).toEqual([]);
    const signedOutContext = new ContextTreeRuntime({
      runtime: { entities: {}, enums: {}, user: null },
    } as unknown as ManatOSRuntimeRootContext);
    expect(actions(self, false, signedOutContext)).toEqual([]);
    expect(actions(self, true, context, 'main')).toEqual([]);
  });

  it('rejects unknown inline Entry actions rather than emitting dead buttons', () => {
    expect(() => resolve([{ kind: 'action', action: 'unregistered' }])).toThrow(
      "Unknown Entry action 'unregistered'",
    );
  });

  it('preserves repeated canonical Fields as distinct layout occurrences', () => {
    const items = resolve([
      { kind: 'field', field: 'name' },
      { kind: 'field', field: 'name' },
      { kind: 'field', field: 'email' },
    ]);
    expect(items.map((item) => item.layoutId)).toEqual(['0', '1', '2']);
    const definitions = mounted(items) as EntryDefinition[];
    expect(definitions.map((definition) => definition.id)).toEqual(['name', 'nameAt1', 'email']);
    expect(definitions.map((definition) => definition.field)).toEqual(['name', 'name', 'email']);
    expect(definitions.map((definition) => definition.selector)).toEqual([
      '[data-entry-layout-id="0"]',
      '[data-entry-layout-id="1"]',
      '[data-entry-layout-id="2"]',
    ]);
  });

  it('preserves collection widths and mixed Field–Collection–Field ordering', () => {
    const items = resolve([
      { kind: 'field', field: 'name' },
      { kind: 'collection', collection: 'licenses', span: 7 },
      { kind: 'field', field: 'email', representation: 'badge' },
    ]);
    expect(items.map((item) => item.kind)).toEqual(['field', 'collection', 'field']);
    expect(items.map((item) => item.span)).toEqual([12, 7, 12]);
    expect(items[0]).toMatchObject({ representation: 'summary' });
    expect(items[2]).toMatchObject({ representation: 'badge' });
    expect(mounted(items).map((item) => item.id)).toEqual(['name', 'Collection1', 'email']);
  });

  it('retains nested group structure and distinct child occurrences', () => {
    const items = resolve([
      {
        kind: 'column',
        content: [
          { kind: 'field', field: 'name' },
          { kind: 'field', field: 'name' },
        ],
      },
    ]);
    expect(items[0]).toMatchObject({ kind: 'column', layoutId: '0' });
    if (items[0]?.kind !== 'column') throw new Error('missing test column');
    expect(items[0].content.map((item) => item.layoutId)).toEqual(['0-0', '0-1']);
    expect(mounted(items[0].content).map((definition) => definition.id)).toEqual([
      'name',
      'nameAt0_1',
    ]);
  });

  it('fails explicitly on unknown Fields, missing collections, and collection-editor sources', () => {
    expect(() => resolve([{ kind: 'field', field: 'missing' }])).toThrow(
      "Unknown Entry Field 'missing' at entry.test.general.content[0]",
    );
    expect(() => resolve([{ kind: 'collection', collection: 'missing' }])).toThrow(
      "Unknown Entry collection 'missing' at entry.test.general.content[0]",
    );
    expect(() =>
      resolve([
        {
          kind: 'component',
          component: {
            key: 'collection-editor',
            options: {},
          },
        },
      ]),
    ).toThrow('Missing collection-editor sourceKey at entry.test.general.content[0]');
    expect(() =>
      resolve([
        {
          kind: 'component',
          component: {
            key: 'collection-editor',
            options: { sourceKey: 'missing' },
          },
        },
      ]),
    ).toThrow("Unknown Entry collection 'missing'");
  });

  it('rejects malformed span declarations without silently substituting a width', () => {
    expect(() => resolve([{ kind: 'collection', collection: 'licenses', span: 13 }])).toThrow(
      'Invalid Entry layout span at entry.test.general.content[0].span',
    );
    expect(() => resolve([{ kind: 'field', field: 'name', span: 0 }])).toThrow(
      'Invalid Entry layout span',
    );
  });

  it('evaluates declared dynamic spans and diagnoses out-of-range results', () => {
    const expression = [
      { kind: 'collection' as const, collection: 'licenses', span: { expression: 'width' } },
    ];
    expect(
      uiEntryResolveLayout(expression, entity, {
        path: 'entry.test.general',
        collections,
        expressionScope: { width: 5 },
      })[0]?.span,
    ).toBe(5);
    expect(() =>
      uiEntryResolveLayout(expression, entity, {
        path: 'entry.test.general',
        collections,
        expressionScope: { width: 0 },
      }),
    ).toThrow('Invalid Entry layout span at entry.test.general.content[0].span');
  });

  it('keeps all six System Details Fields elementary in the actual metadata', () => {
    for (const entityKey of [
      'sys-users',
      'sys-principals',
      'sys-applications',
      'sys-licenses',
      'sys-ext-auth-providers',
    ]) {
      const tab = uiEntryTabs(entityKey).find((item) => item.id === 'system');
      expect(tab?.layoutMode).toBe('summary');
      expect(tab?.layout.map((item) => item.kind)).toEqual(Array(6).fill('field'));
    }
  });
});

describe('layout-specific Field width fallback', () => {
  it('defaults ordinary form Fields to 6, summary Fields to 12, and honors explicit spans', () => {
    const form = uiEntryResolveLayout(
      [
        { kind: 'field', field: 'name' },
        { kind: 'field', field: 'email', span: 4 },
      ],
      entity,
      { path: 'entry.test.form', defaultFieldSpan: 6 },
    );
    expect(form.map((item) => item.span)).toEqual([6, 4]);
    const summary = uiEntryResolveLayout([{ kind: 'field', field: 'name' }], entity, {
      path: 'entry.test.summary',
      defaultFieldSpan: 12,
    });
    expect(summary[0]?.span).toBe(12);
  });

  it('uses layout policy in actual metadata without modifying explicit field geometry', () => {
    const sysUser = uiEntryTabs('sys-users');
    expect(sysUser.find((tab) => tab.id === 'general')?.layout[0]?.span).toBe(6);
    expect(
      sysUser.find((tab) => tab.id === 'system')?.layout.every((item) => item.span === 12),
    ).toBe(true);
    const quick = uiEntryTabs('sys-users', 'EN', {
      mode: 'view',
      permissions: {},
      viewKey: 'quickView',
    });
    expect(quick.find((tab) => tab.id === 'general')?.layoutMode).toBe('details');
  });
});

/** These tests isolate tab metadata but must still supply its actual CTX2 owner. */
function bindTabRuntime(component: EntryTabEmbedded): Ctx2UiRoot {
  const owner = new Ctx2UiRoot({
    clientKind: 'entry-layout-contract',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  component.bindContext({
    dataPath: 'ctx.ui.test.data',
    statusPath: null,
    layoutPath: 'ctx.ui.test.layout.generalTab',
    parentLayoutPath: 'ctx.ui.test.layout',
    services: {
      resolve<T>(token: UiComponentServiceToken<T>): T | undefined {
        return token === UI_COMPONENT_RUNTIME_CATALOGUE ? ((() => owner) as T) : undefined;
      },
    },
    readData: () => undefined,
    readStatus: () => undefined,
  } satisfies UiEmbeddedContextBinding);
  return owner;
}

describe('Entry Tab reconciliation — semantic ownership versus geometry', () => {
  it('keeps existing Field owners on span changes, but retries failed structural publication', async () => {
    const { EntryTabEmbedded } = await import('../src/components/entry/embedded/Entry.js');
    type Tab = ReturnType<typeof uiEntryTabs>[number];
    let tab: Tab = {
      id: 'general',
      label: 'General',
      layoutMode: 'form',
      fields: ['name'],
      layout: [{ kind: 'field', layoutId: '0', field: 'name', span: 6 }],
    };
    const component = new EntryTabEmbedded({
      id: 'generalTab',
      kind: 'entry-tab',
      tabId: 'general',
      layoutMode: 'form',
      entityKey: 'sys-users',
      selector: '[data-entry-tab-index="0"]',
    });
    // Isolate metadata resolution while exercising the real per-kind composer.
    const owner = bindTabRuntime(component);
    Object.defineProperty(component, 'resolvedTab', { value: () => tab });
    let publications = 0;
    let failNext = false;
    const mountedIds: string[] = [];
    const writer = {
      add: () => ({}),
      mount: (_parent: unknown, definition: { id: string }) => {
        mountedIds.push(definition.id);
        return {};
      },
      replaceChildren: (
        _members: readonly string[],
        populate: (target: Record<string, unknown>, writer: unknown) => void,
      ) => {
        if (failNext) {
          failNext = false;
          throw new Error('publish failed');
        }
        publications++;
        populate({}, writer);
      },
    } as unknown as UiEmbeddedLayoutWriter;
    component.populateLayout({}, writer);
    component.onDataChanged(['ctx.data.current.name'], writer);
    expect(publications).toBe(0);

    // The native renderer owns span presentation; the CTX Field owner remains mounted.
    tab = { ...tab, layout: [{ kind: 'field', layoutId: '0', field: 'name', span: 9 }] };
    component.onDataChanged(['ctx.data.current.name'], writer);
    expect(publications).toBe(0);
    expect(mountedIds).toEqual(['name']);

    // Presentation changes are NOT treated as geometry: conservative replacement.
    tab = {
      ...tab,
      layout: [{ kind: 'field', layoutId: '0', field: 'name', span: 9, representation: 'badge' }],
    };
    failNext = true;
    expect(() => component.onDataChanged(['ctx.data.current.name'], writer)).toThrow(
      'publish failed',
    );
    expect(publications).toBe(0);
    component.onDataChanged(['ctx.data.current.name'], writer);
    expect(publications).toBe(1);
    component.onDataChanged(['ctx.data.current.name'], writer);
    expect(publications).toBe(1);
    expect(mountedIds).toEqual(['name', 'name']);
    component.dispose();
    owner.dispose();
  });

  it('ignores nested group, collection and slot geometry without missing structural changes', async () => {
    const { EntryTabEmbedded } = await import('../src/components/entry/embedded/Entry.js');
    type Tab = ReturnType<typeof uiEntryTabs>[number];
    const nested = (outerSpan: number, innerSpan: number): Tab['layout'] => [
      {
        kind: 'column',
        layoutId: '0',
        span: outerSpan,
        content: [{ kind: 'field', layoutId: '0-0', field: 'name', span: innerSpan }],
      },
      { kind: 'collection', layoutId: '1', span: 6, reference: 'licenses' },
      { kind: 'spacer', layoutId: '2', span: 2 },
    ];
    let tab: Tab = {
      id: 'general',
      label: 'General',
      layoutMode: 'form',
      fields: ['name'],
      layout: nested(12, 6),
    };
    const component = new EntryTabEmbedded({
      id: 'generalTab',
      kind: 'entry-tab',
      tabId: 'general',
      layoutMode: 'form',
      entityKey: 'sys-users',
      selector: '[data-entry-tab-index="0"]',
    });
    const owner = bindTabRuntime(component);
    Object.defineProperty(component, 'resolvedTab', { value: () => tab });
    let publications = 0;
    const writer = {
      add: () => ({}),
      mount: () => ({}),
      replaceChildren: (
        _members: readonly string[],
        populate: (target: object, writer: unknown) => void,
      ) => {
        publications++;
        populate({}, writer);
      },
    } as unknown as UiEmbeddedLayoutWriter;
    component.populateLayout({}, writer);
    tab = {
      ...tab,
      layout: [
        ...nested(8, 4).slice(0, 1),
        { kind: 'collection', layoutId: '1', span: 10, reference: 'licenses' },
        { kind: 'spacer', layoutId: '2', span: 7 },
      ],
    };
    component.onDataChanged(['ctx.data.current.name'], writer);
    expect(publications).toBe(0);
    // The same geometry with a different child identity is a real structural change.
    tab = {
      ...tab,
      layout: nested(8, 4).map((item) =>
        item.kind === 'column'
          ? {
              ...item,
              content: [{ kind: 'field' as const, layoutId: '0-0', field: 'email', span: 4 }],
            }
          : item,
      ),
    };
    component.onDataChanged(['ctx.data.current.name'], writer);
    expect(publications).toBe(1);
    component.onDataChanged(['ctx.data.current.name'], writer);
    expect(publications).toBe(1);
    component.dispose();
    owner.dispose();
  });
});

describe('Entry Tabs reconciliation — publication safety', () => {
  it('retries a failed tab remount and ignores geometry-only changes', async () => {
    const { EntryTabsEmbedded } = await import('../src/components/entry/embedded/Entry.js');
    type Tab = ReturnType<typeof uiEntryTabs>[number];
    let tabs: Tab[] = [
      {
        id: 'general',
        label: 'General',
        layoutMode: 'form',
        fields: ['name'],
        layout: [{ kind: 'field', layoutId: '0', field: 'name', span: 6 }],
      },
    ];
    const component = new EntryTabsEmbedded({
      id: 'EntryTabs',
      kind: 'entry-tabs',
      entityKey: 'sys-users',
      selector: '[data-entry-layout="Tabs"]',
    });
    Object.defineProperty(component, 'visibleTabs', { value: () => tabs });
    Object.defineProperty(component, 'context', {
      value: () => ({
        readStatus: () => ({ permissions: {} }),
      }),
    });
    let publications = 0;
    let failNext = false;
    const writer = {
      add: () => ({}),
      mount: () => ({}),
      replaceChildren: (
        _members: readonly string[],
        populate: (target: Record<string, unknown>, writer: unknown) => void,
      ) => {
        if (failNext) {
          failNext = false;
          throw new Error('publish failed');
        }
        publications++;
        populate({}, writer);
      },
    } as unknown as UiEmbeddedLayoutWriter;
    component.populateLayout({}, writer);
    tabs = [{ ...tabs[0]!, layout: [{ kind: 'field', layoutId: '0', field: 'name', span: 9 }] }];
    component.onDataChanged(['ctx.data.current.name'], writer);
    expect(publications).toBe(0); // The tab child, not its parent, owns layout changes.
    tabs = [{ ...tabs[0]!, layoutMode: 'summary' }];
    component.onDataChanged(['ctx.state.entry'], writer);
    expect(publications).toBe(0); // Tab mode is geometry, not a new Tab owner.
    tabs = [
      ...tabs,
      { id: 'details', label: 'Details', layoutMode: 'details', fields: [], layout: [] },
    ];
    failNext = true;
    expect(() => component.onDataChanged(['ctx.state.entry'], writer)).toThrow('publish failed');
    component.onDataChanged(['ctx.state.entry'], writer);
    component.onDataChanged(['ctx.state.entry'], writer);
    expect(publications).toBe(1);
  });
});
