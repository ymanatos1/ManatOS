import {
  evaluateExpressionScoped as evaluateExpression,
  recordEvalEnvironment,
  NotFoundError,
  ValidationAppError,
  enumItemsForField,
  entryPolicyReferenceMatches,
  relationshipForField,
  relationshipCandidateMatches,
  type EntryReferenceRestriction,
  type SysBOFieldMetadata,
  type SysBOMetadata,
  type SysBOEntity,
  type ManatOSRelationshipMetadata,
} from '@manatos/shared/modern';
import type {
  AuthorizationService,
  AuthorizationSubject,
} from '../../auth/authorization-service.js';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import {
  inverseBinding,
  matchingRuntimeRecords,
  projectRuntimeRecord,
} from './runtime-record-projection.js';
import { activePlatformEntryFields } from '../../auth/platform-policy.js';

/** Source applicability belongs to the relationship-owning row, not the selected target. */
export function referenceSourceApplies(
  relationship: Pick<ManatOSRelationshipMetadata, 'sourceFilterExpression'>,
  owner: Readonly<Record<string, unknown>>,
  sourcePath: string,
): boolean {
  if (!relationship.sourceFilterExpression) return true;
  try {
    return (
      evaluateExpression(
        relationship.sourceFilterExpression,
        owner,
        owner,
        {
          source: 'reference-selection',
          sourcePath,
          purpose: 'validate relationship source',
        },
        { environment: recordEvalEnvironment },
      ) === true
    );
  } catch {
    return false;
  }
}

/** Null means an unchanged relationship does not require checking. Otherwise
 * return the effective source applicability once for the caller's own policy. */
export function referenceWriteApplicability(
  relationship: ManatOSRelationshipMetadata,
  record: Readonly<Record<string, unknown>>,
  previous: Readonly<Record<string, unknown>> | null | undefined,
  changed: boolean,
  sourcePath: string,
): boolean | null {
  if (!changed && (!previous || !relationship.sourceFilterExpression)) return null;
  const applies = referenceSourceApplies(relationship, record, sourcePath);
  return changed || referenceSourceApplies(relationship, previous!, sourcePath) !== applies
    ? applies
    : null;
}

/** ID endpoints use the existing storage index; other endpoint shapes require a scan. */
export function referenceTargetCandidates(
  rows: ReadonlyMap<string, Record<string, unknown>>,
  relationship: ManatOSRelationshipMetadata,
  values: readonly unknown[],
): Iterable<Record<string, unknown>> {
  if (relationship.references.fields.length !== 1 || relationship.references.fields[0] !== 'id')
    return rows.values();
  const candidate = rows.get(String(values[0]));
  return candidate ? [candidate] : [];
}

/** Field-based target lookup shared by CRUD, Workspace Commit and related collections.
 * Related collections supply their operation-scoped read predicate; the reader
 * must return only a target admitted by that predicate. */
export type ReferenceTargetReader = (
  entityKey: string,
  fields: Readonly<Record<string, unknown>>,
  subject: AuthorizationSubject,
  canRead?: (record: SysBOEntity) => boolean,
) => Promise<Readonly<Record<string, unknown>> | null>;

/** Check only changed/applicability-affected relationships against the effective source row. */
export async function assertReadableReferenceTargets(
  metadata: Pick<SysBOMetadata<SysBOEntity>, 'key' | 'relationships'>,
  subject: AuthorizationSubject,
  authorization: AuthorizationService,
  changes: Readonly<Record<string, unknown>>,
  record: Readonly<Record<string, unknown>>,
  previous: Readonly<Record<string, unknown>> | undefined,
  readTarget: ReferenceTargetReader,
  pendingTarget?: (key: string, record: SysBOEntity) => boolean,
): Promise<void> {
  for (const [name, relationship] of Object.entries(metadata.relationships ?? {})) {
    const changedReference = relationship.fields.some((field) => Object.hasOwn(changes, field));
    const applies = referenceWriteApplicability(
      relationship,
      record,
      previous,
      changedReference,
      `${metadata.key}.${name}`,
    );
    if (applies !== true) continue;

    const values = relationship.fields.map((field) => record[field]);
    // Incomplete keys fail persisted validation; aggregate drafts resolve in-transaction.
    if (
      values.some(
        (value) =>
          value === null ||
          value === undefined ||
          value === '' ||
          (typeof value === 'string' && value.startsWith('draft:')),
      )
    )
      continue;

    const targetKey = relationship.references.objectKey;
    const targetFields = Object.fromEntries(
      relationship.references.fields.map((field, index) => [field, values[index]]),
    );
    const committedRead = pendingTarget
      ? authorization.readPredicate(subject, targetKey)
      : undefined;
    const target = await readTarget(
      targetKey,
      targetFields,
      subject,
      committedRead ? (row) => committedRead(row) || pendingTarget!(targetKey, row) : undefined,
    );
    if (!target) throw new NotFoundError('Reference', targetKey);
    const row = target as unknown as SysBOEntity;
    if (!pendingTarget?.(targetKey, row))
      await authorization.assertCan('read', subject, targetKey, row);
  }
}

/** The canonical candidate policy, independent of selector or Save presentation. */
export function referenceCandidateApplies(
  relationship: ManatOSRelationshipMetadata,
  sourceMetadata: SysBOMetadata<SysBOEntity>,
  source: Readonly<Record<string, unknown>>,
  targetMetadata: SysBOMetadata<SysBOEntity>,
  target: Readonly<Record<string, unknown>>,
): boolean {
  const selection = relationship.selection;
  if (!selection) return true;
  const enumItem = (field: SysBOFieldMetadata | undefined, value: unknown) => {
    if (!field) return undefined;
    if (!field.enum) return enumItemsForField(field).find((item) => item.value === value);
    const level = apiContextRuntime.currentLevel();
    const member =
      level &&
      apiContextRuntime
        .getContext()
        .getNode('$enums', level)
        ?.getChild(field.enum)
        ?.getChild('values')
        ?.getChild(String(value));
    return member
      ? Object.fromEntries(
          member.getChildren().map((child) => [String(child.getName()), child.getValue()]),
        )
      : undefined;
  };
  try {
    if (
      selection.filterExpression &&
      evaluateExpression(
        selection.filterExpression,
        target,
        target,
        { source: 'reference-selection', purpose: 'validate reference candidate' },
        { environment: recordEvalEnvironment },
      ) !== true
    )
      return false;
    const trait = selection.filterEnumItemTrait;
    if (
      trait &&
      enumItem(targetMetadata.fieldDefinition[trait.field], target[trait.field])?.[trait.trait] !==
        true
    )
      return false;
    const types = selection.targetTypesFromSourceEnum;
    if (types) {
      const allowed = enumItem(
        sourceMetadata.fieldDefinition[types.sourceField],
        source[types.sourceField],
      )?.[types.trait];
      if (
        allowed !== undefined &&
        (!Array.isArray(allowed) || !allowed.includes(target[types.targetField]))
      )
        return false;
    }
    if (
      selection.excludeCurrent &&
      sourceMetadata.key === targetMetadata.key &&
      source.id != null &&
      String(source.id).toLowerCase() === String(target.id).toLowerCase()
    )
      return false;
    return true;
  } catch {
    return false;
  }
}

/** Affected relationships are evaluated with the same effective record in both
 * pre-write authorization and final-state integrity validation. */
function* savingReferenceChanges(
  metadata: SysBOMetadata<SysBOEntity>,
  record: Readonly<Record<string, unknown>>,
  previous: Readonly<Record<string, unknown>> | null,
  changes: Readonly<Record<string, unknown>>,
  restricted?: ReadonlyMap<string, EntryReferenceRestriction>,
) {
  for (const [name, relationship] of Object.entries(metadata.relationships ?? {})) {
    const changed =
      !previous ||
      relationship.fields.some(
        (key) =>
          restricted?.has(key) ||
          Object.hasOwn(changes, key) ||
          !Object.is(record[key], previous[key]),
      );
    const typeField = relationship.selection?.targetTypesFromSourceEnum?.sourceField;
    const applies = referenceWriteApplicability(
      relationship,
      record,
      previous,
      changed || Boolean(typeField && !Object.is(record[typeField], previous?.[typeField])),
      `${metadata.key}.${name}`,
    );
    if (applies === null) continue;
    const values = relationship.fields.map((field) => record[field]);
    const empty = values.map((value) => value == null || value === '');
    if (!empty.every(Boolean)) yield { relationship, applies, values, empty };
  }
}

function savingReferenceTargets(
  store: InMemoryDataStore,
  relationship: ManatOSRelationshipMetadata,
  record: Readonly<Record<string, unknown>>,
  values: readonly unknown[],
) {
  const targetKey = relationship.references.objectKey;
  const targetMetadata = apiContextRuntime.entityMetadata(
    targetKey,
  ) as unknown as SysBOMetadata<SysBOEntity> | null;
  const candidates = store.collectionForObjectKey(targetKey);
  if (!targetMetadata || !candidates) return null;
  const matches = [
    ...matchingRuntimeRecords(
      store,
      targetKey,
      targetMetadata.fieldDefinition,
      referenceTargetCandidates(candidates, relationship, values),
      (row) => relationshipCandidateMatches({ relationship }, 'forward', record, row),
      relationship.references.fields,
    ),
  ];
  return { targetKey, targetMetadata, matches };
}

type SavingReferenceAuthority = (
  key: string,
  record: SysBOEntity,
  relationship: ManatOSRelationshipMetadata,
  source: Readonly<Record<string, unknown>>,
) => Promise<void>;

/** A write must not acquire permission to read an existing Reference target by
 * changing the caller's own organization. Authorize known complete endpoints
 * before mutation; final confirmation handles calculated or later endpoints. */
export async function authorizeSavingReferenceTargets(
  store: InMemoryDataStore,
  metadata: SysBOMetadata<SysBOEntity>,
  record: Readonly<Record<string, unknown>>,
  previous: Readonly<Record<string, unknown>> | null,
  changes: Readonly<Record<string, unknown>>,
  authorizeTarget: SavingReferenceAuthority,
): Promise<void> {
  for (const { relationship, values, empty } of savingReferenceChanges(
    metadata,
    record,
    previous,
    changes,
  )) {
    if (empty.some(Boolean)) continue;
    const targets = savingReferenceTargets(store, relationship, record, values);
    if (!targets) continue;
    for (const target of targets.matches)
      await authorizeTarget(
        targets.targetKey,
        target as unknown as SysBOEntity,
        relationship,
        record,
      );
  }
}

/** Exclude the current physical row before projection, including semantic endpoints. */
function* otherReferenceRows(
  rows: Iterable<Record<string, unknown>>,
  id: unknown,
): IterableIterator<Record<string, unknown>> {
  for (const row of rows) if (row.id !== id) yield row;
}

/** Validate the final effective record inside the independent Save transaction.
 * In particular, a valid ID is not sufficient when its metadata excludes the candidate.
 * Validate changed endpoints and affected source-dependent policy, without
 * rejudging untouched legacy links for unrelated record edits, except where an
 * applicable contextual policy explicitly constrains the retained endpoint. */
export async function assertSavingReferencePolicies(
  store: InMemoryDataStore,
  metadata: SysBOMetadata<SysBOEntity>,
  record: Readonly<Record<string, unknown>>,
  previous: Readonly<Record<string, unknown>> | null,
  changes: Readonly<Record<string, unknown>>,
  authorizeTarget?: SavingReferenceAuthority,
): Promise<void> {
  const policy = activePlatformEntryFields(store, metadata.key);
  // Contextual eligibility applies to the final operation-local source, including
  // retained links whose eligibility can change when another Field is edited.
  const restricted = new Map<string, EntryReferenceRestriction>();
  if (policy) {
    for (const field of Object.values(metadata.fieldDefinition)) {
      const rule = policy(field.key, previous ? 'edit' : 'create', record)?.reference;
      if (!rule || record[field.key] == null || record[field.key] === '') continue;
      if (field.inverseRelationship) {
        const binding = inverseBinding(store, metadata.key, field);
        const raw = binding.rows.get(String(record[field.key]));
        if (
          !raw ||
          !entryPolicyReferenceMatches(
            rule,
            projectRuntimeRecord(store, binding.source.key, binding.source.fieldDefinition, raw),
          )
        )
          throw new ValidationAppError('Record Saving Reference is not eligible.');
      } else {
        if (!relationshipForField(metadata, field.key))
          throw new ValidationAppError('Record Saving Reference target is unavailable.');
        restricted.set(field.key, rule);
      }
    }
  }
  for (const { relationship, applies, values, empty } of savingReferenceChanges(
    metadata,
    record,
    previous,
    changes,
    restricted,
  )) {
    const invalid = () => {
      throw new ValidationAppError('Record Saving Reference is not eligible.');
    };
    if (empty.some(Boolean)) invalid();
    const targets = savingReferenceTargets(store, relationship, record, values);
    if (!targets) throw new ValidationAppError('Record Saving Reference target is unavailable.');
    const { targetKey, targetMetadata, matches } = targets;
    if (!matches.length) throw new NotFoundError('Reference', targetKey);
    if (matches.length !== 1) invalid();
    const target = matches[0]!;
    if (authorizeTarget)
      await authorizeTarget(targetKey, target as unknown as SysBOEntity, relationship, record);
    if (
      !applies ||
      !referenceCandidateApplies(relationship, metadata, record, targetMetadata, target) ||
      relationship.fields.some((key) => !entryPolicyReferenceMatches(restricted.get(key), target))
    )
      invalid();
    if (relationship.cardinality === 'one-to-one') {
      const sourceRows = store.collectionForObjectKey(metadata.key);
      if (
        !sourceRows ||
        !matchingRuntimeRecords(
          store,
          metadata.key,
          metadata.fieldDefinition,
          otherReferenceRows(sourceRows.values(), record.id),
          (candidate) =>
            relationshipCandidateMatches({ relationship }, 'inverse', target, candidate),
          relationship.fields,
        ).next().done
      )
        invalid();
    }
    const unique = relationship.selection?.uniqueThrough;
    if (unique) {
      const rows = store.collectionForObjectKey(unique.objectKey);
      const uniqueMetadata = apiContextRuntime.entityMetadata(
        unique.objectKey,
      ) as unknown as SysBOMetadata<SysBOEntity> | null;
      if (
        !rows ||
        !uniqueMetadata ||
        !matchingRuntimeRecords(
          store,
          unique.objectKey,
          uniqueMetadata.fieldDefinition,
          unique.objectKey === metadata.key
            ? otherReferenceRows(rows.values(), record.id)
            : rows.values(),
          (candidate) => Object.is(candidate[unique.field], target.id),
          [unique.field],
        ).next().done
      )
        invalid();
    }
  }
}
