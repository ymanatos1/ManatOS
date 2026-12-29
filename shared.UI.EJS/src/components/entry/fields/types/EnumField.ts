import { EntryFieldComponent } from '../EntryFieldComponent.js';
import { EjsTransientMenus } from '../../../../runtime/transient-menu.js';
import {
  reconcileChoiceItems,
  updateNativeSelectChoices,
} from '../../../common/ChoicePresentation.js';
import type { UiEntryFieldPresentation } from '@manatos/shared-ui';

/** The native select remains the sole event source; rich option buttons provide
 * metadata icons and captions and forward one normalized change through it.
 */
export class EnumField extends EntryFieldComponent {
  static readonly type = 'enum' as const;
  readonly templateName = 'EnumField';
  private readOnly = true;
  private menuElement: HTMLElement | null = null;
  private presentation: UiEntryFieldPresentation | null = null;
  private readonly onPortalClick = (event: MouseEvent): void => {
    if (!this.root.contains(event.target as Node)) this.onClick(event);
  };
  constructor(root: HTMLElement) {
    super(root);
  }
  override mount(): void {
    super.mount();
    this.root.addEventListener('click', this.onClick);
    this.root.addEventListener('keydown', this.onKeydown);
    this.menuElement = this.root.querySelector<HTMLElement>('[data-entry-enum-menu]');
    this.menuElement?.addEventListener('click', this.onPortalClick);
  }
  private readonly onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    this.toggleMenu(false);
  };
  private toggleMenu(open: boolean): void {
    const menu = this.menuElement;
    const trigger = this.root.querySelector<HTMLButtonElement>('[data-entry-enum-trigger]');
    if (!menu || !trigger) return;
    const coordinator = EjsTransientMenus.forDocument(this.root.ownerDocument);
    if (open && !this.readOnly) {
      this.paintChoices();
      menu.hidden = false;
      coordinator.open(menu, trigger, this.root, () => {
        menu.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
      });
    } else {
      if (coordinator.isOpen(menu)) coordinator.close(menu);
      menu.hidden = true;
    }
    trigger.setAttribute('aria-expanded', String(open && !this.readOnly));
  }
  private readonly onClick = (event: MouseEvent): void => {
    if (this.readOnly) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const trigger = target.closest('[data-entry-enum-trigger]');
    if (trigger) {
      this.toggleMenu(
        !EjsTransientMenus.forDocument(this.root.ownerDocument).isOpen(this.menuElement!),
      );
      return;
    }
    const choice = target.closest<HTMLButtonElement>('[data-entry-enum-choice]');
    if (!choice) return;
    const select = this.root.querySelector<HTMLSelectElement>('select[data-entry-control]');
    if (!select) return;
    const value = choice.dataset['entryEnumChoice'] ?? '';
    if (Array.from(select.options).some((option) => option.value === value)) {
      this.toggleMenu(false);
      if (select.value !== value) {
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  };
  override update(field: UiEntryFieldPresentation): void {
    this.readOnly = field.readOnly || !field.options?.length;
    const select = this.root.querySelector<HTMLSelectElement>('select[data-entry-control]');
    const trigger = this.root.querySelector<HTMLButtonElement>('[data-entry-enum-trigger]');
    const current = this.root.querySelector<HTMLElement>('[data-entry-enum-current]');
    const menu = this.menuElement;
    if (!select || !trigger || !current || !menu) return;
    const options = field.options ?? [];
    const selected = String(field.value ?? '');
    const placeholder = field.placeholder ?? '—';
    this.presentation = field;
    updateNativeSelectChoices(select, [{ value: '', label: placeholder }, ...options]);
    select.value = selected;
    select.disabled = this.readOnly;
    trigger.disabled = this.readOnly;
    trigger.setAttribute('aria-label', field.label);
    this.paintOption(
      current,
      options.find((item) => item.value === selected),
      placeholder,
    );
    if (!menu.hidden) this.paintChoices();
    else {
      // Retire revoked choices immediately, but defer the closed menu's labels and order.
      const allowed = new Set(options.map((item) => item.value));
      for (const button of menu.querySelectorAll<HTMLElement>('[data-entry-enum-choice]'))
        if (!allowed.has(button.dataset['entryEnumChoice'] ?? '')) button.remove();
    }
    if (this.readOnly) this.toggleMenu(false);
  }
  private paintChoices(): void {
    const menu = this.menuElement;
    const field = this.presentation;
    if (!menu || !field) return;
    reconcileChoiceItems(
      menu,
      field.filterUsage
        ? [{ value: '', label: field.placeholder ?? '' }, ...(field.options ?? [])]
        : (field.options ?? []),
      (item) => item.value,
      (item, previous) => {
        const button =
          (previous as HTMLButtonElement | undefined) ?? menu.ownerDocument.createElement('button');
        button.type = 'button';
        button.className = 'manatos-enum-choice';
        button.setAttribute('role', 'option');
        button.dataset['entryEnumChoice'] = item.value;
        button.setAttribute('aria-selected', String(item.value === String(field.value ?? '')));
        this.paintOption(button, item, '');
        return button;
      },
    );
  }
  private paintOption(
    parent: HTMLElement,
    option: NonNullable<UiEntryFieldPresentation['options']>[number] | undefined,
    placeholder: string,
  ): void {
    let image = parent.querySelector<HTMLImageElement>('img');
    if (option?.imageUrl) {
      if (!image) {
        image = parent.ownerDocument.createElement('img');
        image.alt = '';
        image.className = 'manatos-field-option-image';
        image.setAttribute('aria-hidden', 'true');
        parent.prepend(image);
      }
      if (image.getAttribute('src') !== option.imageUrl) image.src = option.imageUrl;
    } else image?.remove();
    let icon = parent.querySelector('i');
    if (option?.icon && /^[a-z][a-z0-9-]*$/.test(option.icon)) {
      if (!icon) {
        icon = parent.ownerDocument.createElement('i');
        icon.setAttribute('aria-hidden', 'true');
        if (image?.parentElement === parent) image.after(icon);
        else parent.prepend(icon);
      }
      icon.className = `bi bi-${option.icon}`;
    } else icon?.remove();
    let text = parent.querySelector('span');
    if (!text) {
      text = parent.ownerDocument.createElement('span');
      parent.append(text);
    }
    text.textContent = option?.label ?? placeholder;
  }
  override dispose(): void {
    this.root.removeEventListener('click', this.onClick);
    this.root.removeEventListener('keydown', this.onKeydown);
    if (this.menuElement) {
      const coordinator = EjsTransientMenus.forDocument(this.root.ownerDocument);
      if (coordinator.isOpen(this.menuElement)) coordinator.close(this.menuElement);
      this.menuElement.removeEventListener('click', this.onPortalClick);
    }
    this.menuElement = null;
    super.dispose();
  }
}
