import { hasIndependentIdentityAuthority } from '../../auth/authorization-rule.js';
import { Router, type Request, type RequestHandler } from 'express';

import {
  ownedRecordForeignKeys,
  AuthenticationError,
  ForbiddenAppError,
  SysBOUserRole,
  NotFoundError,
  ValidationAppError,
  ConflictError,
  type SysBOEntity,
  type SysBOMetadata,
  type SysBOUIMetadata,
  relationshipForField,
  RECORD_SAVING_PATH,
  RECORD_SAVING_REVISION,
} from '@manatos/shared/modern';
import { operationContext } from '@manatos/shared/node';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import { config } from '../../config.js';

import { authenticatedAuditActor, type AuditActor } from '../../audit/audit-service.js';

import type {
  AuthorizationService,
  AuthorizationSubject,
} from '../../auth/authorization-service.js';

import { explicitTransactionMiddleware } from '../middleware/explicit-transaction.js';
import type { GenericSysBOService } from '../../services/sysbo/generic-service.js';

import { parseListQuery } from '../query.js';
import { readOrganization } from '../../services/sysbo/organization-read.js';
import { resolveOwnedRecords } from '../../services/sysbo/owned-record-resolution.js';
import { assertNoOwnedRecordInputs } from '../../services/sysbo/owned-record-ownership.js';
import { sanitize } from '../../services/sysbo/public-record.js';
import {
  expandSysBOInspection,
  type SysBOInspection,
} from '../../services/sysbo/inspection-projection.js';
import {
  resolveEntityReferences,
  type ReferenceRecordReader,
} from '../../services/sysbo/reference-resolution.js';
import { imageVariantMap, readImageVariant } from '../../services/sysbo/image-variants.js';
import { thumbnailPicture } from '../../services/sysbo/picture-rendition.js';
import {
  assertReadableReferenceTargets as assertReferenceTargets,
  referenceSourceApplies,
  referenceCandidateApplies,
  type ReferenceTargetReader,
} from '../../services/sysbo/reference-policy.js';

import { sendCommand, sendFailure, sendQuery } from '../response.js';
import type { RelatedRecordPersistence } from '../../services/sysbo/related-collection-saving.js';
import {
  resolveRelatedCollections,
  resolveDraftRelatedCollections,
  fitRichResponseBudget,
  type RelatedCollectionReader,
} from '../../services/sysbo/related-collection-resolution.js';

/**
 * Builds the standard REST CRUD router for a metadata-driven SysBO.
 *
 * Business-object metadata and actual business data remain separate.
 *
 * Metadata is returned:
 *
 *   GET /$metadata
 *   GET /$metadata-ui
 *
 * or optionally alongside a list when:
 *
 *   ?includeMetadata=true
 *   ?includeMetadataUI=true
 *
 * includeMetadataUI=true implies includeMetadata=true
 *
 * GET/query responses return:
 *
 *   success + data
 *
 * Mutating operations return:
 *
 *   success + message + data
 */
export function createSysBORouter<T extends SysBOEntity>(
  service: GenericSysBOService<T>,
  metadata: SysBOMetadata<T>,

  authorization: AuthorizationService,

  /**
   * Optional entity-specific creation hook.
   *
   * SysBOUser uses this because creation may involve password hashing
   * and other account-specific processing before persistence.
   */

  customCreate?: (
    body: Record<string, unknown>,
    actor: AuditActor,
    preparedValues?: boolean,
  ) => Promise<T>,
  customUpdate?: (
    id: string,
    body: Record<string, unknown>,
    actor: AuditActor,
    skipUnchangedWrite?: boolean,
    preparedValues?: boolean,
  ) => Promise<T>,
  referenceReader?: ReferenceRecordReader,
  relatedReaders?: ReadonlyMap<string, RelatedCollectionReader>,
  referenceConflict?: (
    objectKey: string,
    field: string,
    candidateId: string,
    sourceId: string,
  ) => Promise<boolean>,
  readBridgeTarget?: ReferenceTargetReader,
  relationshipServices?: ReadonlyMap<string, GenericSysBOService<SysBOEntity>>,
  persistRelatedRecord?: RelatedRecordPersistence,
  onCommittedCreate?: (req: Request) =>
    | {
        pendingNotice: string;
        notify(id: string): Promise<string | undefined>;
      }
    | undefined,
  inspection?: SysBOInspection<T>,
): Router {
  const router = Router();
  const readReferences = (
    rows: readonly { source: T; record: Record<string, unknown> }[],
    subject: AuthorizationSubject,
    mode: 'list' | 'entry',
    includeReferences: boolean,
  ) => {
    const lookup =
      includeReferences && referenceReader
        ? (records: readonly Record<string, unknown>[]) =>
            resolveEntityReferences(
              metadata.key,
              records,
              subject,
              authorization,
              referenceReader,
              readBridgeTarget,
            )
        : undefined;
    return inspection
      ? expandSysBOInspection(metadata, inspection, mode, rows, lookup)
      : lookup?.(rows.map(({ record }) => record));
  };

  /** Rich Entry expansion remains within the root read authorization and
   * response budget. Internal targets have no independent Entry endpoint. */
  const readOwnedRecords = (subject: AuthorizationSubject, owner: SysBOEntity | null) =>
    resolveOwnedRecords(metadata.key, owner, {
      authorization,
      subject,
      readers: relatedReaders ?? new Map(),
      ...(relationshipServices && relatedReaders && referenceReader
        ? { savingServices: relationshipServices }
        : {}),
      ...(referenceReader
        ? {
            readTarget: referenceReader,
            resolveReferences: (key, rows) =>
              resolveEntityReferences(
                key,
                rows,
                subject,
                authorization,
                referenceReader,
                readBridgeTarget,
              ),
          }
        : {}),
    });

  // The normal authenticated route retains the revision captured by middleware.
  // A directly mounted router captures its own read operation before any await.
  const beginRead = (req: Request) => req.assertCommittedRead ?? authorization.beginCommittedRead();

  /** HTTP authorization, distinct from transactional relationship integrity. */
  const assertReadableReferenceTargets = (
    subject: AuthorizationSubject,
    changes: Readonly<Record<string, unknown>>,
    record: Readonly<Record<string, unknown>>,
    previous?: Readonly<Record<string, unknown>>,
  ): Promise<void> => {
    if (!readBridgeTarget && !referenceReader) return Promise.resolve();
    const readTarget: ReferenceTargetReader =
      readBridgeTarget ??
      (async (key, fields) => {
        const id = fields['id'];
        if (Object.keys(fields).length !== 1 || typeof id !== 'string') return null;
        const target = await referenceReader?.(key, id);
        return target ? (target as unknown as Readonly<Record<string, unknown>>) : null;
      });
    return assertReferenceTargets(
      metadata,
      subject,
      authorization,
      changes,
      record,
      previous,
      readTarget,
    );
  };

  /** Existing field-level security policy, shared by both ordinary CRUD and Save. */
  const assertUpdatePolicy = async (
    subject: AuthorizationSubject,
    existing: SysBOEntity,
    changes: Readonly<Record<string, unknown>>,
    entityKey = metadata.key,
  ): Promise<void> => {
    await authorization.assertCanUpdate(subject, entityKey, existing, changes);
  };

  /** Owned deletion shares ordinary record authority for unrelated dependents. */
  const deletionAccess = (subject: AuthorizationSubject) =>
    relationshipServices
      ? {
          services: relationshipServices,
          ...(persistRelatedRecord ? { persist: persistRelatedRecord } : {}),
          authorize: (
            action: Parameters<AuthorizationService['assertCan']>[0],
            key: string,
            record?: SysBOEntity,
            changes?: Readonly<Record<string, unknown>>,
          ) =>
            action === 'update' && record && changes
              ? assertUpdatePolicy(subject, record, changes, key)
              : authorization.assertCan(action, subject, key, record),
        }
      : undefined;

  /** Independent Save owns its transaction on the server, never in the caller's workspace. */
  router.post(RECORD_SAVING_PATH, async (req, res) => {
    const subject = securityContext(req);
    if (req.header('x-manatos-transaction-id') !== undefined)
      throw new ValidationAppError('Record Saving does not accept a caller-owned transaction.');
    const actor = authenticatedAuditActor(subject.userId, subject.userName);
    const authorizeReference = async (key: string, record: SysBOEntity): Promise<void> => {
      try {
        await authorization.assertCan('read', subject, key, record);
      } catch (error) {
        // Missing and unreadable targets must remain indistinguishable.
        if (error instanceof ForbiddenAppError) throw new NotFoundError('Reference', key);
        throw error;
      }
    };
    const committedCreate = onCommittedCreate?.(req);
    const result = await service.saveIndependentRecord(req.body, actor, {
      authorizeRead: (record) => authorization.assertCan('read', subject, metadata.key, record),
      ...(committedCreate ? { committedCreate } : {}),
      // The source is authorized before any target lookup or mutation. The
      // Save owner then checks the effective targets and final persisted record.
      authorizeWrite: async (existing, values) => {
        if (existing) await assertUpdatePolicy(subject, existing, values);
        else await authorization.assertCan('create', subject, metadata.key);
      },
      persist: async (existing, values) => {
        return service.persistSavingBase(existing, values, actor, customCreate, customUpdate);
      },
      inverseWriter: async (sourceKey, sourceId, changes) => {
        const source = relationshipServices?.get(sourceKey);
        const effectiveSource = apiContextRuntime.entityMetadata(sourceKey);
        if (!source || !effectiveSource)
          throw new ValidationAppError('Inverse Reference persistence is unavailable.');
        const existing = await source.get(sourceId);
        if (!existing) throw new NotFoundError('Reference', sourceId);
        await authorization.assertCan('read', subject, sourceKey, existing);
        await assertUpdatePolicy(subject, existing, changes, sourceKey);
        // The inverse owner may store its endpoint in a platform extension.
        // Reuse the same transactional record writer, with server-owned values.
        const write = await source.persistRelatedRecord(existing, {}, changes, actor, {
          authorizeRead: (record) => authorization.assertCan('read', subject, sourceKey, record),
          authorizeReference,
          ...(persistRelatedRecord
            ? {
                persist: (before, values) => persistRelatedRecord(sourceKey, before, values, actor),
              }
            : {}),
        });
        await write.confirm();
      },
      authorizeReference,
      ...(relationshipServices
        ? {
            collectionAccess: {
              services: relationshipServices,
              authorizeOwnerMutation: (supporting) =>
                authorization.assertOwnerSupportingMutation(subject, supporting),
              ...(persistRelatedRecord ? { persist: persistRelatedRecord } : {}),
              authorize: (action, key, record, changes) =>
                action === 'update' && record && changes
                  ? assertUpdatePolicy(subject, record, changes, key)
                  : authorization.assertCan(action, subject, key, record),
            },
          }
        : {}),
      // Admit private writes only through the same trusted services and
      // authorized Rich Entry reader used for the ordinary root Save.
      ...(relationshipServices && relatedReaders && referenceReader
        ? {
            ownedRecordAccess: {
              authorization,
              subject,
              readOwnedRecords: (root: T) => readOwnedRecords(subject, root),
            },
          }
        : {}),
      readRelatedCollections: async (record, keys) => {
        const related = await resolveRelatedCollections(
          metadata.key,
          record as unknown as Record<string, unknown>,
          apiContextRuntime.entityUIMetadata(metadata.key) ?? undefined,
          keys.join(','),
          relatedReaders ?? new Map(),
          subject,
          referenceReader
            ? (key, rows) =>
                resolveEntityReferences(
                  key,
                  rows,
                  subject,
                  authorization,
                  referenceReader,
                  readBridgeTarget,
                )
            : undefined,
          authorization,
          referenceReader,
          readBridgeTarget,
        );
        if (
          !fitRichResponseBudget(
            { ...sanitize(record, metadata), relatedCollections: related },
            related,
          ) ||
          keys.some((key) => !related[key]?.complete || related[key]?.error)
        )
          throw new ValidationAppError('Saved collection cannot be returned completely.');
        return related;
      },
      authorizeOperation: (entityKey, operation) => {
        const declaration = (
          apiContextRuntime.entityMetadata(
            entityKey,
          ) as unknown as SysBOMetadata<SysBOEntity> | null
        )?.recordSavingOperations?.[operation];
        if (
          !declaration?.roles.includes(subject.role) ||
          !config.INTERNAL_API_KEY ||
          req.header('x-internal-api-key') !== config.INTERNAL_API_KEY
        )
          throw new ForbiddenAppError('Protected Record Saving requires trusted authority.');
      },
    });
    res.set('Cache-Control', 'no-store');
    sendCommand(res, 'Record saved successfully.', result);
  });

  router.use(explicitTransactionMiddleware(service));

  /**
   * Return the hard-coded, UI-neutral BO metadata.
   */
  router.get('/$metadata', async (req, res) => {
    const assertCurrent = beginRead(req);
    const subject = securityContext(req);
    await authorization.assertCan('read', subject, metadata.key);

    const effective = apiContextRuntime.entityMetadata(metadata.key);
    if (!effective) throw new NotFoundError('SysBO metadata', metadata.key);
    assertCurrent();
    sendQuery(res, { metadata: effective });
  });

  /**
   * Return framework-neutral UI metadata for this SysBO when defined.
   *
   * This is a read-only presentation contract intended for EJS today and
   * other UI clients later. It deliberately contains no EJS/Bootstrap detail.
   */
  router.get('/$metadata-ui', async (req, res) => {
    const assertCurrent = beginRead(req);
    const subject = securityContext(req);
    await authorization.assertCan('read', subject, metadata.key);

    const metadataUI = apiContextRuntime.entityUIMetadata(metadata.key) ?? undefined;

    if (!metadataUI) {
      throw new NotFoundError('SysBO UI metadata', metadata.key);
    }

    assertCurrent();
    sendQuery(res, { metadataUI });
  });

  /**
   * List entries with filtering, sorting and pagination.
   */
  router.get('/', async (req, res) => {
    const assertCurrent = beginRead(req);
    await operationContext.runRoot(
      `List ${metadata.pluralLabel}`,

      async () => {
        const subject = securityContext(req);
        await authorization.assertCan('read', subject, metadata.key);

        const queryMetadata = apiContextRuntime.hasSelectedRuntime()
          ? apiContextRuntime.entityMetadata(metadata.key)
          : null;
        const result = await service.list(
          parseListQuery(req, (queryMetadata ?? metadata) as unknown as SysBOMetadata<T>),
          // Current storage is Map-backed, so authorization can filter the
          // materialized collection before client filters/paging. Future RDBMS
          // adapters should translate the same policy into database predicates.
          (items) => authorization.filterListItems(subject, metadata.key, items),
        );

        const includeMetadataUI = req.query.includeMetadataUI === 'true';
        const includeMetadata = includeMetadataUI || req.query.includeMetadata === 'true';
        const metadataUI: SysBOUIMetadata | undefined = includeMetadataUI
          ? (apiContextRuntime.entityUIMetadata(metadata.key) ?? undefined)
          : undefined;
        const effectiveMetadata = includeMetadata
          ? apiContextRuntime.entityMetadata(metadata.key)
          : null;
        if (includeMetadata && !effectiveMetadata)
          throw new NotFoundError('SysBO metadata', metadata.key);

        const rows = result.items.map((source) => ({
          source,
          record: sanitize(source, metadata, true),
        }));
        const references = await readReferences(
          rows,
          subject,
          'list',
          req.query.includeReferences === 'true',
        );
        const items = rows.map(({ record }) => record);
        const variant = readImageVariant(req.query.variant);
        if (req.query.variant !== undefined && variant === null)
          throw new ValidationAppError(
            'Invalid image variant.',
            'Use none, thumbnail or original.',
          );
        const imageVariants =
          variant === null
            ? undefined
            : imageVariantMap(variant, metadata.key, items, references ?? {});
        assertCurrent();
        sendQuery(res, {
          ...(references ? { references } : {}),
          ...(imageVariants ? { imageVariants } : {}),
          ...(effectiveMetadata ? { metadata: effectiveMetadata } : {}),
          ...(metadataUI ? { metadataUI } : {}),

          items,

          paging: {
            total: result.total,
            page: result.page,
            pageSize: result.pageSize,
            totalPages: result.totalPages,
          },
        });
      },
    );
  });

  /**
   * Return the authenticated subject's current collection-level capability set.
   *
   * This endpoint is intentionally available even when read=false so the UI/BFF
   * can discover that a SysBO is unavailable without recreating role policy.
   * The returned flags are advisory presentation inputs only; every actual API
   * operation still performs its authoritative authorization check.
   */
  /** Non-persisting, authorized create preview with the same canonical defaults as Create. */
  router.get('/$draft', async (req, res) => {
    const assertCurrent = beginRead(req);
    const subject = securityContext(req);
    await authorization.assertCan('create', subject, metadata.key);
    const prepared = service.prepareCreateDraft();
    // A draft is a complete Field-value record, not just its non-null defaults.
    // Calculations may reference optional Fields before the user enters anything.
    // Use this request's effective schema so platform extensions are included too.
    const scope = apiContextRuntime.currentLevel();
    const fieldsNode = scope
      ? apiContextRuntime
          .getContext()
          .getNode('$entities', scope)
          ?.getChild(metadata.name)
          ?.getChild('metadata')
          ?.getChild('fieldDefinition')
      : null;
    const fields = fieldsNode
      ? fieldsNode.getChildren().map((node) => ({
          key: String(node.getName()),
          sensitive: node.getChild('sensitive')?.getValue() === true,
          applicationManaged: node.getChild('applicationManaged')?.getValue() === true,
          readOnly: node.getChild('readOnly')?.getValue() === true,
        }))
      : Object.values(metadata.fieldDefinition);
    // Only explicitly prepared public read-only facts may be included for
    // application-managed Fields; never expose sensitive or resource inputs.
    const ownedFields = ownedRecordForeignKeys(metadata);
    const record = Object.fromEntries(
      fields
        .filter(
          (field) =>
            !field.sensitive &&
            !ownedFields.has(field.key) &&
            (!field.applicationManaged || (field.readOnly && Object.hasOwn(prepared, field.key))),
        )
        .map((field) => [field.key, prepared[field.key] ?? null]),
    );
    const relatedCollections = await resolveDraftRelatedCollections(
      metadata.key,
      apiContextRuntime.entityUIMetadata(metadata.key) ?? undefined,
      subject,
      authorization,
    );
    const ownedRecords =
      req.query.includeOwned === 'true' ? await readOwnedRecords(subject, null) : undefined;
    const projection = {
      record,
      ...(Object.keys(relatedCollections).length ? { relatedCollections } : {}),
      ...(ownedRecords && Object.keys(ownedRecords).length ? { ownedRecords } : {}),
    };
    if (ownedRecords && !fitRichResponseBudget(projection, relatedCollections, ownedRecords)) {
      sendFailure(
        res,
        413,
        'RELATED_RESPONSE_TOO_LARGE',
        'Rich draft response is too large.',
        false,
      );
      return;
    }
    res.set('Cache-Control', 'no-store');
    assertCurrent();
    sendQuery(res, projection);
  });

  /** Authoritative reference eligibility: no List-page limit and no client permission flags. */
  router.post('/$reference-choice', async (req, res) => {
    const assertCurrent = beginRead(req);
    const subject = securityContext(req);
    const fieldKey = req.body?.field;
    const sourceId = req.body?.sourceId;
    const candidateId = req.body?.candidateId;
    const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (
      typeof fieldKey !== 'string' ||
      typeof sourceId !== 'string' ||
      (sourceId !== 'new' && !guid.test(sourceId)) ||
      typeof candidateId !== 'string' ||
      !guid.test(candidateId)
    )
      throw new ValidationAppError('Invalid reference choice.', 'Invalid reference selection.');
    const sourceMetadata = apiContextRuntime.entityMetadata(
      metadata.key,
    ) as unknown as SysBOMetadata<SysBOEntity> | null;
    if (!sourceMetadata)
      throw new ValidationAppError('Unknown reference source.', 'Invalid reference selection.');
    const field = sourceMetadata.fieldDefinition[fieldKey];
    const direct = relationshipForField(sourceMetadata, fieldKey);
    const inverse = field?.inverseRelationship;
    const inverseOwner = inverse
      ? (apiContextRuntime.entityMetadata(
          inverse.objectKey,
        ) as unknown as SysBOMetadata<SysBOEntity> | null)
      : null;
    const inverseRelationship = inverseOwner?.relationships?.[inverse?.relationship ?? ''];
    // Only User.principalId has an existing inverse-write service contract.
    // Do not advertise arbitrary computed or inverse fields as writable.
    const userPrincipalInverse =
      metadata.key === 'sys-users' &&
      fieldKey === 'principalId' &&
      field?.persistent === false &&
      inverse?.objectKey === 'sys-principals' &&
      inverse.relationship === 'user' &&
      inverseRelationship?.cardinality === 'one-to-one' &&
      inverseRelationship.references.objectKey === 'sys-users' &&
      inverseRelationship.fields.length === 1 &&
      inverseRelationship.fields[0] === 'userId' &&
      inverseRelationship.references.fields.length === 1 &&
      inverseRelationship.references.fields[0] === 'id';
    const targetKey = direct?.relationship.references.objectKey ?? inverse?.objectKey;
    if (
      field?.type !== 'reference' ||
      field.sensitive ||
      field.readOnly ||
      field.applicationManaged ||
      (field.persistent === false && !userPrincipalInverse) ||
      !targetKey ||
      !apiContextRuntime.entityMetadata(targetKey) ||
      !referenceReader
    )
      throw new ValidationAppError('Unknown reference field.', 'Invalid reference selection.');
    const identityAssignment =
      (metadata.key === 'sys-principals' && fieldKey === 'userId') || userPrincipalInverse;
    const delegatedIdentity = identityAssignment && !hasIndependentIdentityAuthority(subject.role);
    // A non-Admin must have an explicit platform-policy grant. In particular,
    // the ordinary self-service User update grant does not authorize identity assignment.
    if (delegatedIdentity && subject.role !== SysBOUserRole.Superuser)
      throw new ForbiddenAppError('Only an Administrator may assign a Principal identity User.');
    let source: Readonly<Record<string, unknown>>;
    if (sourceId === 'new') {
      // User's inverse Principal Field belongs to the existing Entry only.
      if (userPrincipalInverse) throw new ForbiddenAppError('Reference is not eligible.');
      await authorization.assertCan('create', subject, metadata.key);
      if (delegatedIdentity && !authorization.allowsPlatformIdentityEndpoint(subject, metadata.key))
        throw new ForbiddenAppError('Reference is not eligible.');
      source = service.prepareCreateDraft();
    } else {
      const owner = await service.get(sourceId);
      if (!owner) throw new NotFoundError(metadata.label, sourceId);
      await authorization.assertCan('update', subject, metadata.key, owner);
      if (
        delegatedIdentity &&
        !authorization.allowsPlatformIdentityEndpoint(subject, metadata.key, owner)
      )
        throw new ForbiddenAppError('Reference is not eligible.');
      source = owner as unknown as Readonly<Record<string, unknown>>;
    }
    const original = source;
    const rawDraft: unknown = req.body?.sourceDraft;
    if (rawDraft !== undefined) {
      if (
        !rawDraft ||
        typeof rawDraft !== 'object' ||
        Array.isArray(rawDraft) ||
        Object.keys(rawDraft).length > 40
      )
        throw new ValidationAppError(
          'Invalid reference source draft.',
          'Invalid reference selection.',
        );
      const overrides = rawDraft as Record<string, unknown>;
      for (const key of Object.keys(overrides)) {
        const definition = sourceMetadata.fieldDefinition[key];
        if (
          !definition ||
          definition.sensitive ||
          definition.readOnly ||
          definition.applicationManaged ||
          definition.generated ||
          definition.persistent === false ||
          key === 'id' ||
          (typeof overrides[key] === 'object' && overrides[key] !== null)
        )
          throw new ValidationAppError(
            'Invalid source draft field.',
            'Invalid reference selection.',
          );
      }
      source = { ...source, ...service.normalizeReferenceDraft(overrides) };
    }
    const candidate = await referenceReader(targetKey, candidateId);
    if (!candidate) throw new NotFoundError('Reference', candidateId);
    await authorization.assertCan('read', subject, targetKey, candidate);
    if (
      delegatedIdentity &&
      !authorization.allowsPlatformIdentityEndpoint(subject, targetKey, candidate)
    )
      throw new ForbiddenAppError('Reference is not eligible.');
    const target = apiContextRuntime.entityMetadata(
      targetKey,
    ) as unknown as SysBOMetadata<SysBOEntity> | null;
    if (!target)
      throw new ValidationAppError('Unknown reference target.', 'Invalid reference selection.');
    const selection =
      direct?.relationship.selection ??
      (inverseRelationship?.references.objectKey === metadata.key
        ? inverseRelationship.selection
        : undefined);
    const inverseSource =
      !direct && inverseRelationship?.references.objectKey === metadata.key
        ? inverseRelationship
        : undefined;
    const deny = (): never => {
      throw new ForbiddenAppError('Reference is not eligible.');
    };
    const record = candidate as unknown as Record<string, unknown>;
    if (
      !authorization.platformReferenceChoiceAllowed(
        subject,
        metadata.key,
        fieldKey,
        sourceId === 'new' ? 'create' : 'edit',
        original,
        source,
        record,
      )
    )
      deny();
    if (userPrincipalInverse) {
      // The existing User service writes Principal.userId transactionally.
      // Preview must require permission on that actual owner and may not mutate.
      await authorization.assertCan('update', subject, targetKey, candidate);
      const linkedId = record[inverseRelationship!.fields[0]!];
      if (
        linkedId != null &&
        linkedId !== '' &&
        (typeof linkedId !== 'string' ||
          sourceId === 'new' ||
          linkedId.toLowerCase() !== sourceId.toLowerCase())
      ) {
        throw new ForbiddenAppError('Reference is not eligible.');
      }
    }
    if (
      direct &&
      (!referenceSourceApplies(direct.relationship, source, `${metadata.key}.${fieldKey}`) ||
        !referenceCandidateApplies(direct.relationship, sourceMetadata, source, target, record))
    )
      deny();
    if (
      inverseSource &&
      inverseOwner &&
      (!referenceSourceApplies(inverseSource, record, `${metadata.key}.${fieldKey}`) ||
        !referenceCandidateApplies(inverseSource, inverseOwner, record, sourceMetadata, source))
    )
      deny();
    const unique = selection?.uniqueThrough;
    if (unique && !userPrincipalInverse) {
      // Direct selections own the FK on the source. Inverse selections instead
      // check the candidate's canonical FK above; the two IDs are opposite.
      if (
        !referenceConflict ||
        (await referenceConflict(unique.objectKey, unique.field, candidateId, sourceId))
      )
        deny();
    }
    res.set('Cache-Control', 'no-store');
    assertCurrent();
    sendQuery(res, {
      ...sanitize(candidate, target as unknown as SysBOMetadata<SysBOEntity>),
      __referenceFieldAvailability: { [fieldKey]: true },
    });
  });

  router.get('/$capabilities', async (req, res) => {
    const assertCurrent = beginRead(req);
    const subject = securityContext(req);

    const capabilities = await authorization.capabilities(subject, metadata.key);
    assertCurrent();
    sendQuery(res, {
      sysBOKey: metadata.key,
      scope: 'collection',
      capabilities,
    });
  });

  /**
   * Return record-sensitive capabilities for one readable BO entry.
   *
   * Resolving the record first is essential for policies such as Admin
   * self-delete. Read authorization is required before projecting the other
   * flags so this endpoint cannot disclose the existence of an unreadable row.
   */
  router.get('/:id/$capabilities', async (req, res) => {
    const assertCurrent = beginRead(req);
    const id = String(req.params.id ?? '');
    const item = await service.get(id);

    if (!item) {
      throw new NotFoundError(metadata.label, id);
    }

    const subject = securityContext(req);
    await authorization.assertCan('read', subject, metadata.key, item);

    const capabilities = await authorization.capabilities(subject, metadata.key, item);
    assertCurrent();
    sendQuery(res, {
      sysBOKey: metadata.key,
      scope: 'record',
      recordId: id,
      capabilities,
    });
  });

  /** Storage-neutral binary picture-field endpoint. */
  router.get('/:id/$picture/:field', async (req, res) => {
    const assertCurrent = beginRead(req);
    const id = String(req.params.id ?? '');
    const fieldKey = String(req.params.field ?? '');
    const item = await service.get(id);
    if (!item) throw new NotFoundError(metadata.label, id);
    const subject = securityContext(req);
    await authorization.assertCan('read', subject, metadata.key, item);
    const stored = await service.readPicture(id, fieldKey);
    if (!stored) {
      assertCurrent();
      res.sendStatus(404);
      return;
    }
    const requestedVariant = req.query.variant ?? 'original';
    if (requestedVariant !== 'thumbnail' && requestedVariant !== 'original')
      throw new ValidationAppError('Invalid image variant.', 'Use thumbnail or original.');
    const thumbnail =
      requestedVariant === 'thumbnail'
        ? await thumbnailPicture(
            stored.bytes,
            `${metadata.key}:${id}:${fieldKey}:${stored.picture.revision}`,
          )
        : null;
    // A deployment without ImageMagick remains image-functional; the response
    // explicitly labels the original fallback rather than masquerading as a thumbnail.
    assertCurrent();
    res.set('X-ManatOS-Image-Variant', thumbnail ? 'thumbnail' : 'original');
    res.set('Cache-Control', 'private, max-age=300');
    res.type(thumbnail ? 'image/webp' : stored.picture.contentType);
    res.send(thumbnail ?? stored.bytes);
  });

  router.put('/:id/$picture/:field', async (req, res) => {
    const id = String(req.params.id ?? '');
    const fieldKey = String(req.params.field ?? '');
    const item = await service.get(id);
    if (!item) throw new NotFoundError(metadata.label, id);
    const subject = securityContext(req);
    await authorization.assertCan('update', subject, metadata.key, item);
    const contentType = String(req.body?.contentType ?? '');
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(contentType)) {
      throw new ValidationAppError(
        'Unsupported picture content type.',
        'Choose a JPEG, PNG, WebP or GIF image.',
      );
    }
    let bytes: Buffer;
    try {
      bytes = Buffer.from(String(req.body?.dataBase64 ?? ''), 'base64');
    } catch {
      throw new ValidationAppError(
        'Invalid picture payload.',
        'The selected picture could not be read.',
      );
    }
    if (!bytes.length || bytes.byteLength > 3_000_000) {
      throw new ValidationAppError(
        `Picture payload size ${bytes.byteLength} is outside the supported range.`,
        'The prepared picture is too large to store.',
      );
    }
    const actor = authenticatedAuditActor(subject.userId, subject.userName);
    const updated = await service.writePicture(
      id,
      fieldKey,
      contentType as import('@manatos/shared/modern').SysBOPictureValue['contentType'],
      bytes,
      actor,
    );
    sendCommand(res, 'Picture saved successfully.', sanitize(updated, metadata));
  });

  router.delete('/:id/$picture/:field', async (req, res) => {
    const id = String(req.params.id ?? '');
    const fieldKey = String(req.params.field ?? '');
    const item = await service.get(id);
    if (!item) throw new NotFoundError(metadata.label, id);
    const subject = securityContext(req);
    await authorization.assertCan('update', subject, metadata.key, item);
    const actor = authenticatedAuditActor(subject.userId, subject.userName);
    const updated = await service.clearPicture(id, fieldKey, actor);
    sendCommand(res, 'Picture cleared successfully.', sanitize(updated, metadata));
  });

  /** Ordered picture-collection resource endpoints. */
  router.get('/:id/$pictures/:field/:pictureId', async (req, res) => {
    const assertCurrent = beginRead(req);
    const id = String(req.params.id ?? '');
    const fieldKey = String(req.params.field ?? '');
    const pictureId = String(req.params.pictureId ?? '');
    const item = await service.get(id);
    if (!item) throw new NotFoundError(metadata.label, id);
    const subject = securityContext(req);
    await authorization.assertCan('read', subject, metadata.key, item);
    const stored = await service.readPictureItem(id, fieldKey, pictureId);
    if (!stored) {
      assertCurrent();
      res.sendStatus(404);
      return;
    }
    assertCurrent();
    res.set('Cache-Control', 'private, max-age=300');
    res.type(stored.picture.contentType);
    res.send(stored.bytes);
  });

  router.put('/:id/$pictures/:field', async (req, res) => {
    const id = String(req.params.id ?? '');
    const fieldKey = String(req.params.field ?? '');
    const item = await service.get(id);
    if (!item) throw new NotFoundError(metadata.label, id);
    const subject = securityContext(req);
    await authorization.assertCan('update', subject, metadata.key, item);

    if (req.body?.changed !== true) {
      sendCommand(res, 'Pictures unchanged.', sanitize(item, metadata));
      return;
    }

    const rawPictures = Array.isArray(req.body?.pictures) ? req.body.pictures : [];
    const pictures = rawPictures.map((value: unknown, index: number) => {
      const entry = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
      const existingId = String(entry.id ?? '').trim();
      if (existingId) return { id: existingId };

      const contentType = String(entry.contentType ?? '');
      if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(contentType)) {
        throw new ValidationAppError(
          `Unsupported picture content type at position ${index}.`,
          'Choose JPEG, PNG, WebP or GIF pictures.',
        );
      }
      const bytes = Buffer.from(String(entry.dataBase64 ?? ''), 'base64');
      if (!bytes.length || bytes.byteLength > 3_000_000) {
        throw new ValidationAppError(
          `Picture payload at position ${index} is ${bytes.byteLength} bytes.`,
          'One of the prepared pictures is too large or empty.',
        );
      }
      return {
        contentType:
          contentType as import('@manatos/shared/modern').SysBOPictureValue['contentType'],
        bytes,
      };
    });

    const actor = authenticatedAuditActor(subject.userId, subject.userName);
    const updated = await service.replacePictureItems(id, fieldKey, pictures, actor);
    sendCommand(res, 'Pictures replaced successfully.', sanitize(updated, metadata));
  });

  /**
   * Read one BO entry by its generated GUID.
   */
  router.get('/:id', async (req, res) => {
    const assertCurrent = beginRead(req);
    /*
     * Express 5 types route parameters conservatively as potentially
     * string | string[] | undefined.
     *
     * Our API contract requires exactly one string GUID, so normalize
     * the route value here at the HTTP boundary.
     */
    const id = String(req.params.id ?? '');

    await operationContext.runRoot(
      `Read ${metadata.label}`,

      async (scope) => {
        scope.comment('id', id);

        const item = await service.get(id);

        if (!item) {
          throw new NotFoundError(metadata.label, id);
        }

        const subject = securityContext(req);
        await authorization.assertCan('read', subject, metadata.key, item);

        const safeRecord = sanitize(item, metadata);
        const revision = service.savingRevision(safeRecord);
        const record = { ...safeRecord };
        const references = await readReferences(
          [{ source: item, record }],
          subject,
          'entry',
          req.query.includeReferences === 'true',
        );
        const variant = readImageVariant(req.query.variant);
        if (req.query.variant !== undefined && variant === null)
          throw new ValidationAppError(
            'Invalid image variant.',
            'Use none, thumbnail or original.',
          );
        const imageVariants =
          variant === null
            ? undefined
            : imageVariantMap(variant, metadata.key, [record], references ?? {});
        const relatedCollections =
          req.query.includeRelated === undefined
            ? undefined
            : await resolveRelatedCollections(
                metadata.key,
                item as unknown as Record<string, unknown>,
                apiContextRuntime.entityUIMetadata(metadata.key) ?? undefined,
                req.query.includeRelated,
                relatedReaders ?? new Map(),
                subject,
                referenceReader
                  ? (entityKey, rows) =>
                      resolveEntityReferences(
                        entityKey,
                        rows,
                        subject,
                        authorization,
                        referenceReader,
                        readBridgeTarget,
                      )
                  : undefined,
                authorization,
                referenceReader,
                readBridgeTarget,
              );
        const ownedRecords =
          req.query.includeOwned === 'true' ? await readOwnedRecords(subject, item) : undefined;
        if ((relatedCollections || ownedRecords) && service.savingRevision(safeRecord) !== revision)
          throw new ConflictError(
            'RECORD_LOAD_REVISION_CONFLICT',
            'Related records changed during loading.',
            'Reload the record.',
          );
        // Preserve ordinary GET shape. Bound the actual serialized Rich GET
        // envelope, including the record, reference catalogues and variants.
        const payload = {
          ...record,
          [RECORD_SAVING_REVISION]: revision,
          ...(relatedCollections ? { relatedCollections } : {}),
          ...(ownedRecords && Object.keys(ownedRecords).length ? { ownedRecords } : {}),
          ...(references ? { references } : {}),
          ...(imageVariants ? { imageVariants } : {}),
        };
        if (
          (relatedCollections || ownedRecords) &&
          !fitRichResponseBudget(payload, relatedCollections ?? {}, ownedRecords)
        ) {
          sendFailure(
            res,
            413,
            'RELATED_RESPONSE_TOO_LARGE',
            'Rich GET response is too large.',
            false,
          );
          return;
        }
        assertCurrent();
        sendQuery(res, payload);
      },
    );
  });

  /** Independently retrieve one metadata-declared read-only Organization. */
  router.get('/:id/$organization/:tab', async (req, res) => {
    const assertCurrent = beginRead(req);
    const id = String(req.params.id ?? '');
    const view = req.query.view;
    const tab = String(req.params.tab ?? '');
    if (
      typeof view !== 'string' ||
      !/^[A-Za-z][A-Za-z0-9_-]*$/.test(view) ||
      !/^[A-Za-z][A-Za-z0-9_-]*$/.test(tab) ||
      !relationshipServices
    )
      throw new ValidationAppError('Invalid Organization request.');
    const item = await service.get(id);
    if (!item) throw new NotFoundError(metadata.label, id);
    const subject = securityContext(req);
    await authorization.assertCan('read', subject, metadata.key, item);
    const snapshot = await readOrganization(
      metadata.key,
      item,
      view,
      tab,
      subject,
      authorization,
      relationshipServices,
      referenceReader,
      readBridgeTarget,
    );
    assertCurrent();
    sendQuery(res, snapshot);
  });

  /** Independently read one complete related collection; reauthorize the owner. */
  router.get('/:id/$related/:collection', async (req, res) => {
    const assertCurrent = beginRead(req);
    if (req.query.cursor !== undefined)
      throw new ValidationAppError(
        'Related collection cursors are no longer supported.',
        'Refresh the collection.',
      );
    const id = String(req.params.id ?? '');
    const item = await service.get(id);
    if (!item) throw new NotFoundError(metadata.label, id);
    const subject = securityContext(req);
    await authorization.assertCan('read', subject, metadata.key, item);
    const related = await resolveRelatedCollections(
      metadata.key,
      item as unknown as Record<string, unknown>,
      apiContextRuntime.entityUIMetadata(metadata.key) ?? undefined,
      String(req.params.collection ?? ''),
      relatedReaders ?? new Map(),
      subject,
      referenceReader
        ? (entityKey, rows) =>
            resolveEntityReferences(
              entityKey,
              rows,
              subject,
              authorization,
              referenceReader,
              readBridgeTarget,
            )
        : undefined,
      authorization,
      referenceReader,
      readBridgeTarget,
    );
    assertCurrent();
    sendQuery(res, related[String(req.params.collection ?? '')]);
  });

  /**
   * Create one BO entry.
   */
  const createHandler: RequestHandler = async (req, res) => {
    await operationContext.runRoot(
      `Create ${metadata.label}`,

      async (scope) => {
        const subject = securityContext(req);
        await authorization.assertCan('create', subject, metadata.key);

        const changes = (req.body ?? {}) as Record<string, unknown>;
        assertNoOwnedRecordInputs(metadata, changes);
        await assertReadableReferenceTargets(subject, changes, {
          ...service.prepareCreateDraft(),
          ...changes,
        });
        const actor = authenticatedAuditActor(subject.userId, subject.userName);

        scope.comment('name', req.body?.name);

        /*
         * Some BOs need specialized creation logic.
         *
         * For example, SysBOUser creation hashes a supplied password
         * before persistence.
         */
        const item = customCreate
          ? await customCreate(req.body ?? {}, actor)
          : await service.create(req.body, actor);

        sendCommand(
          res,
          `${metadata.label} '${item.name}' created successfully.`,
          sanitize(item, metadata),
          201,
        );
      },
    );
  };

  router.post('/', createHandler);

  /**
   * Atomically commit an owner-managed aggregate working set. The browser may
   * use temporary draft identities; the service resolves them transactionally.
   */
  router.post('/$aggregate-commit', async (req, res) => {
    if (customCreate || customUpdate) {
      throw new ValidationAppError(
        `${metadata.label} requires specialized persistence and cannot use the generic aggregate commit endpoint.`,
        'This entity does not support generic aggregate Commit.',
      );
    }
    const subject = securityContext(req);
    const entries: Record<string, unknown>[] = Array.isArray(req.body?.entries)
      ? req.body.entries.filter(
          (row: unknown): row is Record<string, unknown> =>
            Boolean(row) && typeof row === 'object' && !Array.isArray(row),
        )
      : [];
    const entriesOriginal: Record<string, unknown>[] = Array.isArray(req.body?.entriesOriginal)
      ? req.body.entriesOriginal.filter(
          (row: unknown): row is Record<string, unknown> =>
            Boolean(row) && typeof row === 'object' && !Array.isArray(row),
        )
      : [];
    const identityField = String(req.body?.identityField || 'id');
    const originalIds = new Set<string>(
      entriesOriginal.map((row) => String(row[identityField] ?? '')).filter(Boolean),
    );
    const currentIds = new Set<string>(
      entries.map((row) => String(row[identityField] ?? '')).filter(Boolean),
    );
    const unexpectedPersistedId = entries
      .map((row) => String(row[identityField] ?? ''))
      .find((id) => id && !id.startsWith('draft:') && !originalIds.has(id));
    if (unexpectedPersistedId) {
      throw new ValidationAppError(
        `Aggregate commit contains persisted id '${unexpectedPersistedId}' outside entriesOriginal.`,
        'The aggregate working set no longer matches its original baseline.',
      );
    }

    if (entries.some((row) => String(row[identityField] ?? '').startsWith('draft:'))) {
      await authorization.assertCan('create', subject, metadata.key);
    }
    for (const row of entries) {
      const id = String(row[identityField] ?? '');
      if (!id || id.startsWith('draft:') || !originalIds.has(id)) continue;
      const existing = await service.get(id);
      if (!existing) throw new NotFoundError(metadata.label, id);
      await authorization.assertCan('update', subject, metadata.key, existing);
    }
    for (const id of originalIds) {
      if (currentIds.has(id)) continue;
      const existing = await service.get(id);
      if (!existing) throw new NotFoundError(metadata.label, id);
      await authorization.assertCan('delete', subject, metadata.key, existing);
    }

    // Existing rows need only authorize newly changed reference values. Draft
    // identifiers are resolved and validated by the transactional service.
    const originals = new Map(
      entriesOriginal.map((row) => [String(row[identityField] ?? ''), row] as const),
    );
    for (const row of entries) {
      assertNoOwnedRecordInputs(metadata, row);
      const id = String(row[identityField] ?? '');
      const baseline = originals.get(id);
      const changed = Object.fromEntries(
        Object.entries(row).filter(
          ([key, value]) => !baseline || JSON.stringify(baseline[key]) !== JSON.stringify(value),
        ),
      );
      await assertReadableReferenceTargets(subject, changed, row, baseline);
    }
    const actor = authenticatedAuditActor(subject.userId, subject.userName);
    const result = await service.commitAggregate(
      { entries, entriesOriginal, identityField },
      actor,
      async (root) => {
        await authorization.assertCan('delete', subject, metadata.key, root);
        return authorization.creatorDeletionEffects(subject, metadata.key, root);
      },
      deletionAccess(subject),
    );
    sendCommand(res, `${metadata.label} aggregate committed successfully.`, {
      items: result.items.map((item) => sanitize(item, metadata)),
      idMap: result.idMap,
    });
  });

  /**
   * Shared implementation for PUT and PATCH.
   *
   * For the baseline both operations currently delegate to the same
   * partial-update service behavior.
   */
  const updateHandler: RequestHandler = async (req, res) => {
    const id = String(req.params.id ?? '');

    await operationContext.runRoot(
      `Update ${metadata.label}`,

      async (scope) => {
        const subject = securityContext(req);

        const existing = await service.get(id);

        if (!existing) {
          throw new NotFoundError(metadata.label, id);
        }

        const changes = (req.body ?? {}) as Record<string, unknown>;
        assertNoOwnedRecordInputs(metadata, changes);
        await assertUpdatePolicy(subject, existing, changes);
        await assertReadableReferenceTargets(
          subject,
          changes,
          { ...(existing as Record<string, unknown>), ...changes },
          existing as Record<string, unknown>,
        );
        const actor = authenticatedAuditActor(subject.userId, subject.userName);

        scope.addContext({
          id,
          name: req.body?.name,
        });

        const item = customUpdate
          ? await customUpdate(id, req.body ?? {}, actor)
          : await service.update(id, req.body, actor);

        sendCommand(
          res,
          `${metadata.label} '${item.name}' updated successfully.`,
          sanitize(item, metadata),
        );
      },
    );
  };

  router.put('/:id', updateHandler);

  router.patch('/:id', updateHandler);

  /**
   * Preview metadata-driven referential consequences without mutating data.
   * Interactive UIs can use this before confirmation; the server recalculates
   * the plan again when DELETE executes so stale client plans are never trusted.
   */
  router.get('/:id/$delete-impact', async (req, res) => {
    const assertCurrent = beginRead(req);
    const id = String(req.params.id ?? '');
    const existing = await service.get(id);
    if (!existing) throw new NotFoundError(metadata.label, id);

    const subject = securityContext(req);

    /*
     * Delete-impact is a preflight, not the mutation itself. A caller who may
     * read the record is allowed to discover whether deletion is available,
     * but relationship details are withheld when row-level delete
     * authorization fails. This prevents an edit/view page from failing merely
     * because a normally delete-capable role is forbidden to delete THIS row
     * (for example an Admin viewing their own SysBOUser).
     *
     * DELETE still performs the authoritative assertCan('delete') again.
     */
    await authorization.assertCan('read', subject, metadata.key, existing);
    const authorized = await authorization.can('delete', subject, metadata.key, existing);

    if (!authorized) {
      assertCurrent();
      sendQuery(res, {
        targetObjectKey: metadata.key,
        targetId: id,
        authorized: false,
        canExecute: false,
        requiresConfirmation: false,
        impacts: [],
      });
      return;
    }

    const predicates = new Map<string, (record: SysBOEntity) => boolean>();
    const impact = service.deleteImpact(id, (key, record) => {
      if (subject.role !== SysBOUserRole.Admin) return false;
      let predicate = predicates.get(key);
      if (!predicate) {
        predicate = authorization.readPredicate(subject, key);
        predicates.set(key, predicate);
      }
      return predicate(record);
    });
    // Only Administrators can inspect all dependent records of a given Entity.
    // Collection-level read permission is NOT sufficient to disclose counts.
    // Keep global execute/confirmation facts accurate; DELETE independently
    // enforces all relationship policies regardless of this preview.
    const visibleImpacts =
      subject.role === SysBOUserRole.Admin
        ? impact.impacts.filter((item) => apiContextRuntime.entityIsEffective(item.objectKey))
        : [];
    assertCurrent();
    sendQuery(res, { authorized: true, ...impact, impacts: visibleImpacts });
  });

  /**
   * Delete one BO entry.
   */
  router.delete(
    '/:id',

    async (req, res) => {
      const id = String(req.params.id ?? '');

      await operationContext.runRoot(
        `Delete ${metadata.label}`,

        async (scope) => {
          const subject = securityContext(req);

          const existing = await service.get(id);

          if (!existing) {
            throw new NotFoundError(metadata.label, id);
          }

          await authorization.assertCan('delete', subject, metadata.key, existing);

          const actor = authenticatedAuditActor(subject.userId, subject.userName);

          scope.addContext({
            id,
            deletedBy: actor.userName,
          });

          try {
            await service.delete(
              id,
              actor,
              async (root) => {
                await authorization.assertCan('delete', subject, metadata.key, root);
                return authorization.creatorDeletionEffects(subject, metadata.key, root);
              },
              deletionAccess(subject),
            );
          } catch (error) {
            // A non-Admin may delete an audit-related record without being
            // entitled to inspect the individual records blocking its deletion.
            if (
              subject.role !== SysBOUserRole.Admin &&
              error instanceof ConflictError &&
              error.code === 'DELETE_RESTRICTED_BY_RELATIONSHIP'
            ) {
              throw new ConflictError(
                error.code,
                'Deletion is restricted by related records.',
                'Deletion is restricted by related records.',
              );
            }
            throw error;
          }

          sendCommand(res, `${metadata.label} '${existing.name}' deleted successfully.`, { id });
        },
      );
    },
  );

  return router;
}

/**
 * Return the authenticated API subject attached by
 * requireAuthenticated middleware.
 */
function securityContext(req: Request) {
  if (!req.auth) {
    throw new AuthenticationError();
  }

  return req.auth;
}
