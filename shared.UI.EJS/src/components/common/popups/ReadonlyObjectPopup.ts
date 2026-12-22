import type { PopupPresentationRuntime } from '../../surfaces/PopupPresentationContracts.js';
import {
  uiReadonlyObjectPopupDefinition,
  uiReadonlyObjectRows,
  uiReadonlyObjectRecoveryCapability,
  type UiSurfaceOpenOptions,
} from '@manatos/shared-ui';
import type { EjsPopupHost } from './PopupBase.js';
import { PopupBase } from './PopupBase.js';

/** Metadata-driven, readonly value-object details in the existing popup lifecycle. */
export class ReadonlyObjectPopup extends PopupBase {
  constructor(
    invocation: UiSurfaceOpenOptions,
    private readonly owner: EjsPopupHost,
  ) {
    const host = owner;
    super(
      'semantic.readonlyObject',
      uiReadonlyObjectPopupDefinition(
        String(invocation.params?.['objectKey'] ?? ''),
        host.nativeRoot,
      ),
      invocation,
      host,
    );
    const render = (root: HTMLElement, runtime: PopupPresentationRuntime): void => {
      const content = runtime.level.data.content;
      const record = content['record'];
      if (!record || typeof record !== 'object' || Array.isArray(record)) return;
      root.querySelector('[data-popup-layout-id="readonly-object-body"]')?.remove();
      const rows = uiReadonlyObjectRows(
        String(content['objectKey'] ?? ''),
        record as Record<string, unknown>,
        host.language(),
        host.nativeRoot,
      );
      const body = document.createElement('div');
      body.className = 'manatos-readonly-object';
      body.dataset['popupLayoutId'] = 'readonly-object-body';
      for (const row of rows) {
        const label = document.createElement('div');
        label.className = 'manatos-readonly-object-label';
        label.textContent = `${row.label}:`;
        const value = document.createElement('div');
        value.className = 'manatos-readonly-object-value';
        const text = document.createElement('span');
        if (row.tone) text.className = `manatos-field-badge manatos-field-badge--${row.tone}`;
        if (row.icon) {
          const icon = document.createElement('i');
          icon.className = `bi bi-${row.icon}`;
          icon.setAttribute('aria-hidden', 'true');
          text.append(icon);
        }
        text.append(document.createTextNode(row.text));
        value.append(text);
        body.append(label, value);
      }
      root.append(body);
    };
    this.registerBodyRenderer('readonly-object', {
      mount({ root, runtime }) {
        render(root, runtime);
      },
      refreshLanguage(root, runtime) {
        const existing = root.querySelector<HTMLElement>(
          '[data-popup-layout-id="readonly-object-body"]',
        );
        if (existing?.parentElement) render(existing.parentElement, runtime);
      },
    });
  }
  override open() {
    const handle = super.open();
    const runtime = this.popupRuntime;
    if (!runtime || !this.nativeSurface)
      throw new Error('Readonly object recovery owner unavailable');
    this.nativeSurface.registerRecoveryCapability(
      uiReadonlyObjectRecoveryCapability(
        this.owner.nativeParent,
        () => runtime.level.data.content,
        this.owner.nativeRoot,
      ),
    );
    return handle;
  }
}
