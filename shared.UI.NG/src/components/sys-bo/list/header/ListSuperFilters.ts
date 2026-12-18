import { Component, computed, inject } from '@angular/core';
import { uiListSuperFilterPresentation } from '@manatos/shared-ui';
import { ListContext } from '../ListContext';

@Component({
  selector: 'manatos-list-super-filters',
  standalone: true,
  templateUrl: './ListSuperFilters.html',
})
export class ListSuperFilters {
  protected readonly context = inject(ListContext);
  protected readonly groups = computed(() =>
    uiListSuperFilterPresentation(
      this.context.level()?.state.list.superFilters ?? [],
      this.context.language(),
    ),
  );
  protected toggle(action: string): void {
    this.context.dispatchAction('list-super-filters', action);
  }
}
