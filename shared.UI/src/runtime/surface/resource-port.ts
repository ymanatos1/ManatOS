import type {
  RecordSavingPayload,
  RecordSavingRecoveryRequest,
  RecordSavingDeletionConfirmation,
  SharedFavoredListIntent,
} from '@manatos/shared/modern';

/** The mutation committed, but its authorized Entry projection must be refreshed.
 * This is a UI resource-envelope fact, never a business Field or API write input. */
export const UI_ENTRY_SAVE_REFRESH_REQUIRED = '__saveRefreshRequired';

/** Framework-neutral resource requests. No bearer tokens or cookies enter this contract. */
export interface UiRelatedRecordRequest {
  readonly entityKey: string;
  readonly ids: readonly string[];
}
/** Grouped arrays of Entry-presentation projections from the generic GET API. */
export type UiRelatedRecords = Readonly<
  Record<string, readonly Readonly<Record<string, unknown>>[]>
>;

/** Existing API relationship-deletion preview, projected without granting authority. */
export interface UiEntryDeleteImpact {
  readonly targetObjectKey: string;
  readonly targetId: string;
  readonly authorized: boolean;
  readonly canExecute: boolean;
  readonly requiresConfirmation: boolean;
  readonly impacts: readonly Readonly<{
    objectKey: string;
    objectName: string;
    relationship: string;
    count: number;
    action: 'cascade' | 'unlink' | 'set-null' | 'retain' | 'restrict';
  }>[];
}

export type UiEntryActionIntent =
  Readonly<{ kind: 'delete-impact' | 'delete' }> | Readonly<{ kind: 'command'; command: string }>;

export type UiSurfaceResourceRequest =
  | Readonly<{ kind: 'sysbo.provider-definitions' }>
  | Readonly<{
      kind: 'sysbo.shared-favored-lists';
      intent: SharedFavoredListIntent;
      listPlatformId?: string;
    }>
  | Readonly<{ kind: 'sysbo.list'; entityKey: string; query: Readonly<Record<string, string>> }>
  | Readonly<{
      kind: 'sysbo.entry';
      entityKey: string;
      recordId: string;
      includeRelated?: readonly string[] | 'all';
    }>
  | Readonly<{
      kind: 'sysbo.related';
      entityKey: string;
      recordId: string;
      collectionKey: string;
    }>
  | Readonly<{
      kind: 'sysbo.organization';
      entityKey: string;
      recordId: string;
      viewKey: string;
      tabId: string;
    }>
  | Readonly<{ kind: 'sysbo.entry-draft'; entityKey: string }>
  | Readonly<{
      kind: 'sysbo.entry-save';
      entityKey: string;
      payload: RecordSavingPayload | RecordSavingRecoveryRequest;
    }>
  | Readonly<{
      kind: 'sysbo.entry-action';
      entityKey: string;
      recordId: string;
      intent: UiEntryActionIntent;
    }>
  | Readonly<{ kind: 'sysbo.expression-function'; functionName: string; args: readonly unknown[] }>
  | Readonly<{ kind: 'sysbo.references'; targets: readonly UiRelatedRecordRequest[] }>
  | Readonly<{
      kind: 'sysbo.reference-choice';
      sourceEntity: string;
      sourceId: string;
      field: string;
      candidateId: string;
      sourceDraft?: Readonly<Record<string, unknown>>;
    }>;

/** The operation owner may allow one continuation after confirmed pre-dispatch expiry. */
export interface UiSurfaceRequestOptions {
  readonly shouldContinue: () => boolean;
  /** Original authenticated Entry owner, not an authorization grant. */
  readonly expectedUserId?: string;
}

export interface UiSurfaceResourcePort {
  request<T>(request: UiSurfaceResourceRequest, options?: UiSurfaceRequestOptions): Promise<T>;
}
export class UiSurfaceResourceFailure extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly execution?: 'rejected-before-dispatch' | 'rejected' | 'unknown',
    readonly deletionConfirmation?: RecordSavingDeletionConfirmation,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'UiSurfaceResourceFailure';
  }
  get ownerMismatch(): boolean {
    return (
      this.status === 403 &&
      (this.code === 'ENTRY_OWNER_CHANGED' || this.code === 'SAVE_OWNER_CHANGED') &&
      this.execution === 'rejected-before-dispatch'
    );
  }
  get recoverableSessionExpiry(): boolean {
    return (
      this.ownerMismatch ||
      (this.status === 401 &&
        (this.code === 'SESSION_EXPIRED' ||
          this.code === 'INVALID_ACCESS_TOKEN' ||
          this.code === 'AUTHENTICATION_REQUIRED') &&
        this.execution === 'rejected-before-dispatch')
    );
  }
}
