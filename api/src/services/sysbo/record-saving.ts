import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  ConflictError,
  NotFoundError,
  ForbiddenAppError,
  recordSavingRecoveryRequest,
  RECORD_SAVING_REPLAY_CHANGED,
  RECORD_SAVING_NOTICE,
  ValidationAppError,
  assertAvailableRecordSaving,
  type RecordSavingOperations,
  type RecordSavingOperationDeclarations,
  assertRecordSavingPictureValue,
  enumItemsForField,
  normalizeMetadataFieldValues,
  isCanonicalDateFieldValue,
  isCanonicalDateTimeFieldValue,
  isCanonicalDurationFieldValue,
  isCanonicalGuidFieldValue,
  isCanonicalVersionFieldValue,
  fieldTextLengthIssues,
  entryPolicyRequired,
  entryPolicyLockedValue,
  entryPolicyValueMatches,
  type EntryFieldRestriction,
  isRecordSavingField,
  normalizeEmailAddress,
  normalizeTelephoneNumber,
  prepareRecordSavingPayload,
  RECORD_SAVING_REVISION,
  type RecordSavingPayload,
  type RecordSavingResult,
  type SysBOEntity,
  type SysBOFieldMetadata,
} from '@manatos/shared/modern';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import type { CommittedRecordSavingReceipt } from '../../storage/types.js';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import type { AuditActor } from '../../audit/audit-service.js';
import { storedSavingPictures } from './record-saving-pictures.js';
import { runtimeRecordExtensions } from './runtime-record-projection.js';
import { activePlatformEntryFields } from '../../auth/platform-policy.js';

/** Deterministic identity for JSON data; object member order has no semantic meaning. */
function digest(value: unknown): string {
  return createHash('sha256')
    .update(
      JSON.stringify(value, (_key, item: unknown) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? Object.fromEntries(
              Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
            )
          : item,
      ),
    )
    .digest('hex');
}

/** Revision of the effective record and its writable collection state. */
export function recordSavingRevision(
  entityKey: string,
  platformId: string | null,
  record: Readonly<Record<string, unknown>>,
  related?: unknown,
): string {
  return digest(
    related === undefined
      ? [entityKey, platformId, record]
      : [entityKey, platformId, record, related],
  );
}

/** Use the active physical enum catalogue, not a platform-independent enum list. */
function enumContains(field: SysBOFieldMetadata, value: unknown): boolean {
  if (!field.enum) {
    const items = enumItemsForField(field);
    return items.length
      ? items.some((item) => item.value === value)
      : typeof value === 'string' && (field.enumValues ?? []).includes(value);
  }
  const level = apiContextRuntime.currentLevel();
  const member =
    level &&
    apiContextRuntime
      .getContext()
      .getNode('$enums', level)
      ?.getChild(field.enum)
      ?.getChild('values')
      ?.getChild(String(value));
  return member?.getChild('value')?.getValue() === value;
}

/** The API checks typed values independently of UI controls. Normalization and
 * domain-specific policies remain with existing metadata and domain services. */
export function assertOrdinarySavingValue(
  field: SysBOFieldMetadata,
  value: unknown,
  restriction?: EntryFieldRestriction,
): void {
  const invalid = () => {
    throw new ValidationAppError(`Invalid Record Saving Field '${field.key}'.`);
  };
  if (!entryPolicyValueMatches(restriction, value))
    throw new ForbiddenAppError(`Field '${field.key}' is outside the authorized Entry policy.`);
  if (value === undefined || value === null || value === '') {
    if (entryPolicyRequired(field, restriction) || (value === null && field.nullable === false))
      invalid();
    if (value !== '') return;
    if (['string', 'email', 'telephone', 'version', 'richText'].includes(field.type)) return;
    return invalid();
  }
  switch (field.type) {
    case 'boolean':
      if (typeof value !== 'boolean') invalid();
      return;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) invalid();
      return;
    case 'guid':
    case 'reference':
      if (!isCanonicalGuidFieldValue(value)) invalid();
      return;
    case 'date':
      if (!isCanonicalDateFieldValue(value)) invalid();
      return;
    case 'datetime':
      if (!isCanonicalDateTimeFieldValue(value)) invalid();
      return;
    case 'duration':
      if (!isCanonicalDurationFieldValue(value)) invalid();
      return;
    case 'enum':
      if (!enumContains(field, value)) invalid();
      return;
    case 'picture':
    case 'pictures':
      return invalid();
    default:
      if (typeof value !== 'string') return invalid();
      try {
        if (field.type === 'email') normalizeEmailAddress(value);
        if (field.type === 'telephone') normalizeTelephoneNumber(value);
      } catch {
        invalid();
      }
      if (
        field.type === 'version' &&
        field.versionFormat === 'semver' &&
        !isCanonicalVersionFieldValue(value)
      )
        invalid();
      if (fieldTextLengthIssues(field, value).length) invalid();
  }
}

/** Normalize through the canonical Field evaluator with a consistent API error. */
export function normalizeSavingValues(
  fields: Readonly<Record<string, SysBOFieldMetadata>>,
  values: Record<string, unknown>,
): Record<string, unknown> {
  try {
    return normalizeMetadataFieldValues({ fieldDefinition: fields }, values);
  } catch (error) {
    if (error instanceof ValidationAppError) throw error;
    throw new ValidationAppError('Invalid Record Saving Field normalization.');
  }
}

/** Resolve physical extension storage from the same declarations used for reads. */
export function savingExtensionCollections(
  entityKey: string,
  baseFields: Readonly<Record<string, SysBOFieldMetadata>>,
  values: Readonly<Record<string, unknown>>,
): ReadonlyMap<string, string> {
  const collections = new Map<string, string>();
  for (const extension of runtimeRecordExtensions(entityKey)) {
    for (const key of Object.keys(extension.fieldDefinition)) {
      if (!Object.hasOwn(values, key)) continue;
      if (!extension.storage || collections.has(key) || Object.hasOwn(baseFields, key))
        throw new ValidationAppError('Record Saving Field storage is not available.');
      collections.set(key, extension.storage.collection);
    }
  }
  for (const key of Object.keys(values)) {
    if (!Object.hasOwn(baseFields, key) && !collections.has(key))
      throw new ValidationAppError('Record Saving Field storage is not available.');
  }
  return collections;
}

export type RecordSavingOperationAuthority = (
  entityKey: string,
  operation: string,
  input: Readonly<Record<string, unknown>>,
) => void;
export type RecordSavingOperationHandler<T> = (
  record: T,
  input: Readonly<Record<string, unknown>>,
  actor: AuditActor,
) => Promise<Readonly<Record<string, unknown>>>;

export interface OrdinaryRecordSavingOwner<T extends SysBOEntity> {
  readonly entityKey: string;
  readonly platformId: string | null;
  readonly fields: Readonly<Record<string, SysBOFieldMetadata>>;
  extensionCollections(values: Readonly<Record<string, unknown>>): ReadonlyMap<string, string>;
  createDefaults(values: Readonly<Record<string, unknown>>): Record<string, unknown>;
  readonly operations?: RecordSavingOperationDeclarations;
  /** Optional, server-owned postcommit notification; never invoked for receipt replay. */
  committedCreate?: {
    pendingNotice: string;
    notify(recordId: string): Promise<string | undefined>;
  };
  applyOperations?(
    record: T,
    operations: RecordSavingOperations,
  ): Promise<Readonly<Record<string, unknown>>>;
  read(id: string): Promise<T | null>;
  refreshCalculations?(recordId: string): Promise<void>;
  authorizeRead(record: T): Promise<void>;
  /** Confirmation may admit a newly created record in the owning transaction. */
  authorizeConfirmation?(record: T): Promise<void>;
  authorizeWrite?(current: T | null, baseValues: Readonly<Record<string, unknown>>): Promise<void>;
  /** Includes existing domain policy and physical storage checks. */
  persist(current: T | null, baseValues: Record<string, unknown>): Promise<T>;
  publicRecord(record: T): Record<string, unknown>;
  revision?(record: Readonly<Record<string, unknown>>): string;
  applyRelatedCollections?(
    record: T,
    collections: NonNullable<RecordSavingPayload['relatedCollections']>,
    payload: RecordSavingPayload,
  ): Promise<void>;
  readRelatedCollections?(record: T, keys: readonly string[]): Promise<Record<string, unknown>>;
  applyInverseReferences?(record: T, values: Readonly<Record<string, unknown>>): Promise<void>;
  applyPictures?(
    record: T,
    values: Readonly<Record<string, unknown>>,
    extensionStorage: ReadonlyMap<string, string>,
  ): Promise<Readonly<Record<string, unknown>>>;
  authorizeReferences?(
    record: Readonly<Record<string, unknown>>,
    before: Readonly<Record<string, unknown>> | null,
    changes: Readonly<Record<string, unknown>>,
  ): Promise<void>;
  validateRecord?(
    record: Readonly<Record<string, unknown>>,
    before: Readonly<Record<string, unknown>> | null,
    changes: Readonly<Record<string, unknown>>,
  ): Promise<void>;
}

/** Persist one record inside the independent Save transaction. Managed values
 * are server-derived relationship endpoints/identities, never payload keys.
 * normalizedInput is the already validated, normalized junction identity input,
 * supplied only by the internal identity resolver. Field admission still runs. */
export async function persistRecordValues<T extends SysBOEntity>(
  store: InMemoryDataStore,
  owner: OrdinaryRecordSavingOwner<T>,
  before: T | null,
  values: Readonly<Record<string, unknown>>,
  managedValues: Readonly<Record<string, unknown>> = {},
  operations?: RecordSavingOperations,
  normalizedInput?: Readonly<Record<string, unknown>>,
): Promise<{ saved: T; confirm: () => Promise<T> }> {
  assertAvailableRecordSaving(
    owner.fields,
    { record: values, ...(operations ? { operations } : {}) },
    owner.operations,
  );
  return persistAdmittedRecordValues(
    store,
    owner,
    before,
    values,
    managedValues,
    operations,
    normalizedInput,
  );
}

/** Both admitted top-level submissions and admitted child values enter here. */
async function persistAdmittedRecordValues<T extends SysBOEntity>(
  store: InMemoryDataStore,
  owner: OrdinaryRecordSavingOwner<T>,
  before: T | null,
  values: Readonly<Record<string, unknown>>,
  managedValues: Readonly<Record<string, unknown>>,
  operations: RecordSavingOperations | undefined,
  normalizedInput?: Readonly<Record<string, unknown>>,
  refreshBeforeConfirmation = true,
): Promise<{ saved: T; confirm: () => Promise<T> }> {
  const previous = before ? (before as unknown as Readonly<Record<string, unknown>>) : null;
  const policy = activePlatformEntryFields(store, owner.entityKey);
  const mode = before ? 'edit' : 'create';
  const submitted = values;
  // Ordinary defaults need only be evaluated once. A clean initial draft is
  // needed additionally only if a client supplies a contextually locked Field.
  let draftBaseline: Readonly<Record<string, unknown>> | undefined;
  const baseline = () => previous ?? (draftBaseline ??= owner.createDefaults(managedValues));
  const restriction = (field: SysBOFieldMetadata, record: Readonly<Record<string, unknown>>) =>
    isRecordSavingField(field) ? policy?.(field.key, mode, record) : undefined;
  const serverDefaults: Record<string, unknown> = {};
  if (!before) {
    // Defaults belong to the effective schema, and are evaluated before storage
    // is split. Managed relationship endpoints participate in default expressions.
    const initialized = owner.createDefaults({ ...values, ...managedValues });
    const writable = { ...values };
    for (const [key, value] of Object.entries(initialized)) {
      const field = owner.fields[key];
      if (!field || Object.hasOwn(managedValues, key) || Object.hasOwn(values, key)) continue;
      if (isRecordSavingField(field)) {
        if (field.type === 'picture' || field.type === 'pictures')
          assertRecordSavingPictureValue(field, value);
        writable[key] = value;
      } else if (
        field.persistent !== false &&
        !field.inverseRelationship &&
        field.type !== 'picture' &&
        field.type !== 'pictures'
      ) {
        // Trusted server defaults are not client-writable Fields (e.g. generated values).
        serverDefaults[key] = value;
      }
    }
    values = writable;
  }
  for (const key of Object.keys(managedValues)) {
    const field = owner.fields[key];
    if (!field || field.persistent === false || field.inverseRelationship)
      throw new ValidationAppError('Invalid managed Record Saving Field ownership.');
  }
  const physicalValues = Object.fromEntries(
    Object.entries({ ...serverDefaults, ...values, ...managedValues }).filter(
      ([key]) => !owner.fields[key]?.inverseRelationship,
    ),
  );
  const extensionCollections = owner.extensionCollections(physicalValues);
  if (Object.keys(operations ?? {}).length && !owner.applyOperations)
    throw new ValidationAppError('Protected Record Saving is unavailable.');
  const proposed = { ...previous, ...serverDefaults, ...values, ...managedValues };
  // Enforce submitted/managed values and explicit lock transitions, even if a
  // caller omits the Field that the transition requires the Entry to change.
  const assertContextualLocks = (record: Readonly<Record<string, unknown>>, final = false) => {
    if (!policy) return;
    for (const field of Object.values(owner.fields)) {
      const key = field.key;
      // A server-owned calculation may legitimately materialize a new value.
      if (final && field.calculation?.persisted) continue;
      const rule = restriction(field, record);
      if (
        rule?.editable !== false ||
        (!Object.hasOwn(submitted, key) &&
          !Object.hasOwn(managedValues, key) &&
          rule.readOnlyValue === undefined)
      )
        continue;
      const original = baseline();
      const expected = entryPolicyLockedValue(restriction(field, original), rule, original[key]);
      if (!isDeepStrictEqual(record[key] ?? null, expected ?? null))
        throw new ForbiddenAppError(`Field '${key}' is locked by the authorized Entry policy.`);
    }
  };
  assertContextualLocks(proposed);
  const pictureValues: Record<string, unknown> = {};
  const ordinaryValues: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    const field = owner.fields[key]!;
    if (
      Object.hasOwn(managedValues, key) ||
      (field.persistent === false && !field.inverseRelationship)
    )
      throw new ValidationAppError('Invalid Record Saving Field ownership.');
    if (field.type === 'picture' || field.type === 'pictures') {
      if (!owner.applyPictures) throw new ValidationAppError('Picture Saving is unavailable.');
      pictureValues[key] = value;
    } else {
      if (!normalizedInput || !Object.hasOwn(normalizedInput, key))
        assertOrdinarySavingValue(field, value, restriction(field, proposed));
      ordinaryValues[key] = value;
    }
  }
  // Unchanged ordinary Fields already contain their canonical values. Junction
  // identity resolution also prepares admitted input before this common writer.
  // Keep both sets in the expected result without normalizing them again.
  const unchanged = previous
    ? Object.fromEntries(
        Object.entries(ordinaryValues).filter(([key, value]) =>
          isDeepStrictEqual(previous[key], value),
        ),
      )
    : {};
  const prepared = { ...unchanged, ...normalizedInput };
  const toNormalize = { ...serverDefaults, ...ordinaryValues, ...managedValues };
  for (const key of Object.keys(prepared)) {
    if (!Object.hasOwn(ordinaryValues, key) || Object.hasOwn(managedValues, key))
      throw new ValidationAppError('Invalid prepared Record Saving Field.');
    delete toNormalize[key];
  }
  const expected = {
    ...normalizeSavingValues(owner.fields, toNormalize),
    ...prepared,
  };
  const normalized = { ...proposed, ...expected };
  assertContextualLocks(normalized);
  for (const [key, value] of Object.entries(ordinaryValues)) {
    if (
      (normalizedInput && Object.hasOwn(normalizedInput, key)) ||
      !Object.is(value, expected[key])
    )
      assertOrdinarySavingValue(
        owner.fields[key]!,
        expected[key],
        restriction(owner.fields[key]!, normalized),
      );
  }
  for (const key of Object.keys(managedValues)) {
    if (extensionCollections.has(key))
      assertOrdinarySavingValue(
        owner.fields[key]!,
        expected[key],
        restriction(owner.fields[key]!, normalized),
      );
  }
  const baseValues: Record<string, unknown> = {};
  const extensions = new Map<string, Record<string, unknown>>();
  const inverseValues: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(expected)) {
    if (owner.fields[key]?.inverseRelationship) {
      if (!owner.applyInverseReferences)
        throw new ValidationAppError('Inverse Reference Saving is unavailable.');
      inverseValues[key] = value;
      continue;
    }
    const collection = extensionCollections.get(key);
    if (!collection) {
      baseValues[key] = value;
      continue;
    }
    let changes = extensions.get(collection);
    if (!changes) {
      changes = {};
      extensions.set(collection, changes);
    }
    changes[key] = value;
  }
  await owner.authorizeWrite?.(before, baseValues);
  await owner.authorizeReferences?.({ ...previous, ...expected }, previous, expected);
  const saved = await owner.persist(before, baseValues);
  for (const [collection, changes] of extensions) {
    const stored = store.extensionRecord(collection, saved.id);
    if (
      !stored ||
      Object.entries(changes).some(([key, value]) => !isDeepStrictEqual(stored[key], value))
    )
      store.writeExtensionRecord(collection, saved.id, changes);
  }
  if (Object.keys(inverseValues).length) await owner.applyInverseReferences!(saved, inverseValues);
  const pictures = Object.keys(pictureValues).length
    ? await owner.applyPictures!(saved, pictureValues, extensionCollections)
    : {};
  const protectedValues =
    operations && Object.keys(operations).length
      ? await owner.applyOperations!(saved, operations)
      : {};
  await owner.refreshCalculations?.(saved.id);
  // The aggregate owner and child membership checks must see the actual
  // persisted endpoints, including values written after the base mutation.
  const projected = await owner.read(saved.id);
  if (!projected) throw new NotFoundError('Record', saved.id);
  // Confirm against the final transaction state, after any related-record writes.
  return {
    saved: projected,
    confirm: async () => {
      // Immediate independent confirmation has no intervening mutations. Child
      // and aggregate confirmations must read the final transaction state again.
      const current = refreshBeforeConfirmation ? await owner.read(saved.id) : projected;
      if (!current) throw new NotFoundError('Record', saved.id);
      if (owner.authorizeConfirmation) await owner.authorizeConfirmation(current);
      else await owner.authorizeRead(current);
      const result = owner.publicRecord(current);
      const internal = current as unknown as Readonly<Record<string, unknown>>;
      assertContextualLocks(internal, true);
      for (const [key, value] of Object.entries(protectedValues))
        if (digest((current as unknown as Record<string, unknown>)[key] ?? null) !== digest(value))
          throw new ValidationAppError('Record Saving could not preserve a protected operation.');
      await owner.validateRecord?.(
        current as unknown as Readonly<Record<string, unknown>>,
        previous,
        { ...values, ...managedValues },
      );
      // No successful response is possible when a submitted Field disappeared.
      for (const key of Object.keys(values)) {
        if (!Object.hasOwn(result, key) || result[key] === undefined)
          throw new ValidationAppError(`Record Saving did not persist Field '${key}'.`);
        const field = owner.fields[key]!;
        if (Object.hasOwn(pictureValues, key)) {
          if (digest(result[key]) !== digest(pictures[key]))
            throw new ValidationAppError('Record Saving did not preserve a picture value.');
          continue;
        }
        assertOrdinarySavingValue(field, result[key], restriction(field, internal));
        // A server-owned calculation may produce an authoritative different value.
        // For ordinary values, reject rather than report success for a dropped edit.
        if (!field.calculation?.persisted && digest(result[key]) !== digest(expected[key]))
          throw new ValidationAppError(
            `Record Saving could not preserve a submitted Field '${key}'.`,
          );
      }
      for (const key of Object.keys(managedValues)) {
        if (
          !Object.hasOwn(result, key) ||
          result[key] === undefined ||
          digest(result[key]) !== digest(expected[key])
        )
          throw new ValidationAppError(
            'Record Saving did not preserve a managed relationship Field.',
          );
      }
      for (const field of Object.values(owner.fields)) {
        const rule = restriction(field, internal);
        const required = entryPolicyRequired(field, rule);
        // Required resources may be sensitive and therefore absent from the public record.
        if (
          required &&
          (field.type === 'picture' || field.type === 'pictures') &&
          !storedSavingPictures(field, internal[field.key]).length
        )
          throw new ValidationAppError('A required picture is missing.');
        if (
          (required || rule?.allowedValues !== undefined) &&
          !field.generated &&
          !field.sensitive &&
          !field.applicationManaged &&
          !field.readOnly &&
          (field.persistent !== false || field.inverseRelationship) &&
          field.type !== 'picture' &&
          field.type !== 'pictures'
        )
          assertOrdinarySavingValue(field, result[field.key], rule);
      }
      return current;
    },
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
  ): Promise<RecordSavingResult> => {
    const record = owner.publicRecord(saved);
    const relatedCollections =
      collectionKeys.length && owner.readRelatedCollections
        ? await owner.readRelatedCollections(saved, collectionKeys)
        : undefined;
    return {
      ...record,
      id: saved.id,
      [RECORD_SAVING_REVISION]: revision(record),
      ...(relatedCollections ? { relatedCollections } : {}),
    };
  };
  const replay = async (receipt: CommittedRecordSavingReceipt, keys: readonly string[]) => {
    try {
      const saved = await owner.read(receipt.recordId);
      if (!saved) throw new NotFoundError('Record', receipt.recordId);
      await owner.authorizeRead(saved);
      const result = {
        ...(await resultFor(saved, keys)),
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
      return receipt.cancelled ? null : replay(receipt, receipt.collectionKeys ?? []);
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
  if (collectionKeys.length && !owner.applyRelatedCollections)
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
      return replay(receipt, collectionKeys);
    }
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
    const write = await persistAdmittedRecordValues(
      store,
      owner,
      before,
      payload.record,
      {},
      payload.operations,
      undefined,
      collectionKeys.length > 0,
    );
    if (collectionKeys.length) {
      await owner.applyRelatedCollections!(write.saved, collections, payload);
      await owner.refreshCalculations?.(write.saved.id);
    }
    const saved = await write.confirm();
    const result = await resultFor(saved, collectionKeys);
    store.registerRecordSavingReceipt(payload.submissionId, {
      fingerprint,
      recordId: saved.id,
      scope: scope(payload.submissionId),
      revision: result[RECORD_SAVING_REVISION],
      collectionKeys,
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
    collectionKeys.length ||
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
