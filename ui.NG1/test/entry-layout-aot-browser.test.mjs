/** Browser acceptance of the Angular AOT EntryLayout, not reconstructed markup.
 * The production EntryLayout/Field/Group/Break/Spacer components are compiled
 * by `ng run ui.NG1:entry-layout-aot` before these checks run. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { verificationTimeouts } from '../../shared/test/support/verification-timeouts.mjs';
import {
  entryFormWideWidth,
  entryFormNarrowWidth,
} from '../../shared.UI/test/support/entry-form-fixtures.mjs';
import {
  openLayoutBrowser,
  skipHeadlessBrowserTests,
} from '../../shared.UI/test/support/entry-form-chromium.mjs';

const root = resolve(import.meta.dirname, '../dist/entry-layout-aot/browser');

/** Load the real AOT application bundle without a loopback server. Browser policies
 * may block localhost even though the independent DOM geometry tests can run. */
async function mountCompiledEntryLayout(browser) {
  const [javascript, css] = await Promise.all([
    readFile(resolve(root, 'main.js'), 'utf8'),
    readFile(resolve(root, 'styles.css'), 'utf8'),
  ]);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>${css.replace(/<\/style/gi, '<\\/style')}</style></head>
<body><manatos-entry-layout-aot-test></manatos-entry-layout-aot-test>
<script>
  window.__f3Errors = [];
  addEventListener('error', event => window.__f3Errors.push(event.message));
  addEventListener('unhandledrejection', event =>
    window.__f3Errors.push(String(event.reason)));
</script>
<script type="module">${javascript.replace(/<\/script/gi, '<\\/script')}</script>
</body></html>`;
  await browser.evaluate(
    `document.open();document.write(${JSON.stringify(html)});document.close();true`,
  );
}

test(
  'WR-03 NG1 AOT: physical Entry and decoded Picture editor recovery',
  { timeout: verificationTimeouts.integration, skip: skipHeadlessBrowserTests },
  async () => {
    const browser = await openLayoutBrowser();
    try {
      await mountCompiledEntryLayout(browser);
      await poll(browser, 'Boolean(window.__manatosEntryLayoutF3)', 'recovery fixture');
      assert.deepEqual(await browser.evaluate('window.__manatosEntryLayoutF3.recovery()'), [
        'Edited',
        '1.2.3',
        '002',
        true,
        true,
        true,
      ]);
    } finally {
      await browser.close();
    }
  },
);

const query = (id) => `document.querySelector('[data-entry-layout-id="${id}"]')`;
const poll = async (browser, expression, description) => {
  const deadline = Date.now() + verificationTimeouts.test;
  while (Date.now() < deadline) {
    const state = await browser.evaluate(`(() => ({
      ready: Boolean(${expression}),
      errors: window.__f3Errors ?? [],
      bootstrapError: document.body.dataset.bootstrapError ?? null,
    }))()`);
    if (state.bootstrapError || state.errors.length) {
      throw new Error(
        `AOT Angular ${description}: ${state.bootstrapError ?? state.errors.join('; ')}`,
      );
    }
    if (state.ready) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const state = await browser.evaluate(`({
    location: location.href,
    readyState: document.readyState,
    mounted: Boolean(window.__manatosEntryLayoutF3),
    fieldCount: document.querySelectorAll('[data-entry-layout-id]').length,
    body: document.body.innerHTML.slice(0, 600),
  })`);
  throw new Error(`AOT Angular integration timeout: ${description}; ${JSON.stringify(state)}`);
};

test(
  'NG1 AOT: live layout reflow preserves actual Angular Fields, focus and draft',
  { timeout: verificationTimeouts.integration, skip: skipHeadlessBrowserTests },
  async () => {
    let browser;
    try {
      browser = await openLayoutBrowser();
      await mountCompiledEntryLayout(browser);
      await poll(
        browser,
        `Boolean(window.__manatosEntryLayoutF3 && ${query('first')} && ${query('last')} && ${query('nested')})`,
        'bootstrap/initial Fields',
      );

      await browser.evaluate(
        `document.querySelector('.manatos-entry-panel').style.width='${entryFormWideWidth('ng')}px';true`,
      );
      const initial = await browser.evaluate(`(() => {
      const ids = ['first', 'last', 'break', 'spacer', 'group', 'nested'];
      window.__f3InitialNodes = Object.fromEntries(ids.map(id => [
        id, document.querySelector('[data-entry-layout-id="' + id + '"]'),
      ]));
      const input = window.__f3InitialNodes.first.querySelector('input');
      window.__f3InitialInput = input;
      input.focus();
      input.value = 'unsaved typing';
      return {
        children: [...document.querySelector('manatos-entry-layout > [data-entry-fields]').children]
          .map(el => el.tagName.toLowerCase()),
        nestedHostCount: window.__f3InitialNodes.group.querySelectorAll('manatos-entry-layout').length,
        focused: document.activeElement === input,
        value: input.value,
        firstWidth: window.__f3InitialNodes.first.getBoundingClientRect().width,
      };
    })()`);
      assert.deepEqual(initial.children, [
        'manatos-entry-layout-field',
        'manatos-entry-layout-field',
        'manatos-entry-layout-break',
        'manatos-entry-layout-spacer',
        'manatos-entry-layout-group',
      ]);
      assert.equal(initial.nestedHostCount, 1);
      assert.equal(initial.focused, true);
      assert.equal(initial.value, 'unsaved typing');
      assert.ok(initial.firstWidth > 0, 'Angular Field must occupy a visible grid slot');

      await browser.evaluate('window.__manatosEntryLayoutF3.geometry();true');
      await poll(
        browser,
        `${query('first')}.style.getPropertyValue('--manatos-entry-span') === '9' && ${query('nested')}.style.getPropertyValue('--manatos-entry-span') === '9'`,
        'geometry update',
      );
      const geometry = await browser.evaluate(`(() => ({
      retained: ['first', 'last', 'break', 'spacer', 'group', 'nested'].every(id =>
        document.querySelector('[data-entry-layout-id="' + id + '"]') === window.__f3InitialNodes[id]),
      inputRetained: ${query('first')}.querySelector('input') === window.__f3InitialInput,
      value: window.__f3InitialInput.value,
      focused: document.activeElement === window.__f3InitialInput,
      groupCount: document.querySelectorAll('manatos-entry-layout-group').length,
      firstWidth: ${query('first')}.getBoundingClientRect().width,
      nestedHostCount: ${query('group')}.querySelectorAll('manatos-entry-layout').length,
      spans: ['first', 'last', 'spacer', 'group', 'nested'].map(id =>
        document.querySelector('[data-entry-layout-id="' + id + '"]')
          .style.getPropertyValue('--manatos-entry-span')),
    }))()`);
      assert.equal(geometry.retained, true, 'span-only updates must preserve Angular child DOM');
      assert.equal(geometry.inputRetained, true);
      assert.equal(geometry.value, 'unsaved typing');
      assert.equal(geometry.focused, true);
      assert.equal(geometry.groupCount, 1);
      assert.ok(geometry.firstWidth > initial.firstWidth, 'span 9 must be wider than span 6');
      assert.equal(geometry.nestedHostCount, 1);
      assert.deepEqual(geometry.spans, ['9', '3', '2', '10', '9']);

      const narrow = await browser.evaluate(`(() => {
      document.querySelector('.manatos-entry-panel').style.width = '${entryFormNarrowWidth('ng')}px';
      return {
        columns: getComputedStyle(document.querySelector('[data-entry-fields]'))
          .gridTemplateColumns.split(' ').length,
        spacerHidden: getComputedStyle(${query('spacer')}).display === 'none',
        firstRetained: ${query('first')} === window.__f3InitialNodes.first,
        focus: document.activeElement === window.__f3InitialInput,
      };
    })()`);
      assert.deepEqual(narrow, {
        columns: 1,
        spacerHidden: true,
        firstRetained: true,
        focus: true,
      });

      await browser.evaluate('window.__manatosEntryLayoutF3.structure();true');
      await poll(
        browser,
        `Boolean(${query('replacement')}) && !${query('last')}`,
        'structural change',
      );
      const structural = await browser.evaluate(`(() => ({
      preserved: ${query('first')} === window.__f3InitialNodes.first,
      removed: !window.__f3InitialNodes.last.isConnected,
      replacement: Boolean(${query('replacement')}.querySelector('input')),
      draft: window.__f3InitialInput.value,
      focus: document.activeElement === window.__f3InitialInput,
    }))()`);
      assert.deepEqual(structural, {
        preserved: true,
        removed: true,
        replacement: true,
        draft: 'unsaved typing',
        focus: true,
      });
    } finally {
      if (browser) await browser.close();
    }
  },
);
