/** Read-only first-party UI context access during the single-owner CTX2 migration.
 * A physical CTX2 node is NOT a legacy raw value or a synchronized object tree.
 * These methods never create, populate, mutate or subscribe to CTX.
 */
import type { ApplicationState } from '../application-state.js';
import { Ctx2ApplicationState } from './ctx2-application-state.js';
import {
  ctx2ApplicationContextPathExists,
  ctx2ApplicationUserRole,
  ctx2ApplicationDeveloperMode,
  ctx2ApplicationFlowDebuggerPath,
} from './ctx2-application-context-reads.js';

type UiApplicationOwner = ApplicationState | Ctx2ApplicationState;

/** An existing physical node may deliberately have an undefined own value. */
export function uiApplicationContextPathExists(owner: UiApplicationOwner, path: string): boolean {
  if (owner instanceof Ctx2ApplicationState) {
    return ctx2ApplicationContextPathExists(owner, path);
  }
  return owner.context.get(path) !== undefined;
}

/** Read the real native user-role Field, not the stale parent own-value snapshot. */
export function uiApplicationUserRole(owner: UiApplicationOwner): string | null {
  if (owner instanceof Ctx2ApplicationState) return ctx2ApplicationUserRole(owner);
  const value = owner.context.get('ctx.runtime.user.permissions.userRole');
  return typeof value === 'string' ? value : null;
}

export function uiApplicationDeveloperMode(owner: UiApplicationOwner): boolean {
  if (owner instanceof Ctx2ApplicationState) {
    return ctx2ApplicationDeveloperMode(owner);
  }
  return owner.context.get('ctx.system.runtime.developerMode') === true;
}

/** Legacy UI-level flow is a raw object. Native Flow is an independently owned
 * physical ctx.flow, with a real control child only while an execution is live. */
export function uiApplicationFlowDebuggerPath(
  owner: UiApplicationOwner,
  pageLevelPath = 'ctx.ui.level',
): string | null {
  if (owner instanceof Ctx2ApplicationState) {
    return ctx2ApplicationFlowDebuggerPath(owner);
  }
  const path = `${pageLevelPath}.flow`;
  const value = owner.context.get(path);
  return value !== null && typeof value === 'object' ? path : null;
}
