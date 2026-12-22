import { uiInvocationEntityKey } from '@manatos/shared-ui';
import { resolveMetadataText } from '@manatos/shared/modern';
import {
  AfterViewInit,
  Component,
  ElementRef,
  OnDestroy,
  computed,
  inject,
  input,
  signal,
  viewChild,
  ViewEncapsulation,
} from '@angular/core';
import {
  type Ctx2UiRoot,
  type Ctx2UiSurfaceRuntime as NativePictureSurface,
  pictureEditorPolicy,
  pictureEditorRecoveryCapability,
  type PreparedPicture,
  type PictureEditorPolicy,
} from '@manatos/shared-ui';
import type { MetadataLanguage } from '@manatos/shared/modern';
import { uiModalHost, type UiModalLease } from '../../../../runtime/modal-host';
import { PopupTitle } from '../../../surfaces/PopupTitle';
import { EntryContext } from '../EntryContext';
import { NgUiSurfaceManager } from '../../../../runtime/surfaces/uiSurfaceManager';
import { PictureEditor } from './PictureEditor';
import { createNgNativePictureEditorSurface } from '../../../../runtime/surfaces/ng-native-picture-editor-owner';

/** Owns exactly one nested popup UIS #level and one PictureEditor composite. */
@Component({
  selector: 'manatos-picture-editor-popup',
  standalone: true,
  imports: [PopupTitle, PictureEditor],
  encapsulation: ViewEncapsulation.None,
  templateUrl: './PictureEditorPopup.html',
  styleUrl: './PictureEditorPopup.css',
})
export class PictureEditorPopup implements AfterViewInit, OnDestroy {
  /** Resolve native presentation text without changing UIS state. */
  protected uiText(key: string, language: 'EN' | 'EL'): string {
    return resolveMetadataText(`@UIS.${key}`, language);
  }

  readonly request = input.required<{
    field: string;
    files: readonly File[];
    collection: boolean;
  }>();
  readonly language = input<MetadataLanguage>('EN');
  private readonly entry = inject(EntryContext);
  protected readonly surfaces = inject(NgUiSurfaceManager);
  protected popupOptions() {
    this.surfaces.popupPresentationRevision();
    return this.surfaces.popupPresentation();
  }
  protected setLanguage(value: string): void {
    this.surfaces.requestPopupLanguage(value);
  }
  protected readonly editor = viewChild(PictureEditor);
  private readonly dialog = viewChild<ElementRef<HTMLElement>>('dialog');
  protected readonly index = signal(0);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly fontScale = signal(100);
  private readonly prepared: Array<PreparedPicture | null> = [];
  protected readonly imagePreparing = computed(() => this.editor()?.ready() !== true);
  protected readonly previews = signal<readonly string[]>([]);
  private surface: NativePictureSurface | null = null;
  private lease: UiModalLease | null = null;
  private nativeRoot: Ctx2UiRoot | null = null;
  private nativeParent: NativePictureSurface | null = null;
  private stopNative: (() => void) | null = null;
  private retired = false;
  private generation = 0;
  /** Keep all image buffers private and revoke them when the physical owner dies. */
  private releasePrivate(): void {
    this.generation++;
    this.prepared.length = 0;
    for (const url of this.previews()) URL.revokeObjectURL(url);
    this.previews.set([]);
  }
  private stillOwned(generation = this.generation): boolean {
    if (this.retired || generation !== this.generation || !this.surface) return false;
    const root = this.nativeRoot;
    const parent = this.nativeParent;
    const current = this.entry.nativePictureOwner();
    return (
      !!root?.isReady &&
      !!parent?.isActive &&
      !!this.surface.isActive &&
      current?.root === root &&
      current.parent === parent &&
      root.context.getNode(this.surface.levelPath) === this.surface.level &&
      parent.level.getChild('level') === this.surface.level
    );
  }
  protected readonly debuggerForeground = computed(
    () => this.popupOptions()?.debuggerForeground === true,
  );
  protected readonly debuggerDocked = computed(() => this.popupOptions()?.debuggerDocked === true);
  protected readonly debuggerDockWidth = computed(
    () => this.popupOptions()?.debuggerDockWidth ?? 0,
  );
  protected readonly title = computed(() => ({
    icon: 'bi-image',
    title: resolveMetadataText('@UIS.PictureChoosePhoto', this.language()),
    subtitle: resolveMetadataText('@UIS.PicturePictureEditor', this.language()),
  }));
  protected readonly policy = computed<PictureEditorPolicy>(() =>
    pictureEditorPolicy(
      uiInvocationEntityKey(this.entry.level()?.control.invocation.entityName) as string,
      this.request().field,
      this.entry.runtimeCatalogue(),
    ),
  );
  protected currentFile(): File {
    return this.request().files[this.index()]!;
  }
  protected count(): number {
    return this.request().files.length;
  }
  protected isPrepared(index: number): boolean {
    return this.prepared[index] != null;
  }
  ngAfterViewInit(): void {
    try {
      const native = this.entry.nativePictureOwner();
      if (!native) throw new Error('Picture Editor requires an active physical CTX2 Entry parent');
      this.nativeRoot = native.root;
      this.nativeParent = native.parent;
      this.surface = createNgNativePictureEditorSurface(
        native.root,
        native.parent,
        this.request().field,
        this.count(),
      );
      const original = this.request();
      // Pre-detach: release private buffers, never mutate CTX during `deleting`.
      this.stopNative = native.root.context.subscribe(
        this.surface.level,
        'deleting',
        () => {
          if (this.retired) return;
          this.retired = true;
          this.releasePrivate();
          queueMicrotask(() => {
            if (this.entry.pictureRequest() === original) this.entry.closePictureEditor();
          });
        },
        { includeDescendants: false, label: 'ng-picture-editor:physical-retirement' },
      );
      if (!this.stillOwned()) throw new Error('Picture Editor owner retired during mount');
      this.fontScale.set(this.surfaces.popupPresentation()?.initialFontScalePercent ?? 100);
      this.prepared.push(...this.request().files.map(() => null));
      // If URL allocation fails after a partial batch, release those handles.
      const previews: string[] = [];
      try {
        for (const file of this.request().files) previews.push(URL.createObjectURL(file));
      } catch (error) {
        for (const url of previews) URL.revokeObjectURL(url);
        throw error;
      }
      this.previews.set(previews);
      if (!this.stillOwned()) throw new Error('Picture Editor owner retired during initialization');
      this.surface.registerRecoveryCapability(
        pictureEditorRecoveryCapability({
          field: original.field,
          collection: original.collection,
          files: original.files,
          policy: this.policy(),
          live: () => this.stillOwned() && this.request() === original,
          busy: () => this.busy(),
          index: () => this.index(),
          prepared: () => this.prepared,
          transform: () => {
            const editor = this.editor();
            if (!editor) throw new Error('Picture editor not mounted');
            return editor.recoveryTransform();
          },
          apply: async (index, prepared, transform) => {
            const generation = this.generation;
            const editor = this.editor();
            if (!editor || !this.stillOwned(generation))
              throw new Error('Picture editor unavailable');
            this.index.set(index);
            this.sync();
            await editor.awaitRecoveryReady(original.files[index]!);
            if (!this.stillOwned(generation) || this.editor() !== editor || this.index() !== index)
              throw new Error('Picture editor retired during recovery');
            editor.restoreRecoveryTransform(transform);
            this.prepared.splice(
              0,
              this.prepared.length,
              ...prepared.map((value) => value && { ...value }),
            );
            this.sync();
          },
        }),
      );
      this.lease = uiModalHost.acquire(
        document,
        () => this.dialog()?.nativeElement ?? null,
        () => this.surfaces.popupPresentation()?.debuggerForeground === true,
      );
      const dialog = this.dialog()?.nativeElement;
      const firstControl = dialog?.querySelector<HTMLButtonElement>(
        '.manatos-picture-editor-toolbar button:not([disabled])',
      );
      if (firstControl?.getClientRects().length) firstControl.focus({ preventScroll: true });
      else dialog?.focus();
    } catch (error) {
      this.ngOnDestroy();
      throw error;
    }
  }
  private sync(): void {
    if (!this.stillOwned()) return;
    this.surface?.set('state.currentIndex', this.index());
    this.surface?.set('state.busy', this.busy());
    this.surface?.set('state.error', this.error() || null);
  }
  protected inspect(): void {
    if (!this.stillOwned() || !this.surface) return;
    if (this.popupOptions()?.debuggerAllowed)
      this.surfaces.requestPopupDebugger(this.surface.levelPath);
  }
  protected close(): void {
    if (this.stillOwned() && !this.busy()) this.entry.closePictureEditor();
  }
  protected backdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget && this.lease?.isTopmost()) this.close();
  }
  protected escape(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !this.lease?.isTopmost()) return;
    event.preventDefault();
    event.stopPropagation();
    this.close();
  }
  /** EJS0 preserves original bytes for unedited items in multi-picture batches. */
  private async readOriginal(file: File): Promise<PreparedPicture> {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(new Error('Unable to read original picture.'));
      reader.readAsDataURL(file);
    });
    const comma = dataUrl.indexOf(',');
    if (comma < 0) throw new Error('Invalid original picture content.');
    return { contentType: file.type, dataBase64: dataUrl.slice(comma + 1), size: file.size };
  }
  /** One staged picture per source; revisiting an unedited file retains its prepared version. */
  private async stageCurrent(generation = this.generation): Promise<void> {
    if (!this.stillOwned(generation)) throw new Error('Picture Editor owner retired');
    const editor = this.editor();
    if (!editor?.ready()) throw new Error('Picture editor is not ready.');
    const position = this.index();
    if (!this.prepared[position] || editor.edited()) {
      const prepared =
        this.request().collection && !editor.edited()
          ? await this.readOriginal(this.currentFile())
          : await editor.prepare();
      if (!this.stillOwned(generation)) throw new Error('Picture Editor owner retired');
      this.prepared[position] = prepared;
    }
  }

  protected async chooseBatchFile(position: number): Promise<void> {
    if (
      !this.request().collection ||
      this.busy() ||
      !this.stillOwned() ||
      position === this.index() ||
      position < 0 ||
      position >= this.count()
    )
      return;
    const generation = this.generation;
    this.busy.set(true);
    this.error.set('');
    this.sync();
    try {
      await this.stageCurrent(generation);
      if (this.stillOwned(generation)) this.index.set(position);
    } catch (error) {
      if (this.stillOwned(generation))
        this.error.set(error instanceof Error ? error.message : 'Unable to prepare picture.');
    } finally {
      if (this.stillOwned(generation)) {
        this.busy.set(false);
        this.sync();
      }
    }
  }

  protected async apply(): Promise<void> {
    if (this.busy() || !this.stillOwned() || !this.editor()?.ready()) return;
    const generation = this.generation;
    this.busy.set(true);
    this.error.set('');
    this.sync();
    try {
      await this.stageCurrent(generation);
      if (!this.stillOwned(generation)) return;
      if (this.index() + 1 < this.count()) {
        this.index.update((i) => i + 1);
      } else {
        const complete: PreparedPicture[] = [];
        for (let i = 0; i < this.count(); i++) {
          const prepared = this.prepared[i] ?? (await this.readOriginal(this.request().files[i]!));
          if (!this.stillOwned(generation)) return;
          complete.push(prepared);
        }
        if (!this.stillOwned(generation)) return;
        await this.entry.acceptPictureEdit(
          this.request().field,
          complete,
          this.request().collection,
        );
      }
    } catch (error) {
      if (this.stillOwned(generation))
        this.error.set(error instanceof Error ? error.message : 'Picture editing failed.');
    } finally {
      if (this.stillOwned(generation)) {
        this.busy.set(false);
        this.sync();
      }
    }
  }
  ngOnDestroy(): void {
    if (this.retired && !this.surface) return;
    this.retired = true;
    this.stopNative?.();
    this.stopNative = null;
    try {
      this.lease?.release();
    } finally {
      this.lease = null;
      try {
        this.surface?.dispose();
      } finally {
        this.surface = null;
        this.nativeParent = null;
        this.nativeRoot = null;
        this.releasePrivate();
      }
    }
  }
}
