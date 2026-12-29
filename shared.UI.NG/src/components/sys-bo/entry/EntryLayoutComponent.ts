import { Component, input } from '@angular/core';
import { NgComponentOutlet } from '@angular/common';
import type { Type } from '@angular/core';
import type { UiEntryLayoutItem } from '@manatos/shared-ui';
import { EntryLayoutUnderConstructionComponent } from './EntryLayoutUnderConstructionComponent';
import { EntryLayoutContextualHelpComponent } from './EntryLayoutContextualHelpComponent';
import { EntryLayoutInformationPanelComponent } from './EntryLayoutInformationPanelComponent';
import { EntryLayoutWorkflowInputComponent } from './EntryLayoutWorkflowInputComponent';
import { EntryLayoutCollectionEditorComponent } from './EntryLayoutCollectionEditorComponent';
import { EntryLayoutAvailabilityComponent } from './EntryLayoutAvailabilityComponent';
import { Org } from '../complex/org/Org';

type ComponentItem = Extract<UiEntryLayoutItem, { kind: 'component' }>;

/** Semantic component registration belongs to this elementary component slot, not the Entry host. */
const semanticComponents: Readonly<Record<string, Type<unknown>>> = {
  'contextual-help': EntryLayoutContextualHelpComponent,
  'information-panel': EntryLayoutInformationPanelComponent,
  'workflow-input': EntryLayoutWorkflowInputComponent,
  'collection-editor': EntryLayoutCollectionEditorComponent,
  availability: EntryLayoutAvailabilityComponent,
  org: Org,
};

@Component({
  selector: 'manatos-entry-layout-component',
  standalone: true,
  imports: [NgComponentOutlet],
  host: { style: 'display: contents' },
  templateUrl: './EntryLayoutComponent.html',
})
export class EntryLayoutComponent {
  readonly item = input.required<ComponentItem>();
  protected renderer(key: string): Type<unknown> {
    return semanticComponents[key] ?? EntryLayoutUnderConstructionComponent;
  }
}
