import {
  ExpressionEvaluationError,
  allSysBOMetadata,
  isPrivateOwnedRecordEntity,
  ownedRecordForeignKeys,
  type EntityResolver,
  type SysBOEntity,
  type SysBOMetadata,
} from '@manatos/shared/modern';

import type {
  AuthorizationService,
  AuthorizationSubject,
} from '../../auth/authorization-service.js';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import { projectRuntimeRecord } from '../sysbo/runtime-record-projection.js';

/**
 * Current adapter-backed implementation of the generic expression EntityResolver.
 *
 * The expression engine depends only on the shared EntityResolver contract. This
 * implementation happens to read the current Map-backed datastore; a future SQL
 * adapter can translate the same calls into indexed queries, batching or recursive
 * CTEs without changing expression functions such as TraverseEntity().
 *
 * Expression resolution deliberately exposes only canonical metadata-declared,
 * non-sensitive fields. This is an important capability boundary: a browser-owned
 * expression may delegate TraverseEntity() to the API, but that must never turn the
 * expression endpoint/CLI into a way to retrieve storage-only secrets such as a
 * password hash. Future calculations that genuinely require sensitive material must
 * receive a separate, explicitly privileged capability rather than weakening this
 * resolver contract.
 *
 * Cache lifetime is intentionally one resolver/evaluation request. Persisted data
 * is therefore never globally cached by the expression layer.
 */
export class DataStoreEntityResolver implements EntityResolver {
  private readonly cache = new Map<string, Readonly<Record<string, unknown>> | null>();

  constructor(
    private readonly store: InMemoryDataStore,
    private readonly authorization?: AuthorizationService,
    private readonly subject?: AuthorizationSubject,
    // Trusted persisted calculations may resolve effective extension and inverse
    // values. The public expression capability retains its existing read surface.
    private readonly effectiveRecord = false,
  ) {}

  async getById(entityKey: string, id: unknown): Promise<Readonly<Record<string, unknown>> | null> {
    const normalizedId = String(id ?? '');
    if (!entityKey || !normalizedId) return null;

    // Standalone trusted evaluation has no HTTP platform selection. Authenticated
    // API requests always use the selected physical CTX2 runtime instead.
    const metadata = (apiContextRuntime.hasRequestExecutionScope()
      ? apiContextRuntime.entityMetadata(entityKey)
      : allSysBOMetadata[
          entityKey as keyof typeof allSysBOMetadata
        ]) as unknown as SysBOMetadata<SysBOEntity> | null;

    // An authenticated browser expression must not bypass the owning Entry's
    // scoped read simply by naming a private Entity and its identifier.
    // Trusted server calculations continue to use their existing resolver.
    if (!metadata || (this.subject && isPrivateOwnedRecordEntity(entityKey))) {
      throw new ExpressionEvaluationError(
        `EntityResolver cannot resolve unknown or non-SysBO entity '${entityKey}'.`,
      );
    }

    const cacheKey = `${entityKey}:${normalizedId}`;
    if (this.cache.has(cacheKey)) return this.cache.get(cacheKey) ?? null;

    const collection = this.store.collectionForObjectKey(entityKey);
    const record = collection?.get(normalizedId) ?? null;

    if (record && this.authorization && this.subject) {
      await this.authorization.assertCan(
        'read',
        this.subject,
        entityKey,
        record as unknown as SysBOEntity,
      );
    }

    if (!record) {
      this.cache.set(cacheKey, null);
      return null;
    }

    const privateFields = this.subject
      ? ownedRecordForeignKeys(allSysBOMetadata[entityKey] ?? metadata)
      : new Set<string>();
    const readableKeys = new Set<string>([
      ...Object.entries(metadata.fieldDefinition)
        .filter(([key, field]) => field.sensitive !== true && !privateFields.has(key))
        .map(([key]) => key),
    ]);
    const source = this.effectiveRecord
      ? projectRuntimeRecord(this.store, entityKey, metadata.fieldDefinition, record)
      : record;
    const projected = Object.fromEntries(
      [...readableKeys]
        .filter((key) => Object.prototype.hasOwnProperty.call(source, key))
        .map((key) => [key, source[key]]),
    );

    this.cache.set(cacheKey, projected);
    return projected;
  }
}
