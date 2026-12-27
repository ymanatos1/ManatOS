import {
  enumItemsForField,
  relationshipForField,
  type ManatOSObjectMetadata,
  type SysBOFieldMetadata,
} from '@manatos/shared/modern';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';
import { uiReferencePlatformExceptions } from '../list/ListSuperFilters.js';

/** Use the same candidate scope for the shortlist query and the List invocation. */
export function referenceCandidateFilter(
  targetKey: string,
  runtime: UiRuntimeCatalogue | undefined,
  relationshipPredicates: readonly string[],
  fieldPredicates: readonly string[] = [],
): string | undefined {
  const platform = uiReferencePlatformExceptions(targetKey, runtime);
  const predicates = [
    ...relationshipPredicates,
    ...(platform ? [`!(${platform.source})`] : []),
    ...fieldPredicates,
  ];
  return predicates.length > 1
    ? predicates.map((predicate) => `(${predicate})`).join(' && ')
    : predicates[0];
}

/** Resolve the existing relationship selection metadata in either direction. */
export function referenceSelectionRules(
  entity: ManatOSObjectMetadata<Record<string, unknown>>,
  fieldKey: string,
  target: ManatOSObjectMetadata<Record<string, unknown>>,
  record: Readonly<Record<string, unknown>>,
  runtime?: UiRuntimeCatalogue,
) {
  const sourceEntity = entity.key;
  const targetKey = target.key;
  const field = entity.fieldDefinition[fieldKey];
  const direct = relationshipForField(entity, fieldKey);
  const inverse = field?.inverseRelationship;
  const inverseRelationship = inverse && target.relationships?.[inverse.relationship];
  const selection =
    direct?.relationship.selection ??
    (inverseRelationship?.references.objectKey === sourceEntity
      ? inverseRelationship.selection
      : undefined);
  const sourceFilter =
    !direct && inverseRelationship?.references.objectKey === sourceEntity
      ? inverseRelationship.sourceFilterExpression
      : undefined;
  const predicates: string[] = [];
  if (sourceFilter) predicates.push(sourceFilter);
  if (selection?.filterExpression) predicates.push(selection.filterExpression);
  const enumItems = (definition: SysBOFieldMetadata | undefined) =>
    definition?.enum && runtime
      ? (runtime.enumItems(definition.enum) ?? [])
      : enumItemsForField(definition);
  const membership = (field: string, values: readonly unknown[]) =>
    values.length === 0
      ? 'false'
      : values.length === 1
        ? `${field} === ${JSON.stringify(values[0])}`
        : `${field} IN ${JSON.stringify(values)}`;
  const trait = selection?.filterEnumItemTrait;
  if (trait)
    predicates.push(
      membership(
        trait.field,
        enumItems(target.fieldDefinition[trait.field])
          .filter((item) => item[trait.trait] === true)
          .map((item) => item.value),
      ),
    );
  const types = selection?.targetTypesFromSourceEnum;
  if (types) {
    const allowed = enumItems(entity.fieldDefinition[types.sourceField]).find(
      (item) => String(item.value) === String(record[types.sourceField]),
    )?.[types.trait];
    if (allowed !== undefined)
      predicates.push(Array.isArray(allowed) ? membership(types.targetField, allowed) : 'false');
  }
  const unique = selection?.uniqueThrough;
  let linkedOwnerField: string | undefined;
  if (unique) {
    if (
      !direct &&
      unique.objectKey === targetKey &&
      inverseRelationship?.cardinality === 'one-to-one' &&
      inverseRelationship.fields.length === 1 &&
      inverseRelationship.fields[0] === unique.field &&
      inverseRelationship.references.fields[0] === 'id'
    ) {
      linkedOwnerField = unique.field;
    } else if (
      direct &&
      unique.objectKey === sourceEntity &&
      unique.field === fieldKey &&
      direct.relationship.cardinality === 'one-to-one' &&
      direct.relationship.fields.length === 1 &&
      direct.referencedField === 'id'
    ) {
      linkedOwnerField = Object.entries(target.fieldDefinition).find(
        ([, definition]) =>
          definition.type === 'reference' &&
          !definition.sensitive &&
          definition.inverseRelationship?.objectKey === sourceEntity &&
          definition.inverseRelationship.relationship === direct.relationshipKey,
      )?.[0];
    }
  }
  return {
    predicates,
    createRelated: selection?.createRelated,
    unique: !!unique,
    excludesCurrent: selection?.excludeCurrent === true && sourceEntity === targetKey,
    disabledReason(row: Readonly<Record<string, unknown>>, sourceId: string): string | undefined {
      if (
        selection?.excludeCurrent === true &&
        sourceEntity === targetKey &&
        String(row.id ?? '').toLowerCase() === sourceId.toLowerCase()
      )
        return 'current-record';
      if (!unique) return undefined;
      const linkedOwner = linkedOwnerField ? row[linkedOwnerField] : undefined;
      if (linkedOwner === undefined || (linkedOwner !== null && typeof linkedOwner !== 'string'))
        return 'catalogue-unavailable';
      if (linkedOwner && linkedOwner.toLowerCase() !== sourceId.toLowerCase())
        return 'already-linked';
      return undefined;
    },
  };
}
