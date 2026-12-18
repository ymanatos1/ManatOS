import type {
  UiEmbeddedLayoutWriter,
  UiSemanticLayoutNode,
  UiEmbeddedActionEvent,
} from '../../../runtime/component.js';
import { ListEmbeddedBase, type UiListEffect } from './base.js';

/** Canonical List Add intent; the owning Host performs navigation. */
export class ListAddEmbedded extends ListEmbeddedBase {
  handleAction(event: UiEmbeddedActionEvent): UiListEffect | null {
    return event.action === 'create' ? { type: 'request-create' } : null;
  }
  populateLayout(target: UiSemanticLayoutNode, writer: UiEmbeddedLayoutWriter): void {
    writer.add(target, 'button', 'action', '[data-list-add]');
  }
}
