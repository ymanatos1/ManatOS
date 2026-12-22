import type {
  CompiledExpression,
  ExpressionCapability,
  ExpressionNode,
  ExpressionRelatedEntryNode,
  ExpressionVariableNode,
} from './types.js';

/**
 * The canonical expression-AST variable traversal, shared by UIS reactivity,
 * CTX2 dependency observation, and native evaluator integration. It is PURE:
 * it neither evaluates dynamic selectors nor reads context values.
 *
 * Dynamic selector expressions are visited as independent expressions so
 * their own input variables and implicit CTX-function dependencies are seen.
 */
export function expressionVariables(
  compiled: CompiledExpression,
  onFunction?: (name: string, capability: ExpressionCapability) => void,
  onRelatedEntry?: (node: ExpressionRelatedEntryNode) => void,
): readonly ExpressionVariableNode[] {
  const result: ExpressionVariableNode[] = [];
  const visit = (node: ExpressionNode): void => {
    switch (node.kind) {
      case 'related-entry':
        onRelatedEntry?.(node);
        visit(node.source);
        break;
      case 'variable':
        result.push(node);
        for (const member of node.members) {
          const unwrapped =
            typeof member === 'object' && member.kind === 'resolved-path' ? member.member : member;
          if (typeof unwrapped === 'object' && unwrapped.kind === 'dynamic-path')
            visit(unwrapped.expression);
        }
        break;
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
        onFunction?.(node.functionName, node.capability);
        node.arguments.forEach(visit);
        break;
      case 'literal':
        break;
    }
  };
  visit(compiled.ast);
  return result;
}
