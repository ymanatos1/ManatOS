import { Component, computed } from '@angular/core';
import { resolvePopupTextParts, type UiPopupNoteDefinition } from '@manatos/shared-ui';
import { ContentItemBase } from './PopupContentBase';

/**
 * Owns the translated informational text/icon slot; its HTML is distinct
 * from action and credential components to avoid accidental input side effects.
 */
@Component({
  selector: 'manatos-popup-note-content',
  standalone: true,
  host: { style: 'display: contents' },
  templateUrl: './PopupNoteContent.html',
  styles: ['.auth-popup-top-note > .bi { margin-inline-end: 0.4em; }'],
})
export class PopupNoteContent extends ContentItemBase {
  protected readonly item = computed(() => this.definition() as UiPopupNoteDefinition);
  protected readonly parts = computed(() =>
    resolvePopupTextParts(this.item().text, this.language()),
  );
}
