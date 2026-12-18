/**
 * Step 12B — opt-in native CTX2 calculated-Field pilot.
 * Does NOT mount or mutate production EntryRuntime. The actual Field nodes are
 * the only record authority.
 */
import { compileExpression } from '../expressions/parser.js';
import { evaluateCompiledExpressionAsync } from '../expressions/evaluator-core.js';
import type {
  CompiledExpression,
  ExpressionExecutionContext,
  EntityResolver,
  ExpressionCapabilityDelegate,
} from '../expressions/types.js';
import type { SysBOFieldMetadata } from '../metadata/bo/types.js';
import { Ctx2Node, type Ctx2 } from './ctx2.js';
import { createCtx2ReadScopedEnvironment } from './ctx2-eval-environment.js';
import {
  observeCtx2AsyncDerivedNode,
  type Ctx2AsyncDerivedObserver,
  type Ctx2RecalculationCause,
} from './ctx2-propagation.js';

export type Ctx2EntryPilotMetadata = Readonly<{
  fieldDefinition: Readonly<Record<string, SysBOFieldMetadata>>;
}>;

export type Ctx2EntryCalculationPilotOptions = Readonly<{
  entityResolver?: EntityResolver;
  capabilityDelegate?: ExpressionCapabilityDelegate;
  /** Trusted consumer-bound lexical ASTs. Source must still equal declared
   * metadata; the caller may bind a name to an EXISTING physical CTX2 node,
   * but this pilot never creates a shadow value or evaluates a second graph. */
  preparedExpressions?: ReadonlyMap<string, CompiledExpression>;
  /** Presentation notification only; Step10 retains ALL calculation ownership. */
  onStatusChange?: () => void;
  /** Caller-owned input priority for explicitly approved reciprocal metadata.
   * Step10 remains the only event observer/evaluator/write authority. */
  acceptCause?: (target: string, cause: Ctx2RecalculationCause) => boolean;
}>;

export type Ctx2EntryCalculationPilot = Readonly<{
  isPending(): boolean;
  /** An isolated Save readiness analog, NOT production Entry saveReady. */
  isSaveBlocked(): boolean;
  getErrors(): ReadonlyMap<string, unknown>;
  isDisposed(): boolean;
  dispose(): void;
}>;

/** Inspect own data descriptors; reject accessor-based metadata. */
function ownValue(source: unknown, key: string): unknown {
  if (!source || typeof source !== 'object') throw new Error(`Invalid ${key} owner`);
  const descriptor = Object.getOwnPropertyDescriptor(source, key);
  if (!descriptor || !('value' in descriptor)) throw new Error(`Missing or accessor ${key}`);
  return descriptor.value;
}

function definition(metadata: Ctx2EntryPilotMetadata, field: string): SysBOFieldMetadata {
  const definitions = ownValue(metadata, 'fieldDefinition');
  if (!definitions || typeof definitions !== 'object' || !Object.hasOwn(definitions, field)) {
    throw new Error(`Unknown Entry Field metadata: ${field}`);
  }
  const result = ownValue(definitions, field);
  if (
    !result ||
    typeof result !== 'object' ||
    ownValue(result, 'key') !== field ||
    typeof ownValue(result, 'type') !== 'string'
  ) {
    throw new Error(`Invalid Entry Field metadata: ${field}`);
  }
  return result as SysBOFieldMetadata;
}

function expectedType(def: SysBOFieldMetadata): string {
  const type = ownValue(def, 'type');
  const enumProperty = Object.getOwnPropertyDescriptor(def, 'enum');
  if (enumProperty && !('value' in enumProperty)) throw new Error('Invalid Enum metadata accessor');
  const enumKey = enumProperty?.value;
  return type === 'enum' && typeof enumKey === 'string' && enumKey
    ? `enum.${enumKey}`
    : (type as string);
}

/** Validate physical owner identity, not an arbitrary same-Kind spoof. */
function liveCurrent(context: Ctx2, level: Ctx2Node): Ctx2Node {
  let levelPath: string;
  try {
    levelPath = level.getPath();
  } catch {
    throw new Error('Entry owner is detached or deleted');
  }
  if (level.getKind() !== 'ui-level' || context.getNode(levelPath) !== level) {
    throw new Error('Entry owner must be a live CTX2 UI level in this tree');
  }
  const ui = context.getRoot().getChild('ui');
  let at: Ctx2Node | null = level;
  while (at && at !== ui) {
    if (at.getKind() !== 'ui-level' || at.getName() !== 'level') {
      throw new Error('Entry owner must belong to the host UI chain');
    }
    at = at.getParent();
  }
  if (!ui || at !== ui) throw new Error('Entry owner must belong to the host UI chain');
  const data = level.getChild('data');
  const current = data?.getChild('current');
  if (
    data?.getKind() !== 'ui-data' ||
    data.getParent() !== level ||
    !current ||
    current.getParent() !== data ||
    current.getName() !== 'current' ||
    current.getValue() !== undefined
  ) {
    throw new Error('Entry requires a native current Field branch without a record mirror');
  }
  return current;
}

/**
 * Bind ONLY actual existing, metadata-typed output nodes. Step10 owns both
 * synchronous invalidation and stale-async publication; this pilot owns no
 * calculation schedule, CTX writes, or result subscription registry.
 */
export function mountCtx2EntryCalculatedFields(
  context: Ctx2,
  level: Ctx2Node,
  metadata: Ctx2EntryPilotMetadata,
  targets: readonly string[],
  options: Ctx2EntryCalculationPilotOptions = {},
): Ctx2EntryCalculationPilot {
  const current = liveCurrent(context, level);
  const prepared: { key: string; node: Ctx2Node; expression: CompiledExpression }[] = [];
  const seen = new Set<string>();
  for (const key of targets) {
    if (seen.has(key)) throw new Error(`Duplicate calculated Entry target: ${key}`);
    seen.add(key);
    const def = definition(metadata, key);
    const sensitive = Object.getOwnPropertyDescriptor(def, 'sensitive');
    if (sensitive && !('value' in sensitive))
      throw new Error('Invalid sensitive Field metadata accessor');
    if (sensitive?.value === true) {
      throw new Error(`Sensitive calculated Field is not supported: ${key}`);
    }
    const formula = ownValue(def, 'calculation');
    const expressionSource = ownValue(formula, 'expression');
    if (typeof expressionSource !== 'string' || !expressionSource.trim()) {
      throw new Error(`Invalid calculated Field expression: ${key}`);
    }
    const node = current.getChild(key);
    if (!node)
      throw new Error(`Missing calculated output Field (must be explicitly present): ${key}`);
    if (node.getKind() !== 'field' || node.getType() !== expectedType(def)) {
      throw new Error(`Calculated Field Type/Kind mismatch: ${key}`);
    }
    const expression = options.preparedExpressions?.get(key) ?? compileExpression(expressionSource);
    if (expression.source !== expressionSource) {
      throw new Error(`Prepared Entry expression does not match metadata: ${key}`);
    }
    if (
      context
        .subscriptionInfo(node.getPath())
        .some((item) => item.label === `ctx2-entry-step12b:${node.getPath()}`)
    ) {
      throw new Error(`Already mounted native calculated Field: ${key}`);
    }
    prepared.push({ key, node, expression });
  }
  const environment = createCtx2ReadScopedEnvironment(undefined, {
    owner: current,
    definitions: metadata.fieldDefinition,
  });
  const observers = new Map<string, Ctx2AsyncDerivedObserver>();
  const statusStops: Array<() => void> = [];
  let notificationQueued = false;
  const notifyStatus = (): void => {
    if (disposed || !options.onStatusChange || notificationQueued) return;
    notificationQueued = true;
    // Always observe AFTER synchronous CTX dependency invalidation. This is a
    // presentation notification, not another calculation or CTX write.
    queueMicrotask(() => {
      notificationQueued = false;
      if (!disposed)
        try {
          options.onStatusChange?.();
        } catch {
          /* A presentation failure cannot compromise the Step10 observer. */
        }
    });
  };
  const currentPath = current.getPath();
  const paths = new Map(prepared.map((item) => [item.key, item.node.getPath()]));
  let disposed = false;
  const ownerLive = (): boolean => {
    try {
      return context.getNode(currentPath) === current;
    } catch {
      return false;
    }
  };
  const retired = (): readonly string[] =>
    prepared
      .filter(
        ({ key, node }) =>
          observers.get(key)?.isDisposed() || context.getNode(paths.get(key)!) !== node,
      )
      .map((x) => x.key);
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    for (const stop of statusStops.splice(0))
      try {
        stop();
      } catch {
        /* Continue the observer teardown. */
      }
    for (const observer of observers.values()) observer.dispose();
    observers.clear();
  };
  try {
    for (const { key, node, expression } of prepared) {
      const path = node.getPath();
      const observer = observeCtx2AsyncDerivedNode(
        context,
        node,
        expression,
        () =>
          evaluateCompiledExpressionAsync(
            expression,
            {
              owner: 'ctx2-entry-step12b',
              root: context.getRoot(),
              scope: current,
              capabilities: options.entityResolver ? ['ctx', 'entityResolver'] : ['ctx'],
              ...(options.entityResolver ? { entityResolver: options.entityResolver } : {}),
              ...(options.capabilityDelegate
                ? { capabilityDelegate: options.capabilityDelegate }
                : {}),
            } satisfies ExpressionExecutionContext,
            {
              source: 'calculated-field',
              sourcePath: path,
              targetPath: path,
              purpose: 'Step12B native pilot',
            },
            { environment, relativeScopeOnly: true },
          ),
        {
          scope: current,
          structuralOutput: true,
          relativeScopeOnly: true,
          label: `ctx2-entry-step12b:${path}`,
          // Equal-value async completion emits no Field change. Step10 must
          // still acknowledge settlement so visible pending state can clear.
          ...(options.onStatusChange ? { onError: notifyStatus, onSettled: notifyStatus } : {}),
          ...(options.acceptCause
            ? { acceptCause: (cause: Ctx2RecalculationCause) => options.acceptCause!(key, cause) }
            : {}),
        },
      );
      observers.set(key, observer);
    }
    if (options.onStatusChange) {
      statusStops.push(
        current.subscribe('change', notifyStatus, {
          includeDescendants: true,
          label: 'ctx2-entry-step12b:status-source',
        }),
      );
      statusStops.push(
        current.subscribe('structure', notifyStatus, {
          includeDescendants: true,
          label: 'ctx2-entry-step12b:status-structure',
        }),
      );
    }
  } catch (error) {
    dispose();
    throw error;
  }
  return Object.freeze({
    isDisposed: () => disposed || !ownerLive(),
    isPending: () => !disposed && ownerLive() && [...observers.values()].some((x) => x.isPending()),
    isSaveBlocked: () =>
      !disposed &&
      ownerLive() &&
      (retired().length > 0 ||
        [...observers.values()].some((x) => x.isPending() || x.getLastError() != null)),
    getErrors: (): ReadonlyMap<string, unknown> => {
      const errors = new Map<string, unknown>();
      if (!disposed && ownerLive()) {
        for (const key of retired()) errors.set(key, new Error(`Calculated Field retired: ${key}`));
        for (const [key, observer] of observers) {
          if (!errors.has(key) && observer.getLastError() != null)
            errors.set(key, observer.getLastError());
        }
      }
      return errors;
    },
    dispose,
  });
}
