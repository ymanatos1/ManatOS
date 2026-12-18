import type { EvalValueDescription } from './eval-environment.js';

/**
 * The ONE built-in Field/pointer interpretation policy, shared by CTX and
 * record environments. Merely describing a Field never reads its materialized
 * value or evaluates its expression; only the eventual consumer does so.
 *
 * The broad own-`value` / string-`expression` recognition is intentional
 * compatibility for these two built-in environments. A custom environment
 * does NOT inherit it unless it explicitly delegates to this interpreter.
 */
export function describeBuiltinFieldValue(value: unknown, owner: unknown): EvalValueDescription {
  if (value === null || typeof value !== 'object') {
    return { kind: 'ordinary', value };
  }

  const field = value as { readonly expression?: unknown; readonly value?: unknown };
  const expression = field.expression;
  if (typeof expression === 'string') {
    return {
      kind: 'calculated',
      identity: field,
      expression,
      scope: owner,
      // The presence of an own materialized value can also change during a
      // nested calculation. Preserve the live check, not a descriptor snapshot.
      get hasMaterializedValue() {
        return Object.hasOwn(field, 'value');
      },
      // Read the SAME Field's latest materialization on active recursion.
      // A missing materialization anchors at null, not undefined.
      fallback: () => (Object.hasOwn(field, 'value') ? field.value : null),
    };
  }

  if (Object.hasOwn(field, 'value')) {
    return { kind: 'stored', readValue: () => field.value };
  }

  return { kind: 'ordinary', value };
}
