import type {
  UiCollectionEditorAction,
  UiCollectionEditorPresentation,
  UiEntryLayoutItem,
  UiRuntimeCatalogue,
} from '@manatos/shared-ui';
import {
  focusUiCollectionItem,
  uiCollectionEditorKeyboardAction,
  uiCollectionEditorOwnsKey,
  uiCollectionEditorShouldCancelOutside,
  uiEntryNativeFieldKind,
} from '@manatos/shared-ui';
import { renderNativeComponent } from '../native-template.js';
import { EjsTransientMenus } from '../../runtime/transient-menu.js';
import {
  entryLayoutSpan,
  renderFormField,
  updateEntryFormFieldProjection,
} from './fields/FormField.js';
import { disposeEntryFieldControls, mountEntryFieldControls } from './fields/FieldComponents.js';
import type { EjsFieldControlDispatch } from './fields/EntryFieldComponent.js';

type ComponentItem = Extract<UiEntryLayoutItem, { kind: 'component' }>;
export interface EjsCollectionEditorPort {
  presentation(item: ComponentItem, relationship?: string): UiCollectionEditorPresentation | null;
  action(
    item: ComponentItem,
    key: string,
    action: UiCollectionEditorAction,
    relationship?: string,
  ): boolean;
  readonly dispatch: EjsFieldControlDispatch;
}

export function renderEntryCollectionEditor(item: UiEntryLayoutItem): string {
  if (item.kind !== 'component') throw new Error('Invalid collection editor declaration.');
  return renderNativeComponent('EntryCollectionEditor', {
    Id: item.layoutId,
    Span: entryLayoutSpan(item.span),
    Label: item.label,
  });
}

// Presentation-only signatures preserve native Field instances and the caret
// across paints. The owning Entry retains all authoritative item/collection data.
const painted = new WeakMap<HTMLElement, { rows: string; fields: string; expanded: boolean }>();

function paintEditor(
  mount: HTMLElement,
  item: ComponentItem,
  port: EjsCollectionEditorPort,
  runtime?: UiRuntimeCatalogue,
): void {
  const model = port.presentation(item);
  const title = mount.querySelector<HTMLElement>('[data-collection-title]');
  const toggle = mount.querySelector<HTMLButtonElement>('[data-collection-toggle]');
  const add = mount.querySelector<HTMLButtonElement>('[data-collection-add]');
  const message = mount.querySelector<HTMLElement>('[data-collection-message]');
  const rows = mount.querySelector<HTMLElement>('[data-collection-rows]');
  const draft = mount.querySelector<HTMLElement>('[data-collection-draft]');
  const fields = mount.querySelector<HTMLElement>('[data-collection-fields]');
  const issue = mount.querySelector<HTMLElement>('[data-collection-issue]');
  const accept = mount.querySelector<HTMLButtonElement>('[data-collection-accept]');
  const cancel = mount.querySelector<HTMLButtonElement>('[data-collection-cancel]');
  if (
    !title ||
    !toggle ||
    !add ||
    !message ||
    !rows ||
    !draft ||
    !fields ||
    !issue ||
    !accept ||
    !cancel
  )
    return;
  let state = painted.get(mount);
  if (!state) {
    state = { rows: '', fields: '', expanded: true };
    painted.set(mount, state);
  }
  if (!model) {
    disposeEntryFieldControls(fields);
    fields.replaceChildren();
    rows.replaceChildren();
    state.fields = '';
    state.rows = '';
    mount.hidden = true;
    return;
  }
  mount.hidden = false;
  const open = !model.collapsible || state.expanded || !!model.draft;
  const act = (action: UiCollectionEditorAction): void => {
    if (!mount.isConnected) return;
    if (action.kind === 'add' || action.kind === 'edit') {
      if (port.action(item, model.key, action))
        queueMicrotask(() => {
          if (mount.isConnected && port.presentation(item)?.draft) focusUiCollectionItem(draft);
        });
    } else port.action(item, model.key, action);
  };
  const icon = (document: Document) => {
    const glyph = document.createElement('i');
    glyph.className = `bi bi-${model.icon} me-1`;
    glyph.setAttribute('aria-hidden', 'true');
    return glyph;
  };
  const titleIcon = title.querySelector('i');
  if (!titleIcon) {
    title.replaceChildren(
      icon(title.ownerDocument),
      title.ownerDocument.createTextNode(model.label),
    );
  } else {
    const className = `bi bi-${model.icon} me-1`;
    if (titleIcon.className !== className) titleIcon.className = className;
    const caption = title.lastChild;
    if (caption?.nodeType === Node.TEXT_NODE && caption.nodeValue !== model.label)
      caption.nodeValue = model.label;
  }
  toggle.hidden = !model.collapsible;
  toggle.disabled = !!model.draft;
  toggle.setAttribute('aria-expanded', String(open));
  toggle.setAttribute('aria-label', open ? model.labels.collapse : model.labels.expand);
  const chevron = toggle.querySelector('i');
  if (chevron) chevron.className = open ? 'bi bi-chevron-down' : 'bi bi-chevron-right';
  toggle.onclick = () => {
    if (mount.isConnected && !model.draft) {
      state!.expanded = !state!.expanded;
      paintEditor(mount, item, port, runtime);
    }
  };
  add.hidden = !model.canAdd;
  add.textContent = `+ ${model.labels.add}`;
  add.onclick = () => act({ kind: 'add' });
  message.textContent = model.message;
  message.hidden = !model.message;
  rows.classList.toggle('manatos-collection-summary', !open);
  const signature = JSON.stringify([
    model.rows.map((member) => member.key),
    model.icon,
    open,
    model.canEdit,
    model.canRemove,
  ]);
  if (signature !== state.rows) {
    rows.replaceChildren();
    const button = (label: string, icon: string, css: string, action: UiCollectionEditorAction) => {
      const control = rows.ownerDocument.createElement('button');
      control.type = 'button';
      control.dataset['collectionMemberAction'] = action.kind;
      control.className = css;
      control.title = label;
      control.setAttribute('aria-label', label);
      const glyph = rows.ownerDocument.createElement('i');
      glyph.className = `bi bi-${icon}`;
      glyph.setAttribute('aria-hidden', 'true');
      control.append(glyph);
      control.onclick = () => act(action);
      return control;
    };
    for (const member of model.rows) {
      const row = rows.ownerDocument.createElement('div');
      row.className = 'manatos-collection-item';
      row.dataset['collectionMemberKey'] = member.key;
      const value = rows.ownerDocument.createElement(model.canEdit ? 'button' : 'span');
      value.dataset['collectionMemberValue'] = '';
      value.append(icon(rows.ownerDocument), rows.ownerDocument.createTextNode(member.text));
      if (model.canEdit) {
        const editValue = value as HTMLButtonElement;
        editValue.type = 'button';
        editValue.className = 'btn btn-link p-0 text-start text-decoration-none';
        editValue.title = model.labels.edit;
        editValue.onclick = () => act({ kind: 'edit', itemKey: member.key });
      }
      row.append(value);
      if (open && model.canEdit)
        row.append(
          button(model.labels.edit, 'pencil', 'btn btn-sm btn-outline-secondary ms-auto', {
            kind: 'edit',
            itemKey: member.key,
          }),
        );
      if (open && model.canRemove)
        row.append(
          button(model.labels.remove, 'trash', 'btn btn-sm btn-outline-danger', {
            kind: 'remove',
            itemKey: member.key,
          }),
        );
      rows.append(row);
    }
    state.rows = signature;
  }
  const members = new Map(model.rows.map((member) => [member.key, member]));
  for (const row of rows.querySelectorAll<HTMLElement>('[data-collection-member-key]')) {
    const member = members.get(row.dataset['collectionMemberKey'] ?? '');
    if (!member) continue;
    const value = row.querySelector<HTMLElement>('[data-collection-member-value]');
    if (value?.lastChild && value.lastChild.textContent !== member.text)
      value.lastChild.textContent = member.text;
    if (value instanceof HTMLButtonElement) value.title = model.labels.edit;
    for (const button of row.querySelectorAll<HTMLButtonElement>(
      '[data-collection-member-action]',
    )) {
      const label =
        button.dataset['collectionMemberAction'] === 'remove'
          ? model.labels.remove
          : model.labels.edit;
      button.title = label;
      button.setAttribute('aria-label', label);
    }
  }
  draft.hidden = !model.draft;
  draft.dataset['collectionDraftModified'] = String(model.draft?.modified ?? false);
  draft.onkeydown = (event) => {
    if (!model.draft || !mount.isConnected) return;
    const action = uiCollectionEditorKeyboardAction(event, draft, model.draft.canAccept);
    if (action) act({ kind: action });
  };
  const fieldSignature = model.draft
    ? JSON.stringify(
        model.draft.fields.map(({ field }) => [field.layoutId, uiEntryNativeFieldKind(field)]),
      )
    : '';
  if (state.fields !== fieldSignature) {
    disposeEntryFieldControls(fields);
    fields.innerHTML =
      model.draft?.fields
        .map(({ field, span }) =>
          renderNativeComponent(
            'EntryLayoutField',
            { Span: entryLayoutSpan(span), Label: '' },
            { FormField: renderFormField(field, runtime) },
          ),
        )
        .join('') ?? '';
    mountEntryFieldControls(fields, port.dispatch);
    state.fields = fieldSignature;
  }
  if (model.draft) {
    const nodes = new Map(
      Array.from(fields.querySelectorAll<HTMLElement>('[data-entry-field]')).map((node) => [
        node.dataset['entryLayoutId'],
        node,
      ]),
    );
    for (const { field } of model.draft.fields) {
      const node = nodes.get(field.layoutId);
      if (node) updateEntryFormFieldProjection(node, field, undefined, false, runtime);
    }
  }
  issue.textContent = model.draft?.issue ?? '';
  issue.hidden = !model.draft?.issue;
  accept.textContent = model.labels.accept;
  accept.disabled = !model.draft?.canAccept;
  accept.onclick = () => act({ kind: 'accept' });
  cancel.textContent = model.labels.cancel;
  cancel.onclick = () => act({ kind: 'cancel' });
}

function activeDraft(owner: HTMLElement): HTMLElement | null {
  return owner.querySelector<HTMLElement>('[data-collection-draft]:not([hidden])');
}

/** The Entry host owns the listener lifetime; this adapter owns its item DOM. */
export function cancelPristineCollectionEditorOutside(
  owner: HTMLElement,
  event: PointerEvent,
): void {
  const draft = activeDraft(owner);
  if (
    draft &&
    uiCollectionEditorShouldCancelOutside(
      event,
      draft,
      draft.dataset['collectionDraftModified'] !== 'false',
      (target) => EjsTransientMenus.forDocument(draft.ownerDocument).owns(draft, target),
    )
  )
    draft.querySelector<HTMLButtonElement>('[data-collection-cancel]')?.click();
}

/** Capture-phase popup chrome must leave item and owned selector keys alone. */
export function entryCollectionEditorOwnsKey(owner: HTMLElement, event: KeyboardEvent): boolean {
  if (uiCollectionEditorOwnsKey(event)) return true;
  const draft = activeDraft(owner);
  return !!(
    draft &&
    event.target instanceof Node &&
    EjsTransientMenus.forDocument(draft.ownerDocument).owns(draft, event.target)
  );
}

export function updateEntryCollectionEditors(
  panel: HTMLElement,
  items: readonly UiEntryLayoutItem[],
  port: EjsCollectionEditorPort,
  runtime?: UiRuntimeCatalogue,
): void {
  const mounted = new Map(
    Array.from(panel.querySelectorAll<HTMLElement>('[data-entry-collection-editor]')).map(
      (element) => [element.dataset['entryLayoutId'], element],
    ),
  );
  const visit = (children: readonly UiEntryLayoutItem[]): void => {
    for (const item of children) {
      if (item.kind === 'component' && item.component.key === 'collection-editor') {
        const mount = mounted.get(item.layoutId);
        if (mount) paintEditor(mount, item, port, runtime);
      } else if ('content' in item) visit(item.content);
    }
  };
  visit(items);
}
