import { renderNativeComponent } from '../native-template.js';
import { uiEntryChangeStatus } from '@manatos/shared-ui';
import type { MetadataLanguage } from '@manatos/shared/modern';

/** Shared BO Entry status semantics with Angular; no independent dirty calculation. */
export function renderEntryChangeStatus(): string {
  return renderNativeComponent('EntryChangeStatus');
}
export function updateEntryChangeStatus(
  host: HTMLElement,
  dirty: boolean,
  language: MetadataLanguage,
  mode: 'view' | 'edit' | 'create' = 'edit',
  valid = true,
): void {
  const control = host.querySelector<HTMLButtonElement>('[data-entry-review-changes]');
  if (!control) return;
  control.disabled = !dirty;
  const region = host.querySelector<HTMLElement>('[data-entry-layout="ChangeStatus"]');
  if (region) region.hidden = mode === 'view';
  const { label: text, icon: iconClass } = uiEntryChangeStatus(mode, dirty, valid, language);
  control.setAttribute('aria-label', text);
  const label = control.querySelector<HTMLElement>('[data-entry-change-label]');
  if (label) label.textContent = text;
  const icon = control.querySelector<HTMLElement>('i');
  if (icon) icon.className = `bi ${iconClass}`;
}
