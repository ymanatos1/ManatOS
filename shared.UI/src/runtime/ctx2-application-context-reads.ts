/** Read-only native CTX2 application facts for the live EJS1 browser.
 * No legacy ApplicationState, raw CTX projection, or shadow context.
 */
import type { Ctx2ApplicationState } from './ctx2-application-state.js';
import type { UiBrowserSessionStatus } from '../browser/auth-client.js';
import type { ApiTrafficScope } from '../debugger/api-traffic-history.js';

/** Physical existence includes nodes whose own value is explicitly undefined. */
export function ctx2ApplicationContextPathExists(
  owner: Ctx2ApplicationState,
  path: string,
): boolean {
  return owner.nativeRoot.isReady && owner.context.getNode(path) !== null;
}

/** The actual permissions Field belongs to the physical CTX2 user subtree. */
export function ctx2ApplicationUserRole(owner: Ctx2ApplicationState): string | null {
  const value = owner.nativeRoot.isReady
    ? owner.context.getNode('ctx.runtime.user.permissions.userRole')?.getValue()
    : undefined;
  return typeof value === 'string' ? value : null;
}

export function ctx2ApplicationDeveloperMode(owner: Ctx2ApplicationState): boolean {
  return (
    owner.nativeRoot.isReady &&
    owner.context.getNode('ctx.system.runtime.developerMode')?.getValue() === true
  );
}

/** Native Flow is physical ctx.flow; it is not a synthetic child of a Page. */
export function ctx2ApplicationFlowDebuggerPath(
  owner: Ctx2ApplicationState,
  _pageLevelPath = 'ctx.ui.level',
): string | null {
  // Keep the public compatibility argument; native Flow is independent of Page nesting.
  void _pageLevelPath;
  return owner.nativeRoot.isReady && owner.context.getNode('ctx.flow.control') !== null
    ? 'ctx.flow'
    : null;
}

/** The native debugger and browser diagnostic recorder use the same authority.
 * Do not install recording side effects on the request-local CTX2 owner. */
export function uiBrowserDiagnosticScope(
  owner: Ctx2ApplicationState,
  status: UiBrowserSessionStatus,
  blocked: boolean,
  logoutPending: boolean,
): ApiTrafficScope {
  const ownerGeneration = owner.nativeRoot.userSessionGeneration;
  const role = ctx2ApplicationUserRole(owner);
  const expiresAt = owner.nativeRoot.userSessionExpiresAt;
  if (
    !owner.nativeRoot.isReady ||
    logoutPending ||
    status === 'signing-out' ||
    (!ctx2ApplicationDeveloperMode(owner) && role !== 'Admin') ||
    (expiresAt !== null && expiresAt <= Date.now())
  )
    return { ownerGeneration, access: 'retired' };
  const verified =
    (status === 'authenticated' && role !== null) || (status === 'anonymous' && role === null);
  return { ownerGeneration, access: !blocked && verified ? 'active' : 'suspended' };
}
