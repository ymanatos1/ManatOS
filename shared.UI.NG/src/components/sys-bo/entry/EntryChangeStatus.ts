import { Component, input, output } from '@angular/core';
import type { MetadataLanguage } from '@manatos/shared/modern';
import { uiEntryChangeStatus } from '@manatos/shared-ui';

/** BO Entry change-status control; reads the existing aggregate dirty projection. */
@Component({
  selector: 'manatos-entry-change-status',
  standalone: true,
  templateUrl: './EntryChangeStatus.html',
})
export class EntryChangeStatus {
  readonly dirty = input(false);
  readonly valid = input(true);
  readonly mode = input<'view' | 'edit' | 'create'>('edit');
  readonly language = input<MetadataLanguage>('EN');
  readonly reviewRequested = output<void>();
  protected status() {
    return uiEntryChangeStatus(this.mode(), this.dirty(), this.valid(), this.language());
  }
}
