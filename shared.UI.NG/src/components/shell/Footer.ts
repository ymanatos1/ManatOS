import { resolveMetadataText } from '@manatos/shared/modern';
import { Component, input } from '@angular/core';

import type { NgApplicationOwner } from '../../runtime/ng-debugger-context';

@Component({
  selector: 'manatos-footer',
  standalone: true,
  templateUrl: './Footer.html',
  styleUrl: './Footer.css',
})
export class Footer {
  /** Resolve native presentation text without changing UIS state. */
  protected uiText(key: string, language: 'EN' | 'EL'): string {
    return resolveMetadataText(`@UIS.${key}`, language);
  }

  readonly state = input.required<NgApplicationOwner>();
  readonly interactive = input(true);
  readonly language = input<'EN' | 'EL'>('EN');

  protected readonly currentYear = new Date().getFullYear();
}
