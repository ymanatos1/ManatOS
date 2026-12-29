import type { FavoredListTreeNode } from '@manatos/shared/modern';
import {
  uiFavoredListFolderAncestors,
  type UiFavoredListPlacement,
} from './favored-list-folders.js';

type FolderStorage = 'local' | 'online';

interface FavoredListTreeOptions<TBookmark> {
  panel: HTMLElement;
  label(key: string): string;
  glyph(icon: string): HTMLElement;
  button(caption: string, action?: () => void, icon?: string): HTMLButtonElement;
  render(): void;
  busy(): boolean;
  canDrag(): boolean;
  moveNode(id: string, placement: UiFavoredListPlacement, storage: FolderStorage): void;
  moveButton(
    id: string,
    parentId: string | null,
    name: string,
    storage: FolderStorage,
  ): HTMLButtonElement;
  editFolder(id: string): void;
  renderBookmark(bookmark: TBookmark, placement?: FavoredListTreeNode): HTMLLIElement;
}

export function createUiFavoredListTree<TBookmark>({
  panel,
  label,
  glyph,
  button,
  render,
  busy,
  canDrag,
  moveNode,
  moveButton,
  editFolder,
  renderBookmark,
}: FavoredListTreeOptions<TBookmark>) {
  const document = panel.ownerDocument;
  const expanded = new Set<string>();
  let dragged: string | undefined;

  function expandAncestors(
    nodes: readonly FavoredListTreeNode[],
    parentId: string | null,
    storage: FolderStorage,
  ) {
    for (const folder of uiFavoredListFolderAncestors(nodes, parentId))
      expanded.add(`${storage}:${folder.id}`);
  }

  function clearDrag() {
    dragged = undefined;
    panel.classList.remove('manatos-favored-list-dragging');
    panel
      .querySelectorAll('[data-favored-drop]')
      .forEach((element) => element.removeAttribute('data-favored-drop'));
  }

  function dropTarget(
    element: HTMLElement,
    placementAt: (event: DragEvent) => UiFavoredListPlacement,
    storage: FolderStorage,
  ) {
    element.addEventListener('dragover', (event) => {
      if (!dragged || busy()) return;
      const placement = placementAt(event);
      if (placement.relative?.id === dragged || placement.parentId === dragged) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      element.dataset['favoredDrop'] = placement.relative?.position ?? 'inside';
    });
    element.addEventListener('dragleave', (event) => {
      if (event.relatedTarget instanceof Node && element.contains(event.relatedTarget)) return;
      element.removeAttribute('data-favored-drop');
    });
    element.addEventListener('drop', (event) => {
      if (!dragged || busy()) return;
      event.preventDefault();
      const placement = placementAt(event);
      if (placement.relative?.id !== dragged && placement.parentId !== dragged)
        moveNode(dragged, placement, storage);
      else clearDrag();
    });
  }

  function enableDrag(
    element: HTMLElement,
    node: FavoredListTreeNode,
    folder: boolean,
    storage: FolderStorage,
  ) {
    if (!canDrag()) return;
    element.draggable = true;
    element.addEventListener('dragstart', (event) => {
      if (busy() || !event.dataTransfer) {
        event.preventDefault();
        return;
      }
      dragged = node.id;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', node.id);
      panel.classList.add('manatos-favored-list-dragging');
    });
    element.addEventListener('dragend', clearDrag);
    dropTarget(
      element,
      (event) => {
        const bounds = element.getBoundingClientRect();
        const ratio = (event.clientY - bounds.top) / bounds.height;
        if (folder && ratio >= 0.25 && ratio <= 0.75) return { parentId: node.id };
        return {
          parentId: node.parentId,
          relative: { id: node.id, position: ratio < 0.5 ? 'before' : 'after' },
        };
      },
      storage,
    );
  }

  function renderTree<T extends FavoredListTreeNode>(
    nodes: readonly T[],
    parentId: string | null,
    writable: boolean,
    storage: FolderStorage,
    bookmark: (node: T) => TBookmark | undefined,
  ): HTMLUListElement {
    const tree = document.createElement('ul');
    tree.className = 'manatos-favored-list-tree';
    tree.setAttribute('role', 'list');
    for (const node of nodes.filter((item) => item.parentId === parentId)) {
      if (node.kind === 'bookmark') {
        const entry = bookmark(node);
        if (entry) tree.append(renderBookmark(entry, writable ? node : undefined));
        continue;
      }
      const item = document.createElement('li');
      const row = document.createElement('div');
      row.className = 'manatos-favored-list-entry manatos-favored-list-folder-row';
      const key = `${storage}:${node.id}`;
      const open = expanded.has(key);
      const toggle = button('', () => {
        if (!expanded.delete(key)) expanded.add(key);
        render();
      });
      toggle.classList.add('manatos-favored-list-name');
      toggle.dataset['favoredListToggle'] = key;
      toggle.setAttribute('aria-expanded', String(open));
      const chevron = glyph(open ? 'bi-chevron-down' : 'bi-chevron-right');
      chevron.classList.add('manatos-favored-list-chevron');
      const caption = document.createElement('span');
      caption.textContent = node.name;
      toggle.append(chevron, glyph(open ? 'bi-folder2-open' : 'bi-folder2'), caption);
      row.append(toggle);
      if (writable) {
        const edit = button(label('FavoredListEditFolder'), () => editFolder(node.id), 'bi-pencil');
        edit.classList.add('manatos-favored-list-icon');
        edit.dataset['favoredListToggle'] = `edit-folder-${node.id}`;
        edit.setAttribute('aria-label', `${edit.title} (${node.name})`);
        row.prepend(moveButton(node.id, node.parentId, node.name, storage));
        row.append(edit);
        enableDrag(row, node, true, storage);
      }
      item.append(row);
      if (open) item.append(renderTree(nodes, node.id, writable, storage, bookmark));
      tree.append(item);
    }
    return tree;
  }

  return { render: renderTree, expandAncestors, clearDrag, dropTarget, enableDrag };
}
