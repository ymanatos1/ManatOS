import {
  evaluateExpressionScoped as evaluateExpression,
  recordEvalEnvironment,
  allManatOSObjectMetadata,
  allManatOSRelationshipDefinitions,
  allManatOSValueObjectMetadata,
  allManatOSEntityDeclarations,
  type ManatOSObjectMetadata,
  projectCalculatedRecord,
  declaredRelatedCollections,
  resolveRelatedCollectionRelationshipKey,
  resolveRelatedCollectionWriteBinding,
  isOwnerCollectionWriteBinding,
  type SysBOMetadata,
  type SysBOEntity,
  type OwnedRecordBinding,
  type OwnedRecordProjection,
  type RecordRelatedCollectionProjection,
  ownedRecordForeignKeys,
  inverseRelationshipCardinality,
  isRecordSavingField,
  isPermissionExplanations,
  isPermissionReportRows,
  isOwnerCollectionPermissions,
  type ResolvedRelationshipDefinition,
  type SysBOUIMetadata,
  type SysBOUIRelatedCollectionMetadata,
  type SysBOUIRelatedNestedRowsMetadata,
  ValidationAppError,
} from '@manatos/shared/modern';
import type {
  AuthorizationService,
  AuthorizationSubject,
} from '../../auth/authorization-service.js';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import type { ReferenceRecordReader } from './reference-resolution.js';
import type { ReferenceTargetReader } from './reference-policy.js';
import { storedSavingPictures } from './record-saving-pictures.js';
import { ownedRecordCollectionBindings } from './owned-record-ownership.js';

export interface AuthorizedRelatedRow {
  /** Raw authorized source or target record, never transmitted without projection. */
  readonly record: Readonly<Record<string, unknown>>;
  /** For a bridge, the relationship identity differs from the presentation identity. */
  readonly relationshipId?: string;
}
export interface RelatedCollectionQuery {
  readonly binding: ResolvedRelationshipDefinition;
  readonly owner: Readonly<Record<string, unknown>>;
  readonly subject: AuthorizationSubject;
  readonly sortField: string;
  readonly sortType: string;
  readonly direction: 'asc' | 'desc';
  /** Authorize and resolve the presentation target before inclusion. */
  readonly present: (
    row: Readonly<Record<string, unknown>>,
  ) => Promise<AuthorizedRelatedRow | null>;
}
export interface RelatedCollectionPage {
  readonly rows: readonly AuthorizedRelatedRow[];
  readonly total: number;
  /** True only when the adapter examined all matching physical members and
   * presented every one; never sent to clients. */
  readonly allMembersVisible?: boolean;
}
/** The adapter supplies the complete authorized collection; UI paging is local. */
export type RelatedCollectionReader = (
  query: RelatedCollectionQuery,
) => Promise<RelatedCollectionPage>;

export type RelatedCollectionResult = RecordRelatedCollectionProjection;

/** Operational safety bound, not a pagination cutoff: fail explicitly before
 * returning a partial dataset. Supports deployments with larger collections via configuration. */
const MAX_RELATED_RECORDS = (() => {
  const configured = Number(process.env['MANATOS_MAX_RELATED_RECORDS'] ?? '20000');
  return Number.isSafeInteger(configured) && configured > 0 ? configured : 20000;
})();
export class RelatedCollectionTooLargeError extends Error {}

/** Bound the combined Rich GET related payload, not just individual collections. */
const MAX_RELATED_RESPONSE_BYTES = (() => {
  const configured = Number(
    process.env['MANATOS_MAX_RELATED_RESPONSE_BYTES'] ?? String(32 * 1024 * 1024),
  );
  return Number.isSafeInteger(configured) && configured > 0 ? configured : 32 * 1024 * 1024;
})();

/** Server-owned field policies: UI metadata can select presentation, never grant
 * data access. New related object types require an explicit review here. */
const safeRelatedFields: Readonly<Record<string, ReadonlySet<string>>> = {
  'user-platform-permissions': new Set([
    'id',
    'platformName',
    'execution',
    'inspection',
    'modification',
    'administration',
    'principalsAndLicenses',
  ]),
  'user-entity-permissions': new Set(['id', 'entityName', 'read', 'create', 'update', 'delete']),
  'external-identities': new Set([
    'id',
    'provider',
    'email',
    'displayName',
    'providerEmailVerificationStatus',
  ]),
  'sys-licenses': new Set([
    'id',
    'name',
    'principalId',
    'applicationId',
    'licensedPlatformId',
    'platformId',
    'status',
    'validUntil',
    'enabled',
    'validFrom',
    'description',
    'createdAt',
    'createdBy',
    'updatedAt',
    'updatedBy',
  ]),
  'sys-email-addresses': new Set(['id', 'address']),
  'sys-telephone-numbers': new Set(['id', 'countryCode', 'number', 'fullNumber']),
  'sys-addresses': new Set([
    'id',
    'recipientOrAttention',
    'organization',
    'addressLine1',
    'addressLine2',
    'addressLine3',
    'poBox',
    'postalCode',
    'city',
    'stateOrProvince',
    'country',
    'formattedAddress',
  ]),
};
/** Typed, registered server presentation transformations. This is not UI
 * metadata and cannot expand the field allowlist. */
const safeRelatedTransforms: Readonly<
  Record<string, (record: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>>
> = {
  'external-identities': (record) => ({
    providerEmailVerificationStatus:
      record['emailVerified'] === true
        ? '@CM.ProviderEmailVerified'
        : '@CM.ProviderEmailNotVerified',
  }),
};
const allowedTones = new Set(['success', 'warning', 'danger', 'primary', 'secondary', 'info']);
/** Sort the complete authorized result set deterministically, using relationship
 * identity for bridge rows. This never reuses List's substring query filters. */
function compareRelatedRecords(
  left: AuthorizedRelatedRow,
  right: AuthorizedRelatedRow,
  field: string,
  fieldType: string,
  direction: 'asc' | 'desc',
): number {
  const a = left.record[field];
  const b = right.record[field];
  let comparison = 0;
  if (a == null || b == null) comparison = a == null ? (b == null ? 0 : -1) : 1;
  else if (fieldType === 'number') comparison = Number(a) - Number(b);
  else if (fieldType === 'boolean') comparison = Number(a === true) - Number(b === true);
  else
    comparison = String(a).localeCompare(String(b), 'en-US', {
      numeric: true,
      sensitivity: 'base',
    });
  if (comparison) return direction === 'desc' ? -comparison : comparison;
  return String(left.relationshipId ?? left.record['id'] ?? '').localeCompare(
    String(right.relationshipId ?? right.record['id'] ?? ''),
  );
}

/** One authorized scan per collection load. Never silently truncate results. */
export async function collectAuthorizedRelatedCandidates(
  query: RelatedCollectionQuery,
  candidates:
    Iterable<Readonly<Record<string, unknown>>> | AsyncIterable<Readonly<Record<string, unknown>>>,
): Promise<RelatedCollectionPage> {
  const rows: AuthorizedRelatedRow[] = [];
  let allMembersVisible = true;
  const pending: Promise<{ row: AuthorizedRelatedRow | null; error?: unknown }>[] = [];
  const flush = async (): Promise<void> => {
    for (const result of await Promise.all(pending)) {
      if ('error' in result) throw result.error;
      const row = result.row;
      if (!row) {
        allMembersVisible = false;
        continue;
      }
      if (typeof (row.relationshipId ?? row.record['id']) !== 'string')
        throw new Error('Related row without stable identity.');
      if (rows.length >= MAX_RELATED_RECORDS)
        throw new RelatedCollectionTooLargeError(
          'Related collection exceeds the configured safety bound.',
        );
      rows.push(row);
    }
    pending.length = 0;
  };
  // Bound authorization/bridge lookups while retaining source iteration order.
  for await (const candidate of candidates) {
    pending.push(
      Promise.resolve()
        .then(() => query.present(candidate))
        .then(
          (row) => ({ row }),
          (error: unknown) => ({ row: null, error }),
        ),
    );
    if (pending.length === 32) await flush();
  }
  if (pending.length) await flush();
  rows.sort((a, b) =>
    compareRelatedRecords(a, b, query.sortField, query.sortType, query.direction),
  );
  return { rows, total: rows.length, allMembersVisible };
}

export { declaredRelatedCollections } from '@manatos/shared/modern';

/** Resolve effective relationship endpoints at request time. Startup still
 * validates the canonical declarations before a platform has been selected. */
function relationshipsBetween(
  sourceKey: string,
  targetKey: string,
): readonly ResolvedRelationshipDefinition[] {
  if (apiContextRuntime.hasSelectedRuntime()) {
    const source = apiContextRuntime.entityMetadata(sourceKey) as unknown as
      ResolvedRelationshipDefinition['source'] | null;
    const target = apiContextRuntime.entityMetadata(targetKey) as unknown as
      ResolvedRelationshipDefinition['target'] | null;
    if (source && target)
      return Object.entries(source.relationships ?? {})
        .filter(([, relationship]) => relationship.references.objectKey === targetKey)
        .map(([key, relationship]) => ({
          key,
          sourceObjectKey: sourceKey,
          targetObjectKey: targetKey,
          source,
          target,
          relationship,
          inverseCardinality: inverseRelationshipCardinality(relationship.cardinality),
        }));
    return [];
  }
  return allManatOSRelationshipDefinitions.filter(
    (definition) =>
      definition.sourceObjectKey === sourceKey && definition.targetObjectKey === targetKey,
  );
}

function bridgeRelationships(
  sourceKey: string,
  targetKey: string,
  binding: ResolvedRelationshipDefinition | null,
): readonly ResolvedRelationshipDefinition[] {
  const policy = binding?.relationship.policies?.collectionWrite;
  return relationshipsBetween(sourceKey, targetKey).filter(
    (definition) => policy?.kind !== 'junction' || definition.key === policy.targetRelationship,
  );
}

export function relatedCollectionBinding(
  ownerKey: string,
  collection: SysBOUIRelatedCollectionMetadata,
): ResolvedRelationshipDefinition | null {
  const source = collection.source;
  if (!source) return null;
  if (source.kind !== 'entity-query' && source.kind !== 'value-object-query')
    throw new Error('Unsupported related collection source.');
  const expectedKind = Object.hasOwn(allManatOSValueObjectMetadata, collection.entityKey)
    ? 'value-object-query'
    : 'entity-query';
  if (source.kind !== expectedKind)
    throw new Error('Related source kind disagrees with canonical object metadata.');
  const candidates = relationshipsBetween(collection.entityKey, ownerKey);
  const key = resolveRelatedCollectionRelationshipKey(
    ownerKey,
    collection,
    Object.fromEntries(candidates.map((candidate) => [candidate.key, candidate.relationship])),
  );
  return candidates.find((candidate) => candidate.key === key)!;
}

/** Fail early if a configured UI collection cannot be resolved by active storage adapters. */
export function validateRelatedCollectionReaders(
  ui: SysBOUIMetadata,
  readers: ReadonlyMap<string, RelatedCollectionReader>,
): void {
  for (const [key, collection] of declaredRelatedCollections(ui)) {
    const binding = relatedCollectionBinding(ui.key, collection);
    if (binding && !readers.has(collection.entityKey))
      throw new Error(`Missing related reader for ${ui.key}.${key}: ${collection.entityKey}`);
    const presentation =
      allManatOSObjectMetadata[
        (collection.relatedEntityKey ??
          collection.entityKey) as keyof typeof allManatOSObjectMetadata
      ];
    if (!presentation) throw new Error(`Invalid related presentation entity for ${ui.key}.${key}`);
    const presentationKey = collection.relatedEntityKey ?? collection.entityKey;
    if (
      !Object.hasOwn(safeRelatedFields, presentationKey) &&
      !Object.hasOwn(allManatOSEntityDeclarations, presentationKey)
    ) {
      throw new Error(`No authorized presentation policy for ${ui.key}.${key}`);
    }
    const sort = collection.source?.sort ?? 'createdAt';
    if (binding && !presentation.fieldDefinition[sort])
      throw new Error(`Unsupported related collection sort ${ui.key}.${key}: ${sort}`);
    if (collection.relatedEntityKey && collection.relatedEntityKey !== collection.entityKey) {
      const matches = bridgeRelationships(
        collection.entityKey,
        collection.relatedEntityKey,
        binding,
      );
      if (matches.length !== 1) throw new Error(`Ambiguous bridge target ${ui.key}.${key}`);
    }
  }
}

/** Explicit server-approved presentation fields, independent of UI declarations. */
function permittedFields(
  metadata: ManatOSObjectMetadata<Record<string, unknown>>,
  editableChildren: boolean,
): ReadonlySet<string> {
  const policy = safeRelatedFields[metadata.key];
  if (!policy && !Object.hasOwn(allManatOSEntityDeclarations, metadata.key))
    throw new Error(`No related value-object disclosure policy for ${metadata.key}`);
  // Ordinary entities expose non-sensitive declared Fields. Picture descriptors
  // are included only for writable child collections; specialized allowlists stay stricter.
  const keys = policy ?? new Set(Object.keys(metadata.fieldDefinition));
  const ownedFields = ownedRecordForeignKeys(metadata);
  return new Set(
    [...keys].filter((key) => {
      if (key === 'id') return true;
      const field = metadata.fieldDefinition[key];
      if (!field || field.sensitive || ownedFields.has(key)) return false;
      return (
        (field.type !== 'picture' && field.type !== 'pictures') ||
        (editableChildren && isRecordSavingField(field))
      );
    }),
  );
}

/** Only explicitly reviewed server-owned nested disclosures are allowed. UI metadata alone
 * cannot authorize a nested payload or any of its fields. */
const safeNestedRelatedRows: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'user-platform-permissions': { entities: 'user-entity-permissions' },
};

async function projectRow(
  objectKey: string,
  raw: AuthorizedRelatedRow,
  editableChildren: boolean,
  nested?: SysBOUIRelatedNestedRowsMetadata,
): Promise<Record<string, unknown>> {
  const metadata = apiContextRuntime.entityMetadata(objectKey) as unknown as ManatOSObjectMetadata<
    Record<string, unknown>
  > | null;
  if (!metadata) throw new Error('Unknown effective presentation object.');
  // Calculations retain their internal dependencies server-side; only approved outputs leave API.
  const calculated = await projectCalculatedRecord(
    raw.record,
    Object.values(metadata.fieldDefinition),
    (expression, step) =>
      evaluateExpression(
        expression,
        step.record,
        step.record,
        {
          source: 'other',
          purpose: 'project authorized related row',
        },
        { environment: recordEvalEnvironment },
      ),
  );
  const allowed = permittedFields(metadata, editableChildren);
  const projection = Object.fromEntries(
    Object.entries(calculated).filter(([key]) => allowed.has(key)),
  );
  // Presentation transforms run before data leaves the server. They may replace
  // calculated display fields, but they cannot grant additional fields.
  const transform = safeRelatedTransforms[objectKey];
  if (transform) {
    for (const [field, value] of Object.entries(transform(raw.record))) {
      if (allowed.has(field)) projection[field] = value;
    }
  }
  // Return only canonical storage-neutral descriptors, never binary content or
  // internal resource members. Informational collections keep their old projection.
  if (editableChildren) {
    for (const [key, value] of Object.entries(projection)) {
      const field = metadata.fieldDefinition[key];
      if (!field || (field.type !== 'picture' && field.type !== 'pictures') || value == null)
        continue;
      const descriptors = storedSavingPictures(field, value).map(
        ({ id, contentType, size, revision }) => ({
          ...(typeof id === 'string' ? { id } : {}),
          contentType,
          size,
          revision,
        }),
      );
      projection[key] = field.type === 'pictures' ? descriptors : descriptors[0];
    }
  }
  // Resolve presentation expressions while their private calculation inputs are
  // still available. Never send those inputs to the client for tone evaluation.
  const ui = apiContextRuntime.entityUIMetadata(objectKey);
  const tones: Record<string, string> = Object.create(null);
  for (const view of Object.values(ui?.relatedListViews ?? {})) {
    for (const [field, spec] of Object.entries(view.fields)) {
      const tone = spec.presentation?.tone;
      if (
        !tone ||
        typeof tone !== 'object' ||
        !('expression' in tone) ||
        typeof tone.expression !== 'string' ||
        !allowed.has(field)
      )
        continue;
      try {
        const value = evaluateExpression(
          tone.expression,
          calculated,
          calculated,
          {
            source: 'other',
            purpose: 'project authorized related field tone',
          },
          { environment: recordEvalEnvironment },
        );
        if (typeof value === 'string' && allowedTones.has(value)) tones[field] = value;
      } catch {
        // Presentation errors must not expose calculation expressions or inputs.
      }
    }
  }
  if (Object.keys(tones).length) projection['__fieldTones'] = tones;
  // Permission value objects are server-owned projections. Like field tones,
  // their explanations describe cells, not writable business Fields.
  if (objectKey === 'user-platform-permissions' || objectKey === 'user-entity-permissions') {
    const reasons = raw.record['__fieldExplanations'];
    if (reasons && typeof reasons === 'object' && !Array.isArray(reasons)) {
      const cells = Object.fromEntries(
        Object.entries(reasons).filter(
          ([field, value]) => allowed.has(field) && isPermissionExplanations(value),
        ),
      );
      if (Object.keys(cells).length) projection['__fieldExplanations'] = cells;
    }
  }
  if (objectKey === 'user-entity-permissions') {
    const paths = raw.record['__ownerCollectionPermissions'];
    if (isOwnerCollectionPermissions(paths)) projection['__ownerCollectionPermissions'] = paths;
  }
  if (raw.relationshipId) projection['__relationshipId'] = raw.relationshipId;
  if (nested) {
    if (safeNestedRelatedRows[objectKey]?.[nested.sourceKey] !== nested.entityKey)
      throw new Error('Unapproved nested related row projection.');
    const items = raw.record[nested.sourceKey];
    if (!Array.isArray(items) || items.length > MAX_RELATED_RECORDS)
      throw new Error('Invalid nested related row payload.');
    projection[nested.sourceKey] = await Promise.all(
      items.map((record: unknown) => {
        if (!record || typeof record !== 'object' || Array.isArray(record))
          throw new Error('Invalid nested related row.');
        return projectRow(nested.entityKey, { record: record as Record<string, unknown> }, false);
      }),
    );
  }
  return projection;
}

/** Only owner-mediated junctions have an unconditional membership editing
 * contract. Other collection policies still require their own record decisions. */
function ownerCollectionBinding(ownerKey: string, collection: SysBOUIRelatedCollectionMetadata) {
  const binding = resolveRelatedCollectionWriteBinding(
    ownerKey,
    collection,
    (key) => apiContextRuntime.entityMetadata(key) as SysBOMetadata<SysBOEntity> | null,
  );
  return binding && isOwnerCollectionWriteBinding(binding) ? binding : null;
}

/** A new owner has empty membership; no query against a nonexistent ID. */
export async function resolveDraftRelatedCollections(
  ownerKey: string,
  ui: SysBOUIMetadata | undefined,
  subject: AuthorizationSubject,
  authorization: AuthorizationService,
): Promise<Record<string, RelatedCollectionResult>> {
  const result: Record<string, RelatedCollectionResult> = {};
  if (!ui) return result;
  for (const [key, collection] of declaredRelatedCollections(ui)) {
    const binding = ownerCollectionBinding(ownerKey, collection);
    if (!binding) continue;
    result[key] = {
      rows: [],
      references: {},
      total: 0,
      complete: true,
      error: null,
      writeAllowed: await authorization.canWriteOwnerCollection(subject, ownerKey, binding),
    };
  }
  return result;
}

export async function resolveRelatedCollections(
  ownerKey: string,
  owner: Readonly<Record<string, unknown>>,
  ui: SysBOUIMetadata | undefined,
  requested: unknown,
  readers: ReadonlyMap<string, RelatedCollectionReader>,
  subject: AuthorizationSubject,
  resolveReferences?: (
    entityKey: string,
    rows: readonly Readonly<Record<string, unknown>>[],
  ) => Promise<Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>>,
  authorization?: AuthorizationService,
  readTarget?: ReferenceRecordReader,
  readBridgeTarget?: ReferenceTargetReader,
  ownedScope?: OwnedRecordBinding,
): Promise<Record<string, RelatedCollectionResult>> {
  if (requested === undefined) return {};
  const assertCurrent = authorization?.beginCommittedRead();
  if (typeof requested !== 'string' || !requested.trim() || requested.length > 512)
    throw new ValidationAppError(
      'Invalid includeRelated option.',
      'Specify all or collection keys.',
    );
  const available = ui
    ? declaredRelatedCollections(ui)
    : new Map<string, SysBOUIRelatedCollectionMetadata>();
  if (ownedScope) {
    if (ownedScope.target.key !== ownerKey)
      throw new ValidationAppError('Invalid owned-record collection scope.');
    const bindings = ownedRecordCollectionBindings(ownedScope, available);
    for (const key of available.keys()) if (!bindings.has(key)) available.delete(key);
    if (requested === 'all' && !available.size) return {};
  }
  const names =
    requested === 'all'
      ? [...available.keys()]
      : [...new Set(requested.split(',').map((name) => name.trim()))];
  if (!names.length || names.some((name) => !name || !available.has(name)))
    throw new ValidationAppError(
      'Invalid related collection selection.',
      'Only declared collections can be expanded.',
    );
  const result: Record<string, RelatedCollectionResult> = Object.create(null);
  for (let start = 0; start < names.length; start += 3) {
    await Promise.all(
      names.slice(start, start + 3).map(async (key) => {
        const collection = available.get(key)!;
        const presentationKey = collection.relatedEntityKey ?? collection.entityKey;
        const binding = relatedCollectionBinding(ownerKey, collection);
        const sort = collection.source?.sort ?? 'createdAt';
        const direction = collection.source?.direction ?? 'asc';
        const object = apiContextRuntime.entityMetadata(
          presentationKey,
        ) as unknown as ManatOSObjectMetadata<Record<string, unknown>> | null;
        const sortType = object?.fieldDefinition[sort]?.type ?? 'string';
        try {
          const collectionPolicy = binding?.relationship.policies?.collectionWrite;
          if (
            !ownedScope &&
            collectionPolicy?.kind === 'children' &&
            collectionPolicy.authority === 'owner'
          )
            throw new Error('Private collections require their owning Entry scope.');
          // A related target must belong to this request's selected platform,
          // including embedded value objects and bridged presentation targets.
          if (!object || !apiContextRuntime.entityMetadata(collection.entityKey))
            throw new Error('Related entity unavailable in selected platform.');
          let page: RelatedCollectionPage;
          if (!binding) {
            // Embedded owner data is not a query; it remains owned by the original owner record.
            const embedded = owner[collection.sourceKey ?? key];
            const items = Array.isArray(embedded)
              ? embedded
                  .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
                  .map((item) => ({ record: item as Record<string, unknown> }))
              : [];
            if (items.length > MAX_RELATED_RECORDS)
              throw new RelatedCollectionTooLargeError(
                'Related collection exceeds the configured safety bound.',
              );
            page = { rows: items, total: items.length };
          } else {
            const reader = readers.get(collection.entityKey);
            if (!reader)
              throw new Error(`Missing authorized related reader: ${collection.entityKey}`);
            const bridgeDefinition =
              presentationKey === collection.entityKey
                ? undefined
                : bridgeRelationships(collection.entityKey, presentationKey, binding);
            if (bridgeDefinition && bridgeDefinition.length !== 1)
              throw new Error('Missing or ambiguous canonical bridge-to-target binding.');
            const bridgeTargetCache = new Map<
              string,
              Promise<Readonly<Record<string, unknown>> | null>
            >();
            const canReadTarget = bridgeDefinition
              ? authorization?.readPredicate(subject, presentationKey)
              : undefined;
            page = await reader({
              binding,
              owner,
              subject,
              sortField: sort,
              sortType,
              direction,
              present: async (source) => {
                if (!bridgeDefinition) return { record: source };
                if (!canReadTarget || (!readBridgeTarget && !readTarget))
                  throw new Error('Missing authorized bridge target reader.');
                const link = bridgeDefinition[0]!.relationship;
                const mapped = link.fields.map((field) => source[field]);
                if (mapped.some((value) => value === null || value === undefined || value === ''))
                  return null;
                const cacheKey = JSON.stringify(mapped);
                let pending = bridgeTargetCache.get(cacheKey);
                if (!pending) {
                  pending = readBridgeTarget
                    ? readBridgeTarget(
                        presentationKey,
                        Object.fromEntries(
                          link.references.fields.map((field, index) => [field, mapped[index]]),
                        ),
                        subject,
                        canReadTarget,
                      )
                    : link.references.fields.length === 1 &&
                        link.references.fields[0] === 'id' &&
                        typeof mapped[0] === 'string'
                      ? readTarget!(presentationKey, mapped[0]).then((row) =>
                          row && canReadTarget(row)
                            ? (row as unknown as Readonly<Record<string, unknown>>)
                            : null,
                        )
                      : Promise.resolve(null);
                  bridgeTargetCache.set(cacheKey, pending);
                }
                const target = await pending;
                if (!target) return null;
                return { record: target, relationshipId: String(source['id'] ?? '') };
              },
            });
          }
          if (page.total !== page.rows.length || (ownedScope && page.allMembersVisible !== true))
            throw new Error('Incomplete authorized collection result.');
          const editableChildren =
            presentationKey === collection.entityKey &&
            binding?.relationship.policies?.collectionWrite?.kind === 'children';
          const projected: Record<string, unknown>[] = [];
          for (let offset = 0; offset < page.rows.length; offset += 128) {
            projected.push(
              ...(await Promise.all(
                page.rows
                  .slice(offset, offset + 128)
                  .map((row) =>
                    projectRow(presentationKey, row, editableChildren, collection.nestedRows),
                  ),
              )),
            );
          }
          if (presentationKey === 'user-platform-permissions' && !isPermissionReportRows(projected))
            throw new Error('Invalid permission report.');
          const references = resolveReferences
            ? await resolveReferences(presentationKey, projected)
            : {};
          const collectionBytes = Buffer.byteLength(
            JSON.stringify({ rows: projected, references }),
            'utf8',
          );
          if (collectionBytes > 16 * 1024 * 1024)
            throw new RelatedCollectionTooLargeError(
              'Related collection response exceeds the size bound.',
            );
          const writable = ownerCollectionBinding(ownerKey, collection);
          const writeAllowed =
            writable && page.allMembersVisible === true && authorization
              ? await authorization.canWriteOwnerCollection(
                  subject,
                  ownerKey,
                  writable,
                  owner as unknown as SysBOEntity,
                )
              : false;
          result[key] = {
            ...(writable ? { writeAllowed } : {}),
            rows: projected,
            references,
            total: projected.length,
            complete: true,
            error: null,
            retryable: false,
          };
        } catch (error) {
          if (error instanceof ValidationAppError) throw error;
          result[key] = {
            rows: [],
            references: {},
            total: null,
            complete: false,
            error:
              error instanceof RelatedCollectionTooLargeError
                ? 'Related collection exceeds the configured response limit.'
                : 'Related collection unavailable.',
            errorCode:
              error instanceof RelatedCollectionTooLargeError
                ? 'COLLECTION_TOO_LARGE'
                : 'COLLECTION_UNAVAILABLE',
            retryable: !(error instanceof RelatedCollectionTooLargeError),
          };
        }
      }),
    );
  }
  // Collection-local errors may be represented as unavailable, but a change
  // of committed revision invalidates the entire result, not just one collection.
  assertCurrent?.();
  return result;
}

/** Enforce the serialized Rich GET envelope budget without silently truncating rows.
 * Retain the owner and as many complete collections as will fit. Any excluded
 * collection becomes an explicit, non-retryable resource error.
 */
export function fitRichResponseBudget(
  payload: Readonly<Record<string, unknown>>,
  collections: Record<string, RelatedCollectionResult>,
  owned?: Record<string, OwnedRecordProjection>,
  requiredOwned: ReadonlySet<string> = new Set(),
): boolean {
  const responseBytes = (): number =>
    Buffer.byteLength(JSON.stringify({ success: true, data: payload }), 'utf8');
  if (responseBytes() <= MAX_RELATED_RESPONSE_BYTES) return true;
  const largestFirst = Object.entries(collections)
    .filter(([, collection]) => collection.complete)
    .sort(
      ([, left], [, right]) =>
        Buffer.byteLength(JSON.stringify(right), 'utf8') -
        Buffer.byteLength(JSON.stringify(left), 'utf8'),
    );
  for (const [key] of largestFirst) {
    collections[key] = {
      rows: [],
      references: {},
      total: null,
      complete: false,
      error: 'Combined related collection response exceeds the configured size limit.',
      errorCode: 'COLLECTION_TOO_LARGE',
      retryable: false,
    };
    if (responseBytes() <= MAX_RELATED_RESPONSE_BYTES) return true;
  }
  // Omit an oversized private aggregate as one unavailable resource, not a
  // partially returned membership. A submitted Save scope is never omitted.
  for (const [key] of Object.entries(owned ?? {})
    .filter(([key, projection]) => projection.status === 'ready' && !requiredOwned.has(key))
    .sort(
      ([, left], [, right]) =>
        Buffer.byteLength(JSON.stringify(right), 'utf8') -
        Buffer.byteLength(JSON.stringify(left), 'utf8'),
    )) {
    owned![key] = { status: 'unavailable', writeAllowed: false };
    if (responseBytes() <= MAX_RELATED_RESPONSE_BYTES) return true;
  }
  return responseBytes() <= MAX_RELATED_RESPONSE_BYTES;
}
