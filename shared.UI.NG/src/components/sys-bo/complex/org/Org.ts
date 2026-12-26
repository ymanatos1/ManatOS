import {
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  signal,
  type OnInit,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { resolveMetadataText } from '@manatos/shared/modern';
import {
  initialOrgView,
  orgPresentation,
  orgPresentationOptions,
  orgZoom,
  revealOrgFocus,
  toggleOrgNode,
  type UiEntryLayoutItem,
} from '@manatos/shared-ui';
import { EntryContext } from '../../entry/EntryContext';
import {
  EntryTabPresentation,
  injectEntryPresentationLanguage,
} from '../../entry/EntryTabPresentation';

@Component({
  selector: 'manatos-org',
  standalone: true,
  imports: [NgTemplateOutlet],
  host: { style: 'display: contents' },
  templateUrl: './Org.html',
})
export class Org implements OnInit {
  readonly item = input.required<Extract<UiEntryLayoutItem, { kind: 'component' }>>();
  private readonly entry = inject(EntryContext);
  private readonly tab = inject(EntryTabPresentation);
  private readonly language = injectEntryPresentationLanguage();
  protected readonly options = computed(() => orgPresentationOptions(this.item().component));
  protected readonly model = computed(() =>
    orgPresentation(
      this.entry.level(),
      this.tab.manatosEntryTab(),
      this.item().component,
      this.entry.runtimeCatalogue(),
      this.language(),
    ),
  );
  // Required inputs are available at ngOnInit. Do not bind the user's
  // presentation choices to subsequent reactive record/tab projections.
  protected readonly view = signal(initialOrgView(orgPresentationOptions()));
  ngOnInit(): void {
    this.view.set(initialOrgView(this.options()));
  }
  private readonly viewport = viewChild<ElementRef<HTMLElement>>('viewport');
  private readonly focusIdentity = computed(() => this.model().focusKey);
  private readonly active = computed(
    () => this.entry.level()?.state.entry.activeTab === this.tab.manatosEntryTab(),
  );
  private revealed: string | null = null;
  constructor() {
    effect((cleanup) => {
      const key = this.focusIdentity();
      const viewport = this.viewport()?.nativeElement;
      if (!key || key === this.revealed || !viewport || !this.active()) return;
      const frame = requestAnimationFrame(() => {
        if (viewport.isConnected && viewport.clientWidth) {
          revealOrgFocus(viewport);
          this.revealed = key;
        }
      });
      cleanup(() => cancelAnimationFrame(frame));
    });
  }
  protected label(key: string): string {
    return resolveMetadataText('@UIS.' + key, this.language());
  }
  protected mode(mode: 'tree' | 'chart'): void {
    if (this.options().modes.includes(mode)) this.view.update((state) => ({ ...state, mode }));
  }
  protected toggle(key: string): void {
    this.view.update((state) => toggleOrgNode(state, key));
  }
  protected zoom(factor: number): void {
    this.view.update((state) => ({ ...state, zoom: orgZoom(state.zoom * factor) }));
  }
  protected resetZoom(): void {
    this.view.update((state) => ({ ...state, zoom: 1 }));
  }
  protected open(key: string): void {
    this.entry.viewOrganizationNode(this.tab.manatosEntryTab(), key);
  }
  protected retry(): void {
    this.entry.retryOrganization();
  }
}
