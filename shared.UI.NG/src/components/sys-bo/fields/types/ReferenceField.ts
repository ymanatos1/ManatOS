import { resolveMetadataText } from '@manatos/shared/modern';
import { uiEntryReferenceCanClear, type UiListReferenceQuickPicker } from '@manatos/shared-ui';
import { EntryFieldRendererBase } from '../EntryFieldRendererBase';
import { FieldControlShell } from '../FieldControlShell';
import { NativeFieldInteraction } from '../NativeFieldInteraction';
import { EntryContext } from '../../entry/EntryContext';
import { Component, ElementRef, effect, inject, signal, viewChild } from '@angular/core';
import { TransientMenuDirective } from '../../../../runtime/surfaces/TransientMenu';

/** The same UIS semantic keys are used by EJS1 ReferenceField. */
const REFERENCE_TEXT_KEYS = {
  ReferenceCatalogueUnauthorized: 'ReferenceNotAuthorizedBrowseReferenceCatalogue',
  ReferenceCatalogueUnavailable: 'ReferenceReferenceCatalogueUnavailableTryBrowseList',
  ReferenceCatalogueLimited: 'ReferenceShowingLimitedSelectionBrowseListMore',
  SearchReferenceEntries: 'ReferenceSearchPlaceholder',
  NoReferenceEntries: 'ReferenceNoEntriesAvailable',
  None: 'ReferenceClearValue',
  Unknown: 'ReferenceUnknown',
  ReferenceChooseOption: 'ReferenceChoiceRequired',
  NoneOption: 'ReferenceNoSelection',
  Undo: 'ReferenceHistoryUndo',
  Redo: 'ReferenceHistoryRedo',
  ViewSelectedEntry: 'ReferenceViewSelectedEntry',
  SelectEntry: 'ReferenceSelectEntry',
  AddNewEntryEllipsis: 'ReferenceAddEntry',
  BrowseListEllipsis: 'ReferenceBrowseList',
  ReferenceNotEligible: 'ReferenceEntryNotEligibleSelection',
  ReferenceSelectionFailed: 'ReferenceSelectionFailedPleaseRetry',
} as const;

/** Reference selection is native UI only; the hidden select forwards a single
 * canonical UIS control-input, validated against authenticated candidates. */
@Component({
  selector: 'manatos-reference-field',
  standalone: true,
  imports: [FieldControlShell, NativeFieldInteraction, TransientMenuDirective],
  templateUrl: './ReferenceField.html',
})
export class ReferenceField extends EntryFieldRendererBase {
  private readonly entry = inject(EntryContext, { optional: true });
  protected readonly dismissMenu = (): void => this.close();
  protected readonly search = signal('');
  private readonly filterOpen = signal(false);
  private readonly quick = signal<UiListReferenceQuickPicker | undefined>(undefined);
  protected readonly selecting = signal(false);
  private selectionGeneration = 0;
  private browseGeneration = 0;
  protected readonly browseReady = signal(false);
  protected readonly browseChecking = signal(false);
  protected readonly selectionError = signal('');
  private readonly trigger = viewChild<ElementRef<HTMLButtonElement>>('trigger');
  private readonly searchBox = viewChild<ElementRef<HTMLInputElement>>('searchBox');

  constructor() {
    super();
    effect(() => {
      if (this.opened()) this.searchBox()?.nativeElement.focus();
    });
  }

  protected label(key: keyof typeof REFERENCE_TEXT_KEYS): string {
    return resolveMetadataText(`@UIS.${REFERENCE_TEXT_KEYS[key]}`, this.field().language);
  }

  protected catalogueMessage(): string {
    const status = this.field().relatedCatalogueStatus;
    if (status === 'unauthorized') return this.label('ReferenceCatalogueUnauthorized');
    if (status === 'unavailable') return this.label('ReferenceCatalogueUnavailable');
    return this.label('ReferenceCatalogueLimited');
  }

  protected text(kind: 'search' | 'empty' | 'clear'): string {
    return this.label(
      kind === 'search'
        ? 'SearchReferenceEntries'
        : kind === 'empty'
          ? 'NoReferenceEntries'
          : 'None',
    );
  }

  /** Native focus within the quick selector; disabled/excluded records are skipped. */
  protected navigate(event: KeyboardEvent): void {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape', 'Enter'].includes(event.key)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close(true);
      return;
    }
    const panel = event.currentTarget as HTMLElement;
    const choices = Array.from(
      panel.querySelectorAll<HTMLButtonElement>('[role="option"]:not([disabled])'),
    );
    if (!choices.length) return;
    if (event.key === 'Enter') {
      if (event.target instanceof HTMLInputElement) {
        event.preventDefault();
        choices[0]?.focus();
      }
      return;
    }
    event.preventDefault();
    const index = choices.indexOf(event.target as HTMLButtonElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? choices.length - 1
          : event.key === 'ArrowDown'
            ? Math.min(index + 1, choices.length - 1)
            : index < 0
              ? choices.length - 1
              : Math.max(index - 1, 0);
    choices[next]?.focus();
  }

  protected clear(): void {
    if (!this.canClear() || this.selecting()) return;
    const field = this.field();
    if (field.filterUsage) this.filterOwner?.change(field.field, '');
    else void this.entry?.performFieldTool(field.field, 'clear');
    this.close(true);
  }

  protected opened(): boolean {
    if (this.field().filterUsage) return this.filterOpen();
    return this.entry?.openReferenceField() === this.field().field;
  }

  protected canSelect(): boolean {
    return !this.field().readOnly && !!this.field().relatedEntityKey;
  }

  protected canClear(): boolean {
    return uiEntryReferenceCanClear(this.field(), this.entry?.runtimeCatalogue());
  }

  private checkBrowsable(field: string, entityKey: string): void {
    const generation = ++this.browseGeneration;
    this.browseReady.set(false);
    this.browseChecking.set(true);
    void this.entry
      ?.hasBrowsableReferences(field, entityKey)
      .then((ready) => {
        if (generation === this.browseGeneration && this.opened() && this.canSelect())
          this.browseReady.set(ready);
      })
      .catch(() => {
        if (generation === this.browseGeneration) this.browseReady.set(false);
      })
      .finally(() => {
        if (generation === this.browseGeneration) this.browseChecking.set(false);
      });
  }

  protected historyVisible(): boolean {
    return !!this.entry?.fieldHistory(this.field().field)?.changes.length;
  }
  protected undoReady(): boolean {
    return this.entry?.canUndo(this.field().field) ?? false;
  }
  protected redoReady(): boolean {
    return this.entry?.canRedo(this.field().field) ?? false;
  }
  protected undo(event: MouseEvent): void {
    event.stopPropagation();
    this.close();
    void this.entry?.undoField(this.field().field);
  }
  protected redo(event: MouseEvent): void {
    event.stopPropagation();
    this.close();
    void this.entry?.redoField(this.field().field);
  }
  protected relatedIcons(): readonly string[] {
    return this.field().relatedIcons ?? [];
  }

  protected opener: HTMLButtonElement | null = null;

  protected open(opener: HTMLButtonElement): void {
    if (!this.canSelect()) return;
    if (this.opened()) {
      this.close();
      return;
    }
    this.opener = opener;
    this.search.set('');
    this.selectionError.set('');
    const field = this.field();
    if (field.filterUsage) {
      this.filterOpen.set(true);
      this.browseReady.set(true);
      const generation = this.browseGeneration;
      void this.filterOwner
        ?.load(field.field, field.language)
        .then((quick) => {
          if (generation === this.browseGeneration) this.quick.set(quick);
        })
        .catch(() => {
          if (generation === this.browseGeneration)
            this.selectionError.set(this.label('ReferenceSelectionFailed'));
        });
    } else {
      this.entry?.openReferenceSelector(field.field);
      if (field.relatedEntityKey) this.checkBrowsable(field.field, field.relatedEntityKey);
    }
  }

  /** View only: do not open the selection dropdown or mutate the parent Field. */
  protected viewSelected(event: MouseEvent): void {
    event.stopPropagation();
    const value = this.field().value;
    const entityKey = this.field().relatedEntityKey;
    if (typeof value === 'string' && value && entityKey && this.field().canViewRelated === true) {
      this.entry?.viewRelatedEntry(entityKey, value, { callerField: this.field().field });
    }
  }

  protected async browse(): Promise<void> {
    if (this.selecting() || !this.browseReady()) return;
    const field = this.field();
    if (!this.canSelect() || !field.relatedEntityKey) return;
    if (field.filterUsage) {
      this.close();
      this.filterOwner?.browse(field.field);
      return;
    }
    const generation = ++this.selectionGeneration;
    const canCommit = () => generation === this.selectionGeneration && this.opened();
    this.selecting.set(true);
    this.selectionError.set('');
    try {
      const opened = await this.entry?.browseReferences(
        field.field,
        field.relatedEntityKey,
        canCommit,
      );
      if (!opened && canCommit()) this.selectionError.set(this.label('ReferenceSelectionFailed'));
    } catch {
      if (canCommit()) this.selectionError.set(this.label('ReferenceSelectionFailed'));
    } finally {
      if (generation === this.selectionGeneration) this.selecting.set(false);
    }
  }

  protected add(): void {
    if (this.selecting()) return;
    const field = this.field();
    if (!this.canSelect() || !field.relatedEntityKey) return;
    this.close();
    this.entry?.createReference(field.field, field.relatedEntityKey);
  }

  protected close(restoreFocus = false): void {
    // Dismiss even during a pending API call; late completions cannot reopen this menu.
    this.opener = null;
    ++this.selectionGeneration;
    ++this.browseGeneration;
    this.browseReady.set(false);
    this.browseChecking.set(false);
    this.selecting.set(false);
    this.filterOpen.set(false);
    this.quick.set(undefined);
    this.entry?.dismissReferenceSelector();
    if (restoreFocus) this.trigger()?.nativeElement.focus();
  }

  protected searchChanged(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLInputElement) this.search.set(target.value);
  }

  protected candidates() {
    const term = this.search().trim().toLocaleLowerCase();
    return (
      (this.field().filterUsage ? this.quick()?.candidates : this.field().relatedCandidates) ?? []
    ).filter((candidate) => !term || candidate.name.toLocaleLowerCase().includes(term));
  }

  protected async choose(id: string): Promise<void> {
    if (!this.canSelect() || this.selecting()) return;
    const field = this.field();
    if (field.filterUsage) {
      if (this.quick()?.choose(id)) this.close(true);
      else this.selectionError.set(this.label('ReferenceNotEligible'));
      return;
    }
    if (
      !field.relatedEntityKey ||
      !field.relatedCandidates?.some((candidate) => candidate.id === id && !candidate.unavailable)
    )
      return;
    const generation = ++this.selectionGeneration;
    this.selecting.set(true);
    this.selectionError.set('');
    try {
      const accepted = await this.entry?.selectReference(
        field.field,
        field.relatedEntityKey,
        id,
        () => generation === this.selectionGeneration && this.opened(),
      );
      if (generation !== this.selectionGeneration || !this.opened()) return;
      if (accepted) this.close(true);
      else this.selectionError.set(this.label('ReferenceNotEligible'));
    } catch {
      if (generation !== this.selectionGeneration || !this.opened()) return;
      this.selectionError.set(this.label('ReferenceSelectionFailed'));
    } finally {
      if (generation === this.selectionGeneration) this.selecting.set(false);
    }
  }
}
