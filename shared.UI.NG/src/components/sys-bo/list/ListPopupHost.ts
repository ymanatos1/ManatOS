import { resolveMetadataText } from '@manatos/shared/modern';
import {
  AfterViewInit,
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  ViewEncapsulation,
  computed,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import type { MetadataLanguage } from '@manatos/shared/modern';
import {
  uiListEntityLabel,
  type UiLanguageDefinition,
  type Ctx2UiRoot,
  type Ctx2UiListRuntime,
  type Ctx2UiSurfaceRuntime,
} from '@manatos/shared-ui';
import { bindNgNativeListPopupOwner } from '../../../runtime/surfaces/ng-native-list-popup-owner';
import { uiModalHost, type UiModalLease } from '../../../runtime/modal-host';
import { PopupTitle } from '../../surfaces/PopupTitle';
import { ListPageHost } from './ListPageHost';

/** Popup chrome only: the child ListPageHost owns the ONE nested List #level. */
@Component({
  selector: 'manatos-list-popup-host',
  standalone: true,
  imports: [PopupTitle, ListPageHost],
  encapsulation: ViewEncapsulation.None,
  templateUrl: './ListPopupHost.html',
  styleUrls: ['./ListPopupHost.css', '../../auth/AuthPopup.css'],
})
export class ListPopupHost implements OnInit, AfterViewInit, OnDestroy {
  readonly nativeRoot = input<Ctx2UiRoot | null>(null);
  readonly nativeRuntime = input<Ctx2UiListRuntime | null>(null);
  readonly nativeParent = input<Ctx2UiSurfaceRuntime | null>(null);
  readonly entityKey = input.required<string>();
  readonly parentLevelPath = input.required<string>();
  readonly language = input<MetadataLanguage>('EN');
  readonly debuggerForeground = input(false);
  readonly debuggerAllowed = input(false);
  readonly debuggerDocked = input(false);
  readonly debuggerDockWidth = input<number | null>(null);
  readonly currentLanguage = input<UiLanguageDefinition | null>(null);
  readonly languages = input<readonly UiLanguageDefinition[]>([]);
  readonly initialFontScalePercent = input(100);
  readonly fontScalePercent = signal(100);
  readonly languageSelected = output<string>();
  readonly debuggerRequested = output<string>();
  readonly selected = output<readonly string[]>();
  readonly dismissed = output<void>();
  /** Physical retirement is a UI-only notification; manager owns ComponentRef cleanup. */
  readonly ownerRetired = output<void>();
  readonly title = computed(() => ({
    icon: 'bi-list-ul',
    title:
      this.nativeRuntime()?.isActive &&
      this.nativeRuntime()!.level.control.invocation.presentation.title
        ? resolveMetadataText(
            this.nativeRuntime()!.level.control.invocation.presentation.title!,
            this.language(),
          )
        : uiListEntityLabel(this.entityKey(), this.language(), this.nativeRoot() ?? undefined),
    subtitle: resolveMetadataText('@UIS.ListSelectExistingEntry', this.language()),
  }));
  private readonly dialog = viewChild<ElementRef<HTMLElement>>('dialog');
  private stopNativeOwner: (() => void) | null = null;
  private modal: UiModalLease | null = null;
  readonly selectionError = signal('');
  readonly selecting = signal(false);
  setSelecting(value: boolean): void {
    this.selecting.set(value);
  }
  /** The owner may become invalid on a session transition before its `deleting`
   * event and deferred Angular teardown reach this component. Fail closed. */
  private canInteract(): boolean {
    if (!this.alive) return false;
    const root = this.nativeRoot();
    if (!root) return false;
    const runtime = this.nativeRuntime();
    const parent = this.nativeParent();
    return (
      root.isReady &&
      !!runtime?.isActive &&
      !!parent?.isActive &&
      root.context.getNode(parent.levelPath) === parent.level &&
      root.context.getNode(runtime.levelPath) === runtime.surface.level &&
      parent.level.getChild('level') === runtime.surface.level
    );
  }
  /** The popup is always dismissible while its own physical owner is active,
   * including during a pending reference selection request. */
  protected dismiss(): void {
    if (this.canInteract()) this.dismissed.emit();
  }
  private alive = true;

  ngOnInit(): void {
    const root = this.nativeRoot();
    const runtime = this.nativeRuntime();
    const parent = this.nativeParent();
    if (!root || !runtime || !parent)
      throw new Error('Native Angular List Popup requires a physical CTX2 owner and parent');
    this.stopNativeOwner = bindNgNativeListPopupOwner(
      root,
      runtime,
      parent,
      {
        entityKey: this.entityKey(),
        parentLevelPath: this.parentLevelPath(),
      },
      () => {
        if (!this.alive || this.nativeRoot() !== root || this.nativeRuntime() !== runtime) return;
        this.alive = false;
        this.modal?.release();
        this.modal = null;
        this.ownerRetired.emit();
      },
    );
  }

  protected setFontScale(percent: number): void {
    this.fontScalePercent.set(percent);
  }
  ngAfterViewInit(): void {
    if (!this.canInteract()) return;
    this.fontScalePercent.set(this.initialFontScalePercent());
    this.modal = uiModalHost.acquire(
      document,
      () => this.dialog()?.nativeElement ?? null,
      () => this.debuggerForeground(),
    );
    const dialog = this.dialog()?.nativeElement;
    const search = dialog?.querySelector<HTMLInputElement>('input[type=search]:not([disabled])');
    if (
      this.nativeRuntime()?.level.control.invocation.behavior.autofocus !== false &&
      search?.getClientRects().length
    )
      search.focus({ preventScroll: true });
    else dialog?.focus();
  }
  protected allowXClosure(): boolean {
    const runtime = this.nativeRuntime();
    return runtime?.isActive === true && runtime.level.control.invocation.allowXClosure;
  }
  protected requestXClose(): void {
    if (this.allowXClosure()) this.dismiss();
  }
  protected backdrop(event: MouseEvent): void {
    if (
      this.canInteract() &&
      this.nativeRuntime()?.level.control.invocation.allowBackdropClosure &&
      event.target === event.currentTarget &&
      this.modal?.isTopmost()
    )
      this.dismiss();
  }
  protected keyboard(event: KeyboardEvent): void {
    if (this.canInteract() && event.key === 'Escape' && this.modal?.isTopmost()) {
      if (this.debuggerForeground() && !this.dialog()?.nativeElement.contains(event.target as Node))
        return;
      event.preventDefault();
      event.stopPropagation();
      this.dismiss();
    }
  }
  protected action(id: 'cancel' | 'select'): void {
    if (id === 'cancel') this.dismiss();
  }
  protected inspect(): void {
    if (this.canInteract() && this.debuggerAllowed())
      this.debuggerRequested.emit(`${this.parentLevelPath()}.level`);
  }
  protected choose(ids: readonly string[]): void {
    if (!this.canInteract() || this.selecting()) return;
    this.selectionError.set('');
    this.selected.emit(ids);
  }
  selectionRejected(): void {
    this.selecting.set(false);
    this.selectionError.set(
      resolveMetadataText('@UIS.ListEntryNotEligibleSelection', this.language()),
    );
  }
  ngOnDestroy(): void {
    this.alive = false;
    this.stopNativeOwner?.();
    this.stopNativeOwner = null;
    this.modal?.release();
    this.modal = null;
  }
}
