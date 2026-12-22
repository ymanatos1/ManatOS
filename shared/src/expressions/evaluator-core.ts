import { identityPathOf } from '../values/identity-location.js';
import { validateOperandPreparationResult } from './operand-preparation-runtime.js';
import type { OperandMemberProvenance, OperandPreparationRequest } from './operand-preparation.js';
import type { ResolvedExpressionVariable } from './resolution-types.js';
import { ExpressionEvaluationError, emitExpressionDiagnostic } from './diagnostics.js';
import { expressionFunctions } from './functions/registry.js';
import { compileExpression } from './parser.js';
import { CalculatedExecution } from './calculated-execution.js';
import type {
  ContextNavigation,
  EvalValueDescription,
  IEvalEnvironment,
  EvaluationReadGuard,
} from './eval-environment.js';
import type {
  CompiledExpression,
  ExpressionBinaryOperator,
  ExpressionEvaluationCaller,
  ExpressionEvaluationOptions,
  ExplicitExpressionEvaluationOptions,
  ExpressionExecutionContext,
  ExpressionNode,
  ExpressionUnaryOperator,
  RelatedFieldOrigin,
} from './types.js';

/** Explicit owners must never fall back to legacy CTX resolution, even for literals. */
function requiredEnvironment(options: ExplicitExpressionEvaluationOptions): IEvalEnvironment {
  if (!options?.environment)
    throw new ExpressionEvaluationError('An explicit evaluation environment is required.');
  return options.environment;
}

/**
 * AST execution state is agnostic to CTX ownership. `root` defines absolute
 * paths, `scope` is the current lexical scope, and `environment` owns all
 * member/Field/diagnostic interpretation. The sync driver below and the async
 * driver share these semantics without turning synchronous calls into Promises.
 * Native contextual functions receive live structural arguments only at their
 * declared positions; ordinary expression operands remain scalar values.
 * The core owns every comparison while the environment may prepare operands.
 */
interface EvaluationState {
  readonly root: unknown;
  readonly scope: unknown;
  readonly source: string;
  readonly caller: ExpressionEvaluationCaller;
  readonly correlationId: string;
  readonly options: ExpressionEvaluationOptions;
  readonly environment: IEvalEnvironment;
  /** Allocated lazily only if a contextual function is actually reached. */
  contextNavigation?: ContextNavigation;
  readonly describeValue: NonNullable<IEvalEnvironment['describeValue']>;
  readonly calculations: CalculatedExecution;
  readonly ancestryCache: Map<unknown, readonly unknown[] | null>;
  readonly evaluationChain: readonly string[];
  readonly memberProvenance: Map<ExpressionNode, OperandMemberProvenance>;
  readonly arrayItemProvenance: Map<
    ExpressionNode,
    readonly (OperandMemberProvenance | undefined)[]
  >;
}

function correlationId(): string {
  return `eval-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

type CalculatedDescription = Extract<EvalValueDescription, { kind: 'calculated' }>;

/** Custom environments without a description hook own ordinary objects, not Fields. */
function describeOrdinaryValue(value: unknown): EvalValueDescription {
  return { kind: 'ordinary', value };
}

/**
 * Path labels belong to the selected environment, never to the evaluator.
 * Custom environments can override diagnostics; omitted hooks continue to
 * use the historical neutral `ctx.*` spelling for compatibility. Binding is
 * important because a custom environment's hook may depend on `this`.
 */
function diagnosticPathFor(
  environment: IEvalEnvironment,
): (root: unknown, target: unknown) => string | null {
  return environment.diagnosticPathOf?.bind(environment) ?? identityPathOf;
}

function evaluateCalculatedField(
  description: CalculatedDescription,
  state: EvaluationState,
): unknown {
  const step = state.calculations.begin(description, state.scope, state.evaluationChain);
  if (step.kind === 'value') return step.value;

  try {
    const value = evaluateNode(step.compiled.ast, {
      ...state,
      scope: step.scope,
      source: step.compiled.source,
      evaluationChain: step.evaluationChain,
    });
    state.calculations.succeed(step, value);
    return value;
  } catch (error) {
    return state.calculations.fail(step, error);
  } finally {
    state.calculations.release(step);
  }
}

function effectiveVariableValue(value: unknown, owner: unknown, state: EvaluationState): unknown {
  const description = state.describeValue(value, owner);
  switch (description.kind) {
    case 'ordinary':
      return description.value;
    case 'stored':
      return description.readValue();
    case 'calculated':
      return evaluateCalculatedField(description, state);
  }
}

function numberOperand(value: unknown, operator: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ExpressionEvaluationError(
      `${operator} requires numeric operands; received ${value === null ? 'null' : typeof value}.`,
    );
  }
  return value;
}

function bitwiseOperand(value: unknown, operator: string): number {
  const numeric = numberOperand(value, operator);
  // JavaScript bitwise operators operate on 32-bit integers. Keep ManatOS'
  // existing numeric-only type discipline while using the same 32-bit result
  // semantics once an operand has been accepted.
  return numeric | 0;
}

function isDate(value: unknown): value is Date {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

type SupportedScalar = string | number | boolean | null | undefined | Date;

function isSupportedScalar(value: unknown): value is SupportedScalar {
  return (
    value === null ||
    ['string', 'number', 'boolean', 'undefined'].includes(typeof value) ||
    isDate(value)
  );
}

/**
 * `+` intentionally follows the useful JS/TS convention for string
 * concatenation: when either side is a string, any supported scalar on the
 * other side is converted with String(...). Arrays/objects remain rejected
 * until ManatOS deliberately defines their semantics.
 */
function plus(left: unknown, right: unknown): string | number {
  if (typeof left === 'string' || typeof right === 'string') {
    if (!isSupportedScalar(left) || !isSupportedScalar(right)) {
      throw new ExpressionEvaluationError(
        '+ cannot concatenate arrays/objects until structured-value semantics are defined.',
      );
    }
    return String(left) + String(right);
  }
  return numberOperand(left, '+') + numberOperand(right, '+');
}

function assertComparableScalars(left: unknown, right: unknown, operator: string): void {
  if (!isSupportedScalar(left) || !isSupportedScalar(right)) {
    throw new ExpressionEvaluationError(`${operator} does not support arrays/objects.`);
  }
}

/** JS-compatible abstract equality for the supported scalar runtime domain. */
function looseEqual(left: unknown, right: unknown): boolean {
  // Null checks are intentionally valid for every runtime value, including structured
  // values. This lets metadata guard object-valued fields before invoking functions
  // without defining general object-to-object equality semantics.
  if (left == null || right == null) return left == right;
  assertComparableScalars(left, right, '==');
  // Intentional JS/TS-style coercive equality; === remains available explicitly.
  return left == right;
}

function strictEqual(left: unknown, right: unknown): boolean {
  if (left == null || right == null) return left === right;
  assertComparableScalars(left, right, '===');
  return left === right;
}

function relational(left: unknown, right: unknown, operator: '<' | '<=' | '>' | '>='): boolean {
  if (!isSupportedScalar(left) || !isSupportedScalar(right)) {
    throw new ExpressionEvaluationError(`${operator} does not support arrays/objects.`);
  }
  const l: string | number | boolean | null | undefined = isDate(left) ? left.getTime() : left;
  const r: string | number | boolean | null | undefined = isDate(right) ? right.getTime() : right;

  // Relational operators intentionally follow JavaScript scalar coercion after
  // the evaluator has rejected structured values above. Number(...) would alter
  // string-vs-string semantics, so use a narrow scalar helper rather than `any`.
  const compare = (a: typeof l, b: typeof r): number => {
    if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
    const leftNumber = Number(a);
    const rightNumber = Number(b);
    if (Number.isNaN(leftNumber) || Number.isNaN(rightNumber)) return Number.NaN;
    return leftNumber < rightNumber ? -1 : leftNumber > rightNumber ? 1 : 0;
  };
  const order = compare(l, r);
  switch (operator) {
    case '<':
      return order < 0;
    case '<=':
      return order <= 0;
    case '>':
      return order > 0;
    case '>=':
      return order >= 0;
  }
}

/**
 * JS/TS-like truthiness restricted to the evaluator's supported scalar domain.
 * Structured arrays/objects remain intentionally unsupported until their
 * expression semantics are designed explicitly.
 */
function scalarTruthy(value: unknown, operator: string): boolean {
  if (!isSupportedScalar(value)) {
    throw new ExpressionEvaluationError(`${operator} does not support arrays/objects.`);
  }
  return Boolean(value);
}

function evaluateUnaryOperator(operator: ExpressionUnaryOperator, raw: unknown): unknown {
  if (operator === '!') return !scalarTruthy(raw, '!');
  if (operator === '~') return ~bitwiseOperand(raw, '~');
  const value = numberOperand(raw, `unary ${operator}`);
  return operator === '-' ? -value : value;
}

/**
 * Provenance is scoped to one live evaluation, not attached to the AST or
 * inferred by looking up the first object with a matching identity. Grouping,
 * selected conditionals and lazy pass-through operators propagate only the
 * branch that ACTUALLY executed. Array candidate provenance exists only for
 * evaluated AST array literals; raw arrays obtained from records remain raw.
 */
function rememberResolvedMember(
  node: ExpressionNode,
  resolved: ResolvedExpressionVariable,
  members: Map<ExpressionNode, OperandMemberProvenance>,
): void {
  if (resolved.member === undefined) return;
  members.set(node, {
    kind: 'member',
    owner: resolved.owner,
    member: resolved.member,
    ...(resolved.rootPath ? { rootPath: resolved.rootPath } : {}),
    ...(resolved.physicalRootPath ? { physicalRootPath: resolved.physicalRootPath } : {}),
    ...(resolved.nativeArrayIndex === undefined
      ? {}
      : { nativeArrayIndex: resolved.nativeArrayIndex }),
  });
}

function copyActualProvenance(
  node: ExpressionNode,
  selected: ExpressionNode,
  members: Map<ExpressionNode, OperandMemberProvenance>,
  arrays: Map<ExpressionNode, readonly (OperandMemberProvenance | undefined)[]>,
): void {
  const member = members.get(selected);
  if (member) members.set(node, member);
  else members.delete(node);
  const candidates = arrays.get(selected);
  if (candidates) arrays.set(node, candidates);
  else arrays.delete(node);
}

interface EqualityContext {
  readonly environment: IEvalEnvironment;
  readonly root: unknown;
  readonly scope: unknown;
  readonly left?: OperandMemberProvenance | undefined;
  readonly right?: OperandMemberProvenance | undefined;
  /** Evaluated AST-array candidates, never inspected raw array contents. */
  readonly arrayItems?: readonly (OperandMemberProvenance | undefined)[] | undefined;
  readonly operationCache?: Map<unknown, unknown>;
}

const EQUALITY_INTENT = Object.freeze({ kind: 'equality' } as const);

/** Preparation never supplies an operator result; ONLY this core executes it. */
function executeEquality(
  operator: '==' | '!=' | '===' | '!==',
  left: unknown,
  right: unknown,
  context?: EqualityContext,
  leftProvenance?: OperandMemberProvenance,
  rightProvenance?: OperandMemberProvenance,
): boolean {
  let preparedLeft = left;
  let preparedRight = right;
  let strictPolicy = operator === '===' || operator === '!==';
  const prepare = context?.environment.prepareOperands;
  if (prepare) {
    const request: OperandPreparationRequest = {
      operation: operator,
      intent: EQUALITY_INTENT,
      operands: [
        { value: left, ...(leftProvenance ? { provenance: leftProvenance } : {}) },
        { value: right, ...(rightProvenance ? { provenance: rightProvenance } : {}) },
      ],
      root: context.root,
      scope: context.scope,
      ...(context.operationCache ? { operationCache: context.operationCache } : {}),
    };
    // The hook is invoked with its owning environment, including when its
    // implementation uses `this`. An absent hook or null result preserves the
    // original operands and the original operator policy.
    const result = prepare.call(context.environment, request);
    if (result !== null) {
      const checked = validateOperandPreparationResult(request, result);
      if (checked?.kind === 'values') {
        preparedLeft = checked.values[0];
        preparedRight = checked.values[1];
      }
      if (checked?.policy?.mode === 'strict') strictPolicy = true;
    }
  }
  const equal = strictPolicy
    ? strictEqual(preparedLeft, preparedRight)
    : looseEqual(preparedLeft, preparedRight);
  return operator === '!=' || operator === '!==' ? !equal : equal;
}

function evaluateBinaryOperator(
  operator: Exclude<ExpressionBinaryOperator, '??' | '&&' | '||'>,
  left: unknown,
  right: unknown,
  comparison?: EqualityContext,
): unknown {
  switch (operator) {
    case '+':
      return plus(left, right);
    case '-':
      return numberOperand(left, '-') - numberOperand(right, '-');
    case '*':
      return numberOperand(left, '*') * numberOperand(right, '*');
    case '/': {
      const divisor = numberOperand(right, '/');
      if (divisor === 0) throw new ExpressionEvaluationError('Division by zero.');
      return numberOperand(left, '/') / divisor;
    }
    case '%': {
      const divisor = numberOperand(right, '%');
      if (divisor === 0) throw new ExpressionEvaluationError('Modulo by zero.');
      return numberOperand(left, '%') % divisor;
    }
    case '**':
      return numberOperand(left, '**') ** numberOperand(right, '**');
    case '==':
    case '!=':
    case '===':
    case '!==':
      return executeEquality(
        operator,
        left,
        right,
        comparison,
        comparison?.left,
        comparison?.right,
      );
    case 'IN': {
      if (!Array.isArray(right))
        throw new ExpressionEvaluationError('IN requires an array on the right-hand side.');
      // RHS evaluation/materialization occurred BEFORE entering this operator.
      // Retain Array.some holes, getter observation and early-exit semantics.
      const candidates = comparison?.environment.prepareOperands
        ? { ...comparison, operationCache: new Map<unknown, unknown>() }
        : comparison;
      return right.some((candidate, index) =>
        executeEquality(
          '===',
          left,
          candidate,
          candidates,
          candidates?.left,
          candidates?.arrayItems?.[index],
        ),
      );
    }
    case '<':
      return relational(left, right, '<');
    case '<=':
      return relational(left, right, '<=');
    case '>':
      return relational(left, right, '>');
    case '>=':
      return relational(left, right, '>=');
    case '<<':
      return bitwiseOperand(left, '<<') << (bitwiseOperand(right, '<<') & 31);
    case '>>':
      return bitwiseOperand(left, '>>') >> (bitwiseOperand(right, '>>') & 31);
    case '>>>':
      return (bitwiseOperand(left, '>>>') >>> (bitwiseOperand(right, '>>>') & 31)) >>> 0;
    case '&':
      return bitwiseOperand(left, '&') & bitwiseOperand(right, '&');
    case '^':
      return bitwiseOperand(left, '^') ^ bitwiseOperand(right, '^');
    case '|':
      return bitwiseOperand(left, '|') | bitwiseOperand(right, '|');
  }
}

/** Only comparison operations may request environment-owned preparation. */
function equalityOperation(operator: ExpressionBinaryOperator): boolean {
  return (
    operator === '==' ||
    operator === '!=' ||
    operator === '===' ||
    operator === '!==' ||
    operator === 'IN'
  );
}

function booleanCondition(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new ExpressionEvaluationError(
      `?: requires a boolean condition; received ${value === null ? 'null' : typeof value}.`,
    );
  }
  return value;
}

function evaluateNode(
  node: ExpressionNode,
  state: EvaluationState,
  captureProvenance = false,
  asContextArgument = false,
): unknown {
  // A shared AST can be entered repeatedly during calculated evaluation. Clear
  // old occurrence metadata before this visit, even when it later takes a
  // different branch or resolves a primitive instead of a member.
  state.memberProvenance.delete(node);
  state.arrayItemProvenance.delete(node);
  switch (node.kind) {
    case 'related-entry':
      throw new ExpressionEvaluationError(
        'Related-entry navigation requires asynchronous evaluation.',
      );
    case 'literal':
      return node.value;

    case 'array': {
      const items: unknown[] = [];
      const provenances: (OperandMemberProvenance | undefined)[] | undefined = captureProvenance
        ? []
        : undefined;
      for (const item of node.items) {
        items.push(evaluateNode(item, state, captureProvenance));
        if (provenances) provenances.push(state.memberProvenance.get(item));
      }
      if (provenances) state.arrayItemProvenance.set(node, provenances);
      return items;
    }

    case 'group': {
      const value = evaluateNode(node.expression, state, captureProvenance, asContextArgument);
      if (captureProvenance)
        copyActualProvenance(
          node,
          node.expression,
          state.memberProvenance,
          state.arrayItemProvenance,
        );
      return value;
    }

    case 'variable': {
      const resolved = state.environment.resolveVariable(node, state.root, state.scope, {
        evaluateDynamicPath: (expression) => evaluateNode(expression, state),
        describeValue: state.describeValue,
        ancestryCache: state.ancestryCache,
        relativeScopeOnly: state.options.relativeScopeOnly === true,
      });
      if (!resolved.found) {
        throw new ExpressionEvaluationError(
          `Expression variable not found: ${node.path}`,
          state.source,
          node.path,
          state.evaluationChain,
        );
      }
      if (captureProvenance) rememberResolvedMember(node, resolved, state.memberProvenance);
      if (asContextArgument && state.environment.retainContextNode?.(resolved.value))
        return resolved.value;
      return effectiveVariableValue(resolved.value, resolved.owner, state);
    }

    case 'unary': {
      const raw = evaluateNode(node.operand, state);
      return evaluateUnaryOperator(node.operator, raw);
    }

    case 'binary': {
      // AST recursion intentionally evaluates child nodes immediately before
      // their parent operator. `??`, `&&` and `||` are lazy just as in JS/TS:
      // their right branch is evaluated only when the left result requires it.
      const canPrepare = typeof state.environment.prepareOperands === 'function';
      const preparesEquality = canPrepare && equalityOperation(node.operator);
      const left = evaluateNode(
        node.left,
        state,
        preparesEquality ||
          (canPrepare &&
            captureProvenance &&
            (node.operator === '??' || node.operator === '&&' || node.operator === '||')),
        asContextArgument && node.operator === '??',
      );
      if (node.operator === '??' || node.operator === '&&' || node.operator === '||') {
        const selected =
          node.operator === '??'
            ? left == null
              ? node.right
              : node.left
            : node.operator === '&&'
              ? scalarTruthy(left, '&&')
                ? node.right
                : node.left
              : scalarTruthy(left, '||')
                ? node.left
                : node.right;
        const value =
          selected === node.left
            ? left
            : evaluateNode(selected, state, captureProvenance, asContextArgument);
        if (canPrepare && captureProvenance)
          copyActualProvenance(node, selected, state.memberProvenance, state.arrayItemProvenance);
        return value;
      }

      const right = evaluateNode(node.right, state, preparesEquality);
      if (!preparesEquality) return evaluateBinaryOperator(node.operator, left, right);
      return evaluateBinaryOperator(node.operator, left, right, {
        environment: state.environment,
        root: state.root,
        scope: state.scope,
        ...(state.memberProvenance.get(node.left)
          ? { left: state.memberProvenance.get(node.left) }
          : {}),
        ...(state.memberProvenance.get(node.right)
          ? { right: state.memberProvenance.get(node.right) }
          : {}),
        ...(state.arrayItemProvenance.get(node.right)
          ? { arrayItems: state.arrayItemProvenance.get(node.right) }
          : {}),
      });
    }

    case 'conditional': {
      // Ternary evaluation is lazy: only the selected branch is evaluated.
      const condition = booleanCondition(evaluateNode(node.condition, state));
      const selected = condition ? node.whenTrue : node.whenFalse;
      const value = evaluateNode(selected, state, captureProvenance, asContextArgument);
      if (captureProvenance)
        copyActualProvenance(node, selected, state.memberProvenance, state.arrayItemProvenance);
      return value;
    }

    case 'function': {
      const definition = expressionFunctions[node.functionName];
      if (!definition)
        throw new ExpressionEvaluationError(`Unknown expression function ${node.functionName}.`);
      if (definition.capability === 'ctx' && !state.contextNavigation) {
        const navigation = state.environment.createContextNavigation?.(state.root, state.scope);
        if (navigation) state.contextNavigation = navigation;
      }
      const args = node.arguments.map((argument, index) =>
        evaluateNode(
          argument,
          state,
          false,
          Boolean(state.contextNavigation && definition.ctxCollectionArguments?.includes(index)),
        ),
      );
      return definition.evaluate(args, {
        now: state.options.now ?? (() => new Date()),
        owner: 'sync',
        root: state.root,
        scope: state.scope,
        ...(state.contextNavigation ? { navigation: state.contextNavigation } : {}),
      });
    }
  }
}

export function evaluateCompiledExpression(
  compiled: CompiledExpression,
  root: unknown,
  scope: unknown,
  caller: ExpressionEvaluationCaller,
  options: ExplicitExpressionEvaluationOptions,
): unknown {
  const id = correlationId();
  const environment = requiredEnvironment(options);
  const diagnosticPathOf = diagnosticPathFor(environment);

  try {
    environment.validateEvaluation?.(root, scope);
    return evaluateNode(compiled.ast, {
      root,
      scope,
      source: compiled.source,
      caller,
      correlationId: id,
      options,
      environment,
      describeValue: environment.describeValue?.bind(environment) ?? describeOrdinaryValue,
      calculations: new CalculatedExecution(root, options.diagnosticSink, diagnosticPathOf),
      memberProvenance: new Map(),
      arrayItemProvenance: new Map(),
      ancestryCache: new Map<unknown, readonly unknown[] | null>(),
      evaluationChain: caller.targetPath ? [caller.targetPath] : [],
    });
  } catch (error) {
    if (error instanceof ExpressionEvaluationError) {
      emitExpressionDiagnostic(options.diagnosticSink, {
        phase: 'evaluate',
        message: error.message,
        expression: error.expression ?? compiled.source,
        ...(error.variablePath ? { variablePath: error.variablePath } : {}),
        caller,
        correlationId: id,
        currentContextPath: diagnosticPathOf(root, scope) ?? '<detached-context>',
        ...(caller.targetPath ? { targetPath: caller.targetPath } : {}),
        evaluationChain: error.evaluationChain ?? (caller.targetPath ? [caller.targetPath] : []),
      });
    }
    throw error;
  }
}

export function evaluateExpression(
  expression: string,
  root: unknown,
  scope: unknown,
  caller: ExpressionEvaluationCaller,
  options: ExplicitExpressionEvaluationOptions,
): unknown {
  const compiled = compileExpression(expression, {
    ...(options.diagnosticSink ? { diagnosticSink: options.diagnosticSink } : {}),
  });
  return evaluateCompiledExpression(compiled, root, scope, caller, options);
}

/**
 * Asynchronous owner-aware evaluator.
 *
 * The expression owner supplies the lexical root/scope and the capabilities it
 * can satisfy locally. Capability-backed functions are evaluated only when
 * runtime lazy semantics actually reach them. In particular, a false ternary,
 * `&&`, `||` or satisfied `??` branch never invokes EntityResolver merely
 * because a resolver-capable function exists elsewhere in the AST.
 *
 * Owners must provide every reached capability locally or through an explicit
 * host capability delegate. Server owners can provide an EntityResolver directly;
 * browser owners can delegate only the reached function while transport remains
 * outside the shared expression engine.
 */
export async function evaluateCompiledExpressionAsync(
  compiled: CompiledExpression,
  execution: ExpressionExecutionContext,
  caller: ExpressionEvaluationCaller,
  options: ExplicitExpressionEvaluationOptions,
): Promise<unknown> {
  const id = correlationId();
  const environment = requiredEnvironment(options);
  const diagnosticPathOf = diagnosticPathFor(environment);
  const calculations = new CalculatedExecution(
    execution.root,
    options.diagnosticSink,
    diagnosticPathOf,
  );
  const ancestryCache = new Map<unknown, readonly unknown[] | null>();
  const memberProvenance = new Map<ExpressionNode, OperandMemberProvenance>();
  const arrayItemProvenance = new Map<
    ExpressionNode,
    readonly (OperandMemberProvenance | undefined)[]
  >();
  const chain = caller.targetPath ? [caller.targetPath] : [];
  // One read history per async evaluation. A resolved node can be detached
  // during a later awaited function even if its own lookup was initially valid.
  let evaluationGuard: EvaluationReadGuard | undefined;
  let contextNavigation: ContextNavigation | undefined;
  const describeValue = environment.describeValue?.bind(environment) ?? describeOrdinaryValue;

  const evaluate = async (
    node: ExpressionNode,
    scope: unknown = execution.scope,
    source: string = compiled.source,
    evaluationChain: readonly string[] = chain,
    captureProvenance = false,
    asContextArgument = false,
  ): Promise<unknown> => {
    memberProvenance.delete(node);
    arrayItemProvenance.delete(node);
    switch (node.kind) {
      case 'related-entry': {
        let value = await evaluate(node.source, scope, source, evaluationChain, true);
        const resolver =
          execution.relatedFieldResolver ?? environment.resolveRelatedField?.bind(environment);
        const member = memberProvenance.get(node.source);
        let origin: RelatedFieldOrigin | undefined = member
          ? { kind: 'member', provenance: member }
          : undefined;
        for (const step of node.steps) {
          if (value === null || value === undefined || value === '') {
            if (step.optional) return null;
            throw new ExpressionEvaluationError('Cannot dereference an empty related entry.');
          }
          if (!resolver || !origin)
            throw new ExpressionEvaluationError(
              'Related-entry navigation requires a reference resolver and Field provenance.',
            );
          const result = await resolver(value, origin, step.field, execution);
          value = result.value;
          origin = { kind: 'related', provenance: result.provenance };
        }
        return value;
      }
      case 'literal':
        return node.value;

      case 'array': {
        const values: unknown[] = [];
        const candidates: (OperandMemberProvenance | undefined)[] | undefined = captureProvenance
          ? []
          : undefined;
        for (const item of node.items) {
          values.push(await evaluate(item, scope, source, evaluationChain, captureProvenance));
          if (candidates) candidates.push(memberProvenance.get(item));
        }
        if (candidates) arrayItemProvenance.set(node, candidates);
        return values;
      }

      case 'group': {
        const value = await evaluate(
          node.expression,
          scope,
          source,
          evaluationChain,
          captureProvenance,
          asContextArgument,
        );
        if (captureProvenance)
          copyActualProvenance(node, node.expression, memberProvenance, arrayItemProvenance);
        return value;
      }

      case 'variable': {
        const resolved = await environment.resolveVariableAsync(node, execution.root, scope, {
          evaluateDynamicPath: (expression) => evaluate(expression, scope, source, evaluationChain),
          describeValue,
          ancestryCache,
          relativeScopeOnly: options.relativeScopeOnly === true,
          ...(asContextArgument && environment.retainContextNode ? { structuralOnly: true } : {}),
          ...(evaluationGuard ? { evaluationGuard } : {}),
        });

        if (!resolved.found) {
          throw new ExpressionEvaluationError(
            `Expression variable not found: ${node.path}`,
            source,
            node.path,
            evaluationChain,
          );
        }

        if (captureProvenance) rememberResolvedMember(node, resolved, memberProvenance);

        if (asContextArgument && environment.retainContextNode?.(resolved.value))
          return resolved.value;

        const description = describeValue(resolved.value, resolved.owner);
        if (description.kind === 'ordinary') return description.value;
        if (description.kind === 'stored') return description.readValue();

        const step = calculations.begin(description, scope, evaluationChain);
        if (step.kind === 'value') return step.value;

        try {
          const value = await evaluate(
            step.compiled.ast,
            step.scope,
            step.compiled.source,
            step.evaluationChain,
          );
          calculations.succeed(step, value);
          return value;
        } catch (error) {
          return calculations.fail(step, error);
        } finally {
          calculations.release(step);
        }
      }

      case 'unary':
        return evaluateUnaryOperator(
          node.operator,
          await evaluate(node.operand, scope, source, evaluationChain),
        );

      case 'binary': {
        const canPrepare = typeof environment.prepareOperands === 'function';
        const preparesEquality = canPrepare && equalityOperation(node.operator);
        const left = await evaluate(
          node.left,
          scope,
          source,
          evaluationChain,
          preparesEquality ||
            (canPrepare &&
              captureProvenance &&
              (node.operator === '??' || node.operator === '&&' || node.operator === '||')),
          asContextArgument && node.operator === '??',
        );

        if (node.operator === '??' || node.operator === '&&' || node.operator === '||') {
          const selected =
            node.operator === '??'
              ? left == null
                ? node.right
                : node.left
              : node.operator === '&&'
                ? scalarTruthy(left, '&&')
                  ? node.right
                  : node.left
                : scalarTruthy(left, '||')
                  ? node.left
                  : node.right;
          const value =
            selected === node.left
              ? left
              : await evaluate(
                  selected,
                  scope,
                  source,
                  evaluationChain,
                  captureProvenance,
                  asContextArgument,
                );
          if (canPrepare && captureProvenance)
            copyActualProvenance(node, selected, memberProvenance, arrayItemProvenance);
          return value;
        }

        const right = await evaluate(node.right, scope, source, evaluationChain, preparesEquality);
        if (!preparesEquality) return evaluateBinaryOperator(node.operator, left, right);
        return evaluateBinaryOperator(node.operator, left, right, {
          environment,
          root: execution.root,
          scope,
          ...(memberProvenance.get(node.left) ? { left: memberProvenance.get(node.left) } : {}),
          ...(memberProvenance.get(node.right) ? { right: memberProvenance.get(node.right) } : {}),
          ...(arrayItemProvenance.get(node.right)
            ? { arrayItems: arrayItemProvenance.get(node.right) }
            : {}),
        });
      }

      case 'conditional': {
        const condition = booleanCondition(
          await evaluate(node.condition, scope, source, evaluationChain),
        );

        const selected = condition ? node.whenTrue : node.whenFalse;
        const value = await evaluate(
          selected,
          scope,
          source,
          evaluationChain,
          captureProvenance,
          asContextArgument,
        );
        if (captureProvenance)
          copyActualProvenance(node, selected, memberProvenance, arrayItemProvenance);
        return value;
      }

      case 'function': {
        const definition = expressionFunctions[node.functionName];

        if (!definition) {
          throw new ExpressionEvaluationError(`Unknown expression function ${node.functionName}.`);
        }

        if (definition.capability === 'ctx' && !contextNavigation) {
          contextNavigation = environment.createContextNavigation?.(
            execution.root,
            scope,
            evaluationGuard,
          );
        }

        const args: unknown[] = [];
        for (let index = 0; index < node.arguments.length; index += 1) {
          args.push(
            await evaluate(
              node.arguments[index]!,
              scope,
              source,
              evaluationChain,
              false,
              Boolean(contextNavigation && definition.ctxCollectionArguments?.includes(index)),
            ),
          );
        }

        const context = {
          now: options.now ?? (() => new Date()),
          owner: execution.owner,
          root: execution.root,
          scope,
          ...(contextNavigation ? { navigation: contextNavigation } : {}),
          ...(execution.entityResolver ? { entityResolver: execution.entityResolver } : {}),
        };

        const capabilityAvailableLocally =
          definition.capability === 'pure' ||
          execution.capabilities.includes(definition.capability);

        if (!capabilityAvailableLocally) {
          if (definition.capability === 'ctx' && contextNavigation) {
            throw new ExpressionEvaluationError(
              `${node.functionName} requires local capability 'ctx' for native CTX2 navigation.`,
            );
          }
          const delegate = execution.capabilityDelegate;
          if (!delegate?.capabilities.includes(definition.capability)) {
            throw new ExpressionEvaluationError(
              `${node.functionName} requires capability '${definition.capability}', unavailable to evaluation owner '${execution.owner}'.`,
            );
          }

          return delegate.evaluateFunction({
            functionName: node.functionName,
            capability: definition.capability,
            args,
          });
        }

        if (definition.capability === 'entityResolver') {
          if (!execution.entityResolver) {
            throw new ExpressionEvaluationError(
              `${node.functionName} requires capability 'entityResolver', but owner '${execution.owner}' supplied no EntityResolver.`,
            );
          }

          if (!definition.evaluateAsync) {
            throw new ExpressionEvaluationError(
              `${node.functionName} has no asynchronous entityResolver implementation.`,
            );
          }

          return definition.evaluateAsync(args, context);
        }

        return definition.evaluate(args, context);
      }
    }
  };

  try {
    environment.validateEvaluation?.(execution.root, execution.scope);
    evaluationGuard = environment.createEvaluationGuard?.(execution.root, execution.scope);
    const result = await evaluate(compiled.ast);
    evaluationGuard?.validate();
    environment.validateEvaluation?.(execution.root, execution.scope);
    return result;
  } catch (error) {
    if (error instanceof ExpressionEvaluationError) {
      emitExpressionDiagnostic(options.diagnosticSink, {
        phase: 'evaluate',
        message: error.message,
        expression: error.expression ?? compiled.source,
        ...(error.variablePath ? { variablePath: error.variablePath } : {}),
        caller,
        correlationId: id,
        currentContextPath:
          diagnosticPathOf(execution.root, execution.scope) ?? '<detached-context>',
        ...(caller.targetPath ? { targetPath: caller.targetPath } : {}),
        evaluationChain: error.evaluationChain ?? chain,
      });
    }

    throw error;
  }
}

/** Convenience wrapper for owner-aware asynchronous evaluation from source text. */
export async function evaluateExpressionAsync(
  expression: string,
  execution: ExpressionExecutionContext,
  caller: ExpressionEvaluationCaller,
  options: ExplicitExpressionEvaluationOptions,
): Promise<unknown> {
  return evaluateCompiledExpressionAsync(
    compileExpression(expression, {
      ...(options.diagnosticSink ? { diagnosticSink: options.diagnosticSink } : {}),
    }),
    execution,
    caller,
    options,
  );
}
