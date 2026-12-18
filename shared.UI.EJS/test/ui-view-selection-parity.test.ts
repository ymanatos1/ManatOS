// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mountEntryUIViewSelector } from '../src/components/entry/EntryUIViewSelector.js';
import { updateListViews } from '../src/components/list/header/ListViews.js';

const source = (path: string): string => readFileSync(resolve(process.cwd(), path), 'utf8');
beforeEach(() => {
  const template = document.createElement('template');
  template.dataset['uisComponentTemplate'] = 'ListViewOption';
  template.innerHTML = source('src/components/list/templates/ListViewOption.html');
  document.body.append(template);
});
afterEach(() => document.body.replaceChildren());

describe('EJS1 UIS View selector appearance parity', () => {
  it('keeps Entry View trigger static and moves its tick on canonical refresh', () => {
    const host = document.createElement('div');
    document.body.append(host);
    let selected = 'main';
    let mode: 'edit' | 'view' = 'edit';
    const selector = mountEntryUIViewSelector(
      host,
      'sys-users',
      () => 'EN',
      () => ({ key: selected, mode }),
      () => undefined,
    );
    const trigger = selector.element.querySelector<HTMLButtonElement>(
      '.manatos-entry-ui-view-trigger',
    )!;
    const options = () =>
      Array.from(selector.element.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
    expect(trigger.textContent?.trim()).toBe('View');
    expect(options()).toHaveLength(2);
    expect(options().map((button) => button.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
    ]);
    expect(options().every((button) => button.querySelector('.manatos-uis-view-check'))).toBe(true);
    selected = 'quickView';
    mode = 'view';
    selector.refresh();
    expect(trigger.textContent?.trim()).toBe('View');
    expect(options().map((button) => button.getAttribute('aria-checked'))).toEqual([
      'false',
      'true',
    ]);
    selector.dispose();
  });

  it('updates standalone List View checks without embedding the selection in the trigger', () => {
    const host = document.createElement('section');
    host.innerHTML =
      '<button data-list-toggle-views>View</button><div class="manatos-list-view-menu manatos-uis-view-menu" data-list-view-menu></div>';
    document.body.append(host);
    updateListViews(host, 'sys-users', 'EN', 'main', true);
    const options = () =>
      Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
    expect(options()).toHaveLength(2);
    expect(options().map((button) => button.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
    ]);
    expect(host.querySelector('[data-list-toggle-views]')?.textContent?.trim()).toBe('View');
    updateListViews(host, 'sys-users', 'EN', 'simple', true);
    expect(options().map((button) => button.getAttribute('aria-checked'))).toEqual([
      'false',
      'true',
    ]);
    expect(options().every((button) => button.querySelector('.manatos-uis-view-check'))).toBe(true);
  });

  it('defers closed Entry and List View captions but keeps live selections and controls', () => {
    const host = document.createElement('section');
    document.body.append(host);
    let language: 'EN' | 'EL' = 'EN';
    const entry = mountEntryUIViewSelector(
      host,
      'sys-users',
      () => language,
      () => ({ key: 'main', mode: 'edit' }),
      () => undefined,
    );
    const trigger = entry.element.querySelector<HTMLButtonElement>(
      '.manatos-entry-ui-view-trigger',
    )!;
    const option = entry.element.querySelector<HTMLButtonElement>('[role="menuitemradio"]')!;
    const original = option.querySelector('span')!.textContent;
    language = 'EL';
    entry.refresh();
    expect(option.querySelector('span')!.textContent).toBe(original);
    trigger.click();
    expect(entry.element.querySelector('[role="menuitemradio"]')).toBe(option);
    expect(option.querySelector('span')!.textContent).not.toBe(original);
    entry.dispose();
    host.innerHTML = '<button data-list-toggle-views>View</button><div data-list-view-menu></div>';
    updateListViews(host, 'sys-users', 'EN', 'main', false);
    const listOption = host.querySelector<HTMLButtonElement>('[data-list-view-key="main"]')!;
    const originalList = listOption.querySelector('span')!.textContent;
    updateListViews(host, 'sys-users', 'EL', 'simple', false);
    expect(listOption.querySelector('span')!.textContent).toBe(originalList);
    expect(listOption.getAttribute('aria-checked')).toBe('false');
    updateListViews(host, 'sys-users', 'EL', 'simple', true);
    expect(host.querySelector('[data-list-view-key="main"]')).toBe(listOption);
    expect(listOption.querySelector('span')!.textContent).not.toBe(originalList);
  });

  it('retains child-owned related View checks during incremental header updates', () => {
    const related = source('src/components/entry/EntryRelatedCollection.ts');
    expect(related).toContain(
      "option.setAttribute('aria-checked', String(candidate.key === view.key))",
    );
    expect(related).toContain(
      "old.setAttribute('aria-checked', option.getAttribute('aria-checked') ?? 'false')",
    );
    expect(related).toContain('updateChoiceLabel(oldLabel, nextLabel.textContent');
    expect(related).not.toContain('old.textContent = option.textContent');
  });
});
