import { randomUUID } from 'node:crypto';

import {
  ConflictError,
  NotFoundError,
  type SysBOCreateInput,
  type SysBOEntity,
  type SysBOFieldMetadata,
  type SysBOMetadata,
  type SysBOUpdateInput,
  type CompiledExpression,
  evaluateCompiledExpressionScoped as evaluateCompiledExpression,
  recordEvalEnvironment,
} from '@manatos/shared/modern';

import { auditService, type AuditActor } from '../audit/audit-service.js';

/**
 * Standard query options supported by the current generic
 * in-memory repository.
 */
export interface ListQuery {
  page: number;
  pageSize: number;

  sort?: string;

  direction: 'asc' | 'desc';

  filters: Record<string, string>;

  /** Canonical exclusion predicate. When it evaluates true for a row, that row is omitted before filtering/sorting/paging. */
  listExceptions?: CompiledExpression;
}

/**
 * In-memory-only collection visibility filter.
 *
 * Authorization owns the policy. The repository owns the execution point so
 * authorization happens before user filtering, sorting and pagination.
 */
export type InMemoryListAuthorizationFilter<T extends SysBOEntity> = (
  items: readonly T[],
) => Promise<T[]> | T[];

/**
 * Generic paged result returned from repository list operations.
 */
export interface ListResult<T> {
  items: T[];

  total: number;

  page: number;
  pageSize: number;

  totalPages: number;
}

/**
 * Generic Map-backed repository for the current in-memory
 * storage provider.
 *
 * Records are keyed by their generated GUID.
 *
 * Unique constraints are derived from the injected canonical Entity metadata,
 * allowing the in-memory implementation to enforce the same
 * invariants that future SQL adapters should represent through
 * UNIQUE database constraints.
 */
export type InMemoryRecordPreparer<T extends SysBOEntity> = (record: T) => Promise<T> | T;

export class InMemoryRepository<T extends SysBOEntity> {
  constructor(
    private readonly source: Map<string, T> | (() => Map<string, T>),

    private readonly metadata: SysBOMetadata<T>,
  ) {}

  /** A long-lived repository resolves the owning datastore view per operation. */
  private get records(): Map<string, T> {
    return typeof this.source === 'function' ? this.source() : this.source;
  }

  /** Memory-bounded predicate traversal; the caller authorizes each matching row
   * before counting or retaining it for a related-collection page. */
  *matchingRelatedRecords(matches: (record: T) => boolean): Iterable<T> {
    for (const record of this.records.values()) if (matches(record)) yield record;
  }

  /** Exact predicate selection after the same record-level authorization used by List.
   * Adapters can push this predicate into SQL without changing the public reader. */
  async selectAuthorized(
    matches: (record: T) => boolean,
    authorizationFilter: InMemoryListAuthorizationFilter<T>,
  ): Promise<T[]> {
    const authorized = await authorizationFilter([...this.records.values()]);
    return authorized.filter(matches);
  }

  /**
   * Return a filtered, sorted and paginated collection.
   */
  async list(
    query: ListQuery,
    authorizationFilter?: InMemoryListAuthorizationFilter<T>,
    queryMetadata: SysBOMetadata<T> = this.metadata,
    projectQueryRecord?: (record: T) => T,
  ): Promise<ListResult<T>> {
    let items = [...this.records.values()];

    /*
     * Apply authorization first. This keeps paging totals based only on rows
     * the caller may see and prevents client filters from probing hidden rows.
     */
    if (authorizationFilter) {
      items = await authorizationFilter(items);
    }
    // Compose effective stored fields only after record authorization, before
    // client filtering/sorting/paging. Never alter the stored record itself.
    const originals = projectQueryRecord ? new Map<T, T>() : undefined;
    if (projectQueryRecord) {
      items = items.map((item) => {
        const projected = projectQueryRecord(item);
        if (projected !== item) originals?.set(projected, item);
        return projected;
      });
    }

    /*
     * Apply caller-supplied list exceptions before ordinary filtering, sorting
     * and paging. The compiled predicate AST is storage-neutral within the API runtime: the in-memory adapter
     * evaluates it directly today; a future RDBMS adapter can translate the
     * same AST into a parameterized SQL WHERE predicate. True means EXCLUDE.
     */
    if (query.listExceptions) {
      const compiled = query.listExceptions;
      items = items.filter(
        (item) =>
          evaluateCompiledExpression(
            compiled,
            item,
            item,
            {
              source: 'other',
              purpose: 'apply list exception predicate',
            },
            { environment: recordEvalEnvironment },
          ) !== true,
      );
    }

    /*
     * Apply all supplied filters using AND semantics.
     */
    for (const [field, value] of Object.entries(query.filters)) {
      if (!value) {
        continue;
      }

      const needle = normalize(value);

      items = items.filter((item) => {
        const raw = (item as unknown as Record<string, unknown>)[field];

        return normalize(String(raw ?? '')).includes(needle);
      });
    }

    /* Sort the authorized result before pagination. Creation order is the default;
     * every explicit sort uses id ASC to break ties consistently. */
    const field =
      query.sort && queryMetadata.fieldDefinition[query.sort] ? query.sort : 'createdAt';
    const compare = (left: unknown, right: unknown): number =>
      String(left ?? '').localeCompare(String(right ?? ''), undefined, {
        numeric: true,
        sensitivity: 'base',
      });
    items.sort((leftItem, rightItem) => {
      const left = leftItem as unknown as Record<string, unknown>;
      const right = rightItem as unknown as Record<string, unknown>;
      const primary = compare(left[field], right[field]);
      if (primary) return query.sort && query.direction === 'desc' ? -primary : primary;
      return String(left.id ?? '').localeCompare(String(right.id ?? ''));
    });

    const total = items.length;

    const totalPages = Math.max(
      1,

      Math.ceil(total / query.pageSize),
    );

    const page = Math.min(
      Math.max(1, query.page),

      totalPages,
    );

    const start = (page - 1) * query.pageSize;

    return {
      items: items.slice(start, start + query.pageSize).map((item) => originals?.get(item) ?? item),

      total,

      page,

      pageSize: query.pageSize,

      totalPages,
    };
  }

  /**
   * Retrieve one entry by generated GUID.
   */
  async getById(id: string): Promise<T | null> {
    return this.records.get(id) ?? null;
  }

  /**
   * Search a field declared unique in BO metadata.
   *
   * Matching is currently case-insensitive and whitespace-normalized.
   */
  async findByUnique(field: string, value: unknown): Promise<T | null> {
    return findUniqueValue(this.records.values(), field, value);
  }

  /**
   * Create and persist one in-memory record.
   *
   * The caller does not supply:
   *
   * - id
   * - platformId
   * - createdAt
   * - createdBy
   * - updatedAt
   * - updatedBy
   *
   * Those values belong to the storage provider.
   */
  async create(
    input: SysBOCreateInput<T>,
    actor: AuditActor,
    prepare?: InMemoryRecordPreparer<T>,
    // Only the owning Save transaction may defer a calculated unique value
    // until its authoritative physical result is materialized and checked.
    deferredUniqueFields: readonly string[] = [],
  ): Promise<T> {
    /*
     * Creation input is intentionally not a complete T yet.
     * ensureUnique() only needs a property bag, so no unsafe generic
     * Partial<T> assignment is required.
     */
    const audit = auditService.createStamp(
      actor,
      Object.hasOwn(this.metadata.fieldDefinition, 'updatedById'),
    );

    const candidate = {
      ...input,

      /*
       * The in-memory storage provider generates GUIDs itself.
       *
       * Future SQL providers may instead ask their database engine
       * to generate the GUID.
       */
      id: randomUUID(),

      ...audit,
    } as T;

    // Application/service infrastructure may materialize metadata-calculated fields
    // after provider-generated identity/audit values exist but before the record
    // is committed into the backing collection.
    const record = prepare ? await prepare(candidate) : candidate;

    this.ensureUnique(
      record as unknown as Record<string, unknown>,
      undefined,
      deferredUniqueFields,
    );
    this.records.set(record.id, record);

    return record;
  }

  /**
   * Update an existing record.
   */
  async update(
    id: string,
    changes: SysBOUpdateInput<T>,
    actor: AuditActor,
    prepare?: InMemoryRecordPreparer<T>,
    deferredUniqueFields: readonly string[] = [],
  ): Promise<T> {
    const existing = this.records.get(id);

    if (!existing) {
      throw new NotFoundError(this.metadata.label, id);
    }

    /*
     * This runtime filtering is intentional even though TypeScript also
     * excludes these fields.
     *
     * An HTTP caller can still send arbitrary JSON at runtime.
     */
    const safeChanges = {
      ...changes,
    } as Record<string, unknown>;

    delete safeChanges.id;
    delete safeChanges.platformId;

    delete safeChanges.createdAt;
    delete safeChanges.createdBy;
    delete safeChanges.createdById;

    delete safeChanges.updatedAt;
    delete safeChanges.updatedBy;
    delete safeChanges.updatedById;

    const audit = auditService.updateStamp(
      actor,
      Object.hasOwn(this.metadata.fieldDefinition, 'updatedById'),
    );

    const candidate = {
      ...existing,

      ...safeChanges,

      /*
       * Technical identity and creation audit are immutable.
       */
      id: existing.id,

      platformId: existing.platformId,

      createdAt: existing.createdAt,

      createdBy: existing.createdBy,

      ...audit,
    } as T;

    const prepared = prepare ? await prepare(candidate) : candidate;

    this.ensureUnique(prepared as unknown as Record<string, unknown>, id, deferredUniqueFields);

    this.records.set(id, prepared);

    return prepared;
  }

  /**
   * Delete by generated GUID.
   */
  async delete(id: string, actor: AuditActor): Promise<void> {
    const existing = this.records.get(id);

    if (!existing) {
      throw new NotFoundError(this.metadata.label, id);
    }

    await auditService.beforeDelete(actor, this.metadata.key, existing);

    this.records.delete(id);
  }

  /**
   * Return all current values.
   *
   * Primarily useful for internal services and bootstrap logic.
   */
  values(): T[] {
    return [...this.records.values()];
  }

  /**
   * Enforce all metadata-defined unique fields.
   *
   * This method deliberately accepts a property bag rather than
   * Partial<T>.
   *
   * During creation, the entity does not yet have generated fields such
   * as id/createdAt/updatedAt, and TypeScript cannot safely prove that
   * Omit<T, ...> is assignable to Partial<T> for every possible generic T.
   *
   * The uniqueness algorithm only needs named field values, so
   * Record<string, unknown> describes its real requirement accurately.
   */
  private ensureUnique(
    candidate: Record<string, unknown>,
    excludeId?: string,
    deferredUniqueFields: readonly string[] = [],
  ): void {
    for (const field of Object.values(this.metadata.fieldDefinition)) {
      if (deferredUniqueFields.includes(field.key)) continue;
      assertUniqueFieldValue(
        this.metadata.label,
        field,
        candidate[field.key],
        this.records.values(),
        excludeId,
      );
    }
  }
}

/** Shared lookup semantics for base storage and effective extension constraints. */
export function findUniqueValue<T>(
  records: Iterable<T>,
  field: string,
  value: unknown,
  excludeId?: string,
): T | null {
  const target = normalize(String(value ?? ''));
  for (const record of records) {
    const row = record as Readonly<Record<string, unknown>>;
    if (excludeId !== undefined && row.id === excludeId) continue;
    if (normalize(String(row[field] ?? '')) === target) return record;
  }
  return null;
}

/** Enforce the same business uniqueness rule on any physical/effective row set. */
export function assertUniqueFieldValue(
  entityLabel: string,
  field: SysBOFieldMetadata,
  value: unknown,
  records: Iterable<unknown>,
  excludeId?: string,
): void {
  if (!field.unique || field.generated || value === undefined || value === null || value === '')
    return;
  if (findUniqueValue(records, field.key, value, excludeId))
    throw new ConflictError(
      'DUPLICATE_BO_VALUE',
      `${entityLabel}.${field.key} '${String(value)}' already exists.`,
      `${field.label} '${String(value)}' is already in use. Please enter another value.`,
    );
}

/**
 * Canonical normalization used for case-insensitive uniqueness
 * and text matching.
 */
function normalize(value: string): string {
  return value.trim().toLocaleLowerCase();
}
