import {
  Component,
  computed,
  forwardRef,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import {
  uiRetainNavigationDescription,
  type UiNavigationDescription,
  type UiNavigationItem,
} from '@manatos/shared-ui';

@Component({
  selector: 'manatos-primary-navigation-item',
  standalone: true,
  imports: [forwardRef(() => PrimaryNavigationItem)],
  templateUrl: './PrimaryNavigationItem.html',
  styleUrl: './PrimaryNavigationItem.css',
})
export class PrimaryNavigationItem {
  readonly item = input.required<UiNavigationItem>();
  readonly depth = input.required<number>();
  readonly open = input(false);
  readonly visible = input(true);
  protected readonly hovered = signal(false);
  protected readonly focused = signal(false);
  protected readonly menuVisible = computed(
    () => this.visible() && (this.depth() === 0 ? this.open() : this.hovered() || this.focused()),
  );
  protected readonly description = linkedSignal<
    { item: UiNavigationItem; visible: boolean },
    UiNavigationDescription
  >({
    source: () => ({ item: this.item(), visible: this.visible() }),
    computation: (next, previous) =>
      uiRetainNavigationDescription(next.item, next.visible, previous?.value),
  });

  protected focusLeft(event: FocusEvent): void {
    const root = event.currentTarget;
    if (
      root instanceof HTMLElement &&
      event.relatedTarget instanceof Node &&
      root.contains(event.relatedTarget)
    )
      return;
    this.focused.set(false);
  }

  readonly openRequested = output<UiNavigationItem>();
  readonly itemSelected = output<UiNavigationItem>();

  protected toggle(event: MouseEvent): void {
    event.stopPropagation();
    this.openRequested.emit(this.item());
  }

  protected select(event: MouseEvent): void {
    event.stopPropagation();
    this.itemSelected.emit(this.item());
  }

  protected selectChild(item: UiNavigationItem): void {
    this.itemSelected.emit(item);
  }
}
