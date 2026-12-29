import { uiBrowserUuid } from '../../browser/browser-uuid.js';
import { sameFavoredListFolder, type FavoredListVisibility } from '@manatos/shared/modern';
import { openUiIndexedDb, uiIndexedDbTransaction } from '../../browser/indexed-db.js';
import type { UiListFilterPreset } from './ListContentRuntime.js';
import {
  assertFavoredListFolderChange,
  assertFavoredListNodeName,
  migrateUiFavoredListFolders,
  moveUiFavoredListNode,
  uiFavoredListFolderPath,
  UiFavoredListFolderConflict,
  UiFavoredListTransferConflict,
  type UiFavoredListBookmarkNode,
  type UiFavoredListNode,
  type UiFavoredListPlacement,
} from './favored-list-folders.js';

export {
  UiFavoredListNameConflict,
  UiFavoredListTransferConflict,
} from './favored-list-folders.js';

const STORE = 'users';

export interface UiFavoredListScope {
  readonly userId: string;
  readonly platformId: string | null;
  readonly entityKey: string;
}

export interface UiFavoredList {
  readonly id: string;
  readonly name: string;
  readonly folderPath: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly filters: UiListFilterPreset;
  readonly publication?: UiFavoredListPublication;
  readonly onlineSource?: UiFavoredListOnlineSource;
}

export interface UiFavoredListPublication {
  readonly name: string;
  readonly folderPath: readonly string[];
  readonly visibility: FavoredListVisibility;
  readonly projectId: string | null;
  readonly folderId?: string | null;
}

export interface UiFavoredListOnlineSource {
  readonly id: string;
  readonly updatedAt: string;
  readonly revision: string;
}

export interface UiFavoredListLibrary {
  readonly platformId: string | null;
  readonly nodes: readonly UiFavoredListNode[];
}

type FavoredListBucket = { entityKey: string } & (
  { entries: UiFavoredList[] } | { nodes: UiFavoredListNode[] }
);

interface FavoredListPlatform {
  platformId: string | null;
  entities: FavoredListBucket[];
}

interface FavoredListUserRecord {
  userId: string;
  formatVersion: 1 | 2;
  platforms: FavoredListPlatform[];
}

const open = () =>
  openUiIndexedDb('manatos-favored-lists', (database) => {
    database.createObjectStore(STORE, { keyPath: 'userId' });
  });

function requirePresetName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('A Favored List name is required');
  return trimmed;
}

function samePublication(left: UiFavoredListPublication, right: UiFavoredListPublication) {
  return (
    left.name === right.name &&
    left.visibility === right.visibility &&
    left.projectId === right.projectId &&
    left.folderId === right.folderId &&
    sameFavoredListFolder(left.folderPath, right.folderPath)
  );
}

export class UiFavoredListStore {
  constructor(
    private readonly scope: UiFavoredListScope,
    private readonly active: () => boolean,
  ) {}

  async list(): Promise<readonly UiFavoredListNode[]> {
    const [library] = await this.libraries(new Set([this.scope.platformId]));
    return library?.nodes ?? [];
  }

  async hasPendingOnlineMove(source: UiFavoredListOnlineSource): Promise<boolean> {
    return (await this.list()).some(
      (entry) => entry.kind === 'bookmark' && matchesOnlineSource(entry, source),
    );
  }

  libraries(platformIds: ReadonlySet<string | null>): Promise<readonly UiFavoredListLibrary[]> {
    return this.withUserRecord('readwrite', (record, store) => {
      let migrated = false;
      const libraries = Array.from(platformIds, (platformId) => {
        const entities = record.platforms.find(
          (platform) => platform.platformId === platformId,
        )?.entities;
        const index =
          entities?.findIndex(({ entityKey }) => entityKey === this.scope.entityKey) ?? -1;
        const bucket = entities?.[index];
        if (!bucket) return { platformId, nodes: [] };
        if ('nodes' in bucket) return { platformId, nodes: bucket.nodes };
        const nodes = migrateUiFavoredListFolders(bucket.entries, uiBrowserUuid);
        entities![index] = { entityKey: bucket.entityKey, nodes };
        migrated = true;
        return { platformId, nodes };
      });
      if (migrated) store.put({ ...record, formatVersion: 2 });
      return libraries;
    });
  }

  async save(
    name: string,
    parentId: string | null,
    filters: UiListFilterPreset,
    onlineSource?: UiFavoredListOnlineSource,
  ) {
    const title = requirePresetName(name);
    return this.transaction((nodes) => {
      uiFavoredListFolderPath(nodes, parentId);
      const staged =
        onlineSource &&
        nodes.find(
          (entry) => entry.kind === 'bookmark' && entry.onlineSource?.id === onlineSource.id,
        );
      if (staged?.kind === 'bookmark' && onlineSource) {
        if (
          !matchesOnlineSource(staged, onlineSource) ||
          staged.name !== title ||
          staged.parentId !== parentId
        )
          throw new UiFavoredListTransferConflict();
        return nodes;
      }
      const now = Date.now();
      const entry: UiFavoredListBookmarkNode = {
        kind: 'bookmark',
        id: uiBrowserUuid(),
        name: title,
        parentId,
        createdAt: now,
        updatedAt: now,
        filters,
        ...(onlineSource ? { onlineSource } : {}),
      };
      assertFavoredListNodeName(nodes, entry);
      return [...nodes, entry];
    });
  }

  async edit(id: string, name: string, parentId: string | null) {
    const title = requirePresetName(name);
    return this.change(id, (entry) => {
      if (entry.onlineSource || entry.publication) throw new UiFavoredListTransferConflict();
      return {
        ...entry,
        name: title,
        parentId,
        updatedAt: Math.max(Date.now(), entry.updatedAt + 1),
      };
    });
  }

  remove(id: string) {
    return this.change(id, (entry) => {
      if (entry.onlineSource || entry.publication) throw new UiFavoredListTransferConflict();
      return undefined;
    });
  }

  preparePublication(id: string, updatedAt: number, draft: UiFavoredListPublication) {
    return this.change(id, (entry) => {
      const saved = entry.publication;
      if (
        entry.updatedAt !== updatedAt ||
        entry.onlineSource ||
        (saved && !samePublication(saved, draft))
      )
        throw new UiFavoredListTransferConflict();
      return { ...entry, publication: draft };
    });
  }

  /** Resolve only the exact pending revision after the server confirms the outcome. */
  settlePublication(
    id: string,
    updatedAt: number,
    draft: UiFavoredListPublication,
    keepLocal: boolean,
  ) {
    return this.change(
      id,
      (entry) => {
        if (
          entry.updatedAt !== updatedAt ||
          !entry.publication ||
          !samePublication(entry.publication, draft)
        )
          throw new UiFavoredListTransferConflict();
        if (!keepLocal) return undefined;
        const replacement = { ...entry, updatedAt: Math.max(Date.now(), updatedAt + 1) };
        delete replacement.publication;
        return replacement;
      },
      !keepLocal,
    );
  }

  settleOnlineMove(source: UiFavoredListOnlineSource) {
    return this.transaction((entries) =>
      entries.map((entry) => {
        if (entry.kind !== 'bookmark' || !matchesOnlineSource(entry, source)) return entry;
        const replacement = { ...entry };
        delete replacement.onlineSource;
        return replacement;
      }),
    );
  }

  async createFolder(name: string, parentId: string | null): Promise<string> {
    const id = uiBrowserUuid();
    await this.transaction((nodes) => {
      uiFavoredListFolderPath(nodes, parentId);
      const folder = { kind: 'folder', id, parentId, name: folderName(name) } as const;
      assertFavoredListNodeName(nodes, folder);
      return [...nodes, folder];
    });
    return id;
  }

  editFolder(id: string, name: string, parentId: string | null) {
    const title = folderName(name);
    return this.transaction((nodes) => {
      const folder = nodes.find((node) => node.id === id);
      if (folder?.kind !== 'folder') throw new UiFavoredListFolderConflict();
      if (folder.name === title && folder.parentId === parentId) return nodes;
      if (folder.name !== title) assertFavoredListFolderChange(nodes, id);
      const renamed = nodes.map((node) => (node.id === id ? { ...folder, name: title } : node));
      assertFavoredListNodeName(renamed, { ...folder, name: title, parentId });
      return parentId === folder.parentId
        ? renamed
        : moveUiFavoredListNode(renamed, id, { parentId });
    });
  }

  deleteFolder(id: string) {
    return this.transaction((nodes) => {
      if (
        !nodes.some((node) => node.id === id && node.kind === 'folder') ||
        nodes.some((node) => node.parentId === id)
      )
        throw new UiFavoredListFolderConflict();
      return nodes.filter((node) => node.id !== id);
    });
  }

  move(id: string, placement: UiFavoredListPlacement) {
    return this.transaction((nodes) => {
      const before = nodes.find((node) => node.id === id);
      const next = moveUiFavoredListNode(nodes, id, placement);
      return next.map((node) =>
        node.id === id && node.kind === 'bookmark' && before?.parentId !== node.parentId
          ? { ...node, updatedAt: Math.max(Date.now(), node.updatedAt + 1) }
          : node,
      );
    });
  }

  private change(
    id: string,
    change: (entry: UiFavoredListBookmarkNode) => UiFavoredListBookmarkNode | undefined,
    allowMissing = false,
  ) {
    return this.transaction((nodes) => {
      const index = nodes.findIndex((entry) => entry.id === id);
      const entry = nodes[index];
      if (entry?.kind !== 'bookmark') {
        if (allowMissing && !entry) return nodes;
        throw new Error('Favored List is no longer available');
      }
      const replacement = change(entry);
      if (!replacement) return nodes.filter((node) => node.id !== id);
      uiFavoredListFolderPath(nodes, replacement.parentId);
      assertFavoredListNodeName(nodes, replacement);
      if (replacement.parentId !== entry.parentId)
        return [...nodes.filter((node) => node.id !== id), replacement];
      return nodes.map((node) => (node.id === id ? replacement : node));
    });
  }

  private transaction(change: (nodes: UiFavoredListNode[]) => UiFavoredListNode[]) {
    const { platformId, entityKey } = this.scope;
    return this.withUserRecord('readwrite', (record, store, existed) => {
      const platformIndex = record.platforms.findIndex(
        (platform) => platform.platformId === platformId,
      );
      const entities = record.platforms[platformIndex]?.entities ?? [];
      const entityIndex = entities.findIndex((bucket) => bucket.entityKey === entityKey);
      const bucket = entities[entityIndex];
      const nodes =
        bucket &&
        ('nodes' in bucket
          ? bucket.nodes
          : migrateUiFavoredListFolders(bucket.entries, uiBrowserUuid));
      const next = change(nodes ?? []);
      if (entityIndex >= 0) entities.splice(entityIndex, 1);
      if (next.length) entities.push({ entityKey, nodes: next });
      if (platformIndex >= 0) record.platforms.splice(platformIndex, 1);
      if (entities.length) record.platforms.push({ platformId, entities });
      if (record.platforms.length) store.put({ ...record, formatVersion: 2 });
      else if (existed) store.delete(record.userId);
      return next;
    });
  }

  private withUserRecord<T>(
    mode: 'readwrite' | 'readonly',
    apply: (record: FavoredListUserRecord, store: IDBObjectStore, existed: boolean) => T,
  ): Promise<T> {
    const { userId } = this.scope;
    return uiIndexedDbTransaction(
      open,
      STORE,
      mode,
      (store): IDBRequest<FavoredListUserRecord | undefined> => store.get(userId),
      (stored, store) => {
        if (!this.active()) throw new Error('List is no longer available');
        const record = stored ?? { userId, formatVersion: 2, platforms: [] };
        if (
          record.userId !== userId ||
          (record.formatVersion !== 1 && record.formatVersion !== 2) ||
          !Array.isArray(record.platforms)
        )
          throw new Error('Invalid Favored Lists record');
        return apply(record, store, stored !== undefined);
      },
    );
  }
}

function folderName(value: string): string {
  const name = value.trim();
  if (!name || name.includes('/')) throw new UiFavoredListFolderConflict();
  return name;
}

function matchesOnlineSource(
  entry: UiFavoredListBookmarkNode,
  source: UiFavoredListOnlineSource,
): boolean {
  return entry.onlineSource?.id === source.id && entry.onlineSource.revision === source.revision;
}
