// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UiEntryFieldPresentation } from '@manatos/shared-ui';
import { VersionField } from '../src/components/entry/fields/types/VersionField.js';

vi.mock('../src/components/entry/fields/FieldToolsMenu.js', () => ({
  mountFieldToolsMenu: () => {},
  disposeFieldToolsMenu: () => {},
}));

const field = (value: unknown, readOnly = false) =>
  ({
    entityKey: 'sys-applications',
    field: 'version',
    language: 'EN',
    label: 'Version',
    value,
    type: 'version',
    readOnly,
  }) as UiEntryFieldPresentation;

const html =
  '<div data-entry-control><input data-version-part="major" type="number"><input data-version-part="minor" type="number"><input data-version-part="patch" type="number"></div><span data-version-stored-value hidden></span>';

afterEach(() => document.body.replaceChildren());

describe('EUI-0016 EJS1 Version Field transport', () => {
  it('projects complete canonical input, edits once, and respects readOnly', () => {
    const root = document.createElement('div');
    root.innerHTML = html;
    document.body.appendChild(root);
    const component = new VersionField(root);
    const events: unknown[] = [];
    component.prepare(field('1.2.3'));
    component.attachControl((_name, event) => {
      events.push(event);
      return { handled: true, consumed: false, preventDefault: false, effects: [] };
    });
    component.updateProjection(field('1.2.3'));
    const major = root.querySelector<HTMLInputElement>('[data-version-part="major"]')!;
    expect(major.value).toBe('1');
    major.value = '4';
    major.dispatchEvent(new Event('input', { bubbles: true }));
    expect(events).toContainEqual({ type: 'control-input', control: 'text', value: '4.2.3' });
    component.prepare(field('4.2.3', true));
    component.updateProjection(field('4.2.3', true));
    expect(major.readOnly).toBe(true);
    events.length = 0;
    major.value = '5';
    major.dispatchEvent(new Event('input', { bubbles: true }));
    expect(events).toEqual([]);
    component.dispose();
  });
  it('clears all native parts through one ordinary empty-string Field event', () => {
    const root = document.createElement('div');
    root.innerHTML = html;
    document.body.appendChild(root);
    const component = new VersionField(root);
    const events: unknown[] = [];
    component.prepare(field(''));
    component.attachControl((_name, event) => {
      events.push(event);
      return { handled: true, consumed: false, preventDefault: false, effects: [] };
    });
    component.updateProjection(field(''));
    const major = root.querySelector<HTMLInputElement>('[data-version-part="major"]')!;
    major.dispatchEvent(new Event('input', { bubbles: true }));
    expect(events).toEqual([{ type: 'control-input', control: 'text', value: '' }]);
    component.dispose();
  });

  it('defaults blanks, preserves legacy text, and rejects malformed input', () => {
    const root = document.createElement('div');
    root.innerHTML = html;
    document.body.appendChild(root);
    const component = new VersionField(root);
    const events: unknown[] = [];
    component.prepare(field('1.2.3'));
    component.attachControl((_name, event) => {
      events.push(event);
      return { handled: true, consumed: false, preventDefault: false, effects: [] };
    });
    component.updateProjection(field('1.2.3'));
    const minor = root.querySelector<HTMLInputElement>('[data-version-part="minor"]')!;
    minor.value = '';
    minor.dispatchEvent(new Event('input', { bubbles: true }));
    expect(events).toContainEqual({ type: 'control-input', control: 'text', value: '1.0.3' });
    events.length = 0;
    minor.value = '-1';
    minor.dispatchEvent(new Event('input', { bubbles: true }));
    expect(events).toEqual([]);
    component.prepare(field('1.2.3-beta'));
    component.updateProjection(field('1.2.3-beta'));
    const storedText = root.querySelector<HTMLElement>('[data-version-stored-value]')!;
    expect(storedText.textContent).toBe('1.2.3-beta');
    expect(storedText.hidden).toBe(false);
    expect(storedText.classList.contains('text-danger')).toBe(false);
    component.prepare(field('0.2'));
    component.updateProjection(field('0.2'));
    expect(storedText.textContent).toBe('0.2');
    component.prepare(field(' 1.2.3 '));
    component.updateProjection(field(' 1.2.3 '));
    expect(root.querySelector<HTMLInputElement>('[data-version-part="major"]')?.value).toBe('1');
    expect(storedText.hidden).toBe(true);
    component.dispose();
  });
});
