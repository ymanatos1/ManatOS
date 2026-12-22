/**
 * Step 15G1: the native alternative application owner for an eventual atomic
 * EJS1/NG1 cutover. An instance allocates ONE Ctx2UiRoot, never a legacy
 * ContextTreeRuntime or any mirror of its user/navigation/permissions.
 *
 * Only framework-independent ownership and application notifications live
 * here; existing UIS preferences, diagnostics, authorization and navigation
 * algorithms are reused. The running legacy ApplicationState is unchanged
 * until each frontend is migrated as a single owner in G2/G3.
 */
import {
  MANATOS_COMPANY,
  createRuntimeUserContext,
  resolvePlatform,
  isAuthorizedPlatformSelection,
  resolveAuthorizedPlatformId,
  resolveMetadataText,
  type CompanyInfo,
  type ManatOSRuntimeUserContext,
  type UiAuthenticationMethod,
  type MetadataLanguage,
  type SysPlatform,
} from '@manatos/shared/modern';
import type { Ctx2 } from '@manatos/shared/context2';
import { Ctx2UiRoot } from './ctx2-ui-root.js';
import { platformPolicyAffectedByRecord } from '../policies/platform-entry-policy.js';
import {
  assertUiBrowserSessionFresh,
  isUiBrowserSessionFresh,
  type UiBrowserAuthSession,
  type UiPlatformAuthorization,
} from '../browser/auth-client.js';
import { getUiPlatforms } from '../platform/ui-platform.js';
import { UiDiagnosticsRuntime } from '../diagnostics/ui-diagnostics-runtime.js';
import { UiDebuggerState } from '../debugger/debugger-ui-state.js';
import {
  UI_LANGUAGE_CATALOGUE,
  resolveUiLanguage,
  type UiLanguageDefinition,
} from '../multilingual/ui-language.js';
import {
  normalizeUiLanguage,
  UI_DOCUMENTATION_REMEMBERED_PAGE_LIMIT,
  UI_WINDOW_IDS,
  type UiTheme,
  type UiWindowPlacement,
  type UiDocumentationPopupEndurance,
} from '../preferences/ui-preferences.js';
import type { DocumentationLocation } from '../pages/documentation/documentation-browser.js';
import type { UiDebuggerMainView } from '../state/ui-tab-state.js';
import type { UiStateRuntime } from '../state/ui-state-runtime.js';
import type { ApplicationStateChange, UiMenuItem } from './application-contracts.js';

export type Ctx2ApplicationStateListener = (
  change: ApplicationStateChange,
  state: Ctx2ApplicationState,
) => void;

export class Ctx2ApplicationState {
  readonly company: CompanyInfo = MANATOS_COMPANY;
  readonly nativeRoot: Ctx2UiRoot;
  readonly context: Ctx2;
  readonly diagnostics: UiDiagnosticsRuntime;
  readonly debuggerState: UiDebuggerState;
  readonly #listeners = new Set<Ctx2ApplicationStateListener>();
  readonly #unsubscribeUiState: () => void;
  readonly #unsubscribePlatformLock: () => void;
  #previousPreferences: UiStateRuntime['preferences'];
  #disposed = false;
  #tabChangePending = false;
  #updatingRoot = false;
  #publishingVerifiedSession = false;
  #sessionExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  #accountRefreshPort: {
    read: () => Promise<UiBrowserAuthSession>;
    invalid: () => void;
    changed: () => void;
  } | null = null;
  #accountRefresh: { generation: number; pending: boolean } | null = null;

  constructor(
    readonly clientKind: string,
    readonly clientVersion: string,
    readonly uiState: UiStateRuntime,
    runtimeMode = 'development',
  ) {
    const platform = this.#storedPlatform(uiState.tab.platformId);
    this.diagnostics = new UiDiagnosticsRuntime(uiState);
    this.debuggerState = new UiDebuggerState(uiState);
    this.nativeRoot = new Ctx2UiRoot(
      {
        clientKind,
        clientVersion,
        company: this.company,
        currentPlatform: platform,
        runtimeMode,
        developerMode: runtimeMode === 'development',
      },
      this.diagnostics.expressionDiagnosticSink,
    );
    this.context = this.nativeRoot.context;
    let lastLock = this.platformSelectionLocked;
    const notifyLock = () => {
      if (this.#disposed) return;
      const locked = this.platformSelectionLocked;
      if (lastLock === locked) return;
      lastLock = locked;
      this.#emit('platformLock');
    };
    const stops = (['change', 'add', 'deleted', 'structure', 'batch'] as const).map((type) =>
      this.context.subscribe('ctx.ui', type, notifyLock, {
        async: true,
        label: 'native-ui:platform-selection-lock',
      }),
    );
    this.#unsubscribePlatformLock = () => stops.forEach((stop) => stop());
    this.nativeRoot.setLanguage(this.#language());
    this.#reconcilePreferredLanguage();
    this.#previousPreferences = uiState.preferences;
    this.#unsubscribeUiState = uiState.subscribe((change) => {
      if (this.#disposed) return;
      if (change === 'tab') {
        this.#handleTabChange();
        return;
      }
      if (change === 'preferences') {
        const next = uiState.preferences;
        const themeChanged = next.theme !== this.#previousPreferences.theme;
        const languageChanged = next.language !== this.#previousPreferences.language;
        const fontChanged = next.fontScalePercent !== this.#previousPreferences.fontScalePercent;
        this.#previousPreferences = next;
        if (themeChanged || fontChanged) this.#emit('preferences');
        if (languageChanged) {
          if (this.#reconcilePreferredLanguage()) return;
          this.nativeRoot.setLanguage(this.#language());
          // Language is a presentation change, including localized navigation.
          // Do not publish a second navigation event or retire its diagnostics.
          this.#emit('language');
        }
        return;
      }
      if (change === 'browser') this.#emit('uiState');
    });
  }

  #assertActive(): void {
    if (this.#disposed) throw new Error('Native application state disposed');
  }
  #language(): MetadataLanguage {
    return resolveUiLanguage(
      UI_LANGUAGE_CATALOGUE,
      this.uiState.preferences.language,
    ).id.toUpperCase() as MetadataLanguage;
  }
  #reconcilePreferredLanguage(): boolean {
    const preferred = normalizeUiLanguage(this.uiState.preferences.language);
    if (UI_LANGUAGE_CATALOGUE.languages.some((lang) => lang.id === preferred)) return false;
    this.uiState.selectLanguage(UI_LANGUAGE_CATALOGUE.defaultLanguage);
    return true;
  }
  #storedPlatform(id: string | null): SysPlatform | null {
    const allowed = this.nativeRoot?.allowedPlatformIds ?? null;
    if (allowed !== null && !isAuthorizedPlatformSelection(allowed, id)) {
      const fallback = resolveAuthorizedPlatformId(allowed, id);
      if (id !== fallback) {
        this.uiState.recoverSeedable((current) => ({ ...current, platformId: fallback }));
      }
      id = fallback;
    }
    if (id === null) return null;
    const platform = this.company.platforms.find(
      (candidate) => candidate.enabled && candidate.id === id,
    );
    if (platform) return platform;
    const fallback = resolvePlatform(this.company);
    this.uiState.recoverSeedable((current) => ({
      ...current,
      platformId: fallback?.id ?? null,
    }));
    return fallback;
  }
  #handleTabChange(): void {
    // Viewer persistence can emit tab changes while a Page is retiring or
    // CTX2 is publishing. Neither may start another platform transition.
    if (this.#updatingRoot || !this.nativeRoot.isReady) {
      if (!this.#tabChangePending) {
        this.#tabChangePending = true;
        queueMicrotask(() => {
          if (!this.#tabChangePending) return;
          this.#tabChangePending = false;
          if (!this.#disposed && this.nativeRoot.isReady) this.#handleTabChange();
        });
      }
      return;
    }
    this.#tabChangePending = false;
    this.#updateRoot(() => this.#applyTabPlatform());
    this.#emit('uiState');
  }
  #updateRoot(work: () => void): void {
    const previous = this.#updatingRoot;
    this.#updatingRoot = true;
    try {
      work();
    } finally {
      this.#updatingRoot = previous;
    }
  }
  #applyTabPlatform(): void {
    if (this.nativeRoot.workspaceAuthorizationFrozen) return;
    const current = this.currentPlatformId;
    const allowed = this.nativeRoot.allowedPlatformIds;
    if (
      this.platformSelectionLocked &&
      (allowed === null || isAuthorizedPlatformSelection(allowed, current)) &&
      this.uiState.tab.platformId !== current
    ) {
      // Do not let a tab-state update bypass an editable Entry's lock.
      // Mandatory entitlement recovery still takes precedence over editing.
      this.uiState.recoverSeedable((tab) => ({ ...tab, platformId: current }));
      return;
    }
    const platform = this.#storedPlatform(this.uiState.tab.platformId);
    if ((platform?.id ?? null) === this.currentPlatformId) return;
    this.nativeRoot.selectPlatform(platform);
    this.diagnostics.clearNavigation();
    this.#emit('platform');
    this.#emit('runtime');
    this.#emit('navigation');
    // Reuse the verified session read when entering a platform with policy
    // extensions. The immediate local projection is still derived from defaults.
    if (
      !this.#publishingVerifiedSession &&
      this.nativeRoot.isReady &&
      this.nativeRoot.activePlatformPolicyId
    )
      this.refreshAccount();
  }
  #emit(change: ApplicationStateChange): void {
    for (const listener of this.#listeners) listener(change, this);
  }
  subscribe(listener: Ctx2ApplicationStateListener): () => void {
    this.#assertActive();
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  get platformSelectionLocked(): boolean {
    return this.nativeRoot.platformSelectionLocked;
  }

  /** None is selectable only when a signed-in user has multiple platforms. */
  get allowNonePlatformSelection(): boolean {
    const allowed = this.nativeRoot.allowedPlatformIds;
    return allowed === null || allowed.length > 1;
  }
  get accountOnly(): boolean {
    return this.nativeRoot.allowedPlatformIds?.length === 0;
  }
  get availablePlatforms() {
    const allowed = this.nativeRoot.allowedPlatformIds;
    return getUiPlatforms(this.#language()).filter(
      (platform) => allowed === null || allowed.includes(platform.id),
    );
  }
  /** A verified platform selection and its grants are published through the existing owner. */
  applyPlatformAuthorization(authorization: UiPlatformAuthorization): void {
    this.#assertActive();
    const { session, platformId } = authorization;
    assertUiBrowserSessionFresh(session);
    const expiresAt = session.expiresAt;
    const userGeneration = this.nativeRoot.userGeneration;
    // The full verified snapshot already includes all platform policy facts.
    // Do not request it again when this publication selects its platform.
    const previousPublication = this.#publishingVerifiedSession;
    this.#publishingVerifiedSession = true;
    try {
      this.applyAuthorizationContext(
        createRuntimeUserContext(session.user, session.user.permissions, 'sys', session.user),
        this.nativeRoot.authorizationGeneration,
        session.authMethod,
        session.clientFeatures,
        platformId,
        expiresAt,
      );
      // A synchronous observer must not cause an older publication to release
      // or expire a newer owner's session.
      if (
        this.nativeRoot.userGeneration !== userGeneration + 1 ||
        this.nativeRoot.userSessionExpiresAt !== expiresAt
      )
        throw new Error('The authentication session has changed.');
      // A very short-lived session may expire during synchronous publication.
      if (!isUiBrowserSessionFresh(expiresAt)) {
        this.setUserSession('expired');
        assertUiBrowserSessionFresh(session);
      }
    } finally {
      this.#publishingVerifiedSession = previousPublication;
    }
  }
  /** Existing host session endpoint and confirmed-session-interruption callback (also used on local expiry). */
  configureAccountRefresh(
    read: () => Promise<UiBrowserAuthSession>,
    invalid: () => void,
    changed: () => void,
  ): void {
    this.#accountRefreshPort = { read, invalid, changed };
    this.#observeAccountCommits();
  }

  #observeAccountCommits(): void {
    if (this.#accountRefreshPort && this.nativeRoot.preferenceOwnerId)
      this.nativeRoot.registerRecordChangeListener(
        this,
        (commit) => {
          if (
            (commit.kind === 'update' &&
              commit.entityKey === 'sys-users' &&
              commit.recordId === this.nativeRoot.preferenceOwnerId) ||
            platformPolicyAffectedByRecord(this.nativeRoot, commit.entityKey)
          )
            this.refreshAccount();
        },
        true,
      );
  }

  /** Refresh Account Fields and policy deltas from a verified full-session read. */
  refreshAccount(): void {
    const port = this.#accountRefreshPort;
    if (!port || this.#disposed || !this.nativeRoot.isReady) return;
    if (this.context.getNode('$user.session.status')?.getValue() !== 'active') return;
    const generation = this.nativeRoot.userGeneration;
    const owner = this.nativeRoot.preferenceOwnerId;
    if (!owner) return;
    if (this.#accountRefresh?.generation === generation) {
      this.#accountRefresh.pending = true;
      return;
    }
    const refresh = { generation, pending: false };
    this.#accountRefresh = refresh;
    const owns = () =>
      !this.#disposed &&
      this.nativeRoot.isReady &&
      generation === this.nativeRoot.userGeneration &&
      this.context.getNode('$user.session.status')?.getValue() === 'active';
    void Promise.resolve()
      .then(() => (owns() ? port.read() : null))
      .then((session) => {
        if (!session || !owns()) return;
        if (
          session.status !== 'authenticated' ||
          session.user.id !== owner ||
          session.authMethod !== this.authenticationMethod ||
          !isUiBrowserSessionFresh(session.expiresAt)
        ) {
          port.invalid();
          return;
        }
        // A newer commit or policy-platform switch requested another read.
        // Do not publish a snapshot that predates that request.
        if (refresh.pending) return;
        let changed = false;
        const authorizationGeneration = this.nativeRoot.authorizationGeneration;
        try {
          const user = createRuntimeUserContext(
            session.user,
            session.user.permissions,
            'sys',
            session.user,
          );
          this.#updateRoot(() => {
            changed = this.nativeRoot.refreshAccountFields(user, generation, true);
          });
        } catch {
          port.invalid();
          return;
        }
        if (changed) {
          this.#emit('runtime');
          if (authorizationGeneration !== this.nativeRoot.authorizationGeneration) {
            this.diagnostics.clearNavigation();
            this.#emit('navigation');
          }
          port.changed();
        }
      })
      .catch(() => {
        // A failed read does not replace a previously verified snapshot.
        // A later committed change to this User can retry through this same path.
      })
      .finally(() => {
        if (this.#accountRefresh !== refresh) return;
        this.#accountRefresh = null;
        if (refresh.pending) this.refreshAccount();
      });
  }

  get currentPlatformId(): string | null {
    this.#assertActive();
    return this.nativeRoot.currentPlatformId;
  }
  get currentPlatform(): SysPlatform | null {
    const id = this.currentPlatformId;
    return id === null ? null : resolvePlatform(this.company, id);
  }
  get navigation() {
    this.#assertActive();
    const navigation = this.nativeRoot.navigation;
    if (!this.accountOnly) return navigation;
    // Account-only sessions retain the existing personal/session actions,
    // not administration groups or business navigation without a platform.
    return {
      ...navigation,
      workspace: navigation.workspace.filter((item) =>
        ['account', 'preferences', 'logout'].includes(item.id),
      ),
    };
  }
  get platformNavigation() {
    return this.navigation.platform;
  }
  get primaryNavigation() {
    return this.navigation.primary;
  }
  get workspaceNavigation() {
    return this.navigation.workspace;
  }
  get currentLanguageId(): string {
    return resolveUiLanguage(UI_LANGUAGE_CATALOGUE, this.uiState.preferences.language).id;
  }
  get preferences() {
    return this.uiState.preferences;
  }
  // Existing UIS shell state continues to belong exclusively to UiStateRuntime.
  // These are direct call-throughs, not a CTX2 replica of preferences, the
  // debugger or documentation policy.
  get versionLabel(): string {
    return `v${this.clientVersion}.0.0`;
  }
  get tagline(): string {
    return resolveMetadataText(this.company.branding.tagline, this.#language());
  }
  get languages(): readonly UiLanguageDefinition[] {
    return UI_LANGUAGE_CATALOGUE.languages;
  }
  get currentLanguage(): UiLanguageDefinition {
    return resolveUiLanguage(UI_LANGUAGE_CATALOGUE, this.uiState.preferences.language);
  }
  get workspaceNavigationCollapsed(): boolean {
    return this.uiState.tab.shell.workspaceNavigationCollapsed;
  }
  get debuggerVisible(): boolean {
    return this.debuggerState.visible;
  }
  get debugDiagnosticsVisible(): boolean {
    return this.diagnostics.enabled;
  }
  get debugMenu(): readonly UiMenuItem[] {
    return [
      {
        id: 'debug-tools',
        label: 'Show/hide Debugging tools',
        icon: 'bi-tools',
        description: 'Show or hide the Debugging Tools dock',
        checked: this.debuggerVisible,
      },
      {
        id: 'debug-diagnostics',
        label: 'Show CTX errors/warnings',
        icon: 'bi-exclamation-triangle',
        description: 'Show CTX and expression warnings/errors as developer notifications',
        checked: this.debugDiagnosticsVisible,
        separatorBefore: true,
      },
    ];
  }
  get debuggerActiveView(): UiDebuggerMainView {
    return this.debuggerState.activeView;
  }
  get developerToolsWidth(): number | null {
    return this.debuggerState.browser.developerToolsWidth;
  }
  get globalCliDetached(): boolean {
    return this.uiState.preferencesDocument.endurance.globalCliDetached;
  }
  get globalCliFontScalePercent(): number {
    return this.uiState.preferencesDocument.endurance.globalCliFontScalePercent;
  }
  get globalCliWindowPlacement(): UiWindowPlacement | null {
    return this.uiState.windowPlacement(UI_WINDOW_IDS.globalCli);
  }
  get debuggerWindowPlacement(): UiWindowPlacement | null {
    return this.uiState.windowPlacement(UI_WINDOW_IDS.debugger);
  }
  get documentationWindowPlacement(): UiWindowPlacement | null {
    return this.uiState.documentationPopupEndurance?.placement ?? null;
  }
  get documentationPopupEndurance(): UiDocumentationPopupEndurance | null {
    return this.uiState.documentationPopupEndurance;
  }
  get documentationRememberedPages() {
    return this.uiState.documentationRememberedPages;
  }
  get cliHistory() {
    return this.uiState.cliHistory;
  }
  entityCapabilitiesFor(entityKey: string): Readonly<Record<string, boolean>> {
    this.#assertActive();
    return this.nativeRoot.entityCapabilitiesFor(entityKey);
  }
  /** Reads the canonical CTX2 $user member; this is not another stored value. */
  get authenticationMethod(): UiAuthenticationMethod | null {
    this.#assertActive();
    return this.nativeRoot.authenticationMethod;
  }
  /** Read the existing native projection at dispatch time, even if its timer is delayed. */
  get hasVerifiedSession(): boolean {
    return (
      this.nativeRoot.isReady &&
      !this.nativeRoot.workspaceOutageFrozen &&
      this.context.getNode('$user.session.status')?.getValue() === 'active' &&
      isUiBrowserSessionFresh(this.nativeRoot.userSessionExpiresAt)
    );
  }
  /** Read-only CTX2 projection of the trusted host session; no new session authority. */
  setUserSession(status: 'active' | 'expired' | 'unverified', expiresAt?: number | null): void {
    this.#assertActive();
    const expiry = expiresAt === undefined ? this.nativeRoot.userSessionExpiresAt : expiresAt;
    const next =
      status === 'active' && expiry !== null && expiry <= Date.now() ? 'expired' : status;
    const generation = this.nativeRoot.userGeneration;
    const changed = this.nativeRoot.setUserSession(next, expiry);
    this.#scheduleSessionExpiry();
    if (!changed) return;
    // Natural expiry belongs to the same host interruption path as a confirmed
    // expired Account response. Do not feed an explicit host interruption back
    // into itself, or interrupt a replacement published by a synchronous observer.
    if (
      status === 'active' &&
      next === 'expired' &&
      this.nativeRoot.userGeneration === generation &&
      this.nativeRoot.userSessionExpiresAt === expiry &&
      this.context.getNode('$user.session.status')?.getValue() === 'expired'
    )
      this.#accountRefreshPort?.invalid();
    this.#emit('runtime');
  }

  /** Replace the timer only after a successful publication of the native session. */
  #scheduleSessionExpiry(): void {
    if (this.#sessionExpiryTimer !== null) clearTimeout(this.#sessionExpiryTimer);
    this.#sessionExpiryTimer = null;
    const expiry = this.nativeRoot.userSessionExpiresAt;
    if (expiry === null || this.context.getNode('$user.session.status')?.getValue() !== 'active')
      return;
    const timer = setTimeout(
      () => {
        if (this.#disposed || this.#sessionExpiryTimer !== timer) return;
        this.#sessionExpiryTimer = null;
        if (
          !this.nativeRoot.isReady ||
          this.nativeRoot.userSessionExpiresAt !== expiry ||
          this.context.getNode('$user.session.status')?.getValue() !== 'active'
        )
          return;
        // A capped timer or a backwards clock adjustment is not an expiration.
        // Reevaluate the same absolute timestamp through the existing owner.
        this.setUserSession('active');
      },
      Math.max(0, Math.min(expiry - Date.now() + 1, 2_147_483_647)),
    );
    this.#sessionExpiryTimer = timer;
  }

  setRuntimeUser(
    user: ManatOSRuntimeUserContext | null,
    authenticationMethod?: UiAuthenticationMethod | null,
  ): void {
    this.#assertActive();
    const previousOwner = this.uiState.preferenceOwnerId;
    this.#updateRoot(() => this.nativeRoot.setUser(user, authenticationMethod));
    this.#scheduleSessionExpiry();
    this.#afterAuthorization(previousOwner);
  }
  /** The optional epoch protects A→B→A asynchronous responses. */
  applyAuthorizationContext(
    user: ManatOSRuntimeUserContext,
    generation = this.nativeRoot.authorizationGeneration,
    authenticationMethod?: UiAuthenticationMethod | null,
    clientFeatures?: Readonly<Record<string, boolean>>,
    platformId?: string | null,
    sessionExpiresAt?: number,
  ): void {
    this.#assertActive();
    const previousOwner = this.uiState.preferenceOwnerId;
    this.#updateRoot(() =>
      this.nativeRoot.applyAuthorization(
        user,
        generation,
        authenticationMethod,
        clientFeatures,
        sessionExpiresAt,
      ),
    );
    this.#scheduleSessionExpiry();
    if (platformId !== undefined) this.selectPlatform(platformId);
    this.#afterAuthorization(previousOwner);
  }
  #afterAuthorization(previousOwner: string | null): void {
    this.#observeAccountCommits();
    this.uiState.setPreferenceOwner(this.nativeRoot.preferenceOwnerId);
    if (this.uiState.preferenceOwnerId !== previousOwner) this.diagnostics.clear();
    this.diagnostics.clearNavigation();
    this.#emit('runtime');
    this.#emit('navigation');
  }
  selectPlatform(platformId: string | null): void {
    this.#assertActive();
    if (this.nativeRoot.workspaceAuthorizationFrozen || this.platformSelectionLocked) return;
    const platform =
      platformId === null || !platformId.trim()
        ? null
        : this.company.platforms.find(
            (candidate) => candidate.enabled && candidate.id === platformId,
          );
    if (platformId !== null && platformId.trim() && !platform) {
      throw new Error(`Unknown or disabled platform '${platformId}'.`);
    }
    const allowed = this.nativeRoot.allowedPlatformIds;
    if (allowed !== null && !isAuthorizedPlatformSelection(allowed, platform?.id ?? null)) return;
    if ((platform?.id ?? null) === this.currentPlatformId) return;
    this.uiState.updateSeedable((current) => ({
      ...current,
      platformId: platform?.id ?? null,
    }));
  }
  selectLanguage(language: string): void {
    this.#assertActive();
    const id = normalizeUiLanguage(language);
    if (UI_LANGUAGE_CATALOGUE.languages.some((item) => item.id === id))
      this.uiState.selectLanguage(id);
  }
  savePreferences(theme: UiTheme): void {
    this.uiState.saveTheme(theme);
  }
  setFontScalePercent(percent: number): void {
    this.uiState.saveFontScalePercent(percent);
  }
  adjustFontScale(delta: number): void {
    this.setFontScalePercent(this.preferences.fontScalePercent + delta);
  }
  setDebuggerVisible(visible: boolean): void {
    this.debuggerState.setVisible(visible);
  }
  setDebugDiagnosticsVisible(visible: boolean): void {
    this.diagnostics.setEnabled(visible);
  }
  selectDebuggerView(view: UiDebuggerMainView): void {
    this.debuggerState.selectView(view);
  }
  saveDeveloperToolsWidth(width: number | null): void {
    this.debuggerState.saveBrowserPreferences({ developerToolsWidth: width });
  }
  saveGlobalCliDetached(detached: boolean): void {
    this.uiState.saveGlobalCliDetached(detached);
  }
  saveGlobalCliFontScalePercent(percent: number): void {
    this.uiState.saveGlobalCliFontScalePercent(percent);
  }
  saveGlobalCliWindowPlacement(placement: UiWindowPlacement | null): void {
    this.uiState.saveWindowPlacement(UI_WINDOW_IDS.globalCli, placement);
  }
  saveDebuggerWindowPlacement(placement: UiWindowPlacement | null): void {
    this.uiState.saveWindowPlacement(UI_WINDOW_IDS.debugger, placement);
  }
  saveDocumentationWindowPlacement(placement: UiWindowPlacement | null): void {
    this.uiState.saveDocumentationPopupEndurance(placement ? { placement } : null);
  }
  saveDocumentationPopupEndurance(value: UiDocumentationPopupEndurance | null): void {
    this.uiState.saveDocumentationPopupEndurance(value);
  }
  rememberDocumentationPage(location: DocumentationLocation): void {
    const path = location.path.trim();
    if (!path) return;
    const anchor = location.anchor.trim();
    const next = [
      { path, anchor },
      ...this.uiState.documentationRememberedPages.filter(
        (page) => page.path !== path || page.anchor !== anchor,
      ),
    ].slice(0, UI_DOCUMENTATION_REMEMBERED_PAGE_LIMIT);
    this.uiState.saveDocumentationRememberedPages(next);
  }
  setWorkspaceNavigationCollapsed(collapsed: boolean): void {
    this.#assertActive();
    this.uiState.updateSeedable((current) => ({
      ...current,
      shell: { ...current.shell, workspaceNavigationCollapsed: collapsed },
    }));
  }
  destroy(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#sessionExpiryTimer !== null) clearTimeout(this.#sessionExpiryTimer);
    this.#unsubscribeUiState();
    this.#unsubscribePlatformLock();
    this.nativeRoot.dispose();
    this.diagnostics.destroy();
    this.uiState.destroy();
    this.#listeners.clear();
  }
}
