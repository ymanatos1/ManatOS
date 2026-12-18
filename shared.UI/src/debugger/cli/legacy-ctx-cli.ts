/** Historical CTX evaluator adapter. CLI parsing and presentation remain shared. */
import type { ContextTreeRuntime, ManatOSRuntimeRootContext } from '@manatos/shared';
import {
  executeCtxCliCommand,
  type CtxCliCommandInput,
  type CtxCliCommandResult,
} from './ctx-cli-engine.js';

export type LegacyCtxCliCommandInput = Omit<
  CtxCliCommandInput,
  'context' | 'evaluateExpression'
> & {
  readonly context: ContextTreeRuntime<ManatOSRuntimeRootContext>;
};

export function executeLegacyCtxCliCommand(
  input: LegacyCtxCliCommandInput,
): Promise<CtxCliCommandResult> {
  const { context } = input;
  return executeCtxCliCommand({
    ...input,
    context,
    evaluateExpression: (expression, currentPath) =>
      context.evaluateExpressionAsync(
        expression,
        {
          owner: 'browser-ctx-debugger',
          root: context.root(),
          scope: context.get(currentPath),
          capabilities: ['pure', 'clock', 'ctx'],
          ...(input.expressionCapabilityDelegate
            ? { capabilityDelegate: input.expressionCapabilityDelegate }
            : {}),
        },
        { source: 'ctx-debugger', sourcePath: currentPath, purpose: 'Developer CLI' },
        input.expressionDiagnosticSink ? { diagnosticSink: input.expressionDiagnosticSink } : {},
      ),
  });
}
