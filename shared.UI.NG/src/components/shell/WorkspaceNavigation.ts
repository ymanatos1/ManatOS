import {
  activeWorkspaceNavigationItemId,
  multilingual,
  workspaceNavigationHref,
  uiRetainNavigationDescription,
} from '@manatos/shared-ui';
import { NgTemplateOutlet } from '@angular/common';
import { Component, input, output, computed, linkedSignal, signal } from '@angular/core';

import type { UiNavigationItem } from '@manatos/shared-ui';

@Component({
  selector: 'manatos-workspace-navigation',
  standalone: true,
  imports: [NgTemplateOutlet],
  templateUrl: './WorkspaceNavigation.html',
  styleUrl: './WorkspaceNavigation.css',
})
export class WorkspaceNavigation {
  protected readonly multilingual = computed(() =>
    multilingual(this.displayLanguage(), [
      'WorkspaceNavigation',
      'PersonalActions',
      'Workspace',
    ] as const),
  );

  readonly language = input<'EN' | 'EL'>('EN');
  readonly items = input.required<readonly UiNavigationItem[]>();
  readonly pathname = input('/');
  readonly visible = input(true);
  private readonly expandedGroups = signal<ReadonlyMap<string, boolean>>(new Map());
  private readonly displayLanguage = linkedSignal<'EN' | 'EL' | null, 'EN' | 'EL'>({
    source: () => (this.visible() ? this.language() : null),
    computation: (language, previous) => language ?? previous?.value ?? this.language(),
  });
  protected readonly displayedItems = linkedSignal<
    {
      items: readonly UiNavigationItem[];
      visible: boolean;
      expanded: ReadonlyMap<string, boolean>;
    },
    readonly UiNavigationItem[]
  >({
    source: () => ({
      items: this.items(),
      visible: this.visible(),
      expanded: this.expandedGroups(),
    }),
    computation: (next, previous) => {
      const project = (
        items: readonly UiNavigationItem[],
        prior: readonly UiNavigationItem[],
        visible: boolean,
        depth: number,
      ): readonly UiNavigationItem[] => {
        const byId = new Map(prior.map((item) => [item.id, item]));
        return items.map((item) => {
          const old = byId.get(item.id);
          const description = uiRetainNavigationDescription(item, visible, old);
          const result = {
            ...item,
            label: description.label,
            children: project(
              item.children,
              old?.children ?? [],
              visible && (next.expanded.get(item.id) ?? depth === 0),
              depth + 1,
            ),
          };
          if (description.tooltip === undefined) delete result.tooltip;
          else result.tooltip = description.tooltip;
          return result;
        });
      };
      return project(next.items, previous?.value ?? [], next.visible, 0);
    },
  });

  protected groupOpen(id: string, depth: number): boolean {
    return this.expandedGroups().get(id) ?? depth === 0;
  }

  protected groupToggled(id: string, depth: number, open: boolean): void {
    if (this.groupOpen(id, depth) !== open)
      this.expandedGroups.update((previous) => new Map(previous).set(id, open));
  }
  protected readonly activeId = computed(() =>
    activeWorkspaceNavigationItemId(this.items(), this.pathname()),
  );

  protected readonly linkHref = workspaceNavigationHref;

  readonly itemSelected = output<UiNavigationItem>();
  protected select(item: UiNavigationItem, event: MouseEvent): void {
    // Keep native link behavior for modified clicks and auxiliary buttons.
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return;
    }
    event.preventDefault();
    this.itemSelected.emit(item);
  }
}
