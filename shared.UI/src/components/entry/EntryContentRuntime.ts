import {
  flushEntryEditors,
  readEntryRenderer,
  restoreEntryRenderer,
  type UiEntryRenderer,
} from '../../browser/entry-renderer-recovery.js';
import { uiBrowserUuid } from '../../browser/browser-uuid.js';
import { entryPolicyReferenceMatches } from '../../policies/platform-entry-policy.js';
import type {
  UiEntryContextCapabilities,
  UiEntryContextChange,
  UiEntryPolicyEvaluator,
} from './EntryContextCapabilities.js';
/** Shared Entry record/edit/calculation business implementation.
 * The native Page supplies its own CTX2 authority and physical owner; only
 * legacy Page compatibility supplies the optional historical evaluation context.
 * No business methods have been changed by this extraction.
 */
import {
  appendContextPathMember,
  equivalentCalculatedValue,
  reactiveDependencyMatchesChange,
  allSysBOMetadata,
  allSysBOUIMetadata,
  resolveSysBOUIView,
  orgComponentForTab,
  type OrgSnapshot,
  type OrgRecordIdentity,
  relationshipForField,
  RECORD_SAVING_REVISION,
  RECORD_SAVING_REPLAY_CHANGED,
  RECORD_SAVING_NOTICE,
  isRecordSavingField,
  isPermissionReportRows,
  resolveRelatedCollectionWriteBinding,
  resolveOwnedRecordBinding,
  type SysBOUIRelatedCollectionMetadata,
  isOwnerCollectionWriteBinding,
  type RelatedCollectionWriteBinding,
  assertRecordSavingOperations,
  RECORD_SAVING_CHILD_OPERATIONS,
  type RecordSavingOperations,
  prepareRecordSavingPayload,
  type RecordSavingPayload,
  type SysBOMetadata,
  type SysBOEntity,
  type ExpressionCapabilityDelegate,
} from '@manatos/shared/modern';
import type {
  UiRecordCommit,
  UiSurfaceContentContext,
} from '../../runtime/surface/content-contract.js';
import {
  UI_ENTRY_SAVE_REFRESH_REQUIRED,
  UiSurfaceResourceFailure,
  type UiSurfaceResourcePort,
  type UiRelatedRecords,
  type UiEntryActionIntent,
  type UiEntryDeleteImpact,
} from '../../runtime/surface/resource-port.js';
import {
  uiEntityRecoveryInvocation,
  type UiEntityInvocation,
} from '../../runtime/surface/invocation.js';
import {
  assertUiRecoveryInvocation,
  assertUiRecoveryValue,
} from '../../runtime/surface/recovery.js';
import type {
  UiRecoveryRecord,
  UiRecoveryValue,
  UiSurfaceRecoveryCapture,
} from '../../runtime/surface/recovery.js';
import type { UiEntryActionConfirmation } from './EntryActionConfirmation.js';
import type { UiEntryPresentationExpressionContext } from './EntryMetadata.js';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';
import {
  uiEntryTabs,
  uiEntryFooterActions,
  uiEntryFooterCommandsReady,
  uiEntryProjectRecord,
  uiEntryCaption,
  uiEntryTabLayoutName,
  uiEntryCalculationDependencies,
  uiEntryPrepareCalculationGraph,
  uiEntryExternalDependencies,
  uiEntryFieldPresentation,
  uiEntryReadOnlyRepresentation,
  type UiEntryCalculationGraph,
  type UiEntryLayoutItem,
} from './EntryMetadata.js';
import {
  uiEntryRelatedCollection,
  uiEntryRelatedViews,
  uiNextRelatedPage,
  UI_RELATED_PAGE_SIZES,
} from './EntrySections.js';
import { uiEntryUIViewOptions } from './EntryViews.js';
import {
  deriveEntryFieldState,
  seedEntryInvocationDraft,
  entryFieldOptionAllowed,
  entryAvailableOptions,
  reconcileEntryReadOnlyValues,
  planEntryFieldEdit,
  type UiEntryFieldHistory,
  type UiEntryFieldsState,
} from './EntryEditState.js';
import { UiEntryExternalInvalidations } from './EntryExternalInvalidations.js';
import {
  PicturePendingResources,
  savingPictureValue,
  type PreparedPicture,
} from '../picture/PictureEditor.js';
import { normalizeUiFieldEditValue } from '../fields/field-types.js';
import {
  collectionChildIdentityState,
  collectionItemBinding,
  collectionItemDraftModified,
  collectionItemMembers,
  createCollectionItemDraft,
  editCollectionItemField,
  prepareCollectionItemAcceptance,
  prepareCollectionItemRemoval,
  type CollectionChildIdentityState,
  type UiCollectionItemDraft,
} from './CollectionItemEditor.js';

import {
  decodeOwnedRecordResources,
  ownedRecordsModified,
  ownedRecordModified,
  ownedRecordDraftFields,
  ownedRecordSavingIntent,
  ownedRecordFieldState,
  ownedRecordCollections,
  editOwnedRecordField,
  initializeOwnedRecord,
  resetOwnedRecord,
  type UiOwnedRecordResource,
  unavailableOwnedRecords,
  type UiOwnedRecordResources,
} from './OwnedRecordEditor.js';

/** Recovery carries only authorized input deltas, exact membership evidence
 * and local editor identity. Fresh Rich GET supplies the actual read projection. */
interface OwnedRecoveryCollection extends CollectionChildIdentityState {
  readonly key: string;
  readonly baseline: readonly Readonly<Record<string, unknown>>[];
  readonly pendingRows?: readonly Readonly<Record<string, unknown>>[];
}
type RecoveryItem = Pick<
  UiCollectionItemDraft,
  'collectionKey' | 'entityKey' | 'itemKey' | 'original' | 'current' | 'issue'
>;
interface OwnedRecoveryResource {
  readonly key: string;
  readonly entityKey: string;
  readonly originalId: string | null;
  readonly present: boolean;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly collections: readonly OwnedRecoveryCollection[];
  readonly draft?: RecoveryItem;
}

interface EntryContentHost extends UiSurfaceContentContext<UiEntryLevel> {
  /** Native storage owns typed item Fields, never business admission. */
  setCollectionItemDraft?(
    draft: UiCollectionItemDraft | null,
    metadata?: SysBOMetadata<SysBOEntity>,
    ownedRelationshipKey?: string,
  ): void;
}

/** Preserve the public Entry field-history type at its original import location. */
export type { UiEntryFieldHistory } from './EntryEditState.js';

/** Synchronous presentation handoff, before this Save invalidates other owners. */
export type UiEntrySaveHandoff = (record: Readonly<Record<string, unknown>> | null) => void;

/** Read-only snapshots owned by the persisted Entry, not by native Org renderers. */
export interface UiOrgResource {
  readonly generation: number;
  readonly viewKey: string;
  readonly recordId: string;
  readonly configuration: string;
  readonly status: 'loading' | 'ready' | 'error';
  readonly snapshot: OrgSnapshot | null;
}

export interface UiEntryLevel {
  readonly control: {
    readonly host: 'page' | 'popup';
    readonly kind: 'entry';
    readonly entityName: string;
    readonly instanceId: string;
    readonly invocation: UiEntityInvocation;
  };
  readonly state: {
    readonly embeddedErrors: Record<string, string>;
    readonly fields: UiEntryFieldsState;
    readonly entry: {
      readonly activeTab: string;
      readonly uiViewKey: string;
      readonly mode: 'edit' | 'view' | 'create';
      readonly caption: string;
      readonly permissions: Readonly<Record<string, boolean>>;
      readonly loading: boolean;
      readonly saving: boolean;
      readonly switching: boolean;
      /** Derived from calculations still relevant to the current Entry draft. */
      readonly calcsPending: boolean;
      /** The previous physical view could not be recovered; only reopening is safe. */
      readonly recoveryFailed?: boolean;
      /** A changed grant requires a fresh authorized projection before presentation. */
      readonly authorizationRefreshPending?: boolean;
      /** A blocked draft may require an explicit acknowledgement or receipt recovery. */
      readonly saveRecoveryAction?: 'recover' | 'confirm' | 'reload' | 'refresh' | 'retry' | null;
      readonly saveNotice?: string | null;
      /** Public summary only; operation keys and inputs remain private. */
      readonly pendingProtectedOperationCount?: number;
      /** Non-sensitive revision of private staged operation intent. */
      readonly protectedOperationRevision?: number;
      readonly dirty: boolean;
      readonly valid: boolean;
      readonly blocked: boolean;
      readonly saveReady: boolean;
      readonly error: string | null;
    };
  };
  readonly layout: Record<string, unknown>;
  readonly data: {
    readonly original: Readonly<Record<string, unknown>> | null;
    readonly current: Readonly<Record<string, unknown>> | null;
    readonly references: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>;
    readonly referenceCatalogueStatus?: Readonly<
      Record<string, 'unavailable' | 'unauthorized' | 'partial'>
    >;
    readonly imageVariants: Readonly<Record<string, unknown>>;
    /** Private singular records, addressed by admitted relationship key. */
    readonly ownedRecords?: UiOwnedRecordResources;
    readonly relatedCollections?: Readonly<
      Record<
        string,
        Readonly<{
          rows: readonly Readonly<Record<string, unknown>>[];
          references: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>;
          /** Complete intended membership, separate from the loaded projection. */
          pendingRows?: readonly Readonly<Record<string, unknown>>[];
          /** Direct-child identities, in pending row order; not submitted with record values. */
          pendingRowKeys?: readonly string[];
          /** Next owner-local identity sequence; never a persisted record ID. */
          nextItemSequence?: number;
          /** Original membership retained solely as evidence of a blocked draft.
           * The rows and references above always represent the latest authorized read. */
          draftBaselineRows?: readonly Readonly<Record<string, unknown>>[];
          loading: boolean;
          error: string | null;
          errorCode?: 'COLLECTION_UNAVAILABLE' | 'COLLECTION_TOO_LARGE';
          retryable?: boolean;
          total?: number | null;
          complete?: boolean;
          writeAllowed?: boolean;
          viewKey?: string;
          page?: number;
          pageSize?: number;
          sortField?: string;
          sortDirection?: 'asc' | 'desc';
        }>
      >
    >;
    readonly organizations?: Readonly<Record<string, UiOrgResource>>;
    readonly collectionItemDraft?: UiCollectionItemDraft;
    readonly history: Readonly<Record<string, UiEntryFieldHistory>>;
  };
}

/** Mandatory failures are identified by ownership, never by message truthiness. */
function calculationFailureMessage(error: unknown): string {
  return error instanceof Error && error.message.trim()
    ? error.message
    : 'Unable to recalculate Entry fields.';
}

/** A view transition spans CTX, the embedded semantic layout and the client renderer. */
interface EntryUIViewTransition {
  readonly generation: number;
  readonly requestVersion: number;
  readonly target: string;
  readonly previousState: UiEntryLevel['state'];
  readonly previousData: UiEntryLevel['data'];
  readonly previousDefinitions: Map<string, string>;
  readonly nextDefinitions: Map<string, string>;
  readonly previousView: string;
  readonly previousTab: string;
  readonly currentRecord: Readonly<Record<string, unknown>>;
  readonly nextTabs: ReturnType<typeof uiEntryTabs>;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
  phase: 'activating' | 'recovering';
  published: boolean;
  rendererReady: boolean;
  renderError: Error | null;
  initialError: Error | null;
  timer: ReturnType<typeof setTimeout>;
}

/** Stage 3C must register the superseding calculation generations synchronously
 * before acknowledging this batch. Async calculation execution happens later.
 */
export interface UiEntryExternalCalculationBatch {
  readonly targets: readonly string[];
  readonly revision: number;
  /** Original changed variable's FULL CTX path, immutable through B/C results. */
  readonly originPath: string;
  /** Source inputs classified by the one CTX change-event observer. */
  readonly changedFields: readonly string[];
  readonly acknowledge: () => void;
}

export type UiEntryExternalCalculationDispatcher = (batch: UiEntryExternalCalculationBatch) => void;

/** Host-agnostic read-only Entry content; no #level creation or ownership. */
export class UiEntryContentRuntime {
  /** Private resources belong to the semantic Entry, not the renderer or CTX. */
  readonly pictureResources = new PicturePendingResources();
  /** Operation inputs may include credentials. Never publish them to CTX2. */
  private readonly protectedOperations = new Map<
    string,
    { input: Readonly<Record<string, unknown>>; ready: boolean }
  >();
  private readonly childProtectedOperations = new Map<
    string,
    ReadonlyMap<number, RecordSavingOperations>
  >();
  private protectedOperationRevision = 0;
  private requestVersion = 0;
  /** Supersession is per calculated target, not per unrelated Entry edit. */
  private calculationId = 0;
  private readonly targetCalculations = new Map<string, number>();
  /** A failed mandatory calculation continues blocking Save across unrelated edits. */
  private readonly failedCalculations = new Map<string, string>();
  /** Related data requests are scoped to a specific activated Entry view. */
  private relatedGeneration = 0;
  private relatedDefinitions = new Map<string, string>();
  private readonly relatedRefreshTokens = new Map<string, number>();
  private readonly lastViewTabs = new Map<string, string>();
  /** Prevent a subscriber from initiating a second switch during CTX publication. */
  private activatingUIView = false;
  private viewTransition: EntryUIViewTransition | null = null;
  private viewGeneration = 0;
  private disposed = false;
  private cancelRecoveryWait: (() => void) | null = null;
  private renderer: UiEntryRenderer | null | undefined;

  /** Once a presentation has attached, a detached host cannot fall back to a
   * headless content snapshot during remount, retirement or authorization. */
  bindRecoveryRenderer(renderer: UiEntryRenderer): () => void {
    if (this.disposed || this.renderer)
      throw new Error('Entry recovery renderer already bound or retired');
    this.renderer = renderer;
    return () => {
      if (this.renderer === renderer) this.renderer = null;
    };
  }
  async openRecoveryPicture(
    field: string,
    files: readonly File[],
    collection: boolean,
  ): Promise<void> {
    if (this.disposed || !this.renderer?.ready() || !this.renderer.openRecoveryPicture)
      throw new Error('Picture recovery renderer unavailable');
    await this.renderer.openRecoveryPicture(field, files, collection);
  }
  private readonly expressionDelegate?: ExpressionCapabilityDelegate;
  /** Existing browser Entry capability boundary, shared with its opt-in CTX2
   * calculated Fields. No second resource client or resolver authority. */
  get calculatedFieldCapabilityDelegate(): ExpressionCapabilityDelegate | undefined {
    return this.expressionDelegate;
  }
  /** One root subscription for this Entry, not one subscription per expression. */
  private unsubscribeExternal: (() => void) | null = null;
  private externalViewKey = '';
  private externalRefreshPending = false;
  /** Prepared graph invalidations, activated once the initial Entry baseline is stable. */
  private readonly externalCalculationInvalidations: UiEntryExternalInvalidations | null;
  private externalCalculationDispatcher: UiEntryExternalCalculationDispatcher | null = null;
  private externalNotificationDepth = 0;
  private dispatchingExternalCalculations = false;
  /** Effective, last-observed Entry presentation; never a second record authority. */
  private externalPresentationSignature: string | null = null;
  private externalDependencies: ReturnType<typeof uiEntryExternalDependencies> | null = null;
  /** One prepared graph for both local selection and opt-in external scheduling. */
  private readonly preparedCalculationGraph: UiEntryCalculationGraph | null;
  /**
   * BO Field Type belongs to the actual original/current CTX value paths.
   * The raw Field values and CTX event flow remain completely unchanged.
   */
  private readonly declaredFieldTypePaths: string[] = [];
  private readonly ownedLevel: UiEntryLevel;
  /** Opening intent, not an authorization grant. Explicit view stays read-only;
   * an edit request is admitted only after the record's API capabilities load. */
  private openingMode: UiEntryLevel['state']['entry']['mode'];
  private recordRevision: string | null = null;
  // One deferred read per mounted Entry. A child result, an immutable Save,
  // or an active view/calculation transition always owns the draft first.
  private recordInvalidationPending = false;
  private recordInvalidationScheduled = false;
  private recordInvalidationRunning = false;
  /** A changed session grant invalidates presentation until a new authorized read. */
  private get authorizationRefreshPending(): boolean {
    return this.level.state.entry.authorizationRefreshPending === true;
  }
  private catalogueRevision = 0;
  private organizationGeneration = 0;
  get referenceCatalogueRevision(): number {
    return this.catalogueRevision;
  }
  /** Only the original authenticated Entry may refresh a known committed Save. */
  private committedRefreshOwner:
    | (Pick<UiSurfaceContentContext<UiEntryLevel>, 'savingUserId' | 'savingPlatformId'> & {
        replayChanged: boolean;
        notice?: string;
        command?: true;
      })
    | null = null;
  // Retain the immutable submission ONLY in the owning Entry's private memory.
  // Its protected inputs and binary uploads must never become CTX or browser storage.
  private pendingSave: {
    payload: RecordSavingPayload;
    userId: string | null | undefined;
    platformId: string | null | undefined;
    version: number;
    current: UiEntryLevel['data']['current'];
    action: 'recover' | 'confirm';
    /** Authorization invalidation retired private draft data, not the Save receipt. */
    ownedDraftRetired?: boolean;
  } | null = null;
  constructor(
    private readonly host: EntryContentHost,
    private readonly entityKey: string,
    private recordId: string,
    private readonly resourcePort?: UiSurfaceResourcePort,
    private readonly evaluationContext?: UiEntryContextCapabilities,
    private readonly nativePolicy?: UiEntryPolicyEvaluator & UiEntryPresentationExpressionContext,
    private readonly runtime?: UiRuntimeCatalogue,
    private readonly readOnlyRecord?: () => Readonly<Record<string, unknown>>,
    private initialSaveNotice: string | null = null,
  ) {
    this.ownedLevel = host.level;
    this.openingMode = this.ownedLevel.state.entry.mode;
    if (readOnlyRecord && this.openingMode !== 'view')
      throw new Error('Cached Entry records are read-only');

    if (evaluationContext) {
      // BO metadata, not typeof(value), defines every Field's CTX Type.
      // Enum fields declare enum.Name WITHOUT checking $enums here.
      // Registered paths remain stable when original/current records are replaced.
      const fields = (
        runtime
          ? runtime.entityMetadata(entityKey)
          : allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata]
      )?.fieldDefinition;
      for (const [field, definition] of Object.entries(fields ?? {})) {
        const type =
          definition.type === 'enum' && definition.enum
            ? `enum.${definition.enum}`
            : definition.type;
        for (const record of ['original', 'current'] as const) {
          const path = appendContextPathMember(`${host.levelPath}.data.${record}`, field);
          evaluationContext.registerDeclaredType(path, type);
          this.declaredFieldTypePaths.push(path);
        }
      }
    }
    this.preparedCalculationGraph = evaluationContext
      ? uiEntryPrepareCalculationGraph(entityKey, evaluationContext, host.levelPath, runtime)
      : null;
    // SETTLED MANATOS DECISION: the EXISTING CTX event observer handles ALL
    // calculated Field inputs, including local Entry edits; setField does not
    // select calculations. A->B->C->A retains original full CTX path A.
    this.externalCalculationInvalidations =
      evaluationContext &&
      this.preparedCalculationGraph &&
      this.preparedCalculationGraph.calculations.size > 0
        ? new UiEntryExternalInvalidations(
            this.preparedCalculationGraph,
            evaluationContext,
            host.levelPath,
          )
        : null;

    if (resourcePort) {
      this.expressionDelegate = {
        capabilities: ['entityResolver'],
        evaluateFunction: async (call) => {
          const response = await resourcePort.request<{ value: unknown }>({
            kind: 'sysbo.expression-function',
            functionName: call.functionName,
            args: call.args,
          });
          return response.value;
        },
      };
      void (recordId === 'new' ? this.loadDraft() : this.load());
    }
    if (evaluationContext) {
      this.externalPresentationSignature = this.currentPresentationSignature();
      this.unsubscribeExternal = evaluationContext.subscribe(
        (mutation) => this.onExternalContextChanged(mutation),
        { label: `${this.host.level.control.instanceId}:entry-external`, async: false },
      );
    }
  }

  private ensureExternalDependencies(viewKey: string): void {
    if (!this.evaluationContext) return;
    if (this.externalViewKey === viewKey && this.externalDependencies) return;
    this.externalDependencies = uiEntryExternalDependencies(
      this.entityKey,
      viewKey,
      this.evaluationContext,
      this.runtime,
    );
    this.externalViewKey = viewKey;
  }

  /** Compare effective presentation, not CTX object identities or notification counts.
   * Field policy, tab/action layout and external decorations must all participate.
   */
  private currentPresentationSignature(): string | null {
    const { state, data } = this.level;
    if (!data.original || !data.current || state.entry.loading || state.entry.recoveryFailed)
      return null;
    this.ensureExternalDependencies(state.entry.uiViewKey);
    const fields = deriveEntryFieldState(
      this.entityKey,
      data.original,
      data.current,
      state.entry.mode,
      state.entry.permissions,
      entryAvailableOptions(this.entityKey, 'EN', this.runtime),
      this.evaluationContext ?? this.nativePolicy,
      state.entry.uiViewKey,
      this.runtime,
      data.references,
      this.level.control.invocation.rules,
    ).fields;
    const tabs = uiEntryTabs(this.entityKey, 'EN', {
      runtime: this.runtime,
      mode: state.entry.mode,
      permissions: state.entry.permissions,
      record: data.current,
      viewKey: state.entry.uiViewKey,
      expressionContext: this.evaluationContext ?? this.nativePolicy,
    });
    const current = data.current;
    // Compare exactly what read-only Field renderers display. Evaluating raw
    // expression results under the active Entry mode can both miss a view-mode
    // decoration change and publish when the displayed decoration is unchanged.
    const decorations: { id: string; kind: string; tone?: string; icon?: string }[] = [];
    const ui = this.runtime
      ? this.runtime.entityUIMetadata(this.entityKey)
      : allSysBOUIMetadata[this.entityKey as keyof typeof allSysBOUIMetadata];
    const overrides = ui
      ? resolveSysBOUIView(ui, state.entry.uiViewKey).metadata.record.fieldOverrides
      : undefined;
    const visit = (items: readonly UiEntryLayoutItem[]): void => {
      for (const item of items) {
        if ('content' in item) {
          visit(item.content);
          continue;
        }
        if (item.kind !== 'field' || !item.representation || item.representation === 'default')
          continue;
        if (fields[item.field]?.visible !== true) continue;
        const presentation = overrides?.[item.field]?.presentation;
        if (
          ![presentation?.tone, presentation?.icon].some(
            (value) => value && typeof value === 'object' && 'expression' in value,
          )
        )
          continue;
        const field = uiEntryFieldPresentation(
          this.entityKey,
          item.field,
          current[item.field],
          'EN',
          item.label,
          typeof current['id'] === 'string' ? current['id'] : undefined,
          data.references,
          fields[item.field],
          undefined,
          data.referenceCatalogueStatus,
          undefined,
          this.runtime,
        );
        if (!field) continue;
        const rendered = uiEntryReadOnlyRepresentation(
          field,
          item.representation,
          current,
          item.relatedFields,
          state.entry.uiViewKey,
          undefined,
          presentation,
          this.evaluationContext,
          this.runtime,
        );
        decorations.push({
          id: item.layoutId,
          kind: rendered.kind,
          tone: rendered.tone,
          icon: rendered.icon,
        });
      }
    };
    for (const tab of tabs) visit(tab.layout);
    return JSON.stringify([fields, tabs, decorations]);
  }

  /** A reactive refresh publishes only effective changes. A newly locked Field
   * follows the same readOnlyValue transition as an ordinary local edit.
   */
  private publishExternalPresentationIfChanged(): void {
    const next = this.currentPresentationSignature();
    if (next === null || next === this.externalPresentationSignature) return;
    const { state, data } = this.level;
    const original = data.original;
    const current = data.current;
    if (!original || !current) return;
    const changed = reconcileEntryReadOnlyValues(
      this.entityKey,
      original,
      state.fields,
      current,
      state.entry.mode,
      state.entry.permissions,
      this.evaluationContext ?? this.nativePolicy,
      state.entry.uiViewKey,
      this.runtime,
      this.level.control.invocation.rules,
    );
    if (changed === current) {
      this.publishEdited(original, current);
      return;
    }
    // A policy-imposed value is published as CTX input, exactly like a user
    // edit. The CTX change subscriber alone selects any dependent calculations.
    this.publishEdited(original, changed, undefined, true, true);
  }

  /** CTX is the sole publication/event mechanism; no separate "owned"
   * notification classifier or parallel calculation trigger is permitted.
   * SETTLED DECISION: CTX always emits the changed variable's canonical path;
   * its subscriber handles dependent calculations with immutable A origin.
   */
  private publishOwned(state: UiEntryLevel['state'], data: UiEntryLevel['data']): void {
    this.host.publish(
      {
        ...state,
        entry: {
          ...state.entry,
          pendingProtectedOperationCount: this.pendingProtectedOperationCount(),
          protectedOperationRevision: this.protectedOperationRevision,
        },
      },
      data,
    );
  }

  private setOwned(path: string, value: unknown): void {
    this.host.set(path, value);
  }

  private externalCalculationSaveBlocked(): boolean {
    // Even a no-resource mounted Entry can have pending CTX-triggered local work.
    return this.externalCalculationInvalidations?.pending === true;
  }

  /** A ledger failure must be reflected in visible Save state even when the
   * calculation-pending Boolean has not changed. This publishes status only.
   */
  private publishExternalCalculationFailure(): void {
    if (this.disposed) return;
    const failure = this.externalCalculationInvalidations?.snapshot().failure;
    if (failure == null) return;
    const entry = this.level.state.entry;
    const error = `External calculation invalidation failed: ${failure}`;
    if (
      entry.blocked &&
      !entry.saveReady &&
      entry.error === error &&
      entry.calcsPending === this.targetCalculations.size > 0
    )
      return;
    this.setOwned('state.entry', {
      ...entry,
      calcsPending: this.targetCalculations.size > 0,
      blocked: true,
      saveReady: false,
      error,
    });
  }

  /** Stage 3C.2: register the existing scheduler's targets before acknowledging
   * an external invalidation. This is deliberately not connected in the
   * constructor: 3C.3–3C.5 must close freshness and Save before activation.
   */
  private executeExternalCalculationBatch(batch: UiEntryExternalCalculationBatch): void {
    const snapshot = this.level.data.current;
    if (!snapshot) throw new Error('External calculations require an active Entry draft.');
    // calculateFields registers superseding per-target generations synchronously.
    // The selected graph targets are already exact; fabricate no local edits.
    // SETTLED USER RULE: A triggered this batch. Evaluate B/C, but NEVER A
    // again when its full CTX path is reached; do not reroot at a derived Field.
    // Source inputs are supplied by the CTX event, never reconstructed by
    // setField. The origin remains immutable across await and output publication.
    void this.calculateFields(
      snapshot,
      batch.changedFields,
      batch.changedFields,
      batch.targets,
      batch.originPath,
    );
    // Save must see pending work before the ledger acknowledges this revision.
    this.publishCalculationStatus();
    batch.acknowledge();
  }

  /** The loader activates the existing scheduler only after a stable initial
   * calculation baseline; explicit callbacks remain available to isolated tests.
   */
  registerExternalCalculationDispatcher(dispatcher?: UiEntryExternalCalculationDispatcher): void {
    if (
      this.disposed ||
      !this.externalCalculationInvalidations ||
      this.externalCalculationDispatcher
    )
      throw new Error('External calculation dispatcher cannot be registered.');
    this.externalCalculationDispatcher =
      dispatcher ?? ((batch) => this.executeExternalCalculationBatch(batch));
    this.flushExternalCalculationInvalidations();
  }

  /** Deliver registered work without recursive dispatch. The one originating
   * CTX variable pathname survives acknowledgement, callbacks, and awaits.
   * This is the explicitly chosen A->B->C->A skip-A mechanism; NO numerical
   * batch cutoff or alternate cycle scheduler is permitted.
   */
  private flushExternalCalculationInvalidations(): void {
    const ledger = this.externalCalculationInvalidations;
    if (!ledger || this.disposed || this.dispatchingExternalCalculations) return;
    // Standalone mounted Entry tests still use the same CTX event executor for
    // local changes; external-only work remains dormant until activation.
    const dispatcher =
      this.externalCalculationDispatcher ??
      ((batch: UiEntryExternalCalculationBatch) => this.executeExternalCalculationBatch(batch));
    this.dispatchingExternalCalculations = true;
    try {
      while (true) {
        if (
          this.externalNotificationDepth ||
          this.activatingUIView ||
          this.viewTransition ||
          this.externalRefreshPending
        )
          return;
        const entry = this.level.state.entry;
        if (entry.loading || entry.saving || entry.recoveryFailed || !this.level.data.current)
          return;
        const pending = ledger.snapshot();
        if (pending.failure != null || !pending.targets.length) return;
        // A single batch carries exactly one immutable FULL CTX origin. If
        // simultaneous independent changes have different origins, dispatch
        // them separately instead of silently picking a synthetic new root.
        const originPath = pending.work[0]!.originPath;
        // SETTLED USER DECISION: one immutable originating canonical CTX path
        // per cascade. A multi-source atomic mutation must NOT silently let B
        // overwrite A when both select the same target.
        const work = pending.work.filter((item) => item.originPath === originPath);
        const targets = [...new Set(work.map((item) => item.target))];
        let acknowledging = true;
        let acknowledged = false;
        try {
          const batch: UiEntryExternalCalculationBatch = {
            targets,
            revision: pending.revision,
            originPath,
            changedFields: [...new Set(work.flatMap((item) => item.inputFields))],
            acknowledge: () => {
              if (!acknowledging)
                throw new Error('External calculation acknowledgement must be synchronous.');
              if (acknowledged) return;
              ledger.acknowledge(pending.revision, targets, originPath);
              acknowledged = true;
            },
          };
          // Derived synchronous mutations made by a test/custom dispatcher
          // still inherit the FIRST changed variable's pathname.
          if (this.evaluationContext)
            this.evaluationContext.withOriginPath(originPath, () => dispatcher(batch));
          else dispatcher(batch);
        } catch (error) {
          ledger.fail(error, pending.revision);
          this.publishExternalCalculationFailure();
          return;
        } finally {
          acknowledging = false;
        }
        if (!acknowledged) {
          ledger.fail(new Error('External calculations were not registered.'), pending.revision);
          this.publishExternalCalculationFailure();
          return;
        }
      }
    } finally {
      this.dispatchingExternalCalculations = false;
    }
  }

  private onExternalContextChanged(mutation: UiEntryContextChange): void {
    if (this.disposed) return;
    this.externalNotificationDepth++;
    try {
      const ledger = this.externalCalculationInvalidations;
      if (ledger) {
        try {
          // SETTLED MANATOS RULE — SINGLE CTX EVENT TRIGGER: the change event,
          // not setField/applyField, identifies ALL affected calculated Fields.
          // A's full canonical originPath travels unchanged through B, C and
          // their async publications; on returning to A we skip A entirely.
          // Parent data publications are narrowed to actually changed Fields.
          const isLocalRecordEvent = mutation.paths.some(
            (path) =>
              path === `${this.levelPath}.data` ||
              path === `${this.levelPath}.data.current` ||
              path.startsWith(`${this.levelPath}.data.current.`) ||
              path.startsWith(`${this.levelPath}.data.current[`),
          );
          const entry = this.level.state.entry;
          const active =
            !entry.loading &&
            !entry.recoveryFailed &&
            !!this.level.data.original &&
            !!this.level.data.current;
          const queue =
            active &&
            (isLocalRecordEvent ||
              this.externalCalculationDispatcher !== null ||
              this.targetCalculations.size > 0);
          const changes = ledger.observeDetailed(mutation, queue);
          // Revisions are updated by the actual CTX mutation only. Programmatic
          // writes and typed UI edits therefore have identical supersession.
          for (const field of changes.localFields) {
            this.fieldEditRevisions.set(field, this.referenceRevision(field) + 1);
          }
          this.invalidateTargets(changes.localFields);
          // A physical view transition temporarily owns rendering/status.
          // Keep its CTX invalidations queued; do not derive an intermediate
          // invalid view or overwrite the transition's original error.
          if (
            queue &&
            changes.localFields.length &&
            !this.activatingUIView &&
            !this.viewTransition
          ) {
            const original = this.level.data.original;
            const current = this.level.data.current;
            if (original && current) {
              // The CTX event handler — NEVER setField — owns all derived Field
              // policies, readOnlyValue transitions and pending Save readiness.
              // A calculated B/C publication retains A's origin; only an actual
              // initiating Field edit clears an earlier request error.
              const sourceEdit = changes.localFields.some((field) => {
                const path = this.fieldContextPath(field);
                return (
                  path === mutation.originPath ||
                  // A native multi-member CTX event has no single origin:
                  // each exact source pathname is independently authoritative.
                  (mutation.originPath === null && mutation.paths.includes(path))
                );
              });
              const reconciled = reconcileEntryReadOnlyValues(
                this.entityKey,
                original,
                this.level.state.fields,
                current,
                entry.mode,
                entry.permissions,
                this.evaluationContext ?? this.nativePolicy,
                entry.uiViewKey,
                this.runtime,
                this.level.control.invocation.rules,
              );
              // Hold Save only while actual CTX-selected work is still queued
              // or running. A terminal B/C output must restore readiness.
              this.publishEdited(
                original,
                reconciled,
                undefined,
                sourceEdit,
                this.externalCalculationSaveBlocked() || this.targetCalculations.size > 0,
              );
            }
          }
        } catch (error) {
          ledger.fail(error, mutation.revision);
          this.publishExternalCalculationFailure();
        }
      }
      // Stage 2 presentation independently ignores Entry-local mutations.
      const external = mutation.paths.filter(
        (path) =>
          path !== this.levelPath &&
          !path.startsWith(`${this.levelPath}.`) &&
          !path.startsWith(`${this.levelPath}[`),
      );
      if (!external.length) {
        if (!this.activatingUIView && !this.viewTransition && !this.externalRefreshPending)
          this.externalPresentationSignature = this.currentPresentationSignature();
        return;
      }
      if (this.activatingUIView || this.viewTransition) {
        this.externalRefreshPending = true;
        return;
      }
      const state = this.level.state.entry;
      if (state.recoveryFailed) return;
      this.ensureExternalDependencies(state.uiViewKey);
      if (state.loading) {
        // Do not lose relevant policy changes while loading an Entry baseline.
        if (
          this.externalDependencies?.presentation.some((dependency) =>
            external.some((path) => reactiveDependencyMatchesChange(dependency, path)),
          )
        )
          this.externalRefreshPending = true;
        return;
      }
      if (
        !this.externalDependencies?.presentation.some((dependency) =>
          external.some((path) => reactiveDependencyMatchesChange(dependency, path)),
        )
      )
        return;
      if (state.saving) {
        this.externalRefreshPending = true;
        return;
      }
      this.publishExternalPresentationIfChanged();
    } catch (error) {
      if (this.externalCalculationDispatcher) {
        this.externalCalculationInvalidations?.fail(error, mutation.revision);
        this.publishExternalCalculationFailure();
      }
      throw error;
    } finally {
      this.externalNotificationDepth--;
      if (this.externalNotificationDepth === 0) this.flushExternalCalculationInvalidations();
    }
  }

  /** A confirmed Create becomes a persisted Entry without changing its opening intent. */
  get isPersistedRecord(): boolean {
    return this.recordId !== 'new';
  }

  get level(): UiEntryLevel {
    return this.host.level;
  }
  get levelPath(): string {
    return this.host.levelPath;
  }
  get resourceUserId(): string | null | undefined {
    return this.host.savingUserId;
  }
  subscribe(listener: (level: UiEntryLevel) => void): () => void {
    return this.host.subscribe(listener, `${this.level.control.instanceId}:entry-view`);
  }
  /** Project only original evidence and changed Field values, plus owned
   * collection intent and private referenced resources. Never persist raw CTX. */
  private recoveryState(includeFocus = true, omitRenderer = false): UiRecoveryRecord {
    let partial = omitRenderer || !!this.level.state.entry.pendingProtectedOperationCount;
    let renderer: ReturnType<typeof readEntryRenderer> | undefined;
    try {
      if (this.renderer && !omitRenderer)
        renderer = readEntryRenderer(
          this.renderer,
          this.level,
          this.entityKey,
          this.runtime,
          includeFocus,
        );
      else if (this.renderer === null) partial = true;
    } catch {
      partial = true;
    }
    const {
      state: { entry },
      data,
    } = this.level;
    const { original, current, history, collectionItemDraft } = data;
    const metadata =
      this.runtime?.entityMetadata(this.entityKey) ??
      allSysBOMetadata[this.entityKey as keyof typeof allSysBOMetadata];
    if (!original || !current || !metadata) throw new Error('Entry recovery baseline unavailable');
    const fields = [];
    const resources: Record<string, PreparedPicture> = {};
    for (const field of [
      ...new Set([...Object.keys(original), ...Object.keys(current), ...Object.keys(history)]),
    ].sort()) {
      const before = original[field],
        after = current[field];
      const beforePresent = Object.hasOwn(original, field),
        afterPresent = Object.hasOwn(current, field);
      const journal = history[field];
      if (beforePresent === afterPresent && equivalentCalculatedValue(before, after) && !journal)
        continue;
      const definition = metadata.fieldDefinition[field];
      if (
        !definition ||
        definition.sensitive ||
        !afterPresent ||
        (!isRecordSavingField(definition) && !definition.calculation)
      ) {
        partial = true;
        continue;
      }
      const validJournal =
        !journal ||
        (['picture', 'reference'].includes(definition.type) &&
          this.validRecoveryJournal(journal, after));
      if (!validJournal) partial = true;
      const change = {
        field,
        beforePresent,
        before,
        after,
        journal: validJournal ? journal : undefined,
      };
      try {
        assertUiRecoveryValue(change);
        if (definition.type === 'picture' || definition.type === 'pictures') {
          const pictures = [after];
          for (const item of validJournal ? (journal?.changes ?? []) : [])
            pictures.push(item.before, item.after);
          Object.assign(resources, this.pictureResources.recoveryResources(pictures));
        }
        fields.push(change);
      } catch {
        partial = true;
      }
    }
    const collections = Object.entries(data.relatedCollections ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([key, collection]) => {
        try {
          const { pendingRows, draftBaselineRows, pendingRowKeys, nextItemSequence } = collection;
          if (draftBaselineRows !== undefined || this.childProtectedOperations.has(key))
            throw new Error('Entry recovery collection baseline blocked');
          const directChildren =
            (pendingRows !== undefined ||
              pendingRowKeys !== undefined ||
              nextItemSequence !== undefined) &&
            this.collectionWriteBinding(key)?.policy.kind === 'children';
          if (
            (directChildren && pendingRows !== undefined) ||
            pendingRowKeys !== undefined ||
            nextItemSequence !== undefined
          ) {
            if (!directChildren) throw new Error('Entry recovery collection identity unavailable');
            collectionChildIdentityState(pendingRows ?? null, 1, {
              pendingRowKeys,
              nextItemSequence,
            });
          }
          const changed = pendingRows !== undefined || collectionItemDraft?.collectionKey === key;
          const baseline = changed
            ? this.recoveryCollectionBaseline(key, collection.rows, pendingRows)
            : undefined;
          const projection = {
            key,
            viewKey: collection.viewKey,
            page: collection.page,
            pageSize: collection.pageSize,
            sortField: collection.sortField,
            sortDirection: collection.sortDirection,
            baseline,
            pendingRows,
            ...(pendingRowKeys === undefined ? {} : { pendingRowKeys }),
            ...(nextItemSequence === undefined ? {} : { nextItemSequence }),
          };
          assertUiRecoveryValue(projection);
          Object.assign(
            resources,
            this.pictureResources.recoveryResources(
              (pendingRows ?? []).flatMap((row) => Object.values(row)),
            ),
          );
          return [projection];
        } catch {
          partial = true;
          return [];
        }
      });
    let draft =
      collectionItemDraft &&
      collections.some((item) => item.key === collectionItemDraft.collectionKey)
        ? {
            collectionKey: collectionItemDraft.collectionKey,
            entityKey: collectionItemDraft.entityKey,
            itemKey: collectionItemDraft.itemKey,
            original: collectionItemDraft.original,
            current: collectionItemDraft.current,
            issue: collectionItemDraft.issue,
          }
        : undefined;
    if (draft) {
      try {
        const itemBinding = collectionItemBinding(this.collectionWriteBinding(draft.collectionKey));
        if (
          !itemBinding ||
          itemBinding.target.key !== draft.entityKey ||
          [...Object.keys(draft.original), ...Object.keys(draft.current)].some(
            (field) => !itemBinding.inputFields.includes(field),
          )
        )
          throw new Error('Sensitive collection item');
        assertUiRecoveryValue(draft);
        Object.assign(
          resources,
          this.pictureResources.recoveryResources([
            ...Object.values(draft.original),
            ...Object.values(draft.current),
          ]),
        );
      } catch {
        partial = true;
        draft = undefined;
      }
    }
    if (collectionItemDraft && !draft) partial = true;
    const ownedRecords = this.captureOwnedRecordRecovery();
    if (partial) {
      // Derived outputs are recalculated from retained input changes.
      for (let index = fields.length - 1; index >= 0; index--)
        if (metadata.fieldDefinition[fields[index]!.field]?.calculation) fields.splice(index, 1);
      // A renderer draft can depend on an omitted field or collection.
      renderer = undefined;
    }
    return {
      mode: entry.mode,
      view: entry.uiViewKey,
      tab: entry.activeTab,
      ...(partial ? { partial: true } : {}),
      ...(renderer ? { renderer } : {}),
      revision:
        fields.length ||
        renderer?.inputs.length ||
        collections.some((item) => item.pendingRows !== undefined) ||
        draft ||
        ownedRecords.length
          ? this.recordRevision
          : null,
      fields: fields as unknown as UiRecoveryValue,
      collections: collections as unknown as UiRecoveryValue,
      ...(ownedRecords.length ? { ownedRecords: ownedRecords as unknown as UiRecoveryValue } : {}),
      draft: draft as unknown as UiRecoveryValue,
      resources: resources as unknown as UiRecoveryRecord,
    };
  }

  /** Original membership evidence, restricted to identity and the admitted
   * target inputs. No raw related-record projections or cached references. */
  private recoveryCollectionBaseline(
    key: string,
    rows: readonly Readonly<Record<string, unknown>>[],
    pending: readonly Readonly<Record<string, unknown>>[] | undefined,
    relationshipKey?: string,
  ) {
    const scope = relationshipKey === undefined ? null : this.ownedBinding(relationshipKey);
    const binding =
      relationshipKey === undefined
        ? this.collectionWriteBinding(key)
        : scope
          ? this.ownedCollections(scope).get(key)?.binding
          : null;
    if (!binding) throw new Error('Entry recovery collection is unavailable');
    const target = binding.policy.kind === 'junction' ? binding.target : binding.source;
    if (!target) throw new Error('Entry recovery collection target is unavailable');
    const fields = new Set(['id']);
    for (const field of collectionItemBinding(binding)?.inputFields ??
      (binding.policy.kind === 'junction'
        ? (binding.policy.resolveOrCreate?.inputFields ?? [])
        : []))
      fields.add(field);
    for (const row of pending ?? []) for (const field of Object.keys(row)) fields.add(field);
    for (const field of fields)
      if (
        field !== 'id' &&
        (!target.fieldDefinition[field] ||
          target.fieldDefinition[field]!.sensitive ||
          !isRecordSavingField(target.fieldDefinition[field]!))
      )
        throw new Error('Entry recovery collection Field is unavailable');
    return rows.map((row) =>
      Object.fromEntries(
        [...fields]
          .filter((field) => Object.hasOwn(row, field))
          .map((field) => [field, row[field]]),
      ),
    );
  }

  /** Owned recovery is all-or-nothing. A partially captured private membership
   * could turn a later replacement into deletion, so block incomplete capture. */
  private captureOwnedRecordRecovery(): OwnedRecoveryResource[] {
    return Object.entries(this.level.data.ownedRecords ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([key, resource]) => {
        if (!ownedRecordModified(resource) && !resource.collectionItemDraft) return [];
        const scope = this.ownedBinding(key);
        if (
          !scope ||
          resource.status !== 'ready' ||
          !resource.writeAllowed ||
          resource.entityKey !== scope.target.key ||
          (resource.original !== null && typeof resource.original.id !== 'string')
        )
          throw new Error('Private record recovery unavailable.');
        const collections: OwnedRecoveryCollection[] = [];
        for (const [collectionKey, collection] of Object.entries(
          resource.current ? resource.relatedCollections : {},
        ).sort(([a], [b]) => a.localeCompare(b))) {
          const { pendingRows, pendingRowKeys, nextItemSequence } = collection;
          if (
            pendingRows === undefined &&
            nextItemSequence === undefined &&
            resource.collectionItemDraft?.collectionKey !== collectionKey
          )
            continue;
          const binding = collectionItemBinding(
            this.ownedCollections(scope).get(collectionKey)?.binding ?? null,
          );
          if (
            !binding ||
            binding.kind !== 'children' ||
            !collection.complete ||
            collection.loading ||
            collection.error ||
            collection.writeAllowed !== true ||
            collection.draftBaselineRows !== undefined
          )
            throw new Error('Private collection recovery unavailable.');
          if (
            pendingRows !== undefined ||
            nextItemSequence !== undefined ||
            pendingRowKeys !== undefined
          )
            collectionChildIdentityState(pendingRows ?? null, 1, {
              pendingRowKeys,
              nextItemSequence,
            });
          collectionItemMembers(binding, collection.rows, pendingRows, pendingRowKeys);
          collections.push({
            key: collectionKey,
            baseline: this.recoveryCollectionBaseline(
              collectionKey,
              collection.rows,
              pendingRows,
              key,
            ),
            ...(pendingRows === undefined ? {} : { pendingRows }),
            ...(pendingRowKeys === undefined ? {} : { pendingRowKeys }),
            ...(nextItemSequence === undefined ? {} : { nextItemSequence }),
          });
        }
        let draft: RecoveryItem | undefined;
        if (resource.collectionItemDraft) {
          const item = resource.collectionItemDraft;
          const binding = collectionItemBinding(
            this.ownedCollections(scope).get(item.collectionKey)?.binding ?? null,
          );
          if (
            !binding ||
            binding.target.key !== item.entityKey ||
            !collections.some((collection) => collection.key === item.collectionKey) ||
            [...Object.keys(item.original), ...Object.keys(item.current)].some(
              (field) => !binding.inputFields.includes(field),
            )
          )
            throw new Error('Private collection item recovery unavailable.');
          draft = {
            collectionKey: item.collectionKey,
            entityKey: item.entityKey,
            itemKey: item.itemKey,
            original: item.original,
            current: item.current,
            ...(item.issue ? { issue: item.issue } : {}),
          };
        }
        const projection: OwnedRecoveryResource = {
          key,
          entityKey: scope.target.key,
          originalId: resource.original ? String(resource.original.id) : null,
          present: resource.current !== null,
          fields: ownedRecordDraftFields(scope, resource),
          collections,
          ...(draft ? { draft } : {}),
        };
        assertUiRecoveryValue(projection);
        return [projection];
      });
  }

  /** Replay the same presence, Field and collection edit commands as the live
   * editor. The server-issued root revision already covers hidden membership;
   * never install old private records or projections from a recovery package. */
  private restoreOwnedRecordRecovery(
    items: readonly OwnedRecoveryResource[],
    check: () => void,
  ): void {
    if (
      !Array.isArray(items as unknown) ||
      new Set(items.map((item) => item.key)).size !== items.length ||
      items.filter((item) => item.draft !== undefined).length > 1
    )
      throw new Error('Invalid private record recovery.');
    for (const item of items) {
      check();
      const scope = this.writableOwnedRecord(item.key);
      if (
        !scope ||
        scope.binding.target.key !== item.entityKey ||
        (scope.resource.original?.id ?? null) !== item.originalId ||
        typeof item.present !== 'boolean' ||
        !item.fields ||
        typeof item.fields !== 'object' ||
        Array.isArray(item.fields) ||
        !Array.isArray(item.collections as unknown) ||
        new Set(item.collections.map((collection) => collection.key)).size !==
          item.collections.length ||
        (!item.present &&
          (Object.keys(item.fields).length || item.collections.length || item.draft))
      )
        throw new Error('Private record recovery baseline changed.');
      if (!this.setOwnedRecordPresent(item.key, item.present))
        throw new Error('Private record presence denied.');
      for (const [field, value] of Object.entries(item.fields)) {
        const current = this.level.data.ownedRecords?.[item.key]?.current;
        if (
          current &&
          Object.hasOwn(current, field) &&
          equivalentCalculatedValue(current[field], value)
        )
          continue;
        if (!this.setOwnedRecordField(item.key, field, value))
          throw new Error('Private record recovery Field denied.');
      }
      for (const collection of item.collections) {
        const current = this.collectionResource(collection.key, item.key);
        if (
          !current ||
          !equivalentCalculatedValue(
            collection.baseline,
            this.recoveryCollectionBaseline(
              collection.key,
              current.rows,
              collection.pendingRows,
              item.key,
            ),
          )
        )
          throw new Error('Private membership recovery baseline changed.');
        const identity = {
          pendingRowKeys: collection.pendingRowKeys,
          nextItemSequence: collection.nextItemSequence,
        };
        if (collection.pendingRows !== undefined) {
          if (
            !this.stageRelatedCollectionRows(
              collection.key,
              collection.pendingRows,
              identity,
              item.key,
            )
          )
            throw new Error('Private membership recovery denied.');
        } else if (
          collection.nextItemSequence !== undefined ||
          collection.pendingRowKeys !== undefined
        ) {
          if (!this.writableCollectionBinding(collection.key, true, item.key))
            throw new Error('Private collection recovery denied.');
          this.publishCollectionResource(
            collection.key,
            {
              ...current,
              ...collectionChildIdentityState(null, current.nextItemSequence ?? 1, identity),
            },
            item.key,
          );
        }
      }
      // Restoring an open item must use the native typed Field lifecycle. Defer
      // until all scoped presence and membership commands are complete below.
    }
    const active = items.find((item) => item.draft);
    if (!active?.draft) return;
    const { key, draft } = active;
    if (
      !this.beginCollectionItem(draft.collectionKey, draft.itemKey, key) ||
      this.collectionDraft(key)?.entityKey !== draft.entityKey ||
      !equivalentCalculatedValue(this.collectionDraft(key)?.original, draft.original)
    )
      throw new Error('Private item recovery baseline changed.');
    for (const [field, value] of Object.entries(draft.current)) {
      const current = this.collectionDraft(key)?.current;
      if (
        current &&
        Object.hasOwn(current, field) &&
        equivalentCalculatedValue(current[field], value)
      )
        continue;
      if (!this.setCollectionItemField(field, value, key))
        throw new Error('Private item recovery Field denied.');
    }
    if (draft.issue !== undefined) {
      const binding = collectionItemBinding(
        this.writableCollectionBinding(draft.collectionKey, true, key),
      );
      const collection = this.collectionResource(draft.collectionKey, key);
      const restored = this.collectionDraft(key);
      if (
        !binding ||
        !collection ||
        !restored ||
        prepareCollectionItemAcceptance(
          binding,
          restored,
          collection.rows,
          collection.pendingRows,
          this.runtime,
          collection,
        ).draft.issue !== draft.issue
      )
        throw new Error('Private item recovery issue changed.');
      this.publishCollectionItemDraft({ ...restored, issue: draft.issue }, binding.target, key);
    }
    check();
  }

  private validRecoveryJournal(journal: UiEntryFieldHistory, current: unknown): boolean {
    const changes = journal.changes;
    return (
      Array.isArray(changes) &&
      changes.length > 0 &&
      changes.length <= 20 &&
      Number.isSafeInteger(journal.cursor) &&
      journal.cursor >= 0 &&
      journal.cursor <= changes.length &&
      changes.every(
        (change, index) =>
          !!change &&
          Object.hasOwn(change, 'before') &&
          Object.hasOwn(change, 'after') &&
          (!index || equivalentCalculatedValue(changes[index - 1]!.after, change.before)),
      ) &&
      equivalentCalculatedValue(
        journal.cursor ? changes[journal.cursor - 1]!.after : changes[0]!.before,
        current,
      )
    );
  }

  /** Await the existing owner's asynchronous projections, not a time delay.
   * Retirement rejects the only outstanding recovery wait. */
  private async awaitRecoveryProjections(revision: number): Promise<void> {
    if (this.cancelRecoveryWait) throw new Error('Entry recovery is already waiting');
    const ready = () => {
      if (this.disposed || revision !== this.catalogueRevision || this.authorizationRefreshPending)
        throw new Error('Entry recovery owner changed');
      const {
        state: { entry },
        data,
      } = this.level;
      if (entry.recoveryFailed || !data.original || !data.current)
        throw new Error('Entry recovery projection unavailable');
      return (
        !entry.loading &&
        !entry.switching &&
        !entry.calcsPending &&
        !this.host.calculationsPending &&
        !Object.values(data.relatedCollections ?? {}).some((collection) => collection.loading)
      );
    };
    if (ready()) return;
    await new Promise<void>((resolve, reject) => {
      let stop: (() => void) | undefined;
      let finished = false;
      const finish = (error?: unknown) => {
        if (finished) return;
        finished = true;
        this.cancelRecoveryWait = null;
        stop?.();
        if (error !== undefined) reject(error);
        else resolve();
      };
      const observe = () => {
        try {
          if (ready()) finish();
        } catch (error) {
          finish(error);
        }
      };
      this.cancelRecoveryWait = () => finish(new Error('Entry recovery owner retired'));
      try {
        stop = this.host.subscribe(observe, `${this.level.control.instanceId}:recovery-ready`);
        if (finished) stop();
        else observe();
      } catch (error) {
        finish(error);
      }
    });
  }

  private recoveryInvocation(): UiRecoveryRecord {
    const { control } = this.level;
    return uiEntityRecoveryInvocation(control.invocation, control.host, {
      recordId: this.recordId,
      purpose: this.openingMode,
      account: !!this.readOnlyRecord,
    });
  }

  async captureRecovery(): Promise<UiSurfaceRecoveryCapture> {
    // Let the browser deliver pending native editor MutationObserver records
    // before reading Markdown. Then resolve every guard on the live owner.
    if (this.renderer) await Promise.resolve();
    if (this.disposed) return { status: 'blocked', reason: 'not-ready' };
    const {
      state: { entry },
      data,
    } = this.level;
    if (
      this.disposed ||
      entry.loading ||
      entry.recoveryFailed ||
      this.authorizationRefreshPending ||
      !data.original ||
      !data.current
    )
      return { status: 'blocked', reason: 'not-ready' };
    if (
      entry.saving ||
      this.pendingSave ||
      this.committedRefreshOwner ||
      entry.switching ||
      entry.calcsPending ||
      this.host.calculationsPending ||
      this.activatingUIView ||
      this.recordInvalidationRunning
    )
      return { status: 'blocked', reason: 'operation-in-progress' };
    try {
      let omitRenderer = this.renderer === null;
      if (this.renderer) {
        try {
          flushEntryEditors(this.renderer);
        } catch {
          omitRenderer = true;
        }
        if (this.level.state.entry.calcsPending || this.host.calculationsPending)
          return { status: 'blocked', reason: 'operation-in-progress' };
      }
      const state = this.recoveryState(true, omitRenderer);
      const renderer = state.renderer as ReturnType<typeof readEntryRenderer> | undefined;
      return {
        status: 'captured',
        snapshot: {
          invocation: this.recoveryInvocation(),
          state,
          hasChanges:
            (state.fields as UiRecoveryRecord[]).length > 0 ||
            (state.collections as UiRecoveryRecord[]).some(
              (item) => item.pendingRows !== undefined,
            ) ||
            state.draft !== undefined ||
            (Array.isArray(state.ownedRecords) && state.ownedRecords.length > 0) ||
            !!renderer?.inputs.length,
        },
      };
    } catch {
      return { status: 'blocked', reason: 'incomplete-state' };
    }
  }

  async applyRecovery(state: UiRecoveryRecord, invocation: UiRecoveryRecord): Promise<void> {
    assertUiRecoveryInvocation(this.recoveryInvocation(), invocation);
    const renderer = this.renderer;
    if (
      renderer === null ||
      (state.renderer !== undefined && !renderer) ||
      (!state.partial && Boolean(renderer) !== (state.renderer !== undefined))
    )
      throw new Error('Entry recovery renderer changed');
    const {
      state: { entry },
      data,
    } = this.level;
    if (
      this.disposed ||
      entry.loading ||
      entry.recoveryFailed ||
      entry.dirty ||
      entry.saving ||
      this.authorizationRefreshPending ||
      !data.original ||
      !data.current ||
      entry.mode !== state.mode ||
      (state.revision !== null && this.recordRevision !== state.revision) ||
      typeof state.view !== 'string' ||
      typeof state.tab !== 'string' ||
      !Array.isArray(state.fields) ||
      !Array.isArray(state.collections) ||
      !state.resources ||
      typeof state.resources !== 'object' ||
      Array.isArray(state.resources) ||
      state.resources instanceof Blob
    )
      throw new Error('Entry recovery requires a fresh compatible baseline');
    const revision = this.catalogueRevision;
    const check = () => {
      if (this.disposed || this.authorizationRefreshPending || revision !== this.catalogueRevision)
        throw new Error('Entry recovery owner changed');
    };
    const fields = state.fields as unknown as Array<{
      field: string;
      beforePresent: boolean;
      before: unknown;
      after: unknown;
      journal?: UiEntryFieldHistory;
    }>;
    const metadata =
      this.runtime?.entityMetadata(this.entityKey) ??
      allSysBOMetadata[this.entityKey as keyof typeof allSysBOMetadata];
    if (!metadata || new Set(fields.map((change) => change.field)).size !== fields.length)
      throw new Error('Invalid Entry recovery Fields');
    for (const change of fields) {
      const { field, beforePresent, before, journal } = change;
      const definition = metadata.fieldDefinition[field];
      if (
        !definition ||
        definition.sensitive ||
        !Object.hasOwn(change, 'after') ||
        typeof beforePresent !== 'boolean' ||
        Object.hasOwn(data.original, field) !== beforePresent ||
        !equivalentCalculatedValue(data.original[field], before) ||
        (!isRecordSavingField(definition) && !definition.calculation) ||
        (journal &&
          (!['picture', 'reference'].includes(definition.type) ||
            !this.validRecoveryJournal(journal, change.after)))
      )
        throw new Error('Entry recovery Field baseline or history changed');
    }
    if (entry.uiViewKey !== state.view) {
      await this.selectUIView(state.view);
      check();
    }
    this.pictureResources.restoreRecoveryResources(
      state.resources as unknown as Readonly<Record<string, PreparedPicture>>,
    );
    // Prefer currently admitted Fields. A change can make another Field editable.
    // Derived outputs are never force-written; final verification checks them.
    await this.awaitRecoveryProjections(revision);
    const remaining = fields.filter((change) =>
      isRecordSavingField(metadata.fieldDefinition[change.field]!),
    );
    for (;;) {
      let progress = false;
      for (let i = 0; i < remaining.length;) {
        const { field, after } = remaining[i]!;
        if (
          !Object.hasOwn(this.level.data.current!, field) ||
          !equivalentCalculatedValue(this.level.data.current![field], after)
        )
          this.applyField(field, after, undefined, true);
        check();
        if (
          Object.hasOwn(this.level.data.current!, field) &&
          equivalentCalculatedValue(this.level.data.current![field], after)
        ) {
          remaining.splice(i, 1);
          progress = true;
        } else i++;
        await this.awaitRecoveryProjections(revision);
      }
      if (!remaining.length || !progress) break;
    }
    await this.awaitRecoveryProjections(revision);
    const journals = Object.fromEntries(
      fields
        .filter((change) => change.journal)
        .map((change) => {
          if (!this.level.state.fields[change.field]?.editable)
            throw new Error('Entry recovery history is no longer editable');
          return [change.field, change.journal!];
        }),
    );
    this.setOwned('data.history', journals);
    // Normal collection staging checks complete authorized membership and write policy.
    const collections = state.collections as unknown as Array<{
      key: string;
      viewKey?: string;
      page?: number;
      pageSize?: number;
      sortField?: string;
      sortDirection?: 'asc' | 'desc';
      baseline?: readonly Readonly<Record<string, unknown>>[];
      pendingRows?: readonly Readonly<Record<string, unknown>>[];
      pendingRowKeys?: readonly string[];
      nextItemSequence?: number;
    }>;
    if (new Set(collections.map((item) => item.key)).size !== collections.length)
      throw new Error('Duplicate Entry recovery collection');
    for (const item of collections) {
      check();
      const {
        key,
        baseline,
        pendingRows,
        pendingRowKeys,
        nextItemSequence,
        viewKey,
        page,
        pageSize,
        sortField,
        sortDirection,
      } = item;
      const current = this.level.data.relatedCollections?.[key];
      if (
        !current ||
        (baseline !== undefined &&
          !equivalentCalculatedValue(
            baseline,
            this.recoveryCollectionBaseline(key, current.rows, pendingRows),
          ))
      )
        throw new Error('Entry recovery collection baseline changed');
      const identity =
        pendingRowKeys !== undefined || nextItemSequence !== undefined
          ? { pendingRowKeys, nextItemSequence }
          : undefined;
      if (pendingRows !== undefined) {
        if (
          baseline === undefined ||
          (this.collectionWriteBinding(key)?.policy.kind === 'children' && !identity) ||
          pendingRows.some((row) => Object.hasOwn(row, RECORD_SAVING_CHILD_OPERATIONS)) ||
          !this.stageRelatedCollectionRows(key, pendingRows, identity)
        )
          throw new Error('Entry recovery collection denied');
      } else if (identity) {
        if (this.collectionWriteBinding(key)?.policy.kind !== 'children')
          throw new Error('Entry recovery collection identity unavailable');
        const restored = collectionChildIdentityState(
          null,
          current.nextItemSequence ?? 1,
          identity,
        );
        this.setOwned(`data.relatedCollections.${key}`, { ...current, ...restored });
      }
      if (viewKey !== undefined && viewKey !== current.viewKey) this.setRelatedView(key, viewKey);
      const collection = uiEntryRelatedCollection(
        this.entityKey,
        key,
        this.level.state.entry.uiViewKey,
        this.runtime,
      );
      const updated = this.level.data.relatedCollections?.[key];
      const view =
        collection &&
        uiEntryRelatedViews(collection, 'EN', this.runtime).find(
          (candidate) => candidate.key === (updated?.viewKey ?? collection.relatedListView),
        );
      if (updated && (page !== undefined || pageSize !== undefined || sortField !== undefined)) {
        if (
          (page !== undefined &&
            (!Number.isSafeInteger(page) ||
              page < 1 ||
              page > Math.max(1, Math.ceil(updated.rows.length / (pageSize ?? 10))))) ||
          (pageSize !== undefined && !UI_RELATED_PAGE_SIZES.some((size) => size === pageSize)) ||
          (sortField !== undefined &&
            (!view ||
              view.sortable === false ||
              !view.columns.some((column) => column.field === sortField))) ||
          (sortDirection !== undefined && sortDirection !== 'asc' && sortDirection !== 'desc')
        )
          throw new Error('Entry recovery related presentation unavailable');
        this.setOwned(`data.relatedCollections.${key}`, {
          ...updated,
          page,
          pageSize,
          sortField,
          sortDirection,
        });
      }
    }
    if (state.ownedRecords !== undefined) {
      const ownedRecords = state.ownedRecords as unknown as readonly OwnedRecoveryResource[];
      if (
        !Array.isArray(ownedRecords) ||
        (ownedRecords.length && this.recordId !== 'new' && state.revision === null) ||
        (state.draft !== undefined && ownedRecords.some((item) => item.draft))
      )
        throw new Error('Invalid private record recovery baseline.');
      this.restoreOwnedRecordRecovery(ownedRecords, check);
    }
    if (state.draft !== undefined) {
      const draft = state.draft as unknown as Pick<
        UiCollectionItemDraft,
        'collectionKey' | 'entityKey' | 'itemKey' | 'original' | 'current' | 'issue'
      >;
      if (
        !this.beginCollectionItem(draft.collectionKey, draft.itemKey) ||
        this.level.data.collectionItemDraft?.entityKey !== draft.entityKey ||
        !equivalentCalculatedValue(this.level.data.collectionItemDraft?.original, draft.original)
      )
        throw new Error('Entry recovery collection item baseline changed');
      for (const [field, value] of Object.entries(draft.current)) {
        const current = this.level.data.collectionItemDraft?.current;
        // A persisted child may contain unchanged read-only Fields. Restore only
        // actual edits through ordinary Field admission, never re-submit the baseline.
        if (
          current &&
          Object.hasOwn(current, field) &&
          equivalentCalculatedValue(current[field], value)
        )
          continue;
        if (!this.setCollectionItemField(field, value))
          throw new Error('Entry recovery collection item Field denied');
      }
      if (draft.issue !== undefined) {
        const binding = collectionItemBinding(this.writableCollectionBinding(draft.collectionKey));
        const collection = this.level.data.relatedCollections?.[draft.collectionKey];
        if (!binding || !collection || !this.level.data.collectionItemDraft)
          throw new Error('Entry recovery item is unavailable');
        const result = prepareCollectionItemAcceptance(
          binding,
          this.level.data.collectionItemDraft,
          collection.rows,
          collection.pendingRows,
          this.runtime,
          collection,
        );
        if (result.draft.issue !== draft.issue)
          throw new Error('Entry recovery item issue changed');
        this.publishCollectionItemDraft(
          { ...this.level.data.collectionItemDraft, issue: draft.issue },
          binding.target,
        );
      }
    }
    this.selectTab(state.tab);
    await this.awaitRecoveryProjections(revision);
    check();
    if (renderer && state.renderer !== undefined) {
      const current = () =>
        this.renderer === renderer &&
        !this.disposed &&
        revision === this.catalogueRevision &&
        !this.authorizationRefreshPending;
      if (!current()) throw new Error('Entry recovery renderer changed');
      await restoreEntryRenderer(
        renderer,
        this.level,
        this.entityKey,
        this.runtime,
        state.renderer as ReturnType<typeof readEntryRenderer>,
        current,
      );
      check();
    }
  }
  verifyRecovery(state: UiRecoveryRecord, invocation?: UiRecoveryRecord): boolean {
    if (
      this.disposed ||
      this.level.state.entry.loading ||
      this.level.state.entry.calcsPending ||
      this.host.calculationsPending ||
      this.authorizationRefreshPending
    )
      return false;
    try {
      if (invocation) assertUiRecoveryInvocation(this.recoveryInvocation(), invocation);
      const rendered = state.renderer as ReturnType<typeof readEntryRenderer> | undefined;
      const includeFocus =
        !!rendered?.focus || !!rendered?.editors.some((editor) => editor.state.selection);
      const actual = this.recoveryState(includeFocus);
      if (state.partial === true) {
        const keys = (value: UiRecoveryValue, key: string) =>
          new Set((value as UiRecoveryRecord[]).map((item) => item[key]));
        const fields = keys(state.fields, 'field');
        const collections = keys(state.collections, 'key');
        const { renderer: actualRenderer, ...rest } = actual;
        return equivalentCalculatedValue(
          {
            ...rest,
            partial: true,
            ...(state.renderer !== undefined ? { renderer: actualRenderer } : {}),
            revision: state.revision === null ? null : actual.revision,
            fields: (actual.fields as UiRecoveryRecord[]).filter((item) => fields.has(item.field)),
            collections: (actual.collections as UiRecoveryRecord[]).filter((item) =>
              collections.has(item.key),
            ),
            draft: state.draft === undefined ? undefined : actual.draft,
            resources: Object.fromEntries(
              Object.entries(actual.resources as UiRecoveryRecord).filter(([id]) =>
                Object.hasOwn(state.resources as UiRecoveryRecord, id),
              ),
            ),
          },
          state,
        );
      }
      return equivalentCalculatedValue(actual, state);
    } catch {
      return false;
    }
  }

  selectTab(tab: string): void {
    if (this.activatingUIView || this.level.state.entry.recoveryFailed) return;
    if (
      !uiEntryTabs(this.entityKey, 'EN', {
        runtime: this.runtime,
        mode: this.level.state.entry.mode,
        permissions: this.level.state.entry.permissions,
        record: this.level.data.current,
        viewKey: this.level.state.entry.uiViewKey,
        expressionContext: this.evaluationContext ?? this.nativePolicy,
      }).some((item) => item.id === tab)
    )
      return;
    if (this.level.state.entry.activeTab !== tab) this.setOwned('state.entry.activeTab', tab);
    void this.loadActiveOrganization();
  }
  /** Lazy read of the active metadata-declared Org, owned by this Entry. */
  async loadActiveOrganization(retry = false): Promise<void> {
    if (this.disposed) return;
    const { entry } = this.level.state;
    // The Organization describes committed relationships, even inside an editable Entry.
    const record = this.level.data.original;
    if (
      !this.resourcePort ||
      entry.mode === 'create' ||
      entry.loading ||
      entry.switching ||
      entry.recoveryFailed ||
      this.authorizationRefreshPending ||
      !record ||
      record.id !== this.recordId ||
      this.recordId === 'new'
    )
      return;
    const ui = this.runtime
      ? this.runtime.entityUIMetadata(this.entityKey)
      : allSysBOUIMetadata[this.entityKey as keyof typeof allSysBOUIMetadata];
    const tabId = entry.activeTab;
    const viewKey = entry.uiViewKey;
    if (!ui) return;
    let component;
    try {
      component = orgComponentForTab(ui, viewKey, tabId);
    } catch {
      // An invalid metadata occurrence must not produce an unhandled asynchronous rejection.
      return;
    }
    if (!component || component.readOnly !== true) return;
    const configuration = JSON.stringify(component.options ?? {});
    const recordId = this.recordId;
    const prior = this.level.data.organizations?.[tabId];
    if (
      prior?.viewKey === viewKey &&
      prior.recordId === recordId &&
      prior.configuration === configuration &&
      (!retry || prior.status !== 'error')
    )
      return;
    const generation = ++this.organizationGeneration;
    const version = this.requestVersion;
    const viewGeneration = this.viewGeneration;
    const catalogueRevision = this.catalogueRevision;
    const user = this.host.savingUserId;
    const platform = this.host.savingPlatformId;
    const owns = () =>
      !this.disposed &&
      version === this.requestVersion &&
      viewGeneration === this.viewGeneration &&
      catalogueRevision === this.catalogueRevision &&
      this.host.savingUserId === user &&
      this.host.savingPlatformId === platform &&
      this.level.state.entry.mode !== 'create' &&
      !this.authorizationRefreshPending &&
      this.level.state.entry.uiViewKey === viewKey &&
      this.recordId === recordId &&
      this.level.data.original?.id === recordId;
    const publish = (status: UiOrgResource['status'], snapshot: OrgSnapshot | null) =>
      this.setOwned('data.organizations', {
        ...this.level.data.organizations,
        [tabId]: { generation, viewKey, recordId, configuration, status, snapshot },
      });
    publish('loading', null);
    try {
      const snapshot = await this.resourcePort.request<OrgSnapshot>(
        {
          kind: 'sysbo.organization',
          entityKey: this.entityKey,
          recordId,
          tabId,
          viewKey,
        },
        { shouldContinue: owns, expectedUserId: this.resourceUserId ?? undefined },
      );
      if (!owns()) {
        this.expireOrganizationLoad(tabId, generation);
        return;
      }
      if (
        !snapshot ||
        !Array.isArray(snapshot.nodes) ||
        !snapshot.nodes.some(
          (node) =>
            node.key === snapshot.focusKey &&
            node.entityKey === this.entityKey &&
            node.id === recordId,
        )
      )
        throw new Error('Invalid Organization response.');
      publish('ready', snapshot);
    } catch {
      if (owns()) publish('error', null);
      else this.expireOrganizationLoad(tabId, generation);
    }
  }

  private expireOrganizationLoad(tabId: string, generation: number): void {
    if (this.disposed) return;
    const active = this.level.data.organizations?.[tabId];
    if (active?.generation !== generation || active.status !== 'loading') return;
    const remaining = { ...this.level.data.organizations };
    delete remaining[tabId];
    this.setOwned('data.organizations', remaining);
    void this.loadActiveOrganization();
  }

  /** Only a node in the live, authorized Org occurrence may open a related Entry. */
  organizationTarget(tabId: string, key: string): OrgRecordIdentity | null {
    if (this.disposed) return null;
    const { entry } = this.level.state;
    if (
      entry.mode === 'create' ||
      entry.loading ||
      entry.switching ||
      entry.recoveryFailed ||
      this.authorizationRefreshPending ||
      entry.activeTab !== tabId
    )
      return null;
    const resource = this.level.data.organizations?.[tabId];
    if (
      resource?.status !== 'ready' ||
      resource.viewKey !== entry.uiViewKey ||
      resource.recordId !== this.recordId
    )
      return null;
    const node = resource.snapshot?.nodes.find((candidate) => candidate.key === key);
    // Never open a duplicate Entry for the owner, even if it occurs at another configured level.
    return node && !(node.entityKey === this.entityKey && node.id === this.recordId)
      ? { entityKey: node.entityKey, id: node.id }
      : null;
  }

  /** The host renderer must acknowledge its physical view after publication.
   * CTX subscribers are synchronous; Angular rendering is not. Never confuse a
   * successful CTX write with a successfully mounted Entry presentation.
   */
  pendingUIViewTransition(): { generation: number; viewKey: string } | null {
    const pending = this.viewTransition;
    return pending
      ? {
          generation: pending.generation,
          viewKey: pending.phase === 'recovering' ? pending.previousView : pending.target,
        }
      : null;
  }

  acknowledgeUIViewRendered(generation: number, viewKey: string): void {
    const pending = this.viewTransition;
    if (
      !pending ||
      pending.generation !== generation ||
      viewKey !== (pending.phase === 'recovering' ? pending.previousView : pending.target)
    )
      return;
    if (this.level.state.entry.uiViewKey !== viewKey) return;
    pending.rendererReady = true;
    this.settleUIViewTransition(pending);
  }

  /** Report failures during both activation AND recovery, including EJS
   * synchronous remounts whose exceptions CTX subscriptions isolate.
   */
  reportUIViewRenderError(error: unknown): boolean {
    const pending = this.viewTransition;
    if (!pending) return false;
    pending.renderError = error instanceof Error ? error : new Error(String(error));
    this.settleUIViewTransition(pending);
    return true;
  }

  /** Switch the view, never the Entry. This Promise resolves only after the
   * new semantic layout AND its client renderer have acknowledged readiness.
   */
  selectUIView(viewKey: string): Promise<void> {
    if (this.disposed) throw new Error('Entry Surface is disposed.');
    if (this.host.canTransitionUIView === false)
      throw new Error('Native Entry renderer acknowledgement is not mounted.');
    if (this.activatingUIView) throw new Error('An Entry UI view change is already in progress.');
    if (this.level.state.entry.recoveryFailed)
      throw new Error('Entry view recovery failed; reopen this Entry before continuing.');
    const entry = this.level.state.entry;
    if (
      entry.loading ||
      entry.saving ||
      this.authorizationRefreshPending ||
      !this.level.data.current ||
      !this.level.data.original
    )
      throw new Error('Entry is not ready for a view change.');
    if (viewKey === entry.uiViewKey) return Promise.resolve();
    if (this.hasOpenCollectionItemDraft())
      throw new Error('Accept or cancel the collection item before changing Entry view.');
    // The selector is disabled while calculations are pending. Programmatic
    // view changes obey the same guard and never snapshot an unfinished draft.
    if (entry.calcsPending || this.externalCalculationSaveBlocked())
      throw new Error('Entry calculations are still pending.');
    return this.activateUIView(viewKey);
  }

  private activateUIView(viewKey: string): Promise<void> {
    if (this.disposed) throw new Error('Entry Surface is disposed.');
    const level = this.level;
    const state = level.state.entry;
    if (
      state.loading ||
      state.saving ||
      state.calcsPending ||
      this.externalCalculationSaveBlocked() ||
      state.recoveryFailed ||
      this.authorizationRefreshPending ||
      !level.data.current ||
      !level.data.original
    )
      throw new Error('Entry is not ready for a view change.');
    if (viewKey === state.uiViewKey) return Promise.resolve();

    // Resolve all metadata before touching the live view or its data.
    const metadata = this.runtime
      ? this.runtime.entityUIMetadata(this.entityKey)
      : allSysBOUIMetadata[this.entityKey as keyof typeof allSysBOUIMetadata];
    if (!metadata) throw new Error('Effective Entry UI metadata is unavailable');
    resolveSysBOUIView(metadata, viewKey);
    const option = uiEntryUIViewOptions(
      this.entityKey,
      state.uiViewKey,
      state.mode,
      'EN',
      this.runtime,
    ).find((item) => item.key === viewKey);
    if (!option?.available)
      throw new Error(`UI view '${viewKey}' is incompatible with the Entry mode.`);
    const tabs = uiEntryTabs(this.entityKey, 'EN', {
      runtime: this.runtime,
      mode: state.mode,
      permissions: state.permissions,
      record: level.data.current,
      viewKey,
      expressionContext: this.evaluationContext ?? this.nativePolicy,
    });
    const derived = deriveEntryFieldState(
      this.entityKey,
      level.data.original,
      level.data.current,
      state.mode,
      state.permissions,
      entryAvailableOptions(this.entityKey, 'EN', this.runtime),
      this.evaluationContext ?? this.nativePolicy,
      viewKey,
      this.runtime,
      level.data.references,
      this.level.control.invocation.rules,
    );
    const activeTab =
      tabs.find((tab) => tab.id === this.lastViewTabs.get(viewKey))?.id ?? tabs[0]?.id ?? 'general';
    const nextDefinitions = this.relatedDefinitionsFor(tabs, viewKey);
    // CTX member updates can mutate the parent object in place. Preserve
    // view-specific rollback facts independently of the live canonical draft.
    const previousState: UiEntryLevel['state'] = {
      ...level.state,
      entry: { ...level.state.entry },
      fields: { ...level.state.fields },
      embeddedErrors: { ...level.state.embeddedErrors },
    };
    const previousData: UiEntryLevel['data'] = {
      ...level.data,
      relatedCollections: { ...level.data.relatedCollections },
    };
    const previousDefinitions = this.relatedDefinitions;
    // Rich GET already acquired the declared collections for all views.
    // A view switch changes presentation ownership, not the source rows.
    const retained = Object.fromEntries(
      Object.entries(previousData.relatedCollections ?? {}).map(([key, item]) => [
        key,
        {
          ...item,
          loading: false,
          ...(item.loading ? { error: item.error ?? 'Related collection load interrupted.' } : {}),
        },
      ]),
    );
    const prefix = `${this.levelPath}.layout.Entry`;
    const nextState: UiEntryLevel['state'] = {
      ...previousState,
      embeddedErrors: Object.fromEntries(
        Object.entries(previousState.embeddedErrors).filter(
          ([path]) => path !== prefix && !path.startsWith(`${prefix}.`),
        ),
      ),
      fields: derived.fields,
      entry: {
        ...state,
        uiViewKey: viewKey,
        activeTab,
        switching: true,
        valid: derived.aggregate.valid && this.ownedRecordDraftsValid(),
        blocked:
          derived.aggregate.blocked ||
          this.failedCalculations.size > 0 ||
          this.externalCalculationSaveBlocked() ||
          state.error != null,
        dirty: derived.aggregate.dirty || this.hasPendingSaveIntents(),
        // The Save button is inactive until both semantic and physical view
        // owners agree on the new presentation.
        saveReady: false,
      },
    };

    return new Promise<void>((resolve, reject) => {
      const pending: EntryUIViewTransition = {
        generation: ++this.viewGeneration,
        requestVersion: this.requestVersion,
        target: viewKey,
        previousState,
        previousData,
        previousDefinitions,
        nextDefinitions,
        previousView: state.uiViewKey,
        previousTab: state.activeTab,
        currentRecord: level.data.current!,
        nextTabs: tabs,
        resolve,
        reject,
        phase: 'activating',
        published: false,
        rendererReady: false,
        renderError: null,
        initialError: null,
        timer: setTimeout(() => {
          const active = this.viewTransition;
          if (!active || active.generation !== pending.generation) return;
          this.failUIViewTransition(
            active,
            new Error(`Entry UI view ${active.phase} did not finish rendering.`),
          );
        }, 8000),
      };
      this.viewTransition = pending;
      this.activatingUIView = true;
      ++this.relatedGeneration; // invalidate old view requests BEFORE publishing
      try {
        this.publishOwned(nextState, {
          ...previousData,
          relatedCollections: retained,
          organizations: {},
        });
        pending.published = true;
        this.settleUIViewTransition(pending);
      } catch (error) {
        this.failUIViewTransition(
          pending,
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    });
  }

  private layoutUIViewError(): Error | null {
    const prefix = `${this.levelPath}.layout.Entry`;
    const failure = Object.entries(this.level.state.embeddedErrors).find(
      ([path]) => path === prefix || path.startsWith(`${prefix}.`),
    );
    if (failure) return new Error(`Could not activate Entry UI view: ${failure[1]}`);
    const entry = this.level.layout['Entry'] as Record<string, unknown> | undefined;
    const tabs = entry?.['EntryTabs'] as Record<string, unknown> | undefined;
    if (!tabs) return new Error('Entry view layout is missing its Tabs owner.');
    const status = this.level.state.entry;
    const expected = uiEntryTabs(this.entityKey, 'EN', {
      runtime: this.runtime,
      mode: status.mode,
      permissions: status.permissions,
      record: this.level.data.current,
      viewKey: status.uiViewKey,
      expressionContext: this.evaluationContext ?? this.nativePolicy,
    }).map((tab) => uiEntryTabLayoutName(tab.id));
    const actual = Object.keys(tabs).filter((key) => key !== 'navigation');
    if (actual.length !== expected.length || expected.some((key) => !Object.hasOwn(tabs, key)))
      return new Error('Entry view layout does not contain the expected tab components.');
    return null;
  }

  private settleUIViewTransition(pending: EntryUIViewTransition): void {
    if (this.viewTransition !== pending || !pending.published) return;
    // While authority is unconfirmed there must be no physical Field view to
    // acknowledge. Roll back the semantic selection and let the authorized
    // refresh remount it, instead of waiting for an impossible renderer ACK.
    if (this.authorizationRefreshPending) {
      if (pending.phase === 'activating')
        this.failUIViewTransition(
          pending,
          new Error('Authorization changed during Entry view activation.'),
        );
      else
        this.finishUIViewTransition(
          pending,
          pending.initialError ?? new Error('Authorization changed during Entry view recovery.'),
        );
      return;
    }
    const error = pending.renderError ?? this.layoutUIViewError();
    if (error) {
      this.failUIViewTransition(pending, error);
      return;
    }
    if (!pending.rendererReady) return;
    if (
      this.disposed ||
      pending.requestVersion !== this.requestVersion ||
      this.level.state.entry.uiViewKey !==
        (pending.phase === 'recovering' ? pending.previousView : pending.target)
    ) {
      this.failUIViewTransition(
        pending,
        new Error('Entry Surface changed during view activation.'),
      );
      return;
    }
    if (pending.phase === 'recovering') {
      this.finishUIViewTransition(
        pending,
        pending.initialError ?? new Error('Entry UI view activation failed.'),
      );
      void this.loadActiveOrganization();
      return;
    }
    this.relatedDefinitions = pending.nextDefinitions;
    this.lastViewTabs.set(pending.previousView, pending.previousTab);
    this.finishUIViewTransition(pending);
    void this.loadActiveOrganization();
    void this.loadRelatedCollections(
      this.requestVersion,
      pending.currentRecord,
      pending.nextTabs,
      true,
    );
  }

  private failUIViewTransition(pending: EntryUIViewTransition, error: Error): void {
    if (this.viewTransition !== pending) return;
    if (pending.phase === 'recovering') {
      const first = pending.initialError?.message ?? 'View activation failed';
      this.finishUIViewTransition(
        pending,
        new Error(`${first}; previous view could not be restored: ${error.message}`, {
          cause: error,
        }),
        true,
      );
      return;
    }
    clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      if (this.viewTransition === pending && pending.phase === 'recovering')
        this.failUIViewTransition(pending, new Error('Previous Entry view did not remount.'));
    }, 8000);
    pending.phase = 'recovering';
    pending.initialError = error;
    pending.published = false;
    pending.rendererReady = false;
    pending.renderError = null;
    ++this.relatedGeneration;
    this.relatedDefinitions = pending.previousDefinitions;
    // A late calculation or an external owner can update canonical data while the
    // renderer is switching. Never resurrect the previous, potentially stale draft.
    const liveData = this.level.data;
    const liveEntry = this.level.state.entry;
    if (pending.requestVersion !== this.requestVersion || !liveData.original || !liveData.current) {
      this.finishUIViewTransition(
        pending,
        new Error('Entry changed during UI view recovery; reopen this Entry.'),
        true,
      );
      return;
    }
    const projection = this.authorizationRefreshPending ? liveData : pending.previousData;
    const permissions = this.authorizationRefreshPending
      ? liveEntry.permissions
      : pending.previousState.entry.permissions;
    const completed = Object.fromEntries(
      Object.entries(projection.relatedCollections ?? {}).map(([key, collection]) => [
        key,
        {
          ...collection,
          loading: false,
          ...(collection.loading
            ? { error: collection.error ?? 'Related collection load interrupted.' }
            : {}),
        },
      ]),
    );
    let recovered: ReturnType<typeof deriveEntryFieldState>;
    try {
      recovered = deriveEntryFieldState(
        this.entityKey,
        liveData.original,
        liveData.current,
        pending.previousState.entry.mode,
        permissions,
        entryAvailableOptions(this.entityKey, 'EN', this.runtime),
        this.evaluationContext ?? this.nativePolicy,
        pending.previousView,
        this.runtime,
        liveData.references,
        this.level.control.invocation.rules,
      );
    } catch (recoveryError) {
      this.finishUIViewTransition(
        pending,
        new Error('Entry view recovery could not derive the current draft.', {
          cause: recoveryError,
        }),
        true,
      );
      return;
    }
    const calculationError = this.failedCalculations.values().next().value;
    const restoredError = calculationError ?? liveEntry.error ?? pending.previousState.entry.error;
    try {
      this.publishOwned(
        {
          ...pending.previousState,
          fields: recovered.fields,
          entry: {
            ...pending.previousState.entry,
            authorizationRefreshPending: liveEntry.authorizationRefreshPending,
            caption: liveEntry.caption,
            permissions,
            dirty: recovered.aggregate.dirty || this.hasPendingSaveIntents(),
            valid: recovered.aggregate.valid && this.ownedRecordDraftsValid(),
            blocked:
              recovered.aggregate.blocked ||
              this.authorizationRefreshPending ||
              restoredError != null ||
              this.failedCalculations.size > 0 ||
              this.externalCalculationSaveBlocked(),
            calcsPending: this.targetCalculations.size > 0,
            error: restoredError,
            switching: true,
            saveReady: false,
          },
        },
        { ...liveData, relatedCollections: completed, organizations: {} },
      );
      pending.published = true;
      this.settleUIViewTransition(pending);
    } catch (recoveryError) {
      this.finishUIViewTransition(
        pending,
        new Error(`${error.message}; rollback publication failed.`, { cause: recoveryError }),
        true,
      );
    }
  }

  private finishUIViewTransition(
    pending: EntryUIViewTransition,
    error?: Error,
    recoveryFailed = false,
  ): void {
    if (this.viewTransition !== pending) return;
    clearTimeout(pending.timer);
    this.viewTransition = null;
    this.activatingUIView = false;
    let completionError = error;
    let statusValidationFailed = false;
    if (!this.disposed) {
      const entry = this.level.state.entry;
      const nextEntry = {
        ...entry,
        switching: false,
        recoveryFailed: recoveryFailed || entry.recoveryFailed === true,
      };
      const original = this.level.data.original;
      const current = this.level.data.current;
      try {
        if (!original || !current)
          throw new Error('Entry draft is unavailable after view transition.');
        // The current view, record and failure ledger are authoritative; a
        // pre-transition Save flag cannot survive an asynchronous view switch.
        const aggregate = deriveEntryFieldState(
          this.entityKey,
          original,
          current,
          nextEntry.mode,
          nextEntry.permissions,
          entryAvailableOptions(this.entityKey, 'EN', this.runtime),
          this.evaluationContext ?? this.nativePolicy,
          nextEntry.uiViewKey,
          this.runtime,
          this.level.data.references,
          this.level.control.invocation.rules,
        ).aggregate;
        const status = this.entrySaveStatus(aggregate, nextEntry);
        this.setOwned('state.entry', {
          ...nextEntry,
          dirty: aggregate.dirty || this.hasPendingSaveIntents(),
          valid: aggregate.valid && this.ownedRecordDraftsValid(),
          ...status,
          ...(recoveryFailed
            ? {
                blocked: true,
                saveReady: false,
                error: error?.message ?? 'Entry view recovery failed.',
              }
            : {}),
        });
      } catch (statusError) {
        statusValidationFailed = true;
        const failure = statusError instanceof Error ? statusError : new Error(String(statusError));
        completionError ??= failure;
        this.setOwned('state.entry', {
          ...nextEntry,
          recoveryFailed: true,
          blocked: true,
          saveReady: false,
          error: completionError.message || 'Entry view readiness could not be established.',
        });
      }
    }
    const transitionFailed = recoveryFailed || statusValidationFailed;
    if (completionError) {
      if (!this.disposed && !transitionFailed) {
        const previousTabs = uiEntryTabs(this.entityKey, 'EN', {
          runtime: this.runtime,
          mode: pending.previousState.entry.mode,
          permissions: pending.previousState.entry.permissions,
          record: this.level.data.current ?? pending.currentRecord,
          viewKey: pending.previousView,
          expressionContext: this.evaluationContext ?? this.nativePolicy,
        });
        void this.loadRelatedCollections(
          this.requestVersion,
          this.level.data.current ?? pending.currentRecord,
          previousTabs,
          true,
        );
      }
      pending.reject(completionError);
    } else pending.resolve();
    if (this.externalRefreshPending && !this.disposed && !transitionFailed) {
      this.externalRefreshPending = false;
      this.publishExternalPresentationIfChanged();
    } else if (!this.disposed && !transitionFailed) {
      this.externalPresentationSignature = this.currentPresentationSignature();
    }
    this.flushExternalCalculationInvalidations();
  }

  /** Canonical view-aware collection identities: reuse rows only for identical declarations. */
  private relatedDefinitionsFor(
    tabs: readonly ReturnType<typeof uiEntryTabs>[number][],
    viewKey: string,
  ): Map<string, string> {
    const definitions = new Map<string, string>();
    const visit = (items: readonly import('./EntryMetadata.js').UiEntryLayoutItem[]): void => {
      for (const item of items) {
        const reference =
          item.kind === 'collection'
            ? item.reference
            : item.kind === 'component' && item.component.key === 'collection-editor'
              ? item.component.options?.['sourceKey']
              : undefined;
        if (typeof reference === 'string') {
          const definition = uiEntryRelatedCollection(
            this.entityKey,
            reference,
            viewKey,
            this.runtime,
          );
          if (definition)
            definitions.set(
              reference,
              JSON.stringify({
                entityKey: definition.entityKey,
                relatedEntityKey: definition.relatedEntityKey,
                sourceKey: definition.sourceKey,
                source: definition.source,
              }),
            );
        } else if ('content' in item) visit(item.content);
      }
    };
    for (const tab of tabs) visit(tab.layout);
    return definitions;
  }

  /** Settle the initial baseline using only actual node-value invalidations.
   * During async projection, the existing CTX observer records a revision for
   * each affected target. Recalculate only superseded targets before publishing
   * the initial original/current draft; unrelated CTX changes are irrelevant.
   */
  private async projectInitialRecord(
    record: Readonly<Record<string, unknown>>,
    mode: 'edit' | 'create',
    strict: boolean,
  ): Promise<Readonly<Record<string, unknown>>> {
    const version = this.requestVersion;
    const ledger = this.externalCalculationInvalidations;
    const targets = [...(this.preparedCalculationGraph?.calculations.keys() ?? [])];
    let current = record;
    let selected: readonly string[] | undefined;
    for (;;) {
      const before = new Map(targets.map((target) => [target, ledger?.revisionFor(target) ?? 0]));
      current = await uiEntryProjectRecord(this.entityKey, current, this.expressionDelegate, {
        mode,
        strict,
        expressionContext: this.evaluationContext,
        runtime: this.runtime,
        ...(selected ? { selectedTargets: selected } : {}),
      });
      if (this.disposed || version !== this.requestVersion) return current;
      const snapshot = ledger?.snapshot();
      if (snapshot?.failure != null)
        throw new Error(`Unable to settle Entry calculations: ${snapshot.failure}`);
      selected = targets.filter(
        (target) => (ledger?.revisionFor(target) ?? 0) !== before.get(target),
      );
      if (!selected.length) {
        // All queued changes were included in this baseline. A later mutation
        // will enqueue again through the same subscriber after activation.
        if (snapshot) ledger?.acknowledge(snapshot.revision, snapshot.targets);
        return current;
      }
    }
  }

  /** Only explicit CTX dependencies require reprojecting server-prepared drafts.
   */
  private hasExternalCalculatedDependencies(): boolean {
    return (
      !!this.preparedCalculationGraph &&
      [...this.preparedCalculationGraph.calculations.values()].some(
        (calculation) => calculation.externalPaths.length > 0,
      )
    );
  }

  /** Enable the existing 3B -> scheduler bridge only after strict baseline
   * projection has finished, while loading still blocks Create admission.
   * A synchronous nested CTX mutation during publication is then queued.
   */
  private activateCalculatedEntryBaseline(): void {
    if (this.externalCalculationInvalidations && !this.externalCalculationDispatcher)
      this.registerExternalCalculationDispatcher();
  }

  /** A committed resource change does not constitute a Field edit. */
  invalidateRecords(authorizationChanged = false): void {
    if (this.disposed || !this.resourcePort) return;
    this.catalogueRevision++;
    this.recordInvalidationPending = true;
    if (authorizationChanged) {
      this.relatedGeneration++;
      const { state, data } = this.level;
      const ownedConflict =
        ownedRecordsModified(data.ownedRecords) ||
        Object.values(data.ownedRecords ?? {}).some((resource) => !!resource.collectionItemDraft);
      if (ownedConflict && this.pendingSave) {
        if (this.pendingSave.action === 'recover') this.pendingSave.ownedDraftRetired = true;
        else this.pendingSave = null;
      }
      this.publishOwned(
        {
          ...state,
          fields: Object.fromEntries(
            Object.entries(state.fields).map(([key, field]) => [
              key,
              { ...field, editable: false },
            ]),
          ),
          entry: {
            ...state.entry,
            authorizationRefreshPending: true,
            permissions: {},
            caption: uiEntryCaption(this.entityKey, null, 'EN', this.runtime),
            saveReady: false,
            ...(ownedConflict
              ? {
                  blocked: true,
                  recoveryFailed: true,
                  saveRecoveryAction:
                    this.pendingSave?.action === 'recover'
                      ? ('recover' as const)
                      : ('reload' as const),
                  error:
                    this.pendingSave?.action === 'recover'
                      ? 'Authorization changed. Resolve the original Save before reloading.'
                      : 'Authorization changed. The private record draft cannot be recovered; reload to continue.',
                }
              : {}),
          },
        },
        {
          ...data,
          references: {},
          referenceCatalogueStatus: Object.fromEntries(
            Object.keys(data.references).map((key) => [key, 'unavailable' as const]),
          ),
          relatedCollections: this.refreshCollectionProjections({}, true),
          ownedRecords: unavailableOwnedRecords(data.ownedRecords),
          organizations: {},
        },
      );
      if (this.viewTransition) this.settleUIViewTransition(this.viewTransition);
    }
    this.resumeRecordInvalidation();
  }

  /** A response begun before a newer grant change cannot restore stale presentation. */
  private assertCurrentAuthorizationProjection(revision: number): void {
    if (this.authorizationProjectionSuperseded(revision))
      throw new Error('Authorization changed during record refresh.');
  }

  private authorizationProjectionSuperseded(revision: number): boolean {
    return this.authorizationRefreshPending && revision !== this.catalogueRevision;
  }

  /** The existing native status/child lifecycle wakes deferred work. No
   * timers, polling, synthetic Field changes or parallel calculation engine. */
  resumeRecordInvalidation(): void {
    if (
      this.disposed ||
      !this.recordInvalidationPending ||
      this.recordInvalidationScheduled ||
      this.recordInvalidationRunning
    )
      return;
    this.recordInvalidationScheduled = true;
    queueMicrotask(() => {
      this.recordInvalidationScheduled = false;
      if (
        this.disposed ||
        !this.recordInvalidationPending ||
        this.recordInvalidationRunning ||
        this.host.canRefreshRecords === false
      )
        return;
      const entry = this.level.state.entry;
      if (
        entry.loading ||
        entry.saving ||
        entry.switching ||
        entry.calcsPending ||
        (entry.recoveryFailed &&
          !(
            !this.committedRefreshOwner &&
            (entry.saveRecoveryAction === 'retry' ||
              (entry.saveRecoveryAction === 'reload' && this.level.data.current))
          )) ||
        this.pendingSave ||
        this.viewTransition ||
        this.activatingUIView ||
        this.targetCalculations.size
      )
        return;
      this.recordInvalidationPending = false;
      this.recordInvalidationRunning = true;
      const refresh = this.recordId === 'new' ? this.loadDraft(true) : this.loadRecord(false, true);
      void refresh
        .finally(() => {
          this.recordInvalidationRunning = false;
          this.resumeRecordInvalidation();
        })
        .catch(() => {
          // The existing resource owner handles read errors; disposal wins.
        });
    });
  }

  async load(): Promise<void> {
    await this.loadRecord();
  }

  /** A committed refresh is a read, not a second Save. */
  private async loadRecord(
    afterCommit = false,
    invalidated = false,
    reloadBlockedDraft = false,
  ): Promise<Readonly<Record<string, unknown>> | null> {
    if (
      this.disposed ||
      !this.resourcePort ||
      this.recordId === 'new' ||
      (!invalidated && !reloadBlockedDraft && this.hasOpenCollectionItemDraft()) ||
      this.pendingSave ||
      this.level.state.entry.saving ||
      this.viewTransition ||
      this.activatingUIView
    )
      return null;
    if (
      afterCommit &&
      (!this.committedRefreshOwner ||
        this.committedRefreshOwner.savingUserId !== this.host.savingUserId ||
        this.committedRefreshOwner.savingPlatformId !== this.host.savingPlatformId)
    )
      return null;
    const version = ++this.requestVersion;
    this.setOwned('data.organizations', {});
    const authorizationRevision = this.catalogueRevision;
    const originalDraft = this.level.data.current;
    const entry = this.level.state.entry;
    const preserveDraft =
      invalidated &&
      !!originalDraft &&
      (entry.dirty ||
        this.hasOpenCollectionItemDraft() ||
        (entry.recoveryFailed && entry.saveRecoveryAction === 'reload'));
    const userId = this.host.savingUserId;
    const platformId = this.host.savingPlatformId;
    const owns = () =>
      !this.disposed &&
      version === this.requestVersion &&
      this.host.savingUserId === userId &&
      this.host.savingPlatformId === platformId;
    this.setOwned('state.entry', {
      ...this.level.state.entry,
      loading: true,
      saveReady: false,
      ...(preserveDraft ? {} : { error: null }),
    });

    try {
      const ui = this.runtime
        ? this.runtime.entityUIMetadata(this.entityKey)
        : allSysBOUIMetadata[this.entityKey as keyof typeof allSysBOUIMetadata];
      const selected = [
        ...new Set([
          ...Object.keys(
            ui
              ? (resolveSysBOUIView(ui, this.level.state.entry.uiViewKey).metadata.record
                  .relatedCollections ?? {})
              : {},
          ),
          ...(preserveDraft
            ? Object.entries(this.level.data.relatedCollections ?? {})
                .filter(
                  ([key, collection]) =>
                    collection.pendingRows !== undefined ||
                    this.level.data.collectionItemDraft?.collectionKey === key,
                )
                .map(([key]) => key)
            : []),
        ]),
      ];

      const record = this.readOnlyRecord
        ? { ...this.readOnlyRecord(), __surfaceCapabilities: { read: true } }
        : await this.resourcePort.request<Record<string, unknown>>(
            {
              kind: 'sysbo.entry',
              entityKey: this.entityKey,
              recordId: this.recordId,
              ...(selected.length ? { includeRelated: selected } : {}),
            },
            {
              shouldContinue: () =>
                owns() &&
                this.level.state.entry.loading &&
                this.level.data.current === originalDraft,
              ...(userId ? { expectedUserId: userId } : {}),
            },
          );

      if (!owns()) return null;
      this.assertCurrentAuthorizationProjection(authorizationRevision);
      if (preserveDraft) {
        await this.applyInvalidatedProjection(record, owns, authorizationRevision);
        return null;
      }
      if (
        afterCommit &&
        (record.id !== this.recordId ||
          typeof record[RECORD_SAVING_REVISION] !== 'string' ||
          !record[RECORD_SAVING_REVISION])
      )
        throw new Error('Invalid saved Entry projection.');
      const replayChanged =
        afterCommit &&
        !this.committedRefreshOwner?.command &&
        (this.committedRefreshOwner?.replayChanged === true ||
          record[RECORD_SAVING_REVISION] !== this.recordRevision);
      if (replayChanged && this.committedRefreshOwner)
        this.committedRefreshOwner.replayChanged = true;
      const applied = await this.applyLoadedRecord(
        record,
        version,
        originalDraft,
        owns,
        afterCommit,
        replayChanged,
        invalidated,
        authorizationRevision,
      );
      if (applied) this.committedRefreshOwner = null;
      return applied && !replayChanged ? record : null;
    } catch (error) {
      if (!owns()) return null;
      // A stale denial must not erase a draft after newer authority is published.
      const failure = this.authorizationProjectionSuperseded(authorizationRevision)
        ? new Error('Authorization changed during record refresh.')
        : error;
      if (afterCommit) this.failCommittedRefresh(failure);
      else if (invalidated || (this.authorizationRefreshPending && originalDraft))
        this.failInvalidatedProjection(failure);
      else this.failInitialLoad(failure, 'Entry unavailable.');
      return null;
    }
  }

  /** One authorized record/Field/related baseline for Loading and Saving. */
  private async applyLoadedRecord(
    record: Readonly<Record<string, unknown>>,
    version: number,
    originalDraft: UiEntryLevel['data']['current'],
    owns: () => boolean,
    afterCommit = false,
    replayChanged = false,
    invalidated = false,
    authorizationRevision = this.catalogueRevision,
  ): Promise<boolean> {
    this.assertCurrentAuthorizationProjection(authorizationRevision);
    this.targetCalculations.clear();
    this.failedCalculations.clear();
    this.externalCalculationInvalidations?.reset();
    this.relatedGeneration++;
    this.relatedDefinitions.clear();
    if (!record || typeof record !== 'object' || Array.isArray(record))
      throw new Error('Invalid Entry response.');
    const variants =
      record.imageVariants &&
      typeof record.imageVariants === 'object' &&
      !Array.isArray(record.imageVariants)
        ? (record.imageVariants as Record<string, unknown>)
        : {};
    // API extends the envelope for this GET; its resource metadata is not business data.
    const {
      references: _references,
      imageVariants: _imageVariants,
      __surfaceCapabilities: _capabilities,
      __referenceCatalogueStatus: _catalogueStatus,
      relatedCollections: richRelated,
      ownedRecords: richOwned,
      [RECORD_SAVING_REPLAY_CHANGED]: _replayChanged,
      [RECORD_SAVING_NOTICE]: _saveNotice,
      [UI_ENTRY_SAVE_REFRESH_REQUIRED]: _refreshRequired,
      [RECORD_SAVING_REVISION]: revision,
      ...entityRecord
    } = record;
    void _imageVariants;
    void _replayChanged;
    void _refreshRequired;
    const recordPermissions = this.projectionPermissions(_capabilities);
    // The record GET has already passed API read authorization. If a later
    // record-capability check explicitly revokes read, do not display it.
    if (recordPermissions['read'] === false)
      throw new UiSurfaceResourceFailure(403, 'Entry read permission denied.');
    // Collection update is always false: only this record's API grant may
    // admit the initial edit intent. Explicit view requests remain view.
    const mode =
      this.openingMode === 'edit' && recordPermissions['update'] === true ? 'edit' : 'view';
    const referenceGroups = await this.projectReferenceGroups(_references);
    if (!owns()) return false;
    this.assertCurrentAuthorizationProjection(authorizationRevision);
    const loadedRelated = this.loadedCollections(richRelated, afterCommit || invalidated);

    // The completed explicit reload replaces the old Field owner. Only the
    // in-flight request retained it, so session expiry never destroys drafts.
    if (this.level.data.current !== originalDraft) {
      if (afterCommit) throw new Error('Saved Entry baseline changed during refresh.');
      this.setOwned('state.entry', { ...this.level.state.entry, loading: false });
      return false;
    }
    this.pictureResources.clear();
    this.protectedOperations.clear();
    this.childProtectedOperations.clear();
    if (!afterCommit)
      this.publishOwned(
        {
          ...this.level.state,
          fields: {},
          entry: {
            ...this.level.state.entry,
            loading: true,
            calcsPending: false,
            dirty: false,
            valid: true,
            saveReady: false,
            error: null,
          },
        },
        {
          original: null,
          current: null,
          references: {},
          referenceCatalogueStatus: {},
          imageVariants: {},
          relatedCollections: {},
          history: {},
        },
      );

    const projected = await this.projectInitialRecord(
      entityRecord,
      'edit',
      afterCommit || this.hasExternalCalculatedDependencies(),
    );
    if (!owns()) return false;
    this.assertCurrentAuthorizationProjection(authorizationRevision);

    this.recordRevision = typeof revision === 'string' && revision ? revision : null;
    const original = structuredClone(projected);
    const current = structuredClone(projected);
    const previous = this.level.state.entry;

    const derived = deriveEntryFieldState(
      this.entityKey,
      original,
      current,
      mode,
      recordPermissions,
      entryAvailableOptions(this.entityKey, 'EN', this.runtime),
      this.evaluationContext ?? this.nativePolicy,
      this.level.state.entry.uiViewKey,
      this.runtime,
      referenceGroups,
      this.level.control.invocation.rules,
    );
    const tabs = uiEntryTabs(this.entityKey, 'EN', {
      runtime: this.runtime,
      mode,
      permissions: recordPermissions,
      record: current,
      viewKey: this.level.state.entry.uiViewKey,
      expressionContext: this.evaluationContext ?? this.nativePolicy,
    });
    const activeTab = tabs.some((tab) => tab.id === previous.activeTab)
      ? previous.activeTab
      : (tabs[0]?.id ?? 'general');

    this.activateCalculatedEntryBaseline();

    const committedNotice =
      typeof _saveNotice === 'string'
        ? _saveNotice
        : afterCommit
          ? this.committedRefreshOwner?.notice
          : undefined;
    const saveNotice = replayChanged
      ? [
          'The Save committed, but the record has changed since that submission. The current record is shown.',
          committedNotice,
        ]
          .filter(Boolean)
          .join(' ')
      : (committedNotice ?? this.initialSaveNotice);
    this.initialSaveNotice = null;
    this.publishOwned(
      {
        ...this.level.state,
        embeddedErrors: {},
        fields: derived.fields,
        entry: {
          ...previous,
          authorizationRefreshPending: false,
          activeTab,
          mode,
          recoveryFailed: false,
          saveRecoveryAction: null,
          saveNotice,
          permissions: recordPermissions,
          caption: uiEntryCaption(this.entityKey, current, 'EN', this.runtime),
          dirty: derived.aggregate.dirty,
          valid: derived.aggregate.valid,
          blocked: derived.aggregate.blocked,
          saveReady: false,
          saving: false,
          calcsPending: false,
          loading: false,
          error: null,
        },
      },
      {
        original,
        current,
        references: referenceGroups,
        imageVariants: variants,
        relatedCollections: loadedRelated,
        ownedRecords: this.loadedOwnedRecords(richOwned),
        organizations: {},
        history: {},
        referenceCatalogueStatus: this.catalogueStatus(_catalogueStatus),
      },
    );

    if (!owns()) return false;
    // CTX owns the published snapshot, not the pre-publication projection.
    // Capture that identity for session continuation of dependent reads.
    const published = this.level.data.current;
    if (!published) throw new Error('Entry baseline was not published.');
    this.relatedDefinitions = this.relatedDefinitionsFor(tabs, this.level.state.entry.uiViewKey);
    // A record-dependent view may reveal a collection that was not statically
    // discoverable before the owner arrived. Fetch ONLY genuinely missing keys.
    void this.loadRelatedCollections(version, published, tabs, true);
    void this.loadActiveOrganization();
    if (this.readOnlyRecord) {
      // Cached read-only projections have no candidate catalogue. Fetch only
      // selected reference captions, after the record is available.
      const stillOwns = () => owns() && this.level.data.current === published;
      void this.refreshDraftReferences(record, stillOwns)
        .then((references) => {
          if (stillOwns()) this.setOwned('data.references', references);
        })
        .catch(() => {
          // The selected reference ID remains visible without its caption.
        });
    }
    // Loading derived this new baseline under the latest CTX policy;
    // it has no prior editable Field transition to replay. Preserve ledger
    // invalidations separately, without a duplicate presentation publication.
    this.externalRefreshPending = false;
    this.externalPresentationSignature = this.currentPresentationSignature();
    this.flushExternalCalculationInvalidations();
    return true;
  }
  private projectionPermissions(raw: unknown): Record<string, boolean> {
    return raw && typeof raw === 'object' && !Array.isArray(raw)
      ? Object.fromEntries(
          Object.entries(raw).filter(
            (entry): entry is [string, boolean] => typeof entry[1] === 'boolean',
          ),
        )
      : {};
  }

  /** The same authorized display projection for initial, committed and
   * invalidated references. Candidate authority still belongs to reference-choice. */
  private async projectReferenceGroups(raw: unknown): Promise<UiRelatedRecords> {
    const groups: Record<string, readonly Readonly<Record<string, unknown>>[]> = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return groups;
    for (const [key, rows] of Object.entries(raw)) {
      if (Array.isArray(rows))
        groups[key] = await Promise.all(
          rows
            .filter(
              (row): row is Record<string, unknown> =>
                !!row && typeof row === 'object' && !Array.isArray(row),
            )
            .map(async (row) =>
              uiEntryProjectRecord(key, row, undefined, {
                // Reference resources already contain projected display values.
                // Only fill missing calculations; a compact projection may not
                // contain the inputs needed to recalculate its existing name.
                inputFields: Object.keys(row),
                expressionContext: this.evaluationContext,
                runtime: this.runtime,
              }).catch(() => row),
            ),
        );
    }
    return groups;
  }

  private loadedCollections(
    raw: unknown,
    preservePresentation: boolean,
  ): NonNullable<UiEntryLevel['data']['relatedCollections']> {
    const loaded = { ...this.decodeRelatedCollections(raw) };
    for (const [key, collection] of Object.entries(loaded)) {
      const previous = this.level.data.relatedCollections?.[key];
      if (!previous) continue;
      const pageSize = previous.pageSize ?? collection.pageSize ?? 10;
      loaded[key] = {
        ...collection,
        ...(previous.nextItemSequence === undefined
          ? {}
          : { nextItemSequence: previous.nextItemSequence }),
        ...(preservePresentation
          ? {
              viewKey: previous.viewKey ?? collection.viewKey,
              pageSize,
              page: Math.min(
                previous.page ?? 1,
                Math.max(1, Math.ceil(collection.rows.length / pageSize)),
              ),
              sortField: previous.sortField,
              sortDirection: previous.sortDirection,
            }
          : {}),
      };
    }
    return loaded;
  }

  /** Resolve selected draft references absent from a bounded catalogue. These
   * are display-only reads through the existing authenticated resource port;
   * direct-read authority is NEVER converted into selection availability. */
  private async refreshDraftReferences(
    record: Readonly<Record<string, unknown>>,
    owns: () => boolean,
    draft = this.level.data.current,
  ): Promise<UiRelatedRecords> {
    const groups = { ...(await this.projectReferenceGroups(record.references)) };
    if (!owns()) return groups;
    const metadata =
      this.runtime?.entityMetadata(this.entityKey) ??
      (!this.runtime ? allSysBOMetadata[this.entityKey as keyof typeof allSysBOMetadata] : null);
    const missing = new Map<string, Set<string>>();
    if (draft && metadata)
      for (const [field, definition] of Object.entries(metadata.fieldDefinition)) {
        const id = draft[field];
        if (
          definition.type !== 'reference' ||
          definition.sensitive ||
          typeof id !== 'string' ||
          !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
        )
          continue;
        const target =
          relationshipForField(metadata, field)?.relationship.references.objectKey ??
          definition.inverseRelationship?.objectKey;
        if (
          !target ||
          groups[target]?.some((row) => String(row.id).toLowerCase() === id.toLowerCase())
        )
          continue;
        const ids = missing.get(target) ?? new Set<string>();
        ids.add(id.toLowerCase());
        missing.set(target, ids);
      }
    if (!missing.size) return groups;
    try {
      const rows = await this.resourcePort!.request<
        Record<string, Record<string, Record<string, unknown>>>
      >(
        {
          kind: 'sysbo.references',
          targets: [...missing].map(([entityKey, ids]) => ({ entityKey, ids: [...ids] })),
        },
        { shouldContinue: owns, expectedUserId: this.resourceUserId ?? undefined },
      );
      if (!owns()) return groups;
      for (const [key, ids] of missing) {
        const resolved: Record<string, unknown>[] = [];
        for (const id of ids) {
          const row = rows?.[key]?.[id];
          if (!row || String(row.id).toLowerCase() !== id) continue;
          const display = { ...row };
          delete display.__referenceFieldAvailability;
          delete display.__referenceFieldDisabledReason;
          resolved.push(display);
        }
        if (resolved.length) groups[key] = [...(groups[key] ?? []), ...resolved];
      }
    } catch {
      // A missing caption does not authorize or change a selected draft value.
    }
    return groups;
  }

  /** Keep original/current, history, staged bytes/operations and the revision
   * exactly as loaded. Only authorized resource projections may be refreshed.
   * A changed revision uses the existing explicit conflict recovery action. */
  private async applyInvalidatedProjection(
    record: Readonly<Record<string, unknown>>,
    owns: () => boolean,
    authorizationRevision: number,
  ): Promise<void> {
    if (!record || typeof record !== 'object' || Array.isArray(record))
      throw new Error('Invalid Entry refresh response.');
    const creating = this.recordId === 'new';
    const permissions = this.projectionPermissions(record.__surfaceCapabilities);
    if (!creating && permissions.read === false)
      throw new UiSurfaceResourceFailure(403, 'Entry read permission denied.');
    if (
      !creating &&
      (record.id !== this.recordId || typeof record[RECORD_SAVING_REVISION] !== 'string')
    )
      throw new Error('Invalid refreshed Entry identity.');
    const references = await this.refreshDraftReferences(record, owns);
    if (!owns()) return;
    this.assertCurrentAuthorizationProjection(authorizationRevision);
    const { state, data } = this.level;
    if (!data.original || !data.current) return;
    const changed = !creating && record[RECORD_SAVING_REVISION] !== this.recordRevision;
    const writeDenied = creating
      ? permissions.create !== true
      : state.entry.mode === 'edit' && permissions.update !== true;
    const refreshedCollections = this.loadedCollections(record.relatedCollections, true);
    const refreshedOwned = this.loadedOwnedRecords(record.ownedRecords);
    const { resources: owned, conflict: ownedConflict } = this.refreshOwnedRecordProjections(
      refreshedOwned,
      writeDenied,
    );
    const previousCollections = data.relatedCollections ?? {};
    const staged = (key: string) =>
      previousCollections[key]?.pendingRows !== undefined ||
      data.collectionItemDraft?.collectionKey === key;
    const collectionWriteDenied = Object.entries(previousCollections).some(
      ([key, collection]) =>
        staged(key) &&
        collection.writeAllowed !== undefined &&
        refreshedCollections[key]?.writeAllowed !== true,
    );
    const collectionChanged = Object.entries(previousCollections).some(([key, collection]) => {
      if (!staged(key)) return false;
      const refreshed = refreshedCollections[key];
      return (
        !refreshed?.complete ||
        !!refreshed.error ||
        !equivalentCalculatedValue(collection.draftBaselineRows ?? collection.rows, refreshed.rows)
      );
    });
    const retrying = state.entry.saveRecoveryAction === 'retry';
    const conflict =
      changed ||
      writeDenied ||
      collectionWriteDenied ||
      collectionChanged ||
      ownedConflict ||
      (state.entry.recoveryFailed === true && !retrying);
    // Never use retained draft evidence as an authorized read projection. Even
    // a conflicted Entry must display only the newly authorized collection rows.
    const related = this.refreshCollectionProjections(refreshedCollections, conflict);
    this.relatedGeneration++;
    this.publishOwned(
      {
        ...state,
        entry: {
          ...state.entry,
          authorizationRefreshPending: false,
          caption: uiEntryCaption(this.entityKey, creating ? null : record, 'EN', this.runtime),
          loading: false,
          permissions,
          ...(writeDenied && !creating ? { mode: 'view' as const } : {}),
          ...(conflict
            ? {
                blocked: true,
                recoveryFailed: true,
                saveRecoveryAction: 'reload' as const,
                error: ownedConflict
                  ? 'The private record draft cannot be recovered. Reload to continue.'
                  : writeDenied || collectionWriteDenied
                    ? 'Save permission changed. Your draft is retained; reload to continue.'
                    : state.entry.recoveryFailed && !retrying && state.entry.error
                      ? state.entry.error
                      : 'The record changed in another Entry. Your draft is retained; reload to continue.',
              }
            : retrying
              ? { recoveryFailed: false, saveRecoveryAction: null, error: null, saveNotice: null }
              : {}),
          saveReady: false,
        },
      },
      {
        ...data,
        references,
        referenceCatalogueStatus: this.catalogueStatus(record.__referenceCatalogueStatus),
        relatedCollections: related,
        ownedRecords: owned,
      },
    );
    if (!owns()) return;
    this.publishEdited(data.original, data.current);
    if (conflict) return;
    if (!creating) {
      const tabs = uiEntryTabs(this.entityKey, 'EN', {
        runtime: this.runtime,
        mode: this.level.state.entry.mode,
        permissions,
        record: data.current,
        viewKey: this.level.state.entry.uiViewKey,
        expressionContext: this.evaluationContext ?? this.nativePolicy,
      });
      // The rich read includes declared collections. Only view-dependent
      // omissions need the existing individual collection resource.
      const received = this.decodeRelatedCollections(record.relatedCollections);
      for (const key of this.relatedDefinitionsFor(tabs, this.level.state.entry.uiViewKey).keys())
        if (
          !Object.hasOwn(received, key) &&
          related[key]?.pendingRows === undefined &&
          data.collectionItemDraft?.collectionKey !== key
        )
          void this.loadRelatedCollections(this.requestVersion, data.current, tabs, false, key);
    }
    this.externalRefreshPending = false;
    this.externalPresentationSignature = this.currentPresentationSignature();
    this.flushExternalCalculationInvalidations();
  }

  /** Keep staged private edits only over an identical, freshly authorized
   * baseline. Never merge an older private projection into a revoked grant. */
  private refreshOwnedRecordProjections(
    refreshed: UiOwnedRecordResources,
    writeDenied: boolean,
  ): { resources: UiOwnedRecordResources; conflict: boolean } {
    const resources = { ...refreshed };
    let conflict = false;
    for (const [key, previous] of Object.entries(this.level.data.ownedRecords ?? {})) {
      if (!ownedRecordModified(previous) && !previous.collectionItemDraft) continue;
      const next = refreshed[key];
      const binding = this.ownedBinding(key);
      if (
        writeDenied ||
        !binding ||
        next?.status !== 'ready' ||
        !next.writeAllowed ||
        previous.entityKey !== next.entityKey ||
        !equivalentCalculatedValue(previous.original, next.original)
      ) {
        conflict = true;
        continue;
      }
      const baseline = previous.relatedCollections;
      const projected = next.relatedCollections;
      const keys = Object.keys(baseline);
      const expected = [...this.ownedCollections(binding).keys()];
      if (
        keys.length !== expected.length ||
        expected.some((child) => !Object.hasOwn(baseline, child)) ||
        (previous.original !== null && Object.keys(projected).length !== keys.length) ||
        keys.some((child) => {
          const old = baseline[child];
          const fresh = projected[child];
          return (
            !old.complete ||
            !!old.error ||
            (previous.original === null
              ? old.rows.length !== 0
              : !fresh?.complete ||
                !!fresh.error ||
                !fresh.writeAllowed ||
                !equivalentCalculatedValue(old.rows, fresh.rows))
          );
        })
      ) {
        conflict = true;
        continue;
      }
      resources[key] = {
        ...next,
        current: previous.current,
        ...(previous.collectionItemDraft
          ? { collectionItemDraft: previous.collectionItemDraft }
          : {}),
        relatedCollections:
          previous.original === null
            ? baseline
            : Object.fromEntries(
                keys.map((child) => [child, { ...baseline[child], ...projected[child] }]),
              ),
      };
    }
    return { resources, conflict };
  }

  /** Refresh presentation and retain staged evidence independently. An omitted
   * or failed read has no authorized rows; a blocked draft is never rebased. */
  private refreshCollectionProjections(
    refreshed: NonNullable<UiEntryLevel['data']['relatedCollections']>,
    blocked: boolean,
  ): NonNullable<UiEntryLevel['data']['relatedCollections']> {
    const { data } = this.level;
    const previousCollections = data.relatedCollections ?? {};
    const result: Record<string, NonNullable<UiEntryLevel['data']['relatedCollections']>[string]> =
      {};
    for (const key of new Set([...Object.keys(previousCollections), ...Object.keys(refreshed)])) {
      const previous = previousCollections[key];
      const staged =
        previous?.pendingRows !== undefined || data.collectionItemDraft?.collectionKey === key;
      const current: NonNullable<UiEntryLevel['data']['relatedCollections']>[string] = refreshed[
        key
      ] ?? {
        rows: [],
        references: {},
        loading: false,
        error: 'Related collection refresh unavailable.',
        retryable: true,
        total: null,
        complete: false,
        viewKey: previous?.viewKey,
        page: 1,
        pageSize: previous?.pageSize,
        sortField: previous?.sortField,
        sortDirection: previous?.sortDirection,
      };
      result[key] = {
        ...current,
        ...(previous?.writeAllowed !== undefined || current.writeAllowed !== undefined
          ? { writeAllowed: !blocked && current.writeAllowed === true }
          : {}),
        ...(previous?.pendingRows === undefined ? {} : { pendingRows: previous.pendingRows }),
        ...(previous?.pendingRowKeys === undefined
          ? {}
          : { pendingRowKeys: previous.pendingRowKeys }),
        ...(previous?.nextItemSequence === undefined
          ? {}
          : { nextItemSequence: previous.nextItemSequence }),
        ...(staged && blocked
          ? { draftBaselineRows: previous?.draftBaselineRows ?? previous?.rows ?? [] }
          : {}),
      };
    }
    return result;
  }

  private failInvalidatedProjection(error: unknown): void {
    const denied =
      error instanceof UiSurfaceResourceFailure &&
      !error.recoverableSessionExpiry &&
      (error.status === 403 || error.status === 404);
    if (denied && this.recordId !== 'new') {
      this.failInitialLoad(error, 'Entry unavailable.');
      return;
    }
    const { state, data } = this.level;
    const privateDraftLost =
      denied &&
      (ownedRecordsModified(data.ownedRecords) ||
        Object.values(data.ownedRecords ?? {}).some((resource) => !!resource.collectionItemDraft));
    this.relatedGeneration++;
    const related = this.refreshCollectionProjections({}, true);
    // A transient read failure is not a permission denial or a draft conflict.
    // Retry the authorized read without discarding the draft or replaying a Save.
    const keepConflict = state.entry.recoveryFailed && state.entry.saveRecoveryAction !== 'retry';
    this.publishOwned(
      {
        ...state,
        entry: {
          ...state.entry,
          loading: false,
          saveReady: false,
          ...(denied
            ? {
                permissions: { create: false },
                blocked: true,
                recoveryFailed: true,
                saveRecoveryAction: 'reload' as const,
                error: privateDraftLost
                  ? 'Create permission changed. The private record draft cannot be recovered; reload to continue.'
                  : 'Create permission changed. Your draft is retained.',
              }
            : keepConflict
              ? {}
              : {
                  blocked: true,
                  recoveryFailed: true,
                  saveRecoveryAction: 'retry' as const,
                  error: 'Record refresh unavailable. Retry the refresh to continue.',
                }),
        },
      },
      {
        ...data,
        references: {},
        referenceCatalogueStatus: Object.fromEntries(
          Object.keys(data.references).map((key) => [key, 'unavailable' as const]),
        ),
        relatedCollections: related,
        ownedRecords:
          denied || this.authorizationRefreshPending
            ? unavailableOwnedRecords(data.ownedRecords, denied ? 'forbidden' : 'unavailable')
            : data.ownedRecords,
      },
    );
    if (!denied && data.original && data.current) this.publishEdited(data.original, data.current);
  }

  private ownedMetadata(entityKey: string): SysBOMetadata<SysBOEntity> | null {
    return (
      this.runtime
        ? this.runtime.entityMetadata(entityKey)
        : allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata]
    ) as SysBOMetadata<SysBOEntity> | null;
  }

  private loadedOwnedRecords(raw: unknown): UiOwnedRecordResources {
    return decodeOwnedRecordResources(
      this.entityKey,
      raw,
      (key) => this.ownedMetadata(key),
      (binding, value, present) => {
        const definitions = this.ownedCollections(binding);
        const collections = this.decodeRelatedCollections(
          value,
          (key) => definitions.get(key)?.definition ?? null,
        );
        if (
          present &&
          (Object.keys(collections).length !== definitions.size ||
            [...definitions.keys()].some((key) => !Object.hasOwn(collections, key)))
        )
          throw new Error('Private collection projection is incomplete.');
        return collections;
      },
    );
  }

  private ownedBinding(key: string) {
    return resolveOwnedRecordBinding(this.entityKey, key, (entity) => this.ownedMetadata(entity));
  }

  private ownedCollections(
    binding: NonNullable<ReturnType<UiEntryContentRuntime['ownedBinding']>>,
  ) {
    const entityKey = binding.target.key;
    const ui = this.runtime
      ? this.runtime.entityUIMetadata(entityKey)
      : allSysBOUIMetadata[entityKey as keyof typeof allSysBOUIMetadata];
    return ownedRecordCollections(binding, ui, (entity) => this.ownedMetadata(entity));
  }

  private writableOwnedRecord(key: string) {
    const binding = this.ownedBinding(key);
    const resource = this.level.data.ownedRecords?.[key];
    return this.canStageEntryMutation() &&
      binding &&
      resource?.status === 'ready' &&
      resource.entityKey === binding.target.key &&
      resource.writeAllowed
      ? { binding, resource }
      : null;
  }

  /** The component uses this admitted scope rather than opening a nested Entry.
   * The same Field policy determines visibility, editability and validity. */
  ownedRecordFields(key: string): UiEntryFieldsState {
    const resource = this.level.data.ownedRecords?.[key];
    const binding = this.ownedBinding(key);
    if (
      this.authorizationRefreshPending ||
      !resource ||
      !binding ||
      resource.entityKey !== binding.target.key
    )
      return {};
    return (
      ownedRecordFieldState(
        binding,
        {
          ...resource,
          writeAllowed: !!this.writableOwnedRecord(key),
        },
        this.runtime,
      )?.fields ?? {}
    );
  }

  private publishOwnedRecord(key: string, resource: UiOwnedRecordResource): void {
    this.setOwned('data.ownedRecords', { ...this.level.data.ownedRecords, [key]: resource });
    const { original, current } = this.level.data;
    if (original && current) this.publishEdited(original, current, undefined, true);
  }

  /** Presentation capability for presence controls; the mutation rechecks it. */
  canSetOwnedRecordPresent(key: string): boolean {
    return !!this.writableOwnedRecord(key) && !this.hasOpenCollectionItemDraft();
  }

  /** Presence is lifecycle intent, never a user-written database ID.
   * Turning a saved record off discards child edits but retains the authorized
   * baseline for cancellation. Turning it back on cancels that removal. */
  setOwnedRecordPresent(key: string, present: boolean): boolean {
    const scope = this.writableOwnedRecord(key);
    if (!scope || this.hasOpenCollectionItemDraft()) return false;
    const { binding, resource } = scope;
    if (present === (resource.current !== null)) return true;
    const reset = resetOwnedRecord(resource);
    if (!present) {
      this.publishOwnedRecord(key, { ...reset, current: null });
      return true;
    }
    if (resource.original) {
      this.publishOwnedRecord(key, reset);
      return true;
    }
    let next: UiOwnedRecordResource;
    try {
      const current = initializeOwnedRecord(binding);
      // A genuinely new private record has no persisted children. Derive
      // complete empty memberships from the admitted collection declarations.
      const relatedCollections = Object.fromEntries(
        [...this.ownedCollections(binding)].map(([collectionKey, { definition }]) => [
          collectionKey,
          {
            rows: [],
            references: {},
            loading: false,
            error: null,
            total: 0,
            complete: true,
            writeAllowed: true,
            viewKey: definition.relatedListView,
          },
        ]),
      );
      next = { ...reset, current, relatedCollections };
    } catch {
      return false;
    }
    this.publishOwnedRecord(key, next);
    return true;
  }

  setOwnedRecordField(key: string, field: string, value: unknown): boolean {
    const scope = this.writableOwnedRecord(key);
    if (!scope || this.hasOpenCollectionItemDraft()) return false;
    const next = editOwnedRecordField(scope.binding, scope.resource, field, value, this.runtime);
    if (!next) return false;
    if (next !== scope.resource) this.publishOwnedRecord(key, next);
    return true;
  }

  cancelOwnedRecordChanges(key: string): boolean {
    const scope = this.writableOwnedRecord(key);
    if (!scope || this.hasOpenCollectionItemDraft()) return false;
    this.publishOwnedRecord(key, resetOwnedRecord(scope.resource));
    return true;
  }

  private ownedRecordDraftsValid(): boolean {
    return Object.entries(this.level.data.ownedRecords ?? {}).every(([key, resource]) => {
      if (!ownedRecordModified(resource)) return true;
      if (!resource.writeAllowed || resource.status !== 'ready') return false;
      const binding = this.ownedBinding(key);
      if (!binding) return false;
      if (resource.current === null) return true;
      return (
        ownedRecordFieldState(binding, resource, this.runtime)?.aggregate.valid === true &&
        Object.values(resource.relatedCollections).every(
          (collection) =>
            collection.complete &&
            !collection.error &&
            !collection.loading &&
            collection.draftBaselineRows === undefined &&
            (collection.pendingRows === undefined || collection.writeAllowed === true),
        )
      );
    });
  }

  private decodeRelatedCollections(
    richRelated: unknown,
    scopedDefinition?: (key: string) => SysBOUIRelatedCollectionMetadata | null,
  ): NonNullable<UiEntryLevel['data']['relatedCollections']> {
    const loadedRelated: Record<
      string,
      NonNullable<UiEntryLevel['data']['relatedCollections']>[string]
    > = {};
    if (richRelated && typeof richRelated === 'object' && !Array.isArray(richRelated)) {
      for (const [key, value] of Object.entries(richRelated)) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
        const resource = value as Record<string, unknown>;
        const rows = Array.isArray(resource.rows)
          ? resource.rows.filter(
              (row): row is Record<string, unknown> =>
                !!row && typeof row === 'object' && !Array.isArray(row),
            )
          : [];
        const definition = scopedDefinition
          ? scopedDefinition(key)
          : uiEntryRelatedCollection(
              this.entityKey,
              key,
              this.level.state.entry.uiViewKey,
              this.runtime,
            );
        if (scopedDefinition && !definition) continue;
        const collectionReferences: Record<string, readonly Readonly<Record<string, unknown>>[]> =
          {};
        if (
          resource.references &&
          typeof resource.references === 'object' &&
          !Array.isArray(resource.references)
        ) {
          for (const [entity, references] of Object.entries(resource.references)) {
            if (Array.isArray(references)) {
              collectionReferences[entity] = references.filter(
                (row): row is Record<string, unknown> =>
                  !!row && typeof row === 'object' && !Array.isArray(row),
              );
            }
          }
        }
        const unavailable =
          (typeof resource.error === 'string' && !!resource.error) ||
          !Array.isArray(resource.rows) ||
          resource.rows.length !== rows.length ||
          resource.complete !== true ||
          resource.total !== rows.length ||
          (definition?.entityKey === 'user-platform-permissions' && !isPermissionReportRows(rows));
        loadedRelated[key] = {
          // A resource error conveys no authorized projection, even if its
          // envelope unexpectedly contains rows or references.
          rows: unavailable ? [] : rows,
          references: unavailable ? {} : collectionReferences,
          loading: false,
          error:
            typeof resource.error === 'string' && resource.error
              ? resource.error
              : unavailable
                ? 'Incomplete related collection response.'
                : null,
          errorCode:
            resource.errorCode === 'COLLECTION_TOO_LARGE' ||
            resource.errorCode === 'COLLECTION_UNAVAILABLE'
              ? resource.errorCode
              : undefined,
          retryable: typeof resource.retryable === 'boolean' ? resource.retryable : true,
          total: unavailable ? null : rows.length,
          complete: !unavailable,
          ...(typeof resource.writeAllowed === 'boolean'
            ? { writeAllowed: !unavailable && resource.writeAllowed }
            : {}),
          viewKey: definition?.relatedListView,
          page: 1,
          pageSize: 10,
        };
      }
    }
    return loadedRelated;
  }

  /** Load only missing (or retried) complete collections. The API owns
   * relationship authorization; local List owns pagination and sorting. */
  private async loadRelatedCollections(
    version: number,
    record: Readonly<Record<string, unknown>>,
    tabs: readonly ReturnType<typeof uiEntryTabs>[number][],
    onlyMissing = true,
    retryKey?: string,
  ): Promise<void> {
    if (!this.resourcePort || this.authorizationRefreshPending) return;
    const viewKey = this.level.state.entry.uiViewKey;
    const generation = this.relatedGeneration;
    const refreshTokens = new Map(this.relatedRefreshTokens);
    const desired = this.relatedDefinitionsFor(tabs, viewKey);
    this.relatedDefinitions = desired;
    const definitions = [...desired.keys()]
      .filter(
        (key) =>
          (!retryKey || key === retryKey) &&
          this.level.data.relatedCollections?.[key]?.pendingRows === undefined &&
          this.level.data.collectionItemDraft?.collectionKey !== key &&
          (!onlyMissing || !Object.hasOwn(this.level.data.relatedCollections ?? {}, key)),
      )
      .flatMap((key) => {
        const definition = uiEntryRelatedCollection(this.entityKey, key, viewKey, this.runtime);
        return definition ? [{ key, definition }] : [];
      });
    if (!definitions.length) return;
    this.setOwned('data.relatedCollections', {
      ...this.level.data.relatedCollections,
      ...Object.fromEntries(
        definitions.map(({ key, definition }) => [
          key,
          {
            rows: this.level.data.relatedCollections?.[key]?.rows ?? [],
            references: this.level.data.relatedCollections?.[key]?.references ?? {},
            loading: true,
            error: null,
            errorCode: undefined,
            retryable: undefined,
            total: this.level.data.relatedCollections?.[key]?.total ?? null,
            complete: this.level.data.relatedCollections?.[key]?.complete ?? false,
            nextItemSequence: this.level.data.relatedCollections?.[key]?.nextItemSequence,
            page: this.level.data.relatedCollections?.[key]?.page ?? 1,
            pageSize: this.level.data.relatedCollections?.[key]?.pageSize ?? 10,
            sortField: this.level.data.relatedCollections?.[key]?.sortField,
            sortDirection: this.level.data.relatedCollections?.[key]?.sortDirection,
            viewKey:
              this.level.data.relatedCollections?.[key]?.viewKey ?? definition.relatedListView,
          },
        ]),
      ),
    });
    await Promise.all(
      definitions.map(async ({ key, definition }) => {
        let result: NonNullable<UiEntryLevel['data']['relatedCollections']>[string];
        try {
          const response = await this.resourcePort!.request<Record<string, unknown>>(
            {
              kind: 'sysbo.related',
              entityKey: this.entityKey,
              recordId: this.recordId,
              collectionKey: key,
            },
            {
              shouldContinue: () =>
                !this.disposed &&
                version === this.requestVersion &&
                generation === this.relatedGeneration &&
                this.level.state.entry.uiViewKey === viewKey &&
                (refreshTokens.get(key) ?? 0) === (this.relatedRefreshTokens.get(key) ?? 0) &&
                this.level.data.current === record,
              expectedUserId: this.resourceUserId ?? undefined,
            },
          );
          if (
            this.disposed ||
            version !== this.requestVersion ||
            generation !== this.relatedGeneration
          )
            return;
          const previous = this.level.data.relatedCollections?.[key];
          if (typeof response.error === 'string' && response.error) {
            result = {
              rows: [],
              references: {},
              loading: false,
              error: response.error,
              errorCode:
                response.errorCode === 'COLLECTION_TOO_LARGE'
                  ? 'COLLECTION_TOO_LARGE'
                  : 'COLLECTION_UNAVAILABLE',
              retryable: response.retryable !== false,
              total: null,
              complete: false,
              page: 1,
              pageSize: previous?.pageSize ?? 10,
              sortField: previous?.sortField,
              sortDirection: previous?.sortDirection,
              viewKey: previous?.viewKey ?? definition.relatedListView,
            };
          } else {
            if (
              !Array.isArray(response.rows) ||
              (response.total !== null && typeof response.total !== 'number') ||
              response.complete !== true ||
              response.total !== response.rows.length
            )
              throw new Error('Invalid related collection response.');
            const rows = response.rows.map((row) => {
              if (!row || typeof row !== 'object' || Array.isArray(row))
                throw new Error('Invalid related collection row.');
              return row as Record<string, unknown>;
            });
            if (
              definition.entityKey === 'user-platform-permissions' &&
              !isPermissionReportRows(rows)
            )
              throw new Error('Invalid permission report.');
            const references =
              response.references &&
              typeof response.references === 'object' &&
              !Array.isArray(response.references)
                ? (response.references as Record<
                    string,
                    readonly Readonly<Record<string, unknown>>[]
                  >)
                : {};
            const pageSize = previous?.pageSize ?? 10;
            result = {
              rows,
              references,
              loading: false,
              error: null,
              errorCode: undefined,
              retryable: undefined,
              total: typeof response.total === 'number' ? response.total : null,
              complete: response.complete,
              ...(typeof response.writeAllowed === 'boolean'
                ? { writeAllowed: response.writeAllowed }
                : {}),
              page: Math.min(previous?.page ?? 1, Math.max(1, Math.ceil(rows.length / pageSize))),
              pageSize,
              sortField: previous?.sortField,
              sortDirection: previous?.sortDirection,
              viewKey: previous?.viewKey ?? definition.relatedListView,
            };
          }
        } catch (error) {
          if (
            this.disposed ||
            version !== this.requestVersion ||
            generation !== this.relatedGeneration
          )
            return;
          const previous = this.level.data.relatedCollections?.[key];
          const accessDenied =
            error instanceof UiSurfaceResourceFailure &&
            !error.recoverableSessionExpiry &&
            (error.status === 401 || error.status === 403);
          result = {
            rows: [],
            references: {},
            loading: false,
            total: null,
            complete: false,
            page: 1,
            pageSize: previous?.pageSize ?? 10,
            sortField: previous?.sortField,
            sortDirection: previous?.sortDirection,
            error: error instanceof Error ? error.message : 'Collection unavailable.',
            errorCode: 'COLLECTION_UNAVAILABLE',
            retryable: !accessDenied,
            viewKey: previous?.viewKey ?? definition.relatedListView,
          };
        }
        if (
          this.disposed ||
          version !== this.requestVersion ||
          generation !== this.relatedGeneration ||
          (refreshTokens.get(key) ?? 0) !== (this.relatedRefreshTokens.get(key) ?? 0) ||
          this.level.state.entry.uiViewKey !== viewKey ||
          String(this.level.data.current?.id ?? '') !== String(record.id ?? '')
        )
          return;
        const nextItemSequence = this.level.data.relatedCollections?.[key]?.nextItemSequence;
        this.setOwned(`data.relatedCollections.${key}`, {
          ...result,
          ...(nextItemSequence === undefined ? {} : { nextItemSequence }),
        });
      }),
    );
  }

  /** Retry one failed collection without touching its owner or siblings. */
  retryRelated(key: string): void {
    if (
      this.disposed ||
      this.level.state.entry.loading ||
      this.level.state.entry.switching ||
      !this.level.data.current ||
      !this.level.data.relatedCollections?.[key]?.error ||
      this.level.data.relatedCollections?.[key]?.retryable === false
    )
      return;
    const tabs = uiEntryTabs(this.entityKey, 'EN', {
      runtime: this.runtime,
      mode: this.level.state.entry.mode,
      permissions: this.level.state.entry.permissions,
      record: this.level.data.current,
      viewKey: this.level.state.entry.uiViewKey,
      expressionContext: this.evaluationContext ?? this.nativePolicy,
    });
    void this.loadRelatedCollections(
      this.requestVersion,
      this.level.data.current,
      tabs,
      false,
      key,
    );
  }

  /** Refresh a complete collection without reloading the owning Entry. */
  refreshRelated(key: string): void {
    if (
      this.disposed ||
      this.level.state.entry.loading ||
      this.level.state.entry.switching ||
      !this.level.data.current ||
      !this.level.data.relatedCollections?.[key] ||
      this.level.data.relatedCollections[key]?.pendingRows !== undefined ||
      this.level.data.collectionItemDraft?.collectionKey === key ||
      this.level.state.entry.saving
    )
      return;
    this.relatedRefreshTokens.set(key, (this.relatedRefreshTokens.get(key) ?? 0) + 1);
    const record = this.level.data.current;
    const tabs = uiEntryTabs(this.entityKey, 'EN', {
      runtime: this.runtime,
      mode: this.level.state.entry.mode,
      permissions: this.level.state.entry.permissions,
      record,
      viewKey: this.level.state.entry.uiViewKey,
      expressionContext: this.evaluationContext ?? this.nativePolicy,
    });
    void this.loadRelatedCollections(this.requestVersion, record, tabs, false, key);
  }

  private pendingProtectedOperationCount(): number {
    let count = this.protectedOperations.size;
    for (const children of this.childProtectedOperations.values())
      for (const operations of children.values()) count += Object.keys(operations).length;
    return count;
  }

  private collectionWritesBlocked(): boolean {
    return Object.values(this.level.data.relatedCollections ?? {}).some(
      (collection) =>
        collection.pendingRows !== undefined &&
        (collection.writeAllowed === false || collection.draftBaselineRows !== undefined),
    );
  }

  private hasPendingSaveIntents(): boolean {
    return (
      this.protectedOperations.size > 0 ||
      ownedRecordsModified(this.level.data.ownedRecords) ||
      collectionItemDraftModified(this.level.data.collectionItemDraft) ||
      Object.values(this.level.data.relatedCollections ?? {}).some(
        (item) => item.pendingRows !== undefined,
      )
    );
  }

  /** Private transient workflow state, for restoring controls after a presentation remount. */
  getRecordSavingOperation(
    key: string,
  ): Readonly<{ input: Readonly<Record<string, unknown>>; ready: boolean }> | undefined {
    const operation = this.protectedOperations.get(key);
    return operation ? structuredClone(operation) : undefined;
  }

  /** Domain components stage metadata-declared operations in private owner state. */
  setRecordSavingOperation(
    key: string,
    input: Readonly<Record<string, unknown>> | null,
    ready = true,
  ): boolean {
    const { state, data } = this.level;
    const entry = state.entry;
    if (
      this.disposed ||
      !data.original ||
      !data.current ||
      !this.host.canEdit ||
      this.authorizationRefreshPending ||
      entry.saving ||
      entry.loading ||
      entry.switching ||
      entry.recoveryFailed ||
      entry.mode === 'view' ||
      this.activatingUIView ||
      (entry.mode === 'create'
        ? this.host.canCommit === false || !entry.permissions.create
        : !this.host.canUpdate || !entry.permissions.update || !this.recordRevision)
    )
      return false;
    const metadata = this.runtime
      ? this.runtime.entityMetadata(this.entityKey)
      : allSysBOMetadata[this.entityKey as keyof typeof allSysBOMetadata];
    const ui = this.runtime
      ? this.runtime.entityUIMetadata(this.entityKey)
      : allSysBOUIMetadata[this.entityKey as keyof typeof allSysBOUIMetadata];
    if (!ui || resolveSysBOUIView(ui, entry.uiViewKey).metadata.record.readOnly === true)
      return false;
    const declarations = (metadata as SysBOMetadata<SysBOEntity> | null)?.recordSavingOperations;
    try {
      if (input) assertRecordSavingOperations(declarations, { [key]: input });
    } catch {
      return false;
    }
    const previous = this.protectedOperations.get(key);
    if (
      (!input && !previous) ||
      (input && previous?.ready === ready && equivalentCalculatedValue(previous.input, input))
    )
      return true;
    if (input) this.protectedOperations.set(key, { input: structuredClone(input), ready });
    else this.protectedOperations.delete(key);
    ++this.protectedOperationRevision;
    this.publishEdited(data.original, data.current, undefined, true);
    return true;
  }

  /** A root or scoped editor must obey the owning Entry's actual write admission. */
  private canStageEntryMutation(): boolean {
    const { state, data } = this.level;
    const entry = state.entry;
    if (
      this.disposed ||
      !data.original ||
      !data.current ||
      !this.host.canEdit ||
      this.authorizationRefreshPending ||
      entry.saving ||
      entry.loading ||
      entry.switching ||
      entry.recoveryFailed ||
      this.activatingUIView ||
      entry.mode === 'view' ||
      (entry.mode === 'create'
        ? this.host.canCommit === false || !entry.permissions.create
        : !this.host.canUpdate || !entry.permissions.update || !this.recordRevision)
    )
      return false;
    const ui = this.runtime
      ? this.runtime.entityUIMetadata(this.entityKey)
      : allSysBOUIMetadata[this.entityKey as keyof typeof allSysBOUIMetadata];
    if (!ui || resolveSysBOUIView(ui, entry.uiViewKey).metadata.record.readOnly === true)
      return false;
    return true;
  }

  private collectionResource(key: string, relationshipKey?: string) {
    return relationshipKey === undefined
      ? this.level.data.relatedCollections?.[key]
      : this.level.data.ownedRecords?.[relationshipKey]?.relatedCollections[key];
  }

  collectionDraft(relationshipKey?: string): UiCollectionItemDraft | undefined {
    return relationshipKey === undefined
      ? this.level.data.collectionItemDraft
      : this.level.data.ownedRecords?.[relationshipKey]?.collectionItemDraft;
  }

  /** Exactly one active inline item editor per Entry, regardless of scope. */
  private hasOpenCollectionItemDraft(): boolean {
    return (
      !!this.level.data.collectionItemDraft ||
      Object.values(this.level.data.ownedRecords ?? {}).some(
        (resource) => !!resource.collectionItemDraft,
      )
    );
  }

  private writableCollectionBinding(
    key: string,
    replacing = true,
    relationshipKey?: string,
  ): RelatedCollectionWriteBinding | null {
    if (!this.canStageEntryMutation()) return null;
    if (relationshipKey !== undefined) {
      const scope = this.writableOwnedRecord(relationshipKey);
      const collection = this.collectionResource(key, relationshipKey);
      if (
        !scope?.resource.current ||
        !collection ||
        collection.writeAllowed !== true ||
        !collection.complete ||
        collection.loading ||
        collection.error ||
        collection.draftBaselineRows !== undefined
      )
        return null;
      return this.ownedCollections(scope.binding).get(key)?.binding ?? null;
    }
    const { state, data } = this.level;
    const entry = state.entry;
    const binding = this.collectionWriteBinding(key);
    if (!binding) return null;
    const existing = data.relatedCollections?.[key];
    if (
      existing?.draftBaselineRows !== undefined ||
      (replacing && existing?.writeAllowed === false)
    )
      return null;
    if (
      replacing &&
      isOwnerCollectionWriteBinding(binding) &&
      (existing?.writeAllowed !== true || !existing.complete || existing.loading || existing.error)
    )
      return null;
    if (entry.mode !== 'create' && (!existing?.complete || existing.loading || existing.error))
      return null;
    return binding;
  }

  private collectionWriteBinding(key: string): RelatedCollectionWriteBinding | null {
    const collection = uiEntryRelatedCollection(
      this.entityKey,
      key,
      this.level.state.entry.uiViewKey,
      this.runtime,
    );
    if (!collection?.source) return null;
    const metadata = (entityKey: string) =>
      (this.runtime
        ? this.runtime.entityMetadata(entityKey)
        : allSysBOMetadata[
            entityKey as keyof typeof allSysBOMetadata
          ]) as SysBOMetadata<SysBOEntity> | null;
    let binding: RelatedCollectionWriteBinding | null;
    try {
      binding = resolveRelatedCollectionWriteBinding(this.entityKey, collection, metadata);
    } catch {
      return null;
    }
    return binding;
  }

  /** The inline editor shares the owner's write admission and staged membership. */
  collectionItemMembers(key: string, relationshipKey?: string) {
    if (this.disposed) return null;
    const binding = collectionItemBinding(
      this.writableCollectionBinding(key, true, relationshipKey),
    );
    const collection = this.collectionResource(key, relationshipKey);
    if (
      !binding ||
      !collection ||
      !this.host.setCollectionItemDraft ||
      (relationshipKey === undefined && this.childProtectedOperations.has(key))
    )
      return null;
    if (
      binding.kind === 'children' &&
      (!collection.complete ||
        collection.loading ||
        collection.error ||
        collection.writeAllowed === false)
    )
      return null;
    try {
      if (binding.kind === 'children' && collection.pendingRows !== undefined)
        collectionChildIdentityState(collection.pendingRows, 1, collection);
      return collectionItemMembers(
        binding,
        collection.rows,
        collection.pendingRows,
        collection.pendingRowKeys,
      );
    } catch {
      return null;
    }
  }

  beginCollectionItem(
    key: string,
    itemKey: string | null = null,
    relationshipKey?: string,
  ): boolean {
    if (this.disposed || !this.host.setCollectionItemDraft || this.hasOpenCollectionItemDraft())
      return false;
    const binding = collectionItemBinding(
      this.writableCollectionBinding(key, true, relationshipKey),
    );
    const members = this.collectionItemMembers(key, relationshipKey);
    if (!binding || !members) return false;
    const member = itemKey === null ? undefined : members.find((item) => item.key === itemKey);
    if (itemKey !== null && !member) return false;
    let draft: UiCollectionItemDraft;
    try {
      draft = createCollectionItemDraft(key, binding, member, this.runtime);
    } catch {
      return false;
    }
    this.publishCollectionItemDraft(draft, binding.target, relationshipKey);
    return true;
  }

  setCollectionItemField(field: string, value: unknown, relationshipKey?: string): boolean {
    if (this.disposed) return false;
    const draft = this.collectionDraft(relationshipKey);
    if (!draft || !this.host.setCollectionItemDraft) return false;
    const binding = collectionItemBinding(
      this.writableCollectionBinding(draft.collectionKey, true, relationshipKey),
    );
    if (
      !binding ||
      binding.target.key !== draft.entityKey ||
      !this.collectionItemMembers(draft.collectionKey, relationshipKey)
    )
      return false;
    const next = editCollectionItemField(binding, draft, field, value, this.runtime);
    if (!next) return false;
    this.publishCollectionItemDraft(next, binding.target, relationshipKey);
    return true;
  }

  acceptCollectionItem(relationshipKey?: string): boolean {
    if (this.disposed) return false;
    const draft = this.collectionDraft(relationshipKey);
    if (!draft || !this.host.setCollectionItemDraft) return false;
    const binding = collectionItemBinding(
      this.writableCollectionBinding(draft.collectionKey, true, relationshipKey),
    );
    const collection = this.collectionResource(draft.collectionKey, relationshipKey);
    if (
      !binding ||
      binding.target.key !== draft.entityKey ||
      !collection ||
      !this.collectionItemMembers(draft.collectionKey, relationshipKey)
    )
      return false;
    const result = prepareCollectionItemAcceptance(
      binding,
      draft,
      collection.rows,
      collection.pendingRows,
      this.runtime,
      collection,
    );
    if (!result.rows) {
      this.publishCollectionItemDraft(result.draft, binding.target, relationshipKey);
      return false;
    }
    const identity =
      binding.kind === 'children'
        ? {
            pendingRowKeys: result.pendingRowKeys,
            nextItemSequence: result.nextItemSequence,
          }
        : undefined;
    if (
      !this.stageRelatedCollectionRows(draft.collectionKey, result.rows, identity, relationshipKey)
    )
      return false;
    this.publishCollectionItemDraft(null, undefined, relationshipKey);
    return true;
  }

  cancelCollectionItem(relationshipKey?: string): boolean {
    const draft = this.collectionDraft(relationshipKey);
    if (this.disposed || !draft || !this.host.setCollectionItemDraft) return false;
    const key = draft.collectionKey;
    const collection = this.collectionResource(key, relationshipKey);
    if (collection?.draftBaselineRows !== undefined && collection.pendingRows === undefined) {
      const projection = { ...collection };
      delete projection.draftBaselineRows;
      this.publishCollectionResource(key, projection, relationshipKey);
    }
    this.publishCollectionItemDraft(null, undefined, relationshipKey);
    return true;
  }

  removeCollectionItem(key: string, itemKey: string, relationshipKey?: string): boolean {
    if (this.disposed || this.hasOpenCollectionItemDraft()) return false;
    const binding = collectionItemBinding(
      this.writableCollectionBinding(key, true, relationshipKey),
    );
    const members = this.collectionItemMembers(key, relationshipKey);
    if (!binding || !members) return false;
    const proposal = prepareCollectionItemRemoval(binding, members, itemKey);
    if (!proposal) return false;
    const identity =
      binding.kind === 'children'
        ? {
            pendingRowKeys: proposal.pendingRowKeys,
            nextItemSequence: this.collectionResource(key, relationshipKey)?.nextItemSequence ?? 1,
          }
        : undefined;
    return this.stageRelatedCollectionRows(key, proposal.rows, identity, relationshipKey);
  }

  private publishCollectionItemDraft(
    draft: UiCollectionItemDraft | null,
    metadata?: SysBOMetadata<SysBOEntity>,
    relationshipKey?: string,
  ): void {
    this.host.setCollectionItemDraft?.(draft, metadata, relationshipKey);
    const { original, current } = this.level.data;
    if (original && current) this.publishEdited(original, current);
  }

  setRelatedCollectionRows(
    key: string,
    rows: readonly Readonly<Record<string, unknown>>[] | null,
  ): boolean {
    if (this.disposed || this.hasOpenCollectionItemDraft()) return false;
    return this.stageRelatedCollectionRows(key, rows);
  }

  private stageRelatedCollectionRows(
    key: string,
    rows: readonly Readonly<Record<string, unknown>>[] | null,
    identity?: CollectionChildIdentityState,
    relationshipKey?: string,
  ): boolean {
    const { data } = this.level;
    const binding = this.writableCollectionBinding(key, rows !== null, relationshipKey);
    if (!binding || !data.original || !data.current) return false;
    const { source, relationship, policy } = binding;
    const target = policy.kind === 'junction' ? binding.target : source;
    if (!target) return false;
    const existing = this.collectionResource(key, relationshipKey);
    if (relationshipKey !== undefined && (!identity || policy.kind !== 'children')) return false;
    if (
      identity &&
      (policy.kind !== 'children' ||
        (relationshipKey === undefined && this.childProtectedOperations.has(key)))
    )
      return false;
    const childOperations = new Map<number, RecordSavingOperations>();
    if (rows !== null) {
      const ids = new Set<string>();
      for (const [index, row] of rows.entries()) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
        if (row.id !== undefined) {
          if (
            typeof row.id !== 'string' ||
            !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.id) ||
            ids.has(row.id)
          )
            return false;
          if (
            identity &&
            policy.kind === 'children' &&
            !policy.allowAttach &&
            !existing?.rows.some((member) => member.id === row.id)
          )
            return false;
          ids.add(row.id);
        }
        for (const field of Object.keys(row)) {
          if (field === 'id') continue;
          if (field === RECORD_SAVING_CHILD_OPERATIONS) {
            if (policy.kind !== 'children' || identity || relationshipKey !== undefined)
              return false;
            const operations = row[field] as RecordSavingOperations;
            if (!operations || typeof operations !== 'object' || Array.isArray(operations))
              return false;
            try {
              assertRecordSavingOperations(target.recordSavingOperations, operations);
            } catch {
              return false;
            }
            if (Object.keys(operations).length)
              childOperations.set(index, structuredClone(operations));
            continue;
          }
          const definition = Object.hasOwn(target.fieldDefinition, field)
            ? target.fieldDefinition[field]
            : undefined;
          if (
            !definition ||
            !isRecordSavingField(definition) ||
            (definition.persistent === false && !definition.inverseRelationship) ||
            (policy.kind === 'junction'
              ? !policy.resolveOrCreate?.inputFields.includes(field)
              : relationship.fields.includes(field))
          )
            return false;
        }
      }
    }
    let childIdentity: CollectionChildIdentityState | undefined;
    if (policy.kind === 'children') {
      try {
        childIdentity = collectionChildIdentityState(
          rows,
          existing?.nextItemSequence ?? 1,
          identity,
        );
      } catch {
        return false;
      }
    }
    if (rows !== null) {
      // Omit unchanged memberships, including an untouched empty Create collection.
      const baseline = existing?.rows ?? [];
      if (
        !childOperations.size &&
        rows.length === baseline.length &&
        rows.every(
          (row) =>
            row.id !== undefined &&
            baseline.some(
              (original) =>
                original.id === row.id &&
                Object.entries(row).every(([field, value]) =>
                  equivalentCalculatedValue(value, original[field]),
                ),
            ),
        )
      )
        rows = null;
    }
    const publicRows = rows?.map((row) => {
      const publicRow = { ...row };
      delete publicRow[RECORD_SAVING_CHILD_OPERATIONS];
      return publicRow;
    });
    const next = {
      ...(existing ?? {
        rows: [],
        references: {},
        loading: false,
        error: null,
        total: 0,
        complete: true,
      }),
      ...(rows === null ? {} : { pendingRows: structuredClone(publicRows!) }),
      ...childIdentity,
    };
    if (rows === null) {
      delete next.pendingRows;
      delete next.pendingRowKeys;
    }
    // Publish the row intent and its identity sidecar in the same CTX reconciliation.
    if (relationshipKey === undefined) {
      if (childOperations.size || this.childProtectedOperations.has(key))
        ++this.protectedOperationRevision;
      if (rows !== null && childOperations.size)
        this.childProtectedOperations.set(key, childOperations);
      else this.childProtectedOperations.delete(key);
    }
    this.publishCollectionResource(key, next, relationshipKey);
    this.publishEdited(data.original, data.current, undefined, true);
    return true;
  }

  private publishCollectionResource(
    key: string,
    collection: NonNullable<ReturnType<UiEntryContentRuntime['collectionResource']>>,
    relationshipKey?: string,
  ): void {
    if (relationshipKey === undefined) {
      this.setOwned(`data.relatedCollections.${key}`, collection);
      return;
    }
    const resource = this.level.data.ownedRecords?.[relationshipKey];
    if (!resource) throw new Error('Owned collection scope no longer available.');
    this.setOwned('data.ownedRecords', {
      ...this.level.data.ownedRecords,
      [relationshipKey]: {
        ...resource,
        relatedCollections: { ...resource.relatedCollections, [key]: collection },
      },
    });
  }

  /** Related-list presentation state belongs to the existing Entry CTX, not a nested Surface. */
  setRelatedView(key: string, viewKey: string): void {
    if (this.activatingUIView || this.level.state.entry.recoveryFailed) return;
    const collection = uiEntryRelatedCollection(
      this.entityKey,
      key,
      this.level.state.entry.uiViewKey,
      this.runtime,
    );
    if (!collection || collection.multiView || !this.level.data.relatedCollections?.[key]) return;
    if (!uiEntryRelatedViews(collection, 'EN', this.runtime).some((view) => view.key === viewKey))
      return;
    const current = this.level.data.relatedCollections[key];
    const requestedView = uiEntryRelatedViews(collection, 'EN', this.runtime).find(
      (view) => view.key === viewKey,
    );
    const keepSort =
      requestedView?.sortable !== false &&
      requestedView?.columns.some((column) => column.field === current.sortField);
    this.setOwned(`data.relatedCollections.${key}`, {
      ...current,
      viewKey,
      sortField: keepSort ? current.sortField : undefined,
      sortDirection: keepSort ? current.sortDirection : undefined,
    });
  }

  /** All related paging and sorting is local; no network request. */
  setRelatedPage(
    key: string,
    action: 'first' | 'previous' | 'next' | 'last' | 'size' | 'sort',
    value?: string,
  ): void {
    if (this.disposed || this.level.state.entry.switching || this.level.state.entry.recoveryFailed)
      return;
    const current = this.level.data.relatedCollections?.[key];
    if (!current || current.loading || (current.error && !current.rows.length)) return;
    const collection = uiEntryRelatedCollection(
      this.entityKey,
      key,
      this.level.state.entry.uiViewKey,
      this.runtime,
    );
    if (!collection || collection.multiView) return;
    const view = uiEntryRelatedViews(collection, 'EN', this.runtime).find(
      (item) => item.key === (current.viewKey ?? collection.relatedListView),
    );
    if (!view) return;
    const next = uiNextRelatedPage(view, current, current.rows.length, action, value);
    if (next) this.setOwned(`data.relatedCollections.${key}`, { ...current, ...next });
  }

  /** Keep only declared metadata keys and known status values in canonical #data. */
  private catalogueStatus(
    raw: unknown,
  ): Record<string, 'unavailable' | 'unauthorized' | 'partial'> {
    const safe: Record<string, 'unavailable' | 'unauthorized' | 'partial'> = Object.create(null);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return safe;
    for (const [key, value] of Object.entries(raw)) {
      if (
        (this.runtime
          ? this.runtime.entityMetadata(key) !== null
          : Object.hasOwn(allSysBOMetadata, key)) &&
        (value === 'unavailable' || value === 'unauthorized' || value === 'partial')
      )
        safe[key] = value;
    }
    return safe;
  }
  /** A create-only Entry has no persisted id; all editable values stay in #data.current. */
  async loadDraft(invalidated = false, reloadBlockedDraft = false): Promise<void> {
    if (
      this.disposed ||
      !this.resourcePort ||
      this.recordId !== 'new' ||
      (!invalidated && !reloadBlockedDraft && this.hasOpenCollectionItemDraft()) ||
      this.pendingSave ||
      this.level.state.entry.mode === 'view' ||
      this.level.state.entry.saving ||
      this.viewTransition ||
      this.activatingUIView
    )
      return;
    const version = ++this.requestVersion;
    const authorizationRevision = this.catalogueRevision;
    const originalDraft = this.level.data.current;
    const preserveDraft = invalidated && !!originalDraft;
    const userId = this.host.savingUserId;
    const platformId = this.host.savingPlatformId;
    const owns = () =>
      !this.disposed &&
      version === this.requestVersion &&
      this.host.savingUserId === userId &&
      this.host.savingPlatformId === platformId;
    this.setOwned('state.entry', {
      ...this.level.state.entry,
      mode: 'create',
      loading: true,
      saveReady: false,
      ...(preserveDraft ? {} : { error: null }),
    });
    try {
      const response = await this.resourcePort.request<Record<string, unknown>>(
        { kind: 'sysbo.entry-draft', entityKey: this.entityKey },
        {
          shouldContinue: () =>
            owns() && this.level.state.entry.loading && this.level.data.current === originalDraft,
          ...(userId ? { expectedUserId: userId } : {}),
        },
      );
      if (!owns()) return;
      this.assertCurrentAuthorizationProjection(authorizationRevision);
      if (preserveDraft) {
        await this.applyInvalidatedProjection(response, owns, authorizationRevision);
        return;
      }
      this.targetCalculations.clear();
      this.failedCalculations.clear();
      this.externalCalculationInvalidations?.reset();
      if (!response || typeof response !== 'object' || Array.isArray(response))
        throw new Error('Invalid Entry draft.');
      const {
        references: referenceData,
        __surfaceCapabilities: grants,
        __referenceCatalogueStatus: catalogueStatus,
        __preparedDraftProjection: preparedProjection,
        relatedCollections: draftRelated,
        ownedRecords: draftOwned,
        ...raw
      } = response;
      if (
        !grants ||
        typeof grants !== 'object' ||
        (grants as Record<string, unknown>).create !== true
      )
        throw new Error('Create permission denied.');
      let references = await this.projectReferenceGroups(referenceData);
      if (!owns()) return;
      this.assertCurrentAuthorizationProjection(authorizationRevision);
      if (this.level.data.current !== originalDraft) {
        this.setOwned('state.entry', { ...this.level.state.entry, loading: false });
        return;
      }
      this.pictureResources.clear();
      this.protectedOperations.clear();
      this.childProtectedOperations.clear();
      this.publishOwned(
        {
          ...this.level.state,
          fields: {},
          entry: {
            ...this.level.state.entry,
            mode: 'create',
            loading: true,
            calcsPending: false,
            dirty: false,
            valid: true,
            saveReady: false,
            error: null,
          },
        },
        {
          original: null,
          current: null,
          references: {},
          referenceCatalogueStatus: {},
          imageVariants: {},
          relatedCollections: {},
          history: {},
        },
      );

      // The initial clean baseline is the fully prepared, calculated draft.
      // Essential calculation failures must not silently produce incomplete forms.
      const seeded = seedEntryInvocationDraft(
        this.entityKey,
        raw,
        this.level.control.invocation.rules,
        this.runtime,
      );
      const current =
        seeded === raw && preparedProjection === true && !this.hasExternalCalculatedDependencies()
          ? structuredClone(raw)
          : await this.projectInitialRecord(structuredClone(seeded), 'create', true);
      if (!owns()) return;
      const metadata =
        this.runtime?.entityMetadata(this.entityKey) ??
        (!this.runtime ? allSysBOMetadata[this.entityKey as keyof typeof allSysBOMetadata] : null);
      if (
        seeded !== raw &&
        metadata &&
        Object.entries(metadata.fieldDefinition).some(
          ([field, definition]) => definition.type === 'reference' && seeded[field] !== raw[field],
        )
      ) {
        references = await this.refreshDraftReferences(
          { references: referenceData },
          owns,
          current,
        );
      }
      if (!owns()) return;
      this.assertCurrentAuthorizationProjection(authorizationRevision);
      const original = structuredClone(current);
      const permissions = { create: true };
      const derived = deriveEntryFieldState(
        this.entityKey,
        original,
        current,
        'create',
        permissions,
        entryAvailableOptions(this.entityKey, 'EN', this.runtime),
        this.evaluationContext ?? this.nativePolicy,
        this.level.state.entry.uiViewKey,
        this.runtime,
        references,
        this.level.control.invocation.rules,
      );
      const tabs = uiEntryTabs(this.entityKey, 'EN', {
        runtime: this.runtime,
        mode: 'create',
        permissions,
        record: current,
        viewKey: this.level.state.entry.uiViewKey,
        expressionContext: this.evaluationContext ?? this.nativePolicy,
      });
      this.activateCalculatedEntryBaseline();
      this.publishOwned(
        {
          ...this.level.state,
          fields: derived.fields,
          entry: {
            ...this.level.state.entry,
            mode: 'create',
            authorizationRefreshPending: false,
            recoveryFailed: false,
            saveRecoveryAction: null,
            saveNotice: null,
            permissions,
            activeTab: tabs[0]?.id ?? 'general',
            caption: uiEntryCaption(this.entityKey, null, 'EN', this.runtime),
            loading: false,
            dirty: derived.aggregate.dirty,
            valid: derived.aggregate.valid,
            blocked: derived.aggregate.blocked,
            saveReady: false,
            error: null,
          },
        },
        {
          original,
          current,
          references,
          imageVariants: {},
          relatedCollections: this.loadedCollections(draftRelated, false),
          ownedRecords: this.loadedOwnedRecords(draftOwned),
          history: {},
          referenceCatalogueStatus: this.catalogueStatus(catalogueStatus),
        },
      );
      // Loading derived this new baseline under the latest CTX policy;
      // it has no prior editable Field transition to replay. Preserve ledger
      // invalidations separately, without a duplicate presentation publication.
      this.externalRefreshPending = false;
      this.externalPresentationSignature = this.currentPresentationSignature();
      this.flushExternalCalculationInvalidations();
    } catch (error) {
      if (!owns()) return;
      const failure = this.authorizationProjectionSuperseded(authorizationRevision)
        ? new Error('Authorization changed during record refresh.')
        : error;
      if (invalidated || (this.authorizationRefreshPending && originalDraft))
        this.failInvalidatedProjection(failure);
      else this.failInitialLoad(failure, 'Draft unavailable.');
    }
  }

  /** Preserve an existing draft during session interruption, but never publish an
   * incomplete initial calculation as an editable Entry baseline. */
  private failInitialLoad(error: unknown, fallback: string): void {
    const entry = {
      ...this.level.state.entry,
      loading: false,
      blocked: true,
      saveReady: false,
      calcsPending: false,
      error: error instanceof Error ? error.message : fallback,
    };
    const transientResourceFailure =
      error instanceof UiSurfaceResourceFailure &&
      (error.recoverableSessionExpiry || error.status === 0 || error.status >= 500);
    const accessLost =
      error instanceof UiSurfaceResourceFailure &&
      !error.recoverableSessionExpiry &&
      (error.status === 403 || error.status === 404);
    if (!accessLost && (this.level.state.entry.dirty || transientResourceFailure)) {
      this.setOwned('state.entry', entry);
      return;
    }
    if (accessLost) {
      this.pictureResources.clear();
      this.protectedOperations.clear();
      this.childProtectedOperations.clear();
      this.recordRevision = null;
      this.relatedGeneration++;
      this.relatedDefinitions.clear();
    }
    this.publishOwned(
      {
        ...this.level.state,
        ...(accessLost ? { embeddedErrors: {} } : {}),
        fields: {},
        entry: accessLost
          ? {
              ...entry,
              mode: 'view',
              authorizationRefreshPending: false,
              permissions: { read: false },
              dirty: false,
              caption: uiEntryCaption(this.entityKey, null, 'EN', this.runtime),
              recoveryFailed: true,
              saveRecoveryAction: null,
              saveNotice: null,
            }
          : entry,
      },
      {
        original: null,
        current: null,
        references: {},
        referenceCatalogueStatus: {},
        imageVariants: {},
        relatedCollections: {},
        history: {},
      },
    );
  }

  /** Persistence is known. Discard obsolete draft/authority and permit only a read. */
  private failCommittedRefresh(error: unknown, retry = true): void {
    this.pictureResources.clear();
    this.protectedOperations.clear();
    this.childProtectedOperations.clear();
    this.targetCalculations.clear();
    this.failedCalculations.clear();
    this.externalCalculationInvalidations?.reset();
    this.externalRefreshPending = false;
    this.relatedGeneration++;
    this.relatedDefinitions.clear();
    const accessDenied =
      error instanceof UiSurfaceResourceFailure &&
      !error.recoverableSessionExpiry &&
      (error.status === 403 ||
        error.status === 404 ||
        error.code === 'RECORD_SAVE_COMMITTED_UNAVAILABLE');
    if (!retry) this.committedRefreshOwner = null;
    const message = this.committedRefreshOwner?.command
      ? 'Entry action completed, but its record could not be refreshed.'
      : accessDenied
        ? 'The Save committed, but its record is no longer available.'
        : 'Record saved, but its view could not be restored. Refresh the saved record.';
    // Keep the committed-outcome distinction while retaining the same diagnostic
    // detail as ordinary Entry loading. Never disclose a denied record's error.
    const detail = !accessDenied && error instanceof Error ? error.message.trim() : '';
    this.publishOwned(
      {
        ...this.level.state,
        embeddedErrors: {},
        fields: {},
        entry: {
          ...this.level.state.entry,
          mode: 'view',
          permissions: accessDenied ? { read: false } : {},
          caption: uiEntryCaption(this.entityKey, null, 'EN', this.runtime),
          loading: false,
          saving: false,
          dirty: false,
          valid: false,
          blocked: true,
          saveReady: false,
          calcsPending: false,
          recoveryFailed: true,
          saveRecoveryAction: retry ? 'refresh' : null,
          saveNotice: accessDenied ? null : (this.committedRefreshOwner?.notice ?? null),
          error: detail ? `${message} ${detail}` : message,
        },
      },
      {
        original: null,
        current: null,
        references: {},
        referenceCatalogueStatus: {},
        relatedCollections: {},
        imageVariants: {},
        history: {},
      },
    );
  }

  /** Execute a declared footer command or Delete against the persisted record.
   * The existing write latch and owner/reload paths also protect these operations. */
  async runFooterAction(
    key: string,
    confirm: (request: UiEntryActionConfirmation) => Promise<boolean>,
  ): Promise<'deleted' | 'command' | null> {
    const canRefresh = () => this.host.canRefreshRecords !== false;
    if (
      this.disposed ||
      !this.resourcePort ||
      this.pendingSave ||
      this.activatingUIView ||
      this.viewTransition ||
      !canRefresh() ||
      this.authorizationRefreshPending ||
      !uiEntryFooterCommandsReady(this.level.state.entry)
    )
      return null;
    const { state, data } = this.level;
    const { original, current } = data;
    const recordId = this.recordId;
    const userId = this.host.savingUserId;
    const platformId = this.host.savingPlatformId;
    if (!original || !current || original.id !== recordId || !userId || platformId === undefined)
      return null;
    const resolveAction = () =>
      uiEntryFooterActions(this.entityKey, 'EN', {
        mode: this.level.state.entry.mode,
        permissions: this.level.state.entry.permissions,
        record: this.level.data.current,
        viewKey: this.level.state.entry.uiViewKey,
        expressionContext: this.evaluationContext ?? this.nativePolicy,
        runtime: this.runtime,
      }).find((action) => action.key === key && action.kind !== 'save' && action.enabled);
    const action = resolveAction();
    if (!action || (action.kind === 'delete' && state.entry.permissions.delete !== true))
      return null;
    const version = this.requestVersion;
    const owns = () =>
      !this.disposed &&
      version === this.requestVersion &&
      this.host.savingUserId === userId &&
      this.host.savingPlatformId === platformId;
    const eligible = () => {
      if (
        !owns() ||
        this.level.data.original !== original ||
        this.level.data.current !== current ||
        !this.level.state.entry.saving
      )
        return false;
      const live = resolveAction();
      return (
        live?.kind === action.kind &&
        live.command === action.command &&
        (live.kind !== 'delete' || this.level.state.entry.permissions.delete === true)
      );
    };
    const request = <T>(intent: UiEntryActionIntent) =>
      this.resourcePort!.request<T>(
        { kind: 'sysbo.entry-action', entityKey: this.entityKey, recordId, intent },
        { expectedUserId: userId, shouldContinue: eligible },
      );
    this.setOwned('state.entry', { ...state.entry, saving: true, saveReady: false });
    let dispatched = false;
    let committed = false;
    try {
      if (!eligible()) return null;
      const impact =
        action.kind === 'delete'
          ? await request<UiEntryDeleteImpact>({ kind: 'delete-impact' })
          : undefined;
      if (!eligible()) return null;
      if (action.kind === 'delete' || state.entry.dirty) {
        if (
          !(await confirm({
            action,
            entityKey: this.entityKey,
            original,
            dirty: state.entry.dirty,
            impact,
            runtime: this.runtime,
          }))
        )
          return null;
      }
      if (!eligible() || !canRefresh()) return null;
      let intent: UiEntryActionIntent;
      if (action.kind === 'delete') {
        if (
          !impact?.authorized ||
          !impact.canExecute ||
          impact.targetId !== recordId ||
          impact.targetObjectKey !== this.entityKey
        )
          return null;
        intent = { kind: 'delete' };
      } else {
        if (!action.command) return null;
        intent = { kind: 'command', command: action.command };
      }
      dispatched = true;
      const result = await request<{ id: string }>(intent);
      if (result?.id !== recordId) throw new Error('Invalid Entry action result.');
      committed = true;
      this.host.notifyRecordCommitted?.({
        entityKey: this.entityKey,
        recordId,
        kind: action.kind === 'delete' ? 'delete' : 'update',
      });
      if (!owns()) return null;
      if (action.kind === 'delete') {
        // Clear all obsolete state and private resources before normal host closure.
        this.setOwned('state.entry', { ...this.level.state.entry, saving: false, loading: true });
        this.failInitialLoad(new UiSurfaceResourceFailure(404, 'Entry deleted.'), 'Entry deleted.');
        return 'deleted';
      }
      // A known command commit may only refresh, never repeat the command.
      this.committedRefreshOwner = {
        savingUserId: userId,
        savingPlatformId: platformId,
        replayChanged: false,
        command: true,
      };
      this.setOwned('state.entry', { ...this.level.state.entry, saving: false, loading: true });
      await this.loadRecord(true);
      return 'command';
    } catch (error) {
      if (!owns()) return null;
      const failure = error instanceof UiSurfaceResourceFailure ? error : null;
      if (failure?.recoverableSessionExpiry || failure?.code === 'SAVE_CONTINUATION_CANCELLED')
        return null;
      const uncertain =
        dispatched && (!failure || !failure.execution || failure.execution === 'unknown');
      this.setOwned('state.entry', {
        ...this.level.state.entry,
        saving: false,
        saveReady: false,
        blocked: true,
        ...(uncertain ? { recoveryFailed: true, saveRecoveryAction: 'reload' as const } : {}),
        error: uncertain
          ? 'Entry action outcome uncertain. Reload the record before retrying.'
          : error instanceof Error
            ? error.message
            : 'Entry action failed.',
      });
      return null;
    } finally {
      if (!committed && owns()) {
        const live = this.level.state.entry;
        if (live.saving) {
          this.setOwned('state.entry', { ...live, saving: false });
          const draft = this.level.data;
          if (draft.original && draft.current) this.publishEdited(draft.original, draft.current);
        }
        this.flushExternalCalculationInvalidations();
        this.resumeRecordInvalidation();
      }
    }
  }

  /** Both opening modes use the same immutable Record Saving submission. */
  async create(): Promise<Readonly<Record<string, unknown>> | null> {
    return this.level.state.entry.mode === 'create' ? this.save() : null;
  }

  save(handoff?: UiEntrySaveHandoff): Promise<Readonly<Record<string, unknown>> | null> {
    return this.completeSave(handoff, (notify) => this.prepareSave(notify));
  }

  /** A confirmed write must reach its initiating host before its own record
   * notification can refresh account scope and retire that host. Independent
   * authorization/session changes are not delayed. Notify even on projection
   * failure, late completion, or an exception in the presentation handoff. */
  private async completeSave(
    handoff: UiEntrySaveHandoff | undefined,
    run: (
      notify: (commit: UiRecordCommit) => void,
    ) => Promise<Readonly<Record<string, unknown>> | null>,
  ): Promise<Readonly<Record<string, unknown>> | null> {
    let committed: UiRecordCommit | undefined;
    try {
      const record = await run((commit) => {
        committed = commit;
      });
      handoff?.(record);
      return record;
    } finally {
      if (committed) this.host.notifyRecordCommitted?.(committed);
    }
  }

  private async prepareSave(
    notify: (commit: UiRecordCommit) => void,
  ): Promise<Readonly<Record<string, unknown>> | null> {
    // A programmatic Save can precede the native change/focusout event. Complete
    // editable submitted Fields via their existing owner, before capturing the
    // immutable payload. The ordinary readiness gate still protects calculations.
    // Recovery/confirmation must never change the retained submission.
    if (
      !this.disposed &&
      !this.pendingSave &&
      !this.host.calculationSaveBlocked &&
      this.level.state.entry.saveReady
    ) {
      const metadata = this.runtime
        ? this.runtime.entityMetadata(this.entityKey)
        : allSysBOMetadata[this.entityKey as keyof typeof allSysBOMetadata];
      let { state, data } = this.level;
      for (const [key, definition] of Object.entries(metadata?.fieldDefinition ?? {})) {
        if (
          !data.current ||
          !state.fields[key]?.editable ||
          !isRecordSavingField(definition) ||
          definition.type === 'reference' ||
          (state.entry.mode !== 'create' && !state.fields[key]?.dirty)
        )
          continue;
        const value = data.current[key];
        let normalized: unknown;
        try {
          normalized = normalizeUiFieldEditValue(definition, value);
        } catch {
          // Field validation already reports the invalid candidate. Never submit it.
          return null;
        }
        if (!equivalentCalculatedValue(normalized, value)) {
          this.applyField(key, normalized);
          ({ state, data } = this.level);
          if (!equivalentCalculatedValue(data.current?.[key], normalized)) return null;
        }
      }
    }
    return this.saveSubmission(false, notify);
  }

  /** Only the explicit inline action can acknowledge deletion or recover a Save. */
  resumeSave(handoff?: UiEntrySaveHandoff): Promise<Readonly<Record<string, unknown>> | null> {
    return this.completeSave(handoff, (notify) => this.resumeSaveInternal(notify));
  }

  private async resumeSaveInternal(
    notify: (commit: UiRecordCommit) => void,
  ): Promise<Readonly<Record<string, unknown>> | null> {
    if (this.disposed || this.level.state.entry.loading || this.level.state.entry.saving)
      return null;
    if (this.level.state.entry.saveRecoveryAction === 'refresh' && !this.pendingSave) {
      const command = this.committedRefreshOwner?.command === true;
      const record = await this.loadRecord(true);
      // A command refresh is not a Save completion and must never close an Entry.
      return command ? null : record;
    }
    if (this.level.state.entry.saveRecoveryAction === 'retry' && !this.pendingSave) {
      this.recordInvalidationPending = false;
      await (this.recordId === 'new' ? this.loadDraft(true) : this.loadRecord(false, true));
      return null;
    }
    if (this.level.state.entry.saveRecoveryAction === 'reload' && !this.pendingSave) {
      // This explicit recovery action discards the whole retained draft on reload,
      // including an unfinished item that may no longer have a visible editor.
      await (this.recordId === 'new'
        ? this.loadDraft(false, true)
        : this.loadRecord(false, false, true));
      return null;
    }
    return this.saveSubmission(true, notify);
  }

  cancelSaveConfirmation(): void {
    const pending = this.pendingSave;
    if (!pending || pending.action !== 'confirm' || this.level.state.entry.saving) return;
    this.releasePendingSave();
  }

  /** A rejected confirmation or a durably closed identity releases the unchanged draft. */
  private releasePendingSave(): void {
    const retired = this.pendingSave?.ownedDraftRetired === true;
    this.pendingSave = null;
    const { original, current } = this.level.data;
    this.setOwned('state.entry', {
      ...this.level.state.entry,
      saving: false,
      recoveryFailed: retired,
      saveRecoveryAction: retired ? 'reload' : null,
      error: retired
        ? 'The private record draft was retired after authorization changed. Reload to continue.'
        : null,
    });
    if (original && current) this.publishEdited(original, current, undefined, true);
  }

  private async saveSubmission(
    resume: boolean,
    notify: (commit: UiRecordCommit) => void,
  ): Promise<Readonly<Record<string, unknown>> | null> {
    const { state, data } = this.level;
    const entry = state.entry;
    const current = data.current;
    const original = data.original;
    const creating = entry.mode === 'create';
    const userId = this.host.savingUserId;
    const platformId = this.host.savingPlatformId;
    const pending = this.pendingSave;
    if (resume !== !!pending) return null;
    if (
      pending &&
      (pending.userId !== userId ||
        pending.platformId !== platformId ||
        pending.version !== this.requestVersion ||
        pending.current !== current)
    )
      return null;
    if (
      this.disposed ||
      !this.resourcePort ||
      !current ||
      !original ||
      entry.saving ||
      entry.loading ||
      entry.switching ||
      this.activatingUIView ||
      this.viewTransition ||
      (!pending &&
        (!entry.saveReady ||
          this.authorizationRefreshPending ||
          entry.recoveryFailed ||
          this.hasOpenCollectionItemDraft() ||
          this.collectionWritesBlocked() ||
          !this.ownedRecordDraftsValid() ||
          [...this.protectedOperations.values()].some((operation) => !operation.ready) ||
          entry.calcsPending ||
          this.host.calculationSaveBlocked ||
          !entry.valid ||
          entry.blocked ||
          this.targetCalculations.size ||
          this.failedCalculations.size ||
          this.externalCalculationSaveBlocked() ||
          (creating
            ? this.host.canCommit === false ||
              entry.permissions.create !== true ||
              this.recordId !== 'new'
            : entry.mode !== 'edit' ||
              this.host.canUpdate !== true ||
              entry.permissions.update !== true ||
              !this.recordRevision ||
              original.id !== this.recordId ||
              current.id !== this.recordId)))
    )
      return null;
    const savingMetadata = (
      this.runtime
        ? this.runtime.entityMetadata(this.entityKey)
        : allSysBOMetadata[this.entityKey as keyof typeof allSysBOMetadata]
    ) as SysBOMetadata<SysBOEntity> | null;
    const definitions = savingMetadata?.fieldDefinition;
    if (!definitions) return null;
    let payload: RecordSavingPayload;
    try {
      if (pending) payload = pending.payload;
      else {
        const record: Record<string, unknown> = Object.create(null);
        const rules = this.level.control.invocation.rules;
        for (const [key, definition] of Object.entries(definitions)) {
          if (!isRecordSavingField(definition)) continue;
          const changed = state.fields[key]?.dirty === true;
          const value = current[key];
          const invocationValue = rules.values[key];
          const optionRule = rules.fields[key];
          const explicitlySeeded =
            creating &&
            ((invocationValue !== undefined &&
              (Object.hasOwn(invocationValue, 'default') ||
                Object.hasOwn(invocationValue, 'fixed'))) ||
              (definition.type === 'enum' &&
                (optionRule?.allowedValues !== undefined ||
                  optionRule?.excludedValues !== undefined ||
                  optionRule?.allowedEnumItemTrait !== undefined)));
          // The authorized draft contains null placeholders for missing Fields.
          // A changed or invocation-seeded null is explicit; other untouched nulls are omitted.
          if (
            !changed &&
            (!creating ||
              (value == null && !explicitlySeeded) ||
              (definition.persistent === false && !definition.inverseRelationship) ||
              definition.type === 'picture' ||
              definition.type === 'pictures')
          )
            continue;
          if (value === undefined) throw new Error('A changed Field has no canonical value.');
          record[key] =
            definition.type === 'picture' || definition.type === 'pictures'
              ? savingPictureValue(definition, value, this.pictureResources)
              : value;
        }
        const relatedCollections = Object.fromEntries(
          Object.entries(data.relatedCollections ?? {})
            .filter(([, collection]) => collection.pendingRows !== undefined)
            .map(([key, collection]) => {
              const declaration = uiEntryRelatedCollection(
                this.entityKey,
                key,
                entry.uiViewKey,
                this.runtime,
              );
              const metadata = (entityKey: string) =>
                this.runtime
                  ? this.runtime.entityMetadata(entityKey)
                  : allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata];
              const target =
                declaration && metadata(declaration.relatedEntityKey ?? declaration.entityKey);
              if (!target) throw new Error('Related record metadata is unavailable.');
              const baselineById = new Map(collection.rows.map((row) => [row.id, row]));
              return [
                key,
                {
                  rows: collection.pendingRows!.map((row, index) => ({
                    ...Object.fromEntries(
                      Object.entries(row).flatMap(([field, value]) => {
                        const definition = target.fieldDefinition[field];
                        if (definition?.type !== 'picture' && definition?.type !== 'pictures')
                          return [[field, value]];
                        const original =
                          row.id === undefined ? undefined : baselineById.get(row.id);
                        // Persisted descriptors are the loaded state, not upload intents.
                        // Omit unchanged resource Fields even when membership or another Field changed.
                        if (original && equivalentCalculatedValue(value, original[field]))
                          return [];
                        return [
                          [field, savingPictureValue(definition, value, this.pictureResources)],
                        ];
                      }),
                    ),
                    ...(this.childProtectedOperations.get(key)?.has(index)
                      ? {
                          [RECORD_SAVING_CHILD_OPERATIONS]: this.childProtectedOperations
                            .get(key)!
                            .get(index)!,
                        }
                      : {}),
                  })),
                },
              ];
            }),
        );
        const ownedRecords = Object.fromEntries(
          Object.entries(data.ownedRecords ?? {})
            .filter(([, resource]) => ownedRecordModified(resource))
            .map(([key, resource]) => {
              const binding = this.ownedBinding(key);
              if (!binding) throw new Error('Private record relationship unavailable.');
              return [
                key,
                ownedRecordSavingIntent(
                  binding,
                  resource,
                  this.ownedCollections(binding),
                  this.runtime,
                ),
              ];
            }),
        );
        const operations = Object.fromEntries(
          [...this.protectedOperations].map(([key, value]) => [key, value.input]),
        );
        if (
          !creating &&
          !Object.keys(record).length &&
          !Object.keys(relatedCollections).length &&
          !Object.keys(ownedRecords).length &&
          !Object.keys(operations).length
        )
          return null;
        payload = prepareRecordSavingPayload(
          definitions,
          {
            recordId: creating ? null : this.recordId,
            revision: creating ? null : this.recordRevision,
            submissionId: uiBrowserUuid(),
            record,
            ...(Object.keys(relatedCollections).length ? { relatedCollections } : {}),
            ...(Object.keys(ownedRecords).length ? { ownedRecords } : {}),
            ...(Object.keys(operations).length ? { operations } : {}),
          },
          savingMetadata?.recordSavingOperations,
        );
      }
    } catch (error) {
      this.setOwned('state.entry', {
        ...entry,
        saveReady: false,
        blocked: true,
        error: error instanceof Error ? error.message : 'Invalid Record Saving submission.',
      });
      return null;
    }
    if (!pending && this.externalCalculationDispatcher) {
      await Promise.resolve();
      if (
        this.disposed ||
        this.host.calculationSaveBlocked ||
        this.externalCalculationSaveBlocked() ||
        this.targetCalculations.size ||
        this.failedCalculations.size ||
        this.level.state.entry !== entry ||
        this.level.data.current !== current
      )
        return null;
    }
    const version = this.requestVersion;
    const authorizationRevision = this.catalogueRevision;
    const ownsLatch = () =>
      !this.disposed && version === this.requestVersion && this.level.state.entry.saving;
    const owned = () =>
      ownsLatch() &&
      this.level.data.current === current &&
      this.host.savingUserId === userId &&
      this.host.savingPlatformId === platformId;
    const retain = (action: 'recover' | 'confirm', message: string, next = payload) => {
      const retired =
        pending?.ownedDraftRetired === true ||
        (Object.keys(payload.ownedRecords ?? {}).length > 0 &&
          this.authorizationProjectionSuperseded(authorizationRevision));
      if (retired && action === 'confirm') {
        this.pendingSave = null;
        this.setOwned('state.entry', {
          ...this.level.state.entry,
          saving: false,
          blocked: true,
          saveReady: false,
          recoveryFailed: true,
          saveRecoveryAction: 'reload',
          error: 'Authorization changed. Reload before saving private records.',
        });
        return;
      }
      this.pendingSave = {
        payload: next,
        userId,
        platformId,
        version,
        current,
        action,
        ...(retired ? { ownedDraftRetired: true } : {}),
      };
      this.setOwned('state.entry', {
        ...this.level.state.entry,
        saving: false,
        blocked: true,
        saveReady: false,
        recoveryFailed: true,
        saveRecoveryAction: action,
        error: message,
      });
    };
    // Acquire the latch synchronously before dispatch; Field edits cannot replace the snapshot.
    this.setOwned('state.entry', {
      ...entry,
      saving: true,
      saveReady: false,
      error: null,
      saveNotice: null,
    });
    let committed = false;
    try {
      let saved: Record<string, unknown>;
      try {
        const request = (recoveryOnly: boolean) =>
          this.resourcePort!.request<Record<string, unknown>>(
            {
              kind: 'sysbo.entry-save',
              entityKey: this.entityKey,
              payload: recoveryOnly
                ? { submissionId: payload.submissionId, recover: true }
                : payload,
            },
            {
              shouldContinue: () =>
                owned() &&
                (recoveryOnly ||
                  (creating ? this.host.canCommit !== false : this.host.canUpdate === true)),
              ...(userId ? { expectedUserId: userId } : {}),
            },
          );
        // Recovery never sends the original picture or credential inputs. The API
        // confirms the receipt or closes the identity against delayed writes.
        saved = await request(pending?.action === 'recover');
      } catch (error) {
        if (
          error instanceof UiSurfaceResourceFailure &&
          (error.recoverableSessionExpiry || error.code === 'SAVE_CONTINUATION_CANCELLED') &&
          error.execution === 'rejected-before-dispatch'
        ) {
          // ReSignIn was cancelled or the captured draft is no longer current.
          // Nothing was dispatched; retain the actual draft and restore Save readiness.
          if (ownsLatch()) {
            if (pending) {
              retain(pending.action, entry.error ?? 'Save continuation cancelled.');
              return null;
            }
            this.setOwned('state.entry', { ...this.level.state.entry, saving: false });
            const draft = this.level.data;
            if (draft.original && draft.current)
              this.publishEdited(draft.original, draft.current, undefined, true);
          }
          return null;
        }
        const failure = error instanceof UiSurfaceResourceFailure ? error : null;
        if (
          failure?.code === 'RECORD_SAVE_COMMITTED_UNAVAILABLE' &&
          failure.execution !== 'unknown'
        )
          notify({
            entityKey: this.entityKey,
            recordId: payload.recordId,
            kind: creating ? 'create' : 'update',
          });
        if (!owned()) return null;
        if (failure?.code === 'RECORD_SAVE_NOT_COMMITTED' && failure.execution !== 'unknown') {
          this.releasePendingSave();
          if (!this.level.state.entry.recoveryFailed)
            this.setOwned('state.entry', {
              ...this.level.state.entry,
              saveNotice:
                'The original Save did not commit. Your changes are retained; you can save again.',
            });
          return null;
        }
        if (
          failure?.code === 'RECORD_SAVE_COMMITTED_UNAVAILABLE' &&
          failure.execution !== 'unknown'
        ) {
          // Receipt confirms persistence, but the record is no longer readable.
          committed = true;
          this.pendingSave = null;
          this.failCommittedRefresh(failure, false);
          return null;
        }
        if (
          pending?.action !== 'recover' &&
          failure?.code === 'RECORD_SAVE_DELETE_CONFIRMATION_REQUIRED' &&
          failure.execution !== 'unknown' &&
          failure.deletionConfirmation &&
          (Object.keys(payload.relatedCollections ?? {}).length > 0 ||
            Object.keys(payload.ownedRecords ?? {}).length > 0)
        ) {
          const { token, impacts } = failure.deletionConfirmation;
          const summary = impacts
            .map(
              ({ objectKey, relationship, action, count }) =>
                `${objectKey} / ${relationship}: ${action} (${count})`,
            )
            .join('; ');
          retain(
            'confirm',
            `Confirm the related deletion consequences: ${summary}`,
            Object.freeze({ ...payload, deletionConfirmation: token }),
          );
          return null;
        }
        const rejected =
          failure !== null &&
          (failure.execution === 'rejected-before-dispatch' ||
            failure.execution === 'rejected' ||
            (failure.execution === undefined &&
              [400, 401, 403, 404, 409, 413, 422].includes(failure.status)));
        if (pending?.action === 'recover' || !rejected) {
          retain(
            'recover',
            `Save outcome uncertain. Resolve the original submission before saving again or closing this Entry: ${error instanceof Error ? error.message : 'Save request failed.'}`,
          );
          return null;
        }
        this.pendingSave = null;
        const conflict = failure?.code === 'RECORD_SAVE_REVISION_CONFLICT';
        const permissionRejected =
          failure?.status === 403 && failure.execution !== 'rejected-before-dispatch';
        const reloadRequired =
          conflict ||
          permissionRejected ||
          (Object.keys(payload.ownedRecords ?? {}).length > 0 &&
            this.authorizationProjectionSuperseded(authorizationRevision));
        this.setOwned('state.entry', {
          ...this.level.state.entry,
          saving: false,
          blocked: true,
          saveReady: false,
          recoveryFailed: reloadRequired,
          saveRecoveryAction: reloadRequired ? 'reload' : null,
          error: `Save rejected: ${error instanceof Error ? error.message : 'Save request failed.'}`,
        });
        return null;
      }
      const replayChanged = saved?.[RECORD_SAVING_REPLAY_CHANGED] === true;
      const refreshRequired = saved?.[UI_ENTRY_SAVE_REFRESH_REQUIRED] === true;
      const readDenied =
        (saved?.__surfaceCapabilities as Record<string, unknown> | undefined)?.read === false;
      if (
        !saved ||
        typeof saved !== 'object' ||
        Array.isArray(saved) ||
        typeof saved.id !== 'string' ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(saved.id) ||
        (!creating && saved.id.toLowerCase() !== this.recordId.toLowerCase()) ||
        typeof saved[RECORD_SAVING_REVISION] !== 'string' ||
        !saved[RECORD_SAVING_REVISION]
      ) {
        if (owned())
          retain(
            'recover',
            'Save returned an invalid record. Resolve the original submission before saving again or closing this Entry.',
          );
        return null;
      }
      // The response confirms persistence, independently of the Entry's
      // presentation or continued mounting. Notify only this original session.
      notify({
        entityKey: this.entityKey,
        recordId: saved.id,
        kind: creating ? 'create' : 'update',
      });
      if (!owned()) return null;
      // No presentation failure can permit a second Create.
      committed = true;
      this.pendingSave = null;
      this.pictureResources.clear();
      this.protectedOperations.clear();
      this.childProtectedOperations.clear();
      const committedVersion = ++this.requestVersion;
      this.recordId = saved.id;
      this.recordRevision = saved[RECORD_SAVING_REVISION] as string;
      this.openingMode = 'edit';
      this.committedRefreshOwner = {
        savingUserId: userId,
        savingPlatformId: platformId,
        replayChanged,
        ...(typeof saved[RECORD_SAVING_NOTICE] === 'string'
          ? { notice: saved[RECORD_SAVING_NOTICE] }
          : {}),
      };
      const ownsCommitted = () =>
        !this.disposed &&
        this.requestVersion === committedVersion &&
        this.host.savingUserId === userId &&
        this.host.savingPlatformId === platformId;
      const incompleteProjection =
        !replayChanged &&
        (Object.keys(payload.record).some((key) => !Object.hasOwn(saved, key)) ||
          (!creating &&
            Object.keys(original).some(
              (key) =>
                Object.hasOwn(definitions, key) &&
                definitions[key]?.persistent !== false &&
                !definitions[key]?.calculation &&
                !definitions[key]?.sensitive &&
                original[key] != null &&
                !Object.hasOwn(saved, key),
            )));
      const savedOwned = this.loadedOwnedRecords(saved.ownedRecords);
      const incompleteOwnedProjection = Object.keys(payload.ownedRecords ?? {}).some(
        (key) => savedOwned[key]?.status !== 'ready',
      );
      if (readDenied || refreshRequired || incompleteProjection || incompleteOwnedProjection) {
        this.failCommittedRefresh(
          readDenied
            ? new UiSurfaceResourceFailure(403, 'Entry read permission denied.')
            : new Error('Unable to load the saved record.'),
        );
        return null;
      }
      try {
        const applied = await this.applyLoadedRecord(
          saved,
          committedVersion,
          current,
          ownsCommitted,
          true,
          replayChanged,
          false,
          authorizationRevision,
        );
        if (applied) this.committedRefreshOwner = null;
        return applied && !replayChanged ? saved : null;
      } catch (error) {
        if (ownsCommitted())
          this.failCommittedRefresh(
            this.authorizationProjectionSuperseded(authorizationRevision)
              ? new Error('Authorization changed during record refresh.')
              : error,
          );
        return null;
      }
    } finally {
      // A rejected Save retains the draft and must settle any deferred policy changes
      // before dispatching its queued calculations. Uncertain outcomes remain blocked.
      if (
        !this.disposed &&
        !committed &&
        version === this.requestVersion &&
        !this.level.state.entry.saving &&
        !this.level.state.entry.recoveryFailed &&
        this.externalRefreshPending &&
        !this.activatingUIView &&
        !this.viewTransition
      ) {
        this.externalRefreshPending = false;
        this.publishExternalPresentationIfChanged();
      }
      if (!this.disposed && !committed && version === this.requestVersion)
        this.flushExternalCalculationInvalidations();
    }
  }

  /** Canonical Entry-level field history; snapshots contain values/descriptors, never binary bytes. */
  private readonly fieldEditRevisions = new Map<string, number>();

  /** A reference operation is valid only for the same mounted Entry and Field version. */
  referenceRevision(field: string): number {
    return this.fieldEditRevisions.get(field) ?? 0;
  }

  referenceOperationActive(
    field: string,
    revision: number,
    baseline: UiEntryLevel['data']['original'],
    catalogueRevision = this.catalogueRevision,
  ): boolean {
    return (
      !this.disposed &&
      !this.level.state.entry.saving &&
      catalogueRevision === this.catalogueRevision &&
      !this.level.state.entry.loading &&
      !this.level.state.entry.switching &&
      !this.level.state.entry.recoveryFailed &&
      this.level.data.original === baseline &&
      this.referenceRevision(field) === revision &&
      this.level.state.fields[field]?.editable === true
    );
  }

  /** A calculation is pending only while it still owns a current draft target. */
  private publishCalculationStatus(force = false): void {
    if (this.disposed) return;
    const entry = this.level.state.entry;
    const pending = this.targetCalculations.size > 0;
    if (!force && entry.calcsPending === pending) return;
    const original = this.level.data.original;
    const current = this.level.data.current;
    if (original && current) this.publishEdited(original, current, undefined, false);
    else this.setOwned('state.entry', { ...entry, calcsPending: pending, saveReady: false });
  }

  /** A source edit may supersede just one calculation, never unrelated work. */
  private invalidateTargets(fields: readonly string[]): void {
    for (const field of fields) this.targetCalculations.delete(field);
  }

  /** Full canonical CTX path of a calculated or edited Entry variable. */
  private fieldContextPath(field: string): string {
    const path = `${this.levelPath}.data.current.${field}`;
    return this.evaluationContext?.canonicalPath(path) ?? path;
  }

  /** The original changed variable A is never replaced by dependent B or C.
   * Restore its full CTX path only for the synchronous publication after an
   * await, so independent concurrent edits cannot inherit another cascade.
   */
  private publishWithCalculationOrigin<T>(originPath: string | null, work: () => T): T {
    return originPath && this.evaluationContext
      ? this.evaluationContext.withOriginPath(originPath, work)
      : work();
  }

  /** Start a projection from the latest accepted draft; values are published
   * only for targets that are still current and whose dependencies are unchanged.
   * Running operations are not serialized, and obsolete ones never block Save.
   */
  private calculateFields(
    snapshot: Readonly<Record<string, unknown>>,
    changedFields: readonly string[],
    editedFields: readonly string[],
    preselectedTargets: readonly string[],
    originPath: string | null = this.evaluationContext?.currentOriginPath ?? null,
  ): Promise<void> {
    const graph = this.preparedCalculationGraph;
    // SETTLED MANATOS ARCHITECTURE: the CTX change-event handler has ALREADY
    // selected these exact targets. This executor never selects dependents,
    // so setField and the calculation executor cannot become parallel triggers.
    const selectedTargets = preselectedTargets;
    // INTENTIONAL, SETTLED MANATOS CYCLE RULE: A changed, so B/C may calculate;
    // when a calculation would return to A's FULL canonical CTX pathname,
    // skip A BEFORE evaluating. This origin never changes on downstream work.
    const targets = originPath
      ? selectedTargets.filter((target) => this.fieldContextPath(target) !== originPath)
      : selectedTargets;
    if (!targets.length || this.disposed) return Promise.resolve();
    const id = ++this.calculationId;
    // Mounted Entries use their one prepared graph for both selection and
    // local-input freshness. Standalone/no-CTX callers retain legacy behavior.
    const legacyDependencies = graph
      ? null
      : uiEntryCalculationDependencies(this.entityKey, this.runtime);
    const inputsFor = (target: string): ReadonlySet<string> | undefined =>
      graph?.calculations.get(target)?.localFields ?? legacyDependencies?.get(target);
    const baseline = new Map<string, number>();
    const externalBaseline = new Map<string, number>();
    for (const target of targets) {
      externalBaseline.set(target, this.externalCalculationInvalidations?.revisionFor(target) ?? 0);
      this.targetCalculations.set(target, id);
      this.failedCalculations.delete(target);
      for (const input of inputsFor(target) ?? [])
        if (!baseline.has(input)) baseline.set(input, this.referenceRevision(input));
    }
    const requestVersion = this.requestVersion;
    return (async () => {
      try {
        // Register pending Save protection synchronously, but evaluate only
        // after the edited draft has been published to the canonical CTX.
        // Explicit self-CTX expressions must not read the previous draft.
        await Promise.resolve();
        const options = {
          mode: this.level.state.entry.mode === 'create' ? ('create' as const) : ('edit' as const),
          strict: true,
          ...(editedFields.length === 1 ? { editedField: editedFields[0] } : {}),
          changedFields,
          inputFields: editedFields,
          expressionContext: this.evaluationContext,
          runtime: this.runtime,
        };
        const project = (selectedTargets: readonly string[]) =>
          uiEntryProjectRecord(this.entityKey, snapshot, this.expressionDelegate, {
            ...options,
            selectedTargets,
          });
        // The canonical dependency-ordered projector evaluates each selected Field
        // once. The owner-approved origin-path rule is enforced BEFORE any
        // attempted return to A; a failure uses the mandatory error path below.
        const projected = await project(targets);
        if (this.disposed || requestVersion !== this.requestVersion || !this.level.data.current)
          return;
        // An external invalidation error also invalidates already-running work.
        // Do not accept any result after a fatal external notification error.
        if (this.externalCalculationInvalidations?.snapshot().failure != null) {
          for (const target of targets)
            if (this.targetCalculations.get(target) === id) this.targetCalculations.delete(target);
          this.publishExternalCalculationFailure();
          return;
        }
        const current = this.level.data.current;
        const updates: Record<string, unknown> = {};
        for (const target of targets) {
          if (this.targetCalculations.get(target) !== id) continue;
          this.targetCalculations.delete(target);
          const inputs = inputsFor(target) ?? [];
          const changedInput = [...inputs].filter(
            (input) => this.referenceRevision(input) !== baseline.get(input),
          );
          if (
            changedInput.length ||
            (this.externalCalculationInvalidations?.revisionFor(target) ?? 0) !==
              externalBaseline.get(target)
          )
            continue;
          if (!equivalentCalculatedValue(current[target], projected[target]))
            updates[target] = projected[target];
        }
        const changedOutputs = Object.keys(updates);
        const next = changedOutputs.length ? { ...current, ...updates } : current;
        // SETTLED MANATOS DECISION: publish B/C values to CTX under the SAME
        // immutable originPath. Their CTX events (not a second calculation
        // selector here) trigger dependent calculations and stop before A.
        // Relevant later mutations already supersede stale target generations.
        // Pending-state settlement is handled in finally. No value change
        // must not publish a second identical Entry draft/CTX mutation.
        const original = this.level.data.original;
        if (original && changedOutputs.length) {
          this.publishWithCalculationOrigin(originPath, () => {
            if (this.evaluationContext) {
              // SETTLED USER-APPROVED EVENT ARCHITECTURE: publish calculated
              // B/C at their EXACT CTX Field paths, in one native atomic CTX
              // event. The existing subscriber handles dependent calculations
              // and Field policy; never re-publish the whole Entry container.
              // A's immutable full originPath is inherited by this event.
              this.evaluationContext.setMembers(`${this.levelPath}.data.current`, updates);
            } else this.publishEdited(original, next, undefined, false);
          });
        }
      } catch (error) {
        if (this.disposed || requestVersion !== this.requestVersion) return;
        let relevant = false;
        const message = calculationFailureMessage(error);
        for (const target of targets) {
          if (this.targetCalculations.get(target) !== id) continue;
          this.targetCalculations.delete(target);
          if (
            (this.externalCalculationInvalidations?.revisionFor(target) ?? 0) !==
            externalBaseline.get(target)
          ) {
            continue;
          }
          this.failedCalculations.set(target, message);
          relevant = true;
        }
        if (relevant) {
          const entry = this.level.state.entry;
          this.setOwned('state.entry', {
            ...entry,
            calcsPending: this.targetCalculations.size > 0,
            blocked: true,
            saveReady: false,
            error: this.failedCalculations.values().next().value ?? message,
          });
        }
      } finally {
        // Superseded operations have no current targets; late completion is inert.
        if (!this.disposed && requestVersion === this.requestVersion)
          this.publishCalculationStatus();
      }
    })();
  }

  private applyField(
    field: string,
    value: unknown,
    historyOverride?: Readonly<Record<string, UiEntryFieldHistory>>,
    materializeAbsentUndefined = false,
  ): void {
    if (this.host.canEdit === false || this.authorizationRefreshPending) return;
    const { state, data } = this.level;
    if (!data.original || !data.current) return;
    const fieldState = state.fields[field];
    const metadata = this.runtime
      ? this.runtime.entityMetadata(this.entityKey)
      : allSysBOMetadata[this.entityKey as keyof typeof allSysBOMetadata];
    const definition = metadata?.fieldDefinition[field];
    if (!entryFieldOptionAllowed(fieldState, value, definition?.type)) return;
    const restriction = fieldState?.referenceRestriction;
    if (restriction && value != null && value !== '' && !Object.is(value, data.original[field])) {
      const target =
        metadata &&
        (relationshipForField(metadata, field)?.relationship.references.objectKey ??
          definition?.inverseRelationship?.objectKey);
      const candidate = target
        ? data.references[target]?.find(
            (row) =>
              typeof row.id === 'string' && row.id.toLowerCase() === String(value).toLowerCase(),
          )
        : undefined;
      if (
        !candidate ||
        !entryPolicyReferenceMatches(restriction, candidate) ||
        (candidate.__referenceFieldAvailability as Record<string, unknown> | undefined)?.[field] !==
          true
      )
        return;
    }
    const planned = planEntryFieldEdit(
      this.entityKey,
      field,
      value,
      data.current,
      data.history,
      {
        active: !this.disposed && !this.activatingUIView,
        loading: state.entry.loading,
        recoveryFailed: state.entry.recoveryFailed === true,
        saving: state.entry.saving,
        editable: state.fields[field]?.editable === true,
        materializeAbsentUndefined,
      },
      historyOverride,
      this.runtime,
    );
    if (!planned) return;
    // SETTLED, USER-APPROVED MANATOS ARCHITECTURE: setField writes ONLY the
    // requested Field value and its edit history to the authoritative CTX.
    // The existing CTX change event is the single universal calculation trigger.
    // A's immutable FULL canonical CTX pathname goes to the subscriber, which
    // evaluates B and C and STOPS before recalculating A on A->B->C->A.
    // No dependency lookup or calculation scheduling belongs in this method.
    // SETTLED USER DECISION: edit the actual CTX Field node. The CTX itself
    // emits EXACTLY this canonical Field pathname and starts A's cascade.
    // Never wrap the INITIAL A write in withOriginPath(A): that scope is for
    // B/C publications and intentionally prevents writing A again.
    // History is ordinary CTX bookkeeping, not another calculated-Field
    // selector or a fabricated state/data parent publication.
    if (planned.history) this.setOwned('data.history', planned.history);
    this.setOwned(`data.current.${field}`, value);
  }
  /** One native CTX2 Field event feeds the *existing* Entry status/policy.
   * The native host invokes this after a complete physical Field mutation,
   * never on calculated results, and not during coordinated loads/reloads.
   */
  notifyNativeCurrentFieldChanged(fields: readonly string[] = []): void {
    if (this.disposed) return;
    const { state, data } = this.level;
    if (!data.original || !data.current || state.entry.loading || state.entry.saving) return;
    // Legacy observes the changed Field pathname and advances this same
    // revision. CTX2 must do so on its own actual per-Field value event.
    for (const field of new Set(fields))
      this.fieldEditRevisions.set(field, this.referenceRevision(field) + 1);
    if (fields.length) {
      const current = reconcileEntryReadOnlyValues(
        this.entityKey,
        data.original,
        state.fields,
        data.current,
        state.entry.mode,
        state.entry.permissions,
        this.evaluationContext ?? this.nativePolicy,
        state.entry.uiViewKey,
        this.runtime,
        this.level.control.invocation.rules,
      );
      if (current !== data.current) {
        // Apply policy transitions to live Fields. Their CTX2 events update
        // dependent calculations and presentation through this same observer.
        for (const [key, value] of Object.entries(current)) {
          if (
            !equivalentCalculatedValue(value, data.current[key]) &&
            !equivalentCalculatedValue(value, this.level.data.current?.[key])
          )
            this.setOwned(`data.current.${key}`, value);
        }
        return;
      }
    }
    this.publishEdited(
      data.original,
      data.current,
      undefined,
      fields.length > 0 && !state.entry.recoveryFailed,
    );
  }
  async setField(field: string, value: unknown): Promise<void> {
    this.applyField(field, value);
  }
  async undoField(field: string): Promise<void> {
    const history = this.level.data.history[field];
    if (!history || history.cursor === 0) return;
    this.applyField(field, structuredClone(history.changes[history.cursor - 1]!.before), {
      ...this.level.data.history,
      [field]: { ...history, cursor: history.cursor - 1 },
    });
  }
  async redoField(field: string): Promise<void> {
    const history = this.level.data.history[field];
    if (!history || history.cursor >= history.changes.length) return;
    this.applyField(field, structuredClone(history.changes[history.cursor]!.after), {
      ...this.level.data.history,
      [field]: { ...history, cursor: history.cursor + 1 },
    });
  }
  revertField(field: string): Promise<void> {
    if (!this.level.state.fields[field]?.dirty) return Promise.resolve();
    return this.setField(field, this.level.data.original?.[field]);
  }
  /** One current-state Save predicate for edits and completed view transitions.
   * Error presence is semantic; empty error messages never grant Save eligibility.
   */
  private entrySaveStatus(
    aggregate: ReturnType<typeof deriveEntryFieldState>['aggregate'],
    entry: UiEntryLevel['state']['entry'],
    clearError = false,
  ): Pick<UiEntryLevel['state']['entry'], 'blocked' | 'calcsPending' | 'saveReady' | 'error'> {
    const ledgerFailure = this.externalCalculationInvalidations?.snapshot().failure;
    const error =
      this.failedCalculations.values().next().value ??
      (ledgerFailure != null
        ? `External calculation invalidation failed: ${ledgerFailure}`
        : null) ??
      (clearError ? null : entry.error);
    const blocked =
      aggregate.blocked ||
      this.failedCalculations.size > 0 ||
      error != null ||
      this.authorizationRefreshPending ||
      entry.recoveryFailed === true;
    const calcsPending = this.targetCalculations.size > 0 || this.host.calculationsPending === true;
    return {
      error,
      blocked,
      calcsPending,
      saveReady:
        ((entry.mode === 'create' &&
          this.host.canCommit !== false &&
          entry.permissions.create === true) ||
          (entry.mode === 'edit' &&
            this.recordRevision !== null &&
            this.host.canUpdate === true &&
            entry.permissions.update === true)) &&
        (aggregate.saveReady || (aggregate.valid && this.hasPendingSaveIntents())) &&
        ![...this.protectedOperations.values()].some((operation) => !operation.ready) &&
        !this.collectionWritesBlocked() &&
        this.ownedRecordDraftsValid() &&
        !this.hasOpenCollectionItemDraft() &&
        !blocked &&
        !calcsPending &&
        !this.host.calculationSaveBlocked &&
        !entry.loading &&
        !entry.saving &&
        !entry.switching &&
        !this.activatingUIView &&
        !this.externalCalculationSaveBlocked(),
    };
  }

  private publishEdited(
    original: Readonly<Record<string, unknown>>,
    current: Readonly<Record<string, unknown>>,
    history?: Readonly<Record<string, UiEntryFieldHistory>>,
    clearError = false,
    holdSaveForCTXEvent = false,
  ): void {
    const state = this.level.state;
    const data = this.level.data;
    const derived = deriveEntryFieldState(
      this.entityKey,
      original,
      current,
      state.entry.mode,
      state.entry.permissions,
      entryAvailableOptions(this.entityKey, 'EN', this.runtime),
      this.evaluationContext ?? this.nativePolicy,
      state.entry.uiViewKey,
      this.runtime,
      data.references,
      this.level.control.invocation.rules,
    );
    const status = this.entrySaveStatus(derived.aggregate, state.entry, clearError);
    const tabs = uiEntryTabs(this.entityKey, 'EN', {
      runtime: this.runtime,
      mode: state.entry.mode,
      permissions: state.entry.permissions,
      record: current,
      viewKey: state.entry.uiViewKey,
      expressionContext: this.evaluationContext ?? this.nativePolicy,
    });
    const nextState: UiEntryLevel['state'] = {
      ...state,
      fields: derived.fields,
      entry: {
        ...state.entry,
        activeTab: tabs.some((tab) => tab.id === state.entry.activeTab)
          ? state.entry.activeTab
          : (tabs[0]?.id ?? 'general'),
        // The title identifies the initially loaded record, never the edited draft.
        caption: state.entry.caption,
        pendingProtectedOperationCount: this.pendingProtectedOperationCount(),
        protectedOperationRevision: this.protectedOperationRevision,
        dirty: derived.aggregate.dirty || this.hasPendingSaveIntents(),
        valid: derived.aggregate.valid && this.ownedRecordDraftsValid(),
        ...status,
        // The synchronous CTX subscriber must register pending calculations
        // before this newly edited draft can ever become Save-eligible.
        saveReady: holdSaveForCTXEvent ? false : status.saveReady,
      },
    };
    // Status/Field-presentation changes are not record changes. In particular,
    // publishing unchanged data here can repeatedly invalidate another Entry's
    // absolute calculation dependency on our data.current parent path.
    if (original === data.original && current === data.current && history === undefined)
      this.setOwned('state', nextState);
    else this.publishOwned(nextState, { ...data, current, history: history ?? data.history });
  }
  dispose(): void {
    if (this.disposed) return;
    // An old Entry must never unregister the Field types of a new owner.
    if (this.evaluationContext?.get(this.host.levelPath) === this.ownedLevel) {
      for (const path of this.declaredFieldTypePaths)
        this.evaluationContext.unregisterDeclaredType(path);
    }
    this.disposed = true;
    this.renderer = null;
    this.cancelRecoveryWait?.();
    this.recordInvalidationPending = false;
    this.pendingSave = null;
    this.committedRefreshOwner = null;
    this.pictureResources.clear();
    this.protectedOperations.clear();
    this.childProtectedOperations.clear();
    this.unsubscribeExternal?.();
    this.unsubscribeExternal = null;
    this.targetCalculations.clear();
    this.failedCalculations.clear();
    this.externalCalculationInvalidations?.reset();
    this.requestVersion++;
    this.relatedGeneration++;
    const pending = this.viewTransition;
    if (pending)
      this.finishUIViewTransition(
        pending,
        new Error('Entry Surface was disposed during view switching.'),
      );
  }
}
