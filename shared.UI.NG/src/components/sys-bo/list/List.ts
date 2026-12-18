import { uiInvocationEntityKey } from '@manatos/shared-ui';
import { resolveMetadataText } from '@manatos/shared/modern';
import {
  Component,
  computed,
  effect,
  inject,
  OnDestroy,
  signal,
  ViewEncapsulation,
  TemplateRef,
  output,
  input,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { ListContext } from './ListContext';
import type { MetadataLanguage } from '@manatos/shared/modern';
import {
  uiEntryRelatedViewActionColumn,
  uiListColumnLayout,
  uiListNotice,
  UiDelayedActivityPresentation,
  type UiListColumn,
  type UiFieldReferences,
} from '@manatos/shared-ui';
import { ListHeader } from './header/ListHeader';
import { ListColumnsRow } from './columns/ListColumnsRow';
import { ListRow } from './ListRow';
import { ListPagination } from './pagination/ListPagination';

/** UIS ownership: the header, columns, keyed rows, pagination and optional actions; only row children are replaced when record identities change. */
@Component({
  selector: 'manatos-list',
  standalone: true,
  imports: [ListHeader, ListColumnsRow, ListRow, ListPagination, NgTemplateOutlet],
  styleUrls: ['./List.css', '../fields/FieldDisplay.css'],
  encapsulation: ViewEncapsulation.None,
  templateUrl: './List.html',
})
export class List implements OnDestroy {
  /** Resolve native presentation text without changing UIS state. */
  protected uiText(key: string, language: 'EN' | 'EL'): string {
    return resolveMetadataText(`@UIS.${key}`, language);
  }

  protected readonly context = inject(ListContext, { optional: true });
  readonly embeddedRows = input<readonly Readonly<Record<string, unknown>>[] | null>(null);
  /** Optional composition slot; the ordinary List creates no expansion state. */
  readonly embeddedRowTemplate = input<TemplateRef<{
    $implicit: Readonly<Record<string, unknown>>;
    index: number;
    columns: readonly UiListColumn[];
  }> | null>(null);
  readonly embeddedEmptyText = input('');
  /** Initial opening only; embedded collections do not use this presentation. */
  readonly showPageNotice = input(false);
  protected readonly listNotice = computed(() => {
    if (!this.showPageNotice() || this.embeddedRows() !== null) return null;
    const level = this.context?.level();
    const entityKey = String(uiInvocationEntityKey(level?.control.invocation.entityName) ?? '');
    const metadata = this.context?.runtimeCatalogue()?.entityUIMetadata(entityKey);
    return uiListNotice(
      metadata,
      level?.state.list.view ?? 'main',
      this.context?.language() ?? 'EN',
    );
  });
  readonly openingVeil = input(false);
  readonly openingSpinner = input(false);
  readonly embeddedColumns = input<readonly UiListColumn[]>([]);
  readonly embeddedEntityKey = input('');
  readonly embeddedLanguage = input<MetadataLanguage>('EN');
  readonly embeddedReferences = input<UiFieldReferences>({});
  readonly embeddedLayout = input<'panel-list' | 'table-list'>('table-list');
  readonly embeddedViewAction = input(false);
  readonly embeddedLoading = input(false);
  /** The Entry's own loading presentation takes precedence over its child List. */
  readonly embeddedParentLoading = input(false);
  protected readonly loadingSpinner = signal(false);
  private readonly loadingActivity = new UiDelayedActivityPresentation((state) => {
    this.loadingSpinner.set(state.visible);
  });
  readonly embeddedPaging = input<{
    readonly page: number;
    readonly pageSize: number;
    readonly total: number;
    readonly totalPages: number;
  } | null>(null);
  readonly embeddedPageAction = output<{
    action: 'first' | 'previous' | 'next' | 'last' | 'size';
    value?: string;
  }>();
  readonly embeddedSort = output<string>();
  readonly embeddedSortField = input<string | null>(null);
  readonly embeddedSortDirection = input<string | null>(null);
  /** Sorting is meaningful across the full result set, not just the visible page. */
  protected readonly sortAvailable = computed(() =>
    this.embeddedRows() !== null
      ? (this.embeddedPaging()?.total ?? this.embeddedRows()?.length ?? 0) > 1
      : (this.context?.level()?.state.list.total ?? 0) > 1,
  );
  protected readonly displayColumns = computed(() =>
    this.embeddedViewAction()
      ? [...this.embeddedColumns(), uiEntryRelatedViewActionColumn(this.embeddedLanguage())]
      : this.embeddedColumns(),
  );
  /** Derived from canonical List inputs; CSS distributes surplus width on resize. */
  protected readonly columnLayout = computed(() => {
    const embeddedRows = this.embeddedRows();
    const level = this.context?.level();
    const columns = embeddedRows !== null ? this.displayColumns() : (this.context?.columns() ?? []);
    const rows = embeddedRows ?? level?.data.list ?? [];
    const references = embeddedRows !== null ? this.embeddedReferences() : level?.data.references;
    return uiListColumnLayout(columns, rows, references);
  });
  readonly embeddedRowOpen = output<Readonly<Record<string, unknown>>>();
  readonly rowSelected = output<string>();
  readonly rowConfirmed = output<string>();

  constructor() {
    effect(() => {
      const embedded = this.embeddedRows() !== null;
      const pending = embedded
        ? this.embeddedLoading() && !this.embeddedParentLoading()
        : this.context?.level()?.state.list.loading === true && !this.openingVeil();
      // Locking is immediate via canonical loading; the spinner alone is delayed.
      this.loadingActivity.setPending(pending, !pending);
    });
  }

  ngOnDestroy(): void {
    this.loadingActivity.dispose();
  }
}
