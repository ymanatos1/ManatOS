import type {
  UiEmbeddedActionEvent,
  UiEmbeddedLayoutWriter,
  UiSemanticLayoutNode,
} from '../../../runtime/component.js';
import type { UiListSuperFilterGroup } from '../ListSuperFilters.js';
import { ListEmbeddedBase, type UiListEffect } from './base.js';

/** Owns all super-filter groups and their individual actions. */
export class ListSuperFiltersEmbedded extends ListEmbeddedBase {
  private signature = '';
  private groups(): readonly UiListSuperFilterGroup[] {
    return (
      this.context().readStatus<{ superFilters?: readonly UiListSuperFilterGroup[] }>()
        ?.superFilters ?? []
    );
  }
  handleAction(event: UiEmbeddedActionEvent): UiListEffect | null {
    if (event.action === 'toggle-panel')
      return {
        type: 'super-filters-open',
        value: !this.context().readStatus<{ superFiltersOpen?: boolean }>()?.superFiltersOpen,
      };
    const group = this.groups().find(
      (item) => item.visible && event.action.startsWith(`${item.id}:`),
    );
    if (!group) return null;
    const index = group.options.findIndex((_, i) => event.action === `${group.id}:${i}`);
    return index < 0 || group.options[index]?.disabled
      ? null
      : { type: 'toggle-super-filter', groupId: group.id, index };
  }
  populateLayout(target: UiSemanticLayoutNode, writer: UiEmbeddedLayoutWriter): void {
    const groups = this.groups().filter((group) => group.visible);
    this.mountGroups(target, writer, groups);
    this.signature = this.groupSignature(groups);
  }
  onDataChanged(_paths: readonly string[], writer: UiEmbeddedLayoutWriter): void {
    const groups = this.groups().filter((group) => group.visible);
    const signature = this.groupSignature(groups);
    if (signature === this.signature) return;
    writer.replaceChildren([], (root, scoped) => this.mountGroups(root, scoped, groups));
    this.signature = signature;
  }
  private groupSignature(groups: readonly UiListSuperFilterGroup[]): string {
    return JSON.stringify(groups.map((group) => [group.id, group.options.length]));
  }
  private mountGroups(
    target: UiSemanticLayoutNode,
    writer: UiEmbeddedLayoutWriter,
    groups: readonly UiListSuperFilterGroup[],
  ): void {
    writer.add(target, 'toggle', 'action', '[data-list-toggle-super-filters]');
    for (const group of groups) {
      const region = writer.add(
        target,
        group.id,
        'region',
        `[data-list-super-filter-group="${group.id}"]`,
      );
      group.options.forEach((_, index) =>
        writer.add(
          region,
          `option${index}`,
          'action',
          `[data-list-super-filter-action="${group.id}:${index}"]`,
        ),
      );
    }
  }
}
