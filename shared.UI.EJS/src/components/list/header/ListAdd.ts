import { renderNativeComponent } from '../../native-template.js';
import { resolveMetadataText, type MetadataLanguage } from '@manatos/shared/modern';
/** Native Create trigger; the canonical ListAdd component owns action interpretation. */
export function renderListAdd(language: MetadataLanguage = 'EN'): string {
  return renderNativeComponent('ListAdd', {
    Label: resolveMetadataText('@UIS.ListAddNew', language),
    Title: resolveMetadataText('@UIS.ListCreateNewEntry', language),
  });
}

/** Update only native Add presentation; keep the mounted action and listeners. */
export function updateListAdd(host: HTMLElement, language: MetadataLanguage): void {
  const add = host.querySelector<HTMLButtonElement>('[data-list-add]');
  if (!add) return;
  add.title = resolveMetadataText('@UIS.ListCreateNewEntry', language);
  if (add.lastChild?.nodeType === 3)
    add.lastChild.textContent = ` ${resolveMetadataText('@UIS.ListAddNew', language)}`;
}

export const listAddClickRoutes = [
  { selector: '[data-list-add]', kind: 'list-add', action: 'create' },
] as const;
