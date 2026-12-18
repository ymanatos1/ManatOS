/** Historical CTX-only Popup observer/constructor, isolated from modern UI imports. */
import type { ContextTreeRuntime, ManatOSRuntimeRootContext } from '@manatos/shared';
import { UiReactivityRuntime } from '../runtime/legacy-reactivity.js';
import { popupReactiveExpressions, type UiPopupExpressionWarning } from './popup-reactivity.js';
import type { UiPopupDefinition } from './popup-definition.js';
export type { UiPopupExpressionWarning } from './popup-reactivity.js';

/** Maps popup policy onto the shared expression scheduler. */
export class PopupReactivity extends UiReactivityRuntime {
  constructor(
    context: ContextTreeRuntime<ManatOSRuntimeRootContext>,
    levelPath: string,
    definition: UiPopupDefinition,
  ) {
    const expressions = popupReactiveExpressions(definition, levelPath);
    super(context, levelPath, expressions, `${levelPath}.state.expressionErrors`);
  }
}

/** Report already-recorded expression errors through the owning UI Surface host.
 * The host decides presentation and session-level de-duplication; no second evaluator. */

export function observePopupExpressionErrors(
  context: ContextTreeRuntime<ManatOSRuntimeRootContext>,
  levelPath: string,
  report: (warning: UiPopupExpressionWarning) => void,
): () => void {
  const path = `${levelPath}.state.expressionErrors`;
  const emit = (): void => {
    const value = context.get(path);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const owner = String(context.get(`${levelPath}.control.kind`) ?? '(unknown)');
    for (const [key, message] of Object.entries(value)) {
      if (typeof message === 'string' && message) report({ owner, key, message, levelPath });
    }
  };
  const unsubscribe = context.subscribe(emit, {
    path,
    recursive: false,
    label: `popup-expression-warnings:${levelPath}`,
    async: false,
  });
  emit(); // Initial compilation happens before the browser host subscribes.
  return unsubscribe;
}
