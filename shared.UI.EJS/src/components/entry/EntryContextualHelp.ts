import {
  uiEntryContextualHelp,
  type Ctx2UiEntryPageRuntime,
  type UiEntryLayoutItem,
  type UiEntryTab,
  type UiEntryHelpContent,
} from '@manatos/shared-ui';
import { resolveMetadataText, type MetadataLanguage } from '@manatos/shared/modern';

type ComponentItem = Extract<UiEntryLayoutItem, { kind: 'component' }>;

function allHelp(items: readonly UiEntryLayoutItem[]): ComponentItem[] {
  return items.flatMap((item) =>
    item.kind === 'component' && item.component.key === 'contextual-help'
      ? [item]
      : 'content' in item
        ? allHelp(item.content)
        : [],
  );
}

function appendText(
  parent: HTMLElement,
  tag: 'p' | 'div' | 'li' | 'strong',
  value: string,
): HTMLElement {
  const node = parent.ownerDocument.createElement(tag);
  node.textContent = value;
  parent.append(node);
  return node;
}

/** Separate native elementary child lifecycle; no Field or Entry persistence ownership. */
export class EntryContextualHelp {
  private definitions: readonly Readonly<Record<string, unknown>>[] = [];
  private status: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  private destroyed = false;
  private scope: HTMLElement | null = null;
  private readonly initialized = new WeakSet<HTMLDetailsElement>();

  constructor(
    private readonly runtime: Ctx2UiEntryPageRuntime,
    private readonly tabs: (locale?: MetadataLanguage) => readonly UiEntryTab[],
    private readonly language: () => MetadataLanguage,
    private readonly active: () => boolean,
    private readonly panelLanguage: (panel: HTMLElement) => MetadataLanguage = () =>
      this.language(),
  ) {}

  mount(scope: HTMLElement): void {
    if (this.destroyed) return;
    this.scope = scope;
    if (this.status === 'idle' && this.tabs().some((tab) => allHelp(tab.layout).length)) {
      this.status = 'loading';
      void this.runtime.loadProviderDefinitions().then(
        (result) => {
          if (!this.destroyed && this.active()) {
            this.definitions = result.providers;
            this.status = 'ready';
            this.update();
          }
        },
        () => {
          if (!this.destroyed && this.active()) {
            this.status = 'error';
            this.update();
          }
        },
      );
    }
    this.update();
  }

  update(languageOnly = false): void {
    if (!this.active() || !this.scope || this.destroyed) return;
    const tabs = this.tabs();
    const localized = new Map([[this.language(), tabs]]);
    for (const [index, tab] of tabs.entries()) {
      const panel = this.scope.querySelector<HTMLElement>(`[data-entry-tab-index="${index}"]`);
      if (!panel || (languageOnly && panel.hidden)) continue;
      const language = this.panelLanguage(panel);
      let projection = localized.get(language);
      if (!projection) {
        projection = this.tabs(language);
        localized.set(language, projection);
      }
      const layout = projection.find((candidate) => candidate.id === tab.id)?.layout ?? tab.layout;
      for (const item of allHelp(layout)) {
        const node = Array.from(
          panel.querySelectorAll<HTMLElement>('[data-entry-component-key="contextual-help"]'),
        ).find((part) => part.dataset['entryLayoutId'] === item.layoutId);
        if (!node) continue;
        const details = node.querySelector('details');
        const title = node.querySelector<HTMLElement>('[data-entry-help-title]');
        const body = node.querySelector<HTMLElement>('[data-entry-help-content]');
        if (!details || !title || !body) continue;
        if (!this.initialized.has(details)) {
          details.open = item.component.options?.['initiallyCollapsed'] === false;
          this.initialized.add(details);
        }
        const help = uiEntryContextualHelp(
          item.component,
          this.runtime.level.data.current,
          this.definitions,
          this.runtime.presentationExpressionContext,
        );
        title.textContent = help?.title ?? item.label;
        body.replaceChildren();
        if (help) this.paint(body, help, language);
        else
          appendText(
            body,
            'p',
            resolveMetadataText(
              this.status === 'loading' ? '@UIS.EntryHelpLoading' : '@UIS.EntryHelpUnavailable',
              language,
            ),
          );
      }
    }
  }

  private paint(body: HTMLElement, help: UiEntryHelpContent, language: MetadataLanguage): void {
    if (help.introduction) appendText(body, 'p', help.introduction);
    const steps = (parent: HTMLElement, values: readonly string[]): void => {
      const list = parent.ownerDocument.createElement('ul');
      for (const step of values) appendText(list, 'li', step);
      parent.append(list);
    };
    if (help.steps?.length) steps(body, help.steps);
    if (help.configuredRule) {
      appendText(body, 'p', help.configuredRule).className = 'manatos-entry-help-rule';
    }
    for (const section of help.sections ?? []) {
      const group = body.ownerDocument.createElement('div');
      group.className = 'manatos-entry-help-section';
      const heading = appendText(group, 'div', section.title);
      heading.className = 'manatos-entry-help-section-title';
      steps(group, section.steps);
      body.append(group);
    }
    if (help.warning) {
      const warning = body.ownerDocument.createElement('p');
      warning.className = 'manatos-entry-help-warning';
      appendText(warning, 'strong', resolveMetadataText('@UIS.EntryHelpImportant', language));
      warning.append(body.ownerDocument.createTextNode(` ${help.warning}`));
      body.append(warning);
    }
  }

  dispose(): void {
    this.destroyed = true;
    this.scope = null;
    this.definitions = [];
  }
}
