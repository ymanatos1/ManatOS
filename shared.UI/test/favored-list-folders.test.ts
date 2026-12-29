import { describe, expect, it } from 'vitest';
import {
  assertFavoredListNodeName,
  migrateUiFavoredListFolders,
  moveUiFavoredListNode,
  uiFavoredListFolderChoices,
  uiFavoredListFolderPath,
  UiFavoredListFolderConflict,
  UiFavoredListNameConflict,
  UiFavoredListTransferConflict,
} from '../src/components/list/favored-list-folders.js';
import type { UiFavoredList } from '../src/components/list/favored-list-store.js';

const bookmark = (id: string, name: string, folderPath: string[]): UiFavoredList => ({
  id,
  name,
  folderPath,
  createdAt: 1,
  updatedAt: 1,
  filters: { filters: {}, superFilters: [] },
});

function library() {
  let sequence = 0;
  return migrateUiFavoredListFolders(
    [
      bookmark('bottom', 'Zebra', ['Work', 'Projects']),
      bookmark('top', 'Archive', ['Work']),
      bookmark('loose', 'Loose', []),
    ],
    () => `folder-${++sequence}`,
  );
}

describe('Local Favored Lists folders', () => {
  it('imports legacy paths into one ordered tree without changing bookmark identities or values', () => {
    const nodes = library();
    expect(uiFavoredListFolderChoices(nodes)).toEqual([
      { id: 'folder-1', path: ['Work'] },
      { id: 'folder-2', path: ['Work', 'Projects'] },
    ]);
    expect(nodes.filter(({ parentId }) => parentId === 'folder-1').map(({ id }) => id)).toEqual([
      'folder-2',
      'top',
    ]);
    expect(nodes.find(({ id }) => id === 'bottom')).toMatchObject({
      id: 'bottom',
      parentId: 'folder-2',
      filters: { filters: {}, superFilters: [] },
    });
  });

  it('orders mixed siblings and moves whole folder branches by identity', () => {
    const nodes = moveUiFavoredListNode(library(), 'top', {
      parentId: 'folder-1',
      relative: { id: 'folder-2', position: 'before' },
    });
    expect(nodes.filter(({ parentId }) => parentId === 'folder-1').map(({ id }) => id)).toEqual([
      'top',
      'folder-2',
    ]);
    const moved = moveUiFavoredListNode(nodes, 'folder-2', {
      parentId: null,
      relative: { id: 'loose', position: 'after' },
    });
    expect(moved.filter(({ parentId }) => parentId === null).map(({ id }) => id)).toEqual([
      'folder-1',
      'loose',
      'folder-2',
    ]);
    expect(uiFavoredListFolderPath(moved, 'folder-2')).toEqual(['Projects']);
    expect(moved.find(({ id }) => id === 'bottom')?.parentId).toBe('folder-2');
  });

  it('rejects cycles, stale placement anchors, and duplicate sibling names', () => {
    const nodes = library();
    expect(uiFavoredListFolderChoices(nodes, 'folder-1')).toEqual([]);
    expect(() => moveUiFavoredListNode(nodes, 'folder-1', { parentId: 'folder-2' })).toThrow(
      UiFavoredListFolderConflict,
    );
    expect(() =>
      moveUiFavoredListNode(nodes, 'top', {
        parentId: null,
        relative: { id: 'bottom', position: 'after' },
      }),
    ).toThrow(UiFavoredListFolderConflict);
    expect(() =>
      assertFavoredListNodeName(nodes, {
        kind: 'folder',
        id: 'duplicate',
        parentId: 'folder-1',
        name: ' projects ',
      }),
    ).toThrow(UiFavoredListNameConflict);
  });

  it('preserves the path of a pending transfer while allowing a sibling reorder', () => {
    const nodes = library().map((node) =>
      node.id === 'bottom'
        ? {
            ...node,
            publication: {
              name: 'Zebra',
              folderPath: ['Work', 'Projects'],
              visibility: 'Public' as const,
              projectId: null,
            },
          }
        : node,
    );
    expect(() => moveUiFavoredListNode(nodes, 'folder-2', { parentId: null })).toThrow(
      UiFavoredListTransferConflict,
    );
    expect(() => moveUiFavoredListNode(nodes, 'bottom', { parentId: 'folder-1' })).toThrow(
      UiFavoredListTransferConflict,
    );
    expect(() =>
      moveUiFavoredListNode(nodes, 'folder-2', {
        parentId: 'folder-1',
        relative: { id: 'top', position: 'after' },
      }),
    ).not.toThrow();
  });
});
