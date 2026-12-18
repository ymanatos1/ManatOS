import {
  uiEntryRelatedCollection,
  uiEntryRelatedViews,
  uiEntryRelatedListProjection,
  uiEntryRelatedLocalPage,
  uiEntryMergeReferences,
  uiEntryHideEmptyRelatedToolbarActions,
  uiRelatedMultiViewOwner,
  type UiEntryLevel,
} from '@manatos/shared-ui';
import { resolveMetadataText, type MetadataLanguage } from '@manatos/shared/modern';
import { emitEntryChildIntent } from './EntryChildIntent.js';
import { EjsTransientMenus } from '../../runtime/transient-menu.js';
import {
  reconcileChoiceItems,
  updateChoiceLabel,
  revealChoiceLabels,
} from '../common/ChoicePresentation.js';
import {
  renderRelatedList,
  updateRelatedList,
  isRelatedListCompatible,
  bindEmbeddedListIntents,
  updateRelatedListLoading,
  type EmbeddedListIntent,
  type RelatedListPresentation,
} from '../list/EmbeddedList.js';
import {
  disposeExpandableList,
  isExpandableList,
  renderExpandableList,
  updateExpandableList,
} from '../list/ExpandableList.js';
import {
  renderMultiViewExpandableList,
  updateMultiViewExpandableList,
  disposeMultiViewExpandableList,
} from '../list/MultiViewExpandableList.js';

type RelatedResource = NonNullable<UiEntryLevel['data']['relatedCollections']>[string] | undefined;
interface RelatedSnapshot {
  readonly owner: string;
  readonly resource: RelatedResource;
  readonly language: MetadataLanguage;
  readonly entryView: string;
  readonly view: string;
  readonly viewSignature: string;
  readonly references: UiEntryLevel['data']['references'];
  readonly parentLoading: boolean;
  readonly inspectorAllowed: boolean;
}
interface RelatedContext {
  readonly level: UiEntryLevel;
  readonly entityKey: string;
  readonly language: MetadataLanguage;
  readonly inspectorAllowed: boolean;
  readonly runtime?: import('@manatos/shared-ui').UiRuntimeCatalogue;
}

const relatedPresentation = new WeakMap<HTMLElement, RelatedSnapshot>();
/** Failed local presentations retry on new canonical inputs or explicit Retry, not every Field paint. */
const relatedFailures = new WeakMap<
  HTMLElement,
  Pick<RelatedSnapshot, 'owner' | 'resource' | 'language' | 'entryView' | 'references'>
>();
const relatedContexts = new WeakMap<HTMLElement, RelatedContext>();
const relatedParentBindings = new WeakMap<HTMLElement, () => void>();
const relatedListBindings = new WeakMap<HTMLElement, () => void>();
const text = (language: MetadataLanguage, key: string): string =>
  resolveMetadataText(`@CM.${key}`, language);

function directChild(parent: HTMLElement, selector: string): HTMLElement | null {
  return (
    Array.from(parent.children).find(
      (child): child is HTMLElement => child instanceof HTMLElement && child.matches(selector),
    ) ?? null
  );
}

/** The parent owns only its own View/status/Retry actions. */
export function bindRelatedIntents(mount: HTMLElement): void {
  if (relatedParentBindings.has(mount)) return;
  const onClick = (event: MouseEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const key = mount.dataset['entryRelated'] ?? '';
    if (relatedContexts.get(mount)?.level.data.relatedCollections?.[key]?.loading) {
      event.preventDefault();
      return;
    }
    const retryPresentation = target.closest<HTMLButtonElement>(
      '[data-entry-related-presentation-retry]',
    );
    if (retryPresentation && mount.contains(retryPresentation)) {
      event.preventDefault();
      const context = relatedContexts.get(mount);
      if (context) {
        relatedFailures.delete(mount);
        relatedPresentation.delete(mount);
        updateRelatedMount(mount, context);
      }
      return;
    }
    const inspect = target.closest<HTMLButtonElement>('[data-entry-related-inspect]');
    if (inspect && mount.contains(inspect)) {
      if (
        relatedContexts.get(mount)?.inspectorAllowed &&
        relatedContexts.get(mount)?.level.data.relatedCollections?.[key]
      ) {
        event.preventDefault();
        emitEntryChildIntent(mount, { kind: 'related-inspect', key });
      }
      return;
    }
    const trigger = target.closest<HTMLButtonElement>('[data-entry-related-view-trigger]');

    if (trigger && mount.contains(trigger)) {
      const overlays = EjsTransientMenus.forDocument(mount.ownerDocument);
      const menu = overlays.panelFor(mount, '.manatos-entry-related-view-menu');
      if (menu && !trigger.disabled) {
        if (overlays.isOpen(menu)) overlays.close();
        else {
          revealChoiceLabels(menu);
          // Menu options are portaled outside the mount: bind to their own menu,
          // and dispose this listener with the existing transient-menu lifetime.
          const onOptionClick = (selection: MouseEvent): void => {
            const target = selection.target;
            if (!(target instanceof Element)) return;
            const option = target.closest<HTMLButtonElement>('[data-entry-related-view-option]');
            if (!option || !menu.contains(option)) return;
            selection.preventDefault();
            overlays.close();
            if (relatedContexts.get(mount)?.level.data.relatedCollections?.[key]?.loading) return;
            emitEntryChildIntent(mount, {
              kind: 'related-view',
              key,
              view: option.dataset['entryRelatedViewOption'] ?? '',
            });
          };
          menu.addEventListener('click', onOptionClick);
          overlays.open(menu, trigger, mount, () => {
            menu.removeEventListener('click', onOptionClick);
            menu.hidden = true;
            trigger.setAttribute('aria-expanded', 'false');
          });
          if (!overlays.isOpen(menu)) menu.removeEventListener('click', onOptionClick);
        }
        trigger.setAttribute('aria-expanded', String(overlays.isOpen(menu)));
      }
      return;
    }
    const retry = target.closest<HTMLElement>('[data-entry-related-retry]');
    if (retry && mount.contains(retry)) {
      event.preventDefault();
      emitEntryChildIntent(mount, {
        kind: 'related-retry',
        key: mount.dataset['entryRelated'] ?? '',
      });
      return;
    }
    const refresh = target.closest<HTMLElement>('[data-entry-related-refresh]');
    if (refresh && mount.contains(refresh)) {
      event.preventDefault();
      emitEntryChildIntent(mount, {
        kind: 'related-refresh',
        key: mount.dataset['entryRelated'] ?? '',
      });
    }
  };
  mount.addEventListener('click', onClick);
  relatedParentBindings.set(mount, () => mount.removeEventListener('click', onClick));
}

/** One disposer per live embedded List root. */
export function disposeRelatedListIntents(scope: ParentNode): void {
  if (scope instanceof HTMLElement && scope.matches('.manatos-multi-view-expandable'))
    disposeMultiViewExpandableList(scope);
  for (const root of scope.querySelectorAll<HTMLElement>('.manatos-multi-view-expandable'))
    disposeMultiViewExpandableList(root);
  const roots =
    scope instanceof HTMLElement && scope.matches('.manatos-list-embedded')
      ? [scope]
      : Array.from(scope.querySelectorAll<HTMLElement>('.manatos-list-embedded'));
  for (const root of roots) {
    relatedListBindings.get(root)?.();
    relatedListBindings.delete(root);
    disposeExpandableList(root);
  }
}

/** Dispose parent and child listeners before host remount or destruction. */
export function disposeEntryRelatedCollections(scope: ParentNode): void {
  disposeRelatedListIntents(scope);
  const mounts =
    scope instanceof HTMLElement && scope.matches('[data-entry-related]')
      ? [scope]
      : Array.from(scope.querySelectorAll<HTMLElement>('[data-entry-related]'));
  for (const mount of mounts) {
    EjsTransientMenus.forDocument(mount.ownerDocument).closeOwned(mount);
    relatedParentBindings.get(mount)?.();
    relatedParentBindings.delete(mount);
    relatedContexts.delete(mount);
    relatedPresentation.delete(mount);
    relatedFailures.delete(mount);
  }
}

/** Translate child semantic intents into the canonical Entry transport. */
export function bindRelatedListIntents(mount: HTMLElement, root: HTMLElement): void {
  if (relatedListBindings.has(root)) return;
  const key = mount.dataset['entryRelated'] ?? '';
  const dispose = bindEmbeddedListIntents(root, (intent: EmbeddedListIntent) => {
    if (
      !mount.contains(root) ||
      relatedContexts.get(mount)?.level.data.relatedCollections?.[key]?.loading
    )
      return;
    switch (intent.kind) {
      case 'page':
        emitEntryChildIntent(mount, { kind: 'related-page', key, action: intent.action });
        break;
      case 'sort':
        emitEntryChildIntent(mount, { kind: 'related-sort', key, field: intent.field });
        break;
      case 'size':
        emitEntryChildIntent(mount, { kind: 'related-size', key, size: intent.size });
        break;
      case 'open':
        emitEntryChildIntent(mount, { kind: 'related-open', key, id: intent.id });
        break;
    }
  });
  relatedListBindings.set(root, dispose);
}

/** Only the RelatedCollection owner manipulates its Header controls. */
function buildRelatedHeader(
  mount: HTMLElement,
  collection: NonNullable<ReturnType<typeof uiEntryRelatedCollection>>,
  views: ReturnType<typeof uiEntryRelatedViews>,
  view: ReturnType<typeof uiEntryRelatedViews>[number],
  resource: RelatedResource,
  language: MetadataLanguage,
  inspectorAllowed: boolean,
): HTMLElement {
  const key = mount.dataset['entryRelated'] ?? '';
  const header = mount.ownerDocument.createElement('header');
  header.className = 'manatos-entry-related-header';
  const icon = mount.ownerDocument.createElement('i');
  if (collection.icon) {
    icon.className = `bi bi-${collection.icon}`;
    icon.setAttribute('aria-hidden', 'true');
    header.append(icon);
  }
  const title = mount.ownerDocument.createElement('strong');
  title.textContent = resolveMetadataText(collection.label, language);
  header.append(title);
  const selector = mount.ownerDocument.createElement('div');
  selector.className = 'manatos-entry-related-views';
  const trigger = mount.ownerDocument.createElement('button');
  trigger.type = 'button';
  trigger.className = 'manatos-list-btn';
  trigger.dataset['entryRelatedViewTrigger'] = key;
  trigger.disabled = !!collection.multiView || !resource || resource.loading;
  // The shared loaded-empty rule controls View only, never header Refresh.
  trigger.hidden = !!collection.multiView || uiEntryHideEmptyRelatedToolbarActions(resource);
  selector.hidden = trigger.hidden;
  trigger.title = text(language, 'View');
  trigger.setAttribute('aria-label', trigger.title);
  trigger.setAttribute('aria-expanded', 'false');
  const triggerIcon = mount.ownerDocument.createElement('i');
  triggerIcon.className = 'bi bi-grid';
  triggerIcon.setAttribute('aria-hidden', 'true');
  trigger.append(triggerIcon);
  const menu = mount.ownerDocument.createElement('div');
  menu.className = 'manatos-entry-related-view-menu manatos-uis-view-menu';
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  for (const candidate of collection.multiView ? [] : views) {
    const option = mount.ownerDocument.createElement('button');
    option.type = 'button';
    option.dataset['entryRelatedViewOption'] = candidate.key;
    option.dataset['choiceKey'] = candidate.key;
    option.dataset['entryRelatedKey'] = key;
    option.className = 'manatos-uis-view-option';
    option.setAttribute('role', 'menuitemradio');
    option.setAttribute('aria-checked', String(candidate.key === view.key));
    const check = mount.ownerDocument.createElement('i');
    check.className = 'bi bi-check-lg manatos-uis-view-check';
    check.setAttribute('aria-hidden', 'true');
    const optionLabel = mount.ownerDocument.createElement('span');
    optionLabel.textContent = candidate.label;
    option.append(check, optionLabel);
    menu.append(option);
  }
  selector.append(trigger, menu);
  const refresh = mount.ownerDocument.createElement('button');
  refresh.type = 'button';
  refresh.className = 'manatos-list-btn manatos-entry-related-refresh';
  refresh.dataset['entryRelatedRefresh'] = key;
  refresh.disabled = !resource || resource.loading;
  refresh.title = text(language, 'RefreshRelatedEntries');
  refresh.setAttribute('aria-label', text(language, 'RefreshRelatedEntries'));
  const refreshIcon = mount.ownerDocument.createElement('i');
  refreshIcon.className = 'bi bi-arrow-clockwise';
  refreshIcon.setAttribute('aria-hidden', 'true');
  refresh.append(refreshIcon);
  const tools = mount.ownerDocument.createElement('div');
  tools.className = 'manatos-entry-related-tools';
  tools.append(refresh, selector);
  header.append(tools);
  if (inspectorAllowed && resource) {
    const inspect = mount.ownerDocument.createElement('button');
    inspect.type = 'button';
    inspect.className = 'manatos-list-btn';
    inspect.dataset['entryRelatedInspect'] = key;
    inspect.title = text(language, 'FieldToolInspect');
    inspect.setAttribute('aria-label', inspect.title);
    const inspectIcon = mount.ownerDocument.createElement('i');
    inspectIcon.className = 'bi bi-bug';
    inspectIcon.setAttribute('aria-hidden', 'true');
    inspect.append(inspectIcon);
    tools.append(inspect);
  }
  return header;
}

/** Keep the existing View menu and focus while refreshing its translated controls. */
function updateRelatedHeader(current: HTMLElement, next: HTMLElement): void {
  const title = current.querySelector('strong');
  const nextTitle = next.querySelector('strong');
  if (title && nextTitle) title.textContent = nextTitle.textContent;
  const icon = directChild(current, 'i');
  const nextIcon = directChild(next, 'i');
  if (icon && nextIcon) icon.className = nextIcon.className;
  else if (icon && !nextIcon) icon.remove();
  else if (!icon && nextIcon) current.prepend(nextIcon);
  const currentRefresh = current.querySelector<HTMLButtonElement>('[data-entry-related-refresh]');
  const nextRefresh = next.querySelector<HTMLButtonElement>('[data-entry-related-refresh]');
  if (currentRefresh && nextRefresh) {
    currentRefresh.disabled = nextRefresh.disabled;
    currentRefresh.hidden = nextRefresh.hidden;
    currentRefresh.title = nextRefresh.title;
    currentRefresh.setAttribute('aria-label', nextRefresh.getAttribute('aria-label') ?? '');
    const currentLabel = Array.from(currentRefresh.childNodes).find(
      (node) => node.nodeType === Node.TEXT_NODE,
    );
    const nextLabel = Array.from(nextRefresh.childNodes).find(
      (node) => node.nodeType === Node.TEXT_NODE,
    );
    if (currentLabel && nextLabel) currentLabel.textContent = nextLabel.textContent;
  }
  const currentTrigger = current.querySelector<HTMLButtonElement>(
    '[data-entry-related-view-trigger]',
  );
  const nextTrigger = next.querySelector<HTMLButtonElement>('[data-entry-related-view-trigger]');
  if (currentTrigger && nextTrigger) {
    currentTrigger.disabled = nextTrigger.disabled;
    currentTrigger.hidden = nextTrigger.hidden;
    currentTrigger.parentElement?.toggleAttribute('hidden', nextTrigger.hidden);
    currentTrigger.title = nextTrigger.title;
    currentTrigger.setAttribute('aria-label', nextTrigger.getAttribute('aria-label') ?? '');
    if (nextTrigger.disabled) currentTrigger.setAttribute('aria-expanded', 'false');
    const currentLabel = Array.from(currentTrigger.childNodes).find(
      (node) => node.nodeType === Node.TEXT_NODE,
    );
    const nextLabel = Array.from(nextTrigger.childNodes).find(
      (node) => node.nodeType === Node.TEXT_NODE,
    );
    if (currentLabel && nextLabel) currentLabel.textContent = nextLabel.textContent;
  }
  const currentInspect = current.querySelector<HTMLButtonElement>('[data-entry-related-inspect]');
  const nextInspect = next.querySelector<HTMLButtonElement>('[data-entry-related-inspect]');
  if (currentInspect && !nextInspect) currentInspect.remove();
  else if (!currentInspect && nextInspect)
    directChild(current, '.manatos-entry-related-tools')?.append(nextInspect);
  else if (currentInspect && nextInspect) {
    currentInspect.title = nextInspect.title;
    currentInspect.setAttribute('aria-label', nextInspect.getAttribute('aria-label') ?? '');
  }
  const overlays = EjsTransientMenus.forDocument(current.ownerDocument);
  const owner = current.closest<HTMLElement>('[data-entry-related]') ?? current;
  if (nextTrigger?.disabled || nextTrigger?.hidden) overlays.closeOwned(owner);
  const currentMenu = overlays.panelFor(owner, '.manatos-entry-related-view-menu');
  const nextMenu = next.querySelector<HTMLElement>('.manatos-entry-related-view-menu');
  if (currentMenu && nextMenu) {
    if (nextTrigger?.disabled || nextTrigger?.hidden) currentMenu.hidden = true;
    const localize = overlays.isOpen(currentMenu);
    reconcileChoiceItems(
      currentMenu,
      Array.from(nextMenu.children) as HTMLButtonElement[],
      (option) => option.dataset['entryRelatedViewOption'] ?? '',
      (option, old) => {
        if (!old) return option;
        const oldLabel = old.querySelector<HTMLElement>('span');
        const nextLabel = option.querySelector('span');
        if (oldLabel && nextLabel)
          updateChoiceLabel(oldLabel, nextLabel.textContent ?? '', localize);
        old.setAttribute('aria-checked', option.getAttribute('aria-checked') ?? 'false');
        return old;
      },
    );
  }
}

function appendStatus(
  mount: HTMLElement,
  language: MetadataLanguage,
  message: string,
  kind: 'empty' | 'loading' | 'error',
  retry: 'api' | 'presentation' | null = null,
): HTMLElement[] {
  const info = mount.ownerDocument.createElement('p');
  info.dataset['entryRelatedStatus'] = kind;
  info.className = kind === 'error' ? 'manatos-entry-related-error' : 'manatos-entry-related-empty';
  info.textContent = message;
  if (kind === 'error') info.setAttribute('role', 'alert');
  if (kind === 'loading') info.setAttribute('role', 'status');
  if (!retry) return [info];
  const button = mount.ownerDocument.createElement('button');
  button.type = 'button';
  button.className = 'manatos-list-btn';
  const intentAttribute = retry === 'api' ? 'entryRelatedRetry' : 'entryRelatedPresentationRetry';
  button.dataset[intentAttribute] = mount.dataset['entryRelated'] ?? '';
  button.textContent = text(language, 'Retry');
  return [info, button];
}

/** A local presentation failure must never affect authoritative Entry CTX or sibling mounts. */
function showRelatedPresentationFailure(
  mount: HTMLElement,
  language: MetadataLanguage,
  loading: boolean,
): void {
  EjsTransientMenus.forDocument(mount.ownerDocument).closeOwned(mount);
  disposeRelatedListIntents(mount);
  relatedPresentation.delete(mount);
  const status = appendStatus(
    mount,
    language,
    text(language, 'OperationNotCompleted'),
    'error',
    'presentation',
  );
  if (loading) {
    for (const item of status) {
      if (item instanceof HTMLButtonElement) item.disabled = true;
    }
  }
  mount.replaceChildren(...status);
}

function updateRelatedMount(mount: HTMLElement, context: RelatedContext): void {
  const { level, entityKey, language, inspectorAllowed, runtime } = context;
  const owner = uiRelatedMultiViewOwner(
    level.control?.instanceId ?? '',
    mount.dataset['entryRelated'] ?? '',
  );
  const resource = level.data.relatedCollections?.[mount.dataset['entryRelated'] ?? ''];
  const failed = relatedFailures.get(mount);
  if (
    failed &&
    failed.owner === owner &&
    failed.resource === resource &&
    failed.language === language &&
    failed.entryView === level.state.entry.uiViewKey &&
    failed.references === level.data.references
  )
    return;
  relatedFailures.delete(mount);
  try {
    const key = mount.dataset['entryRelated'] ?? '';
    const collection = uiEntryRelatedCollection(
      entityKey,
      key,
      level.state.entry.uiViewKey,
      runtime,
    );
    if (!collection) {
      EjsTransientMenus.forDocument(mount.ownerDocument).closeOwned(mount);
      disposeRelatedListIntents(mount);
      relatedPresentation.delete(mount);
      mount.replaceChildren(
        ...appendStatus(mount, language, text(language, 'OperationNotCompleted'), 'empty'),
      );
      return;
    }
    const views = uiEntryRelatedViews(collection, language, runtime);
    const selected = resource?.viewKey ?? collection.relatedListView ?? views[0]?.key;
    const view =
      views.find((candidate) => candidate.key === selected) ??
      (collection.multiView ? views[0] : undefined);
    if (!view) {
      if (resource && views[0]) {
        EjsTransientMenus.forDocument(mount.ownerDocument).closeOwned(mount);
        // Reject stale actions before requesting canonical View normalization.
        disposeRelatedListIntents(mount);
        relatedPresentation.delete(mount);
        mount.replaceChildren(
          ...appendStatus(mount, language, text(language, 'Loading'), 'loading'),
        );
        emitEntryChildIntent(mount, { kind: 'related-view', key, view: views[0].key });
        return;
      }
      EjsTransientMenus.forDocument(mount.ownerDocument).closeOwned(mount);
      disposeRelatedListIntents(mount);
      relatedPresentation.delete(mount);
      mount.replaceChildren(
        ...appendStatus(mount, language, text(language, 'OperationNotCompleted'), 'empty'),
      );
      return;
    }
    const viewSignature = JSON.stringify([
      collection.label,
      collection.icon,
      collection.multiView,
      collection.nestedRows,
      views.map((option) => [
        option.key,
        option.label,
        option.layout,
        option.emptyText,
        option.columns,
      ]),
    ]);
    const previous = relatedPresentation.get(mount);
    if (
      previous &&
      previous.owner === owner &&
      previous.resource === resource &&
      previous.language === language &&
      previous.entryView === level.state.entry.uiViewKey &&
      previous.view === view.key &&
      previous.viewSignature === viewSignature &&
      previous.references === level.data.references &&
      previous.parentLoading === level.state.entry.loading &&
      previous.inspectorAllowed === inspectorAllowed
    )
      return;

    const header = buildRelatedHeader(
      mount,
      collection,
      views,
      view,
      resource,
      language,
      inspectorAllowed,
    );
    let status: HTMLElement[] = [];
    let presentation: RelatedListPresentation | null = null;
    if (!resource || (resource.error && !resource.rows.length)) {
      status = resource?.error
        ? appendStatus(
            mount,
            language,
            resource.error,
            'error',
            resource.retryable === false ? null : 'api',
          )
        : appendStatus(mount, language, text(language, 'Loading'), 'loading');
    } else {
      if (resource.error)
        status = appendStatus(
          mount,
          language,
          resource.error,
          'error',
          resource.retryable === false ? null : 'api',
        );
      else if (resource.loading)
        status = appendStatus(
          mount,
          language,
          text(language, resource.rows.length ? 'Refreshing' : 'Loading'),
          'loading',
        );
      if (!collection.multiView) {
        const paging = uiEntryRelatedLocalPage(resource.rows, view, resource);
        const projected = uiEntryRelatedListProjection(view, paging.rows, language);
        presentation = {
          entityKey: collection.relatedEntityKey ?? collection.entityKey,
          language,
          columns: projected.columns,
          rows: projected.rows,
          emptyText:
            resource.complete === false
              ? text(language, 'RelatedCollectionIncomplete')
              : view.emptyText,
          references: uiEntryMergeReferences(level.data.references, resource.references),
          runtime,
          paging,
          ...(collection.rowViewVisible === false ? { rowViewVisible: false } : {}),
          viewLayout: view.layout,
          loading: resource.loading,
          sortField: resource.sortField,
          sortDirection: resource.sortDirection,
        };
      }
    }

    if (resource?.loading) {
      for (const item of status) {
        if (item instanceof HTMLButtonElement) item.disabled = true;
      }
    }
    const currentHeader = directChild(mount, 'header');
    if (currentHeader) updateRelatedHeader(currentHeader, header);
    else mount.prepend(header);
    const liveHeader = currentHeader ?? header;
    const currentList = directChild(mount, '.manatos-list-embedded');
    const currentMulti = directChild(mount, '.manatos-multi-view-expandable');
    let modeSelector = directChild(liveHeader, '[data-related-mode-selector]');
    let liveList: HTMLElement | null = null;
    if (collection.multiView && resource && (!resource.error || resource.rows.length)) {
      if (currentList) {
        disposeRelatedListIntents(currentList);
        currentList.remove();
      }
      if (!modeSelector) {
        modeSelector = mount.ownerDocument.createElement('div');
        modeSelector.dataset['relatedModeSelector'] = '';
        liveHeader.insertBefore(
          modeSelector,
          directChild(liveHeader, '.manatos-entry-related-tools'),
        );
      }
      const options = {
        collection,
        rows: resource.rows,
        owner,
        language,
        runtime,
        complete: resource.complete,
        loading: resource.loading,
        parentLoading: level.state.entry.loading,
        references: uiEntryMergeReferences(level.data.references, resource.references),
        onOpen: (id: string) => emitEntryChildIntent(mount, { kind: 'related-open', key, id }),
      };
      if (currentMulti) {
        updateMultiViewExpandableList(currentMulti, options);
        liveList = currentMulti;
      } else liveList = renderMultiViewExpandableList(options, mount.ownerDocument, modeSelector);
    } else {
      if (currentMulti) {
        disposeMultiViewExpandableList(currentMulti);
        currentMulti.remove();
      }
      modeSelector?.remove();
      const nestedRows = collection.nestedRows;
      const compatible =
        currentList !== null &&
        isRelatedListCompatible(currentList) &&
        isExpandableList(currentList) === Boolean(nestedRows);
      // Ordinary Related Entries and Expandable Related Entries keep their existing List owner.
      if (presentation && compatible && currentList) {
        if (nestedRows) updateExpandableList(currentList, { ...presentation, nestedRows });
        else updateRelatedList(currentList, presentation);
        liveList = currentList;
      } else if (presentation) {
        liveList = nestedRows
          ? renderExpandableList({ ...presentation, nestedRows }, mount.ownerDocument)
          : renderRelatedList(presentation, mount.ownerDocument);
      }
      if (currentList && currentList !== liveList) {
        disposeRelatedListIntents(currentList);
        currentList.remove();
      }
    }
    for (const child of Array.from(mount.children)) {
      if (child !== liveHeader && child !== liveList) child.remove();
    }
    if (liveList) {
      if (liveList.parentElement !== mount) mount.append(liveList);
      for (const item of status) mount.insertBefore(item, liveList);
      if (presentation && !collection.multiView) {
        bindRelatedListIntents(mount, liveList);
        updateRelatedListLoading(
          liveList,
          presentation.loading && !level.state.entry.loading,
          language,
        );
      }
    } else mount.append(...status);
    relatedPresentation.set(mount, {
      owner,
      resource,
      language,
      entryView: level.state.entry.uiViewKey,
      view: view.key,
      viewSignature,
      references: level.data.references,
      parentLoading: level.state.entry.loading,
      inspectorAllowed,
    });
  } catch {
    relatedFailures.set(mount, {
      owner,
      resource,
      language,
      entryView: level.state.entry.uiViewKey,
      references: level.data.references,
    });
    showRelatedPresentationFailure(mount, language, resource?.loading === true);
  }
}

/** Keep independent related mounts isolated; one failed presentation cannot block siblings. */
export function updateEntryRelatedCollections(
  panel: HTMLElement,
  level: UiEntryLevel,
  entityKey: string,
  language: MetadataLanguage,
  inspectorAllowed = false,
  runtime?: import('@manatos/shared-ui').UiRuntimeCatalogue,
): void {
  for (const mount of panel.querySelectorAll<HTMLElement>('[data-entry-related]')) {
    bindRelatedIntents(mount);
    const context = { level, entityKey, language, inspectorAllowed, runtime };
    relatedContexts.set(mount, context);
    updateRelatedMount(mount, context);
  }
}
