import { multilingual } from '@manatos/shared-ui';
import { Component, input, output, computed } from '@angular/core';

import type { UiNavigationItem, UiPlatformIdentity } from '@manatos/shared-ui';
import { type MetadataLanguage } from '@manatos/shared/modern';

@Component({
  selector: 'manatos-platform-selector',
  standalone: true,
  templateUrl: './PlatformSelector.html',
  styleUrl: './PlatformSelector.css',
})
export class PlatformSelector {
  protected readonly multilingual = computed(() => multilingual(this.language(), []));

  readonly current = input<UiPlatformIdentity | null>(null);
  readonly language = input<MetadataLanguage>('EN');
  readonly platforms = input.required<readonly UiPlatformIdentity[]>();
  readonly navigation = input<UiNavigationItem | null>(null);
  readonly open = input.required<boolean>();
  readonly allowNone = input(true);
  readonly disabled = input(false);
  protected readonly locked = computed(
    () => this.disabled() || (!this.allowNone() && this.platforms().length <= 1),
  );

  readonly openRequested = output<void>();
  readonly platformSelected = output<string | null>();

  protected toggle(event: MouseEvent): void {
    event.stopPropagation();
    if (!this.locked()) this.openRequested.emit();
  }

  protected select(platformId: string | null, event: MouseEvent): void {
    event.stopPropagation();
    if (
      this.locked() ||
      (platformId === null
        ? !this.allowNone()
        : !this.platforms().some((platform) => platform.id === platformId))
    )
      return;
    this.platformSelected.emit(platformId);
  }
}
