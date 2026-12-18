import { Component, computed, input } from '@angular/core';
import type { MetadataLanguage } from '@manatos/shared/modern';
import { uiReadonlyObjectRows, type Ctx2UiRoot } from '@manatos/shared-ui';
import { PopupContext } from '../../surfaces/PopupContext';

/** Generic readonly presentation in the existing PopupBodyOutlet registry. */
@Component({
  selector: 'manatos-readonly-object-content',
  standalone: true,
  templateUrl: './ReadonlyObjectContent.html',
})
export class ReadonlyObjectContent {
  readonly popup = input.required<PopupContext>();
  readonly nativeRoot = input<Ctx2UiRoot | null>(null);
  readonly language = input.required<MetadataLanguage>();
  protected readonly rows = computed(() => {
    const content = this.popup().level().data.content;
    const record = content['record'];
    if (!record || typeof record !== 'object' || Array.isArray(record)) return [];
    return uiReadonlyObjectRows(
      String(content['objectKey'] ?? ''),
      record as Record<string, unknown>,
      this.language(),
      this.nativeRoot() ?? undefined,
    );
  });
}
