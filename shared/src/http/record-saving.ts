import { ConflictError, ValidationAppError } from '../errors/app-error.js';
import { isCanonicalGuidFieldValue } from '../metadata/field-normalization.js';
import type { SysBOFieldMetadata } from '../metadata/bo/types.js';
import type { SysBOPictureValue } from '../domain/entities.js';

/** The one independent Entry Save command, relative to a canonical Entity API path. */
export const RECORD_SAVING_PATH = '/$save';

/** Bounded JSON envelope for one aggregate Save, including encoded pictures. */
export const RECORD_SAVING_MAX_BYTES = 32 * 1024 * 1024;
export const RECORD_SAVING_PICTURE_MAX_BYTES = 3_000_000;

/** Reserved member in an editable child row. It is not a Field. */
export const RECORD_SAVING_CHILD_OPERATIONS = '__recordSavingOperations';
export type RecordSavingOperations = Readonly<Record<string, Readonly<Record<string, unknown>>>>;
export type RecordSavingOperationDeclarations = Readonly<
  Record<string, Readonly<{ roles: readonly string[] }>>
>;

/** The opaque revision belongs to the loading envelope, never to an editable Field. */
export const RECORD_SAVING_REVISION = '__recordRevision';
/** A receipt confirms the write, but the currently readable aggregate may have changed. */
export const RECORD_SAVING_REPLAY_CHANGED = '__recordSavingReplayChanged';
/** A committed write may have an independent post-commit notification failure. */
export const RECORD_SAVING_NOTICE = '__recordSavingNotice';

/** Resolve a submission receipt; if absent, atomically close its identity. Never write business records or send protected inputs. */
export interface RecordSavingRecoveryRequest {
  readonly submissionId: string;
  readonly recover: true;
}

export function recordSavingRecoveryRequest(input: unknown): RecordSavingRecoveryRequest | null {
  if (
    !isRecord(input) ||
    Object.keys(input).length !== 2 ||
    input.recover !== true ||
    typeof input.submissionId !== 'string' ||
    !isCanonicalGuidFieldValue(input.submissionId)
  )
    return null;
  return { submissionId: input.submissionId, recover: true };
}

/** Complete authorized related membership; shared by root and owned-record
 * loading. A failed/incomplete load is never interpreted as an empty collection. */
export interface RecordRelatedCollectionProjection {
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly references: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>;
  readonly total: number | null;
  readonly complete: boolean;
  readonly writeAllowed?: boolean;
  readonly error: string | null;
  readonly errorCode?: 'COLLECTION_UNAVAILABLE' | 'COLLECTION_TOO_LARGE';
  readonly retryable?: boolean;
}

/** Missing key means ineffective/unrequested, while ready:null is a known absent
 * association. Neither forbidden nor unavailable exposes target identity/data. */
export type OwnedRecordProjection =
  | {
      readonly status: 'ready';
      readonly writeAllowed: boolean;
      readonly record: Readonly<Record<string, unknown>> | null;
      readonly relatedCollections: Readonly<Record<string, RecordRelatedCollectionProjection>>;
    }
  | { readonly status: 'forbidden' | 'unavailable'; readonly writeAllowed: false };

export type OwnedRecordProjections = Readonly<Record<string, OwnedRecordProjection>>;

/** Loading returns the authoritative public record, optionally with Rich GET projections. */
export type RecordSavingResult = Readonly<
  Record<string, unknown> & { id: string; [RECORD_SAVING_REVISION]: string }
>;

/** Existing picture identity or new binary content, not a writable stored descriptor. */
export type RecordSavingPictureUpload = Readonly<{
  contentType: SysBOPictureValue['contentType'];
  dataBase64: string;
}>;
export type RecordSavingPictureItem = Readonly<{ id: string }> | RecordSavingPictureUpload;

/** A confirmation describes server-resolved consequences, never client-specified mutations. */
export interface RecordSavingDeletionConfirmation {
  readonly token: string;
  readonly impacts: readonly Readonly<{
    objectKey: string;
    relationship: string;
    action: 'cascade' | 'set-null' | 'unlink' | 'retain';
    count: number;
  }>[];
}

/** Admit only the server's bounded consequence summary across the UI transport. */
export function readRecordSavingDeletionConfirmation(
  input: unknown,
): RecordSavingDeletionConfirmation | undefined {
  if (
    !isRecord(input) ||
    typeof input.token !== 'string' ||
    !/^[a-f0-9]{64}$/.test(input.token) ||
    !Array.isArray(input.impacts) ||
    !input.impacts.length
  )
    return undefined;
  const impacts: RecordSavingDeletionConfirmation['impacts'][number][] = [];
  for (const impact of input.impacts) {
    if (
      !isRecord(impact) ||
      typeof impact.objectKey !== 'string' ||
      typeof impact.relationship !== 'string' ||
      typeof impact.count !== 'number' ||
      !Number.isSafeInteger(impact.count) ||
      impact.count <= 0 ||
      (impact.action !== 'cascade' &&
        impact.action !== 'set-null' &&
        impact.action !== 'unlink' &&
        impact.action !== 'retain')
    )
      return undefined;
    impacts.push({
      objectKey: impact.objectKey,
      relationship: impact.relationship,
      action: impact.action,
      count: impact.count,
    });
  }
  return { token: input.token, impacts };
}

export class RecordSavingDeletionConfirmationRequired extends ConflictError {
  constructor(public readonly confirmation: RecordSavingDeletionConfirmation) {
    super(
      'RECORD_SAVE_DELETE_CONFIRMATION_REQUIRED',
      'Related deletion needs confirmation.',
      'Confirm the related deletion consequences before saving.',
    );
  }
}

/** Complete intended membership of declared collections. */
export type RecordSavingRelatedCollections = Readonly<
  Record<string, Readonly<{ rows: readonly Readonly<Record<string, unknown>>[] }>>
>;

/** Identity and target metadata are always resolved through the owning relationship. */
export interface OwnedRecordSavingIntent {
  readonly record: Readonly<Record<string, unknown>>;
  readonly relatedCollections?: RecordSavingRelatedCollections;
}

/**
 * One independent Entry's intended state. The Entity and platform are selected by
 * the authenticated API route/context, not by caller-supplied storage instructions.
 *
 * - recordId/revision are both null for Create; both are required for Update.
 * - record is a partial map of canonical Field values (including inverse Fields).
 *   Omission means unchanged on Update or server default on Create; null is explicit.
 *   Values retain their canonical Field representation (including date-only values,
 *   complete datetime instants and structured durations). The API owns conversion to
 *   storage and all authoritative normalization, calculation and validation.
 *   Picture uses null or RecordSavingPictureUpload; Pictures uses ordered items.
 * - A submitted related collection is its complete intended membership. Rows use
 *   canonical values and existing identities where applicable. Omit unloaded,
 *   read-only and unchanged collections. Empty rows deliberately clear membership,
 *   not necessarily delete Entities. The API resolves ownership through metadata.
 * - ownedRecords contains private singular relationship intents. Omission retains
 *   the existing association; null removes it. A non-null intent creates or
 *   edits the target of that relationship, including its private collections.
 *   The target has no independent submission identity or revision.
 * - operations contains inputs to declared protected capabilities, never arbitrary
 *   method names or instructions. Inputs must not enter logs or public responses.
 * - submissionId identifies one immutable submission, not one HTTP attempt.
 *   An exact intent replay is resolved server-side; a changed intent needs a new id.
 *   A deletion acknowledgement may change without changing the mutation intent.
 * - revision covers the writable aggregate, including related/resource state.
 *   The server must check it inside the same transaction as the mutation. It is
 *   issued with the loaded record and is never derived from an editable value.
 * - A successful response proves persistence and returns the authoritative Loading
 *   payload. Confirmed rejection/rollback leaves the draft unchanged. A missing
 *   or ambiguous response does not imply failure; resolve the submission identity
 *   before making a different submission. Recovery confirms an existing commit or
 *   durably closes the uncommitted identity, including against late requests.
 *   Replay is bound to the authenticated
 *   actor, effective platform, Entity, record identity and exact payload.
 */
export interface RecordSavingPayload {
  readonly recordId: string | null;
  readonly revision: string | null;
  readonly submissionId: string;
  readonly record: Readonly<Record<string, unknown>>;
  readonly relatedCollections?: RecordSavingRelatedCollections;
  readonly ownedRecords?: Readonly<Record<string, OwnedRecordSavingIntent | null>>;
  /** Acknowledge the exact deletion consequences returned by a rejected Save. */
  readonly deletionConfirmation?: string;
  readonly operations?: RecordSavingOperations;
}

const envelopeKeys = new Set([
  'recordId',
  'revision',
  'submissionId',
  'record',
  'relatedCollections',
  'ownedRecords',
  'operations',
  'deletionConfirmation',
]);
const unsafeKeys = new Set(['__proto__', 'prototype', 'constructor']);

function invalid(): never {
  // Never reflect untrusted names, field values, or protected operation inputs.
  throw new ValidationAppError('Invalid Record Saving payload.');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

/** Validate the JSON transport tree without coercion or recursively walking untrusted depth. */
function assertJsonTree(value: unknown, freeze = false): void {
  const pending = [value];
  const seen = new WeakSet<object>();
  while (pending.length) {
    const item = pending.pop();
    if (item === null || typeof item === 'string' || typeof item === 'boolean') continue;
    if (typeof item === 'number' && Number.isFinite(item)) continue;
    if (!Array.isArray(item) && !isRecord(item)) invalid();
    // The boundary accepts JSON trees, not object graphs or executable values.
    if (seen.has(item)) invalid();
    seen.add(item);
    if (freeze) Object.freeze(item);
    if (Array.isArray(item)) {
      if (Reflect.ownKeys(item).length !== item.length + 1) invalid();
      for (let index = 0; index < item.length; index++) {
        const property = Object.getOwnPropertyDescriptor(item, index);
        if (!property || !('value' in property)) invalid();
        pending.push(property.value);
      }
    } else {
      for (const key of Reflect.ownKeys(item)) {
        const property = Object.getOwnPropertyDescriptor(item, key)!;
        if (
          typeof key !== 'string' ||
          unsafeKeys.has(key) ||
          !property.enumerable ||
          !('value' in property)
        )
          invalid();
        pending.push(property.value);
      }
    }
  }
}

/** The same membership contract applies at the root and within an owned record.
 * Protected child operations are not admitted through the initial owned-record scope.
 */
function assertRelatedCollections(
  value: unknown,
  allowOperations: boolean,
): asserts value is RecordSavingRelatedCollections | undefined {
  if (value === undefined) return;
  if (!isRecord(value)) invalid();
  for (const collection of Object.values(value)) {
    if (
      !isRecord(collection) ||
      Object.keys(collection).length !== 1 ||
      !Array.isArray(collection.rows) ||
      !collection.rows.every(isRecord)
    )
      invalid();
    for (const row of collection.rows) {
      const childOperations = row[RECORD_SAVING_CHILD_OPERATIONS];
      if (
        childOperations !== undefined &&
        (!allowOperations ||
          !isRecord(childOperations) ||
          !Object.values(childOperations).every(isRecord))
      )
        invalid();
    }
  }
}

function assertOwnedRecords(value: unknown): asserts value is RecordSavingPayload['ownedRecords'] {
  if (value === undefined) return;
  if (!isRecord(value)) invalid();
  for (const [key, intent] of Object.entries(value)) {
    if (!key.trim()) invalid();
    if (intent === null) continue;
    if (
      !isRecord(intent) ||
      Object.keys(intent).some(
        (member) => member !== 'record' && member !== 'relatedCollections',
      ) ||
      !isRecord(intent.record) ||
      Object.hasOwn(intent.record, 'id') ||
      Object.hasOwn(intent.record, 'recordId') ||
      Object.hasOwn(intent.record, RECORD_SAVING_CHILD_OPERATIONS)
    )
      invalid();
    assertRelatedCollections(intent.relatedCollections, false);
  }
}

/** Validate only the envelope. Business validation remains with canonical API metadata. */
export function parseRecordSavingPayload(input: unknown): RecordSavingPayload {
  assertJsonTree(input);
  if (!isRecord(input) || Object.keys(input).some((key) => !envelopeKeys.has(key))) invalid();
  const {
    recordId,
    revision,
    submissionId,
    record,
    relatedCollections,
    ownedRecords,
    operations,
    deletionConfirmation,
  } = input;
  if (
    !(recordId === null || (typeof recordId === 'string' && isCanonicalGuidFieldValue(recordId))) ||
    !(recordId === null
      ? revision === null
      : typeof revision === 'string' && revision.trim().length > 0) ||
    typeof submissionId !== 'string' ||
    !isCanonicalGuidFieldValue(submissionId) ||
    !isRecord(record)
  )
    invalid();
  assertRelatedCollections(relatedCollections, true);
  assertOwnedRecords(ownedRecords);
  if (
    deletionConfirmation !== undefined &&
    (typeof deletionConfirmation !== 'string' ||
      !/^[a-f0-9]{64}$/.test(deletionConfirmation) ||
      (!Object.keys(relatedCollections ?? {}).length && !Object.keys(ownedRecords ?? {}).length))
  )
    invalid();
  if (
    operations !== undefined &&
    (!isRecord(operations) || !Object.values(operations).every(isRecord))
  )
    invalid();
  return input as unknown as RecordSavingPayload;
}

/**
 * Structural admission of a canonical Field, not authorization or validation.
 * A writable calculated Field can still have an input (e.g. conditional calculation).
 * Application-managed resources use their declared Field type; inverse references
 * use their canonical relationship rather than a physical column on this Entity.
 */
export function isRecordSavingField(field: SysBOFieldMetadata): boolean {
  if (field.generated || field.readOnly || field.sensitive) return false;
  if (field.type === 'picture' || field.type === 'pictures') return field.persistent !== false;
  if (field.applicationManaged) return false;
  return field.persistent !== false || (field.type === 'reference' && !!field.inverseRelationship);
}

/** Reject projections, system-managed Fields and unknown keys rather than silently dropping them. */
export function assertRecordSavingFields(
  fields: Readonly<Record<string, SysBOFieldMetadata>>,
  record: Readonly<Record<string, unknown>>,
): void {
  for (const key of Object.keys(record)) {
    const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (!field || !isRecordSavingField(field))
      throw new ValidationAppError('Record Saving contains an unsupported or non-writable Field.');
  }
}

/** Capture a detached immutable command before any asynchronous dispatch. The caller
 * supplies canonical Field values and collection/resource intents, not a database plan.
 * This deliberately does not recompute Field values or normalize them a second time.
 */
export function prepareRecordSavingPayload(
  fields: Readonly<Record<string, SysBOFieldMetadata>>,
  input: unknown,
  declarations?: RecordSavingOperationDeclarations,
): RecordSavingPayload {
  const payload = parseRecordSavingPayload(input);
  assertAvailableRecordSaving(fields, payload, declarations);
  const snapshot = structuredClone(payload);
  assertJsonTree(snapshot, true);
  return snapshot;
}

/** Validate resource intent shape, not operation-local requiredness, persisted
 * descriptors or storage paths. The Save owner validates effective requiredness
 * against the final record inside the transaction. */
export function assertRecordSavingPictureValue(field: SysBOFieldMetadata, value: unknown): void {
  const reject = () => {
    throw new ValidationAppError('Invalid Record Saving picture value.');
  };
  if (value === null && field.type === 'picture' && field.nullable !== false) return;
  const items = field.type === 'pictures' ? value : [value];
  if (!Array.isArray(items)) return reject();
  const retained = new Set<string>();
  for (const item of items) {
    if (!isRecord(item)) return reject();
    const keys = Object.keys(item);
    if (
      field.type === 'pictures' &&
      keys.length === 1 &&
      typeof item.id === 'string' &&
      isCanonicalGuidFieldValue(item.id)
    ) {
      if (retained.has(item.id)) return reject();
      retained.add(item.id);
      continue;
    }
    if (
      keys.length !== 2 ||
      !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(String(item.contentType)) ||
      typeof item.dataBase64 !== 'string' ||
      !item.dataBase64.length ||
      item.dataBase64.length % 4 !== 0 ||
      item.dataBase64.length > 4 * Math.ceil(RECORD_SAVING_PICTURE_MAX_BYTES / 3) ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(item.dataBase64)
    )
      return reject();
    const bytes =
      (item.dataBase64.length * 3) / 4 -
      (item.dataBase64.endsWith('==') ? 2 : item.dataBase64.endsWith('=') ? 1 : 0);
    if (bytes <= 0 || bytes > RECORD_SAVING_PICTURE_MAX_BYTES) return reject();
  }
}

/** Metadata declares capabilities; trusted handlers still own execution and authorization. */
export function assertRecordSavingOperations(
  declarations: RecordSavingOperationDeclarations | undefined,
  operations: RecordSavingOperations | undefined,
): void {
  for (const key of Object.keys(operations ?? {})) {
    if (
      !declarations ||
      !Object.hasOwn(declarations, key) ||
      !declarations[key]?.roles.length ||
      !isRecord(operations![key])
    )
      throw new ValidationAppError('This Record Saving capability is not available.');
  }
}

/** Reject unavailable capabilities explicitly rather than silently dropping intents. */
export function assertAvailableRecordSaving(
  fields: Readonly<Record<string, SysBOFieldMetadata>>,
  payload: Pick<RecordSavingPayload, 'record' | 'operations'>,
  declarations?: RecordSavingOperationDeclarations,
): void {
  assertRecordSavingFields(fields, payload.record);
  assertRecordSavingOperations(declarations, payload.operations);
  for (const [key, value] of Object.entries(payload.record)) {
    const field = fields[key]!;
    if (field.type === 'picture' || field.type === 'pictures')
      assertRecordSavingPictureValue(field, value);
    else if (field.persistent === false && !field.inverseRelationship)
      throw new ValidationAppError('This Record Saving Field capability is not available yet.');
  }
}
