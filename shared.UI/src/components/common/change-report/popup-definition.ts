import type { UiPopupDefinition } from '../../../popups/popup-definition.js';
/** Universal read-only report popup, built on the same Surface popup runtime as Auth. */
export const CHANGE_REPORT_POPUP: UiPopupDefinition = {
  id: 'semantic.changeReport',
  recovery: 'excluded',
  presentation: { content: 'change-report', variant: 'report' },
  showLanguageSelection: true,
  allowFontScale: true,
  allowDebugger: true,
  fields: [],
  rules: [],
  view: {
    id: 'report',
    title: { title: '@CM.UnsavedChanges', subtitle: '', icon: 'bi-pencil-square' },
    content: [{ id: 'change-report-tree', kind: 'note', icon: 'bi-list-nested', text: '' }],
    actions: [{ id: 'cancel', label: '@CM.Close', type: 'button' }],
  },
};

/** Recovery uses the same native report component and standard Popup controls. */
export const WORKSPACE_RECOVERY_PROPOSAL: UiPopupDefinition = {
  ...CHANGE_REPORT_POPUP,
  id: 'semantic.workspaceRecovery',
  view: {
    ...CHANGE_REPORT_POPUP.view!,
    title: { title: '@CM.RecoverWorkspace', subtitle: '', icon: 'bi-arrow-repeat' },
    actions: [
      { id: 'next', label: '@CM.RecoveryNextImage', type: 'button', alignment: 'start' },
      { id: 'forget', label: '@CM.RecoveryForget', type: 'button', tone: 'danger' },
      { id: 'recover', label: '@CM.RecoverWorkspace', type: 'button', primary: true },
    ],
  },
};

export const WORKSPACE_RECOVERY_SUCCESS: UiPopupDefinition = {
  ...WORKSPACE_RECOVERY_PROPOSAL,
  view: {
    ...WORKSPACE_RECOVERY_PROPOSAL.view!,
    title: { title: '@CM.WorkspaceRestored', subtitle: '', icon: 'bi-check-circle' },
    actions: [{ id: 'acknowledge', label: '@CM.Ok', type: 'button', primary: true }],
  },
};

export function changeReportPopupDefinition(
  params?: Readonly<Record<string, unknown>>,
): UiPopupDefinition {
  if (params?.recoveryReportKind === 'success') return WORKSPACE_RECOVERY_SUCCESS;
  if (params?.recoveryReportKind !== 'proposal') return CHANGE_REPORT_POPUP;
  if (params.recoveryMultiple === true) return WORKSPACE_RECOVERY_PROPOSAL;
  return {
    ...WORKSPACE_RECOVERY_PROPOSAL,
    view: {
      ...WORKSPACE_RECOVERY_PROPOSAL.view!,
      actions: WORKSPACE_RECOVERY_PROPOSAL.view!.actions.filter((action) => action.id !== 'next'),
    },
  };
}
