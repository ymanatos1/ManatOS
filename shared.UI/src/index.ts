import { MANATOS_COMPANY } from '@manatos/shared/domain/company-platform';
import type { CompanyInfo } from '@manatos/shared/modern';

export const MANATOS_UI_BRANDING: CompanyInfo['branding'] = MANATOS_COMPANY.branding;

export * from './runtime/application-contracts.js';
export {
  UiTransientOverlayOwnership,
  placeUiOverlayByParent,
  type UiTransientOverlayOptions,
} from './browser/transient-overlay-ownership.js';

export * from './api/api-client.js';
export * from './api/apiHandler.js';
export * from './api/browser-api-transport.js';
export * from './api/transport-failure.js';
export * from './bootstrap/ui-bootstrap.js';
export * from './bootstrap/ui-bootstrap-runtime.js';
export * from './authorization/ui-authorization.js';
export * from './expressions/ui-expression-capability.js';
export * from './diagnostics/ui-diagnostics-runtime.js';
export * from './multilingual/ui-language.js';

export * from './preferences/ui-preferences.js';
export * from './state/ui-tab-state.js';
export * from './state/ui-state-persistence.js';
export * from './state/ui-cli-history.js';
export * from './state/ui-state-runtime.js';
export * from './state/browser-ui-state-runtime.js';

export * from './platform/ui-platform.js';

export * from './navigation/ui-navigation.js';
export * from './runtime/ctx2-ui-root.js';
export * from './runtime/ctx2-application-state.js';
export * from './runtime/ctx2-application-context-reads.js';

export * from './debugger/debugger-ui-state.js';
export * from './debugger/api-traffic-history.js';
export * from './debugger/ctx-inspection.js';
export * from './debugger/layout/UiSurfaceLayoutHighlight.js';
export * from './runtime/source-trace.js';
export * from './debugger/cli/cli-toolbar.js';
export * from './debugger/cli/ctx-cli-engine.js';
export * from './debugger/api-traffic/api-traffic-view.js';

export * from './debugger/api-traffic/api-traffic-context.js';

export * from './pages/page.js';
export * from './pages/page-recovery.js';
export * from './administration/page-recovery.js';
export * from './runtime/content/template.js';
export * from './pages/source.js';
export * from './pages/runtime.js';
export * from './pages/documentation/documentation-source.js';
export * from './pages/documentation/documentation-browser.js';
export * from './pages/documentation/documentation-popup.js';

export * from './browser/detached-window-host.js';
export * from './browser/popup-window-host.js';
export * from './browser/popup-trigger-placement.js';
export * from './browser/auth-client.js';
export * from './browser/browser-uuid.js';
export * from './browser/ui-platform-request.js';
export { openReSignInPopup, isUiOutageRecoveryPrompt } from './browser/re-signin-popup.js';
export * from './browser/provider-credential-actions.js';
export * from './browser/administration-client.js';
export * from './administration/storage.js';
export * from './administration/storage-workflow.js';
export * from './administration/configuration.js';
export * from './administration/storage-confirmation.js';

export * from './browser/font-scale.js';
export * from './browser/native-component-events.js';
export * from './browser/rich-tooltip-content.js';
export * from './browser/rich-tooltip.js';
export {
  createUiTransientPanel,
  type UiPanelOverlayLauncher,
} from './components/panels/TransientPanel.js';

export * from './runtime/component.js';
export * from './runtime/effect-dispatcher.js';
export * from './runtime/ui-busy-runtime.js';
export * from './runtime/ui-delayed-activity-presentation.js';
export * from './runtime/content/runtime.js';
export * from './runtime/layout/node.js';
export * from './runtime/layout/path.js';
export * from './runtime/layout/writer.js';
export {
  uiAbsoluteVariableDependency,
  uiFunctionRootDependencies,
  uiExpressionVariables,
  uiAbsoluteExpressionDependencies,
} from './runtime/reactivity.js';
export type { UiReactiveExpression } from './runtime/reactivity.js';

export * from './runtime/surface/invocation.js';
export * from './runtime/surface/recovery.js';
export * from './runtime/surface/workspace-recovery-store.js';
export * from './runtime/surface/workspace-outage-recovery.js';
export * from './runtime/surface/workspace-recovery-replay.js';
export * from './runtime/surface/actions.js';
export * from './runtime/surface/lifecycle.js';
export * from './runtime/surface/events.js';

export * from './popups/auth/embedded/external-providers-layout.js';
export * from './popups/auth/embedded/registry.js';
export * from './popups/popup-definition.js';
export * from './popups/unsaved-changes-definition.js';
export * from './runtime/surface/dirty-close-coordinator.js';
export * from './components/entry/EntryDirtyClosePresentation.js';
// Shared dirty-close traversal is native CTX2-safe; do not hide it with legacy owners.
export {
  dirtyEntryInUiChain,
  captureEntryDiscardApproval,
  entryPageDirtyClosePresentation,
} from './runtime/surface/entry-dirty-level.js';
export * from './popups/auth/definitions.js';
export * from './popups/popup-contracts.js';
export * from './popups/ctx2-popup-runtime.js';
export { popupReactiveExpressions } from './popups/popup-reactivity.js';
export type { UiPopupExpressionWarning } from './popups/popup-reactivity.js';
export * from './popups/embedded/registry.js';
export * from './popups/embedded/PopupComponents.js';

export * from './popups/messages/definitions.js';
export * from './runtime/surface/uiSurfaceManager.js';
export * from './flows/flowRunner.js';
export { loadSignInExternalProviders } from './flows/auth/signinFlow.js';

export * from './popups/auth/reset-password-definition.js';
export * from './popups/auth/change-password-definition.js';
export * from './flows/auth/sessionHandler.js';

export * from './components/list/ListColumnLayout.js';
export * from './components/list/ListMetadata.js';
export * from './components/list/ListContentRuntime.js';
export * from './components/list/ListSuperFilters.js';
export * from './components/list/Ctx2ListRuntime.js';
export {
  mountUiFavoredLists,
  UI_FAVORED_LIST_PANEL_WIDTH,
} from './components/list/FavoredLists.js';
export * from './components/entry/Ctx2EntryRecordsRuntime.js';

export * from './runtime/surface/ctx2-surface-runtime.js';
export * from './runtime/surface/ctx2-embedded-runtime.js';
export * from './runtime/ctx2-reactivity.js';

export * from './runtime/surface/resource-port.js';
export * from './browser/surface-resource-port.js';
export * from './components/list/data/entity-list-contracts.js';
export * from './components/list/data/entity-list-query.js';
export * from './components/list/data/entity-list-runtime.js';

export * from './components/fields/field-types.js';
export * from './components/fields/registry.js';
export * from './components/fields/FieldToolsView.js';
export * from './components/entry/EntryMetadata.js';
export * from './components/entry/CollectionEditorPresentation.js';
export * from './components/entry/AvailabilityPresentation.js';
export * from './components/entry/EntryActionConfirmation.js';
export * from './components/entry/EntryContextualHelp.js';
export * from './components/entry/EntryInformationPanel.js';
export * from './components/entry/EntryViews.js';
export * from './components/entry/EntrySections.js';
export * from './components/list/ExpandableList.js';
export * from './components/list/MultiViewExpandableList.js';
export * from './browser/multi-view-selector.js';
export * from './components/entry/ReadonlyObject.js';
export * from './components/entry/ReadonlyJson.js';
export * from './components/entry/EntryEditState.js';
export * from './components/entry/EntryContentRuntime.js';

export { EnumFieldBehavior } from './components/fields/types/EnumFieldBehavior.js';
export {
  toggleWeekday,
  uiWeekdayLabels,
  uiWeekdayOptions,
  uiWeekdayControlInput,
} from './components/fields/types/WeekdaysFieldBehavior.js';
export { timeText, timeFromText } from './components/fields/types/TimeFieldBehavior.js';
export { uiDateInputValue } from './components/fields/types/DateFieldBehavior.js';
export { uiDatetimeInputValue } from './components/fields/types/DatetimeFieldBehavior.js';
export {
  uiDurationParts,
  uiDurationFromParts,
} from './components/fields/types/DurationFieldBehavior.js';
export {
  isCanonicalVersion,
  uiVersionParts,
  uiVersionFromParts,
} from './components/fields/types/VersionFieldBehavior.js';
export * from './components/common/change-report/change-report.js';
export * from './components/common/change-report/popup-definition.js';

export * from './components/picture/PictureEditor.js';
export { uiPictureCollectionCount } from './components/fields/types/PicturesFieldBehavior.js';
export * from './components/entry/Ctx2EntryPageRuntime.js';

export {
  mountCanonicalRichText,
  syncCanonicalRichText,
  disposeCanonicalRichText,
} from './browser/canonical-rich-text.js';

export * from './browser/workspace-recovery-opening.js';
export * from './browser/workspace-recovery-browser.js';

export * from './components/complex/org/Org.js';
