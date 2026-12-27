/** Legacy List Page owner adapter; all List query, paging, filtering and
 * effect behavior remains one shared implementation in ListContentRuntime.ts. */
import {
  allSysBOMetadata,
  allSysBOUIMetadata,
  type ContextTreeRuntime,
  type ManatOSRuntimeRootContext,
} from '@manatos/shared';
import { resolveSysBOUIListView } from '@manatos/shared/modern';
import { createUiSemanticLayoutNode } from '../../runtime/layout/node.js';
import { uiListResolvedColumns } from './ListMetadata.js';
export {
  uiListColumns,
  uiListAvailableViews,
  uiListFilterFields,
  type UiListFilterField,
  uiListEntityLabel,
  type UiListColumn,
} from './ListMetadata.js';
import {
  UiSurfaceEmbeddedRuntime,
  type UiEmbeddedSurfaceLevel,
} from '../../runtime/surface/embedded-runtime.js';
import { createListEmbeddedRegistry } from './embedded/registry.js';
import { listPlacement, type UiListEffect, type ListEmbeddedDefinition } from './embedded/base.js';
import { createUiFieldBehavior } from '../fields/registry.js';
import type { UiFieldBehavior } from '../fields/field-types.js';
import type {
  UiEmbeddedInteractionEvent,
  UiEmbeddedDispatchResult,
} from '../../runtime/component.js';
import { UiHostLevelRuntime } from '../../runtime/surface/host-level-runtime.js';
import { resolveUiSurfaceParentPath } from '../../runtime/surface/host-runtime.js';
import {
  createUiEntityInvocation,
  type UiEntityInvocationOpening,
} from '../../runtime/surface/invocation.js';
import type { UiSurfaceResourcePort } from '../../runtime/surface/resource-port.js';
import { UiEmbeddedEffectDispatcher } from '../../runtime/effect-dispatcher.js';

import {
  UiListContentRuntime,
  initializeList,
  createUiListEffectDispatcher,
  type UiListPageLevel,
} from './ListContentRuntime.js';
export {
  UiListContentRuntime,
  initializeList,
  createUiListEffectDispatcher,
} from './ListContentRuntime.js';
export type { UiListPageLevel } from './ListContentRuntime.js';

let nextListPageId = 0;

export class UiListPageRuntime {
  readonly instanceId = `list-page-${++nextListPageId}`;
  private readonly host: UiHostLevelRuntime<UiListPageLevel>;
  private readonly embedded: UiSurfaceEmbeddedRuntime;
  readonly content: UiListContentRuntime;
  private readonly effectDispatcher: UiEmbeddedEffectDispatcher<UiListEffect>;
  readonly levelPath: string;
  /** A List owns its prepared read-only formatters, not the header or an individual row. */
  private readonly fieldBehaviors = new Map<string, UiFieldBehavior>();
  private readonly fieldEntityKey: string;

  constructor(
    context: ContextTreeRuntime<ManatOSRuntimeRootContext>,
    entityKey: string,
    resourcePort?: UiSurfaceResourcePort,
    options: {
      host?: 'page' | 'popup';
      parentLevelPath?: string | null;
      invocation?: UiEntityInvocationOpening;
      canCreate?: () => boolean;
      onCreateRequested?: () => void;
    } = {},
  ) {
    this.fieldEntityKey = entityKey;
    const hostKind = options.host ?? 'page';
    const opening = options.invocation ?? {};
    const selection = opening.behavior?.selection ?? 'none';
    this.levelPath =
      hostKind === 'page' && !options.parentLevelPath
        ? 'ctx.ui.level'
        : `${resolveUiSurfaceParentPath(context, options.parentLevelPath ?? null)}.level`;
    if (!/^[a-z][a-z0-9-]*$/.test(entityKey) || !Object.hasOwn(allSysBOUIMetadata, entityKey))
      throw new Error('Invalid List entity key.');
    const view = resolveSysBOUIListView(
      allSysBOUIMetadata[entityKey]!,
      opening.presentation?.view,
    ).key;
    let draft: UiEmbeddedSurfaceLevel | null = null;
    let embedded: UiSurfaceEmbeddedRuntime | null = null;
    let createdHost: UiHostLevelRuntime<UiListPageLevel> | null = null;
    let ownedContent: UiListContentRuntime | null = null;
    try {
      createdHost = new UiHostLevelRuntime<UiListPageLevel>(
        context,
        {
          host: hostKind,
          kind: 'list',
          entityName:
            (allSysBOMetadata as unknown as Readonly<Record<string, { pluralLabel?: string }>>)[
              entityKey
            ]?.pluralLabel ?? entityKey,
          instanceId: this.instanceId,
          invocation: createUiEntityInvocation({
            ...opening,
            entityName: allSysBOMetadata[entityKey]!.name,
            purpose: selection === 'none' ? 'browse' : 'select',
            caller: options.parentLevelPath ? { surfaceRef: options.parentLevelPath } : null,
            presentation: { showControls: true, ...opening.presentation, layout: 'list', view },
            behavior: { ...opening.behavior, selection },
          }),
        },
        () => {
          const initial = initializeList([], view);
          const contents = {
            ...initial,
            state: {
              ...initial.state,
              list: { ...initial.state.list, selectionMode: selection },
            },
          };
          draft = contents as unknown as UiEmbeddedSurfaceLevel;
          embedded = new UiSurfaceEmbeddedRuntime(
            context,
            this.levelPath,
            createListEmbeddedRegistry(),
            {
              name: this.instanceId,
              draft: () => draft,
              errorsPath: 'state.embeddedErrors',
              node: (kind, id, selector, field) =>
                createUiSemanticLayoutNode(kind, id, `list:${id}`, selector, {}, field),
              componentNode: (definition) =>
                createUiSemanticLayoutNode(
                  'component',
                  definition.id,
                  `list:${definition.id}`,
                  (definition as ListEmbeddedDefinition).selector,
                  {},
                  undefined,
                  true,
                ),
            },
          );
          const root = createUiSemanticLayoutNode('root', 'layout', 'list:layout', '');
          root.List = embedded.mount(
            listPlacement('List', 'list', '[data-list-layout="List"]', entityKey, {
              showActions: hostKind === 'popup',
            }),
            `${this.levelPath}.layout.List`,
          );
          return { ...contents, layout: root };
        },
        () => {
          (ownedContent as UiListContentRuntime | null)?.dispose();
          (embedded as UiSurfaceEmbeddedRuntime | null)?.dispose();
        },
        options.parentLevelPath ?? null,
      );
      if (!embedded) throw new Error('List embedded runtime was not initialized.');
      this.host = createdHost;
      this.embedded = embedded as UiSurfaceEmbeddedRuntime;
      this.embedded.attach();
      this.content = new UiListContentRuntime(createdHost, resourcePort);
      // The Surface alone commits intents; each registered component owns interpretation.
      // New effects require an explicit handler, never an enlarged switch in this Host.
      this.effectDispatcher = createUiListEffectDispatcher(
        this.content,
        hostKind,
        selection,
        options.canCreate,
        options.onCreateRequested,
      );
      ownedContent = this.content;
      draft = null;
    } catch (error) {
      (embedded as UiSurfaceEmbeddedRuntime | null)?.dispose();
      try {
        createdHost?.dispose();
      } catch {
        /* preserve initialization failure */
      }
      throw error;
    }
  }
  get level(): UiListPageLevel {
    return this.content.level;
  }
  subscribe(listener: (level: UiListPageLevel) => void): () => void {
    return this.content.subscribe(listener);
  }
  /** Formatting is a registered Field service; headings have no ownership over cells. */
  fieldBehaviorForColumn(index: number): UiFieldBehavior | undefined {
    const column = uiListResolvedColumns(this.fieldEntityKey, this.level.state.list.view)[index];
    if (!column) return undefined;
    let behavior = this.fieldBehaviors.get(column.field);
    if (!behavior) {
      behavior = createUiFieldBehavior(this.fieldEntityKey, column.field);
      this.fieldBehaviors.set(column.field, behavior);
    }
    return behavior;
  }
  /**
   * An event starts at its registered List component, then traverses the
   * semantic component hierarchy before reaching the host. Target identity is
   * cached while mounted; dynamic replacement invalidates retired owners.
   */
  private readonly eventPaths = new Map<string, string>();
  dispatchInteraction(
    kind: string,
    event: UiEmbeddedInteractionEvent,
    field?: string,
  ): UiEmbeddedDispatchResult {
    const empty: UiEmbeddedDispatchResult = {
      handled: false,
      consumed: false,
      preventDefault: false,
      effects: [],
    };
    const key = `${kind}\u0000${field ?? ''}`;
    let path = this.eventPaths.get(key);
    const matches = (definition: { readonly kind: string }): boolean =>
      definition.kind === kind &&
      (!field || (definition as ListEmbeddedDefinition).field === field);
    if (!path || !this.embedded.definitionAt(path) || !matches(this.embedded.definitionAt(path)!)) {
      path = this.embedded.findComponentPath(matches) ?? undefined;
      if (!path) return empty;
      this.eventPaths.set(key, path);
    }
    const result = this.embedded.dispatchEvent(path, event);
    this.applyEffects(result.effects);
    return result;
  }

  /** Legacy native callsites share direct-owner routing; no kind dispatch scan. */
  dispatchAction(kind: string, action: string, field?: string): void {
    this.dispatchInteraction(kind, { type: 'action', action, ...(field ? { field } : {}) }, field);
  }

  dispatchControl(kind: string, value: string, field?: string): void {
    this.dispatchInteraction(
      kind,
      {
        type: 'control-input',
        control: 'text',
        value,
        ...(field ? { field } : {}),
      },
      field,
    );
  }

  private applyEffects(effects: readonly { type: string }[]): void {
    this.effectDispatcher.dispatch(effects as readonly UiListEffect[]);
  }

  refresh(): void {
    this.content.refresh();
  }
  setFiltersVisible(value: boolean): void {
    this.content.setFiltersVisible(value);
  }
  setViewsOpen(value: boolean): void {
    this.content.setViewsOpen(value);
  }
  setSuperFiltersOpen(value: boolean): void {
    this.content.setSuperFiltersOpen(value);
  }
  setFiltersDocked(value: boolean): void {
    this.content.setFiltersDocked(value);
  }
  /** A popup may select only an actual, currently loaded record. */
  selectRow(id: string): boolean {
    if (this.level.state.list.selectionMode === 'none' || this.level.state.list.loading)
      return false;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return false;
    if (!this.level.data.list.some((row) => String(row.id ?? '') === id)) return false;
    return this.content.select(id);
  }
  select(id: string): void {
    this.selectRow(id);
  }
  deselect(id: string): void {
    this.content.deselect(id);
  }
  clearSelection(): void {
    this.content.clearSelection();
  }
  setPage(page: number): void {
    this.content.setPage(page);
  }
  setPageSize(size: number): void {
    this.content.setPageSize(size);
  }
  setSort(field: string): void {
    this.content.setSort(field);
  }
  setView(key: string): void {
    this.content.setView(key);
  }
  setSearch(value: string): void {
    this.content.setSearch(value);
  }
  setFilter(name: string, value: string): void {
    this.content.setFilter(name, value);
  }
  dispose(): void {
    this.fieldBehaviors.clear();
    this.host.dispose();
  }
}
