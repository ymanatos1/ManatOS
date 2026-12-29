import { Component, effect, ElementRef, inject, OnDestroy } from '@angular/core';
import { mountUiFavoredLists, type Ctx2UiListRuntime } from '@manatos/shared-ui';
import { UiTransientMenuCoordinator } from '../../../../runtime/surfaces/TransientMenu';
import { ListContext } from '../ListContext';

@Component({
  selector: 'manatos-favored-lists',
  standalone: true,
  host: { class: 'manatos-favored-lists', hidden: '' },
  template: '',
})
export class FavoredLists implements OnDestroy {
  private readonly context = inject(ListContext);
  private readonly host = inject(ElementRef<HTMLElement>).nativeElement;
  private readonly menus = inject(UiTransientMenuCoordinator);
  private owner: Ctx2UiListRuntime | null = null;
  private presentation?: ReturnType<typeof mountUiFavoredLists>;

  constructor() {
    effect(() => {
      const owner = this.context.activeListRuntime();
      const language = this.context.language();
      if (owner !== this.owner) {
        this.presentation?.dispose();
        this.owner = owner;
        this.presentation = owner
          ? mountUiFavoredLists(
              this.host,
              owner,
              (panel, anchor, close, options) =>
                this.menus.mount(panel, anchor, close, null, options),
              language,
            )
          : undefined;
      }
      this.host.hidden = !this.presentation;
      this.presentation?.update(language);
    });
  }

  ngOnDestroy(): void {
    this.presentation?.dispose();
  }
}
