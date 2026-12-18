/** Historical navigation oracle. Shares the same menu policy, not the CTX owner. */
import type { ContextTreeRuntime, ManatOSRuntimeRootContext } from '@manatos/shared';
import type { ExpressionDiagnosticSink, MetadataLanguage } from '@manatos/shared/modern';
import { createUiNavigationStateFromSource, type UiNavigationState } from './ui-navigation.js';

export function createLegacyUiNavigationState(
  context: ContextTreeRuntime<ManatOSRuntimeRootContext>,
  diagnosticSink?: ExpressionDiagnosticSink,
  entityCapabilities: Readonly<Record<string, Readonly<Record<string, boolean>>>> = {},
  language: MetadataLanguage = 'EN',
): UiNavigationState {
  return createUiNavigationStateFromSource(
    {
      readValue: (path) => context.get(path),
      entityKeys: () => {
        const entities = context.get('ctx.runtime.entities');
        if (!entities || typeof entities !== 'object' || Array.isArray(entities))
          throw new Error('CTX runtime.entities is required for navigation projection.');
        return new Set(
          Object.values(entities as Record<string, { key?: unknown }>)
            .map((entity) => entity?.key)
            .filter((key): key is string => typeof key === 'string' && key.length > 0),
        );
      },
      evaluateVisible: (expression, caller, sink) => {
        const options = sink
          ? {
              diagnosticSink: (diagnostic: Parameters<ExpressionDiagnosticSink>[0]) =>
                sink({ ...diagnostic, caller: diagnostic.caller ?? caller }),
            }
          : {};
        return context.evaluateExpression(expression, context.root(), caller, options);
      },
    },
    diagnosticSink,
    entityCapabilities,
    language,
  );
}
