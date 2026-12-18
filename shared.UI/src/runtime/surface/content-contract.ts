/** Structural contract for Entry/List content, independent of any CTX owner.
 * The legacy Page host and the native physical CTX2 Page both implement it.
 */
export type UiRecordCommit = Readonly<{
  entityKey: string;
  recordId: string | null;
  kind: 'create' | 'update' | 'delete';
}>;

/** Narrow content-to-Surface contract. Content never creates, replaces, or disposes its Host. */
export interface UiSurfaceContentContext<
  T extends { control: object; state: object; layout: object; data: object },
> {
  readonly levelPath: string;
  readonly level: T;
  /** Optional readiness contracts: legacy host defaults to full features. */
  readonly canCommit?: boolean;
  /** Persisted Update is opt-in; legacy and unadapted hosts remain read-only for Save. */
  readonly canUpdate?: boolean;
  /** Current authenticated owner of this native resource, when available. */
  readonly savingUserId?: string | null;
  readonly savingPlatformId?: string | null;
  /** Native Entry may not reload while a child result is being handed back. */
  readonly canRefreshRecords?: boolean;
  notifyRecordCommitted?(commit: UiRecordCommit): void;
  readonly canTransitionUIView?: boolean;
  readonly canEdit?: boolean;
  /** Live calculation facts, not a delayed presentation snapshot. */
  readonly calculationsPending?: boolean;
  readonly calculationSaveBlocked?: boolean;
  subscribe(listener: (level: T) => void, label: string): () => void;
  set(relativePath: string, value: unknown): void;
  /** Single CTX revision for a coordinated state/data resource transition. */
  publish(state: T['state'], data: T['data']): void;
}
