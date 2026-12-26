import type { UiEntryLayoutItem, UiEntryTab } from '@manatos/shared-ui';

// Native EJS and CTX ownership must agree on what constitutes a structural change.
export { uiEntryTabsStructureSignature as entryTabStructureSignature } from '@manatos/shared-ui';

function geometry(item: UiEntryLayoutItem): unknown {
  return {
    id: item.layoutId,
    span: item.span,
    ...('content' in item ? { content: item.content.map(geometry) } : {}),
  };
}

/** Geometry can be reprojected in place, without replacing mounted Field owners. */
export function entryTabGeometrySignature(tabs: readonly UiEntryTab[]): string {
  return JSON.stringify(
    tabs.map((tab) => ({
      id: tab.id,
      mode: tab.layoutMode,
      layout: tab.layout.map(geometry),
    })),
  );
}

const kindClass: Readonly<Record<UiEntryLayoutItem['kind'], string>> = {
  field: 'manatos-entry-layout-field',
  break: 'manatos-entry-break',
  spacer: 'manatos-entry-spacer',
  collection: 'manatos-entry-related',
  component: 'manatos-entry-deferred',
  deferred: 'manatos-entry-deferred',
  action: 'manatos-entry-layout-action',
  column: 'manatos-entry-group',
  inline: 'manatos-entry-group',
};

/** The existing FormField carries the layout ID inside its Field wrapper. */
function mountedLayoutId(element: Element): string | null {
  if (element.classList.contains('manatos-entry-layout-field'))
    return (
      element.querySelector('[data-entry-layout-id]')?.getAttribute('data-entry-layout-id') ?? null
    );
  return element.getAttribute('data-entry-layout-id');
}

type GeometryUpdate = { readonly element: HTMLElement; readonly span: number };

/** Validate the complete live layout before touching any geometry. A mismatch
 * asks the host to use its existing structural remount/recovery path instead.
 * No Field listeners, DOM nodes, or transient control values are touched here. */
export function updateEntryTabGeometry(element: HTMLElement, tabs: readonly UiEntryTab[]): boolean {
  const updates: GeometryUpdate[] = [];
  const panels: HTMLElement[] = [];
  const visit = (grid: Element | null, items: readonly UiEntryLayoutItem[]): boolean => {
    if (!grid?.classList.contains('manatos-entry-fields')) return false;
    const children = Array.from(grid.children) as HTMLElement[];
    if (children.length !== items.length) return false;
    const mounted = new Map<string, HTMLElement>();
    for (const child of children) {
      const id = mountedLayoutId(child);
      if (id === null || mounted.has(id)) return false;
      mounted.set(id, child);
    }
    for (const item of items) {
      const child = mounted.get(item.layoutId);
      const expected =
        item.kind === 'component' && item.component.key === 'collection-editor'
          ? 'manatos-entry-collection-editor'
          : item.kind === 'component' && item.component.key === 'org'
            ? 'manatos-org'
            : kindClass[item.kind];
      if (!child?.classList.contains(expected)) return false;
      if ('content' in item && !visit(child.firstElementChild, item.content)) return false;
      if (item.kind !== 'break') updates.push({ element: child, span: item.span });
    }
    return true;
  };
  for (const [index, tab] of tabs.entries()) {
    const panel = element.querySelector<HTMLElement>(`[data-entry-tab-index="${index}"]`);
    if (!panel || panel.id !== `entry-panel-${tab.id}`) return false;
    panels.push(panel);
    if (!visit(panel.firstElementChild, tab.layout)) return false;
  }
  if (element.querySelectorAll('[data-entry-tab-index]').length !== tabs.length) return false;
  for (const [index, panel] of panels.entries()) {
    panel.dataset['entryLayoutMode'] = tabs[index]!.layoutMode;
    panel.dataset['entryReadonly'] = String(tabs[index]!.readOnly === true);
  }
  for (const { element: target, span } of updates)
    target.style.setProperty('--manatos-entry-span', String(span));
  return true;
}
