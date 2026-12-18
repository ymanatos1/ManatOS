import { resolveMetadataText } from '@manatos/shared/modern';
import { Component, inject, input, output } from '@angular/core';
import { ListContext } from '../ListContext';
/**
 * Angular Pagination exposes buttons, page labels and page-size selection through its own
 * template. It forwards native intents, while canonical paging bounds stay in ListPageRuntime.
 * Debug: ListPagination.html and changePageSize().
 */
@Component({
  selector: 'manatos-list-pagination',
  standalone: true,
  templateUrl: './ListPagination.html',
})
export class ListPagination {
  /** Resolve native presentation text without changing UIS state. */
  protected uiText(key: string, language: 'EN' | 'EL'): string {
    return resolveMetadataText(`@UIS.${key}`, language);
  }

  readonly context = inject(ListContext, { optional: true });
  protected language(): 'EN' | 'EL' {
    return this.context?.language() ?? 'EN';
  }
  readonly embeddedPaging = input<{
    readonly page: number;
    readonly pageSize: number;
    readonly total: number;
    readonly totalPages: number;
  } | null>(null);
  readonly embeddedLanguage = input<'EN' | 'EL'>('EN');
  readonly embeddedLoading = input(false);
  readonly embeddedPageAction = output<{
    action: 'first' | 'previous' | 'next' | 'last' | 'size';
    value?: string;
  }>();
  protected page(action: 'first' | 'previous' | 'next' | 'last'): void {
    if (this.embeddedPaging() && !this.embeddedLoading()) {
      this.embeddedPageAction.emit({ action });
    }
  }
  protected onPageSize(event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLSelectElement)) return;
    if (this.embeddedPaging()) {
      if (!this.embeddedLoading()) {
        this.embeddedPageAction.emit({ action: 'size', value: target.value });
      }
    } else {
      this.context?.dispatchControl('list-pagination', target.value);
    }
  }
}
