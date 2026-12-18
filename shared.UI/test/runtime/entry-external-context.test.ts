import { legacyProjectCtxNodeProperties } from '../../src/debugger/legacy-ctx-properties.js';
import { describe, expect, it, vi } from 'vitest';

import { ContextTreeRuntime, type ManatOSRuntimeRootContext } from '@manatos/shared';
import {
  allSysBOMetadata,
  allSysBOUIMetadata,
  allManatOSObjectMetadata,
} from '@manatos/shared/modern';
import { uiAbsoluteExpressionDependencies } from '../../src/runtime/reactivity.js';
import { createUiEntityInvocation } from '../../src/runtime/surface/invocation.js';
import {
  uiEntryExternalDependencies,
  uiEntryReadOnlyRepresentation,
  uiEntryTabs,
} from '../../src/components/entry/EntryMetadata.js';
import {
  UiEntryContentRuntime,
  type UiEntryLevel,
} from '../../src/components/entry/EntryRuntime.js';
import { deriveEntryFieldState } from '../../src/components/entry/EntryEditState.js';
import type { UiSurfaceContentContext } from '../../src/runtime/surface/host-level-runtime.js';
import {
  UiSurfaceResourceFailure,
  type UiSurfaceResourcePort,
} from '../../src/runtime/surface/resource-port.js';

// Only these synthetic-fixture tests may extend metadata; production registries stay frozen.
vi.mock('@manatos/shared/modern', async (importOriginal) => {
  const shared = await importOriginal<typeof import('@manatos/shared/modern')>();
  return {
    ...shared,
    allManatOSObjectMetadata: { ...shared.allManatOSObjectMetadata },
    allSysBOMetadata: { ...shared.allSysBOMetadata },
    allSysBOUIMetadata: { ...shared.allSysBOUIMetadata },
  };
});

const ENTITY = '__synthetic_entry_ctx__';

/** Test-only metadata: no production entity or screen names are assumed. */
function withSyntheticEntry(
  action: (
    context: ContextTreeRuntime<ManatOSRuntimeRootContext>,
    host: UiSurfaceContentContext<UiEntryLevel>,
  ) => void | Promise<void>,
): void | Promise<void> {
  const bo = {
    key: ENTITY,
    primaryField: 'id',
    label: 'Synthetic',
    fieldDefinition: {
      id: { key: 'id', type: 'string' },
      role: { key: 'role', type: 'string' },
      price: { key: 'price', type: 'number' },
      finalPrice: {
        key: 'finalPrice',
        type: 'number',
        calculation: {
          expression: 'price * (1 - $runtime.marketingRules.discount)',
          persisted: true,
        },
      },
    },
  };
  const ui = {
    key: ENTITY,
    defaultUIView: 'main',
    uiViews: { main: { viewType: 'full' } },
    record: {
      tabs: [
        {
          id: 'general',
          label: 'General',
          order: 10,
          content: [
            { kind: 'field', field: 'id' },
            { kind: 'field', field: 'role' },
            { kind: 'action', action: 'changeStatus' },
          ],
        },
      ],
      fieldOverrides: {
        role: { editable: { expression: "$user.permissions.userRole === 'Admin'" } },
      },
      entryActions: {
        changeStatus: {
          kind: 'flow',
          flow: 'test.change',
          label: 'Change',
          visible: { expression: 'id === $user.fields.id.value' },
        },
      },
    },
  };
  const boRegistry = allSysBOMetadata as unknown as Record<string, unknown>;
  const objectRegistry = allManatOSObjectMetadata as unknown as Record<string, unknown>;
  const uiRegistry = allSysBOUIMetadata as unknown as Record<string, unknown>;
  boRegistry[ENTITY] = bo;
  objectRegistry[ENTITY] = bo;
  uiRegistry[ENTITY] = ui;
  const current = { id: 'u1', role: 'User', price: 100, finalPrice: 90 };
  const root = {
    runtime: {
      user: { fields: { id: { value: 'u1' } }, permissions: { userRole: 'Admin' } },
      marketingRules: { discount: 0.1 },
      entities: {},
      enums: {},
    },
    ui: {
      level: {
        control: {
          host: 'page',
          kind: 'entry',
          entityName: ENTITY,
          instanceId: 'synthetic-entry',
          invocation: createUiEntityInvocation({
            entityName: ENTITY,
            recordId: current.id,
            purpose: 'edit',
            presentation: { layout: 'entry', view: 'main' },
          }),
        },
        state: {
          embeddedErrors: {},
          fields: {},
          entry: {
            activeTab: 'general',
            uiViewKey: 'main',
            mode: 'edit',
            caption: '',
            permissions: { update: true },
            loading: false,
            saving: false,
            switching: false,
            calcsPending: false,
            dirty: false,
            valid: true,
            blocked: false,
            saveReady: false,
            error: null,
          },
        },
        data: {
          original: structuredClone(current),
          current: structuredClone(current),
          references: {},
          imageVariants: {},
          history: {},
        },
        layout: {},
      },
    },
  };
  const context = new ContextTreeRuntime(root as unknown as ManatOSRuntimeRootContext);
  const host = {
    get level(): UiEntryLevel {
      return context.get('ctx.ui.level') as UiEntryLevel;
    },
    get levelPath(): string {
      return 'ctx.ui.level';
    },
    publish(state: UiEntryLevel['state'], data: UiEntryLevel['data']): void {
      context.setMembers('ctx.ui.level', { state, data });
    },
    set(path: string, value: unknown): void {
      context.set(`ctx.ui.level.${path}`, value);
    },
    subscribe(): () => void {
      return () => {};
    },
  } as UiSurfaceContentContext<UiEntryLevel>;
  const cleanup = (): void => {
    delete boRegistry[ENTITY];
    delete objectRegistry[ENTITY];
    delete uiRegistry[ENTITY];
  };
  try {
    const result = action(context, host);
    if (result instanceof Promise) return result.finally(cleanup);
    cleanup();
  } catch (error) {
    cleanup();
    throw error;
  }
}

describe('Entry external CTX dependencies using only artificial metadata and CTX', () => {
  it('assigns actual original/current Field CTX Types from artificial BO metadata and retires ownership', () => {
    withSyntheticEntry((context, host) => {
      // No registered Enum catalogue: declaring a type must NOT resolve $enums.
      const bo = (
        allSysBOMetadata as unknown as Record<
          string,
          {
            fieldDefinition: Record<string, { key: string; type: string; enum?: string }>;
          }
        >
      )[ENTITY]!;
      bo.fieldDefinition.id!.type = 'guid';
      bo.fieldDefinition.role!.type = 'enum';
      bo.fieldDefinition.role!.enum = 'UnitTestRole';
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const prefix = 'ctx.ui.level.data';
      try {
        for (const record of ['original', 'current']) {
          expect(context.describe(`${prefix}.${record}.id`)).toMatchObject({
            type: 'guid',
            javascriptType: 'string',
            kind: 'value',
          });
          expect(context.describe(`${prefix}.${record}.role`)).toMatchObject({
            type: 'enum.UnitTestRole',
            javascriptType: 'string',
          });
          expect(context.describe(`${prefix}.${record}.price`)).toMatchObject({
            type: 'number',
            javascriptType: 'number',
          });
        }
        context.set(`${prefix}.current.role`, 7);
        expect(context.describe(`${prefix}.current.role`)).toMatchObject({
          type: 'enum.UnitTestRole',
          javascriptType: 'number',
        });
        const displayed = Object.fromEntries(
          legacyProjectCtxNodeProperties(context, `${prefix}.current.role`).main.map((row) => [
            row.name,
            row.value,
          ]),
        );
        expect(displayed).toMatchObject({
          Kind: 'value',
          Type: 'enum.UnitTestRole',
          'JavaScript type': 'number',
          Value: '7',
        });
        // Both a direct Field write and a complete-record replacement retain metadata Type.
        context.set(`${prefix}.original`, { id: 'u1', role: 3, price: 100, finalPrice: 90 });
        expect(context.describe(`${prefix}.original.role`)).toMatchObject({
          type: 'enum.UnitTestRole',
          javascriptType: 'number',
        });
        context.set(`${prefix}.current`, null);
        expect(context.describe(`${prefix}.current.role`)).toBeNull();
        context.set(`${prefix}.current`, { id: 'u2', role: 'Admin', price: 4, finalPrice: 3 });
        expect(context.describe(`${prefix}.current.role`)).toMatchObject({
          type: 'enum.UnitTestRole',
          javascriptType: 'string',
        });
      } finally {
        entry.dispose();
      }
      expect(context.describe(`${prefix}.current.role`)).toMatchObject({
        type: 'string',
        javascriptType: 'string',
      });
    });
  });

  it('discovers canonical static/dynamic paths and separates calculated from presentation dependencies', () => {
    withSyntheticEntry((context) => {
      expect(
        uiAbsoluteExpressionDependencies('price * (1 - $runtime.marketingRules.discount)', context),
      ).toEqual(['ctx.runtime.marketingRules.discount']);
      expect(
        uiAbsoluteExpressionDependencies(
          '$user.fields.id.value === id && $enums.status.label',
          context,
        ),
      ).toEqual(['ctx.runtime.user.fields.id.value', 'ctx.runtime.enums.status.label']);
      expect(
        uiAbsoluteExpressionDependencies(
          '$runtime.marketingRules.($user.fields.id.value)',
          context,
        ),
      ).toEqual(['ctx.runtime.marketingRules', 'ctx.runtime.user.fields.id.value']);
      const dependencies = uiEntryExternalDependencies(ENTITY, 'main', context);
      expect(dependencies.presentation).toContain('ctx.runtime.user.permissions.userRole');
      expect(dependencies.presentation).toContain('ctx.runtime.user.fields.id.value');
    });
  });

  it('refreshes synchronous Field policies, preserves drafts, and leaves async calculation activation to Stage 3', () => {
    withSyntheticEntry((context, host) => {
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      try {
        const original = context.get('ctx.ui.level.data.original');
        const current = context.get('ctx.ui.level.data.current');
        const revision = context.revision;
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        expect(context.revision).toBe(revision + 1);
        expect(context.get('ctx.ui.level.data.current.finalPrice')).toBe(90);
        context.set('ctx.runtime.user.permissions.userRole', 'Viewer');
        expect(context.get('ctx.ui.level.state.fields.role.editable')).toBe(false);
        context.set('ctx.runtime.user.permissions.userRole', 'Admin');
        expect(context.get('ctx.ui.level.state.fields.role.editable')).toBe(true);
        expect(context.get('ctx.ui.level.data.original')).toBe(original);
        expect(context.get('ctx.ui.level.data.current')).toBe(current);
        expect(context.get('ctx.ui.level.state.entry.calcsPending')).toBe(false);
      } finally {
        entry.dispose();
      }
    });
  });

  it('re-resolves action visibility and publishes changed tabs without rendering a screen', () => {
    withSyntheticEntry((context, host) => {
      const actions = () => {
        const record = context.get('ctx.ui.level.data.current') as Readonly<
          Record<string, unknown>
        >;
        return uiEntryTabs(ENTITY, 'EN', {
          mode: 'edit',
          permissions: { update: true },
          record,
          viewKey: 'main',
          expressionContext: context,
        }).flatMap((tab) =>
          tab.layout.filter((item) => item.kind === 'action').map((item) => item.action),
        );
      };
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      try {
        expect(actions()).toContain('changeStatus');
        const before = context.revision;
        context.set('ctx.runtime.user.fields.id.value', 'u2');
        // Field policies are unchanged, but the action disappears from the tab.
        expect(context.revision).toBe(before + 2);
        expect(actions()).toEqual([]);
        context.set('ctx.runtime.user.fields.id.value', 'u1');
        expect(actions()).toContain('changeStatus');
      } finally {
        entry.dispose();
      }
    });
  });

  it('uses one owned subscription, handles parent replacement, and disposes cleanly', () => {
    withSyntheticEntry((context, host) => {
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const subscriptions = () =>
        context
          .subscriptionInfo()
          .filter((item) => item.label === 'synthetic-entry:entry-external');
      expect(subscriptions()).toHaveLength(1);
      try {
        const runtime = context.get('ctx.runtime') as Record<string, unknown>;
        context.setRootMembers({
          runtime: {
            ...runtime,
            user: { fields: {}, permissions: { userRole: 'Viewer' } },
          } as ManatOSRuntimeRootContext['runtime'],
        });
        expect(context.get('ctx.ui.level.state.fields.role.editable')).toBe(false);
      } finally {
        entry.dispose();
      }
      expect(subscriptions()).toHaveLength(0);
      context.set('ctx.runtime.user.permissions.userRole', 'Admin');
      expect(context.get('ctx.ui.level.state.fields.role.editable')).toBe(false);
    });
  });
});

describe('Entry external presentation convergence', () => {
  it('publishes real changes once across two Entries and ignores unchanged broad dependencies', () => {
    withSyntheticEntry((context, firstHost) => {
      const ui = (
        allSysBOUIMetadata as unknown as Record<
          string,
          {
            record: { fieldOverrides: { role: { editable: { expression: string } } } };
          }
        >
      )[ENTITY]!;
      // A dynamic member subscribes to its known parent, not the whole CTX tree.
      ui.record.fieldOverrides.role.editable.expression =
        '$runtime.marketingRules.($user.fields.id.value) === true';
      context.set('ctx.runtime.marketingRules.u1', true);
      const secondLevel = structuredClone(context.get('ctx.ui.level')) as UiEntryLevel;
      context.set('ctx.ui.second', {
        ...secondLevel,
        control: { ...secondLevel.control, instanceId: 'synthetic-entry-second' },
      });
      let firstPublishes = 0;
      let secondPublishes = 0;
      let dataPublishes = 0;
      const first = new UiEntryContentRuntime(
        {
          ...firstHost,
          publish(state, data) {
            firstPublishes += 1;
            dataPublishes += 1;
            firstHost.publish(state, data);
          },
          set(path, value) {
            if (path === 'state') firstPublishes += 1;
            firstHost.set(path, value);
          },
        },
        ENTITY,
        'u1',
        undefined,
        context,
      );
      const secondHost = {
        get level(): UiEntryLevel {
          return context.get('ctx.ui.second') as UiEntryLevel;
        },
        get levelPath(): string {
          return 'ctx.ui.second';
        },
        publish(state: UiEntryLevel['state'], data: UiEntryLevel['data']): void {
          secondPublishes += 1;
          dataPublishes += 1;
          context.setMembers('ctx.ui.second', { state, data });
        },
        set(path: string, value: unknown): void {
          if (path === 'state') secondPublishes += 1;
          context.set(`ctx.ui.second.${path}`, value);
        },
        subscribe(): () => void {
          return () => {};
        },
      } as UiSurfaceContentContext<UiEntryLevel>;
      const second = new UiEntryContentRuntime(secondHost, ENTITY, 'u1', undefined, context);
      try {
        context.set('ctx.runtime.marketingRules.u1', false);
        expect(firstPublishes).toBe(1);
        expect(secondPublishes).toBe(1);
        expect(context.get('ctx.ui.level.state.fields.role.editable')).toBe(false);
        expect(context.get('ctx.ui.second.state.fields.role.editable')).toBe(false);
        context.set('ctx.runtime.unrelatedValue', 42);
        expect(firstPublishes).toBe(1);
        expect(secondPublishes).toBe(1);
        context.set('ctx.runtime.marketingRules.u1', true);
        expect(firstPublishes).toBe(2);
        expect(secondPublishes).toBe(2);
        // Presentation/status changes cannot masquerade as record mutations.
        expect(dataPublishes).toBe(0);
      } finally {
        first.dispose();
        second.dispose();
      }
    });
  });
});

describe('External presentation expressions not represented by tab geometry or Field editability', () => {
  it('refreshes read-only Field decoration when its external expression result changes', () => {
    withSyntheticEntry((context, host) => {
      const ui = (
        allSysBOUIMetadata as unknown as Record<
          string,
          {
            record: {
              fieldOverrides: {
                role: {
                  editable: { expression: string };
                  presentation?: { tone: { expression: string } };
                };
              };
            };
          }
        >
      )[ENTITY]!;
      ui.record.fieldOverrides.role.presentation = {
        tone: {
          expression:
            "mode === 'view' && $runtime.marketingRules.discount > 0.15 ? 'danger' : 'secondary'",
        },
      };
      // Read-only representations (not ordinary form controls) render this tone.
      const record = ui as unknown as {
        record: {
          tabs: {
            content: Array<{ kind: string; field?: string; representation?: string }>;
          }[];
        };
      };
      record.record.tabs[0]!.content[1]!.representation = 'badge';
      const tone = () =>
        uiEntryReadOnlyRepresentation(
          {
            entityKey: ENTITY,
            field: 'role',
            type: 'string',
            language: 'EN',
            label: 'Role',
            required: false,
            readOnly: true,
            visible: true,
            dirty: false,
            valid: true,
            issues: [],
            text: 'User',
            value: 'User',
          },
          'badge',
          { id: 'u1', role: 'User' },
          [],
          'main',
          undefined,
          undefined,
          context,
        ).tone;
      let publishes = 0;
      const entry = new UiEntryContentRuntime(
        {
          ...host,
          publish(state, data) {
            publishes++;
            host.publish(state, data);
          },
          set(path, value) {
            if (path === 'state') publishes++;
            host.set(path, value);
          },
        },
        ENTITY,
        'u1',
        undefined,
        context,
      );
      try {
        expect(tone()).toBe('secondary');
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        expect(tone()).toBe('danger');
        expect(publishes).toBe(1);
        context.set('ctx.runtime.marketingRules.discount', 0.25);
        // Raw CTX data changed, but the rendered tone did not.
        expect(tone()).toBe('danger');
        expect(publishes).toBe(1);
      } finally {
        entry.dispose();
      }
    });
  });

  it('updates nested read-only icon occurrences and ignores unchanged effective icons', () => {
    withSyntheticEntry((context, host) => {
      const ui = (
        allSysBOUIMetadata as unknown as Record<
          string,
          {
            record: {
              tabs: Array<{ content: unknown[] }>;
              fieldOverrides: { role: { presentation?: { icon: { expression: string } } } };
            };
          }
        >
      )[ENTITY]!;
      ui.record.tabs[0]!.content = [
        {
          kind: 'column',
          content: [{ kind: 'field', field: 'role', representation: 'badge' }],
        },
      ];
      ui.record.fieldOverrides.role.presentation = {
        icon: {
          expression: "$runtime.marketingRules.discount > 0.15 ? 'check-circle' : 'x-circle'",
        },
      };
      let publishes = 0;
      const entry = new UiEntryContentRuntime(
        {
          ...host,
          publish(state, data) {
            publishes++;
            host.publish(state, data);
          },
          set(path, value) {
            if (path === 'state') publishes++;
            host.set(path, value);
          },
        },
        ENTITY,
        'u1',
        undefined,
        context,
      );
      try {
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        expect(publishes).toBe(1);
        context.set('ctx.runtime.marketingRules.discount', 0.25);
        expect(publishes).toBe(1);
        context.set('ctx.runtime.marketingRules.discount', 0.1);
        expect(publishes).toBe(2);
      } finally {
        entry.dispose();
      }
    });
  });

  it('does not publish when differing raw rule values have identical effective Field policy', () => {
    withSyntheticEntry((context, host) => {
      const ui = (
        allSysBOUIMetadata as unknown as Record<
          string,
          {
            record: { fieldOverrides: { role: { editable: { expression: string } } } };
          }
        >
      )[ENTITY]!;
      ui.record.fieldOverrides.role.editable.expression = '$runtime.marketingRules.discount';
      let publishes = 0;
      const entry = new UiEntryContentRuntime(
        {
          ...host,
          publish(state, data) {
            publishes++;
            host.publish(state, data);
          },
          set(path, value) {
            if (path === 'state') publishes++;
            host.set(path, value);
          },
        },
        ENTITY,
        'u1',
        undefined,
        context,
      );
      try {
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        context.set('ctx.runtime.marketingRules.discount', 0.3);
        expect(publishes).toBe(0);
      } finally {
        entry.dispose();
      }
    });
  });
});

describe('External readOnlyValue policy transitions', () => {
  it('atomically applies newly locked Field values without replacing the draft or history', async () => {
    await withSyntheticEntry(async (context, host) => {
      const ui = (
        allSysBOUIMetadata as unknown as Record<
          string,
          {
            record: {
              fieldOverrides: Record<
                string,
                {
                  editable: { expression: string };
                  readOnlyValue?: string | number | null;
                }
              >;
            };
          }
        >
      )[ENTITY]!;
      ui.record.fieldOverrides.role.editable.expression = '$runtime.marketingRules.discount < 0.15';
      ui.record.fieldOverrides.role.readOnlyValue = null;
      ui.record.fieldOverrides.price = {
        editable: { expression: '$runtime.marketingRules.discount < 0.15' },
        readOnlyValue: 0,
      };
      const original = host.level.data.original!;
      const originalHistory = host.level.data.history;
      host.set(
        'state.fields',
        deriveEntryFieldState(
          ENTITY,
          original,
          host.level.data.current!,
          'edit',
          { update: true },
          undefined,
          context,
          'main',
        ).fields,
      );
      let publications = 0;
      const entry = new UiEntryContentRuntime(
        {
          ...host,
          publish(state, data) {
            publications++;
            host.publish(state, data);
          },
        },
        ENTITY,
        'u1',
        undefined,
        context,
      );
      try {
        expect(host.level.state.fields.role.editable).toBe(true);
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        expect(host.level.data.current!.role).toBe(null);
        expect(host.level.data.current!.price).toBe(0);
        expect(host.level.state.fields.role.editable).toBe(false);
        expect(host.level.state.fields.price.editable).toBe(false);
        expect(host.level.data.original).toBe(original);
        expect(host.level.data.history).toBe(originalHistory);
        expect(host.level.state.entry.dirty).toBe(true);
        expect(host.level.state.entry.calcsPending).toBe(true);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.data.current!.finalPrice).toBe(0);
        expect(host.level.state.entry.calcsPending).toBe(false);
        const afterCalculation = publications;
        context.set('ctx.runtime.marketingRules.discount', 0.25);
        expect(publications).toBe(afterCalculation);
        context.set('ctx.runtime.marketingRules.discount', 0.1);
        expect(host.level.state.fields.role.editable).toBe(true);
        expect(host.level.data.current!.role).toBe(null);
      } finally {
        entry.dispose();
      }
    });
  });

  it('does not clear an already locked value on unrelated external mutations', () => {
    withSyntheticEntry((context, host) => {
      const ui = (
        allSysBOUIMetadata as unknown as Record<
          string,
          {
            record: {
              fieldOverrides: Record<
                string,
                {
                  editable: { expression: string };
                  readOnlyValue?: string | null;
                }
              >;
            };
          }
        >
      )[ENTITY]!;
      ui.record.fieldOverrides.role.editable.expression = '$runtime.marketingRules.discount < 0.15';
      ui.record.fieldOverrides.role.readOnlyValue = null;
      const original = host.level.data.original!;
      host.set(
        'state.fields',
        deriveEntryFieldState(
          ENTITY,
          original,
          host.level.data.current!,
          'edit',
          { update: true },
          undefined,
          context,
          'main',
        ).fields,
      );
      let publications = 0;
      const entry = new UiEntryContentRuntime(
        {
          ...host,
          publish(state, data) {
            publications++;
            host.publish(state, data);
          },
        },
        ENTITY,
        'u1',
        undefined,
        context,
      );
      try {
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        expect(host.level.data.current!.role).toBe(null);
        const afterLock = publications;
        context.set('ctx.runtime.marketingRules.discount', 0.25);
        expect(publications).toBe(afterLock);
      } finally {
        entry.dispose();
      }
    });
  });
});

describe('External locking during a pending Entry calculation', () => {
  it('rejects the superseded result and preserves the policy-imposed input', async () => {
    await withSyntheticEntry(async (context, host) => {
      const ui = (
        allSysBOUIMetadata as unknown as Record<
          string,
          {
            record: {
              fieldOverrides: Record<
                string,
                {
                  editable: { expression: string };
                  readOnlyValue?: number;
                }
              >;
            };
          }
        >
      )[ENTITY]!;
      ui.record.fieldOverrides.price = {
        editable: { expression: '$runtime.marketingRules.discount < 0.15' },
        readOnlyValue: 0,
      };
      const original = host.level.data.original!;
      host.set(
        'state.fields',
        deriveEntryFieldState(
          ENTITY,
          original,
          host.level.data.current!,
          'edit',
          { update: true },
          undefined,
          context,
          'main',
        ).fields,
      );
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      try {
        const previousProjection = entry.setField('price', 110);
        expect(host.level.data.current!.price).toBe(110);
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        expect(host.level.data.current!.price).toBe(0);
        expect(host.level.state.entry.calcsPending).toBe(true);
        await previousProjection;
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.data.current!.price).toBe(0);
        expect(host.level.data.current!.finalPrice).toBe(0);
        expect(host.level.state.entry.calcsPending).toBe(false);
        expect(host.level.data.original).toBe(original);
      } finally {
        entry.dispose();
      }
    });
  });
});

describe('External lock during in-flight Create', () => {
  it('defers policy-imposed writes until the transaction settles', async () => {
    for (const succeeds of [false, true]) {
      await withSyntheticEntry(async (context, host) => {
        const ui = (
          allSysBOUIMetadata as unknown as Record<
            string,
            {
              record: {
                fieldOverrides: Record<
                  string,
                  {
                    editable: { expression: string };
                    readOnlyValue?: null;
                  }
                >;
              };
            }
          >
        )[ENTITY]!;
        ui.record.fieldOverrides.role.editable.expression =
          '$runtime.marketingRules.discount < 0.15';
        ui.record.fieldOverrides.role.readOnlyValue = null;
        context.set('ctx.ui.level.control.host', 'popup');
        let settleCreate: (value: unknown) => void = () => {};
        let failCreate: (error: Error) => void = () => {};
        const port = {
          request(request: { kind: string }): Promise<unknown> {
            if (request.kind === 'sysbo.entry-draft')
              return Promise.resolve({
                role: 'User',
                price: 100,
                finalPrice: 90,
                __surfaceCapabilities: { create: true },
                __preparedDraftProjection: true,
              });
            if (request.kind === 'sysbo.entry-save')
              return new Promise((resolve, reject) => {
                settleCreate = resolve;
                failCreate = reject;
              });
            return Promise.resolve({});
          },
        } as unknown as UiSurfaceResourcePort;
        const entry = new UiEntryContentRuntime(host, ENTITY, 'new', port, context);
        try {
          await new Promise<void>((resolve) => setImmediate(resolve));
          expect(host.level.state.entry.mode).toBe('create');
          host.set('state.entry.saveReady', true);
          const submission = entry.create();
          await Promise.resolve(); // Active external calculations fence Create admission.
          expect(host.level.state.entry.saving).toBe(true);
          context.set('ctx.runtime.marketingRules.discount', 0.2);
          expect(host.level.data.current!.role).toBe('User');
          if (succeeds)
            settleCreate({
              id: '11111111-1111-4111-8111-111111111111',
              __recordRevision: 'created-revision',
              role: 'User',
              price: 100,
              finalPrice: 90,
            });
          else failCreate(new UiSurfaceResourceFailure(400, 'Rejected'));
          await submission;
          await new Promise<void>((resolve) => setImmediate(resolve));
          expect(host.level.state.entry.saving).toBe(false);
          expect(host.level.data.current!.role).toBe(succeeds ? 'User' : null);
          expect(host.level.state.entry.mode).toBe(succeeds ? 'view' : 'create');
        } finally {
          entry.dispose();
        }
      });
    }
  });
});

describe('Prepared Stage 3B notification integration', () => {
  it('keeps Stage 2 behavior unchanged until Stage 3C registers an executor', () => {
    withSyntheticEntry((context, host) => {
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      try {
        const ledger = (
          entry as unknown as {
            externalCalculationInvalidations: { pending: boolean };
          }
        ).externalCalculationInvalidations;
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        expect(ledger.pending).toBe(false);
        expect(host.level.state.entry.calcsPending).toBe(false);
        expect(host.level.data.current!.finalPrice).toBe(90);
      } finally {
        entry.dispose();
      }
    });
  });

  it('uses CTX revision identity when a nested foreign mutation has identical paths', () => {
    withSyntheticEntry((context, host) => {
      const bo = (
        allManatOSObjectMetadata as unknown as Record<
          string,
          {
            fieldDefinition: { finalPrice: { calculation: { expression: string } } };
          }
        >
      )[ENTITY]!;
      bo.fieldDefinition.finalPrice.calculation.expression = '$ui.level.data.current.price';
      let nested = false;
      const thirdParty = context.subscribe((mutation) => {
        if (
          nested ||
          !mutation.paths.includes('ctx.ui.level.state') ||
          !mutation.paths.includes('ctx.ui.level.data')
        )
          return;
        nested = true;
        context.setMembers('ctx.ui.level', {
          state: host.level.state,
          data: { ...host.level.data, current: { ...host.level.data.current, price: 101 } },
        });
      });
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const typed = entry as unknown as {
        externalCalculationInvalidations: {
          snapshot(): { targets: readonly string[]; revision: number };
        };
        publishOwned(state: UiEntryLevel['state'], data: UiEntryLevel['data']): void;
      };
      const observed: number[] = [];
      entry.registerExternalCalculationDispatcher(({ revision, acknowledge }) => {
        observed.push(revision);
        acknowledge();
      });
      try {
        typed.publishOwned(host.level.state, host.level.data);
        expect(nested).toBe(true);
        expect(observed).toHaveLength(1);
        // The nested CTX revision is real; subsequent status notifications may
        // advance the revision without changing this event's identity.
        expect(observed[0]! <= context.revision).toBe(true);
        expect(host.level.data.current!.price).toBe(101);
        expect(typed.externalCalculationInvalidations.snapshot().targets).toEqual([]);
      } finally {
        entry.dispose();
        thirdParty();
      }
    });
  });

  it('does not restart the original variable when a derived dispatcher returns to its CTX path', () => {
    withSyntheticEntry((context, host) => {
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const typed = entry as unknown as {
        externalCalculationInvalidations: {
          pending: boolean;
          snapshot(): { targets: readonly string[]; revision: number };
        };
      };
      const dispatched: number[] = [];
      entry.registerExternalCalculationDispatcher(({ revision, acknowledge }) => {
        dispatched.push(revision);
        acknowledge();
        if (dispatched.length === 1) context.set('ctx.runtime.marketingRules.discount', 0.3);
      });
      try {
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        // SETTLED MANATOS RULE: discount=A originated this cascade; the
        // dispatcher cannot reassign A inside its own A->B->A propagation.
        expect(dispatched).toHaveLength(1);
        expect(typed.externalCalculationInvalidations.pending).toBe(false);
        expect(typed.externalCalculationInvalidations.snapshot().revision).toBe(context.revision);
        expect(dispatched[0]).toBe(context.revision);
        expect(context.get('ctx.runtime.marketingRules.discount')).toBe(0.2);
      } finally {
        entry.dispose();
      }
    });
  });

  it('ignores exactly owned publications but retains foreign reentrant CTX mutations', () => {
    withSyntheticEntry((context, host) => {
      let triggered = false;
      const thirdParty = context.subscribe(
        (mutation) => {
          if (
            triggered ||
            !mutation.paths.includes('ctx.ui.level.state') ||
            !mutation.paths.includes('ctx.ui.level.data')
          )
            return;
          triggered = true;
          context.set('ctx.runtime.marketingRules.discount', 0.2);
        },
        { async: false },
      );
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const typed = entry as unknown as {
        externalCalculationInvalidations: {
          pending: boolean;
          snapshot(): { targets: readonly string[]; revision: number };
        };
        publishOwned(state: UiEntryLevel['state'], data: UiEntryLevel['data']): void;
        externalCalculationSaveBlocked(): boolean;
      };
      const notifications: string[][] = [];
      entry.registerExternalCalculationDispatcher(({ targets, acknowledge }) => {
        notifications.push([...targets]);
        acknowledge();
      });
      try {
        typed.publishOwned(host.level.state, host.level.data);
        expect(triggered).toBe(true);
        expect(notifications).toHaveLength(1);
        expect(notifications[0]).toEqual(['finalPrice']);
        expect(typed.externalCalculationInvalidations.snapshot().targets).toEqual([]);
        expect(typed.externalCalculationSaveBlocked()).toBe(false);
        // The next internal state publication is not a fresh external invalidation.
        typed.publishOwned(host.level.state, host.level.data);
        expect(notifications).toHaveLength(1);
      } finally {
        entry.dispose();
        thirdParty();
      }
    });
  });
});

describe('Stage 3B convergence and catalogue precision', () => {
  it('ignores unrelated catalogue-only parent publications but observes real record updates', () => {
    withSyntheticEntry((context, host) => {
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const calls: string[][] = [];
      entry.registerExternalCalculationDispatcher(({ targets, acknowledge }) => {
        calls.push([...targets]);
        acknowledge();
      });
      try {
        context.setMembers('ctx.ui.level', {
          state: host.level.state,
          data: { ...host.level.data, references: { role: [{ id: 'r1' }] } },
        });
        context.setMembers('ctx.ui.level.data', {
          references: { role: [{ id: 'r2' }] },
        });
        expect(calls).toEqual([]);
        context.setMembers('ctx.ui.level', {
          state: host.level.state,
          data: { ...host.level.data, current: { ...host.level.data.current, price: 101 } },
        });
        expect(calls).toEqual([['finalPrice']]);
      } finally {
        entry.dispose();
      }
    });
  });

  it('preserves explicit dependencies on a changed reference catalogue', () => {
    withSyntheticEntry((context, host) => {
      const bo = (
        allManatOSObjectMetadata as unknown as Record<
          string,
          {
            fieldDefinition: { finalPrice: { calculation: { expression: string } } };
          }
        >
      )[ENTITY]!;
      bo.fieldDefinition.finalPrice.calculation.expression = '$ui.level.data.references.role';
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const calls: string[][] = [];
      entry.registerExternalCalculationDispatcher(({ targets, acknowledge }) => {
        calls.push([...targets]);
        acknowledge();
      });
      try {
        context.setMembers('ctx.ui.level.data', { references: { role: [{ id: 'r1' }] } });
        expect(calls).toEqual([['finalPrice']]);
      } finally {
        entry.dispose();
      }
    });
  });

  it('does not lose a parent catalogue change delivered after a nested notification', () => {
    withSyntheticEntry((context, host) => {
      const bo = (
        allManatOSObjectMetadata as unknown as Record<
          string,
          {
            fieldDefinition: { finalPrice: { calculation: { expression: string } } };
          }
        >
      )[ENTITY]!;
      bo.fieldDefinition.finalPrice.calculation.expression = '$ui.level.data.references.role';
      let nested = false;
      const thirdParty = context.subscribe((mutation) => {
        if (nested || !mutation.paths.includes('ctx.ui.level.data')) return;
        nested = true;
        context.set('ctx.runtime.marketingRules.discount', 0.2);
      });
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const calls: string[][] = [];
      entry.registerExternalCalculationDispatcher(({ targets, acknowledge }) => {
        calls.push([...targets]);
        acknowledge();
      });
      try {
        context.setMembers('ctx.ui.level', {
          data: { ...host.level.data, references: { role: [{ id: 'r1' }] } },
        });
        expect(nested).toBe(true);
        expect(calls).toEqual([['finalPrice']]);
      } finally {
        entry.dispose();
        thirdParty();
      }
    });
  });

  it('preserves parent and nested precise Field changes as separate event origins', () => {
    withSyntheticEntry((context, host) => {
      const bo = (
        allManatOSObjectMetadata as unknown as Record<
          string,
          {
            fieldDefinition: { finalPrice: { calculation: { expression: string } } };
          }
        >
      )[ENTITY]!;
      bo.fieldDefinition.finalPrice.calculation.expression =
        '$ui.level.data.references.role + price';
      let nested = false;
      const thirdParty = context.subscribe((mutation) => {
        if (nested || !mutation.paths.includes('ctx.ui.level.data')) return;
        nested = true;
        context.set('ctx.ui.level.data.current.price', 101);
      });
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const origins: string[] = [];
      entry.registerExternalCalculationDispatcher(({ targets, originPath, acknowledge }) => {
        if (targets.includes('finalPrice')) origins.push(originPath);
        acknowledge();
      });
      try {
        context.setMembers('ctx.ui.level', {
          data: { ...host.level.data, references: { role: [{ id: 'r1' }] } },
        });
        expect(nested).toBe(true);
        // The nested price edit happened INSIDE the parent's active cascade:
        // it must inherit the original data path rather than reroot at price.
        expect(origins).toEqual(['ctx.ui.level.data', 'ctx.ui.level.data']);
      } finally {
        entry.dispose();
        thirdParty();
      }
    });
  });

  it('stops a feedback cascade at the original changed CTX pathname, not after a batch limit', () => {
    withSyntheticEntry((context, host) => {
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const ledger = (
        entry as unknown as {
          externalCalculationInvalidations: { snapshot(): { failure: string | null } };
        }
      ).externalCalculationInvalidations;
      let count = 0;
      entry.registerExternalCalculationDispatcher(({ acknowledge }) => {
        acknowledge();
        count += 1;
        context.set('ctx.runtime.marketingRules.discount', 0.2 + count / 1000);
      });
      try {
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        // A=discount triggers B=finalPrice. Returning to discount is skipped
        // BEFORE writing A again: no numerical limit or fabricated failure.
        expect(count).toBe(1);
        expect(ledger.snapshot().failure).toBeNull();
        expect(context.get('ctx.runtime.marketingRules.discount')).toBe(0.2);
      } finally {
        entry.dispose();
      }
    });
  });

  it('requires synchronous registration acknowledgment and fails closed otherwise', () => {
    withSyntheticEntry((context, host) => {
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const ledger = (
        entry as unknown as {
          externalCalculationInvalidations: { snapshot(): { failure: string | null } };
        }
      ).externalCalculationInvalidations;
      entry.registerExternalCalculationDispatcher(() => {});
      try {
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        expect(ledger.snapshot().failure).toBe('External calculations were not registered.');
      } finally {
        entry.dispose();
      }
    });
  });
});

describe('Stage 3B deferred invalidation lifecycle', () => {
  it('settles relevant changes during draft loading without duplicate dispatch', async () => {
    await withSyntheticEntry(async (context, host) => {
      let finishDraft: (record: Record<string, unknown>) => void = () => {};
      const port = {
        request({ kind }: { kind: string }): Promise<unknown> {
          if (kind === 'sysbo.entry-draft')
            return new Promise((resolve) => {
              finishDraft = resolve;
            });
          return Promise.resolve({});
        },
      } as UiSurfaceResourcePort;
      const entry = new UiEntryContentRuntime(host, ENTITY, 'new', port, context);
      const calls: string[][] = [];
      entry.registerExternalCalculationDispatcher(({ targets, acknowledge }) => {
        calls.push([...targets]);
        acknowledge();
      });
      try {
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        expect(calls).toHaveLength(0);
        finishDraft({
          role: 'User',
          price: 100,
          finalPrice: 90,
          __surfaceCapabilities: { create: true },
          __preparedDraftProjection: true,
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.state.entry.loading).toBe(false);
        expect(calls).toHaveLength(0);
        expect(host.level.data.original?.finalPrice).toBe(80);
        expect(host.level.data.current?.finalPrice).toBe(80);
      } finally {
        entry.dispose();
      }
    });
  });

  it('retains external changes during Create and dispatches only after the transaction settles', async () => {
    await withSyntheticEntry(async (context, host) => {
      context.set('ctx.ui.level.control.host', 'popup');
      let rejectCreate: (error: Error) => void = () => {};
      const port = {
        request({ kind }: { kind: string }): Promise<unknown> {
          if (kind === 'sysbo.entry-draft')
            return Promise.resolve({
              role: 'User',
              price: 100,
              finalPrice: 90,
              __surfaceCapabilities: { create: true },
              __preparedDraftProjection: true,
            });
          if (kind === 'sysbo.entry-save')
            return new Promise((_resolve, reject) => {
              rejectCreate = reject;
            });
          return Promise.resolve({});
        },
      } as UiSurfaceResourcePort;
      const entry = new UiEntryContentRuntime(host, ENTITY, 'new', port, context);
      const calls: string[][] = [];
      entry.registerExternalCalculationDispatcher(({ targets, acknowledge }) => {
        calls.push([...targets]);
        acknowledge();
      });
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        host.set('state.entry.saveReady', true);
        const submission = entry.create();
        await Promise.resolve();
        expect(host.level.state.entry.saving).toBe(true);
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        expect(calls).toHaveLength(0);
        rejectCreate(new UiSurfaceResourceFailure(400, 'Rejected'));
        await submission;
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.state.entry.saving).toBe(false);
        expect(calls).toHaveLength(1);
        expect(calls[0]).toEqual(['finalPrice']);
      } finally {
        entry.dispose();
      }
    });
  });
});

describe('Stage 3C.1 preselected calculation handoff', () => {
  it('uses an exact preselected batch without reselecting or initializing all targets', async () => {
    await withSyntheticEntry(async (context, host) => {
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const scheduler = runtime as unknown as {
        calculateFields(
          snapshot: Readonly<Record<string, unknown>>,
          changedFields: readonly string[],
          editedFields: readonly string[],
          preselectedTargets?: readonly string[],
        ): Promise<void>;
      };
      try {
        const snapshot = { ...host.level.data.current!, price: 120 };
        host.set('data.current', snapshot);
        await scheduler.calculateFields(snapshot, [], [], []);
        expect(host.level.data.current!.finalPrice).toBe(90);
        await scheduler.calculateFields(snapshot, [], [], ['finalPrice']);
        expect(host.level.data.current!.finalPrice).toBe(108);
        expect(host.level.state.entry.calcsPending).toBe(false);
      } finally {
        runtime.dispose();
      }
    });
  });
});

describe('Precise CTX Field event and independent origin integrity', () => {
  it('edits only the exact Field path, without fabricated parent/state change notifications', async () => {
    await withSyntheticEntry(async (context, host) => {
      context.set('ctx.ui.level.state.fields.price', { editable: true });
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const mutations: Array<{ paths: readonly string[]; originPath: string | null }> = [];
      const off = context.subscribe((event) =>
        mutations.push({
          paths: event.paths,
          originPath: event.originPath,
        }),
      );
      try {
        await entry.setField('price', 125);
        const source = 'ctx.ui.level.data.current.price';
        expect(
          mutations.some(
            (event) =>
              event.paths.length === 1 && event.paths[0] === source && event.originPath === source,
          ),
        ).toBe(true);
        // Policy/status changes are genuine state events; no record edit may
        // pretend the broader data container changed.
        expect(mutations.some((event) => event.paths.includes('ctx.ui.level.data'))).toBe(false);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.data.current!.price).toBe(125);
        // The separately owned original CTX record must never be mutated by
        // a direct current.Field write; dirty/revert depends on that invariant.
        expect(host.level.data.original!.price).toBe(100);
        expect(host.level.state.entry.dirty).toBe(true);
        expect(host.level.data.current!.finalPrice).toBe(112.5);
      } finally {
        off();
        entry.dispose();
      }
    });
  });

  it('treats an atomic exact-path programmatic edit as a source edit, not a calculated output', () => {
    withSyntheticEntry((context, host) => {
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      try {
        host.set('state.entry.error', 'Previous request error');
        context.setMembers('ctx.ui.level.data.current', { price: 121, role: 'Manager' });
        expect(host.level.state.entry.error).toBeNull();
        expect(host.level.data.original!.price).toBe(100);
        expect(host.level.state.entry.dirty).toBe(true);
      } finally {
        entry.dispose();
      }
    });
  });

  it('preserves both independent source origins when one atomic CTX event selects the same target', () => {
    withSyntheticEntry((context, host) => {
      const bo = (
        allManatOSObjectMetadata as unknown as Record<
          string,
          {
            fieldDefinition: { finalPrice: { calculation: { expression: string } } };
          }
        >
      )[ENTITY]!;
      bo.fieldDefinition.finalPrice.calculation.expression = 'price + role';
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const seen: Array<{ origin: string; targets: readonly string[] }> = [];
      entry.registerExternalCalculationDispatcher(({ originPath, targets, acknowledge }) => {
        seen.push({ origin: originPath, targets: [...targets] });
        acknowledge();
      });
      try {
        context.setMembers('ctx.ui.level.data.current', { price: 120, role: 'Admin' });
        expect(seen).toEqual([
          { origin: 'ctx.ui.level.data.current.price', targets: ['finalPrice'] },
          { origin: 'ctx.ui.level.data.current.role', targets: ['finalPrice'] },
        ]);
      } finally {
        entry.dispose();
      }
    });
  });
});

describe('Multi-source CTX calculation integration', () => {
  it('converges to the correct value when an atomic change has two independent origins for one target', async () => {
    await withSyntheticEntry(async (context, host) => {
      const bo = (
        allManatOSObjectMetadata as unknown as Record<
          string,
          {
            fieldDefinition: Record<
              string,
              {
                key: string;
                type: string;
                calculation?: { expression: string; persisted: boolean };
              }
            >;
          }
        >
      )[ENTITY]!;
      bo.fieldDefinition.quantity = { key: 'quantity', type: 'number' };
      bo.fieldDefinition.finalPrice!.calculation!.expression = 'price * quantity';
      context.add('ctx.ui.level.data.original', 'quantity', 2);
      context.add('ctx.ui.level.data.current', 'quantity', 2);
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const propagated: string[] = [];
      const off = context.subscribe((event) => {
        if (event.paths.includes('ctx.ui.level.data.current.finalPrice'))
          propagated.push(event.originPath ?? '');
      });
      try {
        context.setMembers('ctx.ui.level.data.current', { price: 120, quantity: 4 });
        await new Promise<void>((resolve) => setImmediate(resolve));
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.data.current!.finalPrice).toBe(480);
        expect(host.level.data.original!.price).toBe(100);
        expect(host.level.data.original!.quantity).toBe(2);
        expect(host.level.state.entry.calcsPending).toBe(false);
        // Each output is part of an original source cascade, never a new root.
        expect(
          propagated.every(
            (origin) =>
              origin === 'ctx.ui.level.data.current.price' ||
              origin === 'ctx.ui.level.data.current.quantity',
          ),
        ).toBe(true);
      } finally {
        off();
        entry.dispose();
      }
    });
  });
});

describe('Precise CTX history bookkeeping', () => {
  it('preserves undo/redo history with precise Field mutations and no parent-data publication', async () => {
    await withSyntheticEntry(async (context, host) => {
      const bo = (
        allSysBOMetadata as unknown as Record<
          string,
          {
            fieldDefinition: Record<string, { type: string }>;
          }
        >
      )[ENTITY]!;
      bo.fieldDefinition.role.type = 'reference';
      context.set('ctx.ui.level.state.fields.role', { editable: true });
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const mutations: string[] = [];
      const off = context.subscribe((event) => mutations.push(...event.paths));
      try {
        await entry.setField('role', 'Manager');
        expect(host.level.data.current!.role).toBe('Manager');
        expect(host.level.data.history.role!.cursor).toBe(1);
        expect(mutations).toContain('ctx.ui.level.data.current.role');
        expect(mutations).toContain('ctx.ui.level.data.history');
        expect(mutations).not.toContain('ctx.ui.level.data');
        await entry.undoField('role');
        expect(host.level.data.current!.role).toBe('User');
        expect(host.level.data.history.role!.cursor).toBe(0);
        await entry.redoField('role');
        expect(host.level.data.current!.role).toBe('Manager');
        expect(host.level.data.history.role!.cursor).toBe(1);
      } finally {
        entry.dispose();
        off();
      }
    });
  });
});

describe('CTX event-driven downstream calculation selection', () => {
  it('calculates dependent Fields from one canonical Field-change event without a private scheduler', async () => {
    await withSyntheticEntry(async (context, host) => {
      const object = (
        allManatOSObjectMetadata as unknown as Record<
          string,
          {
            fieldDefinition: Record<string, unknown>;
          }
        >
      )[ENTITY]!;
      object.fieldDefinition.doubled = {
        key: 'doubled',
        type: 'number',
        calculation: { expression: 'finalPrice * 2', persisted: true },
      };
      const initial = { ...host.level.data.current!, doubled: 180 };
      host.set('data.original', initial);
      host.set('data.current', initial);
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const origin = context.canonicalPath('ctx.ui.level.data.current.price');
      const observed: string[] = [];
      const unsubscribe = context.subscribe((event) => {
        if (
          event.paths.includes('ctx.ui.level.data.current.finalPrice') ||
          event.paths.includes('ctx.ui.level.data.current.doubled')
        )
          observed.push(event.originPath ?? '');
      });
      try {
        // SETTLED MANATOS DECISION: a real CTX event is the ONLY trigger.
        // Price=A, finalPrice=B, doubled=C, and all publications inherit A.
        context.set(origin, 130);
        await new Promise<void>((resolve) => setImmediate(resolve));
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.data.current!.price).toBe(130);
        expect(host.level.data.current!.finalPrice).toBe(117);
        expect(host.level.data.current!.doubled).toBe(234);
        expect(observed.every((path) => path === origin)).toBe(true);
        expect(host.level.state.entry.calcsPending).toBe(false);
      } finally {
        runtime.dispose();
        unsubscribe();
      }
    });
  });
});

describe('Stage 3C.1 mounted local calculation selection', () => {
  it('uses the prepared graph for edits and supersession without activating external execution', async () => {
    await withSyntheticEntry(async (context, host) => {
      context.set('ctx.ui.level.state.fields.price', { editable: true });
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      try {
        await runtime.setField('price', 120);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(
          (context.get('ctx.ui.level.data.current') as Record<string, unknown>)['finalPrice'],
        ).toBe(108);
        const earlier = runtime.setField('price', 130);
        const later = runtime.setField('price', 140);
        await Promise.all([earlier, later]);
        await new Promise<void>((resolve) => setImmediate(resolve));
        const current = context.get('ctx.ui.level.data.current') as Record<string, unknown>;
        expect(current['price']).toBe(140);
        expect(current['finalPrice']).toBe(126);
        expect(context.get('ctx.ui.level.state.entry.calcsPending')).toBe(false);

        // Stage 3C.2–3C.5 have not activated external calculation execution.
        context.set('ctx.runtime.marketingRules.discount', 0.5);
        expect(
          (context.get('ctx.ui.level.data.current') as Record<string, unknown>)['finalPrice'],
        ).toBe(126);
      } finally {
        runtime.dispose();
      }
    });
  });
});

describe('Stage 3C.2 dormant external calculation executor', () => {
  it('registers exact selected targets and pending Save protection synchronously before acknowledgement', async () => {
    await withSyntheticEntry(async (context, host) => {
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const typed = runtime as unknown as {
        targetCalculations: Map<string, number>;
        externalCalculationInvalidations: {
          pending: boolean;
          acknowledge(revision: number, targets: readonly string[]): void;
        };
      };
      const ledger = typed.externalCalculationInvalidations;
      const acknowledge = ledger.acknowledge.bind(ledger);
      let checks = 0;
      ledger.acknowledge = (revision, targets) => {
        checks++;
        expect(targets).toEqual(['finalPrice']);
        expect(typed.targetCalculations.has('finalPrice')).toBe(true);
        expect(host.level.state.entry.calcsPending).toBe(true);
        expect(host.level.state.entry.saveReady).toBe(false);
        acknowledge(revision, targets);
      };
      try {
        // Constructor must NOT activate this Stage 3C.2 executor in production.
        context.set('ctx.runtime.marketingRules.discount', 0.15);
        expect(host.level.data.current!.finalPrice).toBe(90);
        expect(host.level.state.entry.calcsPending).toBe(false);

        runtime.registerExternalCalculationDispatcher(); // explicit isolated opt-in
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        expect(checks).toBe(1);
        expect(ledger.pending).toBe(false);
        expect(host.level.state.entry.calcsPending).toBe(true);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.data.current!.finalPrice).toBe(80);
        expect(host.level.state.entry.calcsPending).toBe(false);
      } finally {
        runtime.dispose();
      }
    });
  });

  it('supersedes an older external revision and settles only the latest calculated result', async () => {
    await withSyntheticEntry(async (context, host) => {
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      try {
        runtime.registerExternalCalculationDispatcher();
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        context.set('ctx.runtime.marketingRules.discount', 0.3);
        expect(host.level.state.entry.calcsPending).toBe(true);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.data.current!.finalPrice).toBe(70);
        expect(host.level.state.entry.calcsPending).toBe(false);
      } finally {
        runtime.dispose();
      }
    });
  });

  it('preserves the originating CTX variable through reentrant status publications', async () => {
    await withSyntheticEntry(async (context, host) => {
      let nested = false;
      const thirdParty = context.subscribe(
        (mutation) => {
          if (nested || !mutation.paths.includes('ctx.ui.level.state')) return;
          // Status publication must not falsely report record-data changes.
          expect(mutation.paths.includes('ctx.ui.level.data')).toBe(false);
          nested = true;
          context.set('ctx.runtime.marketingRules.discount', 0.3);
        },
        { async: false },
      );
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      try {
        runtime.registerExternalCalculationDispatcher();
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        expect(nested).toBe(true);
        await new Promise<void>((resolve) => setImmediate(resolve));
        // The nested callback attempts to change the original discount A;
        // that same cascade must NOT restart at A. The accepted result is 80.
        expect(host.level.data.current!.finalPrice).toBe(80);
        expect(host.level.state.entry.calcsPending).toBe(false);
      } finally {
        runtime.dispose();
        thirdParty();
      }
    });
  });
});

describe('Stage 3C.3 target-scoped asynchronous CTX freshness', () => {
  it('accepts unrelated calculated targets independently of a stale external target', async () => {
    await withSyntheticEntry(async (context, host) => {
      const object = (
        allManatOSObjectMetadata as unknown as Record<
          string,
          {
            fieldDefinition: Record<string, unknown>;
          }
        >
      )[ENTITY]!;
      object.fieldDefinition.tax = {
        key: 'tax',
        type: 'number',
        calculation: { expression: 'price * 2', persisted: true },
      };
      const initial = { ...host.level.data.current!, tax: 0 };
      host.set('data.original', initial);
      host.set('data.current', initial);
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const scheduler = runtime as unknown as {
        calculateFields(
          snapshot: Readonly<Record<string, unknown>>,
          changes: readonly string[],
          inputs: readonly string[],
          targets: readonly string[],
        ): Promise<void>;
      };
      try {
        const pending = scheduler.calculateFields(initial, [], [], ['finalPrice', 'tax']);
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        await pending;
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.data.current!.tax).toBe(200);
        expect(host.level.data.current!.finalPrice).toBe(80);
        expect(host.level.state.entry.calcsPending).toBe(false);
      } finally {
        runtime.dispose();
      }
    });
  });
  it('retries a running local projection after a relevant external change without enabling idle dispatch', async () => {
    await withSyntheticEntry(async (context, host) => {
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const scheduler = runtime as unknown as {
        calculateFields(
          snapshot: Readonly<Record<string, unknown>>,
          changes: readonly string[],
          inputs: readonly string[],
          targets: readonly string[],
        ): Promise<void>;
        calculationId: number;
        targetCalculations: Map<string, number>;
      };
      try {
        const initial = scheduler.calculateFields(host.level.data.current!, [], [], ['finalPrice']);
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        await initial;
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.data.current!.finalPrice).toBe(80);
        expect(scheduler.calculationId).toBeGreaterThanOrEqual(2);
        expect(scheduler.targetCalculations.size).toBe(0);
        context.set('ctx.runtime.marketingRules.discount', 0.3);
        expect(host.level.data.current!.finalPrice).toBe(80);
      } finally {
        runtime.dispose();
      }
    });
  });

  it('rejects A-B-A changes by revision, but ignores unrelated CTX mutations', async () => {
    await withSyntheticEntry(async (context, host) => {
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const scheduler = runtime as unknown as {
        calculateFields(
          snapshot: Readonly<Record<string, unknown>>,
          changes: readonly string[],
          inputs: readonly string[],
          targets: readonly string[],
        ): Promise<void>;
        calculationId: number;
      };
      try {
        const first = scheduler.calculateFields(host.level.data.current!, [], [], ['finalPrice']);
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        context.set('ctx.runtime.marketingRules.discount', 0.1);
        await first;
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(scheduler.calculationId).toBeGreaterThanOrEqual(2);
        expect(host.level.data.current!.finalPrice).toBe(90);
        const before = scheduler.calculationId;
        const second = scheduler.calculateFields(host.level.data.current!, [], [], ['finalPrice']);
        context.set('ctx.runtime.user.fields.id.value', 'someone-else');
        await second;
        expect(scheduler.calculationId).toBe(before + 1);
      } finally {
        runtime.dispose();
      }
    });
  });

  it('does not publish structurally equivalent calculated values or advance their revisions', async () => {
    await withSyntheticEntry(async (context, host) => {
      const object = (
        allManatOSObjectMetadata as unknown as Record<
          string,
          {
            fieldDefinition: Record<string, { calculation?: { expression: string } }>;
          }
        >
      )[ENTITY]!;
      object.fieldDefinition.finalPrice!.calculation!.expression =
        '$runtime.marketingRules.duration';
      const initial = { ...host.level.data.current!, finalPrice: { days: 3 } };
      host.set('data.original', initial);
      host.set('data.current', initial);
      context.set('ctx.runtime.marketingRules.duration', { days: 3 });
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const scheduler = runtime as unknown as {
        calculateFields(
          snapshot: Readonly<Record<string, unknown>>,
          changes: readonly string[],
          inputs: readonly string[],
          targets: readonly string[],
        ): Promise<void>;
      };
      const existing = host.level.data.current!.finalPrice;
      const revision = runtime.referenceRevision('finalPrice');
      const publications: number[] = [];
      const unsubscribe = context.subscribe((event) => publications.push(event.revision), {
        async: false,
      });
      try {
        await scheduler.calculateFields(initial, [], [], ['finalPrice']);
        expect(host.level.data.current!.finalPrice).toBe(existing);
        expect(runtime.referenceRevision('finalPrice')).toBe(revision);
        expect(publications).toEqual([]);
      } finally {
        unsubscribe();
        runtime.dispose();
      }
    });
  });

  it('keeps a later external generation authoritative when async completions reverse', async () => {
    await withSyntheticEntry(async (context, host) => {
      const object = (
        allManatOSObjectMetadata as unknown as Record<
          string,
          {
            fieldDefinition: Record<string, { calculation?: { expression: string } }>;
          }
        >
      )[ENTITY]!;
      object.fieldDefinition.finalPrice!.calculation!.expression =
        "TraverseEntity(price, 'x', 'parent', 'id') + $runtime.marketingRules.discount";
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const requests: { resolve(value: number): void; reject(reason: Error): void }[] = [];
      let remaining = 2;
      (runtime as unknown as { expressionDelegate: unknown }).expressionDelegate = {
        capabilities: ['entityResolver'],
        evaluateFunction: () =>
          remaining-- > 0
            ? new Promise<number>((resolve, reject) => requests.push({ resolve, reject }))
            : Promise.resolve(100),
      };
      try {
        runtime.registerExternalCalculationDispatcher(); // test-only opt-in
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        await new Promise<void>((resolve) => setImmediate(resolve));
        context.set('ctx.runtime.marketingRules.discount', 0.3);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(requests).toHaveLength(2);
        requests[1]!.resolve(100);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.data.current!.finalPrice).toBe(100.3);
        requests[0]!.reject(new Error('superseded failure'));
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.data.current!.finalPrice).toBe(100.3);
        expect(host.level.state.entry.calcsPending).toBe(false);
        expect(host.level.state.entry.error).toBeNull();
      } finally {
        runtime.dispose();
      }
    });
  });
});

describe('Stage 3C.4a Create and lifecycle ownership', () => {
  const ID = '11111111-1111-4111-8111-111111111111';
  const draft = () => ({
    role: 'User',
    price: 100,
    finalPrice: 90,
    __surfaceCapabilities: { create: true },
    __preparedDraftProjection: true,
  });
  const created = () => ({
    id: ID,
    __recordRevision: 'created-revision',
    role: 'User',
    price: 100,
    finalPrice: 90,
  });
  it('prevents a reload during pending Create and retires submitted-draft invalidations on success', async () => {
    await withSyntheticEntry(async (context, host) => {
      context.set('ctx.ui.level.control.host', 'popup');
      let draftCalls = 0;
      let complete: (value: Record<string, unknown>) => void = () => {};
      const port = {
        request({ kind }: { kind: string }): Promise<unknown> {
          if (kind === 'sysbo.entry-draft') {
            draftCalls++;
            return Promise.resolve(draft());
          }
          if (kind === 'sysbo.entry-save')
            return new Promise((resolve) => {
              complete = resolve;
            });
          return Promise.resolve({});
        },
      } as UiSurfaceResourcePort;
      const entry = new UiEntryContentRuntime(host, ENTITY, 'new', port, context);
      entry.registerExternalCalculationDispatcher(({ acknowledge }) => acknowledge());
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        host.set('state.entry.saveReady', true);
        const submission = entry.create();
        await Promise.resolve();
        expect(host.level.state.entry.saving).toBe(true);
        await entry.loadDraft();
        await entry.load();
        expect(draftCalls).toBe(1);
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        expect(host.level.data.current!.role).toBe('User');
        complete(created());
        expect((await submission)?.id).toBe(ID);
        expect(host.level.state.entry.mode).toBe('view');
        expect(host.level.state.entry.saving).toBe(false);
        expect(host.level.data.current!.role).toBe('User');
        expect(host.level.state.entry.saveReady).toBe(false);
        expect(
          (entry as unknown as { externalCalculationInvalidations: { pending: boolean } })
            .externalCalculationInvalidations.pending,
        ).toBe(false);
        await entry.loadDraft(); // A committed Create can never reopen its old draft.
        expect(draftCalls).toBe(1);
      } finally {
        entry.dispose();
      }
    });
  });

  it('deep-copies the submitted payload before an external mutation of a nested object', async () => {
    await withSyntheticEntry(async (context, host) => {
      context.set('ctx.ui.level.control.host', 'popup');
      let requestRecord: Readonly<Record<string, unknown>> | null = null;
      let complete: (value: Record<string, unknown>) => void = () => {};
      const port = {
        request(request: {
          kind: string;
          payload?: { record: Readonly<Record<string, unknown>> };
        }): Promise<unknown> {
          if (request.kind === 'sysbo.entry-draft') return Promise.resolve(draft());
          if (request.kind === 'sysbo.entry-save') {
            requestRecord = request.payload?.record ?? null;
            return new Promise((resolve) => {
              complete = resolve;
            });
          }
          return Promise.resolve({});
        },
      } as UiSurfaceResourcePort;
      const entry = new UiEntryContentRuntime(host, ENTITY, 'new', port, context);
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        const nested = { nickname: 'Before' };
        await entry.setField('role', nested); // Exercise the real edit authority, not foreign CTX replacement.
        host.set('state.entry.saveReady', true);
        const pending = entry.create();
        nested.nickname = 'After';
        await Promise.resolve(); // Admission is fenced; submission was already cloned.
        expect((requestRecord!['role'] as { nickname: string }).nickname).toBe('Before');
        complete(created());
        await pending;
      } finally {
        entry.dispose();
      }
    });
  });

  it('retains the draft and permits explicit retries after confirmed Create rejections', async () => {
    for (const failure of [
      new UiSurfaceResourceFailure(400, 'Validation rejected'),
      new UiSurfaceResourceFailure(409, 'Conflict'),
    ]) {
      await withSyntheticEntry(async (context, host) => {
        context.set('ctx.ui.level.control.host', 'popup');
        let sendCount = 0;
        let rejectCreate: (error: Error) => void = () => {};
        const port = {
          request({ kind }: { kind: string }): Promise<unknown> {
            if (kind === 'sysbo.entry-draft') return Promise.resolve(draft());
            if (kind === 'sysbo.entry-save') {
              sendCount++;
              return new Promise((_resolve, reject) => {
                rejectCreate = reject;
              });
            }
            return Promise.resolve({});
          },
        } as UiSurfaceResourcePort;
        const entry = new UiEntryContentRuntime(host, ENTITY, 'new', port, context);
        try {
          await new Promise<void>((resolve) => setImmediate(resolve));
          host.set('state.entry.saveReady', true);
          const pending = entry.create();
          await Promise.resolve();
          rejectCreate(failure);
          expect(await pending).toBeNull();
          expect(host.level.state.entry.saving).toBe(false);
          expect(host.level.state.entry.mode).toBe('create');
          expect(host.level.state.entry.error).toBe(`Save rejected: ${failure.message}`);
          expect(host.level.state.entry.recoveryFailed).toBe(false);
          expect(host.level.state.entry.saveReady).toBe(false);
          expect(host.level.state.entry.blocked).toBe(true);
          expect(sendCount).toBe(1); // No automatic retry.
          await entry.setField('price', 102); // CTX edit event, never a local calculation trigger.
          await new Promise<void>((resolve) => setImmediate(resolve));
          expect(host.level.state.entry.error).toBeNull();
          expect(host.level.state.entry.saveReady).toBe(true);
          const explicitRetry = entry.create();
          await Promise.resolve();
          expect(sendCount).toBe(2);
          rejectCreate(failure);
          expect(await explicitRetry).toBeNull();
        } finally {
          entry.dispose();
        }
      });
    }
  });

  it('blocks new Create submissions and preserves the draft after an uncertain Save outcome', async () => {
    await withSyntheticEntry(async (context, host) => {
      context.set('ctx.ui.level.control.host', 'popup');
      let sendCount = 0;
      const port = {
        request({ kind }: { kind: string }): Promise<unknown> {
          if (kind === 'sysbo.entry-draft') return Promise.resolve(draft());
          if (kind === 'sysbo.entry-save') {
            sendCount++;
            return Promise.reject(new Error('Connection interrupted'));
          }
          return Promise.resolve({});
        },
      } as UiSurfaceResourcePort;
      const entry = new UiEntryContentRuntime(host, ENTITY, 'new', port, context);
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        const current = host.level.data.current;
        const original = host.level.data.original;
        host.set('state.entry.saveReady', true);
        expect(await entry.create()).toBeNull();
        expect(host.level.state.entry.mode).toBe('create');
        expect(host.level.state.entry.saving).toBe(false);
        expect(host.level.state.entry.recoveryFailed).toBe(true);
        expect(host.level.state.entry.blocked).toBe(true);
        expect(host.level.state.entry.saveReady).toBe(false);
        expect(host.level.state.entry.error).toContain('Save outcome uncertain');
        await entry.setField('price', 102);
        expect(host.level.data.current).toBe(current);
        expect(host.level.data.original).toBe(original);
        expect(await entry.create()).toBeNull();
        expect(sendCount).toBe(1);
      } finally {
        entry.dispose();
      }
    });
  });

  it('preserves the draft on an ordinary validation rejection without special transport certification', async () => {
    await withSyntheticEntry(async (context, host) => {
      context.set('ctx.ui.level.control.host', 'popup');
      let rejectCreate: (error: Error) => void = () => {};
      const port = {
        request({ kind }: { kind: string }): Promise<unknown> {
          if (kind === 'sysbo.entry-draft') return Promise.resolve(draft());
          if (kind === 'sysbo.entry-save')
            return new Promise((_resolve, reject) => {
              rejectCreate = reject;
            });
          return Promise.resolve({});
        },
      } as UiSurfaceResourcePort;
      const entry = new UiEntryContentRuntime(host, ENTITY, 'new', port, context);
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        const original = host.level.data.original;
        const current = host.level.data.current;
        host.set('state.entry.saveReady', true);
        const pending = entry.create();
        await Promise.resolve();
        rejectCreate(new UiSurfaceResourceFailure(422, 'Validation rejected'));
        expect(await pending).toBeNull();
        expect(host.level.state.entry.error).toBe('Save rejected: Validation rejected');
        expect(host.level.state.entry.recoveryFailed).toBe(false);
        expect(host.level.data.current).toBe(current);
        expect(host.level.data.original).toBe(original);
        expect(host.level.state.entry.saving).toBe(false);
        expect(host.level.state.entry.mode).toBe('create');
      } finally {
        entry.dispose();
      }
    });
  });

  it('never returns a confirmed commit to the Create mode after local view processing fails', async () => {
    await withSyntheticEntry(async (context, host) => {
      context.set('ctx.ui.level.control.host', 'popup');
      let writes = 0;
      const refreshedIds: string[] = [];
      const port = {
        request({ kind, recordId }: { kind: string; recordId?: string }): Promise<unknown> {
          if (kind === 'sysbo.entry-draft') return Promise.resolve(draft());
          if (kind === 'sysbo.entry-save') {
            writes++;
            return Promise.resolve({
              ...created(),
              role: () => 'not cloneable',
            });
          }
          if (kind === 'sysbo.entry') {
            if (!recordId) throw new Error('Missing saved record identity');
            refreshedIds.push(recordId);
            return Promise.resolve(created());
          }
          return Promise.resolve({});
        },
      } as UiSurfaceResourcePort;
      const entry = new UiEntryContentRuntime(host, ENTITY, 'new', port, context);
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        host.set('state.entry.saveReady', true);
        const result = await entry.create();
        // A confirmed commit with failed presentation must not trigger host completion.
        expect(result).toBeNull();
        expect(host.level.state.entry.mode).toBe('view');
        expect(host.level.state.entry.saving).toBe(false);
        expect(host.level.state.entry.saveReady).toBe(false);
        expect(host.level.state.entry.blocked).toBe(true);
        expect(host.level.state.entry.recoveryFailed).toBe(true);
        expect(host.level.state.entry.saveRecoveryAction).toBe('refresh');
        expect(host.level.data.current).toBeNull();
        expect(await entry.create()).toBeNull();
        expect(await entry.save()).toBeNull();
        expect(writes).toBe(1);
        expect(refreshedIds).toEqual([]);
        expect((await entry.resumeSave())?.id).toBe(ID);
        expect(refreshedIds).toEqual([ID]);
        expect(host.level.data.current?.id).toBe(ID);
        expect(host.level.state.entry.mode).toBe('view');
        expect(host.level.state.entry.recoveryFailed).toBe(false);
        expect(host.level.state.entry.saveRecoveryAction).toBeNull();
        expect(writes).toBe(1);
      } finally {
        entry.dispose();
      }
    });
  });
});

describe('Stage 3C.4a view recovery preserves the latest canonical draft', () => {
  it('restores previous view ownership without rolling back newer data, history, or failures', () => {
    withSyntheticEntry((context, host) => {
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const previousState = {
        ...host.level.state,
        entry: { ...host.level.state.entry },
        fields: { ...host.level.state.fields },
        embeddedErrors: { ...host.level.state.embeddedErrors },
      };
      const previousData = {
        ...host.level.data,
        relatedCollections: { ...host.level.data.relatedCollections },
      };
      let rejected = false;
      const pending = {
        generation: 1,
        requestVersion: 0,
        target: 'other',
        previousState,
        previousData,
        previousDefinitions: new Map<string, string>(),
        nextDefinitions: new Map<string, string>(),
        previousView: 'main',
        previousTab: 'general',
        currentRecord: previousData.current!,
        nextTabs: [],
        resolve: () => {},
        reject: () => {
          rejected = true;
        },
        phase: 'activating' as 'activating' | 'recovering',
        published: true,
        rendererReady: false,
        renderError: null,
        initialError: null,
        timer: setTimeout(() => {}, 10_000),
      };
      const internals = entry as unknown as {
        viewTransition: typeof pending | null;
        activatingUIView: boolean;
        layoutUIViewError: () => Error | null;
        failUIViewTransition(p: typeof pending, error: Error): void;
        settleUIViewTransition(p: typeof pending): void;
      };
      try {
        internals.viewTransition = pending;
        internals.activatingUIView = true;
        internals.layoutUIViewError = () => null; // simulates physical renderer acknowledgement
        host.set('state.entry', {
          ...host.level.state.entry,
          uiViewKey: 'other',
          switching: true,
          error: 'Later mandatory calculation failed.',
        });
        const history = { price: { changes: [{ before: 100, after: 125 }], cursor: 1 } };
        host.set('data.current', { ...previousData.current, price: 125 });
        host.set('data.history', history);
        internals.failUIViewTransition(pending, new Error('New view failed to render.'));
        expect(host.level.data.current!.price).toBe(125);
        expect(host.level.data.history).toBe(history);
        expect(host.level.state.entry.uiViewKey).toBe('main');
        expect(host.level.state.entry.saveReady).toBe(false);
        expect(host.level.state.entry.error).toBe('Later mandatory calculation failed.');
        pending.rendererReady = true;
        internals.settleUIViewTransition(pending);
        expect(rejected).toBe(true);
        expect(host.level.data.current!.price).toBe(125);
        expect(host.level.data.history).toBe(history);
        expect(host.level.state.entry.switching).toBe(false);
        expect(host.level.state.entry.blocked).toBe(true);
      } finally {
        entry.dispose();
      }
    });
  });
});

describe('Stage 3C.4a late completion after disposal', () => {
  it('does not publish an obsolete Create response after Entry disposal', async () => {
    await withSyntheticEntry(async (context, host) => {
      context.set('ctx.ui.level.control.host', 'popup');
      let complete: (value: Record<string, unknown>) => void = () => {};
      const port = {
        request({ kind }: { kind: string }): Promise<unknown> {
          if (kind === 'sysbo.entry-draft')
            return Promise.resolve({
              role: 'User',
              price: 100,
              finalPrice: 90,
              __surfaceCapabilities: { create: true },
              __preparedDraftProjection: true,
            });
          if (kind === 'sysbo.entry-save')
            return new Promise((resolve) => {
              complete = resolve;
            });
          return Promise.resolve({});
        },
      } as UiSurfaceResourcePort;
      const entry = new UiEntryContentRuntime(host, ENTITY, 'new', port, context);
      await new Promise<void>((resolve) => setImmediate(resolve));
      host.set('state.entry.saveReady', true);
      const pending = entry.create();
      entry.dispose();
      complete({
        id: '11111111-1111-4111-8111-111111111111',
        __recordRevision: 'created-revision',
        role: 'User',
        price: 100,
        finalPrice: 90,
      });
      expect(await pending).toBeNull();
      expect(host.level.state.entry.mode).toBe('create');
      expect(host.level.data.current!.role).toBe('User');
    });
  });
});

describe('Stage 3C.4a fail-closed ledger status publication', () => {
  it('publishes a fatal observer/dispatcher error even when pending status does not toggle', () => {
    withSyntheticEntry((context, host) => {
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const internal = entry as unknown as {
        targetCalculations: Map<string, number>;
        publishCalculationStatus(): void;
      };
      try {
        host.set('state.entry.saveReady', true);
        entry.registerExternalCalculationDispatcher(() => {}); // no acknowledgement: fail closed
        const revision = context.revision;
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        expect(context.revision > revision + 1).toBe(true); // failure status was published
        expect(host.level.state.entry.blocked).toBe(true);
        expect(host.level.state.entry.saveReady).toBe(false);
        expect(host.level.state.entry.error).toContain('External calculations were not registered');
        internal.targetCalculations.set('finalPrice', 9);
        internal.publishCalculationStatus();
        expect(host.level.state.entry.calcsPending).toBe(true);
        expect(host.level.state.entry.error).toContain('External calculations were not registered');
        internal.targetCalculations.clear();
        internal.publishCalculationStatus();
        expect(host.level.state.entry.calcsPending).toBe(false);
        expect(host.level.state.entry.error).toContain('External calculations were not registered');
      } finally {
        entry.dispose();
      }
    });
  });
});

describe('Stage 3C.4a deferred presentation during draft loading', () => {
  it('applies a changed external read-only policy after a delayed draft arrives', async () => {
    await withSyntheticEntry(async (context, host) => {
      context.set('ctx.ui.level.control.host', 'popup');
      const ui = (
        allSysBOUIMetadata as unknown as Record<
          string,
          {
            record: {
              fieldOverrides: Record<
                string,
                {
                  editable: { expression: string };
                  readOnlyValue?: null;
                }
              >;
            };
          }
        >
      )[ENTITY]!;
      ui.record.fieldOverrides.role.editable.expression = '$runtime.marketingRules.discount < 0.15';
      ui.record.fieldOverrides.role.readOnlyValue = null;
      let finishDraft: (record: Record<string, unknown>) => void = () => {};
      const port = {
        request({ kind }: { kind: string }): Promise<unknown> {
          if (kind === 'sysbo.entry-draft')
            return new Promise((resolve) => {
              finishDraft = resolve;
            });
          return Promise.resolve({});
        },
      } as UiSurfaceResourcePort;
      const entry = new UiEntryContentRuntime(host, ENTITY, 'new', port, context);
      try {
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        finishDraft({
          role: 'User',
          price: 100,
          finalPrice: 90,
          __surfaceCapabilities: { create: true },
          __preparedDraftProjection: true,
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.state.entry.loading).toBe(false);
        expect(host.level.state.fields.role!.editable).toBe(false);
        expect(host.level.data.current!.role).toBe('User'); // no preexisting editable→locked transition
      } finally {
        entry.dispose();
      }
    });
  });
});

describe('Strict mandatory calculation failure handling without retry groups', () => {
  it('keeps a strict multi-target projection atomic when a target fails and blocks Save', async () => {
    await withSyntheticEntry(async (context, host) => {
      const bo = allManatOSObjectMetadata[
        ENTITY as keyof typeof allManatOSObjectMetadata
      ] as unknown as {
        fieldDefinition: Record<string, unknown>;
      };
      bo.fieldDefinition.aGood = {
        key: 'aGood',
        type: 'number',
        calculation: { expression: 'price * 2', persisted: true },
      };
      bo.fieldDefinition.bBroken = {
        key: 'bBroken',
        type: 'number',
        calculation: { expression: '1 / (price - 100)', persisted: true },
      };
      bo.fieldDefinition.cDependent = {
        key: 'cDependent',
        type: 'number',
        calculation: { expression: 'bBroken * 2', persisted: true },
      };
      const initial = { ...host.level.data.current!, aGood: 0, bBroken: 0, cDependent: 0 };
      host.set('data.original', initial);
      host.set('data.current', initial);
      host.set(
        'state.fields',
        deriveEntryFieldState(
          ENTITY,
          initial,
          initial,
          'edit',
          host.level.state.entry.permissions,
          undefined,
          context,
          'main',
        ).fields,
      );
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const scheduler = runtime as unknown as {
        calculateFields(
          snapshot: Readonly<Record<string, unknown>>,
          changed: readonly string[],
          edited: readonly string[],
          selected: readonly string[],
        ): Promise<void>;
        failedCalculations: Map<string, string>;
      };
      try {
        await scheduler.calculateFields(initial, [], [], ['aGood', 'bBroken', 'cDependent']);
        expect(host.level.data.current!.aGood).toBe(0);
        expect(host.level.data.current!.bBroken).toBe(0);
        expect(host.level.data.current!.cDependent).toBe(0);
        expect([...scheduler.failedCalculations.keys()]).toEqual([
          'aGood',
          'bBroken',
          'cDependent',
        ]);
        expect(host.level.state.entry.calcsPending).toBe(false);
        expect(host.level.state.entry.blocked).toBe(true);
        expect(host.level.state.entry.saveReady).toBe(false);
        await runtime.setField('price', 101);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.data.current!.aGood).toBe(202);
        expect(host.level.data.current!.bBroken).toBe(1);
        expect(host.level.data.current!.cDependent).toBe(2);
        expect(scheduler.failedCalculations.size).toBe(0);
      } finally {
        runtime.dispose();
      }
    });
  });

  it('materializes dependent selected Fields once in dependency order without retry passes', async () => {
    await withSyntheticEntry(async (context, host) => {
      const bo = allManatOSObjectMetadata[
        ENTITY as keyof typeof allManatOSObjectMetadata
      ] as unknown as {
        fieldDefinition: Record<string, unknown>;
      };
      bo.fieldDefinition.aGood = {
        key: 'aGood',
        type: 'number',
        calculation: { expression: 'price * 2', persisted: true },
      };
      bo.fieldDefinition.bDerived = {
        key: 'bDerived',
        type: 'number',
        calculation: { expression: 'aGood + 1', persisted: true },
      };
      bo.fieldDefinition.cDerived = {
        key: 'cDerived',
        type: 'number',
        calculation: { expression: 'bDerived + 1', persisted: true },
      };
      const initial = { ...host.level.data.current!, aGood: 0, bDerived: 0, cDerived: 0 };
      host.set('data.original', initial);
      host.set('data.current', initial);
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const scheduler = runtime as unknown as {
        calculateFields(
          snapshot: Readonly<Record<string, unknown>>,
          changed: readonly string[],
          edited: readonly string[],
          selected: readonly string[],
        ): Promise<void>;
        failedCalculations: Map<string, string>;
      };
      try {
        await scheduler.calculateFields(initial, [], [], ['aGood', 'bDerived', 'cDerived']);
        expect(host.level.data.current!.aGood).toBe(200);
        expect(host.level.data.current!.bDerived).toBe(201);
        expect(host.level.data.current!.cDerived).toBe(202);
        expect(scheduler.failedCalculations.size).toBe(0);
      } finally {
        runtime.dispose();
      }
    });
  });

  it('leaves optional projection failures best-effort and never treats them as mandatory', async () => {
    await withSyntheticEntry(async (context, host) => {
      const bo = allManatOSObjectMetadata[
        ENTITY as keyof typeof allManatOSObjectMetadata
      ] as unknown as {
        fieldDefinition: Record<string, unknown>;
      };
      bo.fieldDefinition.aOptional = {
        key: 'aOptional',
        type: 'number',
        calculation: { expression: '1 / (price - 100)', persisted: false },
      };
      const initial = { ...host.level.data.current!, aOptional: 1 };
      host.set('data.original', initial);
      host.set('data.current', initial);
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const scheduler = runtime as unknown as {
        calculateFields(
          snapshot: Readonly<Record<string, unknown>>,
          changed: readonly string[],
          edited: readonly string[],
          selected: readonly string[],
        ): Promise<void>;
        failedCalculations: Map<string, string>;
      };
      try {
        await scheduler.calculateFields(initial, [], [], ['aOptional']);
        expect(host.level.data.current!.aOptional).toBe(1);
        expect(scheduler.failedCalculations.size).toBe(0);
        expect(host.level.state.entry.calcsPending).toBe(false);
      } finally {
        runtime.dispose();
      }
    });
  });
});

describe('Fail-closed empty mandatory errors without grouping', () => {
  it('preserves a blank-message mandatory failure without publishing partial updates', async () => {
    await withSyntheticEntry(async (context, host) => {
      const bo = allManatOSObjectMetadata[
        ENTITY as keyof typeof allManatOSObjectMetadata
      ] as unknown as {
        fieldDefinition: Record<string, unknown>;
      };
      bo.fieldDefinition.aGood = {
        key: 'aGood',
        type: 'number',
        calculation: { expression: 'price * 2', persisted: true },
      };
      bo.fieldDefinition.bEmpty = {
        key: 'bEmpty',
        type: 'number',
        calculation: { expression: '$runtime.marketingRules.discount * price', persisted: true },
      };
      const rules = (
        context.root() as unknown as {
          runtime: { marketingRules: { discount: number } };
        }
      ).runtime.marketingRules;
      Object.defineProperty(rules, 'discount', {
        configurable: true,
        get: () => {
          throw new Error('');
        },
      });
      const initial = { ...host.level.data.current!, aGood: 0, bEmpty: 0 };
      host.set('data.original', initial);
      host.set('data.current', initial);
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const scheduler = runtime as unknown as {
        calculateFields(
          snapshot: Readonly<Record<string, unknown>>,
          changed: readonly string[],
          edited: readonly string[],
          selected: readonly string[],
        ): Promise<void>;
        failedCalculations: Map<string, string>;
      };
      try {
        await scheduler.calculateFields(initial, [], [], ['aGood', 'bEmpty']);
        expect(host.level.data.current!.aGood).toBe(0);
        expect(host.level.data.current!.bEmpty).toBe(0);
        expect(scheduler.failedCalculations.has('bEmpty')).toBe(true);
        expect(scheduler.failedCalculations.get('bEmpty')).toBe(
          'Unable to recalculate Entry fields.',
        );
        expect(host.level.state.entry.blocked).toBe(true);
        expect(host.level.state.entry.saveReady).toBe(false);
        expect(host.level.state.entry.error).toBe('Unable to recalculate Entry fields.');
      } finally {
        runtime.dispose();
      }
    });
  });
});

describe('Strict projection failures under concurrent work', () => {
  it('publishes mandatory failure without waiting for a separate pending target', async () => {
    await withSyntheticEntry(async (context, host) => {
      const bo = allManatOSObjectMetadata[
        ENTITY as keyof typeof allManatOSObjectMetadata
      ] as unknown as {
        fieldDefinition: Record<
          string,
          { key?: string; type?: string; calculation?: { expression: string; persisted: boolean } }
        >;
      };
      bo.fieldDefinition.finalPrice!.calculation!.expression =
        "TraverseEntity(price, 'example', 'parentId', 'id')";
      bo.fieldDefinition.aGood = {
        key: 'aGood',
        type: 'number',
        calculation: { expression: 'price * 2', persisted: true },
      };
      bo.fieldDefinition.bBroken = {
        key: 'bBroken',
        type: 'number',
        calculation: {
          expression: '1 / (price - 100)',
          persisted: true,
        },
      };
      const initial = { ...host.level.data.current!, aGood: 0, bBroken: 0 };
      host.set('data.original', initial);
      host.set('data.current', initial);
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      let settle: ((value: unknown) => void) | undefined;
      let callCount = 0;
      (runtime as unknown as { expressionDelegate: unknown }).expressionDelegate = {
        capabilities: ['entityResolver'],
        evaluateFunction: () =>
          callCount++ === 0
            ? new Promise((resolve) => {
                settle = resolve;
              })
            : Promise.resolve(123),
      };
      const scheduler = runtime as unknown as {
        calculateFields(
          snapshot: Readonly<Record<string, unknown>>,
          changed: readonly string[],
          edited: readonly string[],
          selected: readonly string[],
        ): Promise<void>;
        failedCalculations: Map<string, string>;
      };
      try {
        const pending = scheduler.calculateFields(initial, [], [], ['finalPrice']);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(settle !== undefined).toBe(true);
        await scheduler.calculateFields(initial, [], [], ['aGood', 'bBroken']);
        expect(host.level.data.current!.aGood).toBe(0);
        expect(host.level.state.entry.calcsPending).toBe(true);
        expect(host.level.state.entry.blocked).toBe(true);
        expect(host.level.state.entry.saveReady).toBe(false);
        expect(host.level.state.entry.error).toContain('Division by zero');
        settle!(123);
        await pending;
        expect(host.level.state.entry.calcsPending).toBe(false);
        expect(scheduler.failedCalculations.has('bBroken')).toBe(true);
        expect(host.level.state.entry.blocked).toBe(true);
      } finally {
        runtime.dispose();
      }
    });
  });

  it('does not clear unrelated mandatory failures when only one failed component recovers', async () => {
    await withSyntheticEntry(async (context, host) => {
      const bo = allManatOSObjectMetadata[
        ENTITY as keyof typeof allManatOSObjectMetadata
      ] as unknown as {
        fieldDefinition: Record<string, unknown>;
      };
      bo.fieldDefinition.bPriceBroken = {
        key: 'bPriceBroken',
        type: 'number',
        calculation: {
          expression: '1 / (price - 100)',
          persisted: true,
        },
      };
      bo.fieldDefinition.cRoleBroken = {
        key: 'cRoleBroken',
        type: 'number',
        calculation: {
          expression: "1 / (role == 'User' ? 0 : 1)",
          persisted: true,
        },
      };
      const initial = { ...host.level.data.current!, bPriceBroken: 0, cRoleBroken: 0 };
      host.set('data.original', initial);
      host.set('data.current', initial);
      host.set(
        'state.fields',
        deriveEntryFieldState(
          ENTITY,
          initial,
          initial,
          'edit',
          host.level.state.entry.permissions,
          undefined,
          context,
          'main',
        ).fields,
      );
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const scheduler = runtime as unknown as {
        calculateFields(
          snapshot: Readonly<Record<string, unknown>>,
          changed: readonly string[],
          edited: readonly string[],
          selected: readonly string[],
        ): Promise<void>;
        failedCalculations: Map<string, string>;
      };
      try {
        await scheduler.calculateFields(initial, [], [], ['bPriceBroken', 'cRoleBroken']);
        expect([...scheduler.failedCalculations.keys()]).toEqual(['bPriceBroken', 'cRoleBroken']);
        await runtime.setField('price', 101);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.data.current!.bPriceBroken).toBe(1);
        expect(scheduler.failedCalculations.has('bPriceBroken')).toBe(false);
        expect(scheduler.failedCalculations.has('cRoleBroken')).toBe(true);
        expect(host.level.state.entry.blocked).toBe(true);
        expect(host.level.state.entry.saveReady).toBe(false);
      } finally {
        runtime.dispose();
      }
    });
  });
});

describe('Strict calculation freshness across external CTX changes', () => {
  it('rejects a stale strict projection and permits a later relevant external refresh', async () => {
    await withSyntheticEntry(async (context, host) => {
      const bo = allManatOSObjectMetadata[
        ENTITY as keyof typeof allManatOSObjectMetadata
      ] as unknown as {
        fieldDefinition: Record<string, unknown>;
      };
      bo.fieldDefinition.aExternal = {
        key: 'aExternal',
        type: 'number',
        calculation: {
          expression: 'price * (1 - $runtime.marketingRules.discount)',
          persisted: true,
        },
      };
      bo.fieldDefinition.bBroken = {
        key: 'bBroken',
        type: 'number',
        calculation: { expression: '1 / (price - 100)', persisted: true },
      };
      const initial = { ...host.level.data.current!, aExternal: 90, bBroken: 0 };
      host.set('data.original', initial);
      host.set('data.current', initial);
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const scheduler = runtime as unknown as {
        calculateFields(
          snapshot: Readonly<Record<string, unknown>>,
          changed: readonly string[],
          edited: readonly string[],
          selected: readonly string[],
        ): Promise<void>;
        failedCalculations: Map<string, string>;
      };
      try {
        const pending = scheduler.calculateFields(initial, [], [], ['aExternal', 'bBroken']);
        context.set('ctx.runtime.marketingRules.discount', 0.3);
        await pending;
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.data.current!.aExternal).toBe(70);
        expect(host.level.data.current!.bBroken).toBe(0);
        expect(scheduler.failedCalculations.has('bBroken')).toBe(true);
        expect(scheduler.failedCalculations.has('aExternal')).toBe(false);
        expect(host.level.state.entry.calcsPending).toBe(false);
      } finally {
        runtime.dispose();
      }
    });
  });
});

// Synthetic peer-to-peer calculation feedback is not a supported ManatOS
// metadata contract. The former lifetime-64 guard and its tests were removed.

describe('Stage 3C.5 initial activation and long-lived external changes', () => {
  const draft = () => ({
    role: 'User',
    price: 100,
    finalPrice: 90,
    __surfaceCapabilities: { create: true },
    __preparedDraftProjection: true,
  });
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

  it('activates only after a valid initial draft, refreshes server-prepared external values and updates later mutations', async () => {
    await withSyntheticEntry(async (context, host) => {
      context.set('ctx.ui.level.control.host', 'popup');
      context.set('ctx.runtime.marketingRules.discount', 0.2);
      const port = {
        request({ kind }: { kind: string }): Promise<unknown> {
          if (kind === 'sysbo.entry-draft') return Promise.resolve(draft());
          return Promise.resolve({});
        },
      } as UiSurfaceResourcePort;
      const entry = new UiEntryContentRuntime(host, ENTITY, 'new', port, context);
      try {
        expect(host.level.state.entry.loading).toBe(true);
        expect(
          (entry as unknown as { externalCalculationDispatcher: unknown })
            .externalCalculationDispatcher,
        ).toBeNull();
        await tick();
        expect(host.level.state.entry.loading).toBe(false);
        expect(host.level.data.current!.finalPrice).toBe(80);
        expect(host.level.data.original!.finalPrice).toBe(80);
        expect(
          (entry as unknown as { externalCalculationDispatcher: unknown })
            .externalCalculationDispatcher === null,
        ).toBe(false);
        context.set('ctx.runtime.marketingRules.discount', 0.3);
        await tick();
        expect(host.level.data.current!.finalPrice).toBe(70);
        expect(host.level.state.entry.calcsPending).toBe(false);
        expect(host.level.state.entry.error).toBeNull();
      } finally {
        entry.dispose();
      }
    });
  });

  it('allows 70 legitimate external settings changes without lifetime counters', async () => {
    await withSyntheticEntry(async (context, host) => {
      const port = {
        request({ kind }: { kind: string }): Promise<unknown> {
          if (kind === 'sysbo.entry')
            return Promise.resolve({ id: 'u1', role: 'User', price: 100, finalPrice: 90 });
          return Promise.resolve({});
        },
      } as UiSurfaceResourcePort;
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', port, context);
      try {
        await tick();
        expect(host.level.state.entry.loading).toBe(false);
        for (let i = 0; i < 70; i++) {
          const discount = (i + 1) / 1000;
          context.set('ctx.runtime.marketingRules.discount', discount);
          await tick();
          expect(host.level.data.current!.finalPrice).toBe(100 * (1 - discount));
          expect(host.level.state.entry.error).toBeNull();
        }
        expect(host.level.state.entry.calcsPending).toBe(false);
      } finally {
        entry.dispose();
      }
    });
  });

  it('reprojects a draft if its external CTX inputs changed during an asynchronous initial calculation', async () => {
    await withSyntheticEntry(async (context, host) => {
      const bo = (
        allManatOSObjectMetadata as unknown as Record<
          string,
          {
            fieldDefinition: Record<string, { calculation?: { expression: string } }>;
          }
        >
      )[ENTITY]!;
      bo.fieldDefinition.finalPrice!.calculation!.expression =
        "TraverseEntity(price, 'x', 'parent', 'id') + $runtime.marketingRules.discount";
      context.set('ctx.ui.level.control.host', 'popup');
      let release: ((value: { value: number }) => void) | null = null;
      let evaluationCount = 0;
      const port = {
        request({ kind }: { kind: string }): Promise<unknown> {
          if (kind === 'sysbo.entry-draft') return Promise.resolve(draft());
          if (kind === 'sysbo.expression-function') {
            evaluationCount++;
            if (evaluationCount === 1)
              return new Promise((resolve) => {
                release = resolve;
              });
            return Promise.resolve({ value: 100 });
          }
          return Promise.resolve({});
        },
      } as UiSurfaceResourcePort;
      const entry = new UiEntryContentRuntime(host, ENTITY, 'new', port, context);
      try {
        await tick();
        expect(host.level.state.entry.loading).toBe(true);
        expect(release === null).toBe(false);
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        (release as ((value: { value: number }) => void) | null)?.({ value: 100 });
        await tick();
        await tick();
        expect(host.level.state.entry.loading).toBe(false);
        // The initial projection may be superseded by a relevant CTX event.
        // Its follow-up uses the existing scheduler; the persisted source draft
        // remains the initially loaded (pre-reevaluation) baseline.
        expect(host.level.data.current!.finalPrice).toBe(100.2);
        expect(evaluationCount > 1).toBe(true);
        expect(host.level.state.entry.error).toBeNull();
      } finally {
        entry.dispose();
      }
    });
  });

  it('keeps a failed initial external calculation blocked and never activates its dispatcher', async () => {
    await withSyntheticEntry(async (context, host) => {
      const bo = (
        allManatOSObjectMetadata as unknown as Record<
          string,
          {
            fieldDefinition: Record<string, { calculation?: { expression: string } }>;
          }
        >
      )[ENTITY]!;
      bo.fieldDefinition.finalPrice!.calculation!.expression =
        "TraverseEntity(price, 'x', 'parent', 'id') + $runtime.marketingRules.discount";
      context.set('ctx.ui.level.control.host', 'popup');
      const port = {
        request({ kind }: { kind: string }): Promise<unknown> {
          if (kind === 'sysbo.entry-draft') return Promise.resolve(draft());
          if (kind === 'sysbo.expression-function')
            return Promise.reject(new Error('Remote calculation unavailable'));
          return Promise.resolve({});
        },
      } as UiSurfaceResourcePort;
      const entry = new UiEntryContentRuntime(host, ENTITY, 'new', port, context);
      try {
        await tick();
        await tick();
        expect(host.level.state.entry.loading).toBe(false);
        expect(host.level.state.entry.blocked).toBe(true);
        expect(host.level.state.entry.saveReady).toBe(false);
        expect(host.level.data.current).toBeNull();
        expect(
          (entry as unknown as { externalCalculationDispatcher: unknown })
            .externalCalculationDispatcher,
        ).toBeNull();
        expect(Boolean(host.level.state.entry.error)).toBe(true);
      } finally {
        entry.dispose();
      }
    });
  });

  it('retains its mounted draft when session expiry interrupts the initial request', async () => {
    await withSyntheticEntry(async (context, host) => {
      context.set('ctx.ui.level.control.host', 'popup');
      const previous = host.level.data.current;
      const port = {
        request({ kind }: { kind: string }): Promise<unknown> {
          if (kind === 'sysbo.entry-draft')
            return Promise.reject(
              new UiSurfaceResourceFailure(
                401,
                'Session expired',
                'SESSION_EXPIRED',
                'rejected-before-dispatch',
              ),
            );
          return Promise.resolve({});
        },
      } as UiSurfaceResourcePort;
      const entry = new UiEntryContentRuntime(host, ENTITY, 'new', port, context);
      try {
        await tick();
        expect(host.level.state.entry.loading).toBe(false);
        expect(host.level.state.entry.blocked).toBe(true);
        expect(host.level.data.current).toBe(previous);
      } finally {
        entry.dispose();
      }
    });
  });

  it('retains a nested external mutation emitted by an earlier CTX subscriber during initial publication', async () => {
    await withSyntheticEntry(async (context, host) => {
      context.set('ctx.ui.level.control.host', 'popup');
      let triggered = false;
      const unsubscribe = context.subscribe(
        (mutation) => {
          if (
            triggered ||
            !mutation.paths.some(
              (path) => path === 'ctx.ui.level.state' || path === 'ctx.ui.level.data',
            ) ||
            host.level.state.entry.loading
          )
            return;
          triggered = true;
          context.set('ctx.runtime.marketingRules.discount', 0.25);
        },
        { async: false },
      );
      const port = {
        request({ kind }: { kind: string }): Promise<unknown> {
          if (kind === 'sysbo.entry-draft') return Promise.resolve(draft());
          return Promise.resolve({});
        },
      } as UiSurfaceResourcePort;
      const entry = new UiEntryContentRuntime(host, ENTITY, 'new', port, context);
      try {
        await tick();
        await tick();
        expect(triggered).toBe(true);
        expect(host.level.data.current!.finalPrice).toBe(75);
        expect(host.level.state.entry.error).toBeNull();
        expect(host.level.state.entry.calcsPending).toBe(false);
      } finally {
        entry.dispose();
        unsubscribe();
      }
    });
  });
});

describe('Stage 3C.4 integrated Save status correctness', () => {
  it('blocks visible Save on empty-message dispatcher or ledger failure', () => {
    withSyntheticEntry((context, host) => {
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const internals = entry as unknown as {
        externalCalculationInvalidations: {
          fail(error: unknown, revision: number): void;
          snapshot(): { failure: string | null };
        };
        publishExternalCalculationFailure(): void;
        publishEdited(
          original: Readonly<Record<string, unknown>>,
          current: Readonly<Record<string, unknown>>,
        ): void;
      };
      try {
        host.set('state.entry.saveReady', true);
        entry.registerExternalCalculationDispatcher(() => {
          throw new Error('');
        });
        context.set('ctx.runtime.marketingRules.discount', 0.2);
        expect(internals.externalCalculationInvalidations.snapshot().failure).toBe(
          'Unable to invalidate external Entry calculations.',
        );
        expect(host.level.state.entry.saveReady).toBe(false);
        expect(host.level.state.entry.blocked).toBe(true);
        expect(host.level.state.entry.error).toContain(
          'Unable to invalidate external Entry calculations.',
        );
        // A normal Entry status publication must not clear this fatal ledger failure.
        internals.publishEdited(host.level.data.original!, host.level.data.current!);
        expect(host.level.state.entry.saveReady).toBe(false);
        expect(host.level.state.entry.blocked).toBe(true);
        expect(host.level.state.entry.error).toContain(
          'Unable to invalidate external Entry calculations.',
        );
        // An observer failure follows the same presence-based contract.
        internals.externalCalculationInvalidations.fail(new Error(''), context.revision);
        internals.publishExternalCalculationFailure();
        expect(host.level.state.entry.saveReady).toBe(false);
      } finally {
        entry.dispose();
      }
    });
  });

  it('re-evaluates Save and failure state at successful view completion, never cached readiness', () => {
    withSyntheticEntry((context, host) => {
      host.set('control.host', 'popup');
      const original = host.level.data.original!;
      const current = { ...host.level.data.current!, price: 125 };
      host.set('data.current', current);
      host.set('state.entry', {
        ...host.level.state.entry,
        mode: 'create',
        permissions: { create: true },
        switching: true,
        dirty: true,
        valid: true,
        blocked: false,
        saveReady: false,
        error: null,
      });
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const internals = entry as unknown as {
        failedCalculations: Map<string, string>;
        targetCalculations: Map<string, number>;
        externalCalculationInvalidations: { fail(error: unknown, revision: number): void };
        viewTransition: Record<string, unknown> | null;
        activatingUIView: boolean;
        finishUIViewTransition(pending: Record<string, unknown>, error?: Error): void;
      };
      let rejected = false;
      const finish = (): void => {
        const pending = {
          generation: 1,
          requestVersion: 0,
          target: 'main',
          previousState: host.level.state,
          previousData: host.level.data,
          previousDefinitions: new Map<string, string>(),
          nextDefinitions: new Map<string, string>(),
          previousView: 'main',
          previousTab: 'general',
          currentRecord: current,
          nextTabs: [],
          resolve: () => {},
          reject: () => {
            rejected = true;
          },
          phase: 'activating',
          published: true,
          rendererReady: true,
          renderError: null,
          initialError: null,
          timer: setTimeout(() => {}, 10_000),
        };
        internals.viewTransition = pending;
        internals.activatingUIView = true;
        internals.finishUIViewTransition(pending);
      };
      const publications: string[][] = [];
      const unsubscribe = context.subscribe((mutation) => publications.push([...mutation.paths]));
      try {
        internals.failedCalculations.set('finalPrice', 'Mandatory calculation failed.');
        finish();
        expect(host.level.state.entry.saveReady).toBe(false);
        expect(host.level.state.entry.blocked).toBe(true);
        expect(host.level.state.entry.error).toBe('Mandatory calculation failed.');
        expect(rejected).toBe(false);
        internals.failedCalculations.clear();
        host.set('state.entry', {
          ...host.level.state.entry,
          error: null,
          blocked: false,
          switching: true,
        });
        internals.targetCalculations.set('finalPrice', 17);
        finish();
        expect(host.level.state.entry.saveReady).toBe(false);
        expect(host.level.state.entry.calcsPending).toBe(true);
        internals.targetCalculations.clear();
        host.set('state.entry', {
          ...host.level.state.entry,
          error: null,
          blocked: false,
          switching: true,
        });
        finish();
        expect(host.level.data.original).toBe(original);
        expect(host.level.data.current).toBe(current);
        expect(host.level.state.entry.saveReady).toBe(true);
        expect(host.level.state.entry.blocked).toBe(false);
        entry.registerExternalCalculationDispatcher(() => {});
        internals.externalCalculationInvalidations.fail(new Error(''), context.revision);
        host.set('state.entry', {
          ...host.level.state.entry,
          error: null,
          blocked: false,
          switching: true,
        });
        finish();
        expect(host.level.state.entry.saveReady).toBe(false);
        expect(host.level.state.entry.blocked).toBe(true);
        expect(host.level.state.entry.error).toContain(
          'Unable to invalidate external Entry calculations.',
        );
        expect(
          publications.some((paths) => paths.some((path) => path.startsWith('ctx.ui.level.data'))),
        ).toBe(false);
      } finally {
        unsubscribe();
        entry.dispose();
      }
    });
  });
});

describe('Stage 3C.4 fail-closed view-readiness evaluation', () => {
  it('never treats failed final validation as a successful view switch or reloads an unrelated view', () => {
    withSyntheticEntry((_context, host) => {
      const runtime = new UiEntryContentRuntime(host, ENTITY, 'u1');
      const internals = runtime as unknown as {
        viewTransition: Record<string, unknown> | null;
        activatingUIView: boolean;
        finishUIViewTransition(pending: Record<string, unknown>): void;
        loadRelatedCollections: (...args: unknown[]) => Promise<void>;
      };
      let rejected = false;
      let reloads = 0;
      const pending = {
        generation: 1,
        requestVersion: 0,
        target: 'bad-view',
        previousState: host.level.state,
        previousData: host.level.data,
        previousDefinitions: new Map(),
        nextDefinitions: new Map(),
        previousView: 'main',
        previousTab: 'general',
        currentRecord: host.level.data.current!,
        nextTabs: [],
        resolve: () => {
          throw new Error('Failed validation cannot resolve.');
        },
        reject: () => {
          rejected = true;
        },
        phase: 'activating',
        published: true,
        rendererReady: true,
        renderError: null,
        initialError: null,
        timer: setTimeout(() => {}, 10_000),
      };
      try {
        internals.viewTransition = pending;
        internals.activatingUIView = true;
        internals.loadRelatedCollections = async () => {
          reloads += 1;
        };
        host.set('state.entry.uiViewKey', 'bad-view');
        internals.finishUIViewTransition(pending);
        expect(rejected).toBe(true);
        expect(reloads).toBe(0);
        expect(host.level.state.entry.recoveryFailed).toBe(true);
        expect(host.level.state.entry.blocked).toBe(true);
        expect(host.level.state.entry.saveReady).toBe(false);
      } finally {
        runtime.dispose();
      }
    });
  });
});

describe('Authoritative CTX event-driven Entry calculations', () => {
  const settle = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
  it('uses the original edited Field path, with no calculation selection in setField', async () => {
    await withSyntheticEntry(async (context, host) => {
      context.set('ctx.ui.level.state.fields.price', { editable: true });
      const origin = context.canonicalPath('ctx.ui.level.data.current.price');
      const seen: string[] = [];
      const unsubscribe = context.subscribe((event) => {
        if (
          event.paths.includes('ctx.ui.level.data.current.price') ||
          event.paths.includes('ctx.ui.level.data.current.finalPrice')
        )
          seen.push(event.originPath ?? 'none');
      });
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      try {
        await entry.setField('price', 120);
        expect(host.level.data.current!.price).toBe(120);
        expect(host.level.state.entry.saveReady).toBe(false);
        await settle();
        expect(host.level.data.current!.finalPrice).toBe(108);
        expect(host.level.state.entry.calcsPending).toBe(false);
        expect(seen.length >= 2).toBe(true);
        expect(seen.every((item) => item === origin)).toBe(true);
      } finally {
        entry.dispose();
        unsubscribe();
      }
    });
  });

  it('responds to a direct CTX Field assignment without invoking setField', async () => {
    await withSyntheticEntry(async (context, host) => {
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      try {
        context.set('ctx.ui.level.data.current.price', 140);
        expect(host.level.data.current!.price).toBe(140);
        await settle();
        expect(host.level.data.current!.finalPrice).toBe(126);
        expect(host.level.state.entry.calcsPending).toBe(false);
      } finally {
        entry.dispose();
      }
    });
  });

  it('does not run calculations for a parent publication whose Field values did not change', async () => {
    await withSyntheticEntry(async (context, host) => {
      const entry = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      try {
        const before = host.level.data.current!;
        host.set('data.current', { ...before });
        expect(host.level.state.entry.calcsPending).toBe(false);
        await settle();
        expect(host.level.data.current!.finalPrice).toBe(90);
      } finally {
        entry.dispose();
      }
    });
  });
});

describe('CTX propagation across two actually mounted Entry runtimes', () => {
  it('uses the same origin for the initiating Entry and a second dependent Entry', async () => {
    await withSyntheticEntry(async (context, host) => {
      // Both runtimes share ONE real CTX tree. The second Entry explicitly
      // depends on the first Entry's absolute CTX variable.
      const registry = allManatOSObjectMetadata as unknown as Record<
        string,
        {
          fieldDefinition: Record<
            string,
            { calculation?: { expression: string; persisted: boolean } }
          >;
        }
      >;
      registry[ENTITY]!.fieldDefinition.finalPrice!.calculation = {
        expression: '$ui.level.data.current.price * 2',
        persisted: true,
      };
      const secondary = structuredClone(host.level) as UiEntryLevel;
      context.add('ctx.ui', 'secondary', {
        ...secondary,
        control: { ...secondary.control, instanceId: 'secondary-entry' },
      });
      const otherHost = {
        get level(): UiEntryLevel {
          return context.get('ctx.ui.secondary') as UiEntryLevel;
        },
        get levelPath(): string {
          return 'ctx.ui.secondary';
        },
        publish(state: UiEntryLevel['state'], data: UiEntryLevel['data']): void {
          context.setMembers('ctx.ui.secondary', { state, data });
        },
        set(path: string, value: unknown): void {
          context.set(`ctx.ui.secondary.${path}`, value);
        },
        subscribe(): () => void {
          return () => {};
        },
      } as UiSurfaceContentContext<UiEntryLevel>;
      const origin = context.canonicalPath('ctx.ui.level.data.current.price');
      const outputOrigins: string[] = [];
      const unsubscribe = context.subscribe((event) => {
        if (
          event.paths.includes('ctx.ui.level.data.current.finalPrice') ||
          event.paths.includes('ctx.ui.secondary.data.current.finalPrice')
        ) {
          outputOrigins.push(event.originPath ?? '');
        }
      });
      const first = new UiEntryContentRuntime(host, ENTITY, 'u1', undefined, context);
      const second = new UiEntryContentRuntime(otherHost, ENTITY, 'u2', undefined, context);
      // Production loads activate the existing CTX subscriber bridge only
      // after the initial baseline settles; this synthetic mounted pair does
      // not issue a resource request, so activate the same bridge explicitly.
      first.registerExternalCalculationDispatcher();
      second.registerExternalCalculationDispatcher();
      try {
        context.set(origin, 120);
        await new Promise<void>((resolve) => setImmediate(resolve));
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.data.current!.finalPrice).toBe(240);
        expect(otherHost.level.data.current!.finalPrice).toBe(240);
        expect(outputOrigins.length >= 2).toBe(true);
        expect(outputOrigins.every((path) => path === origin)).toBe(true);
        expect(host.level.state.entry.calcsPending).toBe(false);
        expect(otherHost.level.state.entry.calcsPending).toBe(false);
      } finally {
        first.dispose();
        second.dispose();
        unsubscribe();
      }
    });
  });
});

describe('CTX event Save admission across asynchronous Entry calculations', () => {
  it('blocks Create immediately on changed Field CTX event and restores readiness after calculation', async () => {
    await withSyntheticEntry(async (context, host) => {
      context.set('ctx.ui.level.control.host', 'popup');
      let creates = 0;
      const port = {
        request({ kind }: { kind: string }): Promise<unknown> {
          if (kind === 'sysbo.entry-draft')
            return Promise.resolve({
              role: 'User',
              price: 100,
              finalPrice: 90,
              __surfaceCapabilities: { create: true },
              __preparedDraftProjection: true,
            });
          if (kind === 'sysbo.entry-save') {
            creates++;
            return Promise.resolve({ id: 'x' });
          }
          return Promise.resolve({});
        },
      } as UiSurfaceResourcePort;
      const entry = new UiEntryContentRuntime(host, ENTITY, 'new', port, context);
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.state.entry.loading).toBe(false);
        // The Field adapter only makes a CTX publication. Its synchronous
        // subscriber must admit pending targets BEFORE any user Save action.
        void entry.setField('price', 120);
        expect(host.level.data.current!.price).toBe(120);
        expect(host.level.state.entry.calcsPending).toBe(true);
        expect(host.level.state.entry.saveReady).toBe(false);
        expect(await entry.create()).toBeNull();
        expect(creates).toBe(0);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(host.level.data.current!.finalPrice).toBe(108);
        expect(host.level.state.entry.calcsPending).toBe(false);
        expect(host.level.state.entry.saveReady).toBe(true);
      } finally {
        entry.dispose();
      }
    });
  });
});
