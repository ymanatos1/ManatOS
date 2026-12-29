import {
  ValidationAppError,
  declaredRelatedCollections,
  type OwnedRecordProjection,
  type SysBOEntity,
  type SysBOMetadata,
} from '@manatos/shared/modern';
import type {
  AuthorizationService,
  AuthorizationSubject,
} from '../../auth/authorization-service.js';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import { sanitize } from './public-record.js';
import { ownedRecordCollectionBindings } from './owned-record-ownership.js';
import type { ReferenceRecordReader } from './reference-resolution.js';
import {
  resolveRelatedCollections,
  type RelatedCollectionReader,
} from './related-collection-resolution.js';

interface OwnedRecordReadAccess {
  readonly authorization: AuthorizationService;
  readonly subject: AuthorizationSubject;
  readonly readers: ReadonlyMap<string, RelatedCollectionReader>;
  readonly readTarget?: ReferenceRecordReader;
  /** Present only when the same router admits the complete transactional writer. */
  readonly savingServices?: ReadonlyMap<string, unknown>;
  readonly resolveReferences?: (
    entityKey: string,
    rows: readonly Readonly<Record<string, unknown>>[],
  ) => Promise<Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>>;
}

/**
 * Expand effective privately owned relationships as part of the root Entry.
 * No independent target endpoint or caller-supplied target identity. Each
 * resource is either complete and authorized, known absent, or unavailable;
 * a partial member query never masquerades as an empty writable collection.
 */
export async function resolveOwnedRecords(
  ownerKey: string,
  owner: SysBOEntity | null,
  access: OwnedRecordReadAccess,
): Promise<Record<string, OwnedRecordProjection>> {
  const { authorization, subject, readers, readTarget, resolveReferences } = access;
  const assertCurrent = authorization.beginCommittedRead();
  const metadata = apiContextRuntime.entityMetadata(ownerKey) as SysBOMetadata<SysBOEntity> | null;
  const result: Record<string, OwnedRecordProjection> = Object.create(null);
  for (const [key, relationship] of Object.entries(metadata?.relationships ?? {})) {
    if (relationship.policies?.ownedRecord !== true) continue;
    const scope = await authorization.resolveOwnedRecordAccess(subject, ownerKey, key, owner);
    if (!scope) continue; // Dormant subsystem: absence of a resource is not a null FK.
    if (scope.status !== 'ready') {
      result[key] = { status: scope.status, writeAllowed: false };
      continue;
    }
    const { binding, targetId } = scope;
    const ui = apiContextRuntime.entityUIMetadata(binding.target.key);
    let collections: ReturnType<typeof ownedRecordCollectionBindings>;
    try {
      collections = ownedRecordCollectionBindings(
        binding,
        ui ? declaredRelatedCollections(ui) : new Map(),
      );
    } catch (error) {
      if (!(error instanceof ValidationAppError)) throw error;
      result[key] = { status: 'unavailable', writeAllowed: false };
      continue;
    }
    // A single presence toggle can remove the target and all children. Require
    // the complete editor's authority, including every supporting collection;
    // no partial write admission or independent grant is created here.
    const services = access.savingServices;
    let writeAllowed = !!(
      scope.mutationAllowed &&
      readTarget &&
      services?.has(ownerKey) &&
      services.has(binding.target.key)
    );
    if (writeAllowed)
      for (const child of collections.values()) {
        if (
          !services?.has(child.source.key) ||
          !readers.has(child.source.key) ||
          !authorization.ownerSupportingMutationAllowed(subject, child.source) ||
          !(await authorization.can('read', subject, child.source.key))
        ) {
          writeAllowed = false;
          break;
        }
      }
    if (targetId === null) {
      // The authorized root has no association; do not generate or persist
      // an ID merely to prepare an Entry or its initial create draft.
      result[key] = {
        status: 'ready',
        writeAllowed,
        record: null,
        relatedCollections: {},
      };
      continue;
    }
    const target = await readTarget?.(binding.target.key, targetId);
    if (!target || target.id !== targetId) {
      result[key] = { status: 'unavailable', writeAllowed: false };
      continue;
    }
    if (!(await authorization.can('read', subject, binding.target.key, target))) {
      result[key] = { status: 'forbidden', writeAllowed: false };
      continue;
    }
    // Use the ordinary authorized related reader and its bounds, but admit only
    // private child declarations belonging to this exact owned relationship.
    let related: Awaited<ReturnType<typeof resolveRelatedCollections>>;
    try {
      related = await resolveRelatedCollections(
        binding.target.key,
        target as unknown as Readonly<Record<string, unknown>>,
        ui ?? undefined,
        'all',
        readers,
        subject,
        resolveReferences,
        authorization,
        readTarget,
        undefined,
        binding,
      );
    } catch (error) {
      // Structural/member admission failures are resource-local. A committed
      // revision conflict is intentionally not swallowed.
      if (!(error instanceof ValidationAppError)) throw error;
      result[key] = { status: 'unavailable', writeAllowed: false };
      continue;
    }
    if (Object.values(related).some((collection) => !collection.complete || collection.error)) {
      result[key] = { status: 'unavailable', writeAllowed: false };
      continue;
    }
    result[key] = {
      status: 'ready',
      writeAllowed,
      record: sanitize(target, binding.target),
      relatedCollections: Object.fromEntries(
        Object.entries(related).map(([key, projection]) => [key, { ...projection, writeAllowed }]),
      ),
    };
  }
  assertCurrent();
  return result;
}
