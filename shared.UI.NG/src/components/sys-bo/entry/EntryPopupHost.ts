import { resolveMetadataText } from '@manatos/shared/modern';
import {
  AfterViewInit,
  OnInit,
  Component,
  ElementRef,
  OnDestroy,
  computed,
  input,
  output,
  signal,
  viewChild,
  ViewEncapsulation,
} from '@angular/core';
import { type MetadataLanguage } from '@manatos/shared/modern';
import {
  uiEntryCaption,
  placeUiPopupAtTrigger,
  type UiPopupTriggerRect,
  type UiLanguageDefinition,
  type UiChangeReport,
  type Ctx2UiRoot,
  type Ctx2UiEntryPageRuntime,
  type Ctx2UiSurfaceRuntime,
  uiCollectionEditorOwnsKey,
} from '@manatos/shared-ui';
import { bindNgNativeEntryPopupOwner } from '../../../runtime/surfaces/ng-native-entry-popup-owner';
import { uiModalHost, type UiModalLease } from '../../../runtime/modal-host';
import { PopupTitle } from '../../surfaces/PopupTitle';
import { EntryPageHost } from './EntryPageHost';
import { EntryUIViewSelector } from './EntryUIViewSelector';

/** Modal chrome only; the existing EntryPageHost owns the child #level. */
@Component({
  selector: 'manatos-entry-popup-host',
  standalone: true,
  imports: [PopupTitle, EntryPageHost, EntryUIViewSelector],
  encapsulation: ViewEncapsulation.None,
  templateUrl: './EntryPopupHost.html',
  styleUrls: ['../list/ListPopupHost.css', '../../auth/AuthPopup.css'],
})
export class EntryPopupHost implements OnInit, AfterViewInit, OnDestroy {
  readonly nativeRoot = input<Ctx2UiRoot | null>(null);
  readonly nativeRuntime = input<Ctx2UiEntryPageRuntime | null>(null);
  readonly nativeParent = input<Ctx2UiSurfaceRuntime | null>(null);
  readonly triggerRect = input<UiPopupTriggerRect | null>(null);
  readonly entityKey = input.required<string>();
  readonly recordId = input('new');
  readonly entryMode = input<'view' | 'edit' | 'create'>('create');
  readonly parentLevelPath = input.required<string>();
  readonly permissions = input<Readonly<Record<string, boolean>>>({});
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
  readonly created = output<{ record: Readonly<Record<string, unknown>>; close: boolean }>();
  readonly changeReportRequested = output<UiChangeReport>();
  readonly dismissed = output<void>();
  readonly ownerRetired = output<void>();
  protected readonly invocationPresentation = computed(() => {
    const runtime = this.nativeRuntime();
    return runtime?.isActive ? runtime.level.control.invocation.presentation : undefined;
  });
  readonly title = computed(() => {
    const title = this.invocationPresentation()?.title;
    return {
      icon:
        this.entryMode() === 'view'
          ? 'bi-eye'
          : this.entryMode() === 'edit'
            ? 'bi-pencil-square'
            : 'bi-plus-circle',
      title:
        title !== undefined
          ? resolveMetadataText(title, this.language())
          : uiEntryCaption(this.entityKey(), null, this.language(), this.nativeRoot() ?? undefined),
      subtitle:
        this.entryMode() === 'create'
          ? resolveMetadataText('@UIS.EntryCreateRelatedEntry', this.language())
          : this.entryMode() === 'edit'
            ? resolveMetadataText('@UIS.EntryEditRelatedEntry', this.language())
            : resolveMetadataText('@UIS.EntryViewRelatedEntry', this.language()),
    };
  });
  readonly selectionError = signal('');
  selectionRejected(): void {
    this.selectionError.set(
      resolveMetadataText('@UIS.EntryEntryCreatedButCannotSelected', this.language()),
    );
  }
  protected readonly entryContent = viewChild(EntryPageHost);
  private readonly dialog = viewChild<ElementRef<HTMLElement>>('dialog');
  private nativeGeneration: number | null = null;
  private modal: UiModalLease | null = null;
  private stopNativeOwner: (() => void) | null = null;
  private stopPlacement: (() => void) | null = null;
  private alive = true;
  private canInteract(): boolean {
    if (!this.alive) return false;
    const root = this.nativeRoot();
    if (!root) return false;
    const runtime = this.nativeRuntime();
    const parent = this.nativeParent();
    return (
      root.isReady &&
      root.sessionGeneration === this.nativeGeneration &&
      !!runtime?.isActive &&
      !!parent?.isActive &&
      root.context.getNode(parent.levelPath) === parent.level &&
      root.context.getNode(runtime.levelPath) === runtime.surface.level &&
      parent.level.getChild('level') === runtime.surface.level
    );
  }
  ngOnInit(): void {
    const root = this.nativeRoot();
    const runtime = this.nativeRuntime();
    const parent = this.nativeParent();
    if (!root || !runtime || !parent)
      throw new Error('Native Entry Popup requires a physical CTX2 owner and parent');
    this.nativeGeneration = root.sessionGeneration;
    this.stopNativeOwner = bindNgNativeEntryPopupOwner(
      root,
      runtime,
      parent,
      {
        entityKey: this.entityKey(),
        parentLevelPath: this.parentLevelPath(),
        recordId: this.recordId(),
        mode: this.entryMode(),
      },
      () => {
        if (!this.alive || this.nativeRuntime() !== runtime || this.nativeRoot() !== root) return;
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
    if (dialog && this.invocationPresentation()?.anchorToTrigger)
      this.stopPlacement = placeUiPopupAtTrigger(dialog, this.triggerRect());
    dialog?.focus();
  }
  protected allowXClosure(): boolean {
    const runtime = this.nativeRuntime();
    return runtime?.isActive === true && runtime.level.control.invocation.allowXClosure;
  }
  protected requestXClose(): void {
    if (this.canInteract() && this.allowXClosure()) this.dismissed.emit();
  }
  protected backdrop(event: MouseEvent): void {
    if (
      this.canInteract() &&
      this.nativeRuntime()?.level.control.invocation.allowBackdropClosure &&
      event.target === event.currentTarget &&
      this.modal?.isTopmost()
    )
      this.dismissed.emit();
  }
  protected keyboard(event: KeyboardEvent): void {
    if (uiCollectionEditorOwnsKey(event)) return;
    if (
      event.key === 'Escape' &&
      event.target instanceof Element &&
      event.target.closest('.manatos-entry-ui-view-selector')
    )
      return;
    if (this.canInteract() && event.key === 'Escape' && this.modal?.isTopmost()) {
      if (this.debuggerForeground() && !this.dialog()?.nativeElement.contains(event.target as Node))
        return;
      event.preventDefault();
      event.stopPropagation();
      this.dismissed.emit();
    }
  }
  protected inspect(): void {
    if (this.canInteract() && this.debuggerAllowed())
      this.debuggerRequested.emit(`${this.parentLevelPath()}.level`);
  }
  ngOnDestroy(): void {
    this.stopPlacement?.();
    this.stopPlacement = null;
    this.alive = false;
    this.stopNativeOwner?.();
    this.stopNativeOwner = null;
    this.modal?.release();
    this.modal = null;
  }
}
