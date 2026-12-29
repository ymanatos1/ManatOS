import {
  resolveOwnedRecordBinding,
  type MetadataLanguage,
  type SysBOMetadata,
  type SysBOEntity,
} from '@manatos/shared/modern';
import { ownedRecordFieldState } from '../components/entry/OwnedRecordEditor.js';
import type { UiEntryLevel } from '../components/entry/EntryContentRuntime.js';
import { createUiFieldBehavior } from '../components/fields/registry.js';
import { uiDateInputValue } from '../components/fields/types/DateFieldBehavior.js';
import { uiDatetimeInputValue } from '../components/fields/types/DatetimeFieldBehavior.js';
import { uiDurationParts } from '../components/fields/types/DurationFieldBehavior.js';
import { uiVersionParts } from '../components/fields/types/VersionFieldBehavior.js';
import type { UiRuntimeCatalogue } from '../runtime/ctx2-ui-root.js';
import type { UiRecoveryRecord } from '../runtime/surface/recovery.js';
import { restoreRichText, richTextRecovery } from './canonical-rich-text.js';

/** One renderer on the physical Entry, including inline collection editors.
 * Only explicit Field controls participate. No form serialization, credentials,
 * popup menus, record values, or cached nodes across captures. */
export interface UiEntryRenderer {
  readonly root: HTMLElement;
  ready(): boolean;
  refresh(): void;
  language(): MetadataLanguage;
  openRecoveryPicture?(
    field: string,
    files: readonly File[],
    collection: boolean,
  ): void | Promise<void>;
  retainInput?(slot: HTMLElement, input: HTMLInputElement): void;
}

type Input = HTMLInputElement | HTMLTextAreaElement;
type Slot = {
  key: string;
  node: HTMLElement;
  editor: HTMLElement | null;
  controls: Map<string, { input: Input; projected: string }>;
};

function unavailable(): never {
  throw new Error('Entry Field recovery renderer unavailable or changed');
}

function slots(
  owner: UiEntryRenderer,
  level: UiEntryLevel,
  entity: string,
  runtime?: UiRuntimeCatalogue,
) {
  const { root } = owner;
  if (!owner.ready() || !root.isConnected) unavailable();
  const result = new Map<string, Slot>();
  for (const node of root.querySelectorAll<HTMLElement>('[data-entry-typed-field]')) {
    const form = node.closest<HTMLElement>('[data-entry-field]');
    const field = form?.dataset.entryField;
    const layout = form?.closest<HTMLElement>('[data-entry-layout-id]')?.dataset.entryLayoutId;
    const tab = node.closest<HTMLElement>('[data-entry-tab-index]')?.dataset.entryTabIndex;
    const kind = node.dataset.entryTypedField;
    if (!field || !layout || !kind) unavailable();
    const item = node.closest('.manatos-collection-draft');
    // The logical record/draft remains in native CTX2. The rendered scope
    // identifies it; never match a private Field against the root Entry.
    const relationship = node.closest<HTMLElement>('[data-entry-owned-relationship]')?.dataset
      .entryOwnedRelationship;
    const resource = relationship ? level.data.ownedRecords?.[relationship] : undefined;
    const binding = relationship
      ? resolveOwnedRecordBinding(
          entity,
          relationship,
          (key) => runtime?.entityMetadata(key) as SysBOMetadata<SysBOEntity> | undefined,
        )
      : null;
    if (
      relationship &&
      (!binding ||
        resource?.status !== 'ready' ||
        !resource.current ||
        resource.entityKey !== binding.target.key)
    )
      unavailable();
    const draft = item
      ? relationship
        ? resource?.collectionItemDraft
        : level.data.collectionItemDraft
      : undefined;
    if (item && !draft) unavailable();
    const entityKey = draft?.entityKey ?? binding?.target.key ?? entity;
    const fields =
      binding && resource
        ? ownedRecordFieldState(binding, resource, runtime)?.fields
        : level.state.fields;
    const state = (draft?.fields ?? fields)?.[field];
    const definition = runtime?.entityMetadata(entityKey)?.fieldDefinition[field];
    if (
      !definition ||
      (definition.type !== kind && !(definition.type === 'string' && kind === 'enum'))
    )
      unavailable();
    const key = JSON.stringify([
      tab,
      layout,
      draft?.collectionKey,
      entityKey,
      field,
      kind,
      ...(relationship ? [relationship] : []),
    ]);
    if (result.has(key)) unavailable();
    const value = (draft?.current ?? resource?.current ?? level.data.current)?.[field];
    const editable = state?.visible && state.editable && !form?.classList.contains('is-readonly');
    if (definition.sensitive) {
      // Protected input is owned by the private operation service. Never
      // project even a readonly sensitive value into the recovery record.
      continue;
    }
    const editor = node.querySelector<HTMLElement>('[data-rich-text-field]');
    if (!node.querySelector('[data-entry-control]') || (kind === 'richText') !== !!editor)
      unavailable();
    const slot: Slot = { key, node, editor, controls: new Map() };
    result.set(key, slot);
    // Selectors and checkboxes publish atomic changes through the normal owner.
    // Pictures have their own private resource and editor recovery boundary.
    if (
      !editable ||
      ['enum', 'reference', 'boolean', 'picture', 'pictures', 'weekdays'].includes(kind)
    )
      continue;
    const parts: Record<string, string> | null =
      kind === 'version'
        ? uiVersionParts(value)
        : kind === 'duration'
          ? uiDurationParts(value)
          : null;
    const controls = node.querySelectorAll<Input>(
      'input[data-entry-control], textarea[data-entry-control], input[data-duration-part], input[data-version-part]',
    );
    if (controls.length !== (parts ? Object.keys(parts).length : 1)) unavailable();
    for (const input of controls) {
      if (input.disabled || input.readOnly) continue;
      if (
        input.type === 'password' ||
        input.type === 'file' ||
        input.type === 'hidden' ||
        input.validity.badInput
      )
        continue;
      const part = input.dataset.durationPart ?? input.dataset.versionPart ?? '';
      if (slot.controls.has(part) || (parts ? !Object.hasOwn(parts, part) : part !== ''))
        unavailable();
      const projected = parts
        ? parts[part]!
        : kind === 'date'
          ? uiDateInputValue(value)
          : kind === 'datetime'
            ? uiDatetimeInputValue(value)
            : kind === 'richText'
              ? String(value ?? '')
              : createUiFieldBehavior(entityKey, field, runtime).formatText(
                  value,
                  owner.language(),
                );
      // datetime-local shortens zero seconds. Use the same native sanitization
      // as the live projection without writing to the user's control.
      let normalized = projected;
      if (
        input.value !== projected &&
        (kind === 'date' || kind === 'datetime' || input.type === 'number')
      ) {
        const probe = input.cloneNode(false) as Input;
        probe.value = projected;
        normalized = probe.value;
      }
      slot.controls.set(part, { input, projected: normalized });
    }
  }
  return result;
}

export function flushEntryEditors(owner: UiEntryRenderer) {
  if (!owner.ready() || !owner.root.isConnected) unavailable();
  for (const editor of owner.root.querySelectorAll<HTMLElement>(
    '[data-entry-typed-field="richText"] [data-rich-text-field]',
  ))
    richTextRecovery(editor)?.flush(editor);
}

const focusTarget =
  '.manatos-enum-trigger, .manatos-reference-trigger, input[type="checkbox"][data-entry-control], select[data-entry-control], button[data-entry-control]';

export function readEntryRenderer(
  owner: UiEntryRenderer,
  level: UiEntryLevel,
  entity: string,
  runtime: UiRuntimeCatalogue | undefined,
  includeFocus: boolean,
) {
  const inputs = [],
    editors = [];
  let focus: UiRecoveryRecord | undefined;
  const active = includeFocus ? owner.root.ownerDocument.activeElement : null;
  for (const { key, node, controls, editor } of slots(owner, level, entity, runtime).values()) {
    const editorState = editor
      ? richTextRecovery(editor)?.capture(editor, includeFocus)
      : undefined;
    if (editorState) editors.push({ key, state: editorState });
    for (const [part, { input, projected }] of controls) {
      // Preserve unfinished text, including an IME's readable buffer. Never
      // claim to capture an opaque browser badInput value as an empty string.
      if (input.value !== projected) {
        if (editorState && editorState.mode !== 'source') unavailable();
        inputs.push({ key, part, projected, value: input.value });
      }
      if (active === input) {
        focus = {
          key,
          part,
          start: input.selectionStart,
          end: input.selectionEnd,
          direction: input.selectionDirection,
        };
      }
    }
    if (active && node.contains(active) && active.matches(focusTarget)) {
      const buttonIndex = active.matches('button[data-entry-control]')
        ? Array.from(node.querySelectorAll('button[data-entry-control]')).indexOf(active)
        : -1;
      focus = { key, part: null, ...(buttonIndex >= 0 ? { buttonIndex } : {}) };
    }
  }
  return { inputs, editors, focus };
}

type RendererState = ReturnType<typeof readEntryRenderer>;
export async function restoreEntryRenderer(
  owner: UiEntryRenderer,
  level: UiEntryLevel,
  entity: string,
  runtime: UiRuntimeCatalogue | undefined,
  state: RendererState,
  current: () => boolean,
) {
  owner.refresh();
  if (!current() || !Array.isArray(state?.inputs) || !Array.isArray(state.editors)) unavailable();
  const targets = slots(owner, level, entity, runtime);
  const stillOwned = (slot: Slot) => current() && owner.ready() && owner.root.contains(slot.node);
  const seen = new Set<Element>();
  for (const { key, state: editorState } of state.editors) {
    const slot = targets.get(key);
    if (!slot?.editor || seen.has(slot.editor) || !stillOwned(slot)) unavailable();
    seen.add(slot.editor);
    await restoreRichText(slot.editor, editorState, () => stillOwned(slot));
  }
  for (const { key, part, value, projected } of state.inputs) {
    const slot = targets.get(key);
    const target = slot?.controls.get(part);
    if (
      !slot ||
      !stillOwned(slot) ||
      !target ||
      target.projected !== projected ||
      (slot.editor &&
        state.editors.some((item) => item.key === key && item.state.mode !== 'source')) ||
      seen.has(target.input) ||
      typeof value !== 'string'
    )
      unavailable();
    const { input } = target;
    if (
      (!(input instanceof HTMLInputElement) && !slot.editor) ||
      !slot.node.contains(input) ||
      input.readOnly ||
      input.disabled
    )
      unavailable();
    seen.add(input);
    input.value = value;
    if (input.value !== value) unavailable();
    // Markdown source projections already reconcile only authoritative value changes.
    if (input instanceof HTMLInputElement) owner.retainInput?.(slot.node, input);
  }
  if (state.focus) {
    const { key, part, start, end, direction } = state.focus;
    const slot = typeof key === 'string' && targets.get(key);
    if (!slot || !stillOwned(slot)) unavailable();
    if (part === null) {
      const buttonIndex = state.focus.buttonIndex;
      const target =
        typeof buttonIndex === 'number'
          ? slot.node.querySelectorAll<HTMLButtonElement>('button[data-entry-control]')[buttonIndex]
          : (slot.node.querySelector<HTMLElement>(
              '.manatos-enum-trigger, .manatos-reference-trigger',
            ) ?? slot.node.querySelector<HTMLElement>(focusTarget));
      if (!target) unavailable();
      target.focus({ preventScroll: true });
    } else {
      const target = typeof part === 'string' && slot.controls.get(part)?.input;
      if (!target || !slot.node.contains(target)) unavailable();
      target.focus({ preventScroll: true });
      if (typeof start === 'number' && typeof end === 'number')
        target.setSelectionRange(
          start,
          end,
          direction === 'forward' || direction === 'backward' ? direction : 'none',
        );
    }
  }
}
