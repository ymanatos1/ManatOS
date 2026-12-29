import { resolveMetadataText, type MetadataLanguage } from '@manatos/shared/modern';
import type { UiEntryLayoutItem } from '@manatos/shared-ui';
import { renderNativeComponent } from '../../native-template.js';
import { entryLayoutSpan } from './FormField.js';
import { renderEntryLayoutContextualHelp } from './EntryLayoutContextualHelp.js';
import { renderEntryLayoutInformationPanel } from './EntryLayoutInformationPanel.js';
import { renderEntryLayoutWorkflowInput } from './EntryLayoutWorkflowInput.js';
import { renderEntryCollectionEditor } from '../EntryCollectionEditor.js';
import { renderEntryAvailability } from '../EntryAvailability.js';
import { renderEntryOrg } from '../complex/org/Org.js';

/** Renderer selection belongs to the elementary component registry, not the Entry host. */
const semanticRenderers: Readonly<Record<string, (item: UiEntryLayoutItem) => string>> = {
  'contextual-help': renderEntryLayoutContextualHelp,
  'information-panel': renderEntryLayoutInformationPanel,
  'workflow-input': renderEntryLayoutWorkflowInput,
  'collection-editor': renderEntryCollectionEditor,
  availability: renderEntryAvailability,
  org: renderEntryOrg,
};

/** Native, noninteractive placeholder for a declared but unfinished Entry component. */
export function renderEntryLayoutUnderConstruction(
  item: UiEntryLayoutItem,
  _entityKey: string,
  language: MetadataLanguage,
): string {
  if (item.kind !== 'component') throw new Error('Invalid Entry component declaration.');
  const registered = semanticRenderers[item.component.key];
  if (registered) return registered(item);
  return renderNativeComponent('EntryUnderConstruction', {
    Id: item.layoutId,
    Span: entryLayoutSpan(item.span),
    Key: item.component.key,
    Label: item.label,
    Message: resolveMetadataText('@UIS.EntryUnderConstruction', language),
  });
}

/** The placeholder owns its language projection; the Entry does not recreate it. */
export function updateEntryLayoutUnderConstruction(
  element: HTMLElement,
  item: Extract<UiEntryLayoutItem, { kind: 'component' }>,
  language: MetadataLanguage,
): void {
  if (element.dataset['entryComponentKey'] !== item.component.key) return;
  const label = element.querySelector('span');
  const status = element.querySelector('small');
  if (label) label.textContent = item.label;
  if (status) status.textContent = resolveMetadataText('@UIS.EntryUnderConstruction', language);
}
