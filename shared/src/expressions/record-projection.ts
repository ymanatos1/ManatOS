import { compileExpression } from './parser.js';
import type { ExpressionNode, ExpressionPathMember } from './types.js';

/**
 * Canonical ONCE-PER-FIELD materializer for record-shaped initialization.
 *
 * SETTLED MANATOS ARCHITECTURAL DECISION: reactive cascades use the FULL
 * original changed-variable CTX pathname (A -> B -> C -> A stops BEFORE A).
 * There is deliberately NO fixed-point retry, pass budget or general-purpose
 * cycle solver here. Initial materialization has no changed-variable event;
 * evaluate declared dependencies in deterministic order once, with the host's
 * existing mandatory/optional error handling. The UI/CTX runtime owns cascades.
 */
export interface CalculatedRecordProjectionField {
  readonly key: string;
  readonly calculation?: {
    readonly expression?: string;
  };
}

export interface CalculatedRecordProjectionStep {
  readonly field: CalculatedRecordProjectionField;
  readonly record: Readonly<Record<string, unknown>>;
}

export type CalculatedRecordProjectionEvaluator = (
  expression: string,
  step: CalculatedRecordProjectionStep,
) => unknown | Promise<unknown>;

export interface CalculatedRecordProjectionOptions {
  /** Optional diagnostic hook. A failed field remains at its previous value. */
  readonly onError?: (error: unknown, step: CalculatedRecordProjectionStep) => void;
  /** Fail a mandatory projection rather than accepting a partially calculated clean baseline. */
  readonly strict?: boolean;
}

function staticMember(member: ExpressionPathMember | undefined): string | number | null {
  if (typeof member === 'string' || typeof member === 'number') return member;
  if (member?.kind === 'resolved-path') return staticMember(member.member);
  return null;
}

/** Only ordering, not a second reactive dependency engine. Unavailable/dynamic
 * dependencies retain their original deterministic lexical position.
 */
function recordCalculationOrder(
  fields: readonly CalculatedRecordProjectionField[],
): readonly CalculatedRecordProjectionField[] {
  const keyed = new Map(fields.map((field) => [field.key, field] as const));
  const dependencies = new Map<string, Set<string>>();
  for (const field of fields) {
    const used = new Set<string>();
    const visit = (node: ExpressionNode): void => {
      switch (node.kind) {
        case 'related-entry':
          visit(node.source);
          break;
        case 'variable': {
          if (!node.absolute) {
            const first = staticMember(node.members[0]);
            const name = first === 'fields' ? staticMember(node.members[1]) : first;
            if (typeof name === 'string' && keyed.has(name) && name !== field.key) used.add(name);
          }
          for (const member of node.members)
            if (typeof member === 'object' && member.kind === 'dynamic-path')
              visit(member.expression);
          break;
        }
        case 'array':
          node.items.forEach(visit);
          break;
        case 'binary':
          visit(node.left);
          visit(node.right);
          break;
        case 'unary':
          visit(node.operand);
          break;
        case 'group':
          visit(node.expression);
          break;
        case 'conditional':
          visit(node.condition);
          visit(node.whenTrue);
          visit(node.whenFalse);
          break;
        case 'function':
          node.arguments.forEach(visit);
          break;
        case 'literal':
          break;
      }
    };
    try {
      visit(compileExpression(field.calculation!.expression!).ast);
    } catch {
      /* The evaluator applies the existing strict/optional error contract. */
    }
    dependencies.set(field.key, used);
  }

  const ordered: CalculatedRecordProjectionField[] = [];
  const remaining = new Set(keyed.keys());
  while (true) {
    const next = fields.find(
      (field) =>
        remaining.has(field.key) &&
        [...(dependencies.get(field.key) ?? [])].every((dependency) => !remaining.has(dependency)),
    );
    if (!next) break;
    ordered.push(next);
    remaining.delete(next.key);
  }
  // This is deterministic materialization, not a general graph-cycle solver.
  // Existing values remain the inputs for unresolved mutually dependent fields.
  for (const field of fields) if (remaining.has(field.key)) ordered.push(field);
  return ordered;
}

export async function projectCalculatedRecord<T extends Readonly<Record<string, unknown>>>(
  source: T,
  fields: readonly CalculatedRecordProjectionField[],
  evaluate: CalculatedRecordProjectionEvaluator,
  options: CalculatedRecordProjectionOptions = {},
): Promise<T> {
  const calculated = fields
    .filter(
      (field) => typeof field.key === 'string' && typeof field.calculation?.expression === 'string',
    )
    .sort((left, right) => left.key.localeCompare(right.key));
  if (!calculated.length) return source;

  const record: Record<string, unknown> = { ...source };
  for (const field of recordCalculationOrder(calculated)) {
    const step: CalculatedRecordProjectionStep = { field, record };
    try {
      const next = await evaluate(field.calculation!.expression!, step);
      // Semantic equality avoids false changes for structured values.
      if (!equivalentCalculatedValue(record[field.key], next)) record[field.key] = next;
    } catch (error) {
      options.onError?.(error, step);
      if (options.strict) throw error;
    }
  }
  return record as unknown as T;
}

/** EJS0-compatible semantic equality for CTX values. Object member ordering is
 * not meaningful, but arrays remain ordered and differences must not be lost
 * through JSON serialization (undefined, NaN, dates, etc.).
 */
export function equivalentCalculatedValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object')
    return false;
  if (left instanceof Date || right instanceof Date)
    return (
      left instanceof Date && right instanceof Date && Object.is(left.getTime(), right.getTime())
    );
  if (Array.isArray(left) || Array.isArray(right))
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => equivalentCalculatedValue(value, right[index]))
    );
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && equivalentCalculatedValue(a[key], b[key]))
  );
}
