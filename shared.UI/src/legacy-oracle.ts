/**
 * HISTORICAL TEST ORACLES ONLY. Never import this module from modern API/UIS.
 * EJS0 is frozen and continues importing common metadata/list utilities from the
 * regular package. This explicit entrypoint preserves independent old runtime
 * comparisons without making legacy CTX owners transitively reachable through
 * the modern @manatos/shared-ui root export.
 */
export { ApplicationState } from './application-state.js';
export { UiListPageRuntime } from './components/list/ListPageRuntime.js';
export { UiEntryPageRuntime } from './components/entry/EntryRuntime.js';
export { UiPopupRuntime } from './popups/popup-runtime.js';
export { UiHostLevelRuntime } from './runtime/surface/host-level-runtime.js';
export {
  UiSurfaceHostRuntime,
  resolveUiSurfaceParentPath,
} from './runtime/surface/host-runtime.js';
export { UiSurfaceEmbeddedRuntime } from './runtime/surface/embedded-runtime.js';
export { UiReactivityRuntime } from './runtime/legacy-reactivity.js';
export { PopupReactivity, observePopupExpressionErrors } from './popups/legacy-popup-reactivity.js';
export { legacyDirtyEntryInUiChain as dirtyEntryInUiChain } from './runtime/surface/legacy-entry-dirty-level.js';
export * from './runtime/ui-application-context-reads.js';

export { LegacyFlowRunner } from './flows/legacy-flow-runner.js';
export { createLegacyUiNavigationState } from './navigation/legacy-ui-navigation.js';
export { legacyProjectCtxNodeProperties as projectCtxNodeProperties } from './debugger/legacy-ctx-properties.js';
export { executeLegacyCtxCliCommand } from './debugger/cli/legacy-ctx-cli.js';
