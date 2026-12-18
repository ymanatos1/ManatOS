/** Compatibility List owner only. One common DOM host lives in ListPresentationHost. */
import type {
  ContextTreeRuntime,
  ManatOSRuntimeRootContext,
  MetadataLanguage,
} from '@manatos/shared';
import { createUiBrowserSurfaceResourcePort } from '@manatos/shared-ui';
import { UiListPageRuntime } from '@manatos/shared-ui/legacy-oracle';
import {
  mountListPageHostWithRuntime,
  type EjsListPageHostOptions,
  type MountedListPageHost,
} from './ListPresentationHost.js';

export { renderListPageHost, mountListPageHostWithRuntime } from './ListPresentationHost.js';
export type { MountedListPageHost, EjsListPageHostOptions } from './ListPresentationHost.js';

/** Original legacy compatibility factory; no extra rendering implementation. */
export function mountListPageHost(
  scope: ParentNode,
  context: ContextTreeRuntime<ManatOSRuntimeRootContext>,
  entityKey: string,
  initialLanguage: MetadataLanguage = 'EN',
  options: EjsListPageHostOptions = {},
): MountedListPageHost {
  return mountListPageHostWithRuntime(
    scope,
    entityKey,
    initialLanguage,
    options,
    () => new UiListPageRuntime(context, entityKey, createUiBrowserSurfaceResourcePort(), options),
  );
}
