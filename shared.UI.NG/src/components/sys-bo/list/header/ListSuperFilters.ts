import { Component, computed, inject } from '@angular/core';
import {
  uiListHasActiveSuperFilters,
  uiListSuperFilterPresentation,
  uiListSuperFiltersHelp,
} from '@manatos/shared-ui';
import { resolveMetadataText } from '@manatos/shared/modern';
import { TransientMenuDirective } from '../../../../runtime/surfaces/TransientMenu';
import { ListContext } from '../ListContext';

@Component({
  selector: 'manatos-list-super-filters',
  standalone: true,
  imports: [TransientMenuDirective],
  templateUrl: './ListSuperFilters.html',
})
export class ListSuperFilters {
  protected readonly context = inject(ListContext);
  protected readonly open = computed(
    () => this.context.level()?.state.list.superFiltersOpen === true,
  );
  protected readonly active = computed(() =>
    uiListHasActiveSuperFilters(this.context.level()?.state.list.superFilters ?? []),
  );
  protected readonly label = computed(() =>
    resolveMetadataText('@UIS.ListSuperFilters', this.context.language()),
  );
  protected readonly dismiss = () => this.context.setSuperFiltersOpen(false);
  protected readonly groups = computed(() =>
    uiListSuperFilterPresentation(
      this.context.level()?.state.list.superFilters ?? [],
      this.context.language(),
    ),
  );
  protected readonly help = computed(() =>
    uiListSuperFiltersHelp(this.groups(), this.context.language()),
  );
  protected toggle(action: string): void {
    this.context.dispatchAction('list-super-filters', action);
  }
}
