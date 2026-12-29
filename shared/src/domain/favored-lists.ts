import type { SysBOEntity } from './entities.js';
import type { FavoredListPlacement, FavoredListTreeNode } from './favored-list-tree.js';

export const FAVORED_LIST_ENTITY = 'sys-favored-lists';
export const FAVORED_LIST_FOLDER_TREE_ENTITY = 'sys-favored-list-folder-trees';
export const FAVORED_LIST_PATH = '/api/v1/SysFavoredLists';
export const FAVORED_LIST_BOOKMARKS_PATH = FAVORED_LIST_PATH + '/$bookmarks';
export const FAVORED_LIST_VISIBILITY_ENUM = 'FavoredListVisibility';
export const SHARED_FAVORED_FILTERS_MAX_LENGTH = 16_384;

export type FavoredListVisibility = 'Private' | 'Public' | 'Company' | 'Project';

export interface SysBOFavoredList extends SysBOEntity {
  entityKey: string;
  visibility: FavoredListVisibility;
  companyId?: string | null;
  projectId?: string | null;
  folderPath: string;
  payload: string;
  /** Computed by the authorized Admin Entry read; not stored. */
  content?: string;
  /** Display links only, emitted when their target User records are readable. */
  createdByLinkId?: string;
  updatedByLinkId?: string;
}

export interface SysBOFavoredListFolderTree extends SysBOEntity {
  entityKey: string;
  tree: string;
}

export interface SharedFavoredListLibrary {
  readonly id: string;
  readonly platformId: string | null;
  readonly creator: string;
  readonly owned: boolean;
  readonly nodes: readonly FavoredListTreeNode[];
}

export type SharedFavoredListFolderCommand =
  | { readonly action: 'create-folder'; readonly name: string; readonly parentId: string | null }
  | {
      readonly action: 'edit-folder';
      readonly id: string;
      readonly name: string;
      readonly parentId: string | null;
    }
  | { readonly action: 'delete-folder'; readonly id: string }
  | { readonly action: 'move-node'; readonly id: string; readonly placement: FavoredListPlacement };

export interface FavoredListFilterPreset {
  readonly filters: Readonly<Record<string, string>>;
  readonly superFilters: readonly {
    readonly id: string;
    readonly selected: readonly (string | number | boolean)[];
  }[];
}

export interface SharedFavoredListSummary {
  readonly id: string;
  readonly platformId: string | null;
  readonly visibility: FavoredListVisibility;
  readonly projectId: string | null;
  readonly projectName?: string;
  readonly name: string;
  readonly folderPath: readonly string[];
  readonly creator: string;
  readonly updatedAt: string;
  readonly canApply: boolean;
  readonly canEdit: boolean;
  readonly canWithdraw: boolean;
}

export type SharedFavoredListOperation =
  | { readonly action: 'list' | 'projects' | 'folders' }
  | SharedFavoredListFolderCommand
  | { readonly action: 'read' | 'withdraw'; readonly id: string }
  | {
      readonly action: 'keep-local';
      readonly localSource: { readonly id: string; readonly updatedAt: number };
    }
  | {
      readonly action: 'move-to-local';
      readonly id: string;
      readonly updatedAt: string;
      readonly revision?: string;
    }
  | {
      readonly action: 'publish';
      readonly visibility: FavoredListVisibility;
      readonly name: string;
      readonly folderPath: readonly string[];
      readonly folderId?: string | null;
      readonly projectId?: string | null;
      readonly filters: FavoredListFilterPreset;
      readonly localSource?: { readonly id: string; readonly updatedAt: number };
    }
  | {
      readonly action: 'edit';
      readonly visibility: FavoredListVisibility;
      readonly id: string;
      readonly name: string;
      readonly folderPath: readonly string[];
      readonly folderId?: string | null;
      readonly projectId?: string | null;
    };

export type SharedFavoredListIntent = { readonly entityKey: string } & SharedFavoredListOperation;

export function favoredListNameKey(name: string): string {
  return name.trim().normalize('NFC').toLowerCase();
}

export function sameFavoredListFolder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((part, index) => part === right[index]);
}
