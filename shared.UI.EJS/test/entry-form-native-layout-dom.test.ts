// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { uiEntryResolveLayout, type UiEntryLayoutItem } from '@manatos/shared-ui';
import { renderEntryLayout } from '../src/components/entry/fields/FormField.js';
import {
  nativeEntryBrowserHtml,
  entryFormWideWidth,
} from '../../shared.UI/test/support/entry-form-fixtures.mjs';
import {
  openLayoutBrowser,
  skipHeadlessBrowserTests,
} from '../../shared.UI/test/support/entry-form-chromium.mjs';

const templates = [
  'EntryFields',
  'EntryGroup',
  'EntryAction',
  'EntrySpacer',
  'EntryBreak',
  'EntryLayoutField',
  'FormField',
];

const browserIt = it.skipIf(skipHeadlessBrowserTests);

function registerTemplates(): void {
  for (const name of templates) {
    const element = document.createElement('template');
    element.dataset['uisComponentTemplate'] = name;
    element.innerHTML = readFileSync(
      resolve(process.cwd(), 'src/components/entry/templates', `${name}.html`),
      'utf8',
    );
    document.body.append(element);
  }
}

describe('EJS1 native form layout — registered template composition', () => {
  it('renders read-only Field tools inside the value, not as a third grid child', () => {
    registerTemplates();
    const items: UiEntryLayoutItem[] = [
      { kind: 'field', field: 'id', layoutId: 'id', representation: 'summary', span: 12 },
    ];
    const root = document.createElement('div');
    root.innerHTML = renderEntryLayout(items, 'sys-users', 'EN');
    const summary = root.querySelector<HTMLElement>('.manatos-entry-readonly-field')!;
    expect(summary.children).toHaveLength(2);
    expect(summary.children[0]?.className).toBe('manatos-entry-readonly-label');
    const value = summary.children[1] as HTMLElement;
    expect(value.className).toBe('manatos-entry-readonly-value');
    expect(
      Array.from(value.children).some((child) => child.hasAttribute('data-entry-field-tools-slot')),
    ).toBe(true);
    document.body.replaceChildren();
  });
  // Use only Happy DOM's document; keep Node's native fetch/WebSocket for Chromium CDP.
  beforeAll(() => vi.stubGlobal('document', new Window().document));
  afterAll(() => vi.unstubAllGlobals());
  browserIt('renders nested Field, break and spacer templates with metadata spans', async () => {
    registerTemplates();
    const items = [
      { kind: 'field', field: 'name', layoutId: 'name', span: 6, representation: 'default' },
      { kind: 'spacer', layoutId: 'space', span: 3 },
      { kind: 'break', layoutId: 'break', span: 12 },
      {
        kind: 'column',
        layoutId: 'group',
        span: 6,
        content: [{ kind: 'spacer', layoutId: 'nested', span: 6 }],
      },
    ] as readonly UiEntryLayoutItem[];
    const root = document.createElement('div');
    root.innerHTML = renderEntryLayout(items, 'sys-users', 'EN');
    const grid = root.querySelector<HTMLElement>('.manatos-entry-fields')!;
    expect(grid.children).toHaveLength(4);
    expect(
      root
        .querySelector<HTMLElement>('[data-entry-layout-id="space"]')
        ?.style.getPropertyValue('--manatos-entry-span'),
    ).toBe('3');
    expect(
      root
        .querySelector<HTMLElement>('[data-entry-layout-id="group"]')
        ?.style.getPropertyValue('--manatos-entry-span'),
    ).toBe('6');
    expect(
      root
        .querySelector<HTMLElement>('[data-entry-layout-id="nested"]')
        ?.style.getPropertyValue('--manatos-entry-span'),
    ).toBe('6');
    expect(root.querySelector('.manatos-entry-group .manatos-entry-fields')).not.toBeNull();
    expect(root.querySelector('[data-entry-layout-id="break"]')?.getAttribute('aria-hidden')).toBe(
      'true',
    );
    expect(root.querySelector('.manatos-entry-layout-field')).not.toBeNull();

    const browser = await openLayoutBrowser();
    try {
      const html = nativeEntryBrowserHtml('ejs', root.innerHTML, {
        width: entryFormWideWidth('ejs'),
      });
      await browser.evaluate(
        `document.open();document.write(${JSON.stringify(html)});document.close();true`,
      );
      const widths = await browser.evaluate(`(() => ({
        field: document.querySelector('.manatos-entry-layout-field').getBoundingClientRect().width,
        group: document.querySelector('[data-entry-layout-id="group"]').getBoundingClientRect().width,
      }))()`);
      expect(widths.field).toBeGreaterThan(0);
      expect(widths.group).toBeCloseTo(widths.field, 0);
    } finally {
      await browser.close();
      document.body.replaceChildren();
    }
  });

  it('renders enabled and disabled inline password controls with the correct Flow', () => {
    registerTemplates();
    const content: UiEntryLayoutItem[] = [
      {
        kind: 'inline',
        layoutId: 'password',
        span: 12,
        content: [
          { kind: 'field', layoutId: 'status', field: 'localPasswordStatus', span: 12 },
          {
            kind: 'action',
            layoutId: 'setPassword',
            action: 'setPassword',
            flow: 'auth.changePassword',
            label: 'Set Password',
            span: 12,
            enabled: true,
          },
          {
            kind: 'action',
            layoutId: 'changePassword',
            action: 'changePassword',
            flow: 'auth.changePassword',
            label: 'Change Password',
            span: 12,
            enabled: false,
          },
        ],
      },
    ];
    const root = document.createElement('section');
    root.innerHTML = renderEntryLayout(content, 'sys-users', 'EN');
    document.body.append(root);
    expect(root.querySelector('[data-entry-group-kind="inline"]')).not.toBeNull();
    const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-entry-auth-flow]'));
    expect(buttons).toHaveLength(2);
    expect(buttons.map((button) => button.dataset['entryAuthFlow'])).toEqual([
      'auth.changePassword',
      'auth.changePassword',
    ]);
    expect(buttons.map((button) => button.textContent?.trim())).toEqual([
      'Set Password',
      'Change Password',
    ]);
    expect(buttons.map((button) => button.disabled)).toEqual([false, true]);
    const observed: string[] = [];
    root.addEventListener('click', (event) => {
      const action = (event.target as Element).closest<HTMLButtonElement>('[data-entry-auth-flow]');
      if (action && !action.disabled) observed.push(action.dataset['entryAuthFlow'] ?? '');
    });
    buttons[0]!.click();
    buttons[1]!.click();
    expect(observed).toEqual(['auth.changePassword']);
    root.remove();
    document.body.replaceChildren();
  });

  browserIt('projects dynamic metadata spans through the real EJS Field templates', async () => {
    registerTemplates();
    const entity = { fieldDefinition: { name: {}, email: {} } };
    const content = [
      { kind: 'field' as const, field: 'name', span: { expression: 'primarySpan' } },
      { kind: 'field' as const, field: 'email' },
    ];
    const resolve = (primarySpan: number) =>
      uiEntryResolveLayout(content, entity, {
        path: 'entry.test.form',
        defaultFieldSpan: 6,
        expressionScope: { primarySpan },
      });
    const browser = await openLayoutBrowser();
    try {
      const render = async (span: number) => {
        const root = document.createElement('div');
        root.innerHTML = renderEntryLayout(resolve(span), 'sys-users', 'EN');
        const slots = root.querySelectorAll<HTMLElement>('.manatos-entry-layout-field');
        expect(
          Array.from(slots, (slot) => slot.style.getPropertyValue('--manatos-entry-span')),
        ).toEqual([String(span), '6']);
        expect(
          Array.from(root.querySelectorAll('[data-entry-layout-id]'), (slot) =>
            slot.getAttribute('data-entry-layout-id'),
          ),
        ).toEqual(['0', '1']);
        const html = nativeEntryBrowserHtml('ejs', root.innerHTML, {
          width: entryFormWideWidth('ejs'),
        });
        await browser.evaluate(
          `document.open();document.write(${JSON.stringify(html)});document.close();true`,
        );
        return browser.evaluate(`(() => Array.from(
          document.querySelectorAll('.manatos-entry-layout-field')
        ).map(el => ({
          y: el.getBoundingClientRect().y,
          width: el.getBoundingClientRect().width,
        })))()`);
      };
      const wide = await render(6);
      expect(wide[0].y).toBe(wide[1].y);
      expect(wide[0].width).toBeGreaterThan(0);
      expect(wide[0].width).toBeCloseTo(wide[1].width, 0);
      const wrapped = await render(9);
      expect(wrapped[1].y).toBeGreaterThan(wrapped[0].y);
      expect(wrapped[0].width).toBeGreaterThan(wide[0].width);
      expect(() => resolve(13)).toThrow('Invalid Entry layout span');
    } finally {
      await browser.close();
      document.body.replaceChildren();
    }
  });
});
