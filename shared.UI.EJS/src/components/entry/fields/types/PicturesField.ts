import { resolveMetadataText } from '@manatos/shared/modern';
import { uiPictureCollectionCount, uiPlatformImageUrl } from '@manatos/shared-ui';
import { EntryFieldComponent } from '../EntryFieldComponent.js';
import type { UiEntryFieldPresentation } from '@manatos/shared-ui';

/** Collection picture controls and ordering gestures; CTX and bytes are Entry-owned. */
export class PicturesField extends EntryFieldComponent {
  static readonly type = 'pictures' as const;
  readonly templateName = 'PicturesField';
  private editable = false;
  private fieldName = '';
  private current: readonly Record<string, unknown>[] = [];
  private dragged: HTMLElement | null = null;
  private dragFrom: number | null = null;
  private releasePicker: ReturnType<typeof setTimeout> | null = null;
  private pickerOpen = false;
  private choosing = false;
  private launchFrame: number | null = null;
  private launchTask: ReturnType<typeof setTimeout> | null = null;
  constructor(root: HTMLElement) {
    super(root);
  }
  override mount(): void {
    super.mount();
    this.root.addEventListener('click', this.onClick);
    this.root.addEventListener('dragstart', this.onDragStart);
    this.root.addEventListener('dragover', this.onDragOver);
    this.root.addEventListener('drop', this.onDrop);
    this.root.addEventListener('dragend', this.onDragEnd);
    this.root.querySelector('[data-picture-input]')?.addEventListener('change', this.onChange);
    this.root.querySelector('[data-picture-input]')?.addEventListener('cancel', this.onCancel);
    window.addEventListener('focus', this.onFocusReturned);
  }
  override update(field: UiEntryFieldPresentation): void {
    this.fieldName = field.field;
    this.editable = !field.readOnly;
    this.current = Array.isArray(field.value)
      ? field.value.filter(
          (v): v is Record<string, unknown> =>
            v !== null && typeof v === 'object' && !Array.isArray(v),
        )
      : [];
    const list = this.root.querySelector<HTMLElement>('[data-pictures-items]');
    const recordId = this.root
      .closest<HTMLElement>('[data-entry-page-host]')
      ?.getAttribute('data-entry-record-id');
    const signature = JSON.stringify([
      field.entityKey,
      field.field,
      recordId,
      this.editable,
      this.current,
    ]);
    if (list && list.dataset['pictureSignature'] !== signature) {
      list.dataset['pictureSignature'] = signature;
      list.replaceChildren();
      this.current.forEach((picture, index) => {
        const item = document.createElement('div');
        item.className = 'manatos-pictures-item';
        item.dataset.pictureIndex = String(index);
        item.draggable = this.editable;
        const preview = document.createElement('img');
        preview.dataset.pictureItemImage = String(index);
        preview.alt = field.label;
        preview.loading = 'lazy';
        if (!picture.pending && picture.id && recordId) {
          preview.src = uiPlatformImageUrl(
            `/_manatos/auth/resources/pictures/${encodeURIComponent(field.entityKey)}/${encodeURIComponent(recordId)}/${encodeURIComponent(field.field)}/${encodeURIComponent(String(picture.id))}?revision=${encodeURIComponent(String(picture.revision ?? ''))}`,
          );
        }
        item.append(preview);
        if (this.editable) {
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset.pictureAction = 'remove';
          button.innerHTML = '<i class="bi bi-trash" aria-hidden="true"></i>';
          item.append(button);
        }
        list.append(item);
      });
    }
    const text = (key: string) => resolveMetadataText(`@UIS.${key}`, field.language);
    for (const item of list?.querySelectorAll<HTMLElement>('[data-picture-index]') ?? []) {
      item.title = this.editable ? text('PictureDragToReorder') : '';
      const image = item.querySelector<HTMLImageElement>('[data-picture-item-image]');
      if (image) image.alt = field.label;
      const remove = item.querySelector<HTMLButtonElement>('[data-picture-action="remove"]');
      if (remove) {
        remove.title = text('PictureDeletePictureItem');
        remove.setAttribute('aria-label', remove.title);
      }
    }
    const add = this.root.querySelector<HTMLButtonElement>('[data-picture-choose]');
    if (add) {
      add.hidden = !this.editable;
      add.title = text('PictureAddPictures');
      add.setAttribute('aria-label', add.title);
    }
    this.root
      .querySelector('[data-picture-loading]')
      ?.setAttribute('aria-label', text('PictureOpeningFileChooser'));
    this.root.querySelector('[data-entry-control]')?.setAttribute('aria-label', field.label);
    const count = this.root.querySelector<HTMLElement>('[data-pictures-count]');
    const countLabel = uiPictureCollectionCount(this.current.length, field.language);
    if (count && count.textContent !== countLabel) count.textContent = countLabel;
    const help = this.root.querySelector<HTMLElement>('[data-pictures-help]');
    const helpLabel = text('PictureCollectionHelp');
    if (help && help.textContent !== helpLabel) help.textContent = helpLabel;
  }
  private emit(action: string, detail: Record<string, unknown> = {}): void {
    this.root.dispatchEvent(
      new CustomEvent('manatos:entry-picture', {
        bubbles: true,
        detail: { field: this.fieldName, action, ...detail },
      }),
    );
  }
  private readonly onClick = (event: MouseEvent): void => {
    const target = event.target;
    if (!(target instanceof Element) || !this.editable) return;
    if (target.closest('[data-picture-choose]')) {
      if (this.choosing) return;
      const input = this.root.querySelector<HTMLInputElement>('[data-picture-input]');
      if (!input) return;
      const busy = this.root.querySelector<HTMLElement>('[data-picture-loading]');
      this.choosing = true;
      if (busy) busy.hidden = false;
      this.launchFrame = requestAnimationFrame(() => {
        this.launchFrame = null;
        this.launchTask = setTimeout(() => {
          this.launchTask = null;
          if (!this.root.isConnected || !this.editable || !this.choosing) {
            this.onCancel();
            return;
          }
          this.pickerOpen = true;
          input.value = '';
          try {
            input.click();
          } catch (error) {
            this.onCancel();
            const message = this.root.querySelector<HTMLElement>('[data-picture-error]');
            if (message) {
              message.textContent = error instanceof Error ? error.message : String(error);
              message.hidden = false;
            }
          }
        }, 0);
      });
      this.releasePicker = setTimeout(() => this.onCancel(), 15000);
      return;
    }
    const button = target.closest<HTMLButtonElement>('[data-picture-action]');
    const item = button?.closest<HTMLElement>('[data-picture-index]');
    if (!button || !item || button.disabled) return;
    const index = Number(item.dataset.pictureIndex);
    if (!Number.isInteger(index)) return;
    if (button.dataset.pictureAction === 'remove') this.emit('remove', { index });
  };
  private readonly onDragStart = (event: DragEvent): void => {
    const item = (event.target as Element)?.closest<HTMLElement>('[data-picture-index]');
    if (!this.editable || !item || !event.dataTransfer) return;
    const from = Number(item.dataset.pictureIndex);
    if (!Number.isInteger(from)) return;
    this.dragFrom = from;
    this.dragged = item;
    item.classList.add('is-dragging');
    event.dataTransfer.effectAllowed = 'move';
  };
  private readonly onDragOver = (event: DragEvent): void => {
    const item = (event.target as Element)?.closest<HTMLElement>('[data-picture-index]');
    if (
      !this.editable ||
      !item ||
      !this.dragged ||
      item === this.dragged ||
      item.parentElement !== this.dragged.parentElement
    )
      return;
    event.preventDefault();
    const rect = item.getBoundingClientRect();
    item.parentElement?.insertBefore(
      this.dragged,
      event.clientX < rect.left + rect.width / 2 ? item : item.nextSibling,
    );
  };
  private readonly onDrop = (event: DragEvent): void => {
    if (this.dragged) event.preventDefault();
  };
  private readonly onDragEnd = (): void => {
    const item = this.dragged;
    const from = this.dragFrom;
    this.dragged = null;
    this.dragFrom = null;
    item?.classList.remove('is-dragging');
    if (!item || from === null) return;
    const to = Array.from(item.parentElement?.children ?? []).indexOf(item);
    if (to >= 0 && from !== to) this.emit('move', { from, to });
  };
  private readonly onChange = (event: Event): void => {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    this.onCancel();
    if (files.length) this.emit('choose', { files, collection: true });
  };
  private readonly onFocusReturned = (): void => {
    if (!this.pickerOpen) return;
    setTimeout(() => {
      if (this.pickerOpen) this.onCancel();
    }, 250);
  };
  private readonly onCancel = (): void => {
    this.pickerOpen = false;
    this.choosing = false;
    if (this.launchFrame !== null) cancelAnimationFrame(this.launchFrame);
    if (this.launchTask !== null) clearTimeout(this.launchTask);
    this.launchFrame = null;
    this.launchTask = null;
    if (this.releasePicker) clearTimeout(this.releasePicker);
    this.releasePicker = null;
    const busy = this.root.querySelector<HTMLElement>('[data-picture-loading]');
    if (busy) busy.hidden = true;
  };
  override dispose(): void {
    this.root.removeEventListener('click', this.onClick);
    this.root.removeEventListener('dragstart', this.onDragStart);
    this.root.removeEventListener('dragover', this.onDragOver);
    this.root.removeEventListener('drop', this.onDrop);
    this.root.removeEventListener('dragend', this.onDragEnd);
    this.dragged = null;
    this.dragFrom = null;
    this.root.querySelector('[data-picture-input]')?.removeEventListener('change', this.onChange);
    this.root.querySelector('[data-picture-input]')?.removeEventListener('cancel', this.onCancel);
    window.removeEventListener('focus', this.onFocusReturned);
    this.onCancel();
    super.dispose();
  }
}
