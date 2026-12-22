import type { SysBOEntity } from '../../domain/entities.js';
import { ExpressionEvaluationError } from '../../expressions/diagnostics.js';
import { expressionFunctions } from '../../expressions/functions/registry.js';
import { compileExpression } from '../../expressions/parser.js';
import { expressionVariables } from '../../expressions/variable-analysis.js';
import type { OperandMemberProvenance } from '../../expressions/operand-preparation.js';
import type { ExpressionRelatedFieldResolver } from '../../expressions/types.js';
import { relationshipForField } from './relationships.js';
import type { SysBOMetadata } from './types.js';

type EntityMetadata = Pick<SysBOMetadata<SysBOEntity>, 'key' | 'fieldDefinition' | 'relationships'>;
type FieldIdentity = Readonly<{ entityKey: string; field: string }>;

/** Persisted record formulas have a lexical record owner. Collect the canonical
 * entity dependencies of their direct Field reference chains without evaluation. */
export function persistedRelatedEntryDependencies(
  metadata: EntityMetadata,
  metadataFor: (key: string) => EntityMetadata | undefined,
): ReadonlySet<string> {
  const dependencies = new Set<string>();
  for (const field of Object.values(metadata.fieldDefinition)) {
    if (!field.calculation?.persisted) continue;
    expressionVariables(
      compileExpression(field.calculation.expression),
      undefined,
      ({ source, steps }) => {
        const members = source.members;
        const first =
          members[0] === 'fields' && members.length === 2
            ? members[1]
            : members.length === 1
              ? members[0]
              : undefined;
        if (source.absolute || typeof first !== 'string')
          throw new ExpressionEvaluationError(
            'Persisted related-entry calculation requires a declared record Field as its source.',
          );
        let owner = metadata;
        let member = first;
        for (const step of steps) {
          const key = relatedEntryTarget(owner, member, metadataFor);
          const target = key && metadataFor(key);
          if (
            !key ||
            !target ||
            !target.fieldDefinition[step.field] ||
            target.fieldDefinition[step.field]?.sensitive
          )
            throw new ExpressionEvaluationError(
              `Invalid persisted related-entry relationship: ${owner.key}.${member}`,
            );
          dependencies.add(key);
          owner = target;
          member = step.field;
        }
      },
    );
  }
  return dependencies;
}

/** Resolve only scalar references whose canonical endpoint is the entry ID. */
export function relatedEntryTarget(
  metadata: EntityMetadata,
  field: string,
  metadataFor: (key: string) => EntityMetadata | undefined,
): string | undefined {
  const definition = metadata.fieldDefinition[field];
  if (definition?.type !== 'reference' || definition.sensitive) return undefined;
  const direct = relationshipForField(metadata, field)?.relationship;
  if (
    direct?.fields.length === 1 &&
    direct.references.fields.length === 1 &&
    direct.references.fields[0] === 'id'
  )
    return direct.references.objectKey;
  const inverse = definition.inverseRelationship;
  if (!inverse) return undefined;
  const source = metadataFor(inverse.objectKey)?.relationships?.[inverse.relationship];
  return source?.references.objectKey === metadata.key && source.cardinality === 'one-to-one'
    ? inverse.objectKey
    : undefined;
}

/** Entity-aware adapter for the schema-neutral evaluator. The owning environment
 * supplies the first Field's identity and effective metadata; subsequent hops
 * retain the canonical target Field identity without modifying record values. */
export function createRelatedFieldResolver(
  entityForMember: (member: OperandMemberProvenance) => string | undefined,
  metadataFor: (key: string) => EntityMetadata | undefined,
): ExpressionRelatedFieldResolver {
  return async (value, origin, field, execution) => {
    const source: FieldIdentity | undefined =
      origin.kind === 'related'
        ? (origin.provenance as FieldIdentity)
        : typeof origin.provenance.member === 'string'
          ? { entityKey: entityForMember(origin.provenance) ?? '', field: origin.provenance.member }
          : undefined;
    const metadata = source && metadataFor(source.entityKey);
    const targetKey = metadata && relatedEntryTarget(metadata, source.field, metadataFor);
    const target = targetKey && metadataFor(targetKey);
    const targetField =
      target && Object.hasOwn(target.fieldDefinition, field) && target.fieldDefinition[field];
    if (!targetKey || !targetField || targetField.sensitive)
      throw new ExpressionEvaluationError(
        'Related-entry navigation requires a declared reference and readable target Field.',
      );
    if (typeof value !== 'string' && typeof value !== 'number')
      throw new ExpressionEvaluationError('Related-entry navigation requires an entry identifier.');

    const args = [value, targetKey, field];
    let result: unknown;
    if (execution.capabilities.includes('entityResolver') && execution.entityResolver) {
      result = await expressionFunctions.ReadEntityField!.evaluateAsync!(args, {
        now: () => new Date(),
        owner: execution.owner,
        entityResolver: execution.entityResolver,
      });
    } else if (execution.capabilityDelegate?.capabilities.includes('entityResolver')) {
      result = await execution.capabilityDelegate.evaluateFunction({
        functionName: 'ReadEntityField',
        capability: 'entityResolver',
        args,
      });
    } else
      throw new ExpressionEvaluationError(
        'Related-entry navigation requires the entityResolver capability.',
      );
    return { value: result, provenance: { entityKey: targetKey, field } satisfies FieldIdentity };
  };
}
