import { resolveMetadataText } from '@manatos/shared/modern';
import { Component, inject } from '@angular/core';
import { ListContext } from '../ListContext';

/**
 * ListAdd owns the Create trigger. The shared component interprets its semantic intent.
 * Debug: ListAdd.html and ListPageRuntime action policy.
 */
@Component({ selector: 'manatos-list-add', standalone: true, templateUrl: './ListAdd.html' })
export class ListAdd {
  /** Resolve native presentation text without changing UIS state. */
  protected uiText(key: string, language: 'EN' | 'EL'): string {
    return resolveMetadataText(`@UIS.${key}`, language);
  }

  protected readonly context = inject(ListContext);
  protected create(): void {
    if (this.context.createAllowed()) this.context.dispatchAction('list-add', 'create');
  }
}
