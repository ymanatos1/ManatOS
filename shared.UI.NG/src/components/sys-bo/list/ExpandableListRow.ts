import { Component, computed, input, output, signal } from '@angular/core';
import {
  resolveMetadataText,
  type MetadataLanguage,
  type SysBOUIRelatedNestedRowsMetadata,
} from '@manatos/shared/modern';
import {
  uiNestedListRows,
  uiNestedListProjection,
  uiNextRelatedSort,
  type UiRelatedPageState,
  type UiListColumn,
  type UiFieldReferences,
  type UiRuntimeCatalogue,
} from '@manatos/shared-ui';
import { List } from './List';
import { ListRow } from './ListRow';

/** Compositional extension: List owns keyed identity; this row owns expansion only. */
@Component({
  selector: 'manatos-expandable-list-row',
  standalone: true,
  imports: [List, ListRow],
  host: { style: 'display: contents', role: 'presentation' },
  templateUrl: './ExpandableListRow.html',
})
export class ExpandableListRow {
  readonly row = input.required<Readonly<Record<string, unknown>>>();
  readonly index = input.required<number>();
  readonly columns = input.required<readonly UiListColumn[]>();
  readonly entityKey = input.required<string>();
  readonly language = input.required<MetadataLanguage>();
  readonly references = input<UiFieldReferences>({});
  readonly runtime = input<UiRuntimeCatalogue>();
  readonly definition = input<SysBOUIRelatedNestedRowsMetadata | null>(null);
  readonly loading = input(false);
  readonly rowOpen = output<Readonly<Record<string, unknown>>>();
  protected readonly expanded = signal(false);
  protected readonly sort = signal<UiRelatedPageState>({});
  protected readonly hasChildren = computed(() => {
    const definition = this.definition();
    return definition !== null && uiNestedListRows(definition, this.row()).length > 0;
  });
  protected readonly visible = computed(() => this.expanded() && this.hasChildren());
  protected readonly child = computed(() => {
    const definition = this.definition();
    return definition && this.visible()
      ? {
          ...uiNestedListProjection(
            definition,
            this.row(),
            this.language(),
            this.runtime(),
            this.sort(),
          ),
          entityKey: definition.entityKey,
        }
      : null;
  });
  protected sortChildren(field: string): void {
    const definition = this.definition();
    const child = this.child();
    if (!definition || !child || child.rows.length < 2 || this.loading()) return;
    const next = uiNextRelatedSort(child, this.sort(), field);
    if (next) this.sort.set(next);
  }
  protected readonly toggleLabel = computed(() =>
    resolveMetadataText(
      this.visible() ? '@CM.RelatedRowsCollapse' : '@CM.RelatedRowsExpand',
      this.language(),
    ),
  );
}
