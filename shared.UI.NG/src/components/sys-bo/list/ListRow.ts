import { resolveMetadataText } from '@manatos/shared/modern';
import { uiListRowExcluded } from '@manatos/shared-ui';
import { Component, inject, input, output } from '@angular/core';
import { ListContext } from './ListContext';
import type { MetadataLanguage } from '@manatos/shared/modern';
import type { UiListColumn, UiFieldReferences } from '@manatos/shared-ui';
import { ListCell } from './ListCell';
/** Each row and its cells share #data.list[index] as their flat expression scope.
 * UIS ownership: one row and the ordered Cell children for the selected view; do not move cell ownership to List. */
@Component({
  selector: 'manatos-list-row',
  standalone: true,
  imports: [ListCell],
  host: {
    class: 'manatos-list-row',
    role: 'row',
    'data-list-layout': 'ListRow',
    '[attr.data-list-row-index]': 'index()',
    '[class.manatos-list-selectable-row]': 'selectable()',
    '[attr.aria-disabled]': 'excluded() ? true : null',
    '[attr.title]': 'excluded() ? unavailableCaption() : null',
    '[attr.aria-selected]': 'selectable() ? selected() : null',
    '[attr.tabindex]': 'selectable() ? 0 : null',
    '(click)': 'choose($event)',
    '(dblclick)': 'confirm($event)',
    '(keydown.enter)': 'choose($event)',
    '(keydown.space)': 'choose($event)',
  },
  templateUrl: './ListRow.html',
})
export class ListRow {
  readonly index = input.required<number>();
  protected readonly context = inject(ListContext, { optional: true });
  readonly embeddedRow = input<Readonly<Record<string, unknown>> | null>(null);
  readonly embeddedColumns = input<readonly UiListColumn[] | null>(null);
  readonly embeddedEntityKey = input('');
  readonly embeddedLanguage = input<MetadataLanguage>('EN');
  readonly embeddedReferences = input<UiFieldReferences>({});
  readonly embeddedRowOpen = output<Readonly<Record<string, unknown>>>();
  readonly rowSelected = output<string>();
  readonly rowConfirmed = output<string>();
  protected selectable(): boolean {
    return (
      this.embeddedRow() === null &&
      !this.excluded() &&
      (this.context?.level()?.state.list.selectionMode ?? 'none') !== 'none'
    );
  }
  protected excluded(): boolean {
    const level = this.context?.level();
    const id = level?.data.list[this.index()]?.id;
    return (
      this.embeddedRow() === null &&
      !!level &&
      level.state.list.selectionMode !== 'none' &&
      typeof id === 'string' &&
      uiListRowExcluded(level, id)
    );
  }
  protected unavailableCaption(): string {
    return resolveMetadataText(
      '@UIS.ListEntryNotEligibleSelection',
      this.context?.language() ?? 'EN',
    );
  }
  protected selected(): boolean {
    const level = this.context?.level();
    const id = level?.data.list[this.index()]?.['id'];
    return typeof id === 'string' && Boolean(level?.data.listModel.selectedIds.includes(id));
  }
  protected confirm(event: MouseEvent): void {
    const level = this.context?.level();
    if (
      this.embeddedRow() !== null ||
      level?.control.host !== 'popup' ||
      level.state.list.selectionMode !== 'single'
    )
      return;
    const target = event.target;
    if (target instanceof Element && target.closest('button, input, select, textarea')) return;
    const row = this.context?.level()?.data.list[this.index()];
    const id = row?.['id'];
    if (!this.selectable() || typeof id !== 'string') return;
    // Route through the same selection/validation as the popup's Select button.
    if (target instanceof Element && target.closest('a')) event.preventDefault();
    this.rowConfirmed.emit(id);
  }
  protected choose(event: Event): void {
    const embedded = this.embeddedRow();
    if (embedded !== null) {
      const target = event.target;
      if (
        event instanceof MouseEvent &&
        target instanceof Element &&
        target.closest('a[data-uis-entry-own-link], [data-entry-related-view-row]')
      ) {
        event.preventDefault();
        this.embeddedRowOpen.emit(embedded);
      }
      return;
    }
    if (!this.selectable()) {
      if (this.excluded()) event.preventDefault();
      return;
    }
    const target = event.target;
    if (target instanceof Element && target !== (event.currentTarget as Element)) {
      const interactive = target.closest('a, button, input, select, textarea');
      if (interactive) {
        // In a selector popup the whole row, including its display link, selects.
        // Ordinary List-page links keep their usual navigation behavior.
        if (interactive.tagName !== 'A' || this.context?.level()?.control.host !== 'popup') return;
        event.preventDefault();
      }
    }
    const row = this.context?.level()?.data.list[this.index()];
    const id = row?.['id'];
    if (typeof id !== 'string') return;
    if (event instanceof KeyboardEvent) event.preventDefault();
    this.rowSelected.emit(id);
  }
}
