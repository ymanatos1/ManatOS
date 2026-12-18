/**
 * EJS1 Step15G2: prepare the existing List renderer for the ONE native CTX2
 * owner. This is not a second List DOM renderer and creates no legacy CTX.
 * The live EJS1 browser may install this only together with the coherent
 * native app/Popup/Flow/Entry cutover; pre-cutover calls still use legacy.
 */
import type { MetadataLanguage } from '@manatos/shared/modern';
import {
  Ctx2UiListRuntime,
  createUiBrowserSurfaceResourcePort,
  type Ctx2UiRoot,
  type Ctx2UiSurfaceRuntime,
} from '@manatos/shared-ui';
import {
  mountListPageHostWithRuntime,
  type EjsListPageHostOptions,
  type MountedListPageHost,
} from './ListPresentationHost.js';

/** Native Popup parents MUST be physical Ctx2UiSurfaceRuntime objects, not
 * paths to a foreign or separately created context tree. */
export function mountCtx2ListPageHost(
  scope: ParentNode,
  root: Ctx2UiRoot,
  entityKey: string,
  initialLanguage: MetadataLanguage = 'EN',
  options: Omit<EjsListPageHostOptions, 'parentLevelPath'> & {
    parent?: Ctx2UiSurfaceRuntime | null;
  } = {},
): MountedListPageHost {
  if (options.host === 'popup' && !options.parent)
    throw new Error('Native EJS Popup List requires its CTX2 parent owner');
  // The common EJS Host can throw after its factory already constructed the
  // real CTX2 Page (DOM observers, layout, or a reentrant mount callback).
  // Roll back that *exact* native owner on failure; never delete a path that
  // could now belong to a replacement Page.
  const created: { runtime?: Ctx2UiListRuntime } = {};
  try {
    return mountListPageHostWithRuntime(scope, entityKey, initialLanguage, options, () => {
      created.runtime = new Ctx2UiListRuntime(
        root,
        entityKey,
        createUiBrowserSurfaceResourcePort(fetch, () => root.currentPlatformId),
        {
          host: options.host,
          parent: options.parent,
          invocation: options.invocation,
          canCreate: options.canCreate,
          onCreateRequested: options.onCreateRequested,
        },
      );
      return created.runtime;
    });
  } catch (error) {
    created.runtime?.dispose();
    throw error;
  }
}
