import { Component, computed, input } from '@angular/core';
import type { UiEntryLayoutItem } from '@manatos/shared-ui';

type ComponentItem = Extract<UiEntryLayoutItem, { kind: 'component' }>;

/** Generic transient workflow-input presentation, as in EJS0. No CTX Field owner. */
@Component({
  selector: 'manatos-entry-layout-workflow-input',
  standalone: true,
  host: { style: 'display: contents' },
  templateUrl: './EntryLayoutWorkflowInputComponent.html',
})
export class EntryLayoutWorkflowInputComponent {
  readonly item = input.required<ComponentItem>();
  protected readonly options = computed(() => this.item().component.options ?? {});
  protected readonly name = computed(() => String(this.options()['name'] ?? ''));
  protected readonly type = computed(() =>
    this.options()['type'] === 'password' ? 'password' : 'text',
  );
  protected readonly length = computed(() => {
    const value = this.options()['maxLength'];
    return typeof value === 'number' && value > 0 ? value : 2000;
  });
}
