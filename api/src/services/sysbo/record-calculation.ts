import {
  compileExpression,
  evaluateExpressionAsyncScoped,
  expressionVariables,
  projectCalculatedRecord,
  type ExpressionEvaluationCaller,
  type SysBOEntity,
  type SysBOFieldMetadata,
  type SysBOMetadata,
} from '@manatos/shared/modern';
import {
  Ctx2,
  createCtx2ReadScopedEnvironment,
  type Ctx2Node,
  type CtxValue,
} from '@manatos/shared/context2';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import {
  API_CALCULATION_RECORD_KIND,
  isSensitiveContextKey,
} from '../../context/api-context-safety.js';

/** Shared by API projection, revision identity and client-query admission. */
export function isRecordScopedCalculation(field: SysBOFieldMetadata): boolean {
  return field.calculation?.scope === 'record' && field.calculation.persisted !== true;
}

type Fields = Readonly<Record<string, SysBOFieldMetadata>>;
type RecordValue = Readonly<Record<string, unknown>>;

type FieldPlan = Readonly<{
  field: SysBOFieldMetadata;
  inputs: readonly SysBOFieldMetadata[];
}>;

type NativeEvaluator = (
  expression: string,
  scope: Ctx2Node,
  caller: ExpressionEvaluationCaller,
) => Promise<unknown>;

function readableField(field: SysBOFieldMetadata): boolean {
  return !field.sensitive && !isSensitiveContextKey(field.key);
}

function supportedScalar(field: SysBOFieldMetadata): boolean {
  return field.type === 'number' || field.type === 'string' || field.type === 'boolean';
}

/** Initial API capability boundary: pure expressions over declared local scalar Fields. */
function preparePlan(entityKey: string, fields: Fields, target: SysBOFieldMetadata): FieldPlan {
  const expression = target.calculation?.expression;
  if (
    !readableField(target) ||
    !supportedScalar(target) ||
    target.persistent !== false ||
    target.readOnly !== true ||
    fields[target.key] !== target ||
    typeof expression !== 'string' ||
    !expression.trim()
  ) {
    throw new Error(`Invalid API record calculation: ${entityKey}.${target.key}`);
  }

  const compiled = compileExpression(expression);
  if (compiled.requiredCapabilities.some((capability) => capability !== 'pure')) {
    throw new Error(`Unsupported API record calculation capability: ${entityKey}.${target.key}`);
  }

  const inputs = new Map<string, SysBOFieldMetadata>();
  for (const variable of expressionVariables(compiled)) {
    const key = variable.members[0];
    if (
      variable.absolute ||
      variable.members.length !== 1 ||
      typeof key !== 'string' ||
      key === 'ctx' ||
      key.startsWith('$') ||
      key.startsWith('#') ||
      !Object.hasOwn(fields, key)
    ) {
      throw new Error(`API record calculation requires a local Field: ${entityKey}.${target.key}`);
    }

    const input = fields[key]!;
    if (
      !readableField(input) ||
      !supportedScalar(input) ||
      (input.calculation &&
        input.calculation.persisted !== true &&
        !isRecordScopedCalculation(input))
    ) {
      throw new Error(`Unsupported API record calculation input: ${entityKey}.${key}`);
    }
    inputs.set(key, input);
  }
  return { field: target, inputs: [...inputs.values()] };
}

/** Validate only the scalar inputs/outputs admitted by the current feature.
 * This is not a second general Record Saving validator.
 */
function assertScalarValue(
  entityKey: string,
  field: SysBOFieldMetadata,
  value: unknown,
  output: boolean,
): void {
  if (value === undefined || value === null) {
    if (
      !field.required &&
      (output
        ? value === null && field.nullable === true
        : value === undefined || field.nullable !== false)
    ) {
      return;
    }
  } else if (
    (field.type === 'number' && typeof value === 'number' && Number.isFinite(value)) ||
    (field.type === 'string' && typeof value === 'string') ||
    (field.type === 'boolean' && typeof value === 'boolean')
  ) {
    return;
  }
  throw new Error(
    `Invalid API record calculation ${output ? 'output' : 'input'}: ${entityKey}.${field.key}`,
  );
}

function nativeFieldType(field: SysBOFieldMetadata): string {
  return field.type === 'enum' && field.enum ? `enum.${field.enum}` : field.type;
}

function populateRecord(
  owner: Ctx2Node,
  fields: Fields,
  source: RecordValue,
  plans: readonly FieldPlan[],
): void {
  const targets = new Set(plans.map(({ field }) => field.key));
  const needed = new Set(targets);
  for (const { inputs } of plans) {
    for (const input of inputs) needed.add(input.key);
  }

  owner.mutate('consolidated', () => {
    owner.reconcile({});
    for (const field of Object.values(fields)) {
      if (!readableField(field)) continue;
      if (!Object.hasOwn(source, field.key) && !needed.has(field.key)) continue;

      // A projection output is recalculated, never taken from an old record.
      const value = targets.has(field.key) ? undefined : source[field.key];
      const node = owner.addChild(field.key, undefined, nativeFieldType(field), 'field');
      node.reconcile(value as CtxValue, Array.isArray(value) ? field.collectionKey : undefined);
    }
  });
}

async function projectInNativeScope<T extends SysBOEntity>(
  owner: Ctx2Node,
  metadata: SysBOMetadata<T>,
  source: T,
  plans: readonly FieldPlan[],
  evaluate: NativeEvaluator,
): Promise<T> {
  const record = source as unknown as RecordValue;
  const scope = owner.addChild('record', undefined, null, API_CALCULATION_RECORD_KIND);
  try {
    populateRecord(scope, metadata.fieldDefinition, record, plans);
    const byKey = new Map(plans.map((plan) => [plan.field.key, plan] as const));
    const completed = new Set<string>();

    const result = await projectCalculatedRecord(
      record,
      plans.map(({ field }) => field),
      async (expression, step) => {
        const plan = byKey.get(step.field.key)!;
        for (const input of plan.inputs) {
          // The existing Shared orchestrator owns ordering. Never silently
          // fall back to a stale value when a calculated dependency is unresolved.
          if (byKey.has(input.key) && !completed.has(input.key)) {
            throw new Error(
              `Unresolved API record calculation dependency: ${metadata.key}.${input.key}`,
            );
          }
          const node = scope.getChild(input.key);
          if (!node) throw new Error(`Missing native API record Field: ${input.key}`);
          assertScalarValue(metadata.key, input, node.snapshotValue(), false);
        }

        const target = scope.getChild(plan.field.key);
        if (!target) throw new Error(`Missing native API calculation output: ${plan.field.key}`);
        const value = await evaluate(expression, scope, {
          source: 'calculated-field',
          sourcePath: `fieldDefinition.${plan.field.key}.calculation`,
          targetPath: target.getPath(),
          purpose: 'Project record-scoped calculation',
        });
        assertScalarValue(metadata.key, plan.field, value, true);

        // Only native nodes provide expression values. The Shared projection
        // assembles the detached result using this exact published value.
        target.reconcile(value as CtxValue);
        completed.add(plan.field.key);
        return value;
      },
      { strict: true },
    );

    return result as unknown as T;
  } finally {
    // Deletion is safe when an interrupted API request has already retired
    // this node. The owner itself is disposed by runLevel().
    scope.delete();
  }
}

/** Read-only projection, independent of the physical storage adapter. */
export async function projectRecordScopedCalculations<T extends SysBOEntity>(
  metadata: SysBOMetadata<T>,
  record: T,
): Promise<T> {
  const targets = Object.values(metadata.fieldDefinition).filter(isRecordScopedCalculation);
  if (!targets.length) return record;

  const plans = targets.map((field) => preparePlan(metadata.key, metadata.fieldDefinition, field));

  // An expired request still has ALS ownership; do not treat it as background.
  if (apiContextRuntime.hasRequestExecutionScope()) {
    return apiContextRuntime.runLevel(
      {
        name: `RECORD CALCULATION · ${metadata.key}`,
        resources: { entityKey: metadata.key, recordId: record.id },
      },
      (level) =>
        projectInNativeScope(level, metadata, record, plans, (expression, scope, caller) =>
          apiContextRuntime.evaluateExpressionAsync(expression, scope, caller, {
            relativeScopeOnly: true,
          }),
        ),
    );
  }

  // The admitted pure local expressions need no synthetic request or user.
  const context = new Ctx2();
  const root = context.getRoot();
  const environment = createCtx2ReadScopedEnvironment();
  return projectInNativeScope(root, metadata, record, plans, (expression, scope, caller) =>
    evaluateExpressionAsyncScoped(
      expression,
      { owner: 'api-record-calculation', root, scope, capabilities: ['pure'] },
      caller,
      { environment, relativeScopeOnly: true },
    ),
  );
}
