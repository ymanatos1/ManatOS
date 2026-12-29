import { uiListAllowsAddAction, uiListCountLabel } from '@manatos/shared-ui';
import { Component, computed, inject } from '@angular/core';
import { ListContext } from '../ListContext';
import { ListFilter } from './ListFilter';
import { ListViews } from './ListViews';
import { ListSearch } from './ListSearch';
import { ListSuperFilters } from './ListSuperFilters';
import { ListAdd } from './ListAdd';
import { FavoredLists } from './FavoredLists';

/** UIS ownership: the count region and the Filter, Views, Search and Add children; each child owns its own control. */
@Component({
  selector: 'manatos-list-header',
  standalone: true,
  imports: [ListFilter, ListViews, ListSearch, ListAdd, ListSuperFilters, FavoredLists],
  templateUrl: './ListHeader.html',
})
export class ListHeader {
  protected readonly countLabel = uiListCountLabel;

  protected readonly context = inject(ListContext);
  protected readonly allowsAddAction = computed(() => {
    const level = this.context.level();
    return !!level && uiListAllowsAddAction(level, this.context.runtimeCatalogue());
  });
}
