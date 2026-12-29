import { mountCompositionLanguage } from '../../runtime/composition-language.js';
import type { UiEntityInvocationOpening, UiRelatedEntryOpening } from '@manatos/shared-ui';
import { uiInvocationEntityKey } from '@manatos/shared-ui';
import { resolveMetadataText } from '@manatos/shared/modern';
import { renderNativeComponent } from '../native-template.js';
import { EjsTransientMenus } from '../../runtime/transient-menu.js';
import { EntryPictures } from './picture/EntryPictures.js';
import { appendContextPathMember, type MetadataLanguage } from '@manatos/shared/modern';
import {
  Ctx2UiEntryPageRuntime,
  Ctx2UiRoot,
  uiEntryTabs,
  uiEntryPanelLanguage,
  uiEntryFooterActions,
  uiEntryFooterCommandsReady,
  confirmEntryFooterAction,
  confirmAvailabilityRemoval,
  type UiSurfaceManager,
  uiEntryExitCaption,
  uiIsValueObject,
  uiEntryTabNavigationVisible,
  uiEntryUIViewOptions,
  uiEntryCaption,
  uiEntryFieldPresentation,
  uiEntryRelatedCollection,
  uiEntryRelatedCollectionsInspectPath,
  entryChangeReportForLevel,
  entrySaveBlocksClose,
  entrySaveRecoveryCaption,
  entryRestoredCreate,
  discardEntryCredentialTransaction,
  refreshEntryCredentialWorkflow,
  type UiEntryLevel,
  type UiEntryPresentationExpressionContext,
  type UiChangeReport,
  type UiLanguageDefinition,
  type UiRuntimeCatalogue,
} from '@manatos/shared-ui';
import {
  mountEntryFieldControls,
  disposeEntryFieldControls,
  retainEntryFieldInput,
} from './fields/FieldComponents.js';
import {
  renderEntryTabs,
  renderEntryPanels,
  updateEntryTabs,
  selectEntryTab,
} from './EntryTabs.js';
import { renderSurfaceActions, updateEntryFooterActions } from '../surfaces/SurfaceActions.js';
import { renderEntryChangeStatus, updateEntryChangeStatus } from './EntryChangeStatus.js';
import { updateEntryFormFields, disposeReadonlyFieldTools } from './fields/FormField.js';
import { updateEntrySection } from './EntrySections.js';
import { cancelPristineCollectionEditorOutside } from './EntryCollectionEditor.js';
import { EntryContextualHelp } from './EntryContextualHelp.js';
import { disposeEntryRelatedCollections } from './EntryRelatedCollection.js';
import type { EntryChildIntent } from './EntryChildIntent.js';
import { dismissFieldTools, performFieldToolAction } from './fields/FieldToolsMenu.js';
import {
  entryTabStructureSignature,
  entryTabGeometrySignature,
  updateEntryTabGeometry,
} from './EntryTabGeometry.js';

/** This Host owns Entry Surface lifetime, dirty-close policy and metadata
 * re-mounts; it composes Tabs/Panels/Actions but DOES NOT inspect field-native
 * markup or interpret a child tool action. See updateEntryTabs and
 * updateEntryFormFields for the component-owned update paths. */
export function renderEntryPageHost(): string {
  return renderNativeComponent('EntryPageHost');
}

/** Shared EJS Entry presentation: use the original metadata/tab renderer with
 * the owning Entry business level. Never manufacture another CTX data owner. */
function tabsForEntryLevel(
  level: UiEntryLevel,
  entityKey: string,
  language: MetadataLanguage,
  expressionContext?: UiEntryPresentationExpressionContext,
  runtime?: UiRuntimeCatalogue,
) {
  if (level.state.entry.authorizationRefreshPending) return [];
  return uiEntryTabs(entityKey, language, {
    mode: level.state.entry.mode,
    permissions: level.state.entry.permissions,
    record: level.data.current,
    viewKey: level.state.entry.uiViewKey,
    expressionContext,
    runtime,
  });
}

function footerActionsForLevel(
  level: UiEntryLevel,
  entityKey: string,
  language: MetadataLanguage,
  expressionContext?: UiEntryPresentationExpressionContext,
  runtime?: UiRuntimeCatalogue,
) {
  return uiEntryFooterActions(entityKey, language, {
    mode: level.state.entry.mode,
    permissions: level.state.entry.permissions,
    record: level.state.entry.authorizationRefreshPending ? null : level.data.current,
    viewKey: level.state.entry.uiViewKey,
    expressionContext,
    runtime,
  });
}

/** Existing Entry HTML composer. Its input is a read-only projection, not a
 * replacement data store. Both native and legacy Entry use this exact markup. */
export function renderEntryPageContents(
  level: UiEntryLevel,
  entityKey: string,
  language: MetadataLanguage,
  host: 'page' | 'popup',
  expressionContext?: UiEntryPresentationExpressionContext,
  runtime?: UiRuntimeCatalogue,
): string {
  const tabs = tabsForEntryLevel(level, entityKey, language, expressionContext, runtime);
  return renderNativeComponent(
    'Entry',
    {},
    {
      Tabs: uiEntryTabNavigationVisible(entityKey, level.state.entry.uiViewKey)
        ? renderEntryTabs(tabs)
        : '',
      Panels: renderEntryPanels(tabs, entityKey, language, runtime),
      Actions: renderSurfaceActions(
        'entry',
        host,
        entityKey,
        language,
        footerActionsForLevel(level, entityKey, language, expressionContext, runtime),
        renderEntryChangeStatus(),
      ),
    },
  );
}

/** A genuine native CTX2 Entry can use the original EJS presentation without
 * a second context owner. The interactive owner uses the same native runtime;
 * reference/picture/dirty-close ownership stays with the original host. */
export function renderCtx2EntryPageContents(
  runtime: Ctx2UiEntryPageRuntime,
  entityKey: string,
  language: MetadataLanguage,
  host: 'page' | 'popup',
): string {
  if (!runtime.isActive) throw new Error('Native Entry renderer owner retired');
  const level = runtime.level;
  if (
    level.control.kind !== 'entry' ||
    level.control.host !== host ||
    uiInvocationEntityKey(level.control.invocation.entityName) !== entityKey
  )
    throw new Error('Native Entry renderer entity/host mismatch');
  const markup = renderEntryPageContents(
    level,
    entityKey,
    language,
    host,
    runtime.presentationExpressionContext,
    runtime.runtimeCatalogue,
  );
  // A reentrant renderer/template callback may retire or replace the owner.
  // Never publish markup prepared from a stale native Entry instance.
  if (!runtime.isActive) throw new Error('Native Entry renderer owner retired during rendering');
  return markup;
}
export interface MountedEntryPageHost {
  readonly entityKey: string;
  readonly recordId: string;
  readonly levelPath: string;
  updateLanguage(language: MetadataLanguage): void;
  refreshPictureDebugger(): void;
  getSelectedUIView(): string;
  getUIViewOptions(language: MetadataLanguage): ReturnType<typeof uiEntryUIViewOptions>;
  getEntryMode(): 'view' | 'edit' | 'create';
  isUIViewBusy(): boolean;
  hasFailedUIViewRecovery(): boolean;
  selectUIView(key: string): Promise<void>;
  destroy(): void;
}
/** Entry-owned action eligibility; presentation timing is not an alternate source of truth. */
export function updateEntryOpeningActions(
  element: ParentNode,
  entry: UiEntryLevel['state']['entry'],
  popup: boolean,
  covering: boolean,
): void {
  const exitBlocked = entrySaveBlocksClose(entry);
  for (const exit of element.querySelectorAll<HTMLButtonElement>(
    'button[data-surface-action="close"], button[data-surface-action="cancel"]',
  ))
    exit.disabled = exitBlocked;
  for (const exit of element.querySelectorAll<HTMLAnchorElement>('a[data-surface-action="close"]'))
    exit.setAttribute('aria-disabled', String(exitBlocked));
  const review = element.querySelector<HTMLButtonElement>('[data-entry-review-changes]');
  if (review) review.disabled = covering || !entry.dirty || entry.recoveryFailed === true;
  for (const command of element.querySelectorAll<HTMLButtonElement>('[data-entry-footer-action]'))
    command.disabled =
      covering ||
      command.dataset['entryActionEnabled'] !== 'true' ||
      !uiEntryFooterCommandsReady(entry);
  void popup; // Eligibility is owned by shared.UI for both page and popup.
  for (const save of element.querySelectorAll<HTMLButtonElement>(
    '[data-surface-action="save"], [data-surface-action="save-close"], [data-surface-action="save-menu"]',
  ))
    save.disabled =
      save.dataset['entryActionEnabled'] === 'false' ||
      !entry.saveReady ||
      entry.calcsPending ||
      entry.saving ||
      entry.recoveryFailed === true ||
      covering;
}

/** EJS Entry Host behavior and outer ownership callbacks. Closing remains manager-owned. */
export interface EjsEntryHostOptions {
  host?: 'page' | 'popup';
  parentLevelPath?: string | null;
  permissions?: Readonly<Record<string, boolean>>;
  mode?: 'view' | 'edit' | 'create';
  showEntryActions?: boolean;
  onCaptionChanged?: (caption: string) => void;
  onUIViewStateChanged?: () => void;
  onCreated?: (record: Readonly<Record<string, unknown>>, close: boolean, notice?: string) => void;
  onCancel?: (reason?: 'saved') => void;
  debuggerForeground?: () => boolean;
  debuggerRequested?: (path: string) => void;
  debuggerDockWidth?: () => number | null;
  languages?: () => readonly UiLanguageDefinition[];
  selectLanguage?: (language: string) => void;
  initialFontScalePercent?: () => number;
  openReferenceViewer?: (
    entityKey: string,
    parentLevelPath: string,
    recordId: string,
    source: UiRelatedEntryOpening,
  ) => void;
  openValueObjectViewer?: (
    objectKey: string,
    row: Readonly<Record<string, unknown>>,
    collectionKey: string,
  ) => void;
  openReferenceCreator?: (
    entityKey: string,
    parentLevelPath: string,
    accept: (record: Readonly<Record<string, unknown>>) => Promise<boolean>,
    invocation: UiEntityInvocationOpening,
  ) => void;
  openChangeReport?: (report: UiChangeReport) => void;
  actionSurfaces?: Pick<UiSurfaceManager, 'open'>;
  inspectorAllowed?: () => boolean;
  canReadEntity?: (entityKey: string) => boolean;
  canCreateEntity?: (entityKey: string) => boolean;
  inspectCtx?: (path: string) => void;
  openReferenceList?: (
    entityKey: string,
    parentLevelPath: string,
    select: (ids: readonly string[], canCommit: () => boolean) => Promise<boolean>,
    invocation: UiEntityInvocationOpening,
  ) => void;
}

/** Native EJS Host consumes an already constructed/authorized Entry. Never
 * construct an additional legacy CTX tree or take ownership by path alone. */
export function mountCtx2EntryPageHost(
  scope: ParentNode,
  root: Ctx2UiRoot,
  runtime: Ctx2UiEntryPageRuntime,
  entityKey: string,
  recordId: string,
  initialLanguage: MetadataLanguage = 'EN',
  options: EjsEntryHostOptions = {},
): MountedEntryPageHost {
  if (
    !root.isReady ||
    !runtime.isActive ||
    root.context.getNode(runtime.levelPath) !== runtime.surface.level
  )
    throw new Error('Native EJS Entry physical owner is missing or retired');
  const level = runtime.level;
  const host = options.host ?? 'page';
  const expectedPath = options.parentLevelPath
    ? `${options.parentLevelPath}.level`
    : 'ctx.ui.level';
  if (
    runtime.levelPath !== expectedPath ||
    (options.parentLevelPath &&
      runtime.surface.level.getParent() !== root.context.getNode(options.parentLevelPath))
  )
    throw new Error('Native EJS Entry parent physical ownership mismatch');
  if (
    level.control.kind !== 'entry' ||
    level.control.host !== host ||
    uiInvocationEntityKey(level.control.invocation.entityName) !== entityKey ||
    level.control.invocation.recordId !== recordId ||
    // The invocation holds the requested route mode. The effective Entry mode
    // may be downgraded to view after record-specific API authorization.
    (options.mode != null && level.control.invocation.purpose !== options.mode)
  )
    throw new Error('Native EJS Entry entity/record/host/mode mismatch');
  return mountOwnedEntryPageHost(
    scope,
    root,
    runtime,
    entityKey,
    recordId,
    initialLanguage,
    options,
    { current: initialLanguage },
  );
}

/** The ONE original EJS Entry interactive renderer and callback owner. */
function mountOwnedEntryPageHost(
  scope: ParentNode,
  tree: Ctx2UiRoot,
  runtime: Ctx2UiEntryPageRuntime,
  entityKey: string,
  recordId: string,
  initialLanguage: MetadataLanguage,
  options: EjsEntryHostOptions,
  languageState: { current: MetadataLanguage },
): MountedEntryPageHost {
  const element = scope.querySelector<HTMLElement>('[data-entry-page-host]');
  if (!element) throw new Error('Entry page host is not mounted.');
  let language = initialLanguage;
  const overlays = EjsTransientMenus.forDocument(element.ownerDocument);
  const closeSaveMenu = (): void => {
    const panel = overlays.panelFor(element, '[data-entry-save-menu]');
    if (panel && overlays.isOpen(panel)) overlays.close(panel);
  };
  const expressionContext: UiEntryPresentationExpressionContext =
    runtime.presentationExpressionContext;
  // An exact owner may retire reentrantly even during early shell callbacks.
  // Do not publish a stale level-path marker if private picture setup fails.
  let pictures: EntryPictures;
  try {
    element.dataset.uiLevelPath = runtime.levelPath;
    element.dataset.entryDensity =
      runtime.level.control.invocation.presentation.entryDensity ?? 'normal';
    element.classList.toggle('manatos-entry-initializing', runtime.level.state.entry.loading);
    pictures = new EntryPictures(
      tree,
      runtime,
      element,
      entityKey,
      () => language,
      options.debuggerForeground,
      options.debuggerRequested ?? options.inspectCtx,
      options.inspectorAllowed,
      options.debuggerDockWidth,
      options.languages,
      options.selectLanguage,
      options.initialFontScalePercent,
    );
  } catch (error) {
    if (element.dataset.uiLevelPath === runtime.levelPath) {
      delete element.dataset.uiLevelPath;
      delete element.dataset.entryDensity;
    }
    element.classList.toggle('manatos-entry-initializing', false);
    throw error;
  }
  let destroyed = false;
  let stopNativeRetirement: (() => void) | null = null;
  const stillOwned = (): boolean =>
    !destroyed &&
    tree.isReady &&
    runtime.isActive &&
    tree.context.getNode(runtime.levelPath) === runtime.surface.level;
  const unhandled: import('@manatos/shared-ui').UiEmbeddedDispatchResult = {
    handled: false,
    consumed: false,
    preventDefault: false,
    effects: [],
  };
  let initialFocusDone = false;
  let initialFocusScheduled = false;
  const tabsForLevel = (locale = language) =>
    tabsForEntryLevel(
      runtime.level,
      entityKey,
      locale,
      expressionContext,
      runtime.runtimeCatalogue,
    );
  const panelLanguages = new WeakMap<HTMLElement, MetadataLanguage>();
  const contextualHelp = new EntryContextualHelp(
    runtime,
    tabsForLevel,
    () => language,
    stillOwned,
    (panel) => panelLanguages.get(panel) ?? language,
  );
  const template = () =>
    renderCtx2EntryPageContents(runtime, entityKey, language, options.host ?? 'page');
  /** Native events are attached by the mounted Field, never by this page host. */
  const dispatchFieldControl: import('./fields/EntryFieldComponent.js').EjsFieldControlDispatch = (
    field,
    event,
    layoutId,
    tabIndex,
  ) => {
    return stillOwned()
      ? runtime.dispatchFieldInteraction(field, event, layoutId, tabIndex)
      : unhandled;
  };
  const collectionEditorPort = (
    locale: MetadataLanguage,
  ): import('./EntryAvailability.js').EjsAvailabilityPort => ({
    presentation: (item, relationship) =>
      stillOwned() ? runtime.collectionEditorPresentation(item, locale, relationship) : null,
    action: (item, key, action, relationship) =>
      stillOwned() &&
      runtime.performCollectionEditorAction(item.layoutId, key, action, relationship),
    availability: (item) => (stillOwned() ? runtime.availabilityPresentation(item, locale) : null),
    setPresent: (item, relationship, present) =>
      stillOwned()
        ? runtime.setAvailabilityPresent(
            item.layoutId,
            relationship,
            present,
            options.actionSurfaces
              ? () => confirmAvailabilityRemoval(options.actionSurfaces!)
              : undefined,
          )
        : Promise.resolve(false),
    dispatch: dispatchFieldControl,
  });
  try {
    element.innerHTML = template();

    if (!stillOwned()) throw new Error('Native Entry retired during initial EJS mount');

    mountEntryFieldControls(element, dispatchFieldControl);
    for (const panel of element.querySelectorAll<HTMLElement>('[data-entry-tab-index]'))
      panelLanguages.set(panel, language);
    contextualHelp.mount(element);
  } catch (error) {
    contextualHelp.dispose();
    try {
      disposeEntryFieldControls(element);
    } catch {
      /* preserve mount error */
    }
    try {
      pictures.dispose();
    } catch {
      /* preserve mount error */
    }
    // A Field constructor can fail after markup was installed but before any
    // loading-state painter exists.  Do not leave tabs/panels hidden forever or
    // retain a half-mounted form.  Never clear a replacement physical owner.
    if (stillOwned() && element.dataset.uiLevelPath === runtime.levelPath) {
      element.classList.toggle('manatos-entry-initializing', false);
      element.classList.toggle('manatos-entry-initialization-failed', false);
      element.removeAttribute('aria-busy');
      element.innerHTML = '';
    }
    if (element.dataset.uiLevelPath === runtime.levelPath) {
      delete element.dataset.uiLevelPath;
      delete element.dataset.entryDensity;
    }
    throw error;
  }
  const initializationPending = (state: UiEntryLevel['state']['entry']): boolean =>
    state.loading && !state.error && !state.recoveryFailed;
  /** Paint actual loading state after the synchronous owned view update. */
  const paintInitialization = (): void => {
    if (!stillOwned()) return;
    const level = runtime.level;
    const state = level.state.entry;
    const covering = initializationPending(state);
    element.classList.toggle('manatos-entry-initializing', covering);
    element.setAttribute('aria-busy', String(covering));
    updateEntryOpeningActions(element, state, options.host === 'popup', covering);
    const saveMenu = element.querySelector<HTMLButtonElement>('[data-surface-action="save-menu"]');
    if (!saveMenu || saveMenu.disabled) closeSaveMenu();
    element.classList.toggle(
      'manatos-entry-initialization-failed',
      !covering && !!state.error && !level.data.current,
    );
    if (
      !covering &&
      !initialFocusDone &&
      !initialFocusScheduled &&
      level.control.invocation.behavior.autofocus &&
      !state.error &&
      level.data.current
    ) {
      initialFocusScheduled = true;
      queueMicrotask(() => {
        initialFocusScheduled = false;
        if (
          !stillOwned() ||
          initialFocusDone ||
          !runtime.level.control.invocation.behavior.autofocus ||
          element.classList.contains('manatos-entry-initializing')
        )
          return;
        if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return;
        const active = element.ownerDocument.activeElement;
        // A user who chose Close/Cancel (or any other control) owns focus.
        if (active && active !== element.ownerDocument.body) return;
        const panel = element.querySelector<HTMLElement>('[data-entry-tab-index]:not([hidden])');
        const field = panel?.querySelector<HTMLElement>(
          'input:not([disabled]):not([readonly]):not([type="hidden"]), ' +
            'textarea:not([disabled]):not([readonly]), select:not([disabled])',
        );
        if (!field || field.closest('[hidden], [inert], [aria-hidden="true"]')) return;
        if (field.getClientRects().length === 0) return;
        initialFocusDone = true;
        field.focus({ preventScroll: true });
      });
    }
    const body = element.querySelector<HTMLElement>('.manatos-entry');
    if (!body) return;
    let overlay = body.querySelector<HTMLElement>('.manatos-entry-initialization-overlay');
    if (!overlay) {
      overlay = element.ownerDocument.createElement('div');
      overlay.className = 'manatos-entry-initialization-overlay';
      overlay.setAttribute('role', 'status');
      const spinner = element.ownerDocument.createElement('span');
      spinner.className = 'manatos-entry-initialization-spinner';
      spinner.setAttribute('aria-hidden', 'true');
      const label = element.ownerDocument.createElement('span');
      overlay.append(spinner, label);
      body.prepend(overlay);
    }
    overlay.hidden = !covering;
    const label = overlay.lastElementChild;
    if (label) label.textContent = resolveMetadataText('@UIS.EntryLoading', language);
  };
  /** Terminal recovery UI must not depend on remounting any Field component.
   * Keep the exit action reachable even if the form's DOM is incomplete.
   */
  let authorizationPresentationCleared = false;
  const paintRecoveryFailure = (): void => {
    if (!stillOwned()) return;
    paintInitialization();
    const state = runtime.level.state.entry;
    if (
      (state.authorizationRefreshPending && !authorizationPresentationCleared) ||
      (!runtime.level.data.current && !physicalInvalid)
    ) {
      authorizationPresentationCleared = state.authorizationRefreshPending === true;
      // Revoked or unavailable data must not survive in inert DOM controls.
      physicalInvalid = true;
      overlays.closeOwned(element);
      pictures.close();
      dismissFieldTools(element);
      disposeEntryFieldControls(element);
      disposeReadonlyFieldTools(element);
      disposeEntryRelatedCollections(element);
      element.innerHTML = '';
      for (const key of [
        'entryProvider',
        'entryTenant',
        'entryClientId',
        'entryHasClientSecret',
        'entrySecretUpdatedAt',
        'entryCredentialsVerifiedAt',
        'entryCredentialsVerified',
        'entryRecordId',
      ])
        delete element.dataset[key];
      const caption = uiEntryCaption(entityKey, null, language, runtime.runtimeCatalogue);
      if (caption !== lastCaption) {
        lastCaption = caption;
        options.onCaptionChanged?.(caption);
        if (!stillOwned()) return;
      }
    }
    const message =
      state.error ??
      (state.saving
        ? 'Resolving Save…'
        : state.authorizationRefreshPending
          ? resolveMetadataText('@UIS.EntryLoading', language)
          : state.loading
            ? 'Reloading Entry…'
            : 'Entry view recovery failed. Close and reopen this Entry.');
    const exitLabel = uiEntryExitCaption(state.mode, state.dirty, options.host ?? 'page', language);
    let alert = element.querySelector<HTMLElement>('[data-entry-recovery-error]');
    if (!alert) {
      alert = element.ownerDocument.createElement('div');
      alert.dataset['entryRecoveryError'] = '';
      alert.className = 'manatos-entry-header';
      const text = element.ownerDocument.createElement('span');
      text.className = 'manatos-entry-notice';
      text.dataset.tone = 'danger';
      text.setAttribute('role', 'alert');
      alert.append(text);
      element.prepend(alert);
    }
    const text = alert.querySelector<HTMLElement>('[role="alert"]');
    if (text) text.textContent = message;
    alert.hidden = false;
    for (const button of alert.querySelectorAll('[data-save-recovery-action]')) button.remove();
    if (state.saveRecoveryAction) {
      const add = (action: string, label: string) => {
        const button = element.ownerDocument.createElement('button');
        button.type = 'button';
        button.className = 'manatos-surface-action';
        button.dataset['saveRecoveryAction'] = action;
        button.textContent = label;
        button.disabled = state.saving || state.loading;
        alert!.append(button);
      };
      add('resume', entrySaveRecoveryCaption(state.saveRecoveryAction, language));
      if (state.saveRecoveryAction === 'confirm')
        add('cancel', entrySaveRecoveryCaption('cancel', language));
    }
    for (const node of element.querySelectorAll<HTMLElement>(
      '[data-entry-tab-index], [data-entry-layout="Tabs"], [data-entry-layout="ChangeStatus"]',
    ))
      node.inert = true;
    element.querySelector<HTMLElement>('.manatos-entry-action-bar')?.removeAttribute('inert');
    const actions = element.querySelector<HTMLElement>('[data-entry-layout="Actions"]');
    actions?.removeAttribute('inert');
    if (!element.querySelector('[data-surface-action="cancel"], [data-surface-action="close"]')) {
      const footer = element.ownerDocument.createElement('footer');
      footer.className = 'ejs-semantic-popup-footer manatos-surface-actions';
      if (options.host === 'popup') {
        const exit = element.ownerDocument.createElement('button');
        exit.type = 'button';
        exit.className = 'manatos-surface-action';
        exit.dataset['surfaceAction'] = 'cancel';
        exit.textContent = exitLabel;
        footer.append(exit);
      } else if (options.showEntryActions === false) {
        const exit = element.ownerDocument.createElement('button');
        exit.type = 'button';
        exit.className = 'manatos-surface-action';
        exit.dataset['surfaceAction'] = 'close';
        exit.textContent = exitLabel;
        footer.append(exit);
      } else {
        const exit = element.ownerDocument.createElement('a');
        exit.className = 'manatos-surface-action';
        exit.dataset['surfaceAction'] = 'close';
        exit.href = `/bo/${encodeURIComponent(entityKey)}`;
        exit.textContent = exitLabel;
        footer.append(exit);
      }
      element.append(footer);
    }
    updateEntryOpeningActions(element, state, options.host === 'popup', true);
    options.onUIViewStateChanged?.();
  };
  const paint = (refreshRecoveryPresentation = false, languageOnly = false): void => {
    if (!stillOwned()) return;
    const level: UiEntryLevel = runtime.level;
    if (options.showEntryActions === false) {
      const bar = element.querySelector<HTMLElement>('.manatos-entry-action-bar');
      if (bar) bar.style.display = 'none';
    }
    if (
      level.state.entry.authorizationRefreshPending ||
      (level.state.entry.recoveryFailed && !refreshRecoveryPresentation)
    ) {
      paintRecoveryFailure();
      return;
    }
    const recoveryAlert = element.querySelector<HTMLElement>('[data-entry-recovery-error]');
    if (recoveryAlert && !level.state.entry.recoveryFailed) {
      recoveryAlert.remove();
      for (const node of element.querySelectorAll<HTMLElement>(
        '[data-entry-tab-index], [data-entry-layout="Tabs"], [data-entry-layout="ChangeStatus"]',
      ))
        node.inert = false;
      for (const action of element.querySelectorAll<HTMLButtonElement>(
        'button[data-surface-action="close"], button[data-surface-action="cancel"]',
      ))
        action.disabled = false;
    }
    updateEntryFooterActions(
      element,
      footerActionsForLevel(
        level,
        entityKey,
        language,
        expressionContext,
        runtime.runtimeCatalogue,
      ),
      language,
      closeSaveMenu,
    );
    updateEntryChangeStatus(
      element,
      level.state.entry.dirty,
      language,
      level.state.entry.mode,
      level.state.entry.valid,
    );
    const exitText = element.querySelector<HTMLElement>(
      '[data-surface-action="close"] [data-surface-action-label], [data-surface-action="cancel"] [data-surface-action-label]',
    );
    if (exitText)
      exitText.textContent = uiEntryExitCaption(
        level.state.entry.mode,
        level.state.entry.dirty,
        options.host ?? 'page',
        language,
      );
    element.dataset.entrySaving = String(level.state.entry.saving === true);
    element.dataset.entryEntityKey = entityKey;
    element.dataset.entryProvider = String(level.data.current?.provider ?? '');
    element.dataset.entryTenant = String(level.data.current?.tenant ?? '');
    element.dataset.entryClientId = String(level.data.current?.clientId ?? '');
    element.dataset.entryHasClientSecret =
      level.data.current?.hasClientSecret === true ? 'true' : 'false';
    element.dataset.entrySecretUpdatedAt = String(level.data.current?.secretUpdatedAt ?? '');
    element.dataset.entryCredentialsVerifiedAt = String(
      level.data.current?.credentialsVerifiedAt ?? '',
    );
    element.dataset.entryCredentialsVerified =
      level.data.current?.credentialsVerified === true ? 'true' : 'false';
    const selected = level.state.entry.activeTab;
    element.setAttribute(
      'data-entry-record-id',
      typeof level.data.current?.id === 'string' ? level.data.current.id : '',
    );
    const status = level.state.entry.error ?? level.state.entry.saveNotice ?? '';
    const header = element.querySelector<HTMLElement>('[data-entry-layout="Header"]');
    if (header) {
      header.textContent = status;
      header.classList.toggle('manatos-entry-notice', !!status);
      header.dataset.tone = level.state.entry.error ? 'danger' : 'warning';
      header.setAttribute('role', level.state.entry.error ? 'alert' : 'status');
      header.hidden = refreshRecoveryPresentation || !status;
    }
    if ((!status || refreshRecoveryPresentation) && level.data.current) {
      const caption = uiEntryCaption(
        entityKey,
        level.data.original,
        language,
        runtime.runtimeCatalogue,
      );
      if (caption !== lastCaption) {
        lastCaption = caption;
        options.onCaptionChanged?.(caption);
        if (!stillOwned()) return;
      }
    }
    const tabs = tabsForLevel();
    if (!stillOwned() || runtime.level.state.entry.authorizationRefreshPending) return;
    updateEntryTabs(element, tabs, selected);
    const localizedTabs = new Map([[language, tabs]]);
    for (const [index, tab] of tabs.entries()) {
      const section = element.querySelector<HTMLElement>(`[data-entry-tab-index="${index}"]`);
      if (!section) continue;
      const visible = tab.id === selected;
      if (languageOnly && !visible) continue;
      const locale = uiEntryPanelLanguage(language, visible, panelLanguages.get(section));
      panelLanguages.set(section, locale);
      let projection = localizedTabs.get(locale);
      if (!projection) {
        projection = tabsForLevel(locale);
        localizedTabs.set(locale, projection);
      }
      const items = projection.find((candidate) => candidate.id === tab.id)?.layout ?? tab.layout;
      updateEntryFormFields(
        section,
        level,
        entityKey,
        locale,
        options.inspectorAllowed?.() === true,
        (key) => stillOwned() && options.canReadEntity?.(key) === true,
        options.canCreateEntity,
        expressionContext,
        runtime.runtimeCatalogue,
      );
      if (!stillOwned() || runtime.level.state.entry.authorizationRefreshPending) return;
      updateEntrySection(
        section,
        items,
        level,
        entityKey,
        locale,
        expressionContext,
        options.inspectorAllowed?.() === true && !!options.inspectCtx,
        runtime.runtimeCatalogue,
        collectionEditorPort(locale),
        {
          tabId: tab.id,
          port: {
            open: (tabId, key) => {
              if (!stillOwned()) return;
              const target = runtime.organizationTarget(tabId, key);
              if (target && options.canReadEntity?.(target.entityKey) === true)
                options.openReferenceViewer?.(target.entityKey, runtime.levelPath, target.id, {});
            },
            retry: () => {
              if (stillOwned()) runtime.retryOrganization();
            },
          },
        },
      );
      if (!stillOwned() || runtime.level.state.entry.authorizationRefreshPending) return;
    }
    contextualHelp.update(languageOnly);
    if (!stillOwned() || runtime.level.state.entry.authorizationRefreshPending) return;
    if (!languageOnly)
      refreshEntryCredentialWorkflow(
        element,
        (key, input, ready) =>
          runtime.content?.setRecordSavingOperation(key, input, ready) ?? false,
        (key) => runtime.content?.getRecordSavingOperation(key),
      );
    paintInitialization();
    if (refreshRecoveryPresentation) {
      paintRecoveryFailure();
      return;
    }
    if (!languageOnly) pictures.paint();
    options.onUIViewStateChanged?.();
  };
  let lastCaption = '';
  const tabStructureSignature = (tabs: ReturnType<typeof tabsForLevel>) =>
    `${runtime.level.state.entry.uiViewKey}|${entryTabStructureSignature(tabs, entityKey)}`;
  const initialTabs = tabsForLevel();
  let renderedTabStructure = tabStructureSignature(initialTabs);
  let renderedTabGeometry = entryTabGeometrySignature(initialTabs);
  // A failed mount invalidates the physical presentation regardless of the
  // previous signature. The rollback must remount even when its key is equal
  // to the last successfully rendered view.
  let physicalInvalid = false;
  const remount = (structure: string, geometry: string): void => {
    const replacement = template(); // Prepare before tearing down the old UI.
    if (!stillOwned() || runtime.level.state.entry.authorizationRefreshPending) return;
    physicalInvalid = true;
    overlays.closeOwned(element);
    dismissFieldTools(element);
    disposeEntryFieldControls(element);
    disposeEntryRelatedCollections(element);
    element.innerHTML = replacement;
    try {
      mountEntryFieldControls(element, dispatchFieldControl);
      for (const panel of element.querySelectorAll<HTMLElement>('[data-entry-tab-index]'))
        panelLanguages.set(panel, language);
      contextualHelp.mount(element);
      renderedTabStructure = structure;
      renderedTabGeometry = geometry;
      physicalInvalid = false;
      authorizationPresentationCleared = false;
    } catch (error) {
      // Dispose controls mounted before the failing Field. Rollback's next
      // notification must remount the old presentation from canonical CTX.
      disposeEntryFieldControls(element);
      throw error;
    }
  };
  const off = runtime.subscribe(() => {
    if (!stillOwned()) return;
    const state = runtime.level.state.entry;
    // Authorization is unresolved: retire the physical projection, not its draft.
    // Terminal view recovery still must never retry a broken Field remount.
    const refreshRecoveryPresentation =
      state.recoveryFailed === true &&
      (state.saveRecoveryAction === 'reload' || state.saveRecoveryAction === 'retry') &&
      !!runtime.level.data.current &&
      (!physicalInvalid || authorizationPresentationCleared);
    if (
      state.authorizationRefreshPending ||
      (state.recoveryFailed && !refreshRecoveryPresentation)
    ) {
      paintRecoveryFailure();
      return;
    }
    try {
      const tabs = tabsForLevel();
      if (!stillOwned()) return;
      const structure = tabStructureSignature(tabs);
      const geometry = entryTabGeometrySignature(tabs);
      if (physicalInvalid || structure !== renderedTabStructure) remount(structure, geometry);
      else if (geometry !== renderedTabGeometry) {
        // A span/layout-mode update changes only native geometry, not Field lifetime.
        // An unexpectedly changed physical tree uses the existing remount recovery path.
        if (!updateEntryTabGeometry(element, tabs)) remount(structure, geometry);
        else renderedTabGeometry = geometry;
      }
      paint(refreshRecoveryPresentation);
      if (!stillOwned() || refreshRecoveryPresentation) return;
      const transition = runtime.pendingUIViewTransition();
      if (
        transition &&
        runtime.level.state.entry.uiViewKey === transition.viewKey &&
        !physicalInvalid
      ) {
        runtime.acknowledgeUIViewRendered(transition.generation, transition.viewKey);
      }
    } catch (error) {
      if (!stillOwned()) return; // Owner retired while a DOM/evaluator callback ran.
      // CTX deliberately isolates listener errors. The transition coordinator
      // also needs physical failures during rollback, not just activation.
      if (!runtime.reportUIViewRenderError(error)) throw error;
    }
  });
  const dismissTools = (): void => {
    dismissFieldTools(element);
  };
  const closeQuickSelectors = (): void => {
    for (const panel of element.querySelectorAll<HTMLElement>('[data-entry-reference-selector]'))
      panel.hidden = true;
    overlays.closeOwned(element);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!stillOwned()) return;
    if (event.key === 'Escape') {
      dismissTools();
      closeQuickSelectors();
    }
  };
  let pendingSaveClose = false;
  let pendingSaveCreating = false;
  const completeSave = (
    record: Readonly<Record<string, unknown>> | null,
    creating: boolean,
    close: boolean,
  ): void => {
    if (!stillOwned()) return;
    if (!record) {
      const recovery = runtime.level.state.entry.saveRecoveryAction;
      if (recovery === 'recover' || recovery === 'confirm' || recovery === 'refresh') return;
    }
    pendingSaveClose = false;
    pendingSaveCreating = false;
    if (!record) {
      const restored = entryRestoredCreate(runtime.level);
      if (restored) options.onCreated?.(restored.record, false, restored.notice);
      return;
    }
    if (creating) {
      const notice = runtime.level.state.entry.saveNotice;
      options.onCreated?.(record, close && !notice, notice ?? undefined);
    } else if (close) options.onCancel?.('saved');
  };
  const onClick = (event: MouseEvent): void => {
    if (!stillOwned()) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (
      runtime.level.state.entry.recoveryFailed ||
      runtime.level.state.entry.authorizationRefreshPending
    ) {
      const state = runtime.level.state.entry;
      const recovery = target.closest<HTMLButtonElement>('[data-save-recovery-action]');
      if (
        state.saveRecoveryAction &&
        recovery &&
        !recovery.disabled &&
        !state.saving &&
        !state.loading
      ) {
        if (recovery.dataset['saveRecoveryAction'] === 'cancel') {
          pendingSaveClose = false;
          pendingSaveCreating = false;
          runtime.cancelSaveConfirmation();
        } else {
          const creating = pendingSaveCreating || (options.host !== 'popup' && recordId === 'new');
          const close = pendingSaveClose;
          void runtime.resumeSave((record) => completeSave(record, creating, close));
        }
        return;
      }
      const cancel = target.closest<HTMLButtonElement>(
        '[data-surface-action="cancel"], [data-surface-action="close"]',
      );
      if (cancel) {
        if (entrySaveBlocksClose(state)) event.preventDefault();
        else if (options.onCancel) {
          event.preventDefault();
          options.onCancel();
        }
      }
      return;
    }
    const command = target.closest<HTMLButtonElement>('[data-entry-footer-action]');
    if (command && element.contains(command)) {
      const surfaces = options.actionSurfaces;
      const key = command.dataset['entryFooterAction'];
      if (
        surfaces &&
        key &&
        !command.disabled &&
        !initializationPending(runtime.level.state.entry) &&
        uiEntryFooterCommandsReady(runtime.level.state.entry)
      )
        void runtime
          .runFooterAction(key, (request) => confirmEntryFooterAction(surfaces, request))
          .then((result) => {
            if (result === 'deleted' && stillOwned()) options.onCancel?.();
          });
      return;
    }
    const action = target.closest<HTMLButtonElement>('[data-surface-action]');
    if (action && (element.contains(action) || overlays.owns(element, action))) {
      if (action.dataset['surfaceAction'] === 'save-menu') {
        if (action.disabled) return;
        const panel = overlays.panelFor(element, '[data-entry-save-menu]');
        if (!panel) return;
        if (overlays.isOpen(panel)) overlays.close(panel);
        else {
          action.setAttribute('aria-expanded', 'true');
          overlays.open(panel, action, element, () =>
            action.setAttribute('aria-expanded', 'false'),
          );
        }
        return;
      }
      if (
        action.dataset['surfaceAction'] === 'cancel' ||
        action.dataset['surfaceAction'] === 'close'
      ) {
        if (entrySaveBlocksClose(runtime.level.state.entry)) event.preventDefault();
        else options.onCancel?.();
      } else if (
        (action.dataset['surfaceAction'] === 'save' ||
          action.dataset['surfaceAction'] === 'save-close') &&
        !action.disabled &&
        !initializationPending(runtime.level.state.entry) &&
        runtime.level.state.entry.saveReady &&
        footerActionsForLevel(
          runtime.level,
          entityKey,
          language,
          expressionContext,
          runtime.runtimeCatalogue,
        ).find((candidate) => candidate.kind === 'save')?.enabled === true
      ) {
        const creating = runtime.level.state.entry.mode === 'create';
        const close = action.dataset['surfaceAction'] === 'save-close';
        closeSaveMenu();
        pendingSaveClose = close;
        pendingSaveCreating = creating;
        void runtime.save((record) => completeSave(record, creating, close));
      }
      return;
    }
    const review = target.closest<HTMLButtonElement>('[data-entry-review-changes]');
    if (review) {
      if (review.disabled) return;
      const report = entryChangeReportForLevel(runtime.level, language, runtime.runtimeCatalogue);
      if (report?.count) options.openChangeReport?.(report);
      return;
    }
    if (selectEntryTab(target, (id) => runtime.selectTab(id))) {
      dismissTools();
      return;
    }

    dismissTools();
  };
  const onFieldToolAction = (event: Event): void => {
    if (!stillOwned()) return;
    if (!(event instanceof CustomEvent)) return;
    const detail: unknown = event.detail;
    if (!detail || typeof detail !== 'object' || !('field' in detail) || !('action' in detail))
      return;
    const { field, action } = detail;
    if (typeof field !== 'string' || typeof action !== 'string') return;
    performFieldToolAction(
      field,
      action,
      element,
      () => dismissTools(),
      (name, id) => runtime.performFieldTool(name, id),
      (name) => {
        if (!options.inspectorAllowed?.() || !runtime.level.state.fields[name]) return;
        const current = runtime.level.data.current;
        const parent =
          current && Object.hasOwn(current, name)
            ? `${runtime.levelPath}.data.current`
            : `${runtime.levelPath}.state.fields`;
        options.inspectCtx?.(appendContextPathMember(parent, name));
      },
    );
  };
  const onReferenceView = (event: Event): void => {
    if (!stillOwned()) return;
    if (!(event instanceof CustomEvent) || !options.openReferenceViewer) return;
    const { entityKey: related, id } = event.detail ?? {};
    if (
      typeof related !== 'string' ||
      typeof id !== 'string' ||
      !/^[0-9a-f-]{36}$/i.test(id) ||
      options.canReadEntity?.(related) !== true
    )
      return;
    closeQuickSelectors();
    const source =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-entry-field], [data-entry-readonly-field]')
        : null;
    const callerField = source?.dataset.entryField ?? source?.dataset.entryReadonlyField;
    options.openReferenceViewer(related, runtime.levelPath, id, { callerField });
  };
  const onReferenceBrowseCheck = (event: Event): void => {
    if (!(event instanceof CustomEvent)) return;
    const { field, entityKey: related, resolve } = event.detail ?? {};
    if (typeof field !== 'string' || typeof related !== 'string' || typeof resolve !== 'function')
      return;
    if (!stillOwned()) {
      resolve(false);
      return;
    }
    if (options.canReadEntity && !options.canReadEntity(related)) {
      resolve(false);
      return;
    }
    void runtime
      .hasBrowsableRelatedEntries(field, related)
      .then((ready) => resolve(stillOwned() && ready))
      .catch(() => resolve(false));
  };
  const onReferenceBrowse = (event: Event): void => {
    if (!stillOwned()) return;
    if (!(event instanceof CustomEvent) || !options.openReferenceList) return;
    const field = event.detail?.field;
    if (typeof field !== 'string' || !/^[a-zA-Z][a-zA-Z0-9]*$/.test(field)) return;
    const current = runtime.level;
    if (!current.state.fields[field]?.editable) return;
    const fieldModel = uiEntryFieldPresentation(
      entityKey,
      field,
      current.data.current?.[field],
      language,
      undefined,
      typeof current.data.current?.id === 'string' ? current.data.current.id : undefined,
      current.data.references,
      current.state.fields[field],
      undefined,
      undefined,
      undefined,
      runtime.runtimeCatalogue,
    );
    const related = fieldModel?.relatedEntityKey;
    if (!related || (options.canReadEntity && !options.canReadEntity(related))) return;
    const owner = Array.from(element.querySelectorAll<HTMLElement>('[data-entry-field]')).find(
      (node) =>
        !node.closest('[data-entry-collection-editor], [data-entry-availability]') &&
        node.dataset['entryField'] === field,
    );
    const panel = owner ? overlays.panelFor(owner, '[data-entry-reference-selector]') : null;
    if (panel && (panel.hidden || panel.dataset['referenceSelecting'] === 'true')) return;
    const version = panel
      ? String((Number(panel.dataset['referenceRequestVersion']) || 0) + 1)
      : '';
    if (panel) {
      panel.dataset['referenceRequestVersion'] = version;
      panel.dataset['referenceSelecting'] = 'true';
    }
    const canCommit = () =>
      stillOwned() &&
      (!panel ||
        (overlays.isOpen(panel) &&
          panel.dataset['referenceRequestVersion'] === version &&
          panel.dataset['referenceSelecting'] === 'true'));
    const status = panel?.querySelector<HTMLElement>('[data-entry-reference-error]');
    if (status) {
      status.hidden = true;
      status.textContent = '';
    }
    const failed = () => {
      if (canCommit() && status) {
        status.textContent = resolveMetadataText('@UIS.EntrySelectionFailedPleaseRetry', language);
        status.hidden = false;
      }
    };
    void runtime
      .referenceListInvocation(field, related, canCommit)
      .then((invocation) => {
        if (
          !invocation ||
          !canCommit() ||
          runtime.surface.hasChild() ||
          (options.canReadEntity && !options.canReadEntity(related))
        ) {
          failed();
          return;
        }
        closeQuickSelectors();
        options.openReferenceList?.(
          related,
          runtime.levelPath,
          (ids, allowed) =>
            (ids.length === 1 && ids[0]) || (ids.length === 0 && invocation.behavior?.allowClear)
              ? runtime.selectAuthorizedReference(field, related, ids[0] ?? null, allowed)
              : Promise.resolve(false),
          invocation,
        );
      })
      .catch(failed)
      .finally(() => {
        if (panel?.dataset['referenceRequestVersion'] === version)
          delete panel.dataset['referenceSelecting'];
      });
  };
  const onReferenceCreate = (event: Event): void => {
    if (!stillOwned()) return;
    if (!(event instanceof CustomEvent) || !options.openReferenceCreator) return;
    const field = event.detail?.field;
    if (typeof field !== 'string' || !/^[a-zA-Z][a-zA-Z0-9]*$/.test(field)) return;
    const current = runtime.level;
    if (!current.state.fields[field]?.editable) return;
    const model = uiEntryFieldPresentation(
      entityKey,
      field,
      current.data.current?.[field],
      language,
      undefined,
      typeof current.data.current?.id === 'string' ? current.data.current.id : undefined,
      current.data.references,
      current.state.fields[field],
      undefined,
      undefined,
      undefined,
      runtime.runtimeCatalogue,
    );
    if (!model?.relatedEntityKey || !options.canCreateEntity?.(model.relatedEntityKey)) return;
    const invocation = runtime.referenceCreateInvocation(field, model.relatedEntityKey);
    if (!invocation) return;
    closeQuickSelectors();
    options.openReferenceCreator(
      model.relatedEntityKey,
      runtime.levelPath,
      (record) => runtime.acceptCreatedReference(field, model.relatedEntityKey!, record),
      invocation,
    );
  };
  const onReferenceClear = (event: Event): void => {
    if (!stillOwned()) return;
    if (!(event instanceof CustomEvent)) return;
    const field = event.detail?.field;
    if (typeof field !== 'string' || !/^[a-zA-Z][a-zA-Z0-9]*$/.test(field)) return;
    if (!runtime.level.state.fields[field]?.editable) return;
    void runtime.performFieldTool(field, 'clear');
  };
  const onReferenceChoice = (event: Event): void => {
    if (!stillOwned()) return;
    if (!(event instanceof CustomEvent)) return;
    const { field, id } = event.detail ?? {};
    if (
      typeof field !== 'string' ||
      typeof id !== 'string' ||
      !/^[a-zA-Z][a-zA-Z0-9]*$/.test(field) ||
      !runtime.level.state.fields[field]?.editable
    )
      return;
    const model = uiEntryFieldPresentation(
      entityKey,
      field,
      runtime.level.data.current?.[field],
      language,
      undefined,
      typeof runtime.level.data.current?.id === 'string'
        ? runtime.level.data.current.id
        : undefined,
      runtime.level.data.references,
      runtime.level.state.fields[field],
      undefined,
      undefined,
      undefined,
      runtime.runtimeCatalogue,
    );
    if (
      !model?.relatedEntityKey ||
      !model.relatedCandidates?.some((candidate) => candidate.id === id && !candidate.unavailable)
    )
      return;
    const owner = Array.from(element.querySelectorAll<HTMLElement>('[data-entry-field]')).find(
      (node) =>
        !node.closest('[data-entry-collection-editor], [data-entry-availability]') &&
        node.dataset['entryField'] === field,
    );
    const panel = owner ? overlays.panelFor(owner, '[data-entry-reference-selector]') : null;
    if (!panel || panel.hidden || panel.dataset['referenceSelecting'] === 'true') return;
    const version = String((Number(panel.dataset['referenceRequestVersion']) || 0) + 1);
    panel.dataset['referenceRequestVersion'] = version;
    panel.dataset['referenceSelecting'] = 'true';
    const canCommit = () =>
      stillOwned() &&
      overlays.isOpen(panel) &&
      panel.dataset['referenceRequestVersion'] === version &&
      panel.dataset['referenceSelecting'] === 'true';
    const status = panel.querySelector<HTMLElement>('[data-entry-reference-error]');
    if (status) {
      status.hidden = true;
      status.textContent = '';
    }
    void runtime
      .selectAuthorizedReference(field, model.relatedEntityKey, id, canCommit)
      .then((accepted) => {
        if (!canCommit()) return;
        if (accepted) {
          if (overlays.isOpen(panel)) overlays.close(panel);
          else panel.hidden = true;
          owner?.querySelector<HTMLButtonElement>('[data-entry-reference-open]')?.focus();
        } else if (status) {
          status.textContent = resolveMetadataText('@UIS.EntryEntryNotEligibleSelection', language);
          status.hidden = false;
        }
      })
      .catch(() => {
        if (canCommit() && status) {
          status.textContent = resolveMetadataText(
            '@UIS.EntrySelectionFailedPleaseRetry',
            language,
          );
          status.hidden = false;
        }
      })
      .finally(() => {
        if (panel.dataset['referenceRequestVersion'] === version)
          delete panel.dataset['referenceSelecting'];
      });
  };
  const onFieldHistory = (event: Event): void => {
    if (!(event instanceof CustomEvent) || !stillOwned()) return;
    const { field, action } = event.detail ?? {};
    if (typeof field !== 'string' || !/^[a-zA-Z][a-zA-Z0-9]*$/.test(field)) return;
    if (action !== 'undo' && action !== 'redo') return;
    if (!runtime.level.state.fields[field]?.editable) return;
    const history = runtime.level.data.history[field];
    if (!history?.changes.length) return;
    if (action === 'undo' && history.cursor > 0) void runtime.undoField(field);
    else if (action === 'redo' && history.cursor < history.changes.length)
      void runtime.redoField(field);
  };
  const onPictureAction = (event: Event): void => {
    if (event instanceof CustomEvent && stillOwned()) void pictures.handle(event);
  };
  element.addEventListener('manatos:entry-picture', onPictureAction);
  element.addEventListener('manatos:entry-field-history', onFieldHistory);
  element.addEventListener('manatos:reference-choice', onReferenceChoice);
  element.addEventListener('manatos:reference-clear', onReferenceClear);
  element.addEventListener('manatos:reference-create', onReferenceCreate);
  element.addEventListener('manatos:reference-view', onReferenceView);
  element.addEventListener('manatos:reference-browse', onReferenceBrowse);
  element.addEventListener('manatos:reference-browse-check', onReferenceBrowseCheck);
  element.addEventListener('manatos:entry-field-tool', onFieldToolAction);
  const onEntryChildIntent = (event: Event): void => {
    if (!(event instanceof CustomEvent) || !stillOwned()) return;
    const detail: unknown = event.detail;
    if (!detail || typeof detail !== 'object' || !('kind' in detail)) return;
    const intent = detail as EntryChildIntent;
    switch (intent.kind) {
      case 'related-view':
        runtime.setRelatedView(intent.key, intent.view);
        if (!stillOwned()) return;
        paint();
        return;
      case 'related-retry':
        runtime.retryRelated(intent.key);
        return;
      case 'related-refresh':
        runtime.refreshRelated(intent.key);
        return;
      case 'related-inspect':
        if (
          options.inspectorAllowed?.() === true &&
          options.inspectCtx &&
          runtime.level.data.relatedCollections?.[intent.key]
        ) {
          options.inspectCtx(uiEntryRelatedCollectionsInspectPath(runtime.levelPath));
        }
        return;
      case 'related-page':
        runtime.setRelatedPage(intent.key, intent.action);
        return;
      case 'related-sort':
        runtime.setRelatedPage(intent.key, 'sort', intent.field);
        return;
      case 'related-size':
        runtime.setRelatedPage(intent.key, 'size', intent.size);
        return;
      case 'related-open': {
        if (!/^[0-9a-f-]{36}$/i.test(intent.id)) return;
        const collection = uiEntryRelatedCollection(
          entityKey,
          intent.key,
          runtime.level.state.entry.uiViewKey,
        );
        if (!collection) return;
        const targetEntity = collection.relatedEntityKey ?? collection.entityKey;
        if (uiIsValueObject(targetEntity)) {
          const row = runtime.level.data.relatedCollections?.[intent.key]?.rows.find(
            (item) => item['id'] === intent.id,
          );
          if (row) options.openValueObjectViewer?.(targetEntity, row, intent.key);
        } else if (options.canReadEntity?.(targetEntity) !== false)
          options.openReferenceViewer?.(targetEntity, runtime.levelPath, intent.id, {
            callerCollection: intent.key,
          });
        return;
      }
    }
  };
  element.addEventListener('manatos:entry-child-intent', onEntryChildIntent);
  element.addEventListener('click', onClick);
  // A portaled Tools menu still delegates its semantic action to the same Entry.
  const onPortaledClick = (event: MouseEvent): void => {
    if (
      stillOwned() &&
      event.target instanceof Node &&
      !element.contains(event.target) &&
      overlays.owns(element, event.target)
    )
      onClick(event);
  };
  element.ownerDocument.addEventListener('click', onPortaledClick);
  const onCollectionOutside = (event: PointerEvent): void => {
    if (stillOwned()) cancelPristineCollectionEditorOutside(element, event);
  };
  element.ownerDocument.addEventListener('pointerdown', onCollectionOutside, true);
  document.addEventListener('keydown', onKeyDown);
  const compositionLanguage = mountCompositionLanguage(
    element,
    stillOwned,
    () => language,
    (next) => {
      if (next === language) return;
      if (
        runtime.level.state.entry.recoveryFailed ||
        runtime.level.state.entry.authorizationRefreshPending
      ) {
        language = next;
        languageState.current = next;
        paintRecoveryFailure();
        return;
      }
      language = next;
      languageState.current = next;
      pictures.refreshLanguage(next);
      if (!stillOwned()) return;
      // Keep mounted controls, browser selections, focus and typed Field owners.
      paint(false, true);
      const tabs = tabsForLevel();
      renderedTabStructure = tabStructureSignature(tabs);
      renderedTabGeometry = entryTabGeometrySignature(tabs);
    },
  );
  const mountedHost: MountedEntryPageHost = {
    entityKey,
    recordId,
    levelPath: runtime.levelPath,
    refreshPictureDebugger(): void {
      if (stillOwned()) pictures.refreshDebugger();
    },
    getSelectedUIView(): string {
      if (!stillOwned()) throw new Error('Entry Host has retired');
      return runtime.level.state.entry.uiViewKey;
    },
    hasFailedUIViewRecovery(): boolean {
      if (!stillOwned()) return true;
      return runtime.level.state.entry.recoveryFailed === true;
    },
    isUIViewBusy: () => {
      if (!stillOwned()) return true;
      const state = runtime.level.state.entry;
      return (
        state.loading ||
        state.saving ||
        state.switching ||
        state.calcsPending ||
        state.recoveryFailed === true ||
        state.authorizationRefreshPending === true ||
        !runtime.level.data.current
      );
    },
    getEntryMode(): 'view' | 'edit' | 'create' {
      if (!stillOwned()) throw new Error('Entry Host has retired');
      return runtime.level.state.entry.mode;
    },
    getUIViewOptions(nextLanguage: MetadataLanguage) {
      if (!stillOwned()) throw new Error('Entry Host has retired');
      return uiEntryUIViewOptions(
        entityKey,
        runtime.level.state.entry.uiViewKey,
        runtime.level.state.entry.mode,
        nextLanguage,
      );
    },
    async selectUIView(key: string): Promise<void> {
      if (!stillOwned()) return;
      dismissTools();
      closeQuickSelectors();
      await runtime.selectUIView(key);
    },
    updateLanguage: compositionLanguage.request,
    destroy(): void {
      destroyHost(true);
    },
  };
  let unbindRenderer: (() => void) | undefined;
  const destroyHost = (disposeRuntime: boolean): void => {
    if (destroyed) return;
    destroyed = true;
    // A native owner can disappear without its EJS caller invoking destroy.
    // Detach the exact-instance watch before teardown; never dispose an
    // already-deleting native node reentrantly.
    unbindRenderer?.();
    stopNativeRetirement?.();
    stopNativeRetirement = null;
    discardEntryCredentialTransaction(element);
    dismissTools();
    compositionLanguage.dispose();
    element.ownerDocument.removeEventListener('click', onPortaledClick);
    element.ownerDocument.removeEventListener('pointerdown', onCollectionOutside, true);
    overlays.closeOwned(element);
    document.removeEventListener('keydown', onKeyDown);
    element.removeEventListener('manatos:reference-view', onReferenceView);
    element.removeEventListener('manatos:reference-browse', onReferenceBrowse);
    element.removeEventListener('manatos:reference-browse-check', onReferenceBrowseCheck);
    element.removeEventListener('manatos:entry-picture', onPictureAction);
    element.removeEventListener('manatos:entry-field-history', onFieldHistory);
    element.removeEventListener('manatos:reference-choice', onReferenceChoice);
    element.removeEventListener('manatos:reference-clear', onReferenceClear);
    element.removeEventListener('manatos:reference-create', onReferenceCreate);
    element.removeEventListener('manatos:entry-field-tool', onFieldToolAction);

    element.removeEventListener('click', onClick);
    element.removeEventListener('manatos:entry-child-intent', onEntryChildIntent);
    contextualHelp.dispose();
    try {
      disposeEntryFieldControls(element);
      disposeReadonlyFieldTools(element);
      disposeEntryRelatedCollections(element);
    } finally {
      try {
        pictures.dispose();
      } finally {
        try {
          off();
        } finally {
          try {
            if (disposeRuntime) runtime.dispose();
          } finally {
            if (element.dataset.uiLevelPath === runtime.levelPath) {
              // External physical retirement may not trigger navigation:
              // never leave a previous owner's record visible in the DOM.
              if (!disposeRuntime) element.innerHTML = '';
              delete element.dataset.uiLevelPath;
              delete element.dataset.entryDensity;
            }
          }
        }
      }
    }
  };
  // Physical pre-delete is the last reliable moment to detach EJS callbacks.
  // A new node at this same path is never this owner's retirement signal.
  stopNativeRetirement = tree.context.subscribe(
    runtime.surface.level,
    'deleting',
    (event) => {
      if (event.path === runtime.levelPath) destroyHost(false);
    },
    { includeDescendants: false, label: 'ejs-entry:physical-owner-retiring' },
  );
  try {
    if (!stillOwned()) throw new Error('Native Entry retired before interactive presentation');
    paintInitialization();
    paint();
    if (!stillOwned()) throw new Error('Native Entry retired during interactive presentation');
    unbindRenderer = runtime.content?.bindRecoveryRenderer({
      root: element,
      ready: () => stillOwned() && !physicalInvalid && !authorizationPresentationCleared,
      refresh: () => paint(),
      language: () => language,
      retainInput: retainEntryFieldInput,
      openRecoveryPicture: (field, files, collection) =>
        pictures.handle(
          new CustomEvent('picture-recovery', {
            detail: { field, action: 'choose', files: [...files], collection },
          }),
        ),
    });
  } catch (error) {
    destroyHost(false);
    throw error;
  }
  return mountedHost;
}
