import { equivalentCalculatedValue } from '@manatos/shared/modern';
import { isUiEntityPageRoute, type UiPageRoute } from './page.js';
import {
  assertUiRecoveryInvocation,
  type UiRecoveryRecord,
  type UiSurfaceRecoveryCapability,
  type UiSurfaceRecoveryCapture,
} from '../runtime/surface/recovery.js';

type PageDraft = Pick<
  Extract<UiSurfaceRecoveryCapture, { status: 'captured' }>['snapshot'],
  'state' | 'hasChanges'
>;
export interface UiPageRecoveryContent {
  readonly path: string;
  read(): PageDraft | Extract<UiSurfaceRecoveryCapture, { status: 'blocked' }>;
  restore(state: UiRecoveryRecord): void | Promise<void>;
}

/** Resolve the *presented* authenticated route on each use. NG's ordinary
 * Surface survives route changes. EJS owns the route on its PageHost directly. */
export function uiOrdinaryPageRecovery(
  current: () => {
    route: UiPageRoute;
    content?: UiPageRecoveryContent | null;
  } | null,
): UiSurfaceRecoveryCapability {
  function owner() {
    const page = current();
    if (!page || isUiEntityPageRoute(page.route)) return null;
    const { route, content } = page;
    if (
      content
        ? content.path !== route.path
        : route.kind === 'administration' || route.path === '/documentation'
    )
      return null;
    const { path, platformId } = route;
    return { invocation: { kind: 'page', path, platformId }, content };
  }
  function capture(): UiSurfaceRecoveryCapture {
    const page = owner();
    if (!page) return { status: 'blocked', reason: 'not-ready' };
    const draft = page.content?.read() ?? { state: {}, hasChanges: false };
    if ('status' in draft) return draft;
    return { status: 'captured', snapshot: { invocation: page.invocation, ...draft } };
  }
  return {
    capture,
    async apply(state, invocation) {
      const page = owner();
      if (!page) throw new Error('Page recovery owner unavailable');
      assertUiRecoveryInvocation(page.invocation, invocation);
      if (!page.content) {
        if (Object.keys(state).length) throw new Error('Unexpected Page recovery state');
        return;
      }
      const fresh = page.content.read();
      if ('status' in fresh || fresh.hasChanges)
        throw new Error('Page recovery requires a fresh Page');
      await page.content.restore(state);
      const recovered = owner();
      if (
        !recovered ||
        recovered.content !== page.content ||
        !equivalentCalculatedValue(recovered.invocation, page.invocation)
      )
        throw new Error('Page recovery owner changed');
    },
    verify(state, invocation) {
      const recovered = capture();
      return (
        recovered.status === 'captured' &&
        equivalentCalculatedValue(recovered.snapshot.invocation, invocation) &&
        equivalentCalculatedValue(recovered.snapshot.state, state)
      );
    },
  };
}
