import '../runtime-config';
import {
  UiBrowserWorkspaceRecovery,
  openBrowserWorkspaceSurface,
  prepareWorkspaceRecoveryContext,
  awaitWorkspaceRecoveryReady,
  type UiWorkspaceReplayOwner,
} from '@manatos/shared-ui';
import { uiInvocationEntityKey } from '@manatos/shared-ui';
import { resolveMetadataText } from '@manatos/shared/modern';
import { NgTemplateOutlet } from '@angular/common';
import { multilingual } from '@manatos/shared-ui';
import {
  ApplicationRef,
  Injector,
  afterNextRender,
  Component,
  EnvironmentInjector,
  HostListener,
  OnDestroy,
  OnInit,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';

import {
  appendContextPathMember,
  tokenizeContextPath,
  type RuntimeUserIdentity,
  type UiAuthenticationMethod,
} from '@manatos/shared/modern';

import {
  Ctx2ApplicationState,
  UiDirtyCloseCoordinator,
  entryPageDirtyClosePresentation,
  captureEntryDiscardApproval,
  type UiDiscardApproval,
  entryRestoredCreate,
  entrySaveBlocksClose,
  dirtyEntryInUiChain,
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
  uiTransportSessionSuspension,
  uiBootstrapHeaderStatus,
  uiBootstrapOutageCaption,
  UiBusyRuntime,
  UiExpressionCapabilityClient,
  createBrowserUiStateRuntime,
  documentationPopupState,
  loadUiPlatformAuthorization,
  verifyUiReSignIn,
  recoverUiRetainedSession,
  resolveUiPlatformIdentity,
  UI_DOCUMENTATION_PAGE,
  UI_NOT_FOUND_PAGE,
  UI_NOT_FOUND_PAGE_PRESENTATION,
  createUiPageContext,
  resolveUiPageRoute,
  uiOrdinaryPageRecovery,
  resolveUiAccountEntryRoute,
  isUiListPageRoute,
  isUiEntryPageRoute,
  isUiProtectedPageRoute,
  uiPageTitle,
  type DocumentationLocation,
  type UiDebuggerMainView,
  type UiMenuItem,
  type UiNavigationItem,
  type UiTheme,
  type UiLanguageDefinition,
  type UiPublicExternalAuthProvider,
  UiBrowserAuthClient,
  type UiBrowserSessionStatus,
  UiBrowserAuthError,
  uiEntryUIViewOptions,
  FlowRunner,
  runEntryProviderCredentialAction,
  ApiHandler,
  type Ctx2UiEntryPageRuntime,
  type Ctx2UiListRuntime,
  type Ctx2UiSurfaceRuntime,
  type UiSurfaceHandle,
  openReSignInPopup,
  registerUiBrowserSessionRecovery,
  registerUiBrowserPlatformReader,
  uiPlatformImageUrl,
} from '@manatos/shared-ui';

import {
  DocumentationPopupManager,
  PageHost,
  ConfigurationPageHost,
  StoragePageHost,
  ListPageHost,
  EntryPageHost,
  EntryUIViewSelector,
  Page,
  CtxDiagnostics,
  Debugger,
  resolveNgDebuggerContext,
  BusyOverlay,
  Footer,
  Header,
  NgUiSurfaceManager,
  UiTransientMenuCoordinator,
  SurfacesHost,
  PlatformSelector,
  Preferences,
  PrimaryNavigation,
  Shell,
  SurfaceAction,
  PopupTitleTools,
  Workspace,
  WorkspaceNavigation,
} from '@manatos/shared-ui-ng';
import { NgNativePageOwner, type NgNativePageRoute } from './ng-native-page-owner';

type AuthNotice = Readonly<{
  severity: 'danger' | 'warning';
  message: string;
  retry: boolean;
}>;

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    PageHost,
    ConfigurationPageHost,
    StoragePageHost,
    ListPageHost,
    EntryPageHost,
    EntryUIViewSelector,
    Page,
    Shell,
    Header,
    SurfacesHost,
    PlatformSelector,
    PrimaryNavigation,
    WorkspaceNavigation,
    Workspace,
    CtxDiagnostics,
    Debugger,
    BusyOverlay,
    Footer,
    Preferences,
    SurfaceAction,
    PopupTitleTools,
  ],
  providers: [NgUiSurfaceManager],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
})
export class AppComponent implements OnInit, OnDestroy {
  protected readonly preferences = viewChild.required(Preferences);
  protected readonly pageHost = viewChild(PageHost);
  /** Page-title presentation reads the active Entry CTX, never a child query. */
  private readonly entryTitleRevision = signal(0);
  protected readonly entryUIViewRequest = signal<{
    id: number;
    entityKey: string;
    recordId: string;
    key: string;
  } | null>(null);
  private readonly entryUIViewErrorState = signal<{ path: string; error: string } | null>(null);
  protected readonly entryUIViewError = computed(() => {
    const route = this.entryPageRoute();
    const error = this.entryUIViewErrorState();
    return error !== null && route?.path === error.path ? error.error : '';
  });
  protected readonly entryUIViewTitle = computed(() => {
    this.entryTitleRevision();
    const route = this.entryPageRoute();
    if (!route || route.path === '/account') return null;
    const candidate = this.nativeEntryRuntime()?.isActive ? this.nativeEntryRuntime()!.level : null;
    const valid =
      candidate?.control?.kind === 'entry' &&
      candidate.control.host === 'page' &&
      uiInvocationEntityKey(candidate.control.invocation.entityName) === route.entityKey &&
      candidate.control.invocation.recordId === route.recordId;
    const entry = valid && candidate ? candidate.state.entry : null;
    const key = entry?.uiViewKey ?? 'main';
    const mode = entry?.mode ?? 'edit';
    const language = this.currentLanguage().id === 'el' ? 'EL' : 'EN';
    return {
      key,
      views: uiEntryUIViewOptions(route.entityKey, key, mode, language, this.state.nativeRoot),
      busy:
        this.entryUIViewRequest() !== null ||
        !entry ||
        entry.loading ||
        entry.saving ||
        entry.switching ||
        entry.recoveryFailed === true,
    };
  });
  protected requestEntryUIView(key: string): void {
    const route = this.entryPageRoute();
    const title = this.entryUIViewTitle();
    if (
      !route ||
      !title ||
      title.busy ||
      key === title.key ||
      !title.views.some((view) => view.key === key && view.available)
    )
      return;
    this.entryUIViewErrorState.set(null);
    this.entryUIViewRequest.update((previous) => ({
      id: (previous?.id ?? 0) + 1,
      entityKey: route.entityKey,
      recordId: route.recordId,
      key,
    }));
  }
  protected setEntryUIViewError(path: string, error: string): void {
    this.entryUIViewErrorState.set(error ? { path, error } : null);
    this.entryUIViewRequest.set(null);
  }
  private readonly configurationHost = viewChild(ConfigurationPageHost);
  private readonly storageHost = viewChild(StoragePageHost);
  /** Per-application surface registry and presenter; concrete popup classes stay private. */
  private readonly surfaces = inject(NgUiSurfaceManager);
  private readonly transientMenus = inject(UiTransientMenuCoordinator);
  protected openEntryChangeReport(report: import('@manatos/shared-ui').UiChangeReport): void {
    this.surfaces.open('semantic.changeReport', {
      params: { report },
      allowXClosure: true,
      allowBackdropClosure: true,
    });
  }

  private readonly applicationRef = inject(ApplicationRef);
  private readonly injector = inject(Injector);
  private readonly environmentInjector = inject(EnvironmentInjector);

  protected readonly openMenu = signal<
    'platform' | 'navigation' | 'language' | 'developer' | 'account' | null
  >(null);

  private readonly browserAuth = new UiBrowserAuthClient();

  private authGeneration = 0;
  private authMutationInFlight = false;
  private pendingSignIn: Promise<void> | null = null;
  private pendingSignOut: Promise<void> | null = null;
  private reSignInPopup: UiSurfaceHandle | null = null;
  private reSignInWait: { promise: Promise<boolean>; finish: (verified: boolean) => void } | null =
    null;
  private unregisterSessionRecovery: () => void = () => {};
  private unregisterDiagnosticScope: () => void = () => {};
  private unregisterPlatformReader: () => void = () => {};

  /** One shared wait per interruption; each resource retains its own request identity. */
  private awaitReSignIn(): Promise<boolean> {
    if (this.systemOutage()) return Promise.resolve(false);
    if (this.workspaceRecoveryGate())
      return this.workspaceRecovery
        .interruptReplay()
        .then((ok) => (ok ? this.awaitReSignIn() : false));
    if (this.sessionStatus() !== 'interrupted' || this.pendingLogout) return Promise.resolve(false);
    if (!this.reSignInWait) {
      let finish!: (verified: boolean) => void;
      const promise = new Promise<boolean>((resolve) => {
        finish = resolve;
      });
      this.reSignInWait = { promise, finish };
    }
    const waiting = this.reSignInWait;
    queueMicrotask(() => {
      if (this.reSignInWait === waiting) this.tryOpenReSignInPopup();
    });
    return waiting.promise;
  }

  private settleReSignIn(verified: boolean): void {
    const waiting = this.reSignInWait;
    this.reSignInWait = null;
    waiting?.finish(verified);
  }
  private pendingLogout = false;
  private readonly workspaceRecoveryGate = signal(false);
  private pendingRecoveryDiscovery: boolean | null = null;
  private pendingFreshSignIn = false;
  private sessionCheckInFlight = false;
  private recoveryTimer: ReturnType<typeof setInterval> | null = null;
  protected readonly sessionStatus = signal<UiBrowserSessionStatus>('restoring');
  private setSessionStatus(status: UiBrowserSessionStatus): void {
    this.sessionStatus.set(status);
    setUiRichTooltipsSuspended(
      document,
      this.systemOutage() || (status !== 'authenticated' && status !== 'anonymous'),
    );
    apiTrafficHistory.synchronizeScope();
  }
  private setSystemOutage(outage: boolean): void {
    this.systemOutage.set(outage);
    const status = this.sessionStatus();
    setUiRichTooltipsSuspended(
      document,
      outage || (status !== 'authenticated' && status !== 'anonymous'),
    );
    apiTrafficHistory.synchronizeScope();
  }
  private diagnosticScope() {
    return uiBrowserDiagnosticScope(
      this.state,
      this.sessionStatus(),
      this.systemOutage() || uiBootstrapConnectionBlocked(this.bootstrap()),
      this.pendingLogout,
    );
  }
  protected readonly photoVersion = signal(0);
  protected accountPhotoUrl(): string {
    this.platformRevision();
    return uiPlatformImageUrl(
      '/_manatos/auth/photo?v=' + this.photoVersion(),
      this.state.currentPlatformId,
    );
  }

  constructor() {
    effect(() => {
      const status = this.sessionStatus();
      this.state.setUserSession(
        status === 'authenticated' ? 'active' : status === 'interrupted' ? 'expired' : 'unverified',
      );
      if ((status === 'unverified' || status === 'restoring') && this.currentIdentity()) {
        this.closeMenus();
        this.transientMenus.dismiss();
      }
    });
    effect(() => {
      const bootstrap = this.bootstrap();
      this.reconnecting.set(
        this.busy.updateReconnection(
          this.workspaceVerificationPending() && !this.systemOutage() && !this.pendingLogout,
          uiBootstrapConnectionBlocked(bootstrap),
          bootstrap.consecutiveFailures,
        ),
      );
    });
    // Browser title follows the same effective route as the visible Page.
    effect(() => this.applyPageTitle());
  }

  protected readonly authNotice = signal<AuthNotice | null>(null);

  /** Keep the outage gate until verified host recovery completes. */
  protected readonly systemOutage = signal(false);
  protected readonly outageCapturePending = signal(false);
  protected readonly systemRetrying = signal(false);
  protected readonly systemRetryStatus = signal('');

  protected readonly pagePath = signal(window.location.pathname);
  private readonly entryPageCaption = signal<{ path: string; caption: string } | null>(null);
  /** An explicitly requested protected List route, never a persisted credential or page state. */
  private pendingProtectedPage: string | null = null;
  private protectedSignInInFlight = false;
  private protectedNavigationRevision = 0;

  /** Global busy state for explicitly tracked foreground operations. */
  protected readonly busy = new UiBusyRuntime();

  private readonly apiClient = new ManatosApiClient(new BrowserApiTransport());
  protected readonly expressionCapabilityDelegate = new UiExpressionCapabilityClient(
    this.apiClient,
  );
  private readonly bootstrapRuntime = new UiBootstrapRuntime(new UiBootstrapClient(this.apiClient));

  private readonly uiState = createBrowserUiStateRuntime();

  /** Atomic NG1 activation: exactly one physical CTX2 application authority. */
  protected readonly state = new Ctx2ApplicationState(
    'Angular',
    '1',
    this.uiState,
    globalThis.manatosUiEnvironment ?? 'production',
  );
  /** Single read-only presentation facade; follows whichever owner NG1 instantiates. */
  protected readonly debuggerContext = resolveNgDebuggerContext(this.state);
  private readonly unsubscribeEntryTitle = this.state.context.subscribe(
    'ctx.ui',
    'change',
    () => this.entryTitleRevision.update((revision) => revision + 1),
    { includeDescendants: true, label: 'ng1-native-entry-title' },
  );

  private readonly nativePages = new NgNativePageOwner(this.state.nativeRoot, {
    ordinaryRecovery: uiOrdinaryPageRecovery(() => {
      const route = this.pageRoute();
      if (!route || (!this.signedIn() && !this.workspaceSuspended())) return null;
      if (route.kind === 'administration')
        return {
          route,
          content: this.configurationHost()?.recovery ?? this.storageHost()?.recovery,
        };
      const current = this.pageHost()?.recoveryPage(route.page);
      return current ? { route, ...current } : null;
    }),
    register: (surface) => this.surfaces.registerNativeSurface(this.state.nativeRoot, surface),
    closeChildren: (surface) => this.surfaces.closeNativeChildren(this.state.nativeRoot, surface),
    canCreate: (entityKey) => this.canCreateEntry(entityKey),
    onCreateRequested: (entityKey) => this.createEntryFromList(entityKey),
  });
  private readonly workspaceRecovery = new UiBrowserWorkspaceRecovery(this.state, {
    host: 'ng1',
    gate: (blocked) => {
      this.workspaceRecoveryGate.set(blocked);
      if (blocked) {
        ++this.protectedNavigationRevision;
        this.closeMenus();
        this.transientMenus.dismiss();
      }
    },
    suspendSession: () => {
      ++this.authGeneration;
      this.stopRecovery();
      this.setSessionStatus('unverified');
      this.state.setUserSession('unverified');
      this.settleReSignIn(false);
      this.authNotice.set(null);
    },
    sessionRetired: async () => {
      this.runtimeRevision.update((value) => value + 1);
      await this.signOut(true, true);
    },
    surfaces: this.surfaces,
    prepareProposal: () => {
      this.pagePath.set('/account');
      this.commitUiHistory('/account', true);
      this.syncNativePage(undefined, true);
      this.applyPageTitle();
      this.applicationRef.tick();
    },
    commitPageHistory: (path, replace) => this.commitUiHistory(path, replace),
    promoted: (restored) => {
      if (restored) this.pendingProtectedPage = null;
    },
    retirePresentation: () => this.retireRecoveryPresentation(),
    presentationRetired: () =>
      !this.nativePages.activeSurface && this.surfaces.recoveryPresentationRetired,
    prepareContext: (platform, language, signal) =>
      prepareWorkspaceRecoveryContext(this.state, this.browserAuth, platform, language, signal),
    open: (opening, parent, signal) =>
      openBrowserWorkspaceSurface(
        this.state,
        {
          page: (path, owner, cancel) => this.openRecoveryPage(path, owner, cancel),
          entry: (native) =>
            this.nativePages.entryRuntime?.surface === native
              ? this.nativePages.entryRuntime
              : this.surfaces.recoveryEntry(native),
          list: (entity, path, selected, invocation) => {
            const handle = this.surfaces.openListSelector(
              entity,
              path,
              (ids) => selected(ids, () => handle.isOpen()),
              invocation,
            );
            return handle;
          },
          entryPopup: (...args) => this.surfaces.openEntry(...args),
          readonlyObject: (objectKey, record, collectionKey) => {
            this.surfaces.open('semantic.readonlyObject', {
              params: { objectKey, record, collectionKey },
              allowXClosure: true,
              allowBackdropClosure: true,
            });
          },
          storage: (id, readOnly) => {
            const owner = this.storageHost();
            if (!owner) throw new Error('Storage Page unavailable');
            owner.openRecoveryStorage(id, readOnly);
            this.applicationRef.tick();
          },
          picture: async (owner, field, files, collection) => {
            if (!owner.content) throw new Error('Picture owner unavailable');
            await owner.content.openRecoveryPicture(field, files, collection);
            this.applicationRef.tick();
          },
        },
        opening,
        parent,
        signal,
      ),
  });

  private async retireRecoveryPresentation(): Promise<void> {
    this.surfaces.retireRecoveryPresentation();
    this.nativePages.retire();
    this.nativePageRevision.update((value) => value + 1);
    this.retainedListEntity.set(null);
    this.pagePath.set('/');
    await Promise.resolve();
    this.applicationRef.tick();
  }

  private async openRecoveryPage(
    path: string,
    _parent: UiWorkspaceReplayOwner | null,
    signal: AbortSignal,
  ): Promise<UiWorkspaceReplayOwner> {
    signal.throwIfAborted();
    this.reconcileListEntryNavigation(path);
    // During reconstruction, replace only; commit the verified Page history on acknowledgement.
    this.commitUiHistory(path, true);
    this.pagePath.set(path);
    if (this.pageRoute()?.path !== path) throw new Error('Recovery Page not authorized');
    this.syncNativePage(undefined, true);
    this.applyPageTitle();
    this.applicationRef.tick();
    const native = this.nativePages.activeSurface;
    if (!native?.isActive) throw new Error('Recovery Page unavailable');
    await awaitWorkspaceRecoveryReady(() => native.captureRecovery('replay'), signal);
    this.workspaceRecovery.recordPage(path);
    return { native };
  }

  private beginWorkspaceDiscovery(fresh: boolean): void {
    if (!this.signedIn() || this.systemOutage()) return;
    if (!this.nativePageReady) {
      this.pendingRecoveryDiscovery = fresh;
      return;
    }
    this.pendingRecoveryDiscovery = null;
    // Keep an ordinary existing deep link for the no-package result.
    const path = this.pagePath();
    void this.workspaceRecovery.discover(() => {
      if (this.pendingProtectedPage) {
        const destination = this.pendingProtectedPage;
        this.pendingProtectedPage = null;
        this.navigateUiPage(destination);
      } else if (fresh) this.navigateOrdinaryAfterSignIn();
      else this.navigateUiPage(path, true);
    });
  }

  private nativePageReady = false;
  private readonly nativePageRevision = signal(0);
  protected readonly nativeListRuntime = computed<Ctx2UiListRuntime | null>(() => {
    this.nativePageRevision();
    return this.nativePages.listRuntime;
  });
  protected readonly nativeEntryRuntime = computed<Ctx2UiEntryPageRuntime | null>(() => {
    this.nativePageRevision();
    return this.nativePages.entryRuntime;
  });
  protected readonly nativeEntryParent = computed<Ctx2UiSurfaceRuntime | null>(() => {
    this.nativePageRevision();
    return this.nativePages.entryParent;
  });
  /** Reconcile only outside CTX2 notifications, against the exact live Page. */
  private syncNativePage(initialSaveNotice?: string, recovery = false): void {
    if (!recovery && (this.workspaceRecoveryGate() || this.systemOutage())) return;
    if (!this.surfaces.isNativeOwner(this.state.nativeRoot)) return;
    const route = this.pageRoute();
    let native: NgNativePageRoute = { kind: 'ordinary' };
    if (isUiListPageRoute(route)) native = { kind: 'list', entityKey: route.entityKey };
    else if (isUiEntryPageRoute(route))
      native = {
        kind: 'entry',
        entityKey: route.entityKey,
        recordId: route.recordId,
        ...(initialSaveNotice ? { initialSaveNotice } : {}),
        ...(route.path === '/account' ? { account: true as const } : {}),
        retainList:
          this.retainedListEntity() === route.entityKey &&
          this.nativePages.listRuntime?.isActive === true,
      };
    this.nativePages.sync(native);
    this.nativePageRevision.update((value) => value + 1);
  }
  private nativeSyncQueued = false;
  private queueNativePageSync(): void {
    if (this.workspaceRecoveryGate() || this.systemOutage()) return;
    if (this.nativeSyncQueued) return;
    this.nativeSyncQueued = true;
    queueMicrotask(() => {
      this.nativeSyncQueued = false;
      if (this.state.nativeRoot.isReady) this.syncNativePage();
    });
  }

  /** All Flow API requests use a shared delayed spinner through UiSurfaceManager. */
  private readonly flowApi = new ApiHandler(this.apiClient, this.browserAuth, this.surfaces, () =>
    this.state.refreshAccount(),
  );
  /** Central hardcoded Flow registry: application entry points use only flow names. */
  private readonly flows = new FlowRunner(this.state.nativeRoot, this.surfaces, this.flowApi, {
    signedIn: async (user, method = 'password') => {
      if (this.systemOutage() || this.pendingLogout || this.sessionStatus() === 'interrupted')
        throw new Error('Sign In is unavailable.');
      this.pendingFreshSignIn = false;
      const generation = ++this.authGeneration;
      this.photoVersion.update((value) => value + 1);
      await this.acceptAuthenticatedUser(user, generation, method);
    },
    afterSignIn: () => this.navigateAfterSignIn(),
  });

  showAlert(params: Readonly<Record<string, unknown>>): void {
    this.surfaces.open('message.alert', { params });
  }

  showError(params: Readonly<Record<string, unknown>>): void {
    this.surfaces.open('message.error', { params });
  }

  private readonly documentationPopupManager = new DocumentationPopupManager({
    mainWindow: window,
    applicationRef: this.applicationRef,
    environmentInjector: this.environmentInjector,
    windowNamePrefix: `ManatOSDocumentation_${this.state.uiState.tabId}`,
    state: this.state,
    attachRequested: (location) => this.attachDocumentation(location),
  });

  protected readonly bootstrap = signal(this.bootstrapRuntime.snapshot());

  /** API connectivity presentation comes from the existing bootstrap heartbeat. */
  protected readonly apiHeaderStatus = computed<'checking' | 'retrying' | 'online' | 'offline'>(
    () => {
      return uiBootstrapHeaderStatus(this.bootstrap());
    },
  );

  protected readonly bootstrapOutageCaption = computed(() =>
    uiBootstrapOutageCaption(this.bootstrap()),
  );

  private readonly platformRevision = signal(0);
  private readonly runtimeRevision = signal(0);
  private readonly navigationRevision = signal(0);
  private readonly preferencesRevision = signal(0);
  private readonly languageRevision = signal(0);
  private readonly uiStateRevision = signal(0);

  protected readonly platforms = computed(() => {
    this.languageRevision();
    this.runtimeRevision();
    return this.state.availablePlatforms;
  });

  private readonly platformLockRevision = signal(0);
  protected readonly platformSelectionLocked = computed(() => {
    this.platformLockRevision();
    return this.state.platformSelectionLocked;
  });

  protected readonly allowNonePlatformSelection = computed(() => {
    this.runtimeRevision();
    return this.state.allowNonePlatformSelection;
  });

  // Read the canonical authenticated-user projection from ApplicationState.
  // The revision signal makes the Angular view react to runtime changes.
  protected readonly workspaceSuspended = computed(() => {
    this.runtimeRevision();
    return (
      (this.sessionStatus() === 'interrupted' ||
        this.sessionStatus() === 'restoring' ||
        this.sessionStatus() === 'unverified') &&
      this.currentIdentity() !== null
    );
  });

  protected readonly reconnecting = signal(false);

  protected readonly workspaceVerificationPending = computed(
    () =>
      this.systemOutage() || (this.workspaceSuspended() && this.sessionStatus() !== 'interrupted'),
  );

  protected readonly signedIn = computed(() => {
    this.runtimeRevision();
    return this.sessionStatus() === 'authenticated' && this.currentIdentity() !== null;
  });

  protected readonly accountIdentity = computed(() => {
    this.runtimeRevision();
    return this.currentIdentity();
  });

  protected readonly accountSessionStatus = computed<'active' | 'expired' | 'unverified'>(() => {
    this.runtimeRevision();
    const status = this.state.context.getNode('$user.session.status')?.getValue();
    return status === 'active' || status === 'expired' ? status : 'unverified';
  });

  /**
   * Local authentication through the NG1 Node host.
   * API credentials never pass into Angular.
   */
  /** The existing Login popup starts OAuth through the shared browser auth client. */
  protected startExternalSignIn(provider: string): void {
    if (this.sessionStatus() === 'interrupted') {
      this.openReSignInPopup();
      return;
    }
    if (
      this.systemOutage() ||
      this.pendingLogout ||
      this.signedIn() ||
      this.authMutationInFlight ||
      this.browserAuth.externalSignInInFlight
    )
      return;
    if (!['google', 'microsoft', 'github', 'facebook'].includes(provider)) return;
    const generation = ++this.authGeneration;
    void this.browserAuth.startExternalSignIn(provider).then(
      async (session) => {
        if (generation !== this.authGeneration || this.pendingLogout || this.systemOutage()) return;
        await this.acceptAuthenticatedUser(session.user, generation, session.authMethod);
        this.beginWorkspaceDiscovery(true);
      },
      (error: unknown) => {
        if (generation !== this.authGeneration || this.pendingLogout || this.systemOutage()) return;
        this.authNotice.set({
          severity: 'warning',
          message: error instanceof Error ? error.message : 'External Sign In failed.',
          retry: false,
        });
      },
    );
  }

  protected readonly signIn = async (identity: string, password: string): Promise<void> => {
    if (
      this.systemOutage() ||
      this.authMutationInFlight ||
      this.pendingLogout ||
      this.sessionStatus() === 'interrupted' ||
      this.browserAuth.externalSignInInFlight
    )
      return;
    this.authMutationInFlight = true;
    const generation = ++this.authGeneration;

    const operation = (async () => {
      const user = await this.browserAuth.signIn(identity, password);
      if (generation !== this.authGeneration) return;
      this.photoVersion.update((version) => version + 1);
      await this.acceptAuthenticatedUser(user, generation, 'password');
      this.beginWorkspaceDiscovery(true);
    })();
    this.pendingSignIn = operation;
    try {
      await operation;
    } finally {
      if (this.pendingSignIn === operation) this.pendingSignIn = null;
      this.authMutationInFlight = false;
    }
  };

  /** Confirmed expiry keeps the same CTX2 identity and mounted Page/Popup owners. */
  private interruptSession(): void {
    if (this.sessionStatus() === 'interrupted' || this.pendingLogout || this.systemOutage()) return;
    const owner = this.currentIdentity();
    if (!owner) return;
    ++this.authGeneration;
    this.setSessionStatus('interrupted');
    apiTrafficHistory.clear();
    if (this.workspaceRecoveryGate()) {
      void this.workspaceRecovery.interruptReplay().then((ok) => {
        if (!ok || this.systemOutage()) return;
        this.syncNativePage();
      });
    }
    this.authNotice.set(null);
    this.stopRecovery();
  }

  /** A presentation error must not leave a protected operation waiting indefinitely. */
  private tryOpenReSignInPopup(): void {
    if (this.workspaceRecoveryGate()) return;
    try {
      this.openReSignInPopup();
      if (!this.reSignInPopup?.isOpen()) this.settleReSignIn(false);
    } catch (error) {
      console.error('[ReSignIn] Cannot open existing Sign In popup', error);
      if (this.restoringHistoryMove) this.restoringHistoryMove.resume = () => {};
      this.settleReSignIn(false);
    }
  }

  private openReSignInPopup(): void {
    if (
      this.sessionStatus() !== 'interrupted' ||
      this.pendingLogout ||
      uiBootstrapConnectionBlocked(this.bootstrapRuntime.snapshot()) ||
      this.systemOutage()
    )
      return;
    if (this.reSignInPopup?.isOpen()) return;
    const user = this.currentIdentity();
    if (!user) return;
    const sessionGeneration = this.state.nativeRoot.sessionGeneration;
    this.reSignInPopup = openReSignInPopup(this.surfaces, this.flowApi, {
      onVerified: () =>
        this.settleReSignIn(this.state.nativeRoot.sessionGeneration === sessionGeneration),
      onClosed: () => {
        this.reSignInPopup = null;
        if (!this.signedIn() && this.restoringHistoryMove)
          this.restoringHistoryMove.resume = () => {};
        this.settleReSignIn(false);
        if (this.workspaceRecovery.needsDiscovery && this.signedIn())
          queueMicrotask(() => this.beginWorkspaceDiscovery(false));
      },
      username: user.name,
      method: this.state.authenticationMethod,
      verify: (isCurrent) => this.verifyReSignIn(undefined, isCurrent),
      externalProvider: async (provider, signal) => {
        const session = await this.browserAuth.startExternalSignIn(provider, signal);
        if (signal.aborted) return;
        await this.verifyReSignIn(session, () => !signal.aborted);
      },
      onPasswordAttempt: (operation) => {
        this.pendingSignIn = operation;
        void operation.finally(() => {
          if (this.pendingSignIn === operation) this.pendingSignIn = null;
        });
      },
    });
  }

  /** Server-confirmed same user, method and permissions are the ONLY release condition. */
  private async verifyReSignIn(
    checkedSession?: Awaited<ReturnType<UiBrowserAuthClient['session']>>,
    isCurrent: () => boolean = () => true,
    expectedStatus: 'interrupted' | 'unverified' | 'restoring' = 'interrupted',
  ): Promise<void> {
    if (
      this.sessionStatus() !== expectedStatus ||
      uiBootstrapConnectionBlocked(this.bootstrapRuntime.snapshot())
    )
      throw new Error('No interrupted session ready for verification.');
    const original = this.currentIdentity();
    if (!original) throw new Error('The original session owner is unavailable.');
    const method = this.state.authenticationMethod;
    if (expectedStatus === 'interrupted') ++this.authGeneration;
    await verifyUiReSignIn({
      expectedStatus,
      auth: this.browserAuth,
      state: this.state,
      owner: original,
      method,
      lifecycle: () => ({
        generation: this.authGeneration,
        status: this.sessionStatus(),
        logoutPending: this.pendingLogout,
        connectivityVerified: !uiBootstrapConnectionBlocked(this.bootstrapRuntime.snapshot()),
      }),
      isCurrent,
      commit: (authorization) => {
        this.state.applyPlatformAuthorization(authorization);
        this.setSessionStatus('authenticated');
        this.photoVersion.update((value) => value + 1);
        this.queueNativePageSync();
        this.authNotice.set(null);
        this.stopRecovery();
      },
      checkedSession,
    });
  }

  /** Restore an existing browser session without automatically opening a popup. */
  private async restoreSession(freshSignIn = false): Promise<void> {
    if (freshSignIn && !this.currentIdentity() && !this.pendingLogout)
      this.pendingFreshSignIn = true;
    if (this.systemOutage()) return;
    if (this.pendingLogout) {
      await this.signOut();
      return;
    }
    if (
      this.authMutationInFlight ||
      this.sessionCheckInFlight ||
      this.sessionStatus() === 'interrupted' ||
      uiBootstrapConnectionBlocked(this.bootstrapRuntime.snapshot())
    )
      return;

    this.sessionCheckInFlight = true;
    const generation = ++this.authGeneration;
    let freshAuthenticated = false;
    this.setSessionStatus('restoring');
    // While checking an existing session, hide privileged UI but preserve
    // user preferences and CTX until the host confirms or rejects the session.

    try {
      const session = await this.browserAuth.session();

      if (generation !== this.authGeneration) return;

      if (session.status === 'anonymous') {
        this.pendingFreshSignIn = false;
        if (this.currentIdentity()) this.interruptSession();
        else {
          this.state.setRuntimeUser(null);
          this.setSessionStatus('anonymous');
          this.authNotice.set(null);
          this.stopRecovery();
        }
      } else if (this.currentIdentity()) {
        const isCurrent = () =>
          generation === this.authGeneration &&
          !this.systemOutage() &&
          !this.pendingLogout &&
          !uiBootstrapConnectionBlocked(this.bootstrapRuntime.snapshot());
        await recoverUiRetainedSession(
          () => this.verifyReSignIn(session, isCurrent, 'restoring'),
          isCurrent,
          () => this.interruptSession(),
        );
      } else {
        this.photoVersion.update((version) => version + 1);
        await this.acceptAuthenticatedUser(
          session.user,
          generation,
          session.authMethod,
          session,
          !this.pendingFreshSignIn,
        );
        freshAuthenticated = this.pendingFreshSignIn;
        this.pendingFreshSignIn = false;
      }
    } catch (error) {
      if (generation === this.authGeneration) {
        if (this.currentIdentity()) {
          // An uncertain session check is not a verified Logout. Keep the
          // original Page/Popup owner inaccessible until a trusted result.
          if (this.sessionStatus() !== 'interrupted') this.setSessionStatus('unverified');
          this.authNotice.set(this.sessionFailureNotice(error));
          if (this.sessionStatus() === 'unverified') this.startRecovery();
        } else {
          this.state.setRuntimeUser(null);
          this.setSessionStatus('unverified');
          this.authNotice.set(this.sessionFailureNotice(error));
          this.startRecovery();
        }
      }
    } finally {
      this.sessionCheckInFlight = false;
    }
    if (
      generation === this.authGeneration &&
      this.signedIn() &&
      this.workspaceRecovery.needsDiscovery
    )
      this.beginWorkspaceDiscovery(freshAuthenticated);
    this.settleProtectedPageRequest();
  }

  private sessionFailureNotice(error: unknown): AuthNotice {
    if (error instanceof UiBrowserAuthError && error.code === 'UI_HOST_UNAVAILABLE') {
      return {
        severity: 'warning',
        message: 'The UI session service is unavailable. Reconnecting…',
        retry: true,
      };
    }
    if (error instanceof UiBrowserAuthError && error.code === 'API_UNAVAILABLE') {
      return {
        severity: 'warning',
        message: 'The API authentication service is unavailable. Reconnecting…',
        retry: true,
      };
    }
    if (error instanceof UiBrowserAuthError && error.status >= 500) {
      return {
        severity: 'warning',
        message: 'Session verification is temporarily unavailable. Reconnecting…',
        retry: true,
      };
    }
    return {
      severity: 'danger',
      message: 'Session verification failed unexpectedly. Retry to continue.',
      retry: true,
    };
  }

  protected retryAuthentication(checkConnectivity = true): void {
    if (this.pendingLogout) void this.signOut();
    else if (uiBootstrapConnectionBlocked(this.bootstrapRuntime.snapshot())) {
      if (checkConnectivity) void this.bootstrapRuntime.retry();
    } else void this.restoreSession();
  }

  protected dismissAuthNotice(): void {
    this.authNotice.set(null);
  }

  private startRecovery(): void {
    if (this.systemOutage() || this.recoveryTimer) return;
    this.recoveryTimer = setInterval(() => this.retryAuthentication(false), 10000);
  }

  private stopRecovery(): void {
    if (!this.recoveryTimer) return;
    clearInterval(this.recoveryTimer);
    this.recoveryTimer = null;
  }

  /** Publish identity and effective permissions only after trusted verification. */
  private async acceptAuthenticatedUser(
    user: RuntimeUserIdentity,
    generation: number,
    method: UiAuthenticationMethod | null,
    checkedSession?: Awaited<ReturnType<UiBrowserAuthClient['session']>>,
    preservePlatform = checkedSession !== undefined,
  ): Promise<void> {
    const platformId = this.state.currentPlatformId;
    const authorizationGeneration = this.state.nativeRoot.authorizationGeneration;
    const authorization = await loadUiPlatformAuthorization(
      this.browserAuth,
      user,
      method,
      preservePlatform ? platformId : undefined,
      checkedSession,
    );
    if (
      generation !== this.authGeneration ||
      this.pendingLogout ||
      this.systemOutage() ||
      this.state.currentPlatformId !== platformId ||
      this.state.nativeRoot.authorizationGeneration !== authorizationGeneration
    )
      throw new Error('The authentication session has changed.');
    if (uiBootstrapConnectionBlocked(this.bootstrapRuntime.snapshot())) {
      this.setSessionStatus('unverified');
      this.state.setUserSession('unverified');
      this.startRecovery();
      throw new Error('Connectivity must be verified before accepting the session.');
    }
    if (!this.currentIdentity()) this.workspaceRecovery.holdForSignIn();
    this.state.applyPlatformAuthorization(authorization);
    this.setSessionStatus('authenticated');
    this.queueNativePageSync();
    this.authNotice.set(null);
    this.stopRecovery();
  }

  /** Identity is always read from the canonical ApplicationState CTX. */
  private currentIdentity(): RuntimeUserIdentity | null {
    const id = this.state.context.getNode('$user.fields.id.value')?.getValue();
    const name = this.state.context.getNode('$user.fields.name.value')?.getValue();
    const role = this.state.context.getNode('$user.fields.role.value')?.getValue();

    return typeof id === 'string' && typeof name === 'string' && typeof role === 'string'
      ? { id, name, role }
      : null;
  }

  /** Sign Out is a host operation, never a Header or popup operation. */
  protected async signOut(approved = false, duringOutage = false): Promise<void> {
    if (this.workspaceRecoveryGate() && !duringOutage) return;
    this.closeMenus();
    if (this.pendingSignOut) return this.pendingSignOut;
    if (this.sessionStatus() === 'signing-out') return;
    if (!approved && this.entryHasUnsavedChanges()) {
      this.dirtyClose.requestExit(
        () => this.entryHasUnsavedChanges(),
        (_discarded, approval) => {
          void this.signOut(approval?.() === true);
        },
        this.surfaces,
        this.dirtyEntryPresentation(),
      );
      return;
    }
    this.pendingLogout = true;
    this.pendingFreshSignIn = false;
    this.settleReSignIn(false);
    ++this.authGeneration;
    this.setSessionStatus('signing-out');
    this.reSignInPopup?.close('host');
    this.reSignInPopup = null;
    // Revoke the browser's authority immediately, even if the host is down.
    this.state.setRuntimeUser(null);
    this.navigateUiPage('/', true, true);
    this.authNotice.set({ severity: 'warning', message: 'Signing out…', retry: false });

    const operation = (async () => {
      try {
        // A concurrent Sign In must finish issuing its cookie BEFORE logout.
        // Its generation has already been invalidated; it cannot restore CTX.
        if (this.pendingSignIn) {
          try {
            await this.pendingSignIn;
          } catch {
            /* Still close the session. */
          }
        }
        await this.browserAuth.signOut();
        this.pendingLogout = false;
        this.setSessionStatus('anonymous');
        this.authNotice.set(null);
        this.stopRecovery();
        this.navigateUiPage('/');
      } catch {
        // An interrupted response may still have revoked the server session.
        try {
          const session = await this.browserAuth.verifySession();
          if (session.status === 'anonymous') {
            this.pendingLogout = false;
            this.setSessionStatus('anonymous');
            this.authNotice.set(null);
            this.stopRecovery();
            this.navigateUiPage('/');
            return;
          }
        } catch {
          /* Cannot establish local revocation while the host is down. */
        }
        this.setSessionStatus('unverified');
        this.authNotice.set({
          severity: 'danger',
          message:
            'Sign Out could not be confirmed. The local session is blocked; retry to finish signing out.',
          retry: true,
        });
        this.startRecovery();
      }
    })();
    this.pendingSignOut = operation;
    try {
      await operation;
    } finally {
      if (this.pendingSignOut === operation) this.pendingSignOut = null;
    }
  }

  /**
   * One debugger eligibility rule for both the main menu
   * and functional popup title buttons.
   *
   * Equivalent CTX expression:
   * $system.runtime.developerMode ||
   * $user?.permissions.userRole == "Admin"
   */
  protected readonly debuggerAllowed = computed(() => {
    this.runtimeRevision();
    return this.diagnosticScope().access === 'active';
  });

  /**
   * Temporary provider loader for Register only, pending RegisterFlow.
   * SignInFlow loads its own providers through ApiHandler on shown.
   * Embedded ExternalProviders never makes HTTP requests.
   */
  protected readonly loadExternalProviders = async (): Promise<
    readonly UiPublicExternalAuthProvider[]
  > => {
    if (this.systemOutage()) return [];
    const response = await this.apiClient.get<{
      providers: UiPublicExternalAuthProvider[];
    }>('/api/v1/public/external-auth-providers');

    // Public provider catalogue is authoritative for configured/disabled
    // status; UI-host readiness is a separate, required security boundary.
    const availability = await this.browserAuth.externalAvailability().catch(() => ({
      enabled: false,
    }));
    return response.data.providers.map((provider) => ({
      ...provider,
      hostAvailable: availability.enabled,
    }));
  };

  protected readonly pageRoute = computed(() => {
    this.platformRevision();
    this.runtimeRevision();
    this.languageRevision();
    const language = this.workspacePresentationLanguage().id === 'el' ? 'EL' : 'EN';
    const requested = resolveUiPageRoute(
      this.pagePath(),
      this.state.company,
      language,
      this.state.nativeRoot.isReady ? this.state.nativeRoot : undefined,
    );
    const route =
      requested?.kind === 'account' &&
      (this.signedIn() || this.workspaceSuspended()) &&
      this.accountIdentity()
        ? resolveUiAccountEntryRoute(
            requested,
            this.accountIdentity()!.id,
            this.state.company,
            language,
            this.state.nativeRoot.isReady ? this.state.nativeRoot : undefined,
          )
        : requested;
    // Never instantiate a privileged native Page before verified session and
    // effective per-entity API grants. During platform reauthorization the old
    // physical owner must retire rather than display old List/Entry content.
    if (isUiProtectedPageRoute(route) && !this.signedIn() && !this.workspaceSuspended())
      return resolveUiPageRoute('/', this.state.company);
    if (this.workspaceSuspended()) return route;
    this.runtimeRevision();
    if (this.state.accountOnly && isUiProtectedPageRoute(route) && route?.path !== '/account')
      return resolveUiPageRoute('/', this.state.company);
    // Own Account is authorized by the API's record boundary, not collection grants.
    if (route?.path === '/account' && this.signedIn()) return route;
    if (isUiListPageRoute(route) || isUiEntryPageRoute(route)) {
      const grants = this.state.entityCapabilitiesFor(route.entityKey);
      if (
        isUiListPageRoute(route)
          ? grants.read !== true
          : route.recordId === 'new'
            ? grants.create !== true
            : grants.read !== true
      )
        return resolveUiPageRoute('/', this.state.company);
    }
    return route;
  });
  protected readonly currentPage = computed(() => this.pageRoute()?.page ?? UI_NOT_FOUND_PAGE);
  protected readonly systemSettingsPageActive = computed(
    () => this.pageRoute()?.path === '/system-settings',
  );
  protected readonly configurationPageActive = computed(
    () => this.pageRoute()?.path === '/configuration',
  );
  protected readonly configurationReadOnly = computed(() => {
    this.runtimeRevision();
    return this.currentIdentity()?.role !== 'Admin';
  });
  protected readonly listPageEntityKey = computed(() => {
    const route = this.pageRoute();
    return isUiListPageRoute(route) ? route.entityKey : null;
  });
  /** The actual mounted List parent of a List→Entry route, never a breadcrumb-derived fiction. */
  private readonly retainedListEntity = signal<string | null>(null);
  protected readonly entityPopupPermissions = (
    entityKey: string,
  ): Readonly<Record<string, boolean>> => this.state.entityCapabilitiesFor(entityKey);
  protected canCreateEntry(entityKey: string): boolean {
    this.runtimeRevision();
    return this.signedIn() && this.state.entityCapabilitiesFor(entityKey).create === true;
  }
  protected createEntryFromList(entityKey: string): void {
    if (this.listPageEntityKey() !== entityKey || !this.canCreateEntry(entityKey)) return;
    this.navigateUiPage(`/bo/${encodeURIComponent(entityKey)}/new`);
  }
  protected readonly displayedListEntityKey = computed(() => {
    const list = this.listPageEntityKey();
    if (list) return list;
    const entry = this.entryPageRoute();
    // Do not render an unowned List merely because a legacy navigation
    // breadcrumb remembers the same entity name after a session transition.
    return entry &&
      entry.entityKey === this.retainedListEntity() &&
      this.nativeListRuntime()?.isActive === true
      ? this.retainedListEntity()
      : null;
  });
  /** Route intent can advance before the deferred native Page reconciliation.
   * Bind an Angular host only to the matching live physical owner. */
  protected readonly displayedListRuntime = computed(() => {
    const entityKey = this.displayedListEntityKey();
    const runtime = this.nativeListRuntime();
    const root = this.state.nativeRoot;
    return entityKey &&
      root.isReady &&
      runtime?.isActive &&
      runtime.level.control.host === 'page' &&
      uiInvocationEntityKey(runtime.level.control.invocation.entityName) === entityKey &&
      root.context.getNode(runtime.levelPath) === runtime.surface.level
      ? runtime
      : null;
  });
  // The retained List is not visible while its Entry child is displayed.
  // Only localization is deferred; its runtime, grants and data remain live.
  protected readonly displayedListLanguage = linkedSignal<'EN' | 'EL' | null, 'EN' | 'EL'>({
    source: () =>
      this.listPageEntityKey()
        ? this.workspacePresentationLanguage().id === 'el'
          ? 'EL'
          : 'EN'
        : null,
    computation: (language, previous) =>
      language ??
      previous?.value ??
      (this.workspacePresentationLanguage().id === 'el' ? 'EL' : 'EN'),
  });
  protected readonly entryParentLevelPath = computed(
    () => this.nativeEntryParent()?.levelPath ?? null,
  );
  private reconcileListEntryNavigation(path: string): void {
    const destination = resolveUiPageRoute(path, this.state.company);
    const previous = this.pageRoute();
    const candidate = isUiListPageRoute(previous) ? previous.entityKey : this.retainedListEntity();
    if (
      candidate &&
      ((isUiEntryPageRoute(destination) && destination.entityKey === candidate) ||
        (isUiListPageRoute(destination) && destination.entityKey === candidate))
    )
      this.retainedListEntity.set(candidate);
    else this.retainedListEntity.set(null);
  }
  protected readonly entryPageRoute = computed(() => {
    const route = this.pageRoute();
    return isUiEntryPageRoute(route) ? route : null;
  });
  protected readonly displayedEntryRuntime = computed(() => {
    const route = this.entryPageRoute();
    const runtime = this.nativeEntryRuntime();
    const root = this.state.nativeRoot;
    return route &&
      root.isReady &&
      runtime?.isActive &&
      runtime.level.control.host === 'page' &&
      uiInvocationEntityKey(runtime.level.control.invocation.entityName) === route.entityKey &&
      runtime.level.control.invocation.recordId === route.recordId &&
      root.context.getNode(runtime.levelPath) === runtime.surface.level
      ? runtime
      : null;
  });
  protected readonly pageContext = computed(() => {
    const route = this.pageRoute();

    const context = route
      ? createUiPageContext(
          route,
          this.state.company,
          this.workspacePresentationLanguage().id === 'el' ? 'EL' : 'EN',
        )
      : { company: this.state.company, requestPath: this.pagePath() };

    return Object.freeze({
      ...context,
      auth: { anonymous: this.sessionStatus() === 'anonymous' && !this.systemOutage() },
    });
  });
  protected readonly pagePresentation = computed(() => {
    const route = this.pageRoute();
    const base = route?.presentation ?? UI_NOT_FOUND_PAGE_PRESENTATION;
    if (!route || !isUiEntryPageRoute(route)) return base;
    const loaded = this.entryPageCaption();
    if (route.path === '/account') {
      const accountCaption = this.currentIdentity()?.name.trim() ?? '';
      return {
        ...base,
        title: {
          ...base.title,
          title: accountCaption ? `${route.title} - [${accountCaption}]` : route.title,
        },
      };
    }
    const caption = route.recordId !== 'new' && loaded?.path === route.path ? loaded.caption : '';
    const prefix =
      route.recordId === 'new'
        ? route.title
        : resolveMetadataText(
            '@UIS.UiEdit',
            this.workspacePresentationLanguage().id === 'el' ? 'EL' : 'EN',
          ) +
          ' ' +
          route.title;
    return {
      ...base,
      title: { ...base.title, title: caption || prefix },
      breadcrumb: [...base.breadcrumb, { label: prefix, href: null }],
    };
  });
  protected rememberEntryCaption(route: { path: string }, caption: string): void {
    if (route.path !== this.pageRoute()?.path) return;
    const previous = this.entryPageCaption();
    if (previous?.path !== route.path || previous.caption !== caption)
      this.entryPageCaption.set({ path: route.path, caption });
  }

  protected readonly documentationPageActive = computed(() => {
    const page = this.pageRoute()?.page;
    return (
      page?.folder === UI_DOCUMENTATION_PAGE.folder && page.name === UI_DOCUMENTATION_PAGE.name
    );
  });

  protected readonly currentPlatform = computed(() => {
    this.platformRevision();
    this.languageRevision();

    const platformId = this.state.currentPlatformId;

    return platformId === null
      ? null
      : resolveUiPlatformIdentity(
          platformId,
          this.state.currentLanguageId.toUpperCase() as 'EN' | 'EL',
        );
  });

  private readonly visibleNavigation = computed(() => {
    this.navigationRevision();
    this.languageRevision();
    if (this.reconnecting()) return this.state.navigation;
    return this.systemOutage() ||
      this.sessionStatus() === 'restoring' ||
      this.sessionStatus() === 'unverified'
      ? null
      : this.state.navigation;
  });

  protected readonly platformNavigation = computed(
    () => this.visibleNavigation()?.platform ?? null,
  );
  protected readonly primaryNavigation = computed(() => this.visibleNavigation()?.primary ?? []);
  protected readonly workspaceNavigation = computed(
    () => this.visibleNavigation()?.workspace ?? [],
  );

  protected readonly multilingual = computed(() =>
    multilingual(this.currentLanguage().id === 'el' ? 'EL' : 'EN', [
      'Retry',
      'DismissNotification',
      'Account',
      'ManatOsSystemUnavailable',
      'SystemUnavailableTitle',
      'ManatOsUnresponsive',
      'ManatOsRecoveryPending',
      'BootstrapUnavailable',
      'OutageWorkspaceRetained',
      'OutageAccessSuspended',
    ] as const),
  );

  protected readonly currentLanguage = computed(() => {
    this.languageRevision();
    return this.state.currentLanguage;
  });

  protected readonly workspacePresentationLanguage = linkedSignal<
    UiLanguageDefinition | null,
    UiLanguageDefinition
  >({
    source: () => (this.workspaceVerificationPending() ? null : this.currentLanguage()),
    computation: (language, previous) => language ?? previous?.value ?? this.currentLanguage(),
  });

  protected readonly preferencesTheme = computed(() => {
    this.preferencesRevision();
    return this.state.preferences.theme;
  });

  protected readonly fontScalePercent = computed(() => {
    this.preferencesRevision();
    return this.state.preferences.fontScalePercent;
  });

  protected readonly workspaceNavigationAvailable = computed(
    () =>
      (this.signedIn() || this.sessionStatus() === 'interrupted' || this.reconnecting()) &&
      !this.systemOutage(),
  );

  protected readonly workspaceNavigationCollapsed = computed(() => {
    this.uiStateRevision();
    return this.state.workspaceNavigationCollapsed;
  });

  protected readonly debuggerRevealPath = signal<string | null>(null);
  protected readonly debuggerRevealToken = signal(0);

  /**
   * Transient stacking permission for the existing debugger while
   * a functional popup is open. Never persisted to preferences.
   */
  protected readonly popupDebuggerForeground = signal(false);
  protected readonly debuggerDetached = signal(false);

  protected resetPopupDebuggerLayer(): void {
    this.popupDebuggerForeground.set(false);
  }

  protected readonly debuggerVisible = computed(() => {
    this.uiStateRevision();
    return this.state.debuggerVisible;
  });

  protected readonly debuggerActiveView = computed(() => {
    this.uiStateRevision();
    return this.state.debuggerActiveView;
  });

  protected readonly developerToolsWidth = computed(() => {
    this.uiStateRevision();
    return this.state.developerToolsWidth;
  });

  protected readonly developerMenu = computed<readonly UiMenuItem[]>(() => {
    this.uiStateRevision();
    return this.state.debugMenu;
  });

  private readonly unsubscribeBootstrap = this.bootstrapRuntime.subscribe((state, verified) => {
    const previous = this.bootstrap();
    this.bootstrap.set(state);
    const transition = uiBootstrapRecoveryTransition(
      previous,
      state,
      this.systemOutage(),
      this.sessionStatus(),
      verified,
    );
    if (transition === 'suspend-outage') {
      this.enterSystemOutage();
    } else if (transition === 'suspend-transport') {
      this.blockForTransportFailure();
    } else if (transition === 'reverify') {
      // Never re-expose earlier grants merely because /health works again.
      void this.restoreSession();
    } else if (transition === 'recover-outage') {
      void this.retrySystemOutage(true);
    }
    apiTrafficHistory.synchronizeScope();
  });

  /** Uncertain connectivity or session verification suspends the same retained owner. */
  private blockForTransportFailure(error?: unknown): void {
    const suspension = uiTransportSessionSuspension(
      this.sessionStatus(),
      this.systemOutage(),
      this.pendingLogout,
    );
    if (!suspension) return;
    ++this.authGeneration;
    if (suspension === 'invalidate') return;
    this.setSessionStatus('unverified');
    this.state.setUserSession('unverified');
    this.authNotice.set(
      error === undefined
        ? {
            severity: 'warning',
            message: 'Session verification is temporarily unavailable. Reconnecting…',
            retry: true,
          }
        : this.sessionFailureNotice(error),
    );
    this.startRecovery();
  }

  /** Gate input while the existing workspace is captured and signed out. */
  private enterSystemOutage(): void {
    this.outageCapturePending.set(true);
    this.setSystemOutage(true);
    this.pendingProtectedPage = null;
    if (this.restoringHistoryMove) this.restoringHistoryMove.resume = () => {};
    this.systemRetryStatus.set('');
    void this.workspaceRecovery.captureOutage().then((ok) => {
      if (!ok) this.systemRetryStatus.set(this.workspaceRecovery.captureFailureMessage);
      this.outageCapturePending.set(false);
    });
    this.applyPageTitle();
  }

  /** Manual and automatic recovery share the same verified host-session path. */
  protected async retrySystemOutage(verified = false): Promise<void> {
    if (!this.systemOutage() || this.systemRetrying()) return;
    this.systemRetrying.set(true);
    this.systemRetryStatus.set('Checking connectivity…');
    let generation: number | undefined;

    try {
      if (!(await this.workspaceRecovery.captureOutage())) {
        this.systemRetryStatus.set(this.workspaceRecovery.captureFailureMessage);
        return;
      }

      if (!verified && !(await this.bootstrapRuntime.retry())) {
        this.systemRetryStatus.set('ManatOS is still unavailable.');
        return;
      }

      if (!this.systemOutage()) return;
      generation = this.authGeneration;
      // An earlier Sign In must settle before offering the original-owner prompt.
      if (this.pendingSignIn) {
        try {
          await this.pendingSignIn;
        } catch {
          // The login attempt was already invalidated by authGeneration.
        }
      }
      const pendingSignOut = this.pendingSignOut;
      if (pendingSignOut) await pendingSignOut;
      if (
        generation !== this.authGeneration ||
        uiBootstrapConnectionBlocked(this.bootstrapRuntime.snapshot())
      )
        throw new Error('Outage recovery was superseded.');
      this.systemRetryStatus.set('Connected. Closing the previous session…');
      if (this.pendingLogout || this.sessionStatus() !== 'anonymous')
        await this.browserAuth.signOut();
      if (
        generation !== this.authGeneration ||
        uiBootstrapConnectionBlocked(this.bootstrapRuntime.snapshot())
      )
        throw new Error('Outage recovery was superseded.');
      this.pendingLogout = false;
      this.setSessionStatus('anonymous');
      this.authNotice.set(null);
      this.setSystemOutage(false);
      this.workspaceRecovery.finishOutage();
      this.navigateUiPage('/');
      this.syncNativePage();
      this.openSignIn();
    } catch {
      if (this.systemOutage() && (generation === undefined || generation === this.authGeneration))
        this.systemRetryStatus.set(
          'Session recovery is incomplete. Retry when the session service is available.',
        );
    } finally {
      this.systemRetrying.set(false);
    }
  }

  private readonly unsubscribeState = this.state.subscribe((change) => {
    if (change === 'runtime' || change === 'platform') {
      apiTrafficHistory.synchronizeScope();
      this.queueNativePageSync();
    }
    switch (change) {
      case 'platform':
        this.platformRevision.update((value) => value + 1);
        break;

      case 'platformLock':
        this.platformLockRevision.update((value) => value + 1);
        if (this.state.platformSelectionLocked && this.openMenu() === 'platform') this.closeMenus();
        break;

      case 'runtime':
        this.runtimeRevision.update((value) => value + 1);
        break;

      case 'navigation':
        this.navigationRevision.update((value) => value + 1);
        break;

      case 'preferences':
        this.preferencesRevision.update((value) => value + 1);
        this.applyTheme(this.state.preferences.theme);
        applyDocumentFontScale(document, this.state.preferences.fontScalePercent);
        break;

      case 'language':
        this.languageRevision.update((value) => value + 1);
        break;

      case 'uiState':
        this.uiStateRevision.update((value) => value + 1);
        break;
    }
  });

  ngOnInit(): void {
    this.unregisterDiagnosticScope = apiTrafficHistory.registerScope(() => this.diagnosticScope());
    this.state.configureAccountRefresh(
      () => this.browserAuth.session(),
      () => this.interruptSession(),
      () => this.photoVersion.update((value) => value + 1),
    );
    this.unregisterPlatformReader = registerUiBrowserPlatformReader(
      () => this.state.nativeRoot.currentPlatformId,
    );
    this.unregisterSessionRecovery = registerUiBrowserSessionRecovery(
      async (intent) => {
        if (intent === 'owner-mismatch') {
          await this.restoreSession();
          if (this.sessionStatus() === 'authenticated' && this.state.hasVerifiedSession)
            return true;
          return this.awaitReSignIn();
        }
        if (intent !== 'interrupted-operation') this.interruptSession();
        return intent === 'passive-expiry' ? Promise.resolve(false) : this.awaitReSignIn();
      },
      () =>
        uiMutationDispatchGeneration(
          this.bootstrapRuntime.snapshot(),
          this.sessionStatus(),
          this.systemOutage() || this.workspaceRecoveryGate(),
          this.pendingLogout,
          this.authGeneration,
          this.state.hasVerifiedSession,
        ),
    );
    // EJS0-equivalent host redirect: /?auth=signin&next=<local entity route>.
    const query = new URLSearchParams(window.location.search);
    const requested = query.get('auth') === 'signin' ? query.get('next') : null;
    if (requested) {
      try {
        const destination = new URL(requested, window.location.origin);
        if (
          destination.origin === window.location.origin &&
          isUiProtectedPageRoute(resolveUiPageRoute(destination.pathname, this.state.company))
        ) {
          this.pendingProtectedPage = destination.pathname + destination.search + destination.hash;
        }
      } catch {
        // Invalid redirect target is ignored; never navigate to an external origin.
      }
      query.delete('auth');
      query.delete('next');
      const rest = query.toString();
      window.history.replaceState(window.history.state, '', '/' + (rest ? `?${rest}` : ''));
      this.pagePath.set('/');
    }
    // A direct /bo/... request is an explicit protected navigation attempt.
    // Keep the target, but display only Home while the cookie is being verified.
    if (isUiProtectedPageRoute(resolveUiPageRoute(window.location.pathname, this.state.company))) {
      this.pendingProtectedPage =
        window.location.pathname + window.location.search + window.location.hash;
    }
    let resetToken: string | null = null;
    if (window.location.pathname === '/auth/password/reset') {
      resetToken = new URLSearchParams(window.location.search).get('token') ?? '';
      // Do not leave the one-time recovery credential in browser history.
      window.history.replaceState(window.history.state, '', '/');
      this.pagePath.set('/');
    }
    // Bind the ONLY native root and register its real Page BEFORE starting
    // any Flow, especially one-time password-recovery callbacks.
    afterNextRender(
      () => {
        this.syncNativePage();
        // restoreSession() can finish before the first Angular render. A Flow
        // needs BOTH the actual Page registration and the attached popup outlet.
        if (
          !this.surfaces.isNativeOwner(this.state.nativeRoot) ||
          (!this.workspaceRecoveryGate() && this.nativePages.activeSurface?.isActive !== true)
        )
          throw new Error('Native NG1 startup has no registered physical Page');
        this.nativePageReady = true;
        if (this.pendingRecoveryDiscovery !== null)
          this.beginWorkspaceDiscovery(this.pendingRecoveryDiscovery);
        this.requestProtectedSignIn();
        if (resetToken !== null)
          void this.flows
            .run('auth.resetPassword', { token: resetToken })
            .catch((error: unknown) => {
              console.warn('Password reset Flow could not start', error);
            });
      },
      { injector: this.injector },
    );
    this.applyPageTitle();
    this.applyTheme(this.state.preferences.theme);
    applyDocumentFontScale(document, this.state.preferences.fontScalePercent);
    void this.bootstrapRuntime.start();
    const callbackQuery = new URLSearchParams(window.location.search);
    const oauthResult = callbackQuery.get('externalAuth');
    const emailResult = callbackQuery.get('emailVerified');
    const emailVerified = emailResult === 'success';
    if (emailResult) {
      const url = new URL(window.location.href);
      url.searchParams.delete('emailVerified');
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    }
    if (oauthResult) {
      // Remove one-time result from the URL without another navigation.
      const url = new URL(window.location.href);
      url.searchParams.delete('externalAuth');
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
      const messages: Readonly<Record<string, string>> = {
        unlinked:
          'This external account is not linked to a ManatOS account. Complete registration or explicit account linking first.',
        cancelled: 'External Sign In was cancelled.',
        expired: 'External Sign In expired or the browser session changed. Please try again.',
        failed: 'External Sign In could not be completed.',
        unavailable: 'The external authentication service is temporarily unavailable.',
        'not-configured': 'This external provider is not configured for NG1.',
        'already-signed-in': 'Sign out before using another external account.',
        limited: 'Too many external Sign In attempts. Please try again later.',
        unsupported: 'This external provider is not supported.',
      };
      if (messages[oauthResult]) {
        // Session restoration runs first; it otherwise clears the callback notice.
        void this.restoreSession().finally(() => {
          if (this.sessionStatus() === 'authenticated') return;
          this.authNotice.set({
            severity: oauthResult === 'failed' || oauthResult === 'expired' ? 'danger' : 'warning',
            message: messages[oauthResult],
            retry: false,
          });
        });
      } else {
        void this.restoreSession(oauthResult === 'success');
      }
    } else {
      void this.restoreSession(emailVerified).finally(() => {
        if (emailResult === 'verified' && this.sessionStatus() !== 'authenticated')
          this.authNotice.set({
            severity: 'warning',
            message: 'Your email has been verified. Please sign in.',
            retry: false,
          });
      });
    }
  }

  ngOnDestroy(): void {
    this.unregisterPlatformReader();
    this.unregisterSessionRecovery();
    this.unregisterDiagnosticScope();
    this.settleReSignIn(false);
    ++this.authGeneration;
    this.stopRecovery();
    this.documentationPopupManager.destroy();
    this.nativePageReady = false;
    this.nativePages.dispose();
    this.surfaces.detach();
    this.unsubscribeState();
    this.unsubscribeEntryTitle();
    this.unsubscribeBootstrap();
    this.bootstrapRuntime.stop();
    this.state.destroy();
  }

  protected toggleMenu(
    menu: 'platform' | 'navigation' | 'language' | 'developer' | 'account',
  ): void {
    if (menu === 'developer' && !this.debuggerAllowed()) return;

    this.openMenu.update((current) => (current === menu ? null : menu));
    if (this.openMenu() !== null)
      window.dispatchEvent(new CustomEvent('manatos:navigation-menu-open'));
  }

  @HostListener('window:manatos:transient-menu-open')
  protected closeNavigationOnTransientMenu(): void {
    this.closeMenus();
  }

  protected closeMenus(): void {
    this.openMenu.set(null);
  }

  @HostListener('document:keydown.escape')
  protected closeMenusOnEscape(): void {
    this.closeMenus();
  }

  @HostListener('document:click', ['$event'])
  protected handleDocumentClick(event: MouseEvent): void {
    const target = event.target;
    if (target instanceof Element && !event.defaultPrevented) {
      const entryFlow = target.closest<HTMLButtonElement>('[data-entry-auth-flow]');
      if (entryFlow) {
        event.preventDefault();
        if (!entryFlow.disabled) {
          if (entryFlow.dataset['entryAuthFlow']?.startsWith('auth.credentials.'))
            void runEntryProviderCredentialAction(entryFlow, this.browserAuth, this.busy);
          else if (entryFlow.dataset['entryAuthFlow'] === 'auth.changePassword')
            this.openChangePassword();
        }
        return;
      }
      const authFlow =
        target.closest<HTMLElement>('[data-home-auth-flow]')?.dataset['homeAuthFlow'];
      if (authFlow === 'auth.signin' || authFlow === 'auth.register') {
        event.preventDefault();
        if (authFlow === 'auth.signin') this.openSignIn();
        else this.openRegister();
        return;
      }
    }

    if (
      !event.defaultPrevented &&
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey &&
      target instanceof Element
    ) {
      const anchor = target.closest<HTMLAnchorElement>('a[href]');
      if (
        anchor &&
        !anchor.target &&
        !anchor.hasAttribute('download') &&
        anchor.origin === window.location.origin
      ) {
        event.preventDefault();
        const url = new URL(anchor.href);
        if (anchor.matches('.brand[href="/"]')) {
          // Preserve the brand's explicit full reload, including during an outage.
          this.navigateHostRoute(url.href);
        } else if (url.pathname === '/auth/logout') {
          if (!this.systemOutage()) void this.signOut();
        } else if (!this.systemOutage()) {
          this.navigateUiPage(`${url.pathname}${url.search}${url.hash}`);
        }
        return;
      }
    }

    this.closeMenus();
  }

  @HostListener('window:popstate')
  protected handlePopState(): void {
    if (this.workspaceRecoveryGate()) {
      window.history.replaceState(window.history.state, '', this.pagePath());
      return;
    }
    const targetIndex = window.history.state?.__manatosUiIndex;
    const destination = window.location.pathname + window.location.search + window.location.hash;
    const restoring = this.restoringHistoryMove;
    this.restoringHistoryMove = null;
    if (restoring && restoring.revision === this.protectedNavigationRevision) {
      if (restoring.index !== targetIndex) {
        // Inner documentation history may contain unindexed entries between
        // indexed UI pages. Finish the same restoration before any exit check.
        const step =
          typeof targetIndex === 'number'
            ? restoring.index - targetIndex
            : Math.sign(restoring.offset);
        if (Math.sign(step) === Math.sign(restoring.offset)) {
          restoring.offset += step;
          this.restoringHistoryMove = restoring;
          window.history.go(step);
          return;
        }
      } else {
        restoring.resume(restoring.offset);
        return;
      }
    }
    const accepted = this.acceptingHistoryMove;
    this.acceptingHistoryMove = null;
    const leaving = this.pagePath() !== window.location.pathname;
    const matchesReplay =
      accepted !== null && accepted.index === targetIndex && accepted.destination === destination;
    const ownsReplay =
      matchesReplay &&
      accepted.revision === this.protectedNavigationRevision &&
      accepted.sessionGeneration === this.state.nativeRoot.sessionGeneration &&
      accepted.authGeneration === this.authGeneration;
    const replay =
      ownsReplay &&
      !accepted.resume &&
      (this.sessionStatus() === 'authenticated' ||
        (this.sessionStatus() === 'anonymous' &&
          !isUiProtectedPageRoute(
            resolveUiPageRoute(window.location.pathname, this.state.company),
          ))) &&
      !entrySaveBlocksClose(dirtyEntryInUiChain(this.state.context)?.state.entry) &&
      (accepted.discardApproval?.() === true || !this.entryHasUnsavedChanges());
    const abandonReplay = matchesReplay && (!ownsReplay || !!accepted.resume);
    const revision = ++this.protectedNavigationRevision;
    const guarded =
      (leaving || abandonReplay) &&
      !replay &&
      (abandonReplay ||
        this.entryHasUnsavedChanges() ||
        (this.sessionStatus() !== 'authenticated' && this.sessionStatus() !== 'anonymous') ||
        isUiProtectedPageRoute(resolveUiPageRoute(window.location.pathname, this.state.company)));
    if (guarded) {
      const sourceIndex = this.uiHistoryIndex;
      const sessionGeneration = this.state.nativeRoot.sessionGeneration;
      const delta = matchesReplay
        ? -accepted.offset
        : typeof targetIndex === 'number'
          ? sourceIndex - targetIndex
          : 0;
      const resume = (offset: number) => {
        if (
          revision !== this.protectedNavigationRevision ||
          sessionGeneration !== this.state.nativeRoot.sessionGeneration ||
          sourceIndex !== this.uiHistoryIndex
        )
          return;
        if (abandonReplay) {
          accepted.resume?.();
          return;
        }
        if (entrySaveBlocksClose(dirtyEntryInUiChain(this.state.context)?.state.entry)) return;
        this.navigateUiPage(destination, false, false, false, undefined, {
          index: offset ? targetIndex : null,
          offset: -offset,
          sourceIndex,
          sessionGeneration,
        });
      };
      if (delta) {
        // Restore the physical cursor before opening Pending Changes or ReSignIn.
        this.restoringHistoryMove = { index: sourceIndex, revision, offset: delta, resume };
        window.history.go(delta);
      } else {
        // Unindexed legacy/documentation entries cannot be traversed by a known delta.
        window.history.replaceState(
          { ...(window.history.state ?? {}), __manatosUiIndex: sourceIndex },
          '',
          this.pagePath(),
        );
        resume(0);
      }
      return;
    }
    if (typeof targetIndex === 'number') this.uiHistoryIndex = targetIndex;
    if (!leaving) return;
    this.reconcileListEntryNavigation(window.location.pathname);
    this.pagePath.set(window.location.pathname);
    this.syncNativePage();
    this.applyPageTitle();
  }

  /** A fresh ordinary Sign In defaults to Account, not a restored workspace. */
  private navigateAfterSignIn(): void {
    this.beginWorkspaceDiscovery(true);
  }

  private navigateOrdinaryAfterSignIn(): void {
    if (
      this.signedIn() &&
      !this.systemOutage() &&
      !this.pendingLogout &&
      !this.pendingProtectedPage &&
      !this.protectedSignInInFlight
    )
      this.navigateUiPage('/account');
  }

  /**
   * Header and recovery entry point.
   * Sign In orchestration belongs to shared.UI's Flow.
   */
  protected openSignIn(): void {
    if (this.systemOutage() || this.pendingLogout) return;

    this.closeMenus();
    if (this.sessionStatus() === 'interrupted') {
      this.tryOpenReSignInPopup();
      return;
    }
    void this.flows.run('auth.signin');
  }

  /**
   * Opens the shared registration popup at its method-selection tab.
   * Both registration steps belong to the same popup instance.
   */
  protected openRegister(): void {
    if (this.systemOutage()) return;
    this.closeMenus();
    void this.flows.run('auth.register');
  }

  protected openChangePassword(): void {
    if (this.systemOutage() || this.pendingLogout) return;
    this.closeMenus();
    if (this.sessionStatus() === 'interrupted') {
      this.tryOpenReSignInPopup();
      return;
    }
    if (!this.signedIn()) return;
    void this.flows.run('auth.changePassword');
  }

  protected openPreferences(): void {
    this.preferences().open();
  }

  protected savePreferences(theme: UiTheme): void {
    this.state.savePreferences(theme);
  }

  protected selectPlatform(platformId: string | null, approved = false): void {
    if (this.workspaceRecoveryGate()) return;
    this.closeMenus();
    if (this.state.platformSelectionLocked) return;
    if (
      this.systemOutage() ||
      (this.sessionStatus() !== 'authenticated' && this.sessionStatus() !== 'anonymous')
    )
      return;
    if (platformId === this.state.currentPlatformId) return;
    if (entrySaveBlocksClose(dirtyEntryInUiChain(this.state.context)?.state.entry)) return;
    if (!approved && this.entryHasUnsavedChanges()) {
      this.dirtyClose.requestExit(
        () => this.entryHasUnsavedChanges(),
        (_discarded, approval) => this.selectPlatform(platformId, approval?.() === true),
        this.surfaces,
        this.dirtyEntryPresentation(),
      );
      return;
    }
    this.state.selectPlatform(platformId);
  }

  protected setFontScalePercent(fontScalePercent: number): void {
    this.state.setFontScalePercent(fontScalePercent);
  }

  protected selectLanguage(language: string): void {
    this.closeMenus();
    this.state.selectLanguage(language);
  }

  protected selectNavigation(item: UiNavigationItem): void {
    if (this.workspaceRecoveryGate()) return;
    if (this.systemOutage()) return;
    this.closeMenus();

    if (item.action === 'open-preferences') {
      this.openPreferences();
      return;
    }

    // The metadata URL is the EJS0 host's route. This is a semantic command
    // in NG1, and must never be sent to the Angular page router.
    if (item.id === 'logout' || item.url === '/auth/logout') {
      void this.signOut();
      return;
    }

    if (item.url) this.navigateUiPage(item.url);
  }

  protected openDocumentation(): void {
    this.navigateUiPage('/documentation');
  }

  protected openDocumentationPopup(): void {
    const location =
      this.pageHost()?.getDocumentationLocation() ?? this.currentDocumentationLocation();
    this.documentationPopupManager.open(documentationPopupState(location, this.fontScalePercent()));
  }

  protected selectDeveloperItem(item: UiMenuItem): void {
    if (!this.debuggerAllowed()) return;
    this.closeMenus();

    if (item.id === 'debug-tools') {
      this.state.setDebuggerVisible(!this.state.debuggerVisible);
      return;
    }

    if (item.id === 'debug-diagnostics') {
      this.state.setDebugDiagnosticsVisible(!this.state.debugDiagnosticsVisible);
    }
  }

  protected setWorkspaceNavigationCollapsed(collapsed: boolean): void {
    this.state.setWorkspaceNavigationCollapsed(collapsed);
  }

  /**
   * Reveal a functional popup's CTX level in the EXISTING
   * main CTX Viewer.
   *
   * No new CTX tab, window or debugger is created.
   */
  /** Flow icon always selects the opening step, even if the debugger was foregrounded. */
  protected revealPopupFlowStep(stepPath: string): void {
    if (!this.debuggerAllowed() || this.state.context.getNode(stepPath) === null) return;
    this.popupDebuggerForeground.set(false);
    this.revealPopupContext(stepPath);
  }

  /** Page/Popup CTX navigation shares the same viewer operations.
   * Only Popup can toggle window foreground/background. */
  /** Inspect the actual active page owner, not its retained List ancestor. */
  private readonly activePageLevelPath = computed(() =>
    this.entryParentLevelPath() && this.entryPageRoute()
      ? `${this.entryParentLevelPath()}.level`
      : 'ctx.ui.level',
  );
  protected readonly pageFlowStepPath = computed(() => {
    const path = `${this.activePageLevelPath()}.flow`;
    return this.state.context.getNode(path) !== null ? path : null;
  });

  protected revealPageContext(): void {
    this.revealSurfaceContext(this.activePageLevelPath(), false);
  }
  protected revealPageFlowStep(stepPath: string): void {
    if (this.state.context.getNode(stepPath) !== null) this.revealSurfaceContext(stepPath, false);
  }

  protected revealPopupContext(path: string): void {
    this.revealSurfaceContext(path, true);
  }

  private revealSurfaceContext(path: string, popupWindow: boolean): void {
    if (!this.debuggerAllowed()) return;

    // The second click sends the debugger behind the popup.
    // Preserve its visibility, selected tab and selected CTX node.
    if (popupWindow && this.popupDebuggerForeground()) {
      this.popupDebuggerForeground.set(false);
      return;
    }

    if (this.state.context.getNode(path) === null) return;

    const view = this.state.debuggerState.ctxView('ctx');

    // Preserve existing expanded nodes while opening every ancestor
    // leading to the requested popup #level.
    const ancestors: string[] = ['ctx'];
    let current = 'ctx';

    for (const member of tokenizeContextPath(path)) {
      current = appendContextPathMember(current, member);
      ancestors.push(current);
    }

    this.state.debuggerState.updateCtxView('ctx', {
      selectedPath: path,
      expandedPaths: [...new Set([...view.expandedPaths, ...ancestors])],
    });

    // Always select the main viewer. Never use openCtxView(path).
    this.state.selectDebuggerView('ctx');
    this.state.setDebuggerVisible(true);
    if (popupWindow) this.popupDebuggerForeground.set(true);

    // A new token forces reveal even when the same popup is
    // requested repeatedly.
    this.debuggerRevealPath.set(path);
    this.debuggerRevealToken.update((value) => value + 1);
  }

  /** Field Tools requests enter through this privileged app boundary, not CTX mutation. */
  @HostListener('window:manatos:entry-inspect-ctx', ['$event'])
  protected inspectEntryField(event: Event): void {
    if (!this.debuggerAllowed() || !(event instanceof CustomEvent)) return;
    const path = (event.detail as { path?: unknown } | null)?.path;
    if (
      typeof path !== 'string' ||
      !/^ctx\.ui(?:\.level)+\.(?:(?:state\.fields|data\.current)(?:\.|\[)|data\.relatedCollections$)/.test(
        path,
      )
    )
      return;
    this.revealSurfaceContext(path, false);
  }

  protected setDebuggerVisible(visible: boolean): void {
    if (visible && !this.debuggerAllowed()) return;

    this.state.setDebuggerVisible(visible);

    if (!visible) this.popupDebuggerForeground.set(false);
  }

  protected selectDebuggerView(view: UiDebuggerMainView): void {
    this.state.selectDebuggerView(view);
  }

  protected saveDeveloperToolsWidth(width: number | null): void {
    this.state.saveDeveloperToolsWidth(width);
  }

  /** Only a confirmed session may enter an entity-backed List surface. */
  private readonly dirtyClose = new UiDirtyCloseCoordinator();
  private uiHistoryIndex = this.initializeUiHistory();
  private restoringHistoryMove: {
    index: number;
    revision: number;
    offset: number;
    resume: (offset: number) => void;
  } | null = null;
  private acceptingHistoryMove: {
    index: number;
    destination: string;
    offset: number;
    revision: number;
    sessionGeneration: number;
    authGeneration: number;
    discardApproval?: UiDiscardApproval;
    resume?: () => void;
  } | null = null;

  private initializeUiHistory(): number {
    const current = window.history.state;
    const index = typeof current?.__manatosUiIndex === 'number' ? current.__manatosUiIndex : 0;
    window.history.replaceState({ ...(current ?? {}), __manatosUiIndex: index }, '');
    return index;
  }

  private commitUiHistory(url: string, replace: boolean): void {
    if (!replace) this.uiHistoryIndex++;
    const value = { ...(window.history.state ?? {}), __manatosUiIndex: this.uiHistoryIndex };
    if (replace) window.history.replaceState(value, '', url);
    else window.history.pushState(value, '', url);
  }

  private entryHasUnsavedChanges(): boolean {
    return (
      dirtyEntryInUiChain(this.state.context) !== null ||
      this.configurationHost()?.hasUnsavedChanges() === true
    );
  }

  private dirtyEntryPresentation() {
    const language = this.state.currentLanguageId.toUpperCase() === 'EL' ? 'EL' : 'EN';
    const page = this.nativeEntryRuntime();
    const route = this.entryPageRoute();
    const presentation = entryPageDirtyClosePresentation(
      this.state.nativeRoot,
      language,
      page,
      (record, notice) => {
        if (
          page === this.nativeEntryRuntime() &&
          route?.recordId === 'new' &&
          this.pagePath() === route.path
        )
          this.openSavedEntryPage(route.entityKey, record, notice);
      },
    ) ?? { ownerLabel: resolveMetadataText('@UIS.UiConfiguration', language) };
    return {
      ...presentation,
      captureDiscardApproval: () => {
        const entryApproval = captureEntryDiscardApproval(this.state.context);
        const configuration = this.configurationHost();
        const configurationApproval = configuration?.hasUnsavedChanges()
          ? configuration.captureDiscardApproval()
          : undefined;
        return () =>
          entryApproval() &&
          (configurationApproval
            ? configuration === this.configurationHost() && configurationApproval()
            : this.configurationHost()?.hasUnsavedChanges() !== true);
      },
    };
  }

  /** Complete a follow-up Entry without rebuilding its still-mounted List ancestor. */
  protected navigateAccount(): void {
    this.closeMenus();
    if (this.sessionStatus() === 'interrupted') {
      this.tryOpenReSignInPopup();
      return;
    }
    if (this.signedIn() && this.accountIdentity()) this.navigateUiPage('/account');
  }

  protected openSavedEntryPage(
    entityKey: string,
    record: Readonly<Record<string, unknown>>,
    notice?: string,
    close = false,
  ): void {
    const page = this.nativeEntryRuntime();
    const route = this.entryPageRoute();
    if (
      !this.signedIn() ||
      !page?.isActive ||
      route?.recordId !== 'new' ||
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
    this.navigateUiPage(path, true, false, true, notice);
  }

  protected closeEntryPage(committed = false): void {
    const entry = this.entryPageRoute();
    if (!entry) return;
    this.navigateUiPage(
      entry.path === '/account' ? '/' : `/bo/${encodeURIComponent(entry.entityKey)}`,
      true,
      false,
      committed,
    );
  }

  private navigateHostRoute(url: string): void {
    this.dirtyClose.requestHostNavigation(
      url,
      window.location,
      () => this.entryHasUnsavedChanges(),
      this.surfaces,
      () => this.dirtyEntryPresentation(),
    );
  }

  @HostListener('window:beforeunload', ['$event'])
  protected protectUnsavedEntryOnUnload(event: BeforeUnloadEvent): void {
    this.dirtyClose.protectUnload(event, () => this.entryHasUnsavedChanges());
  }

  private navigateUiPage(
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
    if (this.workspaceRecoveryGate()) return;
    if (this.workspaceVerificationPending()) return;
    const traversal = this.restoringHistoryMove ?? this.acceptingHistoryMove;
    if (traversal) {
      const generation = this.state.nativeRoot.sessionGeneration;
      const authGeneration = this.authGeneration;
      traversal.resume = () => {
        if (
          generation === this.state.nativeRoot.sessionGeneration &&
          (!sessionChecked || authGeneration === this.authGeneration)
        )
          this.navigateUiPage(
            url,
            replace,
            approved,
            sessionChecked,
            initialSaveNotice,
            historyMove,
          );
      };
      return;
    }
    if (
      historyMove &&
      (historyMove.sourceIndex !== this.uiHistoryIndex ||
        historyMove.sessionGeneration !== this.state.nativeRoot.sessionGeneration)
    )
      return;
    const destination = new URL(url, window.location.origin);
    if (
      destination.origin !== window.location.origin ||
      (historyMove === undefined && !resolveUiPageRoute(destination.pathname, this.state.company))
    ) {
      this.navigateHostRoute(destination.href);
      return;
    }
    const exitApproved = typeof approved === 'function' ? approved() : approved;
    if (
      exitApproved &&
      destination.pathname !== this.pagePath() &&
      entrySaveBlocksClose(dirtyEntryInUiChain(this.state.context)?.state.entry)
    )
      return;
    if (
      !exitApproved &&
      destination.pathname !== this.pagePath() &&
      !(historyMove !== undefined && this.sessionStatus() === 'interrupted') &&
      this.entryHasUnsavedChanges()
    ) {
      this.dirtyClose.requestExit(
        () => this.entryHasUnsavedChanges(),
        (_discarded, approval, committed) =>
          this.navigateUiPage(
            url,
            replace,
            approval ?? false,
            committed === true,
            initialSaveNotice,
            historyMove,
          ),
        this.surfaces,
        this.dirtyEntryPresentation(),
      );
      return;
    }
    const target = destination;
    const protectedRoute = isUiProtectedPageRoute(
      resolveUiPageRoute(target.pathname, this.state.company),
    );
    if (
      !sessionChecked &&
      protectedRoute &&
      target.pathname === this.pagePath() &&
      this.sessionStatus() === 'interrupted' &&
      historyMove === undefined
    ) {
      this.tryOpenReSignInPopup();
      return;
    }
    if (
      !sessionChecked &&
      (protectedRoute || (historyMove !== undefined && this.sessionStatus() === 'interrupted')) &&
      target.pathname !== this.pagePath() &&
      this.currentIdentity() &&
      (this.sessionStatus() === 'authenticated' || this.sessionStatus() === 'interrupted')
    ) {
      const originalPath = this.pagePath();
      const revision = ++this.protectedNavigationRevision;
      const sessionGeneration = this.state.nativeRoot.sessionGeneration;
      const authGeneration = this.authGeneration;
      const ownsNavigation = () =>
        revision === this.protectedNavigationRevision &&
        this.pagePath() === originalPath &&
        this.state.nativeRoot.sessionGeneration === sessionGeneration;
      void (async () => {
        try {
          if (this.sessionStatus() === 'authenticated') {
            const owner = this.currentIdentity();
            if (!owner) return;
            const verification = await verifyUiProtectedNavigationSession(
              this.browserAuth,
              owner,
              this.state.authenticationMethod,
            );
            // A stale verification must not suspend or interrupt a newer authenticated session.
            if (
              !ownsNavigation() ||
              this.authGeneration !== authGeneration ||
              this.sessionStatus() !== 'authenticated'
            )
              return;
            if (verification.status === 'unverified') {
              this.blockForTransportFailure(verification.error);
              return;
            }
            if (verification.status === 'interrupted') this.interruptSession();
          }
          if (this.sessionStatus() === 'interrupted' && !(await this.awaitReSignIn())) return;
          if (!ownsNavigation() || !this.signedIn()) return;
          this.navigateUiPage(url, replace, approved, true, initialSaveNotice, historyMove);
        } catch (error) {
          if (ownsNavigation() && this.authGeneration === authGeneration)
            this.authNotice.set(this.sessionFailureNotice(error));
        }
      })();
      return;
    }
    if (
      historyMove !== undefined &&
      this.sessionStatus() !== 'authenticated' &&
      this.sessionStatus() !== 'anonymous'
    )
      return;
    if (protectedRoute && !this.signedIn()) {
      this.pendingProtectedPage = target.pathname + target.search + target.hash;
      if (this.pagePath() !== '/') this.navigateUiPage('/', true);
      if (this.sessionStatus() === 'anonymous') this.requestProtectedSignIn();
      return;
    }

    // A route transition closes only popup descendants first. The page-branch
    // owns child Entry and retained List disposal in canonical child-first order.
    // Native descendants close by exact parent identity in NgNativePageOwner.
    // Path-based legacy descendant traversal is forbidden on the new root.
    if (historyMove && typeof historyMove.index === 'number' && historyMove.offset) {
      this.acceptingHistoryMove = {
        index: historyMove.index,
        offset: historyMove.offset,
        destination: target.pathname + target.search + target.hash,
        revision: ++this.protectedNavigationRevision,
        sessionGeneration: this.state.nativeRoot.sessionGeneration,
        authGeneration: this.authGeneration,
        discardApproval: typeof approved === 'function' ? approved : undefined,
      };
      window.history.go(historyMove.offset);
      return;
    }
    ++this.protectedNavigationRevision;
    this.restoringHistoryMove = null;
    this.acceptingHistoryMove = null;
    this.reconcileListEntryNavigation(target.pathname);
    this.commitUiHistory(target.pathname + target.search + target.hash, replace);
    this.pagePath.set(target.pathname);
    this.syncNativePage(initialSaveNotice);
    this.closeMenus();
    this.applyPageTitle();
  }

  private requestProtectedSignIn(): void {
    if (
      !this.pendingProtectedPage ||
      !this.nativePageReady ||
      !this.surfaces.isNativeOwner(this.state.nativeRoot) ||
      this.nativePages.activeSurface?.isActive !== true ||
      this.protectedSignInInFlight ||
      this.sessionStatus() !== 'anonymous' ||
      this.systemOutage() ||
      this.pendingLogout
    )
      return;
    this.protectedSignInInFlight = true;
    void this.flows
      .run('auth.signin')
      .then(() => {
        // The Flow closes its popup before the List Host creates a root #level.
        if (this.workspaceRecoveryGate()) return;
        if (this.signedIn() && this.pendingProtectedPage) {
          const destination = this.pendingProtectedPage;
          this.pendingProtectedPage = null;
          this.navigateUiPage(destination);
        } else {
          this.pendingProtectedPage = null;
        }
      })
      .catch(() => {
        this.pendingProtectedPage = null;
      })
      .finally(() => {
        this.protectedSignInInFlight = false;
      });
  }

  private settleProtectedPageRequest(): void {
    if (this.workspaceRecoveryGate()) return;
    if (this.protectedSignInInFlight) return;
    if (this.pendingProtectedPage) {
      if (this.signedIn()) {
        const destination = this.pendingProtectedPage;
        this.pendingProtectedPage = null;
        this.navigateUiPage(destination, true);
      } else if (this.sessionStatus() === 'anonymous') {
        if (this.pagePath() !== '/') this.navigateUiPage('/', true);
        this.requestProtectedSignIn();
      }
    } else if (
      this.sessionStatus() === 'anonymous' &&
      isUiProtectedPageRoute(resolveUiPageRoute(this.pagePath(), this.state.company))
    ) {
      // A previously visible List lost its session; do not initiate Sign In automatically.
      this.navigateUiPage('/', true);
    }
  }

  private attachDocumentation(location: DocumentationLocation): void {
    this.pageHost()?.navigateDocumentation(location);

    if (!this.documentationPageActive()) this.navigateUiPage('/documentation');
  }

  private currentDocumentationLocation(): DocumentationLocation {
    const url = new URL(window.location.href);
    return {
      path: url.searchParams.get('doc') ?? '',
      anchor: url.hash.slice(1),
    };
  }

  private applyPageTitle(): void {
    const outage = this.systemOutage();
    const route = outage ? null : this.pageRoute();
    const title = outage
      ? this.multilingual().SystemUnavailableTitle
      : `${route ? uiPageTitle(route) : 'Page not found'} · ManatOS NG1`;
    if (document.title !== title) document.title = title;
  }

  private applyTheme(theme: UiTheme): void {
    document.documentElement.dataset.uiTheme = theme;

    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'lighter' ? '#557da9' : '#071a3d');
  }
}
