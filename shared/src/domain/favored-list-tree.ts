import { favoredListNameKey } from './favored-lists.js';

export interface FavoredListFolderNode {
  readonly kind: 'folder';
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
}

export interface FavoredListBookmarkPlacement {
  readonly kind: 'bookmark';
  readonly id: string;
  readonly parentId: string | null;
}

export type FavoredListTreeNode = FavoredListFolderNode | FavoredListBookmarkPlacement;

export interface FavoredListPlacement {
  readonly parentId: string | null;
  readonly relative?: { readonly id: string; readonly position: 'before' | 'after' };
}

export class FavoredListFolderConflict extends Error {}

export class FavoredListTreeNameConflict extends Error {
  constructor(readonly kind: FavoredListTreeNode['kind']) {
    super(`A ${kind} with this name already exists in the destination`);
  }
}

export function favoredListFolderAncestors(
  nodes: readonly FavoredListTreeNode[],
  id: string | null,
): FavoredListFolderNode[] {
  const result: FavoredListFolderNode[] = [];
  const seen = new Set<string>();
  while (id !== null) {
    const node = nodes.find((item) => item.id === id);
    if (node?.kind !== 'folder' || seen.has(id)) throw new FavoredListFolderConflict();
    result.push(node);
    seen.add(id);
    id = node.parentId;
  }
  return result;
}

export function favoredListFolderPath(
  nodes: readonly FavoredListTreeNode[],
  id: string | null,
): string[] {
  return favoredListFolderAncestors(nodes, id)
    .reverse()
    .map(({ name }) => name);
}

export function favoredListFolderChoices(nodes: readonly FavoredListTreeNode[], excluded?: string) {
  const children = new Map<string | null, FavoredListFolderNode[]>();
  for (const node of nodes) {
    if (node.kind !== 'folder') continue;
    const siblings = children.get(node.parentId);
    if (siblings) siblings.push(node);
    else children.set(node.parentId, [node]);
  }
  const choices: { id: string; path: string[] }[] = [];
  const visit = (parentId: string | null, path: readonly string[]) => {
    for (const folder of children.get(parentId) ?? []) {
      if (folder.id === excluded) continue;
      const current = [...path, folder.name];
      choices.push({ id: folder.id, path: current });
      visit(folder.id, current);
    }
  };
  visit(null, []);
  return choices;
}

export function assertFavoredListTreeName<
  T extends FavoredListTreeNode & { readonly name: string },
>(nodes: readonly T[], node: T) {
  if (
    nodes.some(
      (other) =>
        other.id !== node.id &&
        other.parentId === node.parentId &&
        other.kind === node.kind &&
        favoredListNameKey(other.name) === favoredListNameKey(node.name),
    )
  )
    throw new FavoredListTreeNameConflict(node.kind);
}

/** Resolve a legacy path against the same ordered tree used for new folders. */
export function ensureFavoredListFolderPath(
  nodes: FavoredListTreeNode[],
  path: readonly string[],
  newId: (path: readonly string[]) => string,
): string | null {
  let parentId: string | null = null;
  path.forEach((name, index) => {
    const existing = nodes.find(
      (node) => node.kind === 'folder' && node.parentId === parentId && node.name === name,
    );
    if (existing) parentId = existing.id;
    else {
      const id = newId(path.slice(0, index + 1));
      nodes.push({ kind: 'folder', id, parentId, name });
      parentId = id;
    }
  });
  return parentId;
}

export function moveFavoredListTreeNode<T extends FavoredListTreeNode>(
  nodes: readonly T[],
  id: string,
  placement: FavoredListPlacement,
  validateMove?: (before: T, after: T) => void,
): T[] {
  const node = nodes.find((item) => item.id === id);
  if (
    !node ||
    placement.relative?.id === id ||
    favoredListFolderAncestors(nodes, placement.parentId).some((folder) => folder.id === id)
  )
    throw new FavoredListFolderConflict();
  const next = { ...node, parentId: placement.parentId };
  if (node.parentId !== next.parentId) validateMove?.(node, next);
  const result = nodes.filter((item) => item.id !== id);
  if (!placement.relative) return [...result, next];
  const relative = placement.relative;
  const index = result.findIndex(
    (item) => item.id === relative.id && item.parentId === placement.parentId,
  );
  if (index < 0) throw new FavoredListFolderConflict();
  result.splice(index + (relative.position === 'after' ? 1 : 0), 0, next);
  return result;
}

/** Prune branches from a recipient's tree unless a readable bookmark leads to them. */
export function visibleFavoredListTree<T extends FavoredListTreeNode>(
  nodes: readonly T[],
  readable: ReadonlySet<string>,
  showEmptyFolders: boolean,
): T[] {
  const ancestors = new Set<string>();
  if (!showEmptyFolders)
    for (const node of nodes) {
      if (node.kind !== 'bookmark' || !readable.has(node.id)) continue;
      for (const folder of favoredListFolderAncestors(nodes, node.parentId))
        ancestors.add(folder.id);
    }
  return nodes.filter((node) =>
    node.kind === 'folder' ? showEmptyFolders || ancestors.has(node.id) : readable.has(node.id),
  );
}
