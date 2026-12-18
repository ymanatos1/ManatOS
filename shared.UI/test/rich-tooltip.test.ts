// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindUiRichTooltip, setUiRichTooltipsSuspended } from '../src/browser/rich-tooltip.js';
import {
  uiRichTooltipText,
  type UiRichTooltipContent,
} from '../src/browser/rich-tooltip-content.js';

const model: UiRichTooltipContent = {
  title: 'Example',
  badge: { label: 'Ready', tone: 'success' },
  sections: [
    {
      heading: 'Details',
      bullets: [[{ text: 'Read', emphasis: true }, { text: ' permitted' }]],
      notes: ['Literal <img src=x onerror=alert(1)> & Ελληνικά'],
    },
  ],
};
const tooltip = () => document.querySelector<HTMLElement>('.manatos-rich-tooltip');
function mount(): HTMLElement {
  const anchor = document.createElement('span');
  anchor.textContent = 'Value';
  anchor.style.visibility = 'visible';
  const rect = new DOMRect(10, 10, 80, 20);
  vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(rect);
  vi.spyOn(anchor, 'getClientRects').mockReturnValue([rect] as unknown as DOMRectList);
  document.body.append(anchor);
  return anchor;
}
function hover(anchor: HTMLElement): void {
  anchor.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
}
afterEach(() => {
  setUiRichTooltipsSuspended(document, true);
  document.body.replaceChildren();
  setUiRichTooltipsSuspended(document, false);
  vi.restoreAllMocks();
});

describe('PERM-08 generic rich tooltip lifecycle', () => {
  it('mounts only on demand, escapes text, updates in place and preserves existing accessibility', () => {
    const anchor = mount();
    anchor.title = 'Native';
    const nested = document.createElement('span');
    nested.title = 'Nested';
    anchor.append(nested);
    anchor.setAttribute('aria-describedby', 'existing');
    bindUiRichTooltip(anchor, { content: model, identity: 'same' });
    expect(tooltip()).toBeNull();
    expect(anchor.tabIndex).toBe(0);
    hover(anchor);
    const shown = tooltip()!;
    expect(shown.getAttribute('role')).toBe('tooltip');
    expect(shown.getAttribute('aria-label')).toBe(uiRichTooltipText(model));
    expect(shown.querySelector('img')).toBeNull();
    expect(shown.querySelector('li strong')?.textContent).toBe('Read');
    expect(shown.querySelector('.manatos-rich-tooltip-note')?.textContent).toContain('Ελληνικά');
    expect(anchor.title).toBe('');
    expect(nested.title).toBe('');
    bindUiRichTooltip(anchor, { content: { ...model, title: 'Ελληνικά' }, identity: 'same' });
    expect(tooltip()).toBe(shown);
    expect(shown.textContent).toContain('Ελληνικά');
    anchor.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    expect(tooltip()).toBeNull();
    expect(anchor.getAttribute('aria-describedby')).toBe('existing');
    expect(anchor.title).toBe('Native');
    expect(nested.title).toBe('Nested');
    bindUiRichTooltip(anchor, null);
    expect(anchor.hasAttribute('tabindex')).toBe(false);
  });

  it('retires old content and blocks suspended or inert workspaces', () => {
    const anchor = mount();
    bindUiRichTooltip(anchor, { content: model, identity: 'a' });
    hover(anchor);
    expect(tooltip()).not.toBeNull();
    setUiRichTooltipsSuspended(document, true);
    expect(tooltip()).toBeNull();
    hover(anchor);
    expect(tooltip()).toBeNull();
    setUiRichTooltipsSuspended(document, false);
    anchor.setAttribute('inert', '');
    hover(anchor);
    expect(tooltip()).toBeNull();
    anchor.removeAttribute('inert');
    anchor.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }));
    expect(tooltip()).not.toBeNull();
    bindUiRichTooltip(anchor, { content: model, identity: 'b' });
    expect(tooltip()).toBeNull();
    hover(anchor);
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(tooltip()).toBeNull();
    bindUiRichTooltip(anchor, null);
  });
});
