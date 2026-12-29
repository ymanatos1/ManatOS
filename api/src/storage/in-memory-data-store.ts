import { AsyncLocalStorage } from 'node:async_hooks';

import {
  ConflictError,
  allManatOSStoredObjectDeclarations,
  allManatOSSubsystemMetadata,
  allManatOSEntityDeclarations,
  type SysBOEntity,
  type SysBOMetadata,
  type SysBOFieldMetadata,
  type ManatOSRelationshipMetadata,
  type SysBOApplication,
  type SysBOAvailability,
  type SysBOAvailabilityException,
  type SysBOGuard,
  type SysBOProject,
  type SysBOPost,
  type SysBOConfiguration,
  type SysBOExternalIdentity,
  type SysBOExtAuthProvider,
  type SysEmailAddress,
  type SysPrincipalEmailAddress,
  type SysTelephoneNumber,
  type SysPrincipalTelephoneNumber,
  type SysAddress,
  type SysPrincipalAddress,
  type SysBOLicense,
  type SysBOPrincipal,
  type SysBOUser,
  type SysBOUserInvitation,
  type SysBOPictureValue,
} from '@manatos/shared/modern';
import { operationContext } from '@manatos/shared/node';

import { findUniqueValue, InMemoryRepository } from './in-memory-repository.js';

import { JsonFilePersistence } from './json-file-persistence.js';
import { PictureFileStorage } from './picture-file-storage.js';

import type { DatabaseState, RecordSavingReceipt } from './types.js';

import type { StorageAdapter, StorageFlushResult } from './storage-adapter.js';
import { IN_MEMORY_JSON_ADAPTER_ID } from './adapters/in-memory-json/definition.js';
import { runStorageOperation } from './execution-context.js';
import {
  prepareActivePlatformMutation,
  validatePlatformDataIntegrity,
  type PendingRecordPurpose,
} from '../auth/platform-policy.js';
import { logExpiredTransaction } from '../logging/transaction-failure-log.js';
import { logTransactionFinalized } from '../logging/transaction-execution-log.js';
import {
  TransactionsSupport,
  type TransactionAction,
  type TransactionFinalizationResult,
} from './transactions-support.js';

/** Fields on which the authenticated identity and session-wide grants depend. */
export function sameUserSessionAuthority(before: SysBOUser, after: SysBOUser): boolean {
  return (
    before.id === after.id &&
    before.name === after.name &&
    before.email === after.email &&
    before.enabled === after.enabled &&
    before.emailVerified === after.emailVerified &&
    before.role === after.role &&
    before.platformId === after.platformId
  );
}

/**
 * Replaceable data-store adapter.
 *
 * Business services never need to know that this implementation
 * currently persists its data into a JSON file.
 *
 * A future SQL Server/PostgreSQL/etc. implementation should expose
 * equivalent storage behavior behind another adapter.
 */
export class InMemoryDataStore implements StorageAdapter {
  private committedState!: DatabaseState;
  private committedRevision = 0;
  private workingState: DatabaseState | null = null;

  /** Public readers see committed rows; only an owning transaction sees its draft. */
  private get state(): DatabaseState {
    const explicit = this.explicitTransactionScope.getStore();
    const transaction = this.transactionScope.getStore();
    if (!explicit && !transaction) return this.committedState;
    if (
      this.workingState &&
      (explicit
        ? explicit.transactionId === this.activeExplicitTransaction && transaction?.active !== false
        : transaction?.active === true)
    )
      return this.workingState;
    throw new ConflictError(
      'TRANSACTION_OPERATION_UNSUPPORTED',
      'Datastore transaction context is no longer active.',
      'Start a new transaction before accessing transactional records.',
    );
  }

  private readonly repositories = new Map<string, InMemoryRepository<SysBOEntity>>();
  private readonly pictureStorage: PictureFileStorage;

  /** Security notifications are published only when the transaction has finished. */
  onUserAuthorizationChanged?: (userId: string) => void;

  public sysUsers!: InMemoryRepository<SysBOUser>;

  public sysPrincipals!: InMemoryRepository<SysBOPrincipal>;

  public sysEmailAddresses!: InMemoryRepository<SysEmailAddress>;
  public sysPrincipalEmailAddresses!: InMemoryRepository<SysPrincipalEmailAddress>;
  public sysTelephoneNumbers!: InMemoryRepository<SysTelephoneNumber>;
  public sysPrincipalTelephoneNumbers!: InMemoryRepository<SysPrincipalTelephoneNumber>;
  public sysAddresses!: InMemoryRepository<SysAddress>;
  public sysPrincipalAddresses!: InMemoryRepository<SysPrincipalAddress>;

  public sysAvailabilities!: InMemoryRepository<SysBOAvailability>;
  public sysAvailabilityExceptions!: InMemoryRepository<SysBOAvailabilityException>;

  public sysApplications!: InMemoryRepository<SysBOApplication>;
  public sysGuards!: InMemoryRepository<SysBOGuard>;
  public sysProjects!: InMemoryRepository<SysBOProject>;
  public sysPosts!: InMemoryRepository<SysBOPost>;

  public sysConfigurations!: InMemoryRepository<SysBOConfiguration>;

  public sysLicenses!: InMemoryRepository<SysBOLicense>;

  public sysExtAuthProviders!: InMemoryRepository<SysBOExtAuthProvider>;

  constructor(private readonly persistence: JsonFilePersistence) {
    this.pictureStorage = new PictureFileStorage(persistence.pictureRootDirectory());
    this.transactions = new TransactionsSupport({
      coordinateExpiry: (transactionId, ownerId, operation) =>
        this.serializeMutation(() =>
          this.transactionScope.run({}, () =>
            this.explicitTransactionScope.run({ transactionId, ownerId }, operation),
          ),
        ),
      onFinalized: async (result) => {
        // Keep the durable recovery marker on any failed compensation. If removing
        // the marker itself fails, record that as a failed terminal outcome too.
        if (result.failures.length === 0) {
          try {
            await this.persistence.clearRecoveryPending();
          } catch (error) {
            result.failures.push({
              description: 'Clear durable transaction recovery marker',
              message: error instanceof Error ? error.message : String(error),
            });
          }
        }
        if (result.failures.length)
          this.recoveryFailure = `Transaction '${result.transactionId}' finalization failed.`;
        if (this.activeExplicitTransaction === result.transactionId) {
          this.finishTransaction(result.phase === 'commit' && result.failures.length === 0);
          this.activeExplicitTransaction = null;
        }
        logTransactionFinalized(result);
      },
      onExpired: (result) => {
        logExpiredTransaction(result);
      },
    });
  }

  async writePicture(
    entityKey: string,
    recordId: string,
    fieldKey: string,
    contentType: SysBOPictureValue['contentType'],
    bytes: Buffer,
    revision: string,
  ): Promise<void> {
    await this.mutate(() =>
      this.pictureStorage.write(entityKey, recordId, fieldKey, contentType, bytes, revision),
    );
  }

  readPicture(
    entityKey: string,
    recordId: string,
    fieldKey: string,
    picture: SysBOPictureValue,
  ): Promise<Buffer | null> {
    return this.pictureStorage.read(entityKey, recordId, fieldKey, picture);
  }

  deletePicture(
    entityKey: string,
    recordId: string,
    fieldKey: string,
    picture: SysBOPictureValue | null | undefined,
  ): Promise<void> {
    return this.mutate(() => this.pictureStorage.delete(entityKey, recordId, fieldKey, picture));
  }

  async writePictureItem(
    entityKey: string,
    recordId: string,
    fieldKey: string,
    pictureId: string,
    contentType: SysBOPictureValue['contentType'],
    bytes: Buffer,
    revision: string,
  ): Promise<void> {
    await this.mutate(() =>
      this.pictureStorage.writeItem(
        entityKey,
        recordId,
        fieldKey,
        pictureId,
        contentType,
        bytes,
        revision,
      ),
    );
  }

  readPictureItem(
    entityKey: string,
    recordId: string,
    fieldKey: string,
    picture: SysBOPictureValue,
  ): Promise<Buffer | null> {
    return this.pictureStorage.readItem(entityKey, recordId, fieldKey, picture);
  }

  deletePictureItem(
    entityKey: string,
    recordId: string,
    fieldKey: string,
    picture: SysBOPictureValue,
  ): Promise<void> {
    return this.mutate(() =>
      this.pictureStorage.deleteItem(entityKey, recordId, fieldKey, picture),
    );
  }

  /**
   * Load persisted data and build repositories over the resulting
   * in-memory collections.
   */
  async initialize(): Promise<void> {
    await this.persistence.assertRecoveryClear();
    this.committedState = await this.persistence.load();
    this.committedRevision++;

    this.rebuild();
  }

  /** Immutable permission summaries may be reused only at this committed revision. */
  get authorizationRevision(): number | null {
    return this.recoveryFailure ? null : this.committedRevision;
  }

  /** Optimistic read consistency: no successful multi-step read may span a
   * committed-state publication. Capture before reading/authorizing, check
   * immediately before returning the result. No copies or writer lock. */
  beginCommittedRead(): () => void {
    const revision = this.committedRevision;
    const recoveryFailure = this.recoveryFailure;
    return () => {
      if (revision !== this.committedRevision || recoveryFailure !== this.recoveryFailure)
        throw new ConflictError(
          'RECORD_LOAD_REVISION_CONFLICT',
          'Committed datastore state changed during reading.',
          'Data changed during loading. Reload and try again.',
        );
    };
  }

  /** Authentication must use the committed User identity and authority. */
  committedUser(id: string): SysBOUser | null {
    if (this.recoveryFailure) return null;
    return this.committedState.sysUsers.get(id) ?? null;
  }

  /** Resolve credentials and trusted identity lookups against committed Users only. */
  committedUserByIdentity(identity: string): SysBOUser | null {
    if (this.recoveryFailure) return null;
    const users = this.committedState.sysUsers;
    return (
      findUniqueValue(users.values(), 'name', identity) ??
      findUniqueValue(users.values(), 'email', identity.trim().toLowerCase())
    );
  }

  /** Committed source rows shared by Account projection and organizational authorization. */
  committedAuthorizationRows(
    objectKey: string,
  ): ReadonlyMap<string, Readonly<Record<string, unknown>>> | null {
    if (this.recoveryFailure) return null;
    const state = this.committedState;
    const rows =
      objectKey === 'sys-principals'
        ? state.sysPrincipals
        : objectKey === 'sys-licenses'
          ? state.sysLicenses
          : objectKey === 'sys-users'
            ? state.sysUsers
            : objectKey === 'sys-projects'
              ? state.sysProjects
              : null;
    return rows as unknown as ReadonlyMap<string, Readonly<Record<string, unknown>>> | null;
  }

  committedExtensionRecord(
    collection: string,
    id: string,
  ): Readonly<Record<string, unknown>> | null {
    return this.recoveryFailure
      ? null
      : (this.committedState.extensions[collection]?.get(id) ?? null);
  }

  /** Publish only after successful durable finalization. Keep committed Map identities
   * stable for long-lived readers and discard the isolated draft on failure. */
  private finishTransaction(committed: boolean): void {
    const draft = this.workingState;
    this.workingState = null;
    if (!committed || !draft) return;
    const before = this.onUserAuthorizationChanged ? new Map(this.committedState.sysUsers) : null;
    this.restoreState(this.committedState, draft);
    this.committedRevision++;
    if (!before || !this.onUserAuthorizationChanged) return;
    for (const [id, user] of before) {
      const current = this.committedState.sysUsers.get(id);
      if (!current || !sameUserSessionAuthority(user, current)) this.onUserAuthorizationChanged(id);
    }
  }

  /**
   * External authentication identities.
   *
   * These currently use their Map directly rather than the generic
   * SysBO repository abstraction.
   */
  externalIdentities(): Map<string, SysBOExternalIdentity> {
    return this.state.sysExternalIdentities;
  }

  /**
   * SysBOUser <-> SysBOPrincipal relationships.
   */

  /**
   * User invitation records.
   */
  userInvitations(): Map<string, SysBOUserInvitation> {
    return this.state.sysUserInvitations;
  }

  /**
   * Resolve a persisted collection by canonical ManatOS metadata key.
   * Relationship/delete planning uses this instead of hard-coding one target
   * entity at a time. Resolve the collection inside the operation that uses it;
   * a Map obtained before a transaction is not that transaction's writable view.
   * Future adapters can provide the equivalent metadata-key lookup.
   */
  collectionForObjectKey(objectKey: string): Map<string, Record<string, unknown>> | null {
    const declaration = allManatOSStoredObjectDeclarations[objectKey];
    if (!declaration) return null;
    return (this.state[declaration.name] as Map<string, Record<string, unknown>>) ?? null;
  }

  /** A single repository instance per declared first-class Entity. */
  repositoryForObjectKey(objectKey: string): InMemoryRepository<SysBOEntity> | null {
    return this.repositories.get(objectKey) ?? null;
  }

  /** Read an optional platform extension record without synthesizing or persisting a row. */
  extensionRecord(collection: string, id: string): Readonly<Record<string, unknown>> | null {
    return this.state.extensions[collection]?.get(id) ?? null;
  }

  /** Only the server-owned persistence operation may alter an extension row. */
  writeExtensionRecord(
    collection: string,
    id: string,
    changes: Readonly<Record<string, unknown>>,
  ): void {
    if (!this.transactionScope.getStore())
      throw new Error('Extension write requires a transaction.');
    const records = (this.state.extensions[collection] ??= new Map());
    records.set(id, { ...records.get(id), ...structuredClone(changes), id });
  }

  /** The base identity owns extension rows across every platform. */
  deleteRecordExtensions(objectKey: string, id: string): void {
    if (!this.transactionScope.getStore())
      throw new Error('Extension deletion requires a transaction.');
    for (const subsystem of Object.values(allManatOSSubsystemMetadata)) {
      const extension = subsystem.entityExtensions?.[objectKey];
      if (extension?.storage) this.state.extensions[extension.storage.collection]?.delete(id);
    }
  }

  recordSavingReceipt(submissionId: string): RecordSavingReceipt | undefined {
    return this.state.recordSavingReceipts.get(submissionId);
  }

  registerRecordSavingReceipt(submissionId: string, receipt: RecordSavingReceipt): void {
    if (!this.transactionScope.getStore()) throw new Error('Save receipt requires a transaction.');
    if (this.state.recordSavingReceipts.has(submissionId))
      throw new Error('Duplicate Record Saving receipt.');
    this.state.recordSavingReceipts.set(submissionId, { ...receipt });
  }

  settleRecordSavingNotice(submissionId: string, notice: string | undefined): void {
    if (!this.transactionScope.getStore()) throw new Error('Save receipt requires a transaction.');
    const receipt = this.recordSavingReceipt(submissionId);
    if (!receipt || receipt.cancelled) throw new Error('Committed Save receipt required.');
    const updated = { ...receipt };
    if (notice) updated.notice = notice;
    else delete updated.notice;
    this.state.recordSavingReceipts.set(submissionId, updated);
  }

  private readonly transactionScope = new AsyncLocalStorage<{
    active?: boolean;
    platformMutation?: NonNullable<ReturnType<typeof prepareActivePlatformMutation>>;
  }>();

  /** Internal Save/Commit admission only; never use for public record reads. */
  permitsPendingPlatformRecord(
    userId: string | undefined,
    entityKey: string,
    id: string,
    purpose: PendingRecordPurpose,
  ): boolean {
    const policy = this.transactionScope.getStore()?.platformMutation;
    return Boolean(
      policy && policy.actorId === userId && policy.pending?.(this.state, entityKey, id, purpose),
    );
  }

  /** Authorize only the canonical calculated root endpoint, not a read of its record. */
  permitsDerivedPlatformReference(
    userId: string | undefined,
    entityKey: string,
    fields: Readonly<Record<string, SysBOFieldMetadata>>,
    relationship: ManatOSRelationshipMetadata,
    source: Readonly<Record<string, unknown>>,
    targetKey: string,
    targetId: string,
  ): boolean {
    const policy = this.transactionScope.getStore()?.platformMutation;
    return Boolean(
      policy &&
      policy.actorId === userId &&
      policy.derivedReference?.(
        this.state,
        entityKey,
        fields,
        relationship,
        source,
        targetKey,
        targetId,
      ),
    );
  }

  /** Both identity writers use the same captured transaction authority. */
  permitsPlatformIdentityAssignment(
    actorId: string | undefined,
    principalId: string | undefined,
    userId: string | null,
  ): boolean {
    const policy = this.transactionScope.getStore()?.platformMutation;
    return Boolean(
      policy &&
      policy.actorId === actorId &&
      policy.identityAssignment?.(this.state, principalId, userId),
    );
  }

  /** In-process serialization for each complete datastore step, including its JSON save. */
  private transactionTail: Promise<void> = Promise.resolve();
  private activeExplicitTransaction: string | null = null;
  private recoveryFailure: string | null = null;

  private async serializeMutation<T>(action: () => Promise<T>): Promise<T> {
    const previous = this.transactionTail;
    let release!: () => void;
    this.transactionTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await action();
    } finally {
      release();
    }
  }

  /** Coordinate all externally initiated writes; nested datastore steps retain the lock. */
  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    if (this.transactionScope.getStore()) {
      this.assertMutationAllowed();
      return operation();
    }
    return this.serializeMutation(async () => {
      this.assertMutationAllowed();
      return operation();
    });
  }

  /** A standalone JSON save is marked before it reaches disk. The marker
   * survives crashes and failed writes; a successful save clears it. Explicit
   * transactions already hold their marker until finalization. */
  private async persistStandalone(): Promise<void> {
    try {
      await this.persistence.markRecoveryPending('Standalone JSON write');
      await this.persistence.save(this.state);
      await this.persistence.clearRecoveryPending();
    } catch (error) {
      this.recoveryFailure = 'Standalone JSON persistence or recovery-marker cleanup failed.';
      throw error;
    }
  }

  private assertNoDirectExplicitSave(): void {
    if (this.explicitTransactionScope.getStore())
      throw new ConflictError(
        'TRANSACTION_OPERATION_UNSUPPORTED',
        'Direct save/flush is not supported inside an explicit transaction.',
        'Use a transactional service operation instead.',
      );
  }

  private assertMutationAllowed(): void {
    if (this.recoveryFailure)
      throw new ConflictError(
        'TRANSACTION_RECOVERY_REQUIRED',
        this.recoveryFailure,
        'Datastore recovery is required before further changes.',
      );
    const active = this.activeExplicitTransaction;
    if (active && this.explicitTransactionScope.getStore()?.transactionId !== active)
      throw new ConflictError(
        'TRANSACTION_BUSY',
        'Datastore has an active explicit transaction.',
        'Complete the current transaction before making another change.',
      );
    // Reject detached callbacks that retained a completed transaction context.
    if (this.transactionScope.getStore() || this.explicitTransactionScope.getStore())
      void this.state;
  }

  private readonly explicitTransactionScope = new AsyncLocalStorage<{
    transactionId: string;
    ownerId: string;
    serverOwned?: true;
  }>();

  private readonly transactions: TransactionsSupport;

  async beginTransaction(ownerId: string): Promise<string> {
    return this.serializeMutation(async () => {
      this.assertMutationAllowed();
      if (this.activeExplicitTransaction)
        throw new ConflictError(
          'TRANSACTION_BUSY',
          'Datastore already has an active explicit transaction.',
          'Complete the current transaction before starting another.',
        );
      // Mark before opening the journal: a process restart while the transaction
      // is active must never silently accept its potentially partial writes.
      try {
        await this.persistence.markRecoveryPending('Explicit datastore transaction');
      } catch (error) {
        this.recoveryFailure = 'Cannot establish durable explicit-transaction recovery protection.';
        throw error;
      }
      try {
        const draft = structuredClone(this.committedState);
        const id = this.transactions.begin(ownerId);
        this.workingState = draft;
        this.activeExplicitTransaction = id;
        return id;
      } catch (error) {
        this.recoveryFailure = 'Explicit transaction journal creation failed.';
        throw error;
      }
    });
  }

  commitTransaction(
    transactionId: string,
    ownerId: string,
  ): Promise<TransactionFinalizationResult> {
    return this.serializeMutation(() =>
      this.transactionScope.run({}, () =>
        this.explicitTransactionScope.run({ transactionId, ownerId }, () =>
          this.transactions.commit(transactionId, ownerId),
        ),
      ),
    );
  }

  rollbackTransaction(
    transactionId: string,
    ownerId: string,
  ): Promise<TransactionFinalizationResult> {
    return this.serializeMutation(() =>
      this.transactionScope.run({}, () =>
        this.explicitTransactionScope.run({ transactionId, ownerId }, () =>
          this.transactions.rollback(transactionId, ownerId),
        ),
      ),
    );
  }

  acquireExplicitTransactionOperation(transactionId: string, ownerId: string): void {
    this.transactions.acquireOperation(transactionId, ownerId);
  }

  releaseExplicitTransactionOperation(transactionId: string, ownerId: string): void {
    this.transactions.releaseOperation(transactionId, ownerId);
  }

  runInExplicitTransaction<T>(transactionId: string, ownerId: string, operation: () => T): T {
    this.transactions.assertOwned(transactionId, ownerId);
    if (this.activeExplicitTransaction !== transactionId)
      throw new Error('Explicit transaction no longer owns the datastore.');
    return this.explicitTransactionScope.run({ transactionId, ownerId }, operation);
  }

  /** Supporting Save writers may run only in the existing server-owned journal,
   * not in a caller-owned transaction or a detached asynchronous callback. */
  assertJournaledSavingContext(ownerId: string): void {
    const context = this.explicitTransactionScope.getStore();
    if (
      !context?.serverOwned ||
      context.ownerId !== ownerId ||
      context.transactionId !== this.activeExplicitTransaction ||
      !this.transactionScope.getStore()?.active
    )
      throw new Error('Supporting Record Saving requires the owning Save transaction.');
    this.assertMutationAllowed();
  }

  /** A nested operation must use the enclosing transaction rather than open a second journal. */
  hasActiveTransaction(): boolean {
    return this.transactionScope.getStore()?.active === true;
  }

  hasExplicitTransaction(): boolean {
    return Boolean(this.explicitTransactionScope.getStore());
  }

  registerExplicitTransactionActions(
    description: string,
    actions: { commit?: TransactionAction[]; rollback?: TransactionAction[] },
  ): void {
    const context = this.explicitTransactionScope.getStore();
    if (!context) return;
    this.transactions.register(context.transactionId, context.ownerId, actions, description);
  }

  /** Server-owned aggregate Save with the existing durable resource journal.
   * One datastore snapshot and one finalization; no transaction escapes to the caller. */
  async executeJournaledTransaction<T>(ownerId: string, operation: () => Promise<T>): Promise<T> {
    if (this.hasExplicitTransaction() || this.transactionScope.getStore())
      throw new Error('Independent Save cannot join another transaction.');
    const id = await this.beginTransaction(ownerId);
    let result: T;
    try {
      this.acquireExplicitTransactionOperation(id, ownerId);
      try {
        result = await this.runInExplicitTransaction(id, ownerId, () =>
          this.explicitTransactionScope.run({ transactionId: id, ownerId, serverOwned: true }, () =>
            this.executeTransaction(operation),
          ),
        );
      } finally {
        this.releaseExplicitTransactionOperation(id, ownerId);
      }
    } catch (error) {
      const rolledBack = await this.rollbackTransaction(id, ownerId);
      if (rolledBack.failures.length)
        throw new Error('Record Saving rollback outcome is uncertain.');
      throw error;
    }
    const committed = await this.commitTransaction(id, ownerId);
    if (committed.failures.length)
      throw new Error('Record Saving finalization outcome is uncertain.');
    return result;
  }

  /**
   * Execute a mutating operation using lightweight transaction-like
   * semantics.
   *
   * Before the operation begins, the complete in-memory state is cloned into
   * an isolated working view (or an explicit transaction step savepoint).
   * Only successful durable finalization publishes the working view.
   *
   * This is intentionally a demonstration implementation rather than
   * a replacement for real database transactions.
   */
  async executeTransaction<T>(operation: () => Promise<T>): Promise<T> {
    // Nested service operations participate in the outer transaction. Only the
    // outermost boundary snapshots/saves/rolls back the complete datastore.
    if (this.transactionScope.getStore()) {
      this.assertMutationAllowed();
      return operation();
    }

    return this.serializeMutation(async () => {
      this.assertMutationAllowed();
      return runStorageOperation(IN_MEMORY_JSON_ADAPTER_ID, 'transaction', () =>
        operationContext.run('Execute datastore transaction', () =>
          this.transactionScope.run({ active: true }, async () => {
            const explicit = this.explicitTransactionScope.getStore();
            // An implicit transaction uses its existing clone as a private draft.
            // An explicit step still needs a savepoint for its own compensation.
            const snapshot = explicit ? structuredClone(this.state) : this.committedState;
            if (!explicit) this.workingState = structuredClone(snapshot);

            let persistenceAttempted = false;
            let committed = false;
            try {
              const policy = prepareActivePlatformMutation(this.committedState, snapshot);
              const transaction = this.transactionScope.getStore()!;
              if (policy) transaction.platformMutation = policy;
              const result = await operation();
              delete transaction.platformMutation;
              policy?.validate(this.state);
              validatePlatformDataIntegrity(snapshot, this.state);

              if (!explicit) {
                // The marker must exist BEFORE the JSON rename to detect a
                // process crash or a partially completed implicit save.
                try {
                  await this.persistence.markRecoveryPending('Implicit datastore transaction');
                } catch (error) {
                  this.recoveryFailure =
                    'Cannot establish durable implicit-transaction recovery protection.';
                  throw error;
                }
              }
              persistenceAttempted = true;
              await this.persistence.save(this.state);
              if (!explicit) await this.persistence.clearRecoveryPending();

              if (explicit) {
                this.transactions.register(
                  explicit.transactionId,
                  explicit.ownerId,
                  {
                    rollback: [
                      {
                        description: 'Restore datastore snapshot',
                        execute: async () => {
                          this.restoreState(this.state, snapshot);
                          await this.persistence.save(this.state);
                        },
                      },
                    ],
                  },
                  'Persist datastore operation',
                );
              }

              committed = !explicit;
              return result;
            } catch (error) {
              // Restore only the owning explicit transaction's failed step.
              // An implicit draft has never touched the committed state.
              if (explicit) this.restoreState(this.state, snapshot);
              if (!explicit && persistenceAttempted) {
                // The prior JSON save may have partially reached disk. Do not
                // allow another write to compound uncertain durable state.
                this.recoveryFailure = 'Implicit datastore persistence may be incomplete.';
              }

              if (explicit && persistenceAttempted) {
                // The durable JSON write itself failed. Its exact on-disk outcome may
                // be uncertain, so enlist a rollback persistence attempt even though
                // this business step did not complete successfully. The outer Entry
                // transaction will report a second persistence failure as a rollback
                // failure while preserving the original write error as primary.
                this.transactions.register(
                  explicit.transactionId,
                  explicit.ownerId,
                  {
                    rollback: [
                      {
                        description: 'Re-persist restored datastore after failed JSON write',
                        execute: () => this.persistence.save(this.state),
                      },
                    ],
                  },
                  'Recover failed datastore persistence',
                );
              }

              throw error;
            } finally {
              const transaction = this.transactionScope.getStore()!;
              delete transaction.platformMutation;
              transaction.active = false;
              if (!explicit) this.finishTransaction(committed);
            }
          }),
        ),
      );
    });
  }

  private restoreState(target: DatabaseState, snapshot: DatabaseState): void {
    restoreMap(target.recordSavingReceipts, snapshot.recordSavingReceipts);
    for (const key of Object.keys(target.extensions)) {
      if (!(key in snapshot.extensions)) delete target.extensions[key];
    }
    for (const [key, records] of Object.entries(snapshot.extensions)) {
      if (!target.extensions[key]) target.extensions[key] = new Map();
      restoreMap(target.extensions[key], records);
    }
    for (const { name } of Object.values(allManatOSStoredObjectDeclarations)) {
      restoreMap(target[name] as Map<string, unknown>, snapshot[name] as Map<string, unknown>);
    }
  }

  /**
   * Explicitly persist the current state.
   */
  async save(): Promise<void> {
    await this.mutate(() => {
      this.assertNoDirectExplicitSave();
      return this.persistStandalone();
    });
  }

  /**
   * Explicitly flush the current in-memory database into its configured
   * persistent backing store.
   *
   * For this adapter that means writing the complete current state into
   * data/database.json through JsonFilePersistence.
   *
   * Future database adapters can implement this differently. A normal SQL
   * adapter, for example, may report that no explicit flush is required
   * because each committed transaction is already durable.
   */
  async flush(): Promise<StorageFlushResult> {
    await this.mutate(() => {
      this.assertNoDirectExplicitSave();
      return this.persistStandalone();
    });

    return {
      provider: 'InMemory',
      persistence: 'JSON',
      flushed: true,
      timestamp: new Date().toISOString(),
      details: 'Current in-memory database state was persisted successfully.',
    };
  }

  /**
   * Lightweight datastore health check.
   *
   * It intentionally performs no write operation.
   */
  healthCheck() {
    if (!this.state) {
      return {
        status: 'error' as const,

        provider: 'InMemory',

        persistence: 'JSON',
      };
    }

    return {
      status: 'ok' as const,

      provider: 'InMemory',

      persistence: 'JSON',
    };
  }

  /**
   * Create stable repository instances that resolve the current transaction view.
   * A service never retains a transaction-specific backing Map.
   */
  private rebuild(): void {
    this.repositories.clear();
    for (const declaration of Object.values(allManatOSEntityDeclarations)) {
      const records = () => {
        const rows = this.collectionForObjectKey(declaration.key);
        if (!rows) throw new Error(`Missing datastore collection: ${declaration.key}`);
        return rows as unknown as Map<string, SysBOEntity>;
      };
      records();
      const repository = new InMemoryRepository(
        records,
        declaration.metadata as unknown as SysBOMetadata<SysBOEntity>,
      );
      this.repositories.set(declaration.key, repository);
      // Preserve the existing typed repository properties used by specialized services.
      Object.defineProperty(this, declaration.name, {
        value: repository,
        writable: true,
        configurable: true,
      });
    }
  }
}

/**
 * Restore a Map without changing its identity. Committed Maps never receive
 * draft values until successful finalization.
 */
function restoreMap<K, V>(target: Map<K, V>, snapshot: Map<K, V>): void {
  for (const key of target.keys()) {
    if (!snapshot.has(key)) target.delete(key);
  }
  for (const [key, value] of snapshot) {
    target.set(key, value);
  }
}
