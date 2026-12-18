import { Component, computed, input } from '@angular/core';
import { projectApiTrafficTransactionLogs, type ApiTrafficEntry } from '@manatos/shared-ui';
import { ApiTrafficLogsTab } from './ApiTrafficLogsTab';

@Component({
  selector: 'manatos-api-traffic-transaction-tab',
  standalone: true,
  imports: [ApiTrafficLogsTab],
  templateUrl: './ApiTrafficTransactionTab.html',
  styleUrl: './ApiTrafficTransactionTab.css',
})
export class ApiTrafficTransactionTab {
  readonly language = input<'EN' | 'EL'>('EN');
  readonly transactionId = input.required<string>();
  readonly entries = input.required<readonly ApiTrafficEntry[]>();
  protected readonly logs = computed(() =>
    projectApiTrafficTransactionLogs(this.entries(), this.transactionId()),
  );
}
