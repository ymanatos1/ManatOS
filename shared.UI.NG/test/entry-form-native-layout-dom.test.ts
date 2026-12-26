// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { uiEntryResolveLayout } from '@manatos/shared-ui';
import {
  entryLayoutFixture,
  entryFormWideWidth,
} from '../../shared.UI/test/support/entry-form-fixtures.mjs';
import {
  openLayoutBrowser,
  skipHeadlessBrowserTests,
} from '../../shared.UI/test/support/entry-form-chromium.mjs';

/** Vitest transpiles raw Angular source without the Angular AOT input-signal transform.
 * JIT TestBed cannot reliably instantiate these input.required() layout renderers.
 * Check the real Angular template/binding contract here, and its template-derived
 * browser geometry. Real AOT-compiled Angular component lifecycle is exercised
 * separately by ui.NG1/test/entry-layout-aot-browser.test.mjs.
 */
const source = (name: string): string =>
  readFileSync(resolve(import.meta.dirname, '../src/components/sys-bo/entry', name), 'utf8');

const load = async (browser: Awaited<ReturnType<typeof openLayoutBrowser>>, html: string) => {
  await browser.evaluate(
    `document.open();document.write(${JSON.stringify(html)});document.close();true`,
  );
};

const describeBrowser = describe.skipIf(skipHeadlessBrowserTests);

describeBrowser('NG1 form layout — Angular template contract and browser geometry', () => {
  it('retains first-class Field, group, break and spacer slots without extra grid boxes', async () => {
    expect(source('EntryLayout.html')).toContain(
      'ngComponentOutlet="renderer(item.kind); inputs: { item: item }"',
    );
    expect(source('EntryLayout.ts')).toContain('input.required<readonly UiEntryLayoutItem[]>()');
    for (const type of ['Field', 'Group', 'Break', 'Spacer']) {
      expect(source(`EntryLayout${type}Component.ts`)).toContain("style: 'display: contents'");
      expect(source(`EntryLayout${type}Component.ts`)).toContain('input.required<');
    }
    expect(source('EntryLayoutGroupComponent.html')).toContain(
      '<manatos-entry-layout [items]="item().content" />',
    );
    expect(source('EntryLayoutFieldComponent.html')).toContain(
      '[style.--manatos-entry-span]="item().span"',
    );
    expect(source('EntryLayoutSpacerComponent.html')).toContain('aria-hidden="true"');
    expect(source('EntryLayoutBreakComponent.html')).toContain('aria-hidden="true"');

    const html = entryLayoutFixture(
      'ng',
      [
        { kind: 'field', id: 'name', span: 6 },
        { kind: 'spacer', id: 'space', span: 3 },
        { kind: 'break', id: 'break', span: 12 },
        {
          kind: 'group',
          id: 'group',
          span: 6,
          content: [{ kind: 'spacer', id: 'nested', span: 6 }],
        },
      ],
      { width: entryFormWideWidth('ng') },
    );
    const browser = await openLayoutBrowser();
    try {
      await load(browser, html);
      const result = await browser.evaluate(`(() => {
        const grid = document.querySelector('.manatos-entry-fields');
        const item = (id) => document.querySelector('[data-entry-layout-id="' + id + '"]');
        return {
          children: Array.from(grid.children).map(el => el.tagName.toLowerCase()),
          transparent: Array.from(grid.children).every(el => getComputedStyle(el).display === 'contents'),
          field: item('name').getBoundingClientRect().width,
          spacer: item('space').getBoundingClientRect().width,
          group: item('group').getBoundingClientRect().width,
          nestedHidden: getComputedStyle(item('nested')).display === 'none',
          aria: ['space', 'break', 'nested'].every(id => item(id).getAttribute('aria-hidden') === 'true'),
        };
      })()`);
      expect(result.children).toEqual([
        'manatos-entry-layout-field',
        'manatos-entry-layout-spacer',
        'manatos-entry-layout-break',
        'manatos-entry-layout-group',
      ]);
      expect(result.transparent).toBe(true);
      expect(result.field).toBeGreaterThan(0);
      expect(result.spacer).toBeGreaterThan(0);
      expect(result.spacer).toBeLessThan(result.field);
      expect(result.group).toBeCloseTo(result.field, 0);
      expect(result.nestedHidden).toBe(true);
      expect(result.aria).toBe(true);
    } finally {
      await browser.close();
    }
  });

  it('projects metadata-resolved dynamic spans into Angular Field geometry', async () => {
    const entity = { fieldDefinition: { name: {}, email: {} } };
    const content = [
      { kind: 'field' as const, field: 'name', span: { expression: 'primarySpan' } },
      { kind: 'field' as const, field: 'email' },
    ];
    const resolveItems = (primarySpan: number) =>
      uiEntryResolveLayout(content, entity, {
        path: 'entry.test.form',
        defaultFieldSpan: 6,
        expressionScope: { primarySpan },
      });
    const browser = await openLayoutBrowser();
    try {
      const measure = async (span: number) => {
        const resolved = resolveItems(span);
        expect(resolved.map((item) => item.layoutId)).toEqual(['0', '1']);
        expect(resolved.map((item) => item.span)).toEqual([span, 6]);
        const html = entryLayoutFixture(
          'ng',
          resolved.map((item) => ({ kind: 'field', id: item.layoutId, span: item.span })),
          { width: entryFormWideWidth('ng') },
        );
        await load(browser, html);
        return browser.evaluate(`(() => Array.from(
          document.querySelectorAll('manatos-form-field')
        ).map(el => ({
          y: el.getBoundingClientRect().y,
          width: el.getBoundingClientRect().width,
          span: el.style.getPropertyValue('--manatos-entry-span'),
        })))()`);
      };
      const wide = await measure(6);
      expect(wide.map((item) => item.span)).toEqual(['6', '6']);
      expect(wide[0].y).toBe(wide[1].y);
      expect(wide[0].width).toBeGreaterThan(0);
      expect(wide[0].width).toBeCloseTo(wide[1].width, 0);
      const wrapped = await measure(9);
      expect(wrapped.map((item) => item.span)).toEqual(['9', '6']);
      expect(wrapped[1].y).toBeGreaterThan(wrapped[0].y);
      expect(wrapped[0].width).toBeGreaterThan(wide[0].width);
      expect(() => resolveItems(13)).toThrow('Invalid Entry layout span');
    } finally {
      await browser.close();
    }
  });
});
