import {
  defaultOrgView,
  entryPhotoField,
  prepareEntryRepresentation,
  resolveMetadataText,
  type MetadataLanguage,
  type OrgViewMode,
  type SysBOUIComponentMetadata,
} from '@manatos/shared/modern';
import { escapeFieldHtml, uiEntryLabelPrefix } from '../../fields/field-types.js';
import type { UiEntryLevel } from '../../entry/EntryContentRuntime.js';
import type { UiRuntimeCatalogue } from '../../../runtime/ctx2-ui-root.js';

export interface OrgDisplayNode {
  readonly key: string;
  readonly name: string;
  readonly typeName: string | null;
  readonly labelHtml: string;
  readonly inactive: boolean;
  readonly current: boolean;
  readonly clickable: boolean;
  readonly children: OrgDisplayNode[];
}
export interface OrgPresentation {
  readonly status: 'loading' | 'ready' | 'error';
  readonly root: OrgDisplayNode | null;
  readonly focusKey: string | null;
}
export interface OrgPresentationOptions {
  readonly modes: readonly OrgViewMode[];
  readonly defaultView: OrgViewMode;
}
export function orgPresentationOptions(
  component?: SysBOUIComponentMetadata,
): OrgPresentationOptions {
  const values = component?.options?.['viewModes'];
  const modes = Array.isArray(values)
    ? values.filter((mode): mode is OrgViewMode => mode === 'tree' || mode === 'chart')
    : (['tree', 'chart'] as const);
  const requested = component?.options?.['defaultView'];
  const defaultView =
    (requested === 'tree' || requested === 'chart') && modes.includes(requested)
      ? requested
      : defaultOrgView(modes);
  return { modes, defaultView };
}

/** One canonical representation and ordering for both native renderers. Only the
 * Entry's authorized context snapshot is consumed; no data is fetched here. */
export function orgPresentation(
  level: UiEntryLevel | null,
  tabId: string,
  component: SysBOUIComponentMetadata,
  runtime: UiRuntimeCatalogue | undefined,
  language: MetadataLanguage,
): OrgPresentation {
  const empty = (status: OrgPresentation['status']): OrgPresentation => ({
    status,
    root: null,
    focusKey: null,
  });
  if (
    !level ||
    level.state.entry.mode === 'create' ||
    level.state.entry.authorizationRefreshPending ||
    level.state.entry.recoveryFailed ||
    level.state.entry.loading ||
    level.state.entry.switching
  )
    return empty('loading');
  const resource = level.data.organizations?.[tabId];
  if (
    !resource ||
    resource.viewKey !== level.state.entry.uiViewKey ||
    resource.recordId !== level.data.original?.id ||
    resource.configuration !== JSON.stringify(component.options ?? {}) ||
    resource.status === 'loading'
  )
    return empty('loading');
  if (resource.status !== 'ready' || !resource.snapshot || !runtime) return empty('error');
  try {
    const snapshot = resource.snapshot;
    const focus = snapshot.nodes.find((node) => node.key === snapshot.focusKey);
    if (!focus) return empty('error');
    const representations = new Map<string, ReturnType<typeof prepareEntryRepresentation>>();
    const nodes = new Map<string, OrgDisplayNode>();
    for (const node of snapshot.nodes) {
      if (nodes.has(node.key)) return empty('error');
      const metadata = runtime.entityMetadata(node.entityKey);
      if (!metadata || !node.record || node.record.id !== node.id) return empty('error');
      let represent = representations.get(node.entityKey);
      if (!represent) {
        represent = prepareEntryRepresentation(
          metadata,
          runtime.entityUIMetadata(node.entityKey),
          (key) => runtime.enumItems(key),
        );
        representations.set(node.entityKey, represent);
      }
      const display = represent(node.record, { language, referenceData: snapshot.references });
      nodes.set(node.key, {
        key: node.key,
        name: display.name,
        typeName: display.typeName ?? resolveMetadataText(metadata.label, language),
        labelHtml:
          uiEntryLabelPrefix(display, node.entityKey, node.id, entryPhotoField(metadata)) +
          escapeFieldHtml(display.name),
        inactive: node.record['enabled'] === false,
        current: node.key === snapshot.focusKey,
        clickable: node.entityKey !== focus.entityKey || node.id !== focus.id,
        children: [],
      });
    }
    const root = nodes.get(snapshot.rootKey);
    if (!root || !nodes.has(snapshot.focusKey)) return empty('error');
    for (const node of snapshot.nodes) {
      if (node.parentKey === null) {
        if (node.key !== snapshot.rootKey) return empty('error');
        continue;
      }
      const parent = nodes.get(node.parentKey);
      if (!parent || node.key === snapshot.rootKey) return empty('error');
      parent.children.push(nodes.get(node.key)!);
    }
    const visited = new Set<string>();
    const pending = [root];
    const collator = new Intl.Collator(language === 'EL' ? 'el' : 'en', { sensitivity: 'base' });
    while (pending.length) {
      const current = pending.pop()!;
      if (visited.has(current.key)) return empty('error');
      visited.add(current.key);
      current.children.sort(
        (a, b) => collator.compare(a.name, b.name) || a.key.localeCompare(b.key),
      );
      for (const child of current.children) pending.push(child);
    }
    if (visited.size !== nodes.size) return empty('error');
    return { status: 'ready', root, focusKey: snapshot.focusKey };
  } catch {
    return empty('error');
  }
}

/** Local, presentation-only state. It cannot change a record or relationship. */
export interface OrgViewState {
  readonly mode: OrgViewMode;
  readonly collapsed: ReadonlySet<string>;
  readonly zoom: number;
}
export const initialOrgView = (options: OrgPresentationOptions): OrgViewState => ({
  mode: options.defaultView,
  collapsed: new Set<string>(),
  zoom: 1,
});
export function toggleOrgNode(state: OrgViewState, key: string): OrgViewState {
  const collapsed = new Set(state.collapsed);
  if (collapsed.has(key)) collapsed.delete(key);
  else collapsed.add(key);
  return { ...state, collapsed };
}
export const orgZoom = (value: number): number => Math.max(0.5, Math.min(2, value));

export function revealOrgFocus(viewport: HTMLElement): void {
  const focus = viewport.querySelector<HTMLElement>('[data-org-current="true"]');
  if (!focus || !viewport.clientWidth || !viewport.clientHeight) return;
  const bounds = viewport.getBoundingClientRect();
  const target = focus.getBoundingClientRect();
  viewport.scrollLeft += target.left + target.width / 2 - (bounds.left + bounds.width / 2);
  viewport.scrollTop += target.top + target.height / 2 - (bounds.top + bounds.height / 2);
}
