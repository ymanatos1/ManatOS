import {
  Component,
  computed,
  inject,
  input,
  signal,
  type OnInit,
  type OnDestroy,
} from '@angular/core';
import { resolveMetadataText } from '@manatos/shared/modern';
import { uiEntryContextualHelp, type UiEntryLayoutItem } from '@manatos/shared-ui';
import { EntryContext } from './EntryContext';
import { injectEntryPresentationLanguage } from './EntryTabPresentation';

type ComponentItem = Extract<UiEntryLayoutItem, { kind: 'component' }>;

/** One metadata-owned, read-only provider-help occurrence. */
@Component({
  selector: 'manatos-entry-layout-contextual-help',
  standalone: true,
  host: { style: 'display: contents' },
  templateUrl: './EntryLayoutContextualHelpComponent.html',
})
export class EntryLayoutContextualHelpComponent implements OnInit, OnDestroy {
  readonly item = input.required<ComponentItem>();
  protected readonly entry = inject(EntryContext);
  protected readonly language = injectEntryPresentationLanguage();
  protected readonly definitions = signal<readonly Readonly<Record<string, unknown>>[]>([]);
  protected readonly loading = signal(true);
  protected readonly collapsed = signal(true);
  protected readonly help = computed(() =>
    uiEntryContextualHelp(
      this.item().component,
      this.entry.level()?.data.current,
      this.definitions(),
      this.entry.presentationExpressionContext,
    ),
  );
  private destroyed = false;

  ngOnInit(): void {
    this.collapsed.set(this.item().component.options?.['initiallyCollapsed'] !== false);
    void this.entry
      .loadProviderDefinitions()
      .then(
        (catalogue) => {
          if (!this.destroyed) this.definitions.set(catalogue.providers);
        },
        () => {
          /* An unavailable authorized resource has no alternate client-side fallback. */
        },
      )
      .finally(() => {
        if (!this.destroyed) this.loading.set(false);
      });
  }

  protected readonly unavailable = computed(() =>
    resolveMetadataText('@UIS.EntryHelpUnavailable', this.language()),
  );
  protected readonly waiting = computed(() =>
    resolveMetadataText('@UIS.EntryHelpLoading', this.language()),
  );

  protected readonly important = computed(() =>
    resolveMetadataText('@UIS.EntryHelpImportant', this.language()),
  );

  protected toggle(event: Event): void {
    if (event.target instanceof HTMLDetailsElement) this.collapsed.set(!event.target.open);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.definitions.set([]);
  }
}
