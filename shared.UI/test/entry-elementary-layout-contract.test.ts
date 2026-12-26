import { describe, expect, it } from 'vitest';
import {
  ContextTreeRuntime,
  allSysBOMetadata,
  evaluateExpression,
  type ManatOSRuntimeRootContext,
  type SysBOUITabContentMetadata,
} from '@manatos/shared';
import {
  uiEntryResolveLayout,
  uiEntryTabs,
  type UiEntryLayoutItem,
} from '../src/components/entry/EntryMetadata.js';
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

const leaves = (items: readonly UiEntryLayoutItem[]): UiEntryLayoutItem[] =>
  items.flatMap((item) =>
    item.kind === 'column' || item.kind === 'inline' ? leaves(item.content) : [item],
  );

describe('elementary Entry composition — Step 1.3', () => {
  it('mounts declared Date and Duration Fields and an explicit structural row break', () => {
    const content = [
      { kind: 'field', field: 'validUntil', span: 4 },
      { kind: 'break' },
      { kind: 'field', field: 'validityDuration', span: 8 },
      { kind: 'field', field: 'validFrom', span: 4 },
    ] as const;
    const items = uiEntryResolveLayout(content, allSysBOMetadata['sys-licenses'], {
      path: 'entry.test.license',
    });
    expect(items.map((item) => item.kind)).toEqual(content.map((item) => item.kind));
    expect(mounted(items, 'sys-licenses').map((item) => item.kind)).toEqual([
      'field-date',
      'entry-layout-slot',
      'field-duration',
      'field-date',
    ]);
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
  });

  it('expands optional semantic composition while keeping unfinished components inert', () => {
    const providers = uiEntryTabs('sys-ext-auth-providers');
    const items = leaves(providers.flatMap((tab) => tab.layout));
    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'component',
          component: expect.objectContaining({ key: 'contextual-help' }),
        }),
        expect.objectContaining({
          kind: 'component',
          component: expect.objectContaining({ key: 'information-panel' }),
        }),
        expect.objectContaining({
          kind: 'component',
          component: expect.objectContaining({
            key: 'workflow-input',
            options: expect.objectContaining({
              name: 'clientSecret',
              type: 'password',
              autocomplete: 'new-password',
            }),
          }),
        }),
      ]),
    );
    // Component occurrences retain their registered semantic owner, even when nested.
    const fixture = resolve([
      {
        kind: 'column',
        content: [
          { kind: 'component', component: { key: 'contextual-help' } },
          {
            kind: 'component',
            component: { key: 'collection-editor', options: { sourceKey: 'licenses' } },
          },
        ],
      },
      { kind: 'component', component: { key: 'hierarchy-tree' } },
    ]);
    expect(mounted(fixture).map((definition) => definition.kind)).toEqual([
      'entry-layout-group',
      'entry-layout-slot',
    ]);
    expect(mounted(leaves(fixture)).map((definition) => definition.kind)).toEqual([
      'entry-layout-slot',
      'entry-collection-editor',
      'entry-layout-slot',
    ]);
  });

  it('enables credential commands only for authorized, eligible record states', () => {
    const actionsFor = (
      mode: 'view' | 'edit' | 'create',
      permissions: Record<string, boolean>,
      record: Record<string, unknown>,
    ) => {
      const items = leaves(
        uiEntryTabs('sys-ext-auth-providers', 'EN', {
          mode,
          permissions,
          record,
        }).flatMap((tab) => tab.layout),
      );
      return ['changeCredentials', 'verifyCredentials', 'removeCredentials'].map((action) => {
        const item = items.find((item) => item.kind === 'action' && item.action === action);
        if (item?.kind !== 'action') throw new Error(`Missing credential action ${action}`);
        return item.enabled;
      });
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
    const panel = leaves(uiEntryTabs('sys-ext-auth-providers').flatMap((tab) => tab.layout)).find(
      (item) => item.kind === 'component' && item.component.key === 'information-panel',
    );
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
    const states = panel.component.options?.['states'] as Record<
      string,
      { tone: string; title: string }
    >;
    const presentationOf = (state: string) => ({
      title: states[state]!.title,
      tone: states[state]!.tone,
    });
    expect(project(current)).toMatchObject(presentationOf('verified'));
    expect(project({ ...current, credentialsVerified: false })).toMatchObject(
      presentationOf('stored'),
    );
    expect(
      project({ ...current, clientId: '', hasClientSecret: false, credentialsVerified: false }),
    ).toMatchObject(presentationOf('empty'));
    expect(project(current, 'create')).toBeNull();
    // Entry mode is a UI fact, not a persistent record Field.
    expect(Object.hasOwn(current, 'mode')).toBe(false);
    const recordWithConflictingMode = { ...current, mode: 'create' };
    expect(project(recordWithConflictingMode, 'edit')).toMatchObject(presentationOf('verified'));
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

  it('mounts a collection-only summary without introducing a synthetic summary owner', () => {
    const items = resolve([{ kind: 'collection', collection: 'licenses' }]);
    expect(mounted(items).map((definition) => definition.kind)).toEqual([
      'entry-related-collection',
    ]);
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
