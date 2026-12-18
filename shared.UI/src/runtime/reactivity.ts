import {
  appendContextPathMember,
  compileExpression,
  expressionFunctions,
  expressionVariables,
  type CompiledExpression,
  type ExpressionVariableNode,
} from '@manatos/shared/modern';

/** Narrow canonical-path capability; the historical CTX and other callers provide it. */
export interface UiCanonicalPathReader {
  canonicalPath(path: string): string;
}

export interface UiReactiveExpression {
  readonly key: string;
  readonly outputPath: string;
  readonly expression: string | null;
}

/**
 * Converts AST variable references into canonical CTX paths.
 *
 * Static #data/#state references and explicit absolute aliases are precise.
 * Unknown variables are errors, never whole-CTX subscriptions; dynamic
 * selectors retain their nearest resolvable static parent dependency.
 */
function variableDependency(
  variable: ExpressionVariableNode,
  levelPath: string,
  context: UiCanonicalPathReader,
): string {
  const members: Array<string | number> = [];

  for (const raw of variable.members) {
    const member = typeof raw === 'object' && raw.kind === 'resolved-path' ? raw.member : raw;
    if (typeof member !== 'string' && typeof member !== 'number') {
      // Dynamic selectors observe the closest known parent, not the CTX root.
      // The AST walker separately registers dependencies of selector expressions.
      if (members.length <= 1 && (variable.absolute || members[0] === '$'))
        throw new Error('Dynamic variable has no resolvable CTX parent.');
      break;
    }
    members.push(member);
  }

  const first = members.shift();
  let path: string;

  if (variable.absolute || first === '$') {
    path = 'ctx';
  } else if (first === '#level') {
    path = levelPath;
  } else if (
    first === '#data' ||
    first === '#state' ||
    first === '#control' ||
    first === '#layout'
  ) {
    path = appendContextPathMember(levelPath, first.slice(1));
  } else {
    throw new Error(`Unresolved variable '${String(first ?? '(empty)')}'`);
  }

  for (const member of members) {
    path = appendContextPathMember(path, member);
  }

  return context.canonicalPath(path);
}

/** Canonical CTX dependency for one absolute expression variable. Relative variables
 * remain scoped to their owning expression consumer. */
export function uiAbsoluteVariableDependency(
  variable: ExpressionVariableNode,
  context: UiCanonicalPathReader,
): string | null {
  return variable.absolute || variable.members[0] === '$'
    ? variableDependency(variable, 'ctx', context)
    : null;
}

/** Canonical implicit CTX reads declared by the expression function registry.
 * Missing declarations are errors, never whole-CTX fallback subscriptions.
 */
export function uiFunctionRootDependencies(
  name: string,
  context: UiCanonicalPathReader,
): readonly string[] {
  const definition = expressionFunctions[name];
  if (definition?.capability !== 'ctx') return [];
  if (!definition.rootDependencies)
    throw new Error(`CTX function '${name}' must declare its root dependencies.`);
  return definition.rootDependencies.map((path) => context.canonicalPath(path));
}

/** One expression-AST variable traversal shared by UIS reactivity and Entry calculations.
 * The authoritative implementation now lives in the shared expression package.
 */
export function uiExpressionVariables(
  compiled: CompiledExpression,
  onFunction?: (name: string) => void,
): readonly ExpressionVariableNode[] {
  return expressionVariables(compiled, onFunction);
}

export function legacyExpressionDependencies(
  compiled: CompiledExpression,
  levelPath: string,
  context: UiCanonicalPathReader,
  absoluteOnly = false,
): readonly string[] {
  const result = new Set<string>();
  const variables = uiExpressionVariables(compiled, (name) => {
    for (const path of uiFunctionRootDependencies(name, context)) result.add(path);
  });
  for (const variable of variables) {
    if (absoluteOnly) {
      const path = uiAbsoluteVariableDependency(variable, context);
      if (path !== null) result.add(path);
    } else {
      result.add(variableDependency(variable, levelPath, context));
    }
  }
  return [...result];
}

/** Canonical absolute CTX dependencies; dynamic members observe their nearest
 * resolvable static ancestor. Uses the same AST traversal as UI reactivity.
 */
export function uiAbsoluteExpressionDependencies(
  expression: string,
  context: UiCanonicalPathReader,
): readonly string[] {
  return legacyExpressionDependencies(compileExpression(expression), 'ctx', context, true);
}
