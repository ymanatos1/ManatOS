import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

import {
  MANATOS_COMPANY,
  createRuntimeSemanticContext,
  createRuntimeUserContext,
  effectiveUserPermissions,
  type CompiledExpression,
  type ScopedExpressionEvaluationOptions,
  type ExpressionEvaluationCaller,
  type ManatOSRuntimeUserContext,
  type ManatOSUserPermissionsContext,
  type SysBOUserRole,
  type UiAuthenticationMethod,
  type SysBOUIMetadata,
  evaluateCompiledExpressionScoped as evaluateCompiledExpression,
  evaluateExpressionScoped as evaluateExpression,
  evaluateExpressionAsyncScoped as evaluateExpressionAsync,
} from '@manatos/shared/modern';
import {
  Ctx2,
  apiRuntimeBranchName,
  Ctx2Host,
  Ctx2Node,
  createCtx2ReadScopedEnvironment,
  observeCtx2ExpressionDependencies,
  type Ctx2DependencyOptions,
  type Ctx2DependencyObserver,
  type Ctx2DependencyPlan,
  type CtxChange,
  type CtxValue,
} from '@manatos/shared/context2';
import { API_CALCULATION_RECORD_KIND, isSensitiveContextKey } from './api-context-safety.js';

export interface ApiContextControl {
  readonly host: 'api';
  readonly kind: 'request' | 'operation';
  readonly id: string;
  readonly name: string;
  readonly method?: string;
  readonly path?: string;
}

/** A one-time diagnostic projection, never the authoritative API context. */
export interface ApiContextLevel {
  control: ApiContextControl;
  id: string;
  user?: ManatOSRuntimeUserContext | null;
  data?: Record<string, unknown>;
  resources?: Record<string, unknown>;
  state?: Record<string, unknown>;
  [key: `level-${string}`]: unknown;
}

/** An opaque ownership token always includes the actual original request node. */
export interface ApiRequestOwnership {
  readonly internalId: string;
  readonly requestNode: Ctx2Node;
  readonly callId: string;
}

interface ExecutionScope {
  readonly callId: string; // External correlation ID, never used as a tree key.
  readonly internalId: string;
  readonly requestNode: Ctx2Node;
  readonly levelNode: Ctx2Node;
  readonly diagnosticGroup?: string;
  readonly diagnosticLevelIds: readonly string[];
}

export interface ApiRequestContextInfo {
  readonly method: string;
  readonly path: string;
}

export interface ApiUserSubject {
  readonly authenticationMethod?: UiAuthenticationMethod | null;
  readonly userId: string;
  readonly userName: string;
  readonly role: SysBOUserRole;
  readonly permissions?: ManatOSUserPermissionsContext;
}

export interface ApiNestedLevelDefinition {
  readonly name: string;
  readonly data?: Record<string, unknown>;
  readonly resources?: Record<string, unknown>;
  readonly state?: Record<string, unknown>;
  /** Start a diagnostic subtree whose descendants inherit the same group. */
  readonly diagnosticGroup?: string;
}

export interface ApiRequestSnapshot {
  /** Externally visible correlation value; it need not be unique. */
  readonly callId: string;
  /** Internally generated, request-unique directory/collector ownership. */
  readonly internalId: string;
  readonly callPath: string;
  readonly levelPath: string;
  readonly context: ApiContextLevel;
}

export interface ApiLevelSnapshot extends ApiRequestSnapshot {
  readonly diagnosticGroup?: string;
  readonly diagnosticLevelIds: readonly string[];
}

export type ApiRequestSnapshotTarget = Omit<ApiRequestSnapshot, 'context'>;
export type ApiLevelSnapshotTarget = Omit<ApiLevelSnapshot, 'context'>;
export type ApiContextSnapshotConsumer = (context: ApiContextLevel) => void;

/** Select an interested sink before traversing the physical CTX. The returned
 * consumer receives a detached projection synchronously, before disposal. */
export interface ApiContextSnapshotCapture {
  prepareRequest(target: ApiRequestSnapshotTarget): ApiContextSnapshotConsumer | null;
  prepareLevel(target: ApiLevelSnapshotTarget): ApiContextSnapshotConsumer | null;
}

/** Inspectable API data is a bounded, safe projection, NOT raw input objects. */
const MAX_DIAGNOSTIC_DEPTH = 64;
const MAX_DIAGNOSTIC_NODES = 10_000;
const MAX_DIAGNOSTIC_ARRAY_LENGTH = 10_000;
const MAX_DIAGNOSTIC_PROPERTIES = 1_024;

type ProjectionBudget = { remaining: number };
const budget = (): ProjectionBudget => ({ remaining: MAX_DIAGNOSTIC_NODES });

/** Generate a detached snapshot from physical native nodes, retaining sparse
 * array length and custom enumerable named properties. No raw-node mirroring. */
function projectNode(node: Ctx2Node, depth = 0, limit = budget()): unknown {
  // The semantic record may still be live when a request closes during an
  // awaited calculation. Never export its contents as a diagnostic snapshot.
  if (node.getKind() === API_CALCULATION_RECORD_KIND) return '[Record calculation scope]';
  if (depth > MAX_DIAGNOSTIC_DEPTH || --limit.remaining < 0) return '[Truncated]';

  const children = node.getChildren();
  const own = node.getValue();
  const shape = node.getStructuralShape();
  if (
    (typeof shape === 'number' && shape > MAX_DIAGNOSTIC_ARRAY_LENGTH) ||
    (Array.isArray(own) && own.length > MAX_DIAGNOSTIC_ARRAY_LENGTH)
  )
    return '[Truncated Array]';
  if (!children.length) {
    if (shape !== undefined) return node.snapshotValue();
    if (Array.isArray(own)) return new Array(own.length);
    return own;
  }
  if (Array.isArray(own)) {
    const result: unknown[] = new Array(own.length);
    for (const child of children) {
      if (limit.remaining <= 0) {
        Object.defineProperty(result, '$truncated', { value: '[Truncated]', enumerable: true });
        break;
      }
      const key = child.getName();
      const value = projectNode(child, depth + 1, limit);
      if (typeof key === 'number') result[key] = value;
      else
        Object.defineProperty(result, String(key), {
          value,
          writable: true,
          enumerable: true,
          configurable: true,
        });
    }
    return result;
  }
  const result: Record<string, unknown> = Object.create(null);
  for (const child of children) {
    if (limit.remaining <= 0) {
      result['$truncated'] = '[Truncated]';
      break;
    }
    result[String(child.getName())] = projectNode(child, depth + 1, limit);
  }
  return result;
}

/** Read complete effective metadata from physical CTX2 nodes; diagnostic budgets do not apply. */
function catalogueNodeValue(node: Ctx2Node): unknown {
  const own = node.getValue();
  const children = node.getChildren();
  if (!children.length) return own;
  if (Array.isArray(own)) {
    const result: unknown[] = [];
    for (const child of children) {
      const key = child.getName();
      if (typeof key === 'number') result[key] = catalogueNodeValue(child);
      else
        Object.defineProperty(result, String(key), {
          value: catalogueNodeValue(child),
          enumerable: true,
          configurable: true,
          writable: true,
        });
    }
    return result;
  }
  const result: Record<string, unknown> = Object.create(null);
  for (const child of children) result[String(child.getName())] = catalogueNodeValue(child);
  return result;
}

function safeScalar(value: unknown): CtxValue {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    typeof value === 'bigint'
  ) {
    return value as CtxValue;
  }
  try {
    if (value instanceof Date) {
      const timestamp = Date.prototype.getTime.call(value);
      return Number.isNaN(timestamp) ? '[Invalid Date]' : new Date(timestamp).toISOString();
    }
    if (value instanceof Error) return '[Error]';
  } catch {
    return '[Unavailable]';
  }
  if (typeof value === 'function') return '[Function]';
  if (typeof value === 'symbol') return '[Symbol]';
  // Never retain an original opaque/Proxy/class reference inside inspectable CTX.
  return '[Opaque Object]';
}

/** Optional API diagnostic data is untrusted. Inspect all source descriptors
 * BEFORE publishing a native child; malformed Proxy traps become safe markers
 * but real CTX2 structural/id/control failures continue to propagate. */
function addValueChild(
  parent: Ctx2Node,
  key: string | number,
  value: unknown,
  ancestors: Set<object> = new Set(),
  depth = 0,
  limit = budget(),
): Ctx2Node {
  if (typeof key === 'string' && isSensitiveContextKey(key)) {
    return parent.addChild(key, '[REDACTED]');
  }
  if (depth > MAX_DIAGNOSTIC_DEPTH || --limit.remaining < 0)
    return parent.addChild(key, '[Truncated]');
  const object = value !== null && typeof value === 'object' ? value : null;
  if (!object) return parent.addChild(key, safeScalar(value));

  let array: boolean;
  let plain: boolean;
  let length = 0;
  const descriptors: Array<[string, PropertyDescriptor]> = [];
  let tooManyProperties = false;
  try {
    array = Array.isArray(object);
    const prototype = array ? null : Object.getPrototypeOf(object);
    plain = array || prototype === Object.prototype || prototype === null;
    if (array) {
      const arrayLength = Reflect.getOwnPropertyDescriptor(object, 'length')?.value;
      if (!Number.isSafeInteger(arrayLength) || arrayLength < 0) {
        throw new Error('Unavailable diagnostic array length');
      }
      length = arrayLength as number;
    }
    if (plain && length <= MAX_DIAGNOSTIC_ARRAY_LENGTH) {
      // Reflect.ownKeys makes the key list once. Never materialize an
      // unbounded descriptor map or call untrusted getters.
      const keys = Reflect.ownKeys(object);
      tooManyProperties = keys.length > MAX_DIAGNOSTIC_PROPERTIES + (array ? 1 : 0);
      if (!tooManyProperties) {
        for (const name of keys) {
          if (typeof name !== 'string') continue;
          const descriptor = Reflect.getOwnPropertyDescriptor(object, name);
          if (descriptor) descriptors.push([name, descriptor]);
        }
      }
    }
  } catch {
    return parent.addChild(key, '[Unavailable]');
  }
  if (!plain) return parent.addChild(key, safeScalar(value));
  if (ancestors.has(object)) return parent.addChild(key, '[Circular]');
  if (array && length > MAX_DIAGNOSTIC_ARRAY_LENGTH)
    return parent.addChild(key, '[Truncated Array]');
  if (tooManyProperties) return parent.addChild(key, '[Truncated Object]');

  const node = parent.addChild(key, array ? new Array(length) : {});
  ancestors.add(object);
  try {
    for (const [raw, descriptor] of descriptors) {
      if (!descriptor.enumerable) continue;
      const numeric =
        array && /^(0|[1-9][0-9]*)$/.test(raw) && Number(raw) < 4294967295 ? Number(raw) : null;
      const childKey: string | number = numeric === null ? raw : numeric;
      if (typeof childKey === 'number' && childKey >= MAX_DIAGNOSTIC_ARRAY_LENGTH) continue;
      addValueChild(
        node,
        childKey,
        'value' in descriptor ? descriptor.value : '[Accessor]',
        ancestors,
        depth + 1,
        limit,
      );
    }
  } finally {
    ancestors.delete(object);
  }
  return node;
}

/** One native CTX2 tree, owned by the API. No raw-object shadow root. */
export class ApiContextRuntime {
  private readonly execution = new AsyncLocalStorage<ExecutionScope>();
  private readonly host: Ctx2Host;
  private readonly effectivePlatformRuntimes = new Map<string | null, Ctx2Node>();
  // Only sessions with policy deltas need their original immutable input retained.
  private readonly permissionDefaults = new WeakMap<Ctx2Node, ManatOSUserPermissionsContext>();
  private snapshotCapture: ApiContextSnapshotCapture | null;

  constructor(
    host: Ctx2Host = createApiRootContext(),
    snapshotCapture: ApiContextSnapshotCapture | null = null,
  ) {
    if (!host.getRoot().getChild('api')) {
      throw new Error('API CTX requires an initialized native API root');
    }
    this.host = host;
    this.snapshotCapture = snapshotCapture;
  }

  getHost(): Ctx2Host {
    return this.host;
  }
  getContext(): Ctx2 {
    return this.host.getContext();
  }
  tree(): Ctx2Node {
    return this.host.getRoot();
  }

  setSnapshotCapture(snapshotCapture: ApiContextSnapshotCapture | null): void {
    this.snapshotCapture = snapshotCapture;
  }

  private currentScope(): ExecutionScope | null {
    const scope = this.execution.getStore();
    if (!scope) return null;
    const api = this.tree().getChild('api');
    if (
      !api ||
      scope.requestNode.getParent() !== api ||
      api.getChild(`level-${scope.internalId}`) !== scope.requestNode ||
      scope.requestNode.getChild('id')?.getValue() !== scope.internalId ||
      this.getContext().getNode('', scope.levelNode) !== scope.levelNode ||
      scope.levelNode.getNode('#api') !== scope.requestNode
    )
      return null;
    return scope;
  }

  /** Trusted owner identity for finish/close callbacks outside an ALS continuation. */
  currentOwnership(): ApiRequestOwnership | null {
    const scope = this.currentScope();
    return scope
      ? Object.freeze({
          internalId: scope.internalId,
          requestNode: scope.requestNode,
          callId: scope.callId,
        })
      : null;
  }

  currentInternalRequestId(): string | null {
    return this.currentScope()?.internalId ?? null;
  }
  currentCorrelationId(): string | null {
    return this.currentScope()?.callId ?? null;
  }

  /** An expired HTTP continuation still owns its ALS scope. Only ABSENCE of
   * that scope denotes legitimate bootstrap/background execution. */
  hasRequestExecutionScope(): boolean {
    return this.execution.getStore() !== undefined;
  }

  currentPath(): string | null {
    return this.currentScope()?.levelNode.getPath() ?? null;
  }
  currentLevel(): Ctx2Node | null {
    return this.currentScope()?.levelNode ?? null;
  }

  /** Read policy is tied to the original physical request node and its
   * trusted internal ID; no sibling request becomes visible via global ctx/$api. */
  private scopedEvalEnvironment(requestNode: Ctx2Node, internalId: string) {
    const root = this.tree();
    const api = root.getChild('api')!;
    return createCtx2ReadScopedEnvironment((node) => {
      if (
        api.getChild(`level-${internalId}`) !== requestNode ||
        requestNode.getChild('id')?.getValue() !== internalId
      )
        return false;
      let current: Ctx2Node | null = node;
      while (current && current !== root) {
        if (current.getParent() === root && String(current.getName()).startsWith('runtime_')) {
          const selected = requestNode.getChild('platformId')?.getValue();
          return (
            (selected === null || typeof selected === 'string') &&
            current.getName() === apiRuntimeBranchName(selected)
          );
        }
        const parent: Ctx2Node | null = current.getParent();
        if (parent === api) return current === requestNode;
        current = parent;
      }
      return current === root;
    });
  }

  /** Explicitly bound native contextual evaluator; record calculations stay separate. */
  evaluateExpression(
    expression: string,
    currentCtxNode: Ctx2Node,
    caller: ExpressionEvaluationCaller,
    options: ScopedExpressionEvaluationOptions = {},
  ): unknown {
    const scope = this.requireCurrentNode(currentCtxNode);
    const owner = this.currentScope()!;
    return evaluateExpression(expression, this.tree(), scope, caller, {
      ...options,
      environment: this.scopedEvalEnvironment(owner.requestNode, owner.internalId),
    });
  }

  evaluateCompiledExpression(
    compiled: CompiledExpression,
    currentCtxNode: Ctx2Node,
    caller: ExpressionEvaluationCaller,
    options: ScopedExpressionEvaluationOptions = {},
  ): unknown {
    const scope = this.requireCurrentNode(currentCtxNode);
    const owner = this.currentScope()!;
    return evaluateCompiledExpression(compiled, this.tree(), scope, caller, {
      ...options,
      environment: this.scopedEvalEnvironment(owner.requestNode, owner.internalId),
    });
  }

  /** The original request owner remains bound across awaited function calls. */
  async evaluateExpressionAsync(
    expression: string,
    currentCtxNode: Ctx2Node,
    caller: ExpressionEvaluationCaller,
    options: ScopedExpressionEvaluationOptions = {},
  ): Promise<unknown> {
    const scope = this.requireCurrentNode(currentCtxNode);
    const owner = this.currentScope()!;
    const result = await evaluateExpressionAsync(
      expression,
      { owner: 'api', root: this.tree(), scope, capabilities: ['pure', 'ctx'] },
      caller,
      { ...options, environment: this.scopedEvalEnvironment(owner.requestNode, owner.internalId) },
    );
    // Catch literal-only expressions and other reads which completed after
    // request disposal, even if they did not access a structural child.
    if (this.currentScope()?.requestNode !== owner.requestNode) {
      throw new Error('API CTX asynchronous evaluation owner is no longer live');
    }
    return result;
  }

  /** Bounded physical watches for API contextual expressions. No dynamic
   * global ctx.api subtree watches and no foreign/absent request branches. */
  observeExpressionDependencies(
    ownerNode: Ctx2Node,
    expression: string | CompiledExpression,
    onAffected: (
      event: CtxChange,
      current: Ctx2DependencyPlan,
      previous: Ctx2DependencyPlan,
    ) => void,
    options: Omit<Ctx2DependencyOptions, 'scope' | 'authorizeWatch'> = {},
  ): Ctx2DependencyObserver {
    const node = this.requireCurrentNode(ownerNode);
    const executionScope = this.currentScope()!;
    const requestPath = executionScope.requestNode.getPath();
    const apiPath = this.tree().getChild('api')!.getPath();
    const isWithin = (ancestor: string, path: string) =>
      ancestor === path || path.startsWith(`${ancestor}.`) || path.startsWith(`${ancestor}[`);
    const authorizeWatch = (watch: {
      path: string;
      eventType: string;
      includeDescendants: boolean;
    }) => {
      if (watch.path === 'ctx' && watch.includeDescendants) return false;
      if (watch.path === apiPath) {
        return !watch.includeDescendants && watch.eventType === 'deleted';
      }
      if (isWithin(apiPath, watch.path)) return isWithin(requestPath, watch.path);
      const runtimePath = this.selectedRuntime()?.getPath();
      if (/^ctx\.runtime_/.test(watch.path))
        return Boolean(runtimePath && isWithin(runtimePath, watch.path));
      return true; // Other approved global metadata.
    };
    return observeCtx2ExpressionDependencies(
      this.getContext(),
      node,
      expression,
      (event, current, previous) => {
        if (
          this.getContext().getNode('', node) !== node ||
          this.tree().getChild('api')?.getChild(`level-${executionScope.internalId}`) !==
            executionScope.requestNode
        )
          return;
        this.execution.run(executionScope, () => onAffected(event, current, previous));
      },
      { ...options, scope: node, authorizeWatch },
    );
  }

  private requireCurrentNode(node: Ctx2Node): Ctx2Node {
    const scope = this.currentScope();
    if (
      !scope ||
      !(node instanceof Ctx2Node) ||
      this.getContext().getNode('', node) !== node ||
      node.getNode('#api') !== scope.requestNode
    ) {
      throw new Error('API CTX evaluation requires a live node owned by the current request');
    }
    return node;
  }

  /** A detached snapshot assembled from physical native children on demand. */
  currentRequestSnapshot(): ApiRequestSnapshot | null {
    const scope = this.currentScope();
    if (!scope) return null;
    return {
      callId: scope.callId,
      internalId: scope.internalId,
      callPath: scope.requestNode.getPath(),
      levelPath: scope.requestNode.getPath(),
      context: projectNode(scope.requestNode) as ApiContextLevel,
    };
  }

  private createLevel(
    parent: Ctx2Node,
    id: string,
    control: ApiContextControl,
    data?: Record<string, unknown>,
    resources?: Record<string, unknown>,
    state?: Record<string, unknown>,
  ): Ctx2Node {
    const ctx = this.getContext();
    return ctx.mutate('consolidated', () => {
      const level = parent.addChild(
        `level-${id}`,
        undefined,
        null,
        control.kind === 'request' ? 'api-request' : 'api-operation',
      );
      try {
        level.addChild('id', id, 'string');
        addValueChild(level, 'control', control);
        if (control.kind === 'request') level.addChild('user', null, null, 'api-user');
        if (data !== undefined) addValueChild(level, 'data', data);
        if (resources !== undefined) addValueChild(level, 'resources', resources);
        if (state !== undefined) addValueChild(level, 'state', state);
      } catch (error) {
        level.delete();
        throw error;
      }
      return level;
    });
  }

  /** Each HTTP request has one unique native direct child under ctx.api. */
  runRequest<T>(callId: string, info: ApiRequestContextInfo, fn: () => T): T {
    const internalId = randomUUID();
    const requestNode = this.createLevel(this.tree().getChild('api')!, internalId, {
      host: 'api',
      kind: 'request',
      id: internalId,
      name: `${info.method} ${info.path}`,
      method: info.method,
      path: info.path,
    });
    const scope: ExecutionScope = {
      callId,
      internalId,
      requestNode,
      levelNode: requestNode,
      diagnosticLevelIds: [],
    };
    const owner: ApiRequestOwnership = { internalId, requestNode, callId };
    try {
      const value = this.execution.run(scope, fn);
      if (
        value !== null &&
        typeof value === 'object' &&
        'then' in value &&
        typeof value.then === 'function'
      ) {
        return Promise.resolve(value).catch((error) => {
          this.endRequest(owner);
          throw error;
        }) as T;
      }
      return value;
    } catch (error) {
      this.endRequest(owner);
      throw error;
    }
  }

  /** Delete by captured native identity, never by caller-provided correlation ID. */
  endRequest(ownership?: ApiRequestOwnership | string): boolean {
    let target: ApiRequestOwnership | null;
    if (typeof ownership === 'string') {
      const scope = this.currentScope();
      target =
        scope && scope.callId === ownership
          ? { internalId: scope.internalId, requestNode: scope.requestNode, callId: scope.callId }
          : null;
    } else {
      target = ownership ?? this.currentOwnership();
    }
    if (!target) return false;
    const api = this.tree().getChild('api');
    if (
      !api ||
      api.getChild(`level-${target.internalId}`) !== target.requestNode ||
      target.requestNode.getChild('id')?.getValue() !== target.internalId
    )
      return false;
    // Snapshot exceptions must never block actual physical teardown.
    try {
      if (this.snapshotCapture) {
        this.captureSafely(target.requestNode, () => {
          const callPath = target.requestNode.getPath();
          return this.snapshotCapture?.prepareRequest({
            callId: target.callId,
            internalId: target.internalId,
            callPath,
            levelPath: callPath,
          });
        });
      }
    } finally {
      this.permissionDefaults.delete(target.requestNode);
      target.requestNode.delete();
    }
    return true;
  }

  /** Install one immutable effective runtime per platform, only when requested.
   * The request owns its selector; the platform branch survives request cleanup. */
  setPlatform(platformId: string | null): void {
    const scope = this.currentScope();
    if (!scope) throw new Error('API platform selection requires an active request');
    const platform =
      platformId === null
        ? null
        : MANATOS_COMPANY.platforms.find(
            (candidate) => candidate.enabled && candidate.id === platformId,
          );
    if (platform === undefined) throw new Error('Unknown or disabled API platform');
    let runtime = this.effectivePlatformRuntimes.get(platformId);
    if (!runtime) {
      const branchName = apiRuntimeBranchName(platformId);
      const existing = this.tree().getChild(branchName);
      if (existing) throw new Error('Unexpected API platform runtime branch');
      const semantic = createRuntimeSemanticContext(MANATOS_COMPANY, platform);
      const value = {
        subsystems: semantic.subsystems,
        entities: semantic.entities,
        enums: semantic.enums,
      };
      // The API lifecycle is synchronous on the event loop: no other request
      // can race this installation before it is fully published.
      runtime = this.tree().addChild(branchName, value, null, 'runtime-context');
      try {
        runtime.populate(value, false);
      } catch (error) {
        runtime.delete();
        throw error;
      }
      this.effectivePlatformRuntimes.set(platformId, runtime);
    }
    const selected = scope.requestNode.getChild('platformId');
    const defaults = this.permissionDefaults.get(scope.requestNode);
    if (!defaults) {
      if (selected) selected.setValue(platformId);
      else scope.requestNode.addChild('platformId', platformId);
      return;
    }
    const permissions = effectiveUserPermissions(defaults, platformId);
    Ctx2Node.validateReconciliation(permissions);
    this.getContext().mutate('consolidated', () => {
      if (selected) selected.setValue(platformId);
      else scope.requestNode.addChild('platformId', platformId);
      scope.requestNode.getNode('.user.permissions')!.reconcile(permissions);
    });
  }

  currentPlatformId(): string | null {
    const selected = this.currentScope()?.requestNode.getChild('platformId')?.getValue();
    return typeof selected === 'string' ? selected : null;
  }

  /** A selected Common runtime has a null platform ID; an unselected request has no runtime. */
  private selectedRuntime(): Ctx2Node | null {
    const selected = this.currentScope()?.requestNode.getChild('platformId')?.getValue();
    return selected === null || typeof selected === 'string'
      ? (this.effectivePlatformRuntimes.get(selected) ?? null)
      : null;
  }

  hasSelectedRuntime(): boolean {
    return this.selectedRuntime() !== null;
  }

  /**
   * Cheap membership check against the active physical runtime, without copying metadata.
   * Authorization calls this for every read/write and related-record operation.
   */
  entityIsEffective(entityKey: string): boolean {
    const entities = this.selectedRuntime()?.getChild('entities');
    if (!entities) throw new Error('Selected API runtime catalogue is missing');
    return entities
      .getChildren()
      .some((entity) => entity.getChild('key')?.getValue() === entityKey);
  }

  /** Request-scoped presentation from the selected physical runtime, never API static UI lists. */
  entityUIMetadata(entityKey: string): SysBOUIMetadata | null {
    const entities = this.selectedRuntime()?.getChild('entities');
    if (!entities) throw new Error('Selected API runtime catalogue is missing');
    for (const entity of entities.getChildren()) {
      if (entity.getChild('key')?.getValue() !== entityKey) continue;
      const metadata = entity.getChild('ui-metadata');
      if (!metadata) return null;
      const projection = catalogueNodeValue(metadata);
      if (
        !projection ||
        typeof projection !== 'object' ||
        Array.isArray(projection) ||
        !('list' in projection) ||
        !('record' in projection)
      ) {
        throw new Error(`Invalid effective API UI metadata: ${entityKey}`);
      }
      return { ...(projection as SysBOUIMetadata), key: entityKey };
    }
    return null;
  }

  /** Use the request's existing physical catalogue for UI-neutral default expressions. */
  defaultEvaluationRoot(): Readonly<Record<string, unknown>> {
    const runtime = this.selectedRuntime();
    const entities = runtime?.getChild('entities');
    const enums = runtime?.getChild('enums');
    if (!entities || !enums) throw new Error('Effective API default catalogue is unavailable');
    return { entities: catalogueNodeValue(entities), enums: catalogueNodeValue(enums) };
  }

  /** Request-scoped BO metadata including the active platform's field extensions. */
  entityMetadata(entityKey: string): Readonly<Record<string, unknown>> | null {
    const entities = this.selectedRuntime()?.getChild('entities');
    if (!entities) throw new Error('Selected API runtime catalogue is missing');
    for (const entity of entities.getChildren()) {
      if (entity.getChild('key')?.getValue() !== entityKey) continue;
      const metadata = entity.getChild('metadata');
      if (!metadata) throw new Error(`Invalid effective API BO metadata: ${entityKey}`);
      const value = catalogueNodeValue(metadata);
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`Invalid effective API BO metadata: ${entityKey}`);
      }
      return {
        ...(value as Record<string, unknown>),
        key: entityKey,
        name: entity.getChild('name')?.getValue(),
        subsystem: entity.getChild('subsystem')?.getValue(),
      };
    }
    return null;
  }

  /** Authenticated user exists ONLY beneath its owning request root. */
  setUser(subject: ApiUserSubject | null): void {
    const scope = this.currentScope();
    if (!scope) throw new Error('API CTX user requires an active API request level');
    const user = scope.requestNode.getChild('user');
    if (!user) throw new Error('API request user node is missing');
    const defaults = subject?.permissions;
    const effective = defaults
      ? effectiveUserPermissions(defaults, this.currentPlatformId())
      : undefined;
    const projection = subject
      ? apiUserContext(effective ? { ...subject, permissions: effective } : subject)
      : null;
    if (projection) Ctx2Node.validateReconciliation(projection.permissions);
    this.getContext().mutate('consolidated', () => {
      for (const child of user.getChildren()) child.delete();
      user.setValue(projection ? undefined : null);
      if (defaults?.platformEntityOverrides || defaults?.platformCapabilityOverrides)
        this.permissionDefaults.set(scope.requestNode, defaults);
      else this.permissionDefaults.delete(scope.requestNode);
      if (projection) {
        for (const [key, value] of Object.entries(projection)) {
          // Permission facts are trusted semantic data, not diagnostic payloads.
          if (key === 'permissions') user.addChild(key, undefined).reconcile(value);
          else addValueChild(user, key, value);
        }
      }
    });
  }

  /** Preserve real STORAGE/CALCULATION nesting and request-owned async scope. */
  async runLevel<T>(
    definition: ApiNestedLevelDefinition,
    fn: (level: Ctx2Node) => Promise<T> | T,
  ): Promise<T> {
    const parent = this.currentScope();
    if (!parent) throw new Error('Nested API CTX level requires an active API request');
    const id = randomUUID();
    const node = this.createLevel(
      parent.levelNode,
      id,
      { host: 'api', kind: 'operation', id, name: definition.name },
      definition.data,
      definition.resources,
      definition.state,
    );
    const diagnosticGroup = definition.diagnosticGroup ?? parent.diagnosticGroup;
    const startsDiagnosticGroup =
      Boolean(definition.diagnosticGroup) && definition.diagnosticGroup !== parent.diagnosticGroup;
    const diagnosticLevelIds = diagnosticGroup
      ? startsDiagnosticGroup
        ? [id]
        : [...parent.diagnosticLevelIds, id]
      : [];
    try {
      return await this.execution.run(
        {
          callId: parent.callId,
          internalId: parent.internalId,
          requestNode: parent.requestNode,
          levelNode: node,
          ...(diagnosticGroup ? { diagnosticGroup } : {}),
          diagnosticLevelIds,
        },
        () => fn(node),
      );
    } finally {
      // If the HTTP request already ended, deletion retired this subtree.
      // Late cleanup must not delete a newly created node with the same path.
      if (this.getContext().getNode('', node) === node) {
        try {
          if (this.snapshotCapture) {
            this.captureSafely(node, () =>
              this.snapshotCapture?.prepareLevel({
                callId: parent.callId,
                internalId: parent.internalId,
                callPath: parent.requestNode.getPath(),
                levelPath: node.getPath(),
                ...(diagnosticGroup ? { diagnosticGroup } : {}),
                diagnosticLevelIds,
              }),
            );
          }
        } finally {
          node.delete();
        }
      }
    }
  }

  private captureSafely(
    node: Ctx2Node,
    prepare: () => ApiContextSnapshotConsumer | null | undefined,
  ): void {
    try {
      const consume = prepare();
      if (consume) consume(projectNode(node) as ApiContextLevel);
    } catch {
      /* Diagnostics may never change CTX lifecycle or API behavior. */
    }
  }
}

/** API root uses the same canonical runtime catalogues as UIS, not raw ctx.enums. */
export function createApiRootContext(): Ctx2Host {
  const host = new Ctx2Host();
  host.initializeApiRoot({
    scope: 'sys',
    runtimeMode: process.env.NODE_ENV ?? 'development',
    apiBaseUrl: '/api',
    clientKind: 'api',
    clientVersion: '0.1.0',
    company: MANATOS_COMPANY,
  });
  return host;
}

function apiUserContext(subject: ApiUserSubject): ManatOSRuntimeUserContext {
  return {
    ...createRuntimeUserContext(
      { id: subject.userId, name: subject.userName, role: subject.role },
      subject.permissions,
    ),
    authenticationMethod: subject.authenticationMethod ?? null,
  };
}

export const apiContextRuntime = new ApiContextRuntime();
