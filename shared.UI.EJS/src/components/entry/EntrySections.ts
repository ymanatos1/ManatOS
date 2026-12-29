import { updateEntryOrganizations, type EjsOrgPort } from './complex/org/Org.js';
import {
  type UiEntryLayoutItem,
  type UiEntryLevel,
  type UiEntryPresentationExpressionContext,
  type UiRuntimeCatalogue,
} from '@manatos/shared-ui';
import type { MetadataLanguage } from '@manatos/shared/modern';
import { updateEntryRelatedCollections } from './EntryRelatedCollection.js';
import { updateEntryLayoutUnderConstruction } from './fields/EntryLayoutUnderConstruction.js';
import { updateEntryLayoutAction } from './fields/EntryLayoutAction.js';
import { updateEntryInformationPanels } from './EntryInformationPanel.js';
import { updateEntryCollectionEditors } from './EntryCollectionEditor.js';
import { updateEntryAvailabilityEditors, type EjsAvailabilityPort } from './EntryAvailability.js';

/** Translate native elementary content in place; a locale change must not
 * recreate Field owners, inputs, action listeners or the Entry layout tree. */
export function updateEntryElementaryLabels(
  panel: HTMLElement,
  items: readonly UiEntryLayoutItem[],
  language: MetadataLanguage,
): void {
  const mounted = new Map(
    Array.from(panel.querySelectorAll<HTMLElement>('[data-entry-layout-id]'))
      .map((element) => [element.dataset['entryLayoutId'], element] as const)
      .filter((item): item is readonly [string, HTMLElement] => !!item[0]),
  );
  const update = (children: readonly UiEntryLayoutItem[]): void => {
    for (const item of children) {
      const element = mounted.get(item.layoutId);
      if (
        item.kind === 'component' &&
        element &&
        item.component.key !== 'contextual-help' &&
        item.component.key !== 'information-panel' &&
        item.component.key !== 'workflow-input' &&
        item.component.key !== 'collection-editor' &&
        item.component.key !== 'availability' &&
        item.component.key !== 'org'
      )
        updateEntryLayoutUnderConstruction(element, item, language);
      else if (item.kind === 'action' && element) updateEntryLayoutAction(element, item);
      if ('content' in item) update(item.content);
    }
  };
  update(items);
}

/** EntrySections coordinates tab composition; each concrete child owns its DOM and native intents. */
export function updateEntrySection(
  panel: HTMLElement,
  items: readonly UiEntryLayoutItem[],
  level: UiEntryLevel,
  entityKey: string,
  language: MetadataLanguage,
  expressionContext?: UiEntryPresentationExpressionContext,
  inspectorAllowed = false,
  runtime?: UiRuntimeCatalogue,
  collectionEditorPort?: EjsAvailabilityPort,
  org?: { tabId: string; port: EjsOrgPort },
): void {
  updateEntryElementaryLabels(panel, items, language);
  updateEntryInformationPanels(
    panel,
    items,
    level,
    entityKey,
    language,
    expressionContext,
    runtime,
  );
  updateEntryRelatedCollections(panel, level, entityKey, language, inspectorAllowed, runtime);
  if (org) updateEntryOrganizations(panel, items, level, org.tabId, language, runtime, org.port);
  if (collectionEditorPort) {
    updateEntryCollectionEditors(panel, items, collectionEditorPort, runtime);
    updateEntryAvailabilityEditors(panel, items, collectionEditorPort, runtime);
  }
}
