import { uiInvocationEntityKey } from '@manatos/shared-ui';
import type { Ctx2UiListRuntime, Ctx2UiRoot, Ctx2UiSurfaceRuntime } from '@manatos/shared-ui';

/**
 * Angular List popup chrome attaches to an EXISTING CTX2 List, never creating
 * a second List, context tree, or reactive graph. The active Popup manager
 * remains responsible for releasing its own registered ComponentRef.
 *
 * The `deleting` callback is pre-detach: defer Angular cleanup so no DOM or
 * popup-manager action is taken inside CTX2's deletion notification. The
 * notification is node-identity scoped, not a subscription to a reused path.
 */
export function bindNgNativeListPopupOwner(
  root: Ctx2UiRoot,
  runtime: Ctx2UiListRuntime,
  parent: Ctx2UiSurfaceRuntime | null,
  expected: Readonly<{ entityKey: string; parentLevelPath: string }>,
  onRetired: () => void,
): () => void {
  const level = runtime.isActive ? runtime.level : null;
  if (
    !root.isReady ||
    !parent?.isActive ||
    !runtime.isActive ||
    root.context.getNode(parent.levelPath) !== parent.level ||
    root.context.getNode(runtime.levelPath) !== runtime.surface.level ||
    parent.level.getChild('level') !== runtime.surface.level ||
    runtime.levelPath !== `${parent.levelPath}.level` ||
    expected.parentLevelPath !== parent.levelPath ||
    level?.control.host !== 'popup' ||
    level.control.kind !== 'list' ||
    uiInvocationEntityKey(level.control.invocation.entityName) !== expected.entityKey ||
    level.control.invocation.purpose !== 'select' ||
    level.control.invocation.behavior.selection === 'none' ||
    level.state.list.selectionMode !== level.control.invocation.behavior.selection
  ) {
    throw new Error('Native Angular List Popup requires its exact attached physical selector');
  }

  let stopped = false;
  let scheduled = false;
  const stopNode = root.context.subscribe(
    runtime.surface.level,
    'deleting',
    () => {
      if (stopped || scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        if (!stopped) onRetired();
      });
    },
    { includeDescendants: false, label: 'ng-native-list-popup:owner-retirement' },
  );
  return () => {
    if (stopped) return;
    stopped = true;
    stopNode();
  };
}
