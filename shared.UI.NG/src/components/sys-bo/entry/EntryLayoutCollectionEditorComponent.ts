import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import {
  focusUiCollectionItem,
  uiCollectionEditorKeyboardAction,
  uiCollectionEditorShouldCancelOutside,
  type UiCollectionEditorAction,
  type UiEntryLayoutItem,
} from '@manatos/shared-ui';
import { UiTransientMenuCoordinator } from '../../../runtime/surfaces/TransientMenu';
import { FormField } from '../fields/FormField';
import { EntryContext } from './EntryContext';
import { injectEntryPresentationLanguage } from './EntryTabPresentation';

@Component({
  selector: 'manatos-entry-layout-collection-editor',
  standalone: true,
  imports: [FormField],
  host: { style: 'display: contents', '(document:pointerdown)': 'outside($event)' },
  templateUrl: './EntryLayoutCollectionEditorComponent.html',
})
export class EntryLayoutCollectionEditorComponent {
  readonly item = input.required<Extract<UiEntryLayoutItem, { kind: 'component' }>>();
  readonly relationship = input<string>();
  private readonly entry = inject(EntryContext);
  protected readonly language = injectEntryPresentationLanguage();
  private readonly injector = inject(Injector);
  private readonly overlays = inject(UiTransientMenuCoordinator);
  private readonly draftElement = viewChild<ElementRef<HTMLElement>>('draftElement');
  protected readonly model = computed(() =>
    this.entry.collectionEditorPresentation(this.item(), this.language(), this.relationship()),
  );
  private readonly expanded = signal(true);
  protected readonly open = computed(
    () => this.model()?.collapsible === false || this.expanded() || !!this.model()?.draft,
  );
  protected toggle(): void {
    if (!this.model()?.draft) this.expanded.update((value) => !value);
  }
  protected run(action: UiCollectionEditorAction): void {
    const model = this.model();
    if (
      model &&
      this.entry.performCollectionEditorAction(
        this.item().layoutId,
        model.key,
        action,
        this.relationship(),
      ) &&
      (action.kind === 'add' || action.kind === 'edit')
    ) {
      afterNextRender(
        () => {
          const draft = this.draftElement()?.nativeElement;
          if (draft?.isConnected && this.model()?.draft) focusUiCollectionItem(draft);
        },
        { injector: this.injector },
      );
    }
  }
  protected keydown(event: KeyboardEvent): void {
    const draft = this.model()?.draft;
    const element = this.draftElement()?.nativeElement;
    if (!draft || !element) return;
    const action = uiCollectionEditorKeyboardAction(event, element, draft.canAccept);
    if (action) this.run({ kind: action });
  }
  protected outside(event: PointerEvent): void {
    const draft = this.model()?.draft;
    const element = this.draftElement()?.nativeElement;
    if (
      draft &&
      element &&
      uiCollectionEditorShouldCancelOutside(event, element, draft.modified, (target) =>
        this.overlays.owns(element, target),
      )
    )
      this.run({ kind: 'cancel' });
  }
}
