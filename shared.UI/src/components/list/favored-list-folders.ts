import {
  assertFavoredListTreeName,
  ensureFavoredListFolderPath,
  favoredListFolderAncestors,
  moveFavoredListTreeNode,
  type FavoredListBookmarkPlacement,
  type FavoredListFolderNode,
  type FavoredListPlacement,
} from '@manatos/shared/modern';
import type { UiFavoredList } from './favored-list-store.js';

export {
  assertFavoredListTreeName as assertFavoredListNodeName,
  favoredListFolderAncestors as uiFavoredListFolderAncestors,
  favoredListFolderChoices as uiFavoredListFolderChoices,
  favoredListFolderPath as uiFavoredListFolderPath,
  FavoredListFolderConflict as UiFavoredListFolderConflict,
  FavoredListTreeNameConflict as UiFavoredListNameConflict,
} from '@manatos/shared/modern';

export type UiFavoredListFolderNode = FavoredListFolderNode;
export type UiFavoredListBookmarkNode = Omit<UiFavoredList, 'folderPath'> &
  FavoredListBookmarkPlacement;
export type UiFavoredListNode = UiFavoredListFolderNode | UiFavoredListBookmarkNode;
export type UiFavoredListPlacement = FavoredListPlacement;

export class UiFavoredListTransferConflict extends Error {}

/** Import old paths once. Their previously alphabetical presentation supplies the initial order. */
export function migrateUiFavoredListFolders(
  entries: readonly UiFavoredList[],
  newId: () => string,
): UiFavoredListNode[] {
  const nodes: UiFavoredListNode[] = [];
  for (const { folderPath, ...entry } of entries) {
    const parentId = ensureFavoredListFolderPath(nodes, folderPath, newId);
    nodes.push({ ...entry, kind: 'bookmark', parentId });
  }
  const collator = new Intl.Collator('en');
  return nodes.sort((left, right) =>
    left.kind === right.kind
      ? collator.compare(left.name, right.name)
      : left.kind === 'folder'
        ? -1
        : 1,
  );
}

export function assertFavoredListFolderChange(nodes: readonly UiFavoredListNode[], id: string) {
  for (const node of nodes) {
    if (
      node.kind === 'bookmark' &&
      (node.onlineSource || node.publication) &&
      favoredListFolderAncestors(nodes, node.parentId).some((folder) => folder.id === id)
    )
      throw new UiFavoredListTransferConflict();
  }
}

export function moveUiFavoredListNode(
  nodes: readonly UiFavoredListNode[],
  id: string,
  placement: UiFavoredListPlacement,
): UiFavoredListNode[] {
  return moveFavoredListTreeNode(nodes, id, placement, (before, after) => {
    if (before.kind === 'folder') assertFavoredListFolderChange(nodes, id);
    if (before.kind === 'bookmark' && (before.onlineSource || before.publication))
      throw new UiFavoredListTransferConflict();
    assertFavoredListTreeName(nodes, after);
  });
}
