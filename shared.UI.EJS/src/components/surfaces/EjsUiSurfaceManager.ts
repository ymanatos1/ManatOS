import {
  UiBusyRuntime,
  Ctx2UiRoot,
  observeCtx2PopupExpressionErrors,
  type Ctx2UiSurfaceRuntime,
  type UiEntityInvocationOpening,
  type UiPageTemplateContext,
  UiDirtyCloseCoordinator,
  entryDirtyClosePresentation,
  dirtyEntryInUiChain,
  observeUiPopupTrigger,
  uiEntryOpeningPurpose,
  type UiRelatedEntryOpening,
  type UiBusyPresentation,
  type UiLanguageDefinition,
  type UiSurfaceCloseReason,
  type UiSurfaceHandle,
  type UiSurfaceManager,
  type UiSurfaceOpenOptions,
  type UiPopupExpressionWarning,
} from '@manatos/shared-ui';
import { BusyOverlay } from '../shell/BusyOverlay.js';
import { PopupBase, type EjsPopupHost } from '../common/popups/PopupBase.js';
import { SignInPopup } from '../auth/SignInPopup.js';
import { RegisterPopup } from '../auth/RegisterPopup.js';
import { ResetPasswordPopup } from '../auth/ResetPasswordPopup.js';
import { ChangePasswordPopup } from '../auth/ChangePasswordPopup.js';
import { AlertPopup } from '../common/popups/AlertPopup.js';
import { ReadonlyObjectPopup } from '../common/popups/ReadonlyObjectPopup.js';
import { ErrorPopup } from '../common/popups/ErrorPopup.js';
import { ChangeReportPopup } from '../common/change-report/ChangeReportPopup.js';
import { UnsavedChangesPopup } from '../common/popups/UnsavedChangesPopup.js';
import { ListPopupHost } from '../list/ListPopupHost.js';
import { EntryPopupHost } from '../entry/EntryPopupHost.js';
import { StorageWizardPopup } from '../administration/StorageWizardPopup.js';
import type { UiStorageSnapshot, UiStorageConfiguration } from '@manatos/shared-ui';

type PopupFactory = (invocation: UiSurfaceOpenOptions, host: EjsPopupHost) => PopupBase;
type SurfaceEntry = {
  readonly name: string;
  readonly popup: PopupBase;
  stopWarnings?: () => void;
  stopSessionRetirement?: () => void;
  stopOwnerDeletion?: () => void;
};

/** Only renderer data and a *physical* native Page owner may cross this host boundary. */
export interface EjsNativeSurfaceHostOptions {
  readonly pageContext: () => UiPageTemplateContext;
  readonly pageParent?: () => Ctx2UiSurfaceRuntime | null;
}

/**
 * Application/session-level EJS surface registry and lifecycle owner.
 *
 * Mirrors the responsibilities of NgUiSurfaceManager, but uses native DOM
 * popup instances rather than Angular ComponentRefs. A surface's DOM, CTX
 * #level, private credential fields and subscriptions belong to its PopupBase;
 * only this manager can close a registered surface or its descendants.
 *
 * There are no static/global popup instances or process-wide user state.
 */
export class EjsUiSurfaceManager implements UiSurfaceManager {
  private readonly definitions = new Map<string, PopupFactory>([
    ['auth.signin', (invocation, host) => new SignInPopup(invocation, host)],
    ['auth.register', (invocation, host) => new RegisterPopup(invocation, host)],
    ['auth.resetPassword', (invocation, host) => new ResetPasswordPopup(invocation, host)],
    ['auth.changePassword', (invocation, host) => new ChangePasswordPopup(invocation, host)],
    ['message.alert', (invocation, host) => new AlertPopup(invocation, host)],
    ['semantic.readonlyObject', (invocation, host) => new ReadonlyObjectPopup(invocation, host)],
    ['message.error', (invocation, host) => new ErrorPopup(invocation, host)],
    ['semantic.changeReport', (invocation, host) => new ChangeReportPopup(invocation, host)],
    ['semantic.workspaceRecovery', (invocation, host) => new ChangeReportPopup(invocation, host)],
    ['semantic.unsavedChanges', (invocation, host) => new UnsavedChangesPopup(invocation, host)],
    [
      'administration.storage',
      (invocation, host) => new StorageWizardPopup(invocation, host, this),
    ],
  ]);
  private readonly entries: SurfaceEntry[] = [];
  private readonly shownExpressionWarnings = new Set<string>();
  private readonly listSelectors: ListPopupHost[] = [];
  private readonly entryCreators: EntryPopupHost[] = [];
  private readonly entryClose = new UiDirtyCloseCoordinator();
  private readonly busy: UiBusyRuntime;
  private readonly busyOverlay: BusyOverlay;
  private readonly popupTrigger: ReturnType<typeof observeUiPopupTrigger>;
  private debuggerAvailable = true;
  private destroyed = false;

  // Keep the original presentation callbacks. Only the registered CTX2 root
  // owns modal state; callback values are never copied into the context tree.
  constructor(
    private readonly context: Ctx2UiRoot,
    private readonly language: () => 'EN' | 'EL',
    private readonly revealContext?: (path: string) => boolean,
    private readonly selectLanguage?: (language: string) => void,
    busyRuntime?: UiBusyRuntime,
    private readonly initialFontScalePercent: () => number = () => 100,
    private readonly revealFlowStep?: (path: string) => boolean,
    private readonly isDebuggerForeground: () => boolean = () => false,
    private readonly popupClosed: () => void = () => {},
    private readonly popupOpened: () => void = () => {},
    private readonly debuggerDockWidth: () => number | null = () => null,
    private readonly languages: () => readonly UiLanguageDefinition[] = () => [],
    private readonly entityCapabilitiesFor: (
      entityKey: string,
    ) => Readonly<Record<string, boolean>> = () => ({}),
    private readonly nativeOptions?: EjsNativeSurfaceHostOptions,
  ) {
    if (!(context instanceof Ctx2UiRoot) || typeof nativeOptions?.pageContext !== 'function')
      throw new Error(
        'EJS Popup manager requires a CTX2 root and owner-bound page context callback.',
      );
    this.busy = busyRuntime ?? new UiBusyRuntime();
    this.busyOverlay = new BusyOverlay(document, this.busy, language);
    this.popupTrigger = observeUiPopupTrigger(document, (path) => {
      const owner = this.context.context.getNode(path);
      return owner?.getNode('.control.host')?.getValue() === 'page' ? owner : null;
    });
  }

  /** Resolve child popup ownership only from already registered physical owners.
   * A matching path by itself is not permission to mount under a foreign tree. */
  private registeredNativeSurface(path: string): Ctx2UiSurfaceRuntime {
    const candidates = [
      this.nativeOptions?.pageParent?.() ?? null,
      ...this.entries.map((entry) => entry.popup.nativeSurface),
      ...this.listSelectors.map((popup) => popup.nativeSurface),
      ...this.entryCreators.map((popup) => popup.nativeSurface),
    ];
    const parent = candidates.find(
      (surface) =>
        surface?.levelPath === path &&
        surface.isActive &&
        this.context.context.getNode(path) === surface.level,
    );
    if (!parent) throw new Error('Native child parent is not a registered live physical Surface.');
    return parent;
  }

  private nativeChildParent(path: string): Ctx2UiSurfaceRuntime {
    const parent = this.registeredNativeSurface(path);
    if (parent.hasChild()) throw new Error('Native child parent already has a nested Surface.');
    return parent;
  }

  withBusy<T>(operation: () => Promise<T>, presentation: UiBusyPresentation = {}): Promise<T> {
    return this.busy.run(operation, presentation);
  }

  open(name: string, invocation: UiSurfaceOpenOptions = {}): UiSurfaceHandle {
    this.popupTrigger.clear();
    if (this.destroyed) throw new Error('UI Surfaces host has been destroyed.');
    const create = this.definitions.get(name);
    if (!create) throw new Error(`Unsupported semantic popup: ${name}`);

    // Resolve the exact live physical parent *before* creating a Popup. A
    // registering-but-not-yet-mounted ancestor cannot be silently bypassed.
    const nativeRoot = this.context;
    const prior = this.entries.at(-1);
    let nativeParent = prior
      ? prior.popup.nativeSurface
      : (this.nativeOptions?.pageParent?.() ?? null);
    if (prior && !nativeParent?.isActive)
      throw new Error('Native EJS Popup parent is not yet mounted or has retired.');
    // Entry/List popups use the same physical owner chain as semantic popups.
    // A confirmation opened from one of them must attach to that live child,
    // not to its already occupied Page or semantic ancestor.
    if (nativeParent) {
      if (
        !nativeParent.isActive ||
        nativeRoot.context.getNode(nativeParent.levelPath) !== nativeParent.level
      )
        throw new Error('Native EJS Popup parent is foreign or retired.');
      while (nativeParent.hasChild())
        nativeParent = this.registeredNativeSurface(`${nativeParent.levelPath}.level`);
    }
    const callbacks = {
      language: this.language,
      languages: this.languages,
      revealContext: this.revealContext,
      selectLanguage: this.selectLanguage,
      initialFontScalePercent: this.initialFontScalePercent,
      debuggerDockWidth: this.debuggerDockWidth,
      revealFlowStep: this.revealFlowStep,
      isDebuggerForeground: this.isDebuggerForeground,
      requestClose: (reason: UiSurfaceCloseReason, actionId: string | null) =>
        this.closeEntry(entry, reason, actionId),
      opened: () => {
        this.popupOpened();
        this.refreshDebuggerControls(this.debuggerAvailable);
      },
      closed: () => this.release(entry),
    };
    const host: EjsPopupHost = {
      ...callbacks,
      nativeRoot,
      nativeParent,
      pageContext: this.nativeOptions!.pageContext,
    };
    const popup = create(invocation, host);
    const entry: SurfaceEntry = { name, popup };
    this.entries.push(entry);
    let opened = false;
    try {
      const handle = popup.open();
      opened = true;
      // A principal/platform change retires native #level synchronously. Its
      // native callback delivers the final Flow `disposing` event first; then
      // release the EJS modal/credential owner while the physical node is live.
      // Otherwise an async Flow can see an open DOM shell with retired CTX2.
      entry.stopSessionRetirement = nativeRoot.registerSessionSurface(handle.levelPath, () => {
        if (this.warningOwnerIsCurrent(entry, handle.levelPath)) this.closeEntry(entry, 'host');
      });
      // Physical deletion can also occur independently of a session change.
      // Do not leave an orphaned DOM modal or reusable credential inputs.
      entry.stopOwnerDeletion = nativeRoot.context.subscribe(
        handle.levelPath,
        'deleted',
        (event) => {
          if (event.path !== handle.levelPath) return;
          queueMicrotask(() => {
            if (!this.entries.includes(entry)) return;
            try {
              this.closeEntry(entry, 'host');
            } catch {
              // The CTX owner is already gone: continue mandatory DOM cleanup.
            }
          });
        },
        { includeDescendants: false, label: 'ejs:retired-popup-dom' },
      );
      entry.stopWarnings = observeCtx2PopupExpressionErrors(
        nativeRoot.context,
        popup.nativeSurface!.level,
        (warning) => this.showExpressionWarning(warning, entry),
      );
      popup.refreshDebuggerControls(this.debuggerAvailable);
      return handle;
    } catch (error) {
      // A warning observer may throw AFTER PopupBase has mounted. In that
      // case retire this exact Popup/CTX owner and its DOM, preserving the
      // original failure. PopupBase itself cleans partial mount failures.
      if (opened) {
        try {
          popup.dispose('host');
        } catch {
          /* preserve opening error */
        }
      }
      entry.stopSessionRetirement?.();
      entry.stopSessionRetirement = undefined;
      entry.stopOwnerDeletion?.();
      entry.stopOwnerDeletion = undefined;
      const index = this.entries.indexOf(entry);
      if (index >= 0) this.entries.splice(index, 1);
      throw error;
    }
  }

  /** One Storage wizard under the existing semantic popup/CTX manager. */
  openStorageWizard(
    snapshot: UiStorageSnapshot,
    configuration: UiStorageConfiguration | null,
    readOnly: boolean,
    onSaved: () => void,
  ): UiSurfaceHandle {
    const handle = this.open('administration.storage', {
      params: { snapshot, configuration, readOnly },
      allowXClosure: true,
      allowBackdropClosure: true,
    });
    const entry = this.entries.find((candidate) => candidate.popup.levelPath === handle.levelPath);
    if (!(entry?.popup instanceof StorageWizardPopup))
      throw new Error('Storage wizard host was not registered.');
    entry.popup.onSaved(onSaved);
    return handle;
  }

  /** Reuse the canonical List Page as a nested popup Surface, with standard modal/title. */
  openListSelector(
    entityKey: string,
    parentLevelPath: string,
    onSelected: (ids: readonly string[], canCommit: () => boolean) => Promise<boolean>,
    invocation: UiEntityInvocationOpening = {
      purpose: 'select',
      behavior: { selection: 'single' },
    },
  ): { close(): void; isOpen(): boolean } {
    this.popupTrigger.clear();
    if (
      invocation.purpose !== 'select' ||
      (invocation.behavior?.selection !== 'single' && invocation.behavior?.selection !== 'multiple')
    )
      throw new Error('Invalid record selector invocation');
    if (this.destroyed) throw new Error('UI Surfaces host has been destroyed.');
    if (!/^ctx\.ui(?:\.level)+$/.test(parentLevelPath))
      throw new Error('Invalid List parent Surface.');
    const nativeParent = this.nativeChildParent(parentLevelPath);
    const popup = new ListPopupHost(
      this.context,
      entityKey,
      parentLevelPath,
      this.language(),
      async (ids) => {
        const isOpen = (): boolean =>
          this.listSelectors.includes(popup) && popup.nativeSurface?.isActive === true;
        if (!isOpen()) return false;
        const accepted = await onSelected(ids, isOpen);
        if (accepted && isOpen()) {
          close();
          return true;
        }
        return false;
      },
      () => close(),
      this.isDebuggerForeground,
      (path) => {
        if (this.debuggerAvailable) this.revealContext?.(path);
      },
      this.debuggerDockWidth,
      this.languages,
      (id) => this.selectLanguage?.(id),
      this.initialFontScalePercent,
      nativeParent ?? undefined,
      invocation,
      (...args) => this.openListSelector(...args),
    );
    const close = (): void => {
      const index = this.listSelectors.indexOf(popup);
      if (index < 0) return;
      this.listSelectors.splice(index, 1);
      try {
        this.closeDescendants(popup.levelPath);
        popup.dispose();
      } finally {
        this.popupClosed();
      }
    };
    this.listSelectors.push(popup);
    try {
      popup.open();
      popup.refreshDebuggerControls(this.debuggerAvailable);
      this.popupOpened();
      return {
        close,
        isOpen: () => this.listSelectors.includes(popup) && popup.nativeSurface?.isActive === true,
      };
    } catch (error) {
      const index = this.listSelectors.indexOf(popup);
      if (index >= 0) this.listSelectors.splice(index, 1);
      popup.dispose();
      throw error;
    }
  }

  /** One generic Entry popup host with explicit mode, shared by Create/View/Edit. */
  openEntry(
    entityKey: string,
    parentLevelPath: string,
    mode: 'create' | 'view' | 'edit',
    recordId: string,
    onCreated: (record: Readonly<Record<string, unknown>>) => Promise<boolean> = async () => false,
    invocation: UiEntityInvocationOpening = {},
  ): { close(): void; isOpen(): boolean } {
    if ((mode === 'create') !== (recordId === 'new'))
      throw new Error('Entry mode and record identifier do not match.');
    if (recordId !== 'new' && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(recordId))
      throw new Error('Invalid related Entry id.');
    if (this.destroyed) throw new Error('UI Surfaces host has been destroyed.');
    const permissions = this.entityCapabilitiesFor(entityKey);
    if (mode !== 'create' && permissions.read !== true)
      throw new Error('Entry view not authorized.');
    // The native Create business gate must not be enabled without the API grant.
    if (mode === 'create' && permissions.create !== true)
      throw new Error('Entry create not authorized.');
    if (!/^ctx\.ui(?:\.level)+$/.test(parentLevelPath))
      throw new Error('Invalid Entry parent Surface.');
    const nativeParent = this.nativeChildParent(parentLevelPath);
    const popup = new EntryPopupHost(
      this.context,
      entityKey,
      parentLevelPath,
      this.language(),
      onCreated,
      () => this.requestEntryCreatorClose(popup, close),
      this.isDebuggerForeground,
      (path) => {
        if (this.debuggerAvailable) this.revealContext?.(path);
      },
      this.debuggerDockWidth,
      this.languages,
      (id) => this.selectLanguage?.(id),
      this.initialFontScalePercent,
      (key, parent, select, invocation) => {
        this.openListSelector(key, parent, select, invocation);
      },
      (key, parent, accept, opening) => {
        this.openEntryCreator(key, parent, accept, opening);
      },
      recordId,
      mode,
      (key, parent, id, source) => this.openEntryViewer(key, parent, id, source),
      this.entityCapabilitiesFor(entityKey),
      this.entityCapabilitiesFor,
      (path) => {
        if (this.debuggerAvailable) this.revealContext?.(path);
      },
      (report) => {
        this.open('semantic.changeReport', {
          params: { report },
          allowXClosure: true,
          allowBackdropClosure: true,
        });
      },
      () => this.debuggerAvailable,
      (objectKey, record, collectionKey) =>
        this.open('semantic.readonlyObject', {
          params: { objectKey, record, collectionKey },
          allowXClosure: true,
          allowBackdropClosure: true,
        }),
      nativeParent ?? undefined,
      () => {
        // Snapshot old instances synchronously at the owner's `deleting`
        // notification; do NOT traverse this path after replacement. Teardown
        // runs later to avoid mutating CTX during its physical deletion.
        const prefix = popup.levelPath + '.level';
        const children = this.entryCreators.filter(
          (item) => item !== popup && item.levelPath.startsWith(prefix),
        );
        const lists = this.listSelectors.filter((item) => item.levelPath.startsWith(prefix));
        const semantic = this.entries.filter((item) => item.popup.levelPath?.startsWith(prefix));
        queueMicrotask(() => {
          // Old registrations only, deepest first. Do not let a throwing
          // disposer prevent cleanup of the remaining old UI resources.
          for (const entry of [...semantic].reverse()) {
            try {
              entry.popup.dispose('host');
            } catch {
              /* continue cleanup */
            }
            this.release(entry);
          }
          for (const item of [...lists].reverse()) {
            try {
              this.closeListSelector(item, false);
            } catch {
              /* continue cleanup */
            }
          }
          for (const item of [...children].reverse()) {
            try {
              this.closeEntryCreator(item, false);
            } catch {
              /* continue cleanup */
            }
          }
          try {
            this.closeEntryCreator(popup, false);
          } catch {
            /* continue cleanup */
          }
        });
      },
      this,
      invocation,
      this.popupTrigger.take(nativeParent.level),
    );
    const close = (): void => this.closeEntryCreator(popup);
    this.entryCreators.push(popup);
    try {
      popup.open();
      popup.refreshDebuggerControls(this.debuggerAvailable);
      this.popupOpened();
      return {
        close,
        isOpen: () => this.entryCreators.includes(popup) && popup.nativeSurface?.isActive === true,
      };
    } catch (error) {
      const index = this.entryCreators.indexOf(popup);
      if (index >= 0) this.entryCreators.splice(index, 1);
      try {
        popup.dispose();
      } catch {
        /* preserve opening error */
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

  private requestEntryCreatorClose(popup: EntryPopupHost, close: () => void): void {
    if (!this.entryCreators.includes(popup)) return;
    const current = popup.currentLevel;
    if (!current || popup.isSelecting()) return;
    this.entryClose.requestExit(
      () => popup.currentLevel?.state.entry.dirty === true,
      close,
      this,
      entryDirtyClosePresentation(current, this.language(), this.context, () =>
        dirtyEntryInUiChain(this.context.context, popup.levelPath),
      ),
    );
  }

  /** Close nested popups before their owning Entry Page is replaced. */
  recoveryEntry(parent: Ctx2UiSurfaceRuntime) {
    return (
      this.entryCreators.find((popup) => popup.nativeSurface === parent)?.recoveryEntryRuntime ??
      null
    );
  }

  get recoveryPresentationRetired(): boolean {
    return !this.entries.length && !this.entryCreators.length && !this.listSelectors.length;
  }

  retireRecoveryPresentation(): void {
    // Use the ordinary close primitives; continue retiring independent handles
    // even if an individual renderer fails. Native retirement already owns
    // child-first CTX closure during an outage.
    let firstError: unknown;
    const close = (release: () => void): void => {
      try {
        release();
      } catch (error) {
        firstError ??= error;
      }
    };
    for (const popup of [...this.entryCreators].reverse())
      close(() => this.closeEntryCreator(popup));
    for (const popup of [...this.listSelectors].reverse())
      close(() => this.closeListSelector(popup));
    for (const entry of [...this.entries].reverse()) close(() => this.closeEntry(entry, 'host'));
    if (firstError !== undefined) throw firstError;
  }

  closeDescendants(parentLevelPath: string): void {
    if (!/^ctx\.ui(?:\.level)+$/.test(parentLevelPath))
      throw new Error('Invalid owner Surface path.');
    for (const popup of [...this.entryCreators].reverse()) {
      if (popup.levelPath.startsWith(`${parentLevelPath}.level`)) this.closeEntryCreator(popup);
    }
    for (const popup of [...this.listSelectors].reverse()) {
      if (popup.levelPath.startsWith(`${parentLevelPath}.level`)) this.closeListSelector(popup);
    }
    for (const entry of [...this.entries].reverse()) {
      if (entry.popup.levelPath?.startsWith(`${parentLevelPath}.level`))
        this.closeEntry(entry, 'host');
    }
  }

  private closeEntryCreator(popup: EntryPopupHost, closeDescendants = true): void {
    const index = this.entryCreators.indexOf(popup);
    if (index < 0) return;
    this.entryCreators.splice(index, 1);
    let firstError: unknown;
    // Never route a stale close by path into a replacement owner's children.
    const ownsCurrent =
      popup.nativeSurface?.isActive === true &&
      this.context.context.getNode(popup.levelPath) === popup.nativeSurface.level;
    if (closeDescendants && ownsCurrent) {
      try {
        this.closeDescendants(popup.levelPath);
      } catch (error) {
        firstError ??= error;
      }
    }
    try {
      popup.dispose();
    } catch (error) {
      firstError ??= error;
    }
    try {
      this.popupClosed();
    } catch (error) {
      firstError ??= error;
    }
    if (firstError !== undefined) throw firstError;
  }

  private closeListSelector(popup: ListPopupHost, closeDescendants = true): void {
    const index = this.listSelectors.indexOf(popup);
    if (index < 0) return;
    this.listSelectors.splice(index, 1);
    let firstError: unknown;
    // Never route a stale close by path into a replacement owner's children.
    const ownsCurrent =
      popup.nativeSurface?.isActive === true &&
      this.context.context.getNode(popup.levelPath) === popup.nativeSurface.level;
    if (closeDescendants && ownsCurrent) {
      try {
        this.closeDescendants(popup.levelPath);
      } catch (error) {
        firstError ??= error;
      }
    }
    try {
      popup.dispose();
    } catch (error) {
      firstError ??= error;
    }
    try {
      this.popupClosed();
    } catch (error) {
      firstError ??= error;
    }
    if (firstError !== undefined) throw firstError;
  }

  /** Reapply debugger presentation state to each live instance. */
  refreshDebuggerControls(allowed: boolean): void {
    this.debuggerAvailable = allowed;
    for (const entry of [...this.entries]) entry.popup.refreshDebuggerControls(allowed);
    for (const popup of [...this.listSelectors]) popup.refreshDebuggerControls(allowed);
    for (const popup of [...this.entryCreators]) popup.refreshDebuggerControls(allowed);
  }

  /** A language change must not destroy or rebuild any native input. */
  refreshLanguage(onlyLevelPath?: string): void {
    if (onlyLevelPath !== undefined) {
      this.entries
        .find((entry) => entry.popup.nativeSurface?.levelPath === onlyLevelPath)
        ?.popup.refreshLanguage();
      return;
    }
    this.busyOverlay.refreshLanguage();
    for (const entry of [...this.entries]) entry.popup.refreshLanguage();
    for (const popup of [...this.listSelectors]) popup.refreshLanguage(this.language());
    for (const popup of [...this.entryCreators]) popup.refreshLanguage(this.language());
  }

  /**
   * Only the manager may close a surface. The non-host close path is forbidden
   * when a later surface is open, matching NG1's stack/CTX ownership rule.
   * Host teardown closes children first; a throwing observer cannot orphan the
   * remaining popups or suppress cleanup of their siblings.
   */
  private closeEntry(
    entry: SurfaceEntry,
    reason: UiSurfaceCloseReason,
    actionId: string | null = null,
  ): void {
    const index = this.entries.indexOf(entry);
    if (index < 0) return;
    if (index < this.entries.length - 1 && reason !== 'host') {
      throw new Error(`Close the nested surface before closing its ancestor.`);
    }
    let firstError: unknown;
    if (reason === 'host') {
      for (const child of [...this.entries.slice(index + 1)].reverse()) {
        try {
          this.closeEntry(child, 'host');
        } catch (error) {
          firstError ??= error;
        }
      }
    }
    try {
      // A native child List is a real nested #level. Release its existing EJS
      // DOM before retiring the ancestor; never leave a detached modal behind.
      if (entry.popup.levelPath) this.closeDescendants(entry.popup.levelPath);
      entry.popup.dispose(reason, actionId);
    } catch (error) {
      firstError ??= error;
    }
    if (firstError !== undefined) throw firstError;
  }

  /** A warning must still belong to the exact registered Popup, not just its reused path. */
  private warningOwnerIsCurrent(entry: SurfaceEntry, levelPath: string): boolean {
    if (this.destroyed || !this.entries.includes(entry) || entry.popup.levelPath !== levelPath)
      return false;
    const surface = entry.popup.nativeSurface;
    return (
      surface !== null &&
      surface.isActive &&
      this.context.context.getNode(levelPath) === surface.level
    );
  }

  /** Display each distinct warning at most once per manager session. */
  private showExpressionWarning(warning: UiPopupExpressionWarning, entry: SurfaceEntry): void {
    const key = `${warning.owner}\u0000${warning.key}\u0000${warning.message}`;
    if (this.shownExpressionWarnings.has(key)) return;
    queueMicrotask(() => {
      // Observers report synchronously, but the Alert opens later. The owner
      // may have retired or been replaced at this very same path in between.
      if (
        !this.warningOwnerIsCurrent(entry, warning.levelPath) ||
        this.shownExpressionWarnings.has(key)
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
        // A canceled warning must not suppress a later warning from a new owner.
        this.shownExpressionWarnings.add(key);
      } catch {
        // A closed/unavailable host cannot change the fail-closed expression outcome.
      }
    });
  }

  private release(entry: SurfaceEntry): void {
    entry.stopWarnings?.();
    entry.stopWarnings = undefined;
    entry.stopSessionRetirement?.();
    entry.stopSessionRetirement = undefined;
    entry.stopOwnerDeletion?.();
    entry.stopOwnerDeletion = undefined;
    const index = this.entries.indexOf(entry);
    if (index < 0) return;
    this.entries.splice(index, 1);
    try {
      this.popupClosed();
    } finally {
      this.refreshDebuggerControls(this.debuggerAvailable);
    }
  }

  /** Dispose in reverse creation order and release only the manager's overlay. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    try {
      this.retireRecoveryPresentation();
    } finally {
      this.popupTrigger.dispose();
      this.busyOverlay.destroy();
    }
  }
}
