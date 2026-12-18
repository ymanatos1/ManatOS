import { evaluateExpression } from '../../expressions/evaluator-core.js';
import { recordEvalEnvironment } from '../../expressions/record-eval-environment.js';
import { createEnumsContext } from '../../context/root-context.js';
import { allManatOSObjectMetadata } from './registry.js';
import type { SysBOMetadata } from './types.js';
import { isCalendarDate } from '../../expressions/functions/registry.js';

/** One UI-neutral, ordered default policy for authorized drafts and actual creates.
 * Values already supplied by the caller take precedence. Evaluation occurs at
 * invocation time; persisted creation still revalidates and applies missing defaults.
 */
export function prepareSysBOCreateDefaults<T>(
  metadata: Pick<SysBOMetadata<T>, 'name' | 'fieldDefinition'>,
  input: Readonly<Record<string, unknown>> = {},
  evaluationRoot?: () => Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const current: Record<string, unknown> = { ...input };
  let root: Readonly<Record<string, unknown>> | undefined;
  const defaultsRoot = () =>
    (root ??= evaluationRoot?.() ?? {
      entities: Object.fromEntries(
        Object.values(allManatOSObjectMetadata).map((definition) => [
          definition.name,
          { key: definition.key, name: definition.name, metadata: definition },
        ]),
      ),
      enums: createEnumsContext(),
    });
  const initialization = { entityName: metadata.name, entry: { current } };
  const fields = Object.values(metadata.fieldDefinition).sort((a, b) => a.order - b.order);
  for (const field of fields) {
    if (!Object.prototype.hasOwnProperty.call(field, 'createDefaultValue')) continue;
    if (current[field.key] !== undefined) continue;
    const declaration = field.createDefaultValue;
    const value =
      declaration && typeof declaration === 'object' && 'expression' in declaration
        ? evaluateExpression(
            declaration.expression,
            defaultsRoot(),
            initialization,
            {
              source: 'other',
              purpose: `Initialize ${metadata.name}.${field.key}`,
              targetPath: `initialization.entry.current.${field.key}`,
            },
            { environment: recordEvalEnvironment },
          )
        : (declaration ?? null);
    if (value !== undefined) {
      // Defaults must materialize in their declared Field's canonical format.
      current[field.key] =
        field.type === 'date' && typeof value === 'string' && isCalendarDate(value)
          ? value.slice(0, 10)
          : value;
    }
  }
  return current;
}
