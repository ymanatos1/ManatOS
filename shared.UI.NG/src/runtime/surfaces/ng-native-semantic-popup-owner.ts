import type { Ctx2UiPopupRuntime, Ctx2UiRoot, Ctx2UiSurfaceRuntime } from '@manatos/shared-ui';
import type { Ctx2Node } from '@manatos/shared/context2';
import type { NgNativePopupParents } from './ng-native-popup-parents';

/** Exact physical Angular semantic Popup binding. Neither this binding nor its
 * deletion observer owns CTX mutation or a second Popup/Flow runtime. */
export interface NgNativeSemanticPopupOwner {
  isCurrent(): boolean;
  stop(): void;
}

export function bindNgNativeSemanticPopupOwner(
  root: Ctx2UiRoot,
  parent: Ctx2UiSurfaceRuntime,
  runtime: Ctx2UiPopupRuntime,
  parents: NgNativePopupParents,
  onRetired: () => void,
): NgNativeSemanticPopupOwner {
  const generation = root.sessionGeneration;
  if (
    parents.root !== root ||
    !parents.isCurrent(parent) ||
    !runtime.isActive ||
    parent.levelPath + '.level' !== runtime.levelPath ||
    parent.level.getChild('level') !== runtime.surface.level ||
    root.context.getNode(runtime.levelPath) !== runtime.surface.level
  ) {
    throw new Error('Native semantic Popup requires its exact registered physical parent');
  }
  const level = runtime.surface.level;
  const releaseRegistration = parents.register(runtime.surface);
  let stopped = false;
  let queued = false;
  let stopDeleting = () => {};
  let stopUser = () => {};
  let stopPlatform = () => {};
  const isCurrent = (): boolean =>
    !stopped &&
    root.isReady &&
    root.sessionGeneration === generation &&
    parents.isCurrent(parent) &&
    parents.isCurrent(runtime.surface) &&
    runtime.isActive &&
    parent.level.getChild('level') === level &&
    root.context.getNode(runtime.levelPath) === level;
  const scheduleRetirement = (): void => {
    if (stopped || queued) return;
    queued = true;
    // `deleting` is pre-detach; user/platform notifications can precede a
    // generation increment. Never touch CTX or Angular in either callback.
    queueMicrotask(() => {
      queued = false;
      if (!stopped && !isCurrent()) onRetired();
    });
  };
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    stopDeleting();
    stopUser();
    stopPlatform();
    releaseRegistration();
  };
  try {
    stopDeleting = root.context.subscribe(level, 'deleting', scheduleRetirement, {
      includeDescendants: false,
      label: 'ng-native-semantic-popup:retirement',
    });
    stopUser = root.context.subscribe('ctx.runtime.user', 'change', scheduleRetirement, {
      includeDescendants: true,
      label: 'ng-native-semantic-popup:user-generation',
    });
    stopPlatform = root.context.subscribe(
      'ctx.company.currentPlatform',
      'change',
      scheduleRetirement,
      { includeDescendants: false, label: 'ng-native-semantic-popup:platform-generation' },
    );
    if (!isCurrent()) throw new Error('Native semantic Popup retired during Angular binding');
  } catch (error) {
    stop();
    throw error;
  }
  return { isCurrent, stop };
}

/** Stateless presentation snapshot from the LIVE physical tree. Array indices
 * remain arrays (CTX2 stores array elements as physical indexed children).
 * This is never a second mutable company/CTX owner. */
export function nativePopupPresentationValue(node: Ctx2Node): unknown {
  const children = node.getChildren();
  const value = node.getValue();
  if (!children.length) return value === undefined ? undefined : structuredClone(value);
  if (node.getJSType() === 'array') {
    const result: unknown[] = new Array(Array.isArray(value) ? value.length : 0);
    for (const child of children) {
      const index = child.getName();
      if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0)
        throw new Error('Invalid physical native Popup presentation array index');
      result[index] = nativePopupPresentationValue(child);
    }
    return result;
  }
  return Object.fromEntries(
    children.map((child) => [String(child.getName()), nativePopupPresentationValue(child)]),
  );
}

/** Retire only our *own* still-attached physical popup after a completed
 * authorization/ownership notification. Invoked by the Angular callback in
 * a microtask, NEVER from CTX2's `deleting` notification. Emitting the native
 * disposing event is essential: the original FlowRunner waits on it. */
export function disposeRetiredNgNativeSemanticPopup(
  root: Ctx2UiRoot,
  parent: Ctx2UiSurfaceRuntime,
  runtime: Ctx2UiPopupRuntime,
  closePhysicalChildren: (surface: Ctx2UiSurfaceRuntime) => void,
): boolean {
  const level = runtime.surface.isActive ? runtime.surface.level : null;
  if (
    !root.isReady ||
    !level ||
    !parent.isActive ||
    root.context.getNode(parent.levelPath) !== parent.level ||
    root.context.getNode(runtime.levelPath) !== level ||
    parent.level.getChild('level') !== level
  )
    return false;
  closePhysicalChildren(runtime.surface);
  if (runtime.surface.hasChild())
    throw new Error('Native semantic Popup retirement requires child-first cleanup');
  // Exact identity still protects the original owner after arbitrary callbacks.
  if (
    !runtime.surface.isActive ||
    root.context.getNode(runtime.levelPath) !== level ||
    parent.level.getChild('level') !== level
  )
    return false;
  runtime.dispose();
  return true;
}
