import { resolveMetadataText } from '@manatos/shared/modern';
import { Component, ElementRef, HostListener, inject, input, output, signal } from '@angular/core';
import type { UiEntryUIViewOption } from '@manatos/shared-ui';

/** Caption-owned control; selected view and mode remain owned by the Entry runtime. */
@Component({
  selector: 'manatos-entry-ui-view-selector',
  standalone: true,
  templateUrl: './EntryUIViewSelector.html',
})
export class EntryUIViewSelector {
  private readonly host = inject(ElementRef<HTMLElement>);
  /** Resolve native presentation text without changing UIS state. */
  protected uiText(key: string, language: 'EN' | 'EL'): string {
    return resolveMetadataText(`@UIS.${key}`, language);
  }

  readonly views = input.required<readonly UiEntryUIViewOption[]>();
  readonly selected = input.required<string>();
  readonly language = input<'EN' | 'EL'>('EN');
  readonly busy = input(false);
  readonly error = input('');
  readonly selectedChange = output<string>();
  protected readonly open = signal(false);
  protected select(key: string): void {
    this.open.set(false);
    if (this.busy()) return;
    if (key !== this.selected()) this.selectedChange.emit(key);
  }
  protected toggle(): void {
    if (!this.busy()) this.open.update((value) => !value);
  }
  @HostListener('document:click', ['$event'])
  protected dismissOutside(event: MouseEvent): void {
    if (!(event.target instanceof Node) || !this.host.nativeElement.contains(event.target))
      this.open.set(false);
  }
  @HostListener('document:keydown.escape')
  protected dismissEscape(): void {
    this.open.set(false);
  }
}
