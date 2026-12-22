import {
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import {
  uiEntryRelatedCollection,
  uiEntryRelatedViews,
  uiEntryRelatedListProjection,
  uiEntryRelatedLocalPage,
  uiEntryMergeReferences,
  uiEntryHideEmptyRelatedToolbarActions,
  uiRelatedMultiViewOwner,
  type UiEntryLayoutItem,
} from '@manatos/shared-ui';
import { resolveMetadataText } from '@manatos/shared/modern';
import { List } from '../list/List';
import { ExpandableListRow } from '../list/ExpandableListRow';
import { MultiViewExpandableList } from '../list/MultiViewExpandableList';
import { TransientMenuDirective } from '../../../runtime/surfaces/TransientMenu';
import { EntryContext } from './EntryContext';
import { injectEntryPresentationLanguage } from './EntryTabPresentation';

type CollectionItem = Extract<UiEntryLayoutItem, { kind: 'collection' }>;

/** Registered metadata collection; it never owns an Entry #level or mutable record. */
@Component({
  selector: 'manatos-entry-layout-collection',
  standalone: true,
  host: { style: 'display: contents' },
  templateUrl: './EntryLayoutCollectionComponent.html',
  imports: [List, ExpandableListRow, MultiViewExpandableList, TransientMenuDirective],
})
export class EntryLayoutCollectionComponent {
  /** Resolve native presentation text without changing UIS state. */
  protected uiText(key: string, language: 'EN' | 'EL'): string {
    return resolveMetadataText(`@UIS.${key}`, language);
  }

  readonly item = input.required<CollectionItem>();
  protected readonly entry = inject(EntryContext);
  protected readonly language = injectEntryPresentationLanguage();
  protected readonly viewsOpen = signal(false);
  protected readonly modeSelector = viewChild<ElementRef<HTMLElement>>('modeSelector');
  protected readonly multiViewOwner = computed(() =>
    uiRelatedMultiViewOwner(this.entry.level()?.control.instanceId ?? '', this.item().reference),
  );
  protected readonly dismissViews = (): void => this.viewsOpen.set(false);
  protected readonly collection = computed(() =>
    uiEntryRelatedCollection(
      this.entry.entityKey(),
      this.item().reference,
      this.entry.level()?.state.entry.uiViewKey,
      this.entry.runtimeCatalogue(),
    ),
  );
  protected readonly views = computed(() => {
    const collection = this.collection();
    return collection
      ? uiEntryRelatedViews(collection, this.language(), this.entry.runtimeCatalogue())
      : [];
  });
  protected readonly view = computed(
    () =>
      this.views().find((view) => view.key === this.resource()?.viewKey) ??
      this.views().find((view) => view.key === this.collection()?.relatedListView) ??
      this.views()[0],
  );
  protected readonly hideEmptyViews = computed(() => {
    const resource = this.resource();
    return uiEntryHideEmptyRelatedToolbarActions(resource);
  });
  protected readonly inspectAllowed = computed(
    () => this.entry.inspectorAllowed() && !!this.resource(),
  );
  protected inspectLabel(): string {
    return resolveMetadataText('@CM.FieldToolInspect', this.language());
  }
  protected inspectRelated(): void {
    this.entry.inspectRelatedCollection(this.item().reference);
  }
  protected readonly resource = computed(
    () => this.entry.level()?.data.relatedCollections?.[this.item().reference],
  );
  constructor() {
    effect(() => {
      if (this.collection()?.multiView || this.resource()?.loading || this.hideEmptyViews())
        this.viewsOpen.set(false);
    });
  }
  protected readonly title = computed(() => {
    const collection = this.collection();
    return collection
      ? resolveMetadataText(collection.label, this.language())
      : this.item().reference;
  });
  protected readonly emptyMessage = computed(() =>
    this.resource()?.complete === false
      ? resolveMetadataText('@CM.RelatedCollectionIncomplete', this.language())
      : (this.view()?.emptyText ?? ''),
  );
  protected readonly paging = computed(() =>
    this.view()
      ? uiEntryRelatedLocalPage(this.resource()?.rows ?? [], this.view()!, this.resource() ?? {})
      : { rows: [], page: 1, pageSize: 10, total: 0, totalPages: 0 },
  );
  protected readonly list = computed(() =>
    this.view()
      ? uiEntryRelatedListProjection(this.view()!, this.paging().rows, this.language())
      : { columns: [], rows: [] },
  );
  protected setPage(
    action: 'first' | 'previous' | 'next' | 'last' | 'size' | 'sort',
    value?: string,
  ): void {
    if (this.resource()?.loading) return;
    this.entry.setRelatedPage(this.item().reference, action, value);
  }
  protected selectView(key: string): void {
    if (this.collection()?.multiView || this.resource()?.loading) return;
    this.entry.selectRelatedView(this.item().reference, key);
    this.viewsOpen.set(false);
  }
  protected readonly references = computed(() =>
    uiEntryMergeReferences(
      this.entry.level()?.data.references ?? {},
      this.resource()?.references ?? {},
    ),
  );
  protected readonly entityKey = computed(
    () => this.collection()?.relatedEntityKey ?? this.collection()?.entityKey ?? '',
  );
  protected open(row: Readonly<Record<string, unknown>>): void {
    if (this.resource()?.loading) return;
    const collection = this.collection();
    const id = row['id'];
    if (collection && typeof id === 'string')
      this.entry.viewRelatedEntry(collection.relatedEntityKey ?? collection.entityKey, id, {
        record: row,
        callerCollection: this.item().reference,
      });
  }
}
