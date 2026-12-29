import {
  FAVORED_LIST_VISIBILITY_ENUM,
  MANATOS_COMPANY,
  createEnumsContext,
  resolveMetadataText,
  visibleFavoredListTree,
  type FavoredListTreeNode,
  type MetadataLanguage,
  type SharedFavoredListSummary,
  type SharedFavoredListLibrary,
  type SharedFavoredListFolderCommand,
  type FavoredListFilterPreset,
  type SysBOEnumItemMetadata,
} from '@manatos/shared/modern';
import { uiBrowserUuid } from '../../browser/browser-uuid.js';
import { createUiTransientPanel, type UiPanelOverlayLauncher } from '../panels/TransientPanel.js';
import { createUiFavoredListTree } from './FavoredListTree.js';
import {
  createUiFavoredListEditor,
  type BookmarkDestination,
  type ProjectChoice,
} from './FavoredListEditor.js';
import type { Ctx2UiListRuntime } from './Ctx2ListRuntime.js';
import { UiSurfaceResourceFailure } from '../../runtime/surface/resource-port.js';
import {
  renderUiListSuperFilterGroups,
  uiListHasActiveSuperFilters,
  uiListSuperFilterPresentation,
  uiListSuperFiltersHelp,
  type UiListSuperFilterGroup,
} from './ListSuperFilters.js';
import {
  UiFavoredListNameConflict,
  UiFavoredListTransferConflict,
  UiFavoredListStore,
  type UiFavoredList,
  type UiFavoredListLibrary,
  type UiFavoredListOnlineSource,
  type UiFavoredListPublication,
} from './favored-list-store.js';
import {
  uiFavoredListFolderChoices,
  uiFavoredListFolderPath,
  UiFavoredListFolderConflict,
  type UiFavoredListBookmarkNode,
  type UiFavoredListPlacement,
} from './favored-list-folders.js';

export const UI_FAVORED_LIST_PANEL_WIDTH = 540;

type LocalChoice = UiFavoredList &
  UiFavoredListBookmarkNode & { readonly platformId: string | null };
type FavoredListChoice = LocalChoice | SharedFavoredListSummary;
type BrowseData = {
  entries: readonly SharedFavoredListSummary[];
  libraries?: readonly UiFavoredListLibrary[];
  onlineLibraries?: readonly SharedFavoredListLibrary[];
};
type FolderStorage = 'local' | 'online';
type BookmarkEditorMode = 'save' | 'edit';
type FolderDraft = {
  storage: FolderStorage;
  id?: string;
  name: string;
  parentId: string | null;
  returnTo: 'browse' | BookmarkEditorMode;
};

/** Shared browser control. Each host supplies its native List owner and menu placement. */
export function mountUiFavoredLists(
  host: HTMLElement,
  runtime: Ctx2UiListRuntime,
  openMenu: UiPanelOverlayLauncher,
  initialLanguage: MetadataLanguage,
) {
  const document = host.ownerDocument;
  const superFiltersId = `manatos-favored-filters-${uiBrowserUuid()}`;
  let language = initialLanguage;
  const label = (key: string) => resolveMetadataText(`@UIS.${key}`, language);
  let mode: BookmarkEditorMode | 'browse' | 'folder' | 'move' | null = null;
  let edited: FavoredListChoice | undefined;
  let entries: readonly SharedFavoredListSummary[] = [];
  let libraries: readonly UiFavoredListLibrary[] = [];
  let onlineLibraries: readonly SharedFavoredListLibrary[] = [];
  let editingFolder: FolderDraft | undefined;
  let moving: { id: string; parentId: string | null; storage: FolderStorage } | undefined;
  let confirmFolderDeletion = false;
  let sharedTab = false;
  let releaseSuperFilters: (() => void) | undefined;
  let projects: readonly ProjectChoice[] | null = null;
  let showSharing = false;
  let bookmarkConfirmation: { id: string; action: 'withdraw' | 'keep-local' } | undefined;
  let store: UiFavoredListStore | undefined;
  let revision = 0;
  let busy = false;
  let loading = false;
  let error: string | undefined;
  const selectedPlatforms = new Set<string | null>();
  const excludedVisibilities = new Set<string>();
  const activePlatform = () => runtime.favoredListScope()?.platformId ?? null;
  const localLibrary = () => libraries.find(({ platformId }) => platformId === activePlatform());
  const localNodes = () => localLibrary()?.nodes ?? [];
  const onlineLibrary = () =>
    onlineLibraries.find((library) => library.owned && library.platformId === activePlatform());
  const folderNodes = (storage: FolderStorage): readonly FavoredListTreeNode[] =>
    storage === 'local' ? localNodes() : (onlineLibrary()?.nodes ?? []);
  const libraryFor = (storage: FolderStorage) =>
    storage === 'local' ? localLibrary() : onlineLibrary();
  const editorStorage = (): FolderStorage =>
    bookmarkDraft.visibility === 'local' ? 'local' : 'online';

  function glyph(icon: string): HTMLElement {
    const element = document.createElement('i');
    element.className = `bi ${icon}`;
    element.setAttribute('aria-hidden', 'true');
    return element;
  }

  function button(caption: string, action?: () => void, icon?: string): HTMLButtonElement {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'manatos-list-btn';
    if (icon) {
      element.append(glyph(icon));
      element.title = caption;
      element.setAttribute('aria-label', caption);
    } else element.textContent = caption;
    if (action) element.addEventListener('click', action);
    return element;
  }

  const save = button(label('FavoredListBookmarkQueries'), () => show('save', save), 'bi-star');
  const browse = button(
    label('FavoredListBookmarks'),
    () => show('browse', browse),
    'bi-bookmarks',
  );
  const frame = createUiTransientPanel(host, openMenu);
  const bookmarkEditor = createUiFavoredListEditor(document, label, button, glyph);
  const bookmarkDraft = bookmarkEditor.draft;
  const panel = frame.element;
  panel.classList.add('manatos-favored-lists-panel');
  panel.setAttribute('data-list-favored-panel', '');
  const tree = createUiFavoredListTree<FavoredListChoice>({
    panel,
    label,
    button,
    glyph,
    render,
    busy: () => busy,
    canDrag: () => selectedPlatforms.size === 1,
    moveNode,
    moveButton,
    renderBookmark,
    editFolder: (id) => openFolderEditor('browse', id),
  });
  const superFilters = document.createElement('div');
  superFilters.id = superFiltersId;
  superFilters.className = 'manatos-list-super-filters manatos-favored-list-super-filters';
  superFilters.setAttribute('role', 'group');
  superFilters.tabIndex = -1;
  const superFiltersTrigger = button(
    label('ListSuperFilters'),
    () => {
      if (releaseSuperFilters) {
        closeSuperFilters();
        return;
      }
      panel.append(superFilters);
      superFilters.hidden = false;
      superFiltersTrigger.setAttribute('aria-expanded', 'true');
      const stop = openMenu(superFilters, superFiltersTrigger, closeSuperFilters, {
        placement: 'centered-on-parent',
        outside: 'self',
      });
      if (superFiltersTrigger.getAttribute('aria-expanded') === 'false') {
        stop();
        return;
      }
      releaseSuperFilters = stop;
      (superFilters.querySelector('button') ?? superFilters).focus();
    },
    'bi-sliders',
  );
  superFiltersTrigger.dataset['favoredListToggle'] = 'super-filters';
  superFiltersTrigger.setAttribute('aria-expanded', 'false');
  superFiltersTrigger.setAttribute('aria-controls', superFiltersId);
  save.setAttribute('aria-expanded', 'false');
  browse.setAttribute('aria-expanded', 'false');
  host.append(browse, save, panel);

  function closeSuperFilters() {
    superFiltersTrigger.setAttribute('aria-expanded', 'false');
    const stop = releaseSuperFilters;
    releaseSuperFilters = undefined;
    stop?.();
    superFilters.remove();
  }

  function close() {
    revision++;
    mode = null;
    tree.clearDrag();
    closeSuperFilters();
    frame.close();
  }

  function browseEntries(next: BrowseData) {
    entries = next.entries;
    if (next.libraries) libraries = next.libraries;
    if (next.onlineLibraries) onlineLibraries = next.onlineLibraries;
    mode = 'browse';
    edited = undefined;
    bookmarkDraft.name = '';
    bookmarkConfirmation = undefined;
    editingFolder = moving = undefined;
  }

  function focusBrowseControl(key: string) {
    const controls = panel.querySelectorAll<HTMLButtonElement>('[data-favored-list-toggle]');
    (
      Array.from(controls).find((control) => control.dataset['favoredListToggle'] === key) ?? panel
    ).focus();
  }

  async function loadEntries(shared = sharedTab): Promise<BrowseData> {
    if (!shared) return { entries: [], libraries: await store!.libraries(selectedPlatforms) };
    const platforms = runtime
      .favoredListPlatforms()
      .filter(({ value }) => selectedPlatforms.has(value));
    const results = await Promise.all(
      platforms.map(({ value }) =>
        runtime.requestSharedFavoredList<{
          entries: SharedFavoredListSummary[];
          libraries: SharedFavoredListLibrary[];
        }>({ action: 'list' }, value),
      ),
    );
    return {
      entries: results.flatMap(({ entries }) => entries),
      onlineLibraries: results.flatMap(({ libraries }) => libraries ?? []),
    };
  }

  function loadLocalFolders() {
    if (localLibrary()) return;
    loading = true;
    void run(
      () => store!.libraries(new Set([activePlatform()])),
      (result) => {
        libraries = [
          ...libraries.filter(({ platformId }) => platformId !== activePlatform()),
          ...result,
        ];
        if (edited && 'canApply' in edited) {
          const path = JSON.stringify(edited.folderPath);
          bookmarkDraft.localFolderId =
            uiFavoredListFolderChoices(localNodes()).find(
              (folder) => JSON.stringify(folder.path) === path,
            )?.id ?? null;
        }
      },
      'FavoredListStorageError',
    );
  }

  function rememberOnlineLibrary(library: SharedFavoredListLibrary) {
    onlineLibraries = [...onlineLibraries.filter(({ id }) => id !== library.id), library];
  }

  function getOnlineLibrary() {
    return runtime.requestSharedFavoredList<{ library: SharedFavoredListLibrary }>({
      action: 'folders',
    });
  }

  function loadOnlineEditor() {
    const needFolders = !onlineLibrary();
    const needProjects = bookmarkDraft.visibility === 'Project' && !projects;
    if (busy || (!needFolders && !needProjects)) return;
    loading = true;
    render();
    void run(
      () =>
        Promise.all([
          needFolders ? getOnlineLibrary() : undefined,
          needProjects
            ? runtime.requestSharedFavoredList<{ entries: ProjectChoice[] }>({ action: 'projects' })
            : undefined,
        ]),
      ([folderResult, projectResult]) => {
        if (folderResult) rememberOnlineLibrary(folderResult.library);
        if (projectResult) projects = projectResult.entries;
      },
      needFolders ? 'FavoredListSharedError' : 'FavoredListProjectLoadError',
    );
  }

  function switchTab(shared: boolean) {
    if ((busy && !loading) || shared === sharedTab) return;
    sharedTab = shared;
    refreshBrowse();
  }

  function togglePlatform(platformId: string) {
    if (busy && !loading) return;
    if (!selectedPlatforms.delete(platformId)) selectedPlatforms.add(platformId);
    refreshBrowse();
  }

  function refreshBrowse() {
    tree.clearDrag();
    if (busy) {
      // Retire the previous read while keeping mutations exclusive.
      revision++;
      busy = false;
    }
    entries = [];
    if (!sharedTab) libraries = [];
    loading = true;
    bookmarkConfirmation = undefined;
    error = undefined;
    render();
    void run(
      () => loadEntries(),
      browseEntries,
      sharedTab ? 'FavoredListSharedError' : 'FavoredListStorageError',
    );
  }

  async function run<T>(operation: () => Promise<T>, finish: (value: T) => void, errorKey: string) {
    if (busy) return;
    const started = revision;
    busy = true;
    error = undefined;
    frame.setBusy(true);
    try {
      const result = await operation();
      if (revision === started) finish(result);
    } catch (failure) {
      if (revision === started)
        error =
          (failure instanceof UiFavoredListNameConflict && failure.kind === 'folder') ||
          (failure instanceof UiSurfaceResourceFailure &&
            failure.code === 'FAVORED_LIST_FOLDER_NAME_CONFLICT')
            ? 'FavoredListDuplicateFolder'
            : failure instanceof UiFavoredListNameConflict ||
                (failure instanceof UiSurfaceResourceFailure &&
                  failure.code === 'FAVORED_LIST_NAME_CONFLICT')
              ? 'FavoredListDuplicateName'
              : failure instanceof UiFavoredListTransferConflict ||
                  (failure instanceof UiSurfaceResourceFailure &&
                    failure.code === 'FAVORED_LIST_CHANGED')
                ? 'FavoredListTransferChanged'
                : failure instanceof UiFavoredListFolderConflict
                  ? 'FavoredListFolderConflict'
                  : errorKey;
    } finally {
      if (revision === started) {
        busy = loading = false;
        frame.setBusy(false);
        render();
      }
    }
  }

  function show(next: 'save' | 'browse', anchor: HTMLButtonElement) {
    const wasOpen = anchor.getAttribute('aria-expanded') === 'true';
    close();
    if (wasOpen) return;
    const scope = runtime.favoredListScope();
    if (!scope) return;
    store = new UiFavoredListStore(scope, () => {
      const current = runtime.favoredListScope();
      return (
        current?.userId === scope.userId &&
        current.platformId === scope.platformId &&
        current.entityKey === scope.entityKey
      );
    });
    busy = false;
    entries = [];
    libraries = [];
    onlineLibraries = [];
    bookmarkDraft.localFolderId = null;
    bookmarkDraft.onlineFolderId = undefined;
    editingFolder = moving = undefined;
    showSharing = runtime.canBrowseOnlineFavoredLists();
    sharedTab = next === 'browse' && showSharing;
    selectedPlatforms.clear();
    selectedPlatforms.add(scope.platformId);
    excludedVisibilities.clear();
    bookmarkDraft.visibility = 'local';
    bookmarkDraft.projectId = '';
    projects = null;
    bookmarkConfirmation = undefined;
    loading = next === 'browse';
    error = undefined;
    edited = undefined;
    bookmarkDraft.name = '';
    mode = next;
    render();
    if (!frame.open(anchor, close)) return;
    if (next === 'browse') {
      panel.focus();
      refreshBrowse();
    } else {
      panel.querySelector('input')?.focus();
      loadLocalFolders();
    }
  }

  function renderBookmarkConfirmation(
    row: HTMLLIElement,
    promptKey: string,
    caption: string,
    confirm: () => void,
    focusKey?: string,
  ): HTMLLIElement {
    row.classList.add('manatos-favored-list-confirmation');
    const prompt = document.createElement('span');
    prompt.textContent = label(promptKey);
    const cancel = button(label('FavoredListCancel'), () => {
      if (busy) return;
      bookmarkConfirmation = undefined;
      render();
    });
    const proceed = button(caption, confirm);
    if (focusKey) {
      prompt.id = `${superFiltersId}-${focusKey}`;
      cancel.dataset['favoredListToggle'] = focusKey;
      cancel.setAttribute('aria-describedby', prompt.id);
      proceed.setAttribute('aria-describedby', prompt.id);
    }
    row.append(prompt, cancel, proceed);
    return row;
  }

  function renderBookmark(
    entry: FavoredListChoice,
    onlinePlacement?: FavoredListTreeNode,
  ): HTMLLIElement {
    const shared = 'canApply' in entry;
    const currentPlatform = runtime.favoredListScope()?.platformId ?? null;
    const activePlatform = entry.platformId === undefined || entry.platformId === currentPlatform;
    const otherPlatform = !activePlatform
      ? MANATOS_COMPANY.platforms.find((platform) => platform.id === entry.platformId)
      : undefined;
    const row = document.createElement('li');
    row.className = 'manatos-favored-list-entry';
    const withdrawal = shared && entry.visibility !== 'Private';
    const removeLabel = label(withdrawal ? 'FavoredListWithdraw' : 'FavoredListDelete');
    const confirmation = bookmarkConfirmation?.id === entry.id ? bookmarkConfirmation.action : null;
    if (shared && confirmation === 'withdraw') {
      return renderBookmarkConfirmation(
        row,
        withdrawal ? 'FavoredListWithdrawConfirm' : 'FavoredListDeleteConfirm',
        removeLabel,
        () =>
          void run(
            async () => {
              await runtime.requestSharedFavoredList({ action: 'withdraw', id: entry.id });
              return { entries: entries.filter((item) => item.id !== entry.id) };
            },
            browseEntries,
            'FavoredListSharedError',
          ),
      );
    }
    const apply = button(
      '',
      () =>
        void run(
          async () => {
            const filters = shared
              ? (
                  await runtime.requestSharedFavoredList<{ filters: FavoredListFilterPreset }>({
                    action: 'read',
                    id: entry.id,
                  })
                ).filters
              : entry.filters;
            await runtime.applyFavoredList(filters);
          },
          () => {
            close();
            browse.focus();
          },
          'FavoredListApplyError',
        ),
    );
    apply.disabled = !activePlatform || (shared && !entry.canApply);
    apply.classList.add('manatos-favored-list-name');
    const caption = document.createElement('span');
    caption.textContent = entry.name;
    const details: string[] = [];
    if (shared) {
      details.push(
        entry.creator,
        entry.visibility === 'Project'
          ? entry.projectName
            ? `${label('FavoredListProject')}: '${entry.projectName}'`
            : label('FavoredListProjectUnavailable')
          : label(
              entry.visibility === 'Company'
                ? 'FavoredListCompanyScope'
                : entry.visibility === 'Private'
                  ? 'FavoredListPrivate'
                  : 'FavoredListPublic',
            ),
      );
    }
    if (!shared && (entry.onlineSource || entry.publication))
      details.push(label('FavoredListTransferPending'));
    if (otherPlatform) {
      details.push(resolveMetadataText(otherPlatform.shortName, language));
      row.title = label('FavoredListOtherPlatform');
    }
    if (details.length) {
      const context = document.createElement('span');
      context.className = 'manatos-favored-list-meta';
      context.textContent = details.join(' · ');
      caption.append(context);
    }
    apply.append(glyph('bi-bookmark'), caption);
    const edit = button(
      label('FavoredListEdit'),
      () => {
        if (busy) return;
        error = undefined;
        edited = entry;
        const publication = shared ? undefined : entry.publication;
        bookmarkDraft.visibility = shared ? entry.visibility : (publication?.visibility ?? 'local');
        bookmarkDraft.projectId = (shared ? entry.projectId : publication?.projectId) ?? '';
        bookmarkDraft.localFolderId = shared ? null : entry.parentId;
        bookmarkDraft.onlineFolderId = shared
          ? onlineLibrary()?.nodes.find(({ id }) => id === entry.id)?.parentId
          : undefined;
        bookmarkDraft.name = publication?.name ?? entry.name;
        mode = 'edit';
        render();
        panel.querySelector('input')?.focus();
        if (bookmarkDraft.visibility !== 'local') loadOnlineEditor();
      },
      'bi-pencil',
    );
    const remove = button(
      removeLabel,
      () => {
        if (busy) return;
        if (shared) {
          bookmarkConfirmation = { id: entry.id, action: 'withdraw' };
          render();
        } else
          void run(
            async () => {
              await store!.remove(entry.id);
              return loadEntries(false);
            },
            browseEntries,
            'FavoredListStorageError',
          );
      },
      'bi-trash',
    );
    for (const action of [edit, remove]) {
      action.classList.add('manatos-favored-list-icon');
      action.setAttribute('aria-label', `${action.title} (${entry.name})`);
    }
    row.append(apply);
    if (!shared && (entry.onlineSource || entry.publication)) {
      if (activePlatform) {
        const source = entry.onlineSource;
        const draft = entry.publication;
        const retry = button(
          label('FavoredListFinishTransfer'),
          () =>
            void run(
              async () => {
                if (source) return finishOnlineMove(store!, source);
                await finishLocalPublication(store!, entry, draft!);
                return loadEntries(true);
              },
              (next) => {
                sharedTab = !source;
                browseEntries(next);
              },
              'FavoredListTransferError',
            ),
          'bi-arrow-repeat',
        );
        const keepLabel = label('FavoredListKeepLocalCopy');
        const focusKey = `keep-local-${entry.id}`;
        if (confirmation === 'keep-local') {
          row.replaceChildren();
          return renderBookmarkConfirmation(
            row,
            source ? 'FavoredListKeepLocalAfterDownload' : 'FavoredListKeepLocalAfterPublish',
            keepLabel,
            () =>
              void run(
                async () => {
                  if (source) await store!.settleOnlineMove(source);
                  else {
                    await runtime.requestSharedFavoredList({
                      action: 'keep-local',
                      localSource: { id: entry.id, updatedAt: entry.updatedAt },
                    });
                    await store!.settlePublication(entry.id, entry.updatedAt, draft!, true);
                  }
                  return loadEntries(false);
                },
                browseEntries,
                'FavoredListTransferError',
              ),
            focusKey,
          );
        }
        const keep = button(
          keepLabel,
          () => {
            if (busy) return;
            bookmarkConfirmation = { id: entry.id, action: 'keep-local' };
            render();
            focusBrowseControl(focusKey);
          },
          'bi-bookmark-check',
        );
        keep.dataset['favoredListToggle'] = focusKey;
        for (const action of [retry, keep]) {
          action.classList.add('manatos-favored-list-icon');
          action.setAttribute('aria-label', `${action.title} (${entry.name})`);
        }
        row.append(retry, keep);
      }
      return row;
    }
    if (activePlatform && (!shared || entry.canEdit)) row.append(edit);
    if (activePlatform && (!shared || entry.canWithdraw)) row.append(remove);
    const placement = shared ? onlinePlacement : entry;
    if (placement && activePlatform && (!shared || entry.canEdit)) {
      const storage = shared ? 'online' : 'local';
      row.prepend(moveButton(entry.id, placement.parentId, entry.name, storage));
      tree.enableDrag(row, placement, false, storage);
    }
    return row;
  }

  function openFolderEditor(returnTo: FolderDraft['returnTo'], id?: string) {
    if (busy) return;
    const storage = returnTo === 'browse' ? (sharedTab ? 'online' : 'local') : editorStorage();
    const node = folderNodes(storage).find((candidate) => candidate.id === id);
    const folder = node?.kind === 'folder' ? node : undefined;
    if (id && !folder) return;
    editingFolder = {
      storage,
      id,
      name: folder?.name ?? '',
      parentId: folder
        ? folder.parentId
        : returnTo === 'browse'
          ? null
          : storage === 'local'
            ? bookmarkDraft.localFolderId
            : (bookmarkDraft.onlineFolderId ?? null),
      returnTo,
    };
    confirmFolderDeletion = false;
    error = undefined;
    mode = 'folder';
    render();
    panel.querySelector('input')?.focus();
  }

  function returnFromFolder(
    draft: FolderDraft,
    library?: UiFavoredListLibrary | SharedFavoredListLibrary,
    selectId?: string,
  ) {
    if (library && 'owned' in library) rememberOnlineLibrary(library);
    else if (library)
      libraries = libraries.map((item) =>
        item.platformId === library.platformId ? library : item,
      );
    let selected =
      selectId ??
      (draft.storage === 'local' ? bookmarkDraft.localFolderId : bookmarkDraft.onlineFolderId);
    const savedFolder = library?.nodes.find((node) => node.id === (selectId ?? draft.id));
    if (draft.returnTo === 'browse' && savedFolder)
      tree.expandAncestors(folderNodes(draft.storage), savedFolder.parentId, draft.storage);
    if (selected && !folderNodes(draft.storage).some((node) => node.id === selected))
      selected = folderNodes(draft.storage).some((node) => node.id === draft.parentId)
        ? draft.parentId
        : null;
    if (draft.storage === 'local') bookmarkDraft.localFolderId = selected ?? null;
    else bookmarkDraft.onlineFolderId = selected;
    mode = draft.returnTo;
    editingFolder = undefined;
    error = undefined;
    render();
    if (draft.returnTo === 'browse')
      focusBrowseControl(savedFolder ? `edit-folder-${savedFolder.id}` : 'new-folder');
    else panel.querySelector<HTMLElement>('[name="folderId"]')?.focus();
  }

  async function changeFolder(draft: FolderDraft, action: 'save' | 'delete') {
    let id = draft.id;
    if (draft.storage === 'online') {
      const command: SharedFavoredListFolderCommand =
        action === 'delete'
          ? { action: 'delete-folder', id: id! }
          : id
            ? { action: 'edit-folder', id, name: draft.name, parentId: draft.parentId }
            : { action: 'create-folder', name: draft.name, parentId: draft.parentId };
      const result = await runtime.requestSharedFavoredList<{ id?: string }>(command);
      id = result.id;
      if (draft.returnTo === 'browse') {
        const next = await loadEntries(true);
        return {
          id,
          next,
          library: next.onlineLibraries?.find(
            (item) => item.owned && item.platformId === activePlatform(),
          ),
        };
      }
      return { id, library: (await getOnlineLibrary()).library };
    }
    if (action === 'delete') await store!.deleteFolder(id!);
    else if (id) await store!.editFolder(id, draft.name, draft.parentId);
    else id = await store!.createFolder(draft.name, draft.parentId);
    const [library] = await store!.libraries(new Set([activePlatform()]));
    return { id, library };
  }

  function folderEditor(draft: FolderDraft) {
    const form = document.createElement('form');
    form.className = 'manatos-favored-list-editor';
    const field = document.createElement('label');
    field.textContent = label('FavoredListFolderName');
    const name = document.createElement('input');
    name.name = 'folderName';
    name.required = true;
    name.className = 'form-control';
    name.value = draft.name;
    field.append(name);
    form.append(field);
    bookmarkEditor.folderPicker(
      form,
      label('FavoredListParentFolder'),
      draft.parentId,
      (parentId) => {
        draft.parentId = parentId;
      },
      folderNodes(draft.storage),
      draft.id,
    );
    const actions = document.createElement('div');
    const submit = button(label('FavoredListSave'));
    submit.type = 'submit';
    const updateName = () => {
      draft.name = name.value;
      submit.disabled = !draft.name.trim() || draft.name.includes('/');
    };
    name.addEventListener('input', updateName);
    updateName();
    actions.append(
      button(label('FavoredListCancel'), () => {
        if (!busy) returnFromFolder(draft);
      }),
      submit,
    );
    if (draft.id && !folderNodes(draft.storage).some((node) => node.parentId === draft.id)) {
      actions.prepend(
        button(
          label(
            confirmFolderDeletion ? 'FavoredListConfirmFolderDelete' : 'FavoredListDeleteFolder',
          ),
          () => {
            if (busy) return;
            if (!confirmFolderDeletion) {
              confirmFolderDeletion = true;
              render();
              return;
            }
            void run(
              () => changeFolder(draft, 'delete'),
              ({ library, next }) => {
                if (next) browseEntries(next);
                returnFromFolder(draft, library);
              },
              'FavoredListFolderConflict',
            );
          },
        ),
      );
    }
    form.append(actions);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (submit.disabled || busy) return;
      void run(
        () => changeFolder(draft, 'save'),
        ({ id, library, next }) => {
          if (next) browseEntries(next);
          returnFromFolder(draft, library, draft.id ? undefined : id);
        },
        'FavoredListFolderConflict',
      );
    });
    return form;
  }

  function moveNode(id: string, placement: UiFavoredListPlacement, storage: FolderStorage) {
    if (busy) return;
    tree.clearDrag();
    void run(
      async () => {
        const nodes = folderNodes(storage);
        const before = nodes.find((node) => node.id === id);
        if (storage === 'online')
          await runtime.requestSharedFavoredList({ action: 'move-node', id, placement });
        else await store!.move(id, placement);
        if (placement.parentId && before?.parentId !== placement.parentId)
          tree.expandAncestors(nodes, placement.parentId, storage);
        return loadEntries(storage === 'online');
      },
      (next) => {
        browseEntries(next);
        render();
        focusBrowseControl(`move-${id}`);
      },
      'FavoredListFolderConflict',
    );
  }

  function moveButton(id: string, parentId: string | null, name: string, storage: FolderStorage) {
    const control = button(
      label('FavoredListMoveTo'),
      () => {
        if (busy) return;
        moving = { id, parentId, storage };
        error = undefined;
        mode = 'move';
        render();
        panel.querySelector<HTMLSelectElement>('[name="folderId"]')?.focus();
      },
      'bi-grip-vertical',
    );
    control.classList.add('manatos-favored-list-icon', 'manatos-favored-list-grip');
    control.setAttribute('aria-label', `${control.title} (${name})`);
    control.dataset['favoredListToggle'] = `move-${id}`;
    return control;
  }

  function moveEditor(draft: NonNullable<typeof moving>) {
    const form = document.createElement('form');
    form.className = 'manatos-favored-list-editor';
    const nodes = folderNodes(draft.storage);
    const node = nodes.find(({ id }) => id === draft.id);
    const siblings = node ? nodes.filter(({ parentId }) => parentId === node.parentId) : [];
    const index = siblings.findIndex(({ id }) => id === draft.id);
    const actions = document.createElement('div');
    const submit = button(label('FavoredListMoveTo'));
    submit.type = 'submit';
    const updateSubmit = () => {
      submit.disabled = !node || draft.parentId === node.parentId;
    };
    bookmarkEditor.folderPicker(
      form,
      label('FavoredListParentFolder'),
      draft.parentId,
      (parentId) => {
        draft.parentId = parentId;
        updateSubmit();
      },
      nodes,
      node?.kind === 'folder' ? node.id : undefined,
    );
    updateSubmit();
    if (node && selectedPlatforms.size === 1) {
      for (const [step, position, caption, icon] of [
        [-1, 'before', 'FavoredListMoveUp', 'bi-arrow-up'],
        [1, 'after', 'FavoredListMoveDown', 'bi-arrow-down'],
      ] as const) {
        const relative = siblings[index + step];
        const control = button(
          label(caption),
          () => {
            if (relative)
              moveNode(
                node.id,
                {
                  parentId: node.parentId,
                  relative: { id: relative.id, position },
                },
                draft.storage,
              );
          },
          icon,
        );
        control.disabled = !relative;
        actions.append(control);
      }
    }
    actions.append(
      button(label('FavoredListCancel'), () => {
        if (busy) return;
        browseEntries({ entries });
        error = undefined;
        render();
        focusBrowseControl(`move-${draft.id}`);
      }),
      submit,
    );
    form.append(actions);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!submit.disabled) moveNode(draft.id, { parentId: draft.parentId }, draft.storage);
    });
    return form;
  }

  async function finishOnlineMove(local: UiFavoredListStore, source: UiFavoredListOnlineSource) {
    if (!(await local.hasPendingOnlineMove(source))) return loadEntries(false);
    await runtime.requestSharedFavoredList({ action: 'move-to-local', ...source });
    await local.settleOnlineMove(source);
    return loadEntries(false);
  }

  async function finishLocalPublication(
    local: UiFavoredListStore,
    entry: LocalChoice,
    draft: UiFavoredListPublication,
  ) {
    const localSource = { id: entry.id, updatedAt: entry.updatedAt };
    await local.preparePublication(entry.id, entry.updatedAt, draft);
    await runtime.requestSharedFavoredList({
      action: 'publish',
      ...draft,
      localSource,
      filters: entry.filters,
    });
    await local.settlePublication(entry.id, entry.updatedAt, draft, false);
  }

  async function saveEntry(
    name: string,
    folderPath: readonly string[],
    parentId: string | null,
    folderId: string | null | undefined,
    visibility: BookmarkDestination,
    projectId: string | null,
    current?: FavoredListChoice,
  ) {
    const local = store!;
    if (current && 'canApply' in current) {
      if (visibility !== 'local') {
        await runtime.requestSharedFavoredList({
          action: 'edit',
          visibility,
          id: current.id,
          name,
          folderPath,
          ...(folderId !== undefined ? { folderId } : {}),
          projectId,
        });
      } else {
        const saved = await runtime.requestSharedFavoredList<
          SharedFavoredListSummary & { filters: FavoredListFilterPreset; revision: string }
        >({ action: 'read', id: current.id });
        if (saved.updatedAt !== current.updatedAt || typeof saved.revision !== 'string')
          throw new UiFavoredListTransferConflict();
        const source = { id: saved.id, updatedAt: saved.updatedAt, revision: saved.revision };
        await local.save(name, parentId, saved.filters, source);
        return finishOnlineMove(local, source);
      }
    } else if (visibility !== 'local') {
      const draft = { name, folderPath, folderId, visibility, projectId };
      if (current) {
        const started = revision;
        try {
          await finishLocalPublication(local, current, draft);
        } catch (failure) {
          if (revision === started) {
            const next = await loadEntries(false).catch(() => undefined);
            if (next && revision === started) browseEntries(next);
          }
          throw failure;
        }
      } else {
        await runtime.requestSharedFavoredList({
          action: 'publish',
          ...draft,
          filters: runtime.content.captureFilterPreset(),
        });
      }
    } else if (current) await local.edit(current.id, name, parentId);
    else await local.save(name, parentId, runtime.content.captureFilterPreset());
    return current ? loadEntries(visibility !== 'local') : { entries: [] };
  }

  function editor() {
    const current = edited;
    const pending = current && !('canApply' in current) ? current.publication : undefined;
    const storage = editorStorage();
    const currentMode = mode === 'edit' ? 'edit' : 'save';
    return bookmarkEditor.render({
      language,
      folders: folderNodes(storage),
      folderToolsAvailable: !!libraryFor(storage),
      destinations: runtime.favoredListVisibilityOptions(),
      pending,
      projects,
      isBusy: () => busy,
      openFolder: (id) => openFolderEditor(currentMode, id),
      folderChanged: render,
      visibilityChanged() {
        error = undefined;
        render();
        if (bookmarkDraft.visibility === 'local') loadLocalFolders();
        else loadOnlineEditor();
        panel.querySelector<HTMLSelectElement>('[name="visibility"]')?.focus();
      },
      cancel() {
        if (currentMode === 'edit') {
          browseEntries({ entries });
          error = undefined;
          render();
        } else {
          close();
          save.focus();
        }
      },
      submit(title, path, localFolderId, folderId, visibility, projectId) {
        const shared = visibility !== 'local';
        void run(
          () => saveEntry(title, path, localFolderId, folderId, visibility, projectId, current),
          (next) => {
            if (current) {
              sharedTab = shared;
              browseEntries(next);
            } else {
              close();
              save.focus();
            }
          },
          current && 'canApply' in current !== shared
            ? 'FavoredListTransferError'
            : shared || (current && 'canApply' in current)
              ? 'FavoredListSharedError'
              : 'FavoredListStorageError',
        );
      },
    });
  }

  function render() {
    if (!mode) return;
    const focused = document.activeElement;
    const parentFocused = focused && panel.contains(focused);
    const filterFocus =
      focused instanceof HTMLElement && superFilters.contains(focused)
        ? focused.dataset['favoredListToggle']
        : undefined;
    if (mode !== 'browse') closeSuperFilters();
    const browseToggle =
      focused instanceof HTMLButtonElement && panel.contains(focused)
        ? focused.dataset['favoredListToggle']
        : undefined;
    const activeControl =
      panel.contains(focused) &&
      (focused instanceof HTMLInputElement || focused instanceof HTMLSelectElement)
        ? focused
        : null;
    frame.startContent(
      label(
        {
          save: 'FavoredListBookmarkQueries',
          edit: 'FavoredListEdit',
          browse: 'FavoredListBookmarks',
          folder: editingFolder?.id ? 'FavoredListEditFolder' : 'FavoredListNewFolder',
          move: 'FavoredListMoveTo',
        }[mode],
      ),
    );
    const platforms = mode === 'browse' ? runtime.favoredListPlatforms() : [];
    const visibilityOptions = new Map<string, SysBOEnumItemMetadata>();
    if (mode === 'browse' && sharedTab) {
      for (const { value } of platforms) {
        if (!selectedPlatforms.has(value)) continue;
        const platform = MANATOS_COMPANY.platforms.find(({ id }) => id === value);
        if (!platform) continue;
        const definition = createEnumsContext(MANATOS_COMPANY, platform)[
          FAVORED_LIST_VISIBILITY_ENUM
        ];
        for (const item of Object.values(definition?.values ?? {})) {
          const option = item as SysBOEnumItemMetadata;
          visibilityOptions.set(String(option.value), option);
        }
      }
    }
    const visibleEntries = entries.filter(
      (entry) =>
        !visibilityOptions.has(entry.visibility) || !excludedVisibilities.has(entry.visibility),
    );
    if (mode === 'browse') {
      const tabs = document.createElement('div');
      tabs.className = 'manatos-favored-list-tabs';
      if (showSharing) {
        const localTab = button(label('FavoredListLocalShort'), () => switchTab(false));
        const onlineTab = button(label('FavoredListOnlineShort'), () => switchTab(true));
        localTab.title = label('FavoredListLocalBrowser');
        onlineTab.title = label('FavoredListOnline');
        localTab.dataset['favoredListToggle'] = 'local';
        onlineTab.dataset['favoredListToggle'] = 'online';
        localTab.setAttribute('aria-pressed', String(!sharedTab));
        onlineTab.setAttribute('aria-pressed', String(sharedTab));
        tabs.append(localTab, onlineTab);
      }
      const groups: UiListSuperFilterGroup[] = [];
      if (platforms.length > 1) {
        groups.push({
          id: 'platform',
          field: 'platformId',
          label: '@UIS.ListSuperFilterPlatform',
          keepEmpty: false,
          restrictToOptions: false,
          visible: true,
          options: platforms.map((option) => ({
            ...option,
            initialSelected: option.value === runtime.favoredListScope()?.platformId,
            selected: selectedPlatforms.has(option.value),
          })),
        });
      }
      if (visibilityOptions.size) {
        groups.push({
          id: 'visibility',
          field: 'visibility',
          label: '@UIS.FavoredListVisibility',
          keepEmpty: false,
          restrictToOptions: false,
          visible: true,
          options: Array.from(visibilityOptions, ([value, option]) => ({
            value,
            label: option.label ?? value,
            icon: option.icon,
            selected: !excludedVisibilities.has(value),
          })),
        });
      }
      const browseStorage = sharedTab ? 'online' : 'local';
      const canManageFolders = libraryFor(browseStorage) && selectedPlatforms.has(activePlatform());
      const actions = document.createElement('div');
      actions.className = 'manatos-favored-list-actions';
      if (canManageFolders) {
        const create = button(
          label('FavoredListNewFolder'),
          () => openFolderEditor('browse'),
          'bi-folder-plus',
        );
        create.dataset['favoredListToggle'] = 'new-folder';
        actions.append(create);
      }
      if (groups.length) {
        const caption = label('ListSuperFilters');
        superFiltersTrigger.title = caption;
        superFiltersTrigger.setAttribute('aria-label', caption);
        superFiltersTrigger.toggleAttribute(
          'data-super-filters-active',
          uiListHasActiveSuperFilters(groups),
        );
        actions.append(superFiltersTrigger);
        superFilters.setAttribute('aria-label', caption);
        superFilters.replaceChildren(
          ...renderUiListSuperFilterGroups(
            document,
            uiListSuperFilterPresentation(groups, language),
            uiListSuperFiltersHelp(groups, language),
            (control, id, index) => {
              const value = groups.find((group) => group.id === id)?.options[index]?.value;
              if (typeof value !== 'string') return;
              control.dataset['favoredListToggle'] = `${id}-${value}`;
              control.addEventListener('click', () => {
                if (id === 'platform') togglePlatform(value);
                else {
                  if (!excludedVisibilities.delete(value)) excludedVisibilities.add(value);
                  render();
                }
              });
            },
          ),
        );
        if (filterFocus)
          (
            [...superFilters.querySelectorAll('button')].find(
              (control) => control.dataset['favoredListToggle'] === filterFocus,
            ) ?? superFilters
          ).focus();
      } else {
        closeSuperFilters();
      }
      if (canManageFolders && selectedPlatforms.size === 1) {
        const target = document.createElement('span');
        target.className = 'manatos-favored-list-root-drop';
        target.textContent = label('FavoredListRootFolder');
        tree.dropTarget(target, () => ({ parentId: null }), browseStorage);
        tabs.append(target);
      }
      if (actions.childElementCount) tabs.append(actions);
      if (tabs.childElementCount) panel.append(tabs);
    }
    const hasEntries = sharedTab
      ? visibleEntries.length > 0 ||
        onlineLibraries.some(
          (library) => library.owned && library.nodes.some((node) => node.kind === 'folder'),
        )
      : libraries.some(({ nodes }) => nodes.length > 0);
    if (error || loading || (mode === 'browse' && !hasEntries)) {
      const empty = entries.length ? 'FavoredListNoVisibilityMatches' : 'FavoredListEmpty';
      frame.appendStatus(
        label(error ?? (loading ? 'FavoredListLoading' : empty)),
        error ? 'alert' : mode === 'browse' && sharedTab && loading ? 'loading' : 'status',
      );
    }
    if (mode === 'browse') {
      if (!loading && sharedTab) {
        const byId = new Map(visibleEntries.map((entry) => [entry.id, entry]));
        const visible = new Set(byId.keys());
        const shown = onlineLibraries
          .map((library) => ({
            ...library,
            nodes: visibleFavoredListTree(library.nodes, visible, library.owned),
          }))
          .filter(({ nodes }) => nodes.length > 0);
        for (const library of shown) {
          if (shown.length > 1 || library.platformId !== activePlatform()) {
            const heading = document.createElement('h3');
            heading.className = 'manatos-favored-list-platform-heading';
            const platform = MANATOS_COMPANY.platforms.find(({ id }) => id === library.platformId);
            heading.textContent = [
              library.creator,
              platform && resolveMetadataText(platform.shortName, language),
            ]
              .filter(Boolean)
              .join(' · ');
            panel.append(heading);
          }
          panel.append(
            tree.render(
              library.nodes,
              null,
              library.owned && library.platformId === activePlatform(),
              'online',
              ({ id }) => byId.get(id),
            ),
          );
        }
      } else if (!loading && !sharedTab) {
        for (const library of libraries.filter(({ nodes }) => nodes.length > 0)) {
          if (libraries.length > 1) {
            const platform = MANATOS_COMPANY.platforms.find(({ id }) => id === library.platformId);
            if (platform) {
              const heading = document.createElement('h3');
              heading.className = 'manatos-favored-list-platform-heading';
              heading.textContent = resolveMetadataText(platform.shortName, language);
              panel.append(heading);
            }
          }
          panel.append(
            tree.render(
              library.nodes,
              null,
              library.platformId === activePlatform(),
              'local',
              (node) =>
                node.kind === 'bookmark'
                  ? {
                      ...node,
                      platformId: library.platformId,
                      folderPath: uiFavoredListFolderPath(library.nodes, node.parentId),
                    }
                  : undefined,
            ),
          );
        }
      }
      if (parentFocused && document.activeElement !== focused) {
        const replacement =
          browseToggle &&
          Array.from(panel.querySelectorAll<HTMLButtonElement>('[data-favored-list-toggle]')).find(
            (element) => element.dataset['favoredListToggle'] === browseToggle,
          );
        (replacement || panel).focus();
      }
    } else {
      const form =
        mode === 'folder' && editingFolder
          ? folderEditor(editingFolder)
          : mode === 'move' && moving
            ? moveEditor(moving)
            : editor();
      panel.append(form);
      if (activeControl) {
        const replacement = form.elements.namedItem(activeControl.name);
        if (replacement instanceof HTMLElement) replacement.focus();
        if (replacement instanceof HTMLInputElement && activeControl instanceof HTMLInputElement)
          replacement.setSelectionRange(activeControl.selectionStart, activeControl.selectionEnd);
      }
    }
  }

  const update = (nextLanguage: MetadataLanguage) => {
    const visible = runtime.favoredListScope() !== null;
    host.hidden = !visible;
    if (!visible && mode) close();
    if (language === nextLanguage) return;
    language = nextLanguage;
    for (const [trigger, key] of [
      [save, 'FavoredListBookmarkQueries'],
      [browse, 'FavoredListBookmarks'],
    ] as const) {
      trigger.title = label(key);
      trigger.setAttribute('aria-label', trigger.title);
    }
    if (mode) render();
  };
  update(initialLanguage);
  return {
    update,
    dispose: () => {
      close();
      host.replaceChildren();
    },
  };
}
