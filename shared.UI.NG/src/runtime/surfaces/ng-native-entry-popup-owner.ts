import { uiInvocationEntityKey } from '@manatos/shared-ui';
import type { Ctx2UiEntryPageRuntime, Ctx2UiRoot, Ctx2UiSurfaceRuntime } from '@manatos/shared-ui';

/** Angular Entry popup chrome observes one ALREADY created physical child.
 * The manager creates/owns the business runtime; this binds only its lifecycle.
 * `deleting` is pre-detach, so Angular cleanup is deferred to a microtask. */
export function bindNgNativeEntryPopupOwner(
  root: Ctx2UiRoot,
  runtime: Ctx2UiEntryPageRuntime,
  parent: Ctx2UiSurfaceRuntime | null,
  expected: Readonly<{
    entityKey: string;
    parentLevelPath: string;
    recordId: string;
    mode: 'view' | 'edit' | 'create';
  }>,
  onRetired: () => void,
): () => void {
  const matches = (): boolean => {
    if (
      !root.isReady ||
      !parent?.isActive ||
      !runtime.isActive ||
      !runtime.content ||
      root.context.getNode(parent.levelPath) !== parent.level ||
      root.context.getNode(runtime.levelPath) !== runtime.surface.level ||
      parent.level.getChild('level') !== runtime.surface.level ||
      runtime.levelPath !== `${parent.levelPath}.level` ||
      expected.parentLevelPath !== parent.levelPath
    )
      return false;
    const level = runtime.level;
    const invocation = level.control.invocation;
    return (
      level.control.host === 'popup' &&
      level.control.kind === 'entry' &&
      uiInvocationEntityKey(invocation.entityName) === expected.entityKey &&
      invocation.recordId === expected.recordId &&
      invocation.purpose === expected.mode
    );
  };
  if (!matches())
    throw new Error('Native Angular Entry Popup requires its exact physical Entry owner');
  let stopped = false;
  let queued = false;
  const stop = root.context.subscribe(
    runtime.surface.level,
    'deleting',
    () => {
      if (stopped || queued) return;
      queued = true;
      queueMicrotask(() => {
        if (!stopped) onRetired();
      });
    },
    { includeDescendants: false, label: 'ng-native-entry-popup:retirement' },
  );
  if (!matches()) {
    stop();
    throw new Error('Native Angular Entry Popup retired during binding');
  }
  return () => {
    if (stopped) return;
    stopped = true;
    stop();
  };
}
