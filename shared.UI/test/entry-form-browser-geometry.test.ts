import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { entryCss, entryLayoutFixture } from './support/entry-form-fixtures.mjs';
import { openLayoutBrowser, skipHeadlessBrowserTests } from './support/entry-form-chromium.mjs';

// This test runs the real NG/EJS layout CSS and native-template-derived DOM in
// Chromium/Edge. Angular TestBed and EJS renderer tests independently verify
// the template-to-DOM boundary; this suite verifies computed browser geometry.
const clients = ['ng', 'ejs'] as const;
const fields = (spans: number[]) =>
  spans.map((span, index) => ({ kind: 'field', id: `field${index}`, span }));

let browser: Awaited<ReturnType<typeof openLayoutBrowser>>;
const load = async (
  client: (typeof clients)[number],
  items: Parameters<typeof entryLayoutFixture>[1],
  width: number,
  mode = 'form',
) => {
  const html = entryLayoutFixture(client, items, { width, mode });
  await browser.evaluate(
    `document.open();document.write(${JSON.stringify(html)});document.close();true`,
  );
};
const measure = () =>
  browser.evaluate(`(() => {
    const field = (id) => document.getElementById('input-' + id)?.closest('manatos-form-field, .manatos-entry-layout-field');
    const rect = (element) => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height,
        display: getComputedStyle(element).display };
    };
    return {
      a: rect(field('field0')),
      b: rect(field('field1')),
      c: rect(field('field2')),
      group: rect(document.querySelector('.manatos-entry-group')),
      nested: Array.from(document.querySelectorAll('.manatos-entry-group')).map(rect),
      spacer: rect(document.querySelector('.manatos-entry-spacer')),
      break: rect(document.querySelector('.manatos-entry-break')),
      panel: rect(document.querySelector('.manatos-entry-panel')),
      grid: getComputedStyle(document.querySelector('.manatos-entry-fields')).gridTemplateColumns,
      focused: document.activeElement?.id,
      inputValue: document.querySelector('input')?.value,
      ids: Array.from(document.querySelectorAll('[data-entry-layout-id]')).map((item) => item.getAttribute('data-entry-layout-id')),
      overflow: document.querySelector('.manatos-entry-panel').scrollWidth > document.querySelector('.manatos-entry-panel').clientWidth + 1,
    };
  })()`);

const closeEnough = (actual: number, expected: number, tolerance = 3) =>
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance);

const describeBrowser = describe.skipIf(skipHeadlessBrowserTests);

describeBrowser('Form layout — browser-computed NG1/EJS1 geometry', () => {
  beforeAll(async () => {
    browser = await openLayoutBrowser();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('preserves 12-unit desktop geometry, wrapping and parity', async () => {
    const results = [];
    for (const client of clients) {
      await load(client, fields([6, 6]), 960);
      const halves = await measure();
      closeEnough(halves.a.width, 474);
      closeEnough(halves.b.width, 474);
      closeEnough(halves.a.y, halves.b.y);
      expect(halves.overflow).toBe(false);
      await load(client, fields([3, 4, 5]), 960);
      const thirds = await measure();
      closeEnough(thirds.a.y, thirds.b.y);
      closeEnough(thirds.b.y, thirds.c.y);
      expect(thirds.a.width).toBeLessThan(thirds.b.width);
      expect(thirds.b.width).toBeLessThan(thirds.c.width);
      await load(client, fields([8, 6]), 960);
      const wrapped = await measure();
      expect(wrapped.b.y).toBeGreaterThan(wrapped.a.y);
      results.push({
        halves: [halves.a.width, halves.b.width],
        thirds: [thirds.a.width, thirds.b.width, thirds.c.width],
        wrap: wrapped.b.y - wrapped.a.y,
      });
    }
    for (let i = 0; i < 2; i++) {
      closeEnough(results[0].halves[i], results[1].halves[i]);
    }
    for (let i = 0; i < 3; i++) {
      closeEnough(results[0].thirds[i], results[1].thirds[i]);
    }
  });

  it('uses container width, not viewport width, at 750/751 and on resizing', async () => {
    for (const client of clients) {
      await load(client, fields([6, 6]), 751);
      const wide = await measure();
      expect(wide.b.y).toBe(wide.a.y);
      await browser.evaluate(
        `document.querySelector('.manatos-entry-panel').style.width='750px';true`,
      );
      const narrow = await measure();
      expect(narrow.b.y).toBeGreaterThan(narrow.a.y);
      closeEnough(narrow.a.width, 750);
      await browser.evaluate(
        `document.querySelector('.manatos-entry-panel').style.width='960px';true`,
      );
      const restored = await measure();
      expect(restored.b.y).toBe(restored.a.y);
      expect(restored.overflow).toBe(false);
    }
  });

  it('independently stacks narrow nested groups across two levels', async () => {
    for (const client of clients) {
      await load(
        client,
        [
          {
            kind: 'group',
            id: 'g0',
            span: 3,
            content: [
              ...fields([6, 6]),
              {
                kind: 'group',
                id: 'g1',
                span: 12,
                content: [{ kind: 'field', id: 'field2', span: 6 }],
              },
            ],
          },
        ],
        960,
      );
      const value = await measure();
      expect(value.group.width).toBeLessThan(250);
      expect(value.b.y).toBeGreaterThan(value.a.y);
      closeEnough(value.a.width, value.group.width);
      expect(value.c.width).toBeLessThanOrEqual(value.group.width);
      expect(value.nested).toHaveLength(2);
      expect(value.overflow).toBe(false);
    }
  });

  it('lays out inline password controls and preserves focus, draft and click', async () => {
    const items = [
      {
        kind: 'group',
        id: 'statusActions',
        layoutKind: 'inline',
        span: 12,
        content: [
          { kind: 'field', id: 'field0', span: 12 },
          { kind: 'action', id: 'changePassword', action: 'changePassword', span: 12 },
        ],
      },
    ];
    for (const client of clients) {
      await load(client, items, 960, 'details');
      const initial = await browser.evaluate(`(() => {
        const group = document.querySelector('[data-entry-group-kind="inline"]');
        const field = document.getElementById('input-field0');
        const action = document.querySelector('[data-entry-auth-flow="auth.changePassword"]');
        const fields = group.querySelector('.manatos-entry-fields');
        field.value = 'draft';
        field.focus();
        window.__inlineField = field;
        window.__inlineAction = action;
        return {
          display: getComputedStyle(fields).display,
          field: field.getBoundingClientRect().toJSON(),
          action: action.getBoundingClientRect().toJSON()
        };
      })()`);
      expect(initial.display).toBe('flex');
      expect(initial.action.x).toBeGreaterThan(initial.field.x);
      expect(Math.abs(initial.action.y - initial.field.y)).toBeLessThan(initial.field.height);
      await browser.evaluate(
        `document.querySelector('.manatos-entry-panel').style.width='260px';true`,
      );
      const narrow = await browser.evaluate(`(() => ({
        field: window.__inlineField.getBoundingClientRect().toJSON(),
        action: window.__inlineAction.getBoundingClientRect().toJSON(),
        focused: document.activeElement===window.__inlineField,
        value: window.__inlineField.value,
        identity: window.__inlineField===document.getElementById('input-field0'),
        overflow: document.querySelector('.manatos-entry-panel').scrollWidth > 261
      }))()`);
      expect(narrow.action.y).toBeGreaterThan(narrow.field.y);
      expect(narrow.focused).toBe(true);
      expect(narrow.value).toBe('draft');
      expect(narrow.identity).toBe(true);
      expect(narrow.overflow).toBe(false);
      const click = await browser.evaluate(`(() => {
        let flow = null;
        document.addEventListener('click', event => {
          flow = event.target.closest('[data-entry-auth-flow]')?.dataset.entryAuthFlow ?? null;
        }, { once: true });
        window.__inlineAction.click();
        return flow;
      })()`);
      expect(click).toBe('auth.changePassword');
    }
  });

  it('removes narrow breaks/spacers but preserves desktop alignment and semantics', async () => {
    const items = [
      { kind: 'field', id: 'field0', span: 4 },
      { kind: 'spacer', id: 'spacer0', span: 4 },
      { kind: 'break', id: 'break0' },
      { kind: 'field', id: 'field1', span: 4 },
    ];
    for (const client of clients) {
      await load(client, items, 960);
      const wide = await measure();
      expect(wide.spacer.display).not.toBe('none');
      expect(wide.break.display).not.toBe('none');
      expect(wide.b.y).toBeGreaterThan(wide.a.y);
      expect(
        await browser.evaluate(
          `Array.from(document.querySelectorAll('.manatos-entry-break,.manatos-entry-spacer')).every(el=>el.getAttribute('aria-hidden')==='true' && el.tabIndex<0)`,
        ),
      ).toBe(true);
      await browser.evaluate(
        `document.querySelector('.manatos-entry-panel').style.width='720px';true`,
      );
      const narrow = await measure();
      expect(narrow.spacer.display).toBe('none');
      expect(narrow.break.display).toBe('none');
      expect(narrow.b.y).toBeGreaterThan(narrow.a.y);
    }
  });

  it('preserves focus, values, identity and live span changes without remounting', async () => {
    for (const client of clients) {
      await load(client, fields([6, 6]), 960);
      await browser.evaluate(
        `window.__first=document.querySelector('#input-field0');window.__first.value='draft';window.__first.focus();true`,
      );
      const original = await measure();
      await browser.evaluate(
        `document.querySelector('.manatos-entry-panel').style.width='600px';true`,
      );
      const stacked = await measure();
      expect(stacked.focused).toBe('input-field0');
      expect(stacked.inputValue).toBe('draft');
      expect(stacked.ids).toEqual(original.ids);
      expect(
        await browser.evaluate(`window.__first===document.querySelector('#input-field0')`),
      ).toBe(true);
      await browser.evaluate(
        `document.querySelector('.manatos-entry-panel').style.width='960px';document.querySelector('#input-field0').closest('manatos-form-field,.manatos-entry-layout-field').style.setProperty('--manatos-entry-span','9');true`,
      );
      const dynamic = await measure();
      expect(dynamic.b.y).toBeGreaterThan(dynamic.a.y);
      expect(dynamic.inputValue).toBe('draft');
    }
  });

  it('keeps hidden items collapsed and does not alter non-form layouts', async () => {
    for (const client of clients) {
      await load(client, fields([6, 6]), 480);
      await browser.evaluate(
        `document.querySelector('#input-field0').closest('manatos-form-field,.manatos-entry-layout-field').hidden=true;true`,
      );
      expect(
        await browser.evaluate(
          `getComputedStyle(document.querySelector('#input-field0').closest('manatos-form-field,.manatos-entry-layout-field')).display`,
        ),
      ).toBe('none');
      for (const mode of ['details', 'summary']) {
        await load(client, fields([6, 6]), 480, mode);
        const result = await measure();
        expect(result.b.y).toBe(result.a.y);
      }
    }
  });
});

it('uses the same scoped CSS contract in both native stylesheets', () => {
  const responsive = (css: string) =>
    css.split('/* All Entry layout modes share')[1]?.split('.manatos-entry-tab-panel')[0];
  expect(responsive(entryCss('ng'))).toBe(responsive(entryCss('ejs')));
});
