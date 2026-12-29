import {
  resolveMetadataText,
  type FavoredListTreeNode,
  type FavoredListVisibility,
  type MetadataLanguage,
  type SysBOEnumItemMetadata,
} from '@manatos/shared/modern';
import { uiFavoredListFolderChoices, uiFavoredListFolderPath } from './favored-list-folders.js';
import type { UiFavoredListPublication } from './favored-list-store.js';

export type BookmarkDestination = 'local' | FavoredListVisibility;
export type ProjectChoice = { readonly id: string; readonly name: string };

interface BookmarkDraft {
  name: string;
  visibility: BookmarkDestination;
  projectId: string;
  localFolderId: string | null;
  onlineFolderId?: string | null;
}

interface BookmarkEditorView {
  language: MetadataLanguage;
  folders: readonly FavoredListTreeNode[];
  folderToolsAvailable: boolean;
  destinations: readonly SysBOEnumItemMetadata[];
  pending?: UiFavoredListPublication;
  projects: readonly ProjectChoice[] | null;
  isBusy(): boolean;
  openFolder(id?: string): void;
  folderChanged(): void;
  visibilityChanged(): void;
  cancel(): void;
  submit(
    name: string,
    path: readonly string[],
    localFolderId: string | null,
    onlineFolderId: string | null | undefined,
    visibility: BookmarkDestination,
    projectId: string | null,
  ): void;
}

export function createUiFavoredListEditor(
  document: Document,
  label: (key: string) => string,
  button: (caption: string, action?: () => void, icon?: string) => HTMLButtonElement,
  glyph: (icon: string) => HTMLElement,
) {
  const draft: BookmarkDraft = {
    name: '',
    visibility: 'local',
    projectId: '',
    localFolderId: null,
    onlineFolderId: undefined,
  };

  function folderPicker(
    form: HTMLFormElement,
    caption: string,
    selected: string | null,
    change: (id: string | null) => void,
    folders: readonly FavoredListTreeNode[],
    exclude?: string,
    actions?: HTMLElement,
  ) {
    const field = document.createElement('label');
    field.textContent = caption;
    const select = document.createElement('select');
    select.name = 'folderId';
    select.className = 'form-select';
    appendOption(select, '', label('FavoredListRootFolder'));
    for (const { id, path } of uiFavoredListFolderChoices(folders, exclude))
      appendOption(select, id, path.join(' / '), 'bi-folder');
    select.value = selected ?? '';
    select.addEventListener('change', () => change(select.value || null));
    field.append(iconSelect(select));
    if (actions) {
      const row = document.createElement('div');
      row.className = 'manatos-favored-list-folder-field';
      row.append(field, actions);
      form.append(row);
    } else form.append(field);
    return select;
  }

  function appendOption(select: HTMLSelectElement, value: string, caption: string, icon?: string) {
    const option = document.createElement('option');
    option.value = value;
    if (icon) option.append(glyph(icon));
    option.append(caption);
    select.append(option);
  }

  function iconSelect(select: HTMLSelectElement): HTMLElement {
    select.classList.add('manatos-favored-list-icon-select');
    const control = document.createElement('span');
    control.className = 'manatos-favored-list-select-control';
    const selected = document.createElement('span');
    selected.className = 'manatos-favored-list-selected-icon';
    selected.setAttribute('aria-hidden', 'true');
    const updateIcon = () => {
      const icon = select.selectedOptions[0]?.querySelector('i');
      selected.replaceChildren(...(icon ? [icon.cloneNode()] : []));
    };
    updateIcon();
    select.addEventListener('change', updateIcon);
    control.append(select, selected);
    return control;
  }

  function render({
    language,
    folders,
    folderToolsAvailable,
    destinations,
    pending,
    projects,
    isBusy,
    openFolder,
    folderChanged,
    visibilityChanged,
    cancel,
    submit: save,
  }: BookmarkEditorView): HTMLFormElement {
    const form = document.createElement('form');
    form.className = 'manatos-favored-list-editor';
    const nameField = document.createElement('label');
    const name = document.createElement('input');
    nameField.textContent = label('FavoredListName');
    name.name = 'name';
    name.value = draft.name;
    name.className = 'form-control';
    name.addEventListener('input', () => {
      draft.name = name.value;
    });
    name.required = true;
    nameField.append(name);
    form.append(nameField);
    const local = draft.visibility === 'local';
    const preferredPath = pending && draft.onlineFolderId === undefined ? pending.folderPath : [];
    const selected = local
      ? draft.localFolderId
      : draft.onlineFolderId !== undefined
        ? draft.onlineFolderId
        : (pending?.folderId ??
          uiFavoredListFolderChoices(folders).find(
            ({ path }) => JSON.stringify(path) === JSON.stringify(preferredPath),
          )?.id ??
          null);
    const tools = document.createElement('div');
    tools.className = 'manatos-favored-list-actions';
    const create = button(label('FavoredListNewFolder'), () => openFolder(), 'bi-folder-plus');
    create.disabled = !folderToolsAvailable;
    const edit = button(
      label('FavoredListEditFolder'),
      () => {
        if (selected) openFolder(selected);
      },
      'bi-pencil',
    );
    edit.disabled = !selected || !folderToolsAvailable;
    tools.append(create, edit);
    const picker = folderPicker(
      form,
      label('FavoredListLocalFolder'),
      selected,
      (id) => {
        if (local) draft.localFolderId = id;
        else draft.onlineFolderId = id;
        folderChanged();
      },
      folders,
      undefined,
      tools,
    );
    picker.disabled = !folderToolsAvailable;
    if (destinations.length) {
      const field = document.createElement('label');
      field.textContent = label('FavoredListVisibility');
      const visibility = document.createElement('select');
      visibility.className = 'form-select';
      for (const { value, label: caption, icon } of [
        { value: 'local', label: '@UIS.FavoredListLocalBrowser', icon: 'laptop' },
        ...destinations,
      ]) {
        appendOption(
          visibility,
          String(value),
          resolveMetadataText(caption ?? String(value), language),
          icon && (icon.startsWith('bi-') ? icon : `bi-${icon}`),
        );
      }
      visibility.value = draft.visibility;
      visibility.addEventListener('change', () => {
        if (isBusy()) {
          visibility.value = draft.visibility;
          return;
        }
        draft.visibility = visibility.value as BookmarkDestination;
        visibilityChanged();
      });
      visibility.name = 'visibility';
      field.append(iconSelect(visibility));
      form.append(field);
    }
    const actions = document.createElement('div');
    const submit = button(label('FavoredListSave'));
    submit.type = 'submit';
    const validProject = () =>
      draft.visibility !== 'Project' || projects?.some(({ id }) => id === draft.projectId) === true;
    const updateSaveAvailability = () => {
      submit.disabled = !name.value.trim() || !validProject() || !folderToolsAvailable;
    };
    if (draft.visibility === 'Project') {
      const projectField = document.createElement('label');
      projectField.textContent = label('FavoredListProject');
      const projectSelect = document.createElement('select');
      projectSelect.className = 'form-select';
      projectSelect.name = 'projectId';
      projectSelect.required = true;
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = label(
        projects?.length === 0 ? 'FavoredListNoProjects' : 'FavoredListChooseProject',
      );
      projectSelect.append(placeholder);
      for (const project of projects ?? []) {
        const option = document.createElement('option');
        option.value = project.id;
        option.textContent = project.name;
        projectSelect.append(option);
      }
      projectSelect.value = validProject() ? draft.projectId : '';
      projectSelect.addEventListener('change', () => {
        draft.projectId = projectSelect.value;
        updateSaveAvailability();
      });
      projectField.append(projectSelect);
      form.append(projectField);
    }
    name.addEventListener('input', updateSaveAvailability);
    updateSaveAvailability();
    actions.append(button(label('FavoredListCancel'), cancel), submit);
    form.append(actions);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const title = name.value.trim();
      if (!title) {
        name.focus();
        return;
      }
      if (submit.disabled) return;
      const visibility = draft.visibility;
      const shared = visibility !== 'local';
      const folderId =
        draft.onlineFolderId !== undefined
          ? draft.onlineFolderId
          : pending
            ? pending.folderId
            : null;
      const path = !shared
        ? []
        : pending && draft.onlineFolderId === undefined
          ? pending.folderPath
          : uiFavoredListFolderPath(folders, folderId ?? null);
      const projectId = visibility === 'Project' ? draft.projectId : null;
      save(title, path, draft.localFolderId, folderId, visibility, projectId);
    });
    return form;
  }

  return { draft, folderPicker, render };
}
