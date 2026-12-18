import { resolveMetadataText } from '@manatos/shared/modern';
import { Component, computed, effect, input, output, signal } from '@angular/core';
import { uiSurfaceActions, uiEntryExitCaption, type UiEntryFooterAction } from '@manatos/shared-ui';
import { TransientMenuDirective } from '../../runtime/surfaces/TransientMenu';
import { PopupActions } from './PopupActions';

/** Entry actions use effective metadata; List popups retain their existing footer. */
@Component({
  selector: 'manatos-surface-actions',
  standalone: true,
  imports: [PopupActions, TransientMenuDirective],
  templateUrl: './SurfaceActions.html',
})
export class SurfaceActions {
  readonly kind = input.required<'list' | 'entry'>();
  readonly hostKind = input.required<'page' | 'popup'>();
  readonly entityKey = input<string>('');
  readonly language = input<'EN' | 'EL'>('EN');
  readonly saveReady = input(false);
  readonly commandsReady = input(false);
  readonly entryMode = input<'view' | 'edit' | 'create'>('view');
  readonly entryActions = input<readonly UiEntryFooterAction[]>([]);
  protected readonly menuOpen = signal(false);
  protected readonly dismissMenu = (): void => this.menuOpen.set(false);
  protected readonly exitCaption = computed(() =>
    uiEntryExitCaption(this.entryMode(), this.dirty(), this.hostKind(), this.language()),
  );
  protected readonly saveAction = computed(() =>
    this.entryActions().find((action) => action.kind === 'save'),
  );
  protected readonly saveAllowed = computed(
    () => this.saveReady() && this.saveAction()?.enabled === true,
  );
  protected readonly leading = computed(() =>
    this.entryActions().filter(
      (action) => action.kind !== 'save' && action.placement === 'footer-leading',
    ),
  );
  protected readonly trailing = computed(() =>
    this.entryActions().filter(
      (action) => action.kind !== 'save' && action.placement === 'footer-trailing',
    ),
  );
  constructor() {
    effect(() => {
      if (!this.saveAllowed()) this.menuOpen.set(false);
    });
  }
  protected toggleSaveMenu(): void {
    if (this.saveAllowed()) this.menuOpen.update((open) => !open);
  }
  protected requestSave(action: 'save' | 'save-close'): void {
    this.dismissMenu();
    if (this.saveAllowed()) this.actionRequested.emit(action);
  }
  protected requestCommand(action: UiEntryFooterAction): void {
    if (this.commandsReady() && action.enabled)
      this.actionRequested.emit('entry-action:' + action.key);
  }
  protected caption(key: string): string {
    return resolveMetadataText(`@CM.${key}`, this.language());
  }
  protected buttonClass(action: UiEntryFooterAction): string {
    return `btn btn-${action.emphasis === 'outline' ? 'outline-' : ''}${action.tone}`;
  }
  readonly dirty = input(false);
  readonly exitBlocked = input(false);
  readonly selectReady = input(false);
  readonly allowClear = input(false);
  readonly clearReady = input(false);
  readonly selectionBusy = input(false);
  readonly actionRequested = output<string>();
  readonly actions = () => uiSurfaceActions(this.kind(), this.hostKind(), this.allowClear());
}
