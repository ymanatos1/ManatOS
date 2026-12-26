import { resolveMetadataText, type MetadataLanguage } from '@manatos/shared/modern';
import {
  initialOrgView,
  orgPresentation,
  orgPresentationOptions,
  orgZoom,
  revealOrgFocus,
  toggleOrgNode,
  type OrgDisplayNode,
  type OrgPresentation,
  type OrgViewState,
  type UiEntryLayoutItem,
  type UiEntryLevel,
  type UiRuntimeCatalogue,
} from '@manatos/shared-ui';
import { renderNativeComponent } from '../../../native-template.js';
import { escapeHtml } from '../../../../rendering/html.js';
import { entryLayoutSpan } from '../../fields/FormField.js';

type Item = Extract<UiEntryLayoutItem, { kind: 'component' }>;
export interface EjsOrgPort {
  open(tabId: string, key: string): void;
  retry(): void;
}
export function renderEntryOrg(item: UiEntryLayoutItem): string {
  if (item.kind !== 'component') throw new Error('Invalid Organization occurrence.');
  return renderNativeComponent('Org', { Id: item.layoutId, Span: entryLayoutSpan(item.span) });
}
type Mounted = {
  state: OrgViewState;
  model: OrgPresentation;
  item: Item;
  language: MetadataLanguage;
  signature: string;
  tabId: string;
  port: EjsOrgPort;
  revealed: boolean;
};
const mounted = new WeakMap<HTMLElement, Mounted>();
const text = (key: string, language: MetadataLanguage) =>
  resolveMetadataText('@UIS.' + key, language);

function renderNode(node: OrgDisplayNode, state: Mounted): string {
  const expanded = !state.state.collapsed.has(node.key);
  const title = [node.name, node.typeName, node.inactive ? text('OrgInactive', state.language) : '']
    .filter(Boolean)
    .join(' · ');
  const toggleLabel = text(expanded ? 'OrgCollapse' : 'OrgExpand', state.language);
  const toggle = node.children.length
    ? `<button type="button" class="manatos-org-toggle" aria-expanded="${expanded}" aria-label="${escapeHtml(toggleLabel)}" title="${escapeHtml(toggleLabel)}" data-org-toggle="${escapeHtml(node.key)}"><i class="bi bi-chevron-${expanded ? 'down' : 'right'}" aria-hidden="true"></i></button>`
    : '<span class="manatos-org-toggle-spacer" aria-hidden="true"></span>';
  return renderNativeComponent(
    'OrgNode',
    {
      Key: node.key,
      Current: String(node.current),
      Disabled: node.clickable ? '' : 'disabled',
      Inactive: String(node.inactive),
      Title: title,
    },
    {
      Toggle: toggle,
      Label: node.labelHtml,
      Children:
        expanded && node.children.length
          ? '<ul class="manatos-org-children">' +
            node.children.map((child) => renderNode(child, state)).join('') +
            '</ul>'
          : '',
    },
  );
}

function paint(mount: HTMLElement, state: Mounted, reveal = false): void {
  const ready = state.model.status === 'ready' && !!state.model.root;
  mount.setAttribute('aria-busy', String(state.model.status === 'loading'));
  const toolbar = mount.querySelector<HTMLElement>('[data-org-toolbar]')!;
  const loading = mount.querySelector<HTMLElement>('[data-org-loading]')!;
  const error = mount.querySelector<HTMLElement>('[data-org-error]')!;
  const viewport = mount.querySelector<HTMLElement>('[data-org-viewport]')!;
  const graph = mount.querySelector<HTMLElement>('[data-org-graph]')!;
  toolbar.hidden = !ready;
  loading.hidden = state.model.status !== 'loading';
  error.hidden = state.model.status !== 'error';
  viewport.hidden = !ready;
  mount.querySelector<HTMLElement>('[data-org-loading-label]')!.textContent = text(
    'EntryLoading',
    state.language,
  );
  mount.querySelector<HTMLElement>('[data-org-error-label]')!.textContent = text(
    'OrgUnavailable',
    state.language,
  );
  mount.querySelector<HTMLElement>('[data-org-command="retry"]')!.textContent = text(
    'OrgRetry',
    state.language,
  );
  const labels = {
    tree: 'OrgTree',
    chart: 'OrgChart',
    out: 'OrgZoomOut',
    in: 'OrgZoomIn',
    reset: 'OrgResetZoom',
  } as const;
  const options = orgPresentationOptions(state.item.component);
  for (const [command, label] of Object.entries(labels)) {
    const button = mount.querySelector<HTMLButtonElement>(`[data-org-command="${command}"]`)!;
    const caption = text(label, state.language);
    button.title = caption;
    button.setAttribute('aria-label', caption);
    if (command === 'tree' || command === 'chart') {
      button.hidden = !options.modes.includes(command);
      const selected = state.state.mode === command;
      button.classList.toggle('btn-primary', selected);
      button.classList.toggle('btn-outline-secondary', !selected);
      button.setAttribute('aria-pressed', String(selected));
    }
  }
  mount.querySelector<HTMLElement>('[data-org-zoom-controls]')!.hidden =
    state.state.mode !== 'chart';
  graph.dataset['orgMode'] = state.state.mode;
  graph.style.zoom = String(state.state.mode === 'chart' ? state.state.zoom : 1);
  graph.innerHTML =
    ready && state.model.root
      ? '<ul class="manatos-org-root">' + renderNode(state.model.root, state) + '</ul>'
      : '';
  if (ready && reveal)
    requestAnimationFrame(() => {
      if (
        mount.isConnected &&
        mounted.get(mount) === state &&
        !viewport.hidden &&
        viewport.clientWidth
      ) {
        revealOrgFocus(viewport);
        state.revealed = true;
      }
    });
}

function attach(mount: HTMLElement, state: Mounted): void {
  mount.addEventListener('click', (event) => {
    const button =
      event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button') : null;
    if (!button || button.disabled || !mount.contains(button)) return;
    if (button.dataset['orgCommand'] === 'retry') {
      state.port.retry();
      return;
    }
    if (state.model.status !== 'ready') return;
    const node = button.dataset['orgNode'];
    if (node) {
      state.port.open(state.tabId, node);
      return;
    }
    const toggle = button.dataset['orgToggle'];
    if (toggle) state.state = toggleOrgNode(state.state, toggle);
    else {
      const command = button.dataset['orgCommand'];
      if (command === 'tree' || command === 'chart') {
        if (!orgPresentationOptions(state.item.component).modes.includes(command)) return;
        state.state = { ...state.state, mode: command };
      } else if (command === 'in' || command === 'out') {
        state.state = {
          ...state.state,
          zoom: orgZoom(state.state.zoom * (command === 'in' ? 1.2 : 1 / 1.2)),
        };
      } else if (command === 'reset') {
        state.state = { ...state.state, zoom: 1 };
      } else return;
    }
    const viewport = mount.querySelector<HTMLElement>('[data-org-viewport]')!;
    const left = viewport.scrollLeft;
    const top = viewport.scrollTop;
    paint(mount, state);
    viewport.scrollLeft = left;
    viewport.scrollTop = top;
    if (toggle) {
      const replacement = [...mount.querySelectorAll<HTMLButtonElement>('[data-org-toggle]')].find(
        (candidate) => candidate.dataset['orgToggle'] === toggle,
      );
      replacement?.focus({ preventScroll: true });
    }
  });
}
export function updateEntryOrganizations(
  panel: HTMLElement,
  items: readonly UiEntryLayoutItem[],
  level: UiEntryLevel,
  tabId: string,
  language: MetadataLanguage,
  runtime: UiRuntimeCatalogue | undefined,
  port: EjsOrgPort,
): void {
  const visit = (children: readonly UiEntryLayoutItem[]) => {
    for (const item of children) {
      if ('content' in item) {
        visit(item.content);
        continue;
      }
      if (item.kind !== 'component' || item.component.key !== 'org') continue;
      const mount = [
        ...panel.querySelectorAll<HTMLElement>('[data-entry-component-key="org"]'),
      ].find((element) => element.dataset['entryLayoutId'] === item.layoutId);
      if (!mount) continue;
      let state = mounted.get(mount);
      if (!state) {
        state = {
          state: initialOrgView(orgPresentationOptions(item.component)),
          model: { status: 'loading', root: null, focusKey: null },
          item,
          language,
          signature: '',
          tabId,
          port,
          revealed: false,
        };
        mounted.set(mount, state);
        attach(mount, state);
      }
      state.port = port;
      state.item = item;
      state.language = language;
      const resource = level.data.organizations?.[tabId];
      const signature = JSON.stringify([
        resource?.generation,
        resource?.status,
        item.component.options,
        language,
        level.state.entry.mode,
        level.state.entry.loading,
        level.state.entry.switching,
        level.state.entry.authorizationRefreshPending,
        level.state.entry.recoveryFailed,
      ]);
      const active = level.state.entry.activeTab === tabId;
      if (state.signature === signature) {
        if (active && !state.revealed && state.model.status === 'ready') {
          const viewport = mount.querySelector<HTMLElement>('[data-org-viewport]')!;
          if (viewport.clientWidth) {
            revealOrgFocus(viewport);
            state.revealed = true;
          }
        }
        continue;
      }
      state.model = orgPresentation(level, tabId, item.component, runtime, language);
      state.signature = signature;
      // Resource and visibility changes update the data projection, not the
      // presentation state initialized by this mounted Org occurrence.
      paint(mount, state, active && !state.revealed);
    }
  };
  visit(items);
}
