import { Component, input } from '@angular/core';
import type { UiEntryLayoutItem } from '@manatos/shared-ui';

type ActionItem = Extract<UiEntryLayoutItem, { kind: 'action' }>;

/** Native presentation only; the application host owns Flow execution and authorization. */
@Component({
  selector: 'manatos-entry-layout-action',
  standalone: true,
  host: { style: 'display: contents' },
  templateUrl: './EntryLayoutActionComponent.html',
})
export class EntryLayoutActionComponent {
  readonly item = input.required<ActionItem>();
}
