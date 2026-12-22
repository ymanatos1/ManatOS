import type { UiEntityInvocationOpening } from '@manatos/shared-ui';
import { resolveMetadataText } from '@manatos/shared/modern';
import type { MetadataLanguage } from '@manatos/shared/modern';
import {
  uiEntryCaption,
  placeUiPopupAtTrigger,
  type UiPopupTriggerRect,
  Ctx2UiRoot,
  Ctx2UiEntryPageRuntime,
  createUiBrowserSurfaceResourcePort,
  type Ctx2UiSurfaceRuntime,
  type UiEntryLevel,
  type UiChangeReport,
  type UiSurfaceManager,
} from '@manatos/shared-ui';
import { acquireEjsModal, type EjsModalLease } from '../../runtime/modal-host.js';
import { PopupTitle, type MountedPopupTitle } from '../surfaces/PopupTitle.js';
import { entryCollectionEditorOwnsKey } from './EntryCollectionEditor.js';
import {
  mountEntryUIViewSelector,
  type MountedEntryUIViewSelector,
} from './EntryUIViewSelector.js';
import {
  renderEntryPageHost,
  mountCtx2EntryPageHost,
  type MountedEntryPageHost,
  type EjsEntryHostOptions,
} from './EntryPageHost.js';

/** Popup chrome for one physically owned native CTX2 Entry child. */
export class EntryPopupHost {
  readonly levelPath: string;
  private element: HTMLDivElement | null = null;
  private mounted: MountedEntryPageHost | null = null;
  private modal: EjsModalLease | null = null;
  private title: MountedPopupTitle | null = null;
  private viewSelector: MountedEntryUIViewSelector | null = null;
  private language: MetadataLanguage;
  private saving = false;
  private nativeRuntime: Ctx2UiEntryPageRuntime | null = null;
  private stopNativeRetirement: (() => void) | null = null;
  private stopPlacement: (() => void) | null = null;

  /** Exact native physical child, not a path-based approximation. */
  get recoveryEntryRuntime(): Ctx2UiEntryPageRuntime | null {
    return this.nativeRuntime?.isActive ? this.nativeRuntime : null;
  }

  get nativeSurface(): Ctx2UiSurfaceRuntime | null {
    return this.nativeRuntime?.surface ?? null;
  }

  /** Read-only business projection used by the existing manager-owned dirty-close policy. */
  get currentLevel(): UiEntryLevel | null {
    if (!this.element) return null;
    return this.nativeRuntime?.isActive ? this.nativeRuntime.level : null;
  }

  constructor(
    private readonly tree: Ctx2UiRoot,
    readonly entityKey: string,
    readonly parentLevelPath: string,
    language: MetadataLanguage,
    private readonly onCreated: (record: Readonly<Record<string, unknown>>) => Promise<boolean>,
    private readonly requestClose: () => void,
    private readonly debuggerForeground: () => boolean,
    private readonly debuggerRequested: (path: string) => void,
    private readonly debuggerDockWidth: () => number | null,
    private readonly languages: () => readonly import('@manatos/shared-ui').UiLanguageDefinition[],
    private readonly selectLanguage: (language: string) => void,
    private readonly initialFontScalePercent: () => number,
    private readonly openReferenceList: (
      entityKey: string,
      parentLevelPath: string,
      select: (ids: readonly string[], canCommit: () => boolean) => Promise<boolean>,
      invocation: UiEntityInvocationOpening,
    ) => void,
    private readonly openReferenceCreator: (
      entityKey: string,
      parentLevelPath: string,
      accept: (record: Readonly<Record<string, unknown>>) => Promise<boolean>,
      invocation: UiEntityInvocationOpening,
    ) => void,
    private readonly recordId: string = 'new',
    private readonly mode: 'view' | 'edit' | 'create' = 'create',
    private readonly openReferenceViewer?: (
      entityKey: string,
      parentLevelPath: string,
      recordId: string,
      source: Pick<UiEntityInvocationOpening, 'callerField' | 'callerCollection'>,
    ) => void,
    private readonly permissions: Readonly<Record<string, boolean>> = {},
    private readonly entityCapabilitiesFor: (
      entityKey: string,
    ) => Readonly<Record<string, boolean>> = () => ({}),
    private readonly inspectCtx?: (path: string) => void,
    private readonly openChangeReport?: (report: UiChangeReport) => void,
    private readonly inspectorAllowed: () => boolean = () => false,
    private readonly openValueObjectViewer?: (
      objectKey: string,
      row: Readonly<Record<string, unknown>>,
      collectionKey: string,
    ) => void,
    private readonly nativeParent?: Ctx2UiSurfaceRuntime,
    /** Manager captures old descendants now and defers cleanup until after deletion. */
    private readonly onNativeRetired?: () => void,
    private readonly actionSurfaces?: Pick<UiSurfaceManager, 'open'>,
    private readonly invocation: UiEntityInvocationOpening = {},
    private readonly triggerRect: UiPopupTriggerRect | null = null,
  ) {
    this.language = language;
    this.levelPath = `${parentLevelPath}.level`;
  }
  isSelecting(): boolean {
    return this.saving;
  }
  open(): void {
    if (this.element) throw new Error('Entry creator already open.');
    if (
      !this.tree.isReady ||
      !this.nativeParent?.isActive ||
      this.nativeParent.levelPath !== this.parentLevelPath ||
      this.tree.context.getNode(this.parentLevelPath) !== this.nativeParent.level ||
      this.nativeParent.hasChild()
    ) {
      throw new Error('Native Entry Popup requires its exact available physical parent.');
    }
    const backdrop = document.createElement('div');
    backdrop.className = 'ejs-semantic-popup-backdrop manatos-list-popup-backdrop';
    const dialog = document.createElement('section');
    dialog.className = 'ejs-semantic-popup sign-in-dialog manatos-list-popup-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.tabIndex = -1;
    // The nested EntryPageHost alone marks the semantic #level DOM root.
    dialog.style.width = 'min(1080px, calc(100vw - 2rem))';
    dialog.style.maxHeight = 'calc(100vh - 2rem)';
    dialog.style.overflowY = 'auto';
    dialog.innerHTML = renderEntryPageHost();
    backdrop.append(dialog);
    document.body.append(backdrop);
    this.element = backdrop;
    try {
      this.nativeRuntime = new Ctx2UiEntryPageRuntime(this.tree, this.entityKey, undefined, {
        parent: this.nativeParent,
        host: 'popup',
        invocation: { ...this.invocation, purpose: this.mode, recordId: this.recordId },
        permissions: this.permissions,
        resourcePort: createUiBrowserSurfaceResourcePort(fetch, () => this.tree.currentPlatformId),
        enableCreate: this.permissions['create'] === true,
        enableUpdate: this.mode !== 'view',
        enableUIViewTransitions: true,
      });
      if (this.nativeRuntime.level.control.invocation.presentation.entryDensity === 'compact') {
        dialog.dataset.entryDensity = 'compact';
        dialog.style.width = 'min(540px, calc(100vw - 2rem))';
      }
      const callbacks: EjsEntryHostOptions = {
        host: 'popup',
        onUIViewStateChanged: () => this.viewSelector?.refresh(),
        mode: this.mode,
        permissions: this.permissions,
        canReadEntity: (entityKey) => this.entityCapabilitiesFor(entityKey).read === true,
        canCreateEntity: (entityKey) => this.entityCapabilitiesFor(entityKey).create === true,
        inspectorAllowed: () => this.inspectorAllowed() && this.inspectCtx !== undefined,
        inspectCtx: this.inspectCtx,
        openChangeReport: this.openChangeReport,
        actionSurfaces: this.actionSurfaces,
        debuggerForeground: this.debuggerForeground,
        debuggerRequested: this.debuggerRequested,
        debuggerDockWidth: this.debuggerDockWidth,
        languages: this.languages,
        selectLanguage: this.selectLanguage,
        initialFontScalePercent: this.initialFontScalePercent,
        parentLevelPath: this.parentLevelPath,
        onCancel: () => {
          if (!this.saving && !this.hasPendingReferenceSelection()) this.requestClose();
        },
        openReferenceViewer: this.openReferenceViewer,
        openValueObjectViewer: this.openValueObjectViewer,
        openReferenceList: this.openReferenceList,
        openReferenceCreator: this.openReferenceCreator,
        onCreated: (record: Readonly<Record<string, unknown>>, close: boolean) => {
          if (this.saving || !this.element || !this.nativeRuntime?.isActive) return;
          this.saving = true;
          void this.onCreated(record)
            .then((accepted) => {
              if (!this.element || !this.nativeRuntime?.isActive) return;
              if (accepted) {
                // A completed Create may close only after releasing its pending
                // selection guard. The manager still owns the dirty decision.
                this.saving = false;
                if (close) this.requestClose();
              } else
                this.showError(
                  resolveMetadataText('@UIS.EntryEntryCreatedButCannotSelected', this.language),
                );
            })
            .catch(() => {
              if (this.element && this.nativeRuntime?.isActive)
                this.showError(
                  resolveMetadataText('@UIS.EntryCreatedEntryCouldNotSelected', this.language),
                );
            })
            .finally(() => {
              this.saving = false;
            });
        },
      };
      this.mounted = mountCtx2EntryPageHost(
        dialog,
        this.tree,
        this.nativeRuntime,
        this.entityKey,
        this.recordId,
        this.language,
        callbacks,
      );
      {
        const runtime = this.nativeRuntime!;
        if (!runtime.isActive || runtime.levelPath !== this.levelPath)
          throw new Error('Native Entry Popup physical child retired during mount.');
        // Capture descendants while THIS physical owner is still identifiable.
        // The manager callback only schedules teardown; no CTX writes during
        // `deleting`. A same-path successor is never part of the captured set.
        this.stopNativeRetirement = this.tree.context.subscribe(
          runtime.surface.level,
          'deleting',
          () => this.onNativeRetired?.(),
          { includeDescendants: false, label: 'ejs-entry-popup:owner-retired' },
        );
      }
      const viewHolder = dialog.ownerDocument.createElement('div');
      this.viewSelector = mountEntryUIViewSelector(
        viewHolder,
        this.entityKey,
        () => this.language,
        () => ({
          key: this.mounted?.getSelectedUIView() ?? 'main',
          mode: this.mounted?.getEntryMode() ?? this.mode,
          busy: this.saving || this.mounted?.isUIViewBusy() !== false,
        }),
        (key) => this.mounted?.selectUIView(key),
      );
      this.title = PopupTitle.mount(dialog, {
        leadingControl: viewHolder,
        title: this.titleModel(),
        language: () => this.language,
        languages: this.languages(),
        selectLanguage: this.selectLanguage,
        showLanguageSelection: true,
        showClose: this.nativeRuntime.level.control.invocation.allowXClosure,
        showFontScale: true,
        initialFontScalePercent: this.initialFontScalePercent(),
        showDebugger: true,
        debuggerRequested: () => this.debuggerRequested(this.levelPath),
        flowDebuggerRequested: () => {},
        closeRequested: () => {
          if (
            this.nativeRuntime?.isActive &&
            this.nativeRuntime.level.control.invocation.allowXClosure &&
            !this.saving &&
            !this.hasPendingReferenceSelection()
          )
            this.requestClose();
        },
      });
      if (!this.nativeRuntime?.isActive)
        throw new Error('Native Entry Popup retired during chrome construction.');
      this.modal = acquireEjsModal(document, () => dialog, this.debuggerForeground);
      if (this.nativeRuntime.level.control.invocation.presentation.anchorToTrigger)
        this.stopPlacement = placeUiPopupAtTrigger(dialog, this.triggerRect);
      backdrop.addEventListener('click', this.onBackdrop);
      document.addEventListener('keydown', this.onKeydown, true);
      dialog.focus();
    } catch (error) {
      try {
        this.dispose();
      } catch {
        /* preserve opening error */
      }
      throw error;
    }
  }
  private titleModel() {
    const title = this.nativeRuntime?.isActive
      ? this.nativeRuntime.level.control.invocation.presentation.title
      : undefined;
    return {
      icon:
        this.mode === 'create'
          ? 'bi-plus-circle'
          : this.mode === 'edit'
            ? 'bi-pencil-square'
            : 'bi-eye',
      title:
        title !== undefined
          ? resolveMetadataText(title, this.language)
          : uiEntryCaption(this.entityKey, null, this.language),
      subtitle:
        this.mode === 'create'
          ? resolveMetadataText('@UIS.EntryCreateRelatedEntry', this.language)
          : this.mode === 'edit'
            ? resolveMetadataText('@UIS.EntryEditRelatedEntry', this.language)
            : resolveMetadataText('@UIS.EntryViewRelatedEntry', this.language),
    };
  }
  private showError(message: string): void {
    const header = this.element?.querySelector<HTMLElement>('[data-entry-layout="Header"]');
    if (header) {
      header.hidden = false;
      header.textContent = message;
    }
  }
  private hasPendingReferenceSelection(): boolean {
    // A failed view recovery must never trap the popup behind a stale selector.
    if (this.mounted?.hasFailedUIViewRecovery()) return false;
    return Boolean(
      this.element?.querySelector(
        '[data-entry-reference-selector]:not([hidden])[data-reference-selecting="true"]',
      ),
    );
  }
  private readonly onBackdrop = (event: MouseEvent): void => {
    if (
      event.target === this.element &&
      this.modal?.isTopmost() &&
      this.nativeRuntime?.isActive &&
      this.nativeRuntime.level.control.invocation.allowBackdropClosure &&
      !this.saving &&
      !this.hasPendingReferenceSelection()
    )
      this.requestClose();
  };
  private readonly onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !this.modal?.isTopmost() || this.saving) return;
    if (this.element && entryCollectionEditorOwnsKey(this.element, event)) return;
    if (
      this.viewSelector &&
      event.target instanceof Node &&
      this.viewSelector.element.contains(event.target)
    )
      return;
    if (this.hasPendingReferenceSelection()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    // A child quick selector owns its own first Escape, not the Entry modal.
    if (
      event.target instanceof Element &&
      event.target.closest('[data-entry-reference-selector]:not([hidden])')
    )
      return;
    if (this.debuggerForeground() && !this.element?.contains(event.target as Node)) return;
    event.preventDefault();
    event.stopPropagation();
    this.requestClose();
  };
  refreshLanguage(language: MetadataLanguage): void {
    if (!this.element || this.language === language) return;
    this.language = language;
    this.mounted?.updateLanguage(language);
    this.title?.updateTitle(this.titleModel());
    this.title?.updateLanguage();
    this.viewSelector?.refresh();
  }
  refreshDebuggerControls(allowed: boolean): void {
    this.title?.updateDebugger(allowed, this.debuggerForeground());
    this.mounted?.refreshPictureDebugger();
    const dialog = this.element?.querySelector<HTMLElement>('[role="dialog"]');
    const width = allowed && this.debuggerForeground() ? this.debuggerDockWidth() : null;
    if (this.element)
      this.element.style.paddingRight =
        width !== null && width > 0 ? `${Math.round(width) + 16}px` : '';
    if (dialog) {
      if (this.debuggerForeground()) dialog.removeAttribute('aria-modal');
      else dialog.setAttribute('aria-modal', 'true');
    }
  }
  dispose(): void {
    this.stopPlacement?.();
    this.stopPlacement = null;
    this.stopNativeRetirement?.();
    this.stopNativeRetirement = null;
    document.removeEventListener('keydown', this.onKeydown, true);
    this.element?.removeEventListener('click', this.onBackdrop);
    // A throwing presentation disposer must never retain the actual Entry
    // owner, its private pictures, the modal lease or stale DOM chrome.
    let firstError: unknown;
    const release = (work: () => void): void => {
      try {
        work();
      } catch (error) {
        firstError ??= error;
      }
    };
    const selector = this.viewSelector;
    this.viewSelector = null;
    if (selector) release(() => selector.dispose());
    const title = this.title;
    this.title = null;
    if (title) release(() => title.dispose());
    const mounted = this.mounted;
    this.mounted = null;
    if (mounted) release(() => mounted.destroy());
    const native = this.nativeRuntime;
    this.nativeRuntime = null;
    if (native) release(() => native.dispose());
    const modal = this.modal;
    this.modal = null;
    if (modal) release(() => modal.release());
    const element = this.element;
    this.element = null;
    if (element) release(() => element.remove());
    if (firstError !== undefined) throw firstError;
  }
}
