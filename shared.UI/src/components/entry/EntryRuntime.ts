import { uiInvocationEntityKey } from '../../runtime/surface/invocation.js';
/** Legacy Entry Page owner adapter. The original host, DOM and event rules
 * are preserved; actual record/edit/calculation business code is shared with
 * the native CTX2 Page in EntryContentRuntime.ts. */
import { UiEntryReferenceSelection } from './EntryReferenceSelection.js';
import {
  allSysBOMetadata,
  allSysBOUIMetadata,
  relationshipForField,
  type ContextTreeRuntime,
  type ManatOSRuntimeRootContext,
} from '@manatos/shared';
import { UiHostLevelRuntime } from '../../runtime/surface/host-level-runtime.js';
import {
  UiSurfaceEmbeddedRuntime,
  type UiEmbeddedSurfaceLevel,
} from '../../runtime/surface/embedded-runtime.js';
import { createUiEntityInvocation } from '../../runtime/surface/invocation.js';
import { resolveUiSurfaceParentPath } from '../../runtime/surface/host-runtime.js';
import type { UiSurfaceResourcePort } from '../../runtime/surface/resource-port.js';
import { createUiSemanticLayoutNode } from '../../runtime/layout/node.js';
import { createEntryEmbeddedRegistry } from './embedded/registry.js';
import type { EntryDefinition } from './embedded/Entry.js';
import {
  UI_COMPONENT_LANGUAGE,
  UI_COMPONENT_EXPRESSION_CONTEXT,
  type UiEmbeddedInteractionEvent,
  type UiEmbeddedDispatchResult,
} from '../../runtime/component.js';
import { uiSurfaceActions } from '../../runtime/surface/actions.js';
import { uiEntryTabs, uiEntryCaption } from './EntryMetadata.js';
import { uiModernEntryDefaultViewKey } from './EntryViews.js';

import { UiEntryContentRuntime, type UiEntryLevel } from './EntryContentRuntime.js';
export { UiEntryContentRuntime } from './EntryContentRuntime.js';
export type {
  UiEntryLevel,
  UiEntryExternalCalculationBatch,
  UiEntryExternalCalculationDispatcher,
} from './EntryContentRuntime.js';
export type { UiEntryFieldHistory } from './EntryEditState.js';

let entryCounter = 0;

/** Page/Popup host adapter. Both host kinds mount exactly the same Entry content. */
export class UiEntryPageRuntime {
  readonly instanceId = `entry-${++entryCounter}`;
  readonly levelPath: string;
  readonly content: UiEntryContentRuntime;
  private readonly host: UiHostLevelRuntime<UiEntryLevel>;
  private readonly embedded: UiSurfaceEmbeddedRuntime;
  /** Cached semantic owners; remount invalidates a stale path via componentAt(). */
  private readonly fieldEventPaths = new Map<string, string>();
  constructor(
    private readonly context: ContextTreeRuntime<ManatOSRuntimeRootContext>,
    entityKey: string,
    recordId: string,
    private readonly resourcePort?: UiSurfaceResourcePort,
    options: {
      host?: 'page' | 'popup';
      parentLevelPath?: string | null;
      permissions?: Readonly<Record<string, boolean>>;
      /** Explicit view/edit semantics; never derive read-only mode merely from recordId. */
      mode?: 'view' | 'edit' | 'create';
      /** Live optional Host capability; language changes never rebuild the Surface. */
      language?: () => import('@manatos/shared').MetadataLanguage;
    } = {},
  ) {
    if (
      !Object.hasOwn(allSysBOUIMetadata, entityKey) ||
      !Object.hasOwn(allSysBOMetadata, entityKey)
    )
      throw new Error('Unknown Entry entity.');
    if (
      recordId !== 'new' &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(recordId)
    )
      throw new Error('Invalid Entry record identifier.');
    const hostKind = options.host ?? 'page';
    this.levelPath =
      hostKind === 'page' && !options.parentLevelPath
        ? 'ctx.ui.level'
        : `${resolveUiSurfaceParentPath(context, options.parentLevelPath ?? null)}.level`;
    const permissions = options.permissions ?? {};
    const mode = options.mode ?? (recordId === 'new' ? 'create' : 'edit');
    if ((recordId === 'new') !== (mode === 'create'))
      throw new Error('Entry mode is incompatible with its record identifier.');
    const viewKey = uiModernEntryDefaultViewKey(
      allSysBOUIMetadata[entityKey as keyof typeof allSysBOUIMetadata],
    );
    const tabs = uiEntryTabs(entityKey, 'EN', {
      mode,
      permissions,
      expressionContext: context,
      viewKey,
    });
    let draft: UiEmbeddedSurfaceLevel | null = null;
    let embedded: UiSurfaceEmbeddedRuntime | null = null;
    let host: UiHostLevelRuntime<UiEntryLevel> | null = null;
    let ownedContent: UiEntryContentRuntime | null = null;
    try {
      host = new UiHostLevelRuntime<UiEntryLevel>(
        context,
        {
          host: hostKind,
          kind: 'entry',
          instanceId: this.instanceId,
          entityName: allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata].label,
          invocation: createUiEntityInvocation({
            entityName: allSysBOMetadata[entityKey]!.name,
            recordId,
            purpose: mode,
            caller: options.parentLevelPath ? { surfaceRef: options.parentLevelPath } : null,
            presentation: { layout: 'entry', view: viewKey },
          }),
        },
        () => {
          const content = {
            state: {
              embeddedErrors: {},
              fields: {},
              entry: {
                activeTab: tabs[0]?.id ?? 'general',
                uiViewKey: viewKey,
                mode,
                caption: uiEntryCaption(entityKey, null),
                permissions,
                loading: Boolean(resourcePort),
                saving: false,
                switching: false,
                calcsPending: false,
                dirty: false,
                valid: true,
                blocked: false,
                saveReady: false,
                error: null,
              },
            },
            data: {
              original: null,
              current: null,
              references: {},
              imageVariants: {},
              history: {},
            },
          };
          draft = content;
          embedded = new UiSurfaceEmbeddedRuntime(
            context,
            this.levelPath,
            createEntryEmbeddedRegistry(),
            {
              name: this.instanceId,
              services: new Map<symbol, unknown>([
                [UI_COMPONENT_EXPRESSION_CONTEXT.id, () => context],
                ...(options.language
                  ? [[UI_COMPONENT_LANGUAGE.id, options.language] as const]
                  : []),
              ]),
              draft: () => draft,
              errorsPath: 'state.embeddedErrors',
              node: (kind, id, selector, field) =>
                createUiSemanticLayoutNode(kind, id, `entry:${id}`, selector, {}, field),
              componentNode: (definition) =>
                createUiSemanticLayoutNode(
                  'component',
                  definition.id,
                  `entry:${definition.id}`,
                  (definition as EntryDefinition).selector,
                  {},
                  undefined,
                  true,
                ),
            },
          );
          const layout = createUiSemanticLayoutNode('root', 'layout', 'entry:layout', '');
          layout.Entry = embedded.mount(
            {
              id: 'Entry',
              kind: 'entry',
              entityKey,
              hostKind,
              permissions,
              actionIds: uiSurfaceActions('entry', hostKind).map((action) => action.id),
              selector: '[data-entry-layout="Entry"]',
            } as EntryDefinition,
            `${this.levelPath}.layout.Entry`,
          );
          return { ...content, layout };
        },
        () => {
          (ownedContent as UiEntryContentRuntime | null)?.dispose();
          embedded?.dispose();
        },
        options.parentLevelPath ?? null,
      );
      this.host = host;
      if (!embedded) throw new Error('Entry embedded runtime not initialized.');
      this.embedded = embedded as UiSurfaceEmbeddedRuntime;
      this.embedded.attach();
      this.content = new UiEntryContentRuntime(host, entityKey, recordId, resourcePort, context);
      ownedContent = this.content;
      draft = null;
    } catch (error) {
      (embedded as UiSurfaceEmbeddedRuntime | null)?.dispose();
      try {
        host?.dispose();
      } catch {
        /* preserve original initialization error */
      }
      throw error;
    }
  }
  get level(): UiEntryLevel {
    return this.content.level;
  }
  subscribe(listener: (level: UiEntryLevel) => void): () => void {
    return this.content.subscribe(listener);
  }
  selectTab(tab: string): void {
    this.content.selectTab(tab);
  }
  selectUIView(viewKey: string): Promise<void> {
    return this.content.selectUIView(viewKey);
  }
  pendingUIViewTransition(): { generation: number; viewKey: string } | null {
    return this.content.pendingUIViewTransition();
  }
  acknowledgeUIViewRendered(generation: number, viewKey: string): void {
    this.content.acknowledgeUIViewRendered(generation, viewKey);
  }
  reportUIViewRenderError(error: unknown): boolean {
    return this.content.reportUIViewRenderError(error);
  }
  setField(field: string, value: unknown): Promise<void> {
    return this.content.setField(field, value);
  }
  setRelatedView(reference: string, viewKey: string): void {
    this.content.setRelatedView(reference, viewKey);
  }
  refreshRelated(reference: string): void {
    this.content.refreshRelated(reference);
  }

  setRelatedPage(
    reference: string,
    action: 'first' | 'previous' | 'next' | 'last' | 'size' | 'sort',
    value?: string,
  ): void {
    this.content.setRelatedPage(reference, action, value);
  }
  retryRelated(reference: string): void {
    this.content.retryRelated(reference);
  }
  revertField(field: string): Promise<void> {
    return this.content.revertField(field);
  }
  undoField(field: string): Promise<void> {
    return this.content.undoField(field);
  }
  redoField(field: string): Promise<void> {
    return this.content.redoField(field);
  }
  create(): Promise<Readonly<Record<string, unknown>> | null> {
    return this.content.create();
  }
  /** Shared EJS Save dispatch delegates to the existing Entry business, just
   * as the native CTX2 facade does. No new persistence policy lives here. */
  save(): Promise<Readonly<Record<string, unknown>> | null> {
    return this.content.save();
  }
  resumeSave(): Promise<Readonly<Record<string, unknown>> | null> {
    return this.content.resumeSave();
  }
  cancelSaveConfirmation(): void {
    this.content.cancelSaveConfirmation();
  }
  /** The original server-authenticated reference policy is now shared with
   * the native Entry page; the legacy host keeps its existing publication. */
  private readonly referenceSelection = new UiEntryReferenceSelection({
    level: () => this.level,
    content: () => this.content,
    resourcePort: () => this.resourcePort,
    active: () => true,
    evaluateSourceFilter: (expression, record, source, field) =>
      this.context.evaluateExpression(expression, record, {
        source: 'renderer',
        sourcePath: `${source}.${field}`,
        purpose: 'invalidate changed reference source context',
      }) === true,
    publishReferences: (references) =>
      this.host.publish(this.level.state, { ...this.level.data, references }),
  });
  referenceCreateInvocation(field: string, entity: string) {
    return this.referenceSelection.createInvocation(field, entity);
  }
  referenceListInvocation(field: string, entity: string, canCommit?: () => boolean) {
    return this.referenceSelection.listInvocation(field, entity, canCommit);
  }
  hasBrowsableRelatedEntries(field: string, entity: string): Promise<boolean> {
    return this.referenceSelection.hasBrowsableRelatedEntries(field, entity);
  }
  selectAuthorizedReference(
    field: string,
    entity: string,
    id: string,
    canCommit?: () => boolean,
  ): Promise<boolean> {
    return this.referenceSelection.selectAuthorizedReference(field, entity, id, canCommit);
  }
  acceptCreatedReference(
    field: string,
    entity: string,
    created: Readonly<Record<string, unknown>>,
  ): Promise<boolean> {
    return this.referenceSelection.acceptCreatedReference(field, entity, created);
  }
  /**
   * Native Page/Popup adapters pass one sanitized event to its mounted Field.
   * The framework dispatches Field -> Tab -> Entry; the browser
   * continues native bubbling to the Host unless the component consumes it.
   * The Surface alone commits typed Field effects into canonical #data.current.
   */
  dispatchFieldInteraction(
    field: string,
    event: UiEmbeddedInteractionEvent,
    layoutId?: string,
    tabIndex?: number,
  ): UiEmbeddedDispatchResult {
    const empty: UiEmbeddedDispatchResult = {
      handled: false,
      consumed: false,
      preventDefault: false,
      effects: [],
    };
    const entity = String(uiInvocationEntityKey(this.level.control.invocation.entityName));
    const metadata = allSysBOMetadata[entity as keyof typeof allSysBOMetadata];
    const type = metadata?.fieldDefinition[field]?.type;
    if (
      !type ||
      metadata.fieldDefinition[field]?.sensitive ||
      this.level.state.entry.recoveryFailed ||
      this.level.state.entry.switching
    )
      return empty;
    const key = `${field}\u0000${layoutId ?? ''}\u0000${tabIndex ?? ''}`;
    let path = this.fieldEventPaths.get(key);
    const matches = (definition: { readonly kind: string }): boolean => {
      const registered = definition as EntryDefinition;
      return (
        definition.kind === `field-${type}` &&
        registered.field === field &&
        (!layoutId || registered.selector.includes(`data-entry-layout-id="${layoutId}"`)) &&
        (tabIndex === undefined || registered.tabIndex === tabIndex)
      );
    };
    const registered = path ? this.embedded.definitionAt(path) : undefined;
    if (!path || !registered || !matches(registered)) {
      path = this.embedded.findComponentPath(matches) ?? undefined;
      if (!path) return empty;
      this.fieldEventPaths.set(key, path);
    }
    const result = this.embedded.dispatchEvent(path, { ...event, field });
    // Multiple owners may observe the event, but only one canonical edit may
    // be committed. Reject conflicting intents instead of racing duplicate writes.
    const first = result.effects[0];
    if (first) {
      if (
        first.type !== 'set-field' ||
        !('field' in first) ||
        !('value' in first) ||
        first.field !== field ||
        result.effects.some(
          (effect) =>
            effect.type !== 'set-field' ||
            !('field' in effect) ||
            !('value' in effect) ||
            effect.field !== field ||
            !Object.is(effect.value, first.value),
        )
      )
        throw new Error(`Conflicting Field event effects: ${field}`);
      if (this.level.state.fields[field]?.editable) {
        if (type === 'reference') {
          const relation = relationshipForField(metadata, field);
          const targetKey =
            relation?.relationship.references.objectKey ??
            metadata.fieldDefinition[field]?.inverseRelationship?.objectKey;
          // Native control events are not a second reference mutation path.
          // Even a forged control-input must cross the exact API check before
          // the Entry's sole Field mutation authority can accept its GUID.
          if (targetKey && typeof first.value === 'string')
            void this.selectAuthorizedReference(field, targetKey, first.value);
          return { ...result, effects: [] };
        }
        void this.content.setField(field, first.value);
      }
    }
    return result;
  }

  /**
   * Mounted Field Tools validate availability and interpret the action.
   * Only the Entry data owner applies mutations. Clipboard I/O stays native.
   */
  async performFieldTool(field: string, action: string): Promise<string | null> {
    const entity = String(uiInvocationEntityKey(this.level.control.invocation.entityName));
    const type =
      allSysBOMetadata[entity as keyof typeof allSysBOMetadata]?.fieldDefinition[field]?.type;
    if (!type) return null;
    const effects = this.embedded.dispatchAction(
      { type: 'action', action },
      (definition) =>
        definition.kind === `field-${type}` && (definition as EntryDefinition).field === field,
    );
    if (!effects.length) return null;
    const first = effects[0];
    if (effects.some((effect) => JSON.stringify(effect) !== JSON.stringify(first)))
      throw new Error(`Inconsistent Field Tools policy: ${field}`);
    if (!('field' in first) || first.field !== field) return null;
    if (first.type === 'field-copy' && 'text' in first && typeof first.text === 'string')
      return first.text;
    if (!this.level.state.fields[field]?.editable) return null;
    if (first.type === 'field-revert') await this.content.revertField(field);
    else if (first.type === 'field-set' && 'value' in first)
      await this.content.setField(field, first.value);
    return null;
  }

  dispose(): void {
    this.host.dispose();
  }
}
