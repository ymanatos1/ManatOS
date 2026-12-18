import type {
  EvaluatedSemanticOperand,
  OperandPreparationRequest,
  OperandPreparationResult,
} from '../expressions/operand-preparation.js';
import {
  prepareEnumEqualityOperands,
  type EnumCatalogueEntry,
} from '../expressions/enum-operand-preparation.js';
import { resolveContextMember } from './manatos-context.js';
import { ExpressionEvaluationError } from '../expressions/diagnostics.js';

/** One owner supplies BOTH the live declarations and the registered catalogue. */
export interface CtxOperandPreparationContext {
  root(): unknown;
  declaredTypeOfPath(path: readonly (string | number)[]): string | undefined;
}

/**
 * Transitional legacy CTX adapter: preserve declared-route validation and
 * original raw-object catalogue ordering, without owning Enum comparison
 * semantics. That algorithm is shared with the native CTX2 environment.
 */
export function prepareCtxOperands(
  request: OperandPreparationRequest,
  ctx: CtxOperandPreparationContext,
): OperandPreparationResult {
  // A foreign evaluation root cannot borrow another tree's type declarations.
  // Fail BEFORE querying either tree's catalogue or semantic metadata.
  if (request.root !== ctx.root()) {
    throw new ExpressionEvaluationError(
      'CTX operand preparation root does not belong to its owning runtime.',
    );
  }
  return prepareEnumEqualityOperands(request, {
    enumTypeOf: (operand, cache) => declaredEnumType(operand, ctx, cache),
    enumValues: (type) => legacyEnumValues(request.root, type),
  });
}

/** Yield ONLY actually visited catalogue entries. Reading name on an unmatched
 * numeric code would trigger an unrelated getter in the legacy root. */
function legacyEnumValues(root: unknown, type: string): Iterable<EnumCatalogueEntry> | null {
  const enums = resolveContextMember(root, 'enums');
  const definition = resolveContextMember(enums, type.slice('enum.'.length));
  const values = resolveContextMember(definition, 'values');
  if (values === null || typeof values !== 'object' || Array.isArray(values)) return null;
  return (function* (): Generator<EnumCatalogueEntry> {
    for (const key of Object.keys(values)) {
      const item = (values as Record<string, unknown>)[key];
      if (item === null || typeof item !== 'object') continue;
      const descriptor = item as { readonly value?: unknown; readonly name?: unknown };
      yield {
        value: descriptor.value,
        name: () => (typeof descriptor.name === 'string' ? descriptor.name : key),
      };
    }
  })();
}

function declaredEnumType(
  operand: EvaluatedSemanticOperand,
  ctx: CtxOperandPreparationContext,
  cache?: Map<unknown, unknown>,
): string | undefined {
  const provenance = operand.provenance;
  if (!provenance || provenance.kind !== 'member') return undefined;
  if (cache?.has(provenance)) return cache.get(provenance) as string | undefined;
  const path = provenance.rootPath;
  // Never invent a route for an aliased or detached owner. Exact root path
  // provenance is established by the neutral resolver, not identity search.
  if (!path || path.length === 0 || path[path.length - 1] !== provenance.member) return undefined;

  // Preserve the exact authored route and native array-index compatibility.
  // Ambiguous physical provenance cannot borrow a producer-declared Type.
  const physicalPath = provenance.physicalRootPath;
  if (
    physicalPath &&
    (physicalPath.length !== path.length ||
      physicalPath.some(
        (part, index) =>
          part !== path[index] && !(typeof part === 'number' && String(part) === path[index]),
      ))
  )
    return undefined;
  const type = ctx.declaredTypeOfPath(physicalPath ?? path);
  const enumType = type?.startsWith('enum.') ? type : undefined;
  cache?.set(provenance, enumType);
  return enumType;
}
