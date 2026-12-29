import {
  entryPresentationFieldKeys,
  relationshipForField,
  type ManatOSObjectMetadata,
  type SysBOEntity,
} from '@manatos/shared/modern';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import { referenceSourceApplies } from './reference-policy.js';
import type {
  AuthorizationService,
  AuthorizationSubject,
} from '../../auth/authorization-service.js';
import type { GenericSysBOService } from './generic-service.js';

export type ReferenceGroups = Record<string, Record<string, unknown>[]>;
export type ReferenceRecordReader = (entityKey: string, id: string) => Promise<SysBOEntity | null>;
export type ReferenceFieldsReader = (
  entityKey: string,
  fields: Readonly<Record<string, unknown>>,
  subject: AuthorizationSubject,
) => Promise<Readonly<Record<string, unknown>> | null>;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_REFERENCES = 500;

/** Single API-side reference expansion, always after the owner query has been authorized
 * and paged. No HTTP calls, recursive expansion, or foreign-entry disclosure.
 */
export async function resolveEntityReferences(
  entityKey: string,
  rows: readonly Readonly<Record<string, unknown>>[],
  subject: AuthorizationSubject,
  authorization: AuthorizationService,
  read: ReferenceRecordReader,
  readFields?: ReferenceFieldsReader,
): Promise<ReferenceGroups> {
  const source = apiContextRuntime.entityMetadata(entityKey) as unknown as ManatOSObjectMetadata<
    Record<string, unknown>
  > | null;
  if (!source) return Object.create(null);
  const jobs: { key: string; fields: Readonly<Record<string, unknown>>; id?: string }[] = [];
  const seen = new Set<string>();
  const enqueue = (key: string, fields: Readonly<Record<string, unknown>>): void => {
    const keys = Object.keys(fields);
    const id =
      keys.length === 1 && keys[0] === 'id' && typeof fields.id === 'string'
        ? fields.id
        : undefined;
    // Preserve the existing GUID-only ID reader; field-based lookups resolve
    // natural/composite keys through the same authorized reader as related lists.
    if (id ? !GUID.test(id) : !readFields) return;
    const normalized = id ? { id: id.toLowerCase() } : fields;
    const token = JSON.stringify([key, normalized]);
    if (seen.has(token)) return;
    seen.add(token);
    jobs.push({ key, fields: normalized, ...(id ? { id: id.toLowerCase() } : {}) });
  };

  // Read-only links can refer to an audit identity without treating that identity
  // as a persistent relationship with attach, reparent or delete semantics.
  const displayFields = apiContextRuntime.entityUIMetadata(entityKey)?.record.fieldOverrides;
  for (const field of Object.values(displayFields ?? {})) {
    const link = field.presentation?.entryLink;
    if (!link || !apiContextRuntime.entityMetadata(link.entityKey)) continue;
    for (const row of rows) {
      const id = row[link.idField];
      if (typeof id === 'string') enqueue(link.entityKey, { id });
    }
  }

  for (const [name, relationship] of Object.entries(source.relationships ?? {})) {
    if (
      relationship.policies?.ownedRecord === true ||
      relationship.fields.some((field) => source.fieldDefinition[field]?.sensitive) ||
      !apiContextRuntime.entityMetadata(relationship.references.objectKey)
    )
      continue;
    for (const row of rows) {
      if (!referenceSourceApplies(relationship, row, `${source.key}.${name}`)) continue;
      const values = relationship.fields.map((field) => row[field]);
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
      enqueue(
        relationship.references.objectKey,
        Object.fromEntries(
          relationship.references.fields.map((field, index) => [field, values[index]]),
        ),
      );
    }
  }
  // Retain legacy inverse-reference fields not owned by a local relationship.
  for (const [fieldKey, field] of Object.entries(source.fieldDefinition)) {
    if (
      field.type !== 'reference' ||
      field.sensitive ||
      !field.inverseRelationship ||
      relationshipForField(source, fieldKey) ||
      !apiContextRuntime.entityMetadata(field.inverseRelationship.objectKey)
    )
      continue;
    for (const row of rows) {
      const id = row[fieldKey];
      if (typeof id === 'string') enqueue(field.inverseRelationship.objectKey, { id });
    }
  }
  // Fail closed for unexpectedly large graphs, preserving the main List response.
  if (jobs.length > MAX_REFERENCES) return Object.create(null);
  const groups: ReferenceGroups = Object.create(null);
  for (const job of jobs) groups[job.key] ??= [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, jobs.length) }, async () => {
      while (next < jobs.length) {
        const job = jobs[next++]!;
        try {
          const record = job.id
            ? await read(job.key, job.id)
            : await readFields?.(job.key, job.fields, subject);
          if (
            !record ||
            !(await authorization.can('read', subject, job.key, record as SysBOEntity))
          )
            continue;
          const metadata = apiContextRuntime.entityMetadata(
            job.key,
          ) as unknown as ManatOSObjectMetadata<Record<string, unknown>> | null;
          if (!metadata) continue;
          const original = record as unknown as Readonly<Record<string, unknown>>;
          const projection: Record<string, unknown> = Object.create(null);
          for (const key of entryPresentationFieldKeys(metadata)) {
            if (Object.hasOwn(original, key)) projection[key] = original[key];
          }
          // The canonical resolver falls back to the first populated text field
          // when its configured name and primary identity are missing. Project
          // that one value only, rather than exposing every text attribute.
          if (
            original[metadata.primaryField] === null ||
            original[metadata.primaryField] === undefined ||
            original[metadata.primaryField] === ''
          ) {
            for (const [key] of Object.entries(metadata.fieldDefinition)
              .filter(([, field]) => field.type === 'string' && !field.sensitive)
              .sort((a, b) => a[1].order - b[1].order)) {
              const value = original[key];
              if (typeof value === 'string' && value.trim()) {
                projection[key] = value;
                break;
              }
            }
          }
          groups[job.key]!.push(projection);
        } catch {
          // An individual unavailable/failed/unauthorized reference remains Unknown.
          // Never reveal whether a missing target exists.
        }
      }
    }),
  );
  // Concurrent reads must not make CTX array order nondeterministic.
  for (const records of Object.values(groups))
    records.sort((left, right) => String(left.id ?? '').localeCompare(String(right.id ?? '')));
  return groups;
}

/** Factory closes over services, not HTTP. Caller owns the per-application registry. */
export function serviceReferenceReader(
  services: ReadonlyMap<string, GenericSysBOService<SysBOEntity>>,
): ReferenceRecordReader {
  return (key, id) => services.get(key)?.get(id) ?? Promise.resolve(null);
}
