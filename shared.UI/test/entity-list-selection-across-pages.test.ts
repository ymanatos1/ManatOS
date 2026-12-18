import { describe, expect, it } from 'vitest';
import { EntityListRuntime } from '../src/components/list/data/entity-list-runtime.js';

describe('List selection authority', () => {
  it('keeps a single selection off-page and invalidates it only explicitly', async () => {
    const runtime = new EntityListRuntime({
      entityKey: 'sys-users',
      idField: 'id',
      viewKey: 'main',
      columns: [],
      selectionMode: 'single',
      initialQuery: { page: 1, pageSize: 2, direction: 'asc', filters: {} },
      dataSource: {
        load: async (query) => ({
          items: [{ id: String(query.page) }],
          paging: { total: 4, page: query.page, pageSize: query.pageSize, totalPages: 2 },
        }),
      },
    });
    await runtime.load();
    runtime.select('1');
    await runtime.setPage(2);
    expect(runtime.snapshot.selectedIds).toEqual(['1']);
    runtime.select('2');
    expect(runtime.snapshot.selectedIds).toEqual(['2']);
    runtime.clearSelection();
    expect(runtime.snapshot.selectedIds).toEqual([]);
  });
});
