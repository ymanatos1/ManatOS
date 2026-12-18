// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { uiEntryFieldPresentation } from '../src/components/entry/EntryMetadata.js';
import { UiFieldToolsView } from '../src/components/fields/FieldToolsView.js';

describe('R1 specialized Field CTX inspect authorization', () => {
  it('hides debugger-only FieldTools for ordinary users and revokes them on permission loss', () => {
    const field = uiEntryFieldPresentation('sys-principals', 'photo', null, 'EN');
    expect(field).not.toBeNull();
    const slot = document.createElement('div');
    const view = new UiFieldToolsView(slot, {
      mountOverlay: () => () => {},
      perform: () => {},
    });
    try {
      const tools = slot.querySelector<HTMLElement>('.manatos-field-tools')!;
      const inspect = () => slot.querySelector('[data-entry-field-action="inspect-ctx"]');
      view.update(field!, false);
      expect(tools.hidden).toBe(true);
      view.update(field!, true);
      expect(tools.hidden).toBe(false);
      expect(view.allows('inspect-ctx')).toBe(true);
      expect(inspect()).toBeNull();
      view.setOpen(true);
      expect(inspect()).not.toBeNull();
      view.setOpen(false);
      view.update(field!, false);
      expect(tools.hidden).toBe(true);
      expect(inspect()).toBeNull();
      expect(view.allows('inspect-ctx')).toBe(false);
    } finally {
      view.dispose();
    }
  });
});
