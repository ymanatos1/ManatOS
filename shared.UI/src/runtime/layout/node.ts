import type { UiSemanticLayoutNode } from '../component.js';

/**
 * Canonical CTX semantic node-properties symbol.
 * Properties are non-enumerable so they do not appear as
 * ordinary #layout children in the CTX debugger.
 */
export const UI_LAYOUT_NODE_PROPERTIES = Symbol.for('manatos.ctx.node-properties');

/**
 * Construct a semantic layout node without depending on
 * pages, popups, Angular, or EJS.
 *
 * The caller supplies the renderer reference and DOM selector.
 * The owning surface remains responsible for CTX publication.
 */
export function createUiSemanticLayoutNode(
  kind: string,
  id: string,
  rendererRef: string,
  domSelector: string,
  children: Record<string, UiSemanticLayoutNode> = {},
  field?: string,
  traverseChildren = false,
  additionalProperties: Readonly<Record<string, string>> = {},
): UiSemanticLayoutNode {
  Object.defineProperty(children, UI_LAYOUT_NODE_PROPERTIES, {
    value: Object.freeze({
      ...additionalProperties,
      key: id,
      kind,
      ...(field ? { field } : {}),
      rendererRef,
      domSelector,
      ...(traverseChildren ? { traverseChildren: true } : {}),
    }),
    enumerable: false,
  });

  return children;
}

/**
 * Read the SAME authored layout descriptor from either representation:
 * legacy semantic objects keep it under a non-enumerable Symbol, while native
 * CTX2 layout nodes own the (frozen) descriptor directly as their JS value.
 *
 * The caller must prove native layout-node Kind before allowing the value
 * representation. Ordinary CTX data objects must never become DOM selectors.
 */
export function readUiSemanticLayoutNodeProperties(
  value: unknown,
  nativeLayoutValue = false,
): {
  readonly kind?: string;
  readonly key?: string;
  readonly rendererRef?: string;
  readonly domSelector?: string;
  readonly traverseChildren?: boolean;
} | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  try {
    const metadata = nativeLayoutValue
      ? value
      : (value as Record<symbol, unknown>)[UI_LAYOUT_NODE_PROPERTIES];
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
    const props = metadata as Record<string, unknown>;
    if (
      nativeLayoutValue &&
      (typeof props['kind'] !== 'string' ||
        typeof props['key'] !== 'string' ||
        typeof props['rendererRef'] !== 'string' ||
        typeof props['domSelector'] !== 'string')
    )
      return null;
    return {
      ...(typeof props['kind'] === 'string' ? { kind: props['kind'] } : {}),
      ...(typeof props['key'] === 'string' ? { key: props['key'] } : {}),
      ...(typeof props['rendererRef'] === 'string' ? { rendererRef: props['rendererRef'] } : {}),
      ...(typeof props['domSelector'] === 'string' ? { domSelector: props['domSelector'] } : {}),
      ...(props['traverseChildren'] === true ? { traverseChildren: true } : {}),
    };
  } catch {
    // Optional renderer presentation metadata must not break CTX inspection.
    return null;
  }
}

/** True only for actual native UI layout nodes, never user data. */
export function isNativeUiLayoutKind(kind: string | null | undefined): boolean {
  return kind === 'ui-layout' || kind === 'ui-layout-node';
}

/**
 * Preserve the semantic metadata when replacing a layout node.
 * The original property descriptor is retained, including its
 * non-enumerable status and immutability characteristics.
 */
export function copyUiSemanticLayoutNodeMetadata(
  source: object,
  destination: UiSemanticLayoutNode,
): void {
  const descriptor = Object.getOwnPropertyDescriptor(source, UI_LAYOUT_NODE_PROPERTIES);

  if (descriptor) {
    Object.defineProperty(destination, UI_LAYOUT_NODE_PROPERTIES, descriptor);
  }
}

/**
 * Reject unsafe semantic layout member names before they are
 * used as object keys or appended to CTX paths.
 */
export function validateUiSemanticLayoutMember(member: string): void {
  if (!member || member === '__proto__' || member === 'prototype' || member === 'constructor') {
    throw new Error(`Invalid embedded layout member: ${member}`);
  }
}
