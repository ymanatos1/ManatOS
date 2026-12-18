import { uiSurfaceActions, uiEntryExitCaption, type UiEntryFooterAction } from '@manatos/shared-ui';
import { resolveMetadataText, type MetadataLanguage } from '@manatos/shared/modern';
import { escapeHtml } from '../../rendering/html.js';

/** Shared action descriptors and Auth footer styling; only the Host dispatches effects. */
export function renderSurfaceActions(
  kind: 'list' | 'entry',
  host: 'page' | 'popup',
  entityKey: string,
  language: MetadataLanguage,
  entryActions: readonly UiEntryFooterAction[] = [],
  changeStatus = '',
  allowClear = false,
): string {
  if (kind === 'entry') {
    const exit = host === 'page' ? 'close' : 'cancel';
    return `<footer class="manatos-entry-footer" data-entry-layout="Actions" data-entity-key="${escapeHtml(entityKey)}">
      <div class="manatos-entry-footer-leading" data-entry-footer-leading>${entryFooterCommands(entryActions, 'footer-leading')}</div>
      <div class="manatos-entry-footer-trailing">${changeStatus}
        <button type="button" class="btn btn-secondary" data-surface-action="${exit}"><i class="bi bi-x-circle me-1" aria-hidden="true"></i><span data-surface-action-label>${escapeHtml(uiEntryExitCaption('edit', false, host, language))}</span></button>
        <div class="manatos-entry-footer-options" data-entry-footer-options data-entry-footer-signature="${escapeHtml(JSON.stringify([entryActions, language]))}">${entryFooterOptions(entryActions, language)}</div>
      </div>
    </footer>`;
  }
  const actions = uiSurfaceActions(kind, host, allowClear);
  if (!actions.length) return '';
  const buttons = actions
    .map((action) => {
      const text = `${escapeHtml(action.label[language] ?? action.label.EN)}`;
      const inner = `<i class="bi ${escapeHtml(action.icon)}" aria-hidden="true"></i> <span data-surface-action-label>${text}</span>`;
      return `<button type="button" class="manatos-surface-action${action.primary ? ' is-primary' : ''}" data-surface-action="${action.id}"${action.implemented ? '' : ' disabled'}>${inner}</button>`;
    })
    .join('');
  return `<footer class="ejs-semantic-popup-footer manatos-surface-actions" data-${kind}-layout="Actions" data-entity-key="${escapeHtml(entityKey)}">${buttons}</footer>`;
}

function entryButtonClass(action: UiEntryFooterAction): string {
  return `btn btn-${action.emphasis === 'outline' ? 'outline-' : ''}${action.tone}`;
}
function entryActionIcon(action: UiEntryFooterAction): string {
  return action.icon
    ? `<i class="bi bi-${escapeHtml(action.icon)} me-1" aria-hidden="true"></i>`
    : '';
}
function entryFooterCommands(
  actions: readonly UiEntryFooterAction[],
  placement: UiEntryFooterAction['placement'],
): string {
  return actions
    .filter((action) => action.kind !== 'save' && action.placement === placement)
    .map(
      (action) =>
        `<button type="button" class="${escapeHtml(entryButtonClass(action))}" data-entry-footer-action="${escapeHtml(action.key)}" data-entry-action-enabled="${String(action.enabled)}"${action.disabledReason ? ` title="${escapeHtml(action.disabledReason)}"` : ''} disabled>${entryActionIcon(action)}${escapeHtml(action.label)}</button>`,
    )
    .join('');
}
function entryFooterOptions(
  actions: readonly UiEntryFooterAction[],
  language: MetadataLanguage,
): string {
  const commands = entryFooterCommands(actions, 'footer-trailing');
  const save = actions.find((action) => action.kind === 'save');
  if (!save) return commands;
  const cls = escapeHtml(entryButtonClass(save));
  const label = escapeHtml(save.label);
  const options = escapeHtml(resolveMetadataText('@CM.SaveOptions', language));
  const stay = escapeHtml(resolveMetadataText('@CM.SaveAndStay', language));
  const enabled = String(save.enabled);
  const title = save.disabledReason ? ` title="${escapeHtml(save.disabledReason)}"` : '';
  return `${commands}<div class="btn-group" role="group" aria-label="${options}">
    <button type="button" class="${cls}" data-surface-action="save-close" data-entry-action-enabled="${enabled}"${title} disabled>${entryActionIcon(save)}${label}</button>
    <button type="button" class="${cls} dropdown-toggle dropdown-toggle-split" data-surface-action="save-menu" data-entry-action-enabled="${enabled}" aria-label="${options}" aria-expanded="false" disabled></button>
    <div class="manatos-uis-view-menu manatos-entry-save-menu" data-entry-save-menu hidden>
      <button type="button" class="manatos-uis-view-option" data-surface-action="save-close" data-entry-action-enabled="${enabled}" disabled><i class="bi bi-check-circle-fill" aria-hidden="true"></i>${label}</button>
      <button type="button" class="manatos-uis-view-option" data-surface-action="save" data-entry-action-enabled="${enabled}" disabled><i class="bi bi-check-circle" aria-hidden="true"></i>${stay}</button>
    </div>
  </div>`;
}

/** Only metadata policy/locale changes replace command and Save controls, never Fields or status. */
export function updateEntryFooterActions(
  scope: ParentNode,
  actions: readonly UiEntryFooterAction[],
  language: MetadataLanguage,
  beforeReplace: () => void,
): void {
  const options = scope.querySelector<HTMLElement>('[data-entry-footer-options]');
  const leading = scope.querySelector<HTMLElement>('[data-entry-footer-leading]');
  if (!options || !leading) return;
  const signature = JSON.stringify([actions, language]);
  if (options.dataset['entryFooterSignature'] === signature) return;
  beforeReplace();
  leading.innerHTML = entryFooterCommands(actions, 'footer-leading');
  options.innerHTML = entryFooterOptions(actions, language);
  options.dataset['entryFooterSignature'] = signature;
}
