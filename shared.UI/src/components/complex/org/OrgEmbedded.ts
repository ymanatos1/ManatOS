import { EntryComponent } from '../../entry/embedded/Entry.js';
import type { UiEmbeddedLayoutWriter, UiSemanticLayoutNode } from '../../../runtime/component.js';

/** Org is an embedded Entry component, not a CTX level or a Field editor. */
export class OrgEmbedded extends EntryComponent {
  populateLayout(target: UiSemanticLayoutNode, writer: UiEmbeddedLayoutWriter): void {
    writer.add(target, 'toolbar', 'region', '[data-org-toolbar]');
    writer.add(target, 'hierarchy', 'region', '[data-org-viewport]');
  }
}
