import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import {
  prepareSysBOCreateDefaults,
  allSysBOMetadata,
  ownedRecordForeignKeys,
  allManatOSSubsystemMetadata,
  relationshipForField,
  relationshipCandidateMatches,
  normalizeMetadataFieldValues,
  expressionVariables,
  persistedRelatedEntryDependencies,
  type ManatOSRelationshipMetadata,
  type SysBOCreateInput,
  type SysBOEntity,
  type SysBOMetadata,
  type SysBOUpdateInput,
  type SysBOPictureValue,
  type SysBOFieldMetadata,
  type RecordSavingOperations,
  ForbiddenAppError,
  type RecordSavingResult,
  type OwnedRecordProjections,
  ValidationAppError,
  NotFoundError,
} from '@manatos/shared/modern';
import { operationContext } from '@manatos/shared/node';
import { apiContextRuntime } from '../../context/api-context-runtime.js';

import type { AuditActor } from '../../audit/audit-service.js';
import { activePlatformCreateDefaults } from '../../auth/platform-policy.js';

import { materializePersistedCalculations } from '../../storage/persisted-calculation.js';
import {
  referenceWriteApplicability,
  assertSavingReferencePolicies,
  authorizeSavingReferenceTargets,
  referenceTargetCandidates,
} from './reference-policy.js';
import {
  recordSavingRevision,
  persistRecordValues,
  preflightRecordValues,
  savingExtensionCollections,
  assertOrdinarySavingValue,
  type OrdinaryRecordSavingOwner,
  type RecordSavingOperationAuthority,
  type RecordSavingOperationHandler,
} from './record-saving.js';
import {
  matchingRuntimeRecords,
  projectRuntimeRecord,
  projectRuntimeStorageRecord,
  runtimeRecordExtensions,
} from './runtime-record-projection.js';
import {
  relatedCollectionRevisionState,
  createSavingEffects,
  stagePlannedRecordDeletion,
  confirmSavingEffects,
  type RecordDeletionAccess,
  type RecordSavingCollectionAccess,
} from './related-collection-saving.js';
import { saveOrdinaryRecord } from './independent-record-saving.js';
import { ownedRecordRevisionState } from './owned-record-revision.js';
import { assertNoOwnedRecordInputs } from './owned-record-ownership.js';
import type { OwnedRecordSavingAccess } from './owned-record-saving.js';
import { saveInverseReferences, type InverseReferenceWriter } from './inverse-reference-saving.js';
import { sanitize } from './public-record.js';
import {
  isRecordScopedCalculation,
  projectRecordScopedCalculations,
} from './record-calculation.js';
import {
  journalSavingPictureDeletion,
  persistSavingPictureValue,
  storedSavingPictures,
  writePictureResource,
  retirePictureResources,
} from './record-saving-pictures.js';

import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';

import {
  assertUniqueFieldValue,
  type InMemoryListAuthorizationFilter,
  type InMemoryRepository,
  type ListQuery,
  type ListResult,
} from '../../storage/in-memory-repository.js';

import { DataStoreEntityResolver } from '../relationships/entity-resolver.js';
import {
  RelationshipIntegrityService,
  type DeleteImpactPlan,
  type DeleteImpactVisibility,
  type RelatedDeleteAuthorization,
  type SavingDeleteRecord,
  savingDeleteKey,
} from '../relationships/integrity-service.js';

export interface AggregateCommitInput {
  entries: ReadonlyArray<Record<string, unknown>>;
  entriesOriginal: ReadonlyArray<Record<string, unknown>>;
  identityField?: string;
}

export interface AggregateCommitResult<T extends SysBOEntity> {
  items: T[];
  idMap: Record<string, string>;
}

export interface RecordSavingAccess<T extends SysBOEntity> {
  authorizeRead: OrdinaryRecordSavingOwner<T>['authorizeRead'];
  authorizeWrite?: OrdinaryRecordSavingOwner<T>['authorizeWrite'];
  persist?: OrdinaryRecordSavingOwner<T>['persist'];
  inverseWriter?: InverseReferenceWriter;
  authorizeReference?: (key: string, record: SysBOEntity) => Promise<void>;
  authorizeOperation?: RecordSavingOperationAuthority;
  /** A transaction-local, exact managed endpoint admission; not an Entity grant. */
  authorizeScopedReference?: (
    key: string,
    record: SysBOEntity,
    relationship: ManatOSRelationshipMetadata,
    source: Readonly<Record<string, unknown>>,
  ) => boolean;
}

/**
 * Generic application/service layer for metadata-driven SysBOs.
 *
 * Responsibilities:
 *
 * - expose standard CRUD operations;
 * - delegate actual data access to the injected repository;
 * - wrap mutating operations in datastore transactions;
 * - add semantic operation tracing around persistence operations.
 *
 * More specialized SysBO services can derive from this class and
 * add domain-specific validation or behavior.
 */
export class GenericSysBOService<T extends SysBOEntity> {
  constructor(
    protected readonly store: InMemoryDataStore,
    protected readonly repository: InMemoryRepository<T>,
    public readonly metadata: SysBOMetadata<T>,
  ) {}

  acquireExplicitTransactionOperation(transactionId: string, ownerId: string): void {
    this.store.acquireExplicitTransactionOperation(transactionId, ownerId);
  }

  releaseExplicitTransactionOperation(transactionId: string, ownerId: string): void {
    this.store.releaseExplicitTransactionOperation(transactionId, ownerId);
  }

  runInExplicitTransaction<R>(transactionId: string, ownerId: string, operation: () => R): R {
    return this.store.runInExplicitTransaction(transactionId, ownerId, operation);
  }

  private pictureField(fieldKey: string) {
    const field = this.metadata.fieldDefinition[fieldKey];
    if (!field || field.type !== 'picture') {
      throw new ValidationAppError(
        `Field '${fieldKey}' is not a picture field on ${this.metadata.key}.`,
        'The selected field does not accept pictures.',
      );
    }
    return field;
  }

  /** Public resource reads obey the same effective Field disclosure policy as record reads. */
  private assertReadablePictureField(fieldKey: string, type: 'picture' | 'pictures'): void {
    const metadata = (
      apiContextRuntime.hasSelectedRuntime()
        ? apiContextRuntime.entityMetadata(this.metadata.key)
        : this.metadata
    ) as SysBOMetadata<T> | null;
    const field = metadata?.fieldDefinition[fieldKey];
    if (field?.type !== type)
      throw new ValidationAppError(
        type === 'picture'
          ? 'The selected field does not accept pictures.'
          : 'The selected field does not accept an ordered picture collection.',
      );
    if (field.sensitive) throw new ForbiddenAppError();
  }

  async readPicture(
    id: string,
    fieldKey: string,
  ): Promise<{ picture: SysBOPictureValue; bytes: Buffer } | null> {
    this.assertReadablePictureField(fieldKey, 'picture');
    const item = await this.get(id);
    if (!item) throw new NotFoundError(this.metadata.label, id);
    const picture = (item as unknown as Record<string, unknown>)[fieldKey] as
      SysBOPictureValue | null | undefined;
    if (!picture) return null;
    const bytes = await this.store.readPicture(this.metadata.key, id, fieldKey, picture);
    return bytes ? { picture, bytes } : null;
  }

  async writePicture(
    id: string,
    fieldKey: string,
    contentType: SysBOPictureValue['contentType'],
    bytes: Buffer,
    actor: AuditActor,
  ): Promise<T> {
    const field = this.pictureField(fieldKey);
    const existing = await this.repository.getById(id);
    if (!existing) throw new NotFoundError(this.metadata.label, id);
    const previous = (existing as unknown as Record<string, unknown>)[fieldKey] as
      SysBOPictureValue | null | undefined;
    const revision = randomUUID();
    const picture: SysBOPictureValue = { contentType, size: bytes.byteLength, revision };
    const explicit = this.store.hasExplicitTransaction();
    await writePictureResource(this.store, this.metadata.key, id, field, picture, bytes);
    let updated: T;
    try {
      updated = await this.store.executeTransaction(() =>
        this.repository.update(id, { [fieldKey]: picture } as SysBOUpdateInput<T>, actor),
      );
    } catch (error) {
      // Explicit transactions own compensation; standalone failed record writes
      // remove only the uncommitted resource.
      if (!explicit) await this.store.deletePicture(this.metadata.key, id, fieldKey, picture);
      throw error;
    }
    await retirePictureResources(
      this.store,
      this.metadata.key,
      id,
      field,
      previous ? [previous] : [],
    );
    return updated;
  }

  async clearPicture(id: string, fieldKey: string, actor: AuditActor): Promise<T> {
    const field = this.pictureField(fieldKey);
    const existing = await this.repository.getById(id);
    if (!existing) throw new NotFoundError(this.metadata.label, id);
    const previous = (existing as unknown as Record<string, unknown>)[fieldKey] as
      SysBOPictureValue | null | undefined;
    const updated = await this.store.executeTransaction(() =>
      this.repository.update(id, { [fieldKey]: null } as SysBOUpdateInput<T>, actor),
    );
    await retirePictureResources(
      this.store,
      this.metadata.key,
      id,
      field,
      previous ? [previous] : [],
    );
    return updated;
  }

  private picturesField(fieldKey: string) {
    const field = this.metadata.fieldDefinition[fieldKey];
    if (!field || field.type !== 'pictures') {
      throw new ValidationAppError(
        `Field '${fieldKey}' is not a pictures field on ${this.metadata.key}.`,
        'The selected field does not accept an ordered picture collection.',
      );
    }
    return field;
  }

  async readPictureItem(
    id: string,
    fieldKey: string,
    pictureId: string,
  ): Promise<{ picture: SysBOPictureValue; bytes: Buffer } | null> {
    this.assertReadablePictureField(fieldKey, 'pictures');
    const item = await this.get(id);
    if (!item) throw new NotFoundError(this.metadata.label, id);
    const pictures =
      ((item as unknown as Record<string, unknown>)[fieldKey] as SysBOPictureValue[] | undefined) ??
      [];
    const picture = pictures.find((candidate) => candidate.id === pictureId);
    if (!picture) return null;
    const bytes = await this.store.readPictureItem(this.metadata.key, id, fieldKey, picture);
    return bytes ? { picture, bytes } : null;
  }

  async replacePictureItems(
    id: string,
    fieldKey: string,
    replacement: ReadonlyArray<{
      id?: string;
      contentType?: SysBOPictureValue['contentType'];
      bytes?: Buffer;
    }>,
    actor: AuditActor,
  ): Promise<T> {
    const field = this.picturesField(fieldKey);
    const existing = await this.repository.getById(id);
    if (!existing) throw new NotFoundError(this.metadata.label, id);

    const previous =
      ((existing as unknown as Record<string, unknown>)[fieldKey] as
        SysBOPictureValue[] | undefined) ?? [];
    const previousById = new Map(
      previous.filter((picture) => picture.id).map((picture) => [picture.id!, picture]),
    );

    const prepared = await Promise.all(
      replacement.map(async (entry, index) => {
        if (entry.id) {
          const picture = previousById.get(entry.id);
          if (!picture) {
            throw new ValidationAppError(
              `Picture '${entry.id}' at position ${index} is not part of the persisted collection.`,
              'The pictures could not be replaced because the saved collection changed.',
            );
          }
          const bytes = await this.store.readPictureItem(this.metadata.key, id, fieldKey, picture);
          if (!bytes) {
            throw new ValidationAppError(
              `Stored picture '${entry.id}' could not be read.`,
              'One of the saved pictures is unavailable.',
            );
          }
          return { contentType: picture.contentType, bytes };
        }

        if (!entry.contentType || !entry.bytes?.length) {
          throw new ValidationAppError(
            `Picture at position ${index} has no usable content.`,
            'One of the replacement pictures is invalid.',
          );
        }
        return { contentType: entry.contentType, bytes: entry.bytes };
      }),
    );

    const next = prepared.map(({ contentType, bytes }) => ({
      id: randomUUID(),
      contentType,
      size: bytes.byteLength,
      revision: randomUUID(),
    })) satisfies SysBOPictureValue[];

    const written: SysBOPictureValue[] = [];
    let updated: T;
    try {
      for (let index = 0; index < next.length; index += 1) {
        const picture = next[index]!;
        const source = prepared[index]!;
        await writePictureResource(this.store, this.metadata.key, id, field, picture, source.bytes);
        written.push(picture);
      }

      updated = await this.store.executeTransaction(() =>
        this.repository.update(id, { [fieldKey]: next } as SysBOUpdateInput<T>, actor),
      );
    } catch (error) {
      if (!this.store.hasExplicitTransaction()) {
        await Promise.all(
          written.map((picture) =>
            this.store.deletePictureItem(this.metadata.key, id, fieldKey, picture),
          ),
        );
      }
      throw error;
    }
    await retirePictureResources(this.store, this.metadata.key, id, field, previous);
    return updated;
  }

  savingRevision(record: Readonly<Record<string, unknown>>): string {
    const fields = this.effectiveCalculationMetadata().fieldDefinition;
    const revisionRecord = Object.fromEntries(
      Object.entries(record).filter(([key]) => {
        const field = fields[key];
        return !field || !isRecordScopedCalculation(field);
      }),
    );
    const related = relatedCollectionRevisionState(this.store, this.metadata.key, record);
    const owned = ownedRecordRevisionState(this.store, this.metadata.key, String(record.id));
    return recordSavingRevision(
      this.metadata.key,
      apiContextRuntime.currentPlatformId(),
      revisionRecord,
      // Preserve the established revision exactly for Entries with no
      // effective owned relationship (including inactive subsystems).
      owned === undefined ? related : { related, owned },
    );
  }

  /** Independent ordinary Save. The HTTP owner supplies its existing authorization
   * and domain CRUD path, never a caller-selected persistence implementation. */
  async saveIndependentRecord(
    payload: unknown,
    actor: AuditActor,
    access: RecordSavingAccess<T> & {
      persist: OrdinaryRecordSavingOwner<T>['persist'];
      collectionAccess?: RecordSavingCollectionAccess;
      /** Supplied only by an owner with a complete owned-aware Loading and
       * revision contract. Ordinary callers cannot admit private writes. */
      ownedRecordAccess?: Omit<OwnedRecordSavingAccess, 'services'> & {
        readonly readOwnedRecords: (
          root: T,
          keys: readonly string[],
        ) => Promise<OwnedRecordProjections>;
      };
      readRelatedCollections?: OrdinaryRecordSavingOwner<T>['readRelatedCollections'];
      committedCreate?: NonNullable<OrdinaryRecordSavingOwner<T>['committedCreate']>;
    },
  ): Promise<RecordSavingResult> {
    const {
      collectionAccess,
      ownedRecordAccess,
      readRelatedCollections,
      inverseWriter,
      authorizeOperation,
    } = access;
    if (
      ownedRecordAccess &&
      (!collectionAccess || !access.authorizeWrite || !access.authorizeReference)
    )
      throw new ValidationAppError(
        'Owned record Saving requires the complete ordinary Save authority.',
      );
    const owner = this.recordSavingOwner(actor, access);
    return saveOrdinaryRecord<T>(
      this.store,
      {
        ...owner,
        revision: (record) => this.savingRevision(record),
        ...(readRelatedCollections ? { readRelatedCollections } : {}),
        ...(access.committedCreate ? { committedCreate: access.committedCreate } : {}),
      },
      payload,
      actor,
      collectionAccess
        ? {
            collections: collectionAccess,
            ...(inverseWriter ? { inverseWriter } : {}),
            ...(authorizeOperation ? { authorizeOperation } : {}),
            ...(ownedRecordAccess
              ? {
                  owned: {
                    access: {
                      authorization: ownedRecordAccess.authorization,
                      subject: ownedRecordAccess.subject,
                      services: collectionAccess.services,
                    },
                    read: ownedRecordAccess.readOwnedRecords,
                    rootWithReferenceAuthority: (authorizeScopedReference) =>
                      this.recordSavingOwner(actor, { ...access, authorizeScopedReference }),
                  },
                }
              : {}),
          }
        : undefined,
    );
  }

  /** Domain services register only their own trusted, declared operations. */
  protected recordSavingOperationHandlers(): Readonly<
    Record<string, RecordSavingOperationHandler<T>>
  > {
    return {};
  }

  /** Specialized services may validate their final domain state at Save
   * confirmation, after dependent writes and deletions in the same transaction.
   * No additional domain validation is needed for ordinary generic entities. */
  protected async validateSavingDomainState(_record: Readonly<T>): Promise<void> {
    void _record;
  }

  private recordSavingOwner(
    actor: AuditActor,
    access: RecordSavingAccess<T>,
  ): OrdinaryRecordSavingOwner<T> {
    const {
      authorizeRead,
      authorizeWrite,
      persist,
      inverseWriter,
      authorizeReference,
      authorizeOperation,
      authorizeScopedReference,
    } = access;
    const platformId = apiContextRuntime.currentPlatformId();
    const effective = apiContextRuntime.entityMetadata(this.metadata.key);
    if (!effective) throw new NotFoundError('SysBO metadata', this.metadata.key);
    const fields = effective.fieldDefinition as Readonly<Record<string, SysBOFieldMetadata>>;
    const authorizeSavingReference = authorizeReference
      ? async (
          key: string,
          record: SysBOEntity,
          relationship: ManatOSRelationshipMetadata,
          source: Readonly<Record<string, unknown>>,
        ) => {
          if (authorizeScopedReference?.(key, record, relationship, source)) return;
          if (
            actor.source === 'user' &&
            (this.store.permitsPendingPlatformRecord(actor.userId, key, record.id, 'reference') ||
              this.store.permitsDerivedPlatformReference(
                actor.userId,
                this.metadata.key,
                fields,
                relationship,
                source,
                key,
                record.id,
              ))
          )
            return;
          await authorizeReference(key, record);
        }
      : undefined;
    return {
      entityKey: this.metadata.key,
      platformId,
      fields,
      ...((effective as unknown as SysBOMetadata<T>).recordSavingOperations
        ? { operations: (effective as unknown as SysBOMetadata<T>).recordSavingOperations! }
        : {}),
      applyOperations: async (record, operations) => {
        if (!authorizeOperation)
          throw new ForbiddenAppError('Protected Record Saving requires trusted authority.');
        const handlers = this.recordSavingOperationHandlers();
        const expected: Record<string, unknown> = {};
        for (const [key, input] of Object.entries(operations)) {
          if (!Object.hasOwn(handlers, key))
            throw new ValidationAppError('Protected Record Saving handler unavailable.');
          authorizeOperation(this.metadata.key, key, input);
          const current = await this.get(record.id);
          if (!current) throw new NotFoundError(this.metadata.label, record.id);
          const changes = await handlers[key]!(current, input, actor);
          for (const [field, value] of Object.entries(changes)) {
            if (Object.hasOwn(expected, field))
              throw new ValidationAppError('Conflicting protected Record Saving operations.');
            expected[field] = value;
          }
        }
        return expected;
      },
      extensionCollections: (values) =>
        savingExtensionCollections(this.metadata.key, this.metadata.fieldDefinition, values),
      createDefaults: (values) => this.prepareEffectiveCreateDefaults(values, fields),
      read: (id) => this.get(id),
      refreshCalculations: (id) => this.refreshSavingCalculations(id),
      authorizeRead,
      authorizeConfirmation: async (record) => {
        if (
          actor.source !== 'user' ||
          !this.store.permitsPendingPlatformRecord(
            actor.userId,
            this.metadata.key,
            record.id,
            'confirmation',
          )
        )
          await authorizeRead(record);
      },
      ...(authorizeWrite ? { authorizeWrite } : {}),
      persist: persist ?? ((current, values) => this.persistSavingBase(current, values, actor)),
      publicRecord: (record) => sanitize(record, this.metadata),
      applyPictures: async (record, changes, extensionStorage) => {
        const current = await this.get(record.id);
        if (!current) throw new NotFoundError(this.metadata.label, record.id);
        const before = current as unknown as Record<string, unknown>;
        const base: Record<string, unknown> = {};
        const expected: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(changes)) {
          const descriptor = await persistSavingPictureValue(
            this.store,
            this.metadata.key,
            record.id,
            fields[key]!,
            before[key],
            value,
          );
          expected[key] = descriptor;
          const extension = extensionStorage.get(key);
          if (extension)
            this.store.writeExtensionRecord(extension, record.id, { [key]: descriptor });
          else base[key] = descriptor;
        }
        if (Object.keys(base).length)
          await this.repository.update(
            record.id,
            base as SysBOUpdateInput<T>,
            actor,
            undefined,
            this.savingCalculatedKeys(),
          );
        return expected;
      },
      ...(authorizeSavingReference
        ? {
            authorizeReferences: (record, before, changes) =>
              authorizeSavingReferenceTargets(
                this.store,
                effective as unknown as SysBOMetadata<SysBOEntity>,
                record,
                before,
                changes,
                authorizeSavingReference,
              ),
          }
        : {}),
      validateRecord: async (record, before, changes) => {
        // Base constraints are already enforced by the repository. Check only
        // additional effective constraints against the same physical entity rows.
        const store = this.store;
        const entityKey = this.metadata.key;
        const rows = store.collectionForObjectKey(entityKey);
        if (!rows) throw new ValidationAppError('Record Saving storage is unavailable.');
        for (const field of Object.values(fields)) {
          if (field.calculation?.persisted === true) {
            assertOrdinarySavingValue(field, record[field.key]);
            // The calculation pass has checked calculated unique constraints.
            continue;
          }
          const base = this.metadata.fieldDefinition[field.key];
          if (
            !field.unique ||
            field.generated ||
            field.persistent === false ||
            field.inverseRelationship ||
            (base?.unique && !base.generated)
          )
            continue;
          const candidates = function* () {
            for (const row of rows.values())
              yield projectRuntimeStorageRecord(store, entityKey, row, [field.key]);
          };
          assertUniqueFieldValue(
            this.metadata.label,
            field,
            record[field.key],
            candidates(),
            String(record.id),
          );
        }
        if (before)
          new RelationshipIntegrityService(store).assertSavingEndpointIntegrity(
            entityKey,
            before,
            record,
          );
        await assertSavingReferencePolicies(
          store,
          effective as unknown as SysBOMetadata<SysBOEntity>,
          record,
          before,
          changes,
          authorizeSavingReference,
        );
        await this.validateSavingDomainState(record as unknown as T);
      },
      ...(inverseWriter
        ? {
            applyInverseReferences: (record, changes) =>
              saveInverseReferences(
                this.store,
                this.metadata.key,
                fields,
                record as unknown as Record<string, unknown>,
                changes,
                inverseWriter,
              ),
          }
        : {}),
    };
  }

  /** Apply base values only after the Save owner has authorized the mutation.
   * Existing domain hooks and virtual CRUD validation still run. Independent
   * Save may omit a physical write when the validated base values are unchanged.
   * Values have already been initialized and normalized by effective Save metadata.
   * Only this trusted internal dispatch selects preparedValues; direct CRUD never does.
   * Generic Reference checks run at Save confirmation on the complete effective
   * record, not on this incomplete base-storage write. Domain rules still run. */
  async persistSavingBase(
    current: T | null,
    values: Record<string, unknown>,
    actor: AuditActor,
    create?: (
      values: Record<string, unknown>,
      actor: AuditActor,
      preparedValues?: boolean,
    ) => Promise<T>,
    update?: (
      id: string,
      values: Record<string, unknown>,
      actor: AuditActor,
      skipUnchangedWrite?: boolean,
      preparedValues?: boolean,
    ) => Promise<T>,
  ): Promise<T> {
    if (!current)
      return create
        ? create(values, actor, true)
        : this.create(values as SysBOCreateInput<T>, actor, true);
    if (update) return update(current.id, values, actor, true, true);
    return this.update(current.id, values as SysBOUpdateInput<T>, actor, true, true);
  }

  /** Same admission as persistRelatedRecord, without touching storage or resources. */
  async preflightRelatedRecord(
    before: T | null,
    values: Readonly<Record<string, unknown>>,
    managedValues: Readonly<Record<string, unknown>>,
    actor: AuditActor,
    access: RecordSavingAccess<T>,
  ): Promise<void> {
    await preflightRecordValues(
      this.store,
      this.recordSavingOwner(actor, access),
      before,
      values,
      managedValues,
    );
  }

  /** The parent owns the Save transaction and the authorization boundary. */
  async persistRelatedRecord(
    before: T | null,
    values: Readonly<Record<string, unknown>>,
    managedValues: Readonly<Record<string, unknown>>,
    actor: AuditActor,
    access: RecordSavingAccess<T>,
    operations?: RecordSavingOperations,
    normalizedInput?: Readonly<Record<string, unknown>>,
  ): Promise<{ saved: T; confirm: () => Promise<T> }> {
    const owner = this.recordSavingOwner(actor, access);
    return persistRecordValues(
      this.store,
      owner,
      before,
      values,
      managedValues,
      operations,
      normalizedInput,
    );
  }

  /** Project non-persistent semantic fields after storage reads. */
  protected async projectRuntimeFields(item: T): Promise<T> {
    return projectRuntimeRecord(
      this.store,
      this.metadata.key,
      this.metadata.fieldDefinition,
      item as unknown as Record<string, unknown>,
    ) as unknown as T;
  }

  /** Apply writable non-persistent fields inside the same datastore transaction. */
  protected async applyNonPersistentUpdates(
    id: string,
    changes: Readonly<Record<string, unknown>>,
    actor: AuditActor,
    mode: 'create' | 'edit',
  ): Promise<void> {
    void id;
    void changes;
    void actor;
    void mode;
  }

  /** Stream effective candidates without materializing the entire result set.
   * The related reader remains responsible for per-record authorization. */
  *matchingRelated(matches: (record: T) => boolean, matchFields?: readonly string[]): Iterable<T> {
    yield* matchingRuntimeRecords(
      this.store,
      this.metadata.key,
      this.metadata.fieldDefinition,
      this.repository.matchingRelatedRecords(() => true) as unknown as Iterable<
        Readonly<Record<string, unknown>>
      >,
      (record) => matches(record as unknown as T),
      matchFields,
    ) as unknown as Iterable<T>;
  }

  /** Raw authorized rows: pagination must precede expensive runtime projection. */
  async selectAuthorizedRelatedRaw(
    matches: (record: T) => boolean,
    authorizationFilter: InMemoryListAuthorizationFilter<T>,
  ): Promise<T[]> {
    return this.repository.selectAuthorized(matches, authorizationFilter);
  }

  /** Internal exact-match selection for canonical related-collection readers. */
  async selectAuthorizedRelated(
    matches: (record: T) => boolean,
    authorizationFilter: InMemoryListAuthorizationFilter<T>,
    matchFields?: readonly string[],
  ): Promise<T[]> {
    const items = await this.repository.selectAuthorized(() => true, authorizationFilter);
    return [
      ...matchingRuntimeRecords(
        this.store,
        this.metadata.key,
        this.metadata.fieldDefinition,
        items as unknown as readonly Readonly<Record<string, unknown>>[],
        (record) => matches(record as unknown as T),
        matchFields,
      ),
    ] as unknown as T[];
  }

  /**
   * Return a filtered, sorted and paginated list of entities.
   */
  async list(
    query: ListQuery,
    authorizationFilter?: InMemoryListAuthorizationFilter<T>,
  ): Promise<ListResult<T>> {
    const effective = this.effectiveCalculationMetadata();
    const queryFields = new Set([
      query.sort,
      ...Object.keys(query.filters),
      ...(query.listExceptions
        ? expressionVariables(query.listExceptions).map((variable) => variable.members[0])
        : []),
    ]);
    const extensionFields = runtimeRecordExtensions(this.metadata.key).flatMap((extension) =>
      extension.storage
        ? Object.keys(extension.fieldDefinition).filter((key) => queryFields.has(key))
        : [],
    );
    const result = await this.repository.list(
      query,
      authorizationFilter,
      effective,
      extensionFields.length
        ? (item) =>
            projectRuntimeStorageRecord(
              this.store,
              this.metadata.key,
              item as unknown as Record<string, unknown>,
              extensionFields,
            ) as unknown as T
        : undefined,
    );
    return {
      ...result,
      items: await Promise.all(result.items.map((item) => this.projectReadRecord(item))),
    };
  }

  /**
   * Retrieve one entity by its generated GUID.
   *
   * Returns null when the entity does not exist.
   */
  async get(id: string): Promise<T | null> {
    const item = await this.repository.getById(id);
    if (!item) return null;
    return this.projectReadRecord(item);
  }

  /**
   * Create a new entity.
   *
   * Technical fields are generated by the storage layer:
   *
   * - id
   * - platformId
   * - createdAt
   * - createdBy
   * - updatedAt
   * - updatedBy
   *
   * The repository is responsible for enforcing metadata-defined
   * uniqueness constraints.
   */
  async create(input: SysBOCreateInput<T>, actor: AuditActor, preparedValues = false): Promise<T> {
    if (!preparedValues) assertNoOwnedRecordInputs(this.metadata, input as Record<string, unknown>);
    return this.store.executeTransaction(() =>
      operationContext.run(
        `Create ${this.metadata.label} in data store`,

        async (scope) => {
          scope.comment('name', input.name);

          scope.comment('createdBy', actor.userName);

          const normalizedAll = preparedValues
            ? (input as unknown as Record<string, unknown>)
            : this.normalizeFields(
                this.applyCreateDefaults(input) as unknown as Record<string, unknown>,
              );
          const persistentInput = Object.fromEntries(
            Object.entries(normalizedAll).filter(
              ([key]) => this.metadata.fieldDefinition[key]?.persistent !== false,
            ),
          ) as SysBOCreateInput<T>;
          if (!preparedValues)
            this.validatePersistedReferences(
              persistentInput as Record<string, unknown>,
              persistentInput as Record<string, unknown>,
            );
          const created = await this.repository.create(
            persistentInput,
            actor,
            preparedValues
              ? undefined
              : (record) => this.materializePersistedCalculatedFields(record),
            preparedValues ? this.savingCalculatedKeys() : [],
          );
          await this.applyNonPersistentUpdates(created.id, normalizedAll, actor, 'create');
          if (!preparedValues) await this.refreshPersistedCalculatedCollection();
          return this.projectRuntimeFields((await this.repository.getById(created.id)) ?? created);
        },
      ),
    );
  }

  /**
   * Update an existing entity.
   *
   * The repository is responsible for:
   *
   * - checking existence;
   * - enforcing metadata-defined uniqueness;
   * - updating updatedAt, updatedBy.
   */
  async update(
    id: string,
    changes: SysBOUpdateInput<T>,
    actor: AuditActor,
    skipUnchangedWrite = false,
    preparedValues = false,
  ): Promise<T> {
    if (!preparedValues)
      assertNoOwnedRecordInputs(this.metadata, changes as Record<string, unknown>);
    return this.store.executeTransaction(() =>
      operationContext.run(
        `Update ${this.metadata.label} in data store`,

        async (scope) => {
          scope.addContext({
            id,
            name: changes.name,
            updatedBy: actor.userName,
          });

          const normalizedAll = preparedValues
            ? (changes as unknown as Record<string, unknown>)
            : this.normalizeFields(changes as unknown as Record<string, unknown>);
          const persistentChanges = Object.fromEntries(
            Object.entries(normalizedAll).filter(
              ([key]) => this.metadata.fieldDefinition[key]?.persistent !== false,
            ),
          ) as SysBOUpdateInput<T>;
          const before = await this.repository.getById(id);
          if (!before) throw new NotFoundError(this.metadata.label, id);
          if (!preparedValues)
            this.validatePersistedReferences(
              { ...before, ...persistentChanges },
              persistentChanges as Record<string, unknown>,
              before as unknown as Record<string, unknown>,
            );
          const updated =
            Object.keys(persistentChanges).length &&
            (!skipUnchangedWrite || this.hasChangedValues(before, persistentChanges))
              ? await this.repository.update(
                  id,
                  persistentChanges,
                  actor,
                  preparedValues
                    ? undefined
                    : (record) => this.materializePersistedCalculatedFields(record),
                  preparedValues ? this.savingCalculatedKeys() : [],
                )
              : before;
          await this.applyNonPersistentUpdates(id, normalizedAll, actor, 'edit');
          if (!preparedValues) await this.refreshPersistedCalculatedCollection();
          return this.projectRuntimeFields((await this.repository.getById(updated.id)) ?? updated);
        },
      ),
    );
  }

  /**
   * Apply canonical BO create defaults before validation/persistence.
   *
   * The expression scope is intentionally UI-neutral. `entityName` and
   * `entry.current` form the same initialization context used by browser V2
   * entry creation, while `entities` exposes the canonical metadata registry.
   * Canonical defaults therefore never depend on `#level` or any UI surface.
   */
  /** Read-only draft preview: no persistence or generated identity is allocated. */
  prepareCreateDraft(): Record<string, unknown> {
    return this.prepareEffectiveCreateDefaults({}, undefined, 'draft');
  }

  private prepareEffectiveCreateDefaults(
    values: Readonly<Record<string, unknown>>,
    fields?: Readonly<Record<string, SysBOFieldMetadata>>,
    purpose: 'create' | 'draft' = 'create',
  ): Record<string, unknown> {
    const hasRuntime = apiContextRuntime.hasSelectedRuntime();
    const effective =
      !fields && hasRuntime ? apiContextRuntime.entityMetadata(this.metadata.key) : null;
    return prepareSysBOCreateDefaults(
      {
        name: this.metadata.name,
        fieldDefinition: (fields ??
          effective?.fieldDefinition ??
          this.metadata.fieldDefinition) as Record<string, SysBOFieldMetadata>,
      },
      activePlatformCreateDefaults(this.store, this.metadata.key, values, purpose),
      hasRuntime ? () => apiContextRuntime.defaultEvaluationRoot() : undefined,
    );
  }

  protected applyCreateDefaults(input: SysBOCreateInput<T>): SysBOCreateInput<T> {
    return prepareSysBOCreateDefaults(
      this.metadata,
      activePlatformCreateDefaults(
        this.store,
        this.metadata.key,
        input as unknown as Record<string, unknown>,
      ),
    ) as SysBOCreateInput<T>;
  }

  /**
   * Validate affected persisted relationships against the effective record, within a write
   * transaction. Selection-only UI predicates are not persistence constraints.
   */
  protected validatePersistedReferences(
    record: Readonly<Record<string, unknown>>,
    changes: Readonly<Record<string, unknown>>,
    previous?: Readonly<Record<string, unknown>>,
  ): void {
    for (const [name, relationship] of Object.entries(this.metadata.relationships ?? {})) {
      const changedReference = relationship.fields.some((field) => Object.hasOwn(changes, field));
      if (!changedReference && !Object.keys(changes).length) continue;
      const applies = referenceWriteApplicability(
        relationship,
        record,
        previous,
        changedReference,
        `${this.metadata.key}.${name}`,
      );
      if (applies === null) continue;

      const values = relationship.fields.map((field) => record[field]);
      const unset = values.filter((value) => value === null || value === undefined || value === '');
      if (unset.length === values.length) continue;
      if (unset.length || !applies) {
        throw new ValidationAppError(
          `Relationship '${this.metadata.key}.${name}' does not apply to the source record.`,
          'This relationship is not available for the selected record type.',
        );
      }

      const targetKey = relationship.references.objectKey;
      // A selected platform cannot reference a target excluded from its runtime.
      // Trusted maintenance without a request retains the canonical bootstrap map.
      const target = apiContextRuntime.hasRequestExecutionScope()
        ? apiContextRuntime.entityMetadata(targetKey)
        : allSysBOMetadata[targetKey as keyof typeof allSysBOMetadata];
      const collection = this.store.collectionForObjectKey(targetKey);
      let found = false;
      if (target && collection) {
        for (const candidate of referenceTargetCandidates(collection, relationship, values)) {
          const projected = projectRuntimeStorageRecord(
            this.store,
            targetKey,
            candidate,
            relationship.references.fields,
          );
          if (relationshipCandidateMatches({ relationship }, 'forward', record, projected)) {
            found = true;
            break;
          }
        }
      }
      if (!found) {
        throw new ValidationAppError(
          `Relationship '${this.metadata.key}.${name}' refers to a missing record.`,
          'The referenced record is not available.',
        );
      }
    }
  }

  /** Only specialized aggregate owners adjust the same fields their regular writes normalize. */
  protected normalizeAggregateMutation(
    changes: Record<string, unknown>,
    _previous?: Readonly<Record<string, unknown>>,
  ): Record<string, unknown> {
    void _previous;
    return changes;
  }

  /** Specialized services can enforce domain rules on aggregate writes inside the transaction. */
  protected async validateAggregateMutation(
    _record: Readonly<Record<string, unknown>>,
    _changes: Readonly<Record<string, unknown>>,
    _actor: AuditActor,
    _previous?: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    // Standard aggregate commits need no additional domain-specific checks.
    void _record;
    void _changes;
    void _actor;
    void _previous;
  }

  /** Aggregate writes validate shape per row, then cross-row constraints in final state. */
  protected validateAggregateReferences(
    record: Readonly<Record<string, unknown>>,
    changes: Readonly<Record<string, unknown>>,
    previous?: Readonly<Record<string, unknown>>,
  ): void {
    this.validatePersistedReferences(record, changes, previous);
  }

  protected async validateAggregateFinalState(_actor: AuditActor): Promise<void> {
    // The base entity has no aggregate-wide invariants.
    void _actor;
  }

  /** Normalize only caller-allowlisted draft fields; no draft is persisted by selection. */
  normalizeReferenceDraft(values: Record<string, unknown>): Record<string, unknown> {
    return this.normalizeFields(values);
  }

  /** Apply metadata-declared field normalization at the authoritative API boundary. */
  protected normalizeFields(values: Record<string, unknown>): Record<string, unknown> {
    return normalizeMetadataFieldValues(this.metadata, values);
  }

  /** Compare normalized write values with storage, not UI projections. */
  protected hasChangedValues(before: T, changes: SysBOUpdateInput<T>): boolean {
    const stored = before as unknown as Readonly<Record<string, unknown>>;
    return Object.entries(changes).some(([key, value]) => !isDeepStrictEqual(stored[key], value));
  }

  private effectiveCalculationMetadata(): SysBOMetadata<T> {
    const effective = apiContextRuntime.hasSelectedRuntime()
      ? apiContextRuntime.entityMetadata(this.metadata.key)
      : null;
    return (effective ?? this.metadata) as unknown as SysBOMetadata<T>;
  }

  /** Prepared Save defers calculated values until all physical inputs exist. */
  protected savingCalculatedKeys(): string[] {
    return Object.values(this.effectiveCalculationMetadata().fieldDefinition)
      .filter((field) => field.calculation?.persisted === true)
      .map((field) => field.key);
  }

  protected async projectReadRecord(record: T): Promise<T> {
    // Effective persisted declarations must describe actual storage, including
    // absent extension rows. Preserve the existing read materialization for
    // unchanged canonical declarations (legacy CRUD may rely on that behavior).
    const metadata = this.effectiveCalculationMetadata();
    const effective = metadata.fieldDefinition;
    const canonical = this.metadata.fieldDefinition;
    const changed = new Set([...Object.keys(effective), ...Object.keys(canonical)]);
    const effectiveCalculations = [...changed].some((key) => {
      const current = effective[key]?.calculation;
      const original = canonical[key]?.calculation;
      return (
        (current?.persisted === true || original?.persisted === true) &&
        !isDeepStrictEqual(current, original)
      );
    });
    const projected = await this.projectRuntimeFields(
      effectiveCalculations ? record : await this.materializePersistedCalculatedFields(record),
    );
    return projectRecordScopedCalculations(metadata, projected);
  }

  /** Materialize the canonical persisted-calculation behavior before commit. */
  protected async materializePersistedCalculatedFields(
    record: T,
    metadata = this.metadata,
  ): Promise<T> {
    return materializePersistedCalculations(
      metadata,
      record,
      new DataStoreEntityResolver(this.store, undefined, undefined, metadata !== this.metadata),
    );
  }

  /**
   * Refresh stored calculations of the same-entity collection once before
   * commit. TraverseEntity resolves authoritative parent relationships, not
   * preceding rows' cached rootId; no repeated convergence sweep is needed.
   * SETTLED MANATOS RULE: reactive A->B->C->A cycles stop at A's FULL CTX
   * pathname in their event cascade. This storage transaction is NOT that
   * cascade and must not invent a numeric cycle/retry mechanism of its own.
   */
  protected async refreshPersistedCalculatedCollection(
    effective = false,
    savingRecordId?: string,
  ): Promise<void> {
    await this.refreshOwnPersistedCalculatedCollection(effective, savingRecordId);

    // Cross-entity dependencies come from persisted formula metadata. Schedule
    // affected collections once, in dependency order, within the same transaction.
    const selected = apiContextRuntime.hasSelectedRuntime();
    const catalogue = new Map<string, SysBOMetadata<SysBOEntity>>();
    const metadataFor = (key: string) => {
      const cached = catalogue.get(key);
      if (cached) return cached;
      const canonical = allSysBOMetadata[key as keyof typeof allSysBOMetadata];
      if (!canonical || (selected && !apiContextRuntime.entityIsEffective(key))) return undefined;
      const resolved = (
        selected ? apiContextRuntime.entityMetadata(key) : canonical
      ) as SysBOMetadata<SysBOEntity> | null;
      if (resolved) catalogue.set(key, resolved);
      return resolved ?? undefined;
    };
    const dependencies = new Map<string, ReadonlySet<string>>();
    const hasRelatedCalculation = (fields: Readonly<Record<string, SysBOFieldMetadata>>) =>
      Object.values(fields).some(
        (field) => field.calculation?.persisted && field.calculation.expression.includes('->'),
      );
    for (const canonical of Object.values(allSysBOMetadata)) {
      if (
        !hasRelatedCalculation(canonical.fieldDefinition) &&
        !Object.values(allManatOSSubsystemMetadata).some((subsystem) => {
          const extension = subsystem.entityExtensions?.[canonical.key];
          return extension && hasRelatedCalculation(extension.fieldDefinition);
        })
      )
        continue;
      const metadata = metadataFor(canonical.key);
      if (!metadata) continue;
      const refs = persistedRelatedEntryDependencies(metadata, metadataFor);
      if (refs.size) dependencies.set(metadata.key, refs);
    }
    const affected = new Set([this.metadata.key]);
    for (const key of affected) {
      for (const [dependent, inputs] of dependencies) if (inputs.has(key)) affected.add(dependent);
    }
    if (affected.size === 1) return;
    const complete = new Set<string>();
    const visiting = new Set<string>();
    const refresh = async (key: string): Promise<void> => {
      if (complete.has(key)) return;
      if (visiting.has(key))
        throw new ValidationAppError('Cyclic cross-entity persisted calculation dependency.');
      visiting.add(key);
      for (const input of dependencies.get(key) ?? [])
        if (input !== key && affected.has(input)) await refresh(input);
      if (key !== this.metadata.key) {
        const canonical = allSysBOMetadata[
          key as keyof typeof allSysBOMetadata
        ] as SysBOMetadata<SysBOEntity>;
        const repository = this.store.repositoryForObjectKey(key);
        if (repository)
          await new GenericSysBOService(
            this.store,
            repository,
            canonical,
          ).refreshOwnPersistedCalculatedCollection(selected);
      }
      visiting.delete(key);
      complete.add(key);
    };
    for (const key of affected) await refresh(key);
  }

  private async refreshOwnPersistedCalculatedCollection(
    effective = false,
    savingRecordId?: string,
  ): Promise<void> {
    const metadata = effective ? this.effectiveCalculationMetadata() : this.metadata;
    const fields = Object.values(metadata.fieldDefinition).filter(
      (field) => field.calculation?.persisted === true,
    );
    const collection = this.store.collectionForObjectKey(metadata.key);
    if (!fields.length || !collection?.size) return;

    const extensionStorage = effective
      ? savingExtensionCollections(
          metadata.key,
          this.metadata.fieldDefinition,
          Object.fromEntries(fields.map((field) => [field.key, null])),
        )
      : new Map<string, string>();
    const calculatedChanges: Array<{
      previous: Readonly<Record<string, unknown>>;
      changes: Record<string, unknown>;
    }> = [];
    for (const [id, raw] of collection.entries()) {
      const source = effective
        ? await this.projectRuntimeFields(raw as unknown as T)
        : (raw as unknown as T);
      const materialized = await this.materializePersistedCalculatedFields(source, metadata);
      const previous = source as unknown as Record<string, unknown>;
      const next = materialized as unknown as Record<string, unknown>;
      const base: Record<string, unknown> = {};
      const extensions = new Map<string, Record<string, unknown>>();
      const changes: Record<string, unknown> = {};
      for (const field of fields) {
        const key = field.key;
        if (
          effective &&
          (field.persistent === false ||
            field.inverseRelationship ||
            field.generated ||
            field.type === 'picture' ||
            field.type === 'pictures')
        )
          throw new ValidationAppError('Invalid persisted calculation storage.');
        if (isDeepStrictEqual(previous[key], next[key])) continue;
        if (effective) assertOrdinarySavingValue(field, next[key]);
        changes[key] = next[key];
        const storage = extensionStorage.get(key);
        if (!storage) base[key] = next[key];
        else {
          const values = extensions.get(storage) ?? {};
          values[key] = next[key];
          extensions.set(storage, values);
        }
      }
      if (Object.keys(base).length) collection.set(id, { ...raw, ...base });
      for (const [storage, values] of extensions)
        this.store.writeExtensionRecord(storage, id, values);
      // The submitted record's original pre-write endpoints are validated by
      // its Save confirmation. Its staged values are not a previous identity.
      if (effective && id !== savingRecordId && Object.keys(changes).length)
        calculatedChanges.push({ previous, changes });
    }
    if (!effective) return;
    // Calculated values may replace provisional unique values from the base write.
    // Enforce uniqueness against the final collection, not an intermediate input.
    for (const field of fields) {
      const constraint = this.metadata.fieldDefinition[field.key]?.unique
        ? this.metadata.fieldDefinition[field.key]!
        : field;
      if (!constraint.unique || constraint.generated) continue;
      const rows = [...collection.values()].map((row) =>
        projectRuntimeStorageRecord(this.store, metadata.key, row, [field.key]),
      );
      for (const row of rows)
        assertUniqueFieldValue(metadata.label, constraint, row[field.key], rows, String(row.id));
    }
    const integrity = new RelationshipIntegrityService(this.store);
    for (const { previous, changes } of calculatedChanges) {
      const current = { ...previous, ...changes };
      integrity.assertSavingEndpointIntegrity(metadata.key, previous, current);
      await assertSavingReferencePolicies(
        this.store,
        metadata as unknown as SysBOMetadata<SysBOEntity>,
        current,
        previous,
        changes,
      );
    }
  }

  /**
   * Atomically persist an owner-managed working collection. Temporary `draft:*`
   * identities are resolved inside the transaction and same-entity references
   * are rewritten before persistence. This is intentionally entity-agnostic so
   * hierarchy/aggregate workspaces do not need bespoke persistence code.
   */
  async commitAggregate(
    input: AggregateCommitInput,
    actor: AuditActor,
    authorizeRelatedDeletion?: (
      root: T,
    ) => RelatedDeleteAuthorization | undefined | Promise<RelatedDeleteAuthorization | undefined>,
    ownedDeletionAccess?: RecordDeletionAccess,
  ): Promise<AggregateCommitResult<T>> {
    const identityField = String(input.identityField || 'id');
    const current = input.entries.map((row) => ({ ...row }));
    const original = input.entriesOriginal.map((row) => ({ ...row }));
    const originalIds = new Set(
      original.map((row) => String(row[identityField] ?? '')).filter(Boolean),
    );
    const originalById = new Map(
      original.map((row) => [String(row[identityField] ?? ''), row] as const),
    );
    const currentIds = new Set(
      current.map((row) => String(row[identityField] ?? '')).filter(Boolean),
    );
    const draftRows = current.filter((row) =>
      String(row[identityField] ?? '').startsWith('draft:'),
    );
    const existingRows = current.filter(
      (row) => !String(row[identityField] ?? '').startsWith('draft:'),
    );
    const deletedIds = [...originalIds].filter((id) => !currentIds.has(id));
    const idMap: Record<string, string> = {};

    const sameEntityReferenceFields = Object.values(this.metadata.fieldDefinition)
      .filter(
        (field) =>
          relationshipForField(this.metadata, field.key)?.relationship.references.objectKey ===
          this.metadata.key,
      )
      .map((field) => field.key);
    const editableFieldKeys = Object.values(this.metadata.fieldDefinition)
      .filter(
        (field) =>
          field.persistent !== false &&
          field.generated !== true &&
          field.readOnly !== true &&
          field.applicationManaged !== true,
      )
      .map((field) => field.key);

    const persistenceValues = (row: Record<string, unknown>) => {
      const values: Record<string, unknown> = {};
      for (const key of editableFieldKeys) {
        if (Object.prototype.hasOwnProperty.call(row, key)) values[key] = row[key];
      }
      for (const key of sameEntityReferenceFields) {
        const value = values[key];
        if (typeof value === 'string' && idMap[value]) values[key] = idMap[value];
      }
      return this.normalizeFields(values);
    };

    const deletionRoots = deletedIds.map((id) => ({ objectKey: this.metadata.key, id }));
    return this.executeLifecycleTransaction(deletionRoots, actor, () =>
      operationContext.run(`Commit ${this.metadata.label} aggregate`, async (scope) => {
        scope.addContext({
          created: draftRows.length,
          updated: existingRows.length,
          deleted: deletedIds.length,
          actor: actor.userName,
        });

        // Release changed exclusive references before any assignment (including
        // draft creates). Swapping two targets must not fail merely because rows
        // happen to be processed in the wrong order. Repository uniqueness stays
        // enabled throughout; all stages share this datastore transaction.
        const deletedIdSet = new Set(deletedIds);
        const ownedFields = ownedRecordForeignKeys(this.metadata);
        // Keep private endpoints attached until the complete deletion closure
        // has been planned. Releasing a unique owned FK here would orphan it.
        const exclusiveFields = Object.values(this.metadata.fieldDefinition)
          .filter(
            (field) =>
              field.unique === true &&
              field.persistent !== false &&
              !ownedFields.has(field.key) &&
              Boolean(relationshipForField(this.metadata, field.key)),
          )
          .map((field) => field.key);
        if (exclusiveFields.length) {
          for (const row of [
            ...existingRows,
            ...original.filter((entry) => deletedIdSet.has(String(entry[identityField] ?? ''))),
          ]) {
            const id = String(row[identityField] ?? '');
            if (!id || !originalIds.has(id)) continue;
            const before = await this.repository.getById(id);
            if (!before) continue;
            const beforeValues = before as unknown as Record<string, unknown>;
            const nextValues = currentIds.has(id)
              ? this.normalizeAggregateMutation(persistenceValues(row), beforeValues)
              : {};
            const baseline = originalById.get(id);
            const originalValues = baseline ? persistenceValues(baseline) : {};
            const releases = Object.fromEntries(
              exclusiveFields
                .filter(
                  (key) =>
                    beforeValues[key] != null &&
                    (!currentIds.has(id) ||
                      (Object.hasOwn(nextValues, key) &&
                        JSON.stringify(nextValues[key]) !== JSON.stringify(originalValues[key]))),
                )
                .map((key) => [key, null]),
            );
            if (!Object.keys(releases).length) continue;
            this.validateAggregateReferences(
              { ...beforeValues, ...releases },
              releases,
              beforeValues,
            );
            await this.validateAggregateMutation(
              { ...beforeValues, ...releases },
              releases,
              actor,
              beforeValues,
            );
            await this.repository.update(id, releases as SysBOUpdateInput<T>, actor);
          }
        }

        // Create drafts in dependency order so same-entity draft references can
        // be rewritten to real generated IDs before each repository insert.
        const pending = [...draftRows];
        while (pending.length) {
          const index = pending.findIndex((row) =>
            sameEntityReferenceFields.every((key) => {
              const value = row[key];
              return (
                !(typeof value === 'string' && value.startsWith('draft:')) || Boolean(idMap[value])
              );
            }),
          );
          if (index < 0)
            throw new Error(
              `Aggregate ${this.metadata.label} contains unresolved/cyclic draft references.`,
            );
          const row = pending.splice(index, 1)[0];
          if (!row)
            throw new Error(`Aggregate ${this.metadata.label} draft queue changed unexpectedly.`);
          const draftId = String(row[identityField] ?? '');
          // Defaults are Field values too: validate the final draft before persistence.
          const values = this.normalizeFields(
            this.applyCreateDefaults(
              this.normalizeAggregateMutation(persistenceValues(row)) as SysBOCreateInput<T>,
            ) as Record<string, unknown>,
          );
          this.validateAggregateReferences(values, values);
          await this.validateAggregateMutation(values, values, actor);
          const created = await this.repository.create(
            values as SysBOCreateInput<T>,
            actor,
            (record) => this.materializePersistedCalculatedFields(record),
          );
          idMap[draftId] = created.id;
        }

        // Apply working values to records that already existed when the owner
        // workspace opened. Draft references are resolved through idMap.
        for (const row of existingRows) {
          const id = String(row[identityField] ?? '');
          if (!id || !originalIds.has(id)) continue;
          const nextValues = persistenceValues(row);
          const baseline = originalById.get(id);
          const baselineValues = baseline ? persistenceValues(baseline) : {};
          // API persistence owns a separate serialized-value delta boundary: these values are
          // persistence payloads, not UI CTX values. Keep this comparison local to that contract.
          const changedValues = Object.fromEntries(
            Object.entries(nextValues).filter(
              ([key, value]) => JSON.stringify(value) !== JSON.stringify(baselineValues[key]),
            ),
          );
          if (!Object.keys(changedValues).length) continue;
          const before = await this.repository.getById(id);
          if (!before) throw new NotFoundError(this.metadata.label, id);
          const normalizedChanges = this.normalizeAggregateMutation(
            changedValues,
            before as unknown as Record<string, unknown>,
          );
          this.validateAggregateReferences(
            { ...before, ...normalizedChanges },
            normalizedChanges,
            before as unknown as Record<string, unknown>,
          );
          await this.validateAggregateMutation(
            { ...before, ...normalizedChanges },
            normalizedChanges,
            actor,
            before as unknown as Record<string, unknown>,
          );
          // Owner-managed workspaces are long-lived semantic drafts. Never replay
          // untouched baseline fields: another actor may have changed them since
          // this workspace opened. Concurrency enforcement can later use the
          // retained baseline audit/version fields without changing this delta contract.
          await this.repository.update(
            id,
            normalizedChanges as SysBOUpdateInput<T>,
            actor,
            (record) => this.materializePersistedCalculatedFields(record),
          );
        }

        // Delete members removed from the working aggregate after reparenting
        // and updates have already been applied. Relationship policies remain
        // authoritative for every deletion.
        const finishAggregate = async () => {
          await this.validateAggregateFinalState(actor);
          await this.refreshPersistedCalculatedCollection();
        };
        const integrity = new RelationshipIntegrityService(this.store);
        if (integrity.planOwnedLifecycleDeletion(deletionRoots)) {
          for (const id of deletedIds) {
            const root = await this.repository.getById(id);
            if (!root) throw new NotFoundError(this.metadata.label, id);
            await authorizeRelatedDeletion?.(root);
          }
          await this.deleteOwnedLifecycle(
            deletionRoots,
            actor,
            ownedDeletionAccess,
            finishAggregate,
          );
        } else {
          // Delete dependents before their referenced records, independent of
          // original row order. A queue avoids recursion for deep aggregates.
          const deletions = deletedIdSet;
          const blocked = new Map(deletedIds.map((id) => [id, 0]));
          const references = new Map<string, string[]>();
          const collection = this.store.collectionForObjectKey(this.metadata.key);
          for (const id of deletedIds) {
            const record = collection?.get(id);
            if (!record) continue;
            for (const field of sameEntityReferenceFields) {
              const target = record[field];
              if (typeof target !== 'string' || !deletions.has(target)) continue;
              blocked.set(target, (blocked.get(target) ?? 0) + 1);
              references.set(id, [...(references.get(id) ?? []), target]);
            }
          }
          const ready = deletedIds.filter((id) => blocked.get(id) === 0);
          let deleted = 0;
          while (ready.length) {
            const id = ready.pop()!;
            const root = await this.repository.getById(id);
            await new RelationshipIntegrityService(this.store).applyDeletePolicies(
              this.metadata.key,
              id,
              root ? await authorizeRelatedDeletion?.(root) : undefined,
            );
            this.store.deleteRecordExtensions(this.metadata.key, id);
            await this.repository.delete(id, actor);
            deleted += 1;
            for (const target of references.get(id) ?? []) {
              const remaining = (blocked.get(target) ?? 1) - 1;
              blocked.set(target, remaining);
              if (remaining === 0) ready.push(target);
            }
          }
          if (deleted !== deletions.size)
            throw new Error(`Aggregate ${this.metadata.label} contains cyclic deletions.`);
          await finishAggregate();
        }
        const finalIds: string[] = current
          .map((row) => {
            const id = String(row[identityField] ?? '');
            return idMap[id] || id;
          })
          .filter((id): id is string => Boolean(id));

        const items: T[] = [];
        for (const id of finalIds) {
          const item = await this.repository.getById(id);
          if (item) items.push(item);
        }

        return { items, idMap };
      }),
    );
  }

  /** Standalone owned Delete uses the existing resource journal. Nested
   * operations join their enclosing transaction; an unjournaled resource
   * deletion is rejected before mutation by the planned executor. */
  private async executeLifecycleTransaction<R>(
    roots: readonly SavingDeleteRecord[],
    actor: AuditActor,
    execute: () => Promise<R>,
  ): Promise<R> {
    if (
      actor.userId &&
      !this.store.hasActiveTransaction() &&
      !this.store.hasExplicitTransaction() &&
      new RelationshipIntegrityService(this.store).planOwnedLifecycleDeletion(roots)
    )
      return this.store.executeJournaledTransaction(actor.userId, execute);
    return this.store.executeTransaction(execute);
  }

  /** Replan inside the transaction. The exact owned target and its children
   * derive cleanup authority only from the authorized deletion of their owner. */
  private async deleteOwnedLifecycle(
    roots: readonly SavingDeleteRecord[],
    actor: AuditActor,
    suppliedAccess?: RecordDeletionAccess,
    finishAggregate?: () => Promise<void>,
  ): Promise<void> {
    if (actor.source === 'user' && !suppliedAccess)
      throw new ForbiddenAppError(
        'Owned record deletion requires authenticated deletion authority.',
      );
    const plan = new RelationshipIntegrityService(this.store).planSavingDeletes(roots);
    const services = new Map(suppliedAccess?.services);
    services.set(this.metadata.key, this as unknown as GenericSysBOService<SysBOEntity>);
    // Use existing registered services whenever available. Private cleanup is
    // also required in inactive subsystems, and can use their physical repo.
    // Unrelated unsupported services must not silently acquire a writer.
    for (const target of plan.records) {
      if (services.has(target.objectKey) || !plan.ownedCleanupKeys.has(savingDeleteKey(target)))
        continue;
      const metadata = allSysBOMetadata[target.objectKey] as SysBOMetadata<SysBOEntity> | undefined;
      const repository = this.store.repositoryForObjectKey(target.objectKey);
      if (metadata && repository)
        services.set(target.objectKey, new GenericSysBOService(this.store, repository, metadata));
    }
    const access: RecordDeletionAccess = suppliedAccess
      ? { ...suppliedAccess, services }
      : {
          services,
          authorize: async () => {
            throw new ForbiddenAppError('Additional dependent deletion requires authorization.');
          },
        };
    // Authorize every explicit root independently, not merely the closure.
    for (const root of roots) {
      const row = await services.get(root.objectKey)?.get(root.id);
      if (!row) throw new NotFoundError(this.metadata.label, root.id);
      if (suppliedAccess) await access.authorize('delete', root.objectKey, row);
    }
    const effects = createSavingEffects();
    await stagePlannedRecordDeletion(
      this.store,
      plan,
      new Set(roots.map(savingDeleteKey)),
      actor,
      access,
      effects,
    );
    await confirmSavingEffects(access, effects, finishAggregate);
  }

  /** Inspect canonical resource descriptors, including inactive-platform extensions. */
  private savingDeletionResources(
    id: string,
  ): Array<{ field: SysBOFieldMetadata; value: unknown }> {
    const row = this.store.collectionForObjectKey(this.metadata.key)?.get(id);
    if (!row) throw new NotFoundError(this.metadata.label, id);
    const resources: Array<{ field: SysBOFieldMetadata; value: unknown }> = [];
    const collect = (
      fields: Readonly<Record<string, SysBOFieldMetadata>>,
      values: Readonly<Record<string, unknown>>,
    ) => {
      for (const field of Object.values(fields))
        if (field.type === 'picture' || field.type === 'pictures') {
          const value = values[field.key];
          if (storedSavingPictures(field, value).length) resources.push({ field, value });
        }
    };
    collect(this.metadata.fieldDefinition, row);
    for (const subsystem of Object.values(allManatOSSubsystemMetadata)) {
      const extension = subsystem.entityExtensions?.[this.metadata.key];
      if (!extension?.storage) continue;
      const values = this.store.extensionRecord(extension.storage.collection, id);
      if (values) collect(extension.fieldDefinition, values);
    }
    return resources;
  }

  assertSavingDeletionAvailable(id: string): void {
    if (this.savingDeletionResources(id).length && !this.store.hasExplicitTransaction())
      throw new ValidationAppError('Related resource deletion requires the Save journal.');
  }

  /** Delete one already-authorized record in the caller's planned Save closure. */
  async deleteSavingRecord(id: string, actor: AuditActor): Promise<void> {
    for (const { field, value } of this.savingDeletionResources(id))
      journalSavingPictureDeletion(this.store, this.metadata.key, id, field, value);
    this.store.deleteRecordExtensions(this.metadata.key, id);
    await this.repository.delete(id, actor);
  }

  /** Materialize effective values inside the owning independent Save transaction. */
  async refreshSavingCalculations(recordId?: string): Promise<void> {
    await this.refreshPersistedCalculatedCollection(true, recordId);
  }

  /** Preview relationship-driven consequences before deleting this record. */
  deleteImpact(id: string, canRead?: DeleteImpactVisibility): DeleteImpactPlan {
    return new RelationshipIntegrityService(this.store).previewDelete(
      this.metadata.key,
      id,
      canRead,
    );
  }

  /**
   * Delete an existing entity by GUID. Referential effects are derived from
   * canonical relationship metadata; no entity-specific cascade code belongs
   * here.
   */
  async delete(
    id: string,
    actor: AuditActor,
    authorizeRelatedDeletion?: (
      root: T,
    ) => RelatedDeleteAuthorization | undefined | Promise<RelatedDeleteAuthorization | undefined>,
    ownedDeletionAccess?: RecordDeletionAccess,
  ): Promise<void> {
    const existing = await this.repository.getById(id);
    const resources = existing
      ? Object.values(this.metadata.fieldDefinition)
          .filter((field) => field.type === 'picture' || field.type === 'pictures')
          .map((field) => {
            const value = (existing as unknown as Record<string, unknown>)[field.key];
            const pictures =
              field.type === 'pictures'
                ? ((value as SysBOPictureValue[] | undefined) ?? [])
                : value
                  ? [value as SysBOPictureValue]
                  : [];
            return { field, pictures };
          })
      : [];

    const roots = [{ objectKey: this.metadata.key, id }];
    let usedOwnedLifecycle = false;
    await this.executeLifecycleTransaction(roots, actor, () =>
      operationContext.run(
        `Delete ${this.metadata.label} from data store`,

        async (scope) => {
          scope.addContext({
            id,
            deletedBy: actor.userName,
          });

          const root = await this.repository.getById(id);
          const integrity = new RelationshipIntegrityService(this.store);
          const relatedAuthority = root ? await authorizeRelatedDeletion?.(root) : undefined;
          if (integrity.planOwnedLifecycleDeletion(roots)) {
            await this.deleteOwnedLifecycle(roots, actor, ownedDeletionAccess);
            usedOwnedLifecycle = true;
            return;
          }
          await integrity.applyDeletePolicies(this.metadata.key, id, relatedAuthority);
          this.store.deleteRecordExtensions(this.metadata.key, id);
          await this.repository.delete(id, actor);
        },
      ),
    );

    // Owned deletion has already registered every resource in the journal.
    if (usedOwnedLifecycle) return;
    // Keep resources intact until the enclosing transaction commits.
    await Promise.all(
      resources.map(({ field, pictures }) =>
        retirePictureResources(this.store, this.metadata.key, id, field, pictures),
      ),
    );
  }
}
