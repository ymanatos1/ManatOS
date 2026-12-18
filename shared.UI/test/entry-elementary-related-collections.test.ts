import { describe, expect, it } from 'vitest';
import { verificationTimeouts } from '../../shared/test/support/verification-timeouts.mjs';
import { ContextTreeRuntime, type ManatOSRuntimeRootContext } from '@manatos/shared';
// Old CTX Entry behavior is an historical oracle, not a modern package-root export.
import { UiEntryPageRuntime } from '../src/legacy-oracle.js';
import {
  uiEntryTabs,
  uiEntryRelatedCollection,
  uiEntryRelatedCollectionsInspectPath,
  uiEntryRelatedViews,
  uiEntryRelatedListProjection,
  uiEntryRelatedLocalPage,
  createUiFieldBehavior,
  uiEntryRelatedCell,
  uiEntryFieldPresentation,
  uiEntryReadOnlyRepresentation,
  type UiSurfaceResourceRequest,
} from '../src/index.js';

describe('Entry System Details and related-collection migration', () => {
  const principalId = '11111111-1111-4111-8111-111111111111';
  const relationshipId = '22222222-2222-4222-8222-222222222222';
  const emailId = '33333333-3333-4333-8333-333333333333';

  it('selects the physical CTX2 related-collection value node at every Entry depth', () => {
    expect(uiEntryRelatedCollectionsInspectPath('ctx.ui.level')).toBe(
      'ctx.ui.level.data.relatedCollections',
    );
    expect(uiEntryRelatedCollectionsInspectPath('ctx.ui.level.level')).toBe(
      'ctx.ui.level.level.data.relatedCollections',
    );
  });

  it('projects ordered elementary summary Fields and preserves the three planned contact component slots', () => {
    const tabs = uiEntryTabs('sys-principals', 'EN', {
      mode: 'edit',
      permissions: { update: true },
    });
    const system = tabs.find((tab) => tab.id === 'system');
    expect(system?.layoutMode).toBe('summary');
    expect(system?.layout.map((item) => item.kind)).toEqual(Array(6).fill('field'));
    expect(system?.layout).toEqual(
      ['id', 'platformId', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'].map((field) =>
        expect.objectContaining({ kind: 'field', field, representation: 'summary' }),
      ),
    );
    // Principal contact editors are not yet implemented in the modern host.
    // Preserve their declared source keys, ordering and geometry as inert slots.
    expect(tabs.find((tab) => tab.id === 'contact')?.layout).toMatchObject([
      {
        kind: 'component',
        component: { key: 'collection-editor', options: { sourceKey: 'emailAddresses' } },
        span: 6,
      },
      {
        kind: 'component',
        component: { key: 'collection-editor', options: { sourceKey: 'telephoneNumbers' } },
        span: 6,
      },
      {
        kind: 'component',
        component: { key: 'collection-editor', options: { sourceKey: 'addresses' } },
        span: 12,
      },
    ]);
    expect(
      uiEntryTabs('sys-applications')
        .find((tab) => tab.id === 'licenses')
        ?.layout.some((item) => item.kind === 'collection'),
    ).toBe(true);
  });

  it('does not create empty Summary components in collection-only summary tabs', () => {
    for (const entityKey of ['sys-applications', 'sys-principals']) {
      for (const language of ['EN', 'EL'] as const) {
        const tab = uiEntryTabs(entityKey, language).find((item) => item.id === 'licenses');
        expect(tab?.layoutMode).toBe('summary');
        expect(tab?.layout).toEqual([
          expect.objectContaining({ kind: 'collection', reference: 'licenses' }),
        ]);
      }
    }
    for (const entityKey of ['sys-users', 'sys-applications', 'sys-principals']) {
      const system = uiEntryTabs(entityKey).find((tab) => tab.id === 'system');
      expect(system?.layoutMode).toBe('summary');
      expect(system?.layout).toContainEqual(
        expect.objectContaining({ kind: 'field', field: 'id', representation: 'summary' }),
      );
    }
  });

  it('formats persisted timestamps in local time and not as editable datetime inputs', () => {
    const dateField = uiEntryFieldPresentation(
      'sys-principals',
      'createdAt',
      '2026-08-30T12:10:00.000Z',
      'EN',
    );
    expect(dateField).not.toBeNull();
    const value = uiEntryReadOnlyRepresentation(dateField!, 'summary', {
      createdAt: '2026-08-30T12:10:00.000Z',
      createdBy: 'Admin',
    });
    expect(value.text).toContain(
      new Intl.DateTimeFormat('en-US', { dateStyle: 'short', timeStyle: 'short' }).format(
        new Date('2026-08-30T12:10:00.000Z'),
      ),
    );
  });

  it('uses inherited related-list views, typed columns, and canonical formatted values', () => {
    const licenses = uiEntryRelatedCollection('sys-applications', 'licenses');
    expect(licenses?.entityKey).toBe('sys-licenses');
    const views = uiEntryRelatedViews(licenses!, 'EN');
    expect(
      views.find((view) => view.key === 'default')?.columns.map((column) => column.field),
    ).toContain('applicationId');
    expect(uiEntryRelatedCell(licenses!, { enabled: true }, 'enabled', 'EN')).toBe('Enabled');
    expect(views.find((view) => view.key === 'default')?.emptyText).toBe('No related licenses.');
    expect(
      uiEntryRelatedViews(uiEntryRelatedCollection('sys-principals', 'licenses')!, 'EN')[0]
        ?.emptyText,
    ).toBe('No related licenses.');
    expect(uiEntryRelatedCollection('sys-applications', 'unknown')).toBeNull();
  });

  it('projects designer-provided empty text from the selected related view', () => {
    const designed = {
      label: 'Connections',
      entityKey: 'designer-connections',
      relatedListView: 'default',
      emptyText: 'No connections.',
      relatedListViews: {
        default: {
          layout: 'table-list' as const,
          fields: { name: { label: 'Name' } },
        },
        detailed: {
          layout: 'table-list' as const,
          emptyText: 'No detailed connections.',
          fields: { name: { label: 'Name' } },
        },
      },
    };
    const views = uiEntryRelatedViews(designed, 'EN');
    expect(views.find((view) => view.key === 'default')?.emptyText).toBe('No connections.');
    expect(views.find((view) => view.key === 'detailed')?.emptyText).toBe(
      'No detailed connections.',
    );
  });

  it('uses canonical List field formatting and keeps related-view ownership in Entry CTX', async () => {
    const collection = uiEntryRelatedCollection('sys-applications', 'licenses');
    expect(collection).not.toBeNull();
    const defaultView = uiEntryRelatedViews(collection!, 'EN').find(
      (view) => view.key === 'default',
    );
    expect(defaultView).toBeDefined();
    const licenseId = '44444444-4444-4444-8444-444444444444';
    const projected = uiEntryRelatedListProjection(defaultView!, [
      { id: licenseId, name: 'Sample license', status: 'Active', enabled: true },
    ]);
    expect(projected.columns.map((column) => column.field)).toContain('enabled');
    const field = createUiFieldBehavior('sys-licenses', 'enabled');
    expect(field.formatHtml(projected.rows[0]?.['enabled'], 'EN', projected.rows[0])).toContain(
      'manatos-field-badge',
    );
    const tree = new ContextTreeRuntime({
      ui: {},
    }) as unknown as ContextTreeRuntime<ManatOSRuntimeRootContext>;
    const calls: UiSurfaceResourceRequest[] = [];
    const port = {
      request: async <T>(request: UiSurfaceResourceRequest): Promise<T> => {
        calls.push(request);
        if (request.kind === 'sysbo.entry')
          return {
            id: principalId,
            name: 'Example',
            __surfaceCapabilities: { read: true },
            relatedCollections: {
              licenses: {
                rows: [{ id: licenseId, name: 'Sample license', enabled: true }],
                references: {},
                total: 1,
                complete: true,
                error: null,
              },
            },
          } as T;
        if (request.kind === 'sysbo.references') return {} as T;
        throw new Error(`Unexpected request ${request.kind}`);
      },
    };
    const entry = new UiEntryPageRuntime(tree, 'sys-applications', principalId, port, {
      mode: 'view',
    });
    try {
      const deadline = Date.now() + verificationTimeouts.step;
      while (
        Date.now() < deadline &&
        entry.level.data.relatedCollections?.licenses?.rows.length !== 1
      )
        await new Promise((resolve) => setTimeout(resolve, 10));
      const before = JSON.stringify(entry.level.layout);
      expect(before).toContain('ListColumnsRow');
      expect(before).toContain('ListRow0');
      expect(before).toContain('ListCell6');
      expect(calls.filter((request) => request.kind === 'sysbo.related')).toHaveLength(0);
      entry.setRelatedView('licenses', 'compact');
      expect(entry.level.data.relatedCollections?.licenses?.viewKey).toBe('compact');
      const after = JSON.stringify(entry.level.layout);
      expect(after).toContain('ListCell2');
      expect(after).not.toContain('ListCell6');
      entry.setRelatedView('licenses', 'invalid-view');
      expect(entry.level.data.relatedCollections?.licenses?.viewKey).toBe('compact');
    } finally {
      entry.dispose();
    }
  });

  it('loads complete junction-backed contact rows through Rich GET and pages locally', async () => {
    const calls: UiSurfaceResourceRequest[] = [];
    const port = {
      request: async <T>(request: UiSurfaceResourceRequest): Promise<T> => {
        calls.push(request);
        if (request.kind === 'sysbo.entry')
          return {
            id: principalId,
            name: 'Principal',
            __surfaceCapabilities: { read: true, update: true },
            relatedCollections: {
              emailAddresses: {
                rows: [
                  { id: emailId, address: 'contact@example.com', __relationshipId: relationshipId },
                  {
                    id: '55555555-5555-4555-8555-555555555555',
                    address: 'second@example.com',
                    __relationshipId: '66666666-6666-4666-8666-666666666666',
                  },
                  {
                    id: '77777777-7777-4777-8777-777777777777',
                    address: 'third@example.com',
                    __relationshipId: '88888888-8888-4888-8888-888888888888',
                  },
                ],
                references: {
                  'sys-email-addresses': [
                    { id: emailId, address: 'contact@example.com' },
                    { id: '55555555-5555-4555-8555-555555555555', address: 'second@example.com' },
                    { id: '77777777-7777-4777-8777-777777777777', address: 'third@example.com' },
                  ],
                },
                total: 3,
                complete: true,
                error: null,
              },
              telephoneNumbers: {
                rows: [],
                references: {},
                total: 0,
                complete: true,
                error: null,
              },
              addresses: {
                rows: [],
                references: {},
                total: 0,
                complete: true,
                error: null,
              },
              licenses: {
                rows: [],
                references: {},
                total: 0,
                complete: true,
                error: null,
              },
            },
          } as T;
        if (request.kind === 'sysbo.references') return {} as T;
        throw new Error(`Unexpected request ${request.kind}`);
      },
    };
    const tree = new ContextTreeRuntime({
      ui: {},
    }) as unknown as ContextTreeRuntime<ManatOSRuntimeRootContext>;
    const entry = new UiEntryPageRuntime(tree, 'sys-principals', principalId, port, {
      mode: 'edit',
    });
    try {
      const deadline = Date.now() + verificationTimeouts.step;
      while (
        Date.now() < deadline &&
        entry.level.data.relatedCollections?.emailAddresses?.rows.length !== 3
      )
        await new Promise((resolve) => setTimeout(resolve, 10));
      expect(calls).toContainEqual({
        kind: 'sysbo.entry',
        entityKey: 'sys-principals',
        recordId: principalId,
        includeRelated: ['licenses', 'emailAddresses', 'telephoneNumbers', 'addresses'],
      });
      expect(calls.filter((call) => call.kind === 'sysbo.related')).toHaveLength(0);
      const related = entry.level.data.relatedCollections?.emailAddresses;
      expect(related?.rows).toHaveLength(3);
      expect(related?.rows[0]).toMatchObject({
        id: emailId,
        address: 'contact@example.com',
        __relationshipId: relationshipId,
      });
      expect(related?.references['sys-email-addresses']).toHaveLength(3);
      expect(related?.complete).toBe(true);
      entry.setRelatedPage('emailAddresses', 'size', '2');
      const afterSize = entry.level.data.relatedCollections?.emailAddresses;
      expect(afterSize?.page).toBe(1);
      expect(afterSize?.pageSize).toBe(2);
      const contact = uiEntryRelatedCollection('sys-principals', 'emailAddresses');
      const contactView = uiEntryRelatedViews(contact!, 'EN').find(
        (view) => view.key === (afterSize?.viewKey ?? contact?.relatedListView),
      );
      expect(contactView).toBeDefined();
      expect(uiEntryRelatedLocalPage(afterSize!.rows, contactView!, afterSize!).rows).toHaveLength(
        2,
      );
      entry.setRelatedPage('emailAddresses', 'next');
      const next = entry.level.data.relatedCollections?.emailAddresses;
      expect(next).not.toBe(afterSize);
      expect(afterSize?.page).toBe(1);
      expect(next?.page).toBe(2);
      expect(next?.rows).toBe(afterSize?.rows);
      expect(next?.references).toBe(afterSize?.references);
      expect(uiEntryRelatedLocalPage(next!.rows, contactView!, next!).rows).toHaveLength(1);
      entry.setRelatedPage('emailAddresses', 'last');
      expect(entry.level.data.relatedCollections?.emailAddresses).toBe(next);
      entry.setRelatedPage('emailAddresses', 'first');
      const first = entry.level.data.relatedCollections?.emailAddresses;
      expect(first).not.toBe(next);
      expect(first?.page).toBe(1);
      expect(next?.page).toBe(2);
      entry.setRelatedPage('emailAddresses', 'previous');
      expect(entry.level.data.relatedCollections?.emailAddresses).toBe(first);
      expect(calls.filter((call) => call.kind === 'sysbo.related')).toHaveLength(0);
      expect(entry.level.data.current?.id).toBe(principalId);
    } finally {
      entry.dispose();
    }
  });
});
