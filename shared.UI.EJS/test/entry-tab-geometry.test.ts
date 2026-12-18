// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UiEntryLayoutItem, UiEntryTab } from '@manatos/shared-ui';
import { renderEntryPanels } from '../src/components/entry/EntryTabs.js';
import {
  entryTabGeometrySignature,
  entryTabStructureSignature,
  updateEntryTabGeometry,
} from '../src/components/entry/EntryTabGeometry.js';

const templates = [
  'EntryPanel',
  'EntryFields',
  'EntryLayoutField',
  'FormField',
  'EntryGroup',
  'EntrySpacer',
  'EntryBreak',
  'EntryRelatedCollection',
  'EntryDeferred',
];

function tab(span = 6, mode: UiEntryTab['layoutMode'] = 'form'): UiEntryTab {
  return {
    id: 'general',
    label: 'General',
    layoutMode: mode,
    fields: ['name', 'email'],
    layout: [
      { kind: 'field', layoutId: '0', field: 'name', span },
      {
        kind: 'column',
        layoutId: '1',
        span: 12 - span,
        content: [{ kind: 'field', layoutId: '1-0', field: 'email', span: 6 }],
      },
      { kind: 'spacer', layoutId: '2', span: 3 },
    ],
  };
}

function revised(tabValue: UiEntryTab, layout: readonly UiEntryLayoutItem[]): UiEntryTab {
  return { ...tabValue, layout };
}

describe('EJS1 Entry tab geometry reconciliation', () => {
  beforeEach(() => {
    for (const name of templates) {
      const template = document.createElement('template');
      template.dataset['uisComponentTemplate'] = name;
      template.innerHTML = readFileSync(
        resolve(process.cwd(), 'src/components/entry/templates', `${name}.html`),
        'utf8',
      );
      document.body.append(template);
    }
  });
  afterEach(() => document.body.replaceChildren());

  it('classifies span and tab-mode changes as geometry, but changes to semantic children as structure', () => {
    const before = tab();
    const after = tab(9, 'details');
    expect(entryTabStructureSignature([after], 'sys-users')).toBe(
      entryTabStructureSignature([before], 'sys-users'),
    );
    expect(entryTabGeometrySignature([after])).not.toBe(entryTabGeometrySignature([before]));
    expect(
      entryTabStructureSignature(
        [
          revised(before, [
            { ...before.layout[0]!, kind: 'field', field: 'email' } as UiEntryLayoutItem,
            ...before.layout.slice(1),
          ]),
        ],
        'sys-users',
      ),
    ).not.toBe(entryTabStructureSignature([before], 'sys-users'));
    expect(
      entryTabStructureSignature([revised(before, before.layout.slice(1))], 'sys-users'),
    ).not.toBe(entryTabStructureSignature([before], 'sys-users'));
  });

  it('updates real nested EJS markup without replacing a mounted input, focus or its listeners', () => {
    const root = document.createElement('div');
    root.innerHTML = renderEntryPanels([tab()], 'sys-users', 'EN');
    document.body.append(root);
    const panel = root.querySelector<HTMLElement>('[data-entry-tab-index="0"]')!;
    const outer = root.querySelector<HTMLElement>('.manatos-entry-layout-field')!;
    const group = root.querySelector<HTMLElement>('[data-entry-layout-id="1"]')!;
    const inner = group.querySelector<HTMLElement>('.manatos-entry-layout-field')!;
    const control = outer.querySelector<HTMLElement>('[data-entry-typed-field]')!;
    const input = document.createElement('input');
    control.append(input);
    input.value = 'uncommitted typed value';
    let calls = 0;
    input.addEventListener('input', () => calls++);
    input.focus();
    const before = tab();
    const after = tab(9, 'details');
    expect(entryTabStructureSignature([after], 'sys-users')).toBe(
      entryTabStructureSignature([before], 'sys-users'),
    );
    expect(updateEntryTabGeometry(root, [after])).toBe(true);
    expect(root.querySelector('[data-entry-tab-index="0"]')).toBe(panel);
    expect(root.querySelector('.manatos-entry-layout-field')).toBe(outer);
    expect(root.querySelector('[data-entry-layout-id="1"]')).toBe(group);
    expect(group.querySelector('.manatos-entry-layout-field')).toBe(inner);
    expect(outer.querySelector('input')).toBe(input);
    expect(input.value).toBe('uncommitted typed value');
    expect(document.activeElement).toBe(input);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(calls).toBe(1);
    expect(panel.dataset['entryLayoutMode']).toBe('details');
    expect(outer.style.getPropertyValue('--manatos-entry-span')).toBe('9');
    expect(group.style.getPropertyValue('--manatos-entry-span')).toBe('3');
    expect(inner.style.getPropertyValue('--manatos-entry-span')).toBe('6');
  });

  it('validates the entire physical tree before any mutation, allowing structural fallback', () => {
    const root = document.createElement('div');
    root.innerHTML = renderEntryPanels([tab()], 'sys-users', 'EN');
    const panel = root.querySelector<HTMLElement>('[data-entry-tab-index="0"]')!;
    const span = root.querySelector<HTMLElement>('.manatos-entry-layout-field')!;
    panel.querySelector('.manatos-entry-spacer')?.remove();
    expect(updateEntryTabGeometry(root, [tab(9, 'details')])).toBe(false);
    expect(panel.dataset['entryLayoutMode']).toBe('form');
    expect(span.style.getPropertyValue('--manatos-entry-span')).toBe('6');
  });

  it('rejects a differently ordered layout even if Field identities are superficially similar', () => {
    const original = tab();
    const root = document.createElement('div');
    root.innerHTML = renderEntryPanels([original], 'sys-users', 'EN');
    const reordered = revised(original, [...original.layout].reverse());
    expect(entryTabStructureSignature([reordered], 'sys-users')).not.toBe(
      entryTabStructureSignature([original], 'sys-users'),
    );
  });
});
