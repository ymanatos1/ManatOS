import {
  Component,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  resolveMetadataText,
  type MetadataLanguage,
  type SysBOUIRelatedCollectionMetadata,
} from '@manatos/shared/modern';
import {
  mountUiMultiViewSelector,
  UiMultiViewExpandableList,
  type UiFieldReferences,
  type UiMultiViewExpandablePresentation,
  type UiRelatedPageAction,
  type UiRuntimeCatalogue,
} from '@manatos/shared-ui';
import { List } from './List';
import { ExpandableListRow } from './ExpandableListRow';

/** Native mounting only: view selection, paging and radio reconciliation are shared. */
@Component({
  selector: 'manatos-multi-view-expandable-list',
  standalone: true,
  imports: [List, ExpandableListRow],
  host: { class: 'manatos-multi-view-expandable' },
  templateUrl: './MultiViewExpandableList.html',
})
export class MultiViewExpandableList {
  readonly collection = input.required<SysBOUIRelatedCollectionMetadata>();
  readonly rows = input.required<readonly Readonly<Record<string, unknown>>[]>();
  readonly ownerKey = input.required<string>();
  readonly language = input.required<MetadataLanguage>();
  readonly references = input<UiFieldReferences>({});
  readonly runtime = input<UiRuntimeCatalogue>();
  readonly loading = input(false);
  readonly parentLoading = input(false);
  readonly complete = input<boolean>();
  readonly selectorHost = input<HTMLElement>();
  readonly rowOpen = output<Readonly<Record<string, unknown>>>();
  private readonly owner = new UiMultiViewExpandableList();
  protected readonly presentation = signal<UiMultiViewExpandablePresentation | null>(null);
  private readonly selector = viewChild<ElementRef<HTMLElement>>('selector');

  constructor() {
    effect(() => {
      this.presentation.set(
        this.owner.update({
          collection: this.collection(),
          rows: this.rows(),
          owner: this.ownerKey(),
          language: this.language(),
          runtime: this.runtime(),
          loading: this.loading() || this.parentLoading(),
          complete: this.complete(),
        }),
      );
    });
    let mounted: ReturnType<typeof mountUiMultiViewSelector> | undefined;
    let mountedHost: HTMLElement | undefined;
    effect(() => {
      const host = this.selectorHost() ?? this.selector()?.nativeElement;
      if (host !== mountedHost) {
        mounted?.dispose();
        mounted = undefined;
        mountedHost = host;
      }
      if (!host) return;
      mounted ??= mountUiMultiViewSelector(host, (key) => {
        this.presentation.set(this.owner.select(key));
      });
      mounted.update(this.presentation()?.selector ?? null);
    });
    inject(DestroyRef).onDestroy(() => {
      mounted?.dispose();
      this.owner.dispose();
    });
  }

  protected page(action: UiRelatedPageAction, value?: string): void {
    this.presentation.set(this.owner.page(action, value));
  }

  protected open(row: Readonly<Record<string, unknown>>): void {
    const view = this.owner.presentation;
    if (view?.rowViewVisible && !view.selector.disabled) this.rowOpen.emit(row);
  }

  protected failureText(): string {
    return resolveMetadataText('@CM.OperationNotCompleted', this.language());
  }
}
