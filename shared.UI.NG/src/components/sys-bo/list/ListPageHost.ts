import {
  uiListClearAllowed,
  uiListConfirmableSelection,
  uiListRowExcluded,
} from '@manatos/shared-ui';
import {
  Component,
  ElementRef,
  OnDestroy,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import type { MetadataLanguage } from '@manatos/shared/modern';
import {
  UiDelayedActivityPresentation,
  type Ctx2UiRoot,
  type Ctx2UiListRuntime,
  type Ctx2UiSurfaceRuntime,
} from '@manatos/shared-ui';
import { ListContext } from './ListContext';
import { List } from './List';
import { SurfaceActions } from '../../surfaces/SurfaceActions';

/** Existing Page supplies breadcrumb/title; this Host attaches one canonical UI surface.
 * UIS ownership: the List Surface mounting boundary and host-owned lifecycle; the List child owns toolbar/row composition. Do not move row/cell/toolbar markup into this host; it only mounts and dispatches. */
@Component({
  selector: 'manatos-list-page-host',
  standalone: true,
  imports: [List, SurfaceActions],
  providers: [ListContext],
  templateUrl: './ListPageHost.html',
})
export class ListPageHost implements OnDestroy {
  readonly nativeRoot = input<Ctx2UiRoot | null>(null);
  readonly nativeRuntime = input<Ctx2UiListRuntime | null>(null);
  readonly nativeParent = input<Ctx2UiSurfaceRuntime | null>(null);
  readonly entityKey = input.required<string>();
  readonly language = input<MetadataLanguage>('EN');
  readonly hostKind = input<'page' | 'popup'>('page');
  readonly parentLevelPath = input<string | null>(null);
  readonly canCreate = input(false);
  readonly createRequested = output<void>();
  /** Rows only modify the List's pending selection; the Select action alone commits it. */
  readonly rowSelected = output<readonly string[]>();
  readonly pendingSelectionChanged = output<void>();
  readonly actionRequested = output<'cancel' | 'select'>();
  readonly selectionBusy = input(false);
  protected readonly listContext = inject(ListContext);
  private readonly hostElement = inject(ElementRef<HTMLElement>);
  protected readonly openingVeil = signal(true);
  protected readonly openingSpinner = signal(false);
  private readonly openingActivity = new UiDelayedActivityPresentation((state) => {
    this.openingVeil.set(state.covering);
    this.openingSpinner.set(state.visible);
  });
  private openingInstance = '';
  private openingCompleted = false;
  private openingObservedLoading = false;
  protected readonly selectReady = computed(() => {
    const level = this.listContext.level();
    return !!level && uiListConfirmableSelection(level) !== null;
  });
  protected readonly allowClear = computed(() => {
    const invocation = this.listContext.level()?.control.invocation;
    return invocation?.purpose === 'select' && invocation.behavior.allowClear;
  });
  protected readonly clearReady = computed(() => {
    const level = this.listContext.level();
    return !!level && uiListClearAllowed(level);
  });
  private lastFocusedInstance = '';
  private focusOnOpen(instanceId: string): void {
    queueMicrotask(() => {
      if (
        this.lastFocusedInstance !== instanceId ||
        this.openingVeil() ||
        this.listContext.level()?.control.invocation.behavior.autofocus === false
      )
        return;
      const root: HTMLElement = this.hostElement.nativeElement;
      // Preserve a user-selected Cancel/Select control while the List opens.
      const active = root.ownerDocument.activeElement;
      const dialog = root.closest('[role="dialog"]');
      if (active && active !== root.ownerDocument.body && active !== dialog) return;
      const input = root.querySelector<HTMLInputElement>(
        'input:not([type="hidden"]):not([disabled]):not([readonly]), textarea:not([disabled])',
      );
      if (
        input &&
        !input.closest('[hidden], [inert], [aria-hidden="true"]') &&
        input.getClientRects().length > 0
      )
        input.focus({ preventScroll: true });
    });
  }

  constructor() {
    this.openingActivity.setPending(true);
    effect(() => {
      const level = this.listContext.level();
      if (!level) return;
      if (level.control.instanceId !== this.openingInstance) {
        this.openingInstance = level.control.instanceId;
        this.openingCompleted = false;
        this.openingObservedLoading = false;
        // Restart the delay when a reused Host receives a new Surface instance.
        // A pending timer from the previous List must not follow its replacement.
        this.openingActivity.setPending(false, true);
        this.openingActivity.setPending(true);
      }
      if (level.state.list.loading) this.openingObservedLoading = true;
      if (
        !this.openingCompleted &&
        !level.state.list.loading &&
        (this.openingObservedLoading || !!level.state.list.error)
      ) {
        this.openingCompleted = true;
        this.openingActivity.setPending(false, !!level.state.list.error);
      }
    });
    effect(() => {
      const level = this.listContext.level();
      if (
        level &&
        !level.state.list.loading &&
        !level.state.list.error &&
        !this.openingVeil() &&
        this.lastFocusedInstance !== level.control.instanceId
      ) {
        this.lastFocusedInstance = level.control.instanceId;
        this.focusOnOpen(level.control.instanceId);
      }
    });
    effect(() => {
      this.listContext.createAllowed.set(
        this.hostKind() === 'page' &&
          this.listContext.level()?.control.invocation.behavior.selection === 'none' &&
          this.canCreate(),
      );
    });
    effect(() => {
      const nativeRoot = this.nativeRoot();
      const nativeRuntime = this.nativeRuntime();
      const nativeParent = this.nativeParent();
      if (!nativeRoot || !nativeRuntime)
        throw new Error('Angular List requires a physical CTX2 root and owned runtime');
      if (
        this.hostKind() === 'popup'
          ? !nativeParent || nativeParent.levelPath !== this.parentLevelPath()
          : nativeParent !== null || this.parentLevelPath() !== null
      )
        throw new Error('Native Angular List presentation parent path mismatch');
      this.listContext.bindNative(nativeRoot, nativeRuntime, this.entityKey(), this.language(), {
        host: this.hostKind(),
        parentSurface: nativeParent,
      });
    });
  }
  protected action(event: Event): void {
    const button =
      event.target instanceof Element
        ? event.target.closest<HTMLButtonElement>('[data-surface-action]')
        : null;
    const id = button && !button.disabled ? button.dataset['surfaceAction'] : undefined;
    if (id === 'cancel') this.actionRequested.emit('cancel');
    if (id === 'clear' && !this.selectionBusy() && this.clearReady()) this.rowSelected.emit([]);
    if (id === 'select' && !this.selectionBusy() && this.selectReady()) {
      const level = this.listContext.level();
      const selected = level && uiListConfirmableSelection(level);
      if (selected) this.rowSelected.emit(selected);
    }
  }
  protected selectRow(id: string): void {
    if (this.selectionBusy()) return;
    if (this.listContext.selectRow(id)) this.pendingSelectionChanged.emit();
  }
  protected confirmRow(id: string): void {
    if (this.hostKind() !== 'popup' || this.selectionBusy()) return;
    const level = this.listContext.level();
    if (
      !level ||
      level.state.list.selectionMode !== 'single' ||
      level.state.list.loading ||
      level.state.list.error
    )
      return;
    if (uiListRowExcluded(level, id) || !level.data.list.some((row) => row['id'] === id)) return;
    this.selectRow(id);
    const current = this.listContext.level();
    const selected = current && uiListConfirmableSelection(current);
    if (selected?.[0] === id) this.rowSelected.emit(selected);
  }
  ngOnDestroy(): void {
    this.openingActivity.dispose();
    this.listContext.dispose();
  }
}
