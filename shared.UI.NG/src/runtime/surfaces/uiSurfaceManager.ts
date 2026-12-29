import {
  Injectable,
  ViewContainerRef,
  signal,
  afterNextRender,
  inject,
  Injector,
  type ComponentRef,
  type Type,
} from '@angular/core';
import {
  Ctx2UiListRuntime,
  isUiOutageRecoveryPrompt,
  Ctx2UiEntryPageRuntime,
  Ctx2UiPopupRuntime,
  observeCtx2PopupExpressionErrors,
  createUiBrowserSurfaceResourcePort,
  observeUiPopupTrigger,
  uiEntryOpeningPurpose,
  type UiRelatedEntryOpening,
  type Ctx2UiRoot,
  type Ctx2UiSurfaceRuntime,
  type UiEntityInvocationOpening,
} from '@manatos/shared-ui';
import { NgNativePopupParents } from './ng-native-popup-parents';
import { bindNgNativeSemanticPopupOwner } from './ng-native-semantic-popup-owner';
import {
  type UiBusyRuntime,
  UiDirtyCloseCoordinator,
  entryDirtyClosePresentation,
  dirtyEntryInUiChain,
  type UiBusyPresentation,
  type UiLanguageDefinition,
  type UiPublicExternalAuthProvider,
  type UiSurfaceCloseReason,
  type UiSurfaceEventListener,
  type UiSurfaceHandle,
  type UiSurfaceOpenOptions,
  type UiPopupLevel,
  type UiSurfaceManager,
  type UiPopupExpressionWarning,
} from '@manatos/shared-ui';
import { SignInPopup } from '../../components/auth/SignInPopup';
import { RegisterPopup } from '../../components/auth/RegisterPopup';
import { ResetPasswordPopup } from '../../components/auth/ResetPasswordPopup';
import { ChangePasswordPopup } from '../../components/auth/ChangePasswordPopup';
import { PopupBase } from '../../components/common/popups/PopupBase';
import { AlertPopup } from '../../components/common/popups/AlertPopup';
import { ReadonlyObjectPopup } from '../../components/common/popups/ReadonlyObjectPopup';
import { ErrorPopup } from '../../components/common/popups/ErrorPopup';
import { ChangeReportPopup } from '../../components/common/change-report/ChangeReportPopup';
import { UnsavedChangesPopup } from '../../components/common/popups/UnsavedChangesPopup';
import { PopupContext } from '../../components/surfaces/PopupContext';
import { ListPopupHost } from '../../components/sys-bo/list/ListPopupHost';
import { EntryPopupHost } from '../../components/sys-bo/entry/EntryPopupHost';
import { UiTransientMenuCoordinator } from './TransientMenu';

/** Presentation inputs are obtained from the current NG host, never stored in CTX. */
export interface NgSurfacePresentation {
  readonly nativeRoot: Ctx2UiRoot | null;
  readonly busyRuntime: UiBusyRuntime;
  readonly debuggerAllowed: boolean;
  readonly debuggerForeground: boolean;
  readonly debuggerDocked: boolean;
  readonly debuggerDockWidth: number | null;
  readonly initialFontScalePercent: number;
  readonly languages: readonly UiLanguageDefinition[];
  readonly currentLanguage: UiLanguageDefinition | null;
  readonly outageRecoveryLanguage?: UiLanguageDefinition | null;
  readonly entityCapabilitiesFor?:
    ((entityKey: string) => Readonly<Record<string, boolean>>) | null;
  readonly externalProvidersLoader: (() => Promise<readonly UiPublicExternalAuthProvider[]>) | null;
  readonly signInHandler: ((identity: string, password: string) => Promise<void>) | null;
}

/** UI-only output callbacks; business decisions remain outside this handler. */
export interface NgSurfacePresentationEvents {
  fontScaleChanged(percent: number): void;
  languageSelected(language: string): void;
  debuggerRequested(levelPath: string): void;
  flowDebuggerRequested(stepPath: string): void;
  opened(): void;
  closed(): void;
  externalProviderRequested(provider: string): void;
}

type NgPopupComponent = PopupBase;

type SurfaceEntry = {
  readonly ref: ComponentRef<NgPopupComponent>;
  readonly popup: PopupContext;
  readonly levelPath: string;
  readonly name: string;
  readonly unsubscribeOutputs: Array<() => void>;
  readonly nativeParent?: Ctx2UiSurfaceRuntime;
  readonly nativeRuntime?: Ctx2UiPopupRuntime;
};

/**
 * Angular-only registry and presentation owner for semantic popup surfaces.
 * Caller-facing code never imports or constructs an individual popup.
 * Each instance owns one Angular component with a registered CTX2 Popup runtime.
 * There is no cross-session or static process-global instance.
 */
@Injectable()
export class NgUiSurfaceManager implements UiSurfaceManager {
  private readonly injector = inject(Injector);
  private readonly transientMenus = inject(UiTransientMenuCoordinator);
  private readonly definitions = new Map<string, Type<NgPopupComponent>>([
    ['auth.signin', SignInPopup],
    ['auth.register', RegisterPopup],
    ['auth.resetPassword', ResetPasswordPopup],
    ['auth.changePassword', ChangePasswordPopup],
    ['message.alert', AlertPopup],
    ['semantic.readonlyObject', ReadonlyObjectPopup],
    ['message.error', ErrorPopup],
    ['semantic.changeReport', ChangeReportPopup],
    ['semantic.workspaceRecovery', ChangeReportPopup],
    ['semantic.unsavedChanges', UnsavedChangesPopup],
  ]);
  private readonly entries: SurfaceEntry[] = [];
  private readonly shownExpressionWarnings = new Set<string>();
  private readonly entryClose = new UiDirtyCloseCoordinator();
  private readonly entryCreators: Array<{
    readonly ref: ComponentRef<EntryPopupHost>;
    readonly levelPath: string;
    readonly dispose: () => void;
    readonly nativeRuntime?: Ctx2UiEntryPageRuntime;
    readonly nativeParent?: Ctx2UiSurfaceRuntime;
  }> = [];
  private readonly listSelectors: Array<{
    readonly ref: ComponentRef<ListPopupHost>;
    readonly levelPath: string;
    readonly dispose: () => void;
    readonly nativeRuntime?: Ctx2UiListRuntime;
    readonly nativeParent?: Ctx2UiSurfaceRuntime;
  }> = [];
  private nativeParents: NgNativePopupParents | null = null;
  private popupTrigger: ReturnType<typeof observeUiPopupTrigger> | null = null;
  private outlet: ViewContainerRef | null = null;
  private presentation: NgSurfacePresentation | null = null;
  /** Trigger specialized child popups when host debugger/language presentation changes. */
  readonly popupPresentationRevision = signal(0);
  private events: NgSurfacePresentationEvents | null = null;

  attach(outlet: ViewContainerRef, events: NgSurfacePresentationEvents): void {
    if (this.outlet && this.outlet !== outlet) throw new Error('Surfaces host already attached.');
    this.outlet = outlet;
    this.events = events;
    this.popupTrigger ??= observeUiPopupTrigger(document, (path) => {
      const owner = this.presentation?.nativeRoot?.context.getNode(path);
      return owner?.getNode('.control.host')?.getValue() === 'page' ? owner : null;
    });
  }

  configure(presentation: NgSurfacePresentation): void {
    const nativeRoot = presentation.nativeRoot;
    if (!nativeRoot) throw new Error('Angular Popup manager requires a CTX2 root');
    if (
      this.presentation &&
      this.presentation.nativeRoot !== nativeRoot &&
      (this.entries.length || this.entryCreators.length || this.listSelectors.length)
    ) {
      throw new Error('Cannot replace Angular Popup context while surfaces remain mounted');
    }
    if (this.nativeParents?.root !== nativeRoot) {
      this.nativeParents?.dispose();
      this.nativeParents = new NgNativePopupParents(nativeRoot);
    }
    this.presentation = presentation;
    this.popupPresentationRevision.update((revision) => revision + 1);
    // Authorization reconfiguration also retires physically attached, stale
    // native owners. Never assume an identical path represents the same owner.
    for (const entry of [...this.entries]) {
      if (entry.nativeRuntime && !entry.popup.isCurrent) this.closeEntry(entry, 'host');
    }
    for (const entry of this.entries) this.applyInputs(entry.ref);
    for (const entry of this.entryCreators) {
      entry.ref.setInput(
        'language',
        presentation.currentLanguage?.id?.toLowerCase() === 'el' ? 'EL' : 'EN',
      );
      entry.ref.setInput('debuggerForeground', presentation.debuggerForeground);
      entry.ref.setInput('debuggerAllowed', presentation.debuggerAllowed);
      entry.ref.setInput('debuggerDocked', presentation.debuggerDocked);
      entry.ref.setInput('debuggerDockWidth', presentation.debuggerDockWidth);
      entry.ref.setInput('currentLanguage', presentation.currentLanguage);
      entry.ref.setInput(
        'permissions',
        presentation.entityCapabilitiesFor?.(entry.ref.instance.entityKey()) ?? {},
      );
      entry.ref.setInput('languages', presentation.languages);
    }
    for (const entry of this.listSelectors) {
      entry.ref.setInput(
        'language',
        presentation.currentLanguage?.id?.toLowerCase() === 'el' ? 'EL' : 'EN',
      );
      entry.ref.setInput('debuggerForeground', presentation.debuggerForeground);
      entry.ref.setInput('debuggerAllowed', presentation.debuggerAllowed);
      entry.ref.setInput('debuggerDocked', presentation.debuggerDocked);
      entry.ref.setInput('debuggerDockWidth', presentation.debuggerDockWidth);
      entry.ref.setInput('currentLanguage', presentation.currentLanguage);
      entry.ref.setInput('languages', presentation.languages);
    }
  }

  /** Native Entry/Page owners must register their actual physical instances.
   * A matching path alone never authorizes opening a nested Popup. */
  isNativeOwner(root: Ctx2UiRoot): boolean {
    return this.presentation?.nativeRoot === root && this.nativeParents?.root === root;
  }

  registerNativeSurface(root: Ctx2UiRoot, surface: Ctx2UiSurfaceRuntime): () => void {
    if (!this.isNativeOwner(root)) throw new Error('Foreign Angular native Popup owner');
    return this.nativeParents!.register(surface);
  }

  /** Direct feature popups (for example Storage Wizard) reuse the exact same
   * native semantic owner binding as popups opened by this manager. No second
   * CTX tree, anonymous parent or path-derived authorization is permitted. */
  nativePopupBinding(root: Ctx2UiRoot): {
    readonly parent: Ctx2UiSurfaceRuntime;
    readonly bind: (
      runtime: Ctx2UiPopupRuntime,
      onRetired: () => void,
    ) => ReturnType<typeof bindNgNativeSemanticPopupOwner>;
    readonly closeChildren: (surface: Ctx2UiSurfaceRuntime) => void;
  } {
    if (!this.isNativeOwner(root) || !this.nativeParents)
      throw new Error('Native Angular feature Popup has no current root');
    const parents = this.nativeParents;
    const parent = parents.requireDeepestAvailable();
    return {
      parent,
      bind: (runtime, onRetired) =>
        bindNgNativeSemanticPopupOwner(root, parent, runtime, parents, onRetired),
      closeChildren: (surface) => this.closeNativeChildren(root, surface),
    };
  }

  /** Exact registered physical Entry required for private nested editors. */
  isNativeSurfaceCurrent(root: Ctx2UiRoot, surface: Ctx2UiSurfaceRuntime): boolean {
    return this.isNativeOwner(root) && this.nativeParents?.isCurrent(surface) === true;
  }

  /** Reuse normal popup UI tools for specialized editors; keep credentials private. */
  popupPresentation(): Pick<
    NgSurfacePresentation,
    | 'languages'
    | 'currentLanguage'
    | 'debuggerAllowed'
    | 'debuggerForeground'
    | 'debuggerDocked'
    | 'debuggerDockWidth'
    | 'initialFontScalePercent'
  > | null {
    const active = this.presentation;
    return active
      ? {
          languages: active.languages,
          currentLanguage: active.currentLanguage,
          debuggerAllowed: active.debuggerAllowed,
          debuggerForeground: active.debuggerForeground,
          debuggerDocked: active.debuggerDocked,
          debuggerDockWidth: active.debuggerDockWidth,
          initialFontScalePercent: active.initialFontScalePercent,
        }
      : null;
  }
  requestPopupLanguage(language: string): void {
    this.events?.languageSelected(language);
  }
  requestPopupDebugger(path: string): void {
    this.events?.debuggerRequested(path);
  }

  withBusy<T>(operation: () => Promise<T>, presentation: UiBusyPresentation = {}): Promise<T> {
    const busy = this.presentation?.busyRuntime;
    if (!busy) throw new Error('UI busy runtime is not configured.');
    return busy.run(operation, presentation);
  }

  open(name: string, invocation: UiSurfaceOpenOptions = {}): UiSurfaceHandle {
    this.popupTrigger?.clear();
    this.transientMenus.dismiss();
    const config = this.presentation;
    const nativeRoot = config?.nativeRoot ?? null;
    const componentType = this.definitions.get(name);
    const outlet = this.outlet;
    if (!componentType) throw new Error(`Unknown UI surface: ${name}`);
    if (!outlet || !config || !nativeRoot) throw new Error('UI Surfaces host is not ready.');
    const parents = this.nativeParents;
    const parent = parents?.requireDeepestAvailable();
    if (!parents || !parent)
      throw new Error('Native semantic Popup has no registered physical parent');

    const ref = outlet.createComponent(componentType);
    const element = ref.location.nativeElement as HTMLElement;
    if (isUiOutageRecoveryPrompt(name, invocation))
      element.setAttribute('data-outage-recovery', '');
    const subscriptions: Array<() => void> = [];
    let entry: SurfaceEntry | null = null;
    try {
      this.applyInputs(ref);
      ref.setInput('nativeParent', parent);
      ref.setInput('nativeOwnerBinder', (runtime: Ctx2UiPopupRuntime, onRetired: () => void) =>
        bindNgNativeSemanticPopupOwner(nativeRoot, parent, runtime, parents, onRetired),
      );
      ref.setInput('nativeCloseChildren', (surface: Ctx2UiSurfaceRuntime) =>
        this.closeNativeChildren(nativeRoot, surface),
      );
      if (ref.instance instanceof PopupBase) {
        this.bindPopupOutputs(ref.instance, subscriptions);
      }
      // Subscribe before opening so a synchronous close cannot be lost.
      const closed = ref.instance.closed.subscribe(() => {
        if (entry) this.release(entry);
      });
      subscriptions.push(() => closed.unsubscribe());

      ref.changeDetectorRef.detectChanges();
      const popup = ref.instance.open(invocation);
      const nativeRuntime = popup.nativeRuntime;
      if (!nativeRuntime || !popup.isCurrent)
        throw new Error('Native semantic Popup retired during Angular mount');
      entry = {
        ref,
        popup,
        levelPath: popup.levelPath,
        name,
        unsubscribeOutputs: subscriptions,
        nativeRuntime,
        nativeParent: parent,
      };
      this.entries.push(entry);
      subscriptions.push(
        observeCtx2PopupExpressionErrors(
          nativeRoot.context,
          nativeRuntime.surface.level,
          (warning) => this.showExpressionWarning(warning, popup),
        ),
      );
      const ownedEntry = entry;
      // afterNextRender happens after the caller receives its handle and
      // subscribes, and after Angular has committed the popup's DOM.
      afterNextRender(
        () => {
          if (this.entries.includes(ownedEntry) && popup.isCurrent) popup.notifyShown();
        },
        { injector: this.injector },
      );
      return {
        name,
        levelPath: popup.levelPath,
        instanceId: popup.level().control.instanceId,
        isOpen: (): boolean => this.entries.includes(ownedEntry) && popup.isCurrent,
        setBusy: (value: boolean): void => {
          if (this.entries.includes(ownedEntry) && popup.isCurrent) popup.setBusy(value);
        },
        setNotice: (value: string | null, tone?: 'info' | 'danger'): void => {
          if (this.entries.includes(ownedEntry) && popup.isCurrent) popup.setNotice(value, tone);
        },
        readSignInCredentials: () =>
          this.entries.includes(ownedEntry) && popup.isCurrent && ref.instance instanceof PopupBase
            ? ref.instance.readSignInCredentials()
            : null,
        readRegisterCredentials: () =>
          this.entries.includes(ownedEntry) && popup.isCurrent && ref.instance instanceof PopupBase
            ? ref.instance.readRegisterCredentials()
            : null,
        readResetPasswordCredentials: () =>
          this.entries.includes(ownedEntry) && popup.isCurrent && ref.instance instanceof PopupBase
            ? ref.instance.readResetPasswordCredentials()
            : null,
        readChangePasswordCredentials: () =>
          this.entries.includes(ownedEntry) && popup.isCurrent && ref.instance instanceof PopupBase
            ? ref.instance.readChangePasswordCredentials()
            : null,
        setResource: (resource: string, value: unknown): void => {
          if (!this.entries.includes(ownedEntry) || !popup.isCurrent) return;
          popup.setResource(resource, value);
        },
        setResourceStatus: (
          resource: string,
          status: 'idle' | 'loading' | 'ready' | 'error',
          error: string | null = null,
        ): void => {
          if (!this.entries.includes(ownedEntry) || !popup.isCurrent) return;
          popup.setResourceStatus(resource, status, error);
        },
        onEvent(listener: UiSurfaceEventListener<UiPopupLevel>): () => void {
          return popup.onSurfaceEvent(listener);
        },
        close: (reason: UiSurfaceCloseReason = 'flow'): void => {
          if (!this.entries.includes(ownedEntry)) return;
          this.closeEntry(ownedEntry, reason);
        },
      };
    } catch (error) {
      for (const unsubscribe of subscriptions) {
        try {
          unsubscribe();
        } catch {
          /* Keep original opening error. */
        }
      }
      // If opening failed after CTX creation, Angular host teardown performs cleanup.
      try {
        ref.destroy();
      } catch {
        /* Keep original opening error. */
      }
      throw error;
    }
  }

  /** List popup owns no second popup runtime: ListPageHost publishes the child #level. */
  openListSelector(
    entityKey: string,
    parentLevelPath: string,
    onSelected: (ids: readonly string[]) => Promise<boolean>,
    invocation: UiEntityInvocationOpening = {
      purpose: 'select',
      behavior: { selection: 'single' },
    },
  ): { close(): void; isOpen(): boolean } {
    this.popupTrigger?.clear();
    if (
      invocation.purpose !== 'select' ||
      (invocation.behavior?.selection !== 'single' && invocation.behavior?.selection !== 'multiple')
    )
      throw new Error('Invalid record selector invocation');
    this.transientMenus.dismissAll();
    const outlet = this.outlet;
    const config = this.presentation;
    if (!outlet || !config) throw new Error('UI Surfaces host is not ready.');
    if (!/^ctx\.ui(?:\.level)+$/.test(parentLevelPath))
      throw new Error('Invalid List parent Surface.');
    const root = config.nativeRoot;
    if (!root) throw new Error('Native List Popup requires a CTX2 root');
    if (config.entityCapabilitiesFor?.(entityKey)?.read !== true)
      throw new Error('Native List selection requires an explicit entity read grant');
    const nativeParent = this.nativeParents?.requireAvailable(parentLevelPath);
    if (!nativeParent) throw new Error('Native List Popup requires a registered parent');

    const ref = outlet.createComponent(ListPopupHost);
    const levelPath = `${parentLevelPath}.level`;
    const off: Array<() => void> = [];
    const created: { runtime: Ctx2UiListRuntime | null } = { runtime: null };
    let entry: (typeof this.listSelectors)[number] | null = null;
    let selecting = false;
    const isOpen = (): boolean => {
      if (!entry || !this.listSelectors.includes(entry)) return false;
      const runtime = created.runtime;
      const parent = nativeParent;
      return (
        !!runtime &&
        runtime.isActive &&
        !!parent &&
        parent.isActive &&
        root.isReady &&
        root.context.getNode(levelPath) === runtime.surface.level &&
        root.context.getNode(parentLevelPath) === parent.level &&
        parent.level.getChild('level') === runtime.surface.level
      );
    };
    const dispose = (): void => {
      if (!entry || !this.listSelectors.includes(entry)) return;
      this.listSelectors.splice(this.listSelectors.indexOf(entry), 1);
      // Native children retire through their *physical* owner. A path-only
      // descendant scan here could close a different surface after reuse.
      for (const unsubscribe of off) {
        try {
          unsubscribe();
        } catch {
          /* continue independent cleanup */
        }
      }
      try {
        ref.destroy();
      } finally {
        try {
          created.runtime?.dispose();
        } finally {
          this.events?.closed();
        }
      }
    };
    try {
      created.runtime = new Ctx2UiListRuntime(
        root,
        entityKey,
        createUiBrowserSurfaceResourcePort(fetch, () => root.currentPlatformId),
        { host: 'popup', parent: nativeParent, invocation },
      );
      const selected = ref.instance.selected.subscribe((ids) => {
        if (selecting || !isOpen()) return;
        selecting = true;
        ref.instance.setSelecting(true);
        void Promise.resolve()
          .then(() => (isOpen() ? onSelected(ids) : false))
          .then((accepted) => {
            if (!isOpen()) return;
            if (accepted) dispose();
            else ref.instance.selectionRejected();
          })
          .catch(() => {
            if (isOpen()) ref.instance.selectionRejected();
          })
          .finally(() => {
            selecting = false;
            if (isOpen()) ref.instance.setSelecting(false);
          });
      });
      const dismissed = ref.instance.dismissed.subscribe(() => {
        if (isOpen()) dispose();
      });
      const retired = ref.instance.ownerRetired.subscribe(() => dispose());
      const debuggerRequest = ref.instance.debuggerRequested.subscribe((path) => {
        if (isOpen()) this.events?.debuggerRequested(path);
      });
      const languageRequest = ref.instance.languageSelected.subscribe((id) => {
        if (isOpen()) this.events?.languageSelected(id);
      });
      off.push(
        () => selected.unsubscribe(),
        () => dismissed.unsubscribe(),
        () => retired.unsubscribe(),
        () => debuggerRequest.unsubscribe(),
        () => languageRequest.unsubscribe(),
      );
      ref.setInput('nativeRoot', root);
      ref.setInput('nativeRuntime', created.runtime);
      ref.setInput('nativeParent', nativeParent);
      ref.setInput('entityKey', entityKey);
      ref.setInput('parentLevelPath', parentLevelPath);
      ref.setInput('language', config.currentLanguage?.id?.toLowerCase() === 'el' ? 'EL' : 'EN');
      ref.setInput('debuggerForeground', config.debuggerForeground);
      ref.setInput('debuggerAllowed', config.debuggerAllowed);
      ref.setInput('debuggerDocked', config.debuggerDocked);
      ref.setInput('debuggerDockWidth', config.debuggerDockWidth);
      ref.setInput('currentLanguage', config.currentLanguage);
      ref.setInput('languages', config.languages);
      ref.setInput('initialFontScalePercent', config.initialFontScalePercent);
      entry = {
        ref,
        levelPath,
        dispose,
        ...(created.runtime && nativeParent
          ? { nativeRuntime: created.runtime, nativeParent }
          : {}),
      };
      this.listSelectors.push(entry);
      ref.changeDetectorRef.detectChanges();
      if (!isOpen()) throw new Error('List Popup owner retired during Angular mounting');
      this.events?.opened();
      return { close: dispose, isOpen };
    } catch (error) {
      if (entry && this.listSelectors.includes(entry))
        this.listSelectors.splice(this.listSelectors.indexOf(entry), 1);
      for (const unsubscribe of off) {
        try {
          unsubscribe();
        } catch {
          /* keep original mount error */
        }
      }
      try {
        ref.destroy();
      } catch {
        /* keep original mount error */
      }
      try {
        created.runtime?.dispose();
      } catch {
        /* keep original mount error */
      }
      throw error;
    }
  }

  canReadEntity(entityKey: string): boolean {
    return this.presentation?.entityCapabilitiesFor?.(entityKey).read === true;
  }

  canCreateEntity(entityKey: string): boolean {
    return this.presentation?.entityCapabilitiesFor?.(entityKey).create === true;
  }

  /** One generic Entry Popup host under one physical CTX2 owner.
   * The manager creates the only physical native Entry, not the Angular Host. */
  openEntry(
    entityKey: string,
    parentLevelPath: string,
    mode: 'create' | 'view' | 'edit',
    recordId: string,
    onCreated: (record: Readonly<Record<string, unknown>>) => Promise<boolean> = async () => false,
    invocation: UiEntityInvocationOpening = {},
  ): { close(): void; isOpen(): boolean } {
    this.transientMenus.dismiss();
    if ((mode === 'create') !== (recordId === 'new'))
      throw new Error('Entry mode and record identifier do not match.');
    if (recordId !== 'new' && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(recordId))
      throw new Error('Invalid related Entry id.');
    const outlet = this.outlet;
    const config = this.presentation;
    if (!outlet || !config) throw new Error('UI Surfaces host is not ready.');
    const root = config.nativeRoot;
    if (!root) throw new Error('Native Entry Popup requires a CTX2 root');
    const permissions = config.entityCapabilitiesFor?.(entityKey) ?? {};
    if (mode !== 'create' && permissions.read !== true)
      throw new Error('Entry view not authorized.');
    if (mode === 'create' && permissions.create !== true)
      throw new Error('Entry creation not authorized.');
    if (!/^ctx\.ui(?:\.level)+$/.test(parentLevelPath))
      throw new Error('Invalid Entry parent Surface.');
    const parent = this.nativeParents?.requireAvailable(parentLevelPath);
    if (!parent) throw new Error('Native Entry Popup requires a registered physical parent');
    const triggerRect = this.popupTrigger?.take(parent.level) ?? null;

    const levelPath = `${parentLevelPath}.level`;
    const generation = root.sessionGeneration;
    const created: { runtime: Ctx2UiEntryPageRuntime | null } = { runtime: null };
    let ref: ComponentRef<EntryPopupHost> | null = null;
    const off: Array<() => void> = [];
    let entry: (typeof this.entryCreators)[number] | null = null;
    let selecting = false;
    const isOpen = (): boolean => {
      if (!entry || !this.entryCreators.includes(entry)) return false;
      const runtime = created.runtime;
      return (
        root.isReady &&
        root.sessionGeneration === generation &&
        !!parent &&
        this.nativeParents?.isCurrent(parent) === true &&
        !!runtime?.isActive &&
        root.context.getNode(levelPath) === runtime.surface.level &&
        root.context.getNode(parentLevelPath) === parent.level &&
        parent.level.getChild('level') === runtime.surface.level
      );
    };
    const dispose = (): void => {
      if (!entry || !this.entryCreators.includes(entry)) return;
      this.entryCreators.splice(this.entryCreators.indexOf(entry), 1);
      let firstError: unknown;
      // Release the exact owner's children BEFORE tearing down its Angular
      // presentation. Never traverse reused descendant paths under CTX2.
      try {
        if (created.runtime) this.closeNativeChildren(root, created.runtime.surface);
      } catch (error) {
        firstError ??= error;
      }
      for (const unsubscribe of off) {
        try {
          unsubscribe();
        } catch (error) {
          firstError ??= error;
        }
      }
      try {
        ref?.destroy();
      } catch (error) {
        firstError ??= error;
      }
      try {
        created.runtime?.dispose();
      } catch (error) {
        firstError ??= error;
      }
      try {
        this.events?.closed();
      } catch (error) {
        firstError ??= error;
      }
      if (firstError !== undefined) throw firstError;
    };
    try {
      created.runtime = new Ctx2UiEntryPageRuntime(root, entityKey, undefined, {
        parent,
        host: 'popup',
        invocation: { ...invocation, purpose: mode, recordId },
        permissions,
        resourcePort: createUiBrowserSurfaceResourcePort(fetch, () => root.currentPlatformId),
        enableCreate: permissions.create === true,
        enableUpdate: mode !== 'view',
        enableUIViewTransitions: true,
      });
      ref = outlet.createComponent(EntryPopupHost);
      const mountedRef = ref;
      const createdSubscription = mountedRef.instance.created.subscribe(({ record, close }) => {
        if (selecting || !isOpen()) return;
        selecting = true;
        void Promise.resolve()
          .then(() => (isOpen() ? onCreated(record) : false))
          .then((accepted) => {
            if (!isOpen()) return;
            if (accepted) {
              if (close) dispose();
            } else mountedRef.instance.selectionRejected();
          })
          .catch(() => {
            if (isOpen()) mountedRef.instance.selectionRejected();
          })
          .finally(() => {
            selecting = false;
          });
      });
      const dismissed = mountedRef.instance.dismissed.subscribe(() => {
        if (!isOpen() || selecting) return;
        const level = created.runtime?.level;
        if (!level) return;
        this.entryClose.requestExit(
          () => isOpen() && created.runtime?.level.state.entry.dirty === true,
          () => {
            if (isOpen()) dispose();
          },
          this,
          entryDirtyClosePresentation(
            level,
            config.currentLanguage?.id?.toLowerCase() === 'el' ? 'EL' : 'EN',
            root,
            () => dirtyEntryInUiChain(root.context, levelPath),
          ),
        );
      });
      const retired = mountedRef.instance.ownerRetired.subscribe(() => {
        if (entry && this.entryCreators.includes(entry)) dispose();
      });
      const report = mountedRef.instance.changeReportRequested.subscribe((changeReport) => {
        if (!isOpen()) return;
        this.open('semantic.changeReport', {
          params: { report: changeReport },
          allowXClosure: true,
          allowBackdropClosure: true,
        });
      });
      const debuggerRequest = mountedRef.instance.debuggerRequested.subscribe((path) => {
        if (isOpen()) this.events?.debuggerRequested(path);
      });
      const languageRequest = mountedRef.instance.languageSelected.subscribe((id) => {
        if (isOpen()) this.events?.languageSelected(id);
      });
      off.push(
        () => createdSubscription.unsubscribe(),
        () => dismissed.unsubscribe(),
        () => retired.unsubscribe(),
        () => report.unsubscribe(),
        () => debuggerRequest.unsubscribe(),
        () => languageRequest.unsubscribe(),
      );
      mountedRef.setInput('nativeRoot', root);
      mountedRef.setInput('nativeRuntime', created.runtime);
      mountedRef.setInput('nativeParent', parent);
      mountedRef.setInput('entityKey', entityKey);
      mountedRef.setInput('recordId', recordId);
      mountedRef.setInput('entryMode', mode);
      mountedRef.setInput('permissions', permissions);
      mountedRef.setInput('parentLevelPath', parentLevelPath);
      mountedRef.setInput(
        'language',
        config.currentLanguage?.id?.toLowerCase() === 'el' ? 'EL' : 'EN',
      );
      mountedRef.setInput('debuggerForeground', config.debuggerForeground);
      mountedRef.setInput('debuggerAllowed', config.debuggerAllowed);
      mountedRef.setInput('debuggerDocked', config.debuggerDocked);
      mountedRef.setInput('debuggerDockWidth', config.debuggerDockWidth);
      mountedRef.setInput('currentLanguage', config.currentLanguage);
      mountedRef.setInput('languages', config.languages);
      mountedRef.setInput('initialFontScalePercent', config.initialFontScalePercent);
      mountedRef.setInput('triggerRect', triggerRect);
      entry = {
        ref: mountedRef,
        levelPath,
        dispose,
        ...(created.runtime && parent
          ? { nativeRuntime: created.runtime, nativeParent: parent }
          : {}),
      };
      this.entryCreators.push(entry);
      mountedRef.changeDetectorRef.detectChanges();
      if (!isOpen()) throw new Error('Native Entry Popup retired during Angular mount');
      this.events?.opened();
      return { close: dispose, isOpen };
    } catch (error) {
      if (entry && this.entryCreators.includes(entry))
        this.entryCreators.splice(this.entryCreators.indexOf(entry), 1);
      for (const unsubscribe of off) {
        try {
          unsubscribe();
        } catch {
          /* keep original mount error */
        }
      }
      try {
        ref?.destroy();
      } catch {
        /* keep original mount error */
      }
      try {
        created.runtime?.dispose();
      } catch {
        /* keep original mount error */
      }
      throw error;
    }
  }

  openEntryViewer(
    entityKey: string,
    parentLevelPath: string,
    recordId: string,
    source: UiRelatedEntryOpening = {},
  ) {
    if (recordId === 'new') throw new Error('Invalid related Entry id.');
    return this.openEntry(
      entityKey,
      parentLevelPath,
      uiEntryOpeningPurpose(recordId, source.purpose),
      recordId,
      undefined,
      source,
    );
  }

  openEntryCreator(
    entityKey: string,
    parentLevelPath: string,
    onCreated: (record: Readonly<Record<string, unknown>>) => Promise<boolean>,
    invocation: UiEntityInvocationOpening = {},
  ) {
    return this.openEntry(entityKey, parentLevelPath, 'create', 'new', onCreated, invocation);
  }

  /** Close only registered native children of this ACTUAL owner, never children
   * found by searching a path that a replacement Entry/Page may now occupy. */
  closeNativeChildren(root: Ctx2UiRoot, parent: Ctx2UiSurfaceRuntime): void {
    if (!this.isNativeOwner(root)) throw new Error('Foreign native Popup descendant owner');
    const children = [
      ...this.listSelectors.filter((entry) => entry.nativeParent === parent),
      ...this.entryCreators.filter((entry) => entry.nativeParent === parent),
      ...this.entries.filter((entry) => entry.nativeParent === parent),
    ].sort((a, b) => b.levelPath.length - a.levelPath.length);
    let firstError: unknown;
    for (const child of children) {
      try {
        if ('dispose' in child) child.dispose();
        else {
          const native = child.nativeRuntime;
          this.closeEntry(child, 'host');
          // On authentication transitions a semantic child is no longer
          // interactive, but its physical node can remain attached. Its old
          // Angular owner retires first; then delete only its exact identity.
          // Children are closed recursively before the native disposing event.
          if (
            native &&
            native.surface.isActive &&
            root.isReady &&
            root.context.getNode(native.levelPath) === native.surface.level &&
            parent.level.getChild('level') === native.surface.level
          ) {
            this.closeNativeChildren(root, native.surface);
            if (!native.surface.hasChild()) native.dispose();
          }
        }
      } catch (error) {
        firstError ??= error;
      }
    }
    if (firstError !== undefined) throw firstError;
  }

  recoveryEntry(parent: Ctx2UiSurfaceRuntime) {
    return (
      this.entryCreators.find((entry) => entry.nativeRuntime?.surface === parent)?.nativeRuntime ??
      null
    );
  }

  get recoveryPresentationRetired(): boolean {
    return !this.entries.length && !this.entryCreators.length && !this.listSelectors.length;
  }

  retireRecoveryPresentation(): void {
    for (const entry of [...this.entryCreators].reverse()) entry.dispose();
    for (const entry of [...this.listSelectors].reverse()) entry.dispose();
    for (const entry of [...this.entries].reverse()) this.closeEntry(entry, 'host');
  }

  /** Dispose children before parents, in reverse opening order. */
  detach(): void {
    this.popupTrigger?.dispose();
    this.popupTrigger = null;
    this.retireRecoveryPresentation();
    this.outlet = null;
    this.events = null;
    this.presentation = null;
    this.nativeParents?.dispose();
    this.nativeParents = null;
  }

  private applyInputs(ref: ComponentRef<NgPopupComponent>): void {
    const config = this.presentation;
    if (!config) return;
    ref.setInput('nativeRoot', config.nativeRoot ?? null);
    if (!(ref.instance instanceof PopupBase)) return;
    ref.setInput('debuggerAllowed', config.debuggerAllowed);
    ref.setInput('debuggerForeground', config.debuggerForeground);
    ref.setInput('debuggerDocked', config.debuggerDocked);
    ref.setInput('debuggerDockWidth', config.debuggerDockWidth);
    ref.setInput('initialFontScalePercent', config.initialFontScalePercent);
    ref.setInput('languages', config.languages);
    ref.setInput(
      'currentLanguage',
      (ref.location.nativeElement as HTMLElement).hasAttribute('data-outage-recovery')
        ? (config.outageRecoveryLanguage ?? config.currentLanguage)
        : config.currentLanguage,
    );
    ref.setInput('externalProvidersLoader', config.externalProvidersLoader);
    ref.setInput('signInHandler', config.signInHandler);
  }

  private bindPopupOutputs(popup: PopupBase, unsubs: Array<() => void>): void {
    const subscriptions = [
      popup.fontScaleChanged.subscribe((value) => this.events?.fontScaleChanged(value)),
      popup.languageSelected.subscribe((value) => this.events?.languageSelected(value)),
      popup.debuggerRequested.subscribe((value) => this.events?.debuggerRequested(value)),
      popup.flowDebuggerRequested.subscribe((value) => this.events?.flowDebuggerRequested(value)),
      popup.opened.subscribe(() => this.events?.opened()),
      popup.closed.subscribe(() => this.events?.closed()),
      popup.externalProviderRequested.subscribe((value) =>
        this.events?.externalProviderRequested(value),
      ),
    ];
    for (const subscription of subscriptions) unsubs.push(() => subscription.unsubscribe());
  }

  private closeEntry(entry: SurfaceEntry, reason: UiSurfaceCloseReason): void {
    if (!this.entries.includes(entry)) return;
    const instance = entry.ref.instance;
    instance.close(reason === 'host', reason);
    // The component's `closed` output normally releases it synchronously.
  }

  /** Use the existing UIS message popup, never a separate warning renderer. */
  private showExpressionWarning(warning: UiPopupExpressionWarning, owner: PopupContext): void {
    const key = `${warning.owner}\u0000${warning.key}\u0000${warning.message}`;
    if (this.shownExpressionWarnings.has(key)) return;
    this.shownExpressionWarnings.add(key);
    queueMicrotask(() => {
      const config = this.presentation;
      if (
        !config?.nativeRoot ||
        !owner.isCurrent ||
        config.nativeRoot.context.getNode(warning.levelPath) !== owner.nativeRuntime?.surface.level
      )
        return;
      try {
        this.open('message.alert', {
          params: {
            caption: { EN: 'UI expression warning', EL: 'Προειδοποίηση έκφρασης UI' },
            contentPage: { folder: 'messages', name: 'Alert' },
            text: `Component: ${warning.owner} (${warning.levelPath})\nCondition: ${warning.key}\n${warning.message}`,
            buttons: [{ id: 'ok', label: { EN: 'OK', EL: 'Εντάξει' } }],
          },
          allowXClosure: true,
          allowBackdropClosure: false,
        });
      } catch {
        // Host teardown must not resurrect an invalid expression or crash the popup.
      }
    });
  }

  private release(entry: SurfaceEntry): void {
    const index = this.entries.indexOf(entry);
    if (index < 0) return;
    this.entries.splice(index, 1);
    for (const unsubscribe of entry.unsubscribeOutputs) unsubscribe();
    entry.ref.destroy();
  }
}
