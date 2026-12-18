import { resolveMetadataText } from '@manatos/shared/modern';
import {
  mountUiMultiViewSelector,
  UiMultiViewExpandableList,
  type UiFieldReferences,
  type UiMultiViewExpandableInput,
} from '@manatos/shared-ui';
import { bindEmbeddedListIntents, updateRelatedListLoading } from './EmbeddedList.js';
import {
  disposeExpandableList,
  renderExpandableList,
  updateExpandableList,
} from './ExpandableList.js';

export interface MultiViewExpandableListOptions extends UiMultiViewExpandableInput {
  readonly references: UiFieldReferences;
  readonly parentLoading?: boolean;
  readonly onOpen?: (id: string) => void;
}

interface Mount {
  readonly owner: UiMultiViewExpandableList;
  readonly selector: ReturnType<typeof mountUiMultiViewSelector>;
  readonly body: HTMLElement;
  options: MultiViewExpandableListOptions;
  list?: HTMLElement;
  identity?: string;
  disposeIntents?: () => void;
}
const mounts = new WeakMap<HTMLElement, Mount>();

function retire(mount: Mount): void {
  mount.disposeIntents?.();
  if (mount.list) {
    disposeExpandableList(mount.list);
    mount.list.remove();
  }
  delete mount.list;
  delete mount.identity;
  delete mount.disposeIntents;
}

function showFailure(mount: Mount): void {
  retire(mount);
  mount.selector.update(null);
  const status = mount.body.ownerDocument.createElement('p');
  status.setAttribute('role', 'alert');
  status.textContent = resolveMetadataText('@CM.OperationNotCompleted', mount.options.language);
  mount.body.replaceChildren(status);
}

function paint(mount: Mount): void {
  try {
    paintCurrent(mount);
  } catch {
    // Native presentation failures never change the Entry or leave stale content visible.
    mount.owner.dispose();
    showFailure(mount);
  }
}

function paintCurrent(mount: Mount): void {
  const view = mount.owner.presentation;
  const { language, references, runtime, parentLoading } = mount.options;
  mount.selector.update(view?.selector ?? null);
  if (!view) {
    showFailure(mount);
    return;
  }
  const presentation = {
    ...view.list,
    nestedRows: view.nestedRows,
    entityKey: view.entityKey,
    language,
    references,
    runtime,
    emptyText: view.emptyText,
    paging: view.paging,
    rowViewVisible: view.rowViewVisible,
    viewLayout: view.view.layout,
    loading: view.selector.disabled,
    sortField: view.state.sortField,
    sortDirection: view.state.sortDirection,
  };
  if (mount.identity !== view.identity || !mount.list) {
    retire(mount);
    const list = renderExpandableList(presentation, mount.body.ownerDocument);
    mount.list = list;
    mount.identity = view.identity;
    mount.body.replaceChildren(list);
    mount.disposeIntents = bindEmbeddedListIntents(list, (intent) => {
      const current = mount.owner.presentation;
      if (
        mount.list !== list ||
        !list.isConnected ||
        list.closest('[inert], [hidden]') ||
        !current ||
        current.selector.disabled
      )
        return;
      if (intent.kind === 'open') {
        if (current.rowViewVisible) mount.options.onOpen?.(intent.id);
        return;
      }
      const next =
        intent.kind === 'sort'
          ? mount.owner.page('sort', intent.field)
          : intent.kind === 'size'
            ? mount.owner.page('size', intent.size)
            : mount.owner.page(intent.action);
      if (next !== current) paint(mount);
    });
  } else updateExpandableList(mount.list, presentation);
  updateRelatedListLoading(mount.list, view.selector.disabled && !parentLoading, language);
}

/** A third-level native composition. The optional selector host lets an owning panel
 * put the radios in its existing header; the component still owns their lifecycle. */
export function renderMultiViewExpandableList(
  options: MultiViewExpandableListOptions,
  document: Document,
  selectorHost?: HTMLElement,
): HTMLElement {
  const root = document.createElement('div');
  root.className = 'manatos-multi-view-expandable';
  const header = selectorHost ?? document.createElement('div');
  if (!selectorHost) root.append(header);
  const body = document.createElement('div');
  root.append(body);
  const owner = new UiMultiViewExpandableList();
  const mount: Mount = {
    owner,
    options,
    body,
    selector: mountUiMultiViewSelector(header, (key) => {
      if (!root.isConnected || root.closest('[inert], [hidden]')) return;
      const previous = owner.presentation;
      if (owner.select(key) !== previous) paint(mount);
    }),
  };
  mounts.set(root, mount);
  updateMultiViewExpandableList(root, options);
  return root;
}

export function updateMultiViewExpandableList(
  root: HTMLElement,
  options: MultiViewExpandableListOptions,
): void {
  const mount = mounts.get(root);
  if (!mount) throw new Error('Incompatible multi-view Expandable List root.');
  mount.options = options;
  mount.owner.update({ ...options, loading: options.loading || options.parentLoading });
  paint(mount);
}

export function disposeMultiViewExpandableList(root: HTMLElement): void {
  const mount = mounts.get(root);
  if (!mount) return;
  retire(mount);
  mount.selector.dispose();
  mount.owner.dispose();
  mounts.delete(root);
}
