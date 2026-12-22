import {
  ChangeDetectorRef,
  Component,
  computed,
  ElementRef,
  ErrorHandler,
  Injectable,
  afterEveryRender,
  OnDestroy,
  ViewEncapsulation,
  effect,
  forwardRef,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { resolveMetadataText, type MetadataLanguage } from '@manatos/shared/modern';
import { EntryContext } from './EntryContext';
import {
  entryChangeReportForLevel,
  entrySaveBlocksClose,
  entrySaveRecoveryCaption,
  entryRestoredCreate,
  uiEntryFooterActions,
  uiEntryFooterCommandsReady,
  discardEntryCredentialTransaction,
  refreshEntryCredentialWorkflow,
  type Ctx2UiRoot,
  type Ctx2UiEntryPageRuntime,
  type Ctx2UiSurfaceRuntime,
  type UiChangeReport,
} from '@manatos/shared-ui';
import { EntryTabs } from './EntryTabs';
import type { UiEntryLayoutItem } from '@manatos/shared-ui';
import { EntryLayout } from './EntryLayout';
import { EntryTabPresentation } from './EntryTabPresentation';
import { EntryChangeStatus } from './EntryChangeStatus';
import { PictureEditorPopup } from './picture/PictureEditorPopup';
import { SurfaceActions } from '../../surfaces/SurfaceActions';

/** Scoped Angular error boundary for view-owned components.
 * Normal Angular error reporting is retained; only active Entry view switches
 * additionally receive the error for recovery by the shared coordinator.
 */
@Injectable()
class EntryViewRenderErrorHandler implements ErrorHandler {
  private readonly entry = inject(EntryContext);
  private readonly parent = inject(ErrorHandler, { optional: true, skipSelf: true });
  handleError(error: unknown): void {
    const pending = this.entry.pendingUIViewTransition();
    if (pending)
      queueMicrotask(() => {
        const active = this.entry.pendingUIViewTransition();
        if (active?.generation === pending.generation && active.viewKey === pending.viewKey)
          this.entry.reportUIViewRenderError(error);
      });
    this.parent?.handleError(error);
  }
}

/** One Surface Host; Entry content and tabs belong to a shared semantic runtime.
 * UIS ownership: Entry Surface lifecycle, dirty-close decisions and action dispatch; embedded children own tabs and field markup. Do not move Field markup or CTX ownership into this host; it only mounts and dispatches. */
@Component({
  selector: 'manatos-entry-page-host',
  standalone: true,
  providers: [
    forwardRef(() => EntryContext),
    { provide: ErrorHandler, useClass: EntryViewRenderErrorHandler },
  ],
  encapsulation: ViewEncapsulation.None,
  imports: [
    EntryTabs,
    EntryLayout,
    EntryTabPresentation,
    EntryChangeStatus,
    SurfaceActions,
    PictureEditorPopup,
  ],
  styleUrls: ['./Entry.css', '../fields/FieldDisplay.css', '../fields/FormField.css'],
  templateUrl: './EntryPageHost.html',
})
export class EntryPageHost implements OnDestroy {
  /** Resolve native presentation text without changing UIS state. */
  protected uiText(key: string, language: 'EN' | 'EL'): string {
    return resolveMetadataText(`@UIS.${key}`, language);
  }

  readonly nativeRoot = input<Ctx2UiRoot | null>(null);
  readonly nativeRuntime = input<Ctx2UiEntryPageRuntime | null>(null);
  readonly nativeParent = input<Ctx2UiSurfaceRuntime | null>(null);
  readonly entityKey = input.required<string>();
  readonly recordId = input.required<string>();
  readonly language = input<MetadataLanguage>('EN');
  readonly hostKind = input<'page' | 'popup'>('page');
  readonly showEntryActions = input(true);
  readonly entryMode = input<'view' | 'edit' | 'create' | null>(null);
  readonly parentLevelPath = input<string | null>(null);
  readonly permissions = input<Readonly<Record<string, boolean>>>({});
  readonly inspectorAllowed = input(false);
  readonly captionChanged = output<string>();
  readonly saved = output<{
    record: Readonly<Record<string, unknown>>;
    close: boolean;
    notice?: string;
  }>();
  readonly dismissed = output<void | 'saved'>();
  /** Page title sends requested views through normal Angular inputs, without host lookup. */
  readonly titleUIViewRequest = input<{
    id: number;
    entityKey: string;
    recordId: string;
    key: string;
  } | null>(null);
  readonly titleUIViewError = output<string>();
  protected readonly saveRecoveryCaption = entrySaveRecoveryCaption;
  protected readonly footerActions = computed(() => {
    const level = this.entry.level();
    const runtime = this.entry.runtimeCatalogue();
    if (!level || !runtime) return [];
    return uiEntryFooterActions(this.entityKey(), this.language(), {
      mode: level.state.entry.mode,
      permissions: level.state.entry.permissions,
      record: this.presentedRecord(),
      viewKey: level.state.entry.uiViewKey,
      expressionContext: this.entry.presentationExpressionContext ?? undefined,
      runtime,
    });
  });
  protected readonly commandsReady = computed(
    () => !this.initializationVeil() && uiEntryFooterCommandsReady(this.entry.level()?.state.entry),
  );
  protected readonly exitBlocked = computed(() =>
    entrySaveBlocksClose(this.entry.level()?.state.entry),
  );
  private pendingSaveClose = false;
  private pendingSaveCreating = false;
  protected async surfaceAction(action: string): Promise<void> {
    if (action === 'cancel' || action === 'close') {
      if (!this.exitBlocked()) this.dismissed.emit();
      return;
    }
    if (action.startsWith('entry-action:')) {
      if (
        this.commandsReady() &&
        (await this.entry.runFooterAction(action.slice('entry-action:'.length))) === 'deleted'
      )
        this.dismissed.emit();
      return;
    }
    if (action === 'cancel-save-confirmation') {
      this.pendingSaveClose = false;
      this.pendingSaveCreating = false;
      this.entry.cancelSaveConfirmation();
      return;
    }
    const resume = action === 'resume-save';
    const level = this.entry.level();
    const state = level?.state.entry;
    if (
      this.initializationVeil() ||
      !state ||
      state.saving ||
      state.loading ||
      (resume
        ? !state.saveRecoveryAction
        : (action !== 'save' && action !== 'save-close') ||
          !state.saveReady ||
          this.footerActions().find((candidate) => candidate.kind === 'save')?.enabled !== true)
    )
      return;
    if (!resume) {
      this.pendingSaveClose = action === 'save-close';
      this.pendingSaveCreating = state.mode === 'create';
    }
    const close = this.pendingSaveClose;
    const creating =
      this.pendingSaveCreating ||
      (resume && this.hostKind() === 'page' && this.recordId() === 'new');
    const complete = (record: Readonly<Record<string, unknown>> | null): void => {
      if (
        !this.entry.runtimeCatalogue() ||
        this.entry.level()?.control.instanceId !== level?.control.instanceId
      )
        return;
      if (!record) {
        const recovery = this.entry.level()?.state.entry.saveRecoveryAction;
        if (recovery !== 'recover' && recovery !== 'confirm' && recovery !== 'refresh') {
          this.pendingSaveClose = false;
          this.pendingSaveCreating = false;
          const restored = entryRestoredCreate(this.entry.level());
          if (restored)
            this.saved.emit({ record: restored.record, close: false, notice: restored.notice });
        }
        return;
      }
      this.pendingSaveClose = false;
      this.pendingSaveCreating = false;
      // A created page must adopt the persisted identity before any requested exit.
      // Reference-creation popups keep their existing caller completion contract.
      if (creating) {
        const notice = this.entry.level()?.state.entry.saveNotice;
        this.saved.emit({ record, close: close && !notice, ...(notice ? { notice } : {}) });
      } else if (close) this.dismissed.emit('saved');
    };
    await (resume ? this.entry.resumeSave(complete) : this.entry.save(complete));
  }
  protected readonly entry = inject(EntryContext);
  private readonly element = inject(ElementRef<HTMLElement>);
  private readonly changeDetector = inject(ChangeDetectorRef);
  /** Form readiness includes its first physical Angular render, not optional collections. */
  protected readonly initialRenderReady = signal(false);
  protected presentedRecord() {
    const level = this.entry.level();
    return level?.state.entry.authorizationRefreshPending ? null : level?.data.current;
  }
  /** Cover only actual loading and the first mounted view; no presentation timer. */
  protected readonly initializationVeil = computed(() => {
    const level = this.entry.level();
    if (!level) return true;
    const state = level.state.entry;
    return !state.error && !state.recoveryFailed && (state.loading || !this.initialRenderReady());
  });
  protected readonly initializationFailed = computed(() => {
    const level = this.entry.level();
    return !!level?.state.entry.error && !level.data.current && !level.state.entry.loading;
  });
  private readyInstance = '';
  readonly uiViewKey = () => this.entry.level()?.state.entry.uiViewKey ?? 'main';
  readonly uiViews = () => this.entry.viewOptions();
  readonly uiViewBusy = () => {
    const state = this.entry.level()?.state.entry;
    return (
      !state ||
      state.loading ||
      state.saving ||
      state.switching ||
      state.calcsPending ||
      state.recoveryFailed === true ||
      state.authorizationRefreshPending === true
    );
  };
  readonly uiViewError = signal('');
  async selectUIView(viewKey: string): Promise<void> {
    try {
      await this.entry.selectUIView(viewKey);
      this.uiViewError.set('');
      this.titleUIViewError.emit('');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.uiViewError.set(message);
      this.titleUIViewError.emit(message);
    }
  }
  private lastFocusedInstance = '';
  private focusFirstEditable(instanceId: string): void {
    queueMicrotask(() => {
      if (
        this.lastFocusedInstance !== instanceId ||
        this.entry.level()?.control.invocation.behavior.autofocus === false ||
        this.initializationVeil() ||
        !this.initialRenderReady()
      )
        return;
      const root: HTMLElement = this.element.nativeElement;
      // Initialization must not steal deliberate focus from Close/Cancel or popup chrome.
      const active = root.ownerDocument.activeElement;
      if (active && active !== root.ownerDocument.body) return;
      const visible = root.querySelector<HTMLElement>('[data-entry-tab-index]:not([hidden])');
      const input = visible?.querySelectorAll<HTMLElement>(
        'input:not([disabled]):not([readonly]):not([type=hidden]):not([tabindex="-1"]), ' +
          'textarea:not([disabled]):not([readonly]), select:not([disabled]):not([tabindex="-1"])',
      );
      for (const element of input ?? []) {
        if (
          element.closest('[hidden], [aria-hidden="true"], [inert]') ||
          element.getClientRects().length === 0
        )
          continue;
        element.focus({ preventScroll: true });
        break;
      }
    });
  }
  readonly changeReportRequested = output<UiChangeReport>();
  protected changeIndicator(): string {
    return resolveMetadataText(
      this.entry.level()?.state.entry.dirty ? '@CM.UnsavedChanges' : '@CM.NoChanges',
      this.language(),
    );
  }
  protected reviewChanges(): void {
    const level = this.entry.level();
    if (level?.state.entry.recoveryFailed || level?.state.entry.authorizationRefreshPending) return;
    const report = entryChangeReportForLevel(level, this.language(), this.entry.runtimeCatalogue());
    if (report?.count) this.changeReportRequested.emit(report);
  }

  constructor() {
    effect(() => {
      const request = this.titleUIViewRequest();
      if (!request || this.hostKind() !== 'page') return;
      if (request.entityKey !== this.entityKey() || request.recordId !== this.recordId()) return;
      queueMicrotask(() => {
        if (this.titleUIViewRequest()?.id === request.id) void this.selectUIView(request.key);
      });
    });
    // Angular renders after CTX subscriptions return. Acknowledge the *actual*
    // mounted view only after a complete Angular render, not inside selectUIView.
    // A failure that prevents rendering is handled by the shared timeout/rollback.
    afterEveryRender(() => {
      refreshEntryCredentialWorkflow(
        this.element.nativeElement,
        (key, input, ready) => this.entry.stageRecordSavingOperation(key, input, ready),
        (key) => this.entry.getRecordSavingOperation(key),
      );
      const pending = this.entry.pendingUIViewTransition();
      if (!pending) {
        const level = this.entry.level();
        if (
          level &&
          !level.state.entry.loading &&
          !level.state.entry.error &&
          !this.initialRenderReady() &&
          this.mountedViewReady()
        ) {
          this.initialRenderReady.set(true);
          // Focus only after Angular has rendered the newly uncovered form.
          return;
        }
        if (
          level?.data.current &&
          this.initialRenderReady() &&
          !this.initializationVeil() &&
          !level.state.entry.error &&
          this.lastFocusedInstance !== level.control.instanceId
        ) {
          this.lastFocusedInstance = level.control.instanceId;
          this.focusFirstEditable(level.control.instanceId);
        }
        return;
      }
      try {
        const level = this.entry.level();
        if (!level || level.state.entry.uiViewKey !== pending.viewKey) return;
        if (!this.mountedViewReady()) return;
        this.entry.acknowledgeUIViewRendered(pending.generation, pending.viewKey);
      } catch (error) {
        this.entry.reportUIViewRenderError(error);
      }
    });
    effect((onCleanup) => {
      const root = this.nativeRoot();
      const runtime = this.nativeRuntime();
      const parent = this.nativeParent();
      if (!root || !runtime)
        throw new Error('Angular Entry requires a physical CTX2 root and owned runtime');
      // An Entry Page may be nested only under the exact registered List owner.
      if (parent ? parent.levelPath !== this.parentLevelPath() : this.parentLevelPath() !== null)
        throw new Error('Native Angular Entry presentation parent path mismatch');
      this.entry.bindNative(root, runtime, this.entityKey(), this.recordId(), this.language(), {
        host: this.hostKind(),
        parentSurface: parent,
        parentLevelPath: this.parentLevelPath(),
        mode: this.entryMode(),
      });
      const unbindRenderer = runtime.content?.bindRecoveryRenderer({
        root: this.element.nativeElement,
        ready: () =>
          this.nativeRuntime() === runtime &&
          runtime.isActive &&
          this.initialRenderReady() &&
          this.mountedViewReady(),
        refresh: () => this.changeDetector.detectChanges(),
        language: () => this.language(),
        openRecoveryPicture: (field, files, collection) =>
          this.entry.openPictureEditor(field, files, collection),
      });
      if (unbindRenderer) onCleanup(unbindRenderer);
      // Language changes reuse the same Entry. Reset physical readiness only for a new instance.
      const id = untracked(() => this.entry.level()?.control.instanceId ?? '');
      if (id !== this.readyInstance) {
        this.readyInstance = id;
        this.pendingSaveClose = false;
        this.pendingSaveCreating = false;
        this.initialRenderReady.set(false);
      }
      // Opening an Entry retires the previous runtime and resets eligibility.
      // Reapply the current host's permission after opening, including nested popups.
      this.entry.inspectorAllowed.set(this.inspectorAllowed());
    });
    effect(() => {
      const level = this.entry.level();
      if (
        level &&
        (level.state.entry.authorizationRefreshPending ||
          (!level.state.entry.loading &&
            ((level.data.current && !level.state.entry.error) || level.state.entry.recoveryFailed)))
      ) {
        this.captionChanged.emit(this.entry.caption());
      }
    });
  }
  /** A rendered tab panel alone is not a mounted view. Verify every declared
   * layout slot and each visible Field's actual typed control/representation.
   * Angular owns the child instances; this only acknowledges their DOM readiness.
   */
  private mountedViewReady(): boolean {
    const tabs = this.entry.tabs();
    const root: HTMLElement = this.element.nativeElement;
    const panels = root.querySelectorAll<HTMLElement>('[data-entry-tab-index]');
    if (panels.length !== tabs.length) return false;
    const mounted = (panel: HTMLElement, items: readonly UiEntryLayoutItem[]): boolean => {
      for (const item of items) {
        const slot = Array.from(panel.querySelectorAll<HTMLElement>('[data-entry-layout-id]')).find(
          (node) => node.dataset['entryLayoutId'] === item.layoutId,
        );
        if (item.kind === 'field' && !this.entry.field(item.field, item.label)?.visible) {
          if (slot) return false;
          continue;
        }
        if (!slot) return false;
        if (item.kind === 'field') {
          if (slot.hasAttribute('data-entry-representation')) continue;
          const typed = slot.querySelector<HTMLElement>('[data-entry-typed-field]');
          if (!typed?.firstElementChild) return false;
        } else if ('content' in item && !mounted(panel, item.content)) return false;
      }
      return true;
    };
    return tabs.every((tab, index) => {
      const panel = Array.from(panels).find(
        (node) => node.dataset['entryTabIndex'] === String(index),
      );
      return !!panel && mounted(panel, tab.layout);
    });
  }

  ngOnDestroy(): void {
    discardEntryCredentialTransaction(this.element.nativeElement);
    this.entry.dispose();
  }
}
