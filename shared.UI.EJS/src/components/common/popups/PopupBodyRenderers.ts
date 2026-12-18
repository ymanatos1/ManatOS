import type { PopupPresentationRuntime } from '../../surfaces/PopupPresentationContracts.js';
/** UIS boundary: The registry selects body-specific native presenters and credentials policy; the PopupBase host only mounts and manages lifetimes. This ownership separation is intentional; preserve it in future migrations. */
/**
 * EJS Popup body capability registry.
 * Each presenter owns its markup and presentation refresh; the popup host only
 * mounts views, routes native events and manages the Surface lifetime.
 * Popup IDs never select a body renderer; definitions declare a capability.
 */
import {
  type UiPopupPresentation,
  type UiPopupTabDefinition,
  type UiPageTemplateContext,
} from '@manatos/shared-ui';
import { AuthPopupContent } from '../../auth/AuthPopupContent.js';
import {
  authCredentialReader,
  type PopupCredentialReader,
} from '../../auth/AuthCredentialAccess.js';
import { MessagePopupContent } from './MessagePopupContent.js';
import { ChangeReportContent } from '../change-report/ChangeReportContent.js';

export interface PopupBodyRenderContext {
  readonly root: HTMLElement;
  readonly runtime: PopupPresentationRuntime;
  readonly tab: UiPopupTabDefinition;
  readonly inputs: Map<string, HTMLInputElement>;
  readonly render: () => void;
  readonly reconcile: () => void;
}
export interface PopupBodyRenderer {
  mount(context: PopupBodyRenderContext): void;
  readonly credentials?: PopupCredentialReader;
  update?(root: HTMLElement, runtime: PopupPresentationRuntime): void;
  refreshLanguage?(
    root: HTMLElement,
    runtime: PopupPresentationRuntime,
    language: 'EN' | 'EL',
    reconcile: (tabId: string) => void,
  ): void;
}
export type PopupBodyKind = NonNullable<UiPopupPresentation['content']>;
export class PopupBodyRendererRegistry {
  private readonly renderers = new Map<PopupBodyKind, PopupBodyRenderer>();
  register(kind: PopupBodyKind, renderer: PopupBodyRenderer): this {
    if (this.renderers.has(kind)) throw new Error(`Duplicate popup body renderer: ${kind}`);
    this.renderers.set(kind, renderer);
    return this;
  }
  resolve(kind: PopupBodyKind): PopupBodyRenderer {
    const renderer = this.renderers.get(kind);
    if (!renderer) throw new Error(`Unregistered popup body renderer: ${kind}`);
    return renderer;
  }
}

/** Standalone popup contents and multi-view Auth share the same body policy. */
export function createPopupBodyRenderers(
  language: () => 'EN' | 'EL',
  pageContext: () => UiPageTemplateContext,
): PopupBodyRendererRegistry {
  // Feature-specific presenters are constructed in the registry factory,
  // never by the generic modal/CTX host.
  const auth = new AuthPopupContent(language, pageContext);
  const message = new MessagePopupContent(language);
  const changeReport = new ChangeReportContent();
  return new PopupBodyRendererRegistry()
    .register('standard', {
      mount({ root, tab, runtime, inputs, render, reconcile }) {
        auth.mount(root, tab, runtime, inputs, render, reconcile);
      },
      credentials: authCredentialReader,
      update(root, runtime) {
        auth.updateProviders(root, runtime);
        auth.updateNotice(root, runtime);
      },
      refreshLanguage(root, runtime, _language, reconcile) {
        auth.refreshLanguage(root, runtime, reconcile);
      },
    })
    .register('message', {
      mount({ root, runtime }) {
        message.append(root, runtime);
      },
      update(root, runtime) {
        const article = root.querySelector<HTMLElement>('[data-ejs-message-content]');
        if (article) void message.refresh(article, runtime);
      },
      refreshLanguage(root, runtime) {
        const article = root.querySelector<HTMLElement>('[data-ejs-message-content]');
        if (article) void message.refresh(article, runtime);
      },
    })
    .register('change-report', {
      mount({ root, runtime }) {
        changeReport.mount(root, runtime, language());
      },
      refreshLanguage(root, runtime, nextLanguage) {
        changeReport.refreshLanguage(root, runtime, nextLanguage);
      },
    });
}
