import { randomUUID } from 'node:crypto';
import {
  FAVORED_LIST_FOLDER_TREE_ENTITY,
  ConflictError,
  FavoredListFolderConflict,
  FavoredListTreeNameConflict,
  ForbiddenAppError,
  ValidationAppError,
  assertFavoredListTreeName,
  ensureFavoredListFolderPath,
  favoredListFolderPath,
  isCanonicalGuidFieldValue,
  moveFavoredListTreeNode,
  visibleFavoredListTree,
  type FavoredListTreeNode,
  type SharedFavoredListFolderCommand,
  type SharedFavoredListLibrary,
  type SysBOFavoredList,
  type SysBOFavoredListFolderTree,
} from '@manatos/shared/modern';
import { isRecordCreator, type AuditActor } from '../audit/audit-service.js';
import type { InMemoryDataStore } from '../storage/in-memory-data-store.js';
import { submissionFingerprint } from '../storage/submission-fingerprint.js';
import type { GenericSysBOService } from './sysbo/generic-service.js';

export function onlineFolderPath(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 32 ||
    value.some((part) => typeof part !== 'string' || !part.trim() || part.includes('/'))
  )
    throw new ValidationAppError('Invalid Favored List folder path.');
  const path = value.map((part: string) => part.trim());
  if (JSON.stringify(path).length > 1024)
    throw new ValidationAppError('Invalid Favored List folder path.');
  return path;
}

export function storedFavoredListFolder(record: SysBOFavoredList): string[] {
  return onlineFolderPath(JSON.parse(record.folderPath));
}

export function onlineFolderId(value: unknown): string | null {
  if (value === null || isCanonicalGuidFieldValue(value)) return value;
  throw new ValidationAppError('Invalid Favored List folder identity.');
}

type Scope = readonly [platformId: string | null, entityKey: string, ownerId: string];

function storedFolderTree(store: InMemoryDataStore, [platformId, entityKey, ownerId]: Scope) {
  const rows = store.collectionForObjectKey(FAVORED_LIST_FOLDER_TREE_ENTITY)!;
  return [...rows.values()].find(
    (row) =>
      row.platformId === platformId && row.entityKey === entityKey && row.createdById === ownerId,
  ) as unknown as SysBOFavoredListFolderTree | undefined;
}

function storedNodes(tree: SysBOFavoredListFolderTree | undefined): FavoredListTreeNode[] {
  return tree ? (JSON.parse(tree.tree) as FavoredListTreeNode[]) : [];
}

async function writeFolderTree(
  service: GenericSysBOService<SysBOFavoredListFolderTree>,
  [platformId, entityKey, ownerId]: Scope,
  stored: SysBOFavoredListFolderTree | undefined,
  nodes: readonly FavoredListTreeNode[],
  actor: AuditActor,
) {
  if (!nodes.length) {
    if (stored) await service.delete(stored.id, actor);
    return;
  }
  const tree = JSON.stringify(nodes);
  if (tree === stored?.tree) return;
  const write = await service.persistRelatedRecord(
    stored ?? null,
    { name: entityKey },
    { tree, ...(stored ? {} : { entityKey }) },
    actor,
    {
      authorizeRead: async (record) => {
        if (
          !isRecordCreator(ownerId, record) ||
          record.platformId !== platformId ||
          record.entityKey !== entityKey
        )
          throw new ForbiddenAppError();
      },
    },
  );
  await write.confirm();
}

/** The authorized bookmark deletion owns this exact removal. It cannot grant
 * the actor any other write to the creator's folders. */
export async function removeOnlineFavoredListPlacement(
  store: InMemoryDataStore,
  service: GenericSysBOService<SysBOFavoredListFolderTree>,
  record: SysBOFavoredList,
  actor: AuditActor,
) {
  if (!record.createdById) return;
  const scope = [record.platformId, record.entityKey, record.createdById] as const;
  const stored = storedFolderTree(store, scope);
  if (!stored) return;
  const nodes = storedNodes(stored);
  const remaining = nodes.filter((node) => node.kind !== 'bookmark' || node.id !== record.id);
  if (remaining.length !== nodes.length)
    await writeFolderTree(service, scope, stored, remaining, actor);
}

function legacyFolderId(
  scope: Scope,
  nodes: readonly FavoredListTreeNode[],
  path: readonly string[],
): string {
  for (let attempt = 0; ; attempt++) {
    const hex = submissionFingerprint([scope, path, attempt]);
    const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    if (!nodes.some((node) => node.id === id)) return id;
  }
}

/** Bookmarks own their content and audience. This private aggregate stores only placement and folders. */
export function onlineFavoredListFolders(
  store: InMemoryDataStore,
  service: GenericSysBOService<SysBOFavoredListFolderTree>,
  platformId: string | null,
  entityKey: string,
  records: readonly SysBOFavoredList[],
) {
  function read(ownerId: string, bookmarks: readonly SysBOFavoredList[]) {
    const scope = [platformId, entityKey, ownerId] as const;
    const stored = storedFolderTree(store, scope);
    const ids = new Set(bookmarks.map(({ id }) => id));
    const nodes = storedNodes(stored).filter((node) => node.kind === 'folder' || ids.has(node.id));
    const existing = new Set(nodes.map(({ id }) => id));
    const legacy = bookmarks
      .filter(({ id }) => !existing.has(id))
      .sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const bookmark of legacy) {
      const parentId = ensureFavoredListFolderPath(
        nodes,
        storedFavoredListFolder(bookmark),
        (path) => legacyFolderId(scope, nodes, path),
      );
      nodes.push({ kind: 'bookmark', id: bookmark.id, parentId });
    }
    if (!stored)
      nodes.sort((a, b) =>
        a.kind === 'folder'
          ? b.kind === 'folder'
            ? a.name.localeCompare(b.name, 'en')
            : -1
          : b.kind === 'folder'
            ? 1
            : 0,
      );
    return { scope, stored, nodes };
  }

  function ownerTree(ownerId: string) {
    return read(
      ownerId,
      records.filter((record) => isRecordCreator(ownerId, record)),
    );
  }

  async function save(
    current: ReturnType<typeof read>,
    nodes: readonly FavoredListTreeNode[],
    actor: AuditActor,
  ) {
    if (!actor.userId || current.scope[2] !== actor.userId) throw new ForbiddenAppError();
    await writeFolderTree(service, current.scope, current.stored, nodes, actor);
  }

  function library(
    current: ReturnType<typeof read>,
    creator: string,
    readable: ReadonlySet<string>,
    owned: boolean,
  ): SharedFavoredListLibrary {
    return {
      id: submissionFingerprint(current.scope),
      platformId,
      creator,
      owned,
      nodes: visibleFavoredListTree(current.nodes, readable, owned),
    };
  }

  function libraries(
    ownerId: string,
    creator: string,
    readable: ReadonlySet<string>,
  ): SharedFavoredListLibrary[] {
    const owners = new Map<string, SysBOFavoredList[]>([[ownerId, []]]);
    for (const record of records) {
      const key = record.createdById || record.id;
      const bookmarks = owners.get(key);
      if (bookmarks) bookmarks.push(record);
      else owners.set(key, [record]);
    }
    return [...owners].flatMap(([key, bookmarks]) => {
      const owned = key === ownerId;
      if (!owned && !bookmarks.some(({ id }) => readable.has(id))) return [];
      return [
        library(read(key, bookmarks), owned ? creator : bookmarks[0]!.createdBy, readable, owned),
      ];
    });
  }

  const pathId = (current: ReturnType<typeof read>, path: readonly string[]) =>
    ensureFavoredListFolderPath(current.nodes, path, (segments) =>
      legacyFolderId(current.scope, current.nodes, segments),
    );
  return { ownerTree, pathId, save, libraries };
}

export function updateOnlineFavoredListTree(
  nodes: readonly FavoredListTreeNode[],
  command: SharedFavoredListFolderCommand,
) {
  try {
    if (command.action === 'move-node') {
      return {
        nodes: moveFavoredListTreeNode(nodes, command.id, command.placement, (_before, after) => {
          if (after.kind === 'folder')
            assertFavoredListTreeName(
              nodes.filter((item) => item.kind === 'folder'),
              after,
            );
        }),
      };
    }
    if (command.action === 'delete-folder') {
      if (
        !nodes.some((node) => node.id === command.id && node.kind === 'folder') ||
        nodes.some((node) => node.parentId === command.id)
      )
        throw new FavoredListFolderConflict();
      return { nodes: nodes.filter((node) => node.id !== command.id) };
    }
    const name = command.name.trim();
    if (!name || name.includes('/') || name.length > 120) throw new FavoredListFolderConflict();
    onlineFolderPath([...favoredListFolderPath(nodes, command.parentId), name]);
    const id = command.action === 'create-folder' ? randomUUID() : command.id;
    const next = { kind: 'folder', id, name, parentId: command.parentId } as const;
    assertFavoredListTreeName(
      nodes.filter((node) => node.kind === 'folder'),
      next,
    );
    if (command.action === 'create-folder') return { nodes: [...nodes, next], id };
    const before = nodes.find((node) => node.id === id);
    if (before?.kind !== 'folder') throw new FavoredListFolderConflict();
    const moved =
      before.parentId === next.parentId
        ? nodes
        : moveFavoredListTreeNode(nodes, id, { parentId: next.parentId });
    return { nodes: moved.map((node) => (node.id === id ? next : node)), id };
  } catch (error) {
    if (error instanceof FavoredListTreeNameConflict)
      throw new ConflictError(
        'FAVORED_LIST_FOLDER_NAME_CONFLICT',
        'Duplicate folder name.',
        'A folder with this name already exists here.',
      );
    if (error instanceof FavoredListFolderConflict)
      throw new ValidationAppError('The Favored List folder or destination is unavailable.');
    throw error;
  }
}
