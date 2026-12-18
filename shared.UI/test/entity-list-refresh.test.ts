import { describe, expect, it } from 'vitest';
import { EntityListRuntime } from '../src/components/list/data/entity-list-runtime.js';
import type { EntityListPage } from '../src/components/list/data/entity-list-contracts.js';

/** The semantic List retains results only while refreshing the same query. */
describe('EntityListRuntime refresh consistency', () => {
  it('retains the completed result while reloading the same query', async () => {
    let resolveReload: ((value: EntityListPage<{ id: string }>) => void) | undefined;
    let count = 0;
    const runtime = new EntityListRuntime({
      entityKey: 'sys-users',
      idField: 'id',
      viewKey: 'main',
      columns: [],
      selectionMode: 'none',
      initialQuery: { page: 1, pageSize: 10, direction: 'asc', filters: {} },
      dataSource: {
        load: async (query) => {
          count++;
          if (count === 1)
            return {
              items: [{ id: 'old' }],
              paging: { total: 1, page: query.page, pageSize: query.pageSize, totalPages: 1 },
            };
          return new Promise<EntityListPage<{ id: string }>>((resolve) => {
            resolveReload = resolve;
          });
        },
      },
    });
    await runtime.load();
    const pending = runtime.load({ preserveResults: true });
    expect(runtime.snapshot.loading).toBe(true);
    expect(runtime.snapshot.entries.map((row) => row.id)).toEqual(['old']);
    resolveReload?.({
      items: [{ id: 'new' }],
      paging: { total: 1, page: 1, pageSize: 10, totalPages: 1 },
    });
    await pending;
    expect(runtime.snapshot.loading).toBe(false);
    expect(runtime.snapshot.entries.map((row) => row.id)).toEqual(['new']);
  });

  it('preserves a mounted List snapshot when a protected query is interrupted', async () => {
    let rejectReload: ((error: Error) => void) | undefined;
    let count = 0;
    const runtime = new EntityListRuntime({
      entityKey: 'sys-users',
      idField: 'id',
      viewKey: 'main',
      columns: [],
      selectionMode: 'multiple',
      initialQuery: { page: 1, pageSize: 10, direction: 'asc', filters: {} },
      dataSource: {
        load: async (query) => {
          if (++count === 1)
            return {
              items: [{ id: 'old' }],
              paging: { total: 1, page: query.page, pageSize: query.pageSize, totalPages: 1 },
            };
          return new Promise<never>((_, reject) => {
            rejectReload = reject;
          });
        },
      },
    });
    await runtime.load();
    runtime.select('old');
    const pending = runtime.setSearch('different', true);
    expect(runtime.snapshot.entries).toEqual([{ id: 'old' }]);
    expect(runtime.snapshot.selectedIds).toEqual(['old']);
    rejectReload?.(new Error('Session interrupted'));
    await expect(pending).rejects.toThrow('Session interrupted');
    expect(runtime.snapshot.entries).toEqual([{ id: 'old' }]);
    expect(runtime.snapshot.loading).toBe(false);
  });

  it('clears obsolete rows immediately when the query changes', async () => {
    let resolveReload: (() => void) | undefined;
    let count = 0;
    const runtime = new EntityListRuntime({
      entityKey: 'sys-users',
      idField: 'id',
      viewKey: 'main',
      columns: [],
      selectionMode: 'none',
      initialQuery: { page: 1, pageSize: 10, direction: 'asc', filters: {} },
      dataSource: {
        load: async (query) => {
          count++;
          if (count === 1)
            return {
              items: [{ id: 'old' }],
              paging: { total: 1, page: query.page, pageSize: query.pageSize, totalPages: 1 },
            };
          return new Promise<EntityListPage<{ id: string }>>((resolve) => {
            resolveReload = () =>
              resolve({
                items: [],
                paging: { total: 0, page: query.page, pageSize: query.pageSize, totalPages: 0 },
              });
          });
        },
      },
    });
    await runtime.load();
    const pending = runtime.setSearch('different');
    expect(runtime.snapshot.entries).toEqual([]);
    resolveReload?.();
    await pending;
    expect(runtime.snapshot.entries).toEqual([]);
  });
});
