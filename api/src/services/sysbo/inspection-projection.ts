import {
  isCanonicalGuidFieldValue,
  type SysBOEntity,
  type SysBOFieldMetadata,
  type SysBOMetadata,
} from '@manatos/shared/modern';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import type { ReferenceGroups } from './reference-resolution.js';

type FieldKey<T> = Extract<keyof T, string>;

export interface SysBOInspection<T extends SysBOEntity> {
  /** Entry-only text, projected into explicitly named generated fields. */
  readonly entryText?: Readonly<Partial<Record<FieldKey<T>, FieldKey<T>>>>;
  /** Link to a readable target using an internal source ID. */
  readonly links?: readonly {
    readonly field: FieldKey<T>;
    readonly idField: FieldKey<T>;
    readonly sourceField: FieldKey<T>;
    readonly entityKey: string;
  }[];
}

function inspectionField(field: SysBOFieldMetadata | undefined, type: 'string' | 'guid') {
  return (
    field?.type === type &&
    field.generated === true &&
    field.readOnly === true &&
    field.persistent === false &&
    field.sensitive !== true
  );
}

/** Enrich already-authorized public rows. Candidate link IDs only enter the
 * lookup input; publication requires a matching, authorized target projection. */
export async function expandSysBOInspection<T extends SysBOEntity>(
  metadata: SysBOMetadata<T>,
  inspection: SysBOInspection<T>,
  mode: 'list' | 'entry',
  rows: readonly { source: T; record: Record<string, unknown> }[],
  lookup?: (records: readonly Record<string, unknown>[]) => Promise<ReferenceGroups>,
): Promise<ReferenceGroups | undefined> {
  const effective = apiContextRuntime.entityMetadata(metadata.key) as SysBOMetadata<T> | null;
  const declaredText = Object.entries(inspection.entryText ?? {}) as [FieldKey<T>, FieldKey<T>][];
  const declaredLinks = inspection.links ?? [];
  const projectedFields = [
    ...declaredText.map(([field]) => ({ field, type: 'string' as const })),
    ...declaredLinks.map(({ idField }) => ({ field: idField, type: 'guid' as const })),
  ].filter(({ field, type }) => inspectionField(metadata.fieldDefinition[field], type));
  const eligible = (key: string, type: 'string' | 'guid') =>
    inspectionField(metadata.fieldDefinition[key], type) &&
    inspectionField(effective?.fieldDefinition[key], type);
  const overrides = apiContextRuntime.entityUIMetadata(metadata.key)?.record.fieldOverrides;
  const links = declaredLinks.filter(({ field, idField, entityKey }) => {
    const declared = overrides?.[field]?.presentation?.entryLink;
    return (
      !!lookup &&
      declared?.idField === idField &&
      declared.entityKey === entityKey &&
      eligible(idField, 'guid')
    );
  });
  const text = mode === 'entry' ? declaredText.filter(([field]) => eligible(field, 'string')) : [];
  const pending: {
    record: Record<string, unknown>;
    field: string;
    entityKey: string;
    id: string;
  }[] = [];
  const lookupRows = rows.map(({ source, record }) => {
    // Rebuild these synthetic fields from the current inspection rules even if a stored row
    // happens to contain values for them. Regular canonical fields remain untouched.
    for (const { field } of projectedFields) delete record[field];
    for (const [field, sourceField] of text) {
      const value = source[sourceField];
      if (record[field] === undefined && typeof value === 'string') record[field] = value;
    }
    if (!links.length) return record;
    const candidates = { ...record };
    for (const { idField, sourceField, entityKey } of links) {
      const id = source[sourceField];
      if (candidates[idField] !== undefined || !isCanonicalGuidFieldValue(id)) continue;
      candidates[idField] = id;
      pending.push({ record, field: idField, entityKey, id });
    }
    return candidates;
  });
  const references = await lookup?.(lookupRows);
  for (const { record, field, entityKey, id } of pending) {
    if (
      references?.[entityKey]?.some(
        (target) => typeof target.id === 'string' && target.id.toLowerCase() === id.toLowerCase(),
      )
    )
      record[field] = id;
  }
  return references;
}
