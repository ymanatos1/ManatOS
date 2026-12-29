// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { updateUiReadonlyJson } from '../src/components/entry/ReadonlyJson.js';

it('opens the root, renders typed children on demand, and preserves open branches on refresh', () => {
  const host = document.createElement('div');
  const json = { filters: ['<b>literal</b>', 2, false, null] };
  const text = JSON.stringify(json, null, 2);
  updateUiReadonlyJson(host, { text, json }, 'Content');
  const [root, filters] = host.querySelectorAll('details');
  expect(root?.open).toBe(true);
  expect(filters?.open).toBe(false);
  expect(host.querySelector('.manatos-entry-json-string')).toBeNull();

  filters!.open = true;
  filters!.dispatchEvent(new Event('toggle'));
  expect(host.querySelector('.manatos-entry-json-string')?.textContent).toBe('"<b>literal</b>"');
  expect(host.querySelector('.manatos-entry-json-number')?.textContent).toBe('2');
  expect(host.querySelector('.manatos-entry-json-boolean')?.textContent).toBe('false');
  expect(host.querySelector('.manatos-entry-json-null')?.textContent).toBe('null');
  expect(host.querySelector('b')).toBeNull();

  updateUiReadonlyJson(host, { text, json }, 'Περιεχόμενο');
  expect(host.querySelectorAll('details')[1]).toBe(filters);
  expect(filters?.open).toBe(true);
  expect(host.getAttribute('aria-label')).toBe('Περιεχόμενο');
});

it('renders invalid JSON as plain text and replaces it when a valid value arrives', () => {
  const host = document.createElement('div');
  const text = '{ <b>invalid</b> }';
  updateUiReadonlyJson(host, { text }, 'Content');
  expect(host.querySelector('pre')?.textContent).toBe(text);
  expect(host.querySelector('b')).toBeNull();

  updateUiReadonlyJson(host, { text: 'null', json: null }, 'Content');
  expect(host.querySelector('pre')).toBeNull();
  expect(host.querySelector('.manatos-entry-json-null')?.textContent).toBe('null');
});
