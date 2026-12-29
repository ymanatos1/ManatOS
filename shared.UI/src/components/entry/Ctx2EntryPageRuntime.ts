import { entryChangeReportForLevel } from '../common/change-report/change-report.js';
import { uiModernEntryDefaultViewKey } from './EntryViews.js';
import { UiEntryReferenceSelection } from './EntryReferenceSelection.js';
/**
 * Step 15E3 (structural foundation) — native Entry semantic ownership.
 *
 * This composes the existing typed Entry record owner and the existing Entry
 * embedded component registry in ONE consolidated initial publication. It
 * deliberately does not claim a second Entry business/Save/calculation engine:
 * UiEntryContentRuntime remains the sole authority for that later integration.
 */
import {
  resolveSysBOUIView,
  equivalentCalculatedValue,
  compileExpression,
  expressionVariables,
  evaluateCompiledExpressionScoped as evaluateCompiledExpression,
  evaluateExpressionScoped as evaluateExpression,
  recordEvalEnvironment,
} from '@manatos/shared/modern';
import { ctx2EvalEnvironment } from '@manatos/shared/context2';
import { UI_COMPONENT_RUNTIME_CATALOGUE } from '../../runtime/component.js';
import type {
  UiEmbeddedInteractionEvent,
  UiEmbeddedDispatchResult,
} from '../../runtime/component.js';
import { Ctx2UiRoot } from '../../runtime/ctx2-ui-root.js';
import { Ctx2UiEmbeddedRuntime } from '../../runtime/surface/ctx2-embedded-runtime.js';
import { Ctx2UiSurfaceRuntime } from '../../runtime/surface/ctx2-surface-runtime.js';
import { createUiSemanticLayoutNode } from '../../runtime/layout/node.js';
import type { UiSurfaceResourcePort } from '../../runtime/surface/resource-port.js';
import {
  UiEntryContentRuntime,
  type UiEntryLevel,
  type UiEntrySaveHandoff,
} from './EntryContentRuntime.js';
import { NativeEntryContentHost } from './NativeEntryContentHost.js';
import { uiSurfaceActions } from '../../runtime/surface/actions.js';
import {
  uiEntryOpeningPurpose,
  type UiEntityInvocationOpening,
} from '../../runtime/surface/invocation.js';
import { Ctx2UiEntryRecordsRuntime } from './Ctx2EntryRecordsRuntime.js';
import { createEntryEmbeddedRegistry } from './embedded/registry.js';
import type { EntryDefinition } from './embedded/Entry.js';
import { collectionItemFieldLayoutId } from './CollectionItemEditor.js';
import {
  resolveAvailabilityLayout,
  uiAvailabilityPresentation,
} from './AvailabilityPresentation.js';
import {
  uiEntryTabs,
  type UiEntryLayoutItem,
  type UiEntryPresentationExpressionContext,
} from './EntryMetadata.js';
import {
  uiCollectionEditorKey,
  uiCollectionEditorPresentation,
  type UiCollectionEditorAction,
} from './CollectionEditorPresentation.js';
import type { UiEntryPolicyEvaluator } from './EntryContextCapabilities.js';

/** Entry-local presentation facts are lexical; all physical CTX2 references
 * retain their original native resolution and ownership checks. */
type EntryExpressionVariable = ReturnType<typeof expressionVariables>[number];
function expressionHead(variable: EntryExpressionVariable): unknown {
  const first = variable.members[0];
  return typeof first === 'object' && first?.kind === 'resolved-path' ? first.member : first;
}
function isNativeEntryVariable(variable: EntryExpressionVariable): boolean {
  const head = expressionHead(variable);
  return (
    variable.absolute ||
    (typeof head === 'string' && (head === 'ctx' || head.startsWith('#') || head.startsWith('$')))
  );
}
function isLexicalEntryVariable(variable: EntryExpressionVariable): boolean {
  return (
    !isNativeEntryVariable(variable) &&
    ['mode', 'permissions', 'fields'].includes(String(expressionHead(variable)))
  );
}

/** Resolve mixed expressions without copying lexical UI facts into CTX2 or
 * weakening native alias, selector, or lifetime validation. */
function mixedEntryEvalEnvironment(scope: unknown) {
  return {
    ...ctx2EvalEnvironment,
    resolveVariable: (...args: Parameters<typeof ctx2EvalEnvironment.resolveVariable>) =>
      isLexicalEntryVariable(args[0])
        ? recordEvalEnvironment.resolveVariable(args[0], scope, scope, args[3])
        : ctx2EvalEnvironment.resolveVariable(...args),
    resolveVariableAsync: (...args: Parameters<typeof ctx2EvalEnvironment.resolveVariableAsync>) =>
      isLexicalEntryVariable(args[0])
        ? recordEvalEnvironment.resolveVariableAsync(args[0], scope, scope, args[3])
        : ctx2EvalEnvironment.resolveVariableAsync(...args),
  };
}

export interface Ctx2UiEntryPageOptions {
  readonly parent?: Ctx2UiSurfaceRuntime;
  readonly host?: 'page' | 'popup';
  readonly invocation?: UiEntityInvocationOpening;
  readonly permissions?: Readonly<Record<string, boolean>>;
  /** Account page only: use the authenticated public User Field projection. */
  readonly accountRecord?: boolean;
  /** One-time notice transferred by a saved Create page handoff. */
  readonly initialSaveNotice?: string;
  readonly resourcePort?: UiSurfaceResourcePort;
  /** Explicit native-only Create admission; default remains disabled until 15G. */
  readonly enableCreate?: boolean;
  /** Separate, default-disabled persisted Update admission; requires API Update grant. */
  readonly enableUpdate?: boolean;
  /** Renderer must explicitly acknowledge each native view activation; off by default. */
  readonly enableUIViewTransitions?: boolean;
}

export class Ctx2UiEntryPageRuntime {
  readonly records: Ctx2UiEntryRecordsRuntime;
  readonly embedded: Ctx2UiEmbeddedRuntime;
  /** Existing Entry business authority, opt-in while E3 calculation/renderer work remains open. */
  readonly content: UiEntryContentRuntime | null;
  private referenceHost: NativeEntryContentHost | null = null;
  private referencePort: UiSurfaceResourcePort | undefined;
  private readonly referenceSelection: UiEntryReferenceSelection;

  constructor(
    private readonly root: Ctx2UiRoot,
    private readonly entityKey: string,
    records: Readonly<{
      original: Readonly<Record<string, unknown>>;
      current: Readonly<Record<string, unknown>>;
    }> = { original: {}, current: {} },
    options: Ctx2UiEntryPageOptions = {},
  ) {
    this.referenceSelection = new UiEntryReferenceSelection({
      runtime: root,
      level: () => this.level,
      content: () => this.#business(),
      resourcePort: () => this.referencePort,
      active: () => this.isActive && this.root.isReady && this.content !== null,
      evaluateSourceFilter: (expression, record, source, field) =>
        this.presentationExpressionContext.evaluateExpression(expression, record, {
          source: 'renderer',
          sourcePath: `${source}.${field}`,
          purpose: 'invalidate changed reference source context',
        }) === true,
      publishReferences: (references) => {
        if (!this.isActive || !this.root.isReady || !this.referenceHost)
          throw new Error('Native Entry reference owner retired');
        this.referenceHost.set('data.references', references);
      },
    });
    if (!root.entityMetadata(entityKey) || !root.entityUIMetadata(entityKey)) {
      throw new Error('Unknown native Entry metadata');
    }
    // Use the same resolved record UIView as legacy Entry, before any CTX2
    // owner is constructed. The invocation and physical uiViewKey must agree.
    const uiMetadata = root.entityUIMetadata(entityKey)!;
    const opening = options.invocation ?? {};
    const recordId = opening.recordId;
    const resolvedViewKey = resolveSysBOUIView(
      uiMetadata,
      opening.presentation?.view ?? uiModernEntryDefaultViewKey(uiMetadata),
    ).key;
    const businessRequested = recordId !== undefined || options.resourcePort !== undefined;
    if (
      businessRequested &&
      (!options.resourcePort ||
        !recordId ||
        (recordId !== 'new' &&
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(recordId)))
    )
      throw new Error('Native Entry business requires a resource port and valid record ID');
    const mode = uiEntryOpeningPurpose(recordId, opening.purpose);
    if (
      options.accountRecord &&
      (!businessRequested ||
        entityKey !== 'sys-users' ||
        recordId !== root.preferenceOwnerId ||
        mode !== 'view' ||
        resolvedViewKey !== 'quickView' ||
        options.host === 'popup' ||
        options.parent ||
        options.enableCreate === true ||
        options.enableUpdate === true ||
        options.enableUIViewTransitions === true)
    )
      throw new Error('Cached Account requires the authenticated read-only Account page');
    const definitions = root.entityMetadata(entityKey)!.fieldDefinition;
    // A normalizer is not a prohibition on editing its input Field. Native
    // calculated Fields still require the complete Step10 observer gate below.
    const canEdit = !Object.values(definitions).some((field) =>
      Boolean(field.calculation?.expression),
    );
    let embedded: Ctx2UiEmbeddedRuntime | null = null;
    let businessHost: NativeEntryContentHost | null = null;
    let business: UiEntryContentRuntime | null = null;
    const accountSubscriptions: (() => void)[] = [];
    const host = options.host ?? 'page';
    const { entryLinkTarget, ...presentation } = opening.presentation ?? {};
    const invocation: UiEntityInvocationOpening = {
      ...opening,
      purpose: mode,
      presentation: {
        ...presentation,
        view: resolvedViewKey,
        ...(host === 'page' && entryLinkTarget === 'page' ? { entryLinkTarget } : {}),
      },
    };
    const nativeRecords = new Ctx2UiEntryRecordsRuntime(root, entityKey, records, {
      ...options,
      invocation,
      businessOwnsFieldPolicy: businessRequested,
      prepare: (nodes) => {
        if (businessRequested) {
          // The existing Entry runtime projects these business facts from physical leaves.
          // Never place a raw state.entry / data.current object on a parent node.
          const entry = nodes.state.getChild('entry')!;
          const initial = {
            activeTab: 'general',
            caption: '',
            switching: false,
            calcsPending: false,
            dirty: false,
            valid: true,
            blocked: false,
            saveReady: false,
            error: null,
          };
          for (const [name, value] of Object.entries(initial)) entry.addChild(name, value);
          nodes.control.addChild('entityName', root.entityMetadata(entityKey)!.label);
          nodes.state.getChild('entry')!.getChild('loading')!.setValue(true);
          if (!canEdit)
            for (const field of nodes.state.getChild('fields')!.getChildren())
              field.getChild('editable')!.setValue(false);
          nodes.data.addChild('recordReady', false);
          nodes.data.addChild('relatedCollections').reconcile({});
          nodes.data.addChild('referenceCatalogueStatus').reconcile({});
        }
        const errors = nodes.state.addChild('embeddedErrors').reconcile({});
        nodes.data.addChild('organizations').reconcile({});
        nodes.data.addChild('references').reconcile({});
        nodes.data.addChild('imageVariants').reconcile({});
        const registry = createEntryEmbeddedRegistry();
        embedded = new Ctx2UiEmbeddedRuntime(root.context, nodes, registry, {
          createNode: (kind, id, selector, field) =>
            createUiSemanticLayoutNode(kind, id, `entry:${id}`, selector, {}, field),
          errorsNode: errors,
          services: new Map([[UI_COMPONENT_RUNTIME_CATALOGUE.id, () => root]]),
        });
        embedded.mountRoot(
          {
            id: 'Entry',
            kind: 'entry',
            entityKey,
            hostKind: host,
            permissions: options.permissions ?? {},
            actionIds: uiSurfaceActions('entry', host).map((action) => action.id),
            selector: '[data-entry-layout="Entry"]',
          } as EntryDefinition,
          createUiSemanticLayoutNode(
            'component',
            'Entry',
            'entry:Entry',
            '[data-entry-layout="Entry"]',
            {},
            undefined,
            true,
          ),
          'Entry',
        );
      },
      release: () => {
        for (const stop of accountSubscriptions) stop();
        try {
          business?.dispose();
        } finally {
          try {
            businessHost?.dispose();
          } finally {
            embedded?.dispose();
          }
        }
      },
    });
    try {
      if (!embedded) throw new Error('Native Entry embedded publication incomplete');
      this.records = nativeRecords;
      this.embedded = embedded;
      this.embedded.attach(nativeRecords.surface);
      if (businessRequested) {
        // Entities containing calculated/normalized Fields cannot edit without
        // the native Step10 calculation/lexical gate. Create/view transitions
        // are independently opt-in and retain the existing business gates.
        businessHost = new NativeEntryContentHost(
          nativeRecords,
          canEdit,
          root.context,
          options.enableCreate === true,
          options.enableUIViewTransitions === true,
          options.enableUpdate === true,
        );
        business = new UiEntryContentRuntime(
          businessHost,
          entityKey,
          recordId!,
          options.resourcePort,
          undefined, // Native Step10 owns calculations; never install the legacy observer.
          this.policyExpressionContext,
          root,
          options.accountRecord ? () => root.accountRecord(recordId!) : undefined,
          options.initialSaveNotice,
        );
        businessHost.bind(business);
        if (nativeRecords.surface.recoveryPolicy === 'recoverable') {
          const owner = business;
          nativeRecords.surface.registerRecoveryCapability({
            capture: () => owner.captureRecovery(),
            apply: (state, invocation) => owner.applyRecovery(state, invocation),
            verify: (state, invocation) => owner.verifyRecovery(state, invocation),
            report: (language) => entryChangeReportForLevel(owner.level, language, root),
          });
        }
        if (options.accountRecord) {
          const invalidate = () => business?.invalidateRecords();
          for (const event of ['change', 'batch', 'add', 'deleted'] as const)
            accountSubscriptions.push(root.context.subscribe('$user.fields', event, invalidate));
        }
        nativeRecords.surface.onRecordCommitted(
          (commit) => {
            nativeRecords.invalidateRelatedEntryCalculations(commit);
            business?.invalidateRecords();
          },
          (deniedReads) => {
            // Explicit loss of persisted-record Read authority is not a failed
            // refresh. Retire the existing surface, including its children,
            // before any async projection can reuse previously readable data.
            if (
              !options.accountRecord &&
              business?.isPersistedRecord &&
              deniedReads.has(entityKey)
            ) {
              if (!nativeRecords.surface.level.delete())
                throw new Error('Revoked Entry could not be retired');
            } else business?.invalidateRecords(true);
          },
        );
      }
      this.content = business;
      this.referenceHost = businessHost;
      this.referencePort = options.resourcePort;
    } catch (error) {
      nativeRecords.dispose();
      throw error;
    }
  }
  /** Resource-only help catalogue; no second CTX owner or Entry-record mutation. */
  loadProviderDefinitions(): Promise<{ providers: Readonly<Record<string, unknown>>[] }> {
    if (!this.isActive || !this.root.isReady || !this.referencePort)
      return Promise.reject(new Error('Native Entry help resource unavailable'));
    return this.referencePort.request({ kind: 'sysbo.provider-definitions' });
  }

  /** One read-only renderer expression contract. Record-local presentation
   * facts (mode/permissions/fields) remain ephemeral lexical scope; CTX2
   * selectors/aliases and relative stored Fields read the actual physical
   * record node through the canonical evaluator. Never project a shadow CTX.
   * Mixed references are evaluated per identifier, not rejected wholesale. */
  get presentationExpressionContext(): UiEntryPresentationExpressionContext {
    return {
      evaluateExpression: (expression, scope, caller, options = {}) => {
        if (!this.isActive) throw new Error('Native Entry presentation owner retired');
        if (!this.root.isReady) throw new Error('Native Entry presentation root not ready');
        const variables = expressionVariables(compileExpression(expression));
        const needsNative = variables.some(isNativeEntryVariable);
        const needsVirtual = variables.some(isLexicalEntryVariable);
        if (!needsNative)
          return evaluateExpression(expression, scope, scope, caller, {
            ...options,
            environment: recordEvalEnvironment,
          });
        return evaluateExpression(
          expression,
          this.root.context.getRoot(),
          this.records.branch('current'),
          caller,
          {
            ...options,
            environment: needsVirtual ? mixedEntryEvalEnvironment(scope) : ctx2EvalEnvironment,
          },
        );
      },
    };
  }

  /** Native Entry metadata policies read the same physical CTX2 tree as the
   * renderer. This is deliberately NOT a UiEntryContextCapabilities adapter:
   * native Step10 alone owns calculations, mutations, and subscriptions. */
  private get policyExpressionContext(): UiEntryPresentationExpressionContext &
    UiEntryPolicyEvaluator {
    const presentation = this.presentationExpressionContext;
    return {
      evaluateExpression: presentation.evaluateExpression,
      evaluateCompiledExpression: (compiled, scope, caller) => {
        if (!this.isActive) throw new Error('Native Entry policy owner retired');
        if (!this.root.isReady) throw new Error('Native Entry policy root not ready');
        const variables = expressionVariables(compiled);
        const needsNative = variables.some(isNativeEntryVariable);
        const needsLexical = variables.some(isLexicalEntryVariable);
        return evaluateCompiledExpression(
          compiled,
          needsNative ? this.root.context.getRoot() : scope,
          needsNative ? this.records.branch('current') : scope,
          caller,
          {
            environment: !needsNative
              ? recordEvalEnvironment
              : needsLexical
                ? mixedEntryEvalEnvironment(scope)
                : ctx2EvalEnvironment,
          },
        );
      },
    };
  }

  /** Read-only renderer projection from the ONE existing Entry business owner.
   * No raw ContextTreeRuntime and no separately maintained Entry values.
   * A structural-only Entry owner has no business presentation to expose.
   */
  #business(): UiEntryContentRuntime {
    if (!this.isActive) throw new Error('Native Entry presentation owner retired');
    if (!this.content) throw new Error('Native Entry business presentation unavailable');
    return this.content;
  }
  get levelPath(): string {
    return this.surface.levelPath;
  }
  get level(): UiEntryLevel {
    return this.#business().level;
  }
  subscribe(listener: (level: UiEntryLevel) => void): () => void {
    return this.#business().subscribe(listener);
  }
  /** Preserve the original Entry's validation, history and UIView policies. */
  selectTab(tab: string): void {
    this.#business().selectTab(tab);
  }
  organizationTarget(tabId: string, key: string) {
    return this.content?.organizationTarget(tabId, key) ?? null;
  }
  retryOrganization(): void {
    void this.content?.loadActiveOrganization(true);
  }
  selectUIView(viewKey: string): Promise<void> {
    return this.#business().selectUIView(viewKey);
  }
  pendingUIViewTransition(): { generation: number; viewKey: string } | null {
    return this.#business().pendingUIViewTransition();
  }
  acknowledgeUIViewRendered(generation: number, viewKey: string): void {
    this.#business().acknowledgeUIViewRendered(generation, viewKey);
  }
  reportUIViewRenderError(error: unknown): boolean {
    return this.#business().reportUIViewRenderError(error);
  }
  setField(field: string, value: unknown): Promise<void> {
    return this.#business().setField(field, value);
  }
  revertField(field: string): Promise<void> {
    return this.#business().revertField(field);
  }
  undoField(field: string): Promise<void> {
    return this.#business().undoField(field);
  }
  redoField(field: string): Promise<void> {
    return this.#business().redoField(field);
  }
  setRelatedCollectionRows(
    reference: string,
    rows: readonly Readonly<Record<string, unknown>>[] | null,
  ): boolean {
    return this.#business().setRelatedCollectionRows(reference, rows);
  }
  /** Resolve the active semantic declaration at action time. Scoped records
   * are private to the admitted owner, not independently addressable Entries. */
  private activeComponent(layoutId: string, componentKey: string, relationship?: string) {
    const level = this.level;
    const tabs = uiEntryTabs(this.entityKey, 'EN', {
      mode: level.state.entry.mode,
      permissions: level.state.entry.permissions,
      record: level.data.current,
      viewKey: level.state.entry.uiViewKey,
      runtime: this.root,
      expressionContext: this.presentationExpressionContext,
    });
    const tabIndex = tabs.findIndex((tab) => tab.id === level.state.entry.activeTab);
    const tab = tabs[tabIndex];
    const find = (
      items: readonly UiEntryLayoutItem[],
      scoped = false,
    ):
      | { item: Extract<UiEntryLayoutItem, { kind: 'component' }>; readOnly: boolean }
      | undefined => {
      for (const item of items) {
        if (item.kind === 'component') {
          if (
            item.component.key === componentKey &&
            item.layoutId === layoutId &&
            scoped === (relationship !== undefined)
          )
            return { item, readOnly: item.component.readOnly === true };
          if (relationship !== undefined && item.component.key === 'availability') {
            const scope = resolveAvailabilityLayout(item, this.entityKey, this.root);
            if (scope?.relationship === relationship) {
              const nested = find(scope.layout, true);
              if (nested)
                return { ...nested, readOnly: nested.readOnly || item.component.readOnly === true };
            }
          }
        }
        if ('content' in item) {
          const nested = find(item.content, scoped);
          if (nested) return nested;
        }
      }
      return undefined;
    };
    const active = tab && find(tab.layout);
    return active
      ? { ...active, tabIndex, readOnly: active.readOnly || tab.readOnly === true }
      : null;
  }

  availabilityPresentation(
    item: Extract<UiEntryLayoutItem, { kind: 'component' }>,
    language: import('@manatos/shared/modern').MetadataLanguage,
  ) {
    if (!this.isActive || !this.content || this.level.state.entry.authorizationRefreshPending)
      return null;
    const scope = resolveAvailabilityLayout(item, this.entityKey, this.root);
    if (!scope) return null;
    const active = this.activeComponent(item.layoutId, 'availability');
    const editable =
      !!active &&
      !active.readOnly &&
      active.item.component.options?.['relationship'] === scope.relationship &&
      this.content.canSetOwnedRecordPresent(scope.relationship);
    return uiAvailabilityPresentation(
      item,
      this.entityKey,
      this.level.data.ownedRecords?.[scope.relationship],
      this.content.ownedRecordFields(scope.relationship),
      editable,
      language,
      this.root,
    );
  }

  async setAvailabilityPresent(
    layoutId: string,
    relationship: string,
    present: boolean,
    confirmRemoval?: () => Promise<boolean>,
  ): Promise<boolean> {
    const admitted = () => {
      if (!this.isActive || !this.content) return undefined;
      const active = this.activeComponent(layoutId, 'availability');
      if (!active || active.readOnly) return undefined;
      const scope = resolveAvailabilityLayout(active.item, this.entityKey, this.root);
      if (
        scope?.relationship !== relationship ||
        !this.content.canSetOwnedRecordPresent(relationship)
      )
        return undefined;
      return this.level.data.ownedRecords?.[relationship];
    };
    const resource = admitted();
    if (!resource) return false;
    // Do not discard existing/staged exceptions behind the user's back.
    // The popup neither deletes anything nor takes ownership of the draft.
    if (
      !present &&
      resource.current &&
      Object.values(resource.relatedCollections).some(
        (collection) => collection.rows.length || collection.pendingRows?.length,
      )
    ) {
      if (
        !confirmRemoval ||
        !(await confirmRemoval()) ||
        !equivalentCalculatedValue(resource, admitted())
      )
        return false;
    }
    return this.content?.setOwnedRecordPresent(relationship, present) ?? false;
  }

  /** Render and execute against the same effective Entry/collection owner. */
  collectionEditorPresentation(
    item: Extract<UiEntryLayoutItem, { kind: 'component' }>,
    language: import('@manatos/shared/modern').MetadataLanguage,
    relationship?: string,
  ) {
    if (!this.isActive || !this.content) return null;
    const key = uiCollectionEditorKey(item);
    const active = this.activeCollectionEditor(item.layoutId, key, relationship);
    return uiCollectionEditorPresentation(
      item,
      this.entityKey,
      this.level,
      language,
      this.content.collectionItemMembers(key, relationship),
      this.root,
      !active || active.readOnly,
      relationship,
    );
  }

  private activeCollectionEditor(layoutId: string, key: string, relationship?: string) {
    const active = this.activeComponent(layoutId, 'collection-editor', relationship);
    return active && uiCollectionEditorKey(active.item) === key ? active : null;
  }

  performCollectionEditorAction(
    layoutId: string,
    key: string,
    action: UiCollectionEditorAction,
    relationship?: string,
  ): boolean {
    if (!this.isActive || !this.content) return false;
    const active = this.activeCollectionEditor(layoutId, key, relationship);
    if (!active) return false;
    const owner = this.content;
    const model = uiCollectionEditorPresentation(
      active.item,
      this.entityKey,
      this.level,
      'EN',
      owner.collectionItemMembers(key, relationship),
      this.root,
      active.readOnly,
      relationship,
    );
    if (!model) return false;
    switch (action.kind) {
      case 'add':
        return model.canAdd && owner.beginCollectionItem(key, null, relationship);
      case 'edit':
        return model.canEdit && owner.beginCollectionItem(key, action.itemKey, relationship);
      case 'remove':
        return model.canRemove && owner.removeCollectionItem(key, action.itemKey, relationship);
      case 'accept':
        return model.draft?.canAccept === true && owner.acceptCollectionItem(relationship);
      case 'cancel':
        return model.draft !== null && owner.cancelCollectionItem(relationship);
    }
  }
  setRelatedView(reference: string, viewKey: string): void {
    this.#business().setRelatedView(reference, viewKey);
  }
  refreshRelated(reference: string): void {
    this.#business().refreshRelated(reference);
  }
  retryRelated(reference: string): void {
    this.#business().retryRelated(reference);
  }
  setRelatedPage(
    reference: string,
    action: 'first' | 'previous' | 'next' | 'last' | 'size' | 'sort',
    value?: string,
  ): void {
    this.#business().setRelatedPage(reference, action, value);
  }
  /** EJS Entry action contract: delegate to the already gated, single business
   * owner. Native Create/Update stay disabled unless explicitly admitted at
   * construction and authorized by the API/metadata; no renderer may override. */
  create(): Promise<Readonly<Record<string, unknown>> | null> {
    return this.#business().create();
  }
  save(handoff?: UiEntrySaveHandoff): Promise<Readonly<Record<string, unknown>> | null> {
    return this.#business().save(handoff);
  }
  runFooterAction(
    key: string,
    confirm: (
      request: import('./EntryActionConfirmation.js').UiEntryActionConfirmation,
    ) => Promise<boolean>,
  ): Promise<'deleted' | 'command' | null> {
    return this.#business().runFooterAction(key, confirm);
  }
  resumeSave(handoff?: UiEntrySaveHandoff): Promise<Readonly<Record<string, unknown>> | null> {
    return this.#business().resumeSave(handoff);
  }
  cancelSaveConfirmation(): void {
    this.#business().cancelSaveConfirmation();
  }

  /** Reference browse, choice and creator all use the original authorized
   * business policy. A control-input remains forbidden as a direct GUID path. */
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
    id: string | null,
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

  /** The native EJS Field's semantic event targets the *registered* physical
   * component, never a raw CTX path or an alternate Field owner. The already
   * mounted Entry content alone applies the validated effect. This bridge does
   * not authorize reference candidates: the server-verification path is a
   * separate, still-closed G2D2B contract. */
  dispatchFieldInteraction(
    field: string,
    event: UiEmbeddedInteractionEvent,
    layoutId?: string,
    tabIndex?: number,
  ): UiEmbeddedDispatchResult {
    const level = this.level; // Reject retired and structural-only owners.
    const empty: UiEmbeddedDispatchResult = {
      handled: false,
      consumed: false,
      preventDefault: false,
      effects: [],
    };
    if (level.state.entry.recoveryFailed || level.state.entry.switching) return empty;
    let draft = level.data.collectionItemDraft;
    let relationship: string | undefined;
    let itemField = false;
    let entityKey = this.entityKey;
    const path = this.embedded.findComponentPath((registered) => {
      const entry = registered as EntryDefinition;
      if (entry.field !== field || (tabIndex !== undefined && entry.tabIndex !== tabIndex))
        return false;
      const scoped = entry.ownedRelationshipKey;
      const candidateDraft = scoped
        ? level.data.ownedRecords?.[scoped]?.collectionItemDraft
        : level.data.collectionItemDraft;
      if (entry.collectionItem) {
        if (
          tabIndex === undefined ||
          !layoutId ||
          !entry.collectionLayoutId ||
          !candidateDraft ||
          entry.collectionReference !== candidateDraft.collectionKey ||
          entry.entityKey !== candidateDraft.entityKey ||
          layoutId !== collectionItemFieldLayoutId(entry.collectionLayoutId, field)
        )
          return false;
      } else if (
        (!scoped && entry.entityKey !== this.entityKey) ||
        (scoped && (tabIndex === undefined || !layoutId)) ||
        (layoutId && !entry.selector.includes(`data-entry-layout-id="${layoutId}"`))
      )
        return false;
      const definition = this.root.entityMetadata(entry.entityKey)?.fieldDefinition[field];
      if (!definition || definition.sensitive || registered.kind !== `field-${definition.type}`)
        return false;
      itemField = entry.collectionItem === true;
      relationship = scoped;
      draft = candidateDraft;
      entityKey = entry.entityKey;
      return true;
    });
    if (!path) return empty;
    const definition = this.root.entityMetadata(entityKey)?.fieldDefinition[field];
    if (!definition) return empty;
    // A text/selector event must never mint an authorized reference GUID.
    // The real Entry Popup remains disabled until that API contract is wired.
    if (definition.type === 'reference' && event.type === 'control-input')
      throw new Error('Native Entry reference selection requires authorized verification.');
    const result = this.embedded.dispatchEvent(path, { ...event, field });
    const first = result.effects[0];
    if (!first) return result;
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
      throw new Error(`Conflicting native Entry Field effects: ${field}`);
    if (itemField) {
      const registered = this.embedded.definitionAt(path) as EntryDefinition | undefined;
      const active =
        registered?.collectionLayoutId && draft
          ? this.activeCollectionEditor(
              registered.collectionLayoutId,
              draft.collectionKey,
              relationship,
            )
          : null;
      if (
        active &&
        active.tabIndex === tabIndex &&
        !active.readOnly &&
        active.item.component.readOnly !== true &&
        draft?.fields[field]?.editable
      )
        this.#business().setCollectionItemField(field, first.value, relationship);
    } else if (relationship) {
      // The exact registered Field occurrence must belong to the still-active
      // availability component; a stale/inactive/readonly tab cannot edit it.
      const registered = this.embedded.definitionAt(path) as EntryDefinition | undefined;
      const ownerLayoutId = registered?.ownedLayoutId;
      const active = ownerLayoutId && this.activeComponent(ownerLayoutId, 'availability');
      const scope = active && resolveAvailabilityLayout(active.item, this.entityKey, this.root);
      if (
        active &&
        !active.readOnly &&
        active.tabIndex === tabIndex &&
        scope &&
        scope.relationship === relationship &&
        scope.layout.some(
          (item) => item.kind === 'field' && item.field === field && item.layoutId === layoutId,
        )
      )
        this.#business().setOwnedRecordField(relationship, field, first.value);
    } else if (level.state.fields[field]?.editable)
      void this.#business().setField(field, first.value);
    return result;
  }

  /** Field Tools policy comes from existing mounted typed Field components;
   * the Entry business owner is still the only CTX2 data mutation authority. */
  async performFieldTool(field: string, action: string): Promise<string | null> {
    const level = this.level;
    const definition = this.root.entityMetadata(this.entityKey)?.fieldDefinition[field];
    if (
      !definition ||
      definition.sensitive ||
      level.state.entry.recoveryFailed ||
      level.state.entry.switching
    )
      return null;
    const effects = this.embedded.dispatchAction(
      { type: 'action', action },
      (registered) =>
        registered.kind === `field-${definition.type}` &&
        (registered as EntryDefinition).field === field &&
        !(registered as EntryDefinition).collectionItem &&
        !(registered as EntryDefinition).ownedRelationshipKey,
    );
    if (!effects.length) return null;
    const first = effects[0]!;
    if (effects.some((effect) => JSON.stringify(effect) !== JSON.stringify(first)))
      throw new Error(`Inconsistent native Entry Field Tools policy: ${field}`);
    if (!('field' in first) || first.field !== field) return null;
    if (first.type === 'field-copy' && 'text' in first && typeof first.text === 'string')
      return first.text;
    if (!level.state.fields[field]?.editable) return null;
    if (first.type === 'field-revert') await this.#business().revertField(field);
    else if (first.type === 'field-set' && 'value' in first)
      await this.#business().setField(field, first.value);
    return null;
  }
  get surface(): Ctx2UiSurfaceRuntime {
    return this.records.surface;
  }
  get runtimeCatalogue(): import('../../runtime/ctx2-ui-root.js').UiRuntimeCatalogue {
    return this.root;
  }
  get isActive(): boolean {
    return this.records.isActive && !this.embedded.isDisposed;
  }
  dispose(): void {
    this.records.dispose();
  }
}
