import {
  ValidationAppError,
  resolveRelatedCollectionWriteBinding,
  declaredRelatedCollections,
  isOwnerCollectionWriteBinding,
  relatedRecordIdentity,
  type RelatedCollectionWriteBinding,
  RecordSavingDeletionConfirmationRequired,
  type RecordSavingDeletionConfirmation,
  NotFoundError,
  assertRecordSavingFields,
  entryPolicyRequired,
  RECORD_SAVING_CHILD_OPERATIONS,
  type RecordSavingOperations,
  relationshipCandidateMatches,
  type ManatOSCollectionWritePolicy,
  type ManatOSRelationshipMetadata,
  type RecordSavingPayload,
  type SysBOMetadata,
  type SysBOEntity,
} from '@manatos/shared/modern';
import type { AuditActor } from '../../audit/audit-service.js';
import { activePlatformEntryFields } from '../../auth/platform-policy.js';
import type { SysBOAuthorizationAction } from '../../auth/authorization-service.js';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import type { GenericSysBOService } from './generic-service.js';
import {
  RelationshipIntegrityService,
  savingDeleteKey,
  type SavingDeleteRecord,
} from '../relationships/integrity-service.js';
import {
  assertOrdinarySavingValue,
  normalizeSavingValues,
  recordSavingRevision,
  type RecordSavingOperationAuthority,
} from './record-saving.js';
import { findRelatedRecordByIdentity } from './related-record-identity.js';
import {
  matchingRuntimeRecords,
  projectRuntimeRecord,
  projectRuntimeStorageRecord,
} from './runtime-record-projection.js';
import { referenceTargetCandidates } from './reference-policy.js';
import type { InverseReferenceWriter } from './inverse-reference-saving.js';

type Row = Readonly<Record<string, unknown>>;
type Metadata = SysBOMetadata<SysBOEntity>;
type Collections = NonNullable<RecordSavingPayload['relatedCollections']>;
export type RelatedRecordPersistence = (
  key: string,
  current: SysBOEntity | null,
  values: Record<string, unknown>,
  actor: AuditActor,
) => Promise<SysBOEntity>;
export interface RecordSavingCollectionAccess {
  readonly services: ReadonlyMap<string, GenericSysBOService<SysBOEntity>>;
  readonly persist?: RelatedRecordPersistence;
  authorizeOwnerMutation(metadata: Metadata): void;
  authorize(
    action: SysBOAuthorizationAction,
    key: string,
    record?: SysBOEntity,
    changes?: Row,
  ): Promise<void>;
}

function invalid(message = 'Invalid related collection Saving intent.'): never {
  throw new ValidationAppError(message);
}
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const metadataFor = (key: string) =>
  apiContextRuntime.entityMetadata(key) as unknown as Metadata | null;

/** Resolve the same collection binding as Rich GET, and then require an explicit
 * effective BO write policy. UI metadata alone cannot authorize any mutation. */
function writableCollections(ownerKey: string) {
  const ui = apiContextRuntime.entityUIMetadata(ownerKey);
  const result = new Map<string, RelatedCollectionWriteBinding>();
  if (!ui) return result;
  for (const [key, collection] of declaredRelatedCollections(ui)) {
    const writable = resolveRelatedCollectionWriteBinding(ownerKey, collection, metadataFor);
    if (writable) result.set(key, writable);
  }
  return result;
}
type Binding = ReturnType<typeof writableCollections> extends Map<string, infer B> ? B : never;

function rowsFor(
  store: InMemoryDataStore,
  metadata: Metadata,
): Map<string, Record<string, unknown>> {
  return (
    store.collectionForObjectKey(metadata.key) ?? invalid('Related collection storage unavailable.')
  );
}
function effectiveRow(store: InMemoryDataStore, metadata: Metadata, row: Row): Row {
  return projectRuntimeRecord(store, metadata.key, metadata.fieldDefinition, row);
}
function* effectiveRows(store: InMemoryDataStore, metadata: Metadata): Iterable<Row> {
  for (const row of rowsFor(store, metadata).values()) yield effectiveRow(store, metadata, row);
}
function rowById(store: InMemoryDataStore, metadata: Metadata, id: string): Row | undefined {
  const row = rowsFor(store, metadata).get(id);
  return row && effectiveRow(store, metadata, row);
}
function members(store: InMemoryDataStore, binding: Binding, owner: Row): Row[] {
  return [
    ...matchingRuntimeRecords(
      store,
      binding.source.key,
      binding.source.fieldDefinition,
      rowsFor(store, binding.source).values(),
      (row) => relationshipCandidateMatches(binding, 'inverse', owner, row),
      binding.relationship.fields,
    ),
  ];
}
function targetFor(store: InMemoryDataStore, binding: Binding, link: Row): Row {
  const metadata = binding.target!;
  const relationship = binding.targetRelationship!;
  const values = relationship.fields.map((field) => link[field]);
  const targets = [
    ...matchingRuntimeRecords(
      store,
      metadata.key,
      metadata.fieldDefinition,
      referenceTargetCandidates(rowsFor(store, metadata), relationship, values),
      (row) => relationshipCandidateMatches({ relationship }, 'forward', link, row),
      relationship.references.fields,
    ),
  ];
  if (targets.length !== 1) return invalid('Related collection target is missing or ambiguous.');
  return targets[0]!;
}
function mappedEndpoint(
  relationship: ManatOSRelationshipMetadata,
  target: Row,
): Record<string, unknown> {
  const values = relationship.references.fields.map((field) => target[field]);
  if (
    !values.length ||
    values.some((value) => value == null || value === '') ||
    values.length !== relationship.fields.length
  )
    invalid('Related collection endpoint is incomplete.');
  return Object.fromEntries(relationship.fields.map((field, index) => [field, values[index]]));
}
function publicRevisionRow(metadata: Metadata, record: Row): Row {
  return Object.fromEntries(
    Object.values(metadata.fieldDefinition)
      .filter((field) => !field.sensitive)
      .map((field) => [field.key, record[field.key]]),
  );
}

/** Revisions include every writable association and its target, independent of
 * the requested UI view or paging. Never hash sensitive fields. */
export function relatedCollectionRevisionState(
  store: InMemoryDataStore,
  ownerKey: string,
  owner: Row,
): unknown {
  const result: Record<string, unknown> = {};
  const bindings = writableCollections(ownerKey);
  if (!bindings.size) return undefined;
  const ownerMetadata = metadataFor(ownerKey) ?? invalid();
  const projectedOwner = rowById(store, ownerMetadata, String(owner.id));
  if (!projectedOwner) invalid('Related collection owner is missing.');
  for (const [key, binding] of bindings) {
    const rows = members(store, binding, projectedOwner).sort((a, b) =>
      String(a.id).localeCompare(String(b.id)),
    );
    if (rows.length)
      result[key] = rows.map((row) =>
        binding.target
          ? [
              publicRevisionRow(binding.source, row),
              publicRevisionRow(binding.target, targetFor(store, binding, row)),
            ]
          : publicRevisionRow(binding.source, row),
      );
  }
  return Object.keys(result).length ? result : undefined;
}

function checkedInput(metadata: Metadata, input: Row, changed: Row): Record<string, unknown> {
  assertRecordSavingFields(metadata.fieldDefinition, input);
  for (const key of Object.keys(input))
    assertOrdinarySavingValue(metadata.fieldDefinition[key]!, input[key]);
  // Existing input Fields already hold canonical stored values. Only genuinely
  // changed Fields require normalization when deriving a replacement identity.
  const values = { ...input, ...normalizeSavingValues(metadata.fieldDefinition, { ...changed }) };
  for (const [key, value] of Object.entries(values))
    if (!Object.is(value, input[key]))
      assertOrdinarySavingValue(metadata.fieldDefinition[key]!, value);
  return values;
}
function identifier(row: Row): string | null {
  if (!Object.hasOwn(row, 'id')) return null;
  if (typeof row.id !== 'string' || !uuid.test(row.id)) return invalid();
  return row.id;
}

/** Canonical desired-membership persistence; no caller-selected operations or
 * object names, no implicit deletion of shared junction targets. The caller
 * owns the single independent Save transaction and parent authorization. */
export async function saveRelatedCollections(
  store: InMemoryDataStore,
  ownerKey: string,
  owner: Row,
  collections: Collections,
  actor: AuditActor,
  access: RecordSavingCollectionAccess,
  payload: RecordSavingPayload,
  inverseWriter?: InverseReferenceWriter,
  authorizeOperation?: RecordSavingOperationAuthority,
): Promise<void> {
  const bindings = writableCollections(ownerKey);
  const confirmations: Array<() => Promise<void>> = [];
  const deletions: Array<SavingDeleteRecord & { authorizeRemoval: () => Promise<void> }> = [];
  const createdRecords = new Map<string, number>();
  const serviceFor = (metadata: Metadata) =>
    access.services.get(metadata.key) ?? invalid('Related collection service unavailable.');
  for (const [key, intent] of Object.entries(collections)) {
    const binding = bindings.get(key) ?? invalid('Related collection is not writable.');
    const { source, relationship, policy } = binding;
    const service = serviceFor(source);
    const existing = members(store, binding, owner);
    const delegated = isOwnerCollectionWriteBinding(binding);
    const authorize = async (
      action: SysBOAuthorizationAction,
      metadata: Metadata,
      record?: Row,
      changes?: Row,
    ) => {
      if (delegated && action !== 'read') access.authorizeOwnerMutation(metadata);
      else
        await access.authorize(
          action,
          metadata.key,
          record as unknown as SysBOEntity | undefined,
          changes,
        );
    };
    for (const row of existing) await authorize('read', source, row);
    const persist = async (
      metadata: Metadata,
      current: SysBOEntity | null,
      values: Row,
      managedValues: Row,
      operations?: RecordSavingOperations,
      normalizedInput?: Row,
    ) => {
      const write = await serviceFor(metadata).persistRelatedRecord(
        current,
        values,
        managedValues,
        actor,
        {
          authorizeRead: (record) => authorize('read', metadata, record as unknown as Row),
          ...(inverseWriter ? { inverseWriter } : {}),
          authorizeReference: (targetKey, record) => access.authorize('read', targetKey, record),
          ...(access.persist
            ? {
                persist: (before, baseValues) =>
                  access.persist!(metadata.key, before, baseValues, actor),
              }
            : {}),
          ...(authorizeOperation ? { authorizeOperation } : {}),
        },
        operations,
        normalizedInput,
      );
      if (!current)
        createdRecords.set(
          savingDeleteKey({ objectKey: metadata.key, id: write.saved.id }),
          createdRecords.size,
        );
      confirmations.push(async () => {
        await write.confirm();
      });
      return write.saved;
    };
    const endpoint = mappedEndpoint(relationship, owner);
    const desired = new Set<string>();
    const remove = (row: Row) => {
      const id = String(row.id);
      deletions.push({
        objectKey: source.key,
        id,
        authorizeRemoval: async () => {
          const current = rowById(store, source, id);
          if (!current || !relationshipCandidateMatches(binding, 'inverse', owner, current))
            invalid('Related deletion membership changed.');
          await authorize('read', source, current);
          await authorize('delete', source, current);
        },
      });
    };
    if (policy.kind === 'children') {
      const ownIds = new Set(existing.map((row) => row.id));
      for (const row of intent.rows) {
        const id = identifier(row);
        const raw = { ...row };
        const operations = raw[RECORD_SAVING_CHILD_OPERATIONS];
        delete raw.id;
        delete raw[RECORD_SAVING_CHILD_OPERATIONS];
        if (Object.keys(raw).some((field) => relationship.fields.includes(field))) invalid();
        const before = id ? (rowById(store, source, id) ?? null) : null;
        if (id && !before) throw new NotFoundError('Related record', id);
        if (
          before &&
          !ownIds.has(before.id) &&
          !(
            policy.allowAttach &&
            relationship.fields.every((field) => before[field] == null || before[field] === '')
          )
        )
          invalid('Related record belongs to another owner.');
        if (id && desired.has(id)) invalid('Duplicate related record.');
        if (before) await authorize('read', source, before);
        const current = before ? await service.get(String(before.id)) : null;
        if (before && !current) throw new NotFoundError('Related record', String(before.id));
        await authorize(
          before ? 'update' : 'create',
          source,
          current ? (current as unknown as Row) : undefined,
          { ...raw, ...endpoint },
        );
        const saved = await persist(
          source,
          current,
          raw,
          endpoint,
          operations as RecordSavingOperations | undefined,
        );
        const savedRow = saved as unknown as Row;
        if (!relationshipCandidateMatches(binding, 'inverse', owner, savedRow))
          invalid('Related record was not associated.');
        desired.add(saved.id);
      }
      for (const row of existing) {
        if (desired.has(String(row.id))) continue;
        if (policy.remove === 'delete') {
          remove(row);
        } else {
          const changes = Object.fromEntries(relationship.fields.map((field) => [field, null]));
          const current = await service.get(String(row.id));
          if (!current) throw new NotFoundError('Related record', String(row.id));
          const policy = activePlatformEntryFields(store, source.key);
          const proposed = { ...current, ...changes };
          if (
            relationship.fields.some((key) => {
              const field = source.fieldDefinition[key];
              return (
                !field ||
                field.nullable === false ||
                entryPolicyRequired(field, policy?.(key, 'edit', proposed))
              );
            })
          )
            invalid('Related record cannot be unlinked.');
          await authorize('update', source, current as unknown as Row, changes);
          await persist(source, current, {}, changes);
        }
      }
    } else {
      const target = binding.target!;
      const targetRelationship = binding.targetRelationship!;
      const links = new Map<string, Row>();
      for (const link of existing) {
        const related = targetFor(store, binding, link);
        await authorize('read', target, related);
        if (links.has(String(related.id))) invalid('Duplicate junction association.');
        links.set(String(related.id), link);
      }
      for (const row of intent.rows) {
        const id = identifier(row);
        const raw = { ...row };
        delete raw.id;
        let related: Row | undefined = id ? rowById(store, target, id) : undefined;
        if (id && !related) throw new NotFoundError('Related record', id);
        if (related) await authorize('read', target, related);
        const identity: Extract<
          ManatOSCollectionWritePolicy,
          { kind: 'junction' }
        >['resolveOrCreate'] = policy.resolveOrCreate;
        if (Object.keys(raw).length || !related) {
          if (!identity || Object.keys(raw).some((field) => !identity.inputFields.includes(field)))
            invalid();
          const input = {
            ...(related
              ? Object.fromEntries(
                  identity!.inputFields
                    .filter((field) => related![field] !== undefined)
                    .map((field) => [field, related![field]]),
                )
              : {}),
            ...raw,
          };
          const changed = Object.fromEntries(
            Object.entries(raw).filter(
              ([field, value]) => !related || !Object.is(value, related[field]),
            ),
          );
          const values = checkedInput(target, input, changed);
          for (const field of identity!.inputFields)
            if (target.fieldDefinition[field]?.required && !Object.hasOwn(values, field))
              assertOrdinarySavingValue(target.fieldDefinition[field]!, values[field]);
          const naturalKey = relatedRecordIdentity(identity!, values);
          if (
            typeof naturalKey !== 'string' ||
            !naturalKey ||
            !target.fieldDefinition[identity!.keyField]?.unique ||
            !target.fieldDefinition[identity!.keyField]?.readOnly
          )
            invalid('Invalid canonical related identity.');
          const matchField = identity!.matchField ?? identity!.keyField;
          if (!target.fieldDefinition[matchField]?.unique)
            invalid('Invalid related identity lookup.');
          related = findRelatedRecordByIdentity(
            identity!,
            effectiveRows(store, target),
            naturalKey,
          );
          if (related) await authorize('read', target, related);
          else {
            await authorize('create', target);
            related = (await persist(
              target,
              null,
              input,
              { [identity!.keyField]: naturalKey },
              undefined,
              values,
            )) as unknown as Row;
            // The managed key is confirmed against its own normalized value by
            // the common record writer. The identity still has to resolve from
            // the actual stored input Fields, including any generated defaults.
            if (
              relatedRecordIdentity(identity!, related) !== naturalKey ||
              (matchField !== identity!.keyField && related[matchField] !== naturalKey)
            )
              invalid('Canonical related identity was not persisted.');
          }
        }
        const targetId = String(related!.id);
        if (desired.has(targetId)) invalid('Duplicate junction association.');
        desired.add(targetId);
        if (links.has(targetId)) continue;
        const targetEndpoint = mappedEndpoint(targetRelationship, related!);
        const linkKey = source.fieldDefinition[policy.linkKeyField];
        if (!linkKey?.unique || !linkKey.readOnly) invalid('Invalid canonical junction identity.');
        await authorize('create', source);
        const linkValues = {
          ...endpoint,
          ...targetEndpoint,
          [policy.linkKeyField]: [
            ...Object.values(endpoint),
            ...Object.values(targetEndpoint),
          ].join(':'),
        };
        await persist(source, null, {}, linkValues);
      }
      for (const [targetId, link] of links) {
        if (desired.has(targetId)) continue;
        remove(link);
      }
    }
    confirmations.push(async () => {
      const ownerMetadata = metadataFor(ownerKey) ?? invalid();
      const finalOwner = rowById(store, ownerMetadata, String(owner.id));
      if (!finalOwner) invalid('Related collection owner is missing.');
      const actual = members(store, binding, finalOwner).map((row) =>
        String(binding.target ? targetFor(store, binding, row).id : row.id),
      );
      if (actual.length !== desired.size || actual.some((id) => !desired.has(id)))
        invalid('Related collection was not persisted.');
    });
  }
  for (const deletion of deletions) await deletion.authorizeRemoval();
  await executeSavingDeletes(
    store,
    ownerKey,
    owner,
    deletions,
    actor,
    access,
    payload,
    createdRecords,
  );
  // Another collection may have touched an earlier child or its inverse owner.
  // Confirm every intended Field and membership against the final aggregate.
  for (const confirm of confirmations) await confirm();
}

/** Apply only metadata-derived consequences after independent authorization.
 * The root collection policy authorizes its own explicit removals, never an
 * additional dependent record. The enclosing Save owns rollback and receipts. */
async function executeSavingDeletes(
  store: InMemoryDataStore,
  ownerKey: string,
  owner: Row,
  roots: readonly SavingDeleteRecord[],
  actor: AuditActor,
  access: RecordSavingCollectionAccess,
  payload: RecordSavingPayload,
  createdRecords: ReadonlyMap<string, number>,
): Promise<void> {
  if (!roots.length) {
    if (payload.deletionConfirmation) invalid('Deletion confirmation no longer applies.');
    return;
  }
  const rootKeys = new Set(roots.map(savingDeleteKey));
  const integrity = new RelationshipIntegrityService(store);
  const plan = integrity.planSavingDeletes(roots.map(({ objectKey, id }) => ({ objectKey, id })));
  const deletedKeys = new Set(plan.records.map(savingDeleteKey));
  if (deletedKeys.has(savingDeleteKey({ objectKey: ownerKey, id: String(owner.id) })))
    invalid('Related deletion would delete the owning record.');
  if ([...deletedKeys].some((key) => createdRecords.has(key)))
    invalid('Related deletion conflicts with a newly created record.');
  const serviceFor = (key: string) =>
    access.services.get(key) ?? invalid('Related deletion service unavailable.');
  const read = async (target: SavingDeleteRecord) => {
    const record = await serviceFor(target.objectKey).get(target.id);
    if (!record) throw new NotFoundError('Related record', target.id);
    await access.authorize('read', target.objectKey, record);
    return record;
  };
  const calculations = new Set<string>();
  for (const target of plan.records) {
    const service = serviceFor(target.objectKey);
    if (!rootKeys.has(savingDeleteKey(target))) {
      const record = await read(target);
      await access.authorize('delete', target.objectKey, record);
    }
    service.assertSavingDeletionAvailable(target.id);
    calculations.add(target.objectKey);
  }
  const updates = new Map<
    string,
    { target: SavingDeleteRecord; changes: Record<string, unknown> }
  >();
  const required: RecordSavingDeletionConfirmation['impacts'][number][] = [];
  // Authorize and validate all surviving set-null consequences before mutation.
  for (const effect of plan.effects) {
    if (effect.action === 'restrict') continue;
    const removed = deletedKeys.has(savingDeleteKey(effect.source));
    if (effect.confirmation === 'confirm') {
      // Do not expose counts of otherwise unreadable dependent records.
      await read(effect.source);
      const impact = {
        objectKey: effect.source.objectKey,
        relationship: effect.relationship.key,
        action: effect.action,
        count: 1,
      } as const;
      const index = required.findIndex(
        (entry) =>
          entry.objectKey === impact.objectKey &&
          entry.relationship === impact.relationship &&
          entry.action === impact.action,
      );
      if (index < 0) required.push(impact);
      else required[index] = { ...required[index]!, count: required[index]!.count + 1 };
    }
    if (effect.action !== 'set-null' || removed) continue;
    const key = savingDeleteKey(effect.source);
    let update = updates.get(key);
    if (!update) {
      update = { target: effect.source, changes: {} };
      updates.set(key, update);
    }
    const metadata =
      metadataFor(effect.source.objectKey) ?? invalid('Related deletion metadata unavailable.');
    for (const fieldKey of effect.relationship.relationship.fields) {
      const field = metadata.fieldDefinition[fieldKey];
      if (
        !field ||
        field.persistent === false ||
        field.generated ||
        field.sensitive ||
        field.applicationManaged
      )
        invalid('Invalid relationship deletion Field.');
      // Persisted calculations are recalculated, never forcibly overwritten.
      if (field.calculation?.persisted) {
        calculations.add(metadata.key);
        continue;
      }
      if (field.required || field.nullable === false)
        invalid('Related Reference cannot be cleared.');
      update.changes[fieldKey] = null;
    }
  }
  for (const { target, changes } of updates.values()) {
    const record = await read(target);
    await access.authorize('update', target.objectKey, record, changes);
  }
  if (required.length) {
    // A confirmation is tied to the exact intended aggregate and concrete
    // effects. It is not authorization, and no record values are disclosed.
    // A rolled-back attempt may allocate new GUIDs on retry. Their creation
    // position within the same immutable intent is the stable identity here.
    const confirmationIdentity = (record: SavingDeleteRecord) => {
      if (payload.recordId === null && record.objectKey === ownerKey && record.id === owner.id)
        return `${ownerKey}:new:owner`;
      const key = savingDeleteKey(record);
      const position = createdRecords.get(key);
      return position === undefined ? key : `${record.objectKey}:new:${position}`;
    };
    const consequences = plan.effects
      .map((effect) => [
        confirmationIdentity(effect.target),
        confirmationIdentity(effect.source),
        effect.relationship.key,
        effect.action,
        effect.confirmation,
        effect.relationship.relationship.fields,
      ])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const token = recordSavingRevision(ownerKey, apiContextRuntime.currentPlatformId(), {
      actor: actor.userId,
      id: payload.recordId,
      submissionId: payload.submissionId,
      revision: payload.revision,
      record: payload.record,
      relatedCollections: payload.relatedCollections,
      consequences,
      deletions: [...deletedKeys].sort(),
    });
    if (payload.deletionConfirmation !== token)
      throw new RecordSavingDeletionConfirmationRequired({ token, impacts: required });
  } else if (payload.deletionConfirmation) invalid('Deletion confirmation no longer applies.');
  // Snapshot deleted endpoints before any updates can alter their values.
  const endpoints = plan.records.map((target) => ({
    target,
    row: structuredClone(
      projectRuntimeStorageRecord(
        store,
        target.objectKey,
        store.collectionForObjectKey(target.objectKey)?.get(target.id) ??
          invalid('Related deletion record unavailable.'),
      ),
    ),
  }));
  const confirmedUpdates: Array<() => Promise<unknown>> = [];
  for (const { target, changes } of updates.values()) {
    if (!Object.keys(changes).length) continue;
    const service = serviceFor(target.objectKey);
    const current = await read(target);
    await access.authorize('update', target.objectKey, current, changes);
    const write = await service.persistRelatedRecord(current, {}, changes, actor, {
      authorizeRead: (record) => access.authorize('read', target.objectKey, record),
      authorizeReference: (key, record) => access.authorize('read', key, record),
      ...(access.persist
        ? { persist: (before, values) => access.persist!(target.objectKey, before, values, actor) }
        : {}),
    });
    confirmedUpdates.push(write.confirm);
  }
  // The closure has already passed restrict, confirmation and authorization
  // checks. Every deletion goes through the audited repository boundary once.
  for (const target of plan.records)
    await serviceFor(target.objectKey).deleteSavingRecord(target.id, actor);
  for (const key of calculations) await serviceFor(key).refreshSavingCalculations();
  for (const confirm of confirmedUpdates) await confirm();
  // Verify surviving affected relationships, including calculated endpoints.
  for (const { target, row } of endpoints) integrity.assertSavingDeletionComplete(target, row);
}
