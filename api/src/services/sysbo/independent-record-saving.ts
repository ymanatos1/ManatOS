import { submissionFingerprint as digest } from '../../storage/submission-fingerprint.js';
import {
  ConflictError,
  NotFoundError,
  ForbiddenAppError,
  ValidationAppError,
  recordSavingRecoveryRequest,
  RECORD_SAVING_REPLAY_CHANGED,
  RECORD_SAVING_NOTICE,
  RECORD_SAVING_REVISION,
  prepareRecordSavingPayload,
  isRecordSavingField,
  type RecordSavingResult,
  type OwnedRecordProjections,
  type OwnedRecordProjection,
  type SysBOEntity,
} from '@manatos/shared/modern';
import type { AuditActor } from '../../audit/audit-service.js';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import type { CommittedRecordSavingReceipt } from '../../storage/types.js';
import {
  recordSavingRevision,
  persistRecordValues,
  type OrdinaryRecordSavingOwner,
  type RecordSavingOperationAuthority,
} from './record-saving.js';
import {
  createSavingEffects,
  stageRelatedCollectionWrites,
  finalizeSavingEffects,
  type RecordSavingCollectionAccess,
} from './related-collection-saving.js';
import {
  prepareOwnedRecordPlan,
  persistOwnedForwardTargets,
  stageOwnedRecordEffects,
  confirmOwnedForwardTargets,
  type OwnedRecordSavingAccess,
  type WrittenOwnedRecords,
} from './owned-record-saving.js';
import type { InverseReferenceWriter } from './inverse-reference-saving.js';
import { fitRichResponseBudget } from './related-collection-resolution.js';
import { effectiveOwnedRecordBindings } from './owned-record-ownership.js';

/** Trusted capabilities selected by the service/router, not by submission
 * keys. The owned capability must also provide the authoritative rich result
 * so unavailable or incomplete resources can never commit as a successful Save. */
export interface IndependentRecordSavingAccess<T extends SysBOEntity> {
  readonly collections: RecordSavingCollectionAccess;
  readonly inverseWriter?: InverseReferenceWriter;
  readonly authorizeOperation?: RecordSavingOperationAuthority;
  readonly owned?: {
    readonly access: OwnedRecordSavingAccess;
    readonly rootWithReferenceAuthority: (
      authorize: WrittenOwnedRecords['authorizeRootReference'],
    ) => OrdinaryRecordSavingOwner<T>;
    readonly read: (root: T, keys: readonly string[]) => Promise<OwnedRecordProjections>;
  };
}

/** One ordinary independent Save transaction. No client-owned transactions or
 * operation lists. The existing CRUD/domain owner still controls the base write.
 * The HTTP owner provides the existing domain CRUD and authorization boundary. */
export async function saveOrdinaryRecord<T extends SysBOEntity>(
  store: InMemoryDataStore,
  owner: OrdinaryRecordSavingOwner<T>,
  input: unknown,
  actor: AuditActor,
  aggregate?: IndependentRecordSavingAccess<T>,
): Promise<RecordSavingResult> {
  if (!actor.userId || actor.source !== 'user')
    throw new ValidationAppError('Record Saving requires an authenticated actor.');
  if (store.hasExplicitTransaction())
    throw new ValidationAppError('Record Saving cannot join a caller-owned transaction.');
  const recovery = recordSavingRecoveryRequest(input);
  const scope = (submissionId: string) =>
    digest([actor.userId, owner.platformId, owner.entityKey, submissionId]);
  const revision = (record: Readonly<Record<string, unknown>>) =>
    owner.revision?.(record) ?? recordSavingRevision(owner.entityKey, owner.platformId, record);
  const resultFor = async (
    saved: T,
    collectionKeys: readonly string[],
    ownedKeys: readonly string[],
  ): Promise<RecordSavingResult> => {
    const record = owner.publicRecord(saved);
    const relatedCollections =
      collectionKeys.length && owner.readRelatedCollections
        ? await owner.readRelatedCollections(saved, collectionKeys)
        : undefined;
    // Trusted service callers may save membership without requesting a rich
    // response. When a reader is supplied (as in HTTP Save), its projection
    // must still be complete. Owned-record writes have their own strict gate.
    if (
      owner.readRelatedCollections &&
      collectionKeys.some(
        (key) => !relatedCollections?.[key]?.complete || relatedCollections[key]?.error,
      )
    )
      throw new ValidationAppError('Saved collection cannot be returned completely.');
    let ownedRecords: Record<string, OwnedRecordProjection> | undefined;
    const projectionKeys = [
      ...new Set([...ownedKeys, ...effectiveOwnedRecordBindings(owner.entityKey).keys()]),
    ].sort();
    if (ownedKeys.length && !aggregate?.owned)
      throw new ValidationAppError('Owned record Loading is unavailable.');
    if (projectionKeys.length && aggregate?.owned) {
      const projected = await aggregate.owned.read(saved, projectionKeys);
      // Submitted paths require complete authoritative results. Untouched
      // resources are also freshly projected, even after root-only changes,
      // but loss of their authority must not reject an otherwise valid Save.
      for (const key of ownedKeys) {
        const resource = Object.hasOwn(projected, key) ? projected[key] : undefined;
        if (
          resource?.status !== 'ready' ||
          Object.values(resource.relatedCollections).some(
            (collection) => !collection.complete || collection.error,
          )
        )
          throw new ValidationAppError('Saved owned record cannot be returned completely.');
      }
      ownedRecords = Object.fromEntries(
        projectionKeys.flatMap((key) =>
          Object.hasOwn(projected, key) ? [[key, projected[key]!]] : [],
        ),
      );
    }
    const result = {
      ...record,
      id: saved.id,
      [RECORD_SAVING_REVISION]: revision(record),
      ...(relatedCollections ? { relatedCollections } : {}),
      ...(ownedRecords ? { ownedRecords } : {}),
    };
    // A successful aggregate response cannot rely on separately fitting each
    // scope into the response budget. Never truncate committed Save results.
    if (ownedRecords && !fitRichResponseBudget(result, {}, ownedRecords, new Set(ownedKeys)))
      throw new ValidationAppError('Saved aggregate cannot be returned completely.');
    return result;
  };
  const replay = async (
    receipt: CommittedRecordSavingReceipt,
    collectionKeys = receipt.collectionKeys ?? [],
    ownedKeys = receipt.ownedKeys ?? [],
  ) => {
    try {
      const saved = await owner.read(receipt.recordId);
      if (!saved) throw new NotFoundError('Record', receipt.recordId);
      await owner.authorizeRead(saved);
      const result = {
        ...(await resultFor(saved, collectionKeys, ownedKeys)),
        ...(receipt.notice ? { [RECORD_SAVING_NOTICE]: receipt.notice } : {}),
      };
      return receipt.revision === result[RECORD_SAVING_REVISION]
        ? result
        : { ...result, [RECORD_SAVING_REPLAY_CHANGED]: true };
    } catch (error) {
      if (!(
        error instanceof NotFoundError ||
        error instanceof ForbiddenAppError ||
        error instanceof ValidationAppError
      ))
        throw error;
      throw new ConflictError(
        'RECORD_SAVE_COMMITTED_UNAVAILABLE',
        'Committed Save is no longer readable.',
        'The Save committed, but its record is no longer available.',
      );
    }
  };
  if (recovery) {
    // Resolve under the same transaction as the write. Merely observing absence
    // is unsafe: a delayed original HTTP request may still reach the API.
    const result = await store.executeTransaction(async () => {
      const receipt = store.recordSavingReceipt(recovery.submissionId);
      const recoveryScope = scope(recovery.submissionId);
      if (!receipt) {
        store.registerRecordSavingReceipt(recovery.submissionId, {
          scope: recoveryScope,
          cancelled: true,
        });
        return null;
      }
      if (receipt.scope !== recoveryScope)
        throw new ConflictError(
          'RECORD_SAVE_OUTCOME_UNRESOLVED',
          'No matching receipt.',
          'No committed Save has been confirmed.',
        );
      return receipt.cancelled ? null : replay(receipt);
    });
    // Report definitive noncommit only AFTER the fence is durable.
    if (!result)
      throw new ConflictError(
        'RECORD_SAVE_NOT_COMMITTED',
        'Submission closed without committing.',
        'The original Save did not commit and cannot commit later.',
      );
    return result;
  }
  const payload = prepareRecordSavingPayload(owner.fields, input, owner.operations);

  const collections = payload.relatedCollections ?? {};
  const collectionKeys = Object.keys(collections);
  const ownedKeys = Object.keys(payload.ownedRecords ?? {});
  const hasDependentWrites = collectionKeys.length > 0 || ownedKeys.length > 0;
  if (collectionKeys.length && !aggregate?.collections)
    throw new ValidationAppError('Related collection Saving is unavailable.');
  // Acknowledgement is not a new mutation intent. The token is still validated before a first write.
  const intent = { ...payload };
  delete intent.deletionConfirmation;
  const fingerprint = digest([actor.userId, owner.platformId, owner.entityKey, intent]);
  let committedCreateId: string | undefined;
  const execute = async () => {
    // Receipt lookup, revision comparison, authorization, write and receipt
    // registration share one storage transaction and serialization boundary.
    const receipt = store.recordSavingReceipt(payload.submissionId);
    if (receipt) {
      if (receipt.cancelled) {
        if (receipt.scope === scope(payload.submissionId))
          throw new ConflictError(
            'RECORD_SAVE_NOT_COMMITTED',
            'Submission was closed without committing.',
            'The original Save did not commit and cannot commit later.',
          );
        throw new ConflictError(
          'RECORD_SAVE_SUBMISSION_CONFLICT',
          'Submission identity already used.',
          'This Save submission has already been used for different data.',
        );
      }
      if (
        receipt.fingerprint !== fingerprint &&
        (receipt.scope !== undefined ||
          receipt.fingerprint !==
            digest([actor.userId, owner.platformId, owner.entityKey, payload]))
      )
        throw new ConflictError(
          'RECORD_SAVE_SUBMISSION_CONFLICT',
          'Submission identity already used.',
          'This Save submission has already been used for different data.',
        );
      return replay(receipt, receipt.collectionKeys ?? collectionKeys, receipt.ownedKeys ?? []);
    }
    if (ownedKeys.length && !aggregate?.owned)
      throw new ValidationAppError('Owned record Saving is unavailable.');
    const before = payload.recordId === null ? null : await owner.read(payload.recordId);
    if (payload.recordId !== null) {
      if (!before) throw new NotFoundError('Record', payload.recordId);
      await owner.authorizeRead(before);
      if (revision(owner.publicRecord(before)) !== payload.revision)
        throw new ConflictError(
          'RECORD_SAVE_REVISION_CONFLICT',
          'Record revision changed.',
          'The record has changed. Reload it before saving.',
        );
    }
    // One effects accumulator per submission, allocated only after its
    // receipt and revision gates. No dependent writer commits independently.
    const effects = hasDependentWrites ? createSavingEffects() : undefined;
    let owned: WrittenOwnedRecords | undefined;
    if (ownedKeys.length) {
      const ownedAccess = aggregate!.owned!;
      const plan = await prepareOwnedRecordPlan(
        store,
        owner,
        before,
        payload,
        actor,
        ownedAccess.access,
      );
      owned = await persistOwnedForwardTargets(plan, effects!);
    }
    // A newly created target is transiently unassociated only inside this
    // journal. The ordinary root writer repeats admission using exact server
    // managed endpoint values, and the final owned check proves ownership.
    const rootWriter = owned
      ? aggregate!.owned!.rootWithReferenceAuthority(owned.authorizeRootReference)
      : owner;
    const write = await persistRecordValues(
      store,
      rootWriter,
      before,
      payload.record,
      owned?.managedRootValues ?? {},
      payload.operations,
      undefined,
      hasDependentWrites,
    );
    if (effects) {
      const access = aggregate!;
      const savedRow = write.saved as unknown as Readonly<Record<string, unknown>>;
      if (collectionKeys.length)
        await stageRelatedCollectionWrites(
          store,
          owner.entityKey,
          savedRow,
          collections,
          actor,
          access.collections,
          effects,
          {
            ...(access.inverseWriter ? { inverseWriter: access.inverseWriter } : {}),
            ...(access.authorizeOperation ? { authorizeOperation: access.authorizeOperation } : {}),
          },
        );
      if (owned) await stageOwnedRecordEffects(owned, write.saved, effects);
      await finalizeSavingEffects(
        store,
        owner.entityKey,
        savedRow,
        actor,
        access.collections,
        payload,
        effects,
        () => owner.refreshCalculations?.(write.saved.id),
      );
    }
    const saved = await write.confirm();
    if (owned) await confirmOwnedForwardTargets(owned, saved);
    const result = await resultFor(saved, collectionKeys, ownedKeys);
    store.registerRecordSavingReceipt(payload.submissionId, {
      fingerprint,
      recordId: saved.id,
      scope: scope(payload.submissionId),
      revision: result[RECORD_SAVING_REVISION],
      collectionKeys,
      ...(ownedKeys.length ? { ownedKeys } : {}),
      ...(before === null && owner.committedCreate
        ? { notice: owner.committedCreate.pendingNotice }
        : {}),
    });
    if (before === null && owner.committedCreate) committedCreateId = saved.id;
    return result;
  };
  // Related writes may delete or change resources even if the top-level record
  // has no picture Field. Use the existing journal for all such aggregates.
  const journaled =
    hasDependentWrites ||
    Object.values(owner.fields).some(
      (field) =>
        (field.type === 'picture' || field.type === 'pictures') &&
        (Object.hasOwn(payload.record, field.key) ||
          (payload.recordId === null &&
            isRecordSavingField(field) &&
            Object.hasOwn(field, 'createDefaultValue'))),
    );
  const result = await (journaled
    ? store.executeJournaledTransaction(actor.userId, execute)
    : store.executeTransaction(execute));
  if (!committedCreateId || !owner.committedCreate) return result;
  // The pending notice is durable even if the request times out or the process
  // stops before delivery finishes. No replay invokes the notification again.
  let notice: string | undefined;
  try {
    notice = await owner.committedCreate.notify(committedCreateId);
  } catch {
    // A committed record must never be reported as a failed Save.
    return { ...result, [RECORD_SAVING_NOTICE]: owner.committedCreate.pendingNotice };
  }
  try {
    await store.executeTransaction(async () => {
      store.settleRecordSavingNotice(payload.submissionId, notice);
    });
  } catch {
    // The durable receipt retains its conservative pending notice. The original
    // response can still report the outcome it directly observed.
  }
  return { ...result, ...(notice ? { [RECORD_SAVING_NOTICE]: notice } : {}) };
}
