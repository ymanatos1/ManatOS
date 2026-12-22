import {
  evaluateExpressionAsyncScoped as evaluateExpressionAsync,
  recordEvalEnvironment,
  projectCalculatedRecord,
  createRelatedFieldResolver,
  allSysBOMetadata,
  type EntityResolver,
  type SysBOEntity,
  type SysBOMetadata,
} from '@manatos/shared/modern';

import { apiContextRuntime } from '../context/api-context-runtime.js';

function calculationFields<T extends SysBOEntity>(
  metadata: SysBOMetadata<T>,
  candidate: Readonly<Record<string, unknown>>,
): Record<string, { value: unknown }> {
  return Object.fromEntries(
    Object.keys(metadata.fieldDefinition).map((key) => [key, { value: candidate[key] }]),
  );
}

/**
 * Materialize metadata-declared persisted calculations with one invariant
 * evaluator path. When called inside an API request, every calculation owns a
 * nested CALCULATION CTX level beneath the current (normally STORAGE) level.
 * Bootstrap/background owners use the same explicit record environment.
 * A CTX CALCULATION level, when present, carries provenance only: it does not
 * grant the formula access to unrelated request branches.
 *
 * SETTLED MANATOS DECISION: originating FULL CTX pathname controls reactive
 * A->B->C->A propagation (A must never recalculate). Persisted record
 * initialization is NOT a change-event cascade: calculate dependencies ONCE
 * in the shared materializer, never with arbitrary convergence retries.
 */
export async function materializePersistedCalculations<T extends SysBOEntity>(
  metadata: SysBOMetadata<T>,
  record: T,
  entityResolver: EntityResolver,
): Promise<T> {
  const calculations = Object.entries(metadata.fieldDefinition)
    .filter(([, field]) => field.calculation?.persisted === true)
    .map(([key, field]) => [key, field.calculation!] as const);
  if (!calculations.length) return record;

  const catalogue = apiContextRuntime.hasSelectedRuntime()
    ? apiContextRuntime.defaultEvaluationRoot()
    : {};
  const result = await projectCalculatedRecord(
    record as unknown as Readonly<Record<string, unknown>>,
    calculations.map(([key, calculation]) => ({
      key,
      calculation: { expression: calculation.expression },
    })),
    async (expression, { field, record: candidate }) => {
      const fields = calculationFields(metadata, candidate);
      const caller = {
        source: 'calculated-field' as const,
        sourcePath: `fieldDefinition.${field.key}.calculation`,
        targetPath: field.key,
        purpose: 'materialize persisted calculated field before persistence',
      };

      const evaluate = () =>
        evaluateExpressionAsync(
          expression,
          {
            owner: 'api-storage',
            root: { ...catalogue, fields },
            scope: fields,
            capabilities: ['pure', 'clock', 'ctx', 'entityResolver'],
            entityResolver,
            relatedFieldResolver: createRelatedFieldResolver(
              (provenance) => (provenance.owner === fields ? metadata.key : undefined),
              (key) =>
                key === metadata.key
                  ? (metadata as unknown as SysBOMetadata<SysBOEntity>)
                  : apiContextRuntime.hasSelectedRuntime()
                    ? (apiContextRuntime.entityMetadata(key) as unknown as
                        SysBOMetadata<SysBOEntity> | undefined)
                    : (allSysBOMetadata[key as keyof typeof allSysBOMetadata] as
                        SysBOMetadata<SysBOEntity> | undefined),
            ),
          },
          caller,
          { environment: recordEvalEnvironment },
        );

      // Expired HTTP continuations must not silently run calculations as background.
      return apiContextRuntime.hasRequestExecutionScope()
        ? await apiContextRuntime.runLevel(
            {
              name: `CALCULATION · ${metadata.key}.${field.key}`,
              data: { current: candidate, fields },
              resources: { entityKey: metadata.key, fieldKey: field.key },
            },
            async () => evaluate(),
          )
        : await evaluate();
    },
    { strict: true },
  );
  return result as unknown as T;
}
