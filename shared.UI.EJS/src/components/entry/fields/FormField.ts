import { renderNativeComponent } from '../../native-template.js';
import {
  uiEntryFieldPresentation,
  uiEntryNativeFieldKind,
  type UiEntryFieldHistory,
  uiEntryReadOnlyRepresentation,
  updateUiReadonlyJson,
  type UiEntryLevel,
  createUiFieldBehavior,
  type UiEntryFieldPresentation,
  type UiEntryLayoutItem,
  type UiEntryPresentationExpressionContext,
} from '@manatos/shared-ui';
import type { MetadataLanguage } from '@manatos/shared/modern';
import type { UiRuntimeCatalogue } from '@manatos/shared-ui';
import { updateEntryFieldControl } from './FieldComponents.js';
import {
  disposeFieldToolsMenu,
  mountFieldToolsMenu,
  updateFieldToolAvailability,
} from './FieldToolsMenu.js';
import { renderEntryLayoutField } from './EntryLayoutField.js';
import { renderEntryLayoutDeferred } from './EntryLayoutDeferred.js';
import { renderEntryLayoutCollection } from './EntryLayoutCollection.js';
import { renderEntryLayoutGroup } from './EntryLayoutGroup.js';
import { renderEntryLayoutUnderConstruction } from './EntryLayoutUnderConstruction.js';
import { renderEntryLayoutAction } from './EntryLayoutAction.js';
/** Native FormField composes the typed Field slot and its distinct Tools child.
 * Its own HTML declares the label, typed Field and validation placeholders;
 * typed renderers handle control values while FieldToolsMenu handles actions.
 * Do not insert Tools invisibly from EntryFieldComponent. Debug here when
 * a typed control is missing. */
export function renderFormField(
  field: UiEntryFieldPresentation,
  runtime?: UiRuntimeCatalogue,
): string {
  const policy = createUiFieldBehavior(field.entityKey, field.field, runtime).control;
  const labelTools = field.presentation?.toolsPlacement === 'label-end' && policy.tools.length > 0;
  let controlClass = '';
  if (policy.tools.length > 0 && !labelTools) {
    const debuggerOnly = policy.tools.every((id) => id === 'inspect-ctx');
    controlClass = `${policy.semantic && debuggerOnly ? ' is-semantic' : ''} has-field-tools`;
  } else if (policy.semantic) controlClass = ' is-semantic';
  return renderNativeComponent(
    'FormField',
    {
      ToolsClass: labelTools ? ' is-tools-label-end' : '',
      Id: field.layoutId ?? '',
      Field: field.field,
      Type: uiEntryNativeFieldKind(field),
      Label: `${field.label}:`,
      SemanticClass: controlClass,
    },
    {
      Required: field.required ? ' <strong class="manatos-form-required">(*)</strong>' : '',
      LabelTools: labelTools ? '<span data-entry-field-tools-slot></span>' : '',
    },
  );
}
/**
 * Entry presentation policy registry. Adding a layout kind requires a registered
 * renderer, not a new switch in the framework or consumer host.
 * Each renderer owns exactly one kind's markup; nesting delegates to the same
 * registry and never invents a second layout/data model.
 */
type EntryRenderer = (
  item: UiEntryLayoutItem,
  entityKey: string,
  language: MetadataLanguage,
  runtime?: UiRuntimeCatalogue,
) => string;
export const entryLayoutSpan = (value: number): number =>
  Number.isInteger(value) && value >= 1 && value <= 12 ? value : 12;
const layoutRenderers = new Map<UiEntryLayoutItem['kind'], EntryRenderer>();

layoutRenderers.set('field', renderEntryLayoutField);
layoutRenderers.set('deferred', renderEntryLayoutDeferred);
layoutRenderers.set('action', renderEntryLayoutAction);
layoutRenderers.set('collection', (item) =>
  renderEntryLayoutCollection(item as Extract<UiEntryLayoutItem, { kind: 'collection' }>),
);
// Passive native-only leaves own no actions or state. Their concrete markup
// is in EntryBreak.html / EntrySpacer.html; do not invent owner classes solely
// to forward calls to the generic template renderer.
layoutRenderers.set('break', (item) => renderNativeComponent('EntryBreak', { Id: item.layoutId }));
layoutRenderers.set('spacer', (item) =>
  renderNativeComponent('EntrySpacer', { Id: item.layoutId, Span: entryLayoutSpan(item.span) }),
);
layoutRenderers.set('column', renderEntryLayoutGroup);
layoutRenderers.set('component', renderEntryLayoutUnderConstruction);
layoutRenderers.set('inline', renderEntryLayoutGroup);

/** Fail closed for unknown kinds; no silent fallback or unregistered behavior.
 * UIS ownership: recursive Entry layout composition through the registered EJS kind renderers, with each concrete HTML child kept in its named template. */
export function renderEntryLayout(
  items: readonly UiEntryLayoutItem[],
  entityKey: string,
  language: MetadataLanguage,
  runtime?: UiRuntimeCatalogue,
): string {
  return renderNativeComponent(
    'EntryFields',
    {},
    {
      Items: items
        .map((item) => {
          const renderer = layoutRenderers.get(item.kind);
          if (!renderer) throw new Error(`Unregistered Entry layout kind: ${item.kind}`);
          return renderer(item, entityKey, language, runtime);
        })
        .join(''),
    },
  );
}

/** The FormField child owns its visibility, dirty/invalid state, issues and
 * typed-control refresh. Never make EntryPageHost walk FormField descendants;
 * keep canonical presentation construction at the semantic metadata boundary.
 * Debug: updateEntryFieldControl -> concrete Field.update; tool state in
 * updateFieldToolAvailability; neither method writes #data.current.
 */
export function updateEntryFormFields(
  section: HTMLElement,
  level: UiEntryLevel,
  entityKey: string,
  language: MetadataLanguage,
  inspectAllowed = false,
  canReadEntity: ((entityKey: string) => boolean) | undefined = undefined,
  canCreateEntity: ((entityKey: string) => boolean) | undefined = undefined,
  expressionContext?: UiEntryPresentationExpressionContext,
  runtime?: UiRuntimeCatalogue,
): void {
  const authorizedReferences = Object.fromEntries(
    Object.entries(level.data.references).filter(([key]) => canReadEntity?.(key) === true),
  );
  for (const node of section.querySelectorAll<HTMLElement>('[data-entry-readonly-field]')) {
    const fieldName = node.dataset['entryReadonlyField'];
    const kind = node.dataset['entryRepresentation'];
    if (
      !fieldName ||
      !kind ||
      !/^(summary|readonly-control|badge|portrait|entry-link|period|json)$/.test(kind)
    )
      continue;
    const model = uiEntryFieldPresentation(
      entityKey,
      fieldName,
      level.data.current?.[fieldName],
      language,
      node.closest<HTMLElement>('.manatos-entry-layout-field')?.dataset['entryLabelOverride'] ||
        undefined,
      typeof level.data.current?.id === 'string' ? level.data.current.id : undefined,
      level.data.references,
      level.state.fields[fieldName],
      undefined,
      level.data.referenceCatalogueStatus,
      level.state.entry.uiViewKey,
      runtime,
      level.control.invocation.presentation.fieldToolsVisible !== false,
    );
    if (!model) continue;
    const authorizedModel = {
      ...model,
      canViewOwning: canReadEntity?.(model.entityKey) === true,
      ...(model.relatedEntityKey
        ? { canViewRelated: canReadEntity?.(model.relatedEntityKey) === true }
        : {}),
    };
    node.hidden = !model.visible;
    const layoutField = node.closest<HTMLElement>('.manatos-entry-layout-field');
    if (layoutField) layoutField.hidden = !model.visible;
    const labelNode = node.querySelector<HTMLElement>('.manatos-entry-readonly-label');
    if (labelNode) {
      labelNode.hidden = kind === 'portrait';
      labelNode.textContent = kind === 'portrait' ? '' : `${model.label}:`;
    }
    const target = node.querySelector<HTMLElement>('.manatos-entry-readonly-value');
    if (!target) continue;
    const relatedFields = (node.dataset['entryRelatedFields'] ?? '').split(',').filter(Boolean);
    const display = uiEntryReadOnlyRepresentation(
      authorizedModel,
      kind as import('@manatos/shared/modern').SysBOUIFieldRepresentation,
      level.data.current,
      relatedFields,
      level.state.entry.uiViewKey,
      authorizedReferences,
      undefined,
      expressionContext,
      runtime,
    );
    const toolsSlot = node.querySelector<HTMLElement>('[data-entry-field-tools-slot]');
    if (toolsSlot) {
      const toolField = { ...authorizedModel, readOnly: true };
      mountFieldToolsMenu(toolsSlot, toolField, runtime);
      updateFieldToolAvailability(node, toolField, inspectAllowed);
    }
    const previous = toolsSlot ? toolsSlot.nextElementSibling : target.firstElementChild;
    if (
      display.kind === 'json' &&
      previous instanceof HTMLElement &&
      previous.classList.contains('manatos-entry-json')
    ) {
      updateUiReadonlyJson(previous, display, model.label);
      continue;
    }
    if (
      display.navigation &&
      previous instanceof HTMLButtonElement &&
      previous.dataset['entryReferenceEntity'] === display.navigation.entityKey &&
      previous.dataset['entryReferenceId'] === display.navigation.id
    ) {
      const icon = previous.querySelector('i');
      if (display.icon) {
        if (icon) icon.className = `bi bi-${display.icon}`;
      } else icon?.remove();
      const labelText = previous.lastChild;
      if (labelText?.nodeType === 3) labelText.textContent = display.text;
      continue;
    }
    if (display.kind === 'portrait' && previous instanceof HTMLImageElement && display.imageUrl) {
      if (previous.getAttribute('src') !== display.imageUrl) previous.src = display.imageUrl;
      previous.alt = model.label;
      continue;
    }
    // Preserve the mounted tools slot and its listeners across every value refresh.
    for (const child of Array.from(target.childNodes)) {
      if (child !== toolsSlot) child.remove();
    }
    if (display.kind === 'portrait') {
      if (display.imageUrl) {
        const image = node.ownerDocument.createElement('img');
        image.className = 'manatos-entry-readonly-portrait';
        image.src = display.imageUrl;
        image.alt = model.label;
        target.append(image);
      }
    } else if (display.auditKind === 'id') {
      const chip = node.ownerDocument.createElement('span');
      chip.className = 'manatos-audit-id-chip';
      chip.title = display.text;
      const code = node.ownerDocument.createElement('code');
      code.textContent = display.text;
      chip.append(code);
      target.append(chip);
    } else if (display.kind === 'json') {
      const viewer = node.ownerDocument.createElement('div');
      viewer.className = 'manatos-entry-json';
      viewer.tabIndex = 0;
      viewer.setAttribute('role', 'group');
      updateUiReadonlyJson(viewer, display, model.label);
      target.append(viewer);
    } else {
      const value = node.ownerDocument.createElement(display.navigation ? 'a' : 'span');
      if (display.navigation) {
        const navigation = display.navigation;
        value.setAttribute(
          'href',
          `/bo/${encodeURIComponent(navigation.entityKey)}/${encodeURIComponent(navigation.id)}`,
        );
        value.dataset['entryReferenceEntity'] = navigation.entityKey;
        value.dataset['entryReferenceId'] = navigation.id;
        value.addEventListener('click', (event) => {
          if (level.control.invocation.presentation.entryLinkTarget === 'page') {
            if (canReadEntity?.(navigation.entityKey) !== true) event.preventDefault();
            return;
          }
          event.preventDefault();
          node.dispatchEvent(
            new CustomEvent('manatos:reference-view', {
              bubbles: true,
              detail: { entityKey: navigation.entityKey, id: navigation.id },
            }),
          );
        });
        for (const iconName of display.linkIcons ?? []) {
          const icon = node.ownerDocument.createElement('i');
          icon.className = `bi bi-${iconName} me-1`;
          icon.setAttribute('aria-hidden', 'true');
          value.append(icon);
        }
      } else if (display.auditKind === 'actor') {
        value.className = 'manatos-audit-actor-chip';
      } else if (display.kind === 'badge') {
        value.className = `manatos-field-badge manatos-field-badge--${display.tone ?? 'secondary'}`;
      }
      if (display.icon) {
        const icon = node.ownerDocument.createElement('i');
        icon.className = `bi bi-${display.icon}`;
        icon.setAttribute('aria-hidden', 'true');
        value.append(icon);
      }
      value.append(node.ownerDocument.createTextNode(display.text));
      target.append(value);
    }
  }
  for (const fieldNode of section.querySelectorAll<HTMLElement>('[data-entry-field]')) {
    if (fieldNode.closest('[data-entry-collection-editor], [data-entry-availability]')) continue;
    const field = fieldNode.dataset['entryField'];
    if (!field) continue;
    const model = uiEntryFieldPresentation(
      entityKey,
      field,
      level.data.current?.[field],
      language,
      fieldNode.closest<HTMLElement>('.manatos-entry-layout-field')?.dataset[
        'entryLabelOverride'
      ] || undefined,
      typeof level.data.current?.id === 'string' ? level.data.current.id : undefined,
      level.data.references,
      level.state.fields[field],
      undefined,
      level.data.referenceCatalogueStatus,
      level.state.entry.uiViewKey,
      runtime,
      level.control.invocation.presentation.fieldToolsVisible !== false,
    );
    if (!model) continue;
    updateEntryFormFieldProjection(
      fieldNode,
      model.relatedEntityKey
        ? {
            ...model,
            canViewRelated: canReadEntity?.(model.relatedEntityKey) === true,
            canCreateRelated: canCreateEntity?.(model.relatedEntityKey) === true,
          }
        : model,
      level.data.history[field],
      inspectAllowed,
      runtime,
    );
  }
}

/** Reuse the same native Field projection for parent and embedded item Fields. */
export function updateEntryFormFieldProjection(
  fieldNode: HTMLElement,
  model: UiEntryFieldPresentation,
  history?: UiEntryFieldHistory,
  inspectAllowed = false,
  runtime?: UiRuntimeCatalogue,
): void {
  const label = fieldNode.querySelector<HTMLElement>('.manatos-form-field-label');
  if (label?.firstChild?.nodeType === 3) label.firstChild.textContent = `${model.label}:`;
  fieldNode.hidden = !model.visible;
  const layoutField = fieldNode.closest<HTMLElement>('.manatos-entry-layout-field');
  if (layoutField) layoutField.hidden = !model.visible;
  fieldNode.classList.toggle('is-changed', model.dirty);
  fieldNode.classList.toggle('is-invalid', !model.valid);
  fieldNode.classList.toggle('is-readonly', model.readOnly);
  const issuesNode = fieldNode.querySelector<HTMLElement>('.manatos-form-field-issues');
  if (issuesNode) {
    issuesNode.textContent = model.issues.join('; ');
    issuesNode.hidden = model.valid;
  }
  updateEntryFieldControl(fieldNode, model, history, runtime);
  updateFieldToolAvailability(fieldNode, model, inspectAllowed);
}

/** Read-only representations also own a canonical Field Tools child. */
export function disposeReadonlyFieldTools(section: HTMLElement): void {
  for (const node of section.querySelectorAll<HTMLElement>(
    '[data-entry-readonly-field] [data-entry-field-tools-slot]',
  ))
    disposeFieldToolsMenu(node);
}
