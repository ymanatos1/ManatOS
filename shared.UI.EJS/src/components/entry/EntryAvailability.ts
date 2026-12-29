import {
  uiEntryNativeFieldKind,
  type UiAvailabilityPresentation,
  type UiEntryLayoutItem,
  type UiRuntimeCatalogue,
} from '@manatos/shared-ui';
import { renderNativeComponent } from '../native-template.js';
import {
  renderEntryCollectionEditor,
  updateEntryCollectionEditors,
  type EjsCollectionEditorPort,
} from './EntryCollectionEditor.js';
import {
  entryLayoutSpan,
  renderFormField,
  updateEntryFormFieldProjection,
} from './fields/FormField.js';
import { disposeEntryFieldControls, mountEntryFieldControls } from './fields/FieldComponents.js';

type ComponentItem = Extract<UiEntryLayoutItem, { kind: 'component' }>;
export interface EjsAvailabilityPort extends EjsCollectionEditorPort {
  availability(item: ComponentItem): UiAvailabilityPresentation | null;
  setPresent(item: ComponentItem, relationship: string, present: boolean): Promise<boolean>;
}

export function renderEntryAvailability(item: UiEntryLayoutItem): string {
  if (item.kind !== 'component') throw new Error('Invalid availability declaration.');
  return renderNativeComponent('EntryAvailability', {
    Id: item.layoutId,
    Span: entryLayoutSpan(item.span),
    Label: item.label,
  });
}

// Keep only DOM structure signatures, never a second schedule or draft state.
// Native inputs and the collection editor survive ordinary field/locale updates.
const painted = new WeakMap<HTMLElement, { fields: string; collections: string }>();

function paint(
  mount: HTMLElement,
  item: ComponentItem,
  port: EjsAvailabilityPort,
  runtime?: UiRuntimeCatalogue,
): void {
  const model = port.availability(item);
  const message = mount.querySelector<HTMLElement>('[data-availability-message]');
  const buttons = mount.querySelector<HTMLElement>('[data-availability-buttons]');
  const present = mount.querySelector<HTMLButtonElement>('[data-availability-present]');
  const absent = mount.querySelector<HTMLButtonElement>('[data-availability-absent]');
  const fields = mount.querySelector<HTMLElement>('[data-availability-fields]');
  const collections = mount.querySelector<HTMLElement>('[data-availability-collections]');
  if (!message || !buttons || !present || !absent || !fields || !collections) return;
  let state = painted.get(mount);
  if (!state) {
    state = { fields: '', collections: '' };
    painted.set(mount, state);
  }
  mount.hidden = !model;
  if (model) mount.dataset.entryOwnedRelationship = model.relationship;
  else delete mount.dataset.entryOwnedRelationship;
  const ready = !!model && model.present !== null;
  buttons.hidden = !ready;
  buttons.setAttribute('aria-label', item.label);
  message.textContent =
    model?.present === null
      ? model.labels.inaccessible
      : model?.removalPending
        ? model.labels.removal
        : '';
  message.hidden = !message.textContent;
  present.disabled = !model?.canToggle;
  absent.disabled = !model?.canToggle;
  const presentLabel = present.querySelector<HTMLElement>('[data-availability-label]');
  const absentLabel = absent.querySelector<HTMLElement>('[data-availability-label]');
  if (presentLabel) presentLabel.textContent = model?.labels.available ?? '';
  if (absentLabel) absentLabel.textContent = model?.labels.unavailable ?? '';
  present.className = 'btn flex-fill ' + (model?.present ? 'btn-success' : 'btn-outline-secondary');
  absent.className =
    'btn flex-fill ' + (model?.present === false ? 'btn-danger' : 'btn-outline-secondary');
  present.setAttribute('aria-pressed', String(model?.present === true));
  absent.setAttribute('aria-pressed', String(model?.present === false));
  present.onclick = () => {
    if (mount.isConnected && model?.canToggle) void port.setPresent(item, model.relationship, true);
  };
  absent.onclick = () => {
    if (mount.isConnected && model?.canToggle)
      void port.setPresent(item, model.relationship, false);
  };

  const fieldSignature = JSON.stringify(
    model?.fields.map(({ field }) => [field.layoutId, uiEntryNativeFieldKind(field)]) ?? [],
  );
  if (state.fields !== fieldSignature) {
    disposeEntryFieldControls(fields);
    fields.innerHTML =
      model?.fields
        .map(({ span, field }) =>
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
  const nodes = new Map(
    Array.from(fields.querySelectorAll<HTMLElement>('[data-entry-field]')).map((node) => [
      node.dataset['entryLayoutId'],
      node,
    ]),
  );
  for (const { field } of model?.fields ?? []) {
    const node = nodes.get(field.layoutId);
    if (node) updateEntryFormFieldProjection(node, field, undefined, false, runtime);
  }
  const collectionSignature = JSON.stringify(
    model?.collections.map((child) => child.layoutId) ?? [],
  );
  if (state.collections !== collectionSignature) {
    disposeEntryFieldControls(collections);
    collections.innerHTML = model?.collections.map(renderEntryCollectionEditor).join('') ?? '';
    state.collections = collectionSignature;
  }
  if (model)
    updateEntryCollectionEditors(
      collections,
      model.collections,
      {
        presentation: (child) => port.presentation(child, model.relationship),
        action: (child, key, action) => port.action(child, key, action, model.relationship),
        dispatch: port.dispatch,
      },
      runtime,
    );
}

export function updateEntryAvailabilityEditors(
  panel: HTMLElement,
  items: readonly UiEntryLayoutItem[],
  port: EjsAvailabilityPort,
  runtime?: UiRuntimeCatalogue,
): void {
  const mounts = new Map(
    Array.from(panel.querySelectorAll<HTMLElement>('[data-entry-availability]')).map((node) => [
      node.dataset['entryLayoutId'],
      node,
    ]),
  );
  const visit = (children: readonly UiEntryLayoutItem[]): void => {
    for (const item of children) {
      if (item.kind === 'component' && item.component.key === 'availability') {
        const mount = mounts.get(item.layoutId);
        if (mount) paint(mount, item, port, runtime);
      } else if ('content' in item) visit(item.content);
    }
  };
  visit(items);
}
