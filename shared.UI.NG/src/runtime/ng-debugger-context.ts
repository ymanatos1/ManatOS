/**
 * NG1 presentation reads the SAME context authority owned by its application.
 * This is a read-only adapter, not a parallel CTX tree or an event registry.
 */
import {
  Ctx2ApplicationState,
  createCtx2DebuggerContext,
  type CtxDebuggerContext,
} from '@manatos/shared-ui';

export type NgApplicationOwner = Ctx2ApplicationState;

export function resolveNgDebuggerContext(owner: NgApplicationOwner): CtxDebuggerContext {
  return createCtx2DebuggerContext(owner.context);
}
