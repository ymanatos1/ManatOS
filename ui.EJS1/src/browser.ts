import {
  UiBrowserWorkspaceRecovery,
  openBrowserWorkspaceSurface,
  prepareWorkspaceRecoveryContext,
  awaitWorkspaceRecoveryReady,
  type UiWorkspaceReplayOwner,
} from '@manatos/shared-ui';
import { uiInvocationEntityKey } from '@manatos/shared-ui';
import { resolveMetadataText } from '@manatos/shared/modern';
import {
  renderSurfaceTitleDebuggerTools,
  mountEntryUIViewSelector,
  type MountedEntryUIViewSelector,
} from '@manatos/shared-ui-ejs';
import {
  appendContextPathMember,
  tokenizeContextPath,
  type RuntimeUserIdentity,
} from '@manatos/shared/modern';
import {
  Ejs1BrowserSession,
  Ejs1TrackedBrowserAuthClient,
  type Ejs1SessionNotice,
} from './session-browser.js';
import {
  multilingual,
  UiDirtyCloseCoordinator,
  entryPageDirtyClosePresentation,
  captureEntryDiscardApproval,
  type UiDiscardApproval,
  entryRestoredCreate,
  entrySaveBlocksClose,
  dirtyEntryInUiChain,
  activeWorkspaceNavigationItemId,
  Ctx2ApplicationState,
  Ctx2UiEntryPageRuntime,
  uiEntryOpeningPurpose,
  createUiBrowserSurfaceResourcePort,
  ctx2ApplicationContextPathExists as uiApplicationContextPathExists,
  ctx2ApplicationUserRole as uiApplicationUserRole,
  ctx2ApplicationFlowDebuggerPath as uiApplicationFlowDebuggerPath,
  UiBusyRuntime,
  BrowserUiPageContentSource,
  renderUiPage,
  resolveUiPageRoute,
  resolveUiAccountEntryRoute,
  isUiListPageRoute,
  isUiEntryPageRoute,
  isUiEntityPageRoute,
  isUiProtectedPageRoute,
  createUiPageContext,
  uiPageTitle,
  uiEntryCaption,
  UI_DOCUMENTATION_PAGE,
  UI_ERROR_PAGE,
  UI_ERROR_PAGE_PRESENTATION,
  UI_NOT_FOUND_PAGE,
  UI_NOT_FOUND_PAGE_PRESENTATION,
  ApiHandler,
  FlowRunner,
  runEntryProviderCredentialAction,
  applyDocumentFontScale,
  BrowserApiTransport,
  apiTrafficHistory,
  setUiRichTooltipsSuspended,
  uiBrowserDiagnosticScope,
  ManatosApiClient,
  UiBootstrapClient,
  UiBootstrapRuntime,
  uiBootstrapConnectionBlocked,
  uiMutationDispatchGeneration,
  verifyUiProtectedNavigationSession,
  uiBootstrapRecoveryTransition,
  uiBootstrapHeaderStatus,
  uiBootstrapOutageCaption,
  UiExpressionCapabilityClient,
  createBrowserUiStateRuntime,
  documentationPopupState,
  normalizeUiTheme,
  resolveUiPlatformIdentity,
  type DocumentationLocation,
  type UiPageRecoveryContent,
  type UiNavigationItem,
  type UiTheme,
  type UiSurfaceHandle,
  openReSignInPopup,
  registerUiBrowserSessionRecovery,
  registerUiBrowserPlatformReader,
  uiPlatformImageUrl,
} from '@manatos/shared-ui';

import {
  DocumentationPopupManager,
  EjsUiSurfaceManager,
  EjsTransientMenus,
  mountPage,
  mountPageHost,
  mountCtx2ListPageHost,
  renderListPageHost,
  mountCtx2EntryPageHost,
  renderEntryPageHost,
  renderConfigurationPageHost,
  mountConfigurationPageHost,
  renderStoragePageHost,
  mountStoragePageHost,
  type MountedEntryPageHost,
  type MountedListPageHost,
  mountCtxDiagnostics,
  mountDebugger,
  renderPlatformSelector,
  renderPrimaryNavigation,
  renderWorkspaceNavigation,
  renderFooter,
  renderSurfaceAction,
} from '@manatos/shared-ui-ejs';

const deferredNavigationTemplates = new WeakMap<Element, Element>();
const navigationMenuSelector =
  '[data-shell-menu-popup], [data-primary-navigation-menu], [data-platform-menu]';
const deferredNavigationSelector = `${navigationMenuSelector}, .workspace-navigation, .workspace-navigation-children, .primary-navigation-submenu-menu`;
const navigationLocalizedAttributes = new Set(['title', 'aria-label', 'alt', 'placeholder']);

const apiTransport = new BrowserApiTransport();
const apiClient = new ManatosApiClient(apiTransport);
const browserServices = Object.freeze({
  apiClient,
  expressionCapabilityDelegate: new UiExpressionCapabilityClient(apiClient),
});
const bootstrapRuntime = new UiBootstrapRuntime(new UiBootstrapClient(browserServices.apiClient));
const uiState = createBrowserUiStateRuntime();
const state = new Ctx2ApplicationState(
  'EJS',
  '1',
  uiState,
  document.documentElement.dataset.uiEnvironment ?? 'production',
);
registerUiBrowserPlatformReader(() => state.nativeRoot.currentPlatformId);
// One foreground-operation runtime for the entire EJS1 application, as in NG1.
const busyRuntime = new UiBusyRuntime();

/** NG1-equivalent outage gate; cleared only by verified host recovery. */
let systemOutage = false;
let workspaceRecovery: UiBrowserWorkspaceRecovery | null = null;
let ordinaryRecoveryAvailable = true;
let signingInThroughFlow = false;
let sessionInterrupted = false;
let sessionProtected = false;
let systemRetrying = false;
let systemRetryStatus = '';
let popupDebuggerForeground = false;
let lastDebuggerAllowed: boolean | null = null;

function diagnosticScope() {
  return uiBrowserDiagnosticScope(
    state,
    accountSession.status,
    systemOutage || uiBootstrapConnectionBlocked(bootstrapRuntime.snapshot()),
    accountSession.logoutPending,
  );
}

function debuggerAllowed(): boolean {
  return diagnosticScope().access === 'active';
}

function enforceDebuggerPermissions(): void {
  apiTrafficHistory.synchronizeScope();
  const allowed = debuggerAllowed();
  if (!allowed) {
    // Permission changes must hide privileged presentation, not overwrite the
    // persisted choices for Debugging Tools and CTX diagnostics. Otherwise a
    // page refresh during session restoration permanently unchecks both.
    popupDebuggerForeground = false;
    document.body.classList.remove('ejs-popup-debugger-foreground');
  }
  debuggerHost?.sync();
  authSurfaceHost.refreshDebuggerControls(allowed);
  // NG1 updates the menu only when the permission projection changes.
  // Replacing the EJS navigation DOM on every unrelated CTX mutation loses
  // the currently focused menu item and an open dropdown's interaction state.
  if (lastDebuggerAllowed !== allowed) {
    lastDebuggerAllowed = allowed;
    renderPrimaryNavigationState();
  }
}

function localizeStatus(message: string): string {
  return multilingual(state.currentLanguageId.toLowerCase() === 'el' ? 'EL' : 'EN', []).status(
    message,
  );
}

function renderAuthNotice(notice: Ejs1SessionNotice | null): void {
  let container = document.getElementById('ejs1-auth-notice');
  if (!notice || systemOutage) {
    container?.remove();
    return;
  }
  if (!container) {
    container = document.createElement('div');
    container.id = 'ejs1-auth-notice';
    const message = document.createElement('span');
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.dataset.ejs1AuthDismiss = '';
    container.append(message, close);
    const header = document.querySelector('header');
    if (header) header.after(container);
    else document.body.prepend(container);
  }
  const language = state.currentLanguageId.toLowerCase() === 'el' ? 'EL' : 'EN';
  const labels = multilingual(language, ['Retry', 'DismissNotification']);
  const className = `auth-status-notice is-${notice.severity}`;
  const role = notice.severity === 'danger' ? 'alert' : 'status';
  if (container.className !== className) container.className = className;
  if (container.getAttribute('role') !== role) container.setAttribute('role', role);
  const message = container.querySelector('span')!;
  const description = notice.localizedMessage
    ? notice.localizedMessage[language === 'EL' ? 1 : 0]
    : localizeStatus(notice.message);
  if (message.textContent !== description) message.textContent = description;
  const close = container.querySelector<HTMLButtonElement>('[data-ejs1-auth-dismiss]')!;
  if (close.getAttribute('aria-label') !== labels.DismissNotification)
    close.setAttribute('aria-label', labels.DismissNotification);
  let retry = container.querySelector<HTMLButtonElement>('[data-ejs1-auth-retry]');
  if (notice.retry) {
    if (!retry) {
      retry = document.createElement('button');
      retry.type = 'button';
      retry.dataset.ejs1AuthRetry = '';
      container.insertBefore(retry, close);
    }
    if (retry.textContent !== labels.Retry) retry.textContent = labels.Retry;
  } else retry?.remove();
}

/** A stale Entry template is not an interactive owner, even with a retained List. */
function hasRetiredEntryPresentation(): boolean {
  return (
    !mountedNativeEntryPage?.isActive &&
    document.querySelector('[data-manatos-page] [data-entry-page-host]') !== null
  );
}

function renderSystemOutage(): void {
  setUiRichTooltipsSuspended(
    document,
    systemOutage ||
      (accountSession.status !== 'authenticated' && accountSession.status !== 'anonymous'),
  );
  const suspended = systemOutage || (sessionProtected && !sessionInterrupted);
  const bootstrap = bootstrapRuntime.snapshot();
  const wasReconnecting = busyRuntime.reconnecting;
  const reconnecting = busyRuntime.updateReconnection(
    suspended && !systemOutage && !accountSession.logoutPending,
    uiBootstrapConnectionBlocked(bootstrap),
    bootstrap.consecutiveFailures,
  );
  document.body.classList.toggle('session-reconnecting', reconnecting);
  document.querySelector('.shell')?.toggleAttribute('inert', reconnecting);
  if (wasReconnecting && !reconnecting) {
    renderNavigation();
    renderAccountHeader(accountSession.identity, accountSession.status === 'restoring');
  }
  if (suspended && !document.body.classList.contains('session-verification-pending')) {
    EjsTransientMenus.forDocument(document).close();
    closeTopLevelShellMenus();
  }
  document.body.classList.toggle('session-verification-pending', suspended);
  document.body.classList.toggle(
    'session-outage-reauthentication',
    systemOutage &&
      sessionInterrupted &&
      !uiBootstrapConnectionBlocked(bootstrapRuntime.snapshot()),
  );
  // Keep the mounted PageHost, but never expose retired protected content
  // while waiting for session verification or an authoritative page reload.
  const page = document.querySelector<HTMLElement>('[data-manatos-page]');
  if (page) {
    const protectedContent = page.querySelector(
      '[data-list-page-host], [data-entry-page-host], [data-administration-configuration], [data-administration-storage]',
    );
    const blocked =
      systemOutage ||
      suspended ||
      hasRetiredEntryPresentation() ||
      (protectedContent !== null &&
        !sessionProtected &&
        (!accountSession.authenticated ||
          (!mountedListPage && !mountedEntryPage && !mountedAdministrationPage)));
    if (
      blocked &&
      document.activeElement instanceof HTMLElement &&
      page.contains(document.activeElement)
    )
      document.activeElement.blur();
    const hidden = blocked && (!reconnecting || hasRetiredEntryPresentation());
    if (page.hidden !== hidden) page.hidden = hidden;
    page.toggleAttribute('inert', blocked);
    if (page.getAttribute('aria-hidden') !== String(blocked))
      page.setAttribute('aria-hidden', String(blocked));
  }
  let overlay = document.getElementById('ejs1-system-outage');
  if (systemOutage && workspaceRecovery && !workspaceRecovery.outageRetired && !systemRetryStatus) {
    overlay?.remove();
    return;
  }
  if (!systemOutage) {
    overlay?.remove();
    document.title = document.title.replace(
      /^System unavailable - |^Το σύστημα δεν είναι διαθέσιμο - /,
      '',
    );
    return;
  }
  if (!overlay) {
    overlay = document.createElement('section');
    overlay.id = 'ejs1-system-outage';
    overlay.className = 'system-unavailable';
    overlay.setAttribute('role', 'alert');
    overlay.setAttribute('aria-live', 'assertive');
    const heading = document.createElement('h1');
    const reason = document.createElement('p');
    const detail = document.createElement('p');
    detail.className = 'system-unavailable-detail';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.dataset.ejs1OutageRetry = '';
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    const body = document.createElement('div');
    body.className = 'system-unavailable-body';
    const icon = document.createElement('i');
    icon.className = 'bi bi-wifi-off system-unavailable-icon';
    icon.setAttribute('aria-hidden', 'true');
    const content = document.createElement('div');
    const retryRow = document.createElement('div');
    retryRow.className = 'system-unavailable-retry';
    retryRow.append(retry, status);
    content.append(heading, reason, detail, retryRow);
    body.append(icon, content);
    overlay.append(body);
    document.querySelector('[data-manatos-page]')?.before(overlay);
    if (!overlay.isConnected) document.body.append(overlay);
  }
  const language = state.currentLanguageId.toLowerCase() === 'el' ? 'EL' : 'EN';
  const labels = multilingual(language, [
    'ManatOsSystemUnavailable',
    'ManatOsUnresponsive',
    'ManatOsRecoveryPending',
    'BootstrapUnavailable',
    'OutageWorkspaceRetained',
    'OutageAccessSuspended',
    'Retry',
    'SystemUnavailableTitle',
  ]);
  const heading = overlay.querySelector('h1')!;
  const reason = overlay.querySelector('p')!;
  const detail = overlay.querySelector('.system-unavailable-detail')!;
  const retry = overlay.querySelector<HTMLButtonElement>('[data-ejs1-outage-retry]')!;
  const status = overlay.querySelector('[role="status"]')!;
  const detailText = sessionProtected
    ? labels.OutageWorkspaceRetained
    : labels.OutageAccessSuspended;
  const statusText = localizeStatus(systemRetryStatus);
  if (heading.textContent !== labels.ManatOsSystemUnavailable)
    heading.textContent = labels.ManatOsSystemUnavailable;
  const reasonText = labels[uiBootstrapOutageCaption(bootstrapRuntime.snapshot())];
  if (reason.textContent !== reasonText) reason.textContent = reasonText;
  if (detail.textContent !== detailText) detail.textContent = detailText;
  if (retry.textContent !== labels.Retry) retry.textContent = labels.Retry;
  if (retry.disabled !== systemRetrying) retry.disabled = systemRetrying;
  if (status.textContent !== statusText) status.textContent = statusText;
  if (document.title !== labels.SystemUnavailableTitle)
    document.title = labels.SystemUnavailableTitle;
}

async function retrySystemOutage(verified = false): Promise<void> {
  if (!systemOutage || systemRetrying) return;
  systemRetrying = true;
  systemRetryStatus = 'Checking connectivity…';
  renderSystemOutage();
  let generation: number | undefined;
  try {
    if (!(await workspaceRecovery!.captureOutage())) {
      systemRetryStatus = workspaceRecovery!.captureFailureMessage;
      return;
    }

    if (!verified && !(await bootstrapRuntime.retry())) {
      systemRetryStatus = 'ManatOS is still unavailable.';
      return;
    }
    if (!systemOutage) return;
    generation = accountSession.verificationGeneration;
    const assertCurrent = (): void => {
      if (
        !systemOutage ||
        generation !== accountSession.verificationGeneration ||
        uiBootstrapConnectionBlocked(bootstrapRuntime.snapshot())
      )
        throw new Error('Outage recovery was superseded.');
    };
    // The API can be healthy while the EJS1 host still cannot serve its own
    // HTML/CSS. Keep the outage surface until both resources have recovered.
    systemRetryStatus = 'Checking EJS1 page resources…';
    renderSystemOutage();
    const language = state.currentLanguageId.toLowerCase() === 'el' ? 'EL' : 'EN';
    const home = resolveUiPageRoute('/', state.company, language);
    if (!home) throw new Error('EJS1 Home route is unavailable.');
    await pageContentSource.readPage(home.page, language);
    await pageContentHost.waitUntilStyled(home.page);
    assertCurrent();

    systemRetryStatus = 'Connected. Closing the previous session…';
    renderSystemOutage();
    await accountSession.revokeAfterOutage();
    assertCurrent();
    accountSession.unblockAfterRecovery();
    // Keep the outage latch during the entire authoritative Home presentation.
    // Ordinary notifications cannot start a competing page presentation.
    commitUiHistory('/', false);
    updateActiveWorkspaceNavigation();
    closeTopLevelShellMenus();
    await refreshPagePresentation(true);
    assertCurrent();
    systemOutage = false;
    workspaceRecovery!.finishOutage();
    systemRetryStatus = '';
    renderSystemOutage();
    lastNavigationRestricted = navigationRestricted();
    renderNavigation();
    void authFlows
      .run('auth.signin')
      .catch((error: unknown) =>
        reportDiagnostic({ kind: 'outage-signin', message: String(error) }),
      );
  } catch {
    if (
      systemOutage &&
      (generation === undefined || generation === accountSession.verificationGeneration)
    ) {
      ++pagePresentationRevision;
      // The host logout may have succeeded before Home presentation failed.
      // Re-block local session recovery until the next verified recovery attempt.
      accountSession.blockForOutage();
      systemRetryStatus = 'EJS1 recovery is incomplete. Retry when the UI host is available.';
    }
  } finally {
    systemRetrying = false;
    renderSystemOutage();
    enforceDebuggerPermissions();
  }
}

/** Explicitly return to an unretired live owner after failed durable capture.
 * Normal same-account verification remains the only admission to its work. */
/**
 * The popup title and opening Flow step have deliberately different foreground
 * semantics. Re-clicking the popup CTX tool toggles the dock behind the modal;
 * the Flow tool always selects and reveals the opening step, as in NG1.
 */
function revealPopupDebuggerPath(
  path: string,
  toggleForeground: boolean,
  popupWindow = true,
): boolean {
  if (!debuggerAllowed() || !uiApplicationContextPathExists(state, path)) return false;
  if (toggleForeground && popupDebuggerForeground) {
    popupDebuggerForeground = false;
    document.body.classList.remove('ejs-popup-debugger-foreground');
    debuggerHost?.focusMain();
    authSurfaceHost.refreshDebuggerControls(debuggerAllowed());
    mountedEntryPage?.refreshPictureDebugger();
    return false;
  }
  const view = state.debuggerState.ctxView('ctx');
  const ancestors: string[] = ['ctx'];
  let current = 'ctx';
  for (const member of tokenizeContextPath(path)) {
    current = appendContextPathMember(current, member);
    ancestors.push(current);
  }
  state.debuggerState.updateCtxView('ctx', {
    selectedPath: path,
    expandedPaths: [...new Set([...view.expandedPaths, ...ancestors])],
  });
  state.selectDebuggerView('ctx');
  state.setDebuggerVisible(true);
  // The state projection alone does not produce a new reveal token when the
  // requested popup path is unchanged. Ask the mounted main viewer explicitly.
  debuggerHost?.revealCtxPath(path);
  if (popupWindow) popupDebuggerForeground = true;
  if (popupWindow) document.body.classList.add('ejs-popup-debugger-foreground');
  debuggerHost?.focusDetached();
  if (popupWindow) {
    authSurfaceHost.refreshDebuggerControls(debuggerAllowed());
    mountedEntryPage?.refreshPictureDebugger();
  }
  return true;
}

const authSurfaceHost = new EjsUiSurfaceManager(
  state.nativeRoot,
  () => (state.currentLanguageId.toLowerCase() === 'el' ? 'EL' : 'EN'),
  (path) => revealPopupDebuggerPath(path, true),
  (language) => state.selectLanguage(language),
  busyRuntime,
  () => state.preferences.fontScalePercent,
  (stepPath) => revealPopupDebuggerPath(stepPath, false),
  () => popupDebuggerForeground,
  () => {
    // A dismissed semantic surface cannot retain debugger foreground ownership.
    // Match NG1's SurfacesHost closed output, including nested ErrorInfo surfaces.
    popupDebuggerForeground = false;
    document.body.classList.remove('ejs-popup-debugger-foreground');
  },
  () => {
    // NG1 also clears foreground ownership when a new (possibly nested)
    // surface opens, so its first field receives keyboard focus.
    popupDebuggerForeground = false;
    document.body.classList.remove('ejs-popup-debugger-foreground');
  },
  () => {
    const dock = document.querySelector<HTMLElement>(
      '[data-manatos-debugger-host] .developer-tools-dock',
    );
    if (!dock || !state.debuggerVisible) return null;
    const width = dock.getBoundingClientRect().width;
    return width > 0 ? width : null;
  },
  () => state.languages,
  (entityKey) => state.entityCapabilitiesFor(entityKey),
  {
    pageContext: () => {
      const language = state.currentLanguageId.toUpperCase() === 'EL' ? 'EL' : 'EN';
      const route = resolveUiPageRoute(window.location.pathname, state.company, language);
      return {
        ...(route
          ? createUiPageContext(route, state.company, language)
          : { company: state.company, requestPath: window.location.pathname }),
        auth: { anonymous: accountSession.status === 'anonymous' && !systemOutage },
        $language: language,
      };
    },
    // Supply the actual current Page/Entry *instance*, never re-resolve
    // a path that could belong to an old or different application session.
    pageParent: () =>
      mountedNativeEntryPage?.isActive
        ? mountedNativeEntryPage.surface
        : mountedListPage?.nativeSurface?.isActive === true
          ? mountedListPage.nativeSurface
          : null,
  },
);
const browserAuth = new Ejs1TrackedBrowserAuthClient();
const flowApi = new ApiHandler(apiClient, browserAuth, authSurfaceHost, () =>
  state.refreshAccount(),
);
/** Keep the same current account-menu behavior as NG1; unavailable actions remain disabled. */
let accountMenuOpen = false;
// NG1 serves profile photos from its trusted same-origin session host. Never
// put photo bytes, provider tokens, or credentials into the browser CTX.
let headerPhotoUserId: string | null = null;
let headerPhotoSessionRevision = -1;
let headerPhotoGeneration = 0;
let headerPhotoUnavailable = false;
let renderedHeaderIdentity: string | null = null;
function refreshAccountSessionIndicators(visibleOnly = false): void {
  const value = state.context.getNode('$user.session.status')?.getValue();
  const status = value === 'active' || value === 'expired' ? value : 'unverified';
  const greek = state.currentLanguageId.toUpperCase() === 'EL';
  const title = greek
    ? status === 'active'
      ? 'Η συνεδρία είναι ενεργή'
      : status === 'expired'
        ? 'Η συνεδρία έληξε'
        : 'Η συνεδρία δεν έχει επαληθευτεί'
    : status === 'active'
      ? 'Session active'
      : status === 'expired'
        ? 'Session expired'
        : 'Session unverified';
  for (const dot of document.querySelectorAll<HTMLElement>('[data-ejs1-session-indicator]')) {
    if (visibleOnly && !accountMenuOpen && dot.closest('[data-ejs1-account-menu]')) continue;
    if (dot.dataset.status !== status) dot.dataset.status = status;
    if (dot.title !== title) dot.title = title;
    dot.setAttribute('aria-label', title);
  }
}

/** The same session-bound menu embargo as NG1's navigation computed signals. */
const navigationRestricted = (): boolean =>
  workspaceRecovery?.blocked === true ||
  systemOutage ||
  accountSession.status === 'restoring' ||
  accountSession.status === 'unverified';
let lastNavigationRestricted: boolean | null = null;
let reSignInPopup: UiSurfaceHandle | null = null;
let reSignInWait: { promise: Promise<boolean>; finish: (verified: boolean) => void } | null = null;

function settleReSignIn(verified: boolean): void {
  const waiting = reSignInWait;
  reSignInWait = null;
  waiting?.finish(verified);
}

function awaitReSignIn(): Promise<boolean> {
  if (systemOutage) return Promise.resolve(false);
  if (workspaceRecovery?.blocked)
    return workspaceRecovery.interruptReplay().then((ok) => (ok ? awaitReSignIn() : false));
  if (accountSession.status !== 'interrupted' || accountSession.logoutPending)
    return Promise.resolve(false);
  if (!reSignInWait) {
    let finish!: (verified: boolean) => void;
    const promise = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    reSignInWait = { promise, finish };
  }
  const waiting = reSignInWait;
  queueMicrotask(() => {
    if (reSignInWait === waiting) tryEnsureReSignInPopup();
  });
  return waiting.promise;
}
/** Localize existing header controls without changing identity, resources or session authority. */
function refreshAccountHeaderLanguage(): void {
  const host = document.querySelector<HTMLElement>('[data-ejs1-auth-actions]');
  if (!host) return;
  const uiText = multilingual(state.currentLanguageId.toLowerCase() === 'el' ? 'EL' : 'EN', []);
  for (const control of host.querySelectorAll<HTMLElement>(
    '[data-ejs1-account-label], [data-ejs1-account-title], [data-ejs1-account-aria-label]',
  )) {
    if (!accountMenuOpen && control.closest('[data-ejs1-account-menu]')) continue;
    const { ejs1AccountLabel, ejs1AccountTitle, ejs1AccountAriaLabel } = control.dataset;
    if (ejs1AccountLabel) {
      const text = [...control.childNodes].find((node) => node.nodeType === Node.TEXT_NODE);
      const label = uiText.resolve(ejs1AccountLabel);
      if (text && text.nodeValue !== label) text.nodeValue = label;
    }
    if (ejs1AccountTitle) {
      control.title = uiText.resolve(ejs1AccountTitle);
      control.setAttribute('aria-label', control.title);
    }
    if (ejs1AccountAriaLabel)
      control.setAttribute('aria-label', uiText.resolve(ejs1AccountAriaLabel));
  }
  refreshAccountSessionIndicators(true);
}

/** Menu interaction is presentation only, not a session refresh. */
function syncAccountMenuVisibility(): void {
  const toggle = document.querySelector<HTMLButtonElement>('[data-ejs1-account-toggle]');
  const menu = document.querySelector<HTMLElement>('[data-ejs1-account-menu]');
  if (accountMenuOpen && menu?.hidden) refreshAccountHeaderLanguage();
  if (toggle) toggle.setAttribute('aria-expanded', String(accountMenuOpen));
  if (menu) menu.hidden = !accountMenuOpen;
}

function renderAccountHeader(user: RuntimeUserIdentity | null, pending: boolean): void {
  const host = document.querySelector<HTMLElement>('[data-ejs1-auth-actions]');
  if (!host) return;
  const userId = user?.id ?? null;
  // Do not discard the previous photo owner during a routine session check.
  // On successful restoration the host may return the same ID with a newer
  // photo, so identity comparison alone is insufficient.
  if (
    !pending &&
    (userId !== headerPhotoUserId ||
      (userId !== null && headerPhotoSessionRevision !== accountSession.photoRevision))
  ) {
    headerPhotoUserId = userId;
    headerPhotoSessionRevision = accountSession.photoRevision;
    headerPhotoUnavailable = false;
    ++headerPhotoGeneration;
  }
  // Rebuild only when the semantic identity or photo revision changes.
  // Localized descriptions are not part of the header's identity.
  const identity = JSON.stringify({
    pending,
    userId,
    name: user?.name ?? null,
    role: user?.role ?? null,
    photoVersion: headerPhotoGeneration,
  });
  if (renderedHeaderIdentity === identity && (pending || host.hasChildNodes())) {
    syncAccountMenuVisibility();
    refreshAccountSessionIndicators();
    return;
  }
  renderedHeaderIdentity = identity;
  host.replaceChildren();
  if (pending) return;
  if (user) {
    const wrapper = document.createElement('div');
    wrapper.className = 'ejs1-account-menu-host';
    // NG1 presents Notifications and Account as separate header actions.
    // Its Notifications event is intentionally not wired to a feature yet.
    const notifications = document.createElement('button');
    notifications.type = 'button';
    notifications.className = 'header-auth-button header-notifications-button';
    notifications.dataset.ejs1AccountTitle = '@CM.Notifications';
    const bell = document.createElement('i');
    bell.className = 'bi bi-bell';
    bell.setAttribute('aria-hidden', 'true');
    notifications.append(bell);
    host.append(notifications);
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'header-auth-button header-account-button';
    toggle.dataset.ejs1AccountToggle = '';
    toggle.setAttribute('aria-expanded', String(accountMenuOpen));
    toggle.setAttribute('aria-haspopup', 'true');
    toggle.dataset.ejs1AccountTitle = '@CM.OpenAccountMenu';
    toggle.dataset.ejs1AccountLabel = '@CM.Account';
    const accountIcon = document.createElement('i');
    accountIcon.className = 'bi bi-person-circle';
    accountIcon.setAttribute('aria-hidden', 'true');
    if (!headerPhotoUnavailable) {
      const photo = document.createElement('img');
      photo.className = 'header-account-photo';
      photo.src = uiPlatformImageUrl('/_manatos/auth/photo?v=' + headerPhotoGeneration);
      photo.alt = '';
      accountIcon.hidden = true;
      photo.addEventListener(
        'error',
        () => {
          headerPhotoUnavailable = true;
          photo.remove();
          accountIcon.hidden = false;
        },
        { once: true },
      );
      toggle.append(photo);
    }
    const caret = document.createElement('span');
    caret.className = 'header-account-caret';
    caret.setAttribute('aria-hidden', 'true');
    const statusOnToggle = document.createElement('span');
    statusOnToggle.className = 'header-session-indicator';
    statusOnToggle.dataset.ejs1SessionIndicator = '';
    statusOnToggle.setAttribute('role', 'img');
    toggle.append(accountIcon, document.createTextNode(''), statusOnToggle, caret);
    wrapper.append(toggle);
    const username = document.createElement('span');
    username.className = 'header-account-username';
    username.textContent = user.name;
    username.title = user.name;
    wrapper.append(username);
    const menu = document.createElement('div');
    menu.className = 'ejs1-account-menu';
    menu.dataset.ejs1AccountMenu = '';
    menu.hidden = !accountMenuOpen;
    menu.setAttribute('role', 'group');
    menu.dataset.ejs1AccountAriaLabel = '@CM.AccountMenu';
    const identity = document.createElement('div');
    identity.className = 'ejs1-account-identity';
    const person = document.createElement('div');
    person.className = 'ejs1-account-person header-account-person';
    const personIcon = document.createElement('i');
    personIcon.className = 'bi bi-person-circle ejs1-account-person-fallback';
    personIcon.setAttribute('aria-hidden', 'true');
    if (!headerPhotoUnavailable) {
      const photo = document.createElement('img');
      photo.className = 'header-account-menu-photo';
      photo.src = uiPlatformImageUrl('/_manatos/auth/photo?v=' + headerPhotoGeneration);
      photo.alt = '';
      personIcon.hidden = true;
      photo.addEventListener(
        'error',
        () => {
          headerPhotoUnavailable = true;
          photo.remove();
          personIcon.hidden = false;
        },
        { once: true },
      );
      person.append(photo);
    }
    const name = document.createElement('strong');
    name.className = 'header-account-name';
    name.textContent = user.name || user.id;
    name.title = user.name || user.id;
    const role = document.createElement('span');
    role.className = 'header-account-role';
    role.textContent = user.role;
    const statusOnPerson = document.createElement('span');
    statusOnPerson.className = 'header-session-indicator';
    statusOnPerson.dataset.ejs1SessionIndicator = '';
    statusOnPerson.setAttribute('role', 'img');
    person.append(personIcon, name, statusOnPerson);
    identity.append(person, role);
    menu.append(identity);
    const divider = () => {
      const element = document.createElement('div');
      element.className = 'ejs1-account-divider';
      menu.append(element);
    };
    divider();
    const menuIcon = (name: string): HTMLElement => {
      const icon = document.createElement('i');
      icon.className = `bi ${name}`;
      icon.setAttribute('aria-hidden', 'true');
      return icon;
    };
    const accountDetails = document.createElement('button');
    accountDetails.type = 'button';
    accountDetails.className = 'ejs1-account-menu-item';
    accountDetails.dataset.ejs1AccountDetails = '';
    accountDetails.dataset.ejs1AccountLabel = '@CM.AccountDetails';
    accountDetails.append(menuIcon('bi-person-vcard'), document.createTextNode(''));
    menu.append(accountDetails);
    const changePassword = document.createElement('button');
    changePassword.type = 'button';
    changePassword.className = 'ejs1-account-menu-item';
    changePassword.dataset.ejs1ChangePassword = '';
    changePassword.dataset.ejs1AccountLabel = '@CM.ChangePassword';
    changePassword.append(menuIcon('bi-key'), document.createTextNode(''));
    menu.append(changePassword);
    divider();
    const signout = document.createElement('button');
    signout.type = 'button';
    signout.className = 'ejs1-account-menu-item ejs1-account-signout';
    signout.dataset.ejs1Signout = '';
    signout.dataset.ejs1AccountLabel = '@CM.Logout';
    signout.append(menuIcon('bi-box-arrow-right'), document.createTextNode(''));
    menu.append(signout);
    wrapper.append(menu);
    host.append(wrapper);
    refreshAccountSessionIndicators();
  } else {
    accountMenuOpen = false;
    const authActions = [
      ['auth.signin', '@CM.SignIn', 'header-sign-in', 'bi-box-arrow-in-right'],
      ['auth.register', '@CM.SignUp', 'header-sign-up', 'bi-person-plus'],
    ] as const;
    for (const [action, labelKey, style, icon] of authActions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'header-auth-button ' + style;
      button.dataset.ejs1AuthFlow = action;
      button.dataset.ejs1AccountTitle = action === 'auth.register' ? '@CM.CreateAccount' : labelKey;
      button.dataset.ejs1AccountLabel = labelKey;
      const symbol = document.createElement('i');
      symbol.className = 'bi ' + icon;
      symbol.setAttribute('aria-hidden', 'true');
      button.append(symbol, document.createTextNode(''));
      host.append(button);
    }
  }
  refreshAccountHeaderLanguage();
}

let surfacePresentationLanguage = state.currentLanguageId;
function refreshVisibleSurfaceLanguage(): void {
  if (systemOutage) {
    if (
      sessionInterrupted &&
      !uiBootstrapConnectionBlocked(bootstrapRuntime.snapshot()) &&
      reSignInPopup?.isOpen()
    )
      authSurfaceHost.refreshLanguage(reSignInPopup.levelPath);
    return;
  }
  if (sessionProtected && !sessionInterrupted) return;
  if (surfacePresentationLanguage === state.currentLanguageId) return;
  surfacePresentationLanguage = state.currentLanguageId;
  authSurfaceHost.refreshLanguage();
}

let lastSessionStatus = 'restoring';
let lastAuthenticatedSessionGeneration: number | null = null;
const accountSession = new Ejs1BrowserSession(
  state,
  (user, pending, notice, retireDiagnostics) => {
    if (retireDiagnostics) apiTrafficHistory.clear();
    const previousStatus = lastSessionStatus;
    const freshSignIn = accountSession.consumeFreshSignIn();
    const explicitSignInDestination =
      freshSignIn && (pendingProtectedPage !== null || protectedSignInInFlight);
    const resumed =
      previousStatus === 'interrupted' &&
      accountSession.authenticated &&
      lastAuthenticatedSessionGeneration === state.nativeRoot.sessionGeneration;
    if (accountSession.authenticated)
      lastAuthenticatedSessionGeneration = state.nativeRoot.sessionGeneration;
    const newlyAuthenticated =
      accountSession.authenticated &&
      previousStatus !== 'authenticated' &&
      workspaceRecovery?.blocked === true;
    lastSessionStatus = accountSession.status;
    sessionInterrupted = accountSession.status === 'interrupted';
    sessionProtected = accountSession.preservesWorkspace;
    refreshVisibleSurfaceLanguage();
    const sessionReady = accountSession.authenticated || accountSession.status === 'anonymous';
    if (!sessionReady && previousStatus !== lastSessionStatus) ++pagePresentationRevision;
    renderSystemOutage();
    if (sessionInterrupted && !systemOutage) user = accountSession.reSignInIdentity?.user ?? user;
    const restricted = navigationRestricted();
    if (lastNavigationRestricted !== restricted) {
      lastNavigationRestricted = restricted;
      renderNavigation();
    } else if (previousStatus !== lastSessionStatus) {
      renderPlatform();
    }
    renderAuthNotice(notice);
    enforceDebuggerPermissions();
    applyWorkspaceNavigationState();
    // A session becoming unverified/anonymous must immediately hide and release
    // privileged content; asynchronous page translation cannot be the guard.
    if (!accountSession.authenticated && !sessionProtected && mountedListPage) {
      authSurfaceHost.closeDescendants('ctx.ui.level');
      mountedListPage.destroy();
      mountedListPage = null;
      const renderedList = document.querySelector<HTMLElement>('[data-list-page-host]');
      if (renderedList) renderedList.hidden = true;
    }
    if (!accountSession.authenticated && !sessionProtected && mountedAdministrationPage) {
      authSurfaceHost.closeDescendants('ctx.ui.level');
      mountedAdministrationPage.destroy();
      mountedAdministrationPage = null;
      mountedAdministrationPath = null;
      mountedAdministrationLanguage = null;
      const renderedAdmin = document.querySelector<HTMLElement>(
        '[data-administration-configuration], [data-administration-storage]',
      );
      if (renderedAdmin) renderedAdmin.hidden = true;
    }
    if (!accountSession.authenticated && !sessionProtected && mountedEntryPage) {
      authSurfaceHost.closeDescendants('ctx.ui.level');
      mountedEntryPage.destroy();
      mountedEntryPage = null;
      mountedNativeEntryPage = null;
      const renderedEntry = document.querySelector<HTMLElement>('[data-entry-page-host]');
      if (renderedEntry) renderedEntry.hidden = true;
    }
    if (
      !systemOutage &&
      sessionReady &&
      !sessionProtected &&
      !resumed &&
      !workspaceRecovery?.blocked &&
      (previousStatus !== lastSessionStatus ||
        isUiEntityPageRoute(resolveUiPageRoute(window.location.pathname, state.company)) ||
        resolveUiPageRoute(window.location.pathname, state.company)?.kind === 'administration' ||
        mountedListPage ||
        mountedEntryPage ||
        mountedAdministrationPage)
    ) {
      void refreshPagePresentation();
    }
    if (!systemOutage && !workspaceRecovery?.blocked) settleProtectedPageRequest();
    if (!busyRuntime.reconnecting) renderAccountHeader(user, pending);
    if (newlyAuthenticated && !signingInThroughFlow) {
      queueMicrotask(() => beginWorkspaceDiscovery(freshSignIn && !explicitSignInDestination));
    } else if (sessionInterrupted && !systemOutage && workspaceRecovery?.blocked) {
      void workspaceRecovery.interruptReplay();
    }
  },
  browserAuth,
  () => !uiBootstrapConnectionBlocked(bootstrapRuntime.snapshot()),
  () => workspaceRecovery?.holdForSignIn(),
);

const unregisterDiagnosticScope = apiTrafficHistory.registerScope(diagnosticScope);

/** No FlowRunner: session recovery invokes the canonical Sign In popup directly. */
/** A popup construction failure must settle the original resource wait. */
function tryEnsureReSignInPopup(): void {
  try {
    ensureReSignInPopup();
    if (!reSignInPopup?.isOpen()) settleReSignIn(false);
  } catch (error) {
    console.error('[ReSignIn] Cannot open existing Sign In popup', error);
    if (restoringHistoryMove) restoringHistoryMove.resume = () => {};
    settleReSignIn(false);
  }
}

function ensureReSignInPopup(): void {
  if (systemOutage || workspaceRecovery?.blocked) return;
  const original = accountSession.reSignInIdentity;
  if (
    !original ||
    accountSession.logoutPending ||
    uiBootstrapConnectionBlocked(bootstrapRuntime.snapshot())
  )
    return;
  if (reSignInPopup?.isOpen()) return;
  const sessionGeneration = state.nativeRoot.sessionGeneration;
  reSignInPopup = openReSignInPopup(authSurfaceHost, flowApi, {
    onVerified: () => settleReSignIn(state.nativeRoot.sessionGeneration === sessionGeneration),
    onClosed: () => {
      reSignInPopup = null;
      if (!accountSession.authenticated && restoringHistoryMove)
        restoringHistoryMove.resume = () => {};
      settleReSignIn(false);
      // Resolve deferred history only after the Sign In popup has disposed.
      // An ordinary suspended Entry stays mounted; a committed departure may
      // already have retired it before interruption superseded the render.
      const revision = protectedNavigationRevision;
      queueMicrotask(() => {
        if (workspaceRecovery?.needsDiscovery && accountSession.authenticated) {
          beginWorkspaceDiscovery(false);
          return;
        }
        if (
          state.nativeRoot.sessionGeneration !== sessionGeneration ||
          revision !== protectedNavigationRevision
        )
          return;
        if (!accountSession.authenticated || restoringHistoryMove || acceptingHistoryMove) return;
        if (window.location.pathname !== presentedPagePath || hasRetiredEntryPresentation())
          void refreshPagePresentation(false, undefined, true);
      });
    },
    username: original.user.name,
    method: original.method,
    verify: (isCurrent) => accountSession.verifyReSignIn(undefined, isCurrent),
    externalProvider: async (provider, signal) => {
      const session = await browserAuth.startExternalSignIn(provider, signal);
      if (signal.aborted) return;
      await accountSession.verifyReSignIn(session, () => !signal.aborted);
    },
  });
}

const unregisterSessionRecovery = registerUiBrowserSessionRecovery(
  async (intent) => {
    if (intent === 'owner-mismatch') {
      await accountSession.restore();
      if (accountSession.authenticated && state.hasVerifiedSession) return true;
      return awaitReSignIn();
    }
    if (intent !== 'interrupted-operation') accountSession.interrupt();
    return intent === 'passive-expiry' ? Promise.resolve(false) : awaitReSignIn();
  },
  () =>
    uiMutationDispatchGeneration(
      bootstrapRuntime.snapshot(),
      accountSession.status,
      systemOutage || workspaceRecovery?.blocked === true,
      accountSession.logoutPending,
      accountSession.verificationGeneration,
      state.hasVerifiedSession,
    ),
);

const authFlows = new FlowRunner(state.nativeRoot, authSurfaceHost, flowApi, {
  signedIn: async (user, method) => {
    signingInThroughFlow = true;
    try {
      await accountSession.signedIn(user, method);
    } catch (error) {
      signingInThroughFlow = false;
      throw error;
    }
  },
  afterSignIn: () => {
    signingInThroughFlow = false;
    beginWorkspaceDiscovery(true);
  },
});

const diagnosticsHost = mountCtxDiagnostics(document, state.diagnostics);
// The live Page and its static-content/Documentation host remain mounted across
// navigation and language/context changes, as their NG1 counterparts do.
const pageHost = mountPage(document);
const pageContentHost = mountPageHost(
  document,
  (location) => state.rememberDocumentationPage(location),
  () => {
    if (
      !ordinaryRecoveryAvailable ||
      (!accountSession.authenticated && !accountSession.preservesWorkspace) ||
      !state.nativeRoot.isReady ||
      presentedPagePath !== window.location.pathname ||
      mountedEntryPage ||
      mountedListPage
    )
      return null;
    const route = resolveUiPageRoute(presentedPagePath, state.company, 'EN', state.nativeRoot);
    return route ? { route, content: mountedAdministrationPage?.recovery } : null;
  },
);
let pendingDocumentationLocation: DocumentationLocation | null = null;
let mountedListPage: MountedListPageHost | null = null;
/** Park the actual live List DOM, never rebuild its query/selection runtime. */
let retainedListElement: HTMLElement | null = null;
let retainedListParking: HTMLDivElement | null = null;
function parkListPage(): void {
  const element = document.querySelector<HTMLElement>('[data-list-page-host]');
  if (!element || !mountedListPage) return;
  retainedListParking ??= document.createElement('div');
  retainedListParking.hidden = true;
  retainedListParking.dataset.retainedListPage = '';
  if (!retainedListParking.isConnected) document.body.append(retainedListParking);
  retainedListParking.append(element);
  retainedListElement = element;
}
function restoreListPage(): void {
  if (!retainedListElement) return;
  const placeholder = document.querySelector<HTMLElement>('[data-list-page-host]');
  if (!placeholder) return;
  placeholder.replaceWith(retainedListElement);
  retainedListElement = null;
  retainedListParking?.remove();
  retainedListParking = null;
}

let mountedEntryPage: MountedEntryPageHost | null = null;
// One physical Entry Page for this browser owner. The Host never owns a second CTX.
let mountedNativeEntryPage: Ctx2UiEntryPageRuntime | null = null;
let pageSessionGeneration = state.nativeRoot.sessionGeneration;
/** Session/platform replacement retires an old Page's *physical* ownership.
 * This never traverses a newly occupied same-name path or closes an unrelated
 * auth Flow popup when no Page owner is mounted. */
function retirePageForSessionChange(force = false): void {
  const generation = state.nativeRoot.sessionGeneration;
  if (!force && generation === pageSessionGeneration) return;
  pageSessionGeneration = generation;
  if (restoringHistoryMove) restoringHistoryMove.resume = () => {};
  if (acceptingHistoryMove) acceptingHistoryMove.resume = () => {};
  ++pagePresentationRevision; // Cancel presentation begun under the previous session.
  const previousEntry = mountedEntryPage;
  const previousList = mountedListPage;
  const previousSelector = mountedEntryViewSelector;
  const previousParking = retainedListParking;
  const previousAdministration = mountedAdministrationPage;
  const previousAdministrationElement = previousAdministration
    ? document.querySelector<HTMLElement>(
        '[data-administration-configuration], [data-administration-storage]',
      )
    : null;
  const owningPage = previousList?.nativeSurface ?? mountedNativeEntryPage?.surface ?? null;
  // Revoke the old handles BEFORE any synchronously reentrant cleanup callback.
  // No old disposer is allowed to clear or dispose a same-path successor.
  mountedEntryPage = null;
  mountedNativeEntryPage = null;
  mountedListPage = null;
  mountedEntryViewSelector = null;
  mountedAdministrationPage = null;
  mountedAdministrationPath = null;
  mountedAdministrationLanguage = null;
  retainedListElement = null;
  retainedListParking = null;
  if (previousAdministrationElement) previousAdministrationElement.hidden = true;
  const release = (kind: string, action: () => void): void => {
    try {
      action();
    } catch (error) {
      reportDiagnostic({ kind: 'page-session-retirement', resource: kind, error: String(error) });
    }
  };
  if (owningPage?.isActive && state.context.getNode(owningPage.levelPath) === owningPage.level)
    release('descendants', () => authSurfaceHost.closeDescendants(owningPage.levelPath));
  release('entry-view-selector', () => previousSelector?.dispose());
  release('entry', () => previousEntry?.destroy());
  release('list', () => previousList?.destroy());
  release('list-parking', () => previousParking?.remove());
  release('administration', () => previousAdministration?.destroy());
}

let mountedEntryViewSelector: MountedEntryUIViewSelector | null = null;
/** A committed departure must release the old physical Entry before any asynchronous
 * destination rendering. The same cleanup also serves synchronous Page replacement. */
function retireMountedEntryPage(): void {
  const previousEntry = mountedEntryPage;
  if (!previousEntry) return;
  const previousNativeEntry = mountedNativeEntryPage;
  const previousSelector = mountedEntryViewSelector;
  mountedEntryViewSelector = null;
  mountedEntryPage = null;
  mountedNativeEntryPage = null;
  if (previousNativeEntry?.isActive)
    authSurfaceHost.closeDescendants(previousNativeEntry.levelPath);
  previousSelector?.dispose();
  previousEntry.destroy();
}
/** The same Page title-actions slot as Debug; Entry owns switching, not the Page. */
function entryPageTitleActions(): string {
  return `<span data-entry-ui-view-title-slot></span>${renderSurfaceTitleDebuggerTools(
    uiApplicationFlowDebuggerPath(state),
  )}`;
}
function syncEntryPageTitleSelector(): void {
  const slot = document.querySelector<HTMLElement>('[data-entry-ui-view-title-slot]');
  const page = mountedEntryPage;
  if (!slot || !page) return;
  if (!mountedEntryViewSelector) {
    mountedEntryViewSelector = mountEntryUIViewSelector(
      slot,
      page.entityKey,
      () => (state.currentLanguageId.toUpperCase() === 'EL' ? 'EL' : 'EN'),
      () => ({
        key: page.getSelectedUIView(),
        mode: page.getEntryMode(),
        busy: page.isUIViewBusy(),
      }),
      (key) => page.selectUIView(key),
    );
  } else if (mountedEntryViewSelector.element.parentElement !== slot) {
    slot.append(mountedEntryViewSelector.element);
  }
  mountedEntryViewSelector.refresh();
}

let mountedAdministrationPage: {
  readonly recovery: UiPageRecoveryContent;
  openRecoveryStorage?(id: string | null, readOnly: boolean): void;
  destroy(): void;
  refreshLanguage(): void;
  hasUnsavedChanges?(): boolean;
  captureDiscardApproval?(): UiDiscardApproval;
} | null = null;
let mountedAdministrationPath: string | null = null;
let mountedAdministrationLanguage: string | null = null;
let presentedPagePath = window.location.pathname;
/** A direct or clicked /bo/... link is an explicit protected navigation request. */
let pendingProtectedPage: string | null =
  isUiEntityPageRoute(resolveUiPageRoute(window.location.pathname, state.company)) ||
  resolveUiPageRoute(window.location.pathname, state.company)?.kind === 'administration'
    ? window.location.pathname + window.location.search + window.location.hash
    : null;
let protectedSignInInFlight = false;
let protectedNavigationRevision = 0;
// A direct /bo/... HTTP request redirects here through the trusted UI host.
// Never accept an external destination or an unregistered entity route.
const protectedRedirectQuery = new URLSearchParams(window.location.search);
const protectedRedirectTarget =
  protectedRedirectQuery.get('auth') === 'signin' ? protectedRedirectQuery.get('next') : null;
if (protectedRedirectTarget) {
  try {
    const target = new URL(protectedRedirectTarget, window.location.origin);
    if (
      target.origin === window.location.origin &&
      (isUiEntityPageRoute(resolveUiPageRoute(target.pathname, state.company)) ||
        resolveUiPageRoute(target.pathname, state.company)?.kind === 'administration')
    ) {
      pendingProtectedPage = target.pathname + target.search + target.hash;
    }
  } catch {
    // Reject invalid or external redirect targets.
  }
  protectedRedirectQuery.delete('auth');
  protectedRedirectQuery.delete('next');
  const remaining = protectedRedirectQuery.toString();
  window.history.replaceState(window.history.state, '', '/' + (remaining ? `?${remaining}` : ''));
}
const documentationPopupManager = new DocumentationPopupManager({
  mainWindow: window,
  windowNamePrefix: `ManatOSDocumentation_${state.uiState.tabId}`,
  state,
  attachRequested: (location) => {
    // Attach can be requested while Home (or another page) is active. Keep the
    // location until the asynchronous PageHost has mounted Documentation.
    pendingDocumentationLocation = location;
    if (window.location.pathname !== '/documentation') navigateUiPage('/documentation');
    else if (pageContentHost.hasDocumentation()) {
      pageContentHost.navigateDocumentation(location);
      pendingDocumentationLocation = null;
    } else void refreshPagePresentation();
  },
});
let diagnosticsMenuVisible = state.debugDiagnosticsVisible;

const debuggerHostElement = document.querySelector<HTMLElement>('[data-manatos-debugger-host]');
const debuggerHost = debuggerHostElement
  ? mountDebugger(debuggerHostElement, {
      state,
      expressionCapabilityDelegate: browserServices.expressionCapabilityDelegate,
      visibilityChanged: () => renderPrimaryNavigationState(),
      allowed: debuggerAllowed,
    })
  : null;

function developerMenu() {
  return debuggerAllowed() ? state.debugMenu : [];
}

const unsubscribeDiagnosticsMenu = state.diagnostics.subscribe(() => {
  const visible = state.debugDiagnosticsVisible;
  if (visible === diagnosticsMenuVisible) return;
  diagnosticsMenuVisible = visible;
  renderPrimaryNavigationState();
});

function applyTheme(theme: UiTheme): void {
  document.documentElement.dataset.uiTheme = theme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', theme === 'lighter' ? '#557da9' : '#071a3d');
}

function openPreferences(): void {
  const preferences = document.querySelector<HTMLElement>('[data-preferences]');

  if (!preferences) return;

  const theme = state.preferences.theme;

  preferences.querySelectorAll<HTMLInputElement>('[data-ui-theme-option]').forEach((option) => {
    option.checked = option.value === theme;
  });

  const preview = preferences.querySelector<HTMLElement>('[data-ui-theme-preview]');

  if (preview) {
    preview.dataset.previewTheme = theme;
  }

  preferences.hidden = false;
}

function closePreferences(): void {
  const preferences = document.querySelector<HTMLElement>('[data-preferences]');

  if (preferences) {
    preferences.hidden = true;
  }
}

function currentDocumentationLocation(): DocumentationLocation {
  const current = pageContentHost.getDocumentationLocation();
  if (current?.path) return current;

  const url = new URL(window.location.href);
  return {
    path: url.searchParams.get('doc') ?? '',
    anchor: url.hash.slice(1),
  };
}

function reportDiagnostic(event: Record<string, unknown>): void {
  console.error('[ManatOS EJS1]', event);

  void fetch('/debug/ui-runtime/diagnostic', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event }),
    keepalive: true,
  }).catch(() => {
    // Diagnostics must never create another application failure.
  });
}

function currentPlatform() {
  return state.currentPlatformId === null
    ? null
    : resolveUiPlatformIdentity(
        state.currentPlatformId,
        state.currentLanguageId.toUpperCase() as 'EN' | 'EL',
      );
}

function replaceElement(selector: string, html: string): void {
  const current = document.querySelector<HTMLElement>(selector);

  if (!current) return;

  current.outerHTML = html;
}

/** NG1 LanguageSelection starts left-aligned and clamps only on overflow. */
function positionNavigationLanguageMenu(menu: HTMLElement): void {
  if (menu.hidden) return;
  menu.style.left = '0';
  menu.style.right = 'auto';
  const rect = menu.getBoundingClientRect();
  const margin = 8;
  const viewportWidth = document.documentElement.clientWidth;
  if (viewportWidth <= 0) return;
  const left = Math.min(
    Math.max(rect.left, margin),
    Math.max(margin, viewportWidth - rect.width - margin),
  );
  menu.style.left = `${Math.round(left - rect.left)}px`;
}

/** A semantic child identity, stable across language and permission changes. */
function navigationElementKey(element: Element): string | null {
  const control = element as HTMLElement;
  const { dataset } = control;
  for (const key of [
    'navigationId',
    'primaryNavigationId',
    'language',
    'developerAction',
    'platformId',
    'shellMenu',
    'fontScaleDelta',
  ] as const) {
    if (dataset[key] !== undefined) return `${key}:${dataset[key]}`;
  }
  for (const attribute of [
    'data-documentation-open',
    'data-platform-toggle',
    'data-platform-none',
    'data-font-scale-reset',
    'data-primary-navigation-toggle',
    'data-primary-navigation-menu',
    'data-platform-menu',
    'data-shell-menu-toggle',
    'data-shell-menu-popup',
  ]) {
    if (element.hasAttribute(attribute)) return attribute;
  }
  // The tool-group wrapper has no metadata identifier; class membership is
  // stable even when individual tools appear/disappear due to permissions.
  for (const name of [
    'primary-navigation-items',
    'primary-navigation-tools',
    'primary-navigation-documentation',
    'primary-navigation-developer-toggle',
    'primary-navigation-font-scale',
    'language-selection',
    'workspace-navigation-bottom',
    'workspace-navigation-children',
  ]) {
    if (element.classList.contains(name)) return `class:${name}`;
  }
  return null;
}

/**
 * Update live EJS navigation DOM instead of reconstructing every component.
 * NG1 retains component instances when signals change; this reconciler
 * preserves their equivalent EJS nodes, focus, native menu state and listeners.
 * Only renderer-owned attributes and children are synchronized.
 */
function reconcileNavigationNode(current: Node, template: Node, deferLabels = false): void {
  if (current.nodeType === Node.TEXT_NODE && template.nodeType === Node.TEXT_NODE) {
    if (!deferLabels && current.textContent !== template.textContent)
      current.textContent = template.textContent;
    return;
  }
  if (!(current instanceof Element) || !(template instanceof Element)) return;
  const preserveHidden = current.matches(navigationMenuSelector);
  const preserveExpanded =
    current.matches(
      '[data-shell-menu-toggle], [data-primary-navigation-toggle], [data-platform-toggle]',
    ) &&
    !current.hasAttribute('disabled') &&
    !template.hasAttribute('disabled');
  const preserveOpen = current.matches('details.workspace-navigation-group');
  const closed =
    (preserveHidden && current.hasAttribute('hidden')) ||
    (current.matches('.workspace-navigation-children') &&
      current.parentElement?.matches('details:not([open])')) ||
    (current.matches('.primary-navigation-submenu-menu') &&
      !current.parentElement?.matches(':hover, :focus-within')) ||
    (current.matches('.workspace-navigation') &&
      (state.workspaceNavigationCollapsed ||
        !(accountSession.authenticated || sessionInterrupted) ||
        Boolean(systemOutage)));
  if (closed) deferredNavigationTemplates.set(current, template);
  else deferredNavigationTemplates.delete(current);
  deferLabels ||= Boolean(closed);
  // Only localization is deferred. Structural changes, revoked items, actions and
  // all other attributes still reconcile immediately, including in closed menus.
  const preservedAttribute = (name: string): boolean =>
    (preserveHidden && name === 'hidden') ||
    (preserveExpanded && name === 'aria-expanded') ||
    (preserveOpen && name === 'open') ||
    (deferLabels && navigationLocalizedAttributes.has(name));
  for (const attribute of Array.from(current.attributes)) {
    if (!preservedAttribute(attribute.name) && !template.hasAttribute(attribute.name))
      current.removeAttribute(attribute.name);
  }
  for (const attribute of Array.from(template.attributes)) {
    if (
      !preservedAttribute(attribute.name) &&
      current.getAttribute(attribute.name) !== attribute.value
    )
      current.setAttribute(attribute.name, attribute.value);
  }

  const oldChildren = Array.from(current.childNodes);
  const used = new Set<Node>();
  let position = 0;
  for (const desired of Array.from(template.childNodes)) {
    const key = desired instanceof Element ? navigationElementKey(desired) : null;
    const matches = (candidate: Node): boolean =>
      candidate.nodeType === desired.nodeType &&
      candidate.nodeName === desired.nodeName &&
      (key !== null
        ? candidate instanceof Element && navigationElementKey(candidate) === key
        : !(candidate instanceof Element && navigationElementKey(candidate)));
    const samePosition = oldChildren[position];
    const match =
      key !== null
        ? oldChildren.find((candidate) => !used.has(candidate) && matches(candidate))
        : samePosition && !used.has(samePosition) && matches(samePosition)
          ? samePosition
          : oldChildren.find((candidate) => !used.has(candidate) && matches(candidate));
    const node = match ?? desired.cloneNode(true);
    if (match) {
      used.add(match);
      reconcileNavigationNode(match, desired, deferLabels);
    }
    if (current.childNodes[position] !== node)
      current.insertBefore(node, current.childNodes[position] ?? null);
    position += 1;
  }
  for (const child of oldChildren) if (!used.has(child)) child.parentNode?.removeChild(child);
}

/** Apply the latest retained presentation at reveal, without another navigation projection. */
function refreshDeferredNavigationMenu(menu: Element | null): void {
  if (!menu) return;
  const template = deferredNavigationTemplates.get(menu);
  if (template) reconcileNavigationNode(menu, template);
}

function replaceNavigationRegion(selector: string, html: string): void {
  const current = document.querySelector<HTMLElement>(selector);
  if (!current) return;
  const template = current.ownerDocument.createElement('template');
  template.innerHTML = html.trim();
  const next = template.content.firstElementChild;
  if (!(next instanceof HTMLElement)) return;
  if (current.outerHTML === next.outerHTML) {
    deferredNavigationTemplates.delete(current);
    for (const menu of current.querySelectorAll(deferredNavigationSelector))
      deferredNavigationTemplates.delete(menu);
    return;
  }
  reconcileNavigationNode(current, next);
  const languageMenu = current.querySelector<HTMLElement>('.primary-navigation-language-menu');
  if (languageMenu) positionNavigationLanguageMenu(languageMenu);
}

function refreshShellControlLabels(): void {
  const labelsText = multilingual(state.currentLanguageId.toLowerCase() === 'el' ? 'EL' : 'EN', []);
  const labels: ReadonlyArray<readonly [selector: string, title: string, description: string]> = [
    [
      '[data-workspace-navigation-collapse]',
      labelsText.resolve('@CM.CollapseNavigation'),
      labelsText.resolve('@CM.CollapseApplicationNavigation'),
    ],
    [
      '[data-workspace-navigation-restore]',
      labelsText.resolve('@CM.ShowNavigation'),
      labelsText.resolve('@CM.ShowApplicationNavigation'),
    ],
  ];
  for (const [selector, title, description] of labels) {
    const control = document.querySelector<HTMLElement>(selector);
    control?.setAttribute('title', title);
    control?.setAttribute('aria-label', description);
  }
}

function applyWorkspaceNavigationState(): void {
  if (busyRuntime.reconnecting) return;
  const available = (accountSession.authenticated || sessionInterrupted) && !systemOutage;
  const visible = available && !state.workspaceNavigationCollapsed;
  const shellBody = document.querySelector<HTMLElement>('[data-shell-body]');
  const navigation = document.querySelector<HTMLElement>('[data-workspace-navigation-region]');
  const collapse = document.querySelector<HTMLButtonElement>(
    '[data-workspace-navigation-collapse]',
  );
  const restore = document.querySelector<HTMLButtonElement>('[data-workspace-navigation-restore]');

  if (!shellBody || !navigation || !restore) return;

  shellBody.classList.toggle('navigation-collapsed', !visible);
  shellBody.classList.toggle('navigation-unavailable', !available);
  navigation.classList.toggle('collapsed', !visible);
  navigation.setAttribute('aria-hidden', String(!visible));

  collapse?.setAttribute('aria-expanded', String(visible));

  restore.hidden = !available || visible;
  restore.setAttribute('aria-expanded', String(visible));
  if (visible) refreshDeferredNavigationMenu(navigation.querySelector('.workspace-navigation'));
}

function renderPlatform(
  navigation = navigationRestricted() ? null : state.platformNavigation,
): void {
  if (busyRuntime.reconnecting) return;
  replaceNavigationRegion(
    '[data-platform-selector]',
    renderPlatformSelector({
      current: currentPlatform(),
      platforms: state.availablePlatforms,
      allowNone: state.allowNonePlatformSelection,
      disabled:
        state.platformSelectionLocked ||
        (!accountSession.authenticated && accountSession.status !== 'anonymous'),
      navigation,
    }),
  );
}

/** Update active state without replacing DOM or resetting expanded groups. */
function updateActiveWorkspaceNavigation(items = state.workspaceNavigation): void {
  const activeId = activeWorkspaceNavigationItemId(items, window.location.pathname);
  document
    .querySelectorAll<HTMLElement>('.workspace-navigation-item[data-navigation-id]')
    .forEach((element) => {
      const active = element.dataset['navigationId'] === activeId;
      element.classList.toggle('is-active', active);
      if (active) element.setAttribute('aria-current', 'page');
      else element.removeAttribute('aria-current');
    });
}

function renderNavigation(): void {
  if (busyRuntime.reconnecting) return;
  const navigation = navigationRestricted() ? null : state.navigation;
  replaceNavigationRegion(
    '.primary-navigation',
    renderPrimaryNavigation({
      items: navigation?.primary ?? [],
      languages: state.languages,
      developerItems: developerMenu(),
      currentLanguage: state.currentLanguage,
      fontScalePercent: state.preferences.fontScalePercent,
      debuggerAllowed: debuggerAllowed(),
    }),
  );

  replaceNavigationRegion(
    '.workspace-navigation',
    renderWorkspaceNavigation({
      items: navigation?.workspace ?? [],
      pathname: window.location.pathname,
      language: state.currentLanguageId.toUpperCase() === 'EL' ? 'EL' : 'EN',
    }),
  );

  renderPlatform(navigation?.platform ?? null);
  updateActiveWorkspaceNavigation(navigation?.workspace ?? []);
  applyWorkspaceNavigationState();
}

function renderPrimaryNavigationState(): void {
  if (busyRuntime.reconnecting) return;
  replaceNavigationRegion(
    '.primary-navigation',
    renderPrimaryNavigation({
      items: navigationRestricted() ? [] : state.primaryNavigation,
      languages: state.languages,
      developerItems: developerMenu(),
      currentLanguage: state.currentLanguage,
      fontScalePercent: state.preferences.fontScalePercent,
      debuggerAllowed: debuggerAllowed(),
    }),
  );
}

// NG1 PageHost reacts to language and page context. EJS1 starts with SSR,
// but after hydration the same shared static-content translator must be used
// when its presentation context changes. A generation guard prevents an older
// translation response from undoing a newer language selection.
const pageContentSource = new BrowserUiPageContentSource();
let pagePresentationRevision = 0;
let lastFooterMarkup: string | null = null;
async function refreshPagePresentation(
  requirePage = false,
  initialSaveNotice?: string,
  committedNavigation = false,
): Promise<void> {
  if (
    sessionProtected ||
    (workspaceRecovery?.blocked && !requirePage) ||
    (systemOutage && !requirePage) ||
    (!accountSession.authenticated && accountSession.status !== 'anonymous')
  ) {
    if (requirePage) throw new Error('EJS1 recovery page presentation is unavailable.');
    return;
  }
  const revision = ++pagePresentationRevision;
  const requestedPath = window.location.pathname;
  const language = state.currentLanguageId.toLowerCase() === 'el' ? 'EL' : 'EN';
  const requestedRoute = resolveUiPageRoute(
    requestedPath,
    state.company,
    language,
    state.nativeRoot.isReady ? state.nativeRoot : undefined,
  );
  // Neither SSR nor browser hydration may mount a protected List before verification.
  const route =
    ((isUiEntityPageRoute(requestedRoute) || requestedRoute?.kind === 'administration') &&
      !accountSession.authenticated) ||
    (state.accountOnly &&
      isUiProtectedPageRoute(requestedRoute) &&
      requestedRoute?.path !== '/account')
      ? resolveUiPageRoute('/', state.company, language)
      : requestedRoute?.kind === 'account' && accountSession.identity
        ? resolveUiAccountEntryRoute(
            requestedRoute,
            accountSession.identity.id,
            state.company,
            language,
            state.nativeRoot.isReady ? state.nativeRoot : undefined,
          )
        : requestedRoute;
  const page = route?.page ?? UI_NOT_FOUND_PAGE;
  const presentation = route?.presentation ?? UI_NOT_FOUND_PAGE_PRESENTATION;
  let displayedPage = page;
  let displayedPresentation = presentation;
  const context = route
    ? createUiPageContext(route, state.company, language)
    : { company: state.company, requestPath: window.location.pathname };
  const pageContext = {
    ...context,
    auth: { anonymous: accountSession.status === 'anonymous' && (!systemOutage || requirePage) },
    $language: language,
  };
  // A committed departure cannot retain an editable Entry across asynchronous
  // template work, including preparation of the existing error page.
  const retireDepartingEntry = (): void => {
    if (
      committedNavigation &&
      revision === pagePresentationRevision &&
      requestedPath === window.location.pathname &&
      requestedPath !== presentedPagePath &&
      mountedEntryPage
    ) {
      retireMountedEntryPage();
      renderSystemOutage();
    }
  };
  const immediateRenderer =
    route?.path === '/configuration'
      ? renderConfigurationPageHost
      : route?.path === '/system-settings'
        ? renderStoragePageHost
        : isUiListPageRoute(route)
          ? renderListPageHost
          : isUiEntryPageRoute(route)
            ? renderEntryPageHost
            : null;
  if (!immediateRenderer) retireDepartingEntry();
  let html: string;
  try {
    html = immediateRenderer
      ? immediateRenderer()
      : await renderUiPage(pageContentSource, page, pageContext);
  } catch (error) {
    if (revision !== pagePresentationRevision || requestedPath !== window.location.pathname) {
      if (requirePage) throw new Error('EJS1 recovery page presentation was superseded.');
      return;
    }
    reportDiagnostic({ kind: 'page-translation-failed', error: String(error) });
    // Recovery must not silently replace failed required Page content with an error page.
    if (requirePage) throw error;
    // NG1's PageHost renders the shared error page rather than leaving an
    // unrelated previously selected page on screen after a failed navigation.
    displayedPage = UI_ERROR_PAGE;
    displayedPresentation = UI_ERROR_PAGE_PRESENTATION;
    retireDepartingEntry();
    try {
      html = await renderUiPage(pageContentSource, UI_ERROR_PAGE, {
        ...pageContext,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    } catch {
      html = 'ManatOS could not prepare this page.';
    }
  }
  if (requirePage) await pageContentHost.waitUntilStyled(displayedPage);
  if (
    revision !== pagePresentationRevision ||
    requestedPath !== window.location.pathname ||
    (requirePage && language !== (state.currentLanguageId.toLowerCase() === 'el' ? 'EL' : 'EN'))
  ) {
    if (requirePage) throw new Error('EJS1 recovery page presentation was superseded.');
    return;
  }

  // Navigating away resets the transient details model; translating or
  // refreshing the same route keeps it, as in NG1's mounted Page.
  const samePage = presentedPagePath === window.location.pathname;
  const documentationLocation =
    pendingDocumentationLocation ?? (samePage ? pageContentHost.getDocumentationLocation() : null);
  const isDocumentation =
    displayedPage.folder === UI_DOCUMENTATION_PAGE.folder &&
    displayedPage.name === UI_DOCUMENTATION_PAGE.name;

  // Keep the loaded Entry caption and Edit breadcrumb across a same-route
  // presentation refresh. The physical Entry remains the only record owner.
  let entryPageTitle: string | null = null;
  if (route && displayedPage === page && isUiEntryPageRoute(route) && route.path !== '/account') {
    const editLabel =
      route.recordId === 'new'
        ? route.title
        : `${resolveMetadataText('@UIS.UiEdit', language)} ${route.title}`;
    const loaded = mountedNativeEntryPage;
    const caption =
      route.recordId !== 'new' &&
      mountedEntryPage?.entityKey === route.entityKey &&
      mountedEntryPage.recordId === route.recordId &&
      loaded?.isActive &&
      !loaded.level.state.entry.loading
        ? uiEntryCaption(route.entityKey, loaded.level.data.original, language)
        : '';
    entryPageTitle = caption || editLabel;
    displayedPresentation = {
      ...displayedPresentation,
      title: { ...displayedPresentation.title, title: entryPageTitle },
      breadcrumb: [...displayedPresentation.breadcrumb, { label: editLabel, href: null }],
    };
  }

  pageHost.updatePresentation(
    {
      language,
      presentation: displayedPresentation,
      ...(isUiListPageRoute(route) || isUiEntryPageRoute(route)
        ? {
            titleActions: isUiEntryPageRoute(route)
              ? route.path === '/account'
                ? renderSurfaceTitleDebuggerTools(uiApplicationFlowDebuggerPath(state))
                : entryPageTitleActions()
              : renderSurfaceTitleDebuggerTools(uiApplicationFlowDebuggerPath(state)),
          }
        : isDocumentation
          ? {
              titleActions: renderSurfaceAction({
                label: multilingual(language, []).resolve('@CM.OpenNewDocumentationPopup'),
                icon: 'bi-box-arrow-up-right',
                action: 'open-documentation-popup',
              }),
            }
          : {}),
    },
    samePage,
  );
  const nextEntry = displayedPage === page && isUiEntryPageRoute(route) ? route : null;
  const listRouteKey = displayedPage === page && isUiListPageRoute(route) ? route.entityKey : null;
  const keepParentList = Boolean(
    mountedListPage?.nativeSurface?.isActive &&
    nextEntry &&
    nextEntry.path !== '/account' &&
    mountedListPage.entityKey === nextEntry.entityKey,
  );
  const nextEntityKey =
    listRouteKey ?? (keepParentList ? (mountedListPage?.entityKey ?? null) : null);
  // Teardown is child-first; a surviving List still owns ctx.ui.level.
  if (
    mountedEntryPage &&
    (!mountedNativeEntryPage?.isActive ||
      mountedEntryPage.entityKey !== nextEntry?.entityKey ||
      mountedEntryPage.recordId !== nextEntry?.recordId ||
      (presentedPagePath === '/account') !== (nextEntry?.path === '/account'))
  ) {
    retireMountedEntryPage();
  }
  if (
    mountedListPage &&
    (!mountedListPage.nativeSurface?.isActive || mountedListPage.entityKey !== nextEntityKey)
  ) {
    const previousList = mountedListPage;
    const previousParking = retainedListParking;
    mountedListPage = null;
    retainedListElement = null;
    retainedListParking = null;
    if (previousList.nativeSurface?.isActive)
      authSurfaceHost.closeDescendants(previousList.nativeSurface.levelPath);
    previousList.destroy();
    previousParking?.remove();
  }
  if (keepParentList && nextEntry && !retainedListElement) parkListPage();
  const nextAdmin = displayedPage === page && route?.kind === 'administration' ? route.path : null;
  if (mountedAdministrationPage && (mountedAdministrationPath !== nextAdmin || !samePage)) {
    mountedAdministrationPage.destroy();
    mountedAdministrationPage = null;
    mountedAdministrationPath = null;
    mountedAdministrationLanguage = null;
  }
  pageContentHost.present(displayedPage, html, documentationLocation);
  if (nextAdmin && !mountedAdministrationPage) {
    const isAdmin = uiApplicationUserRole(state) === 'Admin';
    mountedAdministrationPage =
      nextAdmin === '/configuration'
        ? mountConfigurationPageHost(
            document,
            () => (state.currentLanguageId.toUpperCase() === 'EL' ? 'EL' : 'EN'),
            !isAdmin,
          )
        : mountStoragePageHost(
            document,
            () => (state.currentLanguageId.toUpperCase() === 'EL' ? 'EL' : 'EN'),
            !isAdmin,
            authSurfaceHost,
          );
    mountedAdministrationPath = nextAdmin;
    mountedAdministrationLanguage = language;
  }
  if (mountedAdministrationPage && mountedAdministrationLanguage !== language) {
    mountedAdministrationPage.refreshLanguage();
    mountedAdministrationLanguage = language;
  }

  if (listRouteKey && mountedListPage) restoreListPage();
  if (nextEntry && !mountedEntryPage) {
    const permissions = state.entityCapabilitiesFor(nextEntry.entityKey);
    // Existing Entry requests edit; Shared.UI resolves authorization after record GET.
    const mode = uiEntryOpeningPurpose(
      nextEntry.recordId,
      nextEntry.path === '/account' ? 'view' : undefined,
    );
    // A retained List is the actual physical parent. Never resolve it by
    // path alone or install an Entry on a different root/session generation.
    const parent = keepParentList ? (mountedListPage?.nativeSurface ?? undefined) : undefined;
    if (
      keepParentList &&
      (!parent?.isActive || state.context.getNode(parent.levelPath) !== parent.level)
    )
      throw new Error('Native Entry Page lost its retained physical List parent');

    const candidate = new Ctx2UiEntryPageRuntime(state.nativeRoot, nextEntry.entityKey, undefined, {
      ...(parent ? { parent } : {}),
      host: 'page',
      invocation: {
        purpose: mode,
        recordId: nextEntry.recordId,
        ...(nextEntry.path === '/account'
          ? {
              presentation: {
                view: 'quickView',
                fieldToolsVisible: false,
                entryLinkTarget: 'page',
              },
            }
          : {}),
      },
      ...(nextEntry.path === '/account' ? { accountRecord: true } : {}),
      ...(initialSaveNotice ? { initialSaveNotice } : {}),
      resourcePort: createUiBrowserSurfaceResourcePort(fetch, () => state.currentPlatformId),
      permissions,
      enableCreate: nextEntry.path !== '/account' && permissions.create === true,
      enableUpdate: mode !== 'view',
      enableUIViewTransitions: nextEntry.path !== '/account',
    });
    // Keep the pending mount private. If the Host or an opening callback
    // throws, only this exact candidate may be retired.

    let openedHost: MountedEntryPageHost | null = null;
    try {
      openedHost = mountCtx2EntryPageHost(
        document,
        state.nativeRoot,
        candidate,
        nextEntry.entityKey,
        nextEntry.recordId,
        language,
        {
          host: 'page',
          mode,
          showEntryActions: nextEntry.path !== '/account',
          parentLevelPath: keepParentList ? 'ctx.ui.level' : null,
          permissions,
          canReadEntity: (entityKey) => state.entityCapabilitiesFor(entityKey).read === true,
          canCreateEntity: (entityKey) => state.entityCapabilitiesFor(entityKey).create === true,
          inspectorAllowed: () => debuggerAllowed(),
          debuggerForeground: () => popupDebuggerForeground,
          debuggerRequested: (path) => revealPopupDebuggerPath(path, true),
          debuggerDockWidth: () => {
            const dock = document.querySelector<HTMLElement>(
              '[data-manatos-debugger-host] .developer-tools-dock',
            );
            return dock && state.debuggerVisible ? dock.getBoundingClientRect().width : null;
          },
          languages: () => state.languages,
          selectLanguage: (selected) => state.selectLanguage(selected),
          initialFontScalePercent: () => state.preferences.fontScalePercent,
          inspectCtx: (path) => {
            revealPopupDebuggerPath(path, false, false);
          },
          openReferenceList: (relatedEntity, parentLevelPath, select, invocation) => {
            authSurfaceHost.openListSelector(relatedEntity, parentLevelPath, select, invocation);
          },
          openReferenceViewer: (relatedEntity, parentLevelPath, recordId, source) => {
            authSurfaceHost.openEntryViewer(relatedEntity, parentLevelPath, recordId, source);
          },
          openValueObjectViewer: (objectKey, record, collectionKey) => {
            authSurfaceHost.open('semantic.readonlyObject', {
              params: { objectKey, record, collectionKey },
              allowXClosure: true,
              allowBackdropClosure: true,
            });
          },
          openReferenceCreator: (relatedEntity, parentLevelPath, accept, invocation) => {
            authSurfaceHost.openEntryCreator(relatedEntity, parentLevelPath, accept, invocation);
          },
          actionSurfaces: authSurfaceHost,
          openChangeReport: (report) => {
            authSurfaceHost.open('semantic.changeReport', {
              params: { report },
              allowXClosure: true,
              allowBackdropClosure: true,
            });
          },
          onCreated: (record, close, notice) => {
            if (candidate.isActive) openSavedEntryPage(nextEntry.entityKey, record, notice, close);
          },
          onCancel: (reason) => {
            if (candidate.isActive)
              navigateUiPage(
                nextEntry.path === '/account'
                  ? '/'
                  : `/bo/${encodeURIComponent(nextEntry.entityKey)}`,
                true,
                false,
                reason === 'saved',
              );
          },
          onCaptionChanged: (caption) => {
            if (
              !candidate.isActive ||
              (mountedNativeEntryPage && mountedNativeEntryPage !== candidate) ||
              window.location.pathname !== nextEntry.path
            )
              return;
            if (nextEntry.path === '/account') {
              const accountName = accountSession.identity?.name.trim() ?? '';
              const title = accountName ? `${nextEntry.title} - [${accountName}]` : nextEntry.title;
              document.title = `${title} · ManatOS EJS1`;
              pageHost.updatePresentation(
                {
                  language,
                  presentation: {
                    ...displayedPresentation,
                    title: { ...displayedPresentation.title, title },
                  },
                  titleActions: renderSurfaceTitleDebuggerTools(
                    uiApplicationFlowDebuggerPath(state),
                  ),
                },
                true,
              );
              return;
            }
            entryPageTitle = nextEntry.recordId === 'new' ? nextEntry.title : caption;
            document.title = `${entryPageTitle} · ManatOS EJS1`;
            const editLabel =
              nextEntry.recordId === 'new'
                ? nextEntry.title
                : resolveMetadataText('@UIS.UiEdit', language) + ' ' + nextEntry.title;
            pageHost.updatePresentation(
              {
                language,
                presentation: {
                  ...displayedPresentation,
                  title: {
                    ...displayedPresentation.title,
                    title: nextEntry.recordId === 'new' ? nextEntry.title : caption,
                  },
                  breadcrumb: [...presentation.breadcrumb, { label: editLabel, href: null }],
                },
                titleActions: nextEntry.path === '/account' ? '' : entryPageTitleActions(),
              },
              true,
            );
            if (nextEntry.path !== '/account') syncEntryPageTitleSelector();
          },
        },
      );
      if (
        !candidate.isActive ||
        state.context.getNode(candidate.levelPath) !== candidate.surface.level ||
        mountedEntryPage ||
        mountedNativeEntryPage
      )
        throw new Error('Native Entry Page retired or replaced during Host mounting');

      mountedEntryPage = openedHost;
      mountedNativeEntryPage = candidate;
    } catch (error) {
      try {
        openedHost?.destroy();
      } catch {
        /* preserve opening error */
      }
      try {
        candidate.dispose();
      } catch {
        /* preserve opening error */
      }
      throw error;
    }
  }
  if (nextEntry && mountedEntryPage) {
    mountedEntryPage.updateLanguage(language);
    if (nextEntry.path !== '/account') syncEntryPageTitleSelector();
  }
  if (nextEntityKey && !mountedListPage) {
    const candidate = mountCtx2ListPageHost(document, state.nativeRoot, nextEntityKey, language, {
      openFilterSelector: (...args) => authSurfaceHost.openListSelector(...args),
      canCreate: () =>
        state.entityCapabilitiesFor(nextEntityKey).create === true && accountSession.authenticated,
      onCreateRequested: () => {
        if (
          window.location.pathname !== `/bo/${encodeURIComponent(nextEntityKey)}` ||
          state.entityCapabilitiesFor(nextEntityKey).create !== true ||
          !accountSession.authenticated
        )
          return;
        navigateUiPage(`/bo/${encodeURIComponent(nextEntityKey)}/new`);
      },
    });
    if (!candidate.nativeSurface?.isActive || mountedListPage) {
      candidate.destroy();
      return;
    }
    mountedListPage = candidate;
  }
  // A parked List remains owned but is localized only when displayed again.
  if (mountedListPage?.nativeSurface?.isActive && listRouteKey)
    mountedListPage.updateLanguage(language);
  if (pendingDocumentationLocation && pageContentHost.hasDocumentation()) {
    pendingDocumentationLocation = null;
  }
  presentedPagePath = window.location.pathname;
  ordinaryRecoveryAvailable = true;
  const pageTitle =
    displayedPage === UI_ERROR_PAGE
      ? 'Page unavailable'
      : route?.path === '/account' && accountSession.identity
        ? `${route.title} - [${accountSession.identity.name.trim()}]`
        : (entryPageTitle ?? (route ? uiPageTitle(route) : presentation.title.title));
  document.title = `${pageTitle} · ManatOS EJS1`;
  // The recovery caller owns the still-visible outage surface.
  if (!requirePage) renderSystemOutage();
  const footerMarkup = renderFooter({
    language,
    companyShortName: state.company.shortName,
    companyName: state.company.name,
    versionLabel: state.versionLabel,
  });
  // The Footer is a persistent shell component. Navigation and static-page
  // translations must not replace it unless its actual presentation changes.
  if (footerMarkup !== lastFooterMarkup) {
    replaceElement('.corporate-footer', footerMarkup);
    lastFooterMarkup = footerMarkup;
  }
}

function findNavigationItem(
  items: readonly UiNavigationItem[],
  id: string,
): UiNavigationItem | null {
  for (const item of items) {
    if (item.id === id) return item;

    const child = findNavigationItem(item.children, id);
    if (child) return child;
  }

  return null;
}

function resolveNavigationItem(id: string): UiNavigationItem | null {
  return (
    findNavigationItem(state.primaryNavigation, id) ??
    findNavigationItem(state.workspaceNavigation, id) ??
    (state.platformNavigation?.id === id ? state.platformNavigation : null)
  );
}

const dirtyClose = new UiDirtyCloseCoordinator();
function navigateHostRoute(url: string): void {
  dirtyClose.requestHostNavigation(
    url,
    window.location,
    entryHasUnsavedChanges,
    authSurfaceHost,
    dirtyEntryPresentation,
  );
}
let uiHistoryIndex = initializeUiHistory();
let restoringHistoryMove: {
  index: number;
  revision: number;
  offset: number;
  resume: (offset: number) => void;
} | null = null;
let acceptingHistoryMove: {
  index: number;
  destination: string;
  offset: number;
  revision: number;
  sessionGeneration: number;
  authGeneration: number;
  discardApproval: UiDiscardApproval | undefined;
  resume?: () => void;
} | null = null;

function initializeUiHistory(): number {
  const current = window.history.state;
  const index = typeof current?.__manatosUiIndex === 'number' ? current.__manatosUiIndex : 0;
  window.history.replaceState({ ...(current ?? {}), __manatosUiIndex: index }, '');
  return index;
}
function commitUiHistory(url: string, replace: boolean): void {
  if (!replace) uiHistoryIndex++;
  const value = { ...(window.history.state ?? {}), __manatosUiIndex: uiHistoryIndex };
  if (replace) window.history.replaceState(value, '', url);
  else window.history.pushState(value, '', url);
}
function openSavedEntryPage(
  entityKey: string,
  record: Readonly<Record<string, unknown>>,
  notice?: string,
  close = false,
): void {
  const page = mountedNativeEntryPage;
  const route = resolveUiPageRoute(window.location.pathname, state.company);
  if (
    !accountSession.authenticated ||
    !page?.isActive ||
    !isUiEntryPageRoute(route) ||
    route.recordId !== 'new' ||
    route.entityKey !== entityKey ||
    uiInvocationEntityKey(page.level.control.invocation.entityName) !== entityKey ||
    typeof record.id !== 'string' ||
    entryRestoredCreate(page.level, true)?.record.id !== record.id
  )
    return;
  const listPath = `/bo/${encodeURIComponent(entityKey)}`;
  // The committed Create has already authorized this record. Close directly to
  // its List; never mount an intermediate Entry that could obstruct the exit.
  const path = close && !notice ? listPath : `${listPath}/${encodeURIComponent(record.id)}`;
  navigateUiPage(path, true, false, true, notice);
}
function dirtyEntryPresentation() {
  const language = state.currentLanguageId.toUpperCase() === 'EL' ? 'EL' : 'EN';
  const page = mountedNativeEntryPage;
  const route = resolveUiPageRoute(presentedPagePath, state.company);
  const presentation = entryPageDirtyClosePresentation(
    state.nativeRoot,
    language,
    page,
    (record, notice) => {
      if (
        page === mountedNativeEntryPage &&
        isUiEntryPageRoute(route) &&
        route.recordId === 'new' &&
        window.location.pathname === route.path
      )
        openSavedEntryPage(route.entityKey, record, notice);
    },
  ) ?? { ownerLabel: resolveMetadataText('@UIS.UiConfiguration', language) };
  return {
    ...presentation,
    captureDiscardApproval: () => {
      const entryApproval = captureEntryDiscardApproval(state.context);
      const configuration = mountedAdministrationPage;
      const configurationApproval = configuration?.hasUnsavedChanges?.()
        ? configuration.captureDiscardApproval?.()
        : undefined;
      return () =>
        entryApproval() &&
        (configurationApproval
          ? configuration === mountedAdministrationPage && configurationApproval()
          : mountedAdministrationPage?.hasUnsavedChanges?.() !== true);
    },
  };
}
function entryHasUnsavedChanges(): boolean {
  return (
    dirtyEntryInUiChain(state.context) !== null ||
    mountedAdministrationPage?.hasUnsavedChanges?.() === true
  );
}
window.addEventListener('beforeunload', (event) => {
  dirtyClose.protectUnload(event, entryHasUnsavedChanges);
});

/** Keep the one application CTX and open popups alive for internal page navigation. */
function navigateUiPage(
  url: string,
  replace = false,
  approved: boolean | UiDiscardApproval = false,
  sessionChecked = false,
  initialSaveNotice?: string,
  historyMove?: {
    index: number | null;
    offset: number;
    sourceIndex: number;
    sessionGeneration: number;
  },
): void {
  if (systemOutage || workspaceRecovery?.blocked || (sessionProtected && !sessionInterrupted))
    return;
  const traversal = restoringHistoryMove ?? acceptingHistoryMove;
  if (traversal) {
    const generation = state.nativeRoot.sessionGeneration;
    const authGeneration = accountSession.verificationGeneration;
    traversal.resume = () => {
      if (
        generation === state.nativeRoot.sessionGeneration &&
        (!sessionChecked || authGeneration === accountSession.verificationGeneration)
      )
        navigateUiPage(url, replace, approved, sessionChecked, initialSaveNotice, historyMove);
    };
    return;
  }
  if (
    historyMove &&
    (historyMove.sourceIndex !== uiHistoryIndex ||
      historyMove.sessionGeneration !== state.nativeRoot.sessionGeneration)
  )
    return;
  const destination = new URL(url, window.location.origin);
  if (
    destination.origin !== window.location.origin ||
    (historyMove === undefined && !resolveUiPageRoute(destination.pathname, state.company))
  ) {
    navigateHostRoute(destination.href);
    return;
  }
  const exitApproved = typeof approved === 'function' ? approved() : approved;
  if (
    exitApproved &&
    destination.pathname !== window.location.pathname &&
    entrySaveBlocksClose(dirtyEntryInUiChain(state.context)?.state.entry)
  )
    return;
  if (
    !exitApproved &&
    destination.pathname !== window.location.pathname &&
    !(historyMove !== undefined && accountSession.status === 'interrupted') &&
    entryHasUnsavedChanges()
  ) {
    dirtyClose.requestExit(
      entryHasUnsavedChanges,
      (_discarded, approval, committed) =>
        navigateUiPage(
          url,
          replace,
          approval ?? false,
          committed === true,
          initialSaveNotice,
          historyMove,
        ),
      authSurfaceHost,
      dirtyEntryPresentation(),
    );
    return;
  }
  const target = destination;
  const targetRoute = resolveUiPageRoute(target.pathname, state.company);
  const protectedRoute = isUiProtectedPageRoute(targetRoute);
  if (
    !sessionChecked &&
    protectedRoute &&
    target.pathname === window.location.pathname &&
    accountSession.status === 'interrupted' &&
    historyMove === undefined
  ) {
    tryEnsureReSignInPopup();
    return;
  }
  if (
    !sessionChecked &&
    (protectedRoute || (historyMove !== undefined && accountSession.status === 'interrupted')) &&
    (target.pathname !== window.location.pathname ||
      (historyMove !== undefined && hasRetiredEntryPresentation())) &&
    (accountSession.authenticated || accountSession.status === 'interrupted')
  ) {
    const from = window.location.pathname;
    const revision = ++protectedNavigationRevision;
    const sessionGeneration = state.nativeRoot.sessionGeneration;
    const authGeneration = accountSession.verificationGeneration;
    const ownsNavigation = () =>
      revision === protectedNavigationRevision &&
      from === window.location.pathname &&
      state.nativeRoot.sessionGeneration === sessionGeneration;
    void (async () => {
      try {
        if (accountSession.authenticated) {
          const owner = accountSession.identity;
          if (!owner) return;
          const verification = await verifyUiProtectedNavigationSession(
            browserAuth,
            owner,
            state.authenticationMethod,
          );
          // Do not process a result from a replaced navigation or authentication lifecycle.
          if (
            !ownsNavigation() ||
            accountSession.verificationGeneration !== authGeneration ||
            !accountSession.authenticated
          )
            return;
          if (verification.status === 'unverified') {
            accountSession.blockForTransportFailure(verification.error);
            return;
          }
          if (verification.status === 'interrupted') accountSession.interrupt();
        }
        if (accountSession.status === 'interrupted' && !(await awaitReSignIn())) return;
        if (!ownsNavigation() || !accountSession.authenticated) return;
        navigateUiPage(url, replace, approved, true, initialSaveNotice, historyMove);
      } catch (error) {
        if (ownsNavigation() && accountSession.verificationGeneration === authGeneration)
          reportDiagnostic({ kind: 'protected-navigation-verification', message: String(error) });
      }
    })();
    return;
  }
  if (
    historyMove !== undefined &&
    accountSession.status !== 'authenticated' &&
    accountSession.status !== 'anonymous'
  )
    return;
  if (protectedRoute && !accountSession.authenticated) {
    pendingProtectedPage = target.pathname + target.search + target.hash;
    if (window.location.pathname !== '/') navigateUiPage('/', true);
    if (accountSession.status === 'anonymous') requestProtectedSignIn();
    return;
  }
  if (historyMove && typeof historyMove.index === 'number' && historyMove.offset) {
    acceptingHistoryMove = {
      index: historyMove.index,
      offset: historyMove.offset,
      destination: target.pathname + target.search + target.hash,
      revision: ++protectedNavigationRevision,
      sessionGeneration: state.nativeRoot.sessionGeneration,
      authGeneration: accountSession.verificationGeneration,
      discardApproval: typeof approved === 'function' ? approved : undefined,
    };
    window.history.go(historyMove.offset);
    return;
  }
  ++protectedNavigationRevision;
  restoringHistoryMove = null;
  acceptingHistoryMove = null;
  commitUiHistory(target.pathname + target.search + target.hash, replace);
  updateActiveWorkspaceNavigation();
  closeTopLevelShellMenus();
  void refreshPagePresentation(false, initialSaveNotice, true);
}

/** A fresh ordinary Sign In defaults to Account, not a restored workspace. */
function navigateAfterSignIn(): void {
  if (
    accountSession.authenticated &&
    !systemOutage &&
    !accountSession.logoutPending &&
    !pendingProtectedPage &&
    !protectedSignInInFlight
  )
    navigateUiPage('/account');
}

/** Open Sign In on demand, and navigate only after the Flow has disposed its popup. */
function requestProtectedSignIn(): void {
  if (
    !pendingProtectedPage ||
    protectedSignInInFlight ||
    systemOutage ||
    accountSession.logoutPending ||
    accountSession.status !== 'anonymous'
  )
    return;
  protectedSignInInFlight = true;
  void authFlows
    .run('auth.signin')
    .then(() => {
      if (workspaceRecovery?.blocked) return;
      if (workspaceRecovery?.blocked) return;
      if (accountSession.authenticated && pendingProtectedPage) {
        const destination = pendingProtectedPage;
        pendingProtectedPage = null;
        navigateUiPage(destination);
      } else pendingProtectedPage = null;
    })
    .catch((error: unknown) => {
      pendingProtectedPage = null;
      reportDiagnostic({ kind: 'protected-navigation-signin', message: String(error) });
    })
    .finally(() => {
      protectedSignInInFlight = false;
    });
}

function settleProtectedPageRequest(): void {
  if (workspaceRecovery?.blocked) return;
  if (protectedSignInInFlight) return;
  if (pendingProtectedPage) {
    if (accountSession.authenticated) {
      const destination = pendingProtectedPage;
      pendingProtectedPage = null;
      navigateUiPage(destination, true);
    } else if (accountSession.status === 'anonymous') {
      if (window.location.pathname !== '/') navigateUiPage('/', true);
      requestProtectedSignIn();
    }
  } else if (
    accountSession.status === 'anonymous' &&
    (isUiEntityPageRoute(resolveUiPageRoute(window.location.pathname, state.company)) ||
      resolveUiPageRoute(window.location.pathname, state.company)?.kind === 'administration')
  ) {
    // Existing authenticated List lost its session: return Home without unsolicited Sign In.
    navigateUiPage('/', true);
  }
}

/**
 * Navigation/session boundary, as in NG1's AppComponent.signOut().
 * A sign-out revokes the visible identity synchronously and returns to Home;
 * the trusted Node host alone performs the cookie mutation.
 */
function signOut(approved = false): void {
  if (workspaceRecovery?.blocked) return;
  if (systemOutage || accountSession.logoutPending) return;
  closeTopLevelShellMenus();
  accountMenuOpen = false;
  if (!approved && entryHasUnsavedChanges()) {
    dirtyClose.requestExit(
      entryHasUnsavedChanges,
      (_discarded, approval) => signOut(approval?.() === true),
      authSurfaceHost,
      dirtyEntryPresentation(),
    );
    return;
  }
  settleReSignIn(false);
  if (window.location.pathname !== '/') navigateUiPage('/', true, true);
  void accountSession.signOut().catch((error: unknown) => {
    reportDiagnostic({ kind: 'signout', message: String(error) });
  });
}

function selectPlatform(platformId: string | null, approved = false): void {
  if (workspaceRecovery?.blocked) return;
  if (state.platformSelectionLocked) return;
  if (systemOutage || (!accountSession.authenticated && accountSession.status !== 'anonymous'))
    return;
  closeTopLevelShellMenus();
  if (platformId === state.currentPlatformId) return;
  if (entrySaveBlocksClose(dirtyEntryInUiChain(state.context)?.state.entry)) return;
  if (!approved && entryHasUnsavedChanges()) {
    dirtyClose.requestExit(
      entryHasUnsavedChanges,
      (_discarded, approval) => selectPlatform(platformId, approval?.() === true),
      authSurfaceHost,
      dirtyEntryPresentation(),
    );
    return;
  }
  state.selectPlatform(platformId);
}

function selectNavigation(item: UiNavigationItem): void {
  if (systemOutage || workspaceRecovery?.blocked || (sessionProtected && !sessionInterrupted))
    return;
  closeTopLevelShellMenus();

  // NG1 treats the metadata logout URL as an application command, not a
  // route. A full-page GET cannot revoke the trusted UI-host session.
  if (item.id === 'logout' || item.url === '/auth/logout') {
    signOut();
    return;
  }

  if (item.action === 'open-preferences') {
    openPreferences();
    return;
  }

  if (item.url) navigateUiPage(item.url);
}

function announceMenuOpening(): void {
  window.dispatchEvent(new Event('manatos:navigation-menu-open'));
}

function closeTopLevelShellMenus(except?: HTMLElement): void {
  document
    .querySelectorAll<HTMLElement>(
      '[data-platform-menu], [data-primary-navigation-menu], [data-shell-menu-popup]',
    )
    .forEach((menu) => {
      if (menu !== except) menu.hidden = true;
    });

  document
    .querySelectorAll<HTMLElement>(
      '[data-platform-toggle], [data-primary-navigation-toggle], [data-shell-menu-toggle]',
    )
    .forEach((toggle) => {
      const controlledMenu =
        toggle
          .closest('[data-platform-selector]')
          ?.querySelector<HTMLElement>('[data-platform-menu]') ??
        toggle
          .closest('[data-primary-navigation-dropdown]')
          ?.querySelector<HTMLElement>('[data-primary-navigation-menu]') ??
        toggle.closest('[data-shell-menu]')?.querySelector<HTMLElement>('[data-shell-menu-popup]');

      if (controlledMenu !== except) {
        toggle.setAttribute('aria-expanded', 'false');
      }
    });
}

const unsubscribeState = state.subscribe((change) => {
  switch (change) {
    case 'platform':
      apiTrafficHistory.synchronizeScope();
      // The native root has already retired the old session's physical Page.
      // Release its presentation before refreshing even the same route.
      retirePageForSessionChange();
      renderPlatform();
      for (const photo of document.querySelectorAll<HTMLImageElement>(
        '[data-ejs1-auth-actions] img.header-account-photo, [data-ejs1-auth-actions] img.header-account-menu-photo',
      )) {
        const source = photo.getAttribute('src');
        if (source) {
          const selected = uiPlatformImageUrl(source);
          if (selected !== source) photo.src = selected;
        }
      }
      void refreshPagePresentation();
      break;

    case 'platformLock':
      renderPlatform();
      break;

    case 'navigation':
      renderNavigation();
      break;

    case 'runtime':
      retirePageForSessionChange();
      refreshAccountSessionIndicators();
      // NG1's debugger eligibility is a computed projection of runtime CTX.
      // Recheck it even when developerMode/grants change without a new session
      // callback. Do not rebuild PageHost or Documentation on this notification.
      enforceDebuggerPermissions();
      break;

    case 'preferences':
      applyTheme(state.preferences.theme);
      applyDocumentFontScale(document, state.preferences.fontScalePercent);
      // Open semantic popups retain their own FontScale.
      renderPrimaryNavigationState();
      break;

    case 'language':
      refreshShellControlLabels();
      renderBootstrapStatus();
      refreshAccountHeaderLanguage();
      refreshVisibleSurfaceLanguage();
      renderAuthNotice(accountSession.notice);
      renderSystemOutage();
      renderNavigation();
      void refreshPagePresentation();
      break;

    case 'uiState':
      applyWorkspaceNavigationState();
      break;
  }
});

renderNavigation();
applyTheme(state.preferences.theme);
applyDocumentFontScale(document, state.preferences.fontScalePercent);
applyWorkspaceNavigationState();
// The server initially emits English; browser preferences may restore Greek.
if (state.currentLanguageId.toLowerCase() === 'el') void refreshPagePresentation();

// The OAuth redirect conveys only a fixed result code, never a provider token.
// Remove it before any subsequent navigation or diagnostics capture the URL.
const callbackQuery = new URLSearchParams(window.location.search);
const oauthResult = callbackQuery.get('externalAuth');
const emailVerified = callbackQuery.get('emailVerified');
const freshSignIn = oauthResult === 'success' || emailVerified === 'success';
const initialSessionRestore = accountSession.restore(freshSignIn);
if (oauthResult) {
  const url = new URL(window.location.href);
  url.searchParams.delete('externalAuth');
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  const descriptions: Readonly<Record<string, readonly [string, string]>> = {
    unlinked: [
      'This provider identity is not linked to an account. Register or link it explicitly.',
      'Αυτός ο εξωτερικός λογαριασμός δεν είναι συνδεδεμένος. Εγγραφείτε ή συνδέστε τον ρητά.',
    ],
    cancelled: ['External sign-in was cancelled.', 'Η εξωτερική σύνδεση ακυρώθηκε.'],
    expired: ['External sign-in expired. Try again.', 'Η εξωτερική σύνδεση έληξε. Δοκιμάστε ξανά.'],
    failed: ['External sign-in failed.', 'Η εξωτερική σύνδεση απέτυχε.'],
    unavailable: [
      'External sign-in is temporarily unavailable.',
      'Η εξωτερική σύνδεση δεν είναι προσωρινά διαθέσιμη.',
    ],
    'not-configured': [
      'The external provider is not configured.',
      'Ο εξωτερικός πάροχος δεν έχει ρυθμιστεί.',
    ],
    'already-signed-in': [
      'Sign out before switching accounts.',
      'Αποσυνδεθείτε πριν αλλάξετε λογαριασμό.',
    ],
    limited: [
      'Too many external sign-in attempts.',
      'Υπερβολικά πολλές προσπάθειες εξωτερικής σύνδεσης.',
    ],
    unsupported: [
      'The external provider is unsupported.',
      'Ο εξωτερικός πάροχος δεν υποστηρίζεται.',
    ],
  };
  const message = descriptions[oauthResult];
  if (message) {
    // NG1 presents callback failures through its canonical authNotice after
    // restoring the trusted session. The same EJS notice can now be dismissed,
    // localized, superseded by a session transition, or cleared on sign-in.
    void initialSessionRestore.finally(() => {
      if (accountSession.authenticated) return;
      accountSession.presentNotice({
        severity: oauthResult === 'failed' || oauthResult === 'expired' ? 'danger' : 'warning',
        message: message[0],
        localizedMessage: message,
        retry: false,
      });
    });
  }
}

// Registration verification returns a fixed status, never a credential. Consume the
// status from the URL and display the outcome alongside the restored session.
if (emailVerified) {
  const url = new URL(window.location.href);
  url.searchParams.delete('emailVerified');
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  const messages: Readonly<Record<string, readonly [string, string]>> = {
    success: [
      'Your email has been verified. You are now signed in.',
      'Το email σας επιβεβαιώθηκε. Έχετε πλέον συνδεθεί.',
    ],
    verified: [
      'Your email has been verified. Please sign in.',
      'Το email σας επιβεβαιώθηκε. Παρακαλώ συνδεθείτε.',
    ],
    already: ['This email has already been verified.', 'Αυτό το email έχει ήδη επιβεβαιωθεί.'],
    invalid: [
      'The verification link is invalid or has expired.',
      'Ο σύνδεσμος επιβεβαίωσης δεν είναι έγκυρος ή έχει λήξει.',
    ],
    failed: [
      'Email verification could not be completed. Please try again.',
      'Η επιβεβαίωση email δεν ολοκληρώθηκε. Δοκιμάστε ξανά.',
    ],
  };
  const message = messages[emailVerified];
  if (message) {
    const notice = document.createElement('p');
    notice.className = 'ejs1-oauth-notice';
    notice.dataset.ejs1VerificationNotice = '';
    const update = () => {
      notice.textContent = state.currentLanguageId.toLowerCase() === 'el' ? message[1] : message[0];
    };
    update();
    document.querySelector('[data-ejs1-auth-actions]')?.after(notice);
    const unsubscribe = state.subscribe((change) => {
      if (change === 'language') update();
    });
    window.addEventListener('pagehide', () => unsubscribe(), { once: true });
  }
}

// Consume emailed one-time credentials without retaining them in browser history.
if (window.location.pathname === '/auth/password/reset') {
  const token = new URLSearchParams(window.location.search).get('token') ?? '';
  // The token is one-time secret material: erase the URL synchronously, then
  // replace the server-rendered reset-link route with the ordinary home page.
  navigateUiPage('/', true);
  void authFlows.run('auth.resetPassword', { token }).catch((error: unknown) => {
    reportDiagnostic({ kind: 'password-reset-flow', message: String(error) });
  });
}

// Native UIS transients and host navigation menus are mutually exclusive.
window.addEventListener('manatos:transient-menu-open', () => {
  closeTopLevelShellMenus();
  if (accountMenuOpen) {
    accountMenuOpen = false;
    syncAccountMenuVisibility();
  }
});

// Match NG1's document-level menu dismissal without intercepting modal Escape.
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  closeTopLevelShellMenus();
  if (accountMenuOpen) {
    accountMenuOpen = false;
    syncAccountMenuVisibility();
  }
});

document.querySelector('[data-preferences-cancel]')?.addEventListener('click', closePreferences);
document.querySelectorAll<HTMLInputElement>('[data-ui-theme-option]').forEach((option) => {
  option.addEventListener('change', () => {
    if (!option.checked) return;

    const preview = document.querySelector<HTMLElement>('[data-ui-theme-preview]');

    if (preview) {
      preview.dataset.previewTheme = normalizeUiTheme(option.value);
    }
  });
});
document.querySelector('[data-preferences-save]')?.addEventListener('click', () => {
  const selected = document.querySelector<HTMLInputElement>('[data-ui-theme-option]:checked');
  state.savePreferences(normalizeUiTheme(selected?.value));
  closePreferences();
});

document.addEventListener('click', (event) => {
  const accountToggle = (event.target as Element).closest('[data-ejs1-account-toggle]');
  if (accountToggle) {
    event.preventDefault();
    if (!accountMenuOpen) {
      closeTopLevelShellMenus();
      announceMenuOpening();
    }
    accountMenuOpen = !accountMenuOpen;
    syncAccountMenuVisibility();
    return;
  }
  if (accountMenuOpen && !(event.target as Element).closest('[data-ejs1-account-menu]')) {
    accountMenuOpen = false;
    syncAccountMenuVisibility();
  }
  const entryFlow = (event.target as Element).closest<HTMLButtonElement>('[data-entry-auth-flow]');
  if (entryFlow) {
    event.preventDefault();
    if (
      !entryFlow.disabled &&
      accountSession.authenticated &&
      !systemOutage &&
      !accountSession.logoutPending
    ) {
      if (entryFlow.dataset['entryAuthFlow']?.startsWith('auth.credentials.'))
        void runEntryProviderCredentialAction(entryFlow, browserAuth, busyRuntime);
      else if (entryFlow.dataset['entryAuthFlow'] === 'auth.changePassword') {
        void authFlows.run('auth.changePassword').catch((error: unknown) => {
          reportDiagnostic({ kind: 'auth-flow', message: String(error) });
        });
      }
    }
    return;
  }
  const authFlow = (event.target as Element).closest<HTMLElement>('[data-ejs1-auth-flow]')?.dataset[
    'ejs1AuthFlow'
  ];
  if (authFlow) {
    event.preventDefault();
    if (systemOutage || accountSession.logoutPending) return;
    if (authFlow === 'auth.signin' && accountSession.status === 'interrupted') {
      tryEnsureReSignInPopup();
      return;
    }
    void authFlows
      .run(authFlow)
      .catch((error: unknown) => reportDiagnostic({ kind: 'auth-flow', message: String(error) }));
    return;
  }
  if ((event.target as Element).closest('[data-ejs1-auth-retry]')) {
    event.preventDefault();
    if (!accountSession.logoutPending && uiBootstrapConnectionBlocked(bootstrapRuntime.snapshot()))
      void bootstrapRuntime.retry();
    else accountSession.retry();
    return;
  }
  if ((event.target as Element).closest('[data-ejs1-auth-dismiss]')) {
    event.preventDefault();
    accountSession.dismissNotice();
    return;
  }
  if ((event.target as Element).closest('[data-ejs1-outage-retry]')) {
    event.preventDefault();
    void retrySystemOutage();
    return;
  }
  if ((event.target as Element).closest('[data-ejs1-account-details]')) {
    event.preventDefault();
    if (accountSession.status === 'interrupted' && !systemOutage) {
      accountMenuOpen = false;
      syncAccountMenuVisibility();
      tryEnsureReSignInPopup();
      return;
    }
    if (accountSession.authenticated) {
      accountMenuOpen = false;
      syncAccountMenuVisibility();
      navigateUiPage('/account');
    }
    return;
  }
  if ((event.target as Element).closest('[data-ejs1-change-password]')) {
    event.preventDefault();
    if (accountSession.status === 'interrupted' && !systemOutage) {
      accountMenuOpen = false;
      syncAccountMenuVisibility();
      tryEnsureReSignInPopup();
      return;
    }
    if (accountSession.authenticated) {
      accountMenuOpen = false;
      syncAccountMenuVisibility();
      void authFlows.run('auth.changePassword').catch((error: unknown) => {
        reportDiagnostic({ kind: 'auth', message: String(error) });
      });
    }
    return;
  }
  if ((event.target as Element).closest('[data-ejs1-signout]')) {
    event.preventDefault();
    signOut();
    return;
  }

  const target = event.target as HTMLElement;

  const homeAuthFlow =
    target.closest<HTMLElement>('[data-home-auth-flow]')?.dataset['homeAuthFlow'];
  if (homeAuthFlow === 'auth.signin' || homeAuthFlow === 'auth.register') {
    event.preventDefault();
    if (!systemOutage && accountSession.status === 'anonymous') {
      void authFlows.run(homeAuthFlow).catch((error: unknown) => {
        reportDiagnostic({ kind: 'home-auth-flow', message: String(error) });
      });
    }
    return;
  }

  if (target.closest('[data-workspace-navigation-collapse]')) {
    state.setWorkspaceNavigationCollapsed(true);
    return;
  }

  if (target.closest('[data-workspace-navigation-restore]')) {
    state.setWorkspaceNavigationCollapsed(false);
    return;
  }

  const platformOption = target.closest<HTMLElement>('[data-platform-id], [data-platform-none]');

  if (platformOption) {
    event.preventDefault();
    selectPlatform(
      platformOption.hasAttribute('data-platform-none')
        ? null
        : (platformOption.dataset['platformId'] ?? null),
    );
    return;
  }

  const navigationId = target.closest<HTMLElement>('[data-navigation-id]')?.dataset['navigationId'];

  if (navigationId) {
    // Preserve native open-in-new-tab and modified-click behavior for links.
    if (
      target.closest('a[href]') &&
      (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
    ) {
      return;
    }
    event.preventDefault();
    const item = resolveNavigationItem(navigationId);
    if (item) selectNavigation(item);
    return;
  }

  if (target.closest('[data-documentation-open]')) {
    if (systemOutage) return;
    closeTopLevelShellMenus();
    navigateUiPage('/documentation');

    return;
  }

  if (target.closest('[data-surface-action="reveal-page-ctx"]')) {
    revealPopupDebuggerPath(mountedEntryPage?.levelPath ?? 'ctx.ui.level', false, false);
    return;
  }
  if (target.closest('[data-surface-action="reveal-page-flow"]')) {
    const path = uiApplicationFlowDebuggerPath(
      state,
      mountedEntryPage?.levelPath ?? 'ctx.ui.level',
    );
    if (path && uiApplicationContextPathExists(state, path))
      revealPopupDebuggerPath(path, false, false);
    return;
  }
  if (target.closest('[data-surface-action="open-documentation-popup"]')) {
    documentationPopupManager?.open(
      documentationPopupState(
        pageContentHost.getDocumentationLocation() ?? currentDocumentationLocation(),
        state.preferences.fontScalePercent,
      ),
    );
    return;
  }

  if (target.closest('[data-font-scale-reset]')) {
    state.setFontScalePercent(100);
    return;
  }

  const fontScaleDelta =
    target.closest<HTMLElement>('[data-font-scale-delta]')?.dataset.fontScaleDelta;

  if (fontScaleDelta) {
    const delta = Number(fontScaleDelta);
    if (Number.isFinite(delta)) state.adjustFontScale(delta);
    return;
  }

  const language = target.closest<HTMLElement>('[data-language]')?.dataset['language'];

  if (language) {
    closeTopLevelShellMenus();
    state.selectLanguage(language);
    return;
  }

  const developerAction =
    target.closest<HTMLElement>('[data-developer-action]')?.dataset.developerAction;

  if (developerAction) {
    if (!debuggerAllowed()) return;
    closeTopLevelShellMenus();
    if (developerAction === 'debug-tools') debuggerHost?.toggle();
    else if (developerAction === 'debug-diagnostics') {
      state.setDebugDiagnosticsVisible(!state.debugDiagnosticsVisible);
    }
    return;
  }

  const platformToggle = target.closest<HTMLElement>('[data-platform-toggle]');
  const platformSelector = target.closest<HTMLElement>('[data-platform-selector]');

  if (platformToggle && platformSelector && !platformToggle.hasAttribute('disabled')) {
    event.preventDefault();
    event.stopPropagation();

    const menu = platformSelector.querySelector<HTMLElement>('[data-platform-menu]');
    if (!menu) return;

    const opening = menu.hidden;
    if (opening) announceMenuOpening();
    closeTopLevelShellMenus(opening ? menu : undefined);
    menu.hidden = !opening;
    if (opening) refreshDeferredNavigationMenu(menu);
    platformToggle.setAttribute('aria-expanded', String(opening));
    return;
  }

  const navigationToggle = target.closest<HTMLElement>('[data-primary-navigation-toggle]');
  const navigationDropdown = target.closest<HTMLElement>('[data-primary-navigation-dropdown]');

  if (navigationToggle && navigationDropdown) {
    event.preventDefault();
    event.stopPropagation();

    const menu = navigationDropdown.querySelector<HTMLElement>('[data-primary-navigation-menu]');
    if (!menu) return;

    const opening = menu.hidden;
    if (opening) announceMenuOpening();
    closeTopLevelShellMenus(opening ? menu : undefined);
    menu.hidden = !opening;
    if (opening) refreshDeferredNavigationMenu(menu);
    navigationToggle.setAttribute('aria-expanded', String(opening));
    return;
  }

  if (target.closest('[data-navigation-parent]')) {
    event.preventDefault();
    return;
  }

  const shellMenuToggle = target.closest<HTMLElement>('[data-shell-menu-toggle]');
  const shellMenu = target.closest<HTMLElement>('[data-shell-menu]');

  if (shellMenuToggle && shellMenu) {
    if (shellMenu.dataset.shellMenu === 'developer' && !debuggerAllowed()) return;
    event.preventDefault();
    event.stopPropagation();

    const menu = shellMenu.querySelector<HTMLElement>('[data-shell-menu-popup]');
    if (!menu) return;

    const opening = menu.hidden;
    if (opening) announceMenuOpening();
    closeTopLevelShellMenus(opening ? menu : undefined);
    menu.hidden = !opening;
    if (opening) refreshDeferredNavigationMenu(menu);
    shellMenuToggle.setAttribute('aria-expanded', String(opening));
    if (opening && shellMenu.dataset.shellMenu === 'language') positionNavigationLanguageMenu(menu);
    return;
  }

  closeTopLevelShellMenus();
});

// Native details and CSS-driven nested menus have their own reveal gestures.
// Localize their retained descriptions when those existing gestures expose them.
document.addEventListener(
  'toggle',
  (event) => {
    const details = event.target;
    if (
      details instanceof HTMLDetailsElement &&
      details.open &&
      details.matches('.workspace-navigation-group')
    )
      refreshDeferredNavigationMenu(
        details.querySelector(':scope > .workspace-navigation-children'),
      );
  },
  true,
);
const refreshNestedNavigationMenu = (event: Event): void => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const nested = target.closest('.primary-navigation-nested');
  if (nested)
    refreshDeferredNavigationMenu(
      nested.querySelector(':scope > .primary-navigation-submenu-menu'),
    );
};
document.addEventListener('pointerover', refreshNestedNavigationMenu);
document.addEventListener('focusin', refreshNestedNavigationMenu);

// Keep an open language dropdown within the viewport on a browser resize.
window.addEventListener('resize', () => {
  const menu = document.querySelector<HTMLElement>('.primary-navigation-language-menu');
  if (menu) positionNavigationLanguageMenu(menu);
});

// NG1's PageHost uses the History API for local routes. Preserve the live EJS
// session/CTX and avoid a full SSR replacement for internal anchor navigation.
document.addEventListener('click', (event) => {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  if (!(event.target instanceof Element)) return;
  const anchor = event.target.closest<HTMLAnchorElement>('a[href]');
  if (!anchor || anchor.target || anchor.hasAttribute('download')) return;
  const url = new URL(anchor.href);
  if (url.origin !== window.location.origin) return;
  if (anchor.matches('.brand[href="/"]')) {
    event.preventDefault();
    navigateHostRoute(url.href);
    return;
  }
  if (url.pathname === '/auth/logout') {
    event.preventDefault();
    if (!systemOutage) signOut();
    return;
  }
  // Even ordinary same-origin host links must pass through the semantic
  // dirty-close decision before triggering a full document navigation.
  event.preventDefault();
  if (!systemOutage) navigateUiPage(url.pathname + url.search + url.hash);
});
function handlePopState(): void {
  if (workspaceRecovery?.blocked) {
    window.history.replaceState(window.history.state, '', presentedPagePath);
    return;
  }
  const targetIndex = window.history.state?.__manatosUiIndex;
  const destination = window.location.pathname + window.location.search + window.location.hash;
  const restoring = restoringHistoryMove;
  restoringHistoryMove = null;
  if (restoring && restoring.revision === protectedNavigationRevision) {
    if (restoring.index !== targetIndex) {
      // Inner documentation history may contain unindexed entries between
      // indexed UI pages. Finish the same restoration before any exit check.
      const step =
        typeof targetIndex === 'number'
          ? restoring.index - targetIndex
          : Math.sign(restoring.offset);
      if (Math.sign(step) === Math.sign(restoring.offset)) {
        restoring.offset += step;
        restoringHistoryMove = restoring;
        window.history.go(step);
        return;
      }
    } else {
      restoring.resume(restoring.offset);
      if (
        !acceptingHistoryMove &&
        accountSession.authenticated &&
        !reSignInPopup?.isOpen() &&
        hasRetiredEntryPresentation()
      )
        void refreshPagePresentation();
      return;
    }
  }
  const accepted = acceptingHistoryMove;
  acceptingHistoryMove = null;
  const leaving = presentedPagePath !== window.location.pathname || hasRetiredEntryPresentation();
  const matchesReplay =
    accepted !== null && accepted.index === targetIndex && accepted.destination === destination;
  const ownsReplay =
    matchesReplay &&
    accepted.revision === protectedNavigationRevision &&
    accepted.sessionGeneration === state.nativeRoot.sessionGeneration &&
    accepted.authGeneration === accountSession.verificationGeneration;
  const replay =
    ownsReplay &&
    !accepted.resume &&
    (accountSession.status === 'authenticated' ||
      (accountSession.status === 'anonymous' &&
        !isUiProtectedPageRoute(resolveUiPageRoute(window.location.pathname, state.company)))) &&
    !entrySaveBlocksClose(dirtyEntryInUiChain(state.context)?.state.entry) &&
    (accepted.discardApproval?.() === true || !entryHasUnsavedChanges());
  const abandonReplay = matchesReplay && (!ownsReplay || !!accepted.resume);
  const revision = ++protectedNavigationRevision;
  const guarded =
    (leaving || abandonReplay) &&
    !replay &&
    (abandonReplay ||
      entryHasUnsavedChanges() ||
      (accountSession.status !== 'authenticated' && accountSession.status !== 'anonymous') ||
      isUiProtectedPageRoute(resolveUiPageRoute(window.location.pathname, state.company)));
  if (guarded) {
    const sourceIndex = uiHistoryIndex;
    const sessionGeneration = state.nativeRoot.sessionGeneration;
    const delta = matchesReplay
      ? -accepted.offset
      : typeof targetIndex === 'number'
        ? sourceIndex - targetIndex
        : 0;
    const resume = (offset: number) => {
      if (
        revision !== protectedNavigationRevision ||
        sessionGeneration !== state.nativeRoot.sessionGeneration ||
        sourceIndex !== uiHistoryIndex
      )
        return;
      if (abandonReplay) {
        accepted.resume?.();
        return;
      }
      if (entrySaveBlocksClose(dirtyEntryInUiChain(state.context)?.state.entry)) return;
      navigateUiPage(destination, false, false, false, undefined, {
        index: offset ? targetIndex : null,
        offset: -offset,
        sourceIndex,
        sessionGeneration,
      });
    };
    if (delta) {
      // Restore the physical cursor before opening Pending Changes or ReSignIn.
      restoringHistoryMove = { index: sourceIndex, revision, offset: delta, resume };
      window.history.go(delta);
    } else {
      // Unindexed legacy/documentation entries cannot be traversed by a known delta.
      window.history.replaceState(
        { ...(window.history.state ?? {}), __manatosUiIndex: sourceIndex },
        '',
        presentedPagePath,
      );
      resume(0);
    }
    return;
  }
  if (typeof targetIndex === 'number') uiHistoryIndex = targetIndex;
  updateActiveWorkspaceNavigation();
  // Documentation owns its inner history; a retired Entry is a fresh visit.
  if (!leaving) return;
  void refreshPagePresentation(false, undefined, true);
}
window.addEventListener('popstate', handlePopState);

window.addEventListener('error', (event) => {
  reportDiagnostic({
    type: 'browser-error',
    message: event.message,
    filename: event.filename,
    line: event.lineno,
    column: event.colno,
    stack: event.error instanceof Error ? event.error.stack : undefined,
  });
});

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;

  reportDiagnostic({
    type: 'unhandled-rejection',
    message: reason instanceof Error ? reason.message : String(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
  });
});

function recoveryOrdinaryPage() {
  if (!ordinaryRecoveryAvailable || mountedListPage || mountedEntryPage) return null;
  return pageContentHost.recovery;
}
function retireRecoveryPresentation(): void {
  authSurfaceHost.retireRecoveryPresentation();
  retirePageForSessionChange(true);
  ordinaryRecoveryAvailable = false;
  pageContentHost.retire();
}
async function openRecoveryPage(
  path: string,
  _parent: UiWorkspaceReplayOwner | null,
  signal: AbortSignal,
): Promise<UiWorkspaceReplayOwner> {
  signal.throwIfAborted();
  // During reconstruction, replace only; commit the verified Page history on acknowledgement.
  commitUiHistory(path, true);
  await refreshPagePresentation(true);
  renderSystemOutage();
  signal.throwIfAborted();
  if (presentedPagePath !== path) throw new Error('Recovery Page presentation changed');
  const native = mountedNativeEntryPage?.surface ?? mountedListPage?.nativeSurface;
  if (native) {
    await awaitWorkspaceRecoveryReady(() => native.captureRecovery('replay'), signal);
    workspaceRecovery!.recordPage(path);
    return { native };
  }
  const ordinary = recoveryOrdinaryPage();
  if (!ordinary) throw new Error('Recovery Page unavailable');
  await awaitWorkspaceRecoveryReady(() => ordinary.capture('replay'), signal);
  workspaceRecovery!.recordPage(path);
  return { ordinary };
}
function beginWorkspaceDiscovery(fresh: boolean): void {
  if (!accountSession.authenticated || systemOutage) return;
  void workspaceRecovery?.discover(() => {
    if (pendingProtectedPage) {
      const destination = pendingProtectedPage;
      pendingProtectedPage = null;
      navigateUiPage(destination);
    } else if (fresh) navigateAfterSignIn();
    else void refreshPagePresentation();
  });
}
workspaceRecovery = new UiBrowserWorkspaceRecovery(state, {
  host: 'ejs1',
  gate: (blocked) => {
    if (blocked) {
      ++pagePresentationRevision;
      ++protectedNavigationRevision;
      closeTopLevelShellMenus();
      EjsTransientMenus.forDocument(document).close();
    }
    renderSystemOutage();
    renderNavigation();
  },
  suspendSession: () => {
    accountSession.blockForOutage();
    settleReSignIn(false);
  },
  sessionRetired: async () => {
    accountSession.retireOutageIdentity();
    await accountSession.signOut();
  },
  surfaces: authSurfaceHost,
  prepareProposal: async () => {
    commitUiHistory('/account', true);
    await refreshPagePresentation(true);
  },
  commitPageHistory: commitUiHistory,
  promoted: (restored) => {
    if (restored) pendingProtectedPage = null;
  },
  retirePresentation: retireRecoveryPresentation,
  presentationRetired: () =>
    !mountedEntryPage &&
    !mountedListPage &&
    !mountedAdministrationPage &&
    !ordinaryRecoveryAvailable &&
    authSurfaceHost.recoveryPresentationRetired,
  ordinaryPage: recoveryOrdinaryPage,
  prepareContext: (platform, language, signal) =>
    prepareWorkspaceRecoveryContext(state, browserAuth, platform, language, signal),
  open: (opening, parent, signal) =>
    openBrowserWorkspaceSurface(
      state,
      {
        page: openRecoveryPage,
        entry: (native) =>
          mountedNativeEntryPage?.surface === native
            ? mountedNativeEntryPage
            : authSurfaceHost.recoveryEntry(native),
        list: (...args) => authSurfaceHost.openListSelector(...args),
        entryPopup: (...args) => authSurfaceHost.openEntry(...args),
        readonlyObject: (objectKey, record, collectionKey) => {
          authSurfaceHost.open('semantic.readonlyObject', {
            params: { objectKey, record, collectionKey },
            allowXClosure: true,
            allowBackdropClosure: true,
          });
        },
        storage: (id, readOnly) => {
          if (!mountedAdministrationPage?.openRecoveryStorage)
            throw new Error('Storage Page unavailable');
          mountedAdministrationPage.openRecoveryStorage(id, readOnly);
        },
        picture: async (owner, field, files, collection) => {
          if (!owner.content) throw new Error('Picture owner unavailable');
          await owner.content.openRecoveryPicture(field, files, collection);
        },
      },
      opening,
      parent,
      signal,
    ),
});

let previousBootstrap = bootstrapRuntime.snapshot();
const unsubscribeBootstrapStatus = bootstrapRuntime.subscribe((bootstrap, verified) => {
  const transition = uiBootstrapRecoveryTransition(
    previousBootstrap,
    bootstrap,
    systemOutage,
    accountSession.status,
    verified,
  );
  previousBootstrap = bootstrap;
  if (transition === 'suspend-outage') {
    systemOutage = true;
    ++pagePresentationRevision;
    systemRetryStatus = '';
    pendingProtectedPage = null;
    if (restoringHistoryMove) restoringHistoryMove.resume = () => {};
    // Gate and capture all physical owners before destructive retirement.
    void workspaceRecovery!.captureOutage().then((ok) => {
      if (!ok) systemRetryStatus = workspaceRecovery!.captureFailureMessage;
      renderSystemOutage();
    });
    renderSystemOutage();
    closeTopLevelShellMenus();
  } else if (transition === 'suspend-transport') {
    // Never expose stale grants during a transient API outage.
    accountSession.blockForTransportFailure();
  } else if (transition === 'reverify') {
    accountSession.retry();
  } else if (transition === 'recover-outage') {
    void retrySystemOutage(true);
  } else if (transition === 'refresh-outage' || busyRuntime.reconnecting) renderSystemOutage();
  if (lastDebuggerAllowed !== debuggerAllowed()) enforceDebuggerPermissions();

  renderBootstrapStatus(bootstrap);
});

function renderBootstrapStatus(bootstrap = bootstrapRuntime.snapshot()): void {
  const apiStatus = document.getElementById('api-status');
  const bootstrapStatus = document.getElementById('bootstrap-status');

  if (apiStatus) {
    // Match NG1 HeaderStatus: checking, retrying (n/3), online, offline.
    // Report API liveness independently of service/session recovery.
    const apiState = uiBootstrapHeaderStatus(bootstrap);
    const caption =
      apiState === 'retrying' ? `retrying (${bootstrap.consecutiveFailures}/3)` : apiState;
    if (apiStatus.firstChild) apiStatus.firstChild.textContent = `API ${caption}`;
    apiStatus.title =
      bootstrap.serverAlive && bootstrap.ready === false
        ? localizeStatus('API reachable; service initialization is unavailable.')
        : `API ${caption}`;
    for (const status of ['is-online', 'is-offline', 'is-retrying', 'is-checking'])
      apiStatus.classList.toggle(status, status === `is-${apiState}`);
    const indicator = apiStatus.querySelector('.header-api-indicator');
    indicator?.classList.toggle('is-online', apiState === 'online');
    indicator?.classList.toggle('is-spinning', apiState === 'checking' || apiState === 'retrying');
  }

  if (bootstrapStatus) {
    bootstrapStatus.textContent = `Bootstrap: ${bootstrap.ready ? 'ready' : 'not ready'}`;
  }
}

const onPageHide = (event: PageTransitionEvent) => {
  if (event.persisted) return;
  unregisterSessionRecovery();
  settleReSignIn(false);
  unregisterDiagnosticScope();

  ++pagePresentationRevision; // Cancel in-flight translations before unmounting.
  authSurfaceHost.closeDescendants('ctx.ui.level');
  mountedListPage?.destroy();
  mountedListPage = null;
  mountedEntryPage?.destroy();
  mountedEntryPage = null;
  mountedNativeEntryPage = null;
  mountedAdministrationPage?.destroy();
  mountedAdministrationPage = null;
  mountedAdministrationPath = null;
  pageHost.destroy();
  accountSession.destroy();
  authSurfaceHost.destroy();
  document.body.classList.remove(
    'ejs-popup-debugger-foreground',
    'session-verification-pending',
    'session-reconnecting',
    'session-outage-reauthentication',
  );
  documentationPopupManager?.destroy();

  window.removeEventListener('pagehide', onPageHide);
  unsubscribeState();
  unsubscribeDiagnosticsMenu();
  unsubscribeBootstrapStatus();
  bootstrapRuntime.stop();
  debuggerHost?.destroy();
  pageContentHost.destroy();
  diagnosticsHost.destroy();
  state.destroy();
};

window.addEventListener('pagehide', onPageHide);

void bootstrapRuntime.start().catch((error: unknown) => {
  reportDiagnostic({
    type: 'bootstrap-start-failure',
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
});
