import { Component, input, inject, output } from '@angular/core';
import { ListContext } from '../ListContext';

/**
 * Angular ColumnHeader exposes the caption, icon and sort binding in its template. It
 * dispatches sort only when sortable metadata allows it. Debug: sort() and
 * ListColumnHeader.html; do not move this decision into ColumnsRow.
 */
@Component({
  selector: 'manatos-list-column-header',
  standalone: true,
  templateUrl: './ListColumnHeader.html',
})
export class ListColumnHeader {
  protected readonly context = inject(ListContext, { optional: true });
  readonly field = input.required<string>();
  readonly sortable = input(false);
  readonly embedded = input(false);
  readonly embeddedLoading = input(false);
  readonly embeddedSortField = input<string | null>(null);
  readonly embeddedSortDirection = input<string | null>(null);
  readonly sortRequested = output<string>();
  protected sort(): void {
    if (!this.sortable() || this.embeddedLoading()) return;
    if (this.embedded()) this.sortRequested.emit(this.field());
    else this.context?.dispatchAction('list-column-header', 'sort', this.field());
  }
  protected readonly sortState = () =>
    this.embedded()
      ? { sort: this.embeddedSortField(), direction: this.embeddedSortDirection() }
      : this.context?.level()?.state.list;
  readonly caption = input.required<string>();
  readonly index = input.required<number>();
}
