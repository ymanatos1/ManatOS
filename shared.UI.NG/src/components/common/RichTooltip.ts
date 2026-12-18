import { Directive, DestroyRef, ElementRef, effect, inject, input } from '@angular/core';
import { bindUiRichTooltip, type UiRichTooltipBinding } from '@manatos/shared-ui';

/** Native mounting only; rendering, focus and disposal are shared with EJS. */
@Directive({ selector: '[manatosRichTooltip]', standalone: true })
export class RichTooltip {
  readonly manatosRichTooltip = input<UiRichTooltipBinding | null>(null);

  constructor() {
    const anchor = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    effect(() => bindUiRichTooltip(anchor, this.manatosRichTooltip()));
    inject(DestroyRef).onDestroy(() => bindUiRichTooltip(anchor, null));
  }
}
